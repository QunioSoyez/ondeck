// ESPN provider: fetches one league's scoreboards and turns them into SportEvents.
// ESPN's API is unofficial/undocumented, so everything ESPN-specific lives in this file.
/* eslint-disable @typescript-eslint/no-explicit-any */
import type { Flag, Network, Side, SportEvent, Status } from "../shared/types";
import { SPORT_ORDER, LEAGUES, FINISHED_BUFFER_HOURS, type League } from "./leagues";

const BASE = "https://site.api.espn.com/apis/site/v2/sports";
const FETCH_TIMEOUT_MS = 8000;
const HOUR = 3_600_000;

// ---------- dates ----------

// ESPN's "dates" parameter uses US Eastern calendar days, as YYYYMMDD.
function etDate(ms: number): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date(ms));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return get("year") + get("month") + get("day");
}

function urlsFor(lg: League, now: number, windowHours: number): string[] {
  const base = `${BASE}/${lg.path}/scoreboard`;
  const extra = lg.query ? `&${lg.query}` : "";
  // Look back the extra buffer so games that started > N hours ago but finished within N are fetched.
  const from = etDate(now - (windowHours + FINISHED_BUFFER_HOURS) * HOUR);
  const to = etDate(now + windowHours * HOUR);

  if (lg.fetchMode === "current") return [`${base}${lg.query ? `?${lg.query}` : ""}`];
  if (lg.fetchMode === "range") return [`${base}?dates=${from}-${to}${extra}`];

  const days = [...new Set([from, etDate(now), to])];
  return days.map((d) => `${base}?dates=${d}${extra}`);
}

async function fetchJson(url: string): Promise<any> {
  const res = await fetch(url, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) {
    res.body?.cancel();
    throw new Error(`ESPN ${res.status} for ${url}`);
  }
  return res.json();
}

// ---------- pieces ----------

interface StatusInfo { status: Status; flag: Flag; final: boolean; shortDetail: string | null }

function statusOf(raw: any): StatusInfo {
  const t = raw?.type ?? {};
  const status: Status = t.state === "in" || t.state === "post" ? t.state : "pre";
  const name = String(t.name ?? "");
  let flag: Flag = null;
  if (name.includes("POSTPONED")) flag = "postponed";
  else if (name.includes("CANCEL")) flag = "canceled";
  else if (name.includes("SUSPENDED")) flag = "suspended";
  else if (name.includes("DELAY")) flag = "delayed";
  const final = status === "post" && t.completed === true && flag === null;
  return { status, flag, final, shortDetail: t.shortDetail ?? t.detail ?? null };
}

// Broadcasts: national first, radio dropped, duplicates merged.
function networksOf(comp: any): Network[] {
  const out = new Map<string, Network>();
  for (const g of comp?.geoBroadcasts ?? []) {
    const name: string | undefined = g?.media?.shortName;
    if (!name) continue;
    const type = String(g?.type?.shortName ?? "").toLowerCase();
    if (type === "radio") continue;
    const market = String(g?.market?.type ?? "").toLowerCase();
    const kind = type === "tv" ? "tv" : type === "streaming" ? "streaming" : null;
    const local = market === "home" || market === "away";
    const prev = out.get(name);
    if (!prev || (prev.local && !local)) out.set(name, { name, kind, local });
  }
  // Some sports (F1, UFC, golf) only have a plain list of names.
  if (out.size === 0) {
    for (const b of comp?.broadcasts ?? []) {
      for (const name of b?.names ?? []) {
        if (typeof name === "string" && !out.has(name)) out.set(name, { name, kind: null, local: false });
      }
    }
  }
  return [...out.values()].sort((a, b) => Number(a.local) - Number(b.local));
}

function rankOf(c: any): number | null {
  const r = c?.curatedRank?.current;
  return typeof r === "number" && r >= 1 && r <= 25 ? r : null; // ESPN uses 99 for unranked
}

function sideOf(c: any, showScore: boolean): Side {
  const t = c?.team ?? {};
  return {
    name: t.displayName ?? t.name ?? "TBD",
    short: t.shortDisplayName ?? t.name ?? t.abbreviation ?? "TBD",
    abbr: t.abbreviation ?? "",
    rank: rankOf(c),
    score: showScore ? (c?.score ?? null) : null,
    winner: showScore && c?.winner === true,
  };
}

function winnerName(comp: any): string | null {
  const list: any[] = comp?.competitors ?? [];
  const w = list.find((x) => x?.winner === true) ?? list.find((x) => x?.order === 1);
  const a = w?.athlete ?? {};
  return a.displayName ?? a.shortName ?? w?.team?.displayName ?? null;
}

