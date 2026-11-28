import {
  G, C_AUYR, MEARTH, REARTH_KM, RSUN_KM, type Kind, starLuminosity, starRadiusKmFromMass, starTempK, kelvinToRGB,
} from './units';

export type V3 = [number, number, number];

export interface BodySpec {
  name: string;
  kind: Kind;
  mass: number; // M☉
  radiusKm: number;
  pos: V3; // AU
  vel: V3; // AU/yr
  rotSpeed: number; // revolutions per simulated year (visual)
  subtype: number; // planets: 0 rocky, 1 gas giant, 2 ice, 3 ocean world
  color?: V3;
  seed?: number;
  tilt?: number;
}

export interface CamSpec {
  target: V3;
  dist: number;
  yaw: number;
  pitch: number;
}

export interface ScenarioResult {
  bodies: BodySpec[];
  dt: number; // fixed physics step (yr)
  rate: number; // simulated years per real second at 1×
  cam: CamSpec;
  boundsR: number;
  maxDist: number;
  gwExp?: number; // log10 radiation-reaction boost to use when GW inspiral is enabled
  gwDefault?: boolean;
}

export interface ScenarioDef {
  id: string;
  name: string;
  blurb: string;
  build: (detail: number) => ScenarioResult;
}

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function starColor(m: number, radiusKm = starRadiusKmFromMass(m)): V3 {
  return kelvinToRGB(starTempK(m, radiusKm)) as V3;
}

export const DEFAULTS: Record<Kind, Omit<BodySpec, 'pos' | 'vel' | 'kind'>> = {
  star: { name: 'Star', mass: 1, radiusKm: RSUN_KM, rotSpeed: 1.2, subtype: 0 },
  planet: { name: 'Planet', mass: MEARTH, radiusKm: REARTH_KM, rotSpeed: 6, subtype: 3 },
  asteroid: { name: 'Asteroid', mass: 1e-12, radiusKm: 40, rotSpeed: 20, subtype: 0 },
  comet: { name: 'Comet', mass: 1e-14, radiusKm: 6, rotSpeed: 8, subtype: 0 },
  blackhole: { name: 'Black Hole', mass: 10, radiusKm: 29.5325, rotSpeed: 0, subtype: 0 },
};

export const PLANET_PRESETS: Record<string, { mass: number; radiusKm: number; subtype: number }> = {
  mercury: { mass: 1.66e-7, radiusKm: 2440, subtype: 0 },
  mars: { mass: 3.2e-7, radiusKm: 3390, subtype: 0 },
  earth: { mass: MEARTH, radiusKm: REARTH_KM, subtype: 3 },
  neptune: { mass: 5.15e-5, radiusKm: 24622, subtype: 2 },
  jupiter: { mass: 9.546e-4, radiusKm: 69911, subtype: 1 },
};

function body(kind: Kind, name: string, mass: number, radiusKm: number, pos: V3, vel: V3, o: Partial<BodySpec> = {}): BodySpec {
  const d = DEFAULTS[kind];
  return { name, kind, mass, radiusKm, pos, vel, rotSpeed: d.rotSpeed, subtype: 0, ...o };
}

function star(name: string, m: number, pos: V3, vel: V3): BodySpec {
  return body('star', name, m, starRadiusKmFromMass(m), pos, vel, { color: starColor(m), rotSpeed: 1 });
}

/** Rotate a plane-based vector by inclination about the x axis. */
function incl(v: V3, i: number): V3 {
  const c = Math.cos(i),
    s = Math.sin(i);
  return [v[0], v[1] * c - v[2] * s, v[1] * s + v[2] * c];
}
const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];

