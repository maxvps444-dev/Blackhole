import { useState } from 'react';
import type { Kind } from '../engine/units';
import { KMS_PER_AUYR, MEARTH, MSUN_KG, REARTH_KM, RSUN_KM, schwarzschildKm, sci } from '../engine/units';
import { Field, inputCls } from './widgets';

export type MassUnit = 'kg' | 'earth' | 'sun';
export type RadUnit = 'km' | 'rearth' | 'rsun';
export interface Form {
  name: string;
  kind: Kind;
  subtype: number;
  mass: string;
  massUnit: MassUnit;
  radius: string;
  radUnit: RadUnit;
  pos: [string, string, string];
  vel: [string, string, string];
  rot: string;
}

export const KIND_NAMES: Record<Kind, string> = { star: 'Star', planet: 'Planet', asteroid: 'Asteroid', comet: 'Comet', blackhole: 'Black hole' };
export const SUBTYPES = ['Rocky', 'Gas giant', 'Ice world', 'Ocean world'];

const num = (x: number) => (x === 0 ? '0' : Number(x.toPrecision(6)).toString());
export const massToSun = (v: number, u: MassUnit) => (u === 'kg' ? v / MSUN_KG : u === 'earth' ? v * MEARTH : v);
export const sunToMass = (m: number, u: MassUnit) => (u === 'kg' ? m * MSUN_KG : u === 'earth' ? m / MEARTH : m);
export const radToKm = (v: number, u: RadUnit) => (u === 'km' ? v : u === 'rearth' ? v * REARTH_KM : v * RSUN_KM);
export const kmToRad = (km: number, u: RadUnit) => (u === 'km' ? km : u === 'rearth' ? km / REARTH_KM : km / RSUN_KM);

export function defaultUnits(kind: Kind): { m: MassUnit; r: RadUnit } {
  if (kind === 'star' || kind === 'blackhole') return { m: 'sun', r: kind === 'star' ? 'rsun' : 'km' };
  if (kind === 'planet') return { m: 'earth', r: 'rearth' };
  return { m: 'kg', r: 'km' };
}

export function makeForm(p: { name: string; kind: Kind; subtype: number; mass: number; radiusKm: number; pos: number[]; vel: number[]; rot: number }): Form {
  const u = defaultUnits(p.kind);
  return {
    name: p.name,
    kind: p.kind,
    subtype: p.subtype,
    mass: num(sunToMass(p.mass, u.m)),
    massUnit: u.m,
    radius: num(kmToRad(p.kind === 'blackhole' ? schwarzschildKm(p.mass) : p.radiusKm, u.r)),
    radUnit: u.r,
    pos: [num(p.pos[0]), num(p.pos[1]), num(p.pos[2])],
    vel: [num(p.vel[0] * KMS_PER_AUYR), num(p.vel[1] * KMS_PER_AUYR), num(p.vel[2] * KMS_PER_AUYR)],
    rot: num(p.rot),
  };
}

export interface Parsed {
  name: string;
  kind: Kind;
  subtype: number;
  mass: number;
  radiusKm: number;
  pos: [number, number, number];
  vel: [number, number, number];
  rotSpeed: number;
}
export function parseForm(f: Form): Parsed | string {
  const mass = massToSun(parseFloat(f.mass), f.massUnit);
  if (!(mass > 0) || !isFinite(mass)) return 'Mass must be a positive number (e.g. 5.97e24).';
  const radiusKm = f.kind === 'blackhole' ? schwarzschildKm(mass) : radToKm(parseFloat(f.radius), f.radUnit);
  if (!(radiusKm > 0) || !isFinite(radiusKm)) return 'Radius must be a positive number.';
  const pos = f.pos.map(parseFloat) as [number, number, number];
  const vel = f.vel.map((v) => parseFloat(v) / KMS_PER_AUYR) as [number, number, number];
  if (pos.some((x) => !isFinite(x)) || vel.some((x) => !isFinite(x))) return 'Position and velocity must be numbers.';
  const rot = parseFloat(f.rot);
  return { name: f.name.trim() || KIND_NAMES[f.kind], kind: f.kind, subtype: f.subtype, mass, radiusKm, pos, vel, rotSpeed: isFinite(rot) ? rot : 0 };
}

