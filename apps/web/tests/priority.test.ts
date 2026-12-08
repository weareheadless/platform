import { describe, expect, it } from "vitest";

import type { OpportunityRow } from "../src/lib/crawlseo";
import { evidenceSummary, priorityOf, sortOpportunities } from "../src/lib/priority";

function row(over: Partial<OpportunityRow> = {}): OpportunityRow {
  return {
    id: "op",
    title: "A recommendation",
    status: "detected",
    type: "O3_content_gap",
    pageUrl: "https://example.test/page",
    newPage: false,
    action: "Add the missing section.",
    successMeasure: "The page answers the question.",
    decisionReady: true,
    evidenceClass: "measured",
    score: 76,
    ...over,
  };
}

describe("priority is derived from evidence, not a bare score", () => {
  it("calls a measured, ready, strong row Now", () => {
    expect(priorityOf(row())).toBe("now");
  });
  it("keeps a measured row that is not ready at Next", () => {
    expect(priorityOf(row({ decisionReady: false, score: 95 }))).toBe("next");
  });
  it("does not promote a low measured score to Now", () => {
    expect(priorityOf(row({ score: 59 }))).toBe("next");
  });
  it("treats a crawl observation as Next", () => {
    expect(priorityOf(row({ evidenceClass: "technical", score: 10 }))).toBe("next");
  });
  it("treats an estimate as Later and a hypothesis as Unscored", () => {
    expect(priorityOf(row({ evidenceClass: "estimated", score: 90 }))).toBe("later");
    expect(priorityOf(row({ evidenceClass: "hypothesis", score: 90 }))).toBe("unscored");
    expect(priorityOf(row({ evidenceClass: null, score: null }))).toBe("unscored");
  });
});

describe("the board's order", () => {
  it("puts Now before Next before Later before Unscored", () => {
    const rows = [
      row({ id: "unscored", evidenceClass: null, score: null }),
      row({ id: "later", evidenceClass: "estimated", score: 90 }),
      row({ id: "next", evidenceClass: "technical", score: 10 }),
      row({ id: "now", score: 76 }),
    ];
    expect(sortOpportunities(rows, "priority").map((entry) => entry.id)).toEqual(["now", "next", "later", "unscored"]);
  });
  it("orders by evidence class when asked for evidence", () => {
    const rows = [
      row({ id: "estimated", evidenceClass: "estimated", score: 99 }),
      row({ id: "measured", score: 10 }),
      row({ id: "technical", evidenceClass: "technical", score: 50 }),
    ];
    expect(sortOpportunities(rows, "evidence").map((entry) => entry.id)).toEqual(["measured", "technical", "estimated"]);
  });
  it("orders newest first when asked for newest", () => {
    const rows = [
      row({ id: "old", firstDetectedAt: "2026-11-01T00:00:00Z" }),
      row({ id: "new", firstDetectedAt: "2026-12-01T00:00:00Z" }),
    ];
    expect(sortOpportunities(rows, "newest").map((entry) => entry.id)).toEqual(["new", "old"]);
  });
});

describe("the evidence line", () => {
  it("shows the measured query with its numbers", () => {
    const text = evidenceSummary(
      row({ evidence: { query: "alex karp height", impressions: 390, clicks: 12, position: 29.4, windowDays: 28 } }),
    );
    expect(text).toBe("‘alex karp height’ · 390 impressions · 12 clicks · #29");
  });
  it("omits zero clicks rather than printing them", () => {
    const text = evidenceSummary(
      row({ evidence: { query: "a query", impressions: 12, clicks: 0, position: null, windowDays: 28 } }),
    );
    expect(text).toBe("‘a query’ · 12 impressions");
  });
  it("says how many queries were measured when the summary is missing", () => {
    expect(evidenceSummary(row({ queries: ["a", "b"] }))).toBe("Measured · 2 queries");
  });
  it("never invents a query for an unmeasured row", () => {
    expect(evidenceSummary(row({ evidenceClass: "technical", score: 4 }))).toBe("Checked by crawl");
    expect(evidenceSummary(row({ evidenceClass: null, score: null }))).toBe("No measured query");
  });
});
