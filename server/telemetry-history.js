/* =============================================================================
 *  OPTIONAL HISTORICAL HOST TELEMETRY & CONFIGURABLE OUTAGE ALERTS (#27)
 *  -----------------------------------------------------------------------------
 *  - Opt-in & disabled unless configured.
 *  - Bounded retention (time window + max samples per host) with atomic file
 *    persistence compatible with Docker volumes.
 *  - Deduplicated threshold/state-change alerts with cooldowns, recovery
 *    notifications, and SSRF-checked server-side webhook delivery.
 *  - Webhook URLs and secrets are kept strictly server-side.
 * ========================================================================== */

import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';

export const RANGE_MS = {
  '1h': 60 * 60 * 1000,
  '24h': 24 * 60 * 60 * 1000,
  '7d': 7 * 24 * 60 * 60 * 1000,
};

function summarizeMetric(samples, key) {
  const vals = samples.map((s) => s[key]).filter((v) => typeof v === 'number' && Number.isFinite(v));
  if (!vals.length) return null;
  let min = vals[0];
  let max = vals[0];
  let sum = 0;
  for (const v of vals) {
    if (v < min) min = v;
    if (v > max) max = v;
    sum += v;
  }
  return {
    min: Math.round(min * 10) / 10,
    max: Math.round(max * 10) / 10,
    avg: Math.round((sum / vals.length) * 10) / 10,
  };
}

export class TelemetryHistoryStore {
  constructor({
    filePath = '',
    maxAgeMs = RANGE_MS['7d'],
    maxSamplesPerHost = 2016,
    minSampleIntervalMs = 60_000,
  } = {}) {
    this.filePath = filePath;
    this.maxAgeMs = Math.max(60_000, maxAgeMs);
    this.maxSamplesPerHost = Math.max(10, maxSamplesPerHost);
    this.minSampleIntervalMs = Math.max(0, minSampleIntervalMs);
    this.series = new Map(); // groupId -> [{ ts, cpu, ram, tempC, source }]
    this._load();
  }

  _load() {
    if (!this.filePath || !fs.existsSync(this.filePath)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
      if (raw && typeof raw === 'object' && raw.hosts && typeof raw.hosts === 'object') {
        for (const [gid, arr] of Object.entries(raw.hosts)) {
          if (Array.isArray(arr)) this.series.set(gid, arr.slice(-this.maxSamplesPerHost));
        }
      }
      this.prune();
    } catch {
      /* ignore corrupt history file; start fresh */
    }
  }