export function ObjectFormFields({ f, set, allowBH = true }: { f: Form; set: (f: Form) => void; allowBH?: boolean }) {
  const [, force] = useState(0);
  const up = (p: Partial<Form>) => {
    set({ ...f, ...p });
    force((x) => x + 1);
  };
  const bh = f.kind === 'blackhole';
  const m = parseFloat(f.mass);
  const kinds: Kind[] = ['star', 'planet', 'asteroid', 'comet', ...(allowBH ? (['blackhole'] as Kind[]) : [])];
  const changeMassUnit = (u: MassUnit) => up({ massUnit: u, mass: num(sunToMass(massToSun(m, f.massUnit), u)) });
  const changeRadUnit = (u: RadUnit) => up({ radUnit: u, radius: num(kmToRad(radToKm(parseFloat(f.radius), f.radUnit), u)) });
  const sunMass = massToSun(m, f.massUnit);
  return (
    <div className="space-y-3">
      <Field label="Name">
        <input className={inputCls + ' font-sans'} value={f.name} maxLength={40} onChange={(e) => up({ name: e.target.value })} />
      </Field>
      <div className="grid grid-cols-2 gap-2">
        <Field label="Object type">
          <select className={inputCls + ' font-sans'} value={f.kind} onChange={(e) => up({ kind: e.target.value as Kind })}>
            {kinds.map((k) => (
              <option key={k} value={k}>
                {KIND_NAMES[k]}
              </option>
            ))}
          </select>
        </Field>
        {f.kind === 'planet' ? (
          <Field label="Planet class">
            <select className={inputCls + ' font-sans'} value={f.subtype} onChange={(e) => up({ subtype: +e.target.value })}>
              {SUBTYPES.map((s, i) => (
                <option key={s} value={i}>
                  {s}
                </option>
              ))}
            </select>
          </Field>
        ) : (
          <Field label="Rotation (rev / sim-year)">
            <input className={inputCls} value={f.rot} onChange={(e) => up({ rot: e.target.value })} inputMode="decimal" />
          </Field>
        )}
      </div>
      {f.kind === 'planet' && (
        <Field label="Rotation (rev / sim-year, visual)">
          <input className={inputCls} value={f.rot} onChange={(e) => up({ rot: e.target.value })} inputMode="decimal" />
        </Field>
      )}
      <div>
        <div className="text-[10.5px] text-slate-400 mb-1">Mass</div>
        <div className="flex gap-2">
          <input className={inputCls} value={f.mass} onChange={(e) => up({ mass: e.target.value })} inputMode="decimal" />
          <select className={inputCls + ' w-24 font-sans'} value={f.massUnit} onChange={(e) => changeMassUnit(e.target.value as MassUnit)}>
            <option value="kg">kg</option>
            <option value="earth">M⊕</option>
            <option value="sun">M☉</option>
          </select>
        </div>
        <div className="text-[10.5px] text-slate-500 mt-1 mono">
          = {sci(sunMass * MSUN_KG)} kg = {sci(sunMass)} M☉
        </div>
      </div>
      <div>
        <div className="text-[10.5px] text-slate-400 mb-1">{bh ? 'Event-horizon (Schwarzschild) radius – computed from mass' : 'Radius'}</div>
        <div className="flex gap-2">
          <input className={inputCls + (bh ? ' opacity-60' : '')} disabled={bh} value={bh ? num(kmToRad(schwarzschildKm(sunMass), f.radUnit)) : f.radius} onChange={(e) => up({ radius: e.target.value })} inputMode="decimal" />
          <select className={inputCls + ' w-24 font-sans'} value={f.radUnit} onChange={(e) => changeRadUnit(e.target.value as RadUnit)}>
            <option value="km">km</option>
            <option value="rearth">R⊕</option>
            <option value="rsun">R☉</option>
          </select>
        </div>
      </div>
      <div>
        <div className="text-[10.5px] text-slate-400 mb-1">Position (AU)</div>
        <div className="grid grid-cols-3 gap-2">
          {(['X', 'Y', 'Z'] as const).map((a, i) => (
            <input key={a} aria-label={'Position ' + a} placeholder={a} className={inputCls} value={f.pos[i]} inputMode="decimal" onChange={(e) => { const p = [...f.pos] as Form['pos']; p[i] = e.target.value; up({ pos: p }); }} />
          ))}
        </div>
      </div>
      <div>
        <div className="text-[10.5px] text-slate-400 mb-1">Velocity (km/s)</div>
        <div className="grid grid-cols-3 gap-2">
          {(['X', 'Y', 'Z'] as const).map((a, i) => (
            <input key={a} aria-label={'Velocity ' + a} placeholder={a} className={inputCls} value={f.vel[i]} inputMode="decimal" onChange={(e) => { const p = [...f.vel] as Form['vel']; p[i] = e.target.value; up({ vel: p }); }} />
          ))}
        </div>
      </div>
    </div>
  );
}

