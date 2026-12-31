import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { seedBinding, seedCustomer, testDatabase } from "./fixtures/fake-d1";

/**
 * Ask's responder choice and its two handoffs:
 * - an unsent question moves to the Marketing conversation only after a review and a separate press,
 *   for the website the review showed, by the designated marketing owner;
 * - a Marketing finding opens Ask with an editable draft pinned to its website, sent by nobody.
 * Permissions run through the real Clerk and D1 checks; only Clerk's API is mocked.
 */

const mocks = vi.hoisted(() => ({ context: vi.fn(), clerkAuth: vi.fn(), clerkClient: vi.fn(), queue: { send: vi.fn() } }));
vi.mock("@clerk/nextjs/server", () => ({ auth: mocks.clerkAuth, clerkClient: mocks.clerkClient }));
vi.mock("@opennextjs/cloudflare", () => ({ getCloudflareContext: mocks.context }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined, has: () => false }),
  headers: async () => new Headers(),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { recordMarketingHandoffAction as record, reviewMarketingHandoffAction } from "@/app/c/[customerId]/ask-handoff-actions";

const recordMarketingHandoffAction = (business: string, site: string | null, confirmed: string, retry: string, text: string) =>
  record(business, site, confirmed, retry, text, "grant-a");
import { AskWebsiteChange } from "@/components/ask-website-change";
import { HANDOFF_REFUSALS } from "@/components/ask-marketing-handoff";
import { draftFits, handoffText, HANDOFF_MAX, readOpenDetail, RESPONDERS, websiteChangeDraft } from "@/lib/ask-handoff";

const BUSINESS = "biz-a";
const OTHER = "biz-b";
const OWNER = "user-owner";
const MEMBER = "user-member";
const ORG = `org_${BUSINESS}`;
let fixture: ReturnType<typeof testDatabase>;

function signIn(userId: string, orgId = ORG) {
  mocks.clerkAuth.mockResolvedValue({ userId, orgId, orgRole: userId === MEMBER ? "org:member" : "org:admin" });
}

const recorded = () => fixture.sqlite.prepare("SELECT id, author, actor_id, site_id, body FROM marketing_messages ORDER BY sequence").all();
const chat = () => fixture.sqlite.prepare("SELECT * FROM chat_messages").all();

beforeEach(() => {
  fixture = testDatabase();
  mocks.queue.send.mockReset();
  mocks.context.mockResolvedValue({ env: { DB: fixture.database, SITE_JOBS: mocks.queue }, ctx: { waitUntil: () => undefined } });
  const memberships: Record<string, string[]> = { [ORG]: [OWNER, MEMBER], [`org_${OTHER}`]: ["user-other"] };
  mocks.clerkClient.mockReset().mockResolvedValue({ organizations: {
    getOrganizationMembershipList: async ({ organizationId, userId }: { organizationId: string; userId?: string[] }) => ({
      data: (memberships[organizationId] ?? []).filter((id) => !userId || userId.includes(id)).map((id) => ({
        role: id === MEMBER ? "org:member" : "org:admin",
        publicUserData: { userId: id, firstName: null, lastName: null, identifier: id },
      })),
      totalCount: (memberships[organizationId] ?? []).length,
    }),
  } });
  signIn(OWNER);
  for (const id of [BUSINESS, OTHER]) {
    seedCustomer(fixture.sqlite, id);
    seedBinding(fixture.sqlite, id, "clerk_org", `org_${id}`);
  }
  fixture.sqlite.prepare(`INSERT INTO marketing_owner_designations
    (id, customer_id, organization_id, user_id, designated_by, designated_at) VALUES ('grant-a', ?, ?, ?, ?, '2026-12-01T00:00:00Z')`)
    .run(BUSINESS, ORG, OWNER, OWNER);
  const site = fixture.sqlite.prepare("INSERT INTO sites (id, customer_id, name, url, status, created_at) VALUES (?, ?, ?, 'https://x.invalid', ?, ?)");
  site.run("site-a", BUSINESS, "Studio A", "ready", "2026-01-01T00:00:00Z");
  site.run("site-b", BUSINESS, "Studio B", "ready", "2026-02-01T00:00:00Z");
  site.run("site-c", BUSINESS, "Studio C", "creating", "2026-03-01T00:00:00Z");
  site.run("site-x", OTHER, "Other business", "ready", "2026-03-01T00:00:00Z");
});

afterEach(() => fixture.sqlite.close());

