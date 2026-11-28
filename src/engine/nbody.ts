// Newtonian N-body engine.
//  * Structure-of-arrays Float64 storage, reused buffers (no per-step allocation).
//  * Kick-drift-kick leapfrog (velocity-Verlet) with a fixed outer step and
//    automatic sub-stepping from the local dynamical time during close encounters.
//  * Direct pair summation for small source counts, Barnes–Hut octree for large ones.
//  * Bodies lighter than `tracerMass` are integrated as test particles: they feel
//    every source but do not act as sources themselves (a standard, honest optimisation).
//  * Sweep-and-prune overlap detection, black hole capture at the (visual) horizon.
//  * Optional 2.5PN quadrupole radiation reaction between black holes (boosted for visualisation).
import { G, C_AUYR, bhVisRadius } from './units';

export interface PhysEvent {
  kind: 'merge' | 'absorb' | 'bhmerge' | 'escape';
  survivor: number;
  victim: number;
  x: number;
  y: number;
  z: number;
  mass: number;
  size: number;
}

const BH = 4;
const MAXD = 48;

export class PhysicsWorld {
  cap: number;
  n = 0;
  x: Float64Array;
  y: Float64Array;
  z: Float64Array;
  vx: Float64Array;
  vy: Float64Array;
  vz: Float64Array;
  ax: Float64Array;
  ay: Float64Array;
  az: Float64Array;
  px: Float64Array;
  py: Float64Array;
  pz: Float64Array;
  m: Float64Array;
  rad: Float64Array;
  om2: Float64Array;
  type: Uint8Array;
  id: Int32Array;
  dead: Uint8Array;
  isSrc: Uint8Array;
  src: Int32Array;
  ord: Int32Array;
  ordN = -1;
  ordDirty = true;
  idx = new Map<number, number>();

  gScale = 1;
  eta = 0.03;
  maxSub = 24;
  theta = 0.6;
  directLimit = 64;
  tracerMass = 1e-9;
  gwBoost = 0;
  boundsR = 5e3;
  collisionsOn = true;
  accValid = false;
  time = 0;
  events: PhysEvent[] = [];

  // diagnostics
  nSrc = 0;
  treeMode = false;
  lastSub = 1;
  lastNodes = 0;

  // octree buffers
  private nodeCap = 0;
  private nodeCount = 0;
  private nX!: Float64Array;
  private nY!: Float64Array;
  private nZ!: Float64Array;
  private nH!: Float64Array;
  private nMx!: Float64Array;
  private nMy!: Float64Array;
  private nMz!: Float64Array;
  private nM!: Float64Array;
  private nCnt!: Int32Array;
  private nBody!: Int32Array;
  private nCh!: Int32Array;
  private stack = new Int32Array(1024);

  constructor(cap = 2048) {
    this.cap = cap;
    const f = () => new Float64Array(cap);
    this.x = f();
    this.y = f();
    this.z = f();
    this.vx = f();
    this.vy = f();
    this.vz = f();
    this.ax = f();
    this.ay = f();
    this.az = f();
    this.px = f();
    this.py = f();
    this.pz = f();
    this.m = f();
    this.rad = f();
    this.om2 = f();
    this.type = new Uint8Array(cap);
    this.id = new Int32Array(cap);
    this.dead = new Uint8Array(cap);
    this.isSrc = new Uint8Array(cap);
    this.src = new Int32Array(cap);
    this.ord = new Int32Array(cap);
  }

  clear() {
    this.n = 0;
    this.idx.clear();
    this.events.length = 0;
    this.accValid = false;
    this.ordDirty = true;
    this.time = 0;
  }

  add(id: number, type: number, m: number, rad: number, x: number, y: number, z: number, vx: number, vy: number, vz: number): number {
    if (this.n >= this.cap) return -1;
    const i = this.n++;
    this.id[i] = id;
    this.type[i] = type;
    this.m[i] = m;
    this.rad[i] = rad;
    this.x[i] = this.px[i] = x;
    this.y[i] = this.py[i] = y;
    this.z[i] = this.pz[i] = z;
    this.vx[i] = vx;
    this.vy[i] = vy;
    this.vz[i] = vz;
    this.ax[i] = this.ay[i] = this.az[i] = 0;
    this.dead[i] = 0;
    this.idx.set(id, i);
    this.accValid = false;
    this.ordDirty = true;
    return i;
  }

