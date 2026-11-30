import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateTopology } from '../src/schema.js';
import { computeLayout } from '../src/layout.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const starter = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../public/topology.json'), 'utf8'));

test('public/topology.json passes schema validation and computeLayout', () => {
  const res = validateTopology(starter);
  assert.equal(res.ok, true, JSON.stringify(res.errors));
  const layout = computeLayout(res.topology.groups, res.topology.services, res.topology.virtualNodes);
  assert.equal(layout.groups.length, starter.groups.length);
  assert.ok(layout.edges.length > 0);
});

test('rejects null array entries and missing group center', () => {
  const r1 = validateTopology({ groups: [null], services: [] });
  assert.equal(r1.ok, false);
  assert.ok(r1.errors.some((e) => e.includes('groups[0]')));

  const r2 = validateTopology({ groups: [{ id: 'g1', name: 'Host' }], services: [] });
  assert.equal(r2.ok, false);
  assert.ok(r2.errors.some((e) => e.includes('groups[0].center')));
});

test('rejects non-finite coordinates, duplicate IDs, and unknown group references', () => {
  const r1 = validateTopology({
    groups: [{ id: 'g1', name: 'Host', center: [0, Number.NaN, 0] }],
    services: [],
  });
  assert.equal(r1.ok, false);

  const r2 = validateTopology({
    groups: [
      { id: 'dup', name: 'A', center: [0, 0, 0] },
      { id: 'dup', name: 'B', center: [5, 0, 0] },
    ],
    services: [],
  });
  assert.equal(r2.ok, false);
  assert.ok(r2.errors.some((e) => e.includes('duplicate id')));

  const r3 = validateTopology({
    groups: [{ id: 'g1', name: 'Host', center: [0, 0, 0] }],
    services: [{ id: 's1', name: 'App', group: 'missing-group' }],
  });
  assert.equal(r3.ok, false);
  assert.ok(r3.errors.some((e) => e.includes('unknown group')));
});

test('rejects invalid status modes and unsafe URLs', () => {
  const r1 = validateTopology({
    groups: [{ id: 'g1', name: 'Host', center: [0, 0, 0] }],
    services: [{ id: 's1', name: 'App', group: 'g1', url: 'javascript:alert(1)' }],
    statusConfig: { mode: 'bogus' },
  });
  assert.equal(r1.ok, false);
  assert.ok(r1.errors.some((e) => e.includes('services[0].url')));
  assert.ok(r1.errors.some((e) => e.includes('statusConfig.mode')));
});
