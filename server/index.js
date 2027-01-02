import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns/promises';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { scanSubnet, detectDefaultSubnet } from './scanner.js';
import { isDockerAvailable, discoverDocker, DEFAULT_DOCKER_SOCKET } from './docker.js';
import { collectHostTelemetry } from './telemetry.js';
import { evaluateDataDir } from './startup-check.js';
import { TelemetryHistoryStore, AlertEngine } from './telemetry-history.js';
import { SnmpMonitor } from './snmp.js';
import { AssistantService } from './assistant.js';
import { validateTopology } from '../src/schema.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
export const APP_VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

const KUMA_ALLOWED_PATH = /^\/api\/status-page\/(?:heartbeat\/)?[a-zA-Z0-9_-]+$/;

class HttpError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

export function isPathInside(baseDir, candidatePath) {
  const rel = path.relative(baseDir, candidatePath);
  return rel !== '' ? rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel) : true;
}

export function isBlockedIp(ip, { allowPrivate = false } = {}) {
  const v = net.isIP(ip);
  if (v === 4) {
    const parts = ip.split('.').map(Number);
    const [a, b] = parts;
    // Always block loopback, unspecified, link-local / cloud metadata, CGNAT, multicast
    if (a === 0 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    // RFC1918 private ranges
    if (!allowPrivate && (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168))) {
      return true;
    }
    return false;
  }
  if (v === 6) {
    const lower = ip.toLowerCase();
    if (lower === '::' || lower === '::1') return true;
    if (lower.startsWith('fe80:') || lower.startsWith('ff')) return true;
    if (lower.startsWith('::ffff:')) {
      return isBlockedIp(lower.slice(7), { allowPrivate });
    }
    if (!allowPrivate && (lower.startsWith('fc') || lower.startsWith('fd'))) return true;
    return false;
  }
  return true;
}

export function isPrivateNetworkIp(ip) {
  const version = net.isIP(ip);
  if (version === 4) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  }
  if (version === 6) {
    const lower = ip.toLowerCase();
    if (lower.startsWith('::ffff:')) return isPrivateNetworkIp(lower.slice(7));
    return lower.startsWith('fc') || lower.startsWith('fd');
  }
  return false;
}

export async function validateOutboundDestination({
  rawUrl,
  allowedHosts,
  allowPrivate = false,
  lookupFn = (host) => dns.lookup(host, { all: true }),
  ipPolicyFn = isBlockedIp,
  label = 'Target',
  privateOptInHint = '',
}) {
  let target;
  try {
    target = new URL(rawUrl);
  } catch {
    throw new HttpError(400, `Invalid ${label} URL`);
  }
  if (target.protocol !== 'http:' && target.protocol !== 'https:') {
    throw new HttpError(400, `${label} URL must use http or https`);
  }
  const rawHost = target.hostname.toLowerCase();
  const hostname = rawHost.startsWith('[') && rawHost.endsWith(']') ? rawHost.slice(1, -1) : rawHost;
  if (!allowedHosts.has(hostname) && !allowedHosts.has(rawHost)) {
    throw new HttpError(403, `Host "${hostname}" is not in allowlist`);
  }

  let records;
  if (net.isIP(hostname)) {
    records = [{ address: hostname }];
  } else {
    try {
      records = await lookupFn(hostname);
    } catch {
      throw new HttpError(502, `Failed to resolve host "${hostname}"`);
    }
  }
  if (!records || !records.length) {
    throw new HttpError(502, `No DNS records for "${hostname}"`);
  }
  for (const r of records) {
    if (!net.isIP(r.address)) {
      throw new HttpError(403, `${label} hostname resolved to an invalid IP address`);
    }
    if (!allowPrivate && isPrivateNetworkIp(r.address)) {
      throw new HttpError(403, privateOptInHint || `Private network address "${r.address}" is not permitted`);
    }
    if (ipPolicyFn(r.address, { allowPrivate })) {
      throw new HttpError(403, `Resolved address "${r.address}" is blocked by SSRF policy`);
    }
  }
  return { target, address: records[0].address };
}

