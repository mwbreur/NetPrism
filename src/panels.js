import * as THREE from 'three';
import { RENDER_CONFIG, THEME } from './config.js';

export const STATE_COLORS = {
  up: THEME.emerald,
  degraded: THEME.amber,
  down: THEME.red,
  maintenance: '#60a5fa',
  unknown: THEME.textDim,
};

export const STATE_LABEL = {
  up: 'ONLINE',
  degraded: 'DEGRADED',
  down: 'OFFLINE',
  maintenance: 'MAINTENANCE',
  unknown: 'UNKNOWN',
};

const iconCache = new Map();
export function loadIcon(url) {
  if (!url) return Promise.resolve({ img: null, failed: false });
  if (iconCache.has(url)) return iconCache.get(url);
  const p = new Promise((resolve) => {
    const img = new Image();
    if (!url.startsWith('data:')) img.crossOrigin = 'anonymous'; // keeps canvases untainted (fails cleanly without CORS)
    img.decoding = 'async';
    img.onload = () => {
      if (img.naturalWidth > 0 && img.naturalHeight > 0) {
        resolve({ img, failed: false });
      } else {
        resolve({ img: null, failed: true });
      }
    };
    img.onerror = () => resolve({ img: null, failed: true });
    img.src = url;
  });
  iconCache.set(url, p);
  return p;
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function hexA(hex, a) {
  const safe = typeof hex === 'string' && hex.startsWith('#') ? hex : THEME.textDim;
  const n = parseInt(safe.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
}

function setSpacing(ctx, px) {
  if ('letterSpacing' in ctx) ctx.letterSpacing = `${px}px`;
}

function wrapLines(ctx, text, maxWidth, maxLines) {
  const words = text.split(/\s+/);
  const lines = [];
  let line = '';
  for (const w of words) {
    const test = line ? `${line} ${w}` : w;
    if (ctx.measureText(test).width > maxWidth && line) {
      lines.push(line);
      line = w;
      if (lines.length === maxLines) break;
    } else line = test;
  }
  if (lines.length < maxLines && line) lines.push(line);
  if (lines.length === maxLines && words.join(' ').length > lines.join(' ').length) {
    let last = lines[maxLines - 1];
    while (ctx.measureText(`${last}…`).width > maxWidth && last.length) last = last.slice(0, -1);
    lines[maxLines - 1] = `${last.trimEnd()}…`;
  }
  return lines;
}

/** Soft additive glow frame, shared by every panel (tinted per state). */
let glowTexture = null;
function getGlowTexture() {
  if (glowTexture) return glowTexture;
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 340;
  const ctx = c.getContext('2d');
  const inset = 70;
  for (let i = 26; i >= 1; i--) {
    ctx.strokeStyle = `rgba(255,255,255,${0.022 + (26 - i) * 0.0015})`;
    ctx.lineWidth = i * 4.2;
    roundRect(ctx, inset, inset, c.width - inset * 2, c.height - inset * 2, 34);
    ctx.stroke();
  }
  ctx.globalCompositeOperation = 'destination-out';
  roundRect(ctx, inset + 6, inset + 6, c.width - inset * 2 - 12, c.height - inset * 2 - 12, 30);
  ctx.fill();
  glowTexture = new THREE.CanvasTexture(c);
  glowTexture.colorSpace = THREE.SRGBColorSpace;
  return glowTexture;
}

/**
 * A single service rendered as a floating glassmorphic card.
 * Overview LOD = lightweight CanvasTexture on a plane (crisp & cheap).
 */
export class ServicePanel {
  constructor(service, groupInfo, renderer) {
    this.service = service;
    this.groupInfo = groupInfo;
    const { panelWidth: W, panelHeight: H, textureWidth, textureHeight } = RENDER_CONFIG;
    this.W = W;
    this.H = H;

    this.canvas = document.createElement('canvas');
    this.canvas.width = textureWidth;
    this.canvas.height = textureHeight;
    this.ctx = this.canvas.getContext('2d');
    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.anisotropy = renderer.capabilities.getMaxAnisotropy();
    this.texture.generateMipmaps = true;
    this.texture.minFilter = THREE.LinearMipmapLinearFilter;

    this.group = new THREE.Group();
    this.group.name = `panel:${service.id}`;

    this.mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(W, H),
      new THREE.MeshBasicMaterial({ map: this.texture, transparent: true, depthWrite: false, side: THREE.DoubleSide, toneMapped: false })
    );
    this.mesh.renderOrder = 3;
    this.mesh.userData.panel = this;

    this.haloMat = new THREE.MeshBasicMaterial({
      map: getGlowTexture(),
      color: new THREE.Color(STATE_COLORS.unknown),
      transparent: true,
      opacity: 0.55,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
      toneMapped: false,
    });
    this.halo = new THREE.Mesh(new THREE.PlaneGeometry(W * 1.42, H * 1.62), this.haloMat);
    this.halo.position.z = -0.03;
    this.halo.renderOrder = 2;

    this.group.add(this.halo, this.mesh);

    this.basePosition = new THREE.Vector3();
    this.phase = Math.random() * Math.PI * 2;
    this.yaw = 0;
    this.locked = false; // true while focused (no billboard / bob)
    this.hover = 0;
    this.hovered = false;
    this.status = { state: 'unknown', latency: null, history: [] };
    this.haloColor = new THREE.Color(STATE_COLORS.unknown);
    this.dimmed = false;
    this.icon = null;
    this.iconFailed = false;
    loadIcon(service.iconUrl)
      .then(({ img, failed }) => {
        this.icon = img;
        this.iconFailed = failed;
        this.draw();
      })
      .catch(() => {
        this.icon = null;
        this.iconFailed = true;
        this.draw();
      });
    this.draw();
  }

  setPosition(v) {
    this.basePosition.copy(v);
    this.group.position.copy(v);
  }

  setStatus(status) {
    this.status = status;
    this.haloColor.set(STATE_COLORS[status.state] || STATE_COLORS.unknown);
    this.draw();
  }

  setDimmed(dimmed) {
    this.dimmed = Boolean(dimmed);
  }

  /** Normal the card currently faces (world space). */
  getNormal(out = new THREE.Vector3()) {
    return out.set(Math.sin(this.yaw), 0, Math.cos(this.yaw));
  }

  update(dt, t, camera) {
    if (!this.locked) {
      const dx = camera.position.x - this.group.position.x;
      const dz = camera.position.z - this.group.position.z;
      const target = Math.atan2(dx, dz);
      let d = target - this.yaw;
      d = Math.atan2(Math.sin(d), Math.cos(d));
      this.yaw += d * Math.min(1, dt * 6);
      this.group.rotation.y = this.yaw;
      this.group.position.y = this.basePosition.y + Math.sin(t * 0.9 + this.phase) * 0.07;
    }
    this.hover += ((this.hovered ? 1 : 0) - this.hover) * Math.min(1, dt * 10);
    const s = 1 + this.hover * 0.05;
    this.group.scale.setScalar(s);

    const st = this.status.state;
    const pulse = st === 'down' ? 0.55 + 0.45 * Math.sin(t * 5) : st === 'degraded' ? 0.75 + 0.25 * Math.sin(t * 2.5) : 0.85;
    const targetOp = this.dimmed ? 0.18 : 1;
    if (this.mesh?.material) {
      this.mesh.material.opacity += (targetOp - this.mesh.material.opacity) * Math.min(1, dt * 10);
    }
    this.haloMat.color.lerp(this.haloColor, Math.min(1, dt * 4));
    this.haloMat.opacity = ((0.32 + this.hover * 0.35) * pulse + (st === 'down' ? 0.25 : 0)) * (this.dimmed ? 0.15 : 1);
  }

  /* -------------------------------------------------------------- drawing */
  draw() {
    const { ctx, canvas } = this;
    const w = canvas.width;
    const h = canvas.height;
    const s = this.service;
    const state = STATE_COLORS[this.status.state] ? this.status.state : 'unknown';
    const sc = STATE_COLORS[state];
    const alert = state === 'down' || state === 'degraded';
    const m = 20;
    const R = 46;

    ctx.clearRect(0, 0, w, h);
    setSpacing(ctx, 0);

    // ── glass body
    roundRect(ctx, m, m, w - m * 2, h - m * 2, R);
    const bg = ctx.createLinearGradient(0, m, 0, h - m);
    bg.addColorStop(0, 'rgba(18, 28, 52, 0.86)');
    bg.addColorStop(1, 'rgba(7, 11, 24, 0.9)');
    ctx.fillStyle = bg;
    ctx.fill();

    ctx.save();
    ctx.clip();
    // sheen (portal card ::before)
    const sheen = ctx.createRadialGradient(w * 0.22, h * 0.05, 10, w * 0.22, h * 0.05, w * 0.6);
    sheen.addColorStop(0, alert ? hexA(sc, 0.2) : 'rgba(103, 232, 249, 0.17)');
    sheen.addColorStop(1, 'rgba(103, 232, 249, 0)');
    ctx.fillStyle = sheen;
    ctx.fillRect(0, 0, w, h);
    const sheen2 = ctx.createRadialGradient(w * 0.9, h, 10, w * 0.9, h, w * 0.5);
    sheen2.addColorStop(0, 'rgba(52, 211, 153, 0.08)');
    sheen2.addColorStop(1, 'rgba(52, 211, 153, 0)');
    ctx.fillStyle = sheen2;
    ctx.fillRect(0, 0, w, h);
    // scanlines
    ctx.fillStyle = 'rgba(103, 232, 249, 0.025)';
    for (let y = m; y < h - m; y += 6) ctx.fillRect(m, y, w - m * 2, 1);
    ctx.restore();

    // ── border w/ glow
    ctx.save();
    roundRect(ctx, m, m, w - m * 2, h - m * 2, R);
    ctx.shadowColor = hexA(alert ? sc : THEME.cyan, 0.9);
    ctx.shadowBlur = 22;
    ctx.lineWidth = alert ? 5 : 3;
    ctx.strokeStyle = alert ? hexA(sc, 0.95) : 'rgba(34, 211, 238, 0.55)';
    ctx.stroke();
    ctx.restore();

    // top highlight line
    const hl = ctx.createLinearGradient(m + R, 0, w - m - R, 0);
    hl.addColorStop(0, 'rgba(103,232,249,0)');
    hl.addColorStop(0.5, alert ? hexA(sc, 0.9) : 'rgba(103,232,249,0.85)');
    hl.addColorStop(1, 'rgba(103,232,249,0)');
    ctx.fillStyle = hl;
    ctx.fillRect(m + R, m + 1, w - (m + R) * 2, 2);

    // cyber edge ticks (bottom centre)
    ctx.fillStyle = alert ? sc : THEME.cyanBright;
    ctx.globalAlpha = 0.7;
    ctx.fillRect(w / 2 - 60, h - m - 3, 120, 3);
    ctx.globalAlpha = 1;

    // ── icon tile
    const ix = 66;
    const iy = 62;
    const is = 132;
    ctx.save();
    roundRect(ctx, ix, iy, is, is, 32);
    const ig = ctx.createLinearGradient(ix, iy, ix + is, iy + is);
    ig.addColorStop(0, 'rgba(34, 211, 238, 0.2)');
    ig.addColorStop(1, 'rgba(52, 211, 153, 0.1)');
    ctx.fillStyle = ig;
    ctx.fill();
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = 'rgba(34, 211, 238, 0.42)';
    ctx.shadowColor = 'rgba(34, 211, 238, 0.5)';
    ctx.shadowBlur = 16;
    ctx.stroke();
    ctx.restore();
    if (this.icon) {
      const iw = this.icon.naturalWidth || 1;
      const ih = this.icon.naturalHeight || 1;
      const box = 84;
      const k = Math.min(box / iw, box / ih);
      const dw = iw * k;
      const dh = ih * k;
      ctx.save();
      ctx.shadowColor = 'rgba(0,0,0,0.5)';
      ctx.shadowBlur = 10;
      ctx.shadowOffsetY = 3;
      let drew = false;
      try {
        ctx.drawImage(this.icon, ix + (is - dw) / 2, iy + (is - dh) / 2, dw, dh);
        drew = true;
      } catch {
        this.icon = null;
        this.iconFailed = true;
      }
      ctx.restore();
      if (!drew) {
        ctx.fillStyle = THEME.cyanBright;
        ctx.font = '700 58px Orbitron, monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText((s.name || '?').slice(0, 1).toUpperCase(), ix + is / 2, iy + is / 2 + 2);
      }
    } else {
      ctx.fillStyle = this.iconFailed ? THEME.amber : THEME.cyanBright;
      ctx.font = '700 58px Orbitron, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText((s.name || '?').slice(0, 1).toUpperCase(), ix + is / 2, iy + is / 2 + 2);
      if (this.iconFailed) {
        // subtle amber indicator dot in corner when custom icon URL failed/lacked CORS
        ctx.beginPath();
        ctx.arc(ix + is - 16, iy + 16, 7, 0, Math.PI * 2);
        ctx.fillStyle = THEME.amber;
        ctx.fill();
      }
    }

    // ── kicker + name
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    const tx = ix + is + 34;
    const maxText = w - tx - 66;
    ctx.font = '600 26px Rajdhani, "Segoe UI", sans-serif';
    setSpacing(ctx, 5);
    ctx.fillStyle = THEME.cyan;
    ctx.globalAlpha = 0.9;
    ctx.fillText(`// ${(this.groupInfo?.name || s.group).toUpperCase()}`, tx, iy + 34);
    ctx.globalAlpha = 1;

    setSpacing(ctx, 2);
    let fs = 54;
    ctx.font = `700 ${fs}px Orbitron, monospace`;
    while (ctx.measureText(s.name).width > maxText && fs > 30) {
      fs -= 2;
      ctx.font = `700 ${fs}px Orbitron, monospace`;
    }
    ctx.fillStyle = '#ffffff';
    ctx.save();
    ctx.shadowColor = 'rgba(34, 211, 238, 0.55)';
    ctx.shadowBlur = 18;
    ctx.fillText(s.name, tx, iy + 100);
    ctx.restore();

    // ── description
    setSpacing(ctx, 0.5);
    ctx.font = '500 33px Rajdhani, "Segoe UI", sans-serif';
    ctx.fillStyle = THEME.textDim;
    const lines = wrapLines(ctx, s.description || '', w - 132, 3);
    lines.forEach((ln, i) => ctx.fillText(ln, 66, 262 + i * 42));

    // ── latency sparkline
    const sx = 66;
    const sy = 408;
    const sw = w - 132;
    const sh = 62;
    const hist = this.status.history || [];
    ctx.fillStyle = 'rgba(34, 211, 238, 0.05)';
    roundRect(ctx, sx, sy, sw, sh, 12);
    ctx.fill();
    ctx.strokeStyle = 'rgba(34, 211, 238, 0.14)';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    const N = 30;
    const bw = sw / N;
    const maxLat = Math.max(60, ...hist.filter((v) => v > 0));
    for (let i = 0; i < N; i++) {
      const v = hist[hist.length - N + i];
      if (v === undefined) continue;
      const x = sx + i * bw + 3;
      if (v < 0) {
        ctx.fillStyle = hexA(THEME.red, 0.85);
        ctx.fillRect(x, sy + 8, bw - 6, sh - 16);
      } else {
        const bh = Math.max(4, (v / maxLat) * (sh - 16));
        ctx.fillStyle = v > 900 ? hexA(THEME.amber, 0.85) : hexA(THEME.emerald, 0.75);
        ctx.fillRect(x, sy + sh - 8 - bh, bw - 6, bh);
      }
    }

    // ── IP chip
    const by = 512;
    setSpacing(ctx, 3);
    ctx.font = '500 24px Orbitron, monospace';
    const ipW = Math.min(ctx.measureText(s.ip).width + 44, 520);
    roundRect(ctx, 66, by, ipW, 58, 12);
    ctx.fillStyle = 'rgba(34, 211, 238, 0.1)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(34, 211, 238, 0.32)';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = THEME.cyanBright;
    ctx.textBaseline = 'middle';
    ctx.fillText(s.ip, 88, by + 30, ipW - 44);

    // ── status pill
    const lat = this.status.latency;
    const label = STATE_LABEL[state] + (lat != null && state !== 'down' ? ` · ${lat} ms` : '');
    ctx.font = '700 23px Orbitron, monospace';
    setSpacing(ctx, 2);
    const pw = ctx.measureText(label).width + 76;
    const px = w - 66 - pw;
    roundRect(ctx, px, by, pw, 58, 29);
    ctx.fillStyle = hexA(sc, 0.14);
    ctx.fill();
    ctx.strokeStyle = hexA(sc, 0.6);
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.save();
    ctx.beginPath();
    ctx.arc(px + 32, by + 29, 9, 0, Math.PI * 2);
    ctx.fillStyle = sc;
    ctx.shadowColor = sc;
    ctx.shadowBlur = 16;
    ctx.fill();
    ctx.restore();
    ctx.fillStyle = sc;
    ctx.fillText(label, px + 54, by + 30);

    setSpacing(ctx, 0);
    this.texture.needsUpdate = true;
  }

  dispose() {
    this.texture.dispose();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
    this.halo.geometry.dispose();
    this.haloMat.dispose();
  }
}
