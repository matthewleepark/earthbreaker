import { memo, useEffect, useState, useSyncExternalStore } from "react";
import { QUAKE_FEEDS, ago, type LiveItem, type QuakeFeed } from "../live/feeds";
import { CATEGORY_STYLE, filterFor, quakeColour, type LiveEarth, type LiveFilter } from "../live/liveEarth";
import { isPhone } from "./isPhone";
import { PanelTabs, type LeftTab } from "./PanelTabs";

interface Props {
  live: LiveEarth;
  onTab: (tab: LeftTab) => void;
  /** Fly to an item and select it. */
  onOpen: (item: LiveItem) => void;
  /** Set up the Earthquake disaster to replay a real quake. */
  onSimulateQuake: (item: LiveItem & { kind: "quake" }) => void;
  /** Arm a volcanic eruption at a real erupting volcano. */
  onErupt: (item: LiveItem & { kind: "event" }) => void;
}

const FILTERS: Array<{ key: LiveFilter; label: string }> = [
  { key: "quakes", label: "Earthquakes" },
  { key: "wildfires", label: "Wildfires" },
  { key: "volcanoes", label: "Volcanoes" },
  { key: "severeStorms", label: "Storms" },
  { key: "otherEvents", label: "Ice, floods, dust" },
];

const MAX_ROWS = 80;

/**
 * The Live tab: what's happening on the real Earth right now. Recent
 * earthquakes and open natural events, each one a click away on the globe,
 * and real quakes and eruptions can be replayed as disasters.
 */
export const LivePanel = memo(function LivePanel({ live, onTab, onOpen, onSimulateQuake, onErupt }: Props) {
  const state = useSyncExternalStore(
    (cb) => live.subscribe(cb),
    () => live.state,
  );
  const [open, setOpen] = useState(() => !isPhone());
  const [sort, setSort] = useState<"newest" | "strongest">("newest");
  // Re-render each minute so "5 min ago" stays true.
  const [, tick] = useState(0);
  useEffect(() => {
    const id = window.setInterval(() => tick((n) => n + 1), 60_000);
    return () => window.clearInterval(id);
  }, []);

  if (!open) {
    return (
      <aside className="disaster-panel collapsed">
        <button type="button" className="panel-toggle" onClick={() => setOpen(true)}>
          Live
        </button>
      </aside>
    );
  }

  const items: LiveItem[] = [
    ...(state.filters.quakes ? state.quakes : []),
    ...state.events.filter((e) => state.filters[filterFor(e)]),
  ];
  items.sort((a, b) =>
    sort === "strongest" ? strength(b) - strength(a) || b.time - a.time : b.time - a.time,
  );
  const selected = state.selectedId ? live.item(state.selectedId) : undefined;
  const count = (key: LiveFilter) =>
    key === "quakes" ? state.quakes.length : state.events.filter((e) => filterFor(e) === key).length;

  return (
    <aside className="disaster-panel live-panel" aria-label="Live Earth">
      <div className="panel-head">
        <PanelTabs active="live" onTab={onTab} />
        <button type="button" className="panel-toggle" onClick={() => setOpen(false)}>
          Hide
        </button>
      </div>

      <p className="disaster-desc">
        The real Earth right now: earthquakes from the USGS and natural events tracked by NASA. Click one to fly
        there; replay a real quake or eruption as a simulation.
      </p>

      <div className="live-filters" role="group" aria-label="Show">
        {FILTERS.map((f) => (
          <button
            key={f.key}
            type="button"
            className={state.filters[f.key] ? "chip active" : "chip"}
            aria-pressed={state.filters[f.key]}
            onClick={() => live.setFilter(f.key, !state.filters[f.key])}
          >
            {f.label}
            <small>{count(f.key)}</small>
          </button>
        ))}
      </div>

      <div className="live-row">
        <label className="live-select">
          <span className="eyebrow">Quakes</span>
          <select value={state.quakeFeed} onChange={(e) => live.setQuakeFeed(e.target.value as QuakeFeed)}>
            {(Object.keys(QUAKE_FEEDS) as QuakeFeed[]).map((f) => (
              <option key={f} value={f}>
                {QUAKE_FEEDS[f]}
              </option>
            ))}
          </select>
        </label>
        <div className="segmented" role="radiogroup" aria-label="Sort">
          {(["newest", "strongest"] as const).map((s) => (
            <button key={s} type="button" role="radio" aria-checked={sort === s} className={sort === s ? "active" : ""} onClick={() => setSort(s)}>
              {s === "newest" ? "Newest" : "Strongest"}
            </button>
          ))}
        </div>
      </div>

      <p className="fine live-status" role="status">
        {state.loading
          ? "Loading live data…"
          : state.quakesAt || state.eventsAt
            ? `Updated ${ago(Math.min(state.quakesAt ?? Infinity, state.eventsAt ?? Infinity))} · refreshes every 5 min`
            : "Not loaded yet"}{" "}
        <button type="button" className="link" onClick={() => void live.refresh()} disabled={state.loading}>
          Refresh
        </button>
      </p>
      {state.quakeError && <p className="realism fictional">{state.quakeError}</p>}
      {state.eventError && <p className="realism fictional">{state.eventError}</p>}

      {selected && (
        <section className="live-detail">
          <Detail item={selected} onSimulateQuake={onSimulateQuake} onErupt={onErupt} />
        </section>
      )}

      <ul className="live-list">
        {items.slice(0, MAX_ROWS).map((item) => (
          <li key={item.id}>
            <button
              type="button"
              className={item.id === state.selectedId ? "live-item active" : "live-item"}
              onClick={() => onOpen(item)}
            >
              <Badge item={item} />
              <span className="live-text">
                <strong>{item.kind === "quake" ? item.place : item.title}</strong>
                <span>
                  {item.kind === "quake"
                    ? `${ago(item.time)} · ${Math.round(item.depthKm)} km deep${item.tsunami ? " · tsunami flag" : ""}`
                    : `${CATEGORY_STYLE[item.category].label} · ${ago(item.time)}${item.size ? ` · ${item.size}` : ""}`}
                </span>
              </span>
            </button>
          </li>
        ))}
        {items.length > MAX_ROWS && <li className="fine">{items.length - MAX_ROWS} more on the globe</li>}
        {!state.loading && items.length === 0 && <li className="fine">Nothing to show with these filters.</li>}
      </ul>

      <section className="vent">
        <label className="live-toggle">
          <input type="checkbox" checked={state.satellite} onChange={(e) => live.setSatellite(e.target.checked)} />
          <span>
            <strong>Yesterday from space</strong>
            <small>
              NASA's satellite picture of the whole Earth for {state.satelliteDate}: real clouds, smoke and snow.
              Shows from high up; dark stripes are gaps between the satellite's passes, and the dark polar cap is winter night.
            </small>
          </span>
        </label>
      </section>
      <p className="fine">Sources: USGS Earthquake Hazards Program · NASA EONET · NASA GIBS (VIIRS).</p>
    </aside>
  );
});

