// OnDeck collector: runs every 15 min on QSBOX1 (homelab, outside Cloudflare) via collector/qsbox1/.
// Fetches every league (ESPN, plus Boxerbook for boxing; same code as the Worker), merges with the previous snapshot
// so a failing league keeps its last good data, and uploads ONE JSON value to Workers KV.
// The Worker then just reads that value, which keeps it under the Free plan's 10 ms CPU limit.
//
// Standings: after the events snapshot is uploaded, if the KV key "standings" is missing or
// older than ~3 h, it also fetches ESPN standings (worker/standings.ts) and uploads that key.
// A standings problem is logged but never fails the run or blocks the events snapshot.
//
// Env vars (~/docker/ondeck-collector/.env on QSBOX1; KV_NAMESPACE_ID is set in compose.yaml):
//   CF_API_TOKEN     Cloudflare API token with "Workers KV Storage: Edit" only
//   CF_ACCOUNT_ID    Cloudflare account ID
//   KV_NAMESPACE_ID  the LAST_GOOD namespace id (production id from wrangler.jsonc)
//   BOXERBOOK_API_KEY  optional, Boxerbook free key (100 requests/day; without it 50/day per IP)
// Boxing (refreshMinutes: 60) is fetched at most hourly; other runs reuse the previous events.
// With none of the Cloudflare vars set, it runs as a dry run: fetches and prints a summary, uploads nothing.
//
// Run: npx tsx collector/collect.ts
import type { Snapshot, SportEvent, StandingsSnapshot } from "../shared/types";
import { LEAGUES, WINDOW_HOURS, type League } from "../worker/leagues";
import { inWindow } from "../worker/espn";
import { fetchEvents } from "../worker/providers";
import { restatusBoxing } from "../worker/boxerbook";
import { STANDINGS, fetchStandings } from "../worker/standings";

// Minimal Node globals (the type-check config has no Node types).
declare const process: { env: Record<string, string | undefined>; exitCode?: number };

export const SNAPSHOT_KEY = "snapshot";
export const STANDINGS_KEY = "standings";

// Refresh standings when the stored copy is older than this. A bit under 3 h, so the
// 15-minute loop lands on roughly every 3 h instead of drifting to 3 h 15 min.
const STANDINGS_REFRESH_MINUTES = 170;

// Keep a league's old standings this long if ESPN fails for it.
const STANDINGS_MAX_CARRY_HOURS = 24;

// Keep a little more than the window, since the Worker re-filters on every request and the
// next collector run may be late.
const STORE_MARGIN_HOURS = 2;

// Drop a carried-over league after this long; showing "nothing" beats showing day-old games.
const MAX_CARRY_HOURS = 6;

const token = process.env.CF_API_TOKEN;
const account = process.env.CF_ACCOUNT_ID;
const namespace = process.env.KV_NAMESPACE_ID;
const dryRun = !token && !account && !namespace;
const providerKeys = { boxerbook: process.env.BOXERBOOK_API_KEY || undefined };

function kvUrl(key: string): string {
  return `https://api.cloudflare.com/client/v4/accounts/${account}/storage/kv/namespaces/${namespace}/values/${key}`;
}

async function readKv<T>(key: string): Promise<T | null> {
  if (dryRun) return null;
  const res = await fetch(kvUrl(key), { headers: { authorization: `Bearer ${token}` } });
  if (res.status === 404) return null; // first run
  if (!res.ok) throw new Error(`KV read of "${key}" failed: HTTP ${res.status} ${await res.text()}`);
  return (await res.json()) as T;
}

async function writeKv(key: string, value: unknown): Promise<void> {
  const res = await fetch(kvUrl(key), {
    method: "PUT",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(value),
  });
  if (!res.ok) throw new Error(`KV write of "${key}" failed: HTTP ${res.status} ${await res.text()}`);
}

// Standings: refresh about every 3 h. Lines use the same "ok / STALE / FAILED  Name:" format
// as events, so run.sh's per-league ntfy alerts cover them too (e.g. "NFL standings").
async function updateStandings(now: number): Promise<void> {
  const previous = await readKv<StandingsSnapshot>(STANDINGS_KEY);
  if (previous && now - Date.parse(previous.savedAt) < STANDINGS_REFRESH_MINUTES * 60_000) {
    console.log(`Standings fresh (from ${previous.savedAt}); not refreshed this run.`);
    return;
  }

  const savedAt = new Date(now).toISOString();
  const results = await Promise.allSettled(STANDINGS.map((cfg) => fetchStandings(cfg, savedAt)));
  const snap: StandingsSnapshot = { savedAt, leagues: {} };
  const lines: string[] = [];
  let okCount = 0;

  results.forEach((r, i) => {
    const key = STANDINGS[i].key;
    const label = `${LEAGUES.find((l) => l.key === key)?.name ?? key} standings`;
    if (r.status === "fulfilled") {
      snap.leagues[key] = r.value;
      okCount++;
      lines.push(`ok      ${label}: ${r.value.groups.length} groups`);
      return;
    }
    const prev = previous?.leagues?.[key];
    const age = prev ? now - Date.parse(prev.savedAt) : Infinity;
    if (prev && age < STANDINGS_MAX_CARRY_HOURS * 3_600_000) {
      snap.leagues[key] = prev;
      lines.push(`STALE   ${label}: kept data from ${prev.savedAt} (${String(r.reason)})`);
    } else {
      lines.push(`FAILED  ${label}: ${String(r.reason)}`);
    }
  });

  console.log(lines.join("\n"));

  if (okCount === 0) {
    console.log("Standings: every league failed; kept the existing KV value.");
    return;
  }
  if (dryRun) {
    console.log(`Dry run: ${okCount}/${STANDINGS.length} standings OK, ${JSON.stringify(snap).length} bytes. Nothing uploaded.`);
    return;
  }
  await writeKv(STANDINGS_KEY, snap);
  console.log(`Uploaded standings (${okCount}/${STANDINGS.length} leagues fresh) at ${savedAt}.`);
}