function base(lg: League) {
  return {
    sport: lg.sport,
    sportOrder: SPORT_ORDER.indexOf(lg.sport),
    league: lg.name,
    leagueOrder: LEAGUES.indexOf(lg),
  };
}

// ---------- per kind ----------

function teamEvents(lg: League, e: any): SportEvent[] {
  const comp = e?.competitions?.[0];
  if (!comp) return [];
  const cs: any[] = comp.competitors ?? [];
  const home = cs.find((x) => x?.homeAway === "home") ?? cs[0];
  const away = cs.find((x) => x?.homeAway === "away") ?? cs[1];
  if (!home || !away) return [];

  const s = statusOf(comp.status ?? e.status);
  const networks = networksOf(comp);

  // College: keep only games with a Top 25 team or a national TV broadcast.
  if (lg.college) {
    const ranked = cs.some((x) => rankOf(x) !== null);
    const nationalTv = networks.some((n) => !n.local && n.kind === "tv");
    if (!ranked && !nationalTv) return [];
  }

  return [{
    ...base(lg),
    id: `${lg.key}-${e.id}`,
    kind: "team",
    title: e.shortName ?? e.name ?? "",
    subtitle: comp.notes?.[0]?.headline ?? null,
    away: sideOf(away, s.final),
    home: sideOf(home, s.final),
    neutral: comp.neutralSite === true,
    start: comp.date ?? e.date,
    end: null,
    status: s.status,
    detail: null, // no live clock/period by design
    flag: s.flag,
    result: null,
    networks,
  }];
}

function golfEvents(lg: League, e: any): SportEvent[] {
  const comp = e?.competitions?.[0];
  const s = statusOf(e.status);
  return [{
    ...base(lg),
    id: `${lg.key}-${e.id}`,
    kind: "golf",
    title: e.name ?? e.shortName ?? "",
    subtitle: null,
    away: null, home: null, neutral: false,
    start: e.date,
    end: e.endDate ?? null,
    status: s.status,
    detail: s.status === "in" ? s.shortDetail : null,
    flag: s.flag,
    result: s.final ? prefix("Winner: ", winnerName(comp)) : null,
    networks: networksOf(comp),
  }];
}

const SESSION_LABELS: Record<string, string> = { Qual: "Qualifying", Race: "Race" };

function racingEvents(lg: League, e: any): SportEvent[] {
  const out: SportEvent[] = [];
  for (const comp of e?.competitions ?? []) {
    const abbr = String(comp?.type?.abbreviation ?? "");
    if (abbr.startsWith("FP")) continue; // skip practice sessions
    const s = statusOf(comp.status);
    out.push({
      ...base(lg),
      id: `${lg.key}-${e.id}-${comp.id}`,
      kind: "racing",
      title: e.name ?? e.shortName ?? "",
      // NASCAR / IndyCar list only the race, with a blank session name.
      subtitle: SESSION_LABELS[abbr] ?? (comp?.type?.text || abbr || "Race"),
      away: null, home: null, neutral: false,
      start: comp.date,
      end: null,
      status: s.status,
      detail: null,
      flag: s.flag,
      result: s.final ? prefix("Winner: ", winnerName(comp)) : null,
      networks: networksOf(comp),
    });
  }
  return out;
}

// UFC: ESPN lists each fight separately with no card labels, so group fights
// by start time. Earliest block = prelims, latest = main card.
function fightingEvents(lg: League, e: any): SportEvent[] {
  const groups = new Map<string, any[]>();
  for (const comp of e?.competitions ?? []) {
    const t = comp?.date ?? e.date;
    groups.set(t, [...(groups.get(t) ?? []), comp]);
  }
  const times = [...groups.keys()].sort();
  const labels =
    times.length === 1 ? ["Fight Card"] :
    times.length === 2 ? ["Prelims", "Main Card"] :
    times.length === 3 ? ["Early Prelims", "Prelims", "Main Card"] :
    times.map((_, i) => (i === times.length - 1 ? "Main Card" : `Card ${i + 1}`));

  return times.map((t, i) => {
    const comps = groups.get(t)!;
    const states = comps.map((c) => statusOf(c.status));
    const status: Status =
      states.every((x) => x.status === "post") ? "post" :
      states.some((x) => x.status !== "pre") ? "in" : "pre";
    const nets = new Map<string, Network>();
    for (const c of comps) for (const n of networksOf(c)) if (!nets.has(n.name)) nets.set(n.name, n);
    return {
      ...base(lg),
      id: `${lg.key}-${e.id}-${i}`,
      kind: "fighting" as const,
      title: e.name ?? e.shortName ?? "",
      subtitle: labels[i] ?? null,
      away: null, home: null, neutral: false,
      start: t,
      end: null,
      status,
      detail: null,
      flag: states.find((x) => x.flag)?.flag ?? null,
      result: null, // no fight results: keeps it spoiler-light
      networks: [...nets.values()],
    };
  });
}

