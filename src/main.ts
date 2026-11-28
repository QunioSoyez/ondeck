// OnDeck page: fetches /api/events, splits into Now / Later / Before tabs,
// groups by Sport > League, and refreshes every minute.
import type { EventsResponse, Side, SportEvent } from "../shared/types";

type Tab = "now" | "later" | "before";
const TABS: Tab[] = ["now", "later", "before"];
const REFRESH_MS = 60_000;
const EMPTY_TEXT: Record<Tab, string> = {
  now: "Nothing live right now. Check Later for what's coming up.",
  later: "Nothing else scheduled in the next 24 hours.",
  before: "No finished games in the last 24 hours.",
};

const panel = document.querySelector<HTMLElement>("#panel")!;
const updatedEl = document.querySelector<HTMLElement>("#updated")!;
const noticeEl = document.querySelector<HTMLElement>("#notice")!;
const jumpEl = document.querySelector<HTMLElement>("#jump")!;
const headerEl = document.querySelector<HTMLElement>(".top")!;
const tabButtons = [...document.querySelectorAll<HTMLButtonElement>(".tab")];
document.querySelector<HTMLElement>("#tz")!.textContent =
  Intl.DateTimeFormat().resolvedOptions().timeZone;

let data: EventsResponse | null = null;
let current: Tab = tabFromHash();

// ---------- collapsed sports (remembered in this browser) ----------

const COLLAPSED_KEY = "ondeck.collapsed";

function loadCollapsed(): Set<string> {
  try {
    const raw = localStorage.getItem(COLLAPSED_KEY);
    const arr: unknown = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(arr) ? arr.filter((x): x is string => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}

const collapsed = loadCollapsed();

function saveCollapsed(): void {
  try {
    localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...collapsed]));
  } catch {
    /* storage unavailable (private mode etc.): just don't remember */
  }
}

function sportId(sport: string): string {
  return "sport-" + sport.toLowerCase().replace(/[^a-z0-9]+/g, "-");
}

// ---------- helpers ----------

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

function tabFromHash(): Tab {
  const h = location.hash.slice(1) as Tab;
  return TABS.includes(h) ? h : "now";
}

function bucket(e: SportEvent): Tab {
  if (e.status === "in") return "now";
  if (e.status === "post") return "before";
  return "later";
}

const timeFmt = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const dayFmt = new Intl.DateTimeFormat(undefined, { weekday: "short" });

function sameLocalDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

function whenHtml(e: SportEvent): string {
  if (e.status === "in") return `<span class="live-dot">LIVE</span>`;
  const d = new Date(e.start);
  const day = sameLocalDay(d, new Date()) ? "" : `<span class="day">${esc(dayFmt.format(d))}</span>`;
  const label = e.status === "post" ? `<span class="day">${day ? esc(dayFmt.format(d)) + " · " : ""}Final</span>` : day;
  return `${label}${esc(timeFmt.format(d))}`;
}

function flagHtml(e: SportEvent): string {
  return e.flag ? `<span class="flag ${e.flag}">${esc(e.flag)}</span>` : "";
}

function teamHtml(s: Side, final: boolean, other: Side): string {
  const cls = final ? (s.winner ? "winner" : other.winner ? "loser" : "") : "";
  const rank = s.rank ? `<span class="rank">${s.rank}</span>` : "";
  const score = final && s.score !== null ? `<span class="score">${esc(s.score)}</span>` : "";
  return `<div class="team ${cls}">${rank}<span class="name">${esc(s.name)}</span>${score}</div>`;
}

function matchHtml(e: SportEvent): string {
  const sub = e.subtitle || e.detail;
  const subHtml = sub ? `<div class="sub">${esc(sub)}</div>` : "";

  if (e.kind === "team" && e.away && e.home) {
    const final = e.status === "post" && !e.flag;
    if (final) {
      // Finished: stacked, with scores and winner highlighted.
      return `<div class="teams">${teamHtml(e.away, true, e.home)}${teamHtml(e.home, true, e.away)}</div>${flagHtml(e)}${subHtml}`;
    }
    const sep = e.neutral ? "vs" : "@";
    const side = (s: Side) => `${s.rank ? `<span class="rank">${s.rank}</span> ` : ""}${esc(s.name)}`;
    return `<div class="teams teams-inline">${side(e.away)}<span class="sep">${sep}</span>${side(e.home)}${flagHtml(e)}</div>${subHtml}`;
  }

  const result = e.result ? `<div class="result">${esc(e.result)}</div>` : "";
  return `<div class="title">${esc(e.title)}${flagHtml(e)}</div>${subHtml}${result}`;
}

function netsHtml(e: SportEvent): string {
  if (e.networks.length === 0) return `<div class="nets"><span class="net none">No TV listed</span></div>`;
  const badges = e.networks
    .map((n) => `<span class="net ${n.local ? "local" : ""}" title="${n.local ? "Local / regional" : "National"}${n.kind ? " " + n.kind : ""}">${esc(n.name)}</span>`)
    .join("");
  return `<div class="nets">${badges}</div>`;
}

// ---------- render ----------

