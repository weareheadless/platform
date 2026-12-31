import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { MarketingConversationEntry, needsOwner, ownerQuestions } from "@/components/marketing-conversation-entry";
import { ProposalCase } from "@/components/marketing-priorities";
import { MarketingBrief } from "@/components/marketing/MarketingBrief";
import type { MarketingContext } from "@/components/marketing/MarketingParts";
import { priorities } from "@/lib/marketing-priorities";
import { reviewState } from "@/lib/marketing-projection";
import { questionRef, type Intent, type Question } from "@/lib/specialist";

vi.mock("@/components/specialist-button", () => ({
  SpecialistButton: ({ siteId, role, intent, question, children }: {
    siteId: string; role: string; intent?: Intent; question?: Question; children: React.ReactNode;
  }) => <button data-site={siteId} data-role={role} data-intent={intent} data-revision={question?.revision}>{children}</button>,
}));

const ctx: MarketingContext = {
  customerId: "studio", siteId: "website-a", siteName: "Studio", base: "/c/studio",
  returnScope: "?marketingSite=website-a", questions: [], owner: true,
};
const question = {
  question: "Can you take more bookings on Saturdays?", revision: 2, fact: "capacity", baseRevision: 1,
  status: "open", requests: [{ opportunity: "saturdays", opportunityRevision: 3, reason: "Staffing determines whether the trial is possible." }],
};
const review = priorities.parse({
  status: "reviewed", planRevision: 0, questions: [question],
  items: [{
    id: "saturdays", cycle: "assessment:2026-12-31", revision: 3, planRevision: 0, status: "conditional", dependsOn: ["capacity"],
    cutoff: "2026-12-31T12:00:00Z", objective: "Test weekend demand", reasoning: "Weekend bookings need confirmation.",
    proposal: {
      title: "Try Saturday appointments", observation: "Three enquiries asked about Saturday.", case: "Bookings could rise.",
      change: "Offer a trial morning.", uncertainty: "Staff availability", measure: "Bookings",
      ownerRole: "Confirm staffing.", sources: ["pages:1"],
    },
  }],
});
const data = { review: reviewState(review), jobs: [], newsletters: [], research: null, search: undefined, impact: undefined };
const ref = questionRef(review, review.questions[0]!);

function renderBoth(context: MarketingContext) {
  return [
    renderToStaticMarkup(<MarketingBrief ctx={context} data={data} />),
    renderToStaticMarkup(<MarketingConversationEntry ctx={context} rows={ownerQuestions(context, review)} />),
  ];
}

describe("Marketing and Today research requests", () => {
  it("offers the same site- and revision-scoped actions and links to the exact proposal", () => {
    for (const html of renderBoth(ctx)) {
      expect(html).toContain(ref.text);
      expect(html).toContain("Staffing determines whether the trial is possible.");
      expect(html).toContain("no question sent");
      expect(html).toContain("Next: you");
      expect(html).toContain("siteId=website-a&amp;view=opportunities&amp;item=saturdays");
      expect(html).toContain('data-site="website-a" data-role="marketing" data-intent="answer" data-revision="0">Answer');
      expect(html).toContain('data-intent="discuss" data-revision="0">Discuss');
      expect(html).toContain('data-intent="defer" data-revision="0">Defer');
    }
  });

  it.each([
    ["answer", "queued", "Answer recorded", "Waiting for a reply from the Marketing Director.", "Review conversation"],
    ["defer", "working", "You’ll check", "The Marketing Director is reviewing this message.", "Return to question"],
    ["answer", "failed", "Answer recorded", "No reply was received. Open the conversation to follow up.", "Review conversation"],
    ["discuss", "answered", "In discussion", "The Marketing Director replied in the conversation.", "Review conversation"],
  ] as const)("keeps a recorded %s when the latest reply is %s", (intent, state, status, progress, action) => {
    const context = { ...ctx, responses: { [ref.id]: { intent, state } } };
    for (const html of renderBoth(context)) {
      expect(html).toContain(status);
      expect(html).toContain(progress);
      expect(html).toContain(action);
      expect(html).not.toContain('data-intent="answer"');
      expect(html).toContain("The assessment hasn’t changed here.");
      if (intent === "defer") expect(html).toContain("Next: you");
    }
    expect(ownerQuestions(context, review).filter((row) => needsOwner(context, row))).toHaveLength(0);
  });

  it("shows reply failure without offering a follow-up to someone who cannot open the owner's conversation", () => {
    const context = { ...ctx, owner: false, responses: { [ref.id]: { intent: "defer", state: "failed" } } } as const;
    for (const html of renderBoth(context)) {
      expect(html).toContain("You’ll check");
      expect(html).toContain("No reply was received.");
      expect(html).toContain("Next: the designated marketing owner");
      expect(html).not.toMatch(/Open the conversation to follow up|Return to question/);
    }
  });

  it("keeps sent and assessment questions distinct without counting one twice or leaking another site", () => {
    const sent = { id: "sent", body: question.question, site_id: "website-a", site_name: "Studio",
      question_revision: question.revision, question_fact_id: question.fact, question_base_revision: question.baseRevision };
    const context = { ...ctx, questions: [sent, { ...sent, id: "other-site", body: "Sibling question", site_id: "website-b" }] };
    for (const html of renderBoth(context)) {
      expect(html.split(question.question)).toHaveLength(2);
      expect(html).toContain("/marketing/conversation?siteId=website-a#question-sent");
      expect(html).not.toMatch(/Sibling question|no question sent|data-intent="answer"/);
    }
  });

  it("withholds new actions if previous responses could not be checked", () => {
    const context = { ...ctx, responses: null };
    for (const html of renderBoth(context)) {
      expect(html).toContain("Couldn’t check for an earlier response");
      expect(html).not.toMatch(/no question sent|data-intent="answer"|No reply is due/);
    }
    expect(ownerQuestions(context, review).filter(row => needsOwner(context, row))).toEqual([]);
  });

  it("shows a read-only trace and never enables a mismatched or pending request", () => {
    for (const html of renderBoth({ ...ctx, owner: false })) {
      expect(html).toContain("the designated marketing owner");
      expect(html).not.toContain('data-intent="answer"');
    }
    const stale = priorities.parse({ ...review, questions: [{ ...question, requests: [{ ...question.requests[0], opportunityRevision: 2 }] }] });
    expect(ownerQuestions(ctx, stale)).toEqual([]);
    const pending = priorities.parse({ ...review, status: "pending" });
    expect(ownerQuestions(ctx, pending).filter((row) => needsOwner(ctx, row))).toHaveLength(0);
    const unavailable = { ...ctx, questions: null };
    expect(renderToStaticMarkup(<ProposalCase ctx={unavailable} review={review} itemId="saturdays" />))
      .not.toContain('data-intent="answer"');
  });
});
