import net from 'node:net';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import { SCAN_PORTS, identifyService } from './fingerprints.js';

function ipToInt(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return null;
  return (((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3]) >>> 0;
}

function intToIp(n) {
  return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
}

function isPrivateIp(n) {
  const a = (n >>> 24) & 255;
  const b = (n >>> 16) & 255;
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

/** Parses a private RFC1918 CIDR (e.g. 192.168.1.0/24) into host IPs. */
export function parsePrivateCidr(cidr) {
  const m = String(cidr || '').trim().match(/^(\d+\.\d+\.\d+\.\d+)\/(\d+)$/);
  if (!m) throw new Error('Invalid CIDR format (example: 192.168.1.0/24)');
  const base = ipToInt(m[1]);
  const prefix = Number(m[2]);
  if (base === null || prefix < 22 || prefix > 30) {
    throw new Error('Subnet prefix must be between /22 and /30');
  }
  const mask = (~((1 << (32 - prefix)) - 1)) >>> 0;
  const network = (base & mask) >>> 0;
  const broadcast = (network | (~mask >>> 0)) >>> 0;
  if (!isPrivateIp(network) || !isPrivateIp(broadcast)) {
    throw new Error('Scanner is restricted to private LAN subnets (10.x, 172.16-31.x, 192.168.x)');
  }
  const ips = [];
  for (let i = network + 1; i < broadcast; i++) ips.push(intToIp(i >>> 0));
  return ips;
}

/** Converts a contiguous IPv4 netmask (e.g. 255.255.254.0) to its prefix length, or null if invalid. */
export function netmaskToPrefix(netmask) {
  const m = ipToInt(String(netmask || ''));
  if (m === null) return null;
  if (m === 0) return 0;
  // A valid netmask has all 1-bits on the left and all 0-bits on the right: (~m & (~m + 1)) === 0
  const inv = (~m) >>> 0;
  if ((inv & (inv + 1)) !== 0) return null;
  let prefix = 0;
  let bits = m;
  while ((bits & 0x80000000) !== 0) {
    prefix++;
    bits = (bits << 1) >>> 0;
  }
  return prefix;
}

export function detectDefaultSubnet(ifaces = os.networkInterfaces()) {
  for (const list of Object.values(ifaces || {})) {
    for (const info of list || []) {
      if ((info.family === 'IPv4' || info.family === 4) && !info.internal) {
        const addr = ipToInt(info.address);
        if (addr === null || !isPrivateIp(addr)) continue;
        const rawPrefix = netmaskToPrefix(info.netmask);
        if (rawPrefix === null || rawPrefix < 8 || rawPrefix > 30) continue;
        // Clamp broader private nets (e.g. /16) to /24 so default scan stays fast & safe,
        // while preserving exact /22../30 LAN masks (/22, /23, /24, /25, etc.)
        const prefix = rawPrefix < 22 ? 24 : rawPrefix;
        const mask = (~((1 << (32 - prefix)) - 1)) >>> 0;
        const network = (addr & mask) >>> 0;
        const broadcast = (network | (~mask >>> 0)) >>> 0;
        if (isPrivateIp(network) && isPrivateIp(broadcast)) {
          return `${intToIp(network)}/${prefix}`;
        }
      }
    }
  }
  return '192.168.1.0/24';
}

function tcpProbe(ip, port, timeoutMs = 400) {
  return new Promise((resolve) => {
    const sock = new net.Socket();
    let done = false;
    const finish = (open) => {
      if (done) return;
      done = true;
      sock.destroy();
      resolve(open);
    };
    sock.setTimeout(timeoutMs);
    sock.once('connect', () => finish(true));
    sock.once('timeout', () => finish(false));
    sock.once('error', () => finish(false));
    sock.connect(port, ip);
  });
}

function fetchHttpBanner(ip, port, tls, timeoutMs = 1500) {
  return new Promise((resolve) => {
    const mod = tls ? https : http;
    const req = mod.request(
      {
        host: ip,
        port,
        path: '/',
        method: 'GET',
        timeout: timeoutMs,
        rejectUnauthorized: false,
        headers: { 'User-Agent': 'HomeLab-Topology-Scanner/2.0', Accept: 'text/html,*/*' },
      },
      (res) => {
        let chunks = '';
        res.setEncoding('utf8');
        res.on('data', (d) => {
          if (chunks.length < 8192) chunks += d;
        });
        res.on('end', () => {
          const m = chunks.match(/<title[^>]*>([^<]{1,120})<\/title>/i);
          const title = m ? m[1].replace(/\s+/g, ' ').trim() : '';
          resolve({
            ok: true,
            status: res.statusCode,
            title,
            serverHeader: String(res.headers.server || ''),
            location: String(res.headers.location || ''),
            bodySnippet: chunks.slice(0, 2000),
          });
        });
      }
    );
    req.on('timeout', () => {
      req.destroy();
      resolve({ ok: false });
    });
    req.on('error', () => resolve({ ok: false }));
    req.end();
  });
}

async function runPool(items, concurrency, worker) {
  let idx = 0;
  const results = [];
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (idx < items.length) {
      const i = idx++;
      results[i] = await worker(items[i]);
    }
  });
  await Promise.all(runners);
  return results;
}

export async function scanSubnet(cidr) {
  const t0 = Date.now();
  const ips = parsePrivateCidr(cidr);
  const targets = [];
  for (const ip of ips) for (const p of SCAN_PORTS) targets.push({ ip, ...p });

  const open = [];
  await runPool(targets, 120, async (t) => {
    if (await tcpProbe(t.ip, t.port, 350)) open.push(t);
  });

  const hostsUp = new Set(open.map((o) => o.ip)).size;
  const discovered = [];
  await runPool(open, 24, async (o) => {
    let banner = await fetchHttpBanner(o.ip, o.port, o.tls, 1400);
    let tls = o.tls;
    if (!banner.ok && !o.tls) {
      banner = await fetchHttpBanner(o.ip, o.port, true, 1200);
      if (banner.ok) tls = true;
    }
    const id = identifyService({
      port: o.port,
      title: banner.title,
      serverHeader: banner.serverHeader,
      bodySnippet: `${banner.location || ''} ${banner.bodySnippet || ''}`,
    });
    const proto = tls ? 'https' : 'http';
    const url = (o.port === 80 && !tls) || (o.port === 443 && tls) ? `${proto}://${o.ip}` : `${proto}://${o.ip}:${o.port}`;
    discovered.push({
      ip: o.ip,
      port: o.port,
      url,
      title: banner.title || '',
      ...id,
    });
  });

  discovered.sort((a, b) => (ipToInt(a.ip) - ipToInt(b.ip)) || (a.port - b.port));
  return { subnet: cidr, hostsScanned: ips.length, hostsUp, durationMs: Date.now() - t0, discovered };
}