  _persist() {
    if (!this.filePath) return;
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const hosts = {};
      for (const [gid, arr] of this.series) hosts[gid] = arr;
      const tmp = `${this.filePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ hosts, updatedAt: Date.now() }), 'utf8');
      fs.renameSync(tmp, this.filePath);
    } catch {
      /* best-effort persistence */
    }
  }

  prune(now = Date.now()) {
    const cutoff = now - this.maxAgeMs;
    for (const [gid, arr] of this.series) {
      let filtered = arr.filter((s) => s && typeof s.ts === 'number' && s.ts >= cutoff);
      if (filtered.length > this.maxSamplesPerHost) {
        filtered = filtered.slice(filtered.length - this.maxSamplesPerHost);
      }
      if (filtered.length) this.series.set(gid, filtered);
      else this.series.delete(gid);
    }
  }

  record(hostsMap, now = Date.now()) {
    if (!hostsMap || typeof hostsMap !== 'object') return false;
    let changed = false;
    for (const [gid, m] of Object.entries(hostsMap)) {
      if (!m || typeof m !== 'object') continue;
      let arr = this.series.get(gid);
      if (!arr) {
        arr = [];
        this.series.set(gid, arr);
      }
      const last = arr[arr.length - 1];
      if (last && now - last.ts < this.minSampleIntervalMs) continue;
      arr.push({
        ts: now,
        cpu: typeof m.cpu === 'number' ? m.cpu : null,
        ram: typeof m.ram === 'number' ? m.ram : null,
        tempC: typeof m.tempC === 'number' ? m.tempC : null,
        source: m.source || 'unknown',
      });
      changed = true;
    }
    if (changed) {
      this.prune(now);
      this._persist();
    }
    return changed;
  }

  query(groupId, range = '1h', now = Date.now()) {
    const windowMs = RANGE_MS[range] || RANGE_MS['1h'];
    const cutoff = now - windowMs;
    const all = this.series.get(groupId) || [];
    const samples = all.filter((s) => s.ts >= cutoff);
    return {
      groupId,
      range: RANGE_MS[range] ? range : '1h',
      count: samples.length,
      samples,
      stats: {
        cpu: summarizeMetric(samples, 'cpu'),
        ram: summarizeMetric(samples, 'ram'),
        tempC: summarizeMetric(samples, 'tempC'),
      },
    };
  }
}

function postJsonDirect(urlObj, pinnedAddress, payload, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const mod = urlObj.protocol === 'https:' ? https : http;
    const body = JSON.stringify(payload);
    const req = mod.request(
      urlObj,
      {
        method: 'POST',
        timeout: timeoutMs,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
        },
        ...(pinnedAddress ? { lookup: (_h, _o, cb) => cb(null, pinnedAddress, pinnedAddress.includes(':') ? 6 : 4) } : {}),
      },
      (res) => {
        res.resume();
        if (res.statusCode >= 200 && res.statusCode < 300) resolve({ status: res.statusCode });
        else reject(new Error(`Webhook HTTP ${res.statusCode}`));
      }
    );
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Webhook timeout'));
    });
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

export class AlertEngine {
  constructor({
    enabled = false,
    thresholds = {},
    cooldownMs = 5 * 60 * 1000,
    webhookUrl = '',
    webhookFormat = 'generic', // 'generic' | 'discord'
    validateWebhookUrl = null,
    deliverFn = postJsonDirect,
    maxEvents = 100,
  } = {}) {
    this.enabled = Boolean(enabled);
    this.thresholds = {
      cpuHigh: Number.isFinite(thresholds.cpuHigh) ? thresholds.cpuHigh : 90,
      ramHigh: Number.isFinite(thresholds.ramHigh) ? thresholds.ramHigh : 90,
      tempHigh: Number.isFinite(thresholds.tempHigh) ? thresholds.tempHigh : 80,
    };
    this.cooldownMs = Math.max(0, cooldownMs);
    this._webhookUrl = String(webhookUrl || '').trim();
    this.webhookFormat = webhookFormat === 'discord' ? 'discord' : 'generic';
    this.validateWebhookUrl = validateWebhookUrl;
    this.deliverFn = deliverFn;
    this.maxEvents = Math.max(10, maxEvents);

    // key -> { active: boolean, lastFiredAt: number, lastValue: any }
    this.states = new Map();
    this.events = [];
  }

  get configured() {
    return this.enabled;
  }

  /** Evaluates current telemetry snapshot and returns any newly emitted alert/recovery events. */
  async evaluate(hostsMap, { expectedGroupIds = [], now = Date.now() } = {}) {
    if (!this.enabled) return [];
    const emitted = [];
    const checks = [];

    for (const [gid, m] of Object.entries(hostsMap || {})) {
      if (!m || typeof m !== 'object') continue;
      if (typeof m.cpu === 'number') {
        checks.push({
          key: `${gid}:cpuHigh`,
          groupId: gid,
          metric: 'cpu',
          triggered: m.cpu >= this.thresholds.cpuHigh,
          value: m.cpu,
          threshold: this.thresholds.cpuHigh,
          message: `${gid} CPU ${m.cpu}% (threshold ${this.thresholds.cpuHigh}%)`,
        });
      }
      if (typeof m.ram === 'number') {
        checks.push({
          key: `${gid}:ramHigh`,
          groupId: gid,
          metric: 'ram',
          triggered: m.ram >= this.thresholds.ramHigh,
          value: m.ram,
          threshold: this.thresholds.ramHigh,
          message: `${gid} RAM ${m.ram}% (threshold ${this.thresholds.ramHigh}%)`,
        });
      }
      if (typeof m.tempC === 'number') {
        checks.push({
          key: `${gid}:tempHigh`,
          groupId: gid,
          metric: 'tempC',
          triggered: m.tempC >= this.thresholds.tempHigh,
          value: m.tempC,
          threshold: this.thresholds.tempHigh,
          message: `${gid} Temp ${m.tempC}°C (threshold ${this.thresholds.tempHigh}°C)`,
        });
      }
    }

    for (const gid of expectedGroupIds) {
      const present = Boolean(hostsMap && hostsMap[gid]);
      checks.push({
        key: `${gid}:hostDown`,
        groupId: gid,
        metric: 'availability',
        triggered: !present,
        value: present ? 'up' : 'down',
        threshold: 'up',
        message: present ? `${gid} telemetry recovered` : `${gid} telemetry unreachable`,
      });
    }

    for (const c of checks) {
      const prev = this.states.get(c.key) || { active: false, lastFiredAt: 0 };
      if (c.triggered && !prev.active) {
        if (now - prev.lastFiredAt >= this.cooldownMs) {
          const ev = {
            id: `${c.key}:${now}`,
            type: 'alert',
            groupId: c.groupId,
            metric: c.metric,
            value: c.value,
            threshold: c.threshold,
            message: c.message,
            ts: now,
          };
          this.states.set(c.key, { active: true, lastFiredAt: now, lastValue: c.value });
          this._recordEvent(ev);
          emitted.push(ev);
        }
      } else if (!c.triggered && prev.active) {
        const ev = {
          id: `${c.key}:recovered:${now}`,
          type: 'recovery',
          groupId: c.groupId,
          metric: c.metric,
          value: c.value,
          threshold: c.threshold,
          message: `Recovered: ${c.message}`,
          ts: now,
        };
        this.states.set(c.key, { active: false, lastFiredAt: prev.lastFiredAt, lastValue: c.value });
        this._recordEvent(ev);
        emitted.push(ev);
      }
    }

    if (emitted.length && this._webhookUrl && this.validateWebhookUrl) {
      for (const ev of emitted) {
        try {
          const { target, address } = await this.validateWebhookUrl(this._webhookUrl);
          const payload =
            this.webhookFormat === 'discord'
              ? {
                  content: `[NetPrism ${ev.type.toUpperCase()}] ${ev.message}`,
                  embeds: [
                    {
                      title: ev.type === 'recovery' ? 'Alert Recovered' : 'Host Telemetry Alert',
                      description: ev.message,
                      color: ev.type === 'recovery' ? 0x34d399 : 0xf87171,
                      timestamp: new Date(ev.ts).toISOString(),
                    },
                  ],
                }
              : { source: 'netprism', event: ev };
          await this.deliverFn(target, address, payload);
        } catch {
          /* webhook failures never break telemetry collection */
        }
      }
    }

    return emitted;
  }

  _recordEvent(ev) {
    this.events.unshift(ev);
    if (this.events.length > this.maxEvents) this.events.length = this.maxEvents;
  }

  /** Safe public/admin summary — NEVER includes webhook URL or secrets. */
  getSummary() {
    const active = [];
    for (const [key, st] of this.states) {
      if (st.active) active.push({ key, lastFiredAt: st.lastFiredAt, lastValue: st.lastValue });
    }
    return {
      enabled: this.enabled,
      webhookConfigured: Boolean(this._webhookUrl),
      webhookFormat: this.webhookFormat,
      thresholds: { ...this.thresholds },
      cooldownMs: this.cooldownMs,
      activeCount: active.length,
      active,
      recentEvents: this.events.slice(0, 25),
    };
  }
}
