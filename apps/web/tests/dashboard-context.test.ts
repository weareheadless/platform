import { describe, expect, it } from "vitest";

import { dashboardSnapshot, type DashboardFacts } from "../src/lib/dashboard-context";

/**
 * The assistant answers dashboard questions from the records, so the block it reads must carry
 * the records and never a plausible substitute. These pin the wording that makes that possible.
 */
const facts: DashboardFacts = {
  attention: ["Search run failed · 2 h ago"],
  runs: [
    { lane: "article", status: "succeeded", summary: "Two posts published", at: new Date(Date.now() - 3 * 3_600_000).toISOString() },
    { lane: "social", status: "failed", summary: "Rate limited", at: new Date(Date.now() - 5 * 3_600_000).toISOString() },
  ],
  counts: { published: 12, ready: 3 },
  next: ["How to keep a fern alive", "Pots for small flats"],
  recent: ["Winter light for houseplants"],
  traffic: { state: "read", clicks: 1204, impressions: 48300, sessions: 312, observed: "2026-12-08T06:00:00Z" },
};

describe("what the assistant is told about the dashboard", () => {
  const block = dashboardSnapshot(facts);

  it("tells it the numbers are this turn's records, not something to improve on", () => {
    expect(block).toMatch(/read just now/i);
    expect(block).toMatch(/not a summary you may improve on/i);
  });

  it("lets it answer questions, and change the site only when asked", () => {
    expect(block).toMatch(/A question is a question/);
    expect(block).toMatch(/change the site only when the owner asks/i);
  });

  it("carries the attention items and the recent runs", () => {
    expect(block).toContain("Search run failed · 2 h ago");
    expect(block).toContain("article — succeeded");
    expect(block).toContain("social — failed 5 h ago (Rate limited)");
  });

  it("carries the post counts and the titles on both sides", () => {
    expect(block).toContain("12 published in total; 3 made and waiting to go out");
    expect(block).toContain('Coming up: "How to keep a fern alive", "Pots for small flats"');
    expect(block).toContain('Most recently out: "Winter light for houseplants"');
  });

  it("carries the traffic as the numbers it read, with when they were measured", () => {
    expect(block).toContain("1,204 clicks and 48,300 impressions from search; 312 sessions on the site (measured 2026-12-08T06:00:00Z).");
  });

  it("says a traffic read failed instead of showing zeros", () => {
    expect(dashboardSnapshot({ ...facts, traffic: { state: "unreadable" } })).toContain("could not be read just now");
    expect(dashboardSnapshot({ ...facts, traffic: { state: "not-connected" } })).toContain("no search project is connected");
  });

  it("says a record is empty instead of inventing one", () => {
    const empty = dashboardSnapshot({ attention: [], runs: [], counts: {}, next: [], recent: [], traffic: { state: "not-connected" } });
    expect(empty).toContain("Waiting on a person: nothing recorded.");
    expect(empty).toContain("Recent runs: none recorded.");
    expect(empty).toContain("0 published in total; 0 made and waiting to go out.");
  });
});
