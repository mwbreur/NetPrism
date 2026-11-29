import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { scanSubnet, detectDefaultSubnet } from './scanner.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DIST_DIR = process.env.DIST_DIR || path.join(ROOT, 'dist');
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, 'data');
const TOPOLOGY_FILE = path.join(DATA_DIR, 'topology.json');
const STARTER_FILE = fs.existsSync(path.join(DIST_DIR, 'topology.json'))
  ? path.join(DIST_DIR, 'topology.json')
  : path.join(ROOT, 'public', 'topology.json');

const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.HOST || '0.0.0.0';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const SCANNER_ENABLED = process.env.DISABLE_SCANNER !== 'true';
const DEFAULT_SUBNET = process.env.DEFAULT_SUBNET || detectDefaultSubnet();

const tokens = new Set();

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

function ensureTopologyFile() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(TOPOLOGY_FILE)) {
    fs.copyFileSync(STARTER_FILE, TOPOLOGY_FILE);
  }
}

function readTopology() {
  ensureTopologyFile();
  return JSON.parse(fs.readFileSync(TOPOLOGY_FILE, 'utf8'));
}

function writeTopology(data) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = `${TOPOLOGY_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, TOPOLOGY_FILE);
}

function isAuthed(req) {
  if (!ADMIN_PASSWORD) return true;
  const tok = req.headers['x-admin-token'];
  return typeof tok === 'string' && tokens.has(tok);
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

function readBody(req, limit = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > limit) reject(new Error('Request body too large'));
    });
    req.on('end', () => resolve(raw));
    req.on('error', reject);
  });
}

function proxyKuma(req, res, subPath) {
  const topo = readTopology();
  const base = String(topo.statusConfig?.kumaBaseUrl || '').trim().replace(/\/$/, '');
  if (!base || !/^https?:\/\//i.test(base)) {
    sendJson(res, 502, { error: 'kumaBaseUrl is not configured in topology.json' });
    return;
  }
  const target = new URL(`${base}${subPath}`);
  const mod = target.protocol === 'https:' ? https : http;
  const up = mod.request(
    target,
    { method: 'GET', timeout: 6000, rejectUnauthorized: false, headers: { Accept: 'application/json' } },
    (upRes) => {
      res.writeHead(upRes.statusCode || 502, {
        'Content-Type': upRes.headers['content-type'] || 'application/json',
        'Cache-Control': 'no-store',
      });
      upRes.pipe(res);
    }
  );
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
  const rel = pathname === '/' ? '/index.html' : pathname;
  const full = path.resolve(DIST_DIR, `.${rel}`);
  if (!full.startsWith(DIST_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  let file = full;
  if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
  if (!fs.existsSync(file)) {
    res.writeHead(404);
    res.end('Not found');
    return;
  }
  const ext = path.extname(file).toLowerCase();
  res.writeHead(200, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Cache-Control': ext === '.html' || ext === '.json' ? 'no-cache' : 'public, max-age=31536000, immutable',
  });
  fs.createReadStream(file).pipe(res);
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = decodeURIComponent(url.pathname);

    if (pathname === '/api/info' && req.method === 'GET') {
      return sendJson(res, 200, {
        version: '2.0.0',
        scanner: SCANNER_ENABLED,
        authRequired: Boolean(ADMIN_PASSWORD),
        authenticated: isAuthed(req),
        defaultSubnet: DEFAULT_SUBNET,
      });
    }

    if (pathname === '/api/auth' && req.method === 'POST') {
      const { password } = JSON.parse((await readBody(req)) || '{}');
      const a = Buffer.from(String(password || ''));
      const b = Buffer.from(ADMIN_PASSWORD);
      if (ADMIN_PASSWORD && (a.length !== b.length || !crypto.timingSafeEqual(a, b))) {
        return sendJson(res, 401, { error: 'Invalid password' });
      }
      const token = crypto.randomBytes(24).toString('hex');
      tokens.add(token);
      return sendJson(res, 200, { token });
    }

    if (pathname === '/api/topology' && req.method === 'GET') {
      return sendJson(res, 200, readTopology());
    }

    if (pathname === '/api/topology' && req.method === 'PUT') {
      if (!isAuthed(req)) return sendJson(res, 401, { error: 'Unauthorized' });
      const data = JSON.parse(await readBody(req));
      if (!data || !Array.isArray(data.groups) || !Array.isArray(data.services)) {
        return sendJson(res, 400, { error: 'Invalid topology payload' });
      }
      writeTopology(data);
      return sendJson(res, 200, { ok: true });
    }

    if (pathname === '/api/scan' && req.method === 'POST') {
      if (!SCANNER_ENABLED) return sendJson(res, 403, { error: 'Scanner disabled via DISABLE_SCANNER=true' });
      if (!isAuthed(req)) return sendJson(res, 401, { error: 'Unauthorized' });
      const { subnet } = JSON.parse((await readBody(req)) || '{}');
      const result = await scanSubnet(subnet || DEFAULT_SUBNET);
      return sendJson(res, 200, result);
    }

    if (pathname.startsWith('/api/kuma/') && req.method === 'GET') {
      return proxyKuma(req, res, pathname.slice('/api/kuma'.length) + url.search);
    }

    serveStatic(req, res, pathname);
  } catch (err) {
    if (!res.headersSent) sendJson(res, 500, { error: err.message || 'Internal server error' });
  }
});

ensureTopologyFile();
server.listen(PORT, HOST, () => {
  console.log(`[homelab-topology-3d] Listening on http://${HOST}:${PORT}`);
  console.log(`[homelab-topology-3d] Topology file: ${TOPOLOGY_FILE}`);
  console.log(`[homelab-topology-3d] LAN Scanner: ${SCANNER_ENABLED ? `enabled (default ${DEFAULT_SUBNET})` : 'disabled'}`);
  console.log(`[homelab-topology-3d] Admin lock: ${ADMIN_PASSWORD ? 'enabled' : 'disabled (set ADMIN_PASSWORD to enable)'}`);
});
