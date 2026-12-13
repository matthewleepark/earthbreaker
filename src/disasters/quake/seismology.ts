// Earthquake science from published relations. Each function cites its
// source. These are the same kinds of empirical relations the USGS uses for
// quick estimates (ShakeMap, "Did You Feel It?", aftershock forecasts); real
// shaking also depends on local soil, the fault's exact geometry and which
// way the rupture ran, so treat the numbers as typical, not exact.
// No imports, so it can be tested on its own with Node.

/** Wave speeds in the upper crust, km/s. */
export const P_WAVE_KMS = 6.0;
export const S_WAVE_KMS = 3.5;
/** Rupture front speed, typically ~0.8 of the shear-wave speed. */
export const RUPTURE_KMS = 2.8;

/** Seismic energy radiated, joules (Gutenberg–Richter energy relation, log E = 1.5 M + 4.8). */
export function seismicEnergyJ(mw: number): number {
  return 10 ** (1.5 * mw + 4.8);
}

/** Seismic moment, N·m (Hanks & Kanamori 1979). */
export function seismicMomentNm(mw: number): number {
  return 10 ** (1.5 * mw + 9.1);
}

/**
 * Fault size from magnitude, all slip types (Wells & Coppersmith 1994,
 * table 2A): subsurface rupture length, down-dip width and average slip.
 */
export function faultSize(mw: number): { lengthKm: number; widthKm: number; slipM: number; surfaceRuptureKm: number } {
  return {
    lengthKm: 10 ** (-2.44 + 0.59 * mw),
    widthKm: 10 ** (-1.01 + 0.32 * mw),
    slipM: 10 ** (-4.8 + 0.69 * mw),
    surfaceRuptureKm: 10 ** (-3.22 + 0.69 * mw),
  };
}

export type Crust = "active" | "stable";

/** Atkinson & Wald (2007) intensity coefficients: California (active) and central/eastern US (stable). */
const AW07 = {
  active: { c1: 12.27, c2: 2.27, c3: 0.1304, c4: -1.3, c5: -0.000707, c6: 1.95, c7: -0.577, h: 14, rt: 30 },
  stable: { c1: 11.72, c2: 2.36, c3: 0.1155, c4: -0.44, c5: -0.002044, c6: 2.31, c7: -0.479, h: 17, rt: 80 },
} as const;

/**
 * Modified Mercalli intensity at `distanceKm` from the rupture (Atkinson &
 * Wald 2007, the "Did You Feel It?" relation). Stable continental crust
 * carries shaking much farther, which is why the 1811–12 New Madrid quakes
 * rang church bells in Boston.
 */
export function intensityAt(mw: number, distanceKm: number, crust: Crust = "active"): number {
  const c = AW07[crust];
  const R = Math.sqrt(distanceKm * distanceKm + c.h * c.h);
  const logR = Math.log10(R);
  const B = R <= c.rt ? 0 : Math.log10(R / c.rt);
  const m = mw - 6;
  const mmi = c.c1 + c.c2 * m + c.c3 * m * m + c.c4 * logR + c.c5 * R + c.c6 * B + c.c7 * mw * logR;
  return Math.max(1, Math.min(12, mmi));
}

/**
 * Peak ground acceleration (as a fraction of g) that goes with an intensity
 * (Worden et al. 2012, inverted).
 */
export function pgaFromIntensity(mmi: number): number {
  const logPga = mmi <= 4.22 ? (mmi - 1.78) / 1.55 : (mmi + 1.6) / 3.7;
  return 10 ** logPga / 981;
}

/** Roman numerals for intensities, the way ShakeMap shows them. */
export function roman(mmi: number): string {
  const n = Math.max(1, Math.min(12, Math.round(mmi)));
  return ["I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X", "XI", "XII"][n - 1];
}

/** USGS ShakeMap's "perceived shaking" words for an intensity. */
export function shakingWord(mmi: number): string {
  if (mmi < 2) return "Not felt";
  if (mmi < 4) return "Weak";
  if (mmi < 5) return "Light";
  if (mmi < 6) return "Moderate";
  if (mmi < 7) return "Strong";
  if (mmi < 8) return "Very strong";
  if (mmi < 9) return "Severe";
  if (mmi < 10) return "Violent";
  return "Extreme";
}

