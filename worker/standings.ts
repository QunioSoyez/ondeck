// ESPN standings: which leagues get a Standings section, and how to turn ESPN's
// standings tree into the top 5 of each division / conference.
// Used by the collector (every ~3 h) and by the Worker in local dev (LIVE_FETCH=1).
//
// Notes from probing ESPN (2026-11-30):
//  - Endpoint is /apis/v2/sports/{path}/standings (NOT /apis/site/v2, which returns only a link).
//  - Entries are NOT in standings order (NBA comes back worst-first), so we sort.
//  - ?level=3 gives divisions for NFL / MLB / NHL.
//  - College entries repeat each stat for home/away/etc. with a prefixed type
//    ("homerecord_gamesbehind"); only the unprefixed one is the real value.
/* eslint-disable @typescript-eslint/no-explicit-any */
import type { LeagueStandings, StandingGroup, StandingRow } from "../shared/types";
import { LEAGUES, SPORT_ORDER } from "./leagues";

const BASE = "https://site.api.espn.com/apis/v2/sports";
const FETCH_TIMEOUT_MS = 8000;

export const TOP_N = 5;

export interface StandingsLeague {
  key: string;      // must match a key in LEAGUES
  path: string;     // ESPN path after /sports/
  query?: string;   // e.g. "level=3"
  groups?: string[]; // ESPN group abbreviations to keep (case-insensitive); omit = all
  sortBy: "playoffSeed" | "rank";
  columns: { label: string; stat: string }[];
}

const RECORD_PCT_GB = [
  { label: "W-L", stat: "overall" },
  { label: "PCT", stat: "winPercent" },
  { label: "GB", stat: "gamesBehind" },
];
const COLLEGE = [
  { label: "Overall", stat: "overall" },
  { label: "GB", stat: "gamesBehind" },
];
const SOCCER = [
  { label: "W", stat: "wins" },
  { label: "D", stat: "ties" },
  { label: "L", stat: "losses" },
  { label: "PTS", stat: "points" },
];
const MAJOR_CONFS = ["sec", "big10", "acc", "big12"];

// In the same order as LEAGUES. PGA and UFC have no standings.
export const STANDINGS: StandingsLeague[] = [
  { key: "nfl",   path: "football/nfl", query: "level=3", sortBy: "playoffSeed",
    columns: [{ label: "W-L-T", stat: "overall" }, { label: "PCT", stat: "winPercent" }, { label: "GB", stat: "gamesBehind" }] },
  { key: "ncaaf", path: "football/college-football", groups: MAJOR_CONFS, sortBy: "playoffSeed", columns: COLLEGE },
  { key: "nba",   path: "basketball/nba", sortBy: "playoffSeed", columns: RECORD_PCT_GB },
  { key: "wnba",  path: "basketball/wnba", sortBy: "playoffSeed", columns: RECORD_PCT_GB },
  { key: "ncaab", path: "basketball/mens-college-basketball", groups: [...MAJOR_CONFS, "bige"], sortBy: "playoffSeed", columns: COLLEGE },
  { key: "mlb",   path: "baseball/mlb", query: "level=3", sortBy: "playoffSeed", columns: RECORD_PCT_GB },
  { key: "nhl",   path: "hockey/nhl", query: "level=3", sortBy: "playoffSeed",
    columns: [{ label: "W", stat: "wins" }, { label: "L", stat: "losses" }, { label: "OTL", stat: "otLosses" }, { label: "PTS", stat: "points" }] },
  { key: "epl",   path: "soccer/eng.1", sortBy: "rank", columns: SOCCER },
  { key: "ucl",   path: "soccer/uefa.champions", sortBy: "rank", columns: SOCCER },
  { key: "mls",   path: "soccer/usa.1", sortBy: "rank", columns: SOCCER },
  { key: "f1",    path: "racing/f1", groups: ["driver"], sortBy: "rank", columns: [{ label: "PTS", stat: "points" }] },
];

// ---------- parsing ----------

