import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import question from "../../../docs/fixtures/marketing-question-v1.json";
import { seedBinding, seedCustomer, testDatabase } from "./fixtures/fake-d1";

const mocks = vi.hoisted(() => ({ context: vi.fn(), clerkAuth: vi.fn(), clerkClient: vi.fn() }));
vi.mock("@clerk/nextjs/server", () => ({ auth: mocks.clerkAuth, clerkClient: mocks.clerkClient }));
vi.mock("@opennextjs/cloudflare", () => ({ getCloudflareContext: mocks.context }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined, has: () => false }),
  headers: async () => new Headers(),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", async (importOriginal) => ({
  ...await importOriginal<typeof import("next/navigation")>(), useRouter: () => ({ refresh: vi.fn() }),
}));

import MarketingOverview from "@/app/c/[customerId]/marketing/page";
import MarketingConversationPage from "@/app/c/[customerId]/marketing/conversation/page";
import { removeMarketingKnowledge, saveIdeaNote, saveMarketingKnowledge, sendMarketingMessage } from "@/app/c/[customerId]/marketing/conversation/actions";
import Today from "@/app/c/[customerId]/site/[siteId]/page";
import { CrawlSeoRefusal } from "@/lib/crawlseo";
import { marketingFactProjection, projectMarketingFact, type MarketingFactEvent } from "@/lib/marketing-facts";
import { priorities } from "@/lib/marketing-priorities";
import { questionRef } from "@/lib/specialist";

let fixture: ReturnType<typeof testDatabase>;
const { business, site, owner } = question.scope;
const sibling = question.siblingSite;
const other = question.control.business;
const questionId = question.initial.question.id;
const statement = "We're fully booked this month";
const reply = { id: questionId, siteId: null };
const org = `org_${business}`;

function signIn(userId = owner, orgId = org, orgRole = "org:admin") {
  mocks.clerkAuth.mockResolvedValue({ userId, orgId, orgRole });
}

beforeEach(() => {
  fixture = testDatabase();
  mocks.context.mockResolvedValue({ env: { DB: fixture.database } });
  // Clerk's current memberships: each business's designated owner and one ordinary member.
  const memberships: Record<string, string[]> = { [org]: [owner, "reader"], [`org_${other}`]: [question.control.owner] };
  mocks.clerkClient.mockReset().mockResolvedValue({ organizations: {
    getOrganizationMembershipList: async ({ organizationId, userId }: { organizationId: string; userId?: string[] }) => ({
      data: (memberships[organizationId] ?? []).filter((id) => !userId || userId.includes(id)).map((id) => ({
        role: id === "reader" ? "org:member" : "org:admin",
        publicUserData: { userId: id, firstName: null, lastName: null, identifier: id },
      })),
      totalCount: (memberships[organizationId] ?? []).length,
    }),
  } });
  signIn();
  for (const id of [business, other]) {
    seedCustomer(fixture.sqlite, id);
    seedBinding(fixture.sqlite, id, "clerk_org", `org_${id}`);
  }
  // Marketing authority is an explicit designation, not the admin role.
  const designate = fixture.sqlite.prepare(`INSERT INTO marketing_owner_designations
    (id, customer_id, organization_id, user_id, designated_by, designated_at) VALUES (?, ?, ?, ?, ?, '2026-12-01T00:00:00Z')`);
  designate.run("grant-business", business, org, owner, owner);
  designate.run("grant-other", other, `org_${other}`, question.control.owner, question.control.owner);
  const insert = fixture.sqlite.prepare(`INSERT INTO sites (id, customer_id, name, url, status)
    VALUES (?, ?, ?, ?, 'ready')`);
  for (const id of [site, sibling]) insert.run(id, business, `Studio ${id}`, `https://${id}.invalid`);
  insert.run(question.control.site, other, "Different business", "https://other.invalid");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  fixture.sqlite.close();
});

function recordedQuestion() {
  const { initial } = question;
  fixture.sqlite.prepare("INSERT INTO marketing_plans VALUES (?, ?, 0, ?)").run(business, initial.contextRevision, initial.planRevision);
  fixture.sqlite.prepare(`INSERT INTO marketing_facts (customer_id, site_id, fact_id, revision, question_id, question_revision)
    VALUES (?, '', ?, ?, ?, ?)`).run(business, initial.fact.id, initial.fact.revision, questionId, initial.question.revision);
  fixture.sqlite.prepare(`INSERT INTO marketing_messages
    (customer_id, id, author, actor_id, body, question_revision, question_fact_id, question_base_revision, recorded_at)
    VALUES (?, ?, 'team', 'recorded-peer', ?, ?, ?, ?, ?)`).run(business, questionId, initial.question.reason,
    initial.question.revision, initial.fact.id, initial.question.baseRevision, question.events.E1.at);
}

