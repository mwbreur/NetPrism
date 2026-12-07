import * as THREE from 'three';
import { STATE_COLORS } from './panels.js';
import { THEME } from './config.js';

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/* ============================================================================
 *  Top navigation HUD
 * ========================================================================== */
export class TopBar {
  constructor(root, { groups, onService, onGroup, onOverview, onToggleMode, onOpenAdmin, onFilterStatus }) {
    this.root = root;
    this.onService = onService;
    this.onGroup = onGroup;
    this.onFilterStatus = onFilterStatus;
    this.statusFilter = null;
    this.chips = new Map();
    this.groupEls = new Map();
    this.serviceToGroup = new Map();
    this.expandedGroup = null;
    this.nav = root.querySelector('#hud-nav');
    this.setGroups(groups);
    root.querySelector('#btn-overview').addEventListener('click', () => {
      this.setExpandedGroup(null);
      onOverview();
    });
    this.modeBtn = root.querySelector('#btn-mode');
    this.modeBtn.addEventListener('click', onToggleMode);
    root.querySelector('#btn-admin')?.addEventListener('click', onOpenAdmin);

    // horizontal wheel scrolling for the chip strip
    this.nav.addEventListener(
      'wheel',
      (e) => {
        if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
          this.nav.scrollLeft += e.deltaY;
          e.preventDefault();
        }
      },
      { passive: false }
    );
    this.sourceEl = root.querySelector('#hud-source');
    this.countEl = root.querySelector('#hud-counts');
    this.countEl.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-filter]');
      if (!btn) return;
      const st = btn.dataset.filter;
      this.statusFilter = this.statusFilter === st ? null : st;
      this.countEl.querySelectorAll('[data-filter]').forEach((b) => b.classList.toggle('is-active', b.dataset.filter === this.statusFilter));
      this.onFilterStatus?.(this.statusFilter);
    });
  }

  clearStatusFilter() {
    if (!this.statusFilter) return;
    this.statusFilter = null;
    this.countEl.querySelectorAll('[data-filter]').forEach((b) => b.classList.remove('is-active'));
    this.onFilterStatus?.(null);
  }

  setExpandedGroup(groupId) {
    this.expandedGroup = groupId || null;
    for (const [gid, el] of this.groupEls) {
      el.classList.toggle('is-expanded', gid === this.expandedGroup);
      el.querySelector('.nav-group-btn')?.setAttribute('aria-expanded', String(gid === this.expandedGroup));
    }
    if (this.expandedGroup) {
      this.groupEls.get(this.expandedGroup)?.scrollIntoView({ behavior: 'smooth', inline: 'nearest', block: 'nearest' });
    }
  }

  setGroups(groups) {
    this.chips.clear();
    this.groupEls.clear();
    this.serviceToGroup.clear();
    this.groupsData = groups.filter((g) => g.services.length);
    this.nav.innerHTML = this.groupsData
      .map(
        (g) => `
        <div class="nav-group" data-group-wrap="${esc(g.id)}" style="--gc:${g.color}">
          <button class="nav-group-btn" data-group="${esc(g.id)}" type="button" aria-expanded="false" title="Expand &amp; fly to ${esc(g.name)}">
            <i class="g-dot"></i>
            ${esc(g.name)} <span class="pill-count">${g.services.length}</span>
            <span class="g-chev">▸</span>
          </button>
          <div class="nav-group-chips">
            ${g.services
              .map(
                (s) => `
              <button class="nav-chip" data-service="${esc(s.id)}" type="button" title="${esc(s.name)} — ${esc(s.ip)}">
                <i class="dot"></i>
                ${s.iconUrl ? `<img src="${esc(s.iconUrl)}" alt="" loading="lazy">` : ''}
                <span>${esc(s.name)}</span>
              </button>`
              )
              .join('')}
          </div>
        </div>`
      )
      .join('');
    this.nav.querySelectorAll('[data-group-wrap]').forEach((wrap) => {
      this.groupEls.set(wrap.dataset.groupWrap, wrap);
    });
    for (const g of this.groupsData) {
      for (const s of g.services) this.serviceToGroup.set(s.id, g.id);
    }
    this.nav.querySelectorAll('[data-service]').forEach((b) => {
      this.chips.set(b.dataset.service, b);
      b.addEventListener('click', () => this.onService(b.dataset.service));
    });
    this.nav.querySelectorAll('[data-group]').forEach((b) =>
      b.addEventListener('click', () => {
        const gid = b.dataset.group;
        if (this.expandedGroup === gid) {
          this.setExpandedGroup(null);
        } else {
          this.setExpandedGroup(gid);
          this.onGroup(gid);
        }
      })
    );
    if (this.expandedGroup && !this.groupEls.has(this.expandedGroup)) this.expandedGroup = null;
    if (this.expandedGroup) this.setExpandedGroup(this.expandedGroup);
  }

  setMode(mode) {
    this.modeBtn.querySelector('[data-m="orbit"]').classList.toggle('is-active', mode === 'orbit');
    this.modeBtn.querySelector('[data-m="fly"]').classList.toggle('is-active', mode === 'fly');
  }

  setActive(id) {
    if (id && this.serviceToGroup.has(id)) {
      this.setExpandedGroup(this.serviceToGroup.get(id));
    }
    for (const [sid, el] of this.chips) el.classList.toggle('is-active', sid === id);
    if (id) this.chips.get(id)?.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
  }

  updateStatus(statusService) {
    for (const [id, el] of this.chips) {
      const st = statusService.get(id)?.state || 'unknown';
      el.dataset.state = st;
      el.style.setProperty('--dot', STATE_COLORS[st]);
    }
    for (const g of this.groupsData || []) {
      const wrap = this.groupEls.get(g.id);
      if (!wrap) continue;
      const states = g.services.map((s) => statusService.get(s.id)?.state || 'unknown');
      const worst = states.includes('down') ? 'down' : states.includes('degraded') ? 'degraded' : states.includes('up') ? 'up' : 'unknown';
      wrap.dataset.state = worst;
      wrap.style.setProperty('--gdot', STATE_COLORS[worst]);
    }
    const src = statusService.source;
    const isOff = src === 'off';
    this.sourceEl.hidden = isOff;
    this.countEl.hidden = isOff;
    if (isOff) return;
    const label =
      src === 'kuma' ? 'Kuma live' : src === 'simulated' ? 'Simulated' : src === 'kuma-offline' ? 'Kuma offline' : 'Connecting';
    this.sourceEl.dataset.src = src;
    this.sourceEl.querySelector('span').textContent = label;
    this.sourceEl.title =
      src === 'kuma'
        ? `Live data from Uptime Kuma · updated ${statusService.lastUpdate?.toLocaleTimeString() ?? ''}`
        : `Uptime Kuma unreachable (${statusService.lastError || 'n/a'}) — showing simulated health data`;
    const c = statusService.summary();
    const f = this.statusFilter;
    this.countEl.innerHTML = `<button type="button" class="hc-btn ${f === 'up' ? 'is-active' : ''}" data-filter="up" title="Spotlight healthy nodes"><b class="up">${c.up}</b><span>up</span></button>${
      c.degraded ? `<button type="button" class="hc-btn ${f === 'degraded' ? 'is-active' : ''}" data-filter="degraded" title="Spotlight slow/degraded nodes"><b class="deg">${c.degraded}</b><span>slow</span></button>` : ''
    }${c.down ? `<button type="button" class="hc-btn ${f === 'down' ? 'is-active' : ''}" data-filter="down" title="Spotlight offline nodes"><b class="down">${c.down}</b><span>down</span></button>` : ''}`;
  }
}