describe("review before transfer to Marketing", () => {
  it("reviewing records nothing and names the confirmed website and whether this person may record", async () => {
    expect(await reviewMarketingHandoffAction(BUSINESS, "site-b")).toEqual({ status: "ready", siteId: "site-b", siteName: "Studio B", canRecord: true, designationId: "grant-a" });
    signIn(MEMBER);
    expect(await reviewMarketingHandoffAction(BUSINESS, "site-b")).toMatchObject({ status: "ready", canRecord: false });
    expect(recorded()).toEqual([]);
  });

  it("records the exact words once, for the confirmed website, as the owner; never in the site thread or queue", async () => {
    const result = await recordMarketingHandoffAction(BUSINESS, "site-b", "site-b", "retry-1", "  Are we fully booked in March?  ");
    expect(result).toEqual({ status: "recorded", siteId: "site-b", siteName: "Studio B", href: "/c/biz-a/marketing/conversation?siteId=site-b" });
    // A lost reply pressed again is the same message, not a second one.
    expect(await recordMarketingHandoffAction(BUSINESS, "site-b", "site-b", "retry-1", "Are we fully booked in March?")).toMatchObject({ status: "recorded" });
    expect(recorded()).toEqual([{ id: "retry-1", author: "owner", actor_id: OWNER, site_id: "site-b", body: "Are we fully booked in March?" }]);
    expect(chat()).toEqual([]);
    expect(mocks.queue.send).not.toHaveBeenCalled();
    // Honest status: nothing answers it.
    expect(fixture.sqlite.prepare("SELECT COUNT(*) AS n FROM marketing_messages WHERE author = 'team'").get()).toEqual({ n: 0 });
  });

  it("requires a fresh review when the same person receives a replacement grant", async () => {
    expect(await reviewMarketingHandoffAction(BUSINESS, "site-b")).toMatchObject({ designationId: "grant-a" });
    fixture.sqlite.prepare("UPDATE marketing_owner_designations SET id = 'grant-b'").run();
    expect(await recordMarketingHandoffAction(BUSINESS, "site-b", "site-b", "old", "hello")).toEqual({ status: "not_owner" });
    expect(await record(BUSINESS, "site-b", "site-b", "new", "hello", "grant-b")).toMatchObject({ status: "recorded" });
  });

  it("a member without the designation, or an owner revoked after the review, records nothing", async () => {
    signIn(MEMBER);
    expect(await recordMarketingHandoffAction(BUSINESS, "site-a", "site-a", "r-m", "hello")).toEqual({ status: "not_owner" });
    signIn(OWNER);
    expect(await reviewMarketingHandoffAction(BUSINESS, "site-a")).toMatchObject({ canRecord: true });
    fixture.sqlite.prepare("UPDATE marketing_owner_designations SET revoked_at = '2026-12-02T00:00:00Z', revoked_by = 'user-owner'").run();
    expect(await recordMarketingHandoffAction(BUSINESS, "site-a", "site-a", "r-o", "hello")).toEqual({ status: "not_owner" });
    expect(recorded()).toEqual([]);
  });

  it("scope: a foreign, not-ready or missing selection, or a site other than the reviewed one, records nothing", async () => {
    expect(await recordMarketingHandoffAction(BUSINESS, "site-x", "site-x", "r1", "hi")).toEqual({ status: "no_site" });
    expect(await recordMarketingHandoffAction(BUSINESS, "site-c", "site-c", "r2", "hi")).toEqual({ status: "no_site" });
    // Two ready websites and no selection: the owner must choose; nothing picks one.
    expect(await recordMarketingHandoffAction(BUSINESS, null, "site-a", "r3", "hi")).toEqual({ status: "no_site" });
    expect(await reviewMarketingHandoffAction(BUSINESS, null)).toEqual({ status: "no_site" });
    // Reviewed for A, but the selection now says B.
    expect(await recordMarketingHandoffAction(BUSINESS, "site-b", "site-a", "r4", "hi")).toEqual({ status: "site_changed" });
    expect(recorded()).toEqual([]);
  });

  it("refuses empty or over-long words instead of cutting them", async () => {
    expect(await recordMarketingHandoffAction(BUSINESS, "site-a", "site-a", "r1", "   ")).toEqual({ status: "empty" });
    expect(await recordMarketingHandoffAction(BUSINESS, "site-a", "site-a", "r2", "x".repeat(HANDOFF_MAX + 1))).toEqual({ status: "too_long" });
    expect(handoffText("x".repeat(HANDOFF_MAX))).toMatchObject({ ok: true });
    expect(recorded()).toEqual([]);
  });

  it("another business's member cannot record or review this business", async () => {
    signIn("user-other", `org_${OTHER}`);
    await expect(reviewMarketingHandoffAction(BUSINESS, "site-a")).rejects.toThrow();
    await expect(recordMarketingHandoffAction(BUSINESS, "site-a", "site-a", "r1", "hi")).rejects.toThrow();
    expect(recorded()).toEqual([]);
  });
});

