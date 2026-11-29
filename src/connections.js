import * as THREE from 'three';
import { THEME, RENDER_CONFIG } from './config.js';
import { anchorPoint } from './layout.js';

const TRAIL = 6; // points per pulse (head + fading trail)
const SAMPLES = 120;

const tubeVertex = /* glsl */ `
  varying vec2 vUv;
  void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;

const tubeFragment = /* glsl */ `
  uniform vec3 uColorA; uniform vec3 uColorB; uniform vec3 uAlertColor;
  uniform float uTime; uniform float uAlert; uniform float uOpacity; uniform float uLength;
  varying vec2 vUv;
  void main() {
    float along = vUv.x;
    vec3 base = mix(uColorA, uColorB, along);
    base = mix(base, uAlertColor, uAlert);
    float dash = smoothstep(0.35, 0.5, fract(along * uLength * 0.9 - uTime * 0.8)) *
                 smoothstep(0.65, 0.5, fract(along * uLength * 0.9 - uTime * 0.8));
    float a = uOpacity * (0.45 + 0.55 * dash);
    // fade near the ends so cables "plug in" softly
    a *= smoothstep(0.0, 0.03, along) * smoothstep(1.0, 0.97, along);
    gl_FragColor = vec4(base, a);
  }`;

function hubOrServiceState(id, statusOf) {
  return statusOf(id)?.state ?? 'up';
}

/**
 * Glowing spline cables between nodes + bi-directional traffic pulses.
 * Each pulse models a request/response cycle:
 *   outbound (emerald, parent → child)  →  inbound (cyan, child → parent).
 * A DOWN target turns the request red and never answers; DEGRADED answers
 * slowly in amber.
 */
export class ConnectionManager {
  constructor(scene, layout) {
    this.scene = scene;
    this.root = new THREE.Group();
    scene.add(this.root);
    this.edges = [];

    const cA = new THREE.Color(THEME.cyan);
    const cB = new THREE.Color(THEME.emerald);
    const alertColor = new THREE.Color(THEME.red);

    for (const e of layout.edges) {
      const from = layout.nodes.get(e.from);
      const to = layout.nodes.get(e.to);
      const p0 = anchorPoint(from, to);
      const p3 = anchorPoint(to, from);
      const dist = p0.distanceTo(p3);
      const k = THREE.MathUtils.clamp(dist * 0.38, 0.8, 6);
      const dir0 = p3.y > p0.y ? 1 : -1;
      const p1 = p0.clone().add(new THREE.Vector3(0, dir0 * k, 0));
      const p2 = p3.clone().add(new THREE.Vector3(0, -dir0 * k, 0));
      p1.y = Math.max(p1.y, 0.35);
      p2.y = Math.max(p2.y, 0.35);
      const curve = new THREE.CubicBezierCurve3(p0, p1, p2, p3);
      const length = curve.getLength();
      const pts = curve.getSpacedPoints(SAMPLES);

      const uniforms = {
        uColorA: { value: cA },
        uColorB: { value: cB },
        uAlertColor: { value: alertColor },
        uTime: { value: 0 },
        uAlert: { value: 0 },
        uOpacity: { value: 0.75 },
        uLength: { value: length },
      };
      const mat = new THREE.ShaderMaterial({
        uniforms,
        vertexShader: tubeVertex,
        fragmentShader: tubeFragment,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      });
      const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, Math.ceil(length * 4) + 16, 0.035, 6, false), mat);
      const haloUniforms = { ...uniforms, uOpacity: { value: 0.12 } };
      const halo = new THREE.Mesh(
        new THREE.TubeGeometry(curve, Math.ceil(length * 3) + 12, 0.14, 8, false),
        new THREE.ShaderMaterial({
          uniforms: haloUniforms,
          vertexShader: tubeVertex,
          fragmentShader: tubeFragment,
          transparent: true,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        })
      );
      this.root.add(halo, tube);

      const pulses = [];
      for (let i = 0; i < RENDER_CONFIG.pulsesPerEdge; i++) {
        pulses.push({ phase: 'wait', t: 0, wait: Math.random() * 2.5 + i * 1.3, failed: false });
      }
      this.edges.push({ ...e, curve, pts, length, uniforms, haloUniforms, pulses, alert: 0, state: 'up' });
    }

    // One Points cloud for every pulse on every edge (single draw call).
    const total = this.edges.length * RENDER_CONFIG.pulsesPerEdge * TRAIL;
    this.positions = new Float32Array(total * 3);
    this.colors = new Float32Array(total * 3);
    this.sizes = new Float32Array(total);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.positions, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('color', new THREE.BufferAttribute(this.colors, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('size', new THREE.BufferAttribute(this.sizes, 1).setUsage(THREE.DynamicDrawUsage));
    this.geo = geo;
    this.points = new THREE.Points(
      geo,
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        uniforms: { uPixel: { value: Math.min(window.devicePixelRatio, 2) } },
        vertexShader: /* glsl */ `
          attribute float size; attribute vec3 color; varying vec3 vColor; varying float vSize;
          uniform float uPixel;
          void main() {
            vColor = color; vSize = size;
            vec4 mv = modelViewMatrix * vec4(position, 1.0);
            gl_PointSize = size * uPixel * 320.0 / -mv.z;
            gl_Position = projectionMatrix * mv;
          }`,
        fragmentShader: /* glsl */ `
          varying vec3 vColor; varying float vSize;
          void main() {
            if (vSize <= 0.0) discard;
            float d = length(gl_PointCoord - 0.5);
            float core = smoothstep(0.18, 0.0, d);
            float glow = smoothstep(0.5, 0.0, d) * 0.55;
            gl_FragColor = vec4(vColor * (glow + core * 1.4) + core * 0.35, glow + core);
          }`,
      })
    );
    this.points.frustumCulled = false;
    this.root.add(this.points);

    this._cOut = new THREE.Color(THEME.outbound);
    this._cIn = new THREE.Color(THEME.inbound);
    this._cAmber = new THREE.Color(THEME.amber);
    this._cRed = new THREE.Color(THEME.red);
    this._tmp = new THREE.Color();
    this._v = new THREE.Vector3();
  }

  /** statusOf(id) → {state, latency}; called whenever statuses change. */
  setStatusResolver(fn) {
    this.statusOf = fn;
  }

  _sample(edge, t, out) {
    const f = THREE.MathUtils.clamp(t, 0, 1) * SAMPLES;
    const i = Math.floor(f);
    const a = edge.pts[i];
    const b = edge.pts[Math.min(i + 1, SAMPLES)];
    return out.copy(a).lerp(b, f - i);
  }

  update(dt, t) {
    const statusOf = this.statusOf || (() => null);
    let idx = 0;
    for (const e of this.edges) {
      const st = statusOf(e.to);
      const state = st?.state ?? 'up';
      e.state = state;
      const alertTarget = state === 'down' ? 1 : state === 'degraded' ? 0.45 : 0;
      e.alert += (alertTarget - e.alert) * Math.min(1, dt * 3);
      e.uniforms.uTime.value = t;
      e.uniforms.uAlert.value = e.alert;
      e.uniforms.uAlertColor.value = state === 'degraded' ? this._cAmber : this._cRed;
      e.uniforms.uOpacity.value = state === 'down' ? 0.45 + 0.25 * Math.sin(t * 5) : 0.75;
      e.haloUniforms.uTime.value = t;

      const speed = 9 / e.length; // world units/sec → normalized
      const respDelay = state === 'degraded' ? 1.2 : Math.min(0.6, (st?.latency ?? 30) / 1000);

      for (const p of e.pulses) {
        // advance state machine
        if (p.phase === 'wait') {
          p.wait -= dt;
          if (p.wait <= 0) {
            p.phase = 'out';
            p.t = 0;
            p.failed = state === 'down';
          }
        } else if (p.phase === 'out') {
          p.t += dt * speed;
          if (p.t >= 1) {
            p.t = 1;
            if (p.failed || state === 'down') {
              p.phase = 'wait';
              p.wait = 1.2 + Math.random() * 1.5;
            } else {
              p.phase = 'hold';
              p.wait = respDelay;
            }
          }
        } else if (p.phase === 'hold') {
          p.wait -= dt;
          if (p.wait <= 0) p.phase = 'in';
        } else if (p.phase === 'in') {
          p.t -= dt * speed * (state === 'degraded' ? 0.55 : 1);
          if (p.t <= 0) {
            p.t = 0;
            p.phase = 'wait';
            p.wait = 0.3 + Math.random() * 2.2;
          }
        }

        // write trail points
        const visible = p.phase === 'out' || p.phase === 'in';
        const dirSign = p.phase === 'in' ? 1 : -1; // trail lies behind the head
        let color = this._cOut;
        if (p.phase === 'in') color = state === 'degraded' ? this._cAmber : this._cIn;
        if (p.phase === 'out' && p.failed) {
          color = this._tmp.copy(this._cOut).lerp(this._cRed, THREE.MathUtils.smoothstep(p.t, 0.2, 0.85));
        }
        const fadeOut = p.phase === 'out' && p.failed ? 1 - THREE.MathUtils.smoothstep(p.t, 0.85, 1) : 1;
        for (let k = 0; k < TRAIL; k++) {
          const tt = p.t + dirSign * k * (0.35 / e.length);
          this._sample(e, tt, this._v);
          this.positions[idx * 3] = this._v.x;
          this.positions[idx * 3 + 1] = this._v.y;
          this.positions[idx * 3 + 2] = this._v.z;
          const fall = 1 - k / TRAIL;
          this.colors[idx * 3] = color.r * fall;
          this.colors[idx * 3 + 1] = color.g * fall;
          this.colors[idx * 3 + 2] = color.b * fall;
          this.sizes[idx] = visible && tt >= 0 && tt <= 1 ? (k === 0 ? 0.26 : 0.2 * fall) * fadeOut : 0;
          idx++;
        }
      }
    }
    this.geo.attributes.position.needsUpdate = true;
    this.geo.attributes.color.needsUpdate = true;
    this.geo.attributes.size.needsUpdate = true;
  }

  dispose() {
    this.root.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) o.material.dispose();
    });
    this.scene.remove(this.root);
  }
}

export { hubOrServiceState };
