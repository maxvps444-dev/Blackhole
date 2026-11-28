// Simulation orchestrator: owns physics, camera, renderer, selection, editing, events, adaptive governor, benchmark.
import * as THREE from 'three';
import { Engine, QUALITY, detectTier, type RenderInput } from './renderer';
import { PhysicsWorld } from './nbody';
import { CameraController } from './camera';
import { SCENARIOS, benchmarkScene, starColor, type BodySpec, type ScenarioResult, type V3 } from './scenarios';
import type { BodyMeta, PathData, QualityName, Settings, Stats } from './types';
import PredictWorker from './predictWorker?worker&inline';
import {
  G, KIND_CODE, CODE_KIND, MEARTH, MSUN_KG, REARTH_KM, RSUN_KM, LSUN_W, AU_KM, KMS_PER_AUYR,
  visRadius, invVisRadius, schwarzschildKm, starLuminosity, starTempK, starRadiusKmFromMass, hawkingK, eddingtonW,
  type Kind,
} from './units';

export interface Info {
  id: number;
  name: string;
  kind: Kind;
  subtype: number;
  mass: number;
  radiusKm: number;
  pos: V3;
  vel: V3;
  speed: number;
  accel: number;
  rotSpeed: number;
  primary?: { name: string; dist: number; a: number; e: number; period: number; bound: boolean };
  nearby: { name: string; kind: Kind; dist: number }[];
  influence: number;
  lum?: number;
  lumW?: number;
  tempK?: number;
  spectral?: string;
  g?: number;
  vEsc?: number;
  density?: number;
  rs?: number;
  photonR?: number;
  iscoR?: number;
  diskOutAu?: number;
  edd?: number;
  hawking?: number;
  areaKm2?: number;
  exaggeration?: number;
  visRadiusAu?: number;
  pulse?: number;
  tidal?: number;
}

export interface Toast {
  id: number;
  text: string;
  tone: 'info' | 'warn' | 'event';
}

export interface BenchResult {
  avgFps: number;
  minFps: number;
  p1Fps: number;
  frameMs: number;
  physMs: number;
  renderMs: number;
  bodies: number;
  scale: number;
  quality: QualityName;
  gpu: string;
  grade: string;
}

const DEFAULT_SETTINGS: Settings = {
  playing: true,
  speed: 1,
  gravity: 1,
  showPaths: true,
  showInfluence: false,
  showVectors: false,
  showLabels: true,
  effects: true,
  viewMode: 'normal',
  quality: 'balanced',
  autoAdapt: true,
  fpsCap: 0,
  cameraSpeed: 1,
  freeCamera: false,
  gwOn: false,
  gwExp: 13,
};

const DEFAULT_SCENARIO = 'planet-bh';
const KIND_LABEL_COL: Record<Kind, string> = {
  star: '#ffe2a8',
  planet: '#a9d4ff',
  asteroid: '#b8bcc4',
  comet: '#aef0ff',
  blackhole: '#ffb27a',
};

function spectralClass(t: number): string {
  return t >= 30000 ? 'O' : t >= 10000 ? 'B' : t >= 7500 ? 'A' : t >= 6000 ? 'F' : t >= 5200 ? 'G' : t >= 3700 ? 'K' : 'M';
}

export class Sim {
  canvas: HTMLCanvasElement;
  overlay: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  engine: Engine;
  world: PhysicsWorld;
  metas = new Map<number, BodyMeta>();
  cam: CameraController;
  settings: Settings = { ...DEFAULT_SETTINGS };
  scenarioId = DEFAULT_SCENARIO;
  scen!: ScenarioResult;
  dt = 0.001;
  rate = 0.1;
  nextId = 1;
  simTime = 0;
  acc = 0;
  alpha = 1;
  selectedId = -1;
  editRequest = 0;
  editPending = false;
  rev = 0;
  toasts: Toast[] = [];
  stats: Stats;
  bench = { running: false, progress: 0, result: null as BenchResult | null };

  private listeners = new Set<() => void>();
  private raf = 0;
  private last = 0;
  private time0 = performance.now();
  private disposed = false;
  private ring = new Float32Array(120);
  private ringN = 0;
  private ringI = 0;
  private physEma = 0;
  private renderEma = 0;
  private lastGov = 0;
  private adaptLevel = 0;
  private extent = 4;
  private center: V3 = [0, 0, 0];
  private extentTick = 0;
  private worker: Worker | null = null;
  private workerBusy = false;
  private pathsDirty = true;
  private lastPathReq = 0;
  private pathVer = 0;
  private toastId = 1;
  private throttled = false;
  private frameNo = 0;
  private tmpV = new THREE.Vector3();
  private projOut = { x: 0, y: 0 };
  private benchState: null | { t: number; samples: number[]; phys: number[]; rend: number[]; saved: { id: string; settings: Settings } } = null;
  private cssW = 1;
  private cssH = 1;

  constructor(canvas: HTMLCanvasElement, overlay: HTMLCanvasElement) {
    this.canvas = canvas;
    this.overlay = overlay;
    this.ctx = overlay.getContext('2d')!;
    this.engine = new Engine(canvas);
    const tier = detectTier(this.engine.gpu);
    this.settings.quality = tier;
    this.engine.setQuality(tier, true);
    this.world = new PhysicsWorld(2048);
    this.cam = new CameraController(this.engine.camera, canvas);
    this.stats = this.blankStats();
    this.wireCamera();
    try {
      const wk: Worker = new PredictWorker();
      wk.onmessage = (e: MessageEvent) => this.onPaths(e.data);
      wk.onerror = () => {
        this.worker = null;
      };
      this.worker = wk;
    } catch {
      this.worker = null;
    }
    this.applyPhysicsSettings();
    this.loadScenario(DEFAULT_SCENARIO);
    this.last = performance.now();
    document.addEventListener('visibilitychange', this.onVis);
    this.raf = requestAnimationFrame(this.frame);
  }

