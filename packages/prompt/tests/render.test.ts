import { describe, expect, it } from "vitest";

import { WorkBrief, decisionReady } from "@platform/contracts/brief";
import { renderAgentPrompt } from "@platform/prompt";

const brief: WorkBrief = {
  schemaVersion: "1.0",
  opportunityId: "opp_1",
  title: "Answer the buyer's question on the Tulum page",
  summary: "The page ranks but does not answer the deposit question.",
  status: "accepted",
  pageUrl: "https://www.example.com/tulum",
  newPage: false,
  queries: ["tulum deposit"],
  pageQueries: [
    { query: "tulum deposit", impressions: 420, clicks: 12, position: 8.2 },
    { query: "tulum condo deposit", impressions: 130, clicks: 1, position: null },
  ],
  action: "Add a section that explains what a buyer can verify before a deposit.",
  successMeasure: "Position for 'tulum deposit' improves by at least 3 places in 28 days.",
  pageQueryCount: 5,
  pageQueryWindowDays: 28,
  executions: [],
};

describe("agent prompt", () => {
  it("renders the Wix prompt from the brief, verbatim where the brief has words", () => {
    const text = renderAgentPrompt(brief, { domain: "www.example.com", platform: "wix" });
    expect(text).toContain("https://www.example.com/tulum");
    expect(text).toContain('"tulum deposit": 420 impressions, position 8.2');
    expect(text).toContain('"tulum condo deposit": 130 impressions, position not recorded');
    expect(text).toContain("(3 more queries were not listed here.)");
    expect(text).toContain(brief.action!);
    expect(text).toContain(brief.successMeasure!);
    expect(text).toContain("Wix");
  });

  it("says not recorded instead of inventing a missing field", () => {
    const sparse: WorkBrief = {
      ...brief,
      action: null,
      successMeasure: null,
      pageUrl: null,
      queries: null,
      pageQueries: [],
      newPage: null,
      pageQueryCount: 0,
      pageQueryWindowDays: 0,
    };
    const text = renderAgentPrompt(sparse, { domain: "www.example.com", platform: "unknown" });
    expect(text).toContain("not recorded");
    expect(text).toContain("No measured queries were recorded for this page.");
    expect(text).not.toContain("undefined");
  });

  it("keeps the brief's measured queries: a payload field is never defaulted away", () => {
    const text = renderAgentPrompt(brief, { domain: "www.example.com", platform: "wix" });
    expect(text).not.toContain("No measured queries were recorded");
    expect(text).toContain("over 28 days");
  });

  it("names a new page when the brief has no URL yet", () => {
    const text = renderAgentPrompt({ ...brief, newPage: true, pageUrl: null }, { domain: "www.example.com", platform: "repo" });
    expect(text).toContain("Create a new page");
    expect(text).toContain("repository");
  });

  it("renders an accepted monthly initiative with its outcome, pages, rules and cards", () => {
    const initiative: WorkBrief = {
      ...brief,
      initiativeId: "init-1",
      status: "accepted",
      outcome: "Every buyer page says where the property is and what it costs.",
      pages: ["/guides/playa", "/buy/"],
      doneWhen: "Each page answers its own question in the first two paragraphs.",
      reviewDate: "2027-01-15T00:00:00.000Z",
      editorialRules: ["Write in the owner's voice.", "Give answers, not homework."],
      attachedCards: [{ id: "card-1", title: "Explain the deposit", status: "accepted", type: "O3_content_gap" }],
    };
    const parsed = WorkBrief.parse(initiative);
    expect(parsed.pages).toEqual(["/guides/playa", "/buy/"]);
    const text = renderAgentPrompt(parsed, { domain: "www.example.com", platform: "wix" });
    expect(text).toContain("## Outcome");
    expect(text).toContain(initiative.outcome!);
    expect(text).toContain("/guides/playa");
    expect(text).toContain("/buy/");
    expect(text).toContain("## Done when");
    expect(text).toContain(initiative.doneWhen!);
    expect(text).toContain("## Review date");
    expect(text).toContain("2027-01-15");
    expect(text).toContain("## Editorial rules");
    expect(text).toContain("Give answers, not homework.");
    expect(text).toContain("card-1: Explain the deposit");
  });
});

describe("decision readiness", () => {
  it("requires an actionable status, a page, an action and a measure", () => {
    expect(decisionReady({ status: "accepted", pageUrl: "https://x/a", action: "do", successMeasure: "then" })).toBe(true);
    expect(decisionReady({ status: "detected", newPage: true, action: "do", successMeasure: "then" })).toBe(true);
    expect(decisionReady({ status: "detected", pageUrl: "https://x/a", action: "do", successMeasure: "" })).toBe(false);
    expect(decisionReady({ status: "closed", pageUrl: "https://x/a", action: "do", successMeasure: "then" })).toBe(false);
    expect(decisionReady({ status: "accepted", action: "do", successMeasure: "then" })).toBe(false);
  });
});