/** Kepler state (position, velocity) at radius r on an orbit with semi-major axis a and eccentricity e. */
function kepler(M: number, a: number, e: number, r: number, ang: number, inclination = 0, inbound = true, node = 0): { p: V3; v: V3 } {
  const mu = G * M;
  const h = Math.sqrt(mu * a * (1 - e * e));
  const vt = h / r;
  const v2 = mu * (2 / r - 1 / a);
  const vr = (inbound ? -1 : 1) * Math.sqrt(Math.max(0, v2 - vt * vt));
  const rad: V3 = [Math.cos(ang), 0, Math.sin(ang)];
  const tan: V3 = [-Math.sin(ang), 0, Math.cos(ang)];
  let p: V3 = [rad[0] * r, 0, rad[2] * r];
  let v: V3 = [rad[0] * vr + tan[0] * vt, 0, rad[2] * vr + tan[2] * vt];
  p = incl(p, inclination);
  v = incl(v, inclination);
  if (node) {
    const c = Math.cos(node),
      s = Math.sin(node);
    p = [p[0] * c + p[2] * s, p[1], -p[0] * s + p[2] * c];
    v = [v[0] * c + v[2] * s, v[1], -v[0] * s + v[2] * c];
  }
  return { p, v };
}
const circ = (M: number, r: number, ang: number, inc = 0, node = 0) => kepler(M, r, 0, r, ang, inc, false, node);

function placeOn(prim: BodySpec, r: number, ang: number, inc = 0, node = 0, e = 0) {
  const k = kepler(prim.mass, r, e, r * (1 - 0), ang, inc, false, node);
  return { p: add(prim.pos, k.p), v: add(prim.vel, k.v) };
}

function belt(prim: BodySpec, count: number, r0: number, r1: number, seed: number, vFactor = 1, spread = 0.03): BodySpec[] {
  const rnd = rng(seed);
  const out: BodySpec[] = [];
  for (let i = 0; i < count; i++) {
    const r = r0 + (r1 - r0) * Math.pow(rnd(), 0.8);
    const ang = rnd() * Math.PI * 2;
    const inc = (rnd() - 0.5) * 0.12;
    const k = circ(prim.mass, r, ang, inc);
    const f = vFactor * (1 + (rnd() - 0.5) * spread * 2);
    const s = 0.8 + rnd() * 0.5;
    const rk = 3 + Math.pow(rnd(), 3) * 90;
    out.push(
      body('asteroid', `Rock ${i + 1}`, 1e-12 * (0.2 + rnd() * 3), rk, add(prim.pos, k.p), add(prim.vel, [k.v[0] * f, k.v[1] * f, k.v[2] * f]), {
        rotSpeed: 10 + rnd() * 40,
        color: [0.38 * s, 0.33 * s, 0.28 * s],
        seed: rnd() * 100,
      })
    );
  }
  return out;
}

const sunLike = (pos: V3 = [0, 0, 0]) => star('Helios', 1, pos, [0, 0, 0]);

function planetAround(prim: BodySpec, name: string, preset: keyof typeof PLANET_PRESETS, r: number, ang: number, inc = 0, extra: Partial<BodySpec> = {}) {
  const pr = PLANET_PRESETS[preset];
  const o = placeOn(prim, r, ang, inc);
  return body('planet', name, pr.mass, pr.radiusKm, o.p, o.v, { subtype: pr.subtype, rotSpeed: 3 + (r % 5), seed: (r * 13.37) % 50, ...extra });
}

