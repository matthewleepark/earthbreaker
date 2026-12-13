// Run with: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BLAST_THRESHOLDS,
  HEAT_THRESHOLDS,
  atmosphericEntry,
  blastRadiusM,
  craterFor,
  impactEnergyMt,
  impactSeismicMagnitude,
  thermalRadiusM,
} from "../src/disasters/meteor/scaling.ts";

test("Chelyabinsk 2013: a ~19 m stony body at 19 km/s, 18° bursts high in the air (real: ~27–30 km)", () => {
  const e = atmosphericEntry({ diameterM: 19, speedMs: 19_000, angleDeg: 18, densityKgM3: 3300 });
  assert.ok(e.airburstM !== undefined, "should airburst");
  assert.ok(e.airburstM! > 20_000 && e.airburstM! < 40_000, `${(e.airburstM! / 1000).toFixed(1)} km`);
  // Real yield was about 0.4–0.5 Mt.
  assert.ok(e.energyMt > 0.2 && e.energyMt < 1, `${e.energyMt.toFixed(2)} Mt`);
});

test("Tunguska 1908: a ~60 m stony body at 15 km/s, 45° bursts a few km up (real: ~5–10 km)", () => {
  const e = atmosphericEntry({ diameterM: 60, speedMs: 15_000, angleDeg: 45, densityKgM3: 3000 });
  assert.ok(e.airburstM !== undefined && e.airburstM > 2000 && e.airburstM < 12_000, `${e.airburstM} m`);
  // Trees were flattened over ~2,000 km², about 25 km out: roughly 1–3 psi.
  const r = blastRadiusM(e.energyMt, BLAST_THRESHOLDS.windows, e.airburstM);
  assert.ok(r > 12_000 && r < 45_000, `1 psi at ${(r / 1000).toFixed(0)} km`);
});

test("Meteor Crater's iron body is strong enough to reach the ground", () => {
  const e = atmosphericEntry({ diameterM: 50, speedMs: 12_800, angleDeg: 45, densityKgM3: 7800 });
  assert.equal(e.airburstM, undefined);
  assert.ok(e.speedMs > 8000 && e.speedMs <= 12_800, `${e.speedMs.toFixed(0)} m/s`);
});

test("a 150 m stony body breaks up but reaches the ground with most of its speed", () => {
  const e = atmosphericEntry({ diameterM: 150, speedMs: 20_000, angleDeg: 45, densityKgM3: 3000 });
  assert.equal(e.airburstM, undefined);
  assert.ok(e.breakupM! > 30_000, `breakup ${e.breakupM}`);
  assert.ok(e.speedMs > 12_000 && e.speedMs < 20_000, `${e.speedMs.toFixed(0)} m/s`);
});

test("blast and heat radii grow with energy and are ordered sensibly", () => {
  const r20 = blastRadiusM(100, BLAST_THRESHOLDS.concrete);
  const r5 = blastRadiusM(100, BLAST_THRESHOLDS.houses);
  const r1 = blastRadiusM(100, BLAST_THRESHOLDS.windows);
  assert.ok(r20 < r5 && r5 < r1);
  // 1 Mt surface burst: 5 psi at roughly 4–6 km (Glasstone & Dolan).
  const one = blastRadiusM(1, BLAST_THRESHOLDS.houses);
  assert.ok(one > 3000 && one < 7000, `${one.toFixed(0)} m`);
  assert.ok(thermalRadiusM(10, HEAT_THRESHOLDS.dryFuelIgnites) > thermalRadiusM(1, HEAT_THRESHOLDS.dryFuelIgnites));
  // Bigger impacts shake harder: Chicxulub-scale (1e8 Mt) is around magnitude 10.
  assert.ok(Math.abs(impactSeismicMagnitude(1e8) - 10) < 1);
});

test("Meteor Crater, Arizona: a ~50 m iron body at ~12.8 km/s makes a crater around 1.2 km wide", () => {
  const c = craterFor({ diameterM: 50, speedMs: 12_800, angleDeg: 45, densityKgM3: 7800 });
  // The real crater is 1.19 km; these scaling laws are good to tens of percent.
  assert.ok(c.diameterM > 900 && c.diameterM < 2000, `${c.diameterM.toFixed(0)} m`);
  assert.equal(c.complex, false);
  assert.ok(c.depthM > 150 && c.depthM < 400, `depth ${c.depthM.toFixed(0)} m (real: ~170 m)`);
  assert.ok(c.rimM > 20 && c.rimM < 80, `rim ${c.rimM.toFixed(0)} m (real: ~45 m)`);
});

test("bigger, faster and steeper impacts make bigger craters", () => {
  const base = { diameterM: 200, speedMs: 20_000, angleDeg: 45, densityKgM3: 3000 };
  const d = craterFor(base).diameterM;
  assert.ok(craterFor({ ...base, diameterM: 400 }).diameterM > d);
  assert.ok(craterFor({ ...base, speedMs: 30_000 }).diameterM > d);
  assert.ok(craterFor({ ...base, angleDeg: 90 }).diameterM > d);
});

test("large craters are complex and relatively shallow", () => {
  const c = craterFor({ diameterM: 1000, speedMs: 20_000, angleDeg: 45, densityKgM3: 3000 });
  assert.equal(c.complex, true);
  assert.ok(c.depthM / c.diameterM < 0.1, `depth/diameter ${(c.depthM / c.diameterM).toFixed(2)}`);
});

test("energy: a 100 m stony body at 20 km/s is on the order of 100 megatons", () => {
  const e = impactEnergyMt({ diameterM: 100, speedMs: 20_000, angleDeg: 45, densityKgM3: 3000 });
  assert.ok(e > 50 && e < 150, `${e.toFixed(0)} Mt`);
});
