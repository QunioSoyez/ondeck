// Tests for worker/standings.ts, run against trimmed real ESPN responses in test/fixtures/standings/.
// Run: npm test
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { STANDINGS, TOP_N, parseStandings, type StandingsLeague } from "../worker/standings";

const fixture = (key: string) =>
  JSON.parse(readFileSync(new URL(`./fixtures/standings/${key}.json`, import.meta.url), "utf8"));
const cfg = (key: string): StandingsLeague => {
  const c = STANDINGS.find((s) => s.key === key);
  if (!c) throw new Error(`no config for ${key}`);
  return c;
};

describe("parseStandings", () => {
  it("nfl: 8 divisions, AFC East first, Bills on top", () => {
    const { season, groups } = parseStandings(cfg("nfl"), fixture("nfl"));
    expect(season).toBe("2026");
    expect(groups).toHaveLength(8);
    expect(groups[0].title).toBe("AFC East");
    expect(groups[0].rows[0].short).toBe("Bills");
    expect(groups[0].rows[0].values).toEqual(["10-1", ".909", "-"]);
    expect(groups[0].rows).toHaveLength(4); // whole division
  });

  it("nba: conferences sorted best-first (ESPN sends them worst-first), cut to top 5", () => {
    const { season, groups } = parseStandings(cfg("nba"), fixture("nba"));
    expect(season).toBe("2026-27");
    expect(groups.map((g) => g.title)).toEqual(["Eastern Conference", "Western Conference"]);
    expect(groups[0].rows).toHaveLength(TOP_N);
    expect(groups[0].rows[0].short).not.toBe("Bucks"); // Bucks are ESPN's first entry but 15th seed
    const gbs = groups[0].rows.map((r) => r.values[2]);
    expect(gbs[0]).toBe("-"); // conference leader
  });

  it("nhl: W/L/OTL/PTS columns, Senators lead the Atlantic", () => {
    const { groups } = parseStandings(cfg("nhl"), fixture("nhl"));
    expect(cfg("nhl").columns.map((c) => c.label)).toEqual(["W", "L", "OTL", "PTS"]);
    expect(groups[0].title).toBe("Atlantic Division");
    expect(groups[0].rows[0].short).toBe("Senators");
    expect(groups[0].rows[0].values).toEqual(["18", "8", "3", "39"]);
  });

  it("ncaaf: only the four major conferences, and the main stat (not home/away) is used", () => {
    const { groups } = parseStandings(cfg("ncaaf"), fixture("ncaaf"));
    expect(groups.map((g) => g.title).sort()).toEqual(
      ["Atlantic Coast Conference", "Big 12 Conference", "Big Ten Conference", "Southeastern Conference"],
    );
    for (const g of groups) {
      expect(g.rows.length).toBeLessThanOrEqual(TOP_N);
      expect(g.rows[0].values[1]).toBe("-"); // leader is 0 games behind
    }
  });

  it("epl: one group titled with the league name, Arsenal first, short season label", () => {
    const { season, groups } = parseStandings(cfg("epl"), fixture("epl"));
    expect(season).toBe("2026-27");
    expect(groups).toHaveLength(1);
    expect(groups[0].title).toBe("Premier League");
    expect(groups[0].rows[0].short).toBe("Arsenal");
    expect(groups[0].rows[0].values).toEqual(["9", "2", "1", "29"]);
  });

  it("f1: drivers only, titled F1, Antonelli first with 427 points", () => {
    const { groups } = parseStandings(cfg("f1"), fixture("f1"));
    expect(groups).toHaveLength(1);
    expect(groups[0].title).toBe("F1");
    expect(groups[0].rows[0].name).toBe("Kimi Antonelli");
    expect(groups[0].rows[0].values).toEqual(["427"]);
  });

  it("an entry missing the sort stat sorts last instead of crashing", () => {
    const json = fixture("epl");
    const entries = json.children[0].standings.entries;
    const arsenal = entries.find((e: any) => e.team.abbreviation === "ARS");
    arsenal.stats = arsenal.stats.filter((s: any) => s.name !== "rank");
    const { groups } = parseStandings({ ...cfg("epl") }, json);
    expect(groups[0].rows[0].short).not.toBe("Arsenal");
    expect(groups[0].rows.map((r) => r.short)).not.toContain("Arsenal"); // 20th now, outside top 5
  });

  it("a configured group missing from ESPN is skipped without error", () => {
    const c = { ...cfg("ncaaf"), groups: ["sec", "nope"] };
    const { groups } = parseStandings(c, fixture("ncaaf"));
    expect(groups.map((g) => g.title)).toEqual(["Southeastern Conference"]);
  });

  it("a missing stat shows as '-'", () => {
    const c = { ...cfg("epl"), columns: [{ label: "X", stat: "notAStat" }] };
    const { groups } = parseStandings(c, fixture("epl"));
    expect(groups[0].rows[0].values).toEqual(["-"]);
  });
});
