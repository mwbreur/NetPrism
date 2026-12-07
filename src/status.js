/* =============================================================================
 *  STATUS HANDLER — Uptime Kuma integration with simulated fallback
 *  -----------------------------------------------------------------------------
 *  Uses the public status-page API of Uptime Kuma (no auth required):
 *    GET {base}/api/status-page/{slug}            → monitor list (id ↔ name)
 *    GET {base}/api/status-page/heartbeat/{slug}  → heartbeats + uptime
 *  Kuma heartbeat status codes: 0 DOWN · 1 UP · 2 PENDING · 3 MAINTENANCE
 * ========================================================================== */

export const STATE = {
  UP: 'up',
  DEGRADED: 'degraded',
  DOWN: 'down',
  MAINT: 'maintenance',
  UNKNOWN: 'unknown',
};

const KUMA_STATE = { 0: STATE.DOWN, 1: STATE.UP, 2: STATE.DEGRADED, 3: STATE.MAINT };
const DEGRADED_LATENCY_MS = 900;

function hash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 16777619);
  return (h >>> 0) / 4294967295;
}

async function fetchJson(url, timeoutMs) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal, headers: { Accept: 'application/json' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(t);
  }
}

/** Reachability probe that works cross-origin: an opaque (no-cors) response
 *  still proves the host answered; a network error/timeout means unreachable. */
async function probeUrl(url, timeoutMs) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  const start = performance.now();
  try {
    await fetch(url, { mode: 'no-cors', cache: 'no-store', signal: ctrl.signal });
    const latency = Math.round(performance.now() - start);
    return { state: latency > DEGRADED_LATENCY_MS ? STATE.DEGRADED : STATE.UP, latency, message: 'Direct probe OK' };
  } catch (e) {
    return { state: STATE.DOWN, latency: null, message: e.name === 'AbortError' ? 'Probe timed out' : 'Unreachable' };
  } finally {
    clearTimeout(t);
  }
}

export function matchKumaMonitor(monitors, svc) {
  if (!Array.isArray(monitors) || !monitors.length || !svc) return null;
  const ep = svc.statusEndpoint;
  if (typeof ep === 'number' || /^\d+$/.test(String(ep ?? ''))) {
    return monitors.find((m) => m.id === Number(ep)) || null;
  }
  const norm = (v) => String(v ?? '').trim().toLowerCase();
  const needle = norm(typeof ep === 'string' && ep.trim() && !/^https?:/i.test(ep) ? ep : svc.name);
  if (!needle) return null;
  return (
    monitors.find((m) => norm(m.name) === needle) ||
    monitors.find((m) => {
      const mn = norm(m.name);
      return mn && (mn.includes(needle) || needle.includes(mn));
    }) ||
    null
  );
}

export class StatusService {
  constructor(services, config) {
    this.services = services;
    this.config = config;
    this.source = 'init'; // 'kuma' | 'simulated' | 'off' | 'init'
    this.kumaMonitors = [];
    this.lastError = null;
    this.lastUpdate = null;
    this.listeners = new Set();
    this.forced = new Map();
    this.status = new Map(
      services.map((s) => [
        s.id,
        { state: STATE.UNKNOWN, latency: null, uptime24: null, message: 'Waiting for first check…', source: 'init', history: [] },
      ])
    );
    this.sim = new Map(
      services.map((s) => [s.id, { base: 8 + Math.round(hash(s.id) * 70), state: STATE.UP }])
    );
    this._timers = [];
  }