async function main(): Promise<void> {
  if (!dryRun && !(token && account && namespace)) {
    throw new Error("Set all of CF_API_TOKEN, CF_ACCOUNT_ID and KV_NAMESPACE_ID (or none for a dry run).");
  }

  const now = Date.now();
  const savedAt = new Date(now).toISOString();
  // Previous snapshot first: it decides which refreshMinutes leagues are due this run.
  const previous = await readKv<Snapshot>(SNAPSHOT_KEY);

  // Leagues with refreshMinutes (Boxing) are only fetched when due; null = reuse last run's events.
  const due = (lg: League): boolean => {
    const p = previous?.leagues?.[lg.key];
    if (!lg.refreshMinutes || !p) return true;
    return now - Date.parse(p.fetchedAt ?? p.savedAt) >= lg.refreshMinutes * 60_000;
  };
  const results = await Promise.allSettled(
    LEAGUES.map((lg) => (due(lg) ? fetchEvents(lg, now, WINDOW_HOURS, providerKeys) : Promise.resolve(null))),
  );

  // Boxing's status comes from the clock, so reused events get it re-derived.
  const restatus = (lg: League, events: SportEvent[]): SportEvent[] =>
    lg.provider === "boxerbook" ? restatusBoxing(events, now) : events;

  const snap: Snapshot = { savedAt, leagues: {} };
  const lines: string[] = [];
  let okCount = 0;
  let freshCount = 0; // fetched this run (reused leagues don't count toward "ESPN is up")

  results.forEach((r, i) => {
    const lg = LEAGUES[i];
    const prev = previous?.leagues?.[lg.key];
    if (r.status === "fulfilled") {
      const reused = r.value === null;
      let events = reused ? restatus(lg, prev!.events) : r.value!;
      const freshIds = new Set(events.map((e) => e.id));
      // keepPast: cards that already started but the source no longer lists (Last 24).
      if (!reused && lg.keepPast && prev) {
        events = [...events, ...restatus(lg, prev.events.filter((e) => !freshIds.has(e.id) && Date.parse(e.start) <= now))];
      }
      events = events.filter((e) => inWindow(e, now, WINDOW_HOURS + STORE_MARGIN_HOURS));
      const fetchedAt = reused ? (prev!.fetchedAt ?? prev!.savedAt) : savedAt;
      snap.leagues[lg.key] = lg.refreshMinutes ? { savedAt, fetchedAt, events } : { savedAt, events };
      okCount++;
      if (!reused) freshCount++;
      const kept = reused ? 0 : events.filter((e) => !freshIds.has(e.id)).length;
      lines.push(`ok      ${lg.name}: ${events.length}${kept ? ` (${kept} kept from last run)` : ""}${reused ? ` (reused, fetched ${fetchedAt})` : ""}`);
      return;
    }
    const age = prev ? now - Date.parse(prev.savedAt) : Infinity;
    if (prev && age < MAX_CARRY_HOURS * 3_600_000) {
      snap.leagues[lg.key] = { ...prev, events: restatus(lg, prev.events) };
      lines.push(`STALE   ${lg.name}: kept data from ${prev.savedAt} (${String(r.reason)})`);
    } else {
      lines.push(`FAILED  ${lg.name}: ${String(r.reason)}`);
    }
  });

  console.log(lines.join("\n"));

  // Every league failed (ESPN down/blocked): keep the existing KV value and exit non-zero,
  // so run.sh counts it as a failed run (ntfy alert after 2 in a row).
  if (freshCount === 0) throw new Error("All leagues failed; snapshot not updated.");

  if (dryRun) {
    console.log(`Dry run: ${okCount}/${LEAGUES.length} leagues OK, ${JSON.stringify(snap).length} bytes. Nothing uploaded.`);
  } else {
    await writeKv(SNAPSHOT_KEY, snap);
    console.log(`Uploaded snapshot (${okCount}/${LEAGUES.length} leagues fresh) at ${savedAt}.`);
  }

  // Never let standings fail the run: the events snapshot above is what matters most.
  try {
    await updateStandings(now);
  } catch (err) {
    console.log(`Standings update failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
