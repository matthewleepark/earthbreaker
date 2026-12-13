import {
  BillboardGraphics,
  Cartesian2,
  Cartesian3,
  Color,
  CustomDataSource,
  Entity,
  HeightReference,
  ImageryLayer,
  LabelGraphics,
  LabelStyle,
  NearFarScalar,
  PointGraphics,
  PolylineDashMaterialProperty,
  UrlTemplateImageryProvider,
  WebMercatorTilingScheme,
  defined,
  type Viewer,
} from "cesium";
import {
  EONET_URL,
  parseEonet,
  parseQuakes,
  quakeFeedUrl,
  type EventCategory,
  type LiveEvent,
  type LiveItem,
  type LiveQuake,
  type QuakeFeed,
} from "./feeds";

/** Groups of events the panel can show or hide. */
export type LiveFilter = "quakes" | "wildfires" | "volcanoes" | "severeStorms" | "otherEvents";

export interface LiveState {
  quakes: LiveQuake[];
  events: LiveEvent[];
  quakeFeed: QuakeFeed;
  filters: Record<LiveFilter, boolean>;
  loading: boolean;
  quakeError?: string;
  eventError?: string;
  /** When each feed last loaded, epoch ms. */
  quakesAt?: number;
  eventsAt?: number;
  selectedId?: string;
  satellite: boolean;
  /** The date (UTC) the satellite picture is from. */
  satelliteDate: string;
}

/** How often the feeds are fetched again while the Live tab has been opened. */
const REFRESH_MS = 5 * 60_000;
const ID_PREFIX = "live:";

export const CATEGORY_STYLE: Record<EventCategory, { colour: string; label: string; shape: "triangle" | "diamond" | "ring" | "square" }> = {
  wildfires: { colour: "#ff6a1f", label: "Wildfire", shape: "diamond" },
  volcanoes: { colour: "#e0283f", label: "Volcano", shape: "triangle" },
  severeStorms: { colour: "#5ab4ff", label: "Storm", shape: "ring" },
  seaLakeIce: { colour: "#c9eeff", label: "Sea ice", shape: "square" },
  floods: { colour: "#3d7bff", label: "Flood", shape: "square" },
  landslides: { colour: "#b07a43", label: "Landslide", shape: "square" },
  dustHaze: { colour: "#d8b26e", label: "Dust & haze", shape: "square" },
  other: { colour: "#b9b9b9", label: "Event", shape: "square" },
};

export function filterFor(item: LiveItem): LiveFilter {
  if (item.kind === "quake") return "quakes";
  if (item.category === "wildfires" || item.category === "volcanoes" || item.category === "severeStorms") return item.category;
  return "otherEvents";
}

/** USGS map colours by age: past hour red, past day orange, past week yellow, older white. */
export function quakeColour(time: number, now = Date.now()): string {
  const h = (now - time) / 3_600_000;
  if (h < 1) return "#ff2d2d";
  if (h < 24) return "#ff9a1f";
  if (h < 24 * 7) return "#ffd84a";
  return "#e6e6e6";
}

/**
 * The real Earth, live: recent earthquakes from the USGS and open natural
 * events from NASA EONET drawn on the globe, plus an optional layer of NASA's
 * daily satellite picture of the whole planet. It keeps its own state and
 * notifies subscribers (the Live panel) when it changes.
 */
export class LiveEarth {
  private readonly viewer: Viewer;
  private readonly source = new CustomDataSource("live-earth");
  private readonly listeners = new Set<() => void>();
  private timer = 0;
  private started = false;
  private abort?: AbortController;
  private visibleWanted = false;
  private suppressed = false;
  private satelliteLayer?: ImageryLayer;
  private removeCameraListener?: () => void;
  private readonly icons = new Map<string, HTMLCanvasElement>();
  state: LiveState;

