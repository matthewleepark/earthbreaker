import {
  BillboardCollection,
  Cartesian3,
  Color,
  ColorMaterialProperty,
  CustomDataSource,
  Rectangle,
  type Billboard,
} from "cesium";
import type { DisasterContext, DisasterDefinition, DisasterInstance, DisasterStatus, Metric, Params, Site } from "../types";
import { seededRandom } from "../random";
import { gridHeight, loadGround } from "../terrainGrid";
import { GridOverlay } from "../gridOverlay";
import { BuildingFires, type Hazard } from "../buildingFires";
import { ashPuffTexture } from "../volcano/textures";
import {
  P_WAVE_KMS,
  RUPTURE_KMS,
  S_WAVE_KMS,
  aftershockChance,
  damageChance,
  expectedAftershocks,
  faultSize,
  intensityAt,
  pgaFromIntensity,
  roman,
  sampleAftershockMag,
  seismicEnergyJ,
  shakeMapColour,
  shakingDurationS,
  shakingWord,
  type Crust,
} from "./seismology";

const GRID = 192;
const REPAINT_MS = 100;
/** Seconds the first day of aftershocks is compressed into. */
const AFTERSHOCK_WINDOW_S = 24;
const MAX_SHOWN_AFTERSHOCKS = 9;
const DUST_POOL = 260;
/** Hiroshima bomb, joules (about 15 kilotons of TNT). */
const HIROSHIMA_J = 6.3e13;
const CRUST_LABELS = ["Active plate boundary", "Stable interior"];
const CODE_LABELS = ["None (older, unreinforced)", "Moderate", "Modern"];

export const earthquake: DisasterDefinition = {
  id: "earthquake",
  name: "Earthquake",
  category: "Geological",
  siteLabel: "Epicentre",
  siteNote: {
    title: "Scenario earthquake.",
    text: "Shaking, fault size and aftershocks come from published USGS-style relations; real shaking also depends on soil and the fault's exact geometry. Seismic waves travel at real speed at 1×.",
  },
  available: true,
  description:
    "A fault ruptures under the chosen point. P and S waves race outward at their real speeds, the ground lights up with a ShakeMap-style intensity map, buildings crack and collapse where the shaking beats them, fires break out, and aftershocks follow.",
  params: [
    { key: "magnitude", label: "Magnitude", min: 4, max: 9.5, step: 0.1, unit: " Mw", hint: "Each step of 1 releases about 32 times the energy" },
    { key: "depth", label: "Depth", min: 2, max: 150, step: 1, unit: " km", hint: "Shallow quakes shake the surface hardest" },
    { key: "strike", label: "Fault direction", min: 0, max: 165, step: 15, unit: "°", hint: "Compass bearing the fault runs along" },
    {
      key: "crust", label: "Crust", min: 0, max: 1, step: 1, labels: CRUST_LABELS,
      hint: "Stable crust (eastern US, Australia) carries shaking much farther",
    },
    {
      key: "code", label: "Building codes", min: 0, max: 2, step: 1, labels: CODE_LABELS,
      hint: "How earthquake-resistant the buildings are",
    },
  ],
  defaults: { magnitude: 7, depth: 12, strike: 45, crust: 0, code: 1 },
  create: createEarthquake,
};

interface Aftershock {
  at: number;
  mag: number;
  e: number;
  n: number;
  depthKm: number;
  feltM: number;
  sounded: boolean;
}

interface Dust {
  billboard: Billboard;
  position: Cartesian3;
  age: number;
  life: number;
  rise: number;
  alive: boolean;
}

