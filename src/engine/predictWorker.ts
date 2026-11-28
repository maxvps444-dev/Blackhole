// Web Worker: forward-integrates a copy of the N-body system to produce predicted orbital paths.
// This is independent work (it never touches the live simulation), so it runs off the main thread.
import { PhysicsWorld } from './nbody';

interface Req {
  type: 'predict';
  ver: number;
  n: number;
  state: Float64Array; // [id,type,m,rad,x,y,z,vx,vy,vz] * n
  gScale: number;
  gwBoost: number;
  tracerMass: number;
  tracked: Int32Array;
  pts: number;
}

self.onmessage = (e: MessageEvent<Req>) => {
  const m = e.data;
  if (m.type !== 'predict') return;
  const { n, state, pts, tracked } = m;
  const w = new PhysicsWorld(n + 4);
  w.gScale = m.gScale;
  w.gwBoost = m.gwBoost;
  w.tracerMass = m.tracerMass;
  w.eta = 0.04;
  w.maxSub = 12;
  for (let k = 0; k < n; k++) {
    const o = k * 10;
    w.add(state[o], state[o + 1], state[o + 2], state[o + 3], state[o + 4], state[o + 5], state[o + 6], state[o + 7], state[o + 8], state[o + 9]);
  }
  w.computeAcc();
  const nt = tracked.length;
  const H = new Float64Array(nt);
  const GG = 4 * Math.PI * Math.PI * m.gScale;
  let Tmin = Infinity,
    Hmax = 0;
  const ns = Math.max(1, w.nSrc);
  for (let b = 0; b < nt; b++) {
    const i = w.indexOf(tracked[b]);
    if (i < 0) continue;
    // orbital period about the strongest attractor from the specific orbital energy (vis-viva)
    let pj = -1,
      pa = 0;
    for (let j = 0; j < w.n; j++) {
      if (j === i || w.m[j] < w.tracerMass) continue;
      const dx = w.x[j] - w.x[i],
        dy = w.y[j] - w.y[i],
        dz = w.z[j] - w.z[i];
      const a = w.m[j] / (dx * dx + dy * dy + dz * dz + 1e-18);
      if (a > pa) {
        pa = a;
        pj = j;
      }
    }
    if (pj < 0) continue;
    const rx = w.x[i] - w.x[pj],
      ry = w.y[i] - w.y[pj],
      rz = w.z[i] - w.z[pj];
    const r = Math.hypot(rx, ry, rz);
    const vx = w.vx[i] - w.vx[pj],
      vy = w.vy[i] - w.vy[pj],
      vz = w.vz[i] - w.vz[pj];
    const mu = GG * (w.m[pj] + w.m[i]);
    const eps = (vx * vx + vy * vy + vz * vz) / 2 - mu / r;
    const om = Math.sqrt(w.om2[i]);
    let T = om > 0 ? (2 * Math.PI) / om : 0;
    if (eps < 0) {
      const a = -mu / (2 * eps);
      T = 2 * Math.PI * Math.sqrt((a * a * a) / mu);
    } else T *= 1.5;
    if (!(T > 0) || !isFinite(T)) continue;
    H[b] = 1.04 * T;
    if (T < Tmin) Tmin = T;
    if (H[b] > Hmax) Hmax = H[b];
  }
  const M = 700;
  const out = new Float32Array(nt * pts * 3);
  const counts = new Int32Array(nt);
  const tmp = new Float32Array(nt * M * 3);
  const tc = new Int32Array(nt);
  const next = new Float64Array(nt);
  const sdt = new Float64Array(nt);
  const p0 = new Float64Array(nt * 6);
  const alive = new Uint8Array(nt);
  const rec = (b: number, x: number, y: number, z: number) => {
    const o = (b * M + tc[b]++) * 3;
    tmp[o] = x;
    tmp[o + 1] = y;
    tmp[o + 2] = z;
  };
  if (isFinite(Tmin) && Hmax > 0) {
    const dt = Tmin / 60;
    const Smax = Math.max(800, Math.min(6000, Math.floor(6e5 / (ns * ns + 50))));
    const S = Math.min(Smax, Math.ceil(Hmax / dt));
    for (let b = 0; b < nt; b++) {
      if (H[b] <= 0) continue;
      sdt[b] = Math.min(H[b], S * dt) / (M - 1);
      const i = w.indexOf(tracked[b]);
      if (i >= 0) {
        alive[b] = 1;
        rec(b, w.x[i], w.y[i], w.z[i]);
        next[b] = sdt[b];
      }
    }
    let t = 0;
    for (let s = 0; s < S; s++) {
      for (let b = 0; b < nt; b++) {
        if (!alive[b]) continue;
        const i = w.indexOf(tracked[b]);
        if (i < 0) continue;
        const o = b * 6;
        p0[o] = w.x[i]; p0[o + 1] = w.y[i]; p0[o + 2] = w.z[i];
        p0[o + 3] = w.vx[i]; p0[o + 4] = w.vy[i]; p0[o + 5] = w.vz[i];
      }
      w.step(dt);
      const t1 = t + dt;
      for (let b = 0; b < nt; b++) {
        if (!alive[b]) continue;
        const i = w.indexOf(tracked[b]);
        if (i < 0) {
          alive[b] = 0; // swallowed / merged / escaped: path ends here
          continue;
        }
        const o = b * 6;
        while (tc[b] < M && next[b] <= t1 + 1e-12) {
          const u = (next[b] - t) / dt;
          const u2 = u * u,
            u3 = u2 * u;
          const h00 = 2 * u3 - 3 * u2 + 1,
            h10 = u3 - 2 * u2 + u,
            h01 = -2 * u3 + 3 * u2,
            h11 = u3 - u2;
          rec(
            b,
            h00 * p0[o] + h10 * dt * p0[o + 3] + h01 * w.x[i] + h11 * dt * w.vx[i],
            h00 * p0[o + 1] + h10 * dt * p0[o + 4] + h01 * w.y[i] + h11 * dt * w.vy[i],
            h00 * p0[o + 2] + h10 * dt * p0[o + 5] + h01 * w.z[i] + h11 * dt * w.vz[i]
          );
          next[b] += sdt[b];
        }
      }
      t = t1;
    }
  }
  // resample each path to `pts` points uniformly in arc length (dense where curvature needs it, no polygon look)
  for (let b = 0; b < nt; b++) {
    const n = tc[b];
    const base = b * M * 3;
    if (n < 2) {
      if (n === 1) {
        out.set(tmp.subarray(base, base + 3), b * pts * 3);
        counts[b] = 1;
      }
      continue;
    }
    const cum = new Float64Array(n);
    for (let k = 1; k < n; k++) {
      const o = base + k * 3;
      cum[k] = cum[k - 1] + Math.hypot(tmp[o] - tmp[o - 3], tmp[o + 1] - tmp[o - 2], tmp[o + 2] - tmp[o - 1]);
    }
    const total = cum[n - 1];
    if (total < 1e-12) {
      out.set(tmp.subarray(base, base + 3), b * pts * 3);
      counts[b] = 1;
      continue;
    }
    let k = 0;
    for (let q = 0; q < pts; q++) {
      const target = (q / (pts - 1)) * total;
      while (k < n - 2 && cum[k + 1] < target) k++;
      const seg = cum[k + 1] - cum[k] || 1;
      const f = Math.min(1, Math.max(0, (target - cum[k]) / seg));
      const o = base + k * 3;
      const oo = (b * pts + q) * 3;
      out[oo] = tmp[o] + (tmp[o + 3] - tmp[o]) * f;
      out[oo + 1] = tmp[o + 1] + (tmp[o + 4] - tmp[o + 1]) * f;
      out[oo + 2] = tmp[o + 2] + (tmp[o + 5] - tmp[o + 2]) * f;
    }
    counts[b] = pts;
  }
  (self as unknown as Worker).postMessage({ ver: m.ver, ids: tracked, pts, counts, data: out }, [out.buffer, counts.buffer]);
};
