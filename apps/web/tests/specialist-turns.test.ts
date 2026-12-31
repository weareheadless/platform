import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { D1Database, D1PreparedStatement } from "@/lib/d1";
import { answerSpecialist } from "@/lib/specialist-reply";
import { daysOf, windowsForRange } from "@/lib/analytics-windows";
import { questionRef } from "@/lib/specialist";
import { readQuestionResponses, saveTurn, submission, thread, type Submission } from "@/lib/specialist-turns";
import { seedBinding, seedCrawlseo, seedCustomer, testDatabase } from "./fixtures/fake-d1";

const { complete, crawlseoGet, membership, scopedAnalytics } = vi.hoisted(() => ({
  scopedAnalytics: vi.fn(),
  complete: vi.fn<(request: { messages: { content: string }[] }) => Promise<{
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
  "SELECT state, attempt, expires, finished, answer FROM specialist_turns WHERE id=?",
).get(id) as { state: string; attempt: string; expires: number; finished: string | null; answer: string | null } | undefined;
const history = (data: Submission) => thread(db(), customer, data.siteId, actor, data.role);
const expire = (id: string) => fixture.sqlite.prepare("UPDATE specialist_turns SET expires=? WHERE id=?").run(Date.now(), id);
const revoke = () => fixture.sqlite.prepare(
  "UPDATE marketing_owner_designations SET revoked_by='user_admin', revoked_at=? WHERE id=?",
).run(now, owner.designationId);
function expectNoFacts() {
  expect(fixture.sqlite.prepare("SELECT * FROM marketing_facts").all()).toEqual([]);
  expect(fixture.sqlite.prepare("SELECT * FROM marketing_fact_events").all()).toEqual([]);
}
async function expectFailed(data: Submission) {
  expect(stored(data.id)).toMatchObject({ state: "failed", finished: null, answer: null });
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
  complete.mockReset().mockResolvedValue(response());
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
    expect(marketingMessages()).toEqual([note, {
      id: `director-${data.id}`, customer_id: customer, site_id: site, author: "team",
      actor_id: "marketing-director", body: fullAnswer, reply_to: data.id,
    }]);
    expect(await history(data)).toEqual([expect.objectContaining({
      id: data.id, topic: data.question!.id, question: data.question!.text, intent: "answer",
      body: data.body, state: "answered", answer: fullAnswer,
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
    const data = turn();
    const job = await enqueue(data);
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
    for (const [intent, expected] of [
      ["discuss", "discuss"], ["defer", "defer"], ["discuss", "defer"], ["answer", "answer"], ["discuss", "answer"],
    ] as const) {
      const data = turn({ question: q, intent });
      const job = await enqueue(data);
      expect(await readQuestionResponses(db(), customer, site)).toEqual({ [q.id]: { intent: expected, state: "queued" } });
      await answerSpecialist(db(), job);
      expect(await readQuestionResponses(db(), customer, site)).toEqual({ [q.id]: { intent: expected, state: "answered" } });
      expire(data.id);
    }
    await answerSpecialist(db(), await enqueue(turn({ question: siblingQ, intent: "defer", siteId: sibling })));
    review = currentReview("cycle-2");
    expect(await readQuestionResponses(db(), customer, sibling)).toEqual({ [siblingQ.id]: { intent: "defer", state: "answered" } });
    expect(await readQuestionResponses(db(), customer, site)).toEqual({ [q.id]: { intent: "answer", state: "answered" } });
    expect(await readQuestionResponses(db(), anotherCustomer, site)).toEqual({});
    expectNoFacts();
  });

  it.each(["queued", "working"] as const)("reports an expired %s follow-up as failed without losing the deferral", async (state) => {
    const q = question();
    await answerSpecialist(db(), await enqueue(turn({ question: q, intent: "defer" })));
    const followUp = turn({ question: q, intent: "discuss" });
    await enqueue(followUp);
    fixture.sqlite.prepare("UPDATE specialist_turns SET state=? WHERE id=?").run(state, followUp.id);
    expect(await readQuestionResponses(db(), customer, site)).toEqual({ [q.id]: { intent: "defer", state } });
    expire(followUp.id);
    expect(await readQuestionResponses(db(), customer, site)).toEqual({ [q.id]: { intent: "defer", state: "failed" } });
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
      [data.question!.id]: { intent: "answer", state: "failed" },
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
    else complete.mockImplementationOnce(async () => { change(); return response(); });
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
    const job = await enqueue(visible);
    await enqueue(otherSite);
    await enqueue(otherBusiness, actor, anotherCustomer);
    await enqueue(otherUser, otherActor);
    await enqueue(otherRole);
    await answerSpecialist(db(), { ...job, siteId: sibling });
    expect(complete).not.toHaveBeenCalled();
    await answerSpecialist(db(), job);
    expect((await history(visible)).map(t => [t.id, t.state])).toEqual([[visible.id, "answered"]]);
    expect((await thread(db(), customer, site, otherActor, "settings")).map(t => t.id)).toEqual([otherUser.id]);
    expect((await thread(db(), customer, sibling, actor, "settings")).map(t => t.id)).toEqual([otherSite.id]);
    expect((await thread(db(), anotherCustomer, foreign, actor, "settings")).map(t => t.id)).toEqual([otherBusiness.id]);
    expect((await thread(db(), customer, site, actor, "leads")).map(t => t.id)).toEqual([otherRole.id]);
    expect(await thread(db(), anotherCustomer, site, actor, "settings")).toEqual([]);
    expect(marketingMessages()).toEqual([]);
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

    const sourceAnswer = "Coverage is incomplete. " + "All observations belong to the selected website. ".repeat(100)
      + "Do not infer a change in qualified enquiries.";
    complete.mockResolvedValueOnce(response(sourceAnswer));
    await answerSpecialist(db(), job);
    const marketing = turn({ source: source.id });
    await answerSpecialist(db(), await enqueue(marketing));
    const shared = { source: source.id, origin: "analytics", shared: sourceAnswer };
    expect(await history(marketing)).toEqual([expect.objectContaining({ ...shared, state: "answered" })]);
    const request = complete.mock.calls.at(-1)![0];
    expect(JSON.parse(request.messages[1]!.content).turn).toMatchObject(shared);
    expect(await thread(db(), customer, site, otherActor, "marketing")).toEqual([]);
    expect(marketingMessages()).toHaveLength(2);
    expectNoFacts();
  });
});
