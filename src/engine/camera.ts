// Camera controller: orbit / follow / free-fly with smooth damping, mouse + touch gestures.
import * as THREE from 'three';

export interface CamSetup {
  target: [number, number, number];
  dist: number;
  yaw: number;
  pitch: number;
}

interface Ptr {
  x: number;
  y: number;
  sx: number;
  sy: number;
  t: number;
  moved: boolean;
  type: string;
  button: number;
}

export class CameraController {
  camera: THREE.PerspectiveCamera;
  el: HTMLElement;
  target = new THREE.Vector3();
  goalTarget = new THREE.Vector3();
  offset = new THREE.Vector3();
  yaw = 0.5;
  pitch = 0.3;
  dist = 5;
  goalYaw = 0.5;
  goalPitch = 0.3;
  goalDist = 5;
  follow = -1;
  free = false;
  fpos = new THREE.Vector3();
  speed = 1;
  maxDist = 1e4;
  transition = 0;
  nearest = 1; // distance to the nearest surface (set by the simulation each frame)

  // callbacks wired by the simulation
  getBodyPos: (id: number) => THREE.Vector3 | null = () => null;
  minDistFor: (id: number) => number = () => 1e-4;
  constrain: (p: THREE.Vector3) => void = () => {};
  onTap: (x: number, y: number) => void = () => {};
  onDouble: (x: number, y: number) => void = () => {};
  onUserInput: () => void = () => {};

  private ptrs = new Map<number, Ptr>();
  private lastTap = { t: 0, x: 0, y: 0 };
  private keys = new Set<string>();
  private pinchPrev = 0;
  private cenPrev = { x: 0, y: 0 };
  private _e = new THREE.Euler(0, 0, 0, 'YXZ');
  private _v = new THREE.Vector3();
  private _r = new THREE.Vector3();
  private _u = new THREE.Vector3();
  private disposers: (() => void)[] = [];