/* ============================================================================
 *  2D top-down radar / mini-map
 * ========================================================================== */
export class Radar {
  constructor(canvas, { layout, onNavigate }) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.onNavigate = onNavigate;
    this.dpr = Math.min(window.devicePixelRatio, 2);
    this.size = canvas.clientWidth || 220;
    canvas.width = this.size * this.dpr;
    canvas.height = this.size * this.dpr;
    this.statusOf = () => null;
    this.focusId = null;
    this.sweep = 0;
    this.setLayout(layout);

    canvas.addEventListener('click', (e) => {
      const r = canvas.getBoundingClientRect();
      const p = this.toWorld((e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height);
      onNavigate?.(p);
    });
  }

  setLayout(layout) {
    this.layout = layout;
    const box = new THREE.Box2();
    for (const n of layout.nodes.values()) box.expandByPoint(new THREE.Vector2(n.position.x, n.position.z));
    for (const g of layout.groups) {
      const r = g.radius || 2;
      box.expandByPoint(new THREE.Vector2(g.center[0] - r, g.center[2] - r));
      box.expandByPoint(new THREE.Vector2(g.center[0] + r, g.center[2] + r));
    }
    if (box.isEmpty()) {
      this.center = new THREE.Vector2(0, 0);
      this.span = 40;
    } else {
      this.center = box.getCenter(new THREE.Vector2());
      const s = box.getSize(new THREE.Vector2());
      this.span = Math.max(s.x, s.y, 16) * 1.28;
    }
  }

