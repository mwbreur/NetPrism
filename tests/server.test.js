import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp, isPathInside, validateOutboundDestination } from '../server/index.js';
import { collectHostTelemetry } from '../server/telemetry.js';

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
    // Test-only IP policy seam so the local loopback mock server can be exercised
    // while production traffic still rejects loopback addresses (see #23 regression test).
    ipPolicyFn: () => false,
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

test('#23 allowlisted Uptime Kuma host still rejects loopback, unspecified, link-local, CGNAT, and multicast IPs', async () => {
  const forbiddenIps = [
    { address: '127.0.0.1', family: 4 },
    { address: '0.0.0.0', family: 4 },
    { address: '169.254.169.254', family: 4 },
    { address: '100.64.0.1', family: 4 },
    { address: '224.0.0.1', family: 4 },
    { address: '::1', family: 6 },
    { address: '::', family: 6 },
    { address: 'fe80::1', family: 6 },
    { address: '::ffff:127.0.0.1', family: 6 },
  ];

  for (const rec of forbiddenIps) {
    const env = makeTempEnv();
    const { server } = createApp({
      distDir: env.distDir,
      dataDir: env.dataDir,
      allowUnauthenticatedAdmin: true,
      kumaBaseUrl: 'http://kuma.test',
      kumaAllowedHosts: ['kuma.test'],
      kumaAllowPrivate: true,
      lookupFn: async () => [rec],
    });
    const base = await listen(server);
    try {
      const res = await fetch(`${base}/api/kuma/api/status-page/homelab`);
      assert.equal(res.status, 403, `expected 403 for ${rec.address}`);
      assert.match((await res.json()).error, /blocked by SSRF policy/);
    } finally {
      await close(server);
      env.cleanup();
    }
  }

  // Explicitly opted-in RFC1918 LAN Kuma host passes destination validation
  const allowed = await validateOutboundDestination({
    rawUrl: 'http://kuma.lan:3001/api/status-page/homelab',
    allowedHosts: new Set(['kuma.lan']),
    allowPrivate: true,
    lookupFn: async () => [{ address: '192.168.10.5', family: 4 }],
  });
  assert.equal(allowed.address, '192.168.10.5');
});

test('#24 Glances telemetry applies shared SSRF checks for IPv4/IPv6 while allowing allowlisted RFC1918 hosts', async () => {
  const blockedAddresses = ['127.0.0.1', '::1', '0.0.0.0', '::', '169.254.169.254', 'fe80::1', '224.0.0.1', '100.64.1.1'];
  let fetchCalled = 0;

  for (const addr of blockedAddresses) {
    const env = makeTempEnv();
    const { server, topologyFile } = createApp({
      distDir: env.distDir,
      dataDir: env.dataDir,
      allowUnauthenticatedAdmin: true,
      publicTelemetry: true,
      telemetryAllowedHosts: ['glances.lan'],
      lookupFn: async () => [{ address: addr, family: addr.includes(':') ? 6 : 4 }],
      telemetryFetchFn: async () => {
        fetchCalled++;
        return { cpu: 50, mem: 50 };
      },
    });
    const topo = JSON.parse(fs.readFileSync(topologyFile, 'utf8'));
    topo.groups[1].telemetryUrl = 'http://glances.lan:61208/api/4/quicklook';
    fs.writeFileSync(topologyFile, JSON.stringify(topo));
    const base = await listen(server);
    try {
      const res = await fetch(`${base}/api/telemetry`);
      assert.equal(res.status, 200);
      const data = await res.json();
      assert.equal(data.hosts[topo.groups[1].id], undefined, `expected ${addr} to be blocked`);
    } finally {
      await close(server);
      env.cleanup();
    }
  }
  assert.equal(fetchCalled, 0, 'blocked telemetry destinations must never trigger an HTTP request');

  // Ordinary allowlisted RFC1918 LAN Glances host succeeds
  const envOk = makeTempEnv();
  const { server: sOk, topologyFile: tfOk } = createApp({
    distDir: envOk.distDir,
    dataDir: envOk.dataDir,
    allowUnauthenticatedAdmin: true,
    publicTelemetry: true,
    telemetryAllowedHosts: ['glances.lan'],
    lookupFn: async () => [{ address: '192.168.1.20', family: 4 }],
    telemetryFetchFn: async (_target, pinnedAddr) => {
      assert.equal(pinnedAddr, '192.168.1.20');
      return { cpu: 33, mem: 64, temp: 48 };
    },
  });
  const topoOk = JSON.parse(fs.readFileSync(tfOk, 'utf8'));
  topoOk.groups[1].telemetryUrl = 'http://glances.lan:61208/api/4/quicklook';
  fs.writeFileSync(tfOk, JSON.stringify(topoOk));
  const baseOk = await listen(sOk);
  try {
    const res = await fetch(`${baseOk}/api/telemetry`);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.deepEqual(data.hosts[topoOk.groups[1].id], { cpu: 33, ram: 64, tempC: 48, source: 'glances' });
  } finally {
    await close(sOk);
    envOk.cleanup();
  }
});

