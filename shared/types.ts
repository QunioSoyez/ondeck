// Shapes shared by the Worker (which builds them) and the page (which displays them).

export type Status = "pre" | "in" | "post";
export type Flag = "postponed" | "canceled" | "delayed" | "suspended" | null;
export type EventKind = "team" | "golf" | "racing" | "fighting" | "tennis";

export interface Side {
  name: string;        // "New York Knicks"
  short: string;       // "Knicks"
  abbr: string;        // "NY"
  rank: number | null; // college Top 25 rank, else null
  score: string | null; // only filled in for finished games
  winner: boolean;     // only true for finished games
}

export interface Network {
  name: string;                          // "ESPN", "Prime Video", "NESN"
  kind: "tv" | "streaming" | null;       // null when ESPN doesn't say
  local: boolean;                        // true = home/away regional channel
}

export interface SportEvent {
  id: string;
  sport: string;          // "Football"
  sportOrder: number;     // sort position of the sport
  league: string;         // "NCAAF"
  leagueOrder: number;    // sort position of the league
  kind: EventKind;
  title: string;          // event name (team games: ESPN short name, e.g. "MICH @ OSU")
  subtitle: string | null; // "Qualifying", "Main Card", "NBA Cup - Group Play", ...
  away: Side | null;      // team games only
  home: Side | null;      // team games only
  neutral: boolean;       // neutral site: show "vs" instead of "@"
  start: string;          // ISO time (UTC)
  end: string | null;     // multi-day events (golf, tennis) only
  status: Status;
  detail: string | null;  // golf / tennis only, e.g. "Round 3", "Next: Final"
  flag: Flag;
  result: string | null;  // finished non-team events, e.g. "Winner: K. Antonelli"
  networks: Network[];
}

export interface EventsResponse {
  generatedAt: string;
  windowHours: number;
  events: SportEvent[];
  stale: string[];   // leagues served from last-good data because ESPN failed
  failed: string[];  // leagues with no data at all
}

// What the QSBOX1 collector stores in KV (key "snapshot") and the Worker reads back.
// Each league keeps the time it was last fetched successfully, so a league that failed on the
// latest run can be carried over from an earlier run and shown as "older data".
export interface Snapshot {
  savedAt: string; // when the collector last ran
  leagues: Record<string, {
    savedAt: string;    // last run this league's data was good (= snapshot savedAt when fresh)
    fetchedAt?: string; // when the source was last actually called (leagues with refreshMinutes)
    events: SportEvent[];
  }>;
}

// ---------- standings (the /standings/ page) ----------

// One team (or F1 driver). `values` lines up with LeagueStandings.columns.
export interface StandingRow {
  name: string;     // "Buffalo Bills"
  short: string;    // "Bills"
  abbr: string;     // "BUF"
  values: string[]; // e.g. ["10-1", ".909", "-"]
}

// One division / conference / table, already sorted and cut to the top 5.
export interface StandingGroup {
  title: string; // "AFC East", "Eastern Conference", "Premier League"
  rows: StandingRow[];
}

export interface LeagueStandings {
  key: string;         // league key from worker/leagues.ts ("nfl")
  league: string;      // "NFL"
  sport: string;       // "Football"
  sportOrder: number;
  leagueOrder: number;
  season: string;      // "2026", "2026-27"
  columns: string[];   // ["W-L-T", "PCT", "GB"]
  groups: StandingGroup[];
  savedAt: string;     // when this league was last fetched successfully
}

// What the collector stores in KV (key "standings"), refreshed about every 3 hours.
export interface StandingsSnapshot {
  savedAt: string; // when standings were last refreshed
  leagues: Record<string, LeagueStandings>;
}

// What /api/standings returns to the page.
export interface StandingsResponse {
  generatedAt: string;
  leagues: LeagueStandings[]; // in display order
  stale: string[];            // league names whose data is over 12 h old
  failed: string[];           // league names with no standings at all
}
