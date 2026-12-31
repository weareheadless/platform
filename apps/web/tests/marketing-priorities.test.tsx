import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { MarketingPriorities } from "@/components/marketing-priorities";
import { priorities } from "@/lib/marketing-priorities";

const proposal = { title: "Saturday appointments", case: "Two families requested weekends.",
  observation: "Both calls came on Friday.", ownerRole: "Confirm whether you could open on Saturday.",
  change: "We would test one Saturday.", uncertainty: "Staff availability", measure: "Bookings", sources: ["pages:1"] };
const item = { id: "one", revision: 2, planRevision: 1, cycle: "winter", cutoff: "2026-12-01T00:00:00Z",
  objective: "Reach working families", reasoning: "There is no space until March.", dependsOn: [], proposal: null };
function review(status: string, patch = {}) {
  return { status: "reviewed", planRevision: 1, questions: [], items: [{ ...item, status, ...patch }] };
}
function render(raw: unknown) {
  return renderToStaticMarkup(<MarketingPriorities view={priorities.parse(raw)} customerId="a" siteId="s" questions={[]} note={() => <span>Idea note</span>} />);
}

it("connects strategy, findings and the decision without exposing internal references", () => {
  const html = render({ ...review("proposed", { proposal, contributors: ["search"] }),
    strategy: { objective: item.objective, audience: "Working parents", offer: "A weekend trial",
      channels: ["Local directory"], rationale: "Weekday conflicts", measure: "Paid visits", window: "One month",
      continuity: "Keep weekday hours", cutoff: item.cutoff },
    investigations: [{ role: "search", notes: "Private draft", findings: [{
      observation: "Weekend queries", implication: "Check availability", uncertainty: "Small sample", sources: ["search:secret"],
    }] }],
  });
  for (const text of ["Working parents", "Weekend queries", "Small sample", "Paid visits", "Search &amp; AI visibility",
    'href="#decision-1"', 'id="decision-1"', "Idea note"]) expect(html).toContain(text);
  expect(html).not.toMatch(/Private draft|search:secret|pages:1/);
});

it("links only the matching original from the same review", () => {
  const brief = { ...review("proposed", { proposal, contributors: ["search"] }),
    investigationCycle: item.cycle, investigations: [{ role: "search", findings: [
      { observation: "First", implication: "Check", uncertainty: "Unknown", sources: ["pages:2"] },
      { observation: "Second", implication: "Check", uncertainty: "Unknown", sources: ["pages:1"] },
    ] }] };
  expect(render(brief)).toContain('href="#finding-0-1"');
  expect(render({ ...brief, investigationCycle: "spring" })).not.toContain('href="#finding-');
});

it("distinguishes a reason to wait from a proposal to discuss", () => {
  const hold = render(review("hold"));
  expect(hold).toContain(item.reasoning);
  expect(hold).not.toContain("Idea note");
  const proposed = render(review("proposed", { proposal }));
  expect(proposed).toContain("No reply is due");
  expect(proposed.split("<details")[0]).toContain(proposal.measure);
  expect(proposed).toContain(proposal.ownerRole);
  expect(proposed).toContain(proposal.observation);
  expect(proposed).toContain("2026-12-01");
  expect(proposed).not.toContain("Approve");
});

it("withholds incomplete older suggestions without hiding current work", () => {
  const current = review("proposed", { proposal });
  for (const field of ["ownerRole", "observation"]) {
    const legacy = { ...item, id: "old", status: "conditional", proposal: { ...proposal, title: "Old task", [field]: undefined } };
    const html = render({ ...current, items: [legacy, ...current.items] });
    expect(html).not.toContain("Old task");
    expect(html).toContain("fresh review");
    expect(html).toContain(proposal.title);
  }
});

it.each(["pending", "accepted", "stale", "unreviewed"])("never reoffers %s work", status => {
  expect(render(review(status))).not.toContain("Idea note");
  expect(priorities.safeParse(review(status, { proposal })).success).toBe(false);
});

it("rejects missing evidence and an old plan even if labelled proposed", () => {
  for (const patch of [{ proposal, planRevision: 0 }, { proposal: { ...proposal, sources: [] } },
    { proposal: { ...proposal, sources: ["context"] } }, { proposal: { ...proposal, case: " " } }]) {
    expect(priorities.safeParse(review("proposed", patch)).success).toBe(false);
  }
});
