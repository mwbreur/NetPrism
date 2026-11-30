import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp, isPathInside } from '../server/index.js';

function makeTempEnv() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'homelab-test-'));
  const distDir = path.join(root, 'dist');
  const siblingDir = path.join(root, 'dist-backup');
  const dataDir = path.join(root, 'data');
  fs.mkdirSync(distDir, { recursive: true });
  fs.mkdirSync(siblingDir, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(distDir, 'index.html'), '<h1>OK</h1>');
  fs.writeFileSync(path.join(siblingDir, 'secret.txt'), 'TOP_SECRET');
  return { root, distDir, siblingDir, dataDir, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve(`http://127.0.0.1:${port}`);
    });
  });
}

function close(server) {
  return new Promise((resolve) => server.close(resolve));
}

function rawRequest(baseUrl, reqPath, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(baseUrl);
    const req = http.request({ hostname: u.hostname, port: u.port, path: reqPath, method, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

test('#1 fail-closed auth by default when ADMIN_PASSWORD is unset', async () => {
  const env = makeTempEnv();
  const { server } = createApp({ distDir: env.distDir, dataDir: env.dataDir, adminPassword: '', allowUnauthenticatedAdmin: false });
  const base = await listen(server);
  try {
    const getRes = await fetch(`${base}/api/topology`);
    assert.equal(getRes.status, 200);

    const putRes = await fetch(`${base}/api/topology`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ groups: [], services: [] }),
    });
    assert.equal(putRes.status, 403);

    const scanRes = await fetch(`${base}/api/scan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ subnet: '192.168.1.0/24' }),
    });
    assert.equal(scanRes.status, 403);
  } finally {
    await close(server);
    env.cleanup();
  }
});

test('#1 password auth, logout revocation, token expiry, and rate limiting', async () => {
  const env = makeTempEnv();
  const { server } = createApp({
    distDir: env.distDir,
    dataDir: env.dataDir,
    adminPassword: 's3cret-password',
    tokenTtlMs: 250,
    authRateLimit: { maxAttempts: 3, windowMs: 60000 },
    scanFn: async (subnet) => ({ subnet, hostsScanned: 1, hostsUp: 0, durationMs: 1, discovered: [] }),
  });
  const base = await listen(server);
  try {
    // Unauthenticated write -> 401
    const unauth = await fetch(`${base}/api/topology`, { method: 'PUT', body: '{}' });
    assert.equal(unauth.status, 401);

    // Valid login -> token works for scan
    const login = await fetch(`${base}/api/auth`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 's3cret-password' }),
    });
    assert.equal(login.status, 200);
    const { token } = await login.json();

    const scanOk = await fetch(`${base}/api/scan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Admin-Token': token },
      body: JSON.stringify({ subnet: '192.168.1.0/24' }),
    });
    assert.equal(scanOk.status, 200);

    // Logout revokes token
    await fetch(`${base}/api/logout`, { method: 'POST', headers: { 'X-Admin-Token': token } });
    const afterLogout = await fetch(`${base}/api/scan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Admin-Token': token },
      body: '{}',
    });
    assert.equal(afterLogout.status, 401);

    // Rate limit kicks in after maxAttempts (3 total attempts -> 4th is 429)
    await fetch(`${base}/api/auth`, { method: 'POST', body: JSON.stringify({ password: 'wrong' }) });
    await fetch(`${base}/api/auth`, { method: 'POST', body: JSON.stringify({ password: 'wrong' }) });
    const limited = await fetch(`${base}/api/auth`, { method: 'POST', body: JSON.stringify({ password: 'wrong' }) });
    assert.equal(limited.status, 429);
  } finally {
    await close(server);
    env.cleanup();
  }
});

test('#4 static-file path containment blocks traversal and sibling-prefix directories', async () => {
  const env = makeTempEnv();
  assert.equal(isPathInside(env.distDir, path.join(env.distDir, 'index.html')), true);
  assert.equal(isPathInside(env.distDir, path.join(env.siblingDir, 'secret.txt')), false);

  const { server } = createApp({ distDir: env.distDir, dataDir: env.dataDir, allowUnauthenticatedAdmin: true });
  const base = await listen(server);
  try {
    const ok = await rawRequest(base, '/index.html');
    assert.equal(ok.status, 200);
    assert.equal(ok.text, '<h1>OK</h1>');

    const traversal = await rawRequest(base, '/../dist-backup/secret.txt');
    assert.ok(traversal.status === 403 || traversal.status === 404);
    assert.ok(!traversal.text.includes('TOP_SECRET'));

    const encoded = await rawRequest(base, '/%2e%2e%2fdist-backup%2fsecret.txt');
    assert.equal(encoded.status, 403);
    assert.ok(!encoded.text.includes('TOP_SECRET'));
  } finally {
    await close(server);
    env.cleanup();
  }
});

test('#5 oversized request body returns 413 immediately and server stays healthy', async () => {
  const env = makeTempEnv();
  const { server } = createApp({
    distDir: env.distDir,
    dataDir: env.dataDir,
    allowUnauthenticatedAdmin: true,
    maxBodyBytes: 512,
  });
  const base = await listen(server);
  try {
    const big = 'x'.repeat(4096);
    const res = await fetch(`${base}/api/topology`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: big,
    });
    assert.equal(res.status, 413);

    // Server still responds normally afterwards
    const health = await fetch(`${base}/api/info`);
    assert.equal(health.status, 200);
  } finally {
    await close(server);
    env.cleanup();
  }
});

test('#6 malformed topology PUT returns 400 and preserves persisted data', async () => {
  const env = makeTempEnv();
  const { server, readTopology } = createApp({
    distDir: env.distDir,
    dataDir: env.dataDir,
    allowUnauthenticatedAdmin: true,
  });
  const base = await listen(server);
  try {
    const before = readTopology();
    const bad = await fetch(`${base}/api/topology`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ groups: [{}], services: [] }),
    });
    assert.equal(bad.status, 400);
    const body = await bad.json();
    assert.ok(Array.isArray(body.errors) && body.errors.length > 0);
    assert.deepEqual(readTopology(), before);
  } finally {
    await close(server);
    env.cleanup();
  }
});

test('#2 SSRF protection blocks disallowed hosts, metadata, paths, and redirects; allows allowlisted Kuma', async () => {
  // Mock Kuma server (returns 200 for /api/status-page/homelab and 302 for /api/status-page/redirect)
  const mockKuma = http.createServer((req, res) => {
    if (req.url === '/api/status-page/redirect') {
      res.writeHead(302, { Location: 'http://169.254.169.254/latest/meta-data/' });
      res.end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ publicGroupList: [] }));
  });
  const kumaUrl = await listen(mockKuma);

  const env = makeTempEnv();
  const mockPort = new URL(kumaUrl).port;
  const { server } = createApp({
    distDir: env.distDir,
    dataDir: env.dataDir,
    allowUnauthenticatedAdmin: true,
    kumaBaseUrl: `http://kuma.test:${mockPort}`,
    kumaAllowedHosts: ['kuma.test'],
    // The test hostname resolves to the local mock server; the proxy must pin this
    // validated address instead of asking the OS resolver a second time.
    lookupFn: async () => [{ address: '127.0.0.1', family: 4 }],
  });
  const base = await listen(server);
  try {
    // Disallowed path -> 400
    const badPath = await fetch(`${base}/api/kuma/dashboard`);
    assert.equal(badPath.status, 400);

    // Redirect rejected -> 502
    const redir = await fetch(`${base}/api/kuma/api/status-page/redirect`);
    assert.equal(redir.status, 502);

    // Valid allowlisted Kuma status-page request -> 200
    const ok = await fetch(`${base}/api/kuma/api/status-page/homelab`);
    assert.equal(ok.status, 200);
  } finally {
    await close(server);
    await close(mockKuma);
    env.cleanup();
  }

  // Separate server without KUMA_BASE_URL / KUMA_ALLOWED_HOSTS rejects metadata/localhost
  const env2 = makeTempEnv();
  const { server: s2 } = createApp({
    distDir: env2.distDir,
    dataDir: env2.dataDir,
    allowUnauthenticatedAdmin: true,
  });
  const base2 = await listen(s2);
  try {
    const topo = await (await fetch(`${base2}/api/topology`)).json();
    topo.statusConfig.kumaBaseUrl = 'http://169.254.169.254';
    await fetch(`${base2}/api/topology`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(topo),
    });
    const blocked = await fetch(`${base2}/api/kuma/api/status-page/homelab`);
    assert.equal(blocked.status, 403);
  } finally {
    await close(s2);
    env2.cleanup();
  }
});


