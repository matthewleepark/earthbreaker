import type { DisasterDefinition } from "./types";
import { volcanicEruption } from "./volcano/eruption";
import { meteorImpact } from "./meteor/impact";
import { earthquake } from "./quake/earthquake";

const later = (id: string, name: string, category: string, description: string): DisasterDefinition => ({
  id,
  name,
  category,
  siteLabel: "Location",
  available: false,
  description,
  params: [],
  defaults: {},
  create: () => Promise.reject(new Error(`${name} is not built yet`)),
});

/** Everything shown in the disaster panel. Only available ones can be triggered. */
export const DISASTERS: DisasterDefinition[] = [
  volcanicEruption,
  meteorImpact,
  earthquake,
  later("landslide", "Landslide", "Geological", "Rock, soil or snow sliding downhill."),
];
