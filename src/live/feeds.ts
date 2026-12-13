// Live data about the real Earth, from public feeds that allow browser
// requests (CORS) and need no key:
// - USGS earthquakes, updated every minute:
//   https://earthquake.usgs.gov/earthquakes/feed/v1.0/geojson.php
// - NASA EONET natural events (wildfires, volcanoes, storms, ice), curated
//   from many agencies: https://eonet.gsfc.nasa.gov/docs/v3
// The parse functions have no imports, so they can be tested with Node.

export interface LiveQuake {
  kind: "quake";
  id: string;
  mag: number;
  magType: string;
  place: string;
  /** Epoch milliseconds. */
  time: number;
  lon: number;
  lat: number;
  depthKm: number;
  url: string;
  /** USGS issued a tsunami flag (an alert may or may not exist). */
  tsunami: boolean;
  /** PAGER impact alert level, when there is one. */
  alert?: "green" | "yellow" | "orange" | "red";
  /** "Did You Feel It?" reports. */
  felt?: number;
  /** Highest shaking intensity estimated by ShakeMap. */
  mmi?: number;
}

export type EventCategory = "wildfires" | "volcanoes" | "severeStorms" | "seaLakeIce" | "floods" | "landslides" | "dustHaze" | "other";

export interface LiveEvent {
  kind: "event";
  id: string;
  title: string;
  category: EventCategory;
  /** Latest reported position. */
  lon: number;
  lat: number;
  /** Epoch milliseconds of the latest report. */
  time: number;
  /** e.g. "45 kts", "1,088 acres". */
  size?: string;
  /** Earlier positions, oldest first (storm tracks, drifting icebergs). */
  track: Array<{ lon: number; lat: number }>;
  url: string;
  source?: string;
}

export type LiveItem = LiveQuake | LiveEvent;

export type QuakeFeed = "2.5_day" | "2.5_week" | "4.5_week" | "significant_month";

export const QUAKE_FEEDS: Record<QuakeFeed, string> = {
  "2.5_day": "M2.5+ past day",
  "2.5_week": "M2.5+ past week",
  "4.5_week": "M4.5+ past week",
  significant_month: "Significant, past month",
};

export function quakeFeedUrl(feed: QuakeFeed): string {
  return `https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/${feed}.geojson`;
}

export const EONET_URL = "https://eonet.gsfc.nasa.gov/api/v3/events?status=open&days=45";

interface GeoJsonQuake {
  id: string;
  properties: {
    mag: number | null;
    magType?: string;
    place: string | null;
    time: number;
    url: string;
    tsunami: number;
    alert: string | null;
    felt: number | null;
    mmi: number | null;
    type?: string;
    title?: string;
  };
  geometry: { coordinates: [number, number, number] };
}

export function parseQuakes(json: unknown): LiveQuake[] {
  const features = (json as { features?: GeoJsonQuake[] })?.features;
  if (!Array.isArray(features)) throw new Error("Unexpected reply from the USGS earthquake feed.");
  const quakes: LiveQuake[] = [];
  for (const f of features) {
    const p = f.properties;
    const [lon, lat, depth] = f.geometry?.coordinates ?? [];
    if (p?.mag == null || !Number.isFinite(lon) || !Number.isFinite(lat)) continue;
    // The feeds also carry quarry blasts and explosions.
    if (p.type && p.type !== "earthquake") continue;
    const alert = p.alert === "green" || p.alert === "yellow" || p.alert === "orange" || p.alert === "red" ? p.alert : undefined;
    quakes.push({
      kind: "quake",
      id: f.id,
      mag: p.mag,
      magType: p.magType ?? "",
      place: p.place ?? p.title ?? "Unnamed location",
      time: p.time,
      lon,
      lat,
      depthKm: Number.isFinite(depth) ? Math.max(0, depth) : 10,
      url: p.url,
      tsunami: p.tsunami === 1,
      alert,
      felt: p.felt ?? undefined,
      mmi: p.mmi ?? undefined,
    });
  }
  return quakes.sort((a, b) => b.time - a.time);
}

interface EonetEvent {
  id: string;
  title: string;
  link: string;
  categories: Array<{ id: string }>;
  sources?: Array<{ id: string; url: string }>;
  geometry: Array<{
    date: string;
    type: string;
    coordinates: unknown;
    magnitudeValue?: number | null;
    magnitudeUnit?: string | null;
  }>;
}

const KNOWN: EventCategory[] = ["wildfires", "volcanoes", "severeStorms", "seaLakeIce", "floods", "landslides", "dustHaze"];

export function parseEonet(json: unknown): LiveEvent[] {
  const events = (json as { events?: EonetEvent[] })?.events;
  if (!Array.isArray(events)) throw new Error("Unexpected reply from NASA EONET.");
  const out: LiveEvent[] = [];
  for (const e of events) {
    const track: Array<{ lon: number; lat: number; time: number; size?: string }> = [];
    for (const g of e.geometry ?? []) {
      const point = pointOf(g.type, g.coordinates);
      if (!point) continue;
      const size = g.magnitudeValue != null ? `${g.magnitudeValue.toLocaleString("en-US")} ${unit(g.magnitudeUnit)}`.trim() : undefined;
      track.push({ ...point, time: Date.parse(g.date), size });
    }
    if (!track.length) continue;
    track.sort((a, b) => a.time - b.time);
    const last = track[track.length - 1];
    const size = [...track].reverse().find((t) => t.size)?.size;
    const cat = e.categories?.[0]?.id as EventCategory;
    out.push({
      kind: "event",
      id: e.id,
      title: e.title,
      category: KNOWN.includes(cat) ? cat : "other",
      lon: last.lon,
      lat: last.lat,
      time: Number.isFinite(last.time) ? last.time : Date.now(),
      size,
      track: track.map(({ lon, lat }) => ({ lon, lat })),
      url: e.sources?.[0]?.url ?? e.link,
      source: e.sources?.[0]?.id,
    });
  }
  return out.sort((a, b) => b.time - a.time);
}

/** A point for a Point geometry, or the middle of a Polygon's outer ring. */
function pointOf(type: string, coords: unknown): { lon: number; lat: number } | undefined {
  if (type === "Point" && Array.isArray(coords) && Number.isFinite(coords[0]) && Number.isFinite(coords[1])) {
    return { lon: coords[0] as number, lat: coords[1] as number };
  }
  if (type === "Polygon" && Array.isArray(coords) && Array.isArray(coords[0])) {
    const ring = coords[0] as Array<[number, number]>;
    if (!ring.length) return undefined;
    let lon = 0;
    let lat = 0;
    for (const [x, y] of ring) {
      lon += x;
      lat += y;
    }
    return { lon: lon / ring.length, lat: lat / ring.length };
  }
  return undefined;
}

function unit(u: string | null | undefined): string {
  if (!u) return "";
  if (u === "NM^2") return "sq nautical miles";
  return u;
}

/** "3 min ago", "5 h ago", "2 days ago". */
export function ago(time: number, now = Date.now()): string {
  const s = Math.max(0, (now - time) / 1000);
  if (s < 90) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 48 * 3600) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} days ago`;
}
