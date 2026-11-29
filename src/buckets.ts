// Which tab a game belongs in (labels: Now / Next 24 / Last 24; ids stay now / later / before). Shared by the dashboard (/guide/) and the landing page (/).
import type { SportEvent } from "../shared/types";

export type Tab = "now" | "later" | "before";
export const TABS: Tab[] = ["now", "later", "before"];

export function bucket(e: SportEvent): Tab {
  if (e.status === "in") return "now";
  if (e.status === "post") return "before";
  return "later";
}

export function countByTab(events: SportEvent[]): Record<Tab, number> {
  const counts: Record<Tab, number> = { now: 0, later: 0, before: 0 };
  for (const e of events) counts[bucket(e)]++;
  return counts;
}
