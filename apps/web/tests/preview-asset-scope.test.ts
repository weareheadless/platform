import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The preview's asset proxy is a review surface, so it answers for the change's own site and
 * nothing else.
 *
 * A change row names both a customer and a site. Those two can disagree — the customer is the one
 * reading, the site is the one whose files the frame draws — and the proxy used to resolve the
 * site from the customer (its newest site). A customer with two sites could then pull the second
 * site's files through the first site's proposal. The only safe answer is "not found".
 */

const state = vi.hoisted(() => ({
  database: null as unknown as import("@/lib/d1").D1Database,
  asked: [] as string[],
}));

vi.mock("@/lib/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db")>()),
  db: async () => state.database,
}));

vi.mock("@/lib/site-agent-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/site-agent-api")>()),
  readSiteAgent: async (_database: unknown, siteId: string) => {
    state.asked.push(siteId);
    return { baseUrl: "http://workspace.test", token: "t", conversationId: null };
  },
}));

beforeEach(() => {
  state.asked = [];
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** One site under `tenant-a`, one under `tenant-b`, and a change that claims both. */
async function changeSiteMismatch(ownSite: "site-a" | "site-b") {
  const { seedTenant, testDatabase } = await import("./fixtures/fake-d1");
  const { database, sqlite } = testDatabase();
  seedTenant(sqlite, "tenant-a");
  seedTenant(sqlite, "tenant-b", "fixture-site-b");
  sqlite
    .prepare("INSERT INTO sites (id, customer_id, url, status) VALUES ('site-a', 'tenant-a', 'https://a.example.com', 'ready')")
    .run();
  sqlite
    .prepare("INSERT INTO sites (id, customer_id, url, status) VALUES ('site-b', 'tenant-b', 'https://b.example.com', 'ready')")
    .run();
  state.database = database;
  const { createProposal } = await import("@/lib/code-proposals");
  return createProposal(database, {
    site_id: ownSite,
    customer_id: "tenant-a",
    message: "Widen the header",
    branch: "webmaster/header",
    url: "https://github.com/owner/site/pull/8",
    pull_request: true,
    files: [{ path: "src/Header.astro", find: "<span>a</span>", replace: "<span>b</span>" }],
    preview: null,
    author: null,
  });
}

async function get(customerId: string, proposalId: string) {
  const { GET } = await import("@/app/c/[customerId]/preview/[proposalId]/asset/[...path]/route");
  return GET(new Request(`https://app.test/c/${customerId}/preview/${proposalId}/asset/src/Header.astro`), {
    params: Promise.resolve({ customerId, proposalId, path: ["src", "Header.astro"] }),
  });
}

describe("the preview's asset proxy", () => {
  it("refuses a change whose site belongs to another customer, before it asks any workspace", async () => {
    const change = await changeSiteMismatch("site-b");

    const answer = await get("tenant-a", change.id);

    expect(answer.status).toBe(404);
    expect(state.asked).toEqual([]);
  });

  it("refuses a change from another customer's own proposal", async () => {
    const change = await changeSiteMismatch("site-a");

    const answer = await get("tenant-b", change.id);

    expect(answer.status).toBe(404);
    expect(state.asked).toEqual([]);
  });
});
