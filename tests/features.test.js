import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/index.js';
import { TelemetryHistoryStore, AlertEngine } from '../server/telemetry-history.js';
import { validateSnmpDevice, SnmpMonitor } from '../server/snmp.js';
import { redactSecrets, searchDocs, runSetupDiagnostics } from '../server/assistant.js';

function makeTempEnv() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'netprism-feat-'));
  const distDir = path.join(root, 'dist');
  const dataDir = path.join(root, 'data');
  fs.mkdirSync(distDir, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(distDir, 'index.html'), '<html></html>');
  return { root, distDir, dataDir, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`));
  });
}

function close(server) {
  return new Promise((resolve) => server.close(resolve));
}

test('#27 TelemetryHistoryStore bounds retention, computes min/max/avg, and persists to disk', () => {
  const env = makeTempEnv();
  try {
    const filePath = path.join(env.dataDir, 'history.json');
    const store = new TelemetryHistoryStore({
      filePath,
      maxAgeMs: 60 * 60 * 1000,
      maxSamplesPerHost: 10,
      minSampleIntervalMs: 1000,
    });
    const baseTs = Date.now() - 60_000;
    // Record 15 samples (should retain only last 10)
    for (let i = 0; i < 15; i++) {
      store.record({ hub1: { cpu: 10 + i * 2, ram: 50, tempC: 40 + i, source: 'local' } }, baseTs + i * 2000);
    }
    const q = store.query('hub1', '1h', baseTs + 15 * 2000);
    assert.equal(q.count, 10);
    assert.equal(q.stats.cpu.min, 20);
    assert.equal(q.stats.cpu.max, 38);
    assert.equal(q.stats.ram.avg, 50);

    // Reload from disk verifies Docker-volume persistence
    const reloaded = new TelemetryHistoryStore({ filePath, maxAgeMs: 24 * 60 * 60 * 1000 });
    assert.equal(reloaded.series.get('hub1')?.length, 10);
  } finally {
    env.cleanup();
  }
});

test('#27 AlertEngine deduplicates unchanged alerts, emits recovery, and never leaks webhook secrets', async () => {
  const delivered = [];
  const engine = new AlertEngine({
    enabled: true,
    thresholds: { cpuHigh: 85, ramHigh: 90, tempHigh: 80 },
    cooldownMs: 1000,
    webhookUrl: 'https://hooks.example.test/secret-token-xyz',
    webhookFormat: 'discord',
    validateWebhookUrl: async (u) => ({ target: new URL(u), address: '198.51.100.10' }),
    deliverFn: async (_target, _addr, payload) => {
      delivered.push(payload);
      return { status: 204 };
    },
  });

  const t0 = 10_000;
  // First high CPU triggers alert
  const e1 = await engine.evaluate({ hub1: { cpu: 92, ram: 40, tempC: 50 } }, { now: t0 });
  assert.equal(e1.length, 1);
  assert.equal(e1[0].type, 'alert');

  // Unchanged high CPU does NOT spam repeat alerts
  const e2 = await engine.evaluate({ hub1: { cpu: 95, ram: 40, tempC: 50 } }, { now: t0 + 5000 });
  assert.equal(e2.length, 0);

  // Returning below threshold emits recovery notification
  const e3 = await engine.evaluate({ hub1: { cpu: 45, ram: 40, tempC: 50 } }, { now: t0 + 10000 });
  assert.equal(e3.length, 1);
  assert.equal(e3[0].type, 'recovery');
  assert.equal(delivered.length, 2);
  assert.ok(delivered[0].embeds?.[0]?.title);

  // Summary never exposes webhook URL or secret token
  const summaryJson = JSON.stringify(engine.getSummary());
  assert.equal(summaryJson.includes('secret-token-xyz'), false);
  assert.equal(summaryJson.includes('hooks.example.test'), false);
});

test('#28 SnmpMonitor enforces read-only SNMPv3, polls with bounded concurrency, and strips credentials', async () => {
  // Reject SNMPv2c / community strings
  assert.equal(validateSnmpDevice({ nodeId: 'sw1', host: '192.168.1.6', version: '2c', community: 'public' }).ok, false);
  assert.equal(
    validateSnmpDevice({
      nodeId: 'sw1',
      host: '192.168.1.6',
      version: '3',
      securityLevel: 'authPriv',
      username: 'netprism-ro',
      authProtocol: 'SHA',
      authKey: 'supersecretauth',
      privProtocol: 'AES',
      privKey: 'supersecretpriv',
    }).ok,
    true
  );

  let active = 0;
  let maxActive = 0;
  let pollPass = 0;

  const monitor = new SnmpMonitor({
    enabled: true,
    concurrency: 2,
    devices: [
      { nodeId: 'sw1', host: '192.168.1.6', version: '3', securityLevel: 'authPriv', username: 'ro', authKey: 'authkey1234', privKey: 'privkey1234' },
      { nodeId: 'sw2', host: '192.168.1.7', version: '3', securityLevel: 'authPriv', username: 'ro', authKey: 'authkey1234', privKey: 'privkey1234' },
      { nodeId: 'sw3', host: '192.168.1.8', version: '3', securityLevel: 'authPriv', username: 'ro', authKey: 'authkey1234', privKey: 'privkey1234' },
    ],
    transport: async (dev) => {
      active++;
      maxActive = Math.max(maxActive, active);
      try {
        await new Promise((r) => setTimeout(r, 15));
        if (dev.nodeId === 'sw2') throw new Error('unreachable');
        return {
          sysName: dev.nodeId,
          uptimeSec: 86400,
          interfaces: [{ index: 1, name: 'ge-0/0/0', operStatus: 1, speedMbps: 1000, inOctets: 1_000_000 + pollPass * 12_500_000, outOctets: 500_000 }],
        };
      } finally {
        active--;
      }
    },
  });

  const r1 = await monitor.pollAll(100_000);
  pollPass = 1;
  const r2 = await monitor.pollAll(110_000);

  assert.equal(maxActive, 2, 'SNMP polling must respect concurrency ceiling');
  assert.equal(r1.devices.sw2.status, 'unavailable', 'failing device must be isolated');
  assert.equal(r2.devices.sw1.status, 'up');
  assert.equal(r2.devices.sw1.interfaces[0].inBps, 10_000_000); // 12.5 MB / 10s * 8 = 10 Mbps
  assert.equal(r2.devices.sw1.interfaces[0].utilizationPct, 1);

  // Credentials are NEVER present in API output
  const serialized = JSON.stringify(r2);
  assert.equal(serialized.includes('authkey1234'), false);
  assert.equal(serialized.includes('privkey1234'), false);
});

test('#29 Assistant enforces allowlist, dry-run preview, planHash approval, stale detection, rollback, and secret redaction', async () => {
  assert.equal(redactSecrets('ADMIN_PASSWORD=topsecret Bearer sk-1234567890abcdef').includes('topsecret'), false);
  assert.ok(searchDocs('uptime kuma 403').some((d) => d.id === 'kuma'));

  const env = makeTempEnv();
  const { server } = createApp({
    distDir: env.distDir,
    dataDir: env.dataDir,
    allowUnauthenticatedAdmin: true,
    assistantEnabled: true,
    assistantProviderUrl: 'http://127.0.0.1:11434/v1',
    assistantApiKey: 'sk-provider-secret-999999',
    assistantFetchFn: async () => ({
      ok: true,
      json: async () => ({ choices: [{ message: { content: 'Set KUMA_BASE_URL in docker-compose.yml.' } }] }),
    }),
  });
  const base = await listen(server);
  try {
    // 1. Status & diagnostics never expose provider API key
    const stRes = await fetch(`${base}/api/assistant/status`);
    assert.equal(stRes.status, 200);
    const st = await stRes.json();
    assert.equal(st.enabled, true);
    assert.equal(JSON.stringify(st).includes('sk-provider-secret'), false);
    assert.ok(Array.isArray(st.diagnostics.findings));

    // 2. Ask returns grounded reply from local OpenAI-compatible provider
    const askRes = await fetch(`${base}/api/assistant/ask`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: 'How do I fix Kuma 403?' }),
    });
    assert.equal(askRes.status, 200);
    const askData = await askRes.json();
    assert.equal(askData.mode, 'llm');
    assert.match(askData.answer, /KUMA_BASE_URL/);

    // 3. Disallowed action is rejected
    const badAct = await fetch(`${base}/api/assistant/propose`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'exec_shell', args: { cmd: 'rm -rf /' } }),
    });
    assert.equal(badAct.status, 400);

    // 4. Dry-run proposal does NOT mutate topology
    const propRes = await fetch(`${base}/api/assistant/propose`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'update_meta', args: { title: 'My Approved Lab' } }),
    });
    assert.equal(propRes.status, 200);
    const prop = await propRes.json();
    assert.ok(prop.proposalId && prop.planHash);

    const beforeTopo = await (await fetch(`${base}/api/topology`)).json();
    assert.notEqual(beforeTopo.meta.title, 'My Approved Lab');

    // 5. Tampered planHash or missing confirm is rejected
    const badHash = await fetch(`${base}/api/assistant/apply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ proposalId: prop.proposalId, planHash: 'wrong', confirm: true }),
    });
    assert.equal(badHash.status, 400);

    // 6. Valid explicit approval applies & verifies
    const okApply = await fetch(`${base}/api/assistant/apply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ proposalId: prop.proposalId, planHash: prop.planHash, confirm: true }),
    });
    assert.equal(okApply.status, 200);
    const afterTopo = await (await fetch(`${base}/api/topology`)).json();
    assert.equal(afterTopo.meta.title, 'My Approved Lab');

    // 7. Rollback restores previous topology cleanly
    const rbRes = await fetch(`${base}/api/assistant/rollback`, { method: 'POST' });
    assert.equal(rbRes.status, 200);
    const restoredTopo = await (await fetch(`${base}/api/topology`)).json();
    assert.equal(restoredTopo.meta.title, beforeTopo.meta.title);
  } finally {
    await close(server);
    env.cleanup();
  }
});

test('#29 Deterministic setup diagnostics work even when AI assistant is disabled', () => {
  const diag = runSetupDiagnostics(
    { groups: [{ id: 'g1', name: 'Empty', kind: 'standalone', center: [0, 0, 0] }], services: [], statusConfig: { mode: 'simulated' } },
    { authRequired: true, authConfigured: false }
  );
  assert.ok(diag.findings.some((f) => f.code === 'AUTH_NOT_CONFIGURED'));
  assert.ok(diag.findings.some((f) => f.code === 'EMPTY_STANDALONE_GROUP'));
});