async function createEarthquake(ctx: DisasterContext, site: Site, params: Params, seed: number): Promise<DisasterInstance> {
  const { viewer, sound, perf } = ctx;
  const rng = seededRandom(seed);
  const mw = params.magnitude;
  const depthKm = params.depth;
  const crust: Crust = params.crust >= 1 ? "stable" : "active";
  const code = params.code;
  const fault = faultSize(mw);
  const lengthM = fault.lengthKm * 1000;
  // Top of the rupture: the fault plane spans its width around the
  // hypocentre, so a big shallow quake breaks the surface.
  const topKm = Math.max(0, depthKm - fault.widthKm * 0.4);
  const surfaceBreak = topKm < 1 && mw >= 6;
  const strikeRad = (params.strike * Math.PI) / 180;
  const alongE = Math.sin(strikeRad);
  const alongN = Math.cos(strikeRad);
  const metresPerLon = 111_320 * Math.cos((site.lat * Math.PI) / 180);
  const toLonLat = (e: number, n: number) => ({ lon: site.lon + e / metresPerLon, lat: site.lat + n / 110_540 });

  // Shaking model at a point given in metres east/north of the epicentre.
  const ruptureGeometry = (e: number, n: number) => {
    const s = Math.max(-lengthM / 2, Math.min(lengthM / 2, e * alongE + n * alongN));
    const dh = Math.hypot(e - s * alongE, n - s * alongN) / 1000;
    return { s, distKm: Math.hypot(dh, topKm) };
  };
  const mainAt = (e: number, n: number) => {
    const { s, distKm } = ruptureGeometry(e, n);
    const hypoKm = Math.hypot(Math.hypot(e, n) / 1000, depthKm);
    const tP = hypoKm / P_WAVE_KMS;
    const tS = hypoKm / S_WAVE_KMS;
    // Strongest shaking comes from the nearest part of the fault, once the
    // rupture front has got there and its waves have arrived.
    const tStrong = Math.max(tS, Math.abs(s) / 1000 / RUPTURE_KMS + distKm / S_WAVE_KMS);
    return { mmi: intensityAt(mw, distKm, crust), tP, tS, tStrong, dur: shakingDurationS(mw, distKm) };
  };

  // How far out to model: to where shaking fades to "weak" (intensity III).
  const reachM = (level: number) => {
    let lo = 0;
    let hi = 1_500_000;
    for (let k = 0; k < 40; k++) {
      const mid = (lo + hi) / 2;
      if (intensityAt(mw, Math.hypot(mid / 1000, topKm), crust) > level) lo = mid;
      else hi = mid;
    }
    return lo;
  };
  const feltM = reachM(3);
  const damageM = reachM(6);
  const halfM = Math.min(400_000, Math.max(20_000, feltM * 0.85 + lengthM / 2));
  const cellM = (2 * halfM) / GRID;
  const dLat = halfM / 110_540;
  const dLon = halfM / metresPerLon;
  const rect = Rectangle.fromDegrees(site.lon - dLon, site.lat - dLat, site.lon + dLon, site.lat + dLat);

  // Per-cell shaking, worked out once.
  const cellE = new Float32Array(GRID * GRID);
  const cellN = new Float32Array(GRID * GRID);
  const mmi = new Float32Array(GRID * GRID);
  const tP = new Float32Array(GRID * GRID);
  const tS = new Float32Array(GRID * GRID);
  const tStrong = new Float32Array(GRID * GRID);
  const dur = new Float32Array(GRID * GRID);
  const onFault = new Float32Array(GRID * GRID);
  let edgeS = 0;
  for (let i = 0; i < mmi.length; i++) {
    const row = Math.floor(i / GRID);
    const col = i % GRID;
    const e = ((col + 0.5) / GRID - 0.5) * 2 * halfM;
    const n = (0.5 - (row + 0.5) / GRID) * 2 * halfM;
    cellE[i] = e;
    cellN[i] = n;
    const m = mainAt(e, n);
    mmi[i] = m.mmi;
    tP[i] = m.tP;
    tS[i] = m.tS;
    tStrong[i] = m.tStrong;
    dur[i] = m.dur;
    const { s } = ruptureGeometry(e, n);
    const off = Math.hypot(e - s * alongE, n - s * alongN);
    onFault[i] = off < cellM * 0.9 ? Math.abs(s) / 1000 / RUPTURE_KMS : -1;
    edgeS = Math.max(edgeS, m.tStrong + m.dur * 0.6);
  }
  const ruptureS = lengthM / 2 / 1000 / RUPTURE_KMS;
  const peakMmi = intensityAt(mw, topKm, crust);

  // Aftershocks over the first day, squeezed into a short window after the
  // main shaking has passed the epicentral area. Times follow Omori's law,
  // sizes the Gutenberg–Richter law, capped by Båth's law.
  const minShown = Math.max(3, Math.round((mw - 3) * 2) / 2);
  const dayCount = expectedAftershocks(mw, minShown, 0, 1);
  const shownCount = Math.min(MAX_SHOWN_AFTERSHOCKS, Math.round(dayCount));
  const afterStart = ruptureS + 10;
  const aftershocks: Aftershock[] = [];
  for (let k = 0; k < shownCount; k++) {
    // Inverse of the Omori CDF (p ≈ 1) over the first day.
    const c = 0.05;
    const u = rng();
    const tDay = c * ((1 / c + 1) ** u - 1);
    const along = (rng() - 0.5) * lengthM;
    const across = (rng() - 0.5) * fault.widthKm * 1000 * 0.6;
    const mag = sampleAftershockMag(mw, minShown, rng());
    const depth = Math.max(2, depthKm + (rng() - 0.5) * 10);
    aftershocks.push({
      at: afterStart + Math.min(1, tDay) * AFTERSHOCK_WINDOW_S,
      mag,
      e: along * alongE - across * alongN,
      n: along * alongN + across * alongE,
      depthKm: depth,
      feltM: 0,
      sounded: false,
    });
  }
  // The largest aftershock (Båth's law) is always among them when any are shown.
  if (aftershocks.length) aftershocks[Math.floor(rng() * aftershocks.length)].mag = Math.max(minShown, mw - 1.2);
  for (const a of aftershocks) {
    let lo = 0;
    let hi = 800_000;
    for (let k = 0; k < 30; k++) {
      const mid = (lo + hi) / 2;
      if (intensityAt(a.mag, Math.hypot(mid / 1000, a.depthKm), crust) > 3) lo = mid;
      else hi = mid;
    }
    a.feltM = lo;
  }
  aftershocks.sort((x, y) => x.at - y.at);
  const lastAfter = aftershocks.length ? aftershocks[aftershocks.length - 1].at + 12 : 0;
  const duration = Math.ceil(Math.max(edgeS + 6, lastAfter, afterStart + 8));

  const afterAt = (a: Aftershock, e: number, n: number) => {
    const hypoKm = Math.hypot(Math.hypot(e - a.e, n - a.n) / 1000, a.depthKm);
    const tSa = a.at + hypoKm / S_WAVE_KMS;
    return { mmi: intensityAt(a.mag, hypoKm, crust), tP: a.at + hypoKm / P_WAVE_KMS, tS: tSa, tStrong: tSa, dur: shakingDurationS(a.mag, hypoKm) };
  };

  /** Shaking strength over time at one place: 0 before the P wave, weak P shaking, then the S waves. */
  const envelope = (t: number, w: { tP: number; tS: number; tStrong: number; dur: number }) => {
    if (t < w.tP) return 0;
    if (t < w.tS) return 0.25;
    if (t < w.tStrong) return 0.55;
    if (t < w.tStrong + w.dur) return 1;
    return Math.exp(-(t - w.tStrong - w.dur) / (0.5 * w.dur + 2));
  };

  // Ground heights for the dust and the buildings' fallback height.
  let ground: Float32Array | undefined;
  let terrainNote = "";
  let destroyed = false;
  loadGround(ctx, rect, GRID, cellM).then((loaded) => {
    if (destroyed) return;
    ground = loaded.ground;
    terrainNote = loaded.note;
  });
  const groundAt = (e: number, n: number) => (ground && gridHeight(ground, GRID, cellM, e, n)) ?? site.heightM;

  const overlay = new GridOverlay(viewer.scene, GRID, rect, rng, false);
  overlay.show = false;

  // The fault: drawn piece by piece as the rupture front runs along it.
  const faultLines = new CustomDataSource("earthquake-fault");
  void viewer.dataSources.add(faultLines);
  const PIECES = 16;
  let piecesShown = 0;
  const faultColour = surfaceBreak ? Color.fromCssColorString("#ff2d14") : Color.fromCssColorString("#ff6a3d").withAlpha(0.6);
  const showFaultPieces = (elapsed: number) => {
    const reach = Math.min(lengthM / 2, elapsed * RUPTURE_KMS * 1000);
    const want = Math.min(PIECES, Math.ceil((reach / (lengthM / 2)) * PIECES));
    for (; piecesShown < want; piecesShown++) {
      const k = piecesShown;
      for (const sign of [1, -1]) {
        const a = (sign * (k * lengthM)) / 2 / PIECES;
        const b = (sign * ((k + 1) * lengthM)) / 2 / PIECES;
        const p = toLonLat(a * alongE, a * alongN);
        const q = toLonLat(b * alongE, b * alongN);
        faultLines.entities.add({
          polyline: {
            positions: Cartesian3.fromDegreesArray([p.lon, p.lat, q.lon, q.lat]),
            width: surfaceBreak ? 5 : 3,
            material: new ColorMaterialProperty(faultColour),
            clampToGround: true,
          },
        });
      }
    }
  };

  // Dust thrown up where strong shaking passes (landslides, collapsing
  // walls, loose ground).
  const dustBillboards = new BillboardCollection();
  viewer.scene.primitives.add(dustBillboards);
  const dust: Dust[] = [];
  for (let k = 0; k < DUST_POOL; k++) {
    const billboard = dustBillboards.add({ image: ashPuffTexture(), position: Cartesian3.ZERO, sizeInMeters: true, show: false });
    dust.push({ billboard, position: new Cartesian3(), age: 0, life: 1, rise: 0, alive: false });
  }
  let nextDust = 0;
  const up = Cartesian3.normalize(Cartesian3.fromDegrees(site.lon, site.lat, 0), new Cartesian3());
  const dustColour = new Color(0.66, 0.6, 0.52, 1);
  const scratchColour = new Color();
  const step = new Cartesian3();
  const spawnDust = (e: number, n: number, strength: number) => {
    const d = dust[nextDust];
    nextDust = (nextDust + 1) % DUST_POOL;
    const { lon, lat } = toLonLat(e, n);
    Cartesian3.fromDegrees(lon, lat, groundAt(e, n) + 20, undefined, d.position);
    d.alive = true;
    d.age = 0;
    d.life = 5 + rng() * 4;
    d.rise = 25 + rng() * 30;
    d.billboard.position = d.position;
    d.billboard.width = d.billboard.height = Math.min(3000, cellM * (0.5 + strength));
    d.billboard.show = true;
  };

  // Buildings: each one's fate is fixed by its shaking and a per-building
  // random number, so Replay brings down the same ones.
  const buildingRand = (lon: number, lat: number, salt: number) => {
    let h = Math.imul(Math.round(lon * 1e6) ^ seed, 0x9e3779b1) ^ Math.imul(Math.round(lat * 1e6) + salt, 0x85ebca6b);
    h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
    h ^= h >>> 13;
    return (h >>> 0) / 4294967296;
  };
  let clock = 0;
  const damageRect = Math.min(halfM, damageM + lengthM / 2 + 5000);
  const bdLat = damageRect / 110_540;
  const bdLon = damageRect / metresPerLon;
  const fires = ctx.buildings
    ? new BuildingFires(viewer.scene, ctx.buildings, {
        hazard: (ref): Hazard => {
          const e = (ref.lon - site.lon) * metresPerLon;
          const n = (ref.lat - site.lat) * 110_540;
          // The strongest shaking that has reached this building so far.
          let worst = 0;
          let since = -1;
          const main = mainAt(e, n);
          if (clock >= main.tStrong) {
            worst = main.mmi;
            since = clock - main.tStrong;
          }
          for (const a of aftershocks) {
            if (clock < a.at) break;
            const w = afterAt(a, e, n);
            if (clock >= w.tS && w.mmi > worst) worst = w.mmi;
          }
          if (worst < 5.5) return "none";
          const chance = damageChance(pgaFromIntensity(worst), ref.heightM, code);
          const u = buildingRand(ref.lon, ref.lat, 1);
          if (u < chance.collapse) return "collapse";
          if (u < chance.heavy) {
            // Fire following earthquake: broken gas lines and wiring, more
            // likely the harder it shook (1906 San Francisco, 1995 Kobe).
            const fireOdds = 0.08 * Math.min(1, Math.max(0, (worst - 7) / 3));
            if (since > 6 && buildingRand(ref.lon, ref.lat, 2) < fireOdds) return "burn";
            return "damage";
          }
          return "none";
        },
        rect: { west: site.lon - bdLon, south: site.lat - bdLat, east: site.lon + bdLon, north: site.lat + bdLat },
        groundAt: (lon, lat) => groundAt((lon - site.lon) * metresPerLon, (lat - site.lat) * 110_540),
        up,
      })
    : undefined;

  let visible = true;
  let shake = 0;
  let booms = 0;
  let lastPaint = 0;
  let pSounded = false;
  let sSounded = false;
  let cameraMmi = 0;
  let current: DisasterStatus = { phase: "Rupture", metrics: [], booms: 0 };

  const paint = (t: number) => {
    const bandP = Math.max(0.8, (cellM * 1.6) / (P_WAVE_KMS * 1000));
    const bandS = Math.max(0.8, (cellM * 1.6) / (S_WAVE_KMS * 1000));
    const active = aftershocks.filter((a) => t >= a.at && t < a.at + a.feltM / (S_WAVE_KMS * 1000) + 3);
    overlay.render((i, px, o) => {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      /** Lays a colour over what's painted so far, by `k` (0–1); on bare ground it's the colour itself. */
      const mix = (cr: number, cg: number, cb: number, k: number) => {
        const w = a > 0 ? k : 1;
        r = r * (1 - w) + cr * w;
        g = g * (1 - w) + cg * w;
        b = b * (1 - w) + cb * w;
        a = Math.max(a, k);
      };
      const m = mmi[i];
      // The intensity map fills in once the S waves have arrived.
      if (t >= tS[i] && m >= 2.5) {
        const [cr, cg, cb] = shakeMapColour(m);
        const env = envelope(t, { tP: tP[i], tS: tS[i], tStrong: tStrong[i], dur: dur[i] });
        const fill = Math.min(1, (m - 2.5) / 4) * 0.42 + 0.3 * env * Math.min(1, (m - 3) / 4);
        r = cr; g = cg; b = cb; a = fill;
      }
      // Wavefronts: a cool P ring ahead of the warm S ring.
      const dp = Math.abs(t - tP[i]);
      if (dp < bandP && m >= 2) {
        mix(200, 225, 255, (1 - dp / bandP) * 0.5);
      }
      const ds = Math.abs(t - tS[i]);
      if (ds < bandS && m >= 2) {
        mix(255, 244, 214, (1 - ds / bandS) * 0.7);
      }
      for (const s of active) {
        const dist = Math.hypot(cellE[i] - s.e, cellN[i] - s.n);
        if (dist > s.feltM) continue;
        const hypo = Math.hypot(dist / 1000, s.depthKm);
        const d = Math.abs(t - (s.at + hypo / S_WAVE_KMS));
        if (d < bandS) {
          mix(255, 236, 200, (1 - d / bandS) * 0.55 * (1 - dist / s.feltM));
        }
      }
      // The ruptured part of the fault glows on the map as well.
      if (onFault[i] >= 0 && t >= onFault[i]) {
        r = 255; g = 60; b = 30; a = Math.max(a, 0.85);
      }
      px[o] = r;
      px[o + 1] = g;
      px[o + 2] = b;
      px[o + 3] = a * 255;
    });
  };

  const instance: DisasterInstance = {
    duration,
    framing: {
      lon: site.lon,
      lat: site.lat,
      heightM: site.heightM,
      range: Math.min(900_000, Math.max(25_000, (damageM + lengthM / 2) * 3.2, feltM * 0.9)),
      heading: (params.strike + 90) % 360,
      pitch: -42,
    },

    update(elapsed, dt) {
      clock = elapsed;
      const budget = perf.effects;
      showFaultPieces(elapsed);
      overlay.show = visible;

      // Shaking where the camera is looking from.
      const cam = viewer.camera.positionCartographic;
      const camE = (cam.longitude * (180 / Math.PI) - site.lon) * metresPerLon;
      const camN = (cam.latitude * (180 / Math.PI) - site.lat) * 110_540;
      const main = mainAt(camE, camN);
      let level = ((main.mmi - 2.5) / 6.5) * envelope(elapsed, main);
      cameraMmi = envelope(elapsed, main) > 0.5 ? main.mmi : 0;
      for (const a of aftershocks) {
        if (elapsed < a.at) break;
        const w = afterAt(a, camE, camN);
        const env = envelope(elapsed, w);
        level = Math.max(level, ((w.mmi - 2.5) / 6.5) * env);
        if (env > 0.5) cameraMmi = Math.max(cameraMmi, w.mmi);
        if (!a.sounded && elapsed >= w.tS) {
          a.sounded = true;
          if (w.mmi > 3) {
            sound.boom(Math.min(0.6, (w.mmi - 3) / 6));
            booms++;
          }
        }
      }
      // From high above you see the shaking rather than feel it.
      const altitudeFade = Math.max(0.15, Math.min(1, 1 - (cam.height - 20_000) / 200_000));
      shake = Math.max(0, Math.min(1, level)) * altitudeFade;

      if (!pSounded && elapsed >= main.tP && main.mmi > 2.5) {
        pSounded = true;
        sound.boom(Math.min(0.4, (main.mmi - 2) / 12));
      }
      if (!sSounded && elapsed >= main.tStrong && main.mmi > 3) {
        sSounded = true;
        booms++;
        sound.boom(Math.min(1, (main.mmi - 3) / 6));
      }
      sound.level("rumble", Math.min(1, 0.15 + level * 1.1) * (level > 0.01 ? 1 : 0));
      sound.level("roar", Math.max(0, level - 0.45) * 1.2);

      // Dust where strong shaking is passing right now.
      if (dt > 0 && visible) {
        const tries = Math.round(40 * budget * Math.min(1, dt * 30));
        for (let k = 0; k < tries; k++) {
          const i = Math.floor(rng() * mmi.length);
          if (mmi[i] < 7) continue;
          const sinceS = elapsed - tStrong[i];
          if (sinceS < 0 || sinceS > dur[i]) continue;
          if (rng() < (mmi[i] - 6.5) / 4) spawnDust(cellE[i] + (rng() - 0.5) * cellM, cellN[i] + (rng() - 0.5) * cellM, (mmi[i] - 6) / 4);
        }
      }
      for (const d of dust) {
        if (!d.alive) continue;
        d.age += dt;
        const f = d.age / d.life;
        if (f >= 1) {
          d.alive = false;
          d.billboard.show = false;
          continue;
        }
        Cartesian3.add(d.position, Cartesian3.multiplyByScalar(up, d.rise * dt, step), d.position);
        d.billboard.position = d.position;
        d.billboard.scale = 1 + 2.5 * f;
        Color.clone(dustColour, scratchColour).alpha = 0.55 * (1 - f) * Math.min(1, d.age / 0.6);
        d.billboard.color = scratchColour;
      }

      fires?.tick(dt);

      const now = performance.now();
      if (now - lastPaint > REPAINT_MS || elapsed >= duration) {
        lastPaint = now;
        paint(elapsed);
      }

      if (elapsed >= duration) {
        sound.level("rumble", 0);
        sound.level("roar", 0);
      }
      const phase =
        elapsed < ruptureS ? "Fault rupturing"
          : elapsed < afterStart ? "Seismic waves spreading"
            : elapsed < duration && aftershocks.length ? "Aftershocks (first day, time-compressed)"
              : elapsed < duration ? "Shaking dies down" : "Ended";
      current = { phase, metrics: metrics(elapsed), booms };
    },

    status: () => current,
    shake: () => (visible ? shake : 0),

    setVisible(show) {
      visible = show;
      overlay.show = show;
      faultLines.show = show;
      dustBillboards.show = show;
      if (fires) fires.show = show;
    },

    destroy() {
      destroyed = true;
      overlay.destroy();
      viewer.dataSources.remove(faultLines, true);
      viewer.scene.primitives.remove(dustBillboards);
      fires?.destroy();
      sound.stop();
    },
  };

  function metrics(t: number): Metric[] {
    const energy = seismicEnergyJ(mw);
    const bombs = energy / HIROSHIMA_J;
    const list: Metric[] = [
      {
        label: "Earthquake",
        value: `M${mw.toFixed(1)} at ${depthKm} km deep`,
        note: `Radiates about ${bombs < 10 ? bombs.toFixed(1) : Math.round(bombs).toLocaleString()}× the energy of the Hiroshima bomb`,
      },
      {
        label: "Fault",
        value: `${fault.lengthKm.toFixed(fault.lengthKm < 10 ? 1 : 0)} km long, ${fault.widthKm.toFixed(0)} km deep, ${fault.slipM.toFixed(fault.slipM < 1 ? 2 : 1)} m slip`,
        note: `${surfaceBreak ? "Breaks the surface" : `Buried; top about ${topKm.toFixed(0)} km down`} · typical size for this magnitude (Wells & Coppersmith 1994)`,
      },
      {
        label: "Strongest shaking",
        value: `${roman(peakMmi)} ${shakingWord(peakMmi)} · ${pgaFromIntensity(peakMmi).toFixed(2)} g`,
        note: "Intensity: Atkinson & Wald (2007); ground acceleration: Worden et al. (2012)",
      },
      {
        label: "Felt out to",
        value: `${Math.round(feltM / 1000).toLocaleString()} km`,
        note: `Intensity III or more; damage (VI+) to about ${Math.round(damageM / 1000)} km · ${crust === "stable" ? "stable crust" : "active crust"}`,
      },
      {
        label: "Shaking where you are",
        value: cameraMmi > 0 ? `${roman(cameraMmi)} ${shakingWord(cameraMmi)}` : t < duration ? "Not yet / passed" : "Over",
        note: `P waves ${P_WAVE_KMS} km/s, S waves ${S_WAVE_KMS} km/s: real speed at 1×`,
      },
    ];
    if (fires) {
      list.push({
        label: "Buildings",
        value: `${fires.destroyed.toLocaleString()} collapsed · ${fires.damaged.toLocaleString()} damaged · ${fires.fires.toLocaleString()} on fire`,
        note: `Fragility curves for ${CODE_LABELS[Math.round(code)].toLowerCase()} building codes; OpenStreetMap buildings in loaded tiles`,
      });
    } else if (!ctx.buildings) {
      list.push({ label: "Buildings", value: "Not available", note: "Building data needs a Cesium ion token" });
    }
    const bigAfter = mw - 1;
    list.push({
      label: "Aftershock forecast",
      value: `${Math.round(aftershockChance(mw, bigAfter, 0, 7) * 100)}% chance of M${bigAfter.toFixed(1)}+ within a week`,
      note: `About ${Math.round(expectedAftershocks(mw, minShown, 0, 1))} of M${minShown.toFixed(1)}+ in the first day (Reasenberg & Jones 1989); ${aftershocks.length} shown`,
    });
    if (ctx.providerMode === "ion" && site.heightM < 0 && mw >= 7 && depthKm < 70) {
      list.push({ label: "Tsunami", value: "Possible", note: "A shallow M7+ under the sea can raise a tsunami; not modelled here" });
    }
    if (terrainNote) list.push({ label: "Ground", value: terrainNote.replace(/^ · | on /, "").replace(/^./, (c) => c.toUpperCase()) });
    return list;
  }

  return instance;
}
