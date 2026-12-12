import os from 'node:os';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';

function sumCpuTimes(cpus) {
  let idle = 0;
  let total = 0;
  for (const cpu of cpus || []) {
    const t = cpu?.times || {};
    idle += t.idle || 0;
    total += (t.user || 0) + (t.nice || 0) + (t.sys || 0) + (t.idle || 0) + (t.irq || 0);
  }
  return { idle, total };
}

/**
 * Calculates real CPU utilization percentage (0–100) from two `os.cpus()` snapshots.
 * If only one snapshot is provided, computes utilization from its cumulative ticks.
 */
export function computeCpuPercent(prevCpus, currCpus) {
  const curr = sumCpuTimes(currCpus);
  if (!prevCpus) {
    if (curr.total <= 0) return 0;
    return Math.min(100, Math.max(0, Math.round(((curr.total - curr.idle) / curr.total) * 100)));
  }
  const prev = sumCpuTimes(prevCpus);
  const totalDelta = curr.total - prev.total;
  const idleDelta = curr.idle - prev.idle;
  if (totalDelta <= 0) return 0;
  const busy = Math.max(0, totalDelta - idleDelta);
  return Math.min(100, Math.max(0, Math.round((busy / totalDelta) * 100)));
}

let lastCpuSample = null;

/** Reads real local host CPU utilization (delta across os.cpus() samples), RAM %, load1, uptime, and optional Linux temp. */
export function readLocalTelemetry() {
  const currCpus = os.cpus();
  const cpu = computeCpuPercent(lastCpuSample, currCpus);
  lastCpuSample = currCpus;

  const total = os.totalmem() || 1;
  const free = os.freemem();
  const ram = Math.min(100, Math.max(0, Math.round(((total - free) / total) * 100)));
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
    load1: Number((os.loadavg()[0] || 0).toFixed(2)),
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
  const cpu = typeof json.cpu === 'number' ? Math.min(100, Math.max(0, Math.round(json.cpu))) : null;
  const ram = typeof json.mem === 'number' ? Math.min(100, Math.max(0, Math.round(json.mem))) : null;
  if (cpu === null && ram === null) return null;
  return {
    cpu: cpu ?? 0,
    ram: ram ?? 0,
    tempC: typeof json.temp === 'number' ? Math.round(json.temp) : null,
    source: 'glances',
  };
}

/**
 * Collects host telemetry ONLY for groups explicitly configured for telemetry.
 * Never returns an unconditional top-level `local` object.
 * Remote Glances hosts are polled with bounded concurrency and per-host failure isolation.
 */
export async function collectHostTelemetry(
  topology,
  { localGroupId, validateUrl, fetchFn = fetchJsonDirect, concurrency = 4, timeoutMs = 2500 } = {}
) {
  const hosts = {};
  let localCache = null;
  const remoteTasks = [];

  for (const g of topology.groups || []) {
    if (g.kind !== 'zone') continue;
    const src = g.telemetryUrl || (localGroupId && g.id === localGroupId ? 'local' : '');
    if (src === 'local') {
      if (!localCache) localCache = readLocalTelemetry();
      hosts[g.id] = localCache;
      continue;
    }
    if (src && validateUrl) {
      remoteTasks.push({ id: g.id, src });
    }
  }

  if (remoteTasks.length) {
    const limit = Math.max(1, Math.min(Number(concurrency) || 4, remoteTasks.length));
    let nextIdx = 0;
    const worker = async () => {
      while (nextIdx < remoteTasks.length) {
        const task = remoteTasks[nextIdx++];
        try {
          const { target, address } = await validateUrl(task.src);
          const json = await fetchFn(target, address, timeoutMs);
          const parsed = parseGlancesQuicklook(json);
          if (parsed) hosts[task.id] = parsed;
        } catch {
          /* skip unreachable or disallowed telemetry host */
        }
      }
    };
    await Promise.all(Array.from({ length: limit }, () => worker()));
  }

  return { hosts, timestamp: Date.now() };
}
