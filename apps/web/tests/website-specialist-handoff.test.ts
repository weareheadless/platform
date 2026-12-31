import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { askAssistantAction } from "@/app/c/[customerId]/assistant-actions";
import type { WebsiteSource } from "@/lib/ask-handoff";
import type { D1PreparedStatement } from "@/lib/d1";
import { readMarketingConversation } from "@/lib/marketing-conversation";
import { seedBinding, seedCustomer, testDatabase } from "./fixtures/fake-d1";

const mocks = vi.hoisted(() => ({
  context: vi.fn(), auth: vi.fn(), membership: vi.fn(), send: vi.fn(),
}));
vi.mock("@opennextjs/cloudflare", () => ({ getCloudflareContext: mocks.context }));
vi.mock("@clerk/nextjs/server", () => ({
  auth: mocks.auth,
  clerkClient: async () => ({ organizations: { getOrganizationMembershipList: mocks.membership } }),
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined, has: () => false }),
  headers: async () => new Headers(),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const business = "fixture-business";
const otherBusiness = "fixture-other-business";
const site = "fixture-site";
const sibling = "fixture-sibling";
const foreign = "fixture-foreign";
const organization = "org_fixture";
const owner = "user_owner";
const member = "user_member";
const grant = "fixture-grant";
const replacementGrant = "fixture-new-grant";
const recordedAt = "2026-12-01T00:00:00Z";
const recommendation = "Draft a full new services page.";
const edited = "Draft only the intro.\nKeep the current services list.";
let fixture: ReturnType<typeof testDatabase>;

function addGrant(id: string) {
  fixture.sqlite.prepare(`INSERT INTO marketing_owner_designations
    (id,customer_id,organization_id,user_id,designated_by,designated_at) VALUES (?,?,?,?,?,?)`)
    .run(id, business, organization, owner, owner, recordedAt);
}

function revokeGrant() {
  expect(fixture.sqlite.prepare(`UPDATE marketing_owner_designations
    SET revoked_by=?, revoked_at=? WHERE id=? AND revoked_at IS NULL`)
    .run(owner, recordedAt, grant).changes).toBe(1);
}

function addSource({
  role = "marketing", siteId = site, actor = owner, customerId = business, answered = true,
}: { role?: "marketing" | "analytics"; siteId?: string; actor?: string; customerId?: string; answered?: boolean } = {}) {
  const id = crypto.randomUUID();
  fixture.sqlite.prepare(`INSERT INTO specialist_turns
    (id,customer_id,site_id,actor,role,designation,organization,intent,days,body,created,state,attempt,expires)
    VALUES (?,?,?,?,?,?,?,'discuss',28,?,?,'working',?,?)`)
    .run(id, customerId, siteId, actor, role, role === "marketing" ? grant : null,
      role === "marketing" ? organization : null, "What should we update?", recordedAt, crypto.randomUUID(), Date.now() + 60_000);
  if (answered) fixture.sqlite.prepare(`UPDATE specialist_turns SET state='answered',answer=?,finished=? WHERE id=?`)
    .run(recommendation, recordedAt, id);
  return id;
}

const transferFrom = (source = addSource()): WebsiteSource => ({
  source, designation: grant, requestId: crypto.randomUUID(),
});
const submit = (transfer: WebsiteSource, text = edited, siteId = site) => askAssistantAction(business, siteId, text, transfer);
const chatRows = () => fixture.sqlite.prepare(
  "SELECT id,site_id,role,body,author,specialist_source FROM chat_messages ORDER BY rowid",
).all();
const userRow = ({ requestId, source }: WebsiteSource) => ({
  id: requestId, site_id: site, role: "user", body: edited, author: owner, specialist_source: source,
});

function expectNoHandoff() {
  expect(chatRows()).toEqual([]);
  expect(mocks.send).not.toHaveBeenCalled();
}

beforeEach(() => {
  fixture = testDatabase();
  for (const id of [business, otherBusiness]) seedCustomer(fixture.sqlite, id);
  seedBinding(fixture.sqlite, business, "clerk_org", organization);
  const addSite = fixture.sqlite.prepare("INSERT INTO sites(id,customer_id,name,url,status) VALUES(?,?,?,?,'ready')");
  for (const [id, customer] of [[site, business], [sibling, business], [foreign, otherBusiness]]) {
    addSite.run(id, customer, id, `https://${id}.invalid`);
  }
  addGrant(grant);
  // Never execute a queue delivery or reach a real Clerk, D1 or Worker binding.
  mocks.send.mockReset().mockResolvedValue(undefined);
  mocks.context.mockReset().mockResolvedValue({ env: { DB: fixture.database, SITE_JOBS: { send: mocks.send } } });
  mocks.auth.mockReset().mockResolvedValue({ userId: owner, orgId: organization });
  mocks.membership.mockReset().mockImplementation(async ({ userId }: { userId: string[] }) => ({
    data: userId.map(id => ({ role: "org:member", publicUserData: { userId: id, identifier: id } })),
  }));
});

afterEach(() => {
  vi.restoreAllMocks();
  fixture.sqlite.close();
});

describe("reviewed Marketing handoff to Website", () => {
  it("stores the owner's edited words with provenance before dispatch, once across exact retries", async () => {
    const transfer = transferFrom();
    mocks.send.mockImplementationOnce(async () => expect(chatRows()).toEqual([userRow(transfer)]));

    const first = await submit(transfer, ` \n${edited}  `);
    expect(first).toMatchObject({ kind: "conversation", siteId: site, working: true,
      messages: [expect.objectContaining({ id: transfer.requestId, role: "user", body: edited })] });
    expect(await submit(transfer)).toEqual(first);
    expect(chatRows()).toEqual([userRow(transfer)]);
    expect(mocks.send.mock.calls).toEqual([[{
      kind: "chat-turn", siteId: site, author: owner, messageId: transfer.requestId,
    }]]);
  });

  it("does not overwrite or dispatch again when the same request id is reused with a changed body or source", async () => {
    const transfer = transferFrom();
    await submit(transfer);
    await expect(submit(transfer, "A different edit")).rejects.toThrow("Marketing handoff unavailable");
    await expect(submit({ ...transfer, source: addSource() })).rejects.toThrow("Marketing handoff unavailable");
    expect(chatRows()).toEqual([userRow(transfer)]);
    expect(mocks.send).toHaveBeenCalledTimes(1);
  });

  it("projects only the linked source in the selected site's real Marketing conversation", async () => {
    const transfer = transferFrom();
    const unrelated = addSource();
    const otherSite = addSource({ siteId: sibling });
    const projection = async (siteId: string) => {
      const { messages } = await readMarketingConversation(fixture.database, business, siteId);
      return messages.map(({ id, website_request }) => [id, website_request]);
    };
    const before = [[transfer.source, 0], [`director-${transfer.source}`, 0], [unrelated, 0], [`director-${unrelated}`, 0]];
    expect(await projection(site)).toEqual(before);

    await submit(transfer);

    expect(await projection(site)).toEqual([[transfer.source, 1], ...before.slice(1)]);
    expect(await projection(sibling)).toEqual([[otherSite, 0], [`director-${otherSite}`, 0]]);
  });

  it("rejects an otherwise eligible source when the selected site is wrong or foreign", async () => {
    const transfer = transferFrom();
    await expect(submit(transfer, edited, sibling)).rejects.toThrow("Marketing handoff unavailable");
    expect(await submit(transfer, edited, foreign)).toMatchObject({ kind: "choose", reason: "unknown" });
    expectNoHandoff();
  });

  it.each([
    ["another role", { role: "analytics" }],
    ["another actor", { actor: member }],
    ["an unfinished turn", { answered: false }],
  ] as const)("rejects a source from %s", async (_label, input) => {
    await expect(submit(transferFrom(addSource(input)))).rejects.toThrow("Marketing handoff unavailable");
    expectNoHandoff();
  });

  it("refuses an org member without the designated owner grant", async () => {
    mocks.auth.mockResolvedValue({ userId: member, orgId: organization });
    await expect(submit(transferFrom())).rejects.toThrow("Marketing permission changed");
    expectNoHandoff();
  });

  it("refuses a stale reviewed grant after the same owner is re-designated", async () => {
    const transfer = transferFrom();
    revokeGrant();
    addGrant(replacementGrant);
    await expect(submit(transfer)).rejects.toThrow("Marketing permission changed");
    await expect(submit({ ...transfer, designation: replacementGrant })).rejects.toThrow("Marketing handoff unavailable");
    expectNoHandoff();
  });

  it("does not acknowledge a request as an exact replay under a different grant", async () => {
    const transfer = transferFrom();
    await submit(transfer);
    revokeGrant();
    addGrant(replacementGrant);

    await expect(submit({ ...transfer, designation: replacementGrant })).rejects.toThrow("Marketing handoff unavailable");
    expect(chatRows()).toEqual([userRow(transfer)]);
    expect(mocks.send).toHaveBeenCalledTimes(1);
  });

  it.each(["revoked", "replaced"])("refuses a grant %s immediately before the source insert", async (change) => {
    const transfer = transferFrom();
    const prepare = fixture.database.prepare.bind(fixture.database);
    const race = vi.fn(() => {
      revokeGrant();
      if (change === "replaced") addGrant(replacementGrant);
    });
    vi.spyOn(fixture.database, "prepare").mockImplementation(sql => {
      const statement = prepare(sql);
      if (!/INSERT INTO chat_messages/i.test(sql)) return statement;
      const wrap = (stmt: D1PreparedStatement): D1PreparedStatement => ({
        bind: (...values) => wrap(stmt.bind(...values)),
        first: <T>() => stmt.first<T>(),
        all: <T>() => stmt.all<T>(),
        run: async () => { race(); return stmt.run(); },
      });
      return wrap(statement);
    });

    await expect(submit(transfer)).rejects.toThrow("Marketing handoff unavailable");
    expect(mocks.membership).toHaveBeenCalledTimes(1);
    expect(race).toHaveBeenCalledTimes(1);
    expectNoHandoff();
  });

  it("rejects oversized edits without truncating, recording or dispatching", async () => {
    await expect(submit(transferFrom(), "x".repeat(4001))).rejects.toThrow(/shorten.*4000/i);
    expectNoHandoff();
  });

  it("preserves the user's request and shows an explicit failure when the queue refuses it", async () => {
    const transfer = transferFrom();
    const error = new Error("fixture queue refused");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.send.mockRejectedValueOnce(error);

    const refused = await submit(transfer);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("could not queue"), error);
    expect(refused).toMatchObject({ kind: "conversation", siteId: site, working: false, messages: [
      expect.objectContaining({ id: transfer.requestId, role: "user", body: edited }),
      expect.objectContaining({ role: "assistant", body: expect.stringMatching(/couldn't start.*Nothing was changed/) }),
    ] });
    expect(await submit(transfer)).toEqual(refused);
    expect(chatRows()).toEqual([userRow(transfer), expect.objectContaining({ role: "assistant", specialist_source: null })]);
    expect(mocks.send).toHaveBeenCalledTimes(1);
  });

  it("does not project a refused queue submission as a sent Website request", async () => {
    const transfer = transferFrom();
    vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.send.mockRejectedValueOnce(new Error("fixture queue refused"));
    await submit(transfer);

    const { messages } = await readMarketingConversation(fixture.database, business, site);
    expect(messages.find(({ id }) => id === transfer.source)).toMatchObject({ website_request: 0, website_unconfirmed: 1 });
  });
});
