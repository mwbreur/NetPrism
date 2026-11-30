import * as THREE from 'three';
import { THEME, RENDER_CONFIG } from './config.js';
import { HUB_HEIGHT } from './layout.js';

/* ============================================================================
 *  Environment: fog, floor grid, drifting dust, starfield
 * ========================================================================== */
export function createEnvironment(scene) {
  scene.background = new THREE.Color(THEME.bg);
  scene.fog = new THREE.FogExp2(THEME.bg, 0.0105);

  // Infinite-looking floor grid (shader, fades with distance)
  const floorMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: { uTime: { value: 0 }, uColor: { value: new THREE.Color(THEME.cyan) } },
    vertexShader: /* glsl */ `
      varying vec3 vWorld;
      void main() {
        vec4 w = modelMatrix * vec4(position, 1.0);
        vWorld = w.xyz;
        gl_Position = projectionMatrix * viewMatrix * w;
      }`,
    fragmentShader: /* glsl */ `
      uniform float uTime; uniform vec3 uColor;
      varying vec3 vWorld;
      float gridLine(vec2 p, float scale, float width) {
        vec2 g = abs(fract(p / scale - 0.5) - 0.5) / fwidth(p / scale);
        return 1.0 - min(min(g.x, g.y) / width, 1.0);
      }
      void main() {
        vec2 p = vWorld.xz;
        float d = length(p - vec2(0.0, 10.0));
        float minor = gridLine(p, 2.0, 1.0) * 0.18;
        float major = gridLine(p, 10.0, 1.2) * 0.42;
        float fade = smoothstep(95.0, 8.0, d);
        float wave = 0.5 + 0.5 * sin(d * 0.35 - uTime * 1.2);
        float a = (minor + major) * fade * (0.55 + 0.45 * wave);
        // soft glow pool in the middle of the lab
        a += smoothstep(42.0, 0.0, d) * 0.05;
        gl_FragColor = vec4(uColor, a);
      }`,
  });
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(260, 260), floorMat);
  floor.rotation.x = -Math.PI / 2;
  floor.renderOrder = -2;
  scene.add(floor);

  // Dust motes
  const dustCount = 1400;
  const dustPos = new Float32Array(dustCount * 3);
  for (let i = 0; i < dustCount; i++) {
    dustPos[i * 3] = (Math.random() - 0.5) * 120;
    dustPos[i * 3 + 1] = Math.random() * 30;
    dustPos[i * 3 + 2] = (Math.random() - 0.5) * 120 + 10;
  }
  const dustGeo = new THREE.BufferGeometry();
  dustGeo.setAttribute('position', new THREE.BufferAttribute(dustPos, 3));
  const dustMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: { uTime: { value: 0 }, uPixel: { value: Math.min(window.devicePixelRatio, 2) } },
    vertexShader: /* glsl */ `
      uniform float uTime; uniform float uPixel;
      varying float vA;
      void main() {
        vec3 p = position;
        p.y = mod(p.y + uTime * 0.25 + sin(p.x * 0.3 + uTime * 0.2) * 0.6, 30.0);
        p.x += sin(uTime * 0.15 + p.z) * 0.8;
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        gl_PointSize = uPixel * 60.0 / -mv.z;
        vA = smoothstep(0.0, 4.0, p.y) * smoothstep(30.0, 22.0, p.y) * smoothstep(90.0, 10.0, -mv.z);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      varying float vA;
      void main() {
        float d = length(gl_PointCoord - 0.5);
        float a = smoothstep(0.5, 0.0, d) * vA * 0.5;
        gl_FragColor = vec4(0.4, 0.9, 1.0, a);
      }`,
  });
  const dust = new THREE.Points(dustGeo, dustMat);
  dust.frustumCulled = false;
  scene.add(dust);

  // Distant stars
  const starCount = 900;
  const starPos = new Float32Array(starCount * 3);
  for (let i = 0; i < starCount; i++) {
    const v = new THREE.Vector3().randomDirection();
    v.y = Math.abs(v.y) * 0.9 + 0.05;
    v.normalize().multiplyScalar(180);
    starPos.set([v.x, v.y, v.z], i * 3);
  }
  const starGeo = new THREE.BufferGeometry();
  starGeo.setAttribute('position', new THREE.BufferAttribute(starPos, 3));
  const stars = new THREE.Points(
    starGeo,
    new THREE.PointsMaterial({ color: 0x67e8f9, size: 0.7, sizeAttenuation: true, transparent: true, opacity: 0.55, fog: false })
  );
  scene.add(stars);

  return {
    update(t) {
      floorMat.uniforms.uTime.value = t;
      dustMat.uniforms.uTime.value = t;
      stars.rotation.y = t * 0.004;
    },
  };
}