  constructor(viewer: Viewer) {
    this.viewer = viewer;
    this.source.show = false;
    void viewer.dataSources.add(this.source);
    const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    this.state = {
      quakes: [],
      events: [],
      quakeFeed: "2.5_week",
      filters: { quakes: true, wildfires: true, volcanoes: true, severeStorms: true, otherEvents: false },
      loading: false,
      satellite: false,
      satelliteDate: yesterday,
    };
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Starts loading the feeds (once), and refreshes them every few minutes. */
  start() {
    if (this.started) return;
    this.started = true;
    void this.refresh();
    this.timer = window.setInterval(() => void this.refresh(), REFRESH_MS);
  }

  async refresh() {
    this.abort?.abort();
    const abort = new AbortController();
    this.abort = abort;
    this.set({ loading: true });
    const feed = this.state.quakeFeed;
    const [quakes, events] = await Promise.allSettled([
      fetchJson(quakeFeedUrl(feed), abort.signal).then(parseQuakes),
      fetchJson(EONET_URL, abort.signal).then(parseEonet),
    ]);
    if (abort.signal.aborted) return;
    const now = Date.now();
    this.set({
      loading: false,
      ...(quakes.status === "fulfilled"
        ? { quakes: quakes.value, quakesAt: now, quakeError: undefined }
        : { quakeError: describe(quakes.reason, "USGS earthquakes") }),
      ...(events.status === "fulfilled"
        ? { events: events.value, eventsAt: now, eventError: undefined }
        : { eventError: describe(events.reason, "NASA EONET events") }),
    });
    this.draw();
  }

  setQuakeFeed(feed: QuakeFeed) {
    if (feed === this.state.quakeFeed) return;
    this.set({ quakeFeed: feed });
    void this.refresh();
  }

  setFilter(filter: LiveFilter, on: boolean) {
    this.set({ filters: { ...this.state.filters, [filter]: on } });
    this.draw();
  }

  select(id: string | undefined) {
    const before = this.state.selectedId;
    this.set({ selectedId: id });
    for (const changed of [before, id]) {
      const entity = changed ? this.source.entities.getById(ID_PREFIX + changed) : undefined;
      if (entity) this.styleEntity(entity, this.item(changed!)!);
    }
    this.viewer.scene.requestRender();
  }

  item(id: string): LiveItem | undefined {
    return this.state.quakes.find((q) => q.id === id) ?? this.state.events.find((e) => e.id === id);
  }

  /** The markers are shown while the Live tab is open. */
  setVisible(on: boolean) {
    this.visibleWanted = on;
    this.updateShow();
  }

  /** Hidden while a disaster runs, whatever the tab. */
  setSuppressed(on: boolean) {
    this.suppressed = on;
    this.updateShow();
  }

  /** The live item under a screen position, if any. */
  pick(x: number, y: number): string | undefined {
    if (!this.source.show) return undefined;
    const picked = this.viewer.scene.pick(new Cartesian2(x, y));
    const entity: unknown = defined(picked) ? picked.id : undefined;
    if (entity instanceof Entity && typeof entity.id === "string" && entity.id.startsWith(ID_PREFIX)) {
      const id = entity.id.slice(ID_PREFIX.length).replace(/:track$/, "");
      return this.item(id) ? id : undefined;
    }
    return undefined;
  }

  /**
   * NASA's picture of the whole Earth from yesterday (VIIRS on NOAA-20,
   * through NASA GIBS): real clouds, smoke and snow. It fades out as the
   * camera comes down, below the point where its 375 m pixels look blurry.
   */
  setSatellite(on: boolean) {
    this.set({ satellite: on });
    if (on && !this.satelliteLayer) {
      const provider = new UrlTemplateImageryProvider({
        url: `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/VIIRS_NOAA20_CorrectedReflectance_TrueColor/default/${this.state.satelliteDate}/GoogleMapsCompatible_Level9/{z}/{y}/{x}.jpg`,
        tilingScheme: new WebMercatorTilingScheme(),
        maximumLevel: 8,
        credit: `NASA GIBS · VIIRS NOAA-20 true colour, ${this.state.satelliteDate}`,
      });
      this.satelliteLayer = this.viewer.imageryLayers.addImageryProvider(provider);
      const fade = () => {
        if (!this.satelliteLayer) return;
        const h = this.viewer.camera.positionCartographic.height;
        this.satelliteLayer.alpha = 0.95 * Math.max(0, Math.min(1, (h - 120_000) / 900_000));
      };
      fade();
      this.removeCameraListener = this.viewer.camera.changed.addEventListener(fade);
    } else if (!on && this.satelliteLayer) {
      this.removeCameraListener?.();
      this.viewer.imageryLayers.remove(this.satelliteLayer, true);
      this.satelliteLayer = undefined;
    }
    this.viewer.scene.requestRender();
  }

  destroy() {
    window.clearInterval(this.timer);
    this.abort?.abort();
    this.setSatellite(false);
    this.viewer.dataSources.remove(this.source, true);
  }

  private updateShow() {
    this.source.show = this.visibleWanted && !this.suppressed;
    this.viewer.scene.requestRender();
  }

  private set(patch: Partial<LiveState>) {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((l) => l());
  }

  /** Rebuilds the markers from the current data and filters. */
  private draw() {
    const { entities } = this.source;
    entities.suspendEvents();
    entities.removeAll();
    const { filters } = this.state;
    for (const q of this.state.quakes) {
      if (!filters.quakes) break;
      this.styleEntity(entities.add({ id: ID_PREFIX + q.id, position: Cartesian3.fromDegrees(q.lon, q.lat) }), q);
    }
    for (const e of this.state.events) {
      if (!filters[filterFor(e)]) continue;
      this.styleEntity(entities.add({ id: ID_PREFIX + e.id, position: Cartesian3.fromDegrees(e.lon, e.lat) }), e);
      if (e.track.length > 1) {
        entities.add({
          id: `${ID_PREFIX}${e.id}:track`,
          polyline: {
            positions: Cartesian3.fromDegreesArrayHeights(e.track.flatMap((p) => [p.lon, p.lat, 3000])),
            width: 2,
            material: new PolylineDashMaterialProperty({ color: Color.fromCssColorString(CATEGORY_STYLE[e.category].colour).withAlpha(0.8) }),
          },
        });
      }
    }
    entities.resumeEvents();
    this.viewer.scene.requestRender();
  }

  private styleEntity(entity: Entity, item: LiveItem) {
    const selected = item.id === this.state.selectedId;
    const ring = Color.fromCssColorString(selected ? "#ffffff" : "#0b0d12");
    // Close up, markers are drawn over the terrain; from far away the globe hides those on its far side.
    const noDepthWithin = 300_000;
    const label = (text: string, offsetY: number) =>
      new LabelGraphics({
        text,
        font: "600 12px system-ui, sans-serif",
        fillColor: Color.WHITE,
        outlineColor: Color.fromCssColorString("#0b0d12"),
        outlineWidth: 3,
        style: LabelStyle.FILL_AND_OUTLINE,
        pixelOffset: new Cartesian2(0, offsetY),
        heightReference: HeightReference.CLAMP_TO_GROUND,
        disableDepthTestDistance: noDepthWithin,
      });
    if (item.kind === "quake") {
      entity.point = new PointGraphics({
        pixelSize: Math.max(5, 4 + (item.mag - 2) * 3.2) * (selected ? 1.4 : 1),
        color: Color.fromCssColorString(quakeColour(item.time)).withAlpha(0.9),
        outlineColor: ring,
        outlineWidth: selected ? 3 : 1.5,
        heightReference: HeightReference.CLAMP_TO_GROUND,
        scaleByDistance: new NearFarScalar(500_000, 1.25, 20_000_000, 0.75),
        disableDepthTestDistance: noDepthWithin,
      });
      entity.label = item.mag >= 6 || selected ? label(`M${item.mag.toFixed(1)}`, -16) : undefined;
    } else {
      const style = CATEGORY_STYLE[item.category];
      entity.billboard = new BillboardGraphics({
        image: this.icon(style.shape, style.colour, selected),
        heightReference: HeightReference.CLAMP_TO_GROUND,
        scaleByDistance: new NearFarScalar(500_000, 1.1, 20_000_000, 0.7),
        disableDepthTestDistance: noDepthWithin,
      });
      entity.label = selected ? label(item.title, -20) : undefined;
    }
  }

  /** A small map symbol drawn on a canvas, so no image files are needed. */
  private icon(shape: string, colour: string, selected: boolean): HTMLCanvasElement {
    const key = `${shape}${colour}${selected}`;
    const cached = this.icons.get(key);
    if (cached) return cached;
    const size = selected ? 30 : 22;
    const c = document.createElement("canvas");
    c.width = c.height = size;
    const g = c.getContext("2d")!;
    const m = size / 2;
    const r = m - 3;
    g.beginPath();
    if (shape === "triangle") {
      g.moveTo(m, m - r);
      g.lineTo(m + r, m + r * 0.8);
      g.lineTo(m - r, m + r * 0.8);
      g.closePath();
    } else if (shape === "diamond") {
      g.moveTo(m, m - r);
      g.lineTo(m + r * 0.75, m);
      g.lineTo(m, m + r);
      g.lineTo(m - r * 0.75, m);
      g.closePath();
    } else if (shape === "ring") {
      g.arc(m, m, r, 0, Math.PI * 2);
    } else {
      g.rect(m - r * 0.8, m - r * 0.8, r * 1.6, r * 1.6);
    }
    g.fillStyle = colour;
    g.strokeStyle = selected ? "#ffffff" : "#0b0d12";
    g.lineWidth = selected ? 3 : 2;
    if (shape === "ring") {
      g.fillStyle = "rgba(90,180,255,0.35)";
      g.fill();
      g.strokeStyle = colour;
      g.lineWidth = 3;
      g.stroke();
      g.beginPath();
      g.arc(m, m, r - 3.5, 0, Math.PI * 2);
      g.strokeStyle = selected ? "#ffffff" : "#0b0d12";
      g.lineWidth = 1.5;
      g.stroke();
    } else {
      g.fill();
      g.stroke();
    }
    this.icons.set(key, c);
    return c;
  }
}

async function fetchJson(url: string, signal: AbortSignal): Promise<unknown> {
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

function describe(err: unknown, what: string): string {
  const text = err instanceof Error ? err.message : String(err);
  return `Couldn't load ${what} (${text}). Retrying in a few minutes.`;
}

/**
 * The fault direction of a real earthquake, from the USGS moment tensor or
 * focal mechanism when one has been published (larger quakes, after some
 * minutes). The fault runs along one of two nodal planes; the first is used.
 */
export async function fetchQuakeStrike(id: string, signal?: AbortSignal): Promise<number | undefined> {
  try {
    const detail = (await fetchJson(`https://earthquake.usgs.gov/earthquakes/feed/v1.0/detail/${encodeURIComponent(id)}.geojson`, signal ?? new AbortController().signal)) as {
      properties?: { products?: Record<string, Array<{ properties?: Record<string, string> }>> };
    };
    const products = detail.properties?.products ?? {};
    for (const kind of ["moment-tensor", "focal-mechanism"]) {
      const strike = Number(products[kind]?.[0]?.properties?.["nodal-plane-1-strike"]);
      if (Number.isFinite(strike)) return strike;
    }
  } catch {
    // No mechanism: the caller keeps its default.
  }
  return undefined;
}

/**
 * A rough guess at whether a place sits on old, stable continental crust
 * (where shaking carries far) or near a plate boundary. Broad boxes around the
 * big stable regions; the panel says it's a guess and the slider can change it.
 */
export function guessStableCrust(lon: number, lat: number): boolean {
  const boxes: Array<[number, number, number, number]> = [
    [-105, 25, -52, 62], // central and eastern North America
    [-75, 62, -10, 84], // Canadian Arctic shield and Greenland
    [113, -40, 154, -11], // Australia
    [-62, -34, -34, 3], // Brazilian shield
    [5, 55, 45, 71], // Baltic shield
    [72, 8, 88, 23], // peninsular India
    [60, 52, 130, 74], // Siberia
    [-18, -35, 32, 15], // western and southern Africa (the East African Rift is active)
  ];
  return boxes.some(([w, s, e, n]) => lon >= w && lon <= e && lat >= s && lat <= n);
}