  private onVis = () => {
    this.last = performance.now();
  };

  private blankStats(): Stats {
    return {
      fps: 0, avgFps: 0, frameMs: 0, physMs: 0, renderMs: 0, bodies: 0, rendered: 0, particles: 0, drawCalls: 0, triangles: 0, geometries: 0, textures: 0,
      heapMB: null, scale: 1, substeps: 1, treeMode: false, sources: 0, throttled: false, backend: 'WebGL2', gpu: this.engine?.gpu ?? '', width: 0, height: 0, simTime: 0,
    };
  }

  // ------------------------------------------------------------------ subscription
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };
  getRev = () => this.rev;
  emit() {
    this.rev++;
    this.listeners.forEach((f) => f());
  }
  toast(text: string, tone: Toast['tone'] = 'info') {
    const t = { id: this.toastId++, text, tone };
    this.toasts = [...this.toasts.slice(-3), t];
    this.emit();
    setTimeout(() => {
      this.toasts = this.toasts.filter((x) => x.id !== t.id);
      this.emit();
    }, 4200);
  }

  // ------------------------------------------------------------------ camera wiring
  private bodyPos(id: number): THREE.Vector3 | null {
    const w = this.world;
    const i = w.indexOf(id);
    if (i < 0) return null;
    const a = this.alpha;
    return this.tmpV.set(w.px[i] + (w.x[i] - w.px[i]) * a, w.py[i] + (w.y[i] - w.py[i]) * a, w.pz[i] + (w.z[i] - w.pz[i]) * a);
  }

  private wireCamera() {
    const c = this.cam;
    c.getBodyPos = (id) => this.bodyPos(id);
    c.minDistFor = (id) => {
      const i = this.world.indexOf(id);
      if (i < 0) return 1e-5;
      return this.world.rad[i] * (this.world.type[i] === 4 ? 2.1 : 1.35);
    };
    c.constrain = (p) => {
      const w = this.world;
      for (let i = 0; i < w.n; i++) {
        const dx = p.x - w.x[i],
          dy = p.y - w.y[i],
          dz = p.z - w.z[i];
        const lim = w.rad[i] * (w.type[i] === 4 ? 1.9 : 1.12);
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 < lim * lim) {
          const d = Math.sqrt(d2) || 1e-12;
          const k = lim / d;
          p.set(w.x[i] + dx * k, w.y[i] + dy * k, w.z[i] + dz * k);
          if (d2 === 0) p.y += lim;
        }
      }
    };
    c.onTap = (x, y) => {
      const id = this.pick(x, y);
      this.select(id);
    };
    c.onDouble = (x, y) => {
      const id = this.pick(x, y);
      if (id >= 0) {
        this.select(id);
        this.editPending = true;
        this.editRequest++;
        this.emit();
      }
    };
  }

  // ------------------------------------------------------------------ scenarios & bodies
  private makeMeta(id: number, spec: BodySpec): BodyMeta {
    const kind = spec.kind;
    const mass = spec.mass;
    const radiusKm = kind === 'blackhole' ? schwarzschildKm(mass) : spec.radiusKm;
    const color: [number, number, number] =
      (spec.color as [number, number, number] | undefined) ??
      (kind === 'star' ? (starColor(mass, radiusKm) as [number, number, number]) : kind === 'asteroid' ? [0.42, 0.37, 0.32] : [1, 1, 1]);
    return {
      id,
      name: spec.name,
      kind,
      subtype: spec.subtype,
      color,
      seed: spec.seed ?? (id * 7.31) % 100,
      rotSpeed: spec.rotSpeed,
      rotAngle: ((id * 1.7) % 6.28),
      radiusKm,
      tilt: spec.tilt ?? ((id * 53) % 7 - 3) * 0.02,
      diskOut: 12 + ((id * 37) % 5),
      pulse: 0,
      original: JSON.parse(JSON.stringify({ ...spec, color })),
    };
  }

  addSpec(spec: BodySpec): number {
    if (this.world.n >= this.engine.q.bodyCap) {
      this.toast(`Body limit reached for ${this.engine.qName} mode (${this.engine.q.bodyCap}).`, 'warn');
      return -1;
    }
    const id = this.nextId++;
    const meta = this.makeMeta(id, spec);
    this.metas.set(id, meta);
    this.world.add(id, KIND_CODE[spec.kind], spec.mass, visRadius(spec.kind, meta.radiusKm, spec.mass), spec.pos[0], spec.pos[1], spec.pos[2], spec.vel[0], spec.vel[1], spec.vel[2]);
    this.pathsDirty = true;
    return id;
  }

  loadResult(res: ScenarioResult, id: string) {
    this.scenarioId = id;
    this.scen = res;
    this.world.clear();
    this.metas.clear();
    this.nextId = 1;
    this.simTime = 0;
    this.acc = 0;
    this.selectedId = -1;
    const cap = this.engine.q.bodyCap;
    let list = res.bodies;
    if (list.length > cap) {
      const keep = list.filter((b) => b.kind !== 'asteroid');
      const rocks = list.filter((b) => b.kind === 'asteroid').slice(0, Math.max(0, cap - keep.length));
      list = [...keep, ...rocks];
    }
    for (const b of list) this.addSpec(b);
    this.dt = res.dt;
    this.rate = res.rate;
    this.world.boundsR = res.boundsR;
    this.cam.maxDist = res.maxDist;
    this.settings.gwOn = !!res.gwDefault;
    this.settings.gwExp = res.gwExp ?? 13;
    this.applyPhysicsSettings();
    this.cam.snap(res.cam);
    this.extent = Math.max(res.cam.dist * 0.8, 2);
    this.extentTick = 0;
    this.updateExtent();
    this.engine.setPaths(null, () => [1, 1, 1]);
    this.pathsDirty = true;
    this.emit();
  }

  loadScenario(id: string) {
    const def = SCENARIOS.find((s) => s.id === id) ?? SCENARIOS[0];
    this.loadResult(def.build(this.engine.q.beltScale), def.id);
  }
  restart() {
    this.loadScenario(this.scenarioId);
    this.toast('Scenario restarted');
  }
  resetUniverse() {
    Object.assign(this.settings, { speed: 1, gravity: 1, viewMode: 'normal', showInfluence: false, showVectors: false, showPaths: true, showLabels: true, effects: true, freeCamera: false, cameraSpeed: 1, playing: true });
    this.cam.speed = 1;
    this.loadScenario(DEFAULT_SCENARIO);
    this.toast('Universe reset');
  }

  applyPhysicsSettings() {
    const w = this.world;
    const s = this.settings;
    w.gScale = s.gravity;
    w.gwBoost = s.gwOn ? Math.pow(10, s.gwExp) : 0;
    w.accValid = false;
    this.pathsDirty = true;
  }

  set(patch: Partial<Settings>) {
    const prevQ = this.settings.quality;
    Object.assign(this.settings, patch);
    const s = this.settings;
    if (patch.quality && patch.quality !== prevQ) {
      this.engine.setQuality(s.quality);
      this.adaptLevel = 0;
      this.engine.setAdaptLevel(0);
    }
    if ('gravity' in patch || 'gwOn' in patch || 'gwExp' in patch) this.applyPhysicsSettings();
    if ('showPaths' in patch && s.showPaths) this.pathsDirty = true;
    if ('cameraSpeed' in patch) this.cam.speed = s.cameraSpeed;
    if ('freeCamera' in patch) this.cam.setFree(s.freeCamera);
    this.emit();
  }

  removeBody(id: number) {
    const m = this.metas.get(id);
    this.world.removeById(id);
    this.metas.delete(id);
    if (this.selectedId === id) this.selectedId = -1;
    this.pathsDirty = true;
    if (m) this.toast(`${m.name} removed`);
    this.emit();
  }

  addBody(spec: BodySpec, select = true): number {
    const id = this.addSpec(spec);
    if (id >= 0) {
      if (select) this.select(id);
      this.toast(`${spec.name} added to the simulation`);
    }
    return id;
  }

  /** Circular-orbit velocity (AU/yr) around the strongest attractor at a position. */
  circularVelocityAt(pos: V3): V3 {
    const w = this.world;
    let best = -1,
      ba = 0;
    for (let i = 0; i < w.n; i++) {
      if (w.m[i] < w.tracerMass) continue;
      const dx = w.x[i] - pos[0],
        dy = w.y[i] - pos[1],
        dz = w.z[i] - pos[2];
      const d2 = dx * dx + dy * dy + dz * dz + 1e-12;
      const a = w.m[i] / d2;
      if (a > ba) {
        ba = a;
        best = i;
      }
    }
    if (best < 0) return [0, 0, 0];
    const rx = pos[0] - w.x[best],
      ry = pos[1] - w.y[best],
      rz = pos[2] - w.z[best];
    const r = Math.hypot(rx, ry, rz) || 1e-9;
    const v = Math.sqrt((G * w.gScale * w.m[best]) / r);
    // tangent = up × r̂ (falls back to x axis if r is vertical)
    let tx = -rz,
      ty = 0,
      tz = rx;
    const tl = Math.hypot(tx, ty, tz);
    if (tl < 1e-9) {
      tx = 1;
      ty = 0;
      tz = 0;
    } else {
      tx /= tl;
      tz /= tl;
    }
    return [w.vx[best] + tx * v, w.vy[best] + ty * v, w.vz[best] + tz * v];
  }

  suggestPosition(): V3 {
    const t = this.cam.focusPoint;
    const r = new THREE.Vector3(1, 0, 0).applyQuaternion(this.engine.camera.quaternion);
    const d = this.cam.distance * 0.25;
    return [t.x + r.x * d, t.y * 0, t.z + r.z * d];
  }

  updateBody(id: number, p: Partial<{ name: string; mass: number; radiusKm: number; pos: V3; vel: V3; rotSpeed: number; kind: Kind; subtype: number }>) {
    const w = this.world;
    const i = w.indexOf(id);
    const m = this.metas.get(id);
    if (i < 0 || !m) return;
    if (p.name !== undefined) m.name = p.name.slice(0, 40) || m.name;
    if (p.kind !== undefined && p.kind !== m.kind) {
      m.kind = p.kind;
      w.type[i] = KIND_CODE[p.kind];
      const mass = p.mass ?? w.m[i];
      m.radiusKm =
        p.kind === 'blackhole' ? schwarzschildKm(mass) : p.kind === 'star' ? starRadiusKmFromMass(mass) : p.kind === 'planet' ? Math.min(2e5, REARTH_KM * Math.cbrt(Math.max(mass, 1e-12) / MEARTH)) : p.kind === 'asteroid' ? 40 : 6;
      m.color = p.kind === 'star' ? (starColor(mass, m.radiusKm) as [number, number, number]) : p.kind === 'asteroid' ? [0.42, 0.37, 0.32] : [1, 1, 1];
    }
    if (p.subtype !== undefined) m.subtype = p.subtype;
    if (p.rotSpeed !== undefined) m.rotSpeed = p.rotSpeed;
    if (p.mass !== undefined && isFinite(p.mass) && p.mass > 0) w.m[i] = Math.min(p.mass, 1e9);
    if (p.radiusKm !== undefined && isFinite(p.radiusKm) && p.radiusKm > 0 && m.kind !== 'blackhole') m.radiusKm = Math.min(p.radiusKm, 5e7);
    if (m.kind === 'blackhole') m.radiusKm = schwarzschildKm(w.m[i]);
    if (m.kind === 'star') m.color = starColor(w.m[i], m.radiusKm) as [number, number, number];
    w.rad[i] = visRadius(m.kind, m.radiusKm, w.m[i]);
    if (p.pos) {
      w.x[i] = w.px[i] = p.pos[0];
      w.y[i] = w.py[i] = p.pos[1];
      w.z[i] = w.pz[i] = p.pos[2];
    }
    if (p.vel) {
      w.vx[i] = p.vel[0];
      w.vy[i] = p.vel[1];
      w.vz[i] = p.vel[2];
    }
    w.accValid = false;
    w.ordDirty = true;
    this.pathsDirty = true;
    this.emit();
  }

  resetBody(id: number) {
    const m = this.metas.get(id);
    if (!m) return;
    const o = m.original;
    m.color = (o.color as [number, number, number]) ?? m.color;
    this.updateBody(id, { name: o.name, kind: o.kind, mass: o.mass, radiusKm: o.radiusKm, pos: [...o.pos] as V3, vel: [...o.vel] as V3, rotSpeed: o.rotSpeed, subtype: o.subtype });
    // kind change recomputes radius defaults; restore exact original afterwards
    this.updateBody(id, { radiusKm: o.radiusKm });
    this.toast('Original values restored');
  }

  // ------------------------------------------------------------------ selection / picking
  select(id: number) {
    if (id === this.selectedId) return;
    this.selectedId = id;
    this.engine.recolorPaths(id);
    this.pathsDirty = true;
    this.emit();
  }

  pick(x: number, y: number): number {
    const w = this.world;
    const e = this.engine;
    const ip = e.ipos;
    const ppu = e.pixelsPerUnit;
    let best = -1,
      bs = 1e9;
    const o = this.projOut;
    for (let i = 0; i < w.n; i++) {
      const depth = e.project(ip[3 * i], ip[3 * i + 1], ip[3 * i + 2], o);
      if (depth < 0) continue;
      const bh = w.type[i] === 4;
      const rpx = (w.rad[i] * (bh ? 2.2 : 1) * ppu) / depth;
      const hit = Math.max(rpx, bh ? 30 : 22);
      const d = Math.hypot(o.x - x, o.y - y);
      if (d < hit) {
        const s = d / hit + depth * 1e-12;
        if (s < bs) {
          bs = s;
          best = w.id[i];
        }
      }
    }
    return best;
  }

  private distFor(id: number): number {
    const i = this.world.indexOf(id);
    if (i < 0) return 5;
    const r = this.world.rad[i];
    const t = this.world.type[i];
    return r * (t === 4 ? 24 : t === 0 ? 12 : t === 1 ? 14 : 18);
  }
  focusSelected() {
    if (this.selectedId < 0) return this.toast('Select an object first', 'warn');
    this.settings.freeCamera = false;
    this.cam.focus(this.selectedId, this.distFor(this.selectedId));
    this.emit();
  }
  focusBlackHole() {
    const w = this.world;
    let best = -1,
      bm = 0;
    for (let i = 0; i < w.n; i++) if (w.type[i] === 4 && w.m[i] > bm) ((bm = w.m[i]), (best = i));
    if (best < 0) return this.toast('There is no black hole in this scene', 'warn');
    this.settings.freeCamera = false;
    const id = w.id[best];
    this.cam.focus(id, this.distFor(id));
    this.select(id);
    this.emit();
  }
  resetCamera() {
    this.settings.freeCamera = false;
    this.cam.setup(this.scen.cam);
    this.emit();
  }

  // ------------------------------------------------------------------ info
  listBodies() {
    const w = this.world;
    const out: { id: number; name: string; kind: Kind; mass: number }[] = [];
    for (let i = 0; i < w.n; i++) {
      const m = this.metas.get(w.id[i]);
      if (m) out.push({ id: m.id, name: m.name, kind: m.kind, mass: w.m[i] });
    }
    out.sort((a, b) => b.mass - a.mass);
    return out;
  }

  getInfo(id: number): Info | null {
    const w = this.world;
    const i = w.indexOf(id);
    const meta = this.metas.get(id);
    if (i < 0 || !meta) return null;
    const gg = G * w.gScale;
    const m = w.m[i];
    const kind = meta.kind;
    const pos: V3 = [w.x[i], w.y[i], w.z[i]];
    const vel: V3 = [w.vx[i], w.vy[i], w.vz[i]];
    const speed = Math.hypot(...vel);
    // strongest attractor = "primary"; nearest neighbours
    let pj = -1,
      pa = 0;
    const near: { j: number; d: number }[] = [];
    for (let j = 0; j < w.n; j++) {
      if (j === i) continue;
      const dx = w.x[j] - pos[0],
        dy = w.y[j] - pos[1],
        dz = w.z[j] - pos[2];
      const d2 = dx * dx + dy * dy + dz * dz + 1e-18;
      if (w.m[j] >= w.tracerMass) {
        const a = w.m[j] / d2;
        if (a > pa) {
          pa = a;
          pj = j;
        }
      }
      if (near.length < 5 || d2 < near[near.length - 1].d * near[near.length - 1].d) {
        near.push({ j, d: Math.sqrt(d2) });
        near.sort((a, b) => a.d - b.d);
        if (near.length > 5) near.pop();
      }
    }
    const info: Info = {
      id, name: meta.name, kind, subtype: meta.subtype, mass: m, radiusKm: meta.radiusKm, pos, vel, speed,
      accel: Math.hypot(w.ax[i], w.ay[i], w.az[i]),
      rotSpeed: meta.rotSpeed,
      nearby: near.map((n) => ({ name: this.metas.get(w.id[n.j])?.name ?? '?', kind: this.metas.get(w.id[n.j])?.kind ?? 'asteroid', dist: n.d })),
      influence: Math.sqrt((gg * m) / 0.395),
    };
    if (pj >= 0) {
      const rx = pos[0] - w.x[pj],
        ry = pos[1] - w.y[pj],
        rz = pos[2] - w.z[pj];
      const vx = vel[0] - w.vx[pj],
        vy = vel[1] - w.vy[pj],
        vz = vel[2] - w.vz[pj];
      const r = Math.hypot(rx, ry, rz);
      const v2 = vx * vx + vy * vy + vz * vz;
      const mu = gg * (w.m[pj] + m);
      const eps = v2 / 2 - mu / r;
      const hx = ry * vz - rz * vy,
        hy = rz * vx - rx * vz,
        hz = rx * vy - ry * vx;
      const h2 = hx * hx + hy * hy + hz * hz;
      const e = Math.sqrt(Math.max(0, 1 + (2 * eps * h2) / (mu * mu)));
      const bound = eps < 0;
      const a = bound ? -mu / (2 * eps) : Infinity;
      info.primary = { name: this.metas.get(w.id[pj])?.name ?? '?', dist: r, a, e, period: bound ? 2 * Math.PI * Math.sqrt((a * a * a) / mu) : Infinity, bound };
    }
    const mkg = m * MSUN_KG;
    const rkm = meta.radiusKm;
    if (kind === 'star') {
      const L = starLuminosity(m);
      const T = starTempK(m, rkm);
      info.lum = L;
      info.lumW = L * LSUN_W;
      info.tempK = T;
      info.spectral = spectralClass(T);
    } else if (kind === 'blackhole') {
      const rs = schwarzschildKm(m);
      info.rs = rs;
      info.photonR = 1.5 * rs;
      info.iscoR = 3 * rs;
      info.diskOutAu = meta.diskOut * w.rad[i];
      info.edd = eddingtonW(m);
      info.hawking = hawkingK(m);
      info.areaKm2 = 4 * Math.PI * rs * rs;
      info.exaggeration = w.rad[i] / (rs / AU_KM);
      info.visRadiusAu = w.rad[i];
      info.pulse = meta.pulse;
    } else {
      const GM = 6.6743e-11 * mkg;
      const R = rkm * 1000;
      info.g = GM / (R * R);
      info.vEsc = Math.sqrt((2 * GM) / R) / 1000;
      info.density = mkg / ((4 / 3) * Math.PI * R * R * R);
    }
    return info;
  }

  // ------------------------------------------------------------------ events
  private handleEvents() {
    const w = this.world;
    const ev = w.events;
    if (!ev.length) return;
    for (const e of ev) {
      const vm = this.metas.get(e.victim);
      const sm = e.survivor >= 0 ? this.metas.get(e.survivor) : undefined;
      if (e.kind === 'escape') {
        if (vm) this.toast(`${vm.name} escaped the simulation volume`, 'warn');
        this.metas.delete(e.victim);
        if (this.selectedId === e.victim) this.selectedId = -1;
        continue;
      }
      if (sm) {
        const si = w.indexOf(e.survivor);
        if (si >= 0) {
          sm.radiusKm = sm.kind === 'blackhole' ? schwarzschildKm(w.m[si]) : invVisRadius(sm.kind, w.rad[si], w.m[si]);
          if (sm.kind === 'star') sm.color = starColor(w.m[si], sm.radiusKm) as [number, number, number];
        }
        if (e.kind === 'absorb' && sm.kind === 'blackhole') {
          sm.pulse = Math.min(2, sm.pulse + 0.5 + (vm?.kind === 'star' ? 1 : 0));
        }
        const col: [number, number, number] = e.kind === 'bhmerge' ? [0.7, 0.85, 1] : e.kind === 'absorb' ? [1, 0.6, 0.25] : [1, 0.85, 0.6];
        const size = e.kind === 'bhmerge' ? e.size * 14 : e.kind === 'absorb' ? e.size * 2.6 : Math.max(e.size * 9, 0.02);
        this.engine.addFlash(e.x, e.y, e.z, size, col);
        if (e.kind === 'absorb') this.toast(`${vm?.name ?? 'Object'} crossed the event horizon of ${sm.name}`, 'event');
        else if (e.kind === 'bhmerge') this.toast(`${vm?.name} and ${sm.name} merged – a few % of the rest mass is radiated as gravitational waves (≈0.19·η)`, 'event');
        else this.toast(`Collision: ${vm?.name} merged into ${sm.name}`, 'event');
      }
      this.metas.delete(e.victim);
      if (this.selectedId === e.victim) this.selectedId = e.survivor;
    }
    ev.length = 0;
    this.pathsDirty = true;
    this.emit();
  }

  // ------------------------------------------------------------------ paths (worker)
  private requestPaths(now: number) {
    if (!this.worker || this.workerBusy || !this.settings.showPaths) return;
    if (!this.pathsDirty && !(this.settings.playing && now - this.lastPathReq > 900)) return;
    const w = this.world;
    const tracked: number[] = [];
    const rank: { id: number; m: number }[] = [];
    for (let i = 0; i < w.n; i++) {
      if (w.type[i] === 2 && w.id[i] !== this.selectedId) continue;
      rank.push({ id: w.id[i], m: w.id[i] === this.selectedId ? 1e12 : w.m[i] });
    }
    rank.sort((a, b) => b.m - a.m);
    for (let k = 0; k < Math.min(47, rank.length); k++) tracked.push(rank[k].id);
    if (!tracked.length) return;
    const trackedSet = new Set(tracked);
    const idxs: number[] = [];
    for (let i = 0; i < w.n; i++) if (w.m[i] >= w.tracerMass || trackedSet.has(w.id[i])) idxs.push(i);
    const state = new Float64Array(idxs.length * 10);
    idxs.forEach((i, k) => {
      const o = k * 10;
      state[o] = w.id[i]; state[o + 1] = w.type[i]; state[o + 2] = w.m[i]; state[o + 3] = w.rad[i];
      state[o + 4] = w.x[i]; state[o + 5] = w.y[i]; state[o + 6] = w.z[i];
      state[o + 7] = w.vx[i]; state[o + 8] = w.vy[i]; state[o + 9] = w.vz[i];
    });
    this.workerBusy = true;
    this.pathsDirty = false;
    this.lastPathReq = now;
    this.worker.postMessage({ type: 'predict', ver: ++this.pathVer, n: idxs.length, state, gScale: w.gScale, gwBoost: w.gwBoost, tracerMass: w.tracerMass, tracked: Int32Array.from(tracked), pts: Engine.pathPoints }, [state.buffer]);
  }

  private onPaths(d: PathData & { ver: number }) {
    this.workerBusy = false;
    if (d.ver !== this.pathVer) return;
    this.engine.setPaths(d, (id) => this.pathColor(id), this.selectedId);
  }

  private pathColor(id: number): [number, number, number] {
    const m = this.metas.get(id);
    if (!m) return [1, 1, 1];
    if (m.kind === 'star') return [1, 0.85, 0.5];
    if (m.kind === 'blackhole') return [1, 0.55, 0.3];
    if (m.kind === 'comet') return [0.6, 0.95, 1];
    if (m.kind === 'asteroid') return [0.8, 0.8, 0.8];
    return [0.4, 0.75, 1];
  }

  // ------------------------------------------------------------------ extent for grid / dust
  private updateExtent() {
    const w = this.world;
    let cx = 0,
      cy = 0,
      cz = 0,
      mt = 0;
    for (let i = 0; i < w.n; i++) {
      if (w.m[i] >= w.tracerMass) {
        cx += w.m[i] * w.x[i];
        cy += w.m[i] * w.y[i];
        cz += w.m[i] * w.z[i];
        mt += w.m[i];
      }
    }
    if (mt > 0) this.center = [cx / mt, cy / mt, cz / mt];
    const ds: number[] = [];
    let maxRad = 0;
    for (let i = 0; i < w.n; i++) {
      if (w.type[i] === 2) continue;
      ds.push(Math.hypot(w.x[i] - this.center[0], w.y[i] - this.center[1], w.z[i] - this.center[2]));
      if (w.rad[i] > maxRad) maxRad = w.rad[i];
    }
    ds.sort((a, b) => a - b);
    const p = ds.length ? ds[Math.min(ds.length - 1, Math.floor(ds.length * 0.9))] : 2;
    const target = Math.max(p * 1.35, maxRad * 14, 1e-3);
    this.extent += (target - this.extent) * (this.extentTick === 0 ? 1 : 0.2);
    this.extentTick++;
    this.engine.setGridHalf(this.extent * 1.25);
  }

  // ------------------------------------------------------------------ benchmark
  startBenchmark() {
    if (this.bench.running) return;
    const saved = { id: this.scenarioId, settings: { ...this.settings } };
    this.loadResult(benchmarkScene(), 'benchmark');
    Object.assign(this.settings, { playing: true, speed: 1, autoAdapt: false, showLabels: false, viewMode: 'normal', freeCamera: false, effects: true });
    this.engine.setScale(this.engine.q.scale);
    this.engine.setAdaptLevel(0);
    this.adaptLevel = 0;
    this.benchState = { t: 0, samples: [], phys: [], rend: [], saved };
    this.bench = { running: true, progress: 0, result: null };
    this.emit();
  }
  cancelBenchmark() {
    if (!this.benchState) return;
    this.finishBench(false);
  }
  private finishBench(complete: boolean) {
    const b = this.benchState!;
    this.benchState = null;
    let result: BenchResult | null = null;
    if (complete && b.samples.length > 10) {
      const s = b.samples.slice(5).sort((x, y) => x - y);
      const avg = s.reduce((a, c) => a + c, 0) / s.length;
      const worst = s[Math.floor(s.length * 0.99)] ?? s[s.length - 1];
      const fps = 1000 / avg;
      result = {
        avgFps: fps,
        minFps: 1000 / s[s.length - 1],
        p1Fps: 1000 / worst,
        frameMs: avg,
        physMs: b.phys.reduce((a, c) => a + c, 0) / Math.max(1, b.phys.length),
        renderMs: b.rend.reduce((a, c) => a + c, 0) / Math.max(1, b.rend.length),
        bodies: this.world.n,
        scale: this.engine.scale,
        quality: this.settings.quality,
        gpu: this.engine.gpu,
        grade: fps >= 55 ? 'Excellent – holds ~60 FPS' : fps >= 40 ? 'Good – smooth' : fps >= 27 ? 'Playable – ~30 FPS class' : 'Heavy – use a lower graphics mode',
      };
    }
    const prevSettings = b.saved.settings;
    this.loadScenario(b.saved.id === 'benchmark' ? DEFAULT_SCENARIO : b.saved.id);
    Object.assign(this.settings, prevSettings);
    this.cam.speed = this.settings.cameraSpeed;
    this.applyPhysicsSettings();
    this.bench = { running: false, progress: 1, result };
    this.emit();
  }

  // ------------------------------------------------------------------ main loop
  resize(w: number, h: number) {
    this.cssW = w;
    this.cssH = h;
    this.engine.resize(w, h);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.overlay.width = Math.floor(w * dpr);
    this.overlay.height = Math.floor(h * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  private frame = (now: number) => {
    this.raf = requestAnimationFrame(this.frame);
    if (this.disposed) return;
    const s = this.settings;
    const capMs = s.fpsCap ? 1000 / s.fpsCap : 0;
    if (capMs && now - this.last < capMs - 2.5) return;
    const rawDt = now - this.last;
    this.last = now;
    const dtReal = Math.min(rawDt / 1000, 0.1);
    const q = this.engine.q;
    const w = this.world;

    // ---------------- physics (fixed step, time-budgeted)
    const tp0 = performance.now();
    let steps = 0;
    this.throttled = false;
    if (s.playing && w.n > 0) {
      this.acc += dtReal * this.rate * s.speed;
      while (this.acc >= this.dt) {
        w.step(this.dt);
        this.acc -= this.dt;
        steps++;
        this.simTime += this.dt;
        if (steps >= q.maxSteps || (steps > 1 && performance.now() - tp0 > q.physBudget)) {
          if (this.acc >= this.dt) {
            this.throttled = true;
            this.acc = this.acc % this.dt;
          }
          break;
        }
      }
      this.alpha = Math.min(1, this.acc / this.dt);
    } else this.alpha = 1;
    const physMs = performance.now() - tp0;
    if (w.events.length) this.handleEvents();
    // spin + decay accretion pulses (simulated time)
    const simDt = steps * this.dt;
    for (const m of this.metas.values()) {
      if (m.rotSpeed !== 0 && simDt > 0) m.rotAngle = (m.rotAngle + m.rotSpeed * simDt * Math.PI * 2) % (Math.PI * 2 * 1000);
      if (m.pulse > 0) m.pulse *= Math.exp(-dtReal / 3);
    }

    // ---------------- benchmark script
    if (this.benchState) {
      const b = this.benchState;
      b.t += Math.min(rawDt / 1000, 1);
      this.bench.progress = Math.min(1, b.t / 16);
      this.cam.goalYaw = 0.3 + b.t * 0.35;
      this.cam.goalPitch = 0.22 + 0.15 * Math.sin(b.t * 0.6);
      this.cam.goalDist = 3.2 - 0.9 * (0.5 - 0.5 * Math.cos(b.t * 0.5));
      if (b.t > 1.5) {
        b.samples.push(rawDt);
        b.phys.push(this.physEma);
        b.rend.push(this.renderEma);
      }
      if (b.t > 16) this.finishBench(true);
    }

    // ---------------- extent
    if (this.frameNo++ % 10 === 0 || this.extentTick < 2) this.updateExtent();
    // ---------------- camera
    const camPos = this.engine.camera.position;
    let nearest = 1e30;
    for (let i = 0; i < w.n; i++) {
      const d = Math.hypot(camPos.x - w.x[i], camPos.y - w.y[i], camPos.z - w.z[i]) - w.rad[i];
      if (d < nearest) nearest = d;
    }
    this.cam.nearest = Math.max(nearest, 1e-7);
    this.cam.update(dtReal);
    const camDist = this.cam.distance;
    const far = Math.max(1e4, this.extent * 60, camDist * 80);
    let near = Math.max(this.cam.nearest * 0.2, 1e-7);
    near = Math.min(near, camDist * 0.05);
    near = Math.max(near, far * 1e-8);

    // ---------------- paths
    this.requestPaths(now);

    // ---------------- render
    const inp: RenderInput = {
      world: w,
      metas: this.metas,
      alpha: this.alpha,
      time: (now - this.time0) / 1000,
      mode: s.viewMode,
      showPaths: s.showPaths,
      showInfluence: s.showInfluence,
      showVectors: s.showVectors,
      effects: s.effects,
      selectedId: this.selectedId,
      gScale: w.gScale,
      extent: this.extent,
      center: this.center,
      camTarget: this.cam.focusPoint,
      camDist,
    };
    const renderMs = this.engine.render(inp, near, far);
    this.drawOverlay();

    // ---------------- stats & governor
    this.physEma += (physMs - this.physEma) * 0.1;
    this.renderEma += (renderMs - this.renderEma) * 0.1;
    if (rawDt < 400) {
      this.ring[this.ringI] = rawDt;
      this.ringI = (this.ringI + 1) % this.ring.length;
      this.ringN = Math.min(this.ring.length, this.ringN + 1);
    }
    this.governor(now);
    this.updateStats();
  };

  private updateStats() {
    const st = this.stats;
    const n = this.ringN;
    if (n < 2) return;
    let a20 = 0,
      aAll = 0;
    for (let k = 0; k < n; k++) {
      const v = this.ring[(this.ringI - 1 - k + this.ring.length * 2) % this.ring.length];
      aAll += v;
      if (k < 20) a20 += v;
    }
    const n20 = Math.min(20, n);
    const e = this.engine;
    st.frameMs = a20 / n20;
    st.fps = 1000 / (a20 / n20);
    st.avgFps = 1000 / (aAll / n);
    st.physMs = this.physEma;
    st.renderMs = this.renderEma;
    st.bodies = this.world.n;
    st.rendered = e.stats.rendered;
    st.particles = e.stats.particles;
    st.drawCalls = e.info.render.calls;
    st.triangles = e.info.render.triangles;
    st.geometries = e.info.memory.geometries;
    st.textures = e.info.memory.textures;
    const pm = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
    st.heapMB = pm ? pm.usedJSHeapSize / 1048576 : null;
    st.scale = e.scale;
    st.substeps = this.world.lastSub;
    st.treeMode = this.world.treeMode;
    st.sources = this.world.nSrc;
    st.throttled = this.throttled;
    st.gpu = e.gpu;
    st.width = e.w;
    st.height = e.h;
    st.simTime = this.simTime;
  }

  private governor(now: number) {
    if (!this.settings.autoAdapt || this.benchState || this.ringN < 40) return;
    if (now - this.lastGov < 1600) return;
    this.lastGov = now;
    let a = 0;
    for (let k = 0; k < 40; k++) a += this.ring[(this.ringI - 1 - k + this.ring.length * 2) % this.ring.length];
    a /= 40;
    const target = 1000 / (this.settings.fpsCap || 60);
    const e = this.engine;
    if (a > target * 1.35) {
      if (e.scale > 0.52) e.setScale(Math.max(0.5, e.scale * 0.88));
      else if (this.adaptLevel < 3) {
        this.adaptLevel++;
        e.setAdaptLevel(this.adaptLevel);
      }
    } else if (a < target * 1.1) {
      if (this.adaptLevel > 0) {
        this.adaptLevel--;
        e.setAdaptLevel(this.adaptLevel);
      } else if (e.scale < e.q.scale - 0.01) e.setScale(Math.min(e.q.scale, e.scale * 1.06));
    }
  }

  // ------------------------------------------------------------------ overlay (labels, selection)
  private drawOverlay() {
    const ctx = this.ctx;
    const W = this.cssW,
      H = this.cssH;
    ctx.clearRect(0, 0, W, H);
    const s = this.settings;
    if (!s.showLabels && this.selectedId < 0) return;
    const w = this.world;
    const e = this.engine;
    const ip = e.ipos;
    const ppu = e.pixelsPerUnit;
    const o = this.projOut;
    ctx.font = '500 11px Inter, ui-sans-serif, system-ui, sans-serif';
    ctx.textBaseline = 'middle';
    let drawn = 0;
    for (let i = 0; i < w.n; i++) {
      const id = w.id[i];
      const sel = id === this.selectedId;
      const kind = CODE_KIND[w.type[i]];
      if (!sel && (!s.showLabels || kind === 'asteroid' || drawn > 60)) continue;
      const depth = e.project(ip[3 * i], ip[3 * i + 1], ip[3 * i + 2], o);
      if (depth < 0 || o.x < -50 || o.y < -50 || o.x > W + 50 || o.y > H + 50) continue;
      const meta = this.metas.get(id);
      if (!meta) continue;
      const rpx = Math.max((w.rad[i] * ppu) / depth, 2);
      if (s.viewMode === 'fabric' && !sel) {
        // markers sit on the sheet; labels are still useful
      }
      if (s.showLabels) {
        ctx.fillStyle = KIND_LABEL_COL[kind];
        ctx.globalAlpha = sel ? 1 : 0.8;
        ctx.fillText(meta.name, o.x + Math.min(rpx, 60) + 8, o.y - 2);
        drawn++;
      }
      if (sel) {
        const R = Math.max(Math.min(rpx * (kind === 'blackhole' ? 2.2 : 1), H) + 9, 17);
        ctx.globalAlpha = 1;
        ctx.strokeStyle = '#7cc4ff';
        ctx.lineWidth = 1.5;
        const L = R * 0.45;
        ctx.beginPath();
        for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
          const cx = o.x + sx * R,
            cy = o.y + sy * R;
          ctx.moveTo(cx - sx * L, cy);
          ctx.lineTo(cx, cy);
          ctx.lineTo(cx, cy - sy * L);
        }
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
  }

  // ------------------------------------------------------------------ misc
  get speedLimited() {
    return this.throttled;
  }
  get scenarioName() {
    return SCENARIOS.find((s) => s.id === this.scenarioId)?.name ?? (this.scenarioId === 'benchmark' ? 'Benchmark scene' : '');
  }

  dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    document.removeEventListener('visibilitychange', this.onVis);
    this.worker?.terminate();
    this.cam.dispose();
    this.engine.dispose();
  }
}

export { QUALITY, KMS_PER_AUYR, RSUN_KM };
