// Landing page: big logo + Now / Next 24 / Last 24 buttons with live counts.
import type { EventsResponse } from "../shared/types";
import { countByTab, TABS, type Tab } from "./buckets";

// Old bookmarks like whatsondeck.live/#later used to open the guide directly: send them there.
const h = location.hash.slice(1) as Tab;
if (TABS.includes(h)) location.replace(`/guide/#${h}`);

async function loadCounts(): Promise<void> {
  try {
    const res = await fetch("/api/events", { cache: "no-store" });
    if (!res.ok) return;
    const data = (await res.json()) as EventsResponse;
    const counts = countByTab(data.events);
    for (const a of document.querySelectorAll<HTMLAnchorElement>(".hero-tab")) {
      const t = a.dataset.tab as Tab;
      const c = a.querySelector<HTMLElement>(".count")!;
      c.textContent = String(counts[t]);
      c.classList.toggle("live", t === "now" && counts.now > 0);
    }
  } catch {
    /* counts are a nice-to-have; the buttons still work without them */
  }
}

loadCounts();
setInterval(loadCounts, 60_000);