// Find a stat by name (or by type, e.g. F1 points is name "championshipPts", type "points"),
// ignoring the prefixed home/away/etc. copies.
function findStat(entry: any, stat: string): any | undefined {
  const want = stat.toLowerCase();
  const main = (entry?.stats ?? []).filter((s: any) => !String(s?.type ?? "").includes("_"));
  return main.find((s: any) => String(s?.name ?? "").toLowerCase() === want)
    ?? main.find((s: any) => String(s?.type ?? "").toLowerCase() === want);
}

function sortValue(entry: any, stat: string): number {
  const v = Number(findStat(entry, stat)?.value);
  return Number.isFinite(v) && v > 0 ? v : Infinity; // missing / 0 sorts last
}

function rowOf(entry: any, columns: StandingsLeague["columns"]): StandingRow {
  const who = entry?.team ?? entry?.athlete ?? {};
  const name = String(who.displayName ?? "?");
  return {
    name,
    short: String(who.shortDisplayName ?? who.shortName ?? name),
    abbr: String(who.abbreviation ?? ""),
    values: columns.map((c) => {
      const v = findStat(entry, c.stat)?.displayValue;
      return v === undefined || v === null || v === "" ? "-" : String(v);
    }),
  };
}

// Leaf nodes of ESPN's tree are the ones that hold entries.
function leaves(node: any, out: any[] = []): any[] {
  if (node?.standings?.entries?.length) out.push(node);
  for (const c of node?.children ?? []) leaves(c, out);
  return out;
}

// "2026-27 English Premier League" -> "2026-27"; "2026 MLS" -> "2026"; no label -> the season year.
function seasonOf(leaf: any): string {
  const st = leaf?.standings ?? {};
  const m = String(st.seasonDisplayName ?? "").match(/^\d{4}(-\d{2})?/);
  return m ? m[0] : String(st.season ?? "");
}

export function parseStandings(cfg: StandingsLeague, json: any): { season: string; groups: StandingGroup[] } {
  const lg = LEAGUES.find((l) => l.key === cfg.key);
  const keep = cfg.groups?.map((g) => g.toLowerCase());
  const picked = leaves(json).filter(
    (n) => !keep || keep.includes(String(n.abbreviation ?? "").toLowerCase()),
  );
  // One-table leagues (EPL, UCL, F1 drivers) are titled with the league name, not ESPN's group name.
  const single = picked.length === 1 && (!keep || keep.length === 1);
  const groups = picked.map((n): StandingGroup => ({
    title: single ? (lg?.name ?? String(n.name ?? "")) : String(n.name ?? ""),
    rows: [...n.standings.entries]
      .sort((a, b) => sortValue(a, cfg.sortBy) - sortValue(b, cfg.sortBy))
      .slice(0, TOP_N)
      .map((e) => rowOf(e, cfg.columns)),
  }));
  return { season: picked.length ? seasonOf(picked[0]) : "", groups };
}

// ---------- fetching ----------

export async function fetchStandings(cfg: StandingsLeague, savedAt: string): Promise<LeagueStandings> {
  const lg = LEAGUES.find((l) => l.key === cfg.key);
  if (!lg) throw new Error(`standings: no league "${cfg.key}" in LEAGUES`);
  const url = `${BASE}/${cfg.path}/standings${cfg.query ? `?${cfg.query}` : ""}`;
  const res = await fetch(url, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) {
    res.body?.cancel();
    throw new Error(`ESPN ${res.status} for ${url}`);
  }
  const { season, groups } = parseStandings(cfg, await res.json());
  if (groups.length === 0) throw new Error(`no standings groups for ${lg.name}`);
  return {
    key: lg.key,
    league: lg.name,
    sport: lg.sport,
    sportOrder: SPORT_ORDER.indexOf(lg.sport),
    leagueOrder: LEAGUES.indexOf(lg),
    season,
    columns: cfg.columns.map((c) => c.label),
    groups,
    savedAt,
  };
}