/* ============================================================================
 *  Host zones: glowing platform + translucent bounding volume + hub rack
 * ========================================================================== */
const platformVertex = /* glsl */ `
  varying vec2 vUv;
  void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;

const platformFragment = /* glsl */ `
  uniform vec3 uColor; uniform float uTime; uniform float uRadius; uniform float uAlert;
  varying vec2 vUv;
  float hexDist(vec2 p) {
    p = abs(p);
    return max(dot(p, normalize(vec2(1.0, 1.7320508))), p.x);
  }
  void main() {
    vec2 c = (vUv - 0.5) * 2.0;
    float r = length(c);
    if (r > 1.0) discard;
    // hex grid in world units
    vec2 p = c * uRadius / 0.9;
    vec2 s = vec2(1.0, 1.7320508);
    vec2 a = mod(p, s) - s * 0.5;
    vec2 b = mod(p - s * 0.5, s) - s * 0.5;
    vec2 gv = dot(a, a) < dot(b, b) ? a : b;
    float hex = smoothstep(0.44, 0.5, hexDist(gv)) * 0.22;

    float fill = (1.0 - r) * 0.13 + 0.035;
    float rim = smoothstep(0.035, 0.0, abs(r - 0.975)) * 0.95;
    float ang = atan(c.y, c.x);
    float dash = step(0.5, fract(ang * 6.0 / 3.14159 + uTime * 0.25));
    float inner = smoothstep(0.012, 0.0, abs(r - 0.86)) * 0.55 * dash;
    float scan = smoothstep(0.06, 0.0, abs(r - fract(uTime * 0.18))) * 0.35 * (1.0 - r);
    float alpha = fill + hex * (0.35 + 0.65 * r) + rim + inner + scan;
    vec3 col = mix(uColor, vec3(0.973, 0.443, 0.443), uAlert * 0.6);
    gl_FragColor = vec4(col, alpha * 0.85);
  }`;

const volumeFragment = /* glsl */ `
  uniform vec3 uColor; uniform float uTime; uniform float uAlert;
  varying vec2 vUv;
  void main() {
    float fade = pow(1.0 - vUv.y, 2.2);
    float streak = smoothstep(0.92, 1.0, sin(vUv.x * 6.2831 * 24.0) * 0.5 + 0.5) * 0.5;
    float band = smoothstep(0.03, 0.0, abs(vUv.y - fract(uTime * 0.12))) * 0.6;
    float a = fade * (0.16 + streak * 0.25) + band * (1.0 - vUv.y) * 0.5;
    vec3 col = mix(uColor, vec3(0.973, 0.443, 0.443), uAlert * 0.6);
    gl_FragColor = vec4(col, a);
  }`;

function makeLabelTexture(title, sub, color) {
  const c = document.createElement('canvas');
  c.width = 1024;
  c.height = 200;
  const ctx = c.getContext('2d');
  const maxW = c.width - 72;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  const titleText = title.toUpperCase();
  let titleSize = 62;
  let titleTrack = 8;
  while (titleSize > 24) {
    if ('letterSpacing' in ctx) ctx.letterSpacing = `${titleTrack}px`;
    ctx.font = `700 ${titleSize}px Orbitron, monospace`;
    if (ctx.measureText(titleText).width <= maxW) break;
    titleSize -= 2;
    titleTrack = Math.max(2, Math.round(titleSize * 0.1));
  }
  ctx.fillStyle = '#ffffff';
  ctx.shadowColor = color;
  ctx.shadowBlur = 22;
  ctx.fillText(titleText, 512, 70, maxW);

  const subText = sub.toUpperCase();
  let subSize = 40;
  let subTrack = 7;
  while (subSize > 20) {
    if ('letterSpacing' in ctx) ctx.letterSpacing = `${subTrack}px`;
    ctx.font = `600 ${subSize}px Rajdhani, sans-serif`;
    if (ctx.measureText(subText).width <= maxW) break;
    subSize -= 2;
    subTrack = Math.max(2, Math.round(subSize * 0.14));
  }
  ctx.shadowBlur = 0;
  ctx.fillStyle = color;
  ctx.fillText(subText, 512, 148, maxW);
  if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

function drawHubTelemetry(ctx, title, ip, color, telemetry) {
  const w = ctx.canvas.width;
  const h = ctx.canvas.height;
  ctx.clearRect(0, 0, w, h);

  // Title + IP
  const maxW = w - 64;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  let titleSize = 46;
  while (titleSize > 22) {
    if ('letterSpacing' in ctx) ctx.letterSpacing = '4px';
    ctx.font = `700 ${titleSize}px Orbitron, monospace`;
    if (ctx.measureText(title.toUpperCase()).width <= maxW) break;
    titleSize -= 2;
  }
  ctx.fillStyle = '#ffffff';
  ctx.shadowColor = color;
  ctx.shadowBlur = 18;
  ctx.fillText(title.toUpperCase(), w / 2, 48, maxW);
  ctx.shadowBlur = 0;

  if ('letterSpacing' in ctx) ctx.letterSpacing = '5px';
  ctx.font = '600 28px Rajdhani, sans-serif';
  ctx.fillStyle = color;
  const srcTag = telemetry ? (telemetry.source === 'sim' ? ' · SIM' : ' · LIVE') : '';
  ctx.fillText(`${ip}${srcTag}`.toUpperCase(), w / 2, 98, maxW);
  if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';

  if (!telemetry) return;

  // Compact cyber telemetry strip: CPU | RAM | TEMP
  const barColor = (pct) => (pct >= 85 ? THEME.red : pct >= 65 ? THEME.amber : THEME.emerald);
  const metrics = [
    { label: 'CPU', val: telemetry.cpu ?? 0, text: `${telemetry.cpu ?? 0}%` },
    { label: 'RAM', val: telemetry.ram ?? 0, text: `${telemetry.ram ?? 0}%` },
    ...(telemetry.tempC != null ? [{ label: 'TEMP', val: Math.min(100, telemetry.tempC), text: `${telemetry.tempC}°C` }] : []),
  ];

  const pad = 44;
  const gap = 28;
  const colW = (w - pad * 2 - gap * (metrics.length - 1)) / metrics.length;
  const topY = 148;

  metrics.forEach((m, i) => {
    const x = pad + i * (colW + gap);
    const col = barColor(m.val);
    ctx.textAlign = 'left';
    ctx.font = '700 24px Orbitron, monospace';
    ctx.fillStyle = THEME.textDim;
    ctx.fillText(m.label, x, topY);
    ctx.textAlign = 'right';
    ctx.fillStyle = col;
    ctx.fillText(m.text, x + colW, topY);

    // track
    ctx.fillStyle = 'rgba(34, 211, 238, 0.14)';
    ctx.fillRect(x, topY + 20, colW, 14);
    // fill
    ctx.fillStyle = col;
    ctx.shadowColor = col;
    ctx.shadowBlur = 10;
    ctx.fillRect(x, topY + 20, Math.max(4, (colW * Math.min(100, Math.max(0, m.val))) / 100), 14);
    ctx.shadowBlur = 0;
  });
}

function createHubLabel(title, ip, color, width = 5.4) {
  const c = document.createElement('canvas');
  c.width = 1024;
  c.height = 220;
  const ctx = c.getContext('2d');
  drawHubTelemetry(ctx, title, ip, color, null);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, toneMapped: false });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(width, width * (220 / 1024)), mat);
  mesh.renderOrder = 1;
  return {
    mesh,
    setTelemetry(telemetry) {
      drawHubTelemetry(ctx, title, ip, color, telemetry);
      tex.needsUpdate = true;
    },
  };
}

export function createLabel(title, sub, color, width = 7) {
  const mat = new THREE.MeshBasicMaterial({
    map: makeLabelTexture(title, sub, color),
    transparent: true,
    depthWrite: false,
    toneMapped: false,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(width, width * (200 / 1024)), mat);
  mesh.renderOrder = 1;
  return mesh;
}

function createHubRack(color) {
  const g = new THREE.Group();
  const w = 1.5;
  const h = HUB_HEIGHT;
  const d = 1.1;
  const body = new THREE.Mesh(
    new THREE.BoxGeometry(w, h, d),
    new THREE.MeshBasicMaterial({ color: 0x0a1226, transparent: true, opacity: 0.88 })
  );
  body.position.y = h / 2;
  g.add(body);
  const edges = new THREE.LineSegments(
    new THREE.EdgesGeometry(body.geometry),
    new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.9 })
  );
  edges.position.copy(body.position);
  g.add(edges);
  // rack units with blinking LEDs (front + back)
  const units = 6;
  const ledGeo = new THREE.BoxGeometry(0.07, 0.07, 0.02);
  const leds = [];
  for (let side of [1, -1]) {
    for (let i = 0; i < units; i++) {
      const y = 0.22 + i * ((h - 0.4) / (units - 1));
      const line = new THREE.Mesh(
        new THREE.PlaneGeometry(w * 0.82, 0.012),
        new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.35, side: THREE.DoubleSide })
      );
      line.position.set(0, y - 0.09, side * (d / 2 + 0.005));
      g.add(line);
      for (let k = 0; k < 3; k++) {
        const led = new THREE.Mesh(ledGeo, new THREE.MeshBasicMaterial({ color: k === 0 ? THEME.emerald : color }));
        led.position.set(-w * 0.32 + k * 0.14, y, side * (d / 2 + 0.01));
        led.userData.phase = Math.random() * 10;
        led.userData.speed = 2 + Math.random() * 6;
        g.add(led);
        leds.push(led);
      }
    }
  }
  // top glow cap
  const cap = new THREE.Mesh(
    new THREE.PlaneGeometry(w * 0.9, d * 0.9),
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending, depthWrite: false })
  );
  cap.rotation.x = -Math.PI / 2;
  cap.position.y = h + 0.01;
  g.add(cap);
  return {
    group: g,
    update(t) {
      for (const l of leds) l.visible = Math.sin(t * l.userData.speed + l.userData.phase) > -0.3;
    },
  };
}

function createBeam(height, color, radius = 0.05) {
  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: { uColor: { value: new THREE.Color(color) }, uTime: { value: 0 } },
    vertexShader: platformVertex,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor; uniform float uTime; varying vec2 vUv;
      void main() {
        float flow = 0.6 + 0.4 * sin(vUv.y * 30.0 - uTime * 4.0);
        gl_FragColor = vec4(uColor, (1.0 - vUv.y) * 0.5 * flow + 0.06);
      }`,
  });
  const m = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, height, 8, 1, true), mat);
  m.position.y = height / 2;
  return m;
}