// ---------------------------------------------------------------------------
export const SCENARIOS: ScenarioDef[] = [
  {
    id: 'planet-bh',
    name: 'Planet approaching a black hole',
    blurb: 'A 10 M☉ black hole with planets on eccentric orbits. One unlucky world plunges inside the horizon.',
    build: (detail) => {
      const bh = body('blackhole', 'Gargantua', 10, 29.5325, [0, 0, 0], [0, 0, 0], { rotSpeed: 0 });
      const list: BodySpec[] = [bh];
      const a = kepler(10, 2.4, 0.985, 4.2, 0.3, 0.05, true);
      list.push(body('planet', 'Icarus', MEARTH * 4, REARTH_KM * 1.6, a.p, a.v, { subtype: 0, rotSpeed: 5 }));
      const b = kepler(10, 1.9, 0.16, 1.9, 2.2, -0.04, false);
      list.push(body('planet', 'Thalassa', MEARTH, REARTH_KM, b.p, b.v, { subtype: 3, rotSpeed: 4 }));
      const c = circ(10, 3.4, 4.0, 0.03);
      list.push(body('planet', 'Titan Ice', PLANET_PRESETS.neptune.mass, PLANET_PRESETS.neptune.radiusKm, c.p, c.v, { subtype: 2, rotSpeed: 3 }));
      const d = circ(10, 5.6, 1.1, -0.02);
      list.push(body('planet', 'Goliath', PLANET_PRESETS.jupiter.mass, PLANET_PRESETS.jupiter.radiusKm, d.p, d.v, { subtype: 1, rotSpeed: 6 }));
      const f = kepler(10, 0.9, 0.55, 0.38, 3.4, 0, false);
      list.push(body('planet', 'Cinder', PLANET_PRESETS.mercury.mass * 3, 3200, f.p, f.v, { subtype: 0, rotSpeed: 8 }));
      list.push(...belt(bh, Math.round(60 * detail), 1.0, 1.5, 11));
      const cm = kepler(10, 6.5, 0.9, 7.5, 5.4, 0.2, true);
      list.push(body('comet', 'Wanderer', 1e-14, 7, cm.p, cm.v, { rotSpeed: 6 }));
      return { bodies: list, dt: 0.0006, rate: 0.12, cam: { target: [0, 0, 0], dist: 2.7, yaw: 0.5, pitch: 0.2 }, boundsR: 400, maxDist: 600 };
    },
  },
  {
    id: 'planet-star',
    name: 'Planet orbiting a star',
    blurb: 'A Sun-like star with an ocean world, a desert world and a gas giant – pure Newtonian N-body motion.',
    build: () => {
      const s = sunLike();
      const list: BodySpec[] = [s];
      list.push(planetAround(s, 'Terra', 'earth', 1.0, 0.3));
      list.push(planetAround(s, 'Ares', 'mars', 1.52, 2.4, 0.03));
      list.push(planetAround(s, 'Jovian', 'jupiter', 3.4, 4.4, -0.02));
      const m = planetAround(s, 'Mercurius', 'mercury', 0.45, 5.0);
      list.push(m);
      return { bodies: list, dt: 0.0015, rate: 0.16, cam: { target: [0, 0, 0], dist: 6, yaw: 0.6, pitch: 0.5 }, boundsR: 600, maxDist: 800 };
    },
  },
  {
    id: 'asteroid-planet',
    name: 'Asteroid approaching a planet',
    blurb: 'A rock is aimed at a Jupiter-class world. Watch gravitational deflection or a direct collision.',
    build: (detail) => {
      const s = sunLike();
      const list: BodySpec[] = [s];
      const g = planetAround(s, 'Jovian', 'jupiter', 5.2, 0.0);
      list.push(g);
      list.push(planetAround(s, 'Terra', 'earth', 1.0, 2.2));
      // aimed asteroid: closing speed 3 AU/yr, impact parameter 0.09 AU
      const dir: V3 = [0.8, 0, -0.6];
      const perp: V3 = [0.6, 0, 0.8];
      const D = 1.1,
        vr = 3,
        b = 0.09;
      list.push(
        body('asteroid', 'Intruder', 5e-11, 120, [g.pos[0] - dir[0] * D + perp[0] * b, 0, g.pos[2] - dir[2] * D + perp[2] * b], [g.vel[0] + dir[0] * vr, 0, g.vel[2] + dir[2] * vr], {
          rotSpeed: 25,
          color: [0.5, 0.42, 0.34],
        })
      );
      list.push(...belt(s, Math.round(50 * detail), 2.2, 3.2, 21));
      return { bodies: list, dt: 0.002, rate: 0.2, cam: { target: [4.2, 0, 0.8], dist: 3, yaw: 0.9, pitch: 0.45 }, boundsR: 600, maxDist: 800 };
    },
  },
  {
    id: 'comet-star',
    name: 'Comet passing a star',
    blurb: 'Two highly eccentric comets swing past a star. Tails always point away from the illuminating star.',
    build: () => {
      const s = sunLike();
      const list: BodySpec[] = [s];
      list.push(planetAround(s, 'Terra', 'earth', 1.0, 3.1));
      list.push(planetAround(s, 'Jovian', 'jupiter', 5.0, 5.2));
      const c1 = kepler(1, 10, 0.97, 7, 0.2, 0.15, true);
      list.push(body('comet', 'Halley-X', 1e-14, 8, c1.p, c1.v, { rotSpeed: 7 }));
      const c2 = kepler(1, 4.2, 0.93, 5.5, 3.6, -0.5, true, 1.0);
      list.push(body('comet', 'Kohoutek-Y', 1e-14, 5, c2.p, c2.v, { rotSpeed: 9 }));
      return { bodies: list, dt: 0.0015, rate: 0.22, cam: { target: [0, 0, 0], dist: 7, yaw: 0.4, pitch: 0.55 }, boundsR: 600, maxDist: 800 };
    },
  },
  {
    id: 'binary-bh',
    name: 'Binary black hole system',
    blurb: 'Two black holes (30 and 25 M☉) orbit each other. Optional accelerated gravitational-wave inspiral leads to a merger.',
    build: () => {
      const m1 = 30,
        m2 = 25,
        M = m1 + m2,
        sep = 1.4;
      const vc = Math.sqrt((G * M) / sep);
      const A = body('blackhole', 'Aegir', m1, 88.6, [(-sep * m2) / M, 0, 0], [0, 0, (-vc * m2) / M], { rotSpeed: 0 });
      const B = body('blackhole', 'Ran', m2, 73.8, [(sep * m1) / M, 0, 0], [0, 0, (vc * m1) / M], { rotSpeed: 0 });
      const list: BodySpec[] = [A, B];
      const o = circ(M, 6.5, 1.3, 0.05);
      list.push(body('planet', 'Far World', MEARTH * 8, REARTH_KM * 2.2, o.p, o.v, { subtype: 2, rotSpeed: 3 }));
      const st = circ(M, 11, 4.2, -0.1);
      list.push(star('Witness', 0.8, st.p, st.v));
      // Peters (1964) circular-orbit merger time, then boost so it happens in a few simulated years
      const tReal = ((5 / 256) * Math.pow(C_AUYR, 5) * Math.pow(sep, 4)) / (G * G * G * m1 * m2 * M);
      const gwExp = Math.log10(tReal / 2.5);
      return { bodies: list, dt: 0.001, rate: 0.2, cam: { target: [0, 0, 0], dist: 5.4, yaw: 0.4, pitch: 0.3 }, boundsR: 400, maxDist: 600, gwExp, gwDefault: true };
    },
  },
  {
    id: 'multi-star',
    name: 'Multiple stars and planets',
    blurb: 'A close binary with circumbinary planets and a distant third star – a chaotic, gravitationally coupled system.',
    build: () => {
      const m1 = 1.0,
        m2 = 0.55,
        M = m1 + m2,
        sep = 0.8;
      const vc = Math.sqrt((G * M) / sep);
      const A = star('Alpha', m1, [(-sep * m2) / M, 0, 0], [0, 0, (-vc * m2) / M]);
      const B = star('Beta', m2, [(sep * m1) / M, 0, 0], [0, 0, (vc * m1) / M]);
      const list: BodySpec[] = [A, B];
      const p1 = circ(M, 3.4, 0.5);
      list.push(body('planet', 'Circe', MEARTH * 1.5, REARTH_KM * 1.15, p1.p, p1.v, { subtype: 3 }));
      const p2 = circ(M, 5.6, 2.9, 0.02);
      list.push(body('planet', 'Titan', PLANET_PRESETS.jupiter.mass * 0.6, PLANET_PRESETS.jupiter.radiusKm * 0.9, p2.p, p2.v, { subtype: 1 }));
      const p3 = circ(M, 8.2, 4.6, -0.03);
      list.push(body('planet', 'Frost', PLANET_PRESETS.neptune.mass, PLANET_PRESETS.neptune.radiusKm, p3.p, p3.v, { subtype: 2 }));
      const g = circ(M + 0.3, 24, 1.9, 0.08);
      list.push(star('Gamma', 0.3, g.p, g.v));
      return { bodies: list, dt: 0.001, rate: 0.2, cam: { target: [0, 0, 0], dist: 9, yaw: 0.7, pitch: 0.55 }, boundsR: 800, maxDist: 1000 };
    },
  },
  {
    id: 'bh-feeding',
    name: 'Black hole consuming nearby matter',
    blurb: 'A 20 M☉ black hole surrounded by sub-orbital debris and doomed stars. Everything that crosses the horizon is removed and the hole grows.',
    build: (detail) => {
      const bh = body('blackhole', 'Devourer', 20, 59.065, [0, 0, 0], [0, 0, 0], { rotSpeed: 0 });
      const list: BodySpec[] = [bh];
      list.push(...belt(bh, Math.round(140 * detail), 0.45, 1.9, 77, 0.62, 0.22));
      const s1 = kepler(20, 1.7, 0.93, 4.0, 1.0, 0.02, true);
      list.push(star('Doomed', 0.8, s1.p, s1.v));
      const s2 = kepler(20, 3.2, 0.78, 4.8, 3.9, -0.05, true);
      list.push(body('star', 'Survivor', 0.35, starRadiusKmFromMass(0.35), s2.p, s2.v, { color: starColor(0.35), rotSpeed: 1 }));
      const p = circ(20, 3.0, 5.4, 0.04);
      list.push(body('planet', 'Remnant', PLANET_PRESETS.neptune.mass, PLANET_PRESETS.neptune.radiusKm, p.p, p.v, { subtype: 2 }));
      return { bodies: list, dt: 0.0006, rate: 0.1, cam: { target: [0, 0, 0], dist: 3.6, yaw: 0.6, pitch: 0.22 }, boundsR: 400, maxDist: 600 };
    },
  },
  {
    id: 'smbh',
    name: 'Supermassive black hole',
    blurb: 'A 10⁶ M☉ black hole with a cluster of stars on bound orbits (distances compressed; disk visually cooler as T ∝ M⁻¼).',
    build: () => {
      const bh = body('blackhole', 'Sgr A*-like', 1e6, 2953.25, [0, 0, 0], [0, 0, 0], { rotSpeed: 0 });
      const list: BodySpec[] = [bh];
      const rnd = rng(5);
      for (let i = 0; i < 28; i++) {
        const m = 0.3 + Math.pow(rnd(), 2.2) * 14;
        const a = 9e4 + rnd() * 3.2e5;
        const e = rnd() * 0.55;
        const r = a * (1 - e * (0.2 + 0.8 * rnd()));
        const k = kepler(1e6, a, e, Math.max(r, a * (1 - e) * 1.0001), rnd() * 6.28, (rnd() - 0.5) * 1.4, rnd() < 0.5, rnd() * 6.28);
        list.push(star(`S${i + 1}`, m, k.p, k.v));
      }
      return { bodies: list, dt: 25, rate: 2500, cam: { target: [0, 0, 0], dist: 2.2e5, yaw: 0.5, pitch: 0.25 }, boundsR: 2e7, maxDist: 5e6 };
    },
  },
];