/** ShakeMap's intensity colour scale (RGB 0–255). */
export function shakeMapColour(mmi: number): [number, number, number] {
  const stops: Array<[number, [number, number, number]]> = [
    [1, [255, 255, 255]],
    [2.5, [191, 204, 255]],
    [4, [160, 230, 255]],
    [5, [128, 255, 255]],
    [6, [122, 255, 147]],
    [7, [255, 255, 0]],
    [8, [255, 200, 0]],
    [9, [255, 145, 0]],
    [10, [255, 0, 0]],
    [12, [200, 0, 0]],
  ];
  if (mmi <= stops[0][0]) return stops[0][1];
  for (let k = 1; k < stops.length; k++) {
    const [m1, c1] = stops[k];
    const [m0, c0] = stops[k - 1];
    if (mmi <= m1) {
      const t = (mmi - m0) / (m1 - m0);
      return [c0[0] + (c1[0] - c0[0]) * t, c0[1] + (c1[1] - c0[1]) * t, c0[2] + (c1[2] - c0[2]) * t];
    }
  }
  return stops[stops.length - 1][1];
}

/** How long strong shaking lasts at a place, seconds: the rupture's own duration plus a spread that grows with distance. */
export function shakingDurationS(mw: number, distanceKm: number): number {
  const rupture = faultSize(mw).lengthKm / RUPTURE_KMS / 2;
  return Math.max(3, rupture + 0.08 * distanceKm + 2);
}

/**
 * Chance a building is heavily damaged or collapses at a given shaking
 * level: lognormal fragility curves in peak ground acceleration, the form
 * HAZUS uses. The medians are representative values for mixed building
 * stock, not a survey of the real buildings; `code` is the era of
 * earthquake-resistant design (0 none, 1 moderate, 2 modern).
 */
export function damageChance(pgaG: number, heightM: number, code: number): { heavy: number; collapse: number } {
  // Mid-rise buildings resonate with typical strong shaking the most.
  const tall = heightM > 30 ? 1.1 : heightM > 10 ? 0.85 : 1;
  const design = [0.45, 1, 1.7][Math.max(0, Math.min(2, Math.round(code)))];
  const heavyMedian = 0.45 * tall * design;
  const collapseMedian = 0.95 * tall * design;
  return { heavy: lognormalCdf(pgaG, heavyMedian, 0.6), collapse: lognormalCdf(pgaG, collapseMedian, 0.6) };
}

function lognormalCdf(x: number, median: number, beta: number): number {
  if (x <= 0) return 0;
  return 0.5 * (1 + erf(Math.log(x / median) / (beta * Math.SQRT2)));
}

/** Abramowitz & Stegun 7.1.26, accurate to about 1e-7. */
function erf(x: number): number {
  const s = Math.sign(x);
  const a = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * a);
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-a * a);
  return s * y;
}

/**
 * Expected number of aftershocks of magnitude `minMag` or more between
 * `fromDays` and `toDays` after a mainshock (Reasenberg & Jones 1989, with
 * their generic California values a = −1.67, b = 0.91, p = 1.08, c = 0.05).
 */
export function expectedAftershocks(mainMag: number, minMag: number, fromDays: number, toDays: number): number {
  const a = -1.67;
  const b = 0.91;
  const p = 1.08;
  const c = 0.05;
  const rate = 10 ** (a + b * (mainMag - minMag));
  const integral = ((toDays + c) ** (1 - p) - (fromDays + c) ** (1 - p)) / (1 - p);
  return rate * integral;
}

/** Chance of at least one such aftershock in that window (Poisson). */
export function aftershockChance(mainMag: number, minMag: number, fromDays: number, toDays: number): number {
  return 1 - Math.exp(-expectedAftershocks(mainMag, minMag, fromDays, toDays));
}

/**
 * A random aftershock magnitude from the Gutenberg–Richter law (b = 1),
 * between `minMag` and Båth's law's typical largest aftershock (mainshock − 1.2).
 */
export function sampleAftershockMag(mainMag: number, minMag: number, u: number): number {
  const max = mainMag - 1.2;
  if (max <= minMag) return minMag;
  const span = 1 - 10 ** -(max - minMag);
  return minMag - Math.log10(1 - u * span);
}
