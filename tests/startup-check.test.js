import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { evaluateDataDir } from '../server/startup-check.js';

test('evaluateDataDir: usable directory reports ok', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'netprism-data-ok-'));
  const result = evaluateDataDir(dir);
  assert.equal(result.status, 'ok');
  assert.equal(result.message, undefined);
});

test('evaluateDataDir: default probe creates a missing directory', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'netprism-data-new-'));
  const dir = path.join(root, 'nested', 'data');
  const result = evaluateDataDir(dir);
  assert.equal(result.status, 'ok');
  assert.ok(fs.statSync(dir).isDirectory());
});

test('evaluateDataDir: unusable dir warns but keeps serving when writes are disabled', () => {
  const result = evaluateDataDir('/nonexistent-ro/data', {
    writesEnabled: false,
    probe: () => {
      const err = new Error('permission denied');
      err.code = 'EACCES';
      throw err;
    },
  });
  assert.equal(result.status, 'warn');
  assert.match(result.message, /not writable/);
  assert.match(result.message, /EACCES/);
});

test('evaluateDataDir: unusable dir fails loudly when admin writes are configured', () => {
  const result = evaluateDataDir('/var/run/root-owned/data', {
    writesEnabled: true,
    probe: () => {
      const err = new Error('permission denied');
      err.code = 'EACCES';
      throw err;
    },
  });
  assert.equal(result.status, 'fail');
  assert.match(result.message, /not writable/);
});

test('evaluateDataDir: message carries the actionable migration command', () => {
  const result = evaluateDataDir('/some/data', {
    writesEnabled: true,
    probe: () => {
      throw Object.assign(new Error('read-only filesystem'), { code: 'EROFS' });
    },
  });
  assert.match(result.message, /alpine chown -R 1000:1000 \/data/);
  assert.match(result.message, /user: "0:0"/); // documented opt-out
});

test('evaluateDataDir: EEXIST-style failure surfaces via the default probe too', () => {
  // A file where a directory is expected makes mkdirSync recursive throw —
  // deterministic on any OS/user (works even when tests run as root).
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'netprism-data-file-'));
  const filePath = path.join(root, 'blocker');
  fs.writeFileSync(filePath, 'x');
  const result = evaluateDataDir(path.join(filePath, 'sub'));
  assert.notEqual(result.status, 'ok');
  assert.match(result.message, /not writable|EEXIST|ENOTDIR|not a directory/i);
});