/** Deterministic scene used by the benchmark mode. */
export function benchmarkScene(): ScenarioResult {
  const bh = body('blackhole', 'Bench-BH', 12, 35.4, [0, 0, 0], [0, 0, 0], { rotSpeed: 0 });
  const list: BodySpec[] = [bh];
  const rnd = rng(1234);
  for (let i = 0; i < 14; i++) {
    const r = 1.2 + i * 0.55;
    const c = circ(12, r, rnd() * 6.28, (rnd() - 0.5) * 0.1);
    list.push(body('planet', `P${i + 1}`, MEARTH * (0.5 + rnd() * 20), REARTH_KM * (0.6 + rnd() * 3), c.p, c.v, { subtype: i % 4, rotSpeed: 3 + rnd() * 4 }));
  }
  const st = circ(12, 14, 0.7, 0.1);
  list.push(star('Bench-Star', 1.1, st.p, st.v));
  list.push(...belt(bh, 220, 0.6, 1.1, 99));
  for (let i = 0; i < 3; i++) {
    const k = kepler(12, 6, 0.9, 7 + i, i * 2, 0.2 * i, true);
    list.push(body('comet', `C${i}`, 1e-14, 6, k.p, k.v));
  }
  return { bodies: list, dt: 0.0006, rate: 0.12, cam: { target: [0, 0, 0], dist: 3.2, yaw: 0.3, pitch: 0.22 }, boundsR: 400, maxDist: 600 };
}

export { starLuminosity };
