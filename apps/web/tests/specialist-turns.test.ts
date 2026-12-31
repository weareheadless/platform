import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { D1Database, D1PreparedStatement } from "@/lib/d1";
import { answerSpecialist } from "@/lib/specialist-reply";
import { daysOf, windowsForRange } from "@/lib/analytics-windows";
import { questionRef } from "@/lib/specialist";
import { readQuestionResponses, saveTurn, submission, thread, type Submission, type Turn } from "@/lib/specialist-turns";
import { seedBinding, seedCrawlseo, seedCustomer, testDatabase } from "./fixtures/fake-d1";

const { complete, crawlseoGet, membership, scopedAnalytics } = vi.hoisted(() => ({
  scopedAnalytics: vi.fn(),
  complete: vi.fn<(request: { messages: { content: string }[]; response_format?: { type: string } }) => Promise<{
    message: { content: string }; finishReason: string;
  }>>(),
  crawlseoGet: vi.fn<(path: string) => Promise<unknown>>(),
  membership: vi.fn(),
}));
vi.mock("@/lib/llm", () => ({ llmSession: async () => complete }));
vi.mock("@/lib/crawlseo", () => ({ crawlseoGet, CrawlSeoHttpError: class extends Error {} }));
vi.mock("@/lib/scoped-analytics", () => ({ scopedAnalytics }));
vi.mock("@clerk/nextjs/server", () => ({
  clerkClient: async () => ({ organizations: { getOrganizationMembershipList: membership } }),
}));

const customer = "fixture-business";
const site = "fixture-site-a";
const sibling = "fixture-site-b";
const foreign = "fixture-site-c";
const anotherCustomer = "fixture-other-business";
const actor = "user_owner";
const otherActor = "user_other";
const owner = { actorId: actor, organizationId: "org_fixture", designationId: "fixture-grant" };
const now = "2026-12-31T00:00:00Z";
const fullAnswer = "Keep the current plan on hold until capacity is known. Review again after the next booking window.";
const response = (content = fullAnswer, finishReason = "stop") => ({ message: { content }, finishReason });
const advice = { opportunity: "campaign", revision: 2, advice: "Keep the current hold until there is enough capacity." };
const assessmentReply = (reconsideration: unknown[] = [advice], followUp: string | null = null) => ({
  answer: fullAnswer, reconsideration, followUp,
});
const assessmentResponse = (reconsideration?: unknown[], followUp?: string | null) =>
  response(JSON.stringify(assessmentReply(reconsideration, followUp)));
const memberPage = { data: [{ role: "org:member", publicUserData: { userId: actor, identifier: actor } }] };
const currentReview = (investigationCycle = "cycle-1") => ({
  investigationCycle, planRevision: 0, status: "reviewed" as const,
  items: [{
    id: "campaign", revision: 2, planRevision: 0, cycle: investigationCycle, cutoff: now, objective: "Bookings",
    status: "conditional" as const, reasoning: "Capacity unknown", dependsOn: ["capacity"],
    proposal: { title: "Campaign", case: "Demand observed", change: "Review capacity", uncertainty: "Slots unknown",
      measure: "Qualified bookings", sources: ["analytics:fixture-1"] },
  }],
  questions: [{
    fact: "capacity", revision: 3, baseRevision: 1, status: "open" as const, question: "Can you take more bookings?",
    requests: [{ opportunity: "campaign", opportunityRevision: 2 }],
  }],
});
const scope = (siteId: string) => ({
  business: siteId === foreign ? anotherCustomer : customer, project: "fixture-project", site: `native-${siteId}`,
});
let review: ReturnType<typeof currentReview>;
let fixture: ReturnType<typeof testDatabase>;
const db = () => fixture.database;
const question = (view = review) => questionRef(view, view.questions[0]!);

function turn(input: Partial<Submission> = {}) {
  return submission.parse({
    id: crypto.randomUUID(), siteId: site, role: "marketing", designation: owner.designationId,
    intent: "discuss", body: "We are nearly fully booked.", days: 28, ...input,
  });
}

function admit(data: Submission, dispatch = vi.fn<(attempt: string) => Promise<boolean>>().mockResolvedValue(true),
  who = actor, business = customer) {
  return saveTurn(db(), business, who, data.role === "marketing" ? owner : null, data, dispatch);
}

async function enqueue(data: Submission, who = actor, business = customer) {
  const dispatch = vi.fn<(attempt: string) => Promise<boolean>>().mockResolvedValue(true);
  await expect(admit(data, dispatch, who, business)).resolves.toBe(true);
  expect(dispatch).toHaveBeenCalledTimes(1);
  return { siteId: data.siteId, turnId: data.id, attempt: dispatch.mock.calls[0]![0] };
}

const marketingMessages = () => fixture.sqlite.prepare(
  "SELECT id, customer_id, site_id, author, actor_id, body, reply_to FROM marketing_messages ORDER BY sequence",
).all() as Array<{ id: string; body: string }>;
const stored = (id: string) => fixture.sqlite.prepare(
  "SELECT state, attempt, expires, finished, answer, follow_up, reconsideration FROM specialist_turns WHERE id=?",
).get(id) as { state: string; attempt: string; expires: number; finished: string | null; answer: string | null;
  follow_up: string | null; reconsideration: string | null } | undefined;
const history = (data: Submission) => thread(db(), customer, data.siteId, actor, data.role);
const providerContext = (request = complete.mock.calls.at(-1)![0]) =>
  JSON.parse(request.messages[1]!.content) as { history: Turn[]; historyOmittedCount: number; turn: Turn };
const serializedBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value), "utf8");
const expire = (id: string) => fixture.sqlite.prepare("UPDATE specialist_turns SET expires=? WHERE id=?").run(Date.now(), id);
const revoke = () => fixture.sqlite.prepare(
  "UPDATE marketing_owner_designations SET revoked_by='user_admin', revoked_at=? WHERE id=?",
).run(now, owner.designationId);
function replaceGrant(actorId: string) {
  revoke();
  const replacement = { ...owner, actorId, designationId: "replacement-grant" };
  fixture.sqlite.prepare(`INSERT INTO marketing_owner_designations
    (id,customer_id,organization_id,user_id,designated_by,designated_at) VALUES(?,?,?,?,'user_admin',?)`)
    .run(replacement.designationId, customer, replacement.organizationId, replacement.actorId, now);
  membership.mockResolvedValue({
    data: [{ role: "org:member", publicUserData: { userId: actorId, identifier: actorId } }],
  });
  return replacement;
}
function expectNoFacts() {
  expect(fixture.sqlite.prepare("SELECT * FROM marketing_facts").all()).toEqual([]);
  expect(fixture.sqlite.prepare("SELECT * FROM marketing_fact_events").all()).toEqual([]);
}
async function expectFailed(data: Submission) {
  expect(stored(data.id)).toMatchObject({
    state: "failed", finished: null, answer: null, follow_up: null, reconsideration: null,
  });
  expect(await history(data)).toEqual([expect.objectContaining({ id: data.id, state: "failed", answer: null })]);
  expect(marketingMessages()).toEqual([expect.objectContaining({ id: data.id, author: "owner", reply_to: null })]);
  expectNoFacts();
}