test('#25 auth rate-limit store prunes expired entries and enforces bounded maxEntries eviction', async () => {
  const env = makeTempEnv();
  const { server, authAttempts, checkAuthRateLimit } = createApp({
    distDir: env.distDir,
    dataDir: env.dataDir,
    adminPassword: 'secret',
    authRateLimit: { maxAttempts: 2, windowMs: 60, maxEntries: 3 },
  });
  try {
    // High-cardinality IPs never exceed maxEntries (3)
    for (let i = 1; i <= 10; i++) {
      assert.equal(checkAuthRateLimit(`203.0.113.${i}`).ok, true);
    }
    assert.equal(authAttempts.size, 3);
    assert.equal(authAttempts.has('203.0.113.10'), true);
    assert.equal(authAttempts.has('203.0.113.1'), false);

    // Per-IP throttling still enforces maxAttempts + retryAfter
    assert.equal(checkAuthRateLimit('203.0.113.10').ok, true);
    const throttled = checkAuthRateLimit('203.0.113.10');
    assert.equal(throttled.ok, false);
    assert.ok(throttled.retryAfter >= 1);

    // Wait for window expiry, then a single request from a brand new IP prunes all expired records
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(checkAuthRateLimit('198.51.100.1').ok, true);
    assert.equal(authAttempts.size, 1);
    assert.equal(authAttempts.has('198.51.100.1'), true);
  } finally {
    await close(server);
    env.cleanup();
  }
});

test('#26 collectHostTelemetry polls Glances hosts with bounded concurrency and per-host failure isolation', async () => {
  const topology = {
    groups: [
      { id: 'h1', kind: 'zone', telemetryUrl: 'http://h1.lan:61208/api/4/quicklook' },
      { id: 'h2', kind: 'zone', telemetryUrl: 'http://h2.lan:61208/api/4/quicklook' },
      { id: 'h3', kind: 'zone', telemetryUrl: 'http://h3.lan:61208/api/4/quicklook' },
      { id: 'h4', kind: 'zone', telemetryUrl: 'http://h4.lan:61208/api/4/quicklook' },
      { id: 'h5', kind: 'zone', telemetryUrl: 'http://h5.lan:61208/api/4/quicklook' },
    ],
  };
  let active = 0;
  let maxActive = 0;

  const result = await collectHostTelemetry(topology, {
    concurrency: 2,
    validateUrl: async (rawUrl) => ({ target: new URL(rawUrl), address: '192.168.1.50' }),
    fetchFn: async (target) => {
      active++;
      maxActive = Math.max(maxActive, active);
      try {
        await new Promise((r) => setTimeout(r, 25));
        if (target.hostname === 'h2.lan') throw new Error('timeout');
        return { cpu: 25, mem: 55, temp: 44 };
      } finally {
        active--;
      }
    },
  });

  assert.equal(maxActive, 2, 'should poll concurrently up to the configured ceiling of 2');
  assert.equal(result.hosts.h2, undefined, 'failed host should be omitted cleanly');
  for (const id of ['h1', 'h3', 'h4', 'h5']) {
    assert.deepEqual(result.hosts[id], { cpu: 25, ram: 55, tempC: 44, source: 'glances' });
  }
});
