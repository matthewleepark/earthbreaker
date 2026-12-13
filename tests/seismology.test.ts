// Run with: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  aftershockChance,
  damageChance,
  expectedAftershocks,
  faultSize,
  intensityAt,
  pgaFromIntensity,
  sampleAftershockMag,
  seismicEnergyJ,
} from "../src/disasters/quake/seismology.ts";

test("fault size: a magnitude 7 ruptures a few tens of km with metres of slip", () => {
  const f = faultSize(7);
  assert.ok(f.lengthKm > 30 && f.lengthKm < 80, `${f.lengthKm.toFixed(0)} km`);
  assert.ok(f.slipM > 0.5 && f.slipM < 3, `${f.slipM.toFixed(1)} m`);
  // 2023 Türkiye M7.8 ruptured ~300 km; the relation gives the typical length, ~100–200 km.
  assert.ok(faultSize(7.8).lengthKm > 100);
});

test("Northridge 1994 (M6.7, active crust): near the fault the shaking is severe, VIII–IX", () => {
  const mmi = intensityAt(6.7, 5, "active");
  assert.ok(mmi > 7.5 && mmi < 9.8, mmi.toFixed(1));
});

test("intensity falls with distance, and travels farther in stable crust", () => {
  assert.ok(intensityAt(7, 10) > intensityAt(7, 100));
  assert.ok(intensityAt(7, 300, "stable") > intensityAt(7, 300, "active"));
  // A M7 is still felt (III+) 200 km away.
  assert.ok(intensityAt(7, 200) > 3);
});

test("ground acceleration matches intensity (Worden et al. 2012)", () => {
  // Intensity VIII goes with roughly 0.3–0.5 g; IV with ~0.01–0.03 g.
  const viii = pgaFromIntensity(8);
  assert.ok(viii > 0.25 && viii < 0.6, viii.toFixed(2));
  const iv = pgaFromIntensity(4);
  assert.ok(iv > 0.005 && iv < 0.04, iv.toFixed(3));
});

test("damage: older buildings fail at lower shaking than modern ones", () => {
  const old = damageChance(0.5, 8, 0);
  const modern = damageChance(0.5, 8, 2);
  assert.ok(old.collapse > modern.collapse);
  assert.ok(old.heavy >= old.collapse);
  assert.ok(damageChance(0.02, 8, 0).collapse < 0.01);
});

test("aftershocks (Reasenberg & Jones): a M7 is very likely followed by a M5 within a week", () => {
  assert.ok(aftershockChance(7, 5, 0, 7) > 0.8);
  assert.ok(expectedAftershocks(7, 3, 0, 7) > expectedAftershocks(7, 4, 0, 7));
  for (const u of [0, 0.3, 0.999]) {
    const m = sampleAftershockMag(7, 3, u);
    assert.ok(m >= 3 && m <= 5.8 + 1e-9, String(m));
  }
});

test("energy: each whole magnitude is about 32 times the energy", () => {
  const ratio = seismicEnergyJ(7) / seismicEnergyJ(6);
  assert.ok(Math.abs(ratio - 31.6) < 0.5);
});
