import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The old preview page is a redirect to the review's own host when a staged build exists, and
 * plain status text otherwise; it has no iframe, sketch, buttons or publish UI.
 */

const state = vi.hoisted(() => ({
  database: null as unknown as import("@/lib/d1").D1Database,
  sqlite: null as unknown as import("better-sqlite3").Database,
  fetched: [] as string[],
  bodies: [] as unknown[],
}));

vi.mock("@/lib/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db")>()),
  db: async () => state.database,
}));
vi.mock("@/lib/auth", () => ({ requireAccess: async () => ({ sub: "owner", role: "customer", customerId: "tenant-a" }) }));
vi.mock("next/navigation", () => ({
  redirect: (target: string) => {
    throw new Error(`NEXT_REDIRECT:${target}`);
  },
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));
vi.mock("@/lib/review-host", () => ({
  prepareReviewHost: async () => "rcccccccccccccccc.weareheadless.site",
  prepareWorkingHost: async () => "wcccccccccccccccc.weareheadless.site",
  forgetReviewHost: async () => undefined,
  forgetReviewHosts: async () => undefined,
  forgetWorkingHost: async () => undefined,
}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));

const { seedTenant, testDatabase } = await import("./fixtures/fake-d1");
const SHA = "24556d3374a895411954d73530531f697adfd2ed";
const TREE = "65b9d00080d8e77cf233ea99a9f67f443d93ed03";
const BASE = "ce362c864135a2ac4476a3c0c0c2c04bfb71afd3";
const IDENTITY = "rev-24556d3374a8";

beforeEach(() => {
  process.env.SESSION_SECRET = "test-secret";
  const { database, sqlite } = testDatabase();
  state.database = database;
  state.sqlite = sqlite;
  seedTenant(sqlite, "tenant-a");
  sqlite
    .prepare("INSERT INTO sites (id, customer_id, url, status, provider, hosting, code_repo) VALUES ('site-a', 'tenant-a', 'https://site.test', 'ready', 'emdash', 'platform', 'owner/site')")
    .run();
  sqlite
    .prepare("INSERT INTO site_agents (site_id, base_url, token, conversation_id, created_at, updated_at) VALUES ('site-a', 'https://workspace.test/v1/workspace', 'ws-token', NULL, '2026-12-10T00:00:00Z', '2026-12-10T00:00:00Z')")
    .run();
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    state.fetched.push(String(input));
    state.bodies.push(typeof init?.body === "string" ? JSON.parse(init.body) : null);
    return new Response("not found", { status: 404 });
  });
});

afterEach(() => {
  state.fetched.length = 0;
  state.bodies.length = 0;
  vi.unstubAllGlobals();
});

async function staged(input: { sha?: string; tree?: string; staged?: boolean } = {}) {
  const { createProposal, markStaged } = await import("@/lib/code-proposals");
  const { freezeReview } = await import("@/lib/site-reviews");
  const proposal = await createProposal(state.database, {
    site_id: "site-a",
    customer_id: "tenant-a",
    message: "Staged change",
    branch: "",
    url: "",
    pull_request: false,
    files: [],
    preview: null,
    author: "owner",
    revision: { identity: IDENTITY, state: "prepared", baseCommit: BASE, tree: TREE, manifest: [], manifestTotal: 0, error: null, preparedAt: null },
  });
  if (input.staged !== false) {
    await markStaged(state.database, proposal.id, {
      branch: "webmaster/staged",
      revision: IDENTITY,
      sha: input.sha ?? SHA,
      tree: input.tree ?? TREE,
    });
  }
  const review = await freezeReview(
    state.database,
    { id: "site-a", customer_id: "tenant-a", provider: "emdash", hosting: "platform", code_repo: "owner/site" } as never,
    {
      message: proposal.message,
      proposalId: proposal.id,
      identity: IDENTITY,
      baseCommit: BASE,
      tree: TREE,
      author: "owner",
      content: { contract: "content-v1", digest: "", body: { settings: {}, menus: {}, entries: {} } },
    },
  );
  return { proposal, review };
}

async function page(proposalId: string, reviewId?: string, path = "/") {
  const { default: PreviewPage } = await import("@/app/c/[customerId]/preview/[proposalId]/page");
  return PreviewPage({
    params: Promise.resolve({ customerId: "tenant-a", proposalId }),
    searchParams: Promise.resolve(reviewId ? { r: reviewId, path } : { path }),
  });
}

describe("the old preview link", () => {
  it("redirects a ready staged review to its own host", async () => {
    const { proposal, review } = await staged();
    state.fetched.length = 0;
    state.bodies.length = 0;
    await expect(page(proposal.id, review.id, "/contacto")).rejects.toThrow(
      "NEXT_REDIRECT:https://rcccccccccccccccc.weareheadless.site/contacto",
    );
    expect(state.fetched).toEqual(["https://workspace.test/v1/workspace/review-stage"]);
    expect(state.bodies).toEqual([{ commit: SHA, tree: TREE, retry: false }]);
  });

  it("answers plain building status when no staged build exists", async () => {
    const { proposal, review } = await staged({ staged: false });
    const element = await page(proposal.id, review.id);
    const html = renderToStaticMarkup(element);
    expect(html).toContain("still being prepared");
    expect(html).not.toContain("<iframe");
    expect(html).not.toContain("Publish");
    expect(html).not.toContain("/frame");
  });

  it("answers plain replaced status for a superseded review and does not redirect", async () => {
    const { proposal, review } = await staged();
    state.sqlite!.prepare("UPDATE site_reviews SET status = 'superseded' WHERE id = ?").run(review.id);
    const html = renderToStaticMarkup(await page(proposal.id, review.id));
    expect(html).toContain("replaced by a newer change");
    expect(html).not.toContain("<iframe");
    expect(html).not.toContain("NEXT_REDIRECT");
  });
});