function strength(item: LiveItem): number {
  if (item.kind === "quake") return item.mag;
  // Events have no common scale; keep them after the bigger quakes.
  return 4;
}

function Badge({ item }: { item: LiveItem }) {
  if (item.kind === "quake") {
    return (
      <span className="live-badge" style={{ background: quakeColour(item.time) }}>
        {item.mag.toFixed(1)}
      </span>
    );
  }
  const style = CATEGORY_STYLE[item.category];
  return <span className={`live-badge shape-${style.shape}`} style={{ background: style.colour }} aria-label={style.label} />;
}

function Detail({
  item,
  onSimulateQuake,
  onErupt,
}: {
  item: LiveItem;
  onSimulateQuake: Props["onSimulateQuake"];
  onErupt: Props["onErupt"];
}) {
  if (item.kind === "quake") {
    return (
      <>
        <span className="eyebrow">Earthquake · {new Date(item.time).toLocaleString()}</span>
        <strong className="live-title">
          M{item.mag.toFixed(1)} {item.magType && <small>({item.magType})</small>} · {item.place}
        </strong>
        <p className="fine">
          {Math.round(item.depthKm)} km deep · {item.lat.toFixed(3)}°, {item.lon.toFixed(3)}°
          {item.mmi !== undefined && item.mmi >= 1 && ` · strongest shaking (ShakeMap) ${item.mmi.toFixed(1)}`}
          {item.felt !== undefined && ` · ${item.felt.toLocaleString()} "felt it" reports`}
        </p>
        {item.alert && (
          <p className={`realism ${item.alert === "green" ? "real" : "fictional"}`}>
            <b>USGS PAGER alert: {item.alert}.</b>{" "}
            {item.alert === "green" ? "Little or no damage or loss of life expected." : "Damage and casualties are possible; see the USGS page."}
          </p>
        )}
        {item.tsunami && <p className="realism fictional">USGS flagged this event for tsunami review. Check official tsunami warnings.</p>}
        <div className="view-buttons">
          <button type="button" className="chip active" onClick={() => onSimulateQuake(item)} disabled={item.mag < 4}>
            Simulate this earthquake
          </button>
          <a className="chip" href={item.url} target="_blank" rel="noreferrer">
            USGS page
          </a>
        </div>
        {item.mag < 4 && <p className="fine">The simulation starts at magnitude 4.</p>}
      </>
    );
  }
  const style = CATEGORY_STYLE[item.category];
  return (
    <>
      <span className="eyebrow">
        {style.label} · reported {new Date(item.time).toLocaleDateString()}
      </span>
      <strong className="live-title">{item.title}</strong>
      <p className="fine">
        {item.lat.toFixed(3)}°, {item.lon.toFixed(3)}°{item.size && ` · ${item.size}`}
        {item.track.length > 1 && ` · track of ${item.track.length} positions`}
      </p>
      <div className="view-buttons">
        {item.category === "volcanoes" && (
          <button type="button" className="chip active" onClick={() => onErupt(item)}>
            Erupt this volcano
          </button>
        )}
        <a className="chip" href={item.url} target="_blank" rel="noreferrer">
          {item.source ? `Source: ${item.source}` : "Source"}
        </a>
      </div>
    </>
  );
}
