import os from 'node:os';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';

/** Reads local host CPU load, memory utilization, uptime, and optional Linux thermal zone temperature. */
export function readLocalTelemetry() {
  const cpus = Math.max(1, os.cpus().length);
  const load1 = os.loadavg()[0] || 0;
  const cpu = Math.min(100, Math.max(1, Math.round((load1 / cpus) * 100)));
  const total = os.totalmem() || 1;
  const free = os.freemem();
  const ram = Math.min(100, Math.max(1, Math.round(((total - free) / total) * 100)));
  let tempC = null;
  try {
    const raw = fs.readFileSync('/sys/class/thermal/thermal_zone0/temp', 'utf8').trim();
    const milli = Number(raw);
    if (Number.isFinite(milli) && milli > 0) tempC = Math.round(milli / 1000);
  } catch {
    /* non-Linux or no thermal sysfs */
  }
  return {
    cpu,
    ram,
    tempC,
    uptimeSec: Math.round(os.uptime()),
    source: 'local',
  };
}

function fetchJsonDirect(urlObj, pinnedAddress, timeoutMs = 2500) {
  return new Promise((resolve, reject) => {
    const mod = urlObj.protocol === 'https:' ? https : http;
    const req = mod.request(
      urlObj,
      {
        method: 'GET',
        timeout: timeoutMs,
        headers: { Accept: 'application/json' },
        ...(pinnedAddress ? { lookup: (_h, _o, cb) => cb(null, pinnedAddress, pinnedAddress.includes(':') ? 6 : 4) } : {}),
      },
      (res) => {
        if (res.statusCode < 200 || res.statusCode >= 300) {
          res.resume();
          return reject(new Error(`HTTP ${res.statusCode}`));
        }
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (c) => {
          if (body.length < 131072) body += c;
        });
        res.on('end', () => {
          try {
            resolve(JSON.parse(body));
          } catch (e) {
            reject(e);
          }
        });
      }
    );
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('timeout'));
    });
    req.on('error', reject);
    req.end();
  });
}

/** Parses Glances `/api/4/quicklook` (or v3) JSON into normalized `{ cpu, ram, tempC }`. */
export function parseGlancesQuicklook(json) {
  if (!json || typeof json !== 'object') return null;
  const cpu = typeof json.cpu === 'number' ? Math.round(json.cpu) : null;
  const ram = typeof json.mem === 'number' ? Math.round(json.mem) : null;
  if (cpu === null && ram === null) return null;
  return {
    cpu: cpu ?? 0,
    ram: ram ?? 0,
    tempC: typeof json.temp === 'number' ? Math.round(json.temp) : null,
    source: 'glances',
  };
}

export async function collectHostTelemetry(topology, { localGroupId, validateUrl } = {}) {
  const hosts = {};
  const local = readLocalTelemetry();
  for (const g of topology.groups || []) {
    if (g.kind !== 'zone') continue;
    const src = g.telemetryUrl || (localGroupId && g.id === localGroupId ? 'local' : '');
    if (src === 'local') {
      hosts[g.id] = local;
      continue;
    }
    if (src && validateUrl) {
      try {
        const { target, address } = await validateUrl(src);
        const json = await fetchJsonDirect(target, address);
        const parsed = parseGlancesQuicklook(json);
        if (parsed) hosts[g.id] = parsed;
      } catch {
        /* skip unreachable or disallowed telemetry host */
      }
    }
  }
  return { hosts, local, timestamp: Date.now() };
}
