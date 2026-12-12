// OnDeck Worker: serves /api/* (the page itself is served by Cloudflare static assets).
//
// Production: /api/events reads the snapshot that the QSBOX1 homelab collector
// (collector/collect.ts) uploads to KV every 15 min. No ESPN fetching or parsing here,
// which keeps each request well under the Workers Free plan's 10 ms CPU limit.
//
// /api/standings reads the "standings" key the same collector refreshes about every 3 h.
//
// Local dev: set LIVE_FETCH=1 in .dev.vars (gitignored, see .dev.vars.example) to fetch
// ESPN live instead, so `npm run dev` works without a snapshot in local KV. Boxing (Boxerbook)
// also needs BOXERBOOK_API_KEY in .dev.vars.
import type {
  EventsResponse, LeagueStandings, Snapshot, SportEvent, StandingsResponse, StandingsSnapshot,
} from "../shared/types";
import { LEAGUES, WINDOW_HOURS } from "./leagues";
import { inWindow } from "./espn";
import { fetchEvents } from "./providers";
import { restatusBoxing } from "./boxerbook";
import { STANDINGS, fetchStandings } from "./standings";

const CACHE_SECONDS = 60;          // how long one response is reused (memory + edge cache)
const SNAPSHOT_KEY = "snapshot";   // must match collector/collect.ts
const SNAPSHOT_STALE_MINUTES = 60; // older than this = collector has stopped; flag every league

const STANDINGS_KEY = "standings";       // must match collector/collect.ts
const STANDINGS_CACHE_SECONDS = 300;     // standings change every ~3 h, so cache longer
const STANDINGS_STALE_HOURS = 12;        // a league older than this is flagged "older data"

type WorkerEnv = Env & { LIVE_FETCH?: string; BOXERBOOK_API_KEY?: string };

// Per-isolate memory cache. Helps on workers.dev, where the Cache API does nothing.
let memo: { at: number; body: string } | null = null;
let standingsMemo: { at: number; body: string } | null = null;

function finish(now: number, generatedAt: string, used: SportEvent[], stale: string[], failed: string[]): EventsResponse {
  const events = used
    .filter((e) => inWindow(e, now, WINDOW_HOURS))
    .sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
  return { generatedAt, windowHours: WINDOW_HOURS, events, stale, failed };
}

// Production path: read the collector's snapshot from KV.
async function fromSnapshot(env: WorkerEnv): Promise<EventsResponse> {
  const now = Date.now();
  const snap = await env.LAST_GOOD.get<Snapshot>(SNAPSHOT_KEY, "json").catch(() => null);
  const collectorDown = !snap || now - Date.parse(snap.savedAt) > SNAPSHOT_STALE_MINUTES * 60_000;

  const used: SportEvent[] = [];
  const stale: string[] = [];
  const failed: string[] = [];
  for (const lg of LEAGUES) {
    const entry = snap?.leagues?.[lg.key];
    if (!entry) {
      failed.push(lg.name);
      continue;
    }
    used.push(...entry.events);
    // Carried over from an earlier run (ESPN failed for it), or the whole snapshot is old.
    if (collectorDown || entry.savedAt !== snap!.savedAt) stale.push(lg.name);
  }
  if (!snap) console.error(`KV key "${SNAPSHOT_KEY}" missing: has the collector run?`);

  return finish(now, snap?.savedAt ?? new Date(now).toISOString(), used, stale, failed);
}

// Local dev only: leagues with refreshMinutes (Boxing: 100 requests/day) are fetched at most
// that often, so leaving the dev page open doesn't use up the daily quota.
const liveMemo = new Map<string, { at: number; events: SportEvent[] }>();

async function liveLeague(lg: (typeof LEAGUES)[number], now: number, env: WorkerEnv): Promise<SportEvent[]> {
  const prev = liveMemo.get(lg.key);
  if (lg.refreshMinutes && prev && now - prev.at < lg.refreshMinutes * 60_000) {
    return lg.provider === "boxerbook" ? restatusBoxing(prev.events, now) : prev.events;
  }
  const events = await fetchEvents(lg, now, WINDOW_HOURS, { boxerbook: env.BOXERBOOK_API_KEY });
  if (lg.refreshMinutes) liveMemo.set(lg.key, { at: now, events });
  return events;
}