  constructor(camera: THREE.PerspectiveCamera, el: HTMLElement) {
    this.camera = camera;
    this.el = el;
    el.style.touchAction = 'none';
    const on = <K extends keyof HTMLElementEventMap>(t: K, f: (e: HTMLElementEventMap[K]) => void, o?: AddEventListenerOptions) => {
      el.addEventListener(t, f as EventListener, o);
      this.disposers.push(() => el.removeEventListener(t, f as EventListener));
    };
    on('pointerdown', this.down);
    on('pointermove', this.move);
    on('pointerup', this.up);
    on('pointercancel', this.up);
    on('wheel', this.wheel, { passive: false });
    on('contextmenu', (e) => e.preventDefault());
    const kd = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === 'INPUT' || (e.target as HTMLElement)?.tagName === 'SELECT' || (e.target as HTMLElement)?.tagName === 'TEXTAREA') return;
      this.keys.add(e.key.toLowerCase());
    };
    const ku = (e: KeyboardEvent) => this.keys.delete(e.key.toLowerCase());
    window.addEventListener('keydown', kd);
    window.addEventListener('keyup', ku);
    this.disposers.push(() => window.removeEventListener('keydown', kd), () => window.removeEventListener('keyup', ku));
  }

  dispose() {
    this.disposers.forEach((d) => d());
  }

  // ------------------------------------------------------------- input
  private down = (e: PointerEvent) => {
    this.el.setPointerCapture?.(e.pointerId);
    this.ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, t: performance.now(), moved: false, type: e.pointerType, button: e.button });
    if (this.ptrs.size === 2) {
      const [a, b] = [...this.ptrs.values()];
      this.pinchPrev = Math.hypot(a.x - b.x, a.y - b.y);
      this.cenPrev = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    }
    this.onUserInput();
  };

  private move = (e: PointerEvent) => {
    const p = this.ptrs.get(e.pointerId);
    if (!p) return;
    const dx = e.clientX - p.x,
      dy = e.clientY - p.y;
    p.x = e.clientX;
    p.y = e.clientY;
    if (Math.hypot(p.x - p.sx, p.y - p.sy) > 7) p.moved = true;
    const h = this.el.clientHeight || 600;
    if (this.ptrs.size === 1) {
      const pan = p.type === 'mouse' && (e.buttons & 2 || e.buttons & 4 || e.shiftKey);
      if (pan) this.pan(dx, dy, h);
      else if (p.moved) {
        const k = 0.0055 * this.speed;
        this.goalYaw += dx * k * (this.free ? 1 : -1);
        this.goalPitch += dy * k;
        this.clampPitch();
      }
    } else if (this.ptrs.size === 2) {
      const [a, b] = [...this.ptrs.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      const cx = (a.x + b.x) / 2,
        cy = (a.y + b.y) / 2;
      if (this.pinchPrev > 0 && d > 0) this.zoomBy(this.pinchPrev / d);
      this.pan(cx - this.cenPrev.x, cy - this.cenPrev.y, h);
      this.pinchPrev = d;
      this.cenPrev = { x: cx, y: cy };
      p.moved = true;
      a.moved = b.moved = true;
    }
  };

  private up = (e: PointerEvent) => {
    const p = this.ptrs.get(e.pointerId);
    this.ptrs.delete(e.pointerId);
    if (this.ptrs.size === 1) {
      const q = [...this.ptrs.values()][0];
      q.sx = q.x;
      q.sy = q.y;
      q.moved = true; // do not turn the remaining finger into a tap
    }
    if (!p || p.moved || e.type === 'pointercancel') return;
    if (p.type === 'mouse' && p.button !== 0) return;
    const now = performance.now();
    if (now - p.t > 450) return;
    const rect = this.el.getBoundingClientRect();
    const x = e.clientX - rect.left,
      y = e.clientY - rect.top;
    if (now - this.lastTap.t < 430 && Math.hypot(x - this.lastTap.x, y - this.lastTap.y) < 32) {
      this.lastTap.t = 0;
      this.onDouble(x, y);
    } else {
      this.lastTap = { t: now, x, y };
      this.onTap(x, y);
    }
  };

  private wheel = (e: WheelEvent) => {
    e.preventDefault();
    const d = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY;
    this.zoomBy(Math.exp(d * 0.0013 * this.speed));
    this.onUserInput();
  };

  private clampPitch() {
    this.goalPitch = Math.max(-1.52, Math.min(1.52, this.goalPitch));
  }

  private zoomBy(f: number) {
    if (this.free) {
      this.forwardDir(this._v);
      const step = Math.max(this.nearest, 1e-6) * (1 / f - 1) * this.speed;
      this.fpos.addScaledVector(this._v, step);
    } else this.goalDist = Math.min(this.maxDist, Math.max(1e-7, this.goalDist * f));
  }

  private pan(dx: number, dy: number, h: number) {
    const scale = this.free ? Math.max(this.nearest, 1e-6) : this.dist;
    const k = ((scale * 2 * Math.tan((this.camera.fov * Math.PI) / 360)) / h) * this.speed;
    this._r.set(1, 0, 0).applyQuaternion(this.camera.quaternion);
    this._u.set(0, 1, 0).applyQuaternion(this.camera.quaternion);
    const v = this._v.copy(this._r).multiplyScalar(-dx * k).addScaledVector(this._u, dy * k);
    if (this.free) this.fpos.add(v);
    else if (this.follow >= 0) this.offset.add(v);
    else this.goalTarget.add(v);
  }

  private forwardDir(out: THREE.Vector3) {
    return out.set(0, 0, -1).applyQuaternion(this.camera.quaternion);
  }

  // ------------------------------------------------------------- commands
  setFree(on: boolean) {
    if (on === this.free) return;
    if (on) {
      this.fpos.copy(this.camera.position);
      this.pitch = -this.pitch;
      this.goalYaw = this.yaw;
      this.goalPitch = this.pitch;
      this.follow = -1;
    } else {
      const d = Math.max(this.nearest * 3, 1e-3);
      this.forwardDir(this._v);
      this.goalTarget.copy(this.fpos).addScaledVector(this._v, d);
      this.target.copy(this.goalTarget);
      this.dist = this.goalDist = d;
      this.pitch = -this.pitch;
      this.goalPitch = this.pitch;
      this.goalYaw = this.yaw;
      this.offset.set(0, 0, 0);
    }
    this.free = on;
  }

  focus(id: number, dist: number) {
    if (this.free) this.setFree(false);
    this.follow = id;
    this.offset.set(0, 0, 0);
    this.goalDist = Math.min(this.maxDist, Math.max(dist, this.minDistFor(id)));
    this.transition = 1.6;
  }

  setup(c: CamSetup) {
    if (this.free) this.setFree(false);
    this.follow = -1;
    this.offset.set(0, 0, 0);
    this.goalTarget.set(...c.target);
    this.goalDist = c.dist;
    this.goalYaw = c.yaw;
    this.goalPitch = c.pitch;
    this.transition = 1.6;
  }

  snap(c: CamSetup) {
    this.setup(c);
    this.target.copy(this.goalTarget);
    this.dist = this.goalDist;
    this.yaw = this.goalYaw;
    this.pitch = this.goalPitch;
    this.transition = 0;
  }

  // ------------------------------------------------------------- per-frame
  update(dt: number) {
    dt = Math.min(dt, 0.1);
    const kRot = 1 - Math.exp(-14 * dt);
    this.yaw += (this.goalYaw - this.yaw) * kRot;
    this.pitch += (this.goalPitch - this.pitch) * kRot;
    this.transition = Math.max(0, this.transition - dt);

    if (this.free) {
      const sp = Math.max(this.nearest, 1e-6) * 0.9 * this.speed * dt;
      const k = this.keys;
      const mv = this._v.set(0, 0, 0);
      if (k.has('w') || k.has('arrowup')) mv.z -= 1;
      if (k.has('s') || k.has('arrowdown')) mv.z += 1;
      if (k.has('a') || k.has('arrowleft')) mv.x -= 1;
      if (k.has('d') || k.has('arrowright')) mv.x += 1;
      if (k.has('e')) mv.y += 1;
      if (k.has('q')) mv.y -= 1;
      if (mv.lengthSq() > 0) {
        mv.normalize().multiplyScalar(sp * (k.has('shift') ? 4 : 1)).applyQuaternion(this.camera.quaternion);
        this.fpos.add(mv);
      }
      this.constrain(this.fpos);
      this._e.set(this.pitch, this.yaw, 0, 'YXZ');
      this.camera.quaternion.setFromEuler(this._e);
      this.camera.position.copy(this.fpos);
    } else {
      const kd = 1 - Math.exp(-12 * dt);
      this.dist = Math.exp(Math.log(this.dist) + (Math.log(this.goalDist) - Math.log(this.dist)) * kd);
      if (this.follow >= 0) {
        const bp = this.getBodyPos(this.follow);
        if (bp) this.goalTarget.copy(bp).add(this.offset);
        else this.follow = -1;
      }
      const kt = this.follow >= 0 && this.transition <= 0 ? 1 : 1 - Math.exp(-(this.transition > 0 ? 4.5 : 14) * dt);
      this.target.lerp(this.goalTarget, kt);
      if (this.follow >= 0) {
        const m = this.minDistFor(this.follow);
        if (this.goalDist < m) this.goalDist = m;
        if (this.dist < m) this.dist = m;
      }
      const cp = Math.cos(this.pitch);
      this._e.set(-this.pitch, this.yaw, 0, 'YXZ');
      this.camera.quaternion.setFromEuler(this._e);
      this.camera.position.set(this.target.x + this.dist * cp * Math.sin(this.yaw), this.target.y + this.dist * Math.sin(this.pitch), this.target.z + this.dist * cp * Math.cos(this.yaw));
      this.constrain(this.camera.position);
    }
    this.camera.updateMatrixWorld();
  }

  get distance() {
    return this.free ? Math.max(this.nearest, 1e-6) : this.dist;
  }
  get focusPoint() {
    return this.free ? this.camera.position : this.target;
  }
}