  indexOf(id: number): number {
    const i = this.idx.get(id);
    return i === undefined ? -1 : i;
  }

  removeAt(i: number) {
    const last = this.n - 1;
    this.idx.delete(this.id[i]);
    if (i !== last) {
      this.x[i] = this.x[last];
      this.y[i] = this.y[last];
      this.z[i] = this.z[last];
      this.vx[i] = this.vx[last];
      this.vy[i] = this.vy[last];
      this.vz[i] = this.vz[last];
      this.ax[i] = this.ax[last];
      this.ay[i] = this.ay[last];
      this.az[i] = this.az[last];
      this.px[i] = this.px[last];
      this.py[i] = this.py[last];
      this.pz[i] = this.pz[last];
      this.m[i] = this.m[last];
      this.rad[i] = this.rad[last];
      this.om2[i] = this.om2[last];
      this.type[i] = this.type[last];
      this.id[i] = this.id[last];
      this.dead[i] = this.dead[last];
      this.idx.set(this.id[i], i);
    }
    this.dead[last] = 0;
    this.n--;
    this.ordDirty = true;
    this.accValid = false;
  }

  removeById(id: number) {
    const i = this.indexOf(id);
    if (i >= 0) this.removeAt(i);
  }

  // ------------------------------------------------------------------ gravity
  computeAcc() {
    const n = this.n;
    const { x, y, z, ax, ay, az, m, rad, om2, src, isSrc } = this;
    const gg = G * this.gScale;
    for (let i = 0; i < n; i++) {
      ax[i] = ay[i] = az[i] = 0;
      om2[i] = 0;
    }
    let ns = 0;
    for (let i = 0; i < n; i++) {
      if (m[i] >= this.tracerMass) {
        src[ns++] = i;
        isSrc[i] = 1;
      } else isSrc[i] = 0;
    }
    this.nSrc = ns;

    if (ns <= this.directLimit) {
      this.treeMode = false;
      for (let a = 0; a < ns; a++) {
        const i = src[a];
        for (let b = a + 1; b < ns; b++) {
          const j = src[b];
          const dx = x[j] - x[i],
            dy = y[j] - y[i],
            dz = z[j] - z[i];
          const e = 0.2 * (rad[i] + rad[j]);
          const r2 = dx * dx + dy * dy + dz * dz + e * e + 1e-30;
          const inv = 1 / Math.sqrt(r2);
          const inv3 = inv * inv * inv;
          const fi = gg * m[j] * inv3;
          const fj = gg * m[i] * inv3;
          ax[i] += dx * fi;
          ay[i] += dy * fi;
          az[i] += dz * fi;
          ax[j] -= dx * fj;
          ay[j] -= dy * fj;
          az[j] -= dz * fj;
          if (fi > om2[i]) om2[i] = fi;
          if (fj > om2[j]) om2[j] = fj;
        }
      }
      for (let i = 0; i < n; i++) {
        if (isSrc[i]) continue;
        const xi = x[i],
          yi = y[i],
          zi = z[i];
        let sx = 0,
          sy = 0,
          sz = 0,
          w = 0;
        for (let a = 0; a < ns; a++) {
          const j = src[a];
          const dx = x[j] - xi,
            dy = y[j] - yi,
            dz = z[j] - zi;
          const e = 0.2 * (rad[i] + rad[j]);
          const r2 = dx * dx + dy * dy + dz * dz + e * e + 1e-30;
          const inv = 1 / Math.sqrt(r2);
          const f = gg * m[j] * inv * inv * inv;
          sx += dx * f;
          sy += dy * f;
          sz += dz * f;
          if (f > w) w = f;
        }
        ax[i] = sx;
        ay[i] = sy;
        az[i] = sz;
        om2[i] = w;
      }
    } else {
      this.treeMode = true;
      this.buildTree(ns);
      this.traverseAll(gg);
    }

    if (this.gwBoost > 0) this.radiationReaction(gg);
    this.accValid = true;
  }

