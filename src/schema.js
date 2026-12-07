/* =============================================================================
 *  SHARED TOPOLOGY SCHEMA VALIDATOR (used by both frontend & Node backend)
 * ========================================================================== */

const VALID_GROUP_KINDS = new Set(['zone', 'standalone', 'floating']);
const VALID_ROLES = new Set(['service', 'modem', 'router', 'switch', 'host', 'ap', 'iot', 'camera']);
const VALID_STATUS_MODES = new Set(['simulated', 'auto', 'kuma', 'off']);
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function isVec3(v) {
  return Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === 'number' && Number.isFinite(n));
}

function isSafeUrl(u) {
  if (u === '' || u === undefined) return true;
  if (typeof u !== 'string') return false;
  try {
    const parsed = new URL(u);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

const SAFE_DATA_IMAGE = /^data:image\/(png|jpeg|webp|gif|svg\+xml);base64,[A-Za-z0-9+/=]+$/;
const MAX_DATA_ICON_LEN = 128 * 1024;
const UNSAFE_SVG_PATTERN = /<script\b|<foreignObject\b|\bon[a-z]+\s*=|javascript:/i;

function decodeBase64Utf8(b64) {
  if (typeof Buffer !== 'undefined') return Buffer.from(b64, 'base64').toString('utf8');
  const bin = atob(b64);
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

export function sanitizeSvg(raw) {
  return String(raw || '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, '')
    .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/javascript\s*:/gi, '');
}

export function isSafeIconUrl(u) {
  if (u === '' || u === undefined) return true;
  if (typeof u !== 'string') return false;
  if (/^data:/i.test(u)) {
    if (u.length > MAX_DATA_ICON_LEN || !SAFE_DATA_IMAGE.test(u)) return false;
    if (/^data:image\/svg\+xml;base64,/i.test(u)) {
      try {
        const svg = decodeBase64Utf8(u.slice('data:image/svg+xml;base64,'.length));
        if (!/<svg\b/i.test(svg) || UNSAFE_SVG_PATTERN.test(svg)) return false;
      } catch {
        return false;
      }
    }
    return true;
  }
  if (/^https?:\/\//i.test(u)) return isSafeUrl(u);
  // Allow clean relative paths under icons/ or ./icons/ (no traversal, no javascript:)
  return !u.includes('..') && !/^[a-z]+:/i.test(u);
}

/**
 * Validates and normalizes a topology payload.
 * Returns `{ ok: true, topology }` or `{ ok: false, errors: string[] }`.
 */
export function validateTopology(raw) {
  const errors = [];
  if (!isPlainObject(raw)) {
    return { ok: false, errors: ['Topology must be a JSON object'] };
  }

  // meta
  const metaRaw = raw.meta === undefined ? {} : raw.meta;
  if (!isPlainObject(metaRaw)) {
    errors.push('meta: must be an object');
  }
  const meta = {
    title: typeof metaRaw?.title === 'string' && metaRaw.title.trim() ? metaRaw.title.trim() : 'NetPrism',
    subtitle: typeof metaRaw?.subtitle === 'string' ? metaRaw.subtitle.trim() : '3D Network Topology',
  };
  if (metaRaw?.cardScale !== undefined) {
    if (typeof metaRaw.cardScale !== 'number' || !Number.isFinite(metaRaw.cardScale) || metaRaw.cardScale < 50 || metaRaw.cardScale > 200) {
      errors.push('meta.cardScale: must be a finite number between 50 and 200');
    } else {
      meta.cardScale = Math.round(metaRaw.cardScale);
    }
  }
  if (metaRaw?.bookmarks !== undefined) {
    if (!Array.isArray(metaRaw.bookmarks)) {
      errors.push('meta.bookmarks: must be an array');
    } else {
      const cleanBookmarks = [];
      metaRaw.bookmarks.slice(0, 9).forEach((b, i) => {
        if (!isPlainObject(b)) return errors.push(`meta.bookmarks[${i}]: must be an object`);
        if (typeof b.name !== 'string' || !b.name.trim()) return errors.push(`meta.bookmarks[${i}].name: required non-empty string`);
        if (!isVec3(b.position)) return errors.push(`meta.bookmarks[${i}].position: must be [x, y, z] of finite numbers`);
        if (!isVec3(b.target)) return errors.push(`meta.bookmarks[${i}].target: must be [x, y, z] of finite numbers`);
        cleanBookmarks.push({
          name: b.name.trim().slice(0, 40),
          position: b.position.map((n) => Math.round(n * 100) / 100),
          target: b.target.map((n) => Math.round(n * 100) / 100),
        });
      });
      if (cleanBookmarks.length) meta.bookmarks = cleanBookmarks;
    }
  }

  // virtualNodes
  const vRaw = raw.virtualNodes === undefined ? [] : raw.virtualNodes;
  const virtualNodes = [];
  const virtualIds = new Set();
  if (!Array.isArray(vRaw)) {
    errors.push('virtualNodes: must be an array');
  } else {
    vRaw.forEach((v, i) => {
      if (!isPlainObject(v)) return errors.push(`virtualNodes[${i}]: must be an object`);
      if (typeof v.id !== 'string' || !v.id.trim()) errors.push(`virtualNodes[${i}].id: required non-empty string`);
      else if (virtualIds.has(v.id)) errors.push(`virtualNodes[${i}].id: duplicate id "${v.id}"`);
      else virtualIds.add(v.id);
      if (typeof v.name !== 'string' || !v.name.trim()) errors.push(`virtualNodes[${i}].name: required non-empty string`);
      if (!isVec3(v.position)) errors.push(`virtualNodes[${i}].position: must be [x, y, z] of finite numbers`);
      if (v.color !== undefined && (typeof v.color !== 'string' || !HEX_COLOR.test(v.color))) {
        errors.push(`virtualNodes[${i}].color: must be a 6-digit hex color (e.g. #67e8f9)`);
      }
      virtualNodes.push({
        id: v.id,
        name: v.name,
        position: v.position,
        color: v.color || '#67e8f9',
      });
    });
  }

  // groups
  const groups = [];
  const groupIds = new Set();
  if (!Array.isArray(raw.groups)) {
    errors.push('groups: must be an array');
  } else {
    raw.groups.forEach((g, i) => {
      if (!isPlainObject(g)) return errors.push(`groups[${i}]: must be an object`);
      if (typeof g.id !== 'string' || !g.id.trim()) errors.push(`groups[${i}].id: required non-empty string`);
      else if (groupIds.has(g.id)) errors.push(`groups[${i}].id: duplicate id "${g.id}"`);
      else groupIds.add(g.id);
      if (typeof g.name !== 'string' || !g.name.trim()) errors.push(`groups[${i}].name: required non-empty string`);
      const kind = g.kind ?? 'zone';
      if (!VALID_GROUP_KINDS.has(kind)) errors.push(`groups[${i}].kind: must be one of zone, standalone, floating`);
      if (!isVec3(g.center)) errors.push(`groups[${i}].center: must be [x, y, z] of finite numbers`);
      if (g.radius !== undefined && (typeof g.radius !== 'number' || !Number.isFinite(g.radius) || g.radius <= 0)) {
        errors.push(`groups[${i}].radius: must be a positive finite number`);
      }
      if (g.color !== undefined && (typeof g.color !== 'string' || !HEX_COLOR.test(g.color))) {
        errors.push(`groups[${i}].color: must be a 6-digit hex color (e.g. #22d3ee)`);
      }
      if (g.showHub !== undefined && typeof g.showHub !== 'boolean') {
        errors.push(`groups[${i}].showHub: must be a boolean`);
      }
      if (g.telemetryUrl !== undefined && g.telemetryUrl !== '' && g.telemetryUrl !== 'local' && !isSafeUrl(g.telemetryUrl)) {
        errors.push(`groups[${i}].telemetryUrl: must be "local" or a valid http(s) URL`);
      }
      const clean = {
        id: g.id,
        name: g.name,
        ip: typeof g.ip === 'string' ? g.ip : '',
        kind,
        center: g.center,
        color: g.color || '#22d3ee',
      };
      if (g.radius !== undefined) clean.radius = g.radius;
      if (typeof g.parentNode === 'string' && g.parentNode) clean.parentNode = g.parentNode;
      if (typeof g.hubLabel === 'string' && g.hubLabel) clean.hubLabel = g.hubLabel;
      if (typeof g.telemetryUrl === 'string' && g.telemetryUrl) clean.telemetryUrl = g.telemetryUrl;
      if (g.showHub === false) clean.showHub = false;
      groups.push(clean);
    });
  }

  // services
  const services = [];
  const serviceIds = new Set();
  if (!Array.isArray(raw.services)) {
    errors.push('services: must be an array');
  } else {
    raw.services.forEach((s, i) => {
      if (!isPlainObject(s)) return errors.push(`services[${i}]: must be an object`);
      if (typeof s.id !== 'string' || !s.id.trim()) errors.push(`services[${i}].id: required non-empty string`);
      else if (serviceIds.has(s.id)) errors.push(`services[${i}].id: duplicate id "${s.id}"`);
      else if (groupIds.has(s.id)) errors.push(`services[${i}].id: collides with group id "${s.id}"`);
      else serviceIds.add(s.id);
      if (typeof s.name !== 'string' || !s.name.trim()) errors.push(`services[${i}].name: required non-empty string`);
      if (typeof s.group !== 'string' || !groupIds.has(s.group)) {
        errors.push(`services[${i}].group: references unknown group "${s.group}"`);
      }
      if (s.role !== undefined && !VALID_ROLES.has(s.role)) {
        errors.push(`services[${i}].role: invalid role "${s.role}"`);
      }
      if (!isSafeUrl(s.url)) errors.push(`services[${i}].url: must be a valid http(s) URL`);
      if (!isSafeIconUrl(s.iconUrl)) errors.push(`services[${i}].iconUrl: invalid icon URL`);
      if (s.position !== undefined && !isVec3(s.position)) {
        errors.push(`services[${i}].position: must be [x, y, z] of finite numbers`);
      }
      if (
        s.statusEndpoint !== undefined &&
        typeof s.statusEndpoint !== 'string' &&
        !(typeof s.statusEndpoint === 'number' && Number.isFinite(s.statusEndpoint))
      ) {
        errors.push(`services[${i}].statusEndpoint: must be a string or finite number`);
      }
      if (s.embed !== undefined && typeof s.embed !== 'boolean') errors.push(`services[${i}].embed: must be a boolean`);
      if (s.sandbox !== undefined && typeof s.sandbox !== 'boolean') errors.push(`services[${i}].sandbox: must be a boolean`);
      if (s.cardScale !== undefined && (typeof s.cardScale !== 'number' || !Number.isFinite(s.cardScale) || s.cardScale < 50 || s.cardScale > 200)) {
        errors.push(`services[${i}].cardScale: must be a finite number between 50 and 200`);
      }

      const clean = {
        id: s.id,
        name: s.name,
        role: s.role || 'service',
        ip: typeof s.ip === 'string' ? s.ip : '',
        url: typeof s.url === 'string' ? s.url : '',
        iconUrl: typeof s.iconUrl === 'string' ? s.iconUrl : '',
        description: typeof s.description === 'string' ? s.description : '',
        group: s.group,
      };
      if (typeof s.parentNode === 'string' && s.parentNode) clean.parentNode = s.parentNode;
      if (s.statusEndpoint !== undefined && s.statusEndpoint !== '') clean.statusEndpoint = s.statusEndpoint;
      if (s.position !== undefined) clean.position = s.position;
      if (s.embed === false) clean.embed = false;
      if (typeof s.embedReason === 'string' && s.embedReason) clean.embedReason = s.embedReason;
      if (s.sandbox === true) clean.sandbox = true;
      if (typeof s.cardScale === 'number' && Number.isFinite(s.cardScale)) clean.cardScale = Math.round(s.cardScale);
      services.push(clean);
    });
  }

  // statusConfig
  const scRaw = raw.statusConfig === undefined ? {} : raw.statusConfig;
  if (!isPlainObject(scRaw)) {
    errors.push('statusConfig: must be an object');
  }
  const mode = scRaw?.mode ?? 'simulated';
  if (!VALID_STATUS_MODES.has(mode)) {
    errors.push(`statusConfig.mode: must be one of simulated, auto, kuma, off`);
  }
  const kumaBaseUrl = scRaw?.kumaBaseUrl ?? '';
  if (!isSafeUrl(kumaBaseUrl)) {
    errors.push('statusConfig.kumaBaseUrl: must be empty or a valid http(s) URL');
  }
  const statusPageSlug = scRaw?.statusPageSlug ?? 'homelab';
  if (typeof statusPageSlug !== 'string' || !/^[a-zA-Z0-9_-]*$/.test(statusPageSlug)) {
    errors.push('statusConfig.statusPageSlug: must contain only letters, numbers, hyphens, and underscores');
  }
  const pollIntervalMs = scRaw?.pollIntervalMs ?? 30000;
  if (typeof pollIntervalMs !== 'number' || !Number.isFinite(pollIntervalMs) || pollIntervalMs < 1000) {
    errors.push('statusConfig.pollIntervalMs: must be a finite number >= 1000');
  }
  const requestTimeoutMs = scRaw?.requestTimeoutMs ?? 6000;
  if (typeof requestTimeoutMs !== 'number' || !Number.isFinite(requestTimeoutMs) || requestTimeoutMs < 500) {
    errors.push('statusConfig.requestTimeoutMs: must be a finite number >= 500');
  }

  if (errors.length) return { ok: false, errors };

  return {
    ok: true,
    topology: {
      meta,
      virtualNodes,
      groups,
      services,
      statusConfig: {
        mode,
        kumaBaseUrl,
        statusPageSlug,
        pollIntervalMs,
        requestTimeoutMs,
        probeDirectUrls: Boolean(scRaw?.probeDirectUrls),
      },
    },
  };
}