export class ZoneManager {
  constructor(scene, layout) {
    this.scene = scene;
    this.zones = [];
    this.updaters = [];
    this.root = new THREE.Group();
    scene.add(this.root);

    for (const g of layout.groups) {
      const color = new THREE.Color(g.color || THEME.cyan);
      const [cx, , cz] = g.center;
      const zone = { group: g, alert: 0, alertTarget: 0, uniforms: [] };

      if (g.kind === 'zone') {
        const R = g.radius;
        const uni = {
          uColor: { value: color },
          uTime: { value: 0 },
          uRadius: { value: R },
          uAlert: { value: 0 },
        };
        const plat = new THREE.Mesh(
          new THREE.CircleGeometry(R, 128),
          new THREE.ShaderMaterial({
            uniforms: uni,
            vertexShader: platformVertex,
            fragmentShader: platformFragment,
            transparent: true,
            depthWrite: false,
            blending: THREE.AdditiveBlending,
            side: THREE.DoubleSide,
          })
        );
        plat.rotation.x = -Math.PI / 2;
        plat.position.set(cx, 0.03, cz);
        plat.renderOrder = -1;
        plat.userData.dragGroupId = g.id;
        this.root.add(plat);

        // Translucent bounding volume
        const volUni = { uColor: { value: color }, uTime: { value: 0 }, uAlert: uni.uAlert };
        const vol = new THREE.Mesh(
          new THREE.CylinderGeometry(R, R, 7.2, 128, 1, true),
          new THREE.ShaderMaterial({
            uniforms: volUni,
            vertexShader: platformVertex,
            fragmentShader: volumeFragment,
            transparent: true,
            depthWrite: false,
            blending: THREE.AdditiveBlending,
            side: THREE.DoubleSide,
          })
        );
        vol.position.set(cx, 3.6, cz);
        vol.renderOrder = -1;
        this.root.add(vol);
        zone.uniforms.push(uni, volUni);

        // Floor label at the front rim
        const label = createLabel(g.name, `${g.ip} · ${g.services.length} service${g.services.length === 1 ? '' : 's'}`, g.color, 6.4);
        label.rotation.x = -Math.PI / 2;
        label.position.set(cx, 0.06, cz + R + 0.9);
        this.root.add(label);

        if (g.hub) {
          const rack = createHubRack(color);
          rack.group.position.set(cx, 0, cz);
          rack.group.traverse((o) => {
            if (o.isMesh) o.userData.dragGroupId = g.id;
          });
          this.root.add(rack.group);
          this.updaters.push(rack.update);
          if (g.hubLabel || g.name) {
            const hl = createHubLabel(g.hubLabel || g.name, g.ip || '', g.color, 5.4);
            hl.mesh.position.set(cx, HUB_HEIGHT + 0.72, cz);
            hl.mesh.userData.billboard = true;
            this.root.add(hl.mesh);
            zone.hubLabel = hl;
          }
        }
      } else {
        // standalone / floating → one pedestal per service
        for (const s of g.services) {
          const p = layout.nodes.get(s.id).position;
          const bottom = p.y - RENDER_CONFIG.panelHeight / 2 - 0.15;
          const ring = new THREE.Mesh(
            new THREE.RingGeometry(1.35, 1.6, 96),
            new THREE.MeshBasicMaterial({
              color,
              transparent: true,
              opacity: g.kind === 'floating' ? 0.55 : 0.7,
              blending: THREE.AdditiveBlending,
              depthWrite: false,
              side: THREE.DoubleSide,
            })
          );
          ring.rotation.x = -Math.PI / 2;
          const disc = new THREE.Mesh(
            new THREE.CircleGeometry(1.35, 64),
            new THREE.MeshBasicMaterial({
              color,
              transparent: true,
              opacity: 0.08,
              blending: THREE.AdditiveBlending,
              depthWrite: false,
              side: THREE.DoubleSide,
            })
          );
          disc.rotation.x = -Math.PI / 2;
          const ped = new THREE.Group();
          ring.userData.dragServiceId = s.id;
          disc.userData.dragServiceId = s.id;
          ped.add(ring, disc);
          if (g.kind === 'floating') {
            ped.position.set(p.x, bottom, p.z);
            const beam = createBeam(bottom, g.color, 0.03);
            beam.position.set(p.x, bottom / 2, p.z);
            this.root.add(beam);
            this.updaters.push((t) => (beam.material.uniforms.uTime.value = t));
            const floorRing = ring.clone();
            floorRing.position.set(p.x, 0.04, p.z);
            floorRing.scale.setScalar(0.5);
            this.root.add(floorRing);
            this.updaters.push((t) => {
              ped.rotation.y = t * 0.5;
              ring.material.opacity = 0.4 + 0.25 * Math.sin(t * 2);
            });
          } else {
            ped.position.set(p.x, 0.04, p.z);
            const beam = createBeam(bottom, g.color, 0.04);
            beam.position.set(p.x, bottom / 2, p.z);
            this.root.add(beam);
            this.updaters.push((t) => (beam.material.uniforms.uTime.value = t));
          }
          this.root.add(ped);
          const label = createLabel(s.name, s.ip, g.color, 4.2);
          label.rotation.x = -Math.PI / 2;
          label.position.set(p.x, 0.06, p.z + 2.3);
          if (g.kind === 'floating') {
            label.rotation.x = 0;
            label.userData.billboard = true;
            label.position.set(p.x, bottom - 0.5, p.z);
          }
          this.root.add(label);
        }
      }
      this.zones.push(zone);
    }
  }

