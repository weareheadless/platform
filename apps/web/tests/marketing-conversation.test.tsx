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
import { removeMarketingKnowledge, saveMarketingKnowledge, sendMarketingMessage } from "@/app/c/[customerId]/marketing/conversation/actions";
import Today from "@/app/c/[customerId]/site/[siteId]/page";
import { CrawlSeoRefusal } from "@/lib/crawlseo";
import { marketingFactProjection, projectMarketingFact, type MarketingFactEvent } from "@/lib/marketing-facts";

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
  mocks.clerkClient.mockReset().mockRejectedValue(new Error("External Clerk calls are not expected"));
  signIn();
  for (const id of [business, other]) {
    seedCustomer(fixture.sqlite, id);
    seedBinding(fixture.sqlite, id, "clerk_org", `org_${id}`);
  }
  const insert = fixture.sqlite.prepare(`INSERT INTO sites (id, customer_id, name, url, status)
    VALUES (?, ?, ?, ?, 'ready')`);
  for (const id of [site, sibling]) insert.run(id, business, `Studio ${id}`, `https://${id}.invalid`);
  insert.run(question.control.site, other, "Different business", "https://other.invalid");
});

afterEach(() => fixture.sqlite.close());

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

function pageProps(siteId: string, customerId = business) {
  return { params: Promise.resolve({ customerId }), searchParams: Promise.resolve({ siteId }) };
}

async function redirected(action: Promise<unknown>, result: string) {
  await expect(action).rejects.toMatchObject({ digest: expect.stringContaining(`result=${result};`) });
}

function events() {
  return fixture.sqlite.prepare("SELECT * FROM marketing_fact_events ORDER BY context_revision").all() as MarketingFactEvent[];
}

describe("signed-in business marketing conversation", () => {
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
    expect(updated).toContain("No questions are waiting for you.");
    expect(updated).not.toContain(`#question-${questionId}`);
    expect(mocks.clerkClient).not.toHaveBeenCalled();
  });

  it("uses Clerk organization decisions and never infers website scope from navigation", async () => {
    await redirected(sendMarketingMessage(business, sibling, "labelled", null,
      form({ siteId: site, body: "Only for our first website" })), "saved");
    await redirected(sendMarketingMessage(business, sibling, "foreign-site", null,
      form({ siteId: question.control.site, body: "Forbidden" })), "refused");
    await redirected(sendMarketingMessage(other, null, "foreign-org", null, form({ siteId: "", body: "Forbidden" })), "refused");
    await expect(MarketingConversationPage(pageProps(question.control.site, other))).rejects.toThrow("NEXT_REDIRECT");
    signIn("reader", org, "org:member");
    expect(renderToStaticMarkup(await MarketingConversationPage(pageProps(sibling)))).toContain(`Website: Studio ${site}`);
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