beforeEach(() => {
  fixture = testDatabase();
  review = currentReview();
  seedCustomer(fixture.sqlite, customer);
  seedCustomer(fixture.sqlite, anotherCustomer);
  seedBinding(fixture.sqlite, customer, "clerk_org", owner.organizationId);
  seedCrawlseo(fixture.sqlite, customer, [site, sibling]);
  seedCrawlseo(fixture.sqlite, anotherCustomer, [foreign]);
  const sites = fixture.sqlite.prepare("INSERT INTO sites(id,customer_id,url,status) VALUES(?,?,?,'ready')");
  for (const id of [site, sibling, foreign]) sites.run(id, scope(id).business, `https://${id}.example`);
  fixture.sqlite.prepare(`INSERT INTO marketing_owner_designations
    (id,customer_id,organization_id,user_id,designated_by,designated_at) VALUES(?,?,?,?,'user_admin',?)`)
    .run(owner.designationId, customer, owner.organizationId, actor, now);
  complete.mockReset().mockImplementation(async ({ messages, response_format }) => {
    if (!response_format) return response();
    const { turn } = JSON.parse(messages[1]!.content);
    return assessmentResponse(turn.intent === "answer" ? [advice] : []);
  });
  scopedAnalytics.mockReset().mockResolvedValue(null);
  membership.mockReset().mockResolvedValue(memberPage);
  crawlseoGet.mockReset().mockImplementation(async path => {
    const ref = new URL(path, "https://peer.example").searchParams.get("siteId")?.split(":").at(-1);
    if (!ref || ![site, sibling, foreign].includes(ref)) throw new Error("Unexpected fixture scope");
    const mapping = scope(ref);
    return path.includes("/strategy/scope?") ? mapping
      : { ...(ref === site ? review : currentReview(`cycle-${ref}`)), scope: mapping };
  });
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  fixture.sqlite.close();
});

describe("local question closure while the remote assessment is still open", () => {
  function record(siteId: string | null, id: string, revision = 3) {
    fixture.sqlite.prepare(`INSERT INTO marketing_messages
      (customer_id,id,author,actor_id,site_id,body,question_revision,question_fact_id,question_base_revision,recorded_at)
      VALUES (?,?,'team','team',?,?,?,'capacity',1,?)`).run(customer, id, siteId, question().text, revision, now);
  }

  it("rejects replies by business question ID but ignores a sibling or a different revision", async () => {
    const data = turn({ question: question(), intent: "answer" });
    record(sibling, "different-site");
    record(site, "earlier", 2);
    record(null, "business-text-only");
    await enqueue(data);
    record(null, question().text);
    await expect(admit(data)).resolves.toBe(false);
  });

  it.each(["insert", "retry"])("checks the exact site question again at %s time", async mode => {
    const data = turn({ question: question(), intent: "defer" });
    record(site, "request");
    fixture.sqlite.prepare(`INSERT INTO marketing_facts
      (customer_id,site_id,fact_id,revision,question_id,question_revision)
      VALUES (?,?,'capacity',1,'request',3)`).run(customer, site);
    if (mode === "retry") await admit(data, vi.fn().mockResolvedValue(false));
    const racing: D1Database = {
      prepare: sql => db().prepare(sql),
      batch: statements => {
        fixture.sqlite.prepare("UPDATE marketing_facts SET question_id=NULL").run();
        return db().batch(statements);
      },
    };
    const dispatch = vi.fn().mockResolvedValue(true);
    await expect(saveTurn(racing, customer, actor, owner, data, dispatch)).resolves.toBe(false);
    expect(dispatch).not.toHaveBeenCalled();
    expect(stored(data.id)?.state).toBe(mode === "retry" ? "failed" : undefined);
  });

  it("withholds a director reply if the ledger closes after the final check", async () => {
    const data = turn({ question: question(), intent: "answer" });
    const job = await enqueue(data);
    const racing: D1Database = {
      prepare(sql) {
        if (sql.includes("SET answer=")) record(site, "closed");
        return db().prepare(sql);
      },
      batch: statements => db().batch(statements),
    };
    await answerSpecialist(racing, job);
    expect(complete).toHaveBeenCalledOnce();
    expect(stored(data.id)).toMatchObject({ state: "failed", answer: null, reconsideration: null });
    expect(marketingMessages().map(m => m.id)).toEqual([data.id, "closed"]);
  });
});

describe("specialist submission", () => {
  it("accepts scoped inputs and rejects malformed or role-incompatible inputs", () => {
    const base = turn();
    expect(submission.parse({ ...base, body: "  a note  " }).body).toBe("a note");
    expect(submission.safeParse({ ...base, intent: "answer", question: question() }).success).toBe(true);
    expect(submission.safeParse({ ...base, source: crypto.randomUUID() }).success).toBe(true);
    expect(submission.safeParse({ ...base, role: "leads", designation: null, days: 7 }).success).toBe(true);
    for (const patch of [
      { id: "not-a-uuid" }, { siteId: "" }, { role: "website" }, { designation: null }, { days: 30 },
      { body: " \n " }, { body: "a".repeat(4001) }, { unexpected: true },
      { intent: "defer" }, { source: "not-a-uuid" }, { question: { ...question(), extra: true } },
      { question: question(), source: crypto.randomUUID() },
      { role: "today" }, { role: "today", designation: null, question: question() },
      { role: "leads", designation: null, source: crypto.randomUUID() },
    ]) expect(submission.safeParse({ ...base, ...patch }).success, JSON.stringify(patch)).toBe(false);
  });
});

