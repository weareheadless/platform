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
  }) => <button data-previous-turn={question?.previousTurnId} data-follow-up={question?.followUp}
    data-question={question?.text} data-topic={question?.id} data-site={siteId} data-role={role}
    data-intent={intent} data-revision={question?.revision}>{children}</button>,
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
const followUp = "How many Saturday appointments could you take each week?";
const followUpText = `</strong> ${followUp}</p>`;
const answered = { intent: "answer", state: "answered", followUp, latestTurnId: "655fa226-38a3-4cc7-b918-a8f0528b1988" } as const;
const returnAt = "2027-01-03T09:10:11.123Z";
const deferred = {
  intent: "defer", state: "answered", latestTurnId: answered.latestTurnId,
  reminder: { due: true, at: returnAt, deferredFollowUp: followUp },
} as const;
const reminderCopy = "This deferred question is ready to review again.";
const renderDetail = (context: MarketingContext, itemId = "saturdays", currentReview = review) =>
  renderToStaticMarkup(<ProposalCase ctx={context} review={currentReview} itemId={itemId} />);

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
    ["discuss", "queued", "In discussion", "Waiting for a reply from the Marketing Director.", "Review conversation"],
    ["discuss", "working", "In discussion", "The Marketing Director is reviewing this message.", "Review conversation"],
  ] as const)("keeps a recorded %s when the latest reply is %s", (intent, state, status, progress, action) => {
    const context = { ...ctx, responses: { [ref.id]: { intent, state } } };
    for (const html of renderBoth(context)) {
      expect(html).toContain(status);
      expect(html).toContain(progress);
      expect(html).toContain(action);
      expect(html).not.toContain('data-intent="answer"');
      expect(html).toContain("The assessment hasn’t changed here.");
      if (state === "queued" || state === "working") {
        expect(html).toContain("Next: Marketing Director");
        expect(html).not.toContain("Next: you");
      }
    }
    expect(ownerQuestions(context, review).filter((row) => needsOwner(context, row))).toHaveLength(0);
  });

  it.each(["answered", "failed"] as const)("restores the original with a pinned reference after a %s pure discussion", (state) => {
    const context = { ...ctx, responses: { [ref.id]: { intent: "discuss" as const, state, latestTurnId: answered.latestTurnId } } };
    const originalTopic = ref.id.replaceAll('"', "&quot;");
    for (const html of [...renderBoth(context), renderDetail(context)]) {
      expect(html).toContain("Original question unanswered");
      expect(html).toContain("Next: you");
      expect(html).not.toMatch(/data-follow-up|Marketing Director’s follow-up|Answer recorded|In discussion/);
      for (const [intent, label] of [["answer", "Answer"], ["discuss", "Discuss"], ["defer", "Defer"]]) {
        expect(html).toContain(`data-previous-turn="${answered.latestTurnId}" data-question="${ref.text}" data-topic="${originalTopic}" data-site="website-a" data-role="marketing" data-intent="${intent}" data-revision="0">${label}`);
      }
    }
    expect(ownerQuestions(context, review).filter((row) => needsOwner(context, row)).map((row) => row.question?.id)).toEqual([ref.id]);
    for (const blocked of [{ ...context, owner: false }, { ...context, questions: null }]) {
      for (const html of renderBoth(blocked)) {
        expect(html).toContain("Original question unanswered");
        expect(html).not.toMatch(/data-intent|Review conversation|Next: you/);
      }
      expect(ownerQuestions(blocked, review).some((row) => needsOwner(blocked, row))).toBe(false);
    }
  });

  it.each(["answered", "failed"] as const)("counts one follow-up and pins actions after a %s response", (state) => {
    const context = { ...ctx, responses: { [ref.id]: { ...answered, state } } };
    const originalTopic = ref.id.replaceAll('"', "&quot;");
    for (const html of [...renderBoth(context), renderDetail(context)]) {
      expect(html).toContain(followUpText);
      expect(html).toContain("Answer recorded");
      expect(html).toContain("Review conversation");
      expect(html).toContain("Next: you");
      for (const [intent, label] of [["answer", "Answer"], ["discuss", "Discuss"], ["defer", "Defer"]]) {
        expect(html).toContain(`data-previous-turn="${answered.latestTurnId}" data-follow-up="${followUp}" data-question="${ref.text}" data-topic="${originalTopic}" data-site="website-a" data-role="marketing" data-intent="${intent}" data-revision="0">${label}`);
      }
      expect(html.split(`data-previous-turn="${answered.latestTurnId}"`)).toHaveLength(5);
    }
    const due = ownerQuestions(context, review).filter((row) => needsOwner(context, row));
    expect(due.map((row) => row.question?.id)).toEqual([ref.id]);
  });

  it("renders unapproved advice only on the exact proposal revision, separate from the original assessment", () => {
    const first = review.items[0]!;
    const sibling = { ...first, id: "weekdays", revision: 5 };
    const unrelated = { ...first, id: "unrelated", dependsOn: [] };
    const linked = priorities.parse({
      ...review, items: [first, sibling, unrelated],
      questions: [{ ...question, requests: [...question.requests, { opportunity: sibling.id, opportunityRevision: sibling.revision }] }],
    });
    const linkedRef = questionRef(linked, linked.questions[0]!);
    const saturdayAdvice = "Keep the Saturday trial small while staffing is uncertain.";
    const weekdayAdvice = "Check weekday demand before adding hours.";
    const staleAdvice = "This advice was for an earlier version.";
    const unrelatedAdvice = "This advice cannot be linked to the question.";
    const context = { ...ctx, responses: { [linkedRef.id]: { ...answered, reconsideration: [
      { opportunity: first.id, revision: first.revision, advice: saturdayAdvice },
      { opportunity: sibling.id, revision: sibling.revision, advice: weekdayAdvice },
      { opportunity: first.id, revision: first.revision - 1, advice: staleAdvice },
      { opportunity: unrelated.id, revision: unrelated.revision, advice: unrelatedAdvice },
    ] } } };
    const detail = renderDetail(context, first.id, linked);
    expect(detail).toContain(saturdayAdvice);
    expect(detail).toContain("Unapproved advice");
    expect(detail).toContain(first.proposal!.change);
    expect(detail).toContain(first.reasoning);
    expect(detail).not.toContain(weekdayAdvice);
    expect(detail).not.toContain(staleAdvice);
    const siblingDetail = renderDetail(context, sibling.id, linked);
    expect(siblingDetail).toContain(weekdayAdvice);
    expect(siblingDetail).not.toContain(saturdayAdvice);
    const unrelatedDetail = renderDetail(context, unrelated.id, linked);
    expect(unrelatedDetail).not.toContain(unrelatedAdvice);
    expect(unrelatedDetail).not.toContain(followUp);
    for (const html of [
      renderToStaticMarkup(<MarketingBrief ctx={context} data={{ ...data, review: reviewState(linked) }} />),
      renderToStaticMarkup(<MarketingConversationEntry ctx={context} rows={ownerQuestions(context, linked)} />),
    ]) {
      expect(html).toContain(followUp);
      expect(html).not.toMatch(/Keep the Saturday trial|Check weekday demand|earlier version|cannot be linked/);
    }
  });

  it("keeps a follow-up read-only for non-owners, unavailable checks and a pending review", () => {
    const context = { ...ctx, responses: { [ref.id]: answered } };
    for (const blocked of [{ ...context, owner: false }, { ...context, questions: null }]) {
      for (const html of [...renderBoth(blocked), renderDetail(blocked)]) {
        expect(html).toContain(followUp);
        expect(html).not.toMatch(/data-intent="(answer|discuss|defer)"|Review conversation/);
      }
      expect(ownerQuestions(blocked, review).filter((row) => needsOwner(blocked, row))).toHaveLength(0);
    }
    const pending = priorities.parse({ ...review, status: "pending" });
    expect(renderDetail(context, "saturdays", pending)).toContain(followUp);
    expect(renderDetail(context, "saturdays", pending)).not.toMatch(/data-intent="(answer|discuss|defer)"/);
    expect(ownerQuestions(context, pending).filter((row) => needsOwner(context, row))).toHaveLength(0);
  });

  it("does not reuse an older follow-up when a new turn is queued or the question revision changes", () => {
    const queued = { ...ctx, responses: { [ref.id]: { ...answered, state: "queued" as const } } };
    for (const html of [...renderBoth(queued), renderDetail(queued)]) {
      expect(html).toContain("Answer recorded");
      expect(html).not.toContain(followUpText);
      expect(html).not.toMatch(/data-intent="(answer|discuss|defer)"/);
    }
    expect(ownerQuestions(queued, review).filter((row) => needsOwner(queued, row))).toHaveLength(0);
    const changed = priorities.parse({ ...review, questions: [{ ...question, revision: question.revision + 1 }] });
    const html = renderDetail({ ...ctx, responses: { [ref.id]: answered } }, "saturdays", changed);
    expect(html).not.toContain(followUp);
    expect(html).not.toContain("Answer recorded");
    expect(html).toContain('data-intent="answer"');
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

  it("shows the exact UTC return time and lets the owner return early without counting it", () => {
    const context = { ...ctx, responses: { [ref.id]: { ...deferred, reminder: { ...deferred.reminder, due: false } } } };
    for (const html of [...renderBoth(context), renderDetail(context)]) {
      expect(html).toContain("Deferral recorded");
      expect(html).toContain(`<time dateTime="${returnAt}">2027-01-03 09:10:11.123 UTC</time>`);
      expect(html).toContain("revisit it early");
      expect(html).toContain("Return to question");
      expect(html).toContain(`data-previous-turn="${deferred.latestTurnId}"`);
      expect(html).toContain(`Previously deferred follow-up:${followUpText}`);
      expect(html).not.toMatch(/data-intent|data-follow-up|Next: you/);
      expect(html).not.toContain(reminderCopy);
    }
    expect(ownerQuestions(context, review).filter((row) => needsOwner(context, row))).toHaveLength(0);
  });

  it.each(["answered", "failed"] as const)("reopens a due deferral after a %s reply without reviving the old follow-up", (state) => {
    const context = { ...ctx, responses: { [ref.id]: { ...deferred, state } } };
    for (const html of [...renderBoth(context), renderDetail(context)]) {
      expect(html).toContain(reminderCopy);
      expect(html).toContain(`Previously deferred follow-up:${followUpText}`);
      expect(html).not.toMatch(/data-follow-up|Marketing Director’s follow-up/);
      for (const [intent, label] of [["answer", "Answer"], ["discuss", "Discuss"], ["defer", "Defer"]]) {
        expect(html).toContain(`data-previous-turn="${deferred.latestTurnId}" data-question="${ref.text}" data-topic="${ref.id.replaceAll('"', "&quot;")}" data-site="website-a" data-role="marketing" data-intent="${intent}" data-revision="0">${label}`);
      }
      if (state === "failed") expect(html).toContain("No reply was received. Open the conversation to follow up.");
    }
    expect(ownerQuestions(context, review).filter((row) => needsOwner(context, row)).map((row) => row.id)).toEqual([ref.id]);
  });

  it("counts a due deferral with no known time once even when the assessment question was sent", () => {
    const sent = { id: "sent", body: question.question, site_id: ctx.siteId, site_name: "Studio",
      question_revision: question.revision, question_fact_id: question.fact, question_base_revision: question.baseRevision };
    const context = { ...ctx, questions: [sent], responses: { [ref.id]: { ...deferred, reminder: { due: true, at: null } } } };
    for (const html of [...renderBoth(context), renderDetail(context)]) {
      expect(html.split('<article class="mk-question">')).toHaveLength(2);
      expect(html).toContain("#question-sent");
      expect(html).toContain(reminderCopy);
      expect(html).not.toMatch(/Return to this question at|Previously deferred follow-up/);
      for (const intent of ["answer", "discuss", "defer"]) {
        expect(html.split(`data-intent="${intent}"`)).toHaveLength(2);
      }
    }
    expect(ownerQuestions(context, review).filter((row) => needsOwner(context, row)).map((row) => row.id)).toEqual(["sent"]);
  });

  it("suppresses reminder UI for non-owners, queued/working turns, unavailable reads and unreviewed or stale requests", () => {
    const context = { ...ctx, responses: { [ref.id]: deferred } };
    for (const blocked of [
      { ...context, owner: false }, { ...context, questions: null }, { ...context, responses: null },
      ...(["queued", "working"] as const).map((state) => ({ ...ctx, responses: { [ref.id]: { ...deferred, state } } })),
    ]) {
      for (const html of [...renderBoth(blocked), renderDetail(blocked)]) {
        expect(html).not.toMatch(/data-intent|Previously deferred follow-up|Deferral recorded/);
        expect(html).not.toContain(reminderCopy);
      }
      expect(ownerQuestions(blocked, review).filter((row) => needsOwner(blocked, row))).toHaveLength(0);
    }
    const stale = priorities.parse({
      ...review,
      questions: [{ ...question, requests: [...question.requests, { opportunity: "replaced", opportunityRevision: 1 }] }],
    });
    for (const blocked of [stale, priorities.parse({ ...review, status: "pending" })]) {
      const html = renderDetail(context, "saturdays", blocked);
      expect(html).not.toMatch(/data-intent|Previously deferred follow-up|Return to question/);
      expect(html).not.toContain(reminderCopy);
      expect(ownerQuestions(context, blocked).filter((row) => needsOwner(context, row))).toHaveLength(0);
    }
    const changed = priorities.parse({ ...review, questions: [{ ...question, revision: question.revision + 1 }] });
    const html = renderDetail(context, "saturdays", changed);
    expect(html).toContain('data-intent="answer"');
    expect(html).not.toContain(reminderCopy);
    expect(html).not.toMatch(/data-previous-turn|Previously deferred follow-up/);
  });

  it("keeps an active follow-up actionable without showing a reminder", () => {
    const activeFollowUp = "Would Sunday work instead?";
    const context = { ...ctx, responses: { [ref.id]: { ...deferred, followUp: activeFollowUp } } };
    for (const html of [...renderBoth(context), renderDetail(context)]) {
      expect(html).toContain(`data-follow-up="${activeFollowUp}"`);
      expect(html).toContain('data-intent="answer"');
      expect(html).not.toContain(reminderCopy);
      expect(html).not.toContain(followUp);
    }
    expect(ownerQuestions(context, review).filter((row) => needsOwner(context, row))).toHaveLength(1);
  });

  it("leaves an earlier deferral without reminder metadata unchanged", () => {
    const context = { ...ctx, responses: { [ref.id]: { intent: "defer", state: "answered" } } } as const;
    for (const html of [...renderBoth(context), renderDetail(context)]) {
      expect(html).toContain("You’ll check");
      expect(html).toContain("Return to question");
      expect(html).not.toContain(reminderCopy);
      expect(html).not.toContain("data-intent");
    }
    expect(ownerQuestions(context, review).filter((row) => needsOwner(context, row))).toHaveLength(0);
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
    const discussed = { ...context, responses: { [ref.id]: { intent: "discuss", state: "answered" } } } as const;
    for (const html of renderBoth(discussed)) {
      expect(html.split('<article class="mk-question">')).toHaveLength(2);
      expect(html).toContain("#question-sent");
      expect(html).toContain("Original question unanswered");
      expect(html).toContain('data-intent="answer"');
    }
    expect(ownerQuestions(discussed, review).filter((row) => needsOwner(discussed, row)).map((row) => row.id)).toEqual(["sent"]);
    const followUpContext = { ...context, responses: { [ref.id]: answered } };
    for (const html of [...renderBoth(followUpContext), renderDetail(followUpContext)]) {
      expect(html.split(followUpText)).toHaveLength(2);
      expect(html).toContain("Answer recorded");
      expect(html).toContain('data-intent="answer"');
      expect(html).not.toContain("Sibling question");
    }
    expect(ownerQuestions(followUpContext, review).filter((row) => needsOwner(followUpContext, row))).toHaveLength(1);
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