// Tennis: one row per tournament (like golf). ESPN's tournament status isn't reliable (it can say
// "Final" before the final is played), so status comes from the dates, and a tournament only counts
// as finished early when its singles final has a real winner. Matches live under groupings
// (Men's Singles, Women's Doubles, ...); only the singles draw is used.
function tennisEvents(lg: League, e: any, now: number): SportEvent[] {
  const start: string | undefined = e?.date;
  if (!start) return [];
  const end: string | null = e?.endDate ?? null;
  const groupings: any[] = e?.groupings ?? [];
  const singles = groupings.find((g) => String(g?.grouping?.slug ?? "").endsWith("singles")) ?? groupings[0];
  const matches: any[] = [...(singles?.competitions ?? [])]
    .sort((a, b) => String(a?.date ?? "").localeCompare(String(b?.date ?? "")));

  // Winner only when a player is actually flagged (ESPN has "finished" finals with no winner).
  const final = matches.find((m) => m?.round?.displayName === "Final" && statusOf(m.status).final);
  const champ = final?.competitors?.find((c: any) => c?.winner === true);
  const winner: string | null = champ?.athlete?.displayName ?? champ?.athlete?.shortName ?? null;

  const status: Status =
    winner || (end && now > Date.parse(end)) ? "post" :
    now >= Date.parse(start) ? "in" : "pre";

  // While it's on: the round being played, else the next one coming up.
  const live = matches.find((m) => statusOf(m.status).status === "in");
  const next = matches.find((m) => statusOf(m.status).status === "pre");
  const round = (m: any): string | null => m?.round?.displayName ?? null;
  const detail =
    status !== "in" ? null :
    live ? round(live) :
    next && round(next) ? `Next: ${round(next)}` : null;

  const nets = new Map<string, Network>();
  for (const m of matches) for (const n of networksOf(m)) if (!nets.has(n.name)) nets.set(n.name, n);

  return [{
    ...base(lg),
    id: `${lg.key}-${e.id}`,
    kind: "tennis",
    title: e.name ?? e.shortName ?? "",
    subtitle: null,
    away: null, home: null, neutral: false,
    start,
    end,
    status,
    detail,
    flag: null,
    result: status === "post" ? prefix("Winner: ", winner) : null,
    networks: [...nets.values()],
  }];
}

function prefix(p: string, v: string | null): string | null {
  return v ? p + v : null;
}

// ---------- public ----------

/** Fetch and normalize one league. Throws if any ESPN request for it fails. */
export async function fetchLeague(lg: League, now: number, windowHours: number): Promise<SportEvent[]> {
  const pages = await Promise.all(urlsFor(lg, now, windowHours).map(fetchJson));
  const seen = new Set<string>();
  const out: SportEvent[] = [];
  for (const page of pages) {
    for (const e of page?.events ?? []) {
      const list =
        lg.kind === "team" ? teamEvents(lg, e) :
        lg.kind === "golf" ? golfEvents(lg, e) :
        lg.kind === "racing" ? racingEvents(lg, e) :
        lg.kind === "tennis" ? tennisEvents(lg, e, now) :
        fightingEvents(lg, e);
      for (const ev of list) {
        if (seen.has(ev.id)) continue;
        seen.add(ev.id);
        out.push(ev);
      }
    }
  }
  return out;
}

/**
 * Rolling window: live always; finished games that (roughly) ended within the last N hours;
 * everything else starting within the last/next N hours.
 */
export function inWindow(ev: SportEvent, now: number, windowHours: number): boolean {
  if (ev.status === "in") return true;
  const from = now - windowHours * HOUR;
  const to = now + windowHours * HOUR;
  const start = Date.parse(ev.start);
  if (ev.end) return start <= to && Date.parse(ev.end) >= from; // multi-day (golf)
  // Finished: estimated end (start + buffer) must be within the last N hours.
  if (ev.status === "post") return start + FINISHED_BUFFER_HOURS * HOUR >= from && start <= to;
  return start >= from && start <= to;
}