export function createApp(options = {}) {
  const distDir = path.resolve(options.distDir || process.env.DIST_DIR || path.join(ROOT, 'dist'));
  const dataDir = path.resolve(options.dataDir || process.env.DATA_DIR || path.join(ROOT, 'data'));
  const topologyFile = path.join(dataDir, 'topology.json');
  const starterFile =
    options.starterFile ||
    (fs.existsSync(path.join(distDir, 'topology.json'))
      ? path.join(distDir, 'topology.json')
      : path.join(ROOT, 'public', 'topology.json'));

  const adminPassword = options.adminPassword ?? (process.env.ADMIN_PASSWORD || '');
  const allowUnauthAdmin =
    options.allowUnauthenticatedAdmin ?? process.env.ALLOW_UNAUTHENTICATED_ADMIN === 'true';
  const scannerEnabled = options.scannerEnabled ?? process.env.DISABLE_SCANNER !== 'true';
  const defaultSubnet = options.defaultSubnet || process.env.DEFAULT_SUBNET || detectDefaultSubnet();
  const maxBodyBytes = options.maxBodyBytes ?? 2 * 1024 * 1024;
  const bodyTimeoutMs = options.bodyTimeoutMs ?? 15000;
  const tokenTtlMs = options.tokenTtlMs ?? 12 * 60 * 60 * 1000;
  const authRateLimit = {
    maxAttempts: options.authRateLimit?.maxAttempts ?? 10,
    windowMs: options.authRateLimit?.windowMs ?? 60 * 1000,
    maxEntries: options.authRateLimit?.maxEntries ?? 1000,
  };

  const kumaBaseUrlEnv = (options.kumaBaseUrl ?? process.env.KUMA_BASE_URL ?? '').trim().replace(/\/$/, '');
  const kumaAllowedHosts = new Set(
    String(options.kumaAllowedHosts ?? process.env.KUMA_ALLOWED_HOSTS ?? '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
  );
  if (kumaBaseUrlEnv) {
    try {
      kumaAllowedHosts.add(new URL(kumaBaseUrlEnv).hostname.toLowerCase());
    } catch {
      /* ignore invalid env URL; will fail closed on proxy call */
    }
  }
  const kumaAllowPrivate = options.kumaAllowPrivate ?? process.env.KUMA_ALLOW_PRIVATE === 'true';
  const kumaCaCertPath = options.kumaCaCert ?? process.env.KUMA_CA_CERT ?? '';
  const kumaCa = kumaCaCertPath && fs.existsSync(kumaCaCertPath) ? fs.readFileSync(kumaCaCertPath) : undefined;
  const lookupFn = options.lookupFn || ((host) => dns.lookup(host, { all: true }));
  const ipPolicyFn = options.ipPolicyFn || isBlockedIp;
  const telemetryFetchFn = options.telemetryFetchFn;
  const telemetryConcurrency = options.telemetryConcurrency ?? 4;
  const scanFn = options.scanFn || scanSubnet;
  const dockerSocket = options.dockerSocket || DEFAULT_DOCKER_SOCKET;
  const dockerDiscoverFn = options.dockerDiscoverFn || discoverDocker;
  const localTelemetryGroup = options.localTelemetryGroup ?? (process.env.LOCAL_TELEMETRY_GROUP || '');
  const publicTelemetry = options.publicTelemetry ?? process.env.PUBLIC_TELEMETRY === 'true';
  const telemetryAllowedHosts = new Set(
    String(options.telemetryAllowedHosts ?? process.env.TELEMETRY_ALLOWED_HOSTS ?? '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
  );

  // Optional #27: Historical host telemetry & outage alerts (disabled by default)
  const telemetryHistoryEnabled =
    options.telemetryHistoryEnabled ?? process.env.TELEMETRY_HISTORY_ENABLED === 'true';
  const telemetryHistory = telemetryHistoryEnabled
    ? new TelemetryHistoryStore({
        filePath: options.telemetryHistoryFile ?? path.join(dataDir, 'telemetry-history.json'),
        maxAgeMs: options.telemetryHistoryMaxAgeMs,
        maxSamplesPerHost: options.telemetryHistoryMaxSamples,
        minSampleIntervalMs: options.telemetryHistoryIntervalMs ?? 60_000,
      })
    : null;

  const alertWebhookUrl = String(options.alertWebhookUrl ?? process.env.ALERT_WEBHOOK_URL ?? '').trim();
  const alertAllowedHosts = new Set(
    String(options.alertAllowedHosts ?? process.env.ALERT_ALLOWED_HOSTS ?? '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
  );
  if (alertWebhookUrl) {
    try {
      alertAllowedHosts.add(new URL(alertWebhookUrl).hostname.toLowerCase());
    } catch {
      /* ignore invalid URL */
    }
  }
  const alertsEnabled =
    options.alertsEnabled ?? (process.env.ALERTS_ENABLED === 'true' || Boolean(alertWebhookUrl));
  const alertEngine = new AlertEngine({
    enabled: alertsEnabled,
    thresholds: options.alertThresholds || {
      cpuHigh: Number(process.env.ALERT_CPU_HIGH || 90),
      ramHigh: Number(process.env.ALERT_RAM_HIGH || 90),
      tempHigh: Number(process.env.ALERT_TEMP_HIGH || 80),
    },
    cooldownMs: options.alertCooldownMs ?? Number(process.env.ALERT_COOLDOWN_MS || 5 * 60 * 1000),
    webhookUrl: alertWebhookUrl,
    webhookFormat: options.alertWebhookFormat ?? process.env.ALERT_WEBHOOK_FORMAT ?? 'generic',
    validateWebhookUrl: (rawUrl) =>
      validateOutboundDestination({
        rawUrl,
        allowedHosts: alertAllowedHosts,
        allowPrivate: options.alertAllowPrivate ?? process.env.ALERT_ALLOW_PRIVATE === 'true',
        lookupFn,
        ipPolicyFn,
        label: 'Alert webhook',
      }),
    deliverFn: options.alertDeliverFn,
  });

  // Optional #28: Read-only SNMPv3 monitoring (disabled by default; credentials server-side only)
  const snmpEnabled = options.snmpEnabled ?? process.env.SNMP_ENABLED === 'true';
  const snmpMonitor = new SnmpMonitor({
    enabled: snmpEnabled,
    devices: options.snmpDevices || [],
    devicesFile: options.snmpDevicesFile ?? path.join(dataDir, 'snmp-devices.json'),
    concurrency: options.snmpConcurrency ?? 4,
    timeoutMs: options.snmpTimeoutMs ?? 3000,
    transport: options.snmpTransport,
  });

  // Optional #29: Approval-based AI setup assistant (disabled by default; deterministic diagnostics always available)
  const assistant = new AssistantService({
    enabled: options.assistantEnabled ?? process.env.AI_ASSISTANT_ENABLED === 'true',
    providerUrl: options.assistantProviderUrl ?? process.env.AI_PROVIDER_URL ?? '',
    providerApiKey: options.assistantApiKey ?? process.env.AI_PROVIDER_API_KEY ?? '',
    model: options.assistantModel ?? process.env.AI_MODEL ?? 'llama3.2',
    timeoutMs: options.assistantTimeoutMs ?? Number(process.env.AI_TIMEOUT_MS || 15000),
    maxTokens: options.assistantMaxTokens ?? Number(process.env.AI_MAX_TOKENS || 512),
    auditFile: options.assistantAuditFile ?? path.join(dataDir, 'assistant-audit.jsonl'),
    fetchFn: options.assistantFetchFn,
  });

  const tokens = new Map(); // token -> expiresAt
  const authAttempts = new Map(); // ip -> { count, resetAt }

  function ensureTopologyFile() {
    fs.mkdirSync(dataDir, { recursive: true });
    if (!fs.existsSync(topologyFile)) {
      fs.copyFileSync(starterFile, topologyFile);
    }
  }

  function readTopology() {
    ensureTopologyFile();
    return JSON.parse(fs.readFileSync(topologyFile, 'utf8'));
  }

  function writeTopology(data) {
    fs.mkdirSync(dataDir, { recursive: true });
    const tmp = `${topologyFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmp, topologyFile);
  }

  function pruneTokens() {
    const now = Date.now();
    for (const [tok, exp] of tokens) {
      if (exp <= now) tokens.delete(tok);
    }
  }

  function checkAdminAccess(req) {
    if (!adminPassword) {
      if (allowUnauthAdmin) return { allowed: true };
      return {
        allowed: false,
        status: 403,
        error: 'Admin writes and scans are disabled until ADMIN_PASSWORD is set (or set ALLOW_UNAUTHENTICATED_ADMIN=true for trusted LANs).',
      };
    }
    pruneTokens();
    const tok = req.headers['x-admin-token'];
    if (typeof tok === 'string' && tokens.has(tok)) return { allowed: true };
    return { allowed: false, status: 401, error: 'Admin authentication required' };
  }

  function pruneAuthAttempts(now = Date.now()) {
    for (const [k, rec] of authAttempts) {
      if (rec.resetAt <= now) authAttempts.delete(k);
    }
  }

  function checkAuthRateLimit(ip) {
    const now = Date.now();
    pruneAuthAttempts(now);
    const rec = authAttempts.get(ip);
    if (!rec || rec.resetAt <= now) {
      if (!authAttempts.has(ip) && authAttempts.size >= authRateLimit.maxEntries) {
        const oldestKey = authAttempts.keys().next().value;
        if (oldestKey !== undefined) authAttempts.delete(oldestKey);
      }
      authAttempts.set(ip, { count: 1, resetAt: now + authRateLimit.windowMs });
      return { ok: true };
    }
    rec.count++;
    if (rec.count > authRateLimit.maxAttempts) {
      return { ok: false, retryAfter: Math.ceil((rec.resetAt - now) / 1000) };
    }
    return { ok: true };
  }

  function sendJson(res, status, obj, extraHeaders = {}) {
    if (res.writableEnded) return;
    const body = JSON.stringify(obj);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...extraHeaders,
    });
    res.end(body);
  }

  function readBody(req, limit = maxBodyBytes) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let total = 0;
      let settled = false;

      const finishErr = (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        req.removeListener('data', onData);
        req.removeListener('end', onEnd);
        req.removeListener('error', onError);
        // Stop retaining data immediately and stop reading oversized streams
        req.pause();
        reject(err);
      };

      const onData = (chunk) => {
        if (settled) return;
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        total += buf.length;
        if (total > limit) {
          chunks.length = 0;
          finishErr(new HttpError(413, 'Request body too large'));
          return;
        }
        chunks.push(buf);
      };

      const onEnd = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(Buffer.concat(chunks).toString('utf8'));
      };

      const onError = (err) => finishErr(err);

      const timer = setTimeout(() => {
        finishErr(new HttpError(408, 'Request body receive timeout'));
      }, bodyTimeoutMs);

      req.on('data', onData);
      req.on('end', onEnd);
      req.on('error', onError);
    });
  }

  async function validateKumaTarget(baseStr, subPath) {
    if (!KUMA_ALLOWED_PATH.test(subPath)) {
      throw new HttpError(400, 'Disallowed Uptime Kuma API path');
    }
    if (!baseStr) {
      throw new HttpError(502, 'Uptime Kuma URL is not configured');
    }
    try {
      return await validateOutboundDestination({
        rawUrl: `${baseStr}${subPath}`,
        allowedHosts: kumaAllowedHosts,
        allowPrivate: kumaAllowPrivate,
        lookupFn,
        ipPolicyFn,
        label: 'Uptime Kuma',
        privateOptInHint: 'Private network targets require KUMA_ALLOW_PRIVATE=true',
      });
    } catch (err) {
      if (err instanceof HttpError && err.status === 403 && err.message.includes('not in allowlist')) {
        const host = err.message.match(/"([^"]+)"/)?.[1] || '';
        throw new HttpError(403, `Host "${host}" is not in KUMA_BASE_URL or KUMA_ALLOWED_HOSTS`);
      }
      throw err;
    }
  }

  async function proxyKuma(req, res, subPath) {
    const topo = readTopology();
    const base = kumaBaseUrlEnv || String(topo.statusConfig?.kumaBaseUrl || '').trim().replace(/\/$/, '');
    const { target, address } = await validateKumaTarget(base, subPath);
    const mod = target.protocol === 'https:' ? https : http;
    const pinnedLookup = (_hostname, lookupOptions, callback) => {
      const family = net.isIP(address);
      if (lookupOptions?.all) callback(null, [{ address, family }]);
      else callback(null, address, family);
    };
    const reqOpts = {
      method: 'GET',
      timeout: 6000,
      headers: { Accept: 'application/json' },
      lookup: pinnedLookup,
      ...(target.protocol === 'https:'
        ? {
            rejectUnauthorized: true,
            ...(net.isIP(target.hostname) ? {} : { servername: target.hostname }),
            ...(kumaCa ? { ca: kumaCa } : {}),
          }
        : {}),
    };
    const up = mod.request(target, reqOpts, (upRes) => {
      // Never follow redirects automatically; reject redirects to prevent SSRF pivot
      if (upRes.statusCode >= 300 && upRes.statusCode < 400) {
        upRes.resume();
        sendJson(res, 502, { error: 'Upstream Uptime Kuma redirect rejected' });
        return;
      }
      res.writeHead(upRes.statusCode || 502, {
        'Content-Type': upRes.headers['content-type'] || 'application/json',
        'Cache-Control': 'no-store',
      });
      upRes.pipe(res);
    });
    up.on('timeout', () => {
      up.destroy();
      if (!res.headersSent) sendJson(res, 504, { error: 'Uptime Kuma timed out' });
    });
    up.on('error', (err) => {
      if (!res.headersSent) sendJson(res, 502, { error: err.message });
    });
    up.end();
  }

  function serveStatic(req, res, pathname) {
    if (pathname.includes('\0')) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }
    if (!fs.existsSync(distDir)) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    const realDist = fs.realpathSync(distDir);
    const rel = pathname === '/' ? '/index.html' : pathname;
    const candidate = path.resolve(realDist, `.${rel}`);
    if (!isPathInside(realDist, candidate)) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }
    let file = candidate;
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) {
      file = path.join(file, 'index.html');
    }
    if (!fs.existsSync(file)) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    const realFile = fs.realpathSync(file);
    if (!isPathInside(realDist, realFile)) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }
    const ext = path.extname(realFile).toLowerCase();
    const mime = MIME[ext];
    if (!mime) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }
    res.writeHead(200, {
      'Content-Type': mime,
      'Cache-Control': ext === '.html' || ext === '.json' ? 'no-cache' : 'public, max-age=31536000, immutable',
    });
    fs.createReadStream(realFile).pipe(res);
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      let pathname;
      try {
        pathname = decodeURIComponent(url.pathname);
      } catch {
        throw new HttpError(400, 'Malformed URL encoding');
      }

      if (pathname === '/api/info' && req.method === 'GET') {
        const access = checkAdminAccess(req);
        return sendJson(res, 200, {
          version: APP_VERSION,
          scanner: scannerEnabled,
          docker: isDockerAvailable(dockerSocket),
          telemetry: publicTelemetry || access.allowed,
          publicTelemetry,
          authRequired: Boolean(adminPassword) || !allowUnauthAdmin,
          authConfigured: Boolean(adminPassword),
          unauthenticatedAdmin: !adminPassword && allowUnauthAdmin,
          authenticated: access.allowed,
          defaultSubnet,
          telemetryHistory: Boolean(telemetryHistory),
          alerts: alertEngine.configured,
          snmp: snmpMonitor.enabled,
          assistant: assistant.enabled,
        });
      }

      if (pathname === '/api/auth' && req.method === 'POST') {
        if (!adminPassword) {
          throw new HttpError(403, 'ADMIN_PASSWORD is not configured on the server');
        }
        const clientIp = req.socket?.remoteAddress || 'unknown';
        const rl = checkAuthRateLimit(clientIp);
        if (!rl.ok) {
          return sendJson(res, 429, { error: 'Too many login attempts. Try again later.' }, { 'Retry-After': String(rl.retryAfter) });
        }
        const raw = await readBody(req, 16 * 1024);
        let parsed;
        try {
          parsed = JSON.parse(raw || '{}');
        } catch {
          throw new HttpError(400, 'Invalid JSON body');
        }
        const a = Buffer.from(String(parsed.password || ''));
        const b = Buffer.from(adminPassword);
        if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
          return sendJson(res, 401, { error: 'Invalid password' });
        }
        const token = crypto.randomBytes(24).toString('hex');
        tokens.set(token, Date.now() + tokenTtlMs);
        return sendJson(res, 200, { token, expiresInMs: tokenTtlMs });
      }

      if (pathname === '/api/logout' && req.method === 'POST') {
        const tok = req.headers['x-admin-token'];
        if (typeof tok === 'string') tokens.delete(tok);
        return sendJson(res, 200, { ok: true });
      }

      if (pathname === '/api/topology' && req.method === 'GET') {
        return sendJson(res, 200, readTopology());
      }

      if (pathname === '/api/topology' && req.method === 'PUT') {
        const access = checkAdminAccess(req);
        if (!access.allowed) return sendJson(res, access.status, { error: access.error });
        const raw = await readBody(req);
        let parsed;
        try {
          parsed = JSON.parse(raw);
        } catch {
          throw new HttpError(400, 'Invalid JSON body');
        }
        const check = validateTopology(parsed);
        if (!check.ok) {
          return sendJson(res, 400, { error: 'Invalid topology schema', errors: check.errors });
        }
        writeTopology(check.topology);
        return sendJson(res, 200, { ok: true });
      }

      if (pathname === '/api/scan' && req.method === 'POST') {
        if (!scannerEnabled) return sendJson(res, 403, { error: 'Scanner disabled via DISABLE_SCANNER=true' });
        const access = checkAdminAccess(req);
        if (!access.allowed) return sendJson(res, access.status, { error: access.error });
        const raw = await readBody(req, 16 * 1024);
        let parsed;
        try {
          parsed = JSON.parse(raw || '{}');
        } catch {
          throw new HttpError(400, 'Invalid JSON body');
        }
        const result = await scanFn(parsed.subnet || defaultSubnet);
        return sendJson(res, 200, result);
      }

      if (pathname === '/api/discover/docker' && req.method === 'POST') {
        const access = checkAdminAccess(req);
        if (!access.allowed) return sendJson(res, access.status, { error: access.error });
        const raw = await readBody(req, 16 * 1024);
        let parsed;
        try {
          parsed = JSON.parse(raw || '{}');
        } catch {
          throw new HttpError(400, 'Invalid JSON body');
        }
        const hostIp = String(parsed.hostIp || '127.0.0.1').trim() || '127.0.0.1';
        const result = await dockerDiscoverFn({ socketPath: dockerSocket, hostIp });
        return sendJson(res, 200, result);
      }

      if (pathname === '/api/telemetry' && req.method === 'GET') {
        if (!publicTelemetry) {
          const access = checkAdminAccess(req);
          if (!access.allowed) return sendJson(res, access.status, { error: access.error });
        }
        const topo = readTopology();
        const validateTelemetryUrl = (rawUrl) =>
          validateOutboundDestination({
            rawUrl,
            allowedHosts: telemetryAllowedHosts,
            allowPrivate: true,
            lookupFn,
            ipPolicyFn,
            label: 'Telemetry',
          });
        const data = await collectHostTelemetry(topo, {
          localGroupId: localTelemetryGroup,
          validateUrl: validateTelemetryUrl,
          fetchFn: telemetryFetchFn,
          concurrency: telemetryConcurrency,
        });
        if (telemetryHistory) telemetryHistory.record(data.hosts, data.timestamp);
        if (alertEngine.configured) {
          const expected = (topo.groups || [])
            .filter((g) => g.kind === 'zone' && (g.telemetryUrl || (localTelemetryGroup && g.id === localTelemetryGroup)))
            .map((g) => g.id);
          await alertEngine.evaluate(data.hosts, { expectedGroupIds: expected, now: data.timestamp });
        }
        return sendJson(res, 200, data);
      }

      if (pathname === '/api/telemetry/history' && req.method === 'GET') {
        if (!publicTelemetry) {
          const access = checkAdminAccess(req);
          if (!access.allowed) return sendJson(res, access.status, { error: access.error });
        }
        if (!telemetryHistory) {
          return sendJson(res, 200, { enabled: false, samples: [], stats: {} });
        }
        const groupId = String(url.searchParams.get('group') || '').trim();
        const range = String(url.searchParams.get('range') || '1h').trim();
        if (!groupId) throw new HttpError(400, 'Query parameter "group" is required');
        return sendJson(res, 200, { enabled: true, ...telemetryHistory.query(groupId, range) });
      }

      if (pathname === '/api/alerts' && req.method === 'GET') {
        const access = checkAdminAccess(req);
        if (!access.allowed) return sendJson(res, access.status, { error: access.error });
        return sendJson(res, 200, alertEngine.getSummary());
      }

      if (pathname === '/api/snmp' && req.method === 'GET') {
        if (!publicTelemetry) {
          const access = checkAdminAccess(req);
          if (!access.allowed) return sendJson(res, access.status, { error: access.error });
        }
        const data = await snmpMonitor.pollAll();
        return sendJson(res, 200, data);
      }

      if (pathname === '/api/assistant/status' && req.method === 'GET') {
        const access = checkAdminAccess(req);
        if (!access.allowed) return sendJson(res, access.status, { error: access.error });
        const topo = readTopology();
        return sendJson(
          res,
          200,
          assistant.getStatus(topo, {
            authRequired: Boolean(adminPassword) || !allowUnauthAdmin,
            authConfigured: Boolean(adminPassword),
          })
        );
      }

      if (pathname === '/api/assistant/ask' && req.method === 'POST') {
        const access = checkAdminAccess(req);
        if (!access.allowed) return sendJson(res, access.status, { error: access.error });
        const raw = await readBody(req, 32 * 1024);
        let parsed;
        try {
          parsed = JSON.parse(raw || '{}');
        } catch {
          throw new HttpError(400, 'Invalid JSON body');
        }
        const topo = readTopology();
        try {
          const reply = await assistant.ask(parsed.question, topo, {
            authRequired: Boolean(adminPassword) || !allowUnauthAdmin,
            authConfigured: Boolean(adminPassword),
          });
          return sendJson(res, 200, reply);
        } catch (err) {
          throw new HttpError(400, err.message);
        }
      }

      if (pathname === '/api/assistant/propose' && req.method === 'POST') {
        const access = checkAdminAccess(req);
        if (!access.allowed) return sendJson(res, access.status, { error: access.error });
        const raw = await readBody(req, 32 * 1024);
        let parsed;
        try {
          parsed = JSON.parse(raw || '{}');
        } catch {
          throw new HttpError(400, 'Invalid JSON body');
        }
        const topo = readTopology();
        try {
          const proposal = assistant.propose(topo, { action: parsed.action, args: parsed.args });
          return sendJson(res, 200, proposal);
        } catch (err) {
          throw new HttpError(400, err.message);
        }
      }

      if (pathname === '/api/assistant/apply' && req.method === 'POST') {
        const access = checkAdminAccess(req);
        if (!access.allowed) return sendJson(res, access.status, { error: access.error });
        const raw = await readBody(req, 16 * 1024);
        let parsed;
        try {
          parsed = JSON.parse(raw || '{}');
        } catch {
          throw new HttpError(400, 'Invalid JSON body');
        }
        const topo = readTopology();
        try {
          const applied = assistant.apply(
            topo,
            { proposalId: parsed.proposalId, planHash: parsed.planHash, confirm: parsed.confirm },
            (nextTopo) => writeTopology(nextTopo)
          );
          return sendJson(res, 200, applied);
        } catch (err) {
          throw new HttpError(400, err.message);
        }
      }

      if (pathname === '/api/assistant/rollback' && req.method === 'POST') {
        const access = checkAdminAccess(req);
        if (!access.allowed) return sendJson(res, access.status, { error: access.error });
        try {
          const rolled = assistant.rollback((prevTopo) => writeTopology(prevTopo));
          return sendJson(res, 200, rolled);
        } catch (err) {
          throw new HttpError(400, err.message);
        }
      }

      if (pathname.startsWith('/api/kuma/') && req.method === 'GET') {
        return await proxyKuma(req, res, pathname.slice('/api/kuma'.length));
      }

      serveStatic(req, res, pathname);
    } catch (err) {
      if (err instanceof HttpError) {
        const headers = err.status === 413 ? { Connection: 'close' } : {};
        sendJson(res, err.status, { error: err.message, ...err.extra }, headers);
        if (err.status === 413) req.destroy();
        return;
      }
      if (!res.headersSent) sendJson(res, 500, { error: err.message || 'Internal server error' });
    }
  });

  ensureTopologyFile();
  return { server, topologyFile, readTopology, authAttempts, checkAuthRateLimit, pruneAuthAttempts };
}

// Start directly when executed as main entry point
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const PORT = Number(process.env.PORT || 8080);
  const HOST = process.env.HOST || '0.0.0.0';
  // Boot-time DATA_DIR guard (#34): the image runs as uid 1000; a root-owned
  // volume from an older image must produce an actionable message, not a
  // mysterious failure on the first topology save.
  const dataDirForGuard = path.resolve(process.env.DATA_DIR || path.join(ROOT, 'data'));
  const writesEnabled =
    Boolean(process.env.ADMIN_PASSWORD) || process.env.ALLOW_UNAUTHENTICATED_ADMIN === 'true';
  const dirCheck = evaluateDataDir(dataDirForGuard, { writesEnabled });
  if (dirCheck.status === 'fail') {
    console.error(`[netprism] ${dirCheck.message}`);
    process.exit(1);
  }
  if (dirCheck.status === 'warn') {
    console.warn(`[netprism] WARNING — starting in degraded mode:\n${dirCheck.message}`);
  }
  const { server, topologyFile } = createApp();
  server.listen(PORT, HOST, () => {
    const authMode = process.env.ADMIN_PASSWORD
      ? 'enabled (ADMIN_PASSWORD)'
      : process.env.ALLOW_UNAUTHENTICATED_ADMIN === 'true'
        ? 'UNAUTHENTICATED (ALLOW_UNAUTHENTICATED_ADMIN=true)'
        : 'read-only / fail-closed (set ADMIN_PASSWORD to unlock writes & scanner)';
    console.log(`[netprism] Listening on http://${HOST}:${PORT}`);
    console.log(`[netprism] Topology file: ${topologyFile}`);
    console.log(`[netprism] Admin auth: ${authMode}`);
  });
}
