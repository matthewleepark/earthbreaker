// Impact crater size and energy, from the scaling relations in
// Collins, Melosh & Marcus (2005), "Earth Impact Effects Program",
// Meteoritics & Planetary Science 40(6), 817–840. These are estimates for a
// solid impactor reaching the ground; small stony bodies (under ~50 m) usually
// break up in the air instead (like Tunguska), which isn't modelled.
// No imports, so it can be tested on its own with Node.

const G = 9.81;
const TARGET_DENSITY = 2500; // kg/m³, typical crustal rock
/** On Earth, final craters wider than this become complex (central peaks, terraces). */
const COMPLEX_THRESHOLD_M = 3200;
const MEGATON_J = 4.184e15;

export interface Impactor {
  diameterM: number;
  speedMs: number;
  /** Angle above the horizon, degrees (90 = straight down). */
  angleDeg: number;
  densityKgM3: number;
}

export interface Crater {
  /** Final rim-to-rim diameter, metres. */
  diameterM: number;
  /** Floor depth below the rim, metres. */
  depthM: number;
  /** Rim height above the surrounding ground, metres. */
  rimM: number;
  complex: boolean;
}

export function impactEnergyMt({ diameterM, speedMs, densityKgM3 }: Impactor): number {
  const mass = densityKgM3 * (Math.PI / 6) * diameterM ** 3;
  return (0.5 * mass * speedMs ** 2) / MEGATON_J;
}

export function craterFor(i: Impactor): Crater {
  const sinAngle = Math.sin((i.angleDeg * Math.PI) / 180);
  // Transient crater (eq. 21).
  const transient =
    1.161 *
    Math.cbrt(i.densityKgM3 / TARGET_DENSITY) *
    i.diameterM ** 0.78 *
    i.speedMs ** 0.44 *
    G ** -0.22 *
    Math.cbrt(sinAngle);
  let diameterM = 1.25 * transient; // simple crater (eq. 22)
  let depthM = 0.2 * diameterM;
  const complex = diameterM > COMPLEX_THRESHOLD_M;
  if (complex) {
    diameterM = (1.17 * transient ** 1.13) / COMPLEX_THRESHOLD_M ** 0.13; // eq. 27
    depthM = 0.4 * (diameterM / 1000) ** 0.3 * 1000; // eq. 28, in km
  }
  const rimM = (0.07 * transient ** 4) / diameterM ** 3; // eq. 24
  return { diameterM, depthM, rimM, complex };
}

// ---------------------------------------------------------------------------
// Atmospheric entry (Collins et al. 2005, section 3, eqs. 8–20). The air
// slows the body; ram pressure grows until it exceeds the rock's strength and
// it breaks up, then the fragments spread into a "pancake" that brakes hard.
// If the pancake grows to 7 times its first width before reaching the ground,
// the energy is released in the air (an airburst, like Tunguska in 1908 or
// Chelyabinsk in 2013) and no crater forms.

/** Scale height of the atmosphere, metres. */
const SCALE_HEIGHT_M = 8000;
/** Air density at the surface, kg/m³. */
const SURFACE_AIR = 1;
const DRAG = 2;
/** The pancake factor at which the spreading fragments count as an airburst. */
const PANCAKE = 7;

export interface Entry {
  /** Altitude where it breaks apart, metres; undefined if it stays whole to the ground. */
  breakupM?: number;
  /** Altitude of the airburst, metres; undefined if it reaches the ground. */
  airburstM?: number;
  /** Speed when it reaches the ground (or at the airburst), m/s. */
  speedMs: number;
  /** Kinetic energy left at that point, megatons of TNT. */
  energyMt: number;
}

const airAt = (z: number) => SURFACE_AIR * Math.exp(-z / SCALE_HEIGHT_M);

