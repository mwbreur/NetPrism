import * as THREE from 'three';
import './style.css';
import { RENDER_CONFIG } from './config.js';
import { TopologyStore } from './store.js';
import { TopologyHistory } from './history.js';
import { TelemetryPoller } from './telemetry-poller.js';
import { computeLayout, snapCoord } from './layout.js';
import { createEnvironment, ZoneManager, createVirtualNode } from './zones.js';
import { ServicePanel, STATE_LABEL } from './panels.js';
import { ConnectionManager } from './connections.js';
import { StatusService } from './status.js';
import { Navigator } from './camera.js';
import { DetailView } from './lod.js';
import { TopBar, Radar, toast, renderFocusBanner } from './hud.js';
import { AdminEditor } from './editor.js';
import { QuickPalette } from './palette.js';

const HOME = { position: new THREE.Vector3(0, 27, 50), target: new THREE.Vector3(0, 3, 9) };

async function waitForFonts() {
  if (!document.fonts) return;
  try {
    await Promise.race([
      Promise.all([
        document.fonts.load('700 52px Orbitron'),
        document.fonts.load('500 24px Orbitron'),
        document.fonts.load('500 32px Rajdhani'),
        document.fonts.load('600 26px Rajdhani'),
      ]),
      new Promise((r) => setTimeout(r, 2500)),
    ]);
  } catch {
    /* fall back to system fonts */
  }
}

