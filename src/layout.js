import * as THREE from 'three';
import { RENDER_CONFIG } from './config.js';

/**
 * Turns the declarative config into concrete 3D positions + an edge list.
 * New services without a `position` are auto-arranged on their group's zone.
 */
export function computeLayout(groups, services, virtualNodes) {
  const { panelWidth, panelHeight } = RENDER_CONFIG;
  const groupMap = new Map(groups.map((g) => [g.id, { ...g }]));
  const nodes = new Map(); // id → { id, type, position(Vector3), group, data }

  // Virtual nodes (e.g. WAN)
  for (const v of virtualNodes) {
    nodes.set(v.id, { id: v.id, type: 'virtual', position: new THREE.Vector3(...v.position), data: v });
  }

  // Bucket services per group
  const byGroup = new Map();
  for (const s of services) {
    if (!groupMap.has(s.group)) {
      console.warn(`[topology] service "${s.id}" references unknown group "${s.group}" — creating a standalone group.`);
      groupMap.set(s.group, { id: s.group, name: s.group, kind: 'standalone', center: [0, 0, 40], color: '#67e8f9' });
    }
    if (!byGroup.has(s.group)) byGroup.set(s.group, []);
    byGroup.get(s.group).push(s);
  }

  for (const g of groupMap.values()) {
    const list = byGroup.get(g.id) || [];
    const [cx, , cz] = g.center;
    g.services = list;
    const auto = list.filter((s) => !s.position);

    if (g.kind === 'zone') {
      const n = Math.max(auto.length, 1);
      const ring = Math.max(4.4, (n * panelWidth * 1.5) / (Math.PI * 2));
      auto.forEach((s, i) => {
        // Spread around the hub, starting at the front (+z, facing the default camera).
        const theta = Math.PI / 2 + (i / n) * Math.PI * 2 + (n % 2 === 0 ? Math.PI / n : 0);
        const depth = (1 - Math.sin(theta)) / 2; // 0 = front, 1 = back
        s._pos = [cx + Math.cos(theta) * ring, 2.9 + depth * 1.9, cz + Math.sin(theta) * ring];
      });
      g.radius = g.radius ?? ring + panelWidth * 0.62;
      if (g.showHub !== false) g.hub = new THREE.Vector3(cx, 0, cz);
    } else {
      const baseY = g.kind === 'floating' ? 9 : 3.4;
      auto.forEach((s, i) => {
        const off = (i - (auto.length - 1) / 2) * (panelWidth + 2.2);
        s._pos = [cx + off, baseY, cz];
      });
      g.radius = g.radius ?? 3;
    }

    for (const s of list) {
      const p = new THREE.Vector3(...(s.position || s._pos));
      nodes.set(s.id, { id: s.id, type: 'service', position: p, group: g.id, data: s });
    }
    if (g.hub) nodes.set(g.id, { id: g.id, type: 'hub', position: g.hub.clone(), group: g.id, data: g });
  }

  // Edges from parentNode relationships
  const edges = [];
  const addEdge = (from, to) => {
    if (!from || !nodes.has(from) || !nodes.has(to)) return;
    edges.push({ id: `${from}->${to}`, from, to });
  };
  for (const g of groupMap.values()) if (g.hub) addEdge(g.parentNode, g.id);
  for (const s of services) addEdge(s.parentNode, s.id);

  return { groups: [...groupMap.values()], nodes, edges, panelHeight };
}

const HUB_HEIGHT = 1.9;

/** Where a cable attaches to a node, given the node on the other end. */
export function anchorPoint(node, other) {
  const p = node.position.clone();
  if (node.type === 'service') {
    const h = RENDER_CONFIG.panelHeight / 2;
    p.y += other.position.y > node.position.y ? h + 0.02 : -h - 0.02;
  } else if (node.type === 'hub') {
    p.y = HUB_HEIGHT;
  }
  return p;
}

/** Snaps a floor coordinate to the 2-unit grid, or leaves it continuously unsnapped when `free` (Alt) is held. */
export function snapCoord(value, free = false, step = 2) {
  if (!Number.isFinite(value)) return 0;
  if (free) return Math.round(value * 100) / 100;
  return Math.round(value / step) * step;
}

export { HUB_HEIGHT };