  private radiationReaction(gg: number) {
    const { n, type, m, x, y, z, vx, vy, vz, ax, ay, az, om2 } = this;
    const c2 = C_AUYR * C_AUYR;
    for (let i = 0; i < n; i++) {
      if (type[i] !== BH) continue;
      for (let j = i + 1; j < n; j++) {
        if (type[j] !== BH) continue;
        const dx = x[j] - x[i],
          dy = y[j] - y[i],
          dz = z[j] - z[i];
        const r = Math.sqrt(dx * dx + dy * dy + dz * dz) + 1e-30;
        const dvx = vx[i] - vx[j],
          dvy = vy[i] - vy[j],
          dvz = vz[i] - vz[j];
        const dv = Math.sqrt(dvx * dvx + dvy * dvy + dvz * dvz) + 1e-30;
        const M = m[i] + m[j];
        const eta = (m[i] * m[j]) / (M * M);
        const gm = gg * M;
        const mag = this.gwBoost * (32 / 5) * eta * (gm / (r * r)) * Math.pow(gm / (r * c2), 2.5);
        const s = -mag / dv;
        const fi = (m[j] / M) * s,
          fj = (m[i] / M) * s;
        ax[i] += dvx * fi;
        ay[i] += dvy * fi;
        az[i] += dvz * fi;
        ax[j] -= dvx * fj;
        ay[j] -= dvy * fj;
        az[j] -= dvz * fj;
        const w = mag / r;
        if (w > om2[i]) om2[i] = w;
        if (w > om2[j]) om2[j] = w;
      }
    }
  }

  // ---------------------------------------------------------------- octree
  private ensureTree(ns: number) {
    const need = 12 * ns + 64;
    if (need <= this.nodeCap) return;
    this.nodeCap = need;
    const f = () => new Float64Array(need);
    this.nX = f();
    this.nY = f();
    this.nZ = f();
    this.nH = f();
    this.nMx = f();
    this.nMy = f();
    this.nMz = f();
    this.nM = f();
    this.nCnt = new Int32Array(need);
    this.nBody = new Int32Array(need);
    this.nCh = new Int32Array(need * 8);
  }

  private newNode(cx: number, cy: number, cz: number, h: number): number {
    const k = this.nodeCount++;
    this.nX[k] = cx;
    this.nY[k] = cy;
    this.nZ[k] = cz;
    this.nH[k] = h;
    this.nMx[k] = this.nMy[k] = this.nMz[k] = this.nM[k] = 0;
    this.nCnt[k] = 0;
    this.nBody[k] = -1;
    const o = k * 8;
    for (let c = 0; c < 8; c++) this.nCh[o + c] = -1;
    return k;
  }

  private buildTree(ns: number) {
    this.ensureTree(ns);
    const { x, y, z, src } = this;
    let minx = Infinity,
      miny = Infinity,
      minz = Infinity,
      maxx = -Infinity,
      maxy = -Infinity,
      maxz = -Infinity;
    for (let a = 0; a < ns; a++) {
      const i = src[a];
      if (x[i] < minx) minx = x[i];
      if (x[i] > maxx) maxx = x[i];
      if (y[i] < miny) miny = y[i];
      if (y[i] > maxy) maxy = y[i];
      if (z[i] < minz) minz = z[i];
      if (z[i] > maxz) maxz = z[i];
    }
    const h = Math.max(maxx - minx, maxy - miny, maxz - minz) * 0.5 * 1.001 + 1e-9;
    this.nodeCount = 0;
    this.newNode((minx + maxx) / 2, (miny + maxy) / 2, (minz + maxz) / 2, h);
    for (let a = 0; a < ns; a++) this.insert(0, src[a], 0);
    for (let k = 0; k < this.nodeCount; k++) {
      const mm = this.nM[k];
      if (mm > 0) {
        this.nMx[k] /= mm;
        this.nMy[k] /= mm;
        this.nMz[k] /= mm;
      }
    }
    this.lastNodes = this.nodeCount;
  }

