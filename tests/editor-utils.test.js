import test from 'node:test';
import assert from 'node:assert/strict';
import { TopologyHistory } from '../src/history.js';
import { TelemetryPoller } from '../src/telemetry-poller.js';
import { snapCoord } from '../src/layout.js';
import { isSafeIconUrl, sanitizeSvg, validateTopology } from '../src/schema.js';
import { matchKumaMonitor } from '../src/status.js';

test('snapCoord snaps to 2-unit grid by default and allows continuous free placement when Alt is held', () => {
  assert.equal(snapCoord(3.14, false), 4);
  assert.equal(snapCoord(2.9, false), 2);
  assert.equal(snapCoord(-3.6, false), -4);
  // Alt held (free = true): continuous placement rounded to 2 decimal places
  assert.equal(snapCoord(3.14159, true), 3.14);
  assert.equal(snapCoord(2.37, true), 2.37);
  assert.equal(snapCoord(-3.618, true), -3.62);
});

test('TopologyHistory supports push, undo, redo, bounded eviction, and reset', () => {
  const hist = new TopologyHistory(3);
  hist.reset({ v: 0 });
  assert.equal(hist.canUndo, false);
  assert.equal(hist.canRedo, false);

  hist.push({ v: 1 });
  hist.push({ v: 2 });
  assert.equal(hist.canUndo, true);
  assert.equal(hist.canRedo, false);

  // Undo twice
  assert.deepEqual(hist.undo(), { v: 1 });
  assert.deepEqual(hist.undo(), { v: 0 });
  assert.equal(hist.canUndo, false);
  assert.equal(hist.canRedo, true);
  assert.equal(hist.undo(), null);

  // Redo once, then push clears redo branch
  assert.deepEqual(hist.redo(), { v: 1 });
  assert.equal(hist.canRedo, true);
  hist.push({ v: 10 });
  assert.equal(hist.canRedo, false);

  // Bounded eviction (maxEntries = 3 -> past stack capped at 3)
  hist.push({ v: 11 });
  hist.push({ v: 12 });
  hist.push({ v: 13 });
  assert.equal(hist.past.length, 3);
  assert.deepEqual(hist.undo(), { v: 12 });
  assert.deepEqual(hist.undo(), { v: 11 });
  assert.deepEqual(hist.undo(), { v: 10 });
  assert.equal(hist.undo(), null);

  // Reset clears undo and redo stacks
  hist.reset({ v: 99 });
  assert.equal(hist.canUndo, false);
  assert.equal(hist.canRedo, false);
});

test('TopologyHistory deep-clones snapshots so mutations do not corrupt history', () => {
  const hist = new TopologyHistory(10);
  const initial = { services: [{ id: 'a', name: 'Alpha' }] };
  hist.reset(initial);
  initial.services[0].name = 'Mutated';
  hist.push({ services: [{ id: 'a', name: 'Beta' }] });
  const prev = hist.undo();
  assert.equal(prev.services[0].name, 'Alpha');
});

test('TelemetryPoller prevents overlapping requests and aborts timed-out polls', async () => {
  let active = 0;
  let maxActive = 0;
  let abortedCount = 0;
  const results = [];

  const poller = new TelemetryPoller({
    intervalMs: 25,
    timeoutMs: 40,
    fetcher: (signal) =>
      new Promise((resolve, reject) => {
        active++;
        maxActive = Math.max(maxActive, active);
        const timer = setTimeout(() => {
          active--;
          resolve({ hub1: { cpu: 12 } });
        }, 120);
        signal.addEventListener('abort', () => {
          clearTimeout(timer);
          active--;
          abortedCount++;
          const err = new Error('Aborted');
          err.name = 'AbortError';
          reject(err);
        });
      }),
    onResult: (data) => results.push(data),
  });

  poller.start();
  await new Promise((r) => setTimeout(r, 95));
  poller.stop();

  assert.equal(maxActive, 1, 'should never have overlapping in-flight telemetry requests');
  assert.ok(abortedCount >= 1, 'stalled request should be aborted on timeout');
  assert.ok(results.every((r) => r === null), 'aborted polls should never apply stale data');
});