async function main() {
  await waitForFonts();

  const app = document.getElementById('app');
  const stage = document.getElementById('stage');
  const hud = document.getElementById('hud');
  const toasts = document.getElementById('toasts');
  const focusBanner = document.getElementById('focus-banner');

  const store = new TopologyStore();
  const initialTopology = await store.init();

  /* ---------------------------------------------------------- renderer -- */
  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  stage.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(50, window.innerWidth / window.innerHeight, 0.1, 500);
  camera.position.copy(HOME.position);

  const env = createEnvironment(scene);

  /* ---------------------------------------------------------- controls -- */
  const nav = new Navigator(camera, renderer.domElement);
  nav.target.copy(HOME.target);
  nav.controls.update();

  /* ------------------------------------------------------- live state -- */
  let layout = null;
  let groupsById = new Map();
  let zones = null;
  let virtuals = [];
  let panels = new Map();
  let panelMeshes = [];
  let connections = null;
  let statusService = null;
  let focused = null;
  let prevPose = null;
  let hovered = null;

  const detail = new DetailView(stage, {
    statusService: null,
    groupsById,
    onClose: () => exitFocus(true),
  });
  detail.setSize(window.innerWidth, window.innerHeight);

  let activeStatusFilter = null;
  function applyStatusFilter(filterState) {
    activeStatusFilter = filterState || null;
    for (const [id, panel] of panels) {
      const st = statusService?.get(id)?.state || 'unknown';
      panel.setDimmed(Boolean(activeStatusFilter) && st !== activeStatusFilter);
    }
  }

  function flyToBookmark(bm, label = '') {
    if (!bm?.position || !bm?.target) return;
    exitFocus(false);
    nav.flyTo(new THREE.Vector3(...bm.position), new THREE.Vector3(...bm.target), 1.2);
    if (label) toast(toasts, label, bm.name, 'info');
  }

  const topbar = new TopBar(hud, {
    groups: [],
    onService: (id) => focusService(id),
    onGroup: (id) => flyToGroup(id),
    onOverview: () => overview(),
    onToggleMode: () => nav.toggleMode(),
    onOpenAdmin: () => admin.toggle(),
    onFilterStatus: (st) => applyStatusFilter(st),
  });
  topbar.setMode(nav.mode);
  nav.on('modechange', (m) => {
    topbar.setMode(m);
    document.body.dataset.mode = m;
  });
  document.body.dataset.mode = nav.mode;

  const radar = new Radar(document.getElementById('radar'), {
    layout: { nodes: new Map(), groups: [], edges: [] },
    onNavigate: (p) => {
      exitFocus(false);
      const offset = camera.position.clone().sub(nav.target);
      p.y = 2.5;
      nav.flyTo(p.clone().add(offset), p, 1.1);
    },
  });

  const history = new TopologyHistory(50);
  history.reset(initialTopology);

  async function commitHistoryChange(nextTopo, label = 'Updated') {
    const saved = await store.save(nextTopo);
    history.push(saved);
    applyTopology(saved);
    admin.syncHistory();
    toast(toasts, 'Topology', label, 'ok');
    return saved;
  }

  async function performUndo() {
    if (store.isLocked || !history.canUndo) return;
    const prev = history.undo();
    if (!prev) return;
    try {
      const saved = await store.save(prev);
      applyTopology(saved);
      admin.syncHistory();
      if (admin.isOpen) admin.render();
      toast(toasts, 'Undo', 'Reverted last change', 'info');
    } catch (err) {
      toast(toasts, 'Undo failed', err.message, 'danger');
    }
  }

  async function performRedo() {
    if (store.isLocked || !history.canRedo) return;
    const next = history.redo();
    if (!next) return;
    try {
      const saved = await store.save(next);
      applyTopology(saved);
      admin.syncHistory();
      if (admin.isOpen) admin.render();
      toast(toasts, 'Redo', 'Reapplied change', 'info');
    } catch (err) {
      toast(toasts, 'Redo failed', err.message, 'danger');
    }
  }

  const admin = new AdminEditor(document.getElementById('admin-root'), {
    store,
    history,
    onApply: (topo, { resetHistory = false } = {}) => {
      if (resetHistory) history.reset(topo);
      else history.push(topo);
      applyTopology(topo);
      admin.syncHistory();
    },
    onUndo: () => performUndo(),
    onRedo: () => performRedo(),
    onNotify: (msg, kind = 'info') => toast(toasts, 'Admin', msg, kind),
    onStartMove: () => setMoveMode(true),
    getKumaMonitors: () => statusService?.kumaMonitors || [],
    getCameraPose: () => {
      const p = nav.snapshot();
      return {
        position: [p.position.x, p.position.y, p.position.z],
        target: [p.target.x, p.target.y, p.target.z],
      };
    },
    onFlyBookmark: (bm) => flyToBookmark(bm, 'Camera View'),
  });

  const palette = new QuickPalette(document.getElementById('palette-root'), {
    onService: (id) => focusService(id),
    onGroup: (id) => flyToGroup(id),
    onAction: (act) => {
      if (act === 'overview') overview();
      else if (act === 'fly') nav.toggleMode();
      else if (act === 'admin') admin.open();
    },
  });
  document.getElementById('btn-palette')?.addEventListener('click', () => palette.toggle());

  let telemetryPoller = null;
  function startTelemetry(topology) {
    if (telemetryPoller) telemetryPoller.stop();
    const seed = (str) => {
      let h = 0;
      for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) >>> 0;
      return h % 100;
    };
    telemetryPoller = new TelemetryPoller({
      intervalMs: 5000,
      timeoutMs: 4000,
      fetcher: (signal) => store.fetchTelemetry(signal),
      onResult: (live) => {
        for (const g of topology.groups || []) {
          if (g.kind !== 'zone' || g.showHub === false) continue;
          const real = live?.hosts?.[g.id];
          if (real) {
            zones.setTelemetry(g.id, real);
          } else {
            const base = seed(g.id);
            const cpu = Math.min(92, Math.max(8, Math.round(18 + (base % 35) + (Math.random() - 0.5) * 14)));
            const ram = Math.min(94, Math.max(20, Math.round(36 + (base % 32) + (Math.random() - 0.5) * 6)));
            const tempC = Math.round(38 + cpu * 0.28 + (Math.random() - 0.5) * 3);
            zones.setTelemetry(g.id, { cpu, ram, tempC, source: 'sim' });
          }
        }
      },
    });
    telemetryPoller.start();
  }

  /* -------------------------------------------- live topology builder -- */
  function clearSceneTopology() {
    exitFocus(false);
    hovered = null;
    renderer.domElement.style.cursor = '';
    if (statusService) statusService.stop();
    if (zones) zones.dispose();
    if (connections) connections.dispose();
    for (const p of panels.values()) {
      scene.remove(p.group);
      p.dispose();
    }
    for (const v of virtuals) {
      v.group.traverse((o) => {
        if (o.geometry) o.geometry.dispose();
        if (o.material) {
          if (o.material.map) o.material.map.dispose();
          o.material.dispose();
        }
      });
      scene.remove(v.group);
    }
    panels.clear();
    panelMeshes = [];
    virtuals = [];
  }

  function applyTopology(topology) {
    clearSceneTopology();

    // Update branding
    const title = topology.meta?.title || 'NetPrism';
    const sub = topology.meta?.subtitle || '3D Network Topology';
    document.title = `${title} | 3D`;
    document.getElementById('brand-title').textContent = title;
    document.getElementById('brand-sub').textContent = sub;

    layout = computeLayout(topology.groups, topology.services, topology.virtualNodes);
    groupsById = new Map(layout.groups.map((g) => [g.id, g]));
    zones = new ZoneManager(scene, layout);
    virtuals = [...layout.nodes.values()].filter((n) => n.type === 'virtual').map(createVirtualNode);
    virtuals.forEach((v) => scene.add(v.group));

    for (const s of topology.services) {
      const node = layout.nodes.get(s.id);
      if (!node) continue;
      const p = new ServicePanel(s, groupsById.get(s.group), renderer);
      p.setPosition(node.position);
      scene.add(p.group);
      panels.set(s.id, p);
    }
    panelMeshes = [...panels.values()].map((p) => p.mesh);
    connections = new ConnectionManager(scene, layout);

    // Status handler (in Docker mode, route Uptime Kuma through /api/kuma to avoid CORS)
    const sc = { ...topology.statusConfig };
    if (store.mode === 'server' && sc.kumaBaseUrl) {
      sc.kumaBaseUrl = '/api/kuma';
    }
    statusService = new StatusService(topology.services, sc);
    detail.statusService = statusService;
    detail.groupsById = groupsById;
    detail.defaultCardScale = topology.meta?.cardScale || 100;

    const hubState = (groupId) => {
      const list = groupsById.get(groupId)?.services || [];
      const states = list.map((s) => statusService.get(s.id)?.state);
      if (states.length && states.every((s) => s === 'down')) return { state: 'down' };
      return { state: 'up', latency: 5 };
    };
    const statusOf = (id) => {
      if (panels.has(id)) return statusService.get(id);
      if (groupsById.has(id)) return hubState(id);
      return { state: 'up', latency: 5 };
    };
    connections.setStatusResolver(statusOf);

    topbar.setGroups(layout.groups);
    radar.setLayout(layout);
    radar.statusOf = (id) => statusService.get(id);
    palette.setTopology(topology);
    startTelemetry(topology);

    let firstStatus = true;
    statusService.onChange((svc) => {
      for (const [id, panel] of panels) {
        const st = svc.get(id);
        if (!st) continue;
        panel.setStatus(st);
        if (!firstStatus && st.changed) {
          const kind = st.state === 'down' ? 'danger' : st.state === 'degraded' ? 'warn' : st.state === 'up' ? 'ok' : 'info';
          toast(toasts, panel.service.name, STATE_LABEL[st.state], kind);
        }
      }
      for (const g of layout.groups) {
        const list = g.services;
        const down = list.filter((s) => svc.get(s.id)?.state === 'down').length;
        const deg = list.filter((s) => svc.get(s.id)?.state === 'degraded').length;
        zones.setAlert(g.id, list.length ? Math.min(1, (down + deg * 0.4) / Math.max(1, list.length * 0.5)) : 0);
      }
      topbar.updateStatus(svc);
      if (activeStatusFilter) applyStatusFilter(activeStatusFilter);
      detail.refresh();
      firstStatus = false;
    });
    statusService.start();
  }

  applyTopology(initialTopology);

  /* ------------------------------------------------------ focus / LOD -- */
  function focusDistance() {
    const { panelWidth: W, panelHeight: H } = RENDER_CONFIG;
    const tan = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    const dh = H / 2 / tan / 0.74;
    const dw = W / 2 / (tan * camera.aspect) / 0.9;
    return Math.max(dh, dw);
  }

  function focusService(id) {
    const panel = panels.get(id);
    if (!panel) return;
    if (focused === panel && detail.mounted) return;
    if (!focused) prevPose = nav.snapshot();
    if (focused && focused !== panel) {
      detail.unmount();
      focused.locked = false;
    }
    focused = panel;
    panel.locked = true;
    panel.hovered = false;
    panel.group.position.y = panel.basePosition.y;
    const pos = panel.group.position;
    panel.yaw = Math.atan2(camera.position.x - pos.x, camera.position.z - pos.z);
    panel.group.rotation.y = panel.yaw;
    const normal = panel.getNormal();
    const camPos = pos.clone().addScaledVector(normal, focusDistance());
    nav.flyTo(camPos, pos.clone(), 1.25);
    topbar.setActive(id);
    radar.focusId = id;
    renderFocusBanner(focusBanner, panel.service.name);
    focusBanner.classList.add('is-in');
    document.body.classList.add('is-focused');
  }

  function exitFocus(flyBack = true) {
    if (!focused) return;
    detail.unmount();
    focused.locked = false;
    focused = null;
    topbar.setActive(null);
    radar.focusId = null;
    focusBanner.classList.remove('is-in');
    document.body.classList.remove('is-focused');
    if (flyBack && prevPose) nav.flyTo(prevPose.position, prevPose.target, 1.1);
    prevPose = null;
  }

  function overview() {
    exitFocus(false);
    nav.flyTo(HOME.position, HOME.target, 1.4);
  }

  function flyToGroup(id) {
    const g = groupsById.get(id);
    if (!g) return;
    exitFocus(false);
    const c = new THREE.Vector3(g.center[0], 3, g.center[2]);
    const pts = g.services.map((s) => layout.nodes.get(s.id)?.position).filter(Boolean);
    if (pts.length) c.copy(pts.reduce((a, p) => a.add(p), new THREE.Vector3()).divideScalar(pts.length));
    const r = Math.max(g.radius || 4, 5);
    nav.flyTo(c.clone().add(new THREE.Vector3(0, r * 0.95, r * 2.1)), c, 1.3);
  }

  /* ------------------------------------------------------ move / snap mode -- */
  const floorPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const floorHit = new THREE.Vector3();
  const snapRing = new THREE.Mesh(
    new THREE.RingGeometry(0.92, 1.0, 72),
    new THREE.MeshBasicMaterial({ color: 0xfbbf24, transparent: true, opacity: 0.85, side: THREE.DoubleSide, depthWrite: false })
  );
  snapRing.rotation.x = -Math.PI / 2;
  snapRing.position.y = 0.08;
  snapRing.visible = false;
  scene.add(snapRing);

  let moveMode = false;
  let dragging = null; // { kind: 'group'|'service', id, name, startX, startZ, curX, curZ, y, offsetX, offsetZ }

  function setBannerText(kicker, title, hint, showDone = false) {
    focusBanner.textContent = '';
    const k = document.createElement('span');
    k.className = 'fb-kicker';
    k.textContent = kicker;
    const b = document.createElement('b');
    b.textContent = title;
    const h = document.createElement('span');
    h.className = 'fb-hint';
    h.textContent = hint;
    focusBanner.append(k, b, h);
    if (showDone) {
      const done = document.createElement('button');
      done.type = 'button';
      done.className = 'dc-btn primary';
      done.style.cssText = 'padding:4px 12px;font-size:10px;pointer-events:auto;';
      done.textContent = '✓ Done';
      done.addEventListener('click', () => setMoveMode(false));
      focusBanner.append(done);
    }
  }

  function setMoveMode(on) {
    if (on && store.isLocked) {
      toast(toasts, 'Move Mode', 'Unlock Admin Panel first to move hubs/nodes', 'warn');
      admin.open();
      return;
    }
    moveMode = Boolean(on);
    document.body.classList.toggle('is-move-mode', moveMode);
    if (moveMode) exitFocus(false);
    dragging = null;
    snapRing.visible = false;
    nav.controls.enabled = nav.mode === 'orbit';
    focusBanner.style.pointerEvents = moveMode ? 'auto' : '';
    if (moveMode) {
      setBannerText('Admin Layout', 'Drag any Hub or Node on the floor', '2u snap · Alt free · ESC', true);
      focusBanner.classList.add('is-in');
    } else if (!focused) {
      focusBanner.classList.remove('is-in');
    }
  }

  function rayFloor() {
    raycaster.setFromCamera(pointer, camera);
    return raycaster.ray.intersectPlane(floorPlane, floorHit) ? floorHit : null;
  }

  function cancelActiveDrag() {
    if (!dragging) return;
    if (dragging.pointerId != null && renderer.domElement.hasPointerCapture?.(dragging.pointerId)) {
      try {
        renderer.domElement.releasePointerCapture(dragging.pointerId);
      } catch {
        /* ignore */
      }
    }
    dragging = null;
    snapRing.visible = false;
    nav.controls.enabled = nav.mode === 'orbit';
    renderer.domElement.style.cursor = moveMode ? 'grab' : '';
    if (moveMode) {
      setBannerText('Admin Layout', 'Drag any Hub or Node on the floor', '2u snap · Alt free · ESC', true);
    }
  }

  async function finishActiveDrag() {
    if (!dragging) return;
    const d = dragging;
    cancelActiveDrag();
    if (d.curX !== d.startX || d.curZ !== d.startZ) {
      const next = JSON.parse(JSON.stringify(store.topology));
      if (d.kind === 'group') {
        const dx = d.curX - d.startX;
        const dz = d.curZ - d.startZ;
        const g = next.groups.find((x) => x.id === d.id);
        if (g) g.center = [d.curX, 0, d.curZ];
        for (const s of next.services) {
          if (s.group === d.id && Array.isArray(s.position)) {
            s.position = [Math.round((s.position[0] + dx) * 100) / 100, s.position[1], Math.round((s.position[2] + dz) * 100) / 100];
          }
        }
      } else {
        const s = next.services.find((x) => x.id === d.id);
        if (s) s.position = [d.curX, Math.round(d.y * 100) / 100, d.curZ];
      }
      try {
        await commitHistoryChange(next, `Moved ${d.name} → X ${d.curX}, Z ${d.curZ}`);
      } catch (err) {
        toast(toasts, 'Move failed', err.message, 'danger');
      }
    }
  }

  /* ------------------------------------------------------ pointer input -- */
  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();
  let pointerDirty = false;
  let downInfo = null;

  const setPointer = (e) => {
    pointer.x = (e.clientX / window.innerWidth) * 2 - 1;
    pointer.y = -(e.clientY / window.innerHeight) * 2 + 1;
  };
  const pick = () => {
    raycaster.setFromCamera(pointer, camera);
    const hit = raycaster.intersectObjects(panelMeshes, false)[0];
    return hit ? hit.object.userData.panel : null;
  };
  const pickDragTarget = () => {
    raycaster.setFromCamera(pointer, camera);
    const panelHit = raycaster.intersectObjects(panelMeshes, false)[0];
    if (panelHit) {
      const p = panelHit.object.userData.panel;
      const g = groupsById.get(p.service.group);
      // Panels in a multi-service zone drag their whole hub unless they have a manual position
      if (g?.kind === 'zone' && !p.service.position) return { kind: 'group', id: g.id };
      return { kind: 'service', id: p.service.id };
    }
    const zoneHit = zones ? raycaster.intersectObjects(zones.getDragTargets(), false)[0] : null;
    if (zoneHit) {
      if (zoneHit.object.userData.dragServiceId) return { kind: 'service', id: zoneHit.object.userData.dragServiceId };
      return { kind: 'group', id: zoneHit.object.userData.dragGroupId };
    }
    return null;
  };

  renderer.domElement.addEventListener('pointermove', (e) => {
    setPointer(e);
    if (dragging) {
      const pt = rayFloor();
      if (!pt) return;
      const nx = snapCoord(pt.x + dragging.offsetX, e.altKey);
      const nz = snapCoord(pt.z + dragging.offsetZ, e.altKey);
      dragging.curX = nx;
      dragging.curZ = nz;
      snapRing.position.set(nx, 0.08, nz);
      setBannerText('Moving', dragging.name, `X ${nx} · Z ${nz} (${e.altKey ? 'free' : '2u snap'})`);
      renderer.domElement.style.cursor = 'grabbing';
      return;
    }
    pointerDirty = true;
  });
  renderer.domElement.addEventListener('pointerleave', () => {
    if (hovered) hovered.hovered = false;
    hovered = null;
    if (!dragging) renderer.domElement.style.cursor = '';
  });
  renderer.domElement.addEventListener(
    'pointerdown',
    (e) => {
      if (moveMode && e.button === 0 && !admin.isOpen && !palette.isOpen) {
        setPointer(e);
        const hit = pickDragTarget();
        const pt = hit ? rayFloor() : null;
        if (hit && pt) {
          e.stopImmediatePropagation();
          e.preventDefault();
          if (hit.kind === 'group') {
            const g = groupsById.get(hit.id);
            dragging = {
              kind: 'group',
              id: g.id,
              name: g.name,
              startX: g.center[0],
              startZ: g.center[2],
              curX: g.center[0],
              curZ: g.center[2],
              offsetX: g.center[0] - pt.x,
              offsetZ: g.center[2] - pt.z,
            };
            snapRing.scale.setScalar(g.radius || 5);
          } else {
            const p = panels.get(hit.id);
            const pos = p.basePosition;
            dragging = {
              kind: 'service',
              id: p.service.id,
              name: p.service.name,
              startX: pos.x,
              startZ: pos.z,
              curX: pos.x,
              curZ: pos.z,
              y: pos.y,
              offsetX: pos.x - pt.x,
              offsetZ: pos.z - pt.z,
            };
            snapRing.scale.setScalar(2.1);
          }
          dragging.pointerId = e.pointerId;
          try {
            renderer.domElement.setPointerCapture(e.pointerId);
          } catch {
            /* ignore synthetic events without active pointer */
          }
          snapRing.position.set(dragging.curX, 0.08, dragging.curZ);
          snapRing.visible = true;
          nav.controls.enabled = false;
          renderer.domElement.style.cursor = 'grabbing';
          return;
        }
      }
      downInfo = { x: e.clientX, y: e.clientY, t: performance.now() };
    },
    { capture: true }
  );
  window.addEventListener('pointerup', () => {
    if (dragging) finishActiveDrag();
  });
  window.addEventListener('pointercancel', () => cancelActiveDrag());
  window.addEventListener('blur', () => cancelActiveDrag());
  renderer.domElement.addEventListener('lostpointercapture', () => {
    if (dragging) finishActiveDrag();
  });
  renderer.domElement.addEventListener('pointerup', (e) => {
    if (dragging) {
      finishActiveDrag();
      return;
    }
    if (!downInfo || (e.pointerType === 'mouse' && e.button !== 0)) return;
    const moved = Math.hypot(e.clientX - downInfo.x, e.clientY - downInfo.y);
    const maxMove = e.pointerType === 'touch' ? 24 : 8;
    const quick = performance.now() - downInfo.t < 500;
    downInfo = null;
    if (moved > maxMove || !quick) return;
    setPointer(e);
    const p = pick();
    if (p) focusService(p.service.id);
    else if (focused) exitFocus(true);
  });

  window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      palette.toggle();
      return;
    }
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.shiftKey) {
      e.preventDefault();
      performUndo();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === 'y' || (e.key.toLowerCase() === 'z' && e.shiftKey))) {
      e.preventDefault();
      performRedo();
      return;
    }
    if (e.key === 'Escape') {
      if (palette.isOpen) palette.close();
      else if (admin.isOpen) admin.close();
      else if (moveMode) setMoveMode(false);
      else if (activeStatusFilter) topbar.clearStatusFilter();
      else if (focused) exitFocus(true);
    } else if (/^[1-9]$/.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey && !admin.isOpen && !palette.isOpen) {
      const idx = Number(e.key) - 1;
      const bm = store.topology?.meta?.bookmarks?.[idx];
      if (bm) flyToBookmark(bm, `View ${e.key}`);
    } else if (e.key === '/') {
      e.preventDefault();
      palette.open();
    } else if (e.key === 'm' || e.key === 'M') {
      setMoveMode(!moveMode);
    } else if (e.key === 'g' || e.key === 'G') {
      admin.toggle();
    } else if (e.key === 'f' || e.key === 'F') {
      nav.toggleMode();
    } else if (e.key === 'o' || e.key === 'O' || e.key === 'Home') {
      overview();
    } else if (e.key === 'h' || e.key === 'H') {
      document.getElementById('help').classList.toggle('is-collapsed');
    }
  });

  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
    detail.setSize(window.innerWidth, window.innerHeight);
  });

  /* -------------------------------------------------------- main loop -- */
  const clock = new THREE.Clock();
  const fpsEl = document.getElementById('fps');
  const posEl = document.getElementById('campos');
  let fpsAcc = 0;
  let fpsFrames = 0;

  renderer.setAnimationLoop(() => {
    const dt = Math.min(clock.getDelta(), 0.05);
    const t = clock.elapsedTime;

    nav.update(dt);

    if (pointerDirty) {
      pointerDirty = false;
      const p = detail.mounted || admin.isOpen ? null : pick();
      if (p !== hovered) {
        if (hovered) hovered.hovered = false;
        hovered = p && !p.locked ? p : null;
        if (hovered) hovered.hovered = true;
        renderer.domElement.style.cursor = hovered ? 'pointer' : '';
      }
    }

    for (const p of panels.values()) p.update(dt, t, camera);
    zones?.update(dt, t, camera);
    virtuals.forEach((v) => v.update(t, camera));
    connections?.update(dt, t);
    env.update(t);

    if (focused && !nav.tween) {
      const d = camera.position.distanceTo(focused.group.position);
      const mountDist = Math.max(RENDER_CONFIG.lodMountDistance, focusDistance() + 1.2);
      const unmountDist = Math.max(RENDER_CONFIG.lodUnmountDistance, focusDistance() + 4.5);
      if (!detail.mounted && d < mountDist) detail.mount(focused);
      else if (detail.mounted && d > unmountDist) exitFocus(false);
    }

    renderer.render(scene, camera);
    detail.render(camera);
    radar.draw(dt, camera, nav.mode === 'orbit' ? nav.target : null);

    fpsAcc += dt;
    fpsFrames++;
    if (fpsAcc > 0.5) {
      fpsEl.textContent = `${Math.round(fpsFrames / fpsAcc)} FPS`;
      posEl.textContent = `X ${camera.position.x.toFixed(1)}  Y ${camera.position.y.toFixed(1)}  Z ${camera.position.z.toFixed(1)}`;
      fpsAcc = 0;
      fpsFrames = 0;
    }
  });

  camera.position.set(0, 60, 110);
  nav.flyTo(HOME.position, HOME.target, 2.2);
  document.getElementById('loader').classList.add('is-done');
  app.classList.add('is-ready');

  window.homelab = { focusService, overview, flyToGroup, applyTopology, store, admin, panels, nav };
}

main().catch((err) => {
  console.error(err);
  const l = document.getElementById('loader');
  l.querySelector('.loader-text').textContent = `Failed to start: ${err.message}`;
});
