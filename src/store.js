import { DEFAULT_TOPOLOGY } from './config.js';
import { validateTopology } from './schema.js';

const STORAGE_KEY = 'netprism:v1';
const TOKEN_KEY = 'netprism:token';

function clone(v) {
  return JSON.parse(JSON.stringify(v));
}

export function normalizeTopology(raw) {
  const res = validateTopology(raw);
  if (!res.ok) {
    throw new Error(`Invalid topology: ${res.errors.slice(0, 3).join('; ')}`);
  }
  return res.topology;
}

export function slugify(str, fallback = 'node') {
  const s = String(str || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
  return s || `${fallback}-${Math.random().toString(36).slice(2, 6)}`;
}

/**
 * Unified persistence & backend capability client.
 * - Detects whether the Docker/Node backend (`/api/info`) is running.
 * - Falls back seamlessly to static mode (`localStorage` + `./topology.json`).
 */
export class TopologyStore {
  constructor() {
    this.mode = 'static'; // 'server' | 'static'
    this.info = { scanner: false, telemetry: false, authRequired: false, defaultSubnet: '192.168.1.0/24', version: '1.3.0' };
    this.token = sessionStorage.getItem(TOKEN_KEY) || '';
    this.topology = null;
  }

  _headers(extra = {}) {
    const h = { 'Content-Type': 'application/json', ...extra };
    if (this.token) h['X-Admin-Token'] = this.token;
    return h;
  }

  async init() {
    // 1. Probe self-hosted backend (skip on known static-only hosts to keep console clean)
    const host = typeof location !== 'undefined' ? location.hostname : '';
    const isKnownStatic = /(?:^|\.)(github\.io|pages\.dev|netlify\.app|vercel\.app)$/i.test(host);
    if (!isKnownStatic) {
      try {
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), 1800);
        const res = await fetch('/api/info', { signal: ctrl.signal, headers: this._headers() });
        clearTimeout(t);
        if (res.ok && (res.headers.get('content-type') || '').includes('application/json')) {
          this.info = await res.json();
          this.mode = 'server';
          const tr = await fetch('/api/topology', { headers: this._headers() });
          if (tr.ok) {
            this.topology = normalizeTopology(await tr.json());
            return this.topology;
          }
        }
      } catch {
        this.mode = 'static';
      }
    }

    // 2. Static mode: prefer localStorage edits, else fetch public/topology.json
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) {
        this.topology = normalizeTopology(JSON.parse(saved));
        return this.topology;
      }
    } catch {
      /* ignore corrupt localStorage */
    }
    this.topology = await this.fetchStarter();
    return this.topology;
  }

  async fetchStarter() {
    try {
      const res = await fetch('./topology.json', { cache: 'no-store' });
      if (res.ok) return normalizeTopology(await res.json());
    } catch {
      /* fallback */
    }
    return clone(DEFAULT_TOPOLOGY);
  }

  get isLocked() {
    return this.mode === 'server' && this.info.authRequired && !this.info.authenticated;
  }

  async login(password) {
    const res = await fetch('/api/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password }),
    });
    if (!res.ok) throw new Error('Invalid password');
    const data = await res.json();
    this.token = data.token;
    sessionStorage.setItem(TOKEN_KEY, this.token);
    this.info.authenticated = true;
    return true;
  }

  logout() {
    if (this.mode === 'server' && this.token) {
      fetch('/api/logout', { method: 'POST', headers: this._headers() }).catch(() => {});
    }
    this.token = '';
    sessionStorage.removeItem(TOKEN_KEY);
    if (this.info.authRequired) this.info.authenticated = false;
  }

  async save(topology) {
    const clean = normalizeTopology(topology);
    if (this.mode === 'server') {
      const res = await fetch('/api/topology', {
        method: 'PUT',
        headers: this._headers(),
        body: JSON.stringify(clean),
      });
      if (res.status === 401) {
        this.info.authenticated = false;
        throw new Error('Admin authentication required');
      }
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.errors?.join('; ') || errData.error || `Save failed (${res.status})`);
      }
      this.topology = clean;
      return clean;
    }
    localStorage.setItem(STORAGE_KEY, JSON.stringify(clean));
    this.topology = clean;
    return clean;
  }

  async resetToStarter() {
    const starter = await this.fetchStarter();
    localStorage.removeItem(STORAGE_KEY);
    if (this.mode === 'server') {
      await this.save(starter);
    } else {
      this.topology = starter;
    }
    return starter;
  }

  async scanNetwork(subnet) {
    if (this.mode !== 'server') throw new Error('Network scanner requires Docker / self-hosted backend mode.');
    const res = await fetch('/api/scan', {
      method: 'POST',
      headers: this._headers(),
      body: JSON.stringify({ subnet }),
    });
    if (res.status === 401) {
      this.info.authenticated = false;
      throw new Error('Admin authentication required');
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Scan failed (${res.status})`);
    return data;
  }

  async discoverDocker(hostIp) {
    if (this.mode !== 'server') throw new Error('Docker discovery requires Docker / self-hosted backend mode.');
    const res = await fetch('/api/discover/docker', {
      method: 'POST',
      headers: this._headers(),
      body: JSON.stringify({ hostIp }),
    });
    if (res.status === 401) {
      this.info.authenticated = false;
      throw new Error('Admin authentication required');
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Docker discovery failed (${res.status})`);
    return data;
  }

  async fetchTelemetry(signal) {
    if (this.mode !== 'server') return null;
    if (!this.info.publicTelemetry && this.isLocked) return null;
    const res = await fetch('/api/telemetry', { headers: this._headers(), signal });
    if (res.status === 401) {
      this.info.authenticated = false;
      this.token = '';
      sessionStorage.removeItem(TOKEN_KEY);
      return null;
    }
    if (res.ok) return await res.json();
    return null;
  }

  exportFile(topology = this.topology) {
    const blob = new Blob([JSON.stringify(topology, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'topology.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
