import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseDockerContainers } from '../server/docker.js';
import { readLocalTelemetry, parseGlancesQuicklook } from '../server/telemetry.js';
import { createApp } from '../server/index.js';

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

test('parseDockerContainers identifies services, respects homelab.* labels and ignore flag', () => {
  const items = parseDockerContainers(
    [
      {
        Id: 'abc1',
        Names: ['/portainer'],
        Image: 'portainer/portainer-ce:latest',
        Ports: [{ PublicPort: 9443, PrivatePort: 9443, Type: 'tcp' }],
        Labels: {},
      },
      {
        Id: 'abc2',
        Names: ['/custom-app'],
        Image: 'myorg/custom:1.0',
        Ports: [{ PublicPort: 8080, PrivatePort: 8080, Type: 'tcp' }],
        Labels: { 'homelab.name': 'My Custom App', 'homelab.url': 'https://app.example.com' },
      },
      {
        Id: 'abc3',
        Names: ['/hidden-db'],
        Image: 'postgres:16',
        Ports: [],
        Labels: { 'homelab.ignore': 'true' },
      },
    ],
    '192.168.1.10'
  );
  assert.equal(items.length, 2);
  assert.equal(items[0].name, 'Portainer');
  assert.equal(items[0].url, 'https://192.168.1.10:9443');
  assert.equal(items[1].name, 'My Custom App');
  assert.equal(items[1].url, 'https://app.example.com');
});

test('readLocalTelemetry and parseGlancesQuicklook return normalized metrics', () => {
  const local = readLocalTelemetry();
  assert.equal(local.source, 'local');
  assert.ok(local.cpu >= 1 && local.cpu <= 100);
  assert.ok(local.ram >= 1 && local.ram <= 100);

  const g = parseGlancesQuicklook({ cpu: 42.7, mem: 68.2, temp: 51.4 });
  assert.deepEqual(g, { cpu: 43, ram: 68, tempC: 51, source: 'glances' });
  assert.equal(parseGlancesQuicklook(null), null);
});

test('/api/telemetry returns local host metrics and /api/discover/docker enforces admin auth', async () => {
  const env = makeTempEnv();
  const { server } = createApp({
    distDir: env.distDir,
    dataDir: env.dataDir,
    adminPassword: 'secret',
    localTelemetryGroup: 'docker-host',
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
    const tel = await fetch(`${base}/api/telemetry`);
    assert.equal(tel.status, 200);
    const telData = await tel.json();
    assert.equal(telData.hosts['docker-host'].source, 'local');

    // Unauthenticated Docker discovery -> 401
    const unauth = await fetch(`${base}/api/discover/docker`, { method: 'POST', body: '{}' });
    assert.equal(unauth.status, 401);

    // Authenticated Docker discovery -> 200
    const { token } = await (
      await fetch(`${base}/api/auth`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: 'secret' }),
      })
    ).json();
    const ok = await fetch(`${base}/api/discover/docker`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Admin-Token': token },
      body: JSON.stringify({ hostIp: '192.168.1.10' }),
    });
    assert.equal(ok.status, 200);
    const body = await ok.json();
    assert.equal(body.discovered[0].name, 'Portainer');
  } finally {
    await new Promise((r) => server.close(r));
    env.cleanup();
  }
});
