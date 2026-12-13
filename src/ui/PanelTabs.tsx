export type LeftTab = "disasters" | "live" | "sculpt";

/** The Disasters / Live / Sculpt switch at the top of the left panel. */
export function PanelTabs({ active, onTab }: { active: LeftTab; onTab: (tab: LeftTab) => void }) {
  return (
    <div className="panel-tabs" role="tablist" aria-label="Mode">
      {(["disasters", "live", "sculpt"] as const).map((tab) => (
        <button
          key={tab}
          type="button"
          role="tab"
          aria-selected={active === tab}
          className={active === tab ? "active" : ""}
          onClick={() => onTab(tab)}
        >
          {tab === "disasters" ? "Disasters" : tab === "live" ? "Live" : "Sculpt"}
        </button>
      ))}
    </div>
  );
}
