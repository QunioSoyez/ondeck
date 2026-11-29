// OnDeck collector: runs on a schedule in GitHub Actions (outside Cloudflare).
// Fetches every league from ESPN (same code as the Worker), merges with the previous snapshot
// so a failing league keeps its last good data, and uploads ONE JSON value to Workers KV.
// The Worker then just reads that value, which keeps it under the Free plan's 10 ms CPU limit.
//
// Env vars (GitHub Actions secrets):
//   CF_API_TOKEN     Cloudflare API token with "Workers KV Storage: Edit" only
//   CF_ACCOUNT_ID    Cloudflare account ID
//   KV_NAMESPACE_ID  the LAST_GOOD namespace id (production id from wrangler.jsonc)
// With none of them set, it runs as a dry run: fetches and prints a summary, uploads nothing.
//
// Run: npx tsx collector/collect.ts
import type { Snapshot } from "../shared/types";
import { LEAGUES, WINDOW_HOURS } from "../worker/leagues";
import { fetchLeague, inWindow } from "../worker/espn";

// Minimal Node globals (the type-check config has no Node types).
declare const process: { env: Record<string, string | undefined>; exitCode?: number };

export const SNAPSHOT_KEY = "snapshot";

// Keep a little more than the window, since the Worker re-filters on every request and the
// next collector run may be late.
const STORE_MARGIN_HOURS = 2;

// Drop a carried-over league after this long; showing "nothing" beats showing day-old games.
const MAX_CARRY_HOURS = 6;

const token = process.env.CF_API_TOKEN;
const account = process.env.CF_ACCOUNT_ID;
const namespace = process.env.KV_NAMESPACE_ID;
const dryRun = !token && !account && !namespace;

function kvUrl(): string {
  return `https://api.cloudflare.com/client/v4/accounts/${account}/storage/kv/namespaces/${namespace}/values/${SNAPSHOT_KEY}`;
}

async function readPrevious(): Promise<Snapshot | null> {
  if (dryRun) return null;
  const res = await fetch(kvUrl(), { headers: { authorization: `Bearer ${token}` } });
  if (res.status === 404) return null; // first run
  if (!res.ok) throw new Error(`KV read failed: HTTP ${res.status} ${await res.text()}`);
  return (await res.json()) as Snapshot;
}

async function writeSnapshot(snap: Snapshot): Promise<void> {
  const res = await fetch(kvUrl(), {
    method: "PUT",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(snap),
  });
  if (!res.ok) throw new Error(`KV write failed: HTTP ${res.status} ${await res.text()}`);
}

async function main(): Promise<void> {
  if (!dryRun && !(token && account && namespace)) {
    throw new Error("Set all of CF_API_TOKEN, CF_ACCOUNT_ID and KV_NAMESPACE_ID (or none for a dry run).");
  }

  const now = Date.now();
  const savedAt = new Date(now).toISOString();
  const [results, previous] = await Promise.all([
    Promise.allSettled(LEAGUES.map((lg) => fetchLeague(lg, now, WINDOW_HOURS))),
    readPrevious(),
  ]);

  const snap: Snapshot = { savedAt, leagues: {} };
  const lines: string[] = [];
  let okCount = 0;

  results.forEach((r, i) => {
    const lg = LEAGUES[i];
    if (r.status === "fulfilled") {
      const events = r.value.filter((e) => inWindow(e, now, WINDOW_HOURS + STORE_MARGIN_HOURS));
      snap.leagues[lg.key] = { savedAt, events };
      okCount++;
      lines.push(`ok      ${lg.name}: ${events.length}`);
      return;
    }
    const prev = previous?.leagues?.[lg.key];
    const age = prev ? now - Date.parse(prev.savedAt) : Infinity;
    if (prev && age < MAX_CARRY_HOURS * 3_600_000) {
      snap.leagues[lg.key] = prev;
      lines.push(`STALE   ${lg.name}: kept data from ${prev.savedAt} (${String(r.reason)})`);
    } else {
      lines.push(`FAILED  ${lg.name}: ${String(r.reason)}`);
    }
    // Shows as a yellow annotation on the run in GitHub.
    console.log(`::warning::${lg.name} failed: ${String(r.reason)}`);
  });

  console.log(lines.join("\n"));

  // Every league failed (ESPN down/blocked): keep the existing KV value and fail the run,
  // so GitHub emails a failure notice.
  if (okCount === 0) throw new Error("All leagues failed; snapshot not updated.");

  if (dryRun) {
    console.log(`Dry run: ${okCount}/${LEAGUES.length} leagues OK, ${JSON.stringify(snap).length} bytes. Nothing uploaded.`);
    return;
  }
  await writeSnapshot(snap);
  console.log(`Uploaded snapshot (${okCount}/${LEAGUES.length} leagues fresh) at ${savedAt}.`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