describe("marketing turns and question responses", () => {
  it("commits a note before dispatch and the full attributed reply on completion, never facts", async () => {
    const otherAdvice = { opportunity: "another:opportunity", revision: 11, advice: "No change.\n\nKeep measuring demand." };
    review.items.push({ ...review.items[0]!, id: otherAdvice.opportunity, revision: otherAdvice.revision });
    review.questions[0]!.requests.push({ opportunity: otherAdvice.opportunity, opportunityRevision: otherAdvice.revision });
    const followUp = "When will you know more?";
    const reconsideration = [otherAdvice, advice];
    complete.mockResolvedValueOnce(assessmentResponse(reconsideration, followUp));
    const data = turn({ intent: "answer", question: question() });
    const note = { id: data.id, customer_id: customer, site_id: site, author: "owner", actor_id: actor,
      body: data.body, reply_to: null };
    const dispatch = vi.fn(async (attempt: string) => {
      expect(stored(data.id)).toMatchObject({ state: "queued", attempt, answer: null });
      expect(marketingMessages()).toEqual([note]);
      expectNoFacts();
      return true;
    });
    await expect(admit(data, dispatch)).resolves.toBe(true);
    const job = { siteId: site, turnId: data.id, attempt: dispatch.mock.calls[0]![0] };
    await Promise.all([answerSpecialist(db(), job), answerSpecialist(db(), job)]);
    await answerSpecialist(db(), job);
    await expect(admit(data, dispatch)).resolves.toBe(true);
    expect(complete).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledTimes(1);
    const request = complete.mock.calls[0]![0];
    expect(request.response_format).toEqual({ type: "json_object" });
    expect(JSON.parse(request.messages[1]!.content).assessmentQuestion).toEqual(review.questions[0]!);
    expect(stored(data.id)).toMatchObject({ state: "answered", answer: fullAnswer, follow_up: followUp,
      reconsideration: JSON.stringify(reconsideration) });
    expect(await readQuestionResponses(db(), customer, site)).toEqual({
      [data.question!.id]: { intent: "answer", state: "answered", latestTurnId: data.id, followUp, reconsideration },
    });
    expect(marketingMessages()).toEqual([note, {
      id: `director-${data.id}`, customer_id: customer, site_id: site, author: "team",
      actor_id: "marketing-director",
      body: `${fullAnswer}\n\nUnapproved advice:\nanother:opportunity (r11): ${otherAdvice.advice}\n\ncampaign (r2): ${advice.advice}\n\nFollow-up: ${followUp}`,
      reply_to: data.id,
    }]);
    expect(await history(data)).toEqual([expect.objectContaining({
      id: data.id, topic: data.question!.id, question: data.question!.text, intent: "answer",
      body: data.body, state: "answered", answer: fullAnswer, followUp, advice: reconsideration,
    })]);
    expectNoFacts();
  });

  it("rejects the whole admission if the marketing note cannot be written", async () => {
    fixture.sqlite.exec(`CREATE TRIGGER fixture_block_note BEFORE INSERT ON marketing_messages
      WHEN NEW.author='owner' BEGIN SELECT RAISE(ABORT, 'fixture note blocked'); END;`);
    const data = turn();
    const dispatch = vi.fn();
    await expect(admit(data, dispatch)).rejects.toThrow("fixture note blocked");
    expect(dispatch).not.toHaveBeenCalled();
    expect(stored(data.id)).toBeUndefined();
    expect(marketingMessages()).toEqual([]);
    expectNoFacts();
  });

  it("does not persist the answer if the linked marketing reply write fails", async () => {
    const data = turn({ intent: "answer", question: question() });
    const job = await enqueue(data);
    complete.mockResolvedValueOnce(assessmentResponse([advice], "How many slots?"));
    fixture.sqlite.exec(`CREATE TRIGGER fixture_block_reply BEFORE INSERT ON marketing_messages
      WHEN NEW.author='team' BEGIN SELECT RAISE(ABORT, 'fixture reply blocked'); END;`);
    await answerSpecialist(db(), job);
    expect(complete).toHaveBeenCalledTimes(1);
    await expectFailed(data);
  });

  it("rejects tampered, old-cycle, wrong-site and no-longer-linked questions", async () => {
    const ref = question();
    const dispatch = vi.fn();
    for (const data of [
      turn({ intent: "answer", question: { ...ref, text: `${ref.text} Edited` } }),
      turn({ intent: "answer", question: { ...ref, revision: "1" } }),
      turn({ intent: "answer", question: { ...ref, id: "another question" } }),
      turn({ intent: "answer", question: ref, siteId: sibling }),
    ]) await expect(admit(data, dispatch)).resolves.toBe(false);
    review = currentReview("cycle-2"); // Same plan and question revisions; a different investigation.
    await expect(admit(turn({ intent: "answer", question: ref }), dispatch)).resolves.toBe(false);
    review.questions[0]!.requests[0]!.opportunityRevision = 99;
    await expect(admit(turn({ intent: "answer", question: question() }), dispatch)).resolves.toBe(false);
    expect(dispatch).not.toHaveBeenCalled();
    expect(marketingMessages()).toEqual([]);
    expect(fixture.sqlite.prepare("SELECT id FROM specialist_turns").all()).toEqual([]);
  });

  it("reads recorded decisions per site and exact question, without letting discussion undo a decision", async () => {
    const q = question();
    const siblingQ = question(currentReview(`cycle-${sibling}`));
    let latestTurnId: string | undefined;
    for (const [intent, expected] of [
      ["discuss", "discuss"], ["defer", "defer"], ["discuss", "defer"], ["answer", "answer"], ["discuss", "answer"],
    ] as const) {
      const data = turn({ question: { ...q, previousTurnId: latestTurnId }, intent });
      latestTurnId = data.id;
      const job = await enqueue(data);
      expect(await readQuestionResponses(db(), customer, site)).toEqual({ [q.id]: {
        intent: expected, state: "queued", latestTurnId,
        ...(intent === "discuss" && expected === "answer" ? { reconsideration: [advice] } : {}),
      } });
      await answerSpecialist(db(), job);
      expect(await readQuestionResponses(db(), customer, site)).toEqual({ [q.id]: {
        intent: expected, state: "answered", latestTurnId, ...(expected === "answer" ? { reconsideration: [advice] } : {}),
      } });
      expire(data.id);
    }
    const siblingTurn = turn({ question: siblingQ, intent: "defer", siteId: sibling });
    await answerSpecialist(db(), await enqueue(siblingTurn));
    review = currentReview("cycle-2");
    expect(await readQuestionResponses(db(), customer, sibling)).toEqual({
      [siblingQ.id]: { intent: "defer", state: "answered", latestTurnId: siblingTurn.id },
    });
    const responses = await readQuestionResponses(db(), customer, site);
    expect(responses).toEqual({ [q.id]: { intent: "answer", state: "answered", latestTurnId, reconsideration: [advice] } });
    expect(responses[question().id]).toBeUndefined();
    expect(await readQuestionResponses(db(), anotherCustomer, site)).toEqual({});
    expectNoFacts();
  });

  it("keeps advice across discussion, but only the latest answered turn supplies a follow-up", async () => {
    const q = question();
    const read = async () => (await readQuestionResponses(db(), customer, site))[q.id];
    const answer = async (intent: Submission["intent"], followUp: string | null) => {
      complete.mockResolvedValueOnce(assessmentResponse(intent === "answer" ? [advice] : [], followUp));
      const previous = await read();
      const data = turn({ intent, question: { ...q, previousTurnId: previous?.latestTurnId, followUp: previous?.followUp } });
      await answerSpecialist(db(), await enqueue(data));
      return data.id;
    };
    const first = await answer("answer", "First follow-up?");
    expect(await read()).toEqual({
      intent: "answer", state: "answered", latestTurnId: first, reconsideration: [advice], followUp: "First follow-up?",
    });
    const second = await answer("discuss", "Second follow-up?");
    expect(await read()).toEqual({
      intent: "answer", state: "answered", latestTurnId: second, reconsideration: [advice], followUp: "Second follow-up?",
    });
    const discussion = await enqueue(turn({ intent: "discuss", question: {
      ...q, previousTurnId: second, followUp: "Second follow-up?",
    } }));
    expect(await read()).toEqual({
      intent: "answer", state: "queued", latestTurnId: discussion.turnId, reconsideration: [advice], followUp: "Second follow-up?",
    });
    await answerSpecialist(db(), discussion);
    expect(await read()).toEqual({ intent: "answer", state: "answered", latestTurnId: discussion.turnId, reconsideration: [advice] });
    const newAnswer = turn({ intent: "answer", question: { ...q, previousTurnId: discussion.turnId } });
    const job = await enqueue(newAnswer);
    expect(await read()).toEqual({ intent: "answer", state: "queued", latestTurnId: newAnswer.id });
    complete.mockResolvedValueOnce(response("Invalid reassessment"));
    await answerSpecialist(db(), job);
    expect(await read()).toEqual({ intent: "answer", state: "failed", latestTurnId: newAnswer.id });
    const retry = await enqueue(newAnswer);
    expect(retry.attempt).not.toBe(job.attempt);
    complete.mockResolvedValueOnce(assessmentResponse([advice], "New follow-up?"));
    await answerSpecialist(db(), retry);
    expect(await read()).toEqual({
      intent: "answer", state: "answered", latestTurnId: newAnswer.id, reconsideration: [advice], followUp: "New follow-up?",
    });
    const deferred = await enqueue(turn({ intent: "defer", question: {
      ...q, previousTurnId: newAnswer.id, followUp: "New follow-up?",
    } }));
    expect(await read()).toEqual({ intent: "defer", state: "queued", latestTurnId: deferred.turnId });
    await answerSpecialist(db(), deferred);
    expect(await read()).toEqual({ intent: "defer", state: "answered", latestTurnId: deferred.turnId });
  });

  it("derives the owner-only reminder from the saved UTC time, due at exactly 24 hours", async () => {
    const created = Date.parse("2026-12-31T12:34:56.789Z");
    const clock = vi.spyOn(Date, "now").mockReturnValue(created);
    const data = turn({ question: question(), intent: "defer" });
    await answerSpecialist(db(), await enqueue(data));
    const expected = { intent: "defer", state: "answered", latestTurnId: data.id };
    expect(await readQuestionResponses(db(), customer, site)).toEqual({ [question().id]: expected });
    expect(await readQuestionResponses(db(), customer, site, null)).toEqual({ [question().id]: expected });
    const at = "2027-01-01T12:34:56.789Z";
    for (const offset of [-1, 0, 1]) {
      clock.mockClear().mockReturnValue(Date.parse(at) + offset);
      expect(await readQuestionResponses(db(), customer, site, owner)).toEqual({
        [question().id]: { ...expected, reminder: { at, due: offset >= 0 } },
      });
      expect(clock).toHaveBeenCalledTimes(1);
    }
  });

  it.each(["not-a-date", "2026-12-30", "2026-02-30T00:00:00.000Z", "2026-12-31T00:00:00.001Z"])(
    "makes a deferral due immediately when its saved timestamp is invalid or in the future (%s)", async created => {
      vi.spyOn(Date, "now").mockReturnValue(Date.parse(now));
      const q = question();
      const data = turn({ question: q, intent: "defer" });
      await answerSpecialist(db(), await enqueue(data));
      fixture.sqlite.prepare("UPDATE specialist_turns SET created=? WHERE id=?").run(created, data.id);
      expect(await readQuestionResponses(db(), customer, site, owner)).toEqual({
        [q.id]: { intent: "defer", state: "answered", latestTurnId: data.id, reminder: { due: true, at: null } },
      });
    },
  );

  it("makes a previous owner's deferral due immediately when any part of the grant differs", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse(now));
    const q = question();
    const data = turn({ question: q, intent: "defer" });
    await answerSpecialist(db(), await enqueue(data));
    const replacement = replaceGrant(actor);
    for (const authority of [replacement, { ...owner, actorId: otherActor }, { ...owner, organizationId: "org_other" }]) {
      expect(await readQuestionResponses(db(), customer, site, authority)).toEqual({
        [q.id]: { intent: "defer", state: "answered", latestTurnId: data.id, reminder: { due: true, at: null } },
      });
    }
  });

  it("retains a deferral and its historical follow-up through discussions until another decision", async () => {
    const created = Date.parse(now);
    const clock = vi.spyOn(Date, "now").mockReturnValue(created);
    const q = question();
    const read = async () => (await readQuestionResponses(db(), customer, site, owner))[q.id];
    const send = async (intent: Submission["intent"], followUp: string | null = null) => {
      const previous = await read();
      const data = turn({ intent, question: { ...q, previousTurnId: previous?.latestTurnId, followUp: previous?.followUp } });
      complete.mockResolvedValueOnce(assessmentResponse(intent === "answer" ? [advice] : [], followUp));
      await answerSpecialist(db(), await enqueue(data));
      return data.id;
    };
    const deferredFollowUp = "When will you have capacity?";
    await send("answer", deferredFollowUp);
    const deferred = await send("defer");
    const reminder = { due: false, at: "2027-01-01T00:00:00.000Z", deferredFollowUp };
    expect(await read()).toEqual({ intent: "defer", state: "answered", latestTurnId: deferred, reminder });

    clock.mockReturnValue(created + 60 * 60_000);
    const failed = turn({ question: { ...q, previousTurnId: deferred } });
    await expect(admit(failed, vi.fn().mockResolvedValue(false))).resolves.toBe(true);
    expect(await read()).toEqual({ intent: "defer", state: "failed", latestTurnId: failed.id, reminder });
    const followUp = "Can you estimate next month's capacity?";
    const withFollowUp = await send("discuss", followUp);
    expect(await read()).toEqual({ intent: "defer", state: "answered", latestTurnId: withFollowUp, followUp });
    const failedWithFollowUp = turn({ question: { ...q, previousTurnId: withFollowUp, followUp } });
    await expect(admit(failedWithFollowUp, vi.fn().mockResolvedValue(false))).resolves.toBe(true);
    expect(await read()).toEqual({ intent: "defer", state: "failed", latestTurnId: failedWithFollowUp.id, followUp });
    const settled = await send("discuss");
    expect(await read()).toEqual({ intent: "defer", state: "answered", latestTurnId: settled, reminder });

    const nextDeferral = await send("defer");
    expect(await read()).toEqual({
      intent: "defer", state: "answered", latestTurnId: nextDeferral,
      reminder: { due: false, at: "2027-01-01T01:00:00.000Z" },
    });
    const answer = await send("answer");
    expect(await read()).toEqual({ intent: "answer", state: "answered", latestTurnId: answer, reconsideration: [advice] });
    const afterAnswer = await send("discuss");
    expect(await read()).toEqual({ intent: "answer", state: "answered", latestTurnId: afterAnswer, reconsideration: [advice] });
  });

  it("pins the exact follow-up across stale tabs, a failed discussion, and an immutable retry", async () => {
    const q = question();
    const first = turn({ question: q, intent: "answer" });
    const followUp = "When does capacity change?";
    complete.mockResolvedValueOnce(assessmentResponse([advice], followUp));
    await answerSpecialist(db(), await enqueue(first));
    const pinned = { ...q, previousTurnId: first.id, followUp };
    const dispatch = vi.fn().mockResolvedValue(true);
    for (const stale of [q, { ...pinned, previousTurnId: crypto.randomUUID() }, { ...pinned, followUp: "Other?" },
      { ...pinned, followUp: null }]) {
      expect(await admit(turn({ intent: "answer", question: stale }), dispatch)).toBe(false);
    }
    expect(dispatch).not.toHaveBeenCalled();
    expect(marketingMessages()).toHaveLength(2);
    const discussion = turn({ question: pinned });
    expect(await admit(discussion, vi.fn().mockResolvedValue(false))).toBe(true);
    expect(await admit(turn({ id: discussion.id, question: q }), dispatch)).toBe(false);
    expect(await admit(turn({ question: pinned }), dispatch)).toBe(false);
    const answer = turn({ intent: "answer", question: { ...pinned, previousTurnId: discussion.id } });
    await enqueue(answer);
    expect(await admit(answer, dispatch)).toBe(true);
    expect(dispatch).not.toHaveBeenCalled();
    expect((await history(answer)).at(-1)).toMatchObject({ addressedFollowUp: followUp, previousTurnId: discussion.id });
    expect(marketingMessages()).toHaveLength(4);
  });

  it("keeps the addressed follow-up on retry even when the nearest older turn cannot fit", async () => {
    const q = question();
    const first = turn({ question: q, intent: "answer" });
    const followUp = "¿Cuándo cambia la capacidad?\n何枠ですか？";
    await answerSpecialist(db(), await enqueue(turn()));
    const largeAnswer = "回答 é 🌍\n".repeat(7000).trimEnd();
    complete.mockResolvedValueOnce(response(JSON.stringify({ ...assessmentReply([advice], followUp), answer: largeAnswer })));
    await answerSpecialist(db(), await enqueue(first));
    expect(stored(first.id)?.answer).toBe(largeAnswer);
    const active = turn({ question: { ...q, previousTurnId: first.id, followUp }, body: "La próxima semana." });
    const failed = vi.fn().mockResolvedValue(false);
    await expect(admit(active, failed)).resolves.toBe(true);
    const job = await enqueue(active);
    expect(job.attempt).not.toBe(failed.mock.calls[0]![0]);
    complete.mockClear();
    await answerSpecialist(db(), { ...job, attempt: failed.mock.calls[0]![0] });
    expect(complete).not.toHaveBeenCalled();
    await answerSpecialist(db(), job);
    expect(providerContext()).toMatchObject({
      history: [], historyOmittedCount: 2,
      turn: { id: active.id, question: q.text, previousTurnId: first.id, addressedFollowUp: followUp, body: active.body },
    });
    expect((await history(active)).at(-2)?.answer).toBe(largeAnswer);
    expect(stored(active.id)?.state).toBe("answered");
  });

  it("preserves plain replies from older workers without pretending they have structured advice", async () => {
    const q = question();
    const data = turn({ intent: "answer", question: q });
    await enqueue(data);
    fixture.sqlite.prepare("UPDATE specialist_turns SET state='answered',answer=?,finished=? WHERE id=?")
      .run(fullAnswer, now, data.id);
    expect(await history(data)).toEqual([expect.objectContaining({ answer: fullAnswer })]);
    expect(await readQuestionResponses(db(), customer, site)).toEqual({
      [q.id]: { intent: "answer", state: "answered", latestTurnId: data.id },
    });
    expect(marketingMessages()).toEqual([expect.objectContaining({ body: data.body }),
      expect.objectContaining({ body: fullAnswer, reply_to: data.id })]);
  });

  it.each([
    ["plain reply", "Not JSON"],
    ["empty answer", JSON.stringify({ ...assessmentReply(), answer: " \n " })],
    ["missing follow-up field", JSON.stringify({ answer: fullAnswer, reconsideration: [advice] })],
    ["empty follow-up", JSON.stringify(assessmentReply([advice], " "))],
    ["missing reconsideration field", JSON.stringify({ answer: fullAnswer, followUp: null })],
    ["missing advice", JSON.stringify(assessmentReply([]))],
    ["missing advice field", JSON.stringify(assessmentReply([{ opportunity: "campaign", revision: 2 }]))],
    ["empty advice", JSON.stringify(assessmentReply([{ ...advice, advice: " \n " }]))],
    ["duplicate advice", JSON.stringify(assessmentReply([advice, advice]))],
    ["unknown opportunity", JSON.stringify(assessmentReply([{ ...advice, opportunity: "other" }]))],
    ["stale revision", JSON.stringify(assessmentReply([{ ...advice, revision: 1 }]))],
    ["string revision", JSON.stringify(assessmentReply([{ ...advice, revision: "2" }]))],
  ])("fails visibly on %s for an answer turn", async (_label, content) => {
    const data = turn({ intent: "answer", question: question() });
    complete.mockResolvedValueOnce(response(content));
    await answerSpecialist(db(), await enqueue(data));
    await expectFailed(data);
  });

  it.each([
    ["discuss", assessmentResponse([advice])], ["defer", assessmentResponse([advice])],
    ["defer", assessmentResponse([], "Can you revisit this tomorrow?")],
  ] as const)("rejects out-of-contract content on a %s turn", async (intent, result) => {
    const data = turn({ intent, question: question() });
    complete.mockResolvedValueOnce(result);
    await answerSpecialist(db(), await enqueue(data));
    await expectFailed(data);
  });

  it("rejects a valid but unaffected opportunity substituted for one of the requested opportunities", async () => {
    const requested = { ...review.items[0]!, id: "another-requested", revision: 7 };
    const unaffected = { ...review.items[0]!, id: "unaffected", revision: 4 };
    review.items.push(requested, unaffected);
    review.questions[0]!.requests.push({ opportunity: requested.id, opportunityRevision: requested.revision });
    const data = turn({ intent: "answer", question: question() });
    complete.mockResolvedValueOnce(assessmentResponse([advice,
      { opportunity: unaffected.id, revision: unaffected.revision, advice: "No change." },
    ]));
    await answerSpecialist(db(), await enqueue(data));
    await expectFailed(data);
  });

  it.each(["queued", "working"] as const)("reports an expired %s follow-up as failed without losing the deferral", async (state) => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse(now));
    const q = question();
    const defer = turn({ question: q, intent: "defer" });
    await answerSpecialist(db(), await enqueue(defer));
    const followUp = turn({ question: { ...q, previousTurnId: defer.id }, intent: "discuss" });
    await enqueue(followUp);
    fixture.sqlite.prepare("UPDATE specialist_turns SET state=? WHERE id=?").run(state, followUp.id);
    expect(await readQuestionResponses(db(), customer, site, owner)).toEqual({
      [q.id]: { intent: "defer", state, latestTurnId: followUp.id },
    });
    expire(followUp.id);
    expect(await readQuestionResponses(db(), customer, site, owner)).toEqual({
      [q.id]: { intent: "defer", state: "failed", latestTurnId: followUp.id,
        reminder: { due: false, at: "2027-01-01T00:00:00.000Z" } },
    });
    expect(stored(followUp.id)?.state).toBe(state);
  });

  it("refuses missing, mismatched or revoked authority, and a site owned by another customer", async () => {
    const dispatch = vi.fn();
    const data = turn();
    await expect(saveTurn(db(), customer, actor, null, data, dispatch)).resolves.toBe(false);
    await expect(admit(data, dispatch, otherActor)).resolves.toBe(false);
    await expect(admit(turn({ designation: "old-grant" }), dispatch)).resolves.toBe(false);
    await expect(admit(turn({ siteId: foreign }), dispatch)).resolves.toBe(false);
    revoke();
    await expect(admit(data, dispatch)).resolves.toBe(false);
    expect(dispatch).not.toHaveBeenCalled();
    expect(marketingMessages()).toEqual([]);
  });
});

