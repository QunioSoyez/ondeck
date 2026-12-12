// Which leagues OnDeck shows, in display order, and how to fetch each one.
// Most come from ESPN (worker/espn.ts); boxing comes from Boxerbook (worker/boxerbook.ts).
import type { EventKind } from "../shared/types";

// Rolling window: Last 24 = finished in the last N hours, Next 24 = starts in the next N hours.
export const WINDOW_HOURS = 24;

// ESPN gives no end time for team games, so a finished game is treated as ending this many
// hours after it started. Lets Last 24 include games that started up to N + buffer hours ago.
export const FINISHED_BUFFER_HOURS = 4;

// Sport display order.
export const SPORT_ORDER = [
  "Football", "Basketball", "Baseball", "Hockey", "Soccer", "Golf", "Tennis", "Racing", "Fighting",
];

export interface League {
  key: string;       // short id, used for last-good storage
  sport: string;
  name: string;      // shown as the league heading
  provider?: "espn" | "boxerbook"; // data source, default "espn"
  path: string;      // ESPN path after /sports/ (unused for other providers)
  kind: EventKind;
  query?: string;    // extra ESPN query params
  college?: boolean; // apply the Top 25 / national TV filter
  // perDay  = one request per Eastern date (team sports: ESPN rejects date ranges;
  //           tennis: ranges skip tournaments already under way)
  // range   = one request with dates=YYYYMMDD-YYYYMMDD (works for racing / MMA)
  // current = ESPN's default board (golf: shows the current/next tournament)
  fetchMode: "perDay" | "range" | "current";
  // Collector only. Fetch at most every N minutes; in between, reuse the previous snapshot's
  // events (Boxerbook's free key allows 100 requests/day, the collector runs 96 times/day).
  refreshMinutes?: number;
  // Collector only. Keep events from the previous snapshot that the source no longer lists
  // (Boxerbook's schedule starts at today, so last night's cards would vanish from Last 24).
  keepPast?: boolean;
}

export const LEAGUES: League[] = [
  { key: "nfl",   sport: "Football",   name: "NFL",   path: "football/nfl", kind: "team", fetchMode: "perDay" },
  { key: "ncaaf", sport: "Football",   name: "NCAAF", path: "football/college-football", kind: "team", query: "groups=80&limit=300", college: true, fetchMode: "perDay" },
  { key: "nba",   sport: "Basketball", name: "NBA",   path: "basketball/nba", kind: "team", fetchMode: "perDay" },
  { key: "wnba",  sport: "Basketball", name: "WNBA",  path: "basketball/wnba", kind: "team", fetchMode: "perDay" },
  { key: "ncaab", sport: "Basketball", name: "NCAAB", path: "basketball/mens-college-basketball", kind: "team", query: "groups=50&limit=400", college: true, fetchMode: "perDay" },
  { key: "ncaaw", sport: "Basketball", name: "NCAAW", path: "basketball/womens-college-basketball", kind: "team", query: "groups=50&limit=400", college: true, fetchMode: "perDay" },
  { key: "mlb",   sport: "Baseball",   name: "MLB",   path: "baseball/mlb", kind: "team", fetchMode: "perDay" },
  { key: "ncaabb", sport: "Baseball",  name: "NCAA Baseball", path: "baseball/college-baseball", kind: "team", query: "limit=400", college: true, fetchMode: "perDay" },
  { key: "nhl",   sport: "Hockey",     name: "NHL",   path: "hockey/nhl", kind: "team", fetchMode: "perDay" },
  { key: "ncaah", sport: "Hockey",     name: "NCAA Hockey", path: "hockey/mens-college-hockey", kind: "team", query: "limit=400", college: true, fetchMode: "perDay" },
  { key: "epl",   sport: "Soccer",     name: "Premier League",   path: "soccer/eng.1", kind: "team", fetchMode: "perDay" },
  { key: "ucl",   sport: "Soccer",     name: "Champions League", path: "soccer/uefa.champions", kind: "team", fetchMode: "perDay" },
  { key: "mls",   sport: "Soccer",     name: "MLS",   path: "soccer/usa.1", kind: "team", fetchMode: "perDay" },
  { key: "pga",   sport: "Golf",       name: "PGA Tour", path: "golf/pga", kind: "golf", fetchMode: "current" },
  { key: "dpwt",  sport: "Golf",       name: "DP World Tour", path: "golf/eur", kind: "golf", fetchMode: "current" },
  { key: "atp",   sport: "Tennis",     name: "ATP",   path: "tennis/atp", kind: "tennis", fetchMode: "perDay" },
  { key: "wta",   sport: "Tennis",     name: "WTA",   path: "tennis/wta", kind: "tennis", fetchMode: "perDay" },
  { key: "f1",    sport: "Racing",     name: "F1",    path: "racing/f1", kind: "racing", fetchMode: "range" },
  { key: "nascar", sport: "Racing",    name: "NASCAR Cup", path: "racing/nascar-premier", kind: "racing", fetchMode: "range" },
  { key: "indycar", sport: "Racing",   name: "IndyCar", path: "racing/irl", kind: "racing", fetchMode: "range" },
  { key: "ufc",   sport: "Fighting",   name: "UFC",   path: "mma/ufc", kind: "fighting", fetchMode: "range" },
  { key: "pfl",   sport: "Fighting",   name: "PFL",   path: "mma/pfl", kind: "fighting", fetchMode: "range" },
  { key: "bellator", sport: "Fighting", name: "Bellator", path: "mma/bellator", kind: "fighting", fetchMode: "range" },
  // Boxing isn't in ESPN's API. Boxerbook's 30-day schedule; cards with a US-watchable broadcaster only.
  { key: "boxing", sport: "Fighting", name: "Boxing", provider: "boxerbook", path: "", kind: "fighting", fetchMode: "current", refreshMinutes: 60, keepPast: true },
];