  private accum(node: number, b: number) {
    const mm = this.m[b];
    this.nM[node] += mm;
    this.nMx[node] += mm * this.x[b];
    this.nMy[node] += mm * this.y[b];
    this.nMz[node] += mm * this.z[b];
  }

  private child(node: number, b: number): number {
    const o =
      (this.x[b] > this.nX[node] ? 1 : 0) | (this.y[b] > this.nY[node] ? 2 : 0) | (this.z[b] > this.nZ[node] ? 4 : 0);
    let c = this.nCh[node * 8 + o];
    if (c < 0) {
      const q = this.nH[node] * 0.5;
      c = this.newNode(
        this.nX[node] + (o & 1 ? q : -q),
        this.nY[node] + (o & 2 ? q : -q),
        this.nZ[node] + (o & 4 ? q : -q),
        q
      );
      this.nCh[node * 8 + o] = c;
    }
    return c;
  }

  private insert(node: number, b: number, d: number) {
    if (this.nCnt[node] === 0) {
      this.nBody[node] = b;
      this.nCnt[node] = 1;
      this.accum(node, b);
      return;
    }
    if (this.nBody[node] >= 0) {
      if (d >= MAXD || this.nodeCount + 9 > this.nodeCap) {
        this.accum(node, b);
        this.nCnt[node]++;
        return;
      }
      const e = this.nBody[node];
      this.nBody[node] = -1;
      this.insert(this.child(node, e), e, d + 1);
    }
    this.accum(node, b);
    this.nCnt[node]++;
    this.insert(this.child(node, b), b, d + 1);
  }

  private traverseAll(gg: number) {
    const n = this.n;
    const { x, y, z, ax, ay, az, rad, om2, stack, nCnt, nBody, nCh, nH, nMx, nMy, nMz, nM } = this;
    const th2 = this.theta * this.theta;
    for (let i = 0; i < n; i++) {
      const xi = x[i],
        yi = y[i],
        zi = z[i];
      const e2 = 0.16 * rad[i] * rad[i] + 1e-30;
      let sx = 0,
        sy = 0,
        sz = 0,
        w = 0;
      let sp = 0;
      stack[sp++] = 0;
      while (sp > 0) {
        const node = stack[--sp];
        const cnt = nCnt[node];
        if (cnt === 0) continue;
        const b = nBody[node];
        const dx = nMx[node] - xi,
          dy = nMy[node] - yi,
          dz = nMz[node] - zi;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (b >= 0) {
          if (b === i && cnt === 1) continue;
          const inv = 1 / Math.sqrt(d2 + e2);
          const f = gg * nM[node] * inv * inv * inv;
          sx += dx * f;
          sy += dy * f;
          sz += dz * f;
          if (f > w) w = f;
        } else {
          const s = 2 * nH[node];
          if (s * s < th2 * d2) {
            const inv = 1 / Math.sqrt(d2 + e2);
            const f = gg * nM[node] * inv * inv * inv;
            sx += dx * f;
            sy += dy * f;
            sz += dz * f;
            if (f > w) w = f;
          } else {
            const o = node * 8;
            for (let c = 0; c < 8; c++) {
              const ch = nCh[o + c];
              if (ch >= 0) stack[sp++] = ch;
            }
          }
        }
      }
      ax[i] = sx;
      ay[i] = sy;
      az[i] = sz;
      om2[i] = w;
    }
  }