// Local dev path: fetch every provider live (needs more CPU than the Free plan allows; dev only).
async function live(env: WorkerEnv): Promise<EventsResponse> {
  const now = Date.now();
  const results = await Promise.allSettled(LEAGUES.map((lg) => liveLeague(lg, now, env)));
  const used: SportEvent[] = [];
  const failed: string[] = [];
  results.forEach((r, i) => {
    if (r.status === "fulfilled") used.push(...r.value);
    else {
      console.error(`league ${LEAGUES[i].key} failed:`, String(r.reason));
      failed.push(LEAGUES[i].name);
    }
  });
  return finish(now, new Date(now).toISOString(), used, [], failed);
}

function jsonResponse(body: string, maxAge = CACHE_SECONDS): Response {
  return new Response(body, {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": `public, max-age=${maxAge}`,
    },
  });
}

// ---------- standings ----------

function finishStandings(now: number, generatedAt: string, leagues: Record<string, LeagueStandings>): StandingsResponse {
  const out: LeagueStandings[] = [];
  const stale: string[] = [];
  const failed: string[] = [];
  for (const cfg of STANDINGS) {
    const lg = leagues[cfg.key];
    const name = LEAGUES.find((l) => l.key === cfg.key)?.name ?? cfg.key;
    if (!lg) {
      failed.push(name);
      continue;
    }
    out.push(lg);
    if (now - Date.parse(lg.savedAt) > STANDINGS_STALE_HOURS * 3_600_000) stale.push(name);
  }
  out.sort((a, b) => a.sportOrder - b.sportOrder || a.leagueOrder - b.leagueOrder);
  return { generatedAt, leagues: out, stale, failed };
}

async function standingsFromKv(env: WorkerEnv): Promise<StandingsResponse> {
  const now = Date.now();
  const snap = await env.LAST_GOOD.get<StandingsSnapshot>(STANDINGS_KEY, "json").catch(() => null);
  if (!snap) console.error(`KV key "${STANDINGS_KEY}" missing: has the collector refreshed standings yet?`);
  return finishStandings(now, snap?.savedAt ?? new Date(now).toISOString(), snap?.leagues ?? {});
}

// Local dev only (LIVE_FETCH=1).
async function standingsLive(): Promise<StandingsResponse> {
  const now = Date.now();
  const savedAt = new Date(now).toISOString();
  const results = await Promise.allSettled(STANDINGS.map((cfg) => fetchStandings(cfg, savedAt)));
  const leagues: Record<string, LeagueStandings> = {};
  results.forEach((r, i) => {
    if (r.status === "fulfilled") leagues[STANDINGS[i].key] = r.value;
    else console.error(`standings ${STANDINGS[i].key} failed:`, String(r.reason));
  });
  return finishStandings(now, savedAt, leagues);
}

async function handleStandings(request: Request, env: WorkerEnv, ctx: ExecutionContext): Promise<Response> {
  if (standingsMemo && Date.now() - standingsMemo.at < STANDINGS_CACHE_SECONDS * 1000) {
    return jsonResponse(standingsMemo.body, STANDINGS_CACHE_SECONDS);
  }

  const cache = caches.default;
  const key = new Request(new URL("/api/standings", request.url).toString());
  const hit = await cache.match(key);
  if (hit) return hit;

  const data = env.LIVE_FETCH === "1" ? await standingsLive() : await standingsFromKv(env);
  const body = JSON.stringify(data);
  standingsMemo = { at: Date.now(), body };
  const res = jsonResponse(body, STANDINGS_CACHE_SECONDS);
  ctx.waitUntil(cache.put(key, res.clone()));
  return res;
}

async function handleEvents(request: Request, env: WorkerEnv, ctx: ExecutionContext): Promise<Response> {
  if (memo && Date.now() - memo.at < CACHE_SECONDS * 1000) return jsonResponse(memo.body);

  const cache = caches.default;
  const key = new Request(new URL("/api/events", request.url).toString());
  const hit = await cache.match(key);
  if (hit) return hit;

  const data = env.LIVE_FETCH === "1" ? await live(env) : await fromSnapshot(env);
  const body = JSON.stringify(data);
  memo = { at: Date.now(), body };
  const res = jsonResponse(body);
  ctx.waitUntil(cache.put(key, res.clone()));
  return res;
}

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/api/events") return handleEvents(request, env, ctx);
    if (url.pathname === "/api/standings") return handleStandings(request, env, ctx);

    if (url.pathname === "/api/health") {
      return Response.json({ ok: true, time: new Date().toISOString() });
    }

    return Response.json({ error: "Not found" }, { status: 404 });
  },
} satisfies ExportedHandler<Env>;