export function atmosphericEntry(i: Impactor): Entry {
  const L0 = i.diameterM;
  const v0 = i.speedMs;
  const rho = i.densityKgM3;
  const sin = Math.sin((Math.max(5, i.angleDeg) * Math.PI) / 180);
  const mass = rho * (Math.PI / 6) * L0 ** 3;
  const energyAt = (v: number) => (0.5 * mass * v * v) / MEGATON_J;
  // Speed after ordinary drag down to altitude z (eq. 8).
  const dragSpeed = (z: number) => v0 * Math.exp((-3 * airAt(z) * DRAG * SCALE_HEIGHT_M) / (4 * rho * L0 * sin));

  // Yield strength from density (eq. 10) and the breakup test (eq. 9).
  const strength = 10 ** (2.107 + 0.0624 * Math.sqrt(rho));
  const If = (4.07 * DRAG * SCALE_HEIGHT_M * strength) / (rho * L0 * v0 * v0 * sin);
  if (If >= 1) {
    const v = dragSpeed(0);
    return { speedMs: v, energyMt: energyAt(v) };
  }

  // Breakup altitude (eq. 11) and the speed there.
  const zStar = Math.max(
    0,
    -SCALE_HEIGHT_M * (Math.log(strength / (SURFACE_AIR * v0 * v0)) + 1.308 - 0.314 * If - 1.303 * Math.sqrt(1 - If)),
  );
  const vStar = dragSpeed(zStar);
  // How quickly the fragments spread (eq. 13), and the airburst altitude (eq. 18).
  const l = L0 * sin * Math.sqrt(rho / (DRAG * airAt(zStar)));
  const zBurst = zStar - 2 * SCALE_HEIGHT_M * Math.log(1 + (l / (2 * SCALE_HEIGHT_M)) * Math.sqrt(PANCAKE ** 2 - 1));
  if (zBurst > 0) {
    // Most of the energy is released at the burst; the speed there is
    // integrated the same way as below.
    const v = pancakeSpeed(zBurst);
    return { breakupM: zStar, airburstM: zBurst, speedMs: v, energyMt: energyAt(vStar) };
  }
  const v = pancakeSpeed(0);
  return { breakupM: zStar, speedMs: v, energyMt: energyAt(v) };

  // Speed of the spreading fragments at altitude z below the breakup
  // (eqs. 17 and 19), integrated numerically.
  function pancakeSpeed(z: number): number {
    const steps = 400;
    const dz = (zStar - z) / steps;
    let integral = 0;
    for (let k = 0; k < steps; k++) {
      const zz = zStar - (k + 0.5) * dz;
      const grow = Math.exp((zStar - zz) / (2 * SCALE_HEIGHT_M)) - 1;
      const L = Math.min(PANCAKE * L0, L0 * Math.sqrt(1 + ((2 * SCALE_HEIGHT_M) / l) ** 2 * grow * grow));
      integral += Math.exp((zStar - zz) / SCALE_HEIGHT_M) * L * L * dz;
    }
    return vStar * Math.exp((-0.75 * DRAG * airAt(zStar) * integral) / (rho * L0 ** 3 * sin));
  }
}

// ---------------------------------------------------------------------------
// Effects on the ground (Collins et al. 2005, sections 5–8).

/** Moment magnitude of the ground shaking from an impact (eq. 40, seismic efficiency 1e-4). */
export function impactSeismicMagnitude(energyMt: number): number {
  return 0.67 * Math.log10(energyMt * MEGATON_J) - 5.87;
}

/**
 * Peak blast overpressure in pascals at `distanceM` from a surface burst
 * (eq. 54, scaled from a 1 kiloton explosion). For an airburst, pass the
 * slant distance from the burst point: a simplification of the paper's
 * airburst treatment that is close for points not right underneath.
 */
export function overpressurePa(energyMt: number, distanceM: number): number {
  const scaled = distanceM / Math.cbrt(energyMt * 1000);
  const px = 75_000;
  const rx = 290;
  return ((px * rx) / (4 * scaled)) * (1 + 3 * (rx / scaled) ** 1.3);
}

/** Distance (along the ground) where overpressure drops to `pa`, for a burst `burstHeightM` up. */
export function blastRadiusM(energyMt: number, pa: number, burstHeightM = 0): number {
  let lo = 1;
  let hi = 5_000_000;
  for (let k = 0; k < 80; k++) {
    const mid = Math.sqrt(lo * hi);
    if (overpressurePa(energyMt, mid) > pa) lo = mid;
    else hi = mid;
  }
  return Math.sqrt(Math.max(0, lo * lo - burstHeightM * burstHeightM));
}

/** Pressures where damage happens (Glasstone & Dolan 1977, as tabulated by Collins et al.). */
export const BLAST_THRESHOLDS = {
  /** 20 psi: reinforced concrete buildings destroyed. */
  concrete: 138_000,
  /** 5 psi: most houses collapse. */
  houses: 34_500,
  /** 1 psi: windows shatter. */
  windows: 6_900,
} as const;

/**
 * Distance at which the fireball's heat delivers `thresholdMJ1Mt` (the
 * threshold for a 1 megaton blast; it scales as energy^(1/6) because bigger
 * blasts heat for longer, eqs. 33–36). Luminous efficiency 3e-3. Ignores the
 * Earth's curvature, so it's only good to a few hundred kilometres.
 */
export function thermalRadiusM(energyMt: number, thresholdMJ1Mt: number): number {
  const E = energyMt * MEGATON_J;
  const flux = thresholdMJ1Mt * 1e6 * energyMt ** (1 / 6);
  return Math.sqrt((3e-3 * E) / (2 * Math.PI * flux));
}

/** Heat thresholds for a 1 Mt blast, MJ/m² (Glasstone & Dolan, via Collins et al. table). */
export const HEAT_THRESHOLDS = {
  /** Newspaper and dry leaves catch fire. */
  dryFuelIgnites: 0.33,
  /** Third-degree burns on exposed skin. */
  thirdDegreeBurns: 0.42,
} as const;
