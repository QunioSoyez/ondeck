<p align="center">
  <a href="https://whatsondeck.live"><img src="images/OnDeck-Logo-x500.png" alt="OnDeck" width="320"></a>
</p>

<p align="center"><b>What's on right now, what's coming up, and where to watch it.</b><br>
<a href="https://whatsondeck.live">whatsondeck.live</a></p>

---

OnDeck is a fast, dark-mode sports TV guide. It shows games in a rolling 24-hour window, grouped by sport and league, with a badge for every TV network and streaming service carrying each one. No live scores, no stats, no clutter.

## Features

- **Now / Next 24 / Last 24** tabs: live games, games starting in the next 24 hours, and games that finished in the last 24 (with final scores)
- **Sport > League > Game** grouping, collapsible sports (remembered in your browser) and jump-to-sport pills
- **Where to watch:** national TV, streaming and regional channels as badges
- **Standings** page: top 5 of each division / conference, refreshed about every 3 hours
- Times in your local time zone; the page refreshes itself every minute
- No accounts, no cookies, no tracking

## Leagues

NFL, college football, NBA, WNBA, men's and women's college basketball, MLB, college baseball, NHL, college hockey, MLS, Premier League, Champions League, PGA Tour, DP World Tour, ATP, WTA, Formula 1, NASCAR Cup, IndyCar, UFC, PFL, Bellator and boxing.

College games are limited to Top 25 teams or national TV. Boxing is limited to cards you can watch in the US.

## How it works

```
QSBOX1 (homelab)                         Cloudflare
┌──────────────────────┐   KV upload    ┌─────────────────────────────┐
│ collector (Docker)   │ ─────────────▶ │ Workers KV: snapshot,       │
│ every 15 min:        │                │             standings       │
│  ESPN + Boxerbook    │                │ Worker: /api/events,        │
└──────────────────────┘                │         /api/standings      │
                                        │ static pages (Vite build)   │
                                        └─────────────────────────────┘
```

- **Collector** (`collector/collect.ts`): fetches every league, keeps a failing league's last good data for a while, and uploads one JSON snapshot to Workers KV. It runs in Docker on a homelab box, so the Worker never parses the large source feeds and stays within the Workers Free CPU limit.
- **Worker** (`worker/index.ts`): serves the pages and reads the snapshot from KV, cached for 60 seconds.
- **Providers:** `worker/espn.ts` (everything except boxing) and `worker/boxerbook.ts` (boxing), picked per league by `worker/providers.ts`.
- **Frontend:** Vite + TypeScript, no framework.

## Local development

Requires Node.js.

```bash
npm install
cp .dev.vars.example .dev.vars   # LIVE_FETCH=1 fetches live data (local KV is empty)
npm run dev                      # http://localhost:5173
```

| Script | What it does |
| --- | --- |
| `npm run dev` | Local dev server (pages + Worker) |
| `npm run check` | Type-check (browser and Worker configs) |
| `npm test` | Vitest parser tests against saved real responses |
| `npm run build` | Production build |
| `npx tsx collector/collect.ts` | Collector dry run (no Cloudflare variables = fetch and summarize, upload nothing) |

Deploys happen automatically: every push to `main` is built and deployed by Cloudflare Workers Builds.

## Data sources

- Schedules and TV listings: ESPN's public scoreboard API (unofficial, undocumented).
- Boxing: Data from [Boxerbook](https://boxerbook.com) (https://boxerbook.com).

OnDeck is a free, non-commercial personal project. It isn't affiliated with ESPN, Boxerbook or any league.
