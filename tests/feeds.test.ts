// Run with: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { ago, parseEonet, parseQuakes } from "../src/live/feeds.ts";

// Trimmed copies of real replies (USGS GeoJSON summary feed, NASA EONET v3).
const usgs = {
  features: [
    {
      type: "Feature",
      id: "ci41589472",
      properties: {
        mag: 3.35, magType: "ml", place: "12 km NNE of Cabazon, CA", time: 1797134087930,
        url: "https://earthquake.usgs.gov/earthquakes/eventpage/ci41589472", felt: 59, mmi: null,
        alert: null, tsunami: 0, type: "earthquake",
      },
      geometry: { type: "Point", coordinates: [-116.74084, 34.016, 15] },
    },
    {
      type: "Feature",
      id: "us7000abcd",
      properties: {
        mag: 7.1, magType: "mww", place: "Off the coast of Japan", time: 1797200000000,
        url: "https://earthquake.usgs.gov/earthquakes/eventpage/us7000abcd", felt: null, mmi: 7.4,
        alert: "yellow", tsunami: 1, type: "earthquake",
      },
      geometry: { type: "Point", coordinates: [142.1, 38.2, 35.5] },
    },
    {
      type: "Feature",
      id: "uu1",
      properties: { mag: 2.6, place: "Quarry", time: 1797100000000, url: "", tsunami: 0, alert: null, felt: null, mmi: null, type: "quarry blast" },
      geometry: { type: "Point", coordinates: [-112, 40, 0] },
    },
  ],
};

test("USGS feed: earthquakes only, newest first, with depth and alerts", () => {
  const quakes = parseQuakes(usgs);
  assert.equal(quakes.length, 2);
  assert.equal(quakes[0].id, "us7000abcd");
  assert.equal(quakes[0].tsunami, true);
  assert.equal(quakes[0].alert, "yellow");
  assert.equal(quakes[0].depthKm, 35.5);
  assert.equal(quakes[1].felt, 59);
  assert.equal(quakes[1].mmi, undefined);
});

test("EONET: latest position of a moving storm, with its track and size", () => {
  const events = parseEonet({
    events: [
      {
        id: "EONET_26968", title: "Tropical Cyclone Kaani", link: "https://eonet.gsfc.nasa.gov/api/v3/events/EONET_26968",
        categories: [{ id: "severeStorms" }], sources: [{ id: "JTWC", url: "https://www.metoc.navy.mil/jtwc/products/io0626.tcw" }],
        geometry: [
          { magnitudeValue: 40, magnitudeUnit: "kts", date: "2026-12-08T12:00:00Z", type: "Point", coordinates: [80.1, 3.4] },
          { magnitudeValue: 35, magnitudeUnit: "kts", date: "2026-12-08T06:00:00Z", type: "Point", coordinates: [80.8, 3.6] },
        ],
      },
      {
        id: "EONET_1", title: "Burn area", link: "x", categories: [{ id: "wildfires" }],
        geometry: [{ date: "2026-12-01T00:00:00Z", type: "Polygon", coordinates: [[[0, 0], [2, 0], [2, 2], [0, 2]]] }],
      },
      { id: "EONET_2", title: "Empty", link: "x", categories: [{ id: "floods" }], geometry: [] },
    ],
  });
  assert.equal(events.length, 2);
  const storm = events.find((e) => e.id === "EONET_26968")!;
  assert.equal(storm.category, "severeStorms");
  assert.deepEqual([storm.lon, storm.lat], [80.1, 3.4]);
  assert.equal(storm.track.length, 2);
  assert.equal(storm.track[0].lon, 80.8);
  assert.equal(storm.size, "40 kts");
  const fire = events.find((e) => e.id === "EONET_1")!;
  assert.deepEqual([fire.lon, fire.lat], [1, 1]);
});

test("bad replies are reported, not silently empty", () => {
  assert.throws(() => parseQuakes({ error: "x" }));
  assert.throws(() => parseEonet(null));
});

test("ago() reads naturally", () => {
  const now = 1_000_000_000;
  assert.equal(ago(now - 30_000, now), "just now");
  assert.equal(ago(now - 10 * 60_000, now), "10 min ago");
  assert.equal(ago(now - 5 * 3600_000, now), "5 h ago");
  assert.equal(ago(now - 3 * 86400_000, now), "3 days ago");
});