function form(data: Record<string, string>) {
  const values = new FormData();
  for (const [key, value] of Object.entries(data)) values.set(key, value);
  return values;
}

function pageProps(siteId: string, customerId = business, query: Record<string, string> = {}) {
  return { params: Promise.resolve({ customerId }), searchParams: Promise.resolve({ siteId, ...query }) };
}

async function redirected(action: Promise<unknown>, result: string) {
  await expect(action).rejects.toMatchObject({ digest: expect.stringContaining(`result=${result};`) });
}

function events() {
  return fixture.sqlite.prepare("SELECT * FROM marketing_fact_events ORDER BY context_revision").all() as MarketingFactEvent[];
}

describe("signed-in business marketing conversation", () => {
  it("saves an idea note only for the confirmed website and never as an approval or fact", async () => {
    const note = (siteId: string) => saveIdeaNote(business, site, "note-1", "Weekend hours", form({ siteId, body: "Check staffing" }));
    await redirected(note(sibling), "invalid");
    await redirected(note(site), "saved");
    await redirected(note(site), "saved");
    signIn("reader", org, "org:member");
    await redirected(note(site), "refused");
    expect(fixture.sqlite.prepare("SELECT body, site_id, reply_to FROM marketing_messages").all()).toEqual([
      { body: "About “Weekend hours”\nCheck staffing", site_id: site, reply_to: null },
    ]);
    expect(events()).toEqual([]);
  });

  it("uses both mounted entries to reach the same durable thread and question across websites", async () => {
    const overview = await MarketingOverview(pageProps(site));
    expect(renderToStaticMarkup(overview)).toContain(`/c/${business}/marketing/conversation?siteId=${site}`);
    await redirected(sendMarketingMessage(business, site, "first-message", null,
      form({ siteId: "", body: "Can we focus on retention this month?" })), "saved");
    await redirected(sendMarketingMessage(business, site, "first-message", null,
      form({ siteId: "", body: "Can we focus on retention this month?" })), "saved");
    expect(events()).toEqual([]);
    const threadBefore = renderToStaticMarkup(await MarketingConversationPage(pageProps(sibling)));
    expect(threadBefore).toContain("focus on retention");
    expect(threadBefore).not.toContain("Reply</");
    expect(fixture.sqlite.prepare("SELECT COUNT(*) AS total FROM marketing_messages WHERE author = 'team'").get()).toEqual({ total: 0 });

    recordedQuestion();
    const today = renderToStaticMarkup(await Today({
      params: Promise.resolve({ customerId: business, siteId: site }), searchParams: Promise.resolve({}),
    }));
    const marketing = renderToStaticMarkup(await MarketingOverview(pageProps(site)));
    const canonical = `/c/${business}/marketing/conversation?siteId=${site}#question-${questionId}`;
    expect(today).toContain(canonical);
    expect(marketing).toContain(canonical);
    const thread = renderToStaticMarkup(await MarketingConversationPage(pageProps(sibling)));
    expect(thread).toContain(`id="question-${questionId}"`);
    expect(thread).toContain(question.initial.question.reason);
    await redirected(sendMarketingMessage(business, sibling, "answer-message", reply, form({ body: statement })), "saved");
    await redirected(sendMarketingMessage(business, site, "alternate-answer", reply, form({ body: "We can take new bookings" })), "saved");
    expect(events()).toEqual([]);
    expect(renderToStaticMarkup(await MarketingConversationPage(pageProps(site)))).toContain("Confirm answer as knowledge");
    await redirected(saveMarketingKnowledge(business, site, "answer-message", form({ kind: "constraint" })), "accepted");
    await redirected(saveMarketingKnowledge(business, sibling, "answer-message", form({ kind: "constraint" })), "replay");
    await redirected(saveMarketingKnowledge(business, sibling, "answer-message", form({ kind: "goal" })), "conflict");
    await redirected(saveMarketingKnowledge(business, site, "alternate-answer", form({ kind: "fact" })), "retained_stale");
    expect(events().map(marketingFactProjection)).toEqual([expect.objectContaining({
      business, site: null, fact: question.initial.fact.id, factRevision: 1, contextRevision: 2,
      value: statement, kind: "constraint", withdrawn: false, question: { id: questionId, revision: 1 },
      provenance: expect.objectContaining({ kind: "owner_input", sourceId: "answer-message",
        originRevision: 1, actor: { type: "owner", id: owner }, status: "owner_confirmed" }),
    }), null]);
    expect(fixture.sqlite.prepare("SELECT COUNT(*) AS total FROM content_jobs").get()).toEqual({ total: 0 });
    expect(fixture.sqlite.prepare("SELECT COUNT(*) AS total FROM marketing_job_intents").get()).toEqual({ total: 0 });
    const updated = renderToStaticMarkup(await MarketingOverview(pageProps(sibling)));
    expect(updated).not.toContain('id="marketing-inbox"');
    expect(updated).not.toContain(`#question-${questionId}`);
    // The only Clerk call is the owner's current-membership check: the fake client has no other
    // method, so any other external Clerk call would fail this test.
    expect(mocks.clerkClient).toHaveBeenCalled();
  });

  it("does not read the legacy plan board for marketing priorities", async () => {
    provision();
    const originalFetch = globalThis.fetch;
    const fetchStub = vi.fn<typeof fetch>(async url => {
      if (String(url).includes("/research/findings")) return Response.json({ total: 8,
        items: [{ id: "finding", theme: "Buyer research", summary: "Independent observation" }] });
      if (String(url).includes("/opportunities?")) return Response.json({ total: 5,
        items: [{ id: "record", title: "Search evidence", decisionReady: true }] });
      return Response.json({ board: { thisMonth: [{ title: "LEGACY_BOARD_SENTINEL", open: true }] } }, { status: 404 });
    });
    globalThis.fetch = fetchStub;
    try {
      const view = async (query: Record<string, string> = {}) => renderToStaticMarkup(await MarketingOverview(pageProps(site, business, query)));
      const html = await view();
      const investigations = await view({ view: "investigations" });
      const opportunities = await view({ view: "opportunities" });
      expect(fetchStub).not.toHaveBeenCalledWith(expect.stringContaining("/plan"), expect.anything());
      for (const page of [html, investigations, opportunities]) expect(page).not.toContain("LEGACY_BOARD_SENTINEL");
      // Each view reads the review scope once and only the records it shows.
      expect(fetchStub.mock.calls.some(([url]) => String(url).includes("/research/findings"))).toBe(true);
      expect(fetchStub.mock.calls.filter(([url]) => String(url).includes("/opportunities?"))).toHaveLength(1);
      expect(investigations).toContain("Independent observation");
      expect(investigations).toContain("Showing the newest 1 of 8");
      expect(opportunities).toContain("Showing 1 of 5");
      expect(opportunities).toContain(`/c/${business}/opportunities/record?marketingSite=${site}`);
      expect(html).toContain("No team review is connected");
      expect(html).not.toContain("Suggested this month");
      expect(html).not.toContain("Open SEO workspace");
      expect(html).toContain(`/c/${business}/marketing/conversation?siteId=${site}`);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  function provision() {
    mocks.context.mockResolvedValue({ env: { DB: fixture.database, CRAWLSEO_URL: "https://peer.invalid", PLATFORM_INTERNAL_TOKEN: "dashboard" } });
    for (const step of ["crawlseo_project", `crawlseo_site:${site}`]) {
      fixture.sqlite.prepare("INSERT INTO tenant_provisioning (customer_id, step, state, attempts, updated_at) VALUES (?, ?, 'done', 1, ?)")
        .run(business, step, question.events.E1.at);
    }
  }

  function mockAssessment(text = "Can you staff an extra workshop?") {
    provision();
    const scope = { business, project: "native", site: "native-site" };
    const review = priorities.parse({
      status: "reviewed", planRevision: 0, items: [{
        id: "workshop", revision: 3, planRevision: 0, status: "hold", cycle: "assessment:2026-12-31",
        cutoff: question.events.E1.at, objective: "Add weekend capacity", reasoning: "Staffing needs confirmation.",
        dependsOn: ["staff"], proposal: null,
      }],
      questions: [{
        question: text, revision: 1, fact: "staff", baseRevision: 0, status: "open",
        requests: [{ opportunity: "workshop", opportunityRevision: 3, reason: "The workshop requires another person." }],
      }],
    });
    const path = `/api/internal/platform/projects/platform%3A${business}/strategy`;
    const query = `?siteId=platform%3A${business}%3A${site}`;
    const fetchStub = vi.fn<typeof fetch>(async (url) => {
      if (url === `https://peer.invalid${path}/scope${query}`) return Response.json(scope);
      if (url === `https://peer.invalid${path}${query}`) return Response.json({ ...review, scope });
      throw Error("Fixture route not found");
    });
    vi.stubGlobal("fetch", fetchStub);
    return { review, text, fetchStub };
  }

  const conversation = async (siteId = site) => renderToStaticMarkup(await MarketingConversationPage(pageProps(siteId)));
  const proactive = (html: string) => html.match(/<section[^>]*aria-label="Marketing questions"[^>]*>.*?<\/section>/s)?.[0] ?? "";
  const responseQuery = (sql: string) => sql.includes("follow_up") && sql.includes("topic IS NOT NULL");

  function insertDiscussion(review: ReturnType<typeof mockAssessment>["review"]) {
    const ref = questionRef(review, review.questions[0]!);
    fixture.sqlite.prepare(`INSERT INTO specialist_turns
      (id,customer_id,site_id,actor,role,designation,organization,topic,question,intent,days,body,created,state,attempt,expires)
      VALUES ('clarify',?,?,?,'marketing','grant-business',?,?,?,'discuss',28,'How much time would it take?',?,'queued','attempt',?)`)
      .run(business, site, owner, org, ref.id, ref.text, question.events.E1.at, Date.now() + 60_000);
  }

  it("offers an unsent assessment question before the ledger, without recording or sending anything", async () => {
    const { review, text } = mockAssessment();
    const changes = fixture.sqlite.prepare("SELECT total_changes() AS total");
    const before = changes.get();
    const html = await conversation();
    const section = proactive(html);
    expect(section).toContain(text);
    expect(section).toContain("The workshop requires another person.");
    expect(section).toContain("no question sent");
    for (const action of ["Answer", "Discuss", "Defer"]) expect(section).toContain(`>${action}</button>`);
    expect(html.indexOf(section)).toBeLessThan(html.indexOf("No messages yet."));
    expect(changes.get()).toEqual(before);
    expect(proactive(await conversation(sibling))).toBe("");
    review.items[0]!.revision++;
    expect(proactive(await conversation())).toBe("");
  });

  it("skips the assessment and earlier responses for a nonowner or when no ready site is selected", async () => {
    const { fetchStub, text } = mockAssessment();
    const prepare = vi.spyOn(fixture.database, "prepare");
    signIn("reader", org, "org:member");
    const reader = await conversation();
    expect(reader).not.toContain(text);
    expect(reader).toContain("Only the business’s designated marketing owner");

    signIn();
    fixture.sqlite.prepare("DELETE FROM sites WHERE customer_id = ?").run(business);
    const noSite = renderToStaticMarkup(await MarketingConversationPage({
      params: Promise.resolve({ customerId: business }), searchParams: Promise.resolve({}),
    }));
    expect(noSite).toContain("A ready website is needed");
    expect(proactive(noSite)).toBe("");
    expect(fetchStub).not.toHaveBeenCalled();
    expect(prepare.mock.calls.some(([sql]) => responseQuery(sql))).toBe(false);
  });

  it("withholds proactive questions when the assessment or response check is unavailable", async () => {
    const { review } = mockAssessment();
    review.status = "failed";
    const assessmentUnavailable = await conversation();
    expect(assessmentUnavailable).toContain("A current Marketing assessment is unavailable.");
    expect(proactive(assessmentUnavailable)).toBe("");

    review.status = "reviewed";
    const originalPrepare = fixture.database.prepare.bind(fixture.database);
    vi.spyOn(fixture.database, "prepare").mockImplementation(sql => {
      if (responseQuery(sql)) throw Error("Response read failed");
      return originalPrepare(sql);
    });
    const responsesUnavailable = await conversation();
    expect(responsesUnavailable).toContain("Earlier responses couldn’t be checked.");
    expect(responsesUnavailable).toContain("No messages yet.");
    expect(proactive(responsesUnavailable)).toBe("");
  });

  it("leaves a team question already sent for the same revision in the ledger", async () => {
    const { review } = mockAssessment(questionId);
    const { initial } = question;
    review.questions[0]!.fact = initial.fact.id;
    review.questions[0]!.revision = initial.question.revision;
    review.questions[0]!.baseRevision = initial.question.baseRevision;
    review.items[0]!.dependsOn = [initial.fact.id];
    recordedQuestion();
    const html = await conversation();
    expect(html).toContain(`id="question-${questionId}"`);
    expect(html).toContain("Record reply");
    expect(proactive(html)).toBe("");
    insertDiscussion(review);
    fixture.sqlite.prepare("UPDATE specialist_turns SET state='failed' WHERE id='clarify'").run();
    const messages = fixture.sqlite.prepare("SELECT id, author FROM marketing_messages ORDER BY id");
    const before = messages.all();
    const afterDiscussion = await conversation();
    expect(proactive(afterDiscussion)).toBe("");
    expect(afterDiscussion.split(`id="question-${questionId}"`)).toHaveLength(2);
    expect(afterDiscussion).toContain("Record reply");
    expect(messages.all()).toEqual(before);
  });

  it("shows a due reminder for an open team question only until its original record closes", async () => {
    const { review } = mockAssessment(questionId);
    const { initial } = question;
    review.questions[0]!.fact = initial.fact.id;
    review.questions[0]!.revision = initial.question.revision;
    review.questions[0]!.baseRevision = initial.question.baseRevision;
    review.items[0]!.dependsOn = [initial.fact.id];
    recordedQuestion();
    insertDiscussion(review);
    fixture.sqlite.prepare("UPDATE specialist_turns SET intent='defer', state='failed' WHERE id='clarify'").run();
    vi.spyOn(Date, "now").mockReturnValue(Date.parse(question.events.E1.at) + 86_400_000);
    const page = await conversation();
    expect(proactive(page)).toContain("ready to review again");
    expect(page.split('>Answer</button>')).toHaveLength(2);
    fixture.sqlite.prepare("UPDATE marketing_facts SET question_id=NULL, question_revision=NULL WHERE customer_id=?").run(business);
    const closed = await conversation();
    expect(closed).toContain("Question closed");
    expect(proactive(closed)).toBe("");
    await redirected(sendMarketingMessage(business, site, "stale-reply", reply, form({ body: statement })), "refused");
    expect(fixture.sqlite.prepare("SELECT id FROM marketing_messages WHERE id='stale-reply'").get()).toBeUndefined();
    for (const page of [
      renderToStaticMarkup(await Today({ params: Promise.resolve({ customerId: business, siteId: site }), searchParams: Promise.resolve({}) })),
      renderToStaticMarkup(await MarketingOverview(pageProps(site))),
      renderToStaticMarkup(await MarketingOverview(pageProps(site, business, { view: "opportunities", item: "workshop" }))),
    ]) expect(page).not.toMatch(/ready to review again|>Answer<\/button>|1 thing needs you|question that hasn’t reached/);
  });

  it.each(["answered", "failed"] as const)("offers the unsent original again when a pure discussion is %s, without writes", async (state) => {
    const { review, text } = mockAssessment();
    insertDiscussion(review);
    expect(proactive(await conversation())).toBe("");
    fixture.sqlite.prepare("UPDATE specialist_turns SET state='working' WHERE id='clarify'").run();
    expect(proactive(await conversation())).toBe("");
    fixture.sqlite.prepare("UPDATE specialist_turns SET state=?, answer=?, finished=? WHERE id='clarify'")
      .run(state, state === "answered" ? "It would take two hours." : null, question.events.E1.at);
    const changes = fixture.sqlite.prepare("SELECT total_changes() AS total");
    const before = changes.get();
    const html = await conversation();
    const section = proactive(html);
    expect(section).toContain(text);
    expect(section).toContain("Original question unanswered");
    expect(section).toContain("Next: you");
    expect(section).not.toContain("Marketing Director’s follow-up:");
    for (const action of ["Answer", "Discuss", "Defer"]) expect(section).toContain(`>${action}</button>`);
    expect(html).toContain("How much time would it take?");
    expect(html.indexOf(section)).toBeLessThan(html.indexOf('aria-label="Conversation messages"'));
    expect(changes.get()).toEqual(before);
  });

  it("keeps a recent deferral and an answered question out of the proactive section unless the latest reply asks a follow-up", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse(question.events.E1.at));
    const { review, text } = mockAssessment();
    const ref = questionRef(review, review.questions[0]!);
    const insert = fixture.sqlite.prepare(`INSERT INTO specialist_turns
      (id,customer_id,site_id,actor,role,designation,organization,topic,question,intent,days,body,created,state,attempt,expires)
      VALUES (?,?,?,?,'marketing','grant-business',?,?,?,?,28,?,?,'queued','attempt',0)`);
    const finish = fixture.sqlite.prepare(`UPDATE specialist_turns SET state='answered', answer=?, follow_up=?, finished=? WHERE id=?`);
    function respond(id: string, intent: "defer" | "answer" | "discuss", body: string, followUp: string | null = null) {
      insert.run(id, business, site, owner, org, ref.id, text, intent, body, question.events.E1.at);
      finish.run("Director reviewed the message.", followUp, question.events.E1.at, id);
    }

    respond("defer", "defer", "I need to check with the team.");
    const deferred = await conversation();
    expect(deferred).toContain("Owner needs to check");
    expect(proactive(deferred)).toBe("");

    const followUp = "Which day would work for the team?";
    respond("answer", "answer", "We can add one workshop.", followUp);
    const followedUp = await conversation();
    const section = proactive(followedUp);
    expect(section).toContain("Marketing Director’s follow-up:");
    expect(section).toContain(followUp);
    expect(section).toContain(">Answer</button>");
    expect(followedUp.indexOf(section)).toBeLessThan(followedUp.indexOf('aria-label="Conversation messages"'));

    insert.run("expired", business, site, owner, org, ref.id, text, "discuss", "What about Friday?", question.events.E1.at);
    const stillOpen = proactive(await conversation());
    expect(stillOpen).toContain(followUp);
    expect(stillOpen).toContain("No reply was received.");
    expect(stillOpen).toContain(">Answer</button>");
    fixture.sqlite.prepare("UPDATE specialist_turns SET state='failed' WHERE id='expired'").run();
    respond("discuss", "discuss", "The weekend works.");
    fixture.sqlite.prepare("UPDATE specialist_turns SET previous_turn_id='expired', addressed_follow_up=? WHERE id='discuss'").run(followUp);
    const settled = await conversation();
    expect(proactive(settled)).toBe("");
    expect(settled).toContain(`Reply to follow-up: ${followUp}`);
    expect(settled).toContain(followUp); // The previous reply is still in the chronological ledger.
  });

  it("returns the same deferred question on Today, Marketing and the conversation after 24 hours without writing", async () => {
    const { review, text } = mockAssessment();
    const ref = questionRef(review, review.questions[0]!);
    const at = "2026-12-31T12:30:00.000Z";
    const due = Date.parse(at) + 86_400_000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(due - 1);
    fixture.sqlite.prepare(`INSERT INTO specialist_turns
      (id,customer_id,site_id,actor,role,designation,organization,topic,question,intent,days,body,created,state,attempt,expires)
      VALUES ('later',?,?,?,'marketing','grant-business',?,?,?,'defer',28,'I need to check.',?,'failed','attempt',0)`)
      .run(business, site, owner, org, ref.id, text, at);
    const changes = fixture.sqlite.prepare("SELECT total_changes() AS total");
    const before = changes.get();
    const pages = async () => [
      renderToStaticMarkup(await Today({ params: Promise.resolve({ customerId: business, siteId: site }), searchParams: Promise.resolve({}) })),
      renderToStaticMarkup(await MarketingOverview(pageProps(site))),
      proactive(await conversation()),
    ];
    const early = await pages();
    expect(early[2]).toBe("");
    for (const page of early.slice(0, 2)) {
      expect(page).toContain("2027-01-01 12:30:00 UTC");
      expect(page).toContain("Return to question");
      expect(page).not.toMatch(/>Answer<\/button>|1 thing needs you/);
    }
    clock.mockReturnValue(due);
    const ready = await pages();
    expect(ready[0]).toContain("1 thing needs you");
    for (const page of ready) {
      expect(page).toContain(text);
      expect(page).toContain("ready to review again");
      for (const action of ["Answer", "Discuss", "Defer"]) expect(page.split(`>${action}</button>`)).toHaveLength(2);
    }
    signIn("reader", org, "org:member");
    for (const page of await pages()) expect(page).not.toMatch(/ready to review again|>Answer<\/button>|1 thing needs you/);
    expect(changes.get()).toEqual(before);
  });

  it("reads the same assessment question, discussion and recorded answer on Marketing and Today", async () => {
    const { review, text } = mockAssessment();
    const today = async (siteId = site) => renderToStaticMarkup(await Today({
      params: Promise.resolve({ customerId: business, siteId }), searchParams: Promise.resolve({}),
    }));
    const marketing = async () => renderToStaticMarkup(await MarketingOverview(pageProps(site)));
    try {
      expect(await today()).toContain("1 thing needs you");
      for (const page of await Promise.all([marketing(), today()])) {
        expect(page).toContain(text);
        expect(page).toContain("The workshop requires another person.");
        expect(page).toContain(">Answer</button>");
      }

      insertDiscussion(review);
      for (const page of await Promise.all([marketing(), today()])) {
        expect(page).toContain("In discussion");
        expect(page).toContain("Next: Marketing Director");
        expect(page).not.toMatch(/>Answer<\/button>|1 thing needs you/);
      }
      fixture.sqlite.prepare("UPDATE specialist_turns SET state='answered', answer='It takes two hours.', finished=? WHERE id='clarify'")
        .run(question.events.E1.at);
      expect(await today()).toContain("1 thing needs you");
      for (const page of await Promise.all([marketing(), today()])) {
        expect(page).toContain("Original question unanswered");
        expect(page).toContain("Next: you");
        expect(page).toContain(">Answer</button>");
      }

      const ref = questionRef(review, review.questions[0]!);
      fixture.sqlite.prepare(`INSERT INTO specialist_turns
        (id,customer_id,site_id,actor,role,designation,organization,topic,question,intent,days,body,created,state,attempt,expires)
        VALUES ('turn-1',?,?,?,'marketing','grant-business',?,?,?,'answer',28,'Yes, we have another person.',?,'queued','attempt-1',0)`)
        .run(business, site, owner, org, ref.id, ref.text, question.events.E1.at);
      for (const page of await Promise.all([marketing(), today()])) {
        expect(page).toContain("Answer recorded");
        expect(page).toContain("Review conversation");
        expect(page).not.toMatch(/>Answer<\/button>|1 thing needs you/);
      }
      expect(await today(sibling)).not.toMatch(/Can you staff|Answer recorded/);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("shows the exact site review and only links a delivered, current question", async () => {
    provision();
    const scope = { business, project: "native", site: "native-site" };
    const { initial } = question;
    const proposal = { title: "Un atelier le samedi", case: "Trois demandes", change: "Le studio ouvrirait samedi.",
      observation: "Trois appels vendredi", ownerRole: "Confirmer vos disponibilités",
      measure: "Réservations", uncertainty: "Disponibilité", sources: ["pages:1"] };
    const item = { id: "idea", revision: 1, status: "conditional", planRevision: 0, objective: "Plus de visites",
      cutoff: question.events.E1.at, cycle: "review", reasoning: "Capacity", dependsOn: [initial.fact.id], proposal };
    const period = { start: "2026-10-01T00:00:00Z", end: "2026-10-08T00:00:00Z", value: 0 };
    const strategy = { objective: "Plus de visites", audience: "Les habitants qui cherchent un atelier",
      offer: "Un accompagnement personnalisé", channels: ["Recherche locale"], rationale: "Les demandes progressent.",
      measure: "Réservations", window: "Quatre semaines", continuity: "Garder le même accueil personnalisé.",
      cutoff: question.events.E1.at };
    const investigation = { role: "website", findings: [{ observation: "Les visiteurs ne trouvent pas les horaires.",
      implication: "Ils risquent de reporter leur réservation.", uncertainty: "Les données ne montrent pas encore pourquoi.",
      sources: ["pages:1"] }] };
    const view = { scope: { ...scope }, status: "reviewed", planRevision: 0, strategy, investigations: [investigation], items: [item],
      outcomes: [{ baseline: { data: { metric: "bookings", unit: "appointments", before: period, comparisonLimits: "Holiday week" } },
        delivery: { data: { verifiedAt: "2026-10-09T00:00:00Z" } }, causalAttribution: "unestablished",
        observation: { data: { after: { start: "2026-10-10T00:00:00Z", end: "2026-10-17T00:00:00Z", value: null, missingReason: "Diary unavailable" } } } }],
      questions: [{
      question: questionId, revision: initial.question.revision, fact: initial.fact.id, baseRevision: initial.fact.revision,
      status: "open", requests: [{ opportunity: item.id, opportunityRevision: 1 }],
    }] };
    const path = `/api/internal/platform/projects/platform%3A${business}/strategy`;
    const query = `?siteId=platform%3A${business}%3A${site}`;
    const fetchStub = vi.fn<typeof fetch>(async (url, init) => {
      if (init?.cache !== "no-store" || new Headers(init.headers).get("authorization") !== "Bearer dashboard") throw Error();
      if (url === `https://peer.invalid${path}/scope${query}`) return Response.json(scope);
      if (url === `https://peer.invalid${path}${query}`) return Response.json(view);
      throw Error();
    });
    vi.stubGlobal("fetch", fetchStub);
    try {
      const render = async (query: Record<string, string> = {}) => renderToStaticMarkup(await MarketingOverview(pageProps(site, business, query)));
      const idea = { view: "opportunities", item: item.id };
      const html = await render();
      // The review's scope and strategy; research is attempted and reported unavailable here.
      expect(fetchStub.mock.calls.filter(([url]) => String(url).startsWith(`https://peer.invalid${path}`))).toHaveLength(3);
      for (const field of [item.objective, proposal.title, proposal.observation]) expect(html).toContain(field);
      expect(html).toContain("view=results");
      const trace = await render(idea);
      for (const field of [proposal.ownerRole, proposal.case, proposal.change, proposal.measure, proposal.uncertainty]) expect(trace).toContain(field);
      const plan = await render({ view: "strategy" });
      for (const field of [strategy.audience, strategy.continuity]) expect(plan).toContain(field);
      const report = await render({ view: "investigations", role: "website" });
      for (const field of [investigation.findings[0]!.observation, investigation.findings[0]!.uncertainty]) expect(report).toContain(field);
      const results = await render({ view: "results" });
      expect(results).toContain("<dd>0</dd>");
      expect(results).toContain("Diary unavailable");
      expect(results).toContain("Holiday week");
      expect(html + trace).not.toContain("#question-");
      expect(trace).toContain("Leave a note on this idea");
      expect(trace).toContain("It does not request a reply or approve work.");
      expect(trace).toContain("No reply is due for this idea");
      recordedQuestion();
      const delivered = await render(idea);
      expect(delivered).toContain(`#question-${questionId}`);
      expect(delivered).not.toContain("No reply is due for this idea");
      view.questions[0]!.revision++;
      expect((await render(idea)).split("<article").at(-1)).not.toContain("#question-");
      view.status = "failed";
      expect(await render()).not.toContain(proposal.title);
      view.status = "reviewed";
      view.scope.site = "sibling";
      expect(await render()).not.toContain(proposal.title);
      expect(renderToStaticMarkup(await MarketingOverview(pageProps(sibling)))).not.toContain(proposal.title);
    } finally {
      vi.unstubAllGlobals();
    }
  // Renders each Marketing view (briefing, strategy, report, idea, results) several times.
  }, 30_000);

  it("uses Clerk organization decisions and never infers website scope from navigation", async () => {
    await redirected(sendMarketingMessage(business, sibling, "labelled", null,
      form({ siteId: site, body: "Only for our first website" })), "saved");
    await redirected(sendMarketingMessage(business, sibling, "foreign-site", null,
      form({ siteId: question.control.site, body: "Forbidden" })), "refused");
    await redirected(sendMarketingMessage(other, null, "foreign-org", null, form({ siteId: "", body: "Forbidden" })), "refused");
    await expect(MarketingConversationPage(pageProps(question.control.site, other))).rejects.toThrow("NEXT_REDIRECT");
    signIn("reader", org, "org:member");
    const ownThread = renderToStaticMarkup(await MarketingConversationPage(pageProps(site)));
    expect(ownThread).toContain(`Website: Studio ${site}`);
    expect(ownThread).toContain("Only for our first website");
    expect(renderToStaticMarkup(await MarketingConversationPage(pageProps(sibling)))).not.toContain("Only for our first website");
    await redirected(sendMarketingMessage(business, null, "reader-message", null, form({ siteId: "", body: "Forbidden" })), "refused");
    await redirected(saveMarketingKnowledge(business, null, "labelled", form({ kind: "goal" })), "refused");
    signIn(question.control.owner, `org_${other}`);
    const otherThread = renderToStaticMarkup(await MarketingConversationPage(pageProps(question.control.site, other)));
    expect(otherThread).not.toContain("Only for our first website");
    signIn();
    await redirected(saveMarketingKnowledge(business, sibling, "labelled", form({ kind: "goal" })), "accepted");
    expect(events().map(marketingFactProjection)).toMatchObject([{ site, kind: "goal", factRevision: 1 }]);
  });

  it("projects the accepted revision with one valid 409 rebase, then records explicit withdrawal", async () => {
    await redirected(sendMarketingMessage(business, null, "capacity", null, form({ siteId: "", body: statement })), "saved");
    await redirected(saveMarketingKnowledge(business, null, "capacity", form({ kind: "fact" })), "accepted");
    expect(fixture.sqlite.prepare("SELECT COUNT(*) AS total FROM marketing_plans").get()).toEqual({ total: 0 });
    const peer = vi.fn<Parameters<typeof projectMarketingFact>[4]>(async (input) => ({
      ...input, documentRevision: input.expectedRevision + 1,
    })).mockRejectedValueOnce(new CrawlSeoRefusal(409, "recorded-peer", "moved", "REVISION_CONFLICT", 8));
    const retryId = "confirm-capacity";
    await expect(projectMarketingFact(fixture.database, business, retryId, 7, peer)).resolves.toBe(true);
    await expect(projectMarketingFact(fixture.database, business, retryId, 7, peer)).resolves.toBe(true);
    expect(peer.mock.calls.map(([input]) => input.expectedRevision)).toEqual([7, 8]);
    expect(peer.mock.calls[1]?.[0]).toEqual({ ...peer.mock.calls[0]?.[0], expectedRevision: 8 });
    const withdrawal = { retryId: "withdraw-capacity", siteId: null, factId: "message-capacity", baseRevision: 1, kind: "fact" as const };
    await redirected(removeMarketingKnowledge(business, null, withdrawal), "withdrawn");
    await redirected(removeMarketingKnowledge(business, null, withdrawal), "withdrawn");
    const invalid = vi.fn<Parameters<typeof projectMarketingFact>[4]>().mockRejectedValue(
      new CrawlSeoRefusal(409, "recorded-peer", "bad revision", "REVISION_CONFLICT", 2.5),
    );
    await expect(projectMarketingFact(fixture.database, business, withdrawal.retryId, 9, invalid)).rejects.toThrow("bad revision");
    expect(invalid).toHaveBeenCalledTimes(1);
    await expect(projectMarketingFact(fixture.database, business, withdrawal.retryId, 9, peer)).resolves.toBe(true);
    expect(peer.mock.calls[2]?.[0]).toMatchObject({ withdrawn: true, value: null, expectedRevision: 9, factRevision: 2 });
    expect(events().map((event) => event.projected_revision)).toEqual([9, 10]);
    expect(renderToStaticMarkup(await MarketingConversationPage(pageProps(site)))).not.toContain("Confirm and save");
  });
});