test('TelemetryPoller drops stale responses from an older generation after restart', async () => {
  let resolveFirst;
  let callNum = 0;
  const applied = [];

  const poller = new TelemetryPoller({
    intervalMs: 5000,
    timeoutMs: 5000,
    fetcher: () => {
      callNum++;
      if (callNum === 1) {
        return new Promise((resolve) => {
          resolveFirst = resolve;
        });
      }
      return Promise.resolve({ hubNew: { cpu: 42 } });
    },
    onResult: (data) => applied.push(data),
  });

  poller.start();
  // Restart (simulating topology rebuild) before first promise resolves
  poller.start();
  await new Promise((r) => setTimeout(r, 20));
  // Now resolve the stale first response
  resolveFirst({ hubOld: { cpu: 99 } });
  await new Promise((r) => setTimeout(r, 20));
  poller.stop();

  assert.deepEqual(applied, [{ hubNew: { cpu: 42 } }]);
});

test('isSafeIconUrl allows sanitized uploaded data:image icons and rejects unsafe payloads', () => {
  const cleanSvg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/></svg>';
  const cleanSvgData = `data:image/svg+xml;base64,${Buffer.from(cleanSvg).toString('base64')}`;
  const cleanPngData = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

  assert.equal(isSafeIconUrl(cleanSvgData), true);
  assert.equal(isSafeIconUrl(cleanPngData), true);

  // Reject XSS in SVG data URI
  const xssSvg = '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(2)</script></svg>';
  const xssSvgData = `data:image/svg+xml;base64,${Buffer.from(xssSvg).toString('base64')}`;
  assert.equal(isSafeIconUrl(xssSvgData), false);

  // sanitizeSvg strips scripts and inline event handlers
  const sanitized = sanitizeSvg(xssSvg);
  const sanitizedData = `data:image/svg+xml;base64,${Buffer.from(sanitized).toString('base64')}`;
  assert.equal(isSafeIconUrl(sanitizedData), true);

  // Reject non-image data URIs and oversized payloads
  assert.equal(isSafeIconUrl('data:text/html;base64,PHNjcmlwdD4='), false);
  assert.equal(isSafeIconUrl(`data:image/png;base64,${'A'.repeat(130 * 1024)}`), false);
});

test('validateTopology accepts valid meta.cardScale and service.cardScale and rejects out-of-range', () => {
  const base = {
    meta: { title: 'NetPrism', subtitle: '3D', cardScale: 140 },
    virtualNodes: [],
    groups: [{ id: 'g1', name: 'G1', kind: 'zone', center: [0, 0, 0] }],
    services: [{ id: 's1', name: 'S1', group: 'g1', cardScale: 120 }],
  };
  const ok = validateTopology(base);
  assert.equal(ok.ok, true);
  assert.equal(ok.topology.meta.cardScale, 140);
  assert.equal(ok.topology.services[0].cardScale, 120);

  const bad = validateTopology({ ...base, meta: { ...base.meta, cardScale: 500 } });
  assert.equal(bad.ok, false);
});

test('matchKumaMonitor trims whitespace, matches case-insensitively, and supports numeric IDs', () => {
  const monitors = [
    { id: 1, name: 'Portainer ' },
    { id: 2, name: 'Home assistant' },
    { id: 3, name: 'Juniper switch' },
  ];
  assert.equal(matchKumaMonitor(monitors, { name: 'Portainer' })?.id, 1);
  assert.equal(matchKumaMonitor(monitors, { name: 'Home Assistant' })?.id, 2);
  assert.equal(matchKumaMonitor(monitors, { name: 'Core Switch', statusEndpoint: 3 })?.id, 3);
  assert.equal(matchKumaMonitor(monitors, { name: 'Unknown App' }), null);
});

test('validateTopology supports statusConfig.mode off and meta.bookmarks', () => {
  const res = validateTopology({
    meta: {
      title: 'NetPrism',
      subtitle: '3D',
      bookmarks: [{ name: 'TrueNAS Rack', position: [10, 12, 20], target: [10, 2, 0] }],
    },
    virtualNodes: [],
    groups: [{ id: 'g1', name: 'G1', kind: 'zone', center: [0, 0, 0] }],
    services: [{ id: 's1', name: 'S1', group: 'g1' }],
    statusConfig: { mode: 'off' },
  });
  assert.equal(res.ok, true);
  assert.equal(res.topology.statusConfig.mode, 'off');
  assert.equal(res.topology.meta.bookmarks.length, 1);
  assert.equal(res.topology.meta.bookmarks[0].name, 'TrueNAS Rack');
});
