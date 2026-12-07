import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { createApp } from '../server/index.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const DIST_DIR = path.join(ROOT, 'dist');

if (!fs.existsSync(path.join(DIST_DIR, 'index.html'))) {
  console.error('dist/index.html not found. Run `npm run build` before `npm run test:e2e`.');
  process.exit(1);
}

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'homelab-e2e-'));
const app = createApp({
  distDir: DIST_DIR,
  dataDir,
  allowUnauthenticatedAdmin: true,
  publicTelemetry: true,
});

await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
const { port } = app.server.address();
const baseUrl = `http://127.0.0.1:${port}`;

let browser;
try {
  const launchArgs =
    process.platform === 'linux' ? ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : [];
  browser = await chromium.launch({ headless: true, channel: 'chromium', args: launchArgs });
  const context = await browser.newContext({ viewport: { width: 1280, height: 960 } });
  const page = await context.newPage();

  const pageErrors = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  // Block external Google Fonts / external icon CDNs so E2E is 100% deterministic offline
  await page.route('https://fonts.googleapis.com/**', (r) => r.abort());
  await page.route('https://fonts.gstatic.com/**', (r) => r.abort());
  await page.route('https://thesvg.org/**', (r) => r.abort());

  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#hud-nav .nav-group', { timeout: 15000 });
  await page.waitForFunction(() => document.getElementById('loader')?.classList.contains('is-done'), { timeout: 15000 });
  console.log('✓ 1. App loaded & 3D scene initialized');

  // ── 2. Foldable HUD groups ────────────────────────────────────────────────
  const firstGroup = page.locator('#hud-nav .nav-group').first();
  const firstGroupBtn = firstGroup.locator('.nav-group-btn');
  assert.equal(await firstGroup.evaluate((el) => el.classList.contains('is-expanded')), false, 'HUD groups should start folded');
  await firstGroupBtn.click();
  assert.equal(await firstGroup.evaluate((el) => el.classList.contains('is-expanded')), true, 'Clicking group header should expand it');
  await firstGroupBtn.click();
  assert.equal(await firstGroup.evaluate((el) => el.classList.contains('is-expanded')), false, 'Clicking expanded group header should fold it');
  console.log('✓ 2. Foldable HUD groups expand & fold cleanly');

  // ── 3. Admin Editor: Add Service + Broken Icon Fallback + Undo/Redo + Delete ─
  await page.click('#btn-admin');
  await page.waitForSelector('#admin-root.is-open');

  const undoBtn = page.locator('[data-act="undo"]');
  const redoBtn = page.locator('[data-act="redo"]');
  assert.equal(await undoBtn.isDisabled(), true, 'Undo should start disabled');
  assert.equal(await redoBtn.isDisabled(), true, 'Redo should start disabled');

  await page.click('[data-add="service"]');
  await page.fill('input[name="name"]', 'E2E Broken Icon Node');
  await page.fill('input[name="ip"]', '10.0.0.99');
  await page.fill('#icon-input', `${baseUrl}/nonexistent-icon.svg`);

  // Wait for broken icon preview fallback (#20)
  await page.waitForSelector('#icon-preview.is-fallback', { timeout: 5000 });
  const statusVisible = await page.locator('#icon-status').isVisible();
  assert.equal(statusVisible, true, 'Icon status warning should appear for broken icon URL');

  // Test local SVG upload (zero CORS) clears the fallback warning, then switch back to test broken row fallback
  await page.setInputFiles('#icon-upload', {
    name: 'custom.svg',
    mimeType: 'image/svg+xml',
    buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" fill="#22d3ee"/></svg>'),
  });
  await page.waitForFunction(() => document.getElementById('icon-input')?.value.startsWith('data:image/svg+xml;base64,'));
  await page.waitForFunction(() => !document.getElementById('icon-preview')?.classList.contains('is-fallback'));
  await page.fill('#icon-input', `${baseUrl}/nonexistent-icon.svg`);
  await page.waitForSelector('#icon-preview.is-fallback', { timeout: 5000 });

  await page.locator('#svc-form button[type="submit"]').click({ force: true, timeout: 10000 });
  await page.waitForSelector('.adm-row:has-text("E2E Broken Icon Node")');

  // Verify the list row icon also falls back cleanly instead of showing a broken image
  const addedRowIcon = page.locator('.adm-row:has-text("E2E Broken Icon Node") .adm-row-icon');
  await page.waitForFunction(
    () => {
      const rows = [...document.querySelectorAll('.adm-row')];
      const row = rows.find((r) => r.textContent.includes('E2E Broken Icon Node'));
      return row?.querySelector('.adm-row-icon')?.classList.contains('is-fallback');
    },
    { timeout: 5000 }
  );
  assert.equal((await addedRowIcon.textContent()).trim(), 'E');
  console.log('✓ 3. Service added & broken custom icon shows visible fallback');

  // Undo & Redo (#22)
  assert.equal(await undoBtn.isDisabled(), false, 'Undo should be enabled after adding a service');
  await undoBtn.click();
  await page.waitForFunction(() => !document.querySelector('.adm-list')?.textContent.includes('E2E Broken Icon Node'));
  assert.equal(await redoBtn.isDisabled(), false, 'Redo should be enabled after Undo');

  await redoBtn.click();
  await page.waitForSelector('.adm-row:has-text("E2E Broken Icon Node")');

  // Delete the service
  await page.locator('.adm-row:has-text("E2E Broken Icon Node") [data-del]').click();
  await page.waitForFunction(() => !document.querySelector('.adm-list')?.textContent.includes('E2E Broken Icon Node'));
  console.log('✓ 4. Undo, Redo, and Delete work end-to-end');

  // ── 4. Move Mode + pointer release outside canvas (#16) ───────────────────
  await page.click('[data-act="start-move"]');
  await page.waitForSelector('body.is-move-mode');
  await page.waitForSelector('#focus-banner.is-in');

  // Drag from center of canvas and release outside the viewport bounds
  await page.mouse.move(640, 400);
  await page.mouse.down();
  await page.mouse.move(700, 420, { steps: 4 });
  await page.mouse.move(-20, -20);
  await page.mouse.up();

  // Exit Move Mode cleanly with Escape
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.body.classList.contains('is-move-mode'));
  console.log('✓ 5. Move Mode handles pointer release outside canvas & exits cleanly');

  // ── 5. Import malformed & valid JSON + history reset (#22) ────────────────
  await page.click('#btn-admin');
  await page.waitForSelector('#admin-root.is-open');
  await page.click('[data-tab="settings"]');
  await page.waitForSelector('#btn-export');

  // Malformed JSON should show error toast & keep topology intact
  await page.setInputFiles('#file-import', {
    name: 'bad.json',
    mimeType: 'application/json',
    buffer: Buffer.from('{ invalid json'),
  });
  await page.waitForSelector('#toasts .toast.toast-danger');

  // Valid JSON import should apply & reset undo history
  const importedTopo = {
    meta: { title: 'Imported Lab', subtitle: 'E2E Test' },
    statusConfig: { mode: 'simulated', kumaBaseUrl: '', statusPageSlug: 'e2e', pollIntervalMs: 30000 },
    virtualNodes: [{ id: 'wan', name: 'Internet', ip: 'WAN', position: [0, 0, -28] }],
    groups: [{ id: 'lab', name: 'E2E Hub', ip: '10.10.0.1', kind: 'zone', center: [0, 0, 8], color: '#22d3ee', parentNode: 'wan' }],
    services: [
      {
        id: 'imported-node',
        name: 'Imported Node',
        role: 'service',
        ip: '10.10.0.10',
        url: 'http://10.10.0.10',
        iconUrl: 'icons/docker.svg',
        description: 'Imported via E2E',
        group: 'lab',
        parentNode: 'lab',
        embed: false,
      },
    ],
  };
  await page.setInputFiles('#file-import', {
    name: 'imported.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(importedTopo)),
  });
  await page.waitForFunction(() => document.getElementById('brand-title')?.textContent === 'Imported Lab');
  assert.equal(await undoBtn.isDisabled(), true, 'Undo history should be cleared after JSON import');

  await page.click('[data-tab="nodes"]');
  await page.waitForSelector('.adm-row:has-text("Imported Node")');
  console.log('✓ 6. Import malformed & valid JSON works and resets Undo history');

  assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join('; ')}`);
  console.log('✅ All browser E2E checks passed!');
} finally {
  if (browser) await browser.close();
  app.server.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
}
