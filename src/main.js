import * as THREE from 'three';
import './style.css';
import { RENDER_CONFIG } from './config.js';
import { TopologyStore } from './store.js';
import { computeLayout } from './layout.js';
import { createEnvironment, ZoneManager, createVirtualNode } from './zones.js';
import { ServicePanel, STATE_LABEL } from './panels.js';
import { ConnectionManager } from './connections.js';
import { StatusService } from './status.js';
import { Navigator } from './camera.js';
import { DetailView } from './lod.js';
import { TopBar, Radar, toast } from './hud.js';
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

  const topbar = new TopBar(hud, {
    groups: [],
    onService: (id) => focusService(id),
    onGroup: (id) => flyToGroup(id),
    onOverview: () => overview(),
    onToggleMode: () => nav.toggleMode(),
    onOpenAdmin: () => admin.toggle(),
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

  const admin = new AdminEditor(document.getElementById('admin-root'), {
    store,
    onApply: (topo) => applyTopology(topo),
    onNotify: (msg, kind = 'info') =>
      toast(toasts, `<i style="background:var(--${kind})"></i><b>Admin</b><span>${msg}</span>`, kind),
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

  let telemetryTimer = null;
  function startTelemetry(topology) {
    if (telemetryTimer) clearInterval(telemetryTimer);
    const seed = (str) => {
      let h = 0;
      for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) >>> 0;
      return h % 100;
    };
    const tick = async () => {
      const live = await store.fetchTelemetry();
      for (const g of topology.groups || []) {
        if (g.kind !== 'zone' || g.showHub === false) continue;
        const real = live?.hosts?.[g.id];
        if (real) {
          zones.setTelemetry(g.id, real);
        } else {
          const base = seed(g.id);
          const cpu = Math.min(92, Math.max(8, Math.round(18 + (base % 35) + (Math.random() - 0.5) * 14)));
          const ram = Math.min(94, Math.max(20, Math.round(36 + (base % 32) + (Math.random() - 0.5) * 6)));
          const tempC = Math.round(38 + (cpu * 0.28) + (Math.random() - 0.5) * 3);
          zones.setTelemetry(g.id, { cpu, ram, tempC, source: 'sim' });
        }
      }
    };
    tick();
    telemetryTimer = setInterval(tick, 5000);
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
    const title = topology.meta?.title || 'HomeLab Topology';
    const sub = topology.meta?.subtitle || '3D Network Map';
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
          toast(
            toasts,
            `<i style="background:var(--${kind})"></i><b>${panel.service.name}</b><span>${STATE_LABEL[st.state]}</span>`,
            kind
          );
        }
      }
      for (const g of layout.groups) {
        const list = g.services;
        const down = list.filter((s) => svc.get(s.id)?.state === 'down').length;
        const deg = list.filter((s) => svc.get(s.id)?.state === 'degraded').length;
        zones.setAlert(g.id, list.length ? Math.min(1, (down + deg * 0.4) / Math.max(1, list.length * 0.5)) : 0);
      }
      topbar.updateStatus(svc);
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
    focusBanner.innerHTML = `<span class="fb-kicker">Focus</span><b>${panel.service.name}</b><span class="fb-hint">ESC / click outside to exit</span>`;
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

  renderer.domElement.addEventListener('pointermove', (e) => {
    setPointer(e);
    pointerDirty = true;
  });
  renderer.domElement.addEventListener('pointerleave', () => {
    if (hovered) hovered.hovered = false;
    hovered = null;
    renderer.domElement.style.cursor = '';
  });
  renderer.domElement.addEventListener('pointerdown', (e) => {
    downInfo = { x: e.clientX, y: e.clientY, t: performance.now() };
  });
  renderer.domElement.addEventListener('pointerup', (e) => {
    if (!downInfo || e.button !== 0) return;
    const moved = Math.hypot(e.clientX - downInfo.x, e.clientY - downInfo.y);
    const quick = performance.now() - downInfo.t < 450;
    downInfo = null;
    if (moved > 6 || !quick) return;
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
    if (e.key === 'Escape') {
      if (palette.isOpen) palette.close();
      else if (admin.isOpen) admin.close();
      else if (focused) exitFocus(true);
    } else if (e.key === '/') {
      e.preventDefault();
      palette.open();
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
    if (admin.isOpen) return;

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
      if (!detail.mounted && d < RENDER_CONFIG.lodMountDistance) detail.mount(focused);
      else if (detail.mounted && d > RENDER_CONFIG.lodUnmountDistance) exitFocus(false);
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
