// Tests for worker/boxerbook.ts, run against a trimmed real Boxerbook response
// (test/fixtures/boxing/boxerbook-schedule.json, from misc\boxing-samples, 2026-12-12).
// Run: npm test
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { LEAGUES } from "../worker/leagues";
import { parseBoxing, restatusBoxing } from "../worker/boxerbook";

const fixture = JSON.parse(
  readFileSync(new URL("./fixtures/boxing/boxerbook-schedule.json", import.meta.url), "utf8"),
);
const boxing = LEAGUES.find((l) => l.key === "boxing")!;
const at = (iso: string) => Date.parse(iso);

describe("parseBoxing", () => {
  const events = parseBoxing(boxing, fixture, at("2026-12-12T21:00:00Z"));

  it("keeps only cards with a start time and a US-watchable broadcast", () => {
    // Dropped: Cape Town (no start time), Monte Carlo (DAZN Japan only).
    expect(events.map((e) => e.id)).toEqual(["boxing-11874", "boxing-12897", "boxing-21050"]);
  });

  it("one fighting row per card: main event in display order, title text as subtitle", () => {
    const bivol = events[0];
    expect(bivol.kind).toBe("fighting");
    expect(bivol.sport).toBe("Fighting");
    expect(bivol.league).toBe("Boxing");
    expect(bivol.title).toBe("Dmitry Bivol vs Callum Smith");
    expect(bivol.subtitle).toBe("WBA, IBF and WBO light heavyweight titles");
    expect(bivol.start).toBe("2026-12-12T22:00:00.000Z");
    expect(bivol.result).toBeNull();
  });

  it("uses the main_event bout when marked, else 'Fight Card' with no title text", () => {
    expect(events[1].title).toBe("Erislandy Lara vs Tim Tszyu");
    const kissimmee = events[2];
    expect(kissimmee.title).toBe("Luis Lopez-Vargas vs Angel Daniel Garcia");
    expect(kissimmee.subtitle).toBe("Fight Card");
  });

  it("badges: US / US-es / worldwide platforms only, de-duplicated", () => {
    expect(events[0].networks.map((n) => n.name)).toEqual(["DAZN"]);
    expect(events[1].networks.map((n) => n.name)).toEqual(["DAZN"]); // not Kayo / Main Event (AU)
    expect(events[2].networks.map((n) => n.name)).toEqual(["YouTube", "ProBox TV"]);
  });

  it("status comes from the clock: pre, then in for 4 h, then post", () => {
    expect(events[0].status).toBe("pre");
    const [inEv] = restatusBoxing([events[0]], at("2026-12-12T23:00:00Z"));
    expect(inEv.status).toBe("in");
    const [postEv] = restatusBoxing([events[0]], at("2026-12-13T02:30:00Z"));
    expect(postEv.status).toBe("post");
  });
});
