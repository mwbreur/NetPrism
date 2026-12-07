import { ICON_PRESETS, NODE_ROLES, GROUP_KINDS } from './config.js';
import { slugify, normalizeTopology } from './store.js';
import { sanitizeSvg } from './schema.js';
import { matchKumaMonitor } from './status.js';

const COLOR_PRESETS = ['#22d3ee', '#34d399', '#67e8f9', '#fbbf24', '#a78bfa', '#f472b6', '#60a5fa', '#f87171'];

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** Pure-HTML custom dropdown (avoids native OS <select> popup widgets that can freeze embedded webviews). */
function customSelect(name, options, selectedValue, id = '') {
  const cur = options.find((o) => String(o.value) === String(selectedValue ?? '')) || options[0] || { value: '', label: '' };
  return `
    <div class="adm-select" data-select>
      <input type="hidden" ${name ? `name="${esc(name)}"` : ''} ${id ? `id="${esc(id)}"` : ''} value="${esc(cur.value)}">
      <button type="button" class="adm-input adm-select-btn" data-select-toggle>
        <span data-select-label>${esc(cur.label)}</span>
        <span class="adm-select-chev">▾</span>
      </button>
      <div class="adm-select-menu">
        ${options
          .map(
            (o) =>
              `<button type="button" class="adm-select-opt ${String(o.value) === String(cur.value) ? 'is-active' : ''}" data-select-val="${esc(o.value)}">${esc(o.label)}</button>`
          )
          .join('')}
      </div>
    </div>`;
}

function clone(v) {
  return JSON.parse(JSON.stringify(v));
}

function uniqueNodeId(topo, base) {
  const taken = new Set([
    ...(topo.services || []).map((s) => s.id),
    ...(topo.groups || []).map((g) => g.id),
    ...(topo.virtualNodes || []).map((v) => v.id),
  ]);
  if (!taken.has(base)) return base;
  let candidate = `${base}-${Math.random().toString(36).slice(2, 5)}`;
  while (taken.has(candidate)) candidate = `${base}-${Math.random().toString(36).slice(2, 6)}`;
  return candidate;
}

function parsePos(x, y, z) {
  if (x === '' && y === '' && z === '') return undefined;
  const nx = Number(x);
  const ny = Number(y);
  const nz = Number(z);
  if ([nx, ny, nz].some((n) => Number.isNaN(n))) return undefined;
  return [nx, ny, nz];
}

