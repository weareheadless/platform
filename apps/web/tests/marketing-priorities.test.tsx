import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { expect, it } from "vitest";
import { ProposalCase, SpecialistReport } from "@/components/marketing-priorities";
import type { MarketingContext } from "@/components/marketing/MarketingParts";
import { OpportunitiesView } from "@/components/marketing/MarketingViews";
import { priorities } from "@/lib/marketing-priorities";
import { reviewState, type Questions } from "@/lib/marketing-projection";

const proposal = { title: "Saturday appointments", case: "Two families requested weekends.",
  observation: "Both calls came on Friday.", ownerRole: "Confirm whether you could open on Saturday.",
  change: "We would test one Saturday.", uncertainty: "Staff availability", measure: "Bookings", sources: ["pages:1"] };
const item = { id: "one", revision: 2, planRevision: 1, cycle: "winter", cutoff: "2026-12-01T00:00:00Z",
  objective: "Reach working families", reasoning: "There is no space until March.", dependsOn: [], proposal: null };
function review(status: string, patch = {}) {
  return { status: "reviewed", planRevision: 1, questions: [], items: [{ ...item, status, ...patch }] };
}
const ctx = (questions: Questions = []): MarketingContext => ({
  customerId: "a", siteId: "s", siteName: "Site", base: "/c/a", returnScope: "?marketingSite=s",
  questions, owner: true, note: () => <span>Idea note</span>,
});
const html = (node: ReactElement) => renderToStaticMarkup(node);
const parsed = (raw: unknown) => priorities.parse(raw);
const data = (raw: unknown) => ({ review: reviewState(parsed(raw)), jobs: [], newsletters: [], research: null, search: undefined, impact: undefined });

it("connects strategy, findings and the decision without exposing internal references", () => {
  const view = parsed({ ...review("proposed", { proposal, contributors: ["search"] }), investigationCycle: "winter",
    strategy: { objective: item.objective, audience: "Working parents", offer: "A weekend trial",
      channels: ["Local directory"], rationale: "Weekday conflicts", measure: "Paid visits", window: "One month",
      continuity: "Keep weekday hours", cutoff: item.cutoff },
    investigations: [{ role: "search", notes: "Checked weekend queries only", findings: [{
      observation: "Weekend queries", implication: "Check availability", uncertainty: "Small sample", sources: ["search:secret", "pages:1"],
    }] }],
  });
  const trace = html(<ProposalCase ctx={ctx()} review={view} itemId="one" />);
  for (const text of [proposal.observation, proposal.ownerRole, proposal.measure, "Search &amp; AI visibility",
    'href="/c/a/marketing?siteId=s&amp;view=investigations&amp;role=search#finding-1"', "Idea note", "1 Dec 2026"]) expect(trace).toContain(text);
  const report = html(<SpecialistReport ctx={ctx()} review={view} role="search" />);
  for (const text of ["Weekend queries", "Small sample", "Checked weekend queries only", 'id="finding-1"', "Saturday appointments"]) {
    expect(report).toContain(text);
  }
  expect(trace + report).not.toMatch(/search:secret|pages:1/);
});

it("shows readable evidence only for the exact cycle and source, with safe links and the source's own date", () => {
  const evidence = [
    { cycle: "winter", source: "pages:1", label: "Booking page", url: "https://example.com/book", date: "2026-11-20T00:00:00Z" },
    { cycle: "spring", source: "search:2", label: "Wrong cycle", url: "https://example.com/x" },
    { cycle: "winter", source: "search:3", label: "Bad link", url: "javascript:alert(1)" },
    { cycle: "winter", source: "search:4", label: "Credentials", url: "https://user:pw@example.com/" },
  ];
  const view = parsed({ ...review("proposed", { proposal: { ...proposal, sources: ["pages:1", "search:2", "search:3", "search:4"] } }), evidence });
  const out = html(<ProposalCase ctx={ctx()} review={view} itemId="one" />);
  expect(out).toContain('href="https://example.com/book"');
  expect(out).toContain("Source date <time");
  expect(out).toContain("20 Nov 2026");
  expect(out).not.toContain("Wrong cycle");
  expect(out).toContain("Original record not attached to this review");
  expect(out).toContain("Bad link");
  expect(out).not.toMatch(/javascript:|user:pw/);
  expect(out).toContain("Source date not recorded");
  expect(out).not.toMatch(/pages:1|search:[234]/);
});