  // --------------------------------------------------------------- stepping
  /** Advance one fixed outer step of `dt` years (sub-stepped adaptively). */
  step(dt: number) {
    const n0 = this.n;
    if (n0 === 0) return;
    const { px, py, pz } = this;
    for (let i = 0; i < n0; i++) {
      px[i] = this.x[i];
      py[i] = this.y[i];
      pz[i] = this.z[i];
    }
    if (!this.accValid) this.computeAcc();
    let wmax = 0;
    for (let i = 0; i < this.n; i++) if (this.om2[i] > wmax) wmax = this.om2[i];
    let nSub = Math.ceil((dt * Math.sqrt(wmax)) / this.eta);
    if (!(nSub >= 1)) nSub = 1;
    if (nSub > this.maxSub) nSub = this.maxSub;
    this.lastSub = nSub;
    const h = dt / nSub;
    const hh = 0.5 * h;
    for (let s = 0; s < nSub; s++) {
      const n = this.n;
      const { x, y, z, vx, vy, vz, ax, ay, az } = this;
      for (let i = 0; i < n; i++) {
        vx[i] += ax[i] * hh;
        vy[i] += ay[i] * hh;
        vz[i] += az[i] * hh;
        x[i] += vx[i] * h;
        y[i] += vy[i] * h;
        z[i] += vz[i] * h;
      }
      this.computeAcc();
      for (let i = 0; i < n; i++) {
        vx[i] += ax[i] * hh;
        vy[i] += ay[i] * hh;
        vz[i] += az[i] * hh;
      }
      if (this.collisionsOn && this.collide()) this.computeAcc();
    }
    this.checkEscape();
    this.time += dt;
  }

  private checkEscape() {
    const n = this.n;
    let cx = 0,
      cy = 0,
      cz = 0,
      mt = 0;
    for (let i = 0; i < n; i++) {
      if (this.isSrc[i]) {
        cx += this.m[i] * this.x[i];
        cy += this.m[i] * this.y[i];
        cz += this.m[i] * this.z[i];
        mt += this.m[i];
      }
    }
    if (mt > 0) {
      cx /= mt;
      cy /= mt;
      cz /= mt;
    }
    const R2 = this.boundsR * this.boundsR;
    for (let i = n - 1; i >= 0; i--) {
      const dx = this.x[i] - cx,
        dy = this.y[i] - cy,
        dz = this.z[i] - cz;
      if (dx * dx + dy * dy + dz * dz > R2) {
        this.events.push({ kind: 'escape', survivor: -1, victim: this.id[i], x: this.x[i], y: this.y[i], z: this.z[i], mass: this.m[i], size: this.rad[i] });
        this.removeAt(i);
      }
    }
  }

  private merge(s: number, v: number, kind: PhysEvent['kind']) {
    const { x, y, z, vx, vy, vz, m, rad } = this;
    const ms = m[s],
      mv = m[v];
    const M = ms + mv;
    x[s] = (ms * x[s] + mv * x[v]) / M;
    y[s] = (ms * y[s] + mv * y[v]) / M;
    z[s] = (ms * z[s] + mv * z[v]) / M;
    vx[s] = (ms * vx[s] + mv * vx[v]) / M;
    vy[s] = (ms * vy[s] + mv * vy[v]) / M;
    vz[s] = (ms * vz[s] + mv * vz[v]) / M;
    let Mnew = M;
    if (kind === 'bhmerge') {
      const eta = (ms * mv) / (M * M);
      Mnew = M * (1 - 0.19 * eta); // radiated gravitational-wave energy ≈ 0.19 η M c² (non-spinning fit)
    }
    m[s] = Mnew;
    if (this.type[s] === BH) rad[s] = bhVisRadius(Mnew);
    else rad[s] = Math.cbrt(rad[s] ** 3 + rad[v] ** 3);
    this.px[s] = x[s];
    this.py[s] = y[s];
    this.pz[s] = z[s];
    this.dead[v] = 1;
    this.events.push({ kind, survivor: this.id[s], victim: this.id[v], x: x[s], y: y[s], z: z[s], mass: Mnew, size: rad[s] });
  }

