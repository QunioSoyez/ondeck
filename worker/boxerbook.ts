// Boxerbook provider (boxing): ESPN's API has no boxing feed, so boxing comes from
// https://boxerbook.com/v1/schedule. Everything Boxerbook-specific lives in this file.
//
// Findings (probe 2026-12-12, misc\scripts\boxing-probe.ps1, samples in misc\boxing-samples):
// - when=30d and when=weekend work; when=7d returns 400. The list starts at today (no past days).
// - One start_utc per card (no main card / prelims split), so one row per card.
// - Most events are small shows with no start time and no broadcasts; only cards with a start
//   time AND a US-watchable broadcast (region US, US-es or worldwide) are kept.
// - Bout status stays "scheduled" after the card starts, so status comes from the clock.
// - Terms: free key = non-commercial only; credit "Data from Boxerbook" (on the About page).
/* eslint-disable @typescript-eslint/no-explicit-any */
import type { Flag, Network, SportEvent, Status } from "../shared/types";
import { SPORT_ORDER, LEAGUES, FINISHED_BUFFER_HOURS, type League } from "./leagues";

const SCHEDULE_URL = "https://boxerbook.com/v1/schedule?when=30d";
const FETCH_TIMEOUT_MS = 8000;
const HOUR = 3_600_000;
// Boxerbook's terms ask API clients to identify themselves.
const USER_AGENT = "OnDeck/1.0 (+https://whatsondeck.live)";
// Broadcast regions a US viewer can watch.
const US_REGIONS = new Set(["us", "us-es", "worldwide"]);

/** Fetch Boxerbook's 30-day schedule. Throws on HTTP errors (the collector then keeps old data). */
export async function fetchBoxing(lg: League, now: number, apiKey?: string): Promise<SportEvent[]> {
  const headers: Record<string, string> = { accept: "application/json", "user-agent": USER_AGENT };
  if (apiKey) headers["x-api-key"] = apiKey;
  const res = await fetch(SCHEDULE_URL, { headers, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!res.ok) {
    res.body?.cancel();
    throw new Error(`Boxerbook ${res.status} for ${SCHEDULE_URL}`);
  }
  const data: any = await res.json();
  if (data?.truncated === true) console.log("WARN    Boxing: Boxerbook list truncated (more than 50 events in 30 days)");
  return parseBoxing(lg, data, now);
}

/** Turn a Boxerbook schedule response into SportEvents (exported for tests). */
export function parseBoxing(lg: League, data: any, now: number): SportEvent[] {
  const out: SportEvent[] = [];
  for (const e of data?.events ?? []) {
    const startMs = Date.parse(String(e?.start_utc ?? ""));
    if (!Number.isFinite(startMs)) continue; // no start time = small show, skip

    const networks = usNetworks(e?.broadcasts);
    if (networks.length === 0) continue; // nothing a US viewer can watch

    const bouts: any[] = e?.bouts ?? [];
    const main = bouts.find((b) => b?.main_event === true) ?? bouts[0];

    out.push({
      id: `${lg.key}-${e.id}`,
      sport: lg.sport,
      sportOrder: SPORT_ORDER.indexOf(lg.sport),
      league: lg.name,
      leagueOrder: LEAGUES.indexOf(lg),
      kind: "fighting",
      title: boutName(main) ?? e?.venue ?? e?.city ?? "Boxing",
      subtitle: main?.title_text || "Fight Card",
      away: null, home: null, neutral: false,
      start: new Date(startMs).toISOString(),
      end: null,
      status: statusFromClock(startMs, now),
      detail: null,
      flag: flagOf(bouts),
      result: null, // no fight results: keeps it spoiler-free
      networks,
    });
  }
  return out;
}

// "Dmitry Bivol vs Callum Smith": Boxerbook's `display` says which corner to name first.
function boutName(b: any): string | null {
  const a = b?.a?.name, c = b?.b?.name;
  if (!a || !c) return null;
  return b?.display?.[0] === "b" ? `${c} vs ${a}` : `${a} vs ${c}`;
}

// Platforms with a US / Spanish-US / worldwide broadcast, de-duplicated ("DAZN", "DAZN PPV", ...).
function usNetworks(list: any): Network[] {
  const names = new Set<string>();
  for (const b of Array.isArray(list) ? list : []) {
    const region = String(b?.region ?? "").toLowerCase();
    if (b?.platform && US_REGIONS.has(region)) names.add(String(b.platform));
  }
  return [...names].map((name) => ({ name, kind: null, local: false }));
}

// Boxerbook doesn't update status while a card is on, so: upcoming before the start, live for
// FINISHED_BUFFER_HOURS after it (same estimate as team games), finished after that.
function statusFromClock(startMs: number, now: number): Status {
  if (now < startMs) return "pre";
  return now < startMs + FINISHED_BUFFER_HOURS * HOUR ? "in" : "post";
}

// Only flag a card when every bout on it is canceled / postponed.
function flagOf(bouts: any[]): Flag {
  const st = bouts.map((b) => String(b?.status ?? "").toLowerCase());
  if (st.length === 0) return null;
  if (st.every((s) => s.includes("cancel"))) return "canceled";
  if (st.every((s) => s.includes("postpon"))) return "postponed";
  return null;
}

/** Re-derive status from the clock for events reused from an earlier fetch (hourly cache). */
export function restatusBoxing(events: SportEvent[], now: number): SportEvent[] {
  return events.map((ev) => ({ ...ev, status: statusFromClock(Date.parse(ev.start), now) }));
}