test('#2 private Kuma targets require explicit opt-in and an allowlisted hostname', async () => {
  const env = makeTempEnv();
  const { server } = createApp({
    distDir: env.distDir,
    dataDir: env.dataDir,
    allowUnauthenticatedAdmin: true,
    kumaBaseUrl: 'http://kuma.test',
    kumaAllowedHosts: ['kuma.test'],
    lookupFn: async () => [{ address: '192.168.10.5', family: 4 }],
  });
  const base = await listen(server);
  try {
    const blocked = await fetch(`${base}/api/kuma/api/status-page/homelab`);
    assert.equal(blocked.status, 403);
    assert.match((await blocked.json()).error, /KUMA_ALLOW_PRIVATE=true/);
  } finally {
    await close(server);
    env.cleanup();
  }

  // KUMA_ALLOW_PRIVATE is only an IP-range opt-in, not a way to disable hostname
  // allowlisting. A topology-supplied arbitrary host must still be rejected.
  const env2 = makeTempEnv();
  const { server: s2, topologyFile } = createApp({
    distDir: env2.distDir,
    dataDir: env2.dataDir,
    allowUnauthenticatedAdmin: true,
    kumaAllowPrivate: true,
    lookupFn: async () => {
      throw new Error('DNS should not be queried for a non-allowlisted host');
    },
  });
  const base2 = await listen(s2);
  try {
    const topology = JSON.parse(fs.readFileSync(topologyFile, 'utf8'));
    topology.statusConfig.kumaBaseUrl = 'http://untrusted.example';
    fs.writeFileSync(topologyFile, JSON.stringify(topology));
    const blocked = await fetch(`${base2}/api/kuma/api/status-page/homelab`);
    assert.equal(blocked.status, 403);
    assert.match((await blocked.json()).error, /KUMA_BASE_URL or KUMA_ALLOWED_HOSTS/);
  } finally {
    await close(s2);
    env2.cleanup();
  }
});
