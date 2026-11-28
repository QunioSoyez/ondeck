// OnDeck Worker: serves /api/* (the page itself is served by Cloudflare static assets).
import type { EventsResponse, SportEvent } from "../shared/types";
import { LEAGUES, WINDOW_HOURS } from "./leagues";
import { fetchLeague, inWindow } from "./espn";

const CACHE_SECONDS = 60;          // how long one ESPN pull is reused
const LAST_GOOD_KEY = "last-good"; // single KV key holding every league's last good data
const LAST_GOOD_SAVE_MINUTES = 15; // how often that key is rewritten (keeps KV writes low)

interface LastGood {
  savedAt: string;
  leagues: Record<string, SportEvent[]>;
}

// Per-isolate memory cache. Helps on workers.dev, where the Cache API does nothing.
let memo: { at: number; body: string } | null = null;

async function buildEvents(env: Env, ctx: ExecutionContext): Promise<EventsResponse> {
  const now = Date.now();
  const [results, lastGood] = await Promise.all([
    Promise.allSettled(LEAGUES.map((lg) => fetchLeague(lg, now, WINDOW_HOURS))),
    env.LAST_GOOD.get<LastGood>(LAST_GOOD_KEY, "json").catch(() => null),
  ]);

  const fresh: Record<string, SportEvent[]> = {};
  const used: SportEvent[] = [];
  const stale: string[] = [];
  const failed: string[] = [];

  results.forEach((r, i) => {
    const lg = LEAGUES[i];
    if (r.status === "fulfilled") {
      fresh[lg.key] = r.value;
      used.push(...r.value);
    } else {
      console.error(`league ${lg.key} failed:`, String(r.reason));
      const prev = lastGood?.leagues?.[lg.key];
      if (prev) {
        used.push(...prev);
        stale.push(lg.name);
      } else {
        failed.push(lg.name);
      }
    }
  });

  // Refresh the last-good copy every LAST_GOOD_SAVE_MINUTES, keeping old data for failed leagues.
  const age = lastGood ? now - Date.parse(lastGood.savedAt) : Infinity;
  if (age > LAST_GOOD_SAVE_MINUTES * 60_000 && Object.keys(fresh).length > 0) {
    const next: LastGood = {
      savedAt: new Date(now).toISOString(),
      leagues: { ...(lastGood?.leagues ?? {}), ...fresh },
    };
    ctx.waitUntil(env.LAST_GOOD.put(LAST_GOOD_KEY, JSON.stringify(next)));
  }

  const events = used
    .filter((e) => inWindow(e, now, WINDOW_HOURS))
    .sort((a, b) => Date.parse(a.start) - Date.parse(b.start));

  return { generatedAt: new Date(now).toISOString(), windowHours: WINDOW_HOURS, events, stale, failed };
}

function jsonResponse(body: string): Response {
  return new Response(body, {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": `public, max-age=${CACHE_SECONDS}`,
    },
  });
}

async function handleEvents(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  if (memo && Date.now() - memo.at < CACHE_SECONDS * 1000) return jsonResponse(memo.body);

  const cache = caches.default;
  const key = new Request(new URL("/api/events", request.url).toString());
  const hit = await cache.match(key);
  if (hit) return hit;

  const body = JSON.stringify(await buildEvents(env, ctx));
  memo = { at: Date.now(), body };
  const res = jsonResponse(body);
  ctx.waitUntil(cache.put(key, res.clone()));
  return res;
}

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/api/events") return handleEvents(request, env, ctx);

    if (url.pathname === "/api/health") {
      return Response.json({ ok: true, time: new Date().toISOString() });
    }

    return Response.json({ error: "Not found" }, { status: 404 });
  },
} satisfies ExportedHandler<Env>;
