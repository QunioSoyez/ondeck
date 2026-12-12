// Picks the data source for each league (League.provider, default "espn").
// The collector and the Worker's LIVE_FETCH dev path call fetchEvents(), never a provider directly.
import type { SportEvent } from "../shared/types";
import type { League } from "./leagues";
import { fetchLeague as fetchEspn } from "./espn";
import { fetchBoxing } from "./boxerbook";

// API keys for providers that use one (ESPN needs none).
export interface ProviderKeys {
  boxerbook?: string; // BOXERBOOK_API_KEY
}

/** Fetch and normalize one league from its provider. Throws if the provider fails. */
export function fetchEvents(lg: League, now: number, windowHours: number, keys: ProviderKeys = {}): Promise<SportEvent[]> {
  switch (lg.provider ?? "espn") {
    case "boxerbook":
      return fetchBoxing(lg, now, keys.boxerbook);
    case "espn":
    default:
      return fetchEspn(lg, now, windowHours);
  }
}
