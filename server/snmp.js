/* =============================================================================
 *  OPTIONAL READ-ONLY SNMPv3 NETWORK DEVICE & INTERFACE MONITOR (#28)
 *  -----------------------------------------------------------------------------
 *  - Opt-in & disabled by default (`SNMP_ENABLED=true`).
 *  - Read-only SNMPv3 first (no SET / write operations).
 *  - Credentials (username, authKey, privKey) stay strictly server-side and are
 *    never exported in topology.json, API responses, or logs.
 *  - Bounded concurrency, per-device enable/disable, graceful handling of
 *    missing/unsupported OIDs, and normalized interface metrics.
 * ========================================================================== */

import fs from 'node:fs';
import net from 'node:net';

const VALID_SEC_LEVELS = new Set(['noAuthNoPriv', 'authNoPriv', 'authPriv']);
const VALID_AUTH_PROTOS = new Set(['SHA', 'SHA256', 'MD5']);
const VALID_PRIV_PROTOS = new Set(['AES', 'AES256', 'DES']);

export const STANDARD_OIDS = {
  sysName: '1.3.6.1.2.1.1.5.0',
  sysUpTime: '1.3.6.1.2.1.1.3.0',
  ifDescr: '1.3.6.1.2.1.2.2.1.2',
  ifSpeed: '1.3.6.1.2.1.2.2.1.5',
  ifOperStatus: '1.3.6.1.2.1.2.2.1.8',
  ifInOctets: '1.3.6.1.2.1.2.2.1.10',
  ifOutOctets: '1.3.6.1.2.1.2.2.1.16',
  ifInDiscards: '1.3.6.1.2.1.2.2.1.13',
  ifOutDiscards: '1.3.6.1.2.1.2.2.1.19',
  ifInErrors: '1.3.6.1.2.1.2.2.1.14',
  ifOutErrors: '1.3.6.1.2.1.2.2.1.20',
};