describe("delivery, expiry and reply fences", () => {
  it.each(["returns false", "rejects"])("keeps a retryable note when dispatch %s", async (failure) => {
    const data = turn({ intent: "answer", question: question() });
    const dispatch = vi.fn<(attempt: string) => Promise<boolean>>();
    if (failure === "rejects") dispatch.mockRejectedValueOnce(new Error("fixture queue down"));
    else dispatch.mockResolvedValueOnce(false);
    await expect(admit(data, dispatch)).resolves.toBe(true);
    await expectFailed(data);
    expect(await readQuestionResponses(db(), customer, site)).toEqual({
      [data.question!.id]: { intent: "answer", state: "failed", latestTurnId: data.id },
    });
    const oldAttempt = dispatch.mock.calls[0]![0];
    await expect(admit({ ...data, body: "edited on retry" })).resolves.toBe(false);
    const retry = await enqueue(data);
    expect(retry.attempt).not.toBe(oldAttempt);
    await answerSpecialist(db(), { ...retry, attempt: oldAttempt });
    expect(complete).not.toHaveBeenCalled();
    await answerSpecialist(db(), retry);
    expect(complete).toHaveBeenCalledTimes(1);
    expect(marketingMessages().map(message => message.id)).toEqual([data.id, `director-${data.id}`]);
  });

  it("requires a new pinned question turn after a failed turn's grant is replaced for the same actor", async () => {
    const q = question();
    const old = turn({ intent: "answer", question: q });
    const failedDispatch = vi.fn<(attempt: string) => Promise<boolean>>().mockResolvedValue(false);
    await expect(admit(old, failedDispatch)).resolves.toBe(true);
    await expectFailed(old);
    const staleAttempt = failedDispatch.mock.calls[0]![0];
    const replacement = replaceGrant(actor);
    const dispatch = vi.fn<(attempt: string) => Promise<boolean>>().mockResolvedValue(true);
    await expect(saveTurn(db(), customer, actor, replacement, {
      ...old, designation: replacement.designationId,
    }, dispatch)).resolves.toBe(false);
    expect(dispatch).not.toHaveBeenCalled();
    expect(stored(old.id)).toMatchObject({ state: "failed", attempt: staleAttempt });

    const latest = await readQuestionResponses(db(), customer, site);
    expect(latest[q.id]).toEqual({ intent: "answer", state: "failed", latestTurnId: old.id });
    const next = turn({ designation: replacement.designationId, intent: "answer",
      question: { ...q, previousTurnId: latest[q.id]!.latestTurnId } });
    await expect(saveTurn(db(), customer, actor, replacement, next, dispatch)).resolves.toBe(true);
    expect(dispatch).toHaveBeenCalledTimes(1);
    await answerSpecialist(db(), { siteId: site, turnId: next.id, attempt: dispatch.mock.calls[0]![0] });
    await answerSpecialist(db(), { siteId: site, turnId: old.id, attempt: staleAttempt });
    expect(complete).toHaveBeenCalledTimes(1);
    expect(stored(old.id)).toMatchObject({ state: "failed", finished: null, answer: null, reconsideration: null });
    expect(await history(next)).toContainEqual(expect.objectContaining({
      id: next.id, previousTurnId: old.id, state: "answered", advice: [advice],
    }));
    expect(marketingMessages().map(message => message.id)).toEqual([old.id, next.id, `director-${next.id}`]);
  });

  it.each(["working", "expired"] as const)(
    "fences a replacement owner's pinned question turn while the old review is %s",
    async leaseState => {
      const q = question();
      const old = turn({ intent: "answer", question: q });
      const job = await enqueue(old);
      const dispatch = vi.fn<(attempt: string) => Promise<boolean>>().mockResolvedValue(true);
      let latest: Awaited<ReturnType<typeof readQuestionResponses>>[string] | undefined;
      let next: Submission | undefined;
      let admitted: boolean | undefined;
      complete.mockImplementationOnce(async () => {
        const replacement = replaceGrant(otherActor);
        if (leaseState === "expired") expire(old.id);
        latest = (await readQuestionResponses(db(), customer, site))[q.id];
        next = turn({ designation: replacement.designationId, intent: "answer",
          question: { ...q, previousTurnId: latest?.latestTurnId } });
        admitted = await saveTurn(db(), customer, otherActor, replacement, next, dispatch);
        return assessmentResponse([advice], "This follow-up belongs to the revoked grant.");
      });
      await answerSpecialist(db(), job);
      expect(complete).toHaveBeenCalledTimes(1);
      expect(latest).toEqual({ intent: "answer", state: leaseState === "working" ? "working" : "failed", latestTurnId: old.id });
      expect(stored(old.id)).toMatchObject({
        state: "failed", finished: null, answer: null, follow_up: null, reconsideration: null,
      });
      if (leaseState === "working") {
        expect(dispatch).not.toHaveBeenCalled();
        expect(admitted).toBe(false);
        expect(stored(next!.id)).toBeUndefined();
        expect(marketingMessages().map(message => message.id)).toEqual([old.id]);
      } else {
        expect(admitted).toBe(true);
        expect(dispatch).toHaveBeenCalledTimes(1);
        await answerSpecialist(db(), { siteId: site, turnId: next!.id, attempt: dispatch.mock.calls[0]![0] });
        expect(await thread(db(), customer, site, otherActor, "marketing")).toEqual([
          expect.objectContaining({ id: next!.id, previousTurnId: old.id, state: "answered", advice: [advice] }),
        ]);
        expect(marketingMessages().map(message => message.id)).toEqual([old.id, next!.id, `director-${next!.id}`]);
      }
      expectNoFacts();
    },
  );

  it("rejects a queued delivery at expiry and retries the same row with a fresh nonce and lease", async () => {
    const data = turn();
    const job = await enqueue(data);
    await expect(admit(turn())).resolves.toBe(false); // Only one in-flight turn in a thread.
    const expired = expire(data.id);
    expect(expired.changes).toBe(1);
    expect(await history(data)).toEqual([expect.objectContaining({ id: data.id, state: "failed" })]);
    await answerSpecialist(db(), job);
    expect(complete).not.toHaveBeenCalled();
    const retry = await enqueue(data);
    expect(retry.attempt).not.toBe(job.attempt);
    expect(stored(data.id)).toMatchObject({ state: "queued", attempt: retry.attempt, expires: expect.any(Number) });
    expect(stored(data.id)!.expires).toBeGreaterThan(Date.now());
    expect(marketingMessages()).toHaveLength(1);
    await answerSpecialist(db(), retry);
    expect(await history(data)).toEqual([expect.objectContaining({ id: data.id, state: "answered" })]);
  });

  it("does not let expired working delivery overwrite or fail its replacement attempt", async () => {
    const data = turn();
    const job = await enqueue(data);
    let retry: typeof job | undefined;
    complete.mockImplementationOnce(async () => {
      expire(data.id);
      retry = await enqueue(data);
      return response("This belongs to the expired attempt.");
    });
    await answerSpecialist(db(), job);
    expect(retry?.attempt).not.toBe(job.attempt);
    expect(stored(data.id)).toMatchObject({ state: "queued", attempt: retry!.attempt, answer: null });
    expect(marketingMessages()).toHaveLength(1);
    await answerSpecialist(db(), retry!);
    expect(stored(data.id)).toMatchObject({ state: "answered", answer: fullAnswer });
    expect(marketingMessages()).toHaveLength(2);
  });

  it("does not complete when the owner is revoked before delivery", async () => {
    const data = turn();
    const job = await enqueue(data);
    revoke();
    await answerSpecialist(db(), job);
    expect(complete).not.toHaveBeenCalled();
    await expectFailed(data);
  });

  it("does not complete when the owner is revoked while the model is working", async () => {
    const data = turn();
    const job = await enqueue(data);
    complete.mockImplementationOnce(async () => { revoke(); return response(); });
    await answerSpecialist(db(), job);
    expect(complete).toHaveBeenCalledTimes(1);
    await expectFailed(data);
  });

  it("checks the grant in the completion SQL, even after the last authority read", async () => {
    const data = turn();
    const job = await enqueue(data);
    const fence = vi.fn(revoke);
    const racing: D1Database = {
      prepare(sql) {
        const statement = db().prepare(sql);
        if (!sql.includes("SET answer=")) return statement;
        const wrap = (stmt: D1PreparedStatement): D1PreparedStatement => ({
          bind: (...values) => wrap(stmt.bind(...values)),
          first: <T>() => stmt.first<T>(),
          all: <T>() => stmt.all<T>(),
          run: async () => { fence(); return stmt.run(); },
        });
        return wrap(statement);
      },
      batch: statements => db().batch(statements),
    };
    await answerSpecialist(racing, job);
    expect(fence).toHaveBeenCalledTimes(1);
    await expectFailed(data);
  });

  it.each(["before delivery", "during completion"])("does not persist a reply when the question changes %s", async (when) => {
    const data = turn({ intent: "answer", question: question() });
    const job = await enqueue(data);
    const change = () => { review = currentReview("cycle-2"); };
    if (when === "before delivery") change();
    else complete.mockImplementationOnce(async () => { change(); return assessmentResponse(); });
    await answerSpecialist(db(), job);
    expect(complete).toHaveBeenCalledTimes(when === "before delivery" ? 0 : 1);
    await expectFailed(data);
  });

  it("does not persist an old-cycle reply when the review changes during the final owner lookup", async () => {
    const data = turn({ intent: "answer", question: question() });
    const job = await enqueue(data);
    membership.mockResolvedValueOnce(memberPage).mockImplementationOnce(async () => {
      review = currentReview("cycle-2");
      return memberPage;
    });
    await answerSpecialist(db(), job);
    expect(complete).toHaveBeenCalledTimes(1);
    expect(membership).toHaveBeenCalledTimes(2);
    await expectFailed(data);
  });

  it.each([["Partial advice", "length"], ["Partial advice", "content_filter"], [" \n ", "stop"]])(
    "does not save unusable reply %j with finish reason %s", async (content, reason) => {
      const data = turn();
      const job = await enqueue(data);
      complete.mockResolvedValueOnce(response(content, reason));
      await answerSpecialist(db(), job);
      expect(complete).toHaveBeenCalledTimes(1);
      await expectFailed(data);
    },
  );
});