  /** alertLevel 0..1 per group id — tints the zone red when its services fail. */
  setAlert(groupId, level) {
    const z = this.zones.find((zz) => zz.group.id === groupId);
    if (z) z.alertTarget = level;
  }

  /** Updates live CPU / RAM / Temp gauges on a host zone's 3D hub billboard. */
  setTelemetry(groupId, telemetry) {
    const z = this.zones.find((zz) => zz.group.id === groupId);
    if (z?.hubLabel?.setTelemetry) z.hubLabel.setTelemetry(telemetry);
  }

  /** Returns meshes representing draggable host zones (platform discs & hub racks) and standalone pedestals. */
  getDragTargets() {
    const out = [];
    this.root.traverse((o) => {
      if (o.isMesh && (o.userData.dragGroupId || o.userData.dragServiceId)) out.push(o);
    });
    return out;
  }

  update(dt, t, camera) {
    for (const z of this.zones) {
      z.alert += (z.alertTarget - z.alert) * Math.min(1, dt * 2);
      for (const u of z.uniforms) {
        u.uTime.value = t;
        if (u.uAlert) u.uAlert.value = z.alert;
      }
    }
    for (const fn of this.updaters) fn(t);
    this.root.traverse((o) => {
      if (o.userData.billboard) o.rotation.y = Math.atan2(camera.position.x - o.position.x, camera.position.z - o.position.z);
    });
  }