/** Validates a server-side SNMPv3 device definition (read-only). */
export function validateSnmpDevice(raw) {
  if (!raw || typeof raw !== 'object') return { ok: false, error: 'Device must be an object' };
  const nodeId = String(raw.nodeId || '').trim();
  const host = String(raw.host || '').trim();
  if (!nodeId) return { ok: false, error: 'nodeId is required' };
  if (!host) return { ok: false, error: 'host is required' };
  const port = raw.port === undefined ? 161 : Number(raw.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return { ok: false, error: 'Invalid SNMP port' };

  const version = raw.version === undefined ? '3' : String(raw.version);
  if (version !== '3') return { ok: false, error: 'Only read-only SNMPv3 is supported' };

  const securityLevel = String(raw.securityLevel || 'authPriv');
  if (!VALID_SEC_LEVELS.has(securityLevel)) return { ok: false, error: 'Invalid SNMPv3 securityLevel' };

  const username = String(raw.username || '').trim();
  if (!username) return { ok: false, error: 'SNMPv3 username is required' };

  const authProtocol = String(raw.authProtocol || 'SHA').toUpperCase();
  const authKey = String(raw.authKey || '');
  if (securityLevel !== 'noAuthNoPriv') {
    if (!VALID_AUTH_PROTOS.has(authProtocol)) return { ok: false, error: 'Invalid authProtocol' };
    if (authKey.length < 8) return { ok: false, error: 'SNMPv3 authKey must be at least 8 characters' };
  }

  const privProtocol = String(raw.privProtocol || 'AES').toUpperCase();
  const privKey = String(raw.privKey || '');
  if (securityLevel === 'authPriv') {
    if (!VALID_PRIV_PROTOS.has(privProtocol)) return { ok: false, error: 'Invalid privProtocol' };
    if (privKey.length < 8) return { ok: false, error: 'SNMPv3 privKey must be at least 8 characters' };
  }

  return {
    ok: true,
    device: {
      nodeId,
      host,
      port,
      version: '3',
      enabled: raw.enabled !== false,
      securityLevel,
      username,
      authProtocol,
      authKey,
      privProtocol,
      privKey,
    },
  };
}

/** Strips all SNMPv3 credentials before returning device metadata to any API or log. */
export function sanitizeSnmpDevice(dev) {
  return {
    nodeId: dev.nodeId,
    host: dev.host,
    port: dev.port,
    version: dev.version,
    enabled: dev.enabled,
    securityLevel: dev.securityLevel,
    credentialsConfigured: Boolean(dev.username),
  };
}

/**
 * Normalizes raw SNMP device & interface readings into a stable NetPrism API shape,
 * computing traffic throughput (bps) & utilization % from previous octet counters.
 */
export function normalizeSnmpResult(nodeId, raw, prevSnapshot = null, now = Date.now()) {
  const rawIfaces = Array.isArray(raw?.interfaces) ? raw.interfaces : [];
  const prevByIdx = new Map((prevSnapshot?.interfaces || []).map((i) => [i.index, i]));
  const dtSec = prevSnapshot?.ts ? Math.max(0.5, (now - prevSnapshot.ts) / 1000) : null;

  const interfaces = rawIfaces.map((iface, pos) => {
    const index = Number.isInteger(iface.index) ? iface.index : pos + 1;
    const speedMbps =
      typeof iface.speedMbps === 'number' && Number.isFinite(iface.speedMbps) && iface.speedMbps >= 0
        ? Math.round(iface.speedMbps)
        : typeof iface.ifSpeed === 'number' && Number.isFinite(iface.ifSpeed) && iface.ifSpeed >= 0
          ? Math.round(iface.ifSpeed / 1_000_000)
          : null;
    const operRaw = iface.operStatus;
    const operStatus =
      operRaw === 1 || operRaw === 'up'
        ? 'up'
        : operRaw === 2 || operRaw === 'down'
          ? 'down'
          : 'unknown';

    const inOctets = typeof iface.inOctets === 'number' && Number.isFinite(iface.inOctets) ? iface.inOctets : null;
    const outOctets = typeof iface.outOctets === 'number' && Number.isFinite(iface.outOctets) ? iface.outOctets : null;
    const prev = prevByIdx.get(index);

    let inBps = typeof iface.inBps === 'number' ? Math.max(0, Math.round(iface.inBps)) : null;
    let outBps = typeof iface.outBps === 'number' ? Math.max(0, Math.round(iface.outBps)) : null;
    if (inBps === null && dtSec && inOctets !== null && typeof prev?.inOctets === 'number' && inOctets >= prev.inOctets) {
      inBps = Math.round(((inOctets - prev.inOctets) * 8) / dtSec);
    }
    if (outBps === null && dtSec && outOctets !== null && typeof prev?.outOctets === 'number' && outOctets >= prev.outOctets) {
      outBps = Math.round(((outOctets - prev.outOctets) * 8) / dtSec);
    }

    let utilizationPct = null;
    if (speedMbps && speedMbps > 0 && (inBps !== null || outBps !== null)) {
      const peakBps = Math.max(inBps || 0, outBps || 0);
      utilizationPct = Math.min(100, Math.max(0, Math.round((peakBps / (speedMbps * 1_000_000)) * 1000) / 10));
    }

    return {
      index,
      name: String(iface.name || `if${index}`),
      operStatus,
      speedMbps,
      inBps,
      outBps,
      inOctets,
      outOctets,
      inErrors: typeof iface.inErrors === 'number' ? Math.max(0, iface.inErrors) : null,
      outErrors: typeof iface.outErrors === 'number' ? Math.max(0, iface.outErrors) : null,
      inDiscards: typeof iface.inDiscards === 'number' ? Math.max(0, iface.inDiscards) : null,
      outDiscards: typeof iface.outDiscards === 'number' ? Math.max(0, iface.outDiscards) : null,
      utilizationPct,
    };
  });

  const hasErrors = interfaces.some((i) => (i.inErrors || 0) > 0 || (i.outErrors || 0) > 0 || (i.inDiscards || 0) > 0);
  const anyUp = interfaces.some((i) => i.operStatus === 'up');
  const status = !interfaces.length ? 'up' : anyUp ? (hasErrors ? 'degraded' : 'up') : 'down';

  return {
    nodeId,
    status,
    sysName: typeof raw?.sysName === 'string' ? raw.sysName : null,
    uptimeSec: typeof raw?.uptimeSec === 'number' && Number.isFinite(raw.uptimeSec) ? Math.max(0, Math.round(raw.uptimeSec)) : null,
    interfaces,
    ts: now,
  };
}

/** Default transport placeholder when no external SNMPv3 UDP transport is injected. */
async function defaultSnmpTransport(device, _timeoutMs) {
  throw new Error(
    `No SNMPv3 UDP transport configured for ${device.host}:${device.port} (provide a transport adapter or external SNMP exporter)`
  );
}

export class SnmpMonitor {
  constructor({
    enabled = false,
    devices = [],
    devicesFile = '',
    concurrency = 4,
    timeoutMs = 3000,
    validateHost = null,
    transport = defaultSnmpTransport,
  } = {}) {
    this.enabled = Boolean(enabled);
    this.concurrency = Math.max(1, Number(concurrency) || 4);
    this.timeoutMs = Math.max(250, Number(timeoutMs) || 3000);
    this.validateHost = validateHost;
    this.transport = transport;
    this.devices = [];
    this.lastSnapshots = new Map(); // nodeId -> normalized snapshot

    const loaded = [...devices];
    if (devicesFile && fs.existsSync(devicesFile)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(devicesFile, 'utf8'));
        if (Array.isArray(parsed)) loaded.push(...parsed);
        else if (Array.isArray(parsed?.devices)) loaded.push(...parsed.devices);
      } catch {
        /* ignore malformed server-side SNMP devices file */
      }
    }
    for (const d of loaded) {
      const check = validateSnmpDevice(d);
      if (check.ok) this.devices.push(check.device);
    }
  }

  get configured() {
    return this.enabled && this.devices.some((d) => d.enabled);
  }

  /** Polls enabled SNMPv3 devices with bounded concurrency and per-device failure isolation. */
  async pollAll(now = Date.now()) {
    if (!this.enabled) {
      return { enabled: false, devices: {}, configuredDevices: [], timestamp: now };
    }
    const activeDevices = this.devices.filter((d) => d.enabled);
    const results = {};

    if (activeDevices.length) {
      const limit = Math.max(1, Math.min(this.concurrency, activeDevices.length));
      let idx = 0;
      const worker = async () => {
        while (idx < activeDevices.length) {
          const dev = activeDevices[idx++];
          try {
            if (this.validateHost) {
              await this.validateHost(dev.host);
            } else if (net.isIP(dev.host) && (dev.host.startsWith('127.') || dev.host === '::1' || dev.host === '0.0.0.0')) {
              throw new Error('Loopback/unspecified SNMP host blocked');
            }
            const raw = await Promise.race([
              this.transport(dev, this.timeoutMs),
              new Promise((_, reject) => setTimeout(() => reject(new Error('SNMP timeout')), this.timeoutMs)),
            ]);
            const prev = this.lastSnapshots.get(dev.nodeId) || null;
            const normalized = normalizeSnmpResult(dev.nodeId, raw, prev, now);
            this.lastSnapshots.set(dev.nodeId, normalized);
            results[dev.nodeId] = normalized;
          } catch (err) {
            results[dev.nodeId] = {
              nodeId: dev.nodeId,
              status: 'unavailable',
              sysName: null,
              uptimeSec: null,
              interfaces: [],
              error: err?.message || 'SNMP poll failed',
              ts: now,
            };
          }
        }
      };
      await Promise.all(Array.from({ length: limit }, () => worker()));
    }

    return {
      enabled: true,
      devices: results,
      configuredDevices: this.devices.map(sanitizeSnmpDevice),
      timestamp: now,
    };
  }
}
