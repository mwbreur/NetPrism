import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

const ease = (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);

/**
 * Dual navigation:
 *   • orbit — OrbitControls (drag = orbit, right-drag = pan, wheel = zoom) and
 *             WASD/arrows glide the whole rig across the lab floor.
 *   • fly   — free-fly: drag = look around, WASD = move along view,
 *             Q/E (or Space/C) = down/up, wheel = dolly forward/back.
 *   Shift = boost in both modes. Smooth lerped `flyTo()` for focus/HUD jumps.
 */
export class Navigator {
  constructor(camera, dom) {
    this.camera = camera;
    this.dom = dom;
    this.mode = 'orbit';
    this.controls = new OrbitControls(camera, dom);
    Object.assign(this.controls, {
      enableDamping: true,
      dampingFactor: 0.08,
      minDistance: 1.5,
      maxDistance: 140,
      maxPolarAngle: Math.PI * 0.495,
      rotateSpeed: 0.6,
      zoomSpeed: 0.9,
      panSpeed: 0.8,
    });
    this.keys = new Set();
    this.velocity = new THREE.Vector3();
    this.yaw = 0;
    this.pitch = 0;
    this.tween = null;
    this.listeners = { modechange: new Set(), usermove: new Set() };

    this._drag = null;
    window.addEventListener('keydown', (e) => this._onKey(e, true));
    window.addEventListener('keyup', (e) => this._onKey(e, false));
    window.addEventListener('blur', () => this.keys.clear());
    dom.addEventListener('pointerdown', (e) => this._onPointerDown(e));
    window.addEventListener('pointermove', (e) => this._onPointerMove(e));
    window.addEventListener('pointerup', () => (this._drag = null));
    dom.addEventListener('wheel', (e) => this._onWheel(e), { passive: false });
    this.controls.addEventListener('start', () => {
      this.cancelTween();
      this._emit('usermove');
    });
  }

  on(evt, fn) {
    this.listeners[evt].add(fn);
  }
  _emit(evt, ...a) {
    for (const fn of this.listeners[evt]) fn(...a);
  }

  get target() {
    return this.controls.target;
  }

  setMode(mode) {
    if (mode === this.mode) return;
    this.mode = mode;
    if (mode === 'fly') {
      this.controls.enabled = false;
      this._syncYawPitch();
    } else {
      // place the orbit pivot in front of the camera
      const fwd = new THREE.Vector3();
      this.camera.getWorldDirection(fwd);
      this.controls.target.copy(this.camera.position).addScaledVector(fwd, 12);
      if (this.controls.target.y < 0) this.controls.target.y = 0;
      this.controls.enabled = !this.tween;
      this.controls.update();
    }
    this._emit('modechange', mode);
  }

  toggleMode() {
    this.setMode(this.mode === 'orbit' ? 'fly' : 'orbit');
  }

  _syncYawPitch() {
    const fwd = new THREE.Vector3();
    this.camera.getWorldDirection(fwd);
    this.yaw = Math.atan2(-fwd.x, -fwd.z);
    this.pitch = Math.asin(THREE.MathUtils.clamp(fwd.y, -1, 1));
  }

  _isTyping(e) {
    const t = e.target;
    return t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
  }