function render(): void {
  tabButtons.forEach((b) => b.setAttribute("aria-selected", String(b.dataset.tab === current)));
  if (!data) return;

  const counts: Record<Tab, number> = { now: 0, later: 0, before: 0 };
  for (const e of data.events) counts[bucket(e)]++;
  for (const b of tabButtons) {
    const t = b.dataset.tab as Tab;
    const c = b.querySelector<HTMLElement>(".count")!;
    c.textContent = String(counts[t]);
    c.classList.toggle("live", t === "now" && counts.now > 0);
  }

  const list = data.events.filter((e) => bucket(e) === current);
  list.sort((a, b) =>
    a.sportOrder - b.sportOrder ||
    a.leagueOrder - b.leagueOrder ||
    (current === "before"
      ? Date.parse(b.start) - Date.parse(a.start) // most recent first
      : Date.parse(a.start) - Date.parse(b.start)),
  );

  // Games per sport, in display order (list is already sorted by sport).
  const perSport = new Map<string, number>();
  for (const e of list) perSport.set(e.sport, (perSport.get(e.sport) ?? 0) + 1);

  jumpEl.innerHTML = [...perSport]
    .map(([sp, n]) =>
      `<button class="pill ${collapsed.has(sp) ? "collapsed" : ""}" data-jump="${esc(sp)}">${esc(sp)}<span class="n">${n}</span></button>`)
    .join("");

  if (list.length === 0) {
    panel.innerHTML = `<p class="empty">${EMPTY_TEXT[current]}</p>`;
    return;
  }

  let html = "";
  let sport = "";
  let league = "";
  for (const e of list) {
    if (e.sport !== sport) {
      if (league) html += `</section>`;
      if (sport) html += `</section>`;
      sport = e.sport;
      league = "";
      const isCollapsed = collapsed.has(sport);
      html +=
        `<section class="sport ${isCollapsed ? "collapsed" : ""}" id="${sportId(sport)}">` +
        `<h2><button class="sport-toggle" data-sport="${esc(sport)}" aria-expanded="${!isCollapsed}">` +
        `${esc(sport)} <span class="n">${perSport.get(sport)}</span><span class="chev" aria-hidden="true">&#9662;</span>` +
        `</button></h2>`;
    }
    if (e.league !== league) {
      if (league) html += `</section>`;
      league = e.league;
      html += `<section class="league"><h3>${esc(league)}</h3>`;
    }
    html += `<div class="game"><div class="when">${whenHtml(e)}</div><div class="match">${matchHtml(e)}</div>${netsHtml(e)}</div>`;
  }
  html += `</section></section>`;
  panel.innerHTML = html;
}

function renderStatus(error?: string): void {
  if (data) {
    const at = timeFmt.format(new Date(data.generatedAt));
    updatedEl.textContent = error ? `Updated ${at} · retrying…` : `Updated ${at}`;
    const problems = [
      data.stale.length ? `Showing older data for ${data.stale.join(", ")}.` : "",
      data.failed.length ? `Couldn't load ${data.failed.join(", ")}.` : "",
    ].filter(Boolean);
    noticeEl.hidden = problems.length === 0;
    noticeEl.textContent = problems.join(" ");
  } else if (error) {
    panel.innerHTML = `<p class="empty">Couldn't load games. Retrying…</p>`;
  }
}

// ---------- data ----------

async function load(): Promise<void> {
  try {
    const res = await fetch("/api/events", { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    data = (await res.json()) as EventsResponse;
    renderStatus();
    render();
  } catch (err) {
    console.error("OnDeck load failed:", err);
    renderStatus(String(err));
  }
}

// ---------- events ----------

tabButtons.forEach((b) =>
  b.addEventListener("click", () => {
    current = b.dataset.tab as Tab;
    history.replaceState(null, "", `#${current}`);
    render();
    window.scrollTo({ top: 0 });
  }),
);
window.addEventListener("hashchange", () => {
  current = tabFromHash();
  render();
});

// Collapse / expand a sport by clicking its heading.
panel.addEventListener("click", (ev) => {
  const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>(".sport-toggle");
  if (!btn?.dataset.sport) return;
  const sp = btn.dataset.sport;
  if (collapsed.has(sp)) collapsed.delete(sp);
  else collapsed.add(sp);
  saveCollapsed();
  render();
});

// Jump to a sport: expand it if collapsed, then scroll to it.
jumpEl.addEventListener("click", (ev) => {
  const pill = (ev.target as HTMLElement).closest<HTMLButtonElement>(".pill");
  if (!pill?.dataset.jump) return;
  const sp = pill.dataset.jump;
  if (collapsed.delete(sp)) {
    saveCollapsed();
    render();
  }
  document.getElementById(sportId(sp))?.scrollIntoView({ behavior: "smooth", block: "start" });
});

// Keep scroll targets clear of the sticky header (its height changes on phones).
new ResizeObserver(() => {
  document.documentElement.style.setProperty("--header-h", `${headerEl.offsetHeight}px`);
}).observe(headerEl);

// Refresh every minute; also right away when the tab comes back into view.
setInterval(load, REFRESH_MS);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") load();
});

render();
load();
