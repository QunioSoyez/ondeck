// Standings page: fetches /api/standings and shows the top 5 of each division / conference,
// grouped by Sport > League. The data only changes every ~3 h, so it refreshes every 5 min.
import type { LeagueStandings, StandingsResponse } from "../shared/types";

const REFRESH_MS = 5 * 60_000;

const panel = document.querySelector<HTMLElement>("#panel")!;
const updatedEl = document.querySelector<HTMLElement>("#updated")!;
const noticeEl = document.querySelector<HTMLElement>("#notice")!;
const jumpEl = document.querySelector<HTMLElement>("#jump")!;
const headerEl = document.querySelector<HTMLElement>(".top")!;

let data: StandingsResponse | null = null;

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

function sportId(sport: string): string {
  return "sport-" + sport.toLowerCase().replace(/[^a-z0-9]+/g, "-");
}

// "just now", "25 min ago", "2 h ago"
function ago(iso: string): string {
  const min = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  if (!Number.isFinite(min) || min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  return `${Math.round(min / 60)} h ago`;
}

function leagueHtml(lg: LeagueStandings, stale: boolean): string {
  const head =
    `<h3>${esc(lg.league)}` +
    (lg.season ? ` <span class="season">${esc(lg.season)}</span>` : "") +
    (stale ? ` <span class="flag delayed">older data</span>` : "") +
    `</h3>`;
  const groups = lg.groups
    .map((g) => {
      const title = g.title === lg.league ? "" : `<h4>${esc(g.title)}</h4>`;
      const cols = lg.columns.map((c) => `<th class="num">${esc(c)}</th>`).join("");
      const rows = g.rows
        .map((r, i) =>
          `<tr><td class="pos">${i + 1}</td>` +
          `<td class="tm"><span class="full">${esc(r.name)}</span><span class="short">${esc(r.short)}</span></td>` +
          r.values.map((v) => `<td class="num">${esc(v)}</td>`).join("") +
          `</tr>`)
        .join("");
      return `<div class="sgroup">${title}<table class="stand">` +
        `<thead><tr><th class="pos">#</th><th class="tm">Team</th>${cols}</tr></thead>` +
        `<tbody>${rows}</tbody></table></div>`;
    })
    .join("");
  return `<section class="league">${head}${groups}</section>`;
}

function render(): void {
  if (!data) return;

  if (data.leagues.length === 0) {
    jumpEl.innerHTML = "";
    panel.innerHTML = `<p class="empty">Standings not available yet. Check back soon.</p>`;
    return;
  }

  const sports = [...new Set(data.leagues.map((l) => l.sport))];
  jumpEl.innerHTML = sports
    .map((sp) => `<button class="pill" data-jump="${esc(sp)}">${esc(sp)}</button>`)
    .join("");

  const stale = new Set(data.stale);
  let html = "";
  let sport = "";
  for (const lg of data.leagues) {
    if (lg.sport !== sport) {
      if (sport) html += `</section>`;
      sport = lg.sport;
      html += `<section class="sport" id="${sportId(sport)}"><h2 class="sport-head">${esc(sport)}</h2>`;
    }
    html += leagueHtml(lg, stale.has(lg.league));
  }
  html += `</section>`;
  panel.innerHTML = html;
}

function renderStatus(error?: string): void {
  if (data) {
    const when = `Standings updated ${ago(data.generatedAt)}`;
    updatedEl.textContent = error ? `${when} · retrying…` : when;
    const problems = [
      data.stale.length ? `Showing older standings for ${data.stale.join(", ")}.` : "",
      data.failed.length && data.leagues.length ? `Couldn't load ${data.failed.join(", ")}.` : "",
    ].filter(Boolean);
    noticeEl.hidden = problems.length === 0;
    noticeEl.textContent = problems.join(" ");
  } else if (error) {
    panel.innerHTML = `<p class="empty">Couldn't load standings. Retrying…</p>`;
  }
}

async function load(): Promise<void> {
  try {
    const res = await fetch("/api/standings", { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    data = (await res.json()) as StandingsResponse;
    renderStatus();
    render();
  } catch (err) {
    console.error("OnDeck standings load failed:", err);
    renderStatus(String(err));
  }
}

jumpEl.addEventListener("click", (ev) => {
  const pill = (ev.target as HTMLElement).closest<HTMLButtonElement>(".pill");
  if (!pill?.dataset.jump) return;
  document.getElementById(sportId(pill.dataset.jump))?.scrollIntoView({ behavior: "smooth", block: "start" });
});

// Keep scroll targets clear of the sticky header (its height changes on phones).
new ResizeObserver(() => {
  document.documentElement.style.setProperty("--header-h", `${headerEl.offsetHeight}px`);
}).observe(headerEl);

setInterval(load, REFRESH_MS);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") load();
});

load();