  toMap(x, z) {
    const S = this.size;
    return [((x - this.center.x) / this.span + 0.5) * S, ((z - this.center.y) / this.span + 0.5) * S];
  }

  toWorld(u, v) {
    return new THREE.Vector3((u - 0.5) * this.span + this.center.x, 0, (v - 0.5) * this.span + this.center.y);
  }

  draw(dt, camera, target) {
    const { ctx, size: S, dpr } = this;
    this.sweep += dt * 1.4;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, S, S);

    // backdrop rings + sweep
    const cx = S / 2;
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cx, S / 2 - 1, 0, Math.PI * 2);
    ctx.clip();
    ctx.fillStyle = 'rgba(5, 10, 22, 0.55)';
    ctx.fillRect(0, 0, S, S);
    ctx.strokeStyle = 'rgba(34, 211, 238, 0.12)';
    ctx.lineWidth = 1;
    for (let r = S / 8; r < S / 2; r += S / 8) {
      ctx.beginPath();
      ctx.arc(cx, cx, r, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.moveTo(cx, 0);
    ctx.lineTo(cx, S);
    ctx.moveTo(0, cx);
    ctx.lineTo(S, cx);
    ctx.stroke();
    const sweepGrad = ctx.createConicGradient ? ctx.createConicGradient(this.sweep, cx, cx) : null;
    if (sweepGrad) {
      sweepGrad.addColorStop(0, 'rgba(34, 211, 238, 0.22)');
      sweepGrad.addColorStop(0.12, 'rgba(34, 211, 238, 0)');
      sweepGrad.addColorStop(1, 'rgba(34, 211, 238, 0)');
      ctx.fillStyle = sweepGrad;
      ctx.fillRect(0, 0, S, S);
    }

    // zones
    for (const g of this.layout.groups) {
      if (g.kind !== 'zone') continue;
      const [x, y] = this.toMap(g.center[0], g.center[2]);
      const r = (g.radius / this.span) * S;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fillStyle = hexA(g.color, 0.07);
      ctx.fill();
      ctx.strokeStyle = hexA(g.color, 0.45);
      ctx.setLineDash([3, 3]);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // edges
    ctx.strokeStyle = 'rgba(52, 211, 153, 0.28)';
    ctx.lineWidth = 1;
    for (const e of this.layout.edges) {
      const a = this.layout.nodes.get(e.from).position;
      const b = this.layout.nodes.get(e.to).position;
      const [x1, y1] = this.toMap(a.x, a.z);
      const [x2, y2] = this.toMap(b.x, b.z);
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    }

    // nodes
    for (const n of this.layout.nodes.values()) {
      const [x, y] = this.toMap(n.position.x, n.position.z);
      if (n.type === 'service') {
        const st = this.statusOf(n.id)?.state || 'unknown';
        const col = STATE_COLORS[st];
        const focused = n.id === this.focusId;
        ctx.beginPath();
        ctx.arc(x, y, focused ? 4.5 : 3, 0, Math.PI * 2);
        ctx.fillStyle = col;
        ctx.shadowColor = col;
        ctx.shadowBlur = st === 'down' ? 10 + 6 * Math.sin(this.sweep * 4) : 6;
        ctx.fill();
        ctx.shadowBlur = 0;
        if (focused) {
          ctx.strokeStyle = '#fff';
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.arc(x, y, 8, 0, Math.PI * 2);
          ctx.stroke();
        }
      } else {
        ctx.fillStyle = n.type === 'virtual' ? THEME.cyanBright : 'rgba(219, 231, 255, 0.85)';
        ctx.fillRect(x - 3, y - 3, 6, 6);
      }
    }

    // camera + view cone
    const [px, py] = this.toMap(camera.position.x, camera.position.z);
    const dir = new THREE.Vector3();
    camera.getWorldDirection(dir);
    const ang = Math.atan2(dir.z, dir.x);
    const half = THREE.MathUtils.degToRad(camera.fov * 0.5) * Math.max(1, camera.aspect * 0.8);
    const len = S * 0.32;
    const cone = ctx.createRadialGradient(px, py, 0, px, py, len);
    cone.addColorStop(0, 'rgba(251, 191, 36, 0.4)');
    cone.addColorStop(1, 'rgba(251, 191, 36, 0)');
    ctx.fillStyle = cone;
    ctx.beginPath();
    ctx.moveTo(px, py);
    ctx.arc(px, py, len, ang - half, ang + half);
    ctx.closePath();
    ctx.fill();
    ctx.save();
    ctx.translate(px, py);
    ctx.rotate(ang);
    ctx.beginPath();
    ctx.moveTo(8, 0);
    ctx.lineTo(-5, 5);
    ctx.lineTo(-2, 0);
    ctx.lineTo(-5, -5);
    ctx.closePath();
    ctx.fillStyle = THEME.amber;
    ctx.shadowColor = THEME.amber;
    ctx.shadowBlur = 8;
    ctx.fill();
    ctx.restore();
    if (target) {
      const [tx, ty] = this.toMap(target.x, target.z);
      ctx.strokeStyle = 'rgba(251, 191, 36, 0.55)';
      ctx.beginPath();
      ctx.arc(tx, ty, 3, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();

    // outer ring + north
    ctx.strokeStyle = 'rgba(34, 211, 238, 0.45)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(cx, cx, S / 2 - 1, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = THEME.cyanBright;
    ctx.font = '700 9px Orbitron, monospace';
    ctx.textAlign = 'center';
    ctx.fillText('N', cx, 12);
  }
}

function hexA(hex, a) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
}

export function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

export function renderFocusBanner(el, serviceName) {
  el.textContent = '';
  const kicker = document.createElement('span');
  kicker.className = 'fb-kicker';
  kicker.textContent = 'Focus';
  const name = document.createElement('b');
  name.textContent = String(serviceName ?? '');
  const hint = document.createElement('span');
  hint.className = 'fb-hint';
  hint.textContent = 'ESC / click outside to exit';
  el.append(kicker, name, hint);
}

/* ============================================================================
 *  Toast notifications (status changes & admin messages — pure textContent)
 * ========================================================================== */
export function toast(container, title, message, kind = 'info') {
  const el = document.createElement('div');
  el.className = `toast toast-${kind}`;
  const dot = document.createElement('i');
  dot.style.background = `var(--${kind})`;
  const b = document.createElement('b');
  b.textContent = String(title ?? '');
  const span = document.createElement('span');
  span.textContent = String(message ?? '');
  el.append(dot, b, span);
  container.appendChild(el);
  requestAnimationFrame(() => el.classList.add('is-in'));
  setTimeout(() => {
    el.classList.remove('is-in');
    setTimeout(() => el.remove(), 400);
  }, 4200);
  while (container.children.length > 4) container.firstChild.remove();
  return el;
}