export class AdminEditor {
  constructor(root, { store, history, onApply, onUndo, onRedo, onNotify, onStartMove, getKumaMonitors, getCameraPose, onFlyBookmark }) {
    this.root = root;
    this.store = store;
    this.history = history || null;
    this.onApply = onApply;
    this.onUndo = onUndo;
    this.onRedo = onRedo;
    this.onNotify = onNotify;
    this.onStartMove = onStartMove;
    this.getKumaMonitors = getKumaMonitors || (() => []);
    this.getCameraPose = getCameraPose || null;
    this.onFlyBookmark = onFlyBookmark || null;
    this.tab = 'nodes';
    this.editingServiceId = null; // id or '__new__'
    this.editingGroupId = null; // id or '__new__'
    this.reassigningGroupId = null;
    this.scanResults = null;
    this.scanning = false;
    this.openState = false;

    this.root.innerHTML = `
      <div class="adm-backdrop"></div>
      <aside class="adm-drawer">
        <header class="adm-head">
          <div>
            <span class="adm-kicker">// Infrastructure Admin</span>
            <h2>Topology Editor</h2>
          </div>
          <span class="adm-mode-badge" data-role="mode"></span>
          <div class="adm-head-acts">
            <button class="dc-btn adm-hist-btn" type="button" data-act="undo" title="Undo (Ctrl+Z)" disabled>↶</button>
            <button class="dc-btn adm-hist-btn" type="button" data-act="redo" title="Redo (Ctrl+Y)" disabled>↷</button>
            <button class="dc-btn dc-close" type="button" data-act="close" title="Close">✕</button>
          </div>
        </header>
        <nav class="adm-tabs">
          <button type="button" data-tab="nodes">Nodes &amp; Services</button>
          <button type="button" data-tab="groups">Hubs &amp; Zones</button>
          <button type="button" data-tab="scanner">LAN Scanner</button>
          <button type="button" data-tab="settings">Settings &amp; JSON</button>
        </nav>
        <div class="adm-body" data-role="body"></div>
      </aside>`;

    this.root.querySelector('.adm-backdrop').addEventListener('click', () => this.close());
    this.root.querySelector('[data-act="close"]').addEventListener('click', () => this.close());
    this.root.querySelector('[data-act="undo"]').addEventListener('click', () => this.onUndo?.());
    this.root.querySelector('[data-act="redo"]').addEventListener('click', () => this.onRedo?.());
    this.root.querySelectorAll('[data-tab]').forEach((b) =>
      b.addEventListener('click', () => {
        this.tab = b.dataset.tab;
        this.editingServiceId = null;
        this.editingGroupId = null;
        this.render();
      })
    );
    const drawer = this.root.querySelector('.adm-drawer');
    drawer.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') e.stopPropagation();
    });
    // Delegated handler for pure-HTML custom dropdowns
    drawer.addEventListener('click', (e) => {
      const opt = e.target.closest('[data-select-val]');
      if (opt) {
        e.preventDefault();
        const wrap = opt.closest('[data-select]');
        const hidden = wrap.querySelector('input[type="hidden"]');
        hidden.value = opt.dataset.selectVal;
        wrap.querySelector('[data-select-label]').textContent = opt.textContent;
        wrap.querySelectorAll('[data-select-val]').forEach((b) => b.classList.toggle('is-active', b === opt));
        wrap.classList.remove('is-open');
        hidden.dispatchEvent(new Event('change', { bubbles: true }));
        return;
      }
      const toggle = e.target.closest('[data-select-toggle]');
      if (toggle) {
        e.preventDefault();
        const wrap = toggle.closest('[data-select]');
        const willOpen = !wrap.classList.contains('is-open');
        drawer.querySelectorAll('[data-select].is-open').forEach((s) => s.classList.remove('is-open'));
        if (willOpen) wrap.classList.add('is-open');
        return;
      }
      drawer.querySelectorAll('[data-select].is-open').forEach((s) => s.classList.remove('is-open'));
    });
  }

  get isOpen() {
    return this.openState;
  }

  open(tab) {
    if (tab) this.tab = tab;
    this.openState = true;
    this.root.classList.add('is-open');
    this.render();
  }

  close() {
    this.openState = false;
    this.root.classList.remove('is-open');
  }

  toggle() {
    if (this.openState) this.close();
    else this.open();
  }

  syncHistory() {
    const undoBtn = this.root.querySelector('[data-act="undo"]');
    const redoBtn = this.root.querySelector('[data-act="redo"]');
    if (undoBtn) undoBtn.disabled = !this.history?.canUndo || this.store.isLocked;
    if (redoBtn) redoBtn.disabled = !this.history?.canRedo || this.store.isLocked;
  }

  async _commit(nextTopology, msg = 'Topology updated', opts = {}) {
    try {
      const saved = await this.store.save(nextTopology);
      this.onApply(saved, opts);
      this.onNotify?.(msg, 'ok');
      this.render();
    } catch (err) {
      this.onNotify?.(err.message, 'danger');
      this.render();
    }
  }

  _bindIconFallbacks(container) {
    container.querySelectorAll('.adm-row-icon img').forEach((img) => {
      const box = img.closest('.adm-row-icon');
      const fallback = () => {
        if (!box) return;
        box.classList.add('is-fallback');
        box.title = 'Icon failed to load (unreachable URL or missing CORS headers)';
        box.textContent = (box.dataset.fallback || '?').toUpperCase();
      };
      img.addEventListener('error', fallback, { once: true });
      if (img.complete && img.naturalWidth === 0) fallback();
    });
  }

  render() {
    const badge = this.root.querySelector('[data-role="mode"]');
    const isServer = this.store.mode === 'server';
    badge.textContent = isServer ? 'Docker API' : 'Static · Local';
    badge.dataset.mode = this.store.mode;
    this.syncHistory();

    this.root.querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('is-active', b.dataset.tab === this.tab));
    const body = this.root.querySelector('[data-role="body"]');

    if (this.store.isLocked) {
      this._renderAuth(body);
      return;
    }

    if (this.tab === 'nodes') this._renderNodes(body);
    else if (this.tab === 'groups') this._renderGroups(body);
    else if (this.tab === 'scanner') this._renderScanner(body);
    else this._renderSettings(body);
  }

  /* -------------------------------------------------------------- Auth -- */
  _renderAuth(body) {
    if (this.store.info.authConfigured === false) {
      body.innerHTML = `
        <div class="adm-callout">
          <div class="dc-blocked-badge">// Read-Only Mode (Fail-Closed)</div>
          <h3>Admin Password Not Configured</h3>
          <p>For security, Docker deployments disable topology writes and LAN scanning until <code>ADMIN_PASSWORD</code> is set in <code>docker-compose.yml</code>.</p>
          <pre class="adm-code">environment:\n  - ADMIN_PASSWORD=choose-a-strong-password</pre>
          <p>On a private, trusted LAN you can alternatively opt in with <code>ALLOW_UNAUTHENTICATED_ADMIN=true</code>.</p>
        </div>`;
      return;
    }
    body.innerHTML = `
      <form class="adm-auth" id="adm-login">
        <div class="dc-blocked-badge">// Admin Lock Enabled</div>
        <h3>Unlock Topology Editor</h3>
        <p>This self-hosted instance is protected by <code>ADMIN_PASSWORD</code>. Sign in to edit nodes or run LAN scans.</p>
        <input type="text" name="username" value="admin" autocomplete="username" hidden>
        <input class="adm-input" type="password" name="password" placeholder="Admin password" autocomplete="current-password" required autofocus>
        <button class="btn-primary" type="submit">Unlock Admin Panel</button>
      </form>`;
    body.querySelector('#adm-login').addEventListener('submit', async (e) => {
      e.preventDefault();
      const pw = new FormData(e.target).get('password');
      try {
        await this.store.login(pw);
        this.onNotify?.('Admin panel unlocked', 'ok');
        this.render();
      } catch (err) {
        this.onNotify?.(err.message, 'danger');
      }
    });
  }

  /* --------------------------------------------------- Nodes & Services -- */
  _renderNodes(body) {
    const topo = this.store.topology;
    if (this.editingServiceId) {
      this._renderServiceForm(body, topo);
      return;
    }

    const groupsById = new Map(topo.groups.map((g) => [g.id, g]));
    const kumaMonitors = this.getKumaMonitors();
    body.innerHTML = `
      <div class="adm-toolbar">
        <span class="adm-count">${topo.services.length} nodes &amp; services</span>
        <div class="adm-quick">
          <button class="dc-btn" type="button" data-act="start-move" title="Drag hubs &amp; nodes on the 3D floor">✥ Move 3D</button>
          ${kumaMonitors.length ? `<button class="dc-btn" type="button" id="btn-match-kuma" title="Auto-link nodes to live Uptime Kuma monitors (${kumaMonitors.length} found)">⚡ Match Kuma</button>` : ''}
          <button class="dc-btn" type="button" data-add="modem">+ Modem</button>
          <button class="dc-btn" type="button" data-add="router">+ Router</button>
          <button class="dc-btn" type="button" data-add="switch">+ Switch</button>
          <button class="dc-btn" type="button" data-add="host" title="Add a standalone server / NAS / PC">+ Host</button>
          <button class="dc-btn primary" type="button" data-add="service">+ Service</button>
        </div>
      </div>
      <div class="adm-list">
        ${topo.services
          .map((s) => {
            const g = groupsById.get(s.group);
            return `
            <div class="adm-row">
              <div class="adm-row-icon" data-fallback="${esc((s.name || '?')[0])}">${s.iconUrl ? `<img src="${esc(s.iconUrl)}" alt="" crossorigin="anonymous">` : esc((s.name || '?')[0])}</div>
              <div class="adm-row-main">
                <b>${esc(s.name)} <span class="adm-tag">${esc(s.role || 'service')}</span></b>
                <small>${esc(s.ip || 'no ip')} · ${esc(g?.name || s.group)} → ${esc(s.parentNode || 'none')}</small>
              </div>
              <div class="adm-row-acts">
                <button class="dc-btn" type="button" data-edit="${esc(s.id)}">Edit</button>
                <button class="dc-btn" type="button" data-clone="${esc(s.id)}" title="Duplicate node">⧉</button>
                <button class="dc-btn danger" type="button" data-del="${esc(s.id)}" title="Delete">✕</button>
              </div>
            </div>`;
          })
          .join('')}
      </div>`;

    this._bindIconFallbacks(body);

    body.querySelector('[data-act="start-move"]')?.addEventListener('click', () => {
      this.close();
      this.onStartMove?.();
    });
    body.querySelector('#btn-match-kuma')?.addEventListener('click', () => {
      const next = clone(topo);
      let matched = 0;
      for (const s of next.services) {
        if (s.statusEndpoint !== undefined && s.statusEndpoint !== '') continue;
        const mon = matchKumaMonitor(kumaMonitors, s);
        if (mon) {
          s.statusEndpoint = mon.id;
          matched++;
        }
      }
      if (!matched) {
        this.onNotify?.('All matching nodes are already linked to Uptime Kuma', 'info');
        return;
      }
      this._commit(next, `Linked ${matched} node${matched === 1 ? '' : 's'} to Uptime Kuma`);
    });
    body.querySelectorAll('[data-add]').forEach((b) =>
      b.addEventListener('click', () => {
        this.newRole = b.dataset.add;
        this.editingServiceId = '__new__';
        this.render();
      })
    );
    body.querySelectorAll('[data-edit]').forEach((b) =>
      b.addEventListener('click', () => {
        this.editingServiceId = b.dataset.edit;
        this.render();
      })
    );
    body.querySelectorAll('[data-clone]').forEach((b) =>
      b.addEventListener('click', () => {
        const src = topo.services.find((s) => s.id === b.dataset.clone);
        if (!src) return;
        const next = clone(topo);
        const copy = clone(src);
        copy.name = `${src.name} (Copy)`;
        copy.id = uniqueNodeId(next, slugify(copy.name, 'svc'));
        if (Array.isArray(copy.position) && copy.position.length === 3) {
          copy.position = [copy.position[0] + 4, copy.position[1], copy.position[2]];
        }
        next.services.push(copy);
        this._commit(next, `Duplicated ${src.name}`);
      })
    );
    body.querySelectorAll('[data-del]').forEach((b) =>
      b.addEventListener('click', () => {
        const id = b.dataset.del;
        const next = clone(topo);
        next.services = next.services.filter((s) => s.id !== id);
        this._commit(next, 'Node removed');
      })
    );
  }

  _renderServiceForm(body, topo) {
    const isNew = this.editingServiceId === '__new__';
    const existing = isNew ? null : topo.services.find((s) => s.id === this.editingServiceId);
    const role = existing?.role || this.newRole || 'service';
    const standaloneGroup = topo.groups.find((g) => g.kind === 'standalone');
    const switchOrRouter =
      topo.services.find((s) => s.role === 'switch')?.id || topo.services.find((s) => s.role === 'router')?.id || 'wan';
    const defaultGroup =
      existing?.group ||
      (role === 'host'
        ? standaloneGroup?.id || '__standalone__'
        : ['modem', 'router', 'switch'].includes(role)
          ? topo.groups[0]?.id || 'core'
          : topo.groups.find((g) => g.kind === 'zone' && g.showHub !== false)?.id || topo.groups[1]?.id || topo.groups[0]?.id || 'core');
    const isDefaultStandalone = defaultGroup === '__standalone__' || standaloneGroup?.id === defaultGroup;
    const defaultParent = existing?.parentNode || (role === 'modem' ? 'wan' : isDefaultStandalone ? switchOrRouter : defaultGroup);
    const pos = existing?.position || ['', '', ''];

    const groupOptions = [
      ...topo.groups.map((g) => ({ value: g.id, label: `${g.name} (${g.kind})` })),
      ...(!standaloneGroup ? [{ value: '__standalone__', label: 'Standalone Hosts (standalone)' }] : []),
    ];

    const customIcons = [];
    const seenCustom = new Set();
    for (const s of topo.services) {
      if (s.iconUrl && s.iconUrl.startsWith('data:image/') && !seenCustom.has(s.iconUrl)) {
        seenCustom.add(s.iconUrl);
        customIcons.push({ label: `Uploaded: ${s.name}`, url: s.iconUrl });
      }
    }

    const parentOptions = [
      ...topo.virtualNodes.map((v) => ({ id: v.id, label: `WAN · ${v.name}` })),
      ...topo.groups.filter((g) => g.kind === 'zone' && g.showHub !== false).map((g) => ({ id: g.id, label: `Hub · ${g.name}` })),
      ...topo.services.filter((s) => s.id !== existing?.id).map((s) => ({ id: s.id, label: `Node · ${s.name}` })),
    ];

    body.innerHTML = `
      <div class="adm-form-head">
        <h3>${isNew ? `Add ${role}` : `Edit ${esc(existing.name)}`}</h3>
        <button class="dc-btn" type="button" data-act="back">Back to list</button>
      </div>
      <form class="adm-form" id="svc-form">

        <div class="adm-grid2">
          <label>Name<input class="adm-input" name="name" required value="${esc(existing?.name || '')}" placeholder="e.g. Proxmox VE"></label>
          <div class="adm-field"><span class="adm-lbl">Role</span>
            ${customSelect('role', NODE_ROLES.map((r) => ({ value: r.id, label: r.label })), role, 'svc-role')}
          </div>
        </div>

        <div class="adm-grid2">
          <label>IP / Hostname<input class="adm-input" name="ip" value="${esc(existing?.ip || '')}" placeholder="192.168.1.50:8006"></label>
          <label>Web URL<input class="adm-input" name="url" value="${esc(existing?.url || '')}" placeholder="https://192.168.1.50:8006"></label>
        </div>

        <div class="adm-grid2">
          <div class="adm-field"><span class="adm-lbl">Host Hub / Zone</span>
            ${customSelect('group', groupOptions, defaultGroup, 'svc-group')}
          </div>
          <div class="adm-field"><span class="adm-lbl">Parent Uplink (traffic cable)</span>
            ${customSelect('parentNode', [{ value: '', label: '(None)' }, ...parentOptions.map((o) => ({ value: o.id, label: o.label }))], defaultParent, 'svc-parent')}
          </div>
        </div>

        <label>Description<textarea class="adm-input" name="description" rows="2" placeholder="Short description shown on the 3D panel">${esc(existing?.description || '')}</textarea></label>

        <div class="adm-field">
          <span class="adm-lbl">Icon URL (local <code>icons/...</code>, <code>thesvg.org</code>, or any CORS-enabled SVG/PNG URL)</span>
          <div class="adm-icon-input-row">
            <div class="adm-row-icon adm-icon-preview" id="icon-preview" data-fallback="${esc((existing?.name || role || '?')[0])}"></div>
            <input class="adm-input" name="iconUrl" id="icon-input" value="${esc(existing?.iconUrl || 'icons/docker.svg')}">
          </div>
          <small class="adm-icon-status" id="icon-status" hidden></small>
        </div>
        <div class="adm-icon-bar">
          <input class="adm-input" type="text" id="icon-filter" placeholder="Filter ${ICON_PRESETS.length} brand icons or type any thesvg.org slug…">
          <button class="dc-btn" type="button" id="btn-use-thesvg" title="Load https://thesvg.org/icons/<slug>/default.svg">Use slug</button>
          <button class="dc-btn" type="button" id="btn-upload-icon" title="Upload a local SVG, PNG, WebP, or JPG icon (zero CORS)">⬆ Upload</button>
          <input type="file" id="icon-upload" accept=".svg,.png,.webp,.jpg,.jpeg,image/svg+xml,image/png,image/webp,image/jpeg" hidden>
          <a class="dc-btn" href="https://thesvg.org/" target="_blank" rel="noopener" title="Browse thousands more SVG icons">thesvg.org ↗</a>
        </div>
        <div class="adm-icons" id="icon-grid">
          ${customIcons
            .map(
              (ic) => `<button type="button" class="adm-icon-pick is-custom" data-icon="${esc(ic.url)}" data-label="${esc(ic.label.toLowerCase())}" title="${esc(ic.label)}"><img src="${esc(ic.url)}" alt=""></button>`
            )
            .join('')}
          ${ICON_PRESETS.map(
            (ic) => `<button type="button" class="adm-icon-pick" data-icon="${esc(ic.url)}" data-label="${esc(ic.label.toLowerCase())}" title="${esc(ic.label)}"><img src="${esc(ic.url)}" alt="" loading="lazy"></button>`
          ).join('')}
        </div>

        <div class="adm-grid2">
          <div class="adm-field"><span class="adm-lbl">Uptime Kuma Monitor (ID, name, or <code>self</code>)</span>
            <input class="adm-input" name="statusEndpoint" id="svc-kuma-ep" value="${esc(existing?.statusEndpoint ?? '')}" placeholder="optional">
            ${
              this.getKumaMonitors().length
                ? customSelect(
                    '',
                    [
                      { value: '', label: 'Pick from live Kuma monitors…' },
                      ...this.getKumaMonitors().map((m) => ({ value: String(m.id), label: `#${m.id} · ${m.name}` })),
                    ],
                    '',
                    'svc-kuma-pick'
                  )
                : ''
            }
          </div>
          <label>Manual 3D Position (X, Y, Z — blank = auto)
            <div class="adm-xyz">
              <input class="adm-input" name="px" type="number" step="0.5" placeholder="X" value="${esc(pos[0])}">
              <input class="adm-input" name="py" type="number" step="0.5" placeholder="Y" value="${esc(pos[1])}">
              <input class="adm-input" name="pz" type="number" step="0.5" placeholder="Z" value="${esc(pos[2])}">
            </div>
          </label>
        </div>

        <div class="adm-grid2">
          <div class="adm-checks">
            <label class="adm-check"><input type="checkbox" name="embed" ${existing?.embed !== false ? 'checked' : ''}> Load live iframe on focus</label>
            <label class="adm-check"><input type="checkbox" name="sandbox" ${existing?.sandbox ? 'checked' : ''}> Sandbox iframe (block frame-busters)</label>
          </div>
          <div class="adm-field"><span class="adm-lbl">Popout Card Size</span>
            ${customSelect(
              'cardScale',
              [
                { value: '', label: `Inherit global (${topo.meta?.cardScale || 100}%)` },
                { value: '85', label: '85% · Compact' },
                { value: '100', label: '100% · Default' },
                { value: '120', label: '120% · Large' },
                { value: '140', label: '140% · Extra Large' },
                { value: '160', label: '160% · Max' },
              ],
              existing?.cardScale ? String(existing.cardScale) : ''
            )}
          </div>
        </div>

        <div class="adm-form-foot">
          <button class="btn-primary" type="submit">${isNew ? 'Add to 3D Map' : 'Save Changes'}</button>
          <button class="dc-btn" type="button" data-act="back">Cancel</button>
        </div>
      </form>`;

    body.querySelectorAll('[data-act="back"]').forEach((b) =>
      b.addEventListener('click', (e) => {
        e.preventDefault();
        this.editingServiceId = null;
        requestAnimationFrame(() => this.render());
      })
    );
    const iconInput = body.querySelector('#icon-input');
    const iconPreview = body.querySelector('#icon-preview');
    const iconStatus = body.querySelector('#icon-status');
    const nameInput = body.querySelector('input[name="name"]');
    let previewSeq = 0;

    const updateIconPreview = () => {
      const seq = ++previewSeq;
      const url = iconInput?.value.trim() || '';
      const letter = (nameInput?.value.trim() || existing?.name || role || '?')[0].toUpperCase();
      iconPreview.classList.remove('is-fallback');
      iconPreview.title = '';
      if (iconStatus) {
        iconStatus.hidden = true;
        iconStatus.textContent = '';
      }
      if (!url) {
        iconPreview.textContent = letter;
        return;
      }
      const img = new Image();
      if (!url.startsWith('data:')) img.crossOrigin = 'anonymous';
      img.onload = () => {
        if (seq !== previewSeq) return;
        if (img.naturalWidth > 0) {
          iconPreview.innerHTML = '';
          iconPreview.appendChild(img);
        } else {
          img.onerror();
        }
      };
      img.onerror = () => {
        if (seq !== previewSeq) return;
        iconPreview.classList.add('is-fallback');
        iconPreview.title = 'Icon failed to load (unreachable URL or missing CORS headers)';
        iconPreview.textContent = letter;
        if (iconStatus) {
          iconStatus.textContent = 'Icon could not load (check URL or CORS headers) — fallback monogram will be shown.';
          iconStatus.hidden = false;
        }
      };
      img.src = url;
    };

    updateIconPreview();
    iconInput?.addEventListener('input', updateIconPreview);
    nameInput?.addEventListener('input', () => {
      if (iconPreview.classList.contains('is-fallback') || !iconInput?.value.trim()) updateIconPreview();
    });

    body.querySelectorAll('[data-icon]').forEach((b) =>
      b.addEventListener('click', () => {
        iconInput.value = b.dataset.icon;
        updateIconPreview();
      })
    );
    const iconFilter = body.querySelector('#icon-filter');
    iconFilter?.addEventListener('input', () => {
      const q = iconFilter.value.trim().toLowerCase();
      body.querySelectorAll('#icon-grid [data-icon]').forEach((b) => {
        b.style.display = !q || b.dataset.label.includes(q) ? '' : 'none';
      });
    });
    body.querySelector('#btn-use-thesvg')?.addEventListener('click', () => {
      const slug = slugify(iconFilter?.value || '', '');
      if (!slug) return;
      iconInput.value = `https://thesvg.org/icons/${slug}/default.svg`;
      updateIconPreview();
      this.onNotify?.(`Set icon to thesvg.org/${slug}`, 'info');
    });
    const iconUploadInput = body.querySelector('#icon-upload');
    body.querySelector('#btn-upload-icon')?.addEventListener('click', () => iconUploadInput?.click());
    iconUploadInput?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) return;
      try {
        let dataUrl;
        const isSvg = file.type === 'image/svg+xml' || /\.svg$/i.test(file.name);
        if (isSvg) {
          const clean = sanitizeSvg(await file.text()).trim();
          if (!/<svg\b/i.test(clean)) throw new Error('File is not a valid SVG');
          const bytes = new TextEncoder().encode(clean);
          let bin = '';
          for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
          dataUrl = `data:image/svg+xml;base64,${btoa(bin)}`;
          if (dataUrl.length > 128 * 1024) throw new Error('SVG icon is too large (max ~96 KB)');
        } else {
          const objUrl = URL.createObjectURL(file);
          try {
            const img = await new Promise((resolve, reject) => {
              const el = new Image();
              el.onload = () => (el.naturalWidth > 0 ? resolve(el) : reject(new Error('Invalid image')));
              el.onerror = () => reject(new Error('Could not decode image'));
              el.src = objUrl;
            });
            const maxDim = 128;
            const scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
            const w = Math.max(1, Math.round(img.naturalWidth * scale));
            const h = Math.max(1, Math.round(img.naturalHeight * scale));
            const canvas = document.createElement('canvas');
            canvas.width = w;
            canvas.height = h;
            canvas.getContext('2d').drawImage(img, 0, 0, w, h);
            dataUrl = canvas.toDataURL('image/png');
          } finally {
            URL.revokeObjectURL(objUrl);
          }
        }
        iconInput.value = dataUrl;
        updateIconPreview();
        this.onNotify?.(`Uploaded icon: ${file.name}`, 'ok');
      } catch (err) {
        this.onNotify?.(`Icon upload failed: ${err.message}`, 'danger');
      }
    });
    const setCustomSelect = (id, val) => {
      const hidden = body.querySelector(`#${id}`);
      const wrap = hidden?.closest('[data-select]');
      const opt = wrap?.querySelector(`[data-select-val="${CSS.escape(String(val))}"]`);
      if (!hidden || !wrap || !opt) return;
      hidden.value = opt.dataset.selectVal;
      wrap.querySelector('[data-select-label]').textContent = opt.textContent;
      wrap.querySelectorAll('[data-select-val]').forEach((b) => b.classList.toggle('is-active', b === opt));
    };

    body.querySelector('#svc-kuma-pick')?.addEventListener('change', (e) => {
      if (!e.target.value) return;
      const ep = body.querySelector('#svc-kuma-ep');
      if (ep) ep.value = e.target.value;
    });

    if (isNew) {
      body.querySelector('#svc-role')?.addEventListener('change', (e) => {
        if (e.target.value === 'host') {
          setCustomSelect('svc-group', standaloneGroup?.id || '__standalone__');
          setCustomSelect('svc-parent', switchOrRouter);
        }
      });
    }

    body.querySelector('#svc-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const next = clone(topo);
      const name = String(fd.get('name')).trim();
      const id = existing?.id || uniqueNodeId(next, slugify(name, 'svc'));
      let groupId = fd.get('group');
      if (groupId === '__standalone__') {
        const existingStandalone = next.groups.find((g) => g.kind === 'standalone');
        if (existingStandalone) {
          groupId = existingStandalone.id;
        } else {
          let sgId = 'lan';
          if (next.groups.some((g) => g.id === sgId)) sgId = `standalone-${Math.random().toString(36).slice(2, 5)}`;
          next.groups.push({
            id: sgId,
            name: 'Standalone Hosts',
            ip: 'LAN',
            kind: 'standalone',
            center: [0, 0, 21],
            color: '#67e8f9',
          });
          groupId = sgId;
        }
      }
      const rawEp = String(fd.get('statusEndpoint') || '').trim();
      const statusEndpoint = /^\d+$/.test(rawEp) ? Number(rawEp) : rawEp || undefined;
      const rawScale = String(fd.get('cardScale') || '').trim();
      const cardScale = rawScale && Number.isFinite(Number(rawScale)) ? Number(rawScale) : undefined;
      const item = {
        id,
        name,
        role: fd.get('role') || 'service',
        ip: String(fd.get('ip') || '').trim(),
        url: String(fd.get('url') || '').trim() || `http://${String(fd.get('ip') || '').trim()}`,
        iconUrl: String(fd.get('iconUrl') || '').trim(),
        description: String(fd.get('description') || '').trim(),
        group: groupId,
        parentNode: fd.get('parentNode') || undefined,
        ...(statusEndpoint !== undefined ? { statusEndpoint } : {}),
        ...(parsePos(fd.get('px'), fd.get('py'), fd.get('pz')) ? { position: parsePos(fd.get('px'), fd.get('py'), fd.get('pz')) } : {}),
        ...(fd.get('embed') ? {} : { embed: false }),
        ...(fd.get('sandbox') ? { sandbox: true } : {}),
        ...(cardScale !== undefined ? { cardScale } : {}),
      };
      if (isNew) next.services.push(item);
      else next.services = next.services.map((s) => (s.id === id ? item : s));
      this.editingServiceId = null;
      this._commit(next, isNew ? `Added ${name}` : `Updated ${name}`);
    });
  }

  /* ------------------------------------------------------ Hubs & Zones -- */
  _renderGroups(body) {
    const topo = this.store.topology;
    if (this.editingGroupId) {
      this._renderGroupForm(body, topo);
      return;
    }

    body.innerHTML = `
      <div class="adm-toolbar">
        <span class="adm-count">${topo.groups.length} host hubs &amp; zones</span>
        <div class="adm-quick">
          <button class="dc-btn" type="button" data-act="start-move" title="Drag hubs &amp; nodes on the 3D floor">✥ Move 3D</button>
          <button class="dc-btn primary" type="button" data-act="add-group">+ Add Hub / Zone</button>
        </div>
      </div>
      <div class="adm-list">
        ${topo.groups
          .map((g) => {
            const members = topo.services.filter((s) => s.group === g.id);
            const count = members.length;
            const memberHint =
              count > 0
                ? ` (${members.slice(0, 3).map((m) => m.name).join(', ')}${count > 3 ? `, +${count - 3}` : ''})`
                : '';
            const otherGroups = topo.groups.filter((o) => o.id !== g.id);
            const canDelete = count === 0 || otherGroups.length > 0;
            const isReassigning = this.reassigningGroupId === g.id && count > 0 && otherGroups.length > 0;
            return `
            <div class="adm-row" style="flex-wrap:wrap;">
              <div class="adm-swatch" style="background:${esc(g.color || '#22d3ee')}"></div>
              <div class="adm-row-main">
                <b>${esc(g.name)} <span class="adm-tag">${esc(g.kind)}</span></b>
                <small>${esc(g.ip || '')} · ${count} node${count === 1 ? '' : 's'}${esc(memberHint)} · [${(g.center || [0, 0, 0]).join(', ')}]</small>
              </div>
              <div class="adm-row-acts">
                <button class="dc-btn" type="button" data-edit="${esc(g.id)}">Edit</button>
                <button class="dc-btn danger" type="button" data-del="${esc(g.id)}" ${!canDelete ? 'disabled title="Cannot delete the only group while it still contains nodes"' : count > 0 ? 'title="Reassign nodes &amp; delete group"' : 'title="Delete empty group"'}>✕</button>
              </div>
              ${
                isReassigning
                  ? `<div class="adm-inline" style="width:100%;margin-top:6px;padding-top:8px;border-top:1px solid rgba(248,113,113,0.25);">
                       <span>Move ${count} node${count === 1 ? '' : 's'} to:</span>
                       ${customSelect('', otherGroups.map((o) => ({ value: o.id, label: `${o.name} (${o.kind})` })), otherGroups[0].id, 'reassign-target')}
                       <button class="dc-btn danger" type="button" data-confirm-del="${esc(g.id)}">Move &amp; Delete</button>
                       <button class="dc-btn" type="button" data-cancel-del>Cancel</button>
                     </div>`
                  : ''
              }
            </div>`;
          })
          .join('')}
      </div>`;

    body.querySelector('[data-act="start-move"]')?.addEventListener('click', () => {
      this.close();
      this.onStartMove?.();
    });
    body.querySelector('[data-act="add-group"]').addEventListener('click', () => {
      this.reassigningGroupId = null;
      this.editingGroupId = '__new__';
      this.render();
    });
    body.querySelectorAll('[data-edit]').forEach((b) =>
      b.addEventListener('click', () => {
        this.reassigningGroupId = null;
        this.editingGroupId = b.dataset.edit;
        this.render();
      })
    );
    body.querySelectorAll('[data-del]').forEach((b) =>
      b.addEventListener('click', () => {
        const id = b.dataset.del;
        const count = topo.services.filter((s) => s.group === id).length;
        if (count > 0) {
          this.reassigningGroupId = this.reassigningGroupId === id ? null : id;
          this.render();
          return;
        }
        const next = clone(topo);
        next.groups = next.groups.filter((g) => g.id !== id);
        this.reassigningGroupId = null;
        this._commit(next, 'Hub removed');
      })
    );
    body.querySelector('[data-cancel-del]')?.addEventListener('click', () => {
      this.reassigningGroupId = null;
      this.render();
    });
    body.querySelector('[data-confirm-del]')?.addEventListener('click', (e) => {
      const id = e.currentTarget.dataset.confirmDel;
      const targetId = body.querySelector('#reassign-target')?.value;
      if (!targetId) return;
      const next = clone(topo);
      const targetGrp = next.groups.find((g) => g.id === targetId);
      const fallbackParent =
        targetGrp?.kind === 'zone' && targetGrp.showHub !== false
          ? targetId
          : next.services.find((s) => s.role === 'switch')?.id || next.services.find((s) => s.role === 'router')?.id || 'wan';
      for (const s of next.services) {
        if (s.group === id) s.group = targetId;
        if (s.parentNode === id) s.parentNode = fallbackParent;
      }
      next.groups = next.groups.filter((g) => g.id !== id);
      this.reassigningGroupId = null;
      this._commit(next, `Moved nodes to ${targetGrp?.name || targetId} & removed hub`);
    });
  }

  _renderGroupForm(body, topo) {
    const isNew = this.editingGroupId === '__new__';
    const g = isNew ? null : topo.groups.find((x) => x.id === this.editingGroupId);
    // Smart non-overlapping default position for new hubs
    const zoneIdx = topo.groups.filter((x) => x.kind === 'zone').length;
    const autoAngle = zoneIdx * 1.15;
    const autoRad = 22 + Math.floor(zoneIdx / 5) * 14;
    const defX = g?.center?.[0] ?? Math.round((Math.cos(autoAngle) * autoRad) / 2) * 2;
    const defZ = g?.center?.[2] ?? Math.round((Math.sin(autoAngle) * autoRad + 10) / 2) * 2;
    const parentOptions = [
      ...topo.virtualNodes.map((v) => ({ id: v.id, label: `WAN · ${v.name}` })),
      ...topo.services.map((s) => ({ id: s.id, label: `Node · ${s.name}` })),
    ];

    body.innerHTML = `
      <div class="adm-form-head">
        <h3>${isNew ? 'Add Host Hub / Zone' : `Edit ${esc(g.name)}`}</h3>
        <button class="dc-btn" type="button" data-act="back">Back to list</button>
      </div>
      <form class="adm-form" id="grp-form">
        <div class="adm-grid2">
          <label>Name<input class="adm-input" name="name" required value="${esc(g?.name || '')}" placeholder="e.g. Proxmox Cluster"></label>
          <label>IP / Label<input class="adm-input" name="ip" value="${esc(g?.ip || '')}" placeholder="192.168.1.50"></label>
        </div>
        <div class="adm-grid2">
          <div class="adm-field"><span class="adm-lbl">Zone Kind</span>
            ${customSelect('kind', GROUP_KINDS.map((k) => ({ value: k.id, label: k.label })), g?.kind || 'zone')}
          </div>
          <div class="adm-field"><span class="adm-lbl">Glow Color</span>
            <div class="adm-colors">
              <input class="adm-input" name="color" id="color-input" value="${esc(g?.color || '#22d3ee')}" placeholder="#22d3ee">
              <div class="adm-swatches">
                ${COLOR_PRESETS.map(
                  (c) => `<button type="button" class="adm-cswatch" data-color="${c}" style="background:${c}" title="${c}"></button>`
                ).join('')}
              </div>
            </div>
          </div>
        </div>
        <div class="adm-grid2">
          <label>Hub Rack Title<input class="adm-input" name="hubLabel" value="${esc(g?.hubLabel || '')}" placeholder="e.g. Proxmox VE · VMs"></label>
          <div class="adm-field"><span class="adm-lbl">Parent Uplink (Switch / Router)</span>
            ${customSelect('parentNode', [{ value: '', label: '(None)' }, ...parentOptions.map((o) => ({ value: o.id, label: o.label }))], g?.parentNode || '')}
          </div>
        </div>
        <div class="adm-grid2">
          <label>Floor Position X <small>(or drag in ✥ Move mode)</small><input class="adm-input" name="cx" type="number" step="2" value="${esc(defX)}"></label>
          <label>Floor Position Z <small>(2-unit grid snap)</small><input class="adm-input" name="cz" type="number" step="2" value="${esc(defZ)}"></label>
        </div>
        <label>Live Telemetry Source (<code>local</code> or Glances <code>/api/4/quicklook</code> URL — blank = simulated)
          <input class="adm-input" name="telemetryUrl" value="${esc(g?.telemetryUrl || '')}" placeholder="local">
        </label>
        <div class="adm-checks">
          <label class="adm-check"><input type="checkbox" name="showHub" ${g?.showHub !== false ? 'checked' : ''}> Show 3D server rack hub in center of zone</label>
        </div>
        <div class="adm-form-foot">
          <button class="btn-primary" type="submit">${isNew ? 'Create Hub' : 'Save Hub'}</button>
          <button class="dc-btn" type="button" data-act="back">Cancel</button>
        </div>
      </form>`;

    body.querySelectorAll('[data-act="back"]').forEach((b) =>
      b.addEventListener('click', (e) => {
        e.preventDefault();
        this.editingGroupId = null;
        requestAnimationFrame(() => this.render());
      })
    );
    body.querySelectorAll('[data-color]').forEach((b) =>
      b.addEventListener('click', () => {
        body.querySelector('#color-input').value = b.dataset.color;
      })
    );
    body.querySelector('#grp-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const next = clone(topo);
      const name = String(fd.get('name')).trim();
      const id = g?.id || uniqueNodeId(next, slugify(name, 'hub'));
      const item = {
        id,
        name,
        ip: String(fd.get('ip') || '').trim(),
        kind: fd.get('kind') || 'zone',
        center: [Number(fd.get('cx') || 0), 0, Number(fd.get('cz') || 0)],
        color: fd.get('color') || '#22d3ee',
        parentNode: fd.get('parentNode') || undefined,
        ...(String(fd.get('hubLabel') || '').trim() ? { hubLabel: String(fd.get('hubLabel')).trim() } : {}),
        ...(String(fd.get('telemetryUrl') || '').trim() ? { telemetryUrl: String(fd.get('telemetryUrl')).trim() } : {}),
        ...(fd.get('showHub') ? {} : { showHub: false }),
        ...(g?.radius ? { radius: g.radius } : {}),
      };
      if (isNew) next.groups.push(item);
      else next.groups = next.groups.map((x) => (x.id === id ? item : x));
      this.editingGroupId = null;
      this._commit(next, isNew ? `Created hub ${name}` : `Updated hub ${name}`);
    });
  }

  /* -------------------------------------------------------- LAN Scanner -- */
  _renderScanner(body) {
    if (this.store.mode !== 'server') {
      body.innerHTML = `
        <div class="adm-callout">
          <div class="dc-blocked-badge">// Docker Self-Hosted Feature</div>
          <h3>LAN Auto-Discovery Scanner</h3>
          <p>Browsers block raw TCP port scanning in static/GitHub Pages mode. Run the self-hosted Docker container to scan your LAN subnet and auto-detect routers, switches, NAS boxes, and 25+ homelab services:</p>
          <pre class="adm-code">docker compose up -d</pre>
          <p>Then open this same <b>LAN Scanner</b> tab — discovered services can be imported into your 3D map with one click.</p>
        </div>`;
      return;
    }

    const topo = this.store.topology;
    const defaultSubnet = this.lastSubnet || this.store.info.defaultSubnet || '192.168.1.0/24';
    const items = this.scanResults?.discovered || [];

    body.innerHTML = `
      <form class="adm-scan-bar" id="scan-form">
        <input class="adm-input" name="subnet" value="${esc(defaultSubnet)}" placeholder="192.168.1.0/24" required>
        <button class="btn-primary" type="submit" ${this.scanning ? 'disabled' : ''}>${this.scanning ? 'Scanning…' : 'Scan LAN'}</button>
        ${
          this.store.info.docker
            ? `<button class="dc-btn" type="button" id="btn-scan-docker" ${this.scanning ? 'disabled' : ''} title="Discover running containers via /var/run/docker.sock">🐳 Docker</button>`
            : ''
        }
      </form>
      ${
        this.scanning
          ? `<div class="adm-callout"><span class="spinner"></span><p>Probing hosts &amp; fingerprinting homelab services on <b>${esc(defaultSubnet)}</b>…</p></div>`
          : this.scanResults
            ? `<div class="adm-toolbar">
                 <span class="adm-count">${items.length} services found across ${this.scanResults.hostsUp} active hosts (${this.scanResults.durationMs} ms)</span>
                 ${items.length ? '<button class="dc-btn primary" type="button" id="btn-add-scanned">Add Selected</button>' : ''}
               </div>
               ${
                 items.length
                   ? `<div class="adm-inline"><span>Assign selected to hub:</span>
                        ${customSelect('', [{ value: '__auto__', label: 'Auto-create hub per host IP' }, ...topo.groups.map((g) => ({ value: g.id, label: g.name }))], '__auto__', 'scan-target-group')}
                      </div>
                      <div class="adm-list">
                        ${items
                          .map(
                            (d, i) => `
                          <label class="adm-row adm-scan-row">
                            <input type="checkbox" data-scan-idx="${i}" checked>
                            <div class="adm-row-icon" data-fallback="${esc((d.name || '?')[0])}">${d.iconUrl ? `<img src="${esc(d.iconUrl)}" alt="" crossorigin="anonymous">` : esc((d.name || '?')[0])}</div>
                            <div class="adm-row-main">
                              <b>${esc(d.name)} <span class="adm-tag">${esc(d.role || 'service')}</span></b>
                              <small>${esc(d.ip)}:${d.port} · ${esc(d.url)}${d.title ? ` · "${esc(d.title)}"` : ''}</small>
                            </div>
                          </label>`
                          )
                          .join('')}
                      </div>`
                   : '<div class="adm-callout"><p>No known homelab services responded on that subnet. Try another CIDR (e.g. <code>10.0.0.0/24</code>).</p></div>'
               }`
            : `<div class="adm-callout"><p>Enter your local LAN CIDR (e.g. <code>192.168.1.0/24</code>) and click <b>Scan LAN</b>. The container probes common homelab ports and fingerprints services automatically.</p></div>`
      }`;

    this._bindIconFallbacks(body);

    body.querySelector('#scan-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const subnet = String(new FormData(e.target).get('subnet')).trim();
      this.lastSubnet = subnet;
      this.scanning = true;
      this.render();
      try {
        this.scanResults = await this.store.scanNetwork(subnet);
        this.onNotify?.(`Scan complete: ${this.scanResults.discovered.length} services detected`, 'ok');
      } catch (err) {
        this.onNotify?.(err.message, 'danger');
      } finally {
        this.scanning = false;
        this.render();
      }
    });

    body.querySelector('#btn-scan-docker')?.addEventListener('click', async () => {
      this.scanning = true;
      this.render();
      try {
        const hostIp = defaultSubnet.split('/')[0].replace(/\.0$/, '.1');
        const res = await this.store.discoverDocker(hostIp);
        this.scanResults = { ...res, hostsUp: 1 };
        this.onNotify?.(`Docker discovery: ${res.discovered.length} containers found`, 'ok');
      } catch (err) {
        this.onNotify?.(err.message, 'danger');
      } finally {
        this.scanning = false;
        this.render();
      }
    });

    body.querySelector('#btn-add-scanned')?.addEventListener('click', () => {
      const checked = [...body.querySelectorAll('[data-scan-idx]:checked')].map((c) => items[Number(c.dataset.scanIdx)]);
      if (!checked.length) return;
      const targetGroup = body.querySelector('#scan-target-group').value;
      const next = clone(topo);
      const switchId = next.services.find((s) => s.role === 'switch')?.id || next.services.find((s) => s.role === 'router')?.id || 'wan';
      const byHost = new Map();
      for (const d of checked) {
        if (!byHost.has(d.ip)) byHost.set(d.ip, []);
        byHost.get(d.ip).push(d);
      }

      let added = 0;
      let zoneIndex = next.groups.filter((g) => g.kind === 'zone').length;
      for (const [hostIp, hostServices] of byHost) {
        let groupId = targetGroup;
        if (targetGroup === '__auto__') {
          const existingGroup = next.groups.find((g) => g.ip === hostIp);
          if (existingGroup) {
            groupId = existingGroup.id;
          } else if (hostServices.length === 1 && ['router', 'switch', 'modem'].includes(hostServices[0].role)) {
            groupId = next.groups[0]?.id || 'core';
          } else {
            groupId = slugify(`host-${hostIp}`);
            const angle = zoneIndex * 1.15;
            const radius = 20 + Math.floor(zoneIndex / 5) * 14;
            next.groups.push({
              id: groupId,
              name: `Host ${hostIp.split('.').pop()}`,
              ip: hostIp,
              kind: 'zone',
              center: [Math.round(Math.cos(angle) * radius), 0, Math.round(Math.sin(angle) * radius + 12)],
              color: zoneIndex % 2 === 0 ? '#34d399' : '#22d3ee',
              parentNode: switchId,
              hubLabel: `Host · ${hostIp}`,
            });
            zoneIndex++;
          }
        }
        for (const d of hostServices) {
          let id = slugify(`${d.name}-${hostIp.split('.').pop()}`);
          if (next.services.some((s) => s.id === id)) id = `${id}-${d.port}`;
          if (next.services.some((s) => s.url === d.url)) continue;
          next.services.push({
            id,
            name: d.name,
            role: d.role || 'service',
            ip: d.port === 80 || d.port === 443 ? d.ip : `${d.ip}:${d.port}`,
            url: d.url,
            iconUrl: d.iconUrl || 'icons/docker.svg',
            description: d.description || `Auto-discovered on ${d.ip}:${d.port}.`,
            group: groupId,
            parentNode: next.groups.find((g) => g.id === groupId)?.kind === 'zone' ? groupId : switchId,
            embed: false,
          });
          added++;
        }
      }
      this._commit(next, `Imported ${added} discovered service${added === 1 ? '' : 's'}`);
    });
  }

  /* --------------------------------------------------- Settings & JSON -- */
  _renderSettings(body) {
    const topo = this.store.topology;
    const sc = topo.statusConfig;
    const hubGroups = topo.groups.filter((g) => g.kind === 'zone' && g.showHub !== false);
    const currentLocalHub = hubGroups.find((g) => g.telemetryUrl === 'local')?.id || '';
    body.innerHTML = `
      <form class="adm-form" id="settings-form">
        <h3>Portal Branding &amp; Popout Cards</h3>
        <div class="adm-grid2">
          <label>Title<input class="adm-input" name="title" value="${esc(topo.meta.title)}"></label>
          <label>Subtitle<input class="adm-input" name="subtitle" value="${esc(topo.meta.subtitle)}"></label>
        </div>
        <div class="adm-grid2">
          <div class="adm-field"><span class="adm-lbl">Default Popout Card Size</span>
            ${customSelect(
              'cardScale',
              [
                { value: '85', label: '85% · Compact' },
                { value: '100', label: '100% · Default (1040×640)' },
                { value: '120', label: '120% · Large' },
                { value: '140', label: '140% · Extra Large' },
                { value: '160', label: '160% · Max (fits viewport)' },
              ],
              String(topo.meta?.cardScale || 100)
            )}
          </div>
          <div class="adm-field" style="justify-content:flex-end;">
            <label class="adm-check"><input type="checkbox" name="applyCardScaleAll"> Apply to all nodes (clear per-node sizes)</label>
          </div>
        </div>

        <h3>Uptime Kuma Health Integration</h3>
        <div class="adm-grid2">
          <div class="adm-field"><span class="adm-lbl">Status Mode</span>
            ${customSelect(
              'mode',
              [
                { value: 'simulated', label: 'Simulated (demo)' },
                { value: 'auto', label: 'Auto (Kuma with simulated fallback)' },
                { value: 'kuma', label: 'Uptime Kuma only' },
                { value: 'off', label: 'Off (no health checks)' },
              ],
              sc.mode
            )}
          </div>
          <label>Status Page Slug<input class="adm-input" name="statusPageSlug" value="${esc(sc.statusPageSlug)}" placeholder="homelab"></label>
        </div>
        <label>Uptime Kuma Base URL ${this.store.mode === 'server' ? '<small>(auto-proxied via Docker backend — zero CORS!)</small>' : ''}
          <input class="adm-input" name="kumaBaseUrl" value="${esc(sc.kumaBaseUrl)}" placeholder="https://status.example.com">
        </label>

        <h3>Host Telemetry (CPU / RAM / Temp)</h3>
        <div class="adm-field"><span class="adm-lbl">Local Host Hub (stream real metrics from the server running NetPrism)</span>
          ${customSelect(
            'localTelemetryHub',
            [{ value: '', label: '(None — simulated)' }, ...hubGroups.map((g) => ({ value: g.id, label: `${g.name}${g.ip ? ` · ${g.ip}` : ''}` }))],
            currentLocalHub
          )}
        </div>
        <div class="adm-hint-box">
          <b>How <code>· LIVE</code> vs <code>· SIM</code> works:</b>
          <ul>
            <li>Hubs without a telemetry source display simulated bars (<code>· SIM</code>).</li>
            <li><b>This host:</b> Select a hub above (or set <code>local</code> in <b>Hubs &amp; Zones → Edit</b>) to stream real CPU, RAM &amp; Temp in Docker mode.</li>
            <li><b>Remote hosts:</b> Run <a href="https://nicolargo.github.io/glances/" target="_blank" rel="noopener">Glances</a> and set a hub's <i>Live Telemetry Source</i> to <code>http://&lt;ip&gt;:61208/api/4/quicklook</code> (allowlist the host via <code>TELEMETRY_ALLOWED_HOSTS</code>).</li>
            <li><b>Privacy:</b> Live telemetry requires Admin unlock by default; set <code>PUBLIC_TELEMETRY=true</code> in Docker to show <code>· LIVE</code> gauges to all viewers.</li>
          </ul>
        </div>
        <div class="adm-form-foot">
          <button class="btn-primary" type="submit">Save Settings</button>
        </div>
      </form>

      <div class="adm-divider"></div>
      <h3>Camera View Bookmarks <small>(press <code>1</code>–<code>9</code> to jump)</small></h3>
      <div class="adm-scan-bar">
        <input class="adm-input" type="text" id="bm-name" placeholder="View name (e.g. TrueNAS Rack, Cameras…)">
        <button class="dc-btn primary" type="button" id="btn-save-bm">+ Save Current View</button>
      </div>
      ${
        (topo.meta?.bookmarks || []).length
          ? `<div class="adm-list">
              ${(topo.meta.bookmarks || [])
                .map(
                  (bm, idx) => `
                <div class="adm-row">
                  <div class="adm-row-icon" style="font-size:12px;">${idx + 1}</div>
                  <div class="adm-row-main">
                    <b>${esc(bm.name)}</b>
                    <small>Key ${idx + 1} · pos [${bm.position.map((n) => Math.round(n)).join(', ')}]</small>
                  </div>
                  <div class="adm-row-acts">
                    <button class="dc-btn" type="button" data-fly-bm="${idx}" title="Fly to view">▶</button>
                    <button class="dc-btn danger" type="button" data-del-bm="${idx}" title="Delete bookmark">✕</button>
                  </div>
                </div>`
                )
                .join('')}
            </div>`
          : '<small style="color:var(--text-dim);">Orbit to any angle you like and click <b>+ Save Current View</b> to bind it to number keys 1–9.</small>'
      }

      <div class="adm-divider"></div>
      <h3>Import / Export <code>topology.json</code></h3>
      <div class="adm-actions">
        <button class="dc-btn primary" type="button" id="btn-export">⬇ Export JSON</button>
        <label class="dc-btn">⬆ Import JSON<input type="file" id="file-import" accept=".json,application/json" hidden></label>
        <button class="dc-btn danger" type="button" id="btn-reset">↺ Reset to Demo</button>
        ${this.store.info.authRequired ? '<button class="dc-btn" type="button" id="btn-logout">Lock Admin</button>' : ''}
      </div>`;

    body.querySelector('#settings-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const next = clone(topo);
      next.meta.title = String(fd.get('title') || 'NetPrism').trim();
      next.meta.subtitle = String(fd.get('subtitle') || '3D Network Topology').trim();
      const globalScale = Number(fd.get('cardScale') || 100);
      if (Number.isFinite(globalScale) && globalScale >= 50 && globalScale <= 200) {
        if (globalScale === 100) delete next.meta.cardScale;
        else next.meta.cardScale = Math.round(globalScale);
      }
      if (fd.get('applyCardScaleAll')) {
        for (const s of next.services) delete s.cardScale;
      }
      next.statusConfig.mode = fd.get('mode');
      next.statusConfig.statusPageSlug = String(fd.get('statusPageSlug') || 'homelab').trim();
      next.statusConfig.kumaBaseUrl = String(fd.get('kumaBaseUrl') || '').trim();
      const localHub = String(fd.get('localTelemetryHub') || '');
      for (const grp of next.groups) {
        if (grp.id === localHub) grp.telemetryUrl = 'local';
        else if (grp.telemetryUrl === 'local') delete grp.telemetryUrl;
      }
      this._commit(next, 'Settings saved');
    });

    body.querySelector('#btn-save-bm')?.addEventListener('click', () => {
      const pose = this.getCameraPose?.();
      if (!pose) return;
      const name = String(body.querySelector('#bm-name')?.value || '').trim() || `View ${(topo.meta?.bookmarks?.length || 0) + 1}`;
      const next = clone(topo);
      next.meta.bookmarks = [...(next.meta.bookmarks || []), { name, position: pose.position, target: pose.target }].slice(0, 9);
      this._commit(next, `Saved camera view "${name}"`);
    });
    body.querySelectorAll('[data-fly-bm]').forEach((b) =>
      b.addEventListener('click', () => {
        const bm = topo.meta?.bookmarks?.[Number(b.dataset.flyBm)];
        if (bm) this.onFlyBookmark?.(bm);
      })
    );
    body.querySelectorAll('[data-del-bm]').forEach((b) =>
      b.addEventListener('click', () => {
        const idx = Number(b.dataset.delBm);
        const next = clone(topo);
        next.meta.bookmarks = (next.meta.bookmarks || []).filter((_, i) => i !== idx);
        if (!next.meta.bookmarks.length) delete next.meta.bookmarks;
        this._commit(next, 'Removed camera bookmark');
      })
    );

    body.querySelector('#btn-export').addEventListener('click', () => this.store.exportFile());
    body.querySelector('#file-import').addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const parsed = normalizeTopology(JSON.parse(await file.text()));
        await this._commit(parsed, `Imported ${file.name}`, { resetHistory: true });
      } catch (err) {
        this.onNotify?.(`Invalid JSON: ${err.message}`, 'danger');
      }
      e.target.value = '';
    });
    body.querySelector('#btn-reset').addEventListener('click', async () => {
      const starter = await this.store.resetToStarter();
      this.onApply(starter, { resetHistory: true });
      this.onNotify?.('Reset to starter demo topology', 'info');
      this.render();
    });
    body.querySelector('#btn-logout')?.addEventListener('click', () => {
      this.store.logout();
      this.render();
    });
  }
}