it("links only the matching original from the same review", () => {
  const brief = { ...review("proposed", { proposal, contributors: ["search"] }),
    investigationCycle: item.cycle, investigations: [{ role: "search", findings: [
      { observation: "First", implication: "Check", uncertainty: "Unknown", sources: ["pages:2"] },
      { observation: "Second", implication: "Check", uncertainty: "Unknown", sources: ["pages:1"] },
    ] }] };
  expect(html(<ProposalCase ctx={ctx()} review={parsed(brief)} itemId="one" />)).toContain("#finding-2");
  expect(html(<ProposalCase ctx={ctx()} review={parsed({ ...brief, investigationCycle: "spring" })} itemId="one" />)).not.toContain("#finding-");
});

it("keeps a specialist's coverage when it found nothing", () => {
  const view = parsed({ ...review("hold"), investigations: [{ role: "brand", notes: "Reviewed the homepage; nothing new.", findings: [] }] });
  const out = html(<SpecialistReport ctx={ctx()} review={view} role="brand" />);
  expect(out).toContain("Reviewed the homepage; nothing new.");
  expect(out).toContain("recorded no findings");
});

it("distinguishes a reason to wait from a proposal to discuss", () => {
  const hold = html(<ProposalCase ctx={ctx()} review={parsed(review("hold"))} itemId="one" />);
  expect(hold).toContain(item.reasoning);
  expect(hold).not.toContain("Idea note");
  const proposed = html(<ProposalCase ctx={ctx()} review={parsed(review("proposed", { proposal }))} itemId="one" />);
  expect(proposed).toContain("No reply is due");
  expect(proposed).toContain(proposal.ownerRole);
  expect(proposed).toContain(proposal.observation);
  expect(proposed).not.toContain("Approve");
});

it("shows the team's reason for a question but offers no action until it reaches the conversation", () => {
  const question = { question: "q1", revision: 1, fact: "hours", baseRevision: 0, status: "open",
    requests: [{ opportunity: "one", opportunityRevision: 2, reason: "Saturday staffing decides the test." }] };
  const view = parsed({ ...review("conditional", { proposal, dependsOn: ["hours"] }), questions: [question] });
  const proposed = html(<ProposalCase ctx={ctx([])} review={view} itemId="one" />);
  expect(proposed).toContain("Saturday staffing decides the test.");
  expect(proposed).toContain("hasn’t reached your conversation");
  expect(proposed).not.toContain("/marketing/conversation");
  const assessment = parsed({ ...view, items: [{ ...view.items[0], cycle: "assessment:2026-12-30" }],
    questions: [{ ...question, question: "Is the team available on Saturday?" }] });
  const unsent = html(<ProposalCase ctx={ctx([])} review={assessment} itemId="one" />);
  expect(unsent).toContain("Is the team available on Saturday?");
  expect(unsent).not.toContain("/marketing/conversation");
  const sent = [{ id: "q1", site_id: "s", question_revision: 1, question_fact_id: "hours", question_base_revision: 0, body: "Can you open Saturdays?" }];
  const delivered = html(<ProposalCase ctx={ctx(sent as unknown as Questions)} review={view} itemId="one" />);
  expect(delivered).toContain('href="/c/a/marketing/conversation?siteId=s#question-q1"');
});

it("withholds incomplete older suggestions without hiding current work", () => {
  const current = review("proposed", { proposal });
  for (const field of ["ownerRole", "observation"]) {
    const legacy = { ...item, id: "old", status: "conditional", proposal: { ...proposal, title: "Old task", [field]: undefined } };
    const out = html(<OpportunitiesView ctx={ctx()} data={data({ ...current, items: [legacy, ...current.items] })} item={null} />);
    expect(out).not.toContain("Old task");
    expect(out).toContain("fresh review");
    expect(out).toContain(proposal.title);
  }
});

it.each(["pending", "accepted", "stale", "unreviewed"])("never reoffers %s work", status => {
  expect(html(<OpportunitiesView ctx={ctx()} data={data(review(status))} item={null} />)).not.toContain("Idea note");
  expect(html(<ProposalCase ctx={ctx()} review={parsed(review(status))} itemId="one" />)).not.toContain("Idea note");
  expect(priorities.safeParse(review(status, { proposal })).success).toBe(false);
});

it("rejects missing evidence and an old plan even if labelled proposed", () => {
  for (const patch of [{ proposal, planRevision: 0 }, { proposal: { ...proposal, sources: [] } },
    { proposal: { ...proposal, sources: ["context"] } }, { proposal: { ...proposal, case: " " } }]) {
    expect(priorities.safeParse(review("proposed", patch)).success).toBe(false);
  }
});
