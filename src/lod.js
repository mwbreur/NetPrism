import * as THREE from 'three';
import { STATE_COLORS, STATE_LABEL } from './panels.js';

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/**
 * High-detail LOD: a real DOM card (live iframe + control card) mounted when
 * zoomed into a 3D panel, and completely torn down (iframe → about:blank,
 * DOM removed) when zooming out. Uses screen-space projection instead of
 * CSS3D matrix3d so cross-origin iframes composite cleanly in all browsers.
 */
export class DetailView {
  constructor(container, { statusService, groupsById, onClose }) {
    this.layer = document.createElement('div');
    this.layer.className = 'detail-layer';
    container.appendChild(this.layer);
    this.statusService = statusService;
    this.groupsById = groupsById;
    this.onClose = onClose;
    this.el = null;
    this.panel = null;
    this.tab = 'live';
    this.defaultCardScale = 100;
    this._proj = new THREE.Vector3();
  }

  get mounted() {
    return !!this.el;
  }

  setSize() {
    // responsive via CSS viewport units
  }

  mount(panel) {
    if (this.panel === panel) return;
    this.unmount();
    this.panel = panel;
    const s = panel.service;
    this.tab = s.embed === false ? 'details' : 'live';

    const el = document.createElement('div');
    el.className = 'detail-card';
    const scalePct = Number(s.cardScale || this.defaultCardScale || 100);
    el.style.setProperty('--card-scale', String(Math.min(2, Math.max(0.5, scalePct / 100))));
    el.innerHTML = `
      <header class="dc-head">
        <div class="dc-icon">${s.iconUrl ? `<img src="${esc(s.iconUrl)}" alt="">` : esc(s.name[0])}</div>
        <div class="dc-title">
          <span class="dc-kicker">// ${esc(this.groupsById.get(s.group)?.name || s.group)}</span>
          <h2>${esc(s.name)}</h2>
        </div>
        <span class="ip-chip">${esc(s.ip)}</span>
        <span class="dc-status" data-role="status"></span>
        <nav class="dc-tabs">
          <button data-tab="live" type="button">Live view</button>
          <button data-tab="details" type="button">Control card</button>
        </nav>
        <a class="dc-btn" href="${esc(s.url)}" target="_blank" rel="noopener">Open ↗</a>
        <button class="dc-btn dc-max" type="button" data-act="maximize" title="Toggle full size">⛶</button>
        <button class="dc-btn dc-close" type="button" title="Close (Esc)">✕</button>
      </header>
      <div class="dc-body">
        <section class="dc-live" data-pane="live">
          ${
            s.embed === false
              ? `<div class="dc-blocked">
                   <div class="dc-blocked-badge">// Direct Launch Required</div>
                   <h3>${esc(s.name)} cannot be embedded in a cross-origin iframe</h3>
                   <p>${esc(s.embedReason || 'This service blocks iframe embedding via X-Frame-Options, CSP, or SameSite cookies.')}</p>
                   <div class="dc-blocked-actions">
                     <a class="dc-btn primary" href="${esc(s.url)}" target="_blank" rel="noopener">Open ${esc(s.name)} in New Tab ↗</a>
                     <button class="dc-btn" type="button" data-act="force-iframe">Try sandboxed iframe anyway</button>
                   </div>
                 </div>`
              : `<div class="dc-loading"><span class="spinner"></span>Connecting to ${esc(s.url)}…
                   <small>If the frame stays empty, the service forbids embedding (X-Frame-Options / CSP frame-ancestors)
                   or is served over plain HTTP. Use <b>Open ↗</b> instead.</small></div>`
          }
        </section>
        <section class="dc-details" data-pane="details"></section>
      </div>`;

    el.querySelector('.dc-close').addEventListener('click', () => this.onClose?.());
    el.querySelector('[data-act="maximize"]')?.addEventListener('click', (e) => {
      const maxed = el.classList.toggle('is-maximized');
      e.currentTarget.textContent = maxed ? '🗗' : '⛶';
      e.currentTarget.title = maxed ? 'Restore card size' : 'Toggle full size';
    });
    el.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => this.setTab(b.dataset.tab)));
    el.querySelector('[data-act="force-iframe"]')?.addEventListener('click', () => this._ensureIframe(true));
    // keep pointer interactions inside the card from reaching the 3D canvas
    ['pointerdown', 'wheel', 'click'].forEach((evt) => el.addEventListener(evt, (e) => e.stopPropagation(), { passive: true }));

    this.el = el;
    this.layer.appendChild(el);
    this.setTab(this.tab);
    this.refresh();
    requestAnimationFrame(() => el.classList.add('is-in'));
  }

  setTab(tab) {
    this.tab = tab;
    if (!this.el) return;
    this.el.querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('is-active', b.dataset.tab === tab));
    this.el.querySelectorAll('[data-pane]').forEach((p) => p.classList.toggle('is-active', p.dataset.pane === tab));
    if (tab === 'live' && this.panel?.service.embed !== false) this._ensureIframe(false);
  }

  _ensureIframe(force = false) {
    const pane = this.el.querySelector('.dc-live');
    if (pane.querySelector('iframe')) return;
    if (force) {
      pane.innerHTML = `<div class="dc-loading"><span class="spinner"></span>Connecting to ${esc(this.panel.service.url)}…
        <small>Sandboxed iframe (top-window navigation disabled so the app cannot hijack this tab).</small></div>`;
    }
    const f = document.createElement('iframe');
    f.src = this.panel.service.url;
    f.loading = 'eager';
    if (this.panel.service.sandbox) {
      // Block frame-busting scripts (top.location = ...) from hijacking the tab
      f.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms allow-popups');
    }
    f.allow = 'fullscreen; clipboard-read; clipboard-write';
    f.title = this.panel.service.name;
    f.addEventListener('load', () => pane.classList.add('is-loaded'));
    pane.appendChild(f);
  }

  /** Re-render status-dependent parts (called on every status update). */
  refresh() {
    if (!this.el) return;
    const s = this.panel.service;
    const st = this.statusService.get(s.id) || { state: 'unknown' };
    const color = STATE_COLORS[st.state];
    this.el.style.setProperty('--state', color);
    this.el.dataset.state = st.state;
    const pill = this.el.querySelector('[data-role="status"]');
    pill.innerHTML = `<i></i>${STATE_LABEL[st.state]}${st.latency != null && st.state !== 'down' ? ` · ${st.latency} ms` : ''}`;

    const hist = st.history || [];
    const maxLat = Math.max(60, ...hist.filter((v) => v > 0));
    const bars = hist
      .map((v) => {
        const h = v < 0 ? 100 : Math.max(6, (v / maxLat) * 100);
        const cls = v < 0 ? 'down' : v > 900 ? 'slow' : 'ok';
        return `<span class="${cls}" style="height:${h}%"></span>`;
      })
      .join('');
    const sim = this.statusService.source === 'simulated' || this.statusService.config.mode === 'simulated';
    const group = this.groupsById.get(s.group);
    this.el.querySelector('.dc-details').innerHTML = `
      <p class="dc-desc">${esc(s.description)}</p>
      <div class="dc-stats">
        <div><label>Status</label><b style="color:${color}">${STATE_LABEL[st.state]}</b></div>
        <div><label>Latency</label><b>${st.latency != null ? `${st.latency} ms` : '—'}</b></div>
        <div><label>Uptime 24h</label><b>${st.uptime24 != null ? `${(st.uptime24 * 100).toFixed(2)}%` : '—'}</b></div>
        <div><label>Last check</label><b>${st.checkedAt ? st.checkedAt.toLocaleTimeString() : '—'}</b></div>
        <div><label>Host</label><b>${esc(group?.name || s.group)} <small>${esc(group?.ip || '')}</small></b></div>
        <div><label>Uplink</label><b>${esc(s.parentNode || '—')}</b></div>
        <div><label>Source</label><b>${esc(st.source === 'sim' ? 'Simulated' : st.source === 'kuma' ? 'Uptime Kuma' : st.source === 'probe' ? 'Direct probe' : st.source)}</b></div>
        <div><label>Message</label><b class="dc-msg">${esc(st.message || '—')}</b></div>
      </div>
      <div class="dc-spark"><label>Response time · last ${hist.length} checks</label><div class="bars">${bars}</div></div>
      <div class="dc-actions">
        <a class="dc-btn primary" href="${esc(s.url)}" target="_blank" rel="noopener">Open ${esc(s.name)} ↗</a>
        ${s.embed === false ? '' : '<button class="dc-btn" type="button" data-act="live">Load live view</button>'}
        <button class="dc-btn" type="button" data-act="recheck">Re-check now</button>
        ${
          sim
            ? `<span class="dc-sep"></span>
               <button class="dc-btn warn" type="button" data-act="degraded">Simulate degraded</button>
               <button class="dc-btn danger" type="button" data-act="down">Simulate outage</button>
               <button class="dc-btn" type="button" data-act="clear">Restore</button>`
            : ''
        }
      </div>`;
    this.el.querySelectorAll('.dc-details [data-act]').forEach((b) =>
      b.addEventListener('click', () => {
        const act = b.dataset.act;
        if (act === 'live') this.setTab('live');
        else if (act === 'recheck') this.statusService.refresh();
        else if (act === 'clear') this.statusService.force(s.id, null);
        else if (act === 'degraded' || act === 'down') this.statusService.force(s.id, act);
      })
    );
  }

  unmount() {
    if (!this.el) return;
    const f = this.el.querySelector('iframe');
    if (f) f.src = 'about:blank';
    this.el.remove();
    this.el = null;
    this.panel = null;
  }

  render(camera) {
    if (!this.el || !this.panel) return;
    // Gently track slight camera pan/orbit offsets while staying framed inside the HUD
    this.panel.group.updateMatrixWorld();
    this.panel.group.getWorldPosition(this._proj);
    this._proj.project(camera);
    const ox = THREE.MathUtils.clamp(this._proj.x * 40, -36, 36);
    const oy = THREE.MathUtils.clamp(-this._proj.y * 24, -20, 20);
    this.el.style.setProperty('--ox', `${ox.toFixed(1)}px`);
    this.el.style.setProperty('--oy', `${oy.toFixed(1)}px`);
  }
}