  /** Returns true if any body was merged/removed. */
  collide(): boolean {
    const n = this.n;
    const { x, y, z, rad, type, dead, m, ord } = this;
    let changed = false;

    // 1) black hole capture: anything whose centre crosses a horizon is removed from the outside universe
    for (let b = 0; b < n; b++) {
      if (type[b] !== BH || dead[b]) continue;
      for (let i = 0; i < n; i++) {
        if (i === b || dead[i] || type[i] === BH) continue;
        const dx = x[i] - x[b],
          dy = y[i] - y[b],
          dz = z[i] - z[b];
        const r = rad[b];
        if (dx * dx + dy * dy + dz * dz < r * r) {
          this.merge(b, i, 'absorb');
          changed = true;
        }
      }
    }
    // 2) black hole mergers
    for (let a = 0; a < n; a++) {
      if (type[a] !== BH || dead[a]) continue;
      for (let b = a + 1; b < n; b++) {
        if (type[b] !== BH || dead[b]) continue;
        const dx = x[b] - x[a],
          dy = y[b] - y[a],
          dz = z[b] - z[a];
        const r = rad[a] + rad[b];
        if (dx * dx + dy * dy + dz * dz < r * r) {
          const s = m[a] >= m[b] ? a : b;
          this.merge(s, s === a ? b : a, 'bhmerge');
          changed = true;
        }
      }
    }
    // 3) sweep-and-prune for ordinary bodies
    if (this.ordN !== n || this.ordDirty) {
      for (let i = 0; i < n; i++) ord[i] = i;
      const sub = ord.subarray(0, n);
      sub.sort((a, b) => x[a] - rad[a] - (x[b] - rad[b]));
      this.ordN = n;
      this.ordDirty = false;
    } else {
      for (let a = 1; a < n; a++) {
        const v = ord[a];
        const key = x[v] - rad[v];
        let b = a - 1;
        while (b >= 0 && x[ord[b]] - rad[ord[b]] > key) {
          ord[b + 1] = ord[b];
          b--;
        }
        ord[b + 1] = v;
      }
    }
    for (let ia = 0; ia < n; ia++) {
      const i = ord[ia];
      if (dead[i] || type[i] === BH) continue;
      const xmax = x[i] + rad[i];
      for (let ib = ia + 1; ib < n; ib++) {
        const j = ord[ib];
        if (x[j] - rad[j] > xmax) break;
        if (dead[j] || type[j] === BH || dead[i]) continue;
        const dx = x[j] - x[i],
          dy = y[j] - y[i],
          dz = z[j] - z[i];
        const r = rad[i] + rad[j];
        if (dx * dx + dy * dy + dz * dz < r * r) {
          // stars always swallow lighter bodies; otherwise the heavier survives
          const s = m[i] >= m[j] ? i : j;
          this.merge(s, s === i ? j : i, 'merge');
          changed = true;
        }
      }
    }
    if (changed) {
      for (let i = this.n - 1; i >= 0; i--) if (this.dead[i]) this.removeAt(i);
    }
    return changed;
  }

  // ------------------------------------------------------------ diagnostics
  energy(): { kinetic: number; potential: number; total: number } {
    const n = this.n;
    const gg = G * this.gScale;
    let ke = 0,
      pe = 0;
    for (let i = 0; i < n; i++) {
      ke += 0.5 * this.m[i] * (this.vx[i] ** 2 + this.vy[i] ** 2 + this.vz[i] ** 2);
      for (let j = i + 1; j < n; j++) {
        const dx = this.x[j] - this.x[i],
          dy = this.y[j] - this.y[i],
          dz = this.z[j] - this.z[i];
        const e = 0.2 * (this.rad[i] + this.rad[j]);
        pe -= (gg * this.m[i] * this.m[j]) / Math.sqrt(dx * dx + dy * dy + dz * dz + e * e);
      }
    }
    return { kinetic: ke, potential: pe, total: ke + pe };
  }

  momentum(): [number, number, number] {
    let a = 0,
      b = 0,
      c = 0;
    for (let i = 0; i < this.n; i++) {
      a += this.m[i] * this.vx[i];
      b += this.m[i] * this.vy[i];
      c += this.m[i] * this.vz[i];
    }
    return [a, b, c];
  }
}