  onChange(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  get(id) {
    return this.status.get(id);
  }

  summary() {
    const counts = { up: 0, degraded: 0, down: 0, maintenance: 0, unknown: 0 };
    for (const s of this.status.values()) counts[s.state]++;
    return counts;
  }

  start() {
    const { mode, pollIntervalMs } = this.config;
    if (mode === 'off') {
      this.source = 'off';
      this.lastError = null;
      for (const svc of this.services) {
        this._set(svc.id, { state: STATE.UP, latency: null, uptime24: null, message: 'Health checks disabled', source: 'off', history: [] });
      }
      this.lastUpdate = new Date();
      this._emit();
      return;
    }
    const tick = () => this.refresh();
    tick();
    this._timers.push(setInterval(tick, mode === 'simulated' ? 6000 : pollIntervalMs));
  }

  stop() {
    this._timers.forEach(clearInterval);
    this._timers = [];
  }

  /** Demo helper: pin a service to a given state (null clears). */
  force(id, state) {
    if (state && !Object.values(STATE).includes(state)) return;
    if (state) this.forced.set(id, state);
    else this.forced.delete(id);
    const s = this.status.get(id);
    if (state) this._set(id, { ...s, state, message: 'Forced (demo)', latency: state === STATE.DOWN ? null : s.latency });
    this._emit();
  }

  async refresh() {
    const { mode } = this.config;
    if (mode === 'off') {
      this.source = 'off';
      this._emit();
      return;
    }
    let kuma = null;
    if (mode !== 'simulated') {
      try {
        kuma = await this._fetchKuma();
        this.source = 'kuma';
        this.lastError = null;
      } catch (e) {
        this.lastError = e.message || String(e);
        this.source = mode === 'kuma' ? 'kuma-offline' : 'simulated';
        // Speed up the simulation cadence once we know we're in fallback.
        if (mode === 'auto' && !this._simTimer) {
          this._simTimer = setInterval(() => this._simulateTick(), 6000);
          this._timers.push(this._simTimer);
        }
      }
    } else {
      this.source = 'simulated';
    }

    const probes = [];
    for (const svc of this.services) {
      const ep = svc.statusEndpoint;
      const isUrl = typeof ep === 'string' && /^https?:\/\//i.test(ep);
      if (kuma) {
        if (ep === 'self') {
          this._set(svc.id, { state: STATE.UP, latency: kuma.latency, uptime24: 1, message: 'Kuma API responding', source: 'kuma' });
          continue;
        }
        const mon = this._matchMonitor(kuma, svc);
        if (mon) {
          this._set(svc.id, this._fromKuma(kuma, mon));
          continue;
        }
      }
      if (isUrl && this.config.probeDirectUrls && this.config.mode !== 'simulated') {
        probes.push(probeUrl(ep, this.config.requestTimeoutMs).then((r) => this._set(svc.id, { ...r, source: 'probe' })));
        continue;
      }
      if (this.source === 'simulated') this._simulateOne(svc);
      else this._set(svc.id, { state: STATE.UNKNOWN, latency: null, message: 'No matching Kuma monitor', source: 'kuma' });
    }
    await Promise.all(probes);
    this.lastUpdate = new Date();
    this._emit();
  }

  /* ---------------------------------------------------------------- Kuma -- */
  async _fetchKuma() {
    const { kumaBaseUrl, statusPageSlug, requestTimeoutMs } = this.config;
    const base = kumaBaseUrl.replace(/\/$/, '');
    const t0 = performance.now();
    const [page, beats] = await Promise.all([
      fetchJson(`${base}/api/status-page/${statusPageSlug}`, requestTimeoutMs),
      fetchJson(`${base}/api/status-page/heartbeat/${statusPageSlug}`, requestTimeoutMs),
    ]);
    const latency = Math.max(1, Math.round(performance.now() - t0));
    const monitors = [];
    for (const g of page.publicGroupList || []) for (const m of g.monitorList || []) monitors.push(m);
    if (!monitors.length) throw new Error('Status page has no monitors');
    this.kumaMonitors = monitors.map((m) => ({ id: m.id, name: String(m.name || '').trim() }));
    return { monitors, heartbeatList: beats.heartbeatList || {}, uptimeList: beats.uptimeList || {}, latency };
  }

  _matchMonitor(kuma, svc) {
    return matchKumaMonitor(kuma.monitors, svc);
  }

  _fromKuma(kuma, mon) {
    const beats = kuma.heartbeatList[mon.id] || kuma.heartbeatList[String(mon.id)] || [];
    const last = beats[beats.length - 1];
    const uptime24 = kuma.uptimeList[`${mon.id}_24`] ?? null;
    if (!last) return { state: STATE.UNKNOWN, latency: null, uptime24, message: 'No heartbeat yet', source: 'kuma' };
    let state = KUMA_STATE[last.status] ?? STATE.UNKNOWN;
    if (state === STATE.UP && last.ping > DEGRADED_LATENCY_MS) state = STATE.DEGRADED;
    return {
      state,
      latency: last.ping ?? null,
      uptime24,
      message: last.msg || (state === STATE.UP ? 'OK' : ''),
      source: 'kuma',
      history: beats.slice(-30).map((b) => (b.status === 0 ? -1 : b.ping ?? 0)),
    };
  }

  /* ---------------------------------------------------------- Simulation -- */
  _simulateTick() {
    if (this.source !== 'simulated') return;
    for (const svc of this.services) {
      const ep = svc.statusEndpoint;
      if (typeof ep === 'string' && /^https?:\/\//i.test(ep) && this.config.mode !== 'simulated') continue;
      this._simulateOne(svc);
    }
    this.lastUpdate = new Date();
    this._emit();
  }

  _simulateOne(svc) {
    const sim = this.sim.get(svc.id);
    const r = Math.random();
    if (sim.state === STATE.UP) {
      if (r < 0.012) sim.state = STATE.DOWN;
      else if (r < 0.04) sim.state = STATE.DEGRADED;
    } else if (sim.state === STATE.DEGRADED) {
      if (r < 0.5) sim.state = STATE.UP;
      else if (r < 0.58) sim.state = STATE.DOWN;
    } else if (sim.state === STATE.DOWN) {
      if (r < 0.3) sim.state = STATE.UP;
    }
    const jitter = (Math.random() - 0.5) * sim.base * 0.6;
    const latency =
      sim.state === STATE.DOWN
        ? null
        : Math.max(1, Math.round(sim.base + jitter + (sim.state === STATE.DEGRADED ? 900 + Math.random() * 600 : 0)));
    const prev = this.status.get(svc.id);
    const uptime24 = prev.uptime24 ?? 0.97 + hash(svc.id + 'u') * 0.03;
    this._set(svc.id, {
      state: sim.state,
      latency,
      uptime24: Math.min(1, Math.max(0.9, uptime24 + (sim.state === STATE.DOWN ? -0.002 : 0.0004))),
      message:
        sim.state === STATE.UP ? '200 OK (simulated)' : sim.state === STATE.DEGRADED ? 'Slow response (simulated)' : 'Connection refused (simulated)',
      source: 'sim',
    });
  }

  /* ------------------------------------------------------------- helpers -- */
  _set(id, next) {
    const prev = this.status.get(id);
    const forced = this.forced.get(id);
    const history = next.history?.length
      ? next.history
      : [...(prev.history || []), next.state === STATE.DOWN ? -1 : next.latency ?? 0].slice(-30);
    this.status.set(id, {
      ...prev,
      ...next,
      state: forced || next.state,
      history,
      changed: prev.state !== (forced || next.state),
      checkedAt: new Date(),
    });
  }

  _emit() {
    for (const fn of this.listeners) fn(this);
  }
}