describe("responder copy is honest", () => {
  it("says Marketing has no automated reply and Leads sends nothing", () => {
    expect(RESPONDERS.marketing.line).toMatch(/Nothing replies automatically; team replies are not connected yet/);
    expect(RESPONDERS.visitors.line).toMatch(/nothing is sent from there/);
    expect(RESPONDERS.website.line).toMatch(/Nothing goes live until you publish or approve it/);
    for (const line of Object.values(HANDOFF_REFUSALS)) expect(line).toMatch(/Nothing (new )?was recorded/);
  });
});

describe("from a Marketing finding back to Ask", () => {
  it("keeps long findings intact for editing, including the review instruction", () => {
    const draft = websiteChangeDraft({ title: "Page", observation: "x".repeat(HANDOFF_MAX) });
    expect(readOpenDetail({ ask: draft }).ask).toBe(draft);
    expect(draft.length).toBeGreaterThan(HANDOFF_MAX);
    expect(draft.endsWith("Don’t publish anything.")).toBe(true);
  });
  it("writes a reviewable draft from the team's words that asks for a draft, not a publication", () => {
    const draft = websiteChangeDraft({ title: "Show March availability", observation: "Visitors ask about dates.", change: "Add a dates block." });
    expect(draft).toContain("“Show March availability”");
    expect(draft).toContain("The team observed: Visitors ask about dates.");
    expect(draft).toContain("What the team would do: Add a dates block.");
    expect(draft).toMatch(/as a draft for me to review\. Don’t publish anything\./);
  });

  it("pins the draft to its website: it never fills another website's composer", () => {
    expect(draftFits("site-a", "site-a")).toBe(true);
    expect(draftFits("site-a", "site-b")).toBe(false);
    expect(draftFits("site-a", null)).toBe(false);
    expect(draftFits(null, "site-b")).toBe(true);
    expect(readOpenDetail({ ask: "  ", siteId: 3 })).toEqual({ ask: null, siteId: null });
    expect(readOpenDetail({ ask: "Fix it", siteId: "site-a" })).toEqual({ ask: "Fix it", siteId: "site-a" });
  });

  it("is a button that only opens Ask: no link, no form, no text in a URL", () => {
    const html = renderToStaticMarkup(<AskWebsiteChange siteId="site-a" title="Secret plan" observation="Private detail" />);
    expect(html).toContain('type="button"');
    expect(html).not.toMatch(/<a |<form|href=|action=/);
    expect(html).not.toContain("Private detail");
    expect(html).toContain("Nothing is sent until you press Send.");
  });
});

describe("Ask's panel", () => {
  const dock = readFileSync(new URL("../src/components/assistant-dock.tsx", import.meta.url), "utf8");
  const handoff = readFileSync(new URL("../src/components/ask-marketing-handoff.tsx", import.meta.url), "utf8");

  it("offers one responder choice and switching never sends", () => {
    expect(dock).toContain('role="group" aria-label="Who should answer"');
    const choose = dock.slice(dock.indexOf("const choose = "), dock.indexOf("const backToWebsite"));
    expect(choose).not.toMatch(/Action\(|fetch\(|dispatchEvent|location/);
  });

  it("records for Marketing only from the review step, pinned to the reviewed website", () => {
    const record = handoff.slice(handoff.indexOf("const record = "), handoff.indexOf("if (stage.step === \"recorded\")"));
    expect(record).toContain('if (stage.step !== "review"');
    expect(record).toContain("recordMarketingHandoffAction(customerId, siteId, stage.review.siteId, stage.retryId, stage.body, stage.review.designationId)");
    expect(handoff.match(/recordMarketingHandoffAction\(/g)).toHaveLength(1);
  });

  it("keeps unsent words out of URLs", () => {
    for (const source of [dock, handoff]) {
      expect(source).not.toMatch(/[?&](ask|text|body|draft|message)=/);
      expect(source).not.toMatch(/router\.push|location\.(href|assign)/);
    }
  });
});