  _onKey(e, down) {
    if (this._isTyping(e)) return;
    const k = e.key.toLowerCase();
    const movement = ['w', 'a', 's', 'd', 'q', 'e', ' ', 'c', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright', 'shift'];
    if (!movement.includes(k)) return;
    if (down) {
      this.keys.add(k);
      if (k !== 'shift') {
        this.cancelTween();
        this._emit('usermove');
      }
      if (k.startsWith('arrow') || k === ' ') e.preventDefault();
    } else this.keys.delete(k);
  }

  _onPointerDown(e) {
    if (this.mode !== 'fly' || e.button !== 0) return;
    this.cancelTween();
    this._drag = { x: e.clientX, y: e.clientY };
  }

  _onPointerMove(e) {
    if (!this._drag || this.mode !== 'fly') return;
    const dx = e.clientX - this._drag.x;
    const dy = e.clientY - this._drag.y;
    this._drag = { x: e.clientX, y: e.clientY };
    this.yaw -= dx * 0.0032;
    this.pitch = THREE.MathUtils.clamp(this.pitch - dy * 0.0032, -1.45, 1.45);
    this._emit('usermove');
  }

  _onWheel(e) {
    if (this.mode !== 'fly') return;
    e.preventDefault();
    this.cancelTween();
    const fwd = new THREE.Vector3();
    this.camera.getWorldDirection(fwd);
    this.camera.position.addScaledVector(fwd, -e.deltaY * 0.02);
    this._emit('usermove');
  }

  /** Smoothly lerp camera position + look target. */
  flyTo(position, target, duration = 1.3, onDone) {
    if (this.mode === 'fly') {
      this.mode = 'orbit';
      this._emit('modechange', 'orbit');
    }
    this.tween = {
      fromPos: this.camera.position.clone(),
      fromTarget: this.controls.target.clone(),
      toPos: position.clone(),
      toTarget: target.clone(),
      t: 0,
      duration,
      onDone,
    };
    this.controls.enabled = false;
  }

  cancelTween() {
    if (!this.tween) return;
    this.tween = null;
    this.controls.enabled = this.mode === 'orbit';
  }

  snapshot() {
    return { position: this.camera.position.clone(), target: this.controls.target.clone() };
  }

  update(dt) {
    if (this.tween) {
      const tw = this.tween;
      tw.t = Math.min(1, tw.t + dt / tw.duration);
      const k = ease(tw.t);
      // arc slightly upward mid-flight for a cinematic feel
      const lift = Math.sin(k * Math.PI) * Math.min(4, tw.fromPos.distanceTo(tw.toPos) * 0.08);
      this.camera.position.lerpVectors(tw.fromPos, tw.toPos, k);
      this.camera.position.y += lift;
      this.controls.target.lerpVectors(tw.fromTarget, tw.toTarget, k);
      this.camera.lookAt(this.controls.target);
      if (tw.t >= 1) {
        this.tween = null;
        this.controls.enabled = this.mode === 'orbit';
        this.controls.update();
        tw.onDone?.();
      }
      return;
    }

    // keyboard movement
    const boost = this.keys.has('shift') ? 3 : 1;
    const speed = 14 * boost;
    const input = new THREE.Vector3(
      (this.keys.has('d') || this.keys.has('arrowright') ? 1 : 0) - (this.keys.has('a') || this.keys.has('arrowleft') ? 1 : 0),
      (this.keys.has('e') || this.keys.has(' ') ? 1 : 0) - (this.keys.has('q') || this.keys.has('c') ? 1 : 0),
      (this.keys.has('s') || this.keys.has('arrowdown') ? 1 : 0) - (this.keys.has('w') || this.keys.has('arrowup') ? 1 : 0)
    );

    const desired = new THREE.Vector3();
    if (input.lengthSq() > 0) {
      input.normalize();
      if (this.mode === 'fly') {
        const fwd = new THREE.Vector3(-Math.sin(this.yaw) * Math.cos(this.pitch), Math.sin(this.pitch), -Math.cos(this.yaw) * Math.cos(this.pitch));
        const right = new THREE.Vector3(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
        desired.addScaledVector(fwd, -input.z).addScaledVector(right, input.x).addScaledVector(new THREE.Vector3(0, 1, 0), input.y);
      } else {
        const fwd = new THREE.Vector3();
        this.camera.getWorldDirection(fwd);
        fwd.y = 0;
        fwd.normalize();
        const right = new THREE.Vector3().crossVectors(fwd, this.camera.up).normalize();
        desired.addScaledVector(fwd, -input.z).addScaledVector(right, input.x).addScaledVector(new THREE.Vector3(0, 1, 0), input.y);
      }
      desired.multiplyScalar(speed);
    }
    this.velocity.lerp(desired, Math.min(1, dt * 8));
    if (this.velocity.lengthSq() > 1e-5) {
      const step = this.velocity.clone().multiplyScalar(dt);
      this.camera.position.add(step);
      if (this.mode === 'orbit') this.controls.target.add(step);
    }
    if (this.camera.position.y < 0.4) this.camera.position.y = 0.4;

    if (this.mode === 'fly') {
      const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(this.pitch, this.yaw, 0, 'YXZ'));
      this.camera.quaternion.slerp(q, Math.min(1, dt * 14));
    } else {
      if (this.controls.target.y < 0) this.controls.target.y = 0;
      this.controls.update();
    }
  }
}