  dispose() {
    this.root.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) {
        if (o.material.map) o.material.map.dispose();
        o.material.dispose();
      }
    });
    this.scene.remove(this.root);
  }
}

/* ============================================================================
 *  Virtual nodes (WAN globe)
 * ========================================================================== */
export function createVirtualNode(node) {
  const color = new THREE.Color(node.data.color || THEME.cyanBright);
  const g = new THREE.Group();
  const core = new THREE.Mesh(
    new THREE.IcosahedronGeometry(1.1, 1),
    new THREE.MeshBasicMaterial({ color, wireframe: true, transparent: true, opacity: 0.75 })
  );
  const inner = new THREE.Mesh(
    new THREE.SphereGeometry(0.75, 32, 16),
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.18, blending: THREE.AdditiveBlending, depthWrite: false })
  );
  const ring = new THREE.Mesh(
    new THREE.TorusGeometry(1.7, 0.02, 8, 96),
    new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.7 })
  );
  ring.rotation.x = Math.PI / 2.4;
  const label = createLabel(node.data.name, 'uplink', '#67e8f9', 4.5);
  label.position.y = 2.4;
  label.userData.billboard = true;
  g.add(core, inner, ring, label);
  g.position.copy(node.position);
  return {
    group: g,
    update(t, camera) {
      core.rotation.y = t * 0.3;
      core.rotation.x = t * 0.17;
      ring.rotation.z = t * 0.4;
      label.rotation.y = Math.atan2(camera.position.x - g.position.x, camera.position.z - g.position.z);
    },
  };
}
