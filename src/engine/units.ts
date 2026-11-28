// Unit system: length = AU, mass = solar masses, time = Julian years.
// In these units Newton's constant is G = 4π² AU³ M☉⁻¹ yr⁻².

export const G = 4 * Math.PI * Math.PI;
export const AU_KM = 149597870.7;
export const YEAR_S = 365.25 * 86400;
export const KMS_PER_AUYR = AU_KM / YEAR_S; // 4.74047 km/s per AU/yr
export const C_KMS = 299792.458;
export const C_AUYR = C_KMS / KMS_PER_AUYR; // speed of light in AU/yr
export const MSUN_KG = 1.98847e30;
export const MEARTH_KG = 5.9722e24;
export const MEARTH = MEARTH_KG / MSUN_KG;
export const RSUN_KM = 695700;
export const REARTH_KM = 6371;
export const RS_PER_MSUN_KM = 2.95325; // Rs = 2GM/c² for 1 M☉
export const LSUN_W = 3.828e26;
export const TSUN_K = 5772;

/** Horizon radius is drawn with a fixed visual exaggeration (AU per km of Schwarzschild radius). */
export const BH_VIS_AU_PER_KM = 1.5e-3;
export const BH_EXAGGERATION = BH_VIS_AU_PER_KM * AU_KM; // visual size / true size

export type Kind = 'star' | 'planet' | 'asteroid' | 'comet' | 'blackhole';
export const KIND_CODE: Record<Kind, number> = { star: 0, planet: 1, asteroid: 2, comet: 3, blackhole: 4 };
export const CODE_KIND: Kind[] = ['star', 'planet', 'asteroid', 'comet', 'blackhole'];

export const schwarzschildKm = (mSun: number) => RS_PER_MSUN_KM * mSun;
export const bhVisRadius = (mSun: number) => schwarzschildKm(mSun) * BH_VIS_AU_PER_KM;

/** Compressed (not-to-scale) drawing/collision radius in AU for each object class. */
export function visRadius(kind: Kind, radiusKm: number, mSun = 1): number {
  switch (kind) {
    case 'star':
      return 0.045 * Math.pow(Math.max(radiusKm, 1) / RSUN_KM, 0.6);
    case 'planet':
      return 0.01 * Math.pow(Math.max(radiusKm, 1) / REARTH_KM, 0.5);
    case 'asteroid':
      return 0.0025 * Math.pow(Math.max(radiusKm, 0.01) / 100, 0.5);
    case 'comet':
      return 0.0022 * Math.pow(Math.max(radiusKm, 0.01) / 5, 0.5);
    case 'blackhole':
      return bhVisRadius(mSun);
  }
}
export function invVisRadius(kind: Kind, vis: number, mSun = 1): number {
  switch (kind) {
    case 'star':
      return RSUN_KM * Math.pow(vis / 0.045, 1 / 0.6);
    case 'planet':
      return REARTH_KM * Math.pow(vis / 0.01, 2);
    case 'asteroid':
      return 100 * Math.pow(vis / 0.0025, 2);
    case 'comet':
      return 5 * Math.pow(vis / 0.0022, 2);
    case 'blackhole':
      return schwarzschildKm(mSun);
  }
}

/** Main-sequence mass–luminosity relation (piecewise, in solar units). */
export function starLuminosity(m: number): number {
  if (m < 0.43) return 0.23 * Math.pow(m, 2.3);
  if (m < 2) return Math.pow(m, 4);
  if (m < 55) return 1.4 * Math.pow(m, 3.5);
  return 32000 * m;
}
export function starRadiusKmFromMass(m: number): number {
  return RSUN_KM * (m < 1 ? Math.pow(m, 0.8) : Math.pow(m, 0.57));
}
/** Stefan–Boltzmann: T = T☉ (L/R²)^¼ */
export function starTempK(m: number, radiusKm: number): number {
  const L = starLuminosity(m);
  const R = radiusKm / RSUN_KM;
  return TSUN_K * Math.pow(L / (R * R), 0.25);
}
/** Approximate blackbody colour (linear RGB 0..1). Tanner Helland fit. */
export function kelvinToRGB(tK: number): [number, number, number] {
  const t = Math.min(Math.max(tK, 1000), 40000) / 100;
  const r = t <= 66 ? 1 : Math.min(Math.max(1.292936 * Math.pow(t - 60, -0.1332047592), 0), 1);
  const g =
    t <= 66
      ? Math.min(Math.max(0.390081579 * Math.log(t) - 0.631841444, 0), 1)
      : Math.min(Math.max(1.129890861 * Math.pow(t - 60, -0.0755148492), 0), 1);
  const b = t >= 66 ? 1 : t <= 19 ? 0 : Math.min(Math.max(0.543206789 * Math.log(t - 10) - 1.196254089, 0), 1);
  return [Math.pow(r, 2.2), Math.pow(g, 2.2), Math.pow(b, 2.2)];
}

/** Hawking temperature in kelvin. */
export const hawkingK = (mSun: number) => 6.169e-8 / mSun;
/** Eddington luminosity in watts. */
export const eddingtonW = (mSun: number) => 1.26e31 * mSun;

// ---------------- Formatting ----------------
const SUP = '⁰¹²³⁴⁵⁶⁷⁸⁹⁻';
function sup(n: number): string {
  return String(n)
    .split('')
    .map((c) => (c === '-' ? SUP[10] : SUP[+c]))
    .join('');
}
export function sci(x: number, digits = 3): string {
  if (!isFinite(x)) return '∞';
  if (x === 0) return '0';
  const e = Math.floor(Math.log10(Math.abs(x)));
  if (e > -3 && e < 4) return Number(x.toPrecision(digits)).toString();
  const m = x / Math.pow(10, e);
  return `${m.toFixed(digits - 1)}×10${sup(e)}`;
}
export function fmtMass(mSun: number): string {
  const kg = mSun * MSUN_KG;
  const parts = [`${sci(kg)} kg`];
  if (mSun >= 0.01) parts.push(`${sci(mSun)} M☉`);
  else if (mSun * MSUN_KG > 1e22) parts.push(`${sci(mSun / MEARTH)} M⊕`);
  return parts.join(' · ');
}
export function fmtDist(au: number): string {
  const a = Math.abs(au);
  if (a >= 0.02) return `${sci(au)} AU`;
  return `${sci(au * AU_KM)} km`;
}
export function fmtSpeed(auyr: number): string {
  const k = auyr * KMS_PER_AUYR;
  return `${sci(k)} km/s`;
}
export function fmtTime(yr: number): string {
  const a = Math.abs(yr);
  if (!isFinite(yr)) return '—';
  if (a >= 1e6) return `${sci(yr / 1e6)} Myr`;
  if (a >= 1e3) return `${sci(yr / 1e3)} kyr`;
  if (a >= 0.5) return `${sci(yr)} yr`;
  if (a * 365.25 >= 1) return `${sci(yr * 365.25)} d`;
  return `${sci(yr * 8766)} h`;
}
export function fmtRadius(kind: Kind, km: number): string {
  if (kind === 'star') return `${sci(km / RSUN_KM)} R☉ (${sci(km)} km)`;
  if (kind === 'planet') return `${sci(km / REARTH_KM)} R⊕ (${sci(km)} km)`;
  return `${sci(km)} km`;
}