describe("specialist thread and source isolation", () => {
  it("gives Analytics only valid daily evidence and withholds partial window totals", async () => {
    const data = turn({ role: "analytics", designation: null, days: 7 });
    const { current, previous } = windowsForRange(7);
    const dates = daysOf(current);
    scopedAnalytics.mockResolvedValueOnce([{
      gsc: { status: "available", coverage: { startDate: dates[1], endDate: current.end },
        totals: { clicks: 8, impressions: 90 }, pages: [{ clicks: 5 }] },
      ga4: { status: "available", history: {
        coverage: { startDate: current.start, endDate: dates[5] },
        daily: [{ date: current.start, sessions: 0 }, { date: dates[1], sessions: 1 },
          { date: dates[1], sessions: 2 }, { date: dates[2], sessions: -1 }, { date: current.end, sessions: 9 }],
      } },
    }, null]);
    await answerSpecialist(db(), await enqueue(data));
    expect(scopedAnalytics).toHaveBeenCalledWith(db(), customer, site, current, previous);
    const evidence = JSON.parse(complete.mock.calls[0]![0].messages[1]!.content);
    expect(evidence.analytics).toMatchObject([
      { period: current, search: { totals: null, coverage: { recorded: 6 }, topPages: [{ clicks: 5 }] },
        ga4: { period: { start: previous.end, end: dates[5] }, coverage: { days: 7, recorded: 1 },
          daily: [{ date: current.start, sessions: 0 }] } },
      { period: previous, status: "unavailable" },
    ]);
  });

  it("keeps histories separate by customer, site, actor and role", async () => {
    const settings = { role: "settings", designation: null } as const;
    const visible = turn(settings);
    const otherSite = turn({ ...settings, siteId: sibling });
    const otherBusiness = turn({ ...settings, siteId: foreign });
    const otherUser = turn(settings);
    const otherRole = turn({ ...settings, role: "leads" });
    await enqueue(otherSite);
    await enqueue(otherBusiness, actor, anotherCustomer);
    await enqueue(otherUser, otherActor);
    await enqueue(otherRole);
    const job = await enqueue(visible);
    await answerSpecialist(db(), { ...job, siteId: sibling });
    expect(complete).not.toHaveBeenCalled();
    await answerSpecialist(db(), job);
    expect(providerContext()).toMatchObject({ history: [], historyOmittedCount: 0, turn: { id: visible.id } });
    expect((await history(visible)).map(t => [t.id, t.state])).toEqual([[visible.id, "answered"]]);
    expect((await thread(db(), customer, site, otherActor, "settings")).map(t => t.id)).toEqual([otherUser.id]);
    expect((await thread(db(), customer, sibling, actor, "settings")).map(t => t.id)).toEqual([otherSite.id]);
    expect((await thread(db(), anotherCustomer, foreign, actor, "settings")).map(t => t.id)).toEqual([otherBusiness.id]);
    expect((await thread(db(), customer, site, actor, "leads")).map(t => t.id)).toEqual([otherRole.id]);
    expect(await thread(db(), anotherCustomer, site, actor, "settings")).toEqual([]);
    expect(marketingMessages()).toEqual([]);
  });

  it("sends the maximal whole chronological suffix by serialized UTF-8 bytes, excluding a concurrent later turn", async () => {
    const settings = { role: "settings", designation: null } as const;
    const insert = fixture.sqlite.prepare(`INSERT INTO specialist_turns
      (id,customer_id,site_id,actor,role,intent,days,body,created,state,attempt,expires,answer,finished)
      VALUES(?,?,?,?,'settings','discuss',28,?,?,'answered','fixture-attempt',0,?,?)`);
    const olderIds = Array.from({ length: 48 }, (_, i) => {
      const id = crypto.randomUUID();
      insert.run(id, customer, site, actor, `Note ${i}: ${"¿Été? 東京 🌍\n\\".repeat(120)}`, now,
        `Answer ${i}: ${"مرحبا 世界 🐈".repeat(140)}`, now);
      return id;
    });
    // This row is older than the active turn but must not be counted as omitted.
    insert.run(crypto.randomUUID(), customer, site, otherActor, "Private note", now, "Private answer", now);
    const active = turn({ ...settings, body: "Aktuelle Frage: 何が変わりましたか？" });
    const laterId = crypto.randomUUID();
    const job = await enqueue(active);
    let pages = 0;
    const concurrent: D1Database = {
      prepare(sql) {
        if (sql.includes("ORDER BY t.seq DESC LIMIT ?") && pages++ === 0)
          insert.run(laterId, customer, site, actor, "Later note", now, "Later answer", now);
        return db().prepare(sql);
      },
      batch: statements => db().batch(statements),
    };
    await answerSpecialist(concurrent, job);
    const { history: sent, historyOmittedCount, turn: current } = providerContext();
    const browser = await history(active);
    expect(browser.map(t => t.id)).toEqual([...olderIds, active.id, laterId]);
    expect(pages).toBeGreaterThan(1);
    expect(current).toMatchObject({ id: active.id, body: active.body, state: "working" });
    const budget = 64 * 1024;
    const earlier = browser.slice(0, olderIds.length);
    const firstFit = earlier.findIndex((_, i) => serializedBytes(earlier.slice(i)) <= budget);
    expect(firstFit).toBeGreaterThan(0);
    expect(historyOmittedCount).toBe(firstFit);
    expect(sent).toEqual(earlier.slice(firstFit));
    expect(serializedBytes(sent)).toBeLessThanOrEqual(budget);
    expect(serializedBytes(earlier.slice(firstFit - 1))).toBeGreaterThan(budget);
    expect(JSON.stringify(earlier.slice(firstFit - 1)).length).toBeLessThan(budget);
    expect(complete.mock.calls[0]![0].messages[0]!.content).toMatch(/historyOmittedCount.*disclose.*ask the owner/);
  });

  it("accepts only an answered eligible source in the same actor's site, and shares its whole attributed answer", async () => {
    const analytics = { role: "analytics", designation: null } as const;
    const source = turn(analytics);
    const crossActor = turn(analytics);
    const crossSite = turn({ ...analytics, siteId: sibling });
    const crossCustomer = turn({ ...analytics, siteId: foreign });
    const ineligible = turn({ role: "settings", designation: null });
    const failed = turn({ role: "leads", designation: null });
    const job = await enqueue(source);
    for (const other of [
      await enqueue(crossActor, otherActor), await enqueue(crossSite),
      await enqueue(crossCustomer, actor, anotherCustomer), await enqueue(ineligible),
    ]) await answerSpecialist(db(), other);
    await admit(failed, vi.fn().mockResolvedValue(false));
    const dispatch = vi.fn();
    for (const denied of [source, failed, crossActor, crossSite, crossCustomer, ineligible, { id: crypto.randomUUID() }]) {
      await expect(admit(turn({ source: denied.id }), dispatch)).resolves.toBe(false);
    }
    expect(dispatch).not.toHaveBeenCalled();
    expect(marketingMessages()).toEqual([]);

    const sourceAnswer = "Coverage is incomplete. " + "Toutes les observations concernent le site sélectionné. ".repeat(1300)
      + "Do not infer a change in qualified enquiries.";
    complete.mockResolvedValueOnce(response(sourceAnswer));
    await answerSpecialist(db(), job);
    const marketing = turn({ source: source.id });
    await answerSpecialist(db(), await enqueue(marketing));
    const shared = { source: source.id, origin: "analytics", shared: sourceAnswer };
    expect(await history(marketing)).toEqual([expect.objectContaining({ ...shared, state: "answered" })]);
    expect(serializedBytes(sourceAnswer)).toBeGreaterThan(64 * 1024);
    expect(providerContext()).toMatchObject({
      history: [], historyOmittedCount: 0, turn: { id: marketing.id, ...shared },
    });
    expect(await thread(db(), customer, site, otherActor, "marketing")).toEqual([]);
    expect(marketingMessages()).toHaveLength(2);
    expectNoFacts();
  });
});
