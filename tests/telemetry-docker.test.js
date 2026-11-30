import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseDockerContainers, selectPreferredPort } from '../server/docker.js';
import { computeCpuPercent, readLocalTelemetry, parseGlancesQuicklook } from '../server/telemetry.js';
import { createApp, APP_VERSION } from '../server/index.js';
import { escapeHtml, renderFocusBanner } from '../src/hud.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../package.json'), 'utf8'));

function makeTempEnv() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'homelab-t2-'));
  const distDir = path.join(root, 'dist');
  const dataDir = path.join(root, 'data');
  fs.mkdirSync(distDir, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });
  return { distDir, dataDir, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`));
  });
}

test('#10 selectPreferredPort prefers HTTPS/web ports over lowest port and ignores UDP', () => {
  assert.equal(
    selectPreferredPort([
      { PublicPort: 80, Type: 'tcp' },
      { PublicPort: 443, Type: 'tcp' },
      { PublicPort: 9443, Type: 'tcp' },
    ]),
    443
  );
  assert.equal(
    selectPreferredPort([
      { PublicPort: 80, Type: 'tcp' },
      { PublicPort: 9443, Type: 'tcp' },
    ]),
    9443
  );
  assert.equal(selectPreferredPort([{ PublicPort: 53, Type: 'udp' }]), null);
  assert.equal(selectPreferredPort([]), null);
});

test('#10 parseDockerContainers skips portless/UDP-only containers unless homelab.url is set', () => {
  const items = parseDockerContainers(
    [
      {
        Id: 'abc1',
        Names: ['/portainer'],
        Image: 'portainer/portainer-ce:latest',
        Ports: [
          { PublicPort: 8000, PrivatePort: 8000, Type: 'tcp' },
          { PublicPort: 9443, PrivatePort: 9443, Type: 'tcp' },
        ],
        Labels: {},
      },
      {
        Id: 'abc2',
        Names: ['/internal-db'],
        Image: 'postgres:16',
        Ports: [],
        Labels: {},
      },
      {
        Id: 'abc3',
        Names: ['/udp-dns'],
        Image: 'coredns/coredns',
        Ports: [{ PublicPort: 53, PrivatePort: 53, Type: 'udp' }],
        Labels: {},
      },
      {
        Id: 'abc4',
        Names: ['/proxied-app'],
        Image: 'myorg/app:1.0',
        Ports: [],
        Labels: { 'homelab.name': 'Proxied App', 'homelab.url': 'https://app.example.com' },
      },
    ],
    '192.168.1.10'
  );
  assert.equal(items.length, 2);
  assert.equal(items[0].name, 'Portainer');
  assert.equal(items[0].url, 'https://192.168.1.10:9443');
  assert.equal(items[1].name, 'Proxied App');
  assert.equal(items[1].url, 'https://app.example.com');
});

test('#11 computeCpuPercent computes exact 0%, 100%, and multi-core deltas', () => {
  const idlePrev = [{ times: { user: 100, nice: 0, sys: 50, idle: 1000, irq: 0 } }];
  const idleCurr = [{ times: { user: 100, nice: 0, sys: 50, idle: 2000, irq: 0 } }];
  assert.equal(computeCpuPercent(idlePrev, idleCurr), 0);

  const busyPrev = [{ times: { user: 100, nice: 0, sys: 50, idle: 1000, irq: 0 } }];
  const busyCurr = [{ times: { user: 900, nice: 0, sys: 250, idle: 1000, irq: 0 } }];
  assert.equal(computeCpuPercent(busyPrev, busyCurr), 100);

  // 2 cores: core 0 100% busy (1000 ticks), core 1 100% idle (1000 ticks) -> 50%
  const multiPrev = [
    { times: { user: 0, nice: 0, sys: 0, idle: 0, irq: 0 } },
    { times: { user: 0, nice: 0, sys: 0, idle: 0, irq: 0 } },
  ];
  const multiCurr = [
    { times: { user: 1000, nice: 0, sys: 0, idle: 0, irq: 0 } },
    { times: { user: 0, nice: 0, sys: 0, idle: 1000, irq: 0 } },
  ];
  assert.equal(computeCpuPercent(multiPrev, multiCurr), 50);

  const local = readLocalTelemetry();
  assert.ok(local.cpu >= 0 && local.cpu <= 100);
  assert.ok(local.ram >= 0 && local.ram <= 100);
  assert.deepEqual(parseGlancesQuicklook({ cpu: 0, mem: 42.4, temp: 50.6 }), {
    cpu: 0,
    ram: 42,
    tempC: 51,
    source: 'glances',
  });
});

test('#9 & #14 /api/telemetry requires auth by default, omits unconditional local, and /api/info matches package.json', async () => {
  const env = makeTempEnv();
  const { server } = createApp({
    distDir: env.distDir,
    dataDir: env.dataDir,
    adminPassword: 'secret',
    dockerDiscoverFn: async ({ hostIp }) => ({
      source: 'docker',
      hostIp,
      containersRunning: 1,
      durationMs: 2,
      discovered: [{ name: 'Portainer', ip: hostIp, port: 9443, url: `https://${hostIp}:9443` }],
    }),
  });
  const base = await listen(server);
  try {
    // #14 version alignment
    const info = await (await fetch(`${base}/api/info`)).json();
    assert.equal(info.version, pkg.version);
    assert.equal(APP_VERSION, pkg.version);

    // #9 anonymous telemetry rejected with 401
    const unauthTel = await fetch(`${base}/api/telemetry`);
    assert.equal(unauthTel.status, 401);

    // Login and verify telemetry returns empty hosts and NO top-level local field when unconfigured
    const { token } = await (
      await fetch(`${base}/api/auth`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: 'secret' }),
      })
    ).json();
    const authTel = await fetch(`${base}/api/telemetry`, { headers: { 'X-Admin-Token': token } });
    assert.equal(authTel.status, 200);
    const telData = await authTel.json();
    assert.equal('local' in telData, false);
    assert.deepEqual(telData.hosts, {});

    // Authenticated Docker discovery -> 200
    const ok = await fetch(`${base}/api/discover/docker`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Admin-Token': token },
      body: JSON.stringify({ hostIp: '192.168.1.10' }),
    });
    assert.equal(ok.status, 200);
  } finally {
    await new Promise((r) => server.close(r));
    env.cleanup();
  }
});

test('#15 escapeHtml and renderFocusBanner treat HTML/script service names as plain text', () => {
  const payload = '<img src=x onerror=alert(1)>';
  assert.equal(escapeHtml(payload), '&lt;img src=x onerror=alert(1)&gt;');

  // Minimal DOM stub to verify renderFocusBanner uses textContent only (never innerHTML)
  const makeNode = (tag) => ({
    tag,
    className: '',
    textContent: '',
    children: [],
    append(...kids) {
      this.children.push(...kids);
    },
  });
  globalThis.document = { createElement: (tag) => makeNode(tag) };
  try {
    const banner = makeNode('div');
    renderFocusBanner(banner, payload);
    const bold = banner.children.find((c) => c.tag === 'b');
    assert.equal(bold.textContent, payload);
    assert.equal('innerHTML' in banner, false);
  } finally {
    delete globalThis.document;
  }
});
