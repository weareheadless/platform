import { describe, expect, it } from "vitest";

import type { WorkBrief } from "@platform/contracts/brief";

import {
  IdeaCheckFailed,
  businessLines,
  chooseIdea,
  parseCheck,
  parseVerification,
  proposalLines,
  questionFor,
  ungrounded,
} from "../src/lib/idea-implement";

const brief: WorkBrief = {
  schemaVersion: "1.0",
  opportunityId: "op",
  title: "Explain the managed hosting offer",
  summary: "The page names hosting but never says what it covers.",
  status: "detected",
  pageUrl: "https://example.test/",
  newPage: false,
  queries: [],
  action: "Add a short block stating what managed hosting includes.",
  successMeasure: "The block is on the page.",
  rationale: null,
  targetPages: null,
  pageQueries: [{ query: "managed hosting", impressions: 40, clicks: 1, position: 12 }],
  pageQueryCount: 1,
  pageQueryWindowDays: 28,
  executions: [],
};

describe("the autopilot's check", () => {
  it("reads a decision, its instruction and the words it rests on", () => {
    expect(
      parseCheck(
        '{"verdict":"accept","reason":"It fits.","instruction":"Please add a short block about hosting.","sources":["Managed hosting on Cloudflare"]}',
      ),
    ).toEqual({
      verdict: "accept",
      reason: "It fits.",
      instruction: "Please add a short block about hosting.",
      question: null,
      sources: ["Managed hosting on Cloudflare"],
    });
  });

  it("refuses an instruction that names no words it rests on", () => {
    expect(() => parseCheck('{"verdict":"accept","reason":"It fits.","instruction":"Add a hosting block."}')).toThrow(IdeaCheckFailed);
  });

  it("reads a refusal, which carries no instruction", () => {
    expect(parseCheck('{"verdict":"refuse","reason":"The page already says it.","instruction":"Please add it"}')).toEqual({
      verdict: "refuse",
      reason: "The page already says it.",
      instruction: null,
      question: null,
      sources: [],
    });
  });

  it("reads a hold, which carries the one question the owner must answer", () => {
    const held = parseCheck(
      '{"verdict":"hold","reason":"The site never says what the hosting covers.","instruction":"","question":"What does your managed hosting include?"}',
    );
    expect(held).toEqual({
      verdict: "hold",
      reason: "The site never says what the hosting covers.",
      instruction: null,
      question: "What does your managed hosting include?",
      sources: [],
    });
    // The model sometimes writes the question as the reason; that is still a question.
    expect(parseCheck('{"verdict":"hold","reason":"What does the hosting include?"}').question).toBe("What does the hosting include?");
    // A hold that asks nothing is useless, and is a failure rather than a silent skip.
    expect(() => parseCheck('{"verdict":"hold","reason":"I am not sure."}')).toThrow(IdeaCheckFailed);
  });

  it("strips a code fence the model added", () => {
    const answer = '```json\n{"verdict":"adapt","reason":"Too vague.","instruction":"Say what it costs.","sources":["$39 a month"]}\n```';
    expect(parseCheck(answer).verdict).toBe("adapt");
  });

  it("fails rather than guessing when the answer is not a decision", () => {
    for (const answer of [
      "",
      "not json",
      "{}",
      '{"verdict":"maybe","reason":"x","instruction":"y"}',
      '{"verdict":"accept","reason":"x"}',
      "[]",
      '"accept"',
    ]) {
      expect(() => parseCheck(answer)).toThrow(IdeaCheckFailed);
    }
  });

  it("knows a quote the facts or the site do not contain", () => {
    const known = "What you offer: Managed hosting on Cloudflare, included in every plan: not sold separately, no price of its own.\n\nAbout us. We build sites.";
    expect(ungrounded(["Managed hosting on Cloudflare"], known)).toEqual([]);
    // A quote survives case, spacing and quotation marks.
    expect(ungrounded(["  “managed   HOSTING on cloudflare” "], known)).toEqual([]);
    // A promise nobody wrote is not in the haystack, however plausible it is.
    expect(ungrounded(["uptime monitoring", "managed hosting"], known)).toEqual(["uptime monitoring"]);
  });

  it("asks the owner about a claim nobody made, in the words it tried to use", () => {
    expect(questionFor(["uptime monitoring"])).toBe(
      'Your site and what we know about your business don\'t say "uptime monitoring". Is it true? If it is, tell me and I\'ll write it.',
    );
    expect(questionFor(["uptime", "backups"])).toContain('"uptime", "backups"');
  });

  it("names the business facts the check reads, and says when there are none", () => {
    expect(businessLines(null)).toEqual(["Nothing is recorded about this business yet."]);
    const lines = businessLines({
      siteId: "s",
      domain: "example.test",
      language: "en",
      country: null,
      audience: "Owners of small shops",
      topics: ["hosting", "speed"],
      services: ["Managed hosting"],
      competitors: ["rival.test"],
      brandVoice: "Plain and direct",
      updatedAt: null,
    });
    expect(lines.join("\n")).toContain("Who you're talking to: Owners of small shops");
    expect(lines.join("\n")).toContain("What you offer: Managed hosting");
    expect(lines.join("\n")).toContain("How you sound: Plain and direct");
  });

  it("passes the proposal on in the engine's own words, including what the page is seen for", () => {
    const lines = proposalLines(brief);
    expect(lines).toContain("- What to change: Add a short block stating what managed hosting includes.");
    expect(lines.join("\n")).toContain('"managed hosting" (40 impressions)');
    expect(proposalLines({ ...brief, newPage: true }).join("\n")).toContain("It asks for a new page.");
  });

  it("reads the second look: done carries no correction", () => {
    expect(parseVerification('{"verdict":"done","reason":"The line is under the plans.","correction":""}')).toEqual({
      verdict: "done",
      reason: "The line is under the plans.",
      correction: null,
      sources: [],
    });
  });

  it("reads a wrong result and the correction it asks for", () => {
    expect(
      parseVerification(
        '{"verdict":"wrong","reason":"It promises uptime monitoring, which nobody told it.","correction":"Remove the words about uptime monitoring; say only that hosting is included in every plan.","sources":["included in every plan"]}',
      ),
    ).toEqual({
      verdict: "wrong",
      reason: "It promises uptime monitoring, which nobody told it.",
      correction: "Remove the words about uptime monitoring; say only that hosting is included in every plan.",
      sources: ["included in every plan"],
    });
  });

  it("fails rather than guessing when the second look does not decide", () => {
    for (const answer of ["", "not json", "{}", '{"verdict":"maybe"}', '{"verdict":"wrong"}']) {
      expect(() => parseVerification(answer)).toThrow(IdeaCheckFailed);
    }
    // A wrong result with no correction is a real answer: the owner is asked instead of a
    // correction being invented, so it must not fail.
    expect(parseVerification('{"verdict":"wrong","reason":"It is not there."}').correction).toBeNull();
  });

  it("takes the first ready idea it has not decided recently, in the board's order", () => {
    const rows = [
      { id: "not-ready", decisionReady: false },
      { id: "done", decisionReady: true },
      { id: "next", decisionReady: true },
    ];
    expect(chooseIdea(rows, new Set(["done"]))?.id).toBe("next");
    expect(chooseIdea(rows, new Set(["done", "next"]))).toBeNull();
    expect(chooseIdea([], new Set())).toBeNull();
  });
});
