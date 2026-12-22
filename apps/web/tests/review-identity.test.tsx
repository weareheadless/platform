import { renderToStaticMarkup } from "react-dom/server";
import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Exact review identity on every preview/approval surface.
 *
 * Two stored reviews can share one proposal id and source identity (a re-freeze with new content).
 * Every request names one exact review id: the page, frame, asset proxy and frame token bind that
 * id, and an old/superseded or foreign id is refused without fetching the workspace or live site.
 */

const state = vi.hoisted(() => ({
  database: null as unknown as import("@/lib/d1").D1Database,
  sqlite: null as unknown as Database.Database,
  calls: [] as string[],
  heldDigest: null as string | null,
}));

vi.mock("@/lib/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db")>()),
  db: async () => state.database,
}));
vi.mock("@/lib/auth", () => ({ requireAccess: async () => ({ sub: "owner", role: "customer", customerId: "tenant-a" }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/navigation", () => ({
  redirect: (target: string) => {
    throw new Error(`NEXT_REDIRECT:${target}`);
  },
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));

const { seedTenant, testDatabase } = await import("./fixtures/fake-d1");

const IDENTITY = "rev-1a2b3c4d5e6f7a8b";
const DOCUMENT = `<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/v1/workspace/live/site.css"></head><body><p>revision document</p></body></html>`;

beforeEach(async () => {
  process.env.SESSION_SECRET = "test-secret";
  state.calls = [];
  state.heldDigest = null;
  const made = testDatabase();
  state.database = made.database;
  state.sqlite = made.sqlite;
  seedTenant(made.sqlite, "tenant-a");
  seedTenant(made.sqlite, "tenant-b", "fixture-site-b");
  made.sqlite
    .prepare("INSERT INTO sites (id, customer_id, url, status, provider, code_repo) VALUES ('site-a', 'tenant-a', 'https://www.example.com', 'ready', 'emdash', 'owner/site')")
    .run();
  made.sqlite
    .prepare("INSERT INTO sites (id, customer_id, url, status, provider, code_repo) VALUES ('site-b', 'tenant-b', 'https://b.example.com', 'ready', 'emdash', 'owner/site-b')")
    .run();
  made.sqlite
    .prepare(
      "INSERT INTO site_agents (site_id, base_url, token, conversation_id, created_at, updated_at) VALUES ('site-a', 'https://workspace.test/v1/workspace', 'ws-token', 7, '2026-12-10T00:00:00Z', '2026-12-10T00:00:00Z')",
    )
    .run();

  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    state.calls.push(`${init?.method ?? "GET"} ${url.origin}${url.pathname}`);
    if (url.hostname === "workspace.test") {
      const headers = { "content-type": "application/json" };
      if (url.pathname.endsWith("/review-content")) {
        if ((init?.method ?? "GET") === "POST") {
          const body = JSON.parse(String(init?.body ?? "{}")) as { digest?: string };
          state.heldDigest = body.digest ?? null;
          return new Response(JSON.stringify({ ok: true }), { status: 200, headers });
        }
        if (state.heldDigest) return new Response(JSON.stringify({ identity: IDENTITY, digest: state.heldDigest, bytes: 1 }), { status: 200, headers });
        return new Response(JSON.stringify({ error: "no content yet" }), { status: 404, headers });
      }
      if (url.pathname.includes("/live")) {
        const isModule = url.pathname.endsWith(".js");
        return new Response(isModule ? `import "/v1/workspace/live/dep.js";` : DOCUMENT, {
          status: 200,
          headers: {
            "content-type": isModule ? "application/javascript" : "text/html; charset=utf-8",
            "x-preview-revision": IDENTITY,
            "x-preview-state": "live",
            "x-preview-mount": `/v1/workspace/live`,
          },
        });
      }
      return new Response("Not found", { status: 404 });
    }
    return new Response("<!doctype html><html><body>live page</body></html>", { status: 200 });
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** A proposal and two frozen reviews of it with the same proposal id and source identity. */
async function twoReviews() {
  const { createProposal } = await import("@/lib/code-proposals");
  const { freezeReview } = await import("@/lib/site-reviews");
  const { readSiteById } = await import("@/lib/sites");
  const site = (await readSiteById(state.database, "site-a"))!;
  const proposal = await createProposal(state.database, {
    site_id: "site-a",
    customer_id: "tenant-a",
    message: "Make the header narrower",
    branch: "",
    url: "",
    pull_request: false,
    files: [{ path: "src/Header.astro", find: "", replace: "- gap: 14px" }],
    preview: null,
    author: "owner",
    revision: {
      identity: IDENTITY,
      state: "prepared",
      baseCommit: "abc123",
      manifest: [],
      manifestTotal: 0,
      error: null,
      preparedAt: null,
    },
  });
  const older = await freezeReview(state.database, site, {
    message: proposal.message,
    proposalId: proposal.id,
    identity: IDENTITY,
    author: "owner",
    content: { contract: "content-v1", digest: "", body: { settings: { title: "Older" }, menus: {}, entries: {} } },
  });
  const newer = await freezeReview(state.database, site, {
    message: proposal.message,
    proposalId: proposal.id,
    identity: IDENTITY,
    author: "owner",
    content: { contract: "content-v1", digest: "", body: { settings: { title: "Newer" }, menus: {}, entries: {} } },
  });
  expect(older.id).not.toBe(newer.id);
  return { site, proposal, older, newer };
}

async function frame(customerId: string, proposalId: string, reviewId: string | null, tokenReviewId = reviewId) {
  const { frameToken } = await import("@/lib/preview-frame-token");
  const token = await frameToken(customerId, proposalId, tokenReviewId);
  const { GET } = await import("@/app/c/[customerId]/preview/[proposalId]/frame/route");
  const query = `k=${encodeURIComponent(token)}${reviewId ? `&r=${encodeURIComponent(reviewId)}` : ""}`;
  return GET(new Request(`https://app.test/c/${customerId}/preview/${proposalId}/frame?${query}`), {
    params: Promise.resolve({ customerId, proposalId }),
  });
}

async function renderPage(customerId: string, proposalId: string, reviewId: string | null) {
  const { default: PreviewPage } = await import("@/app/c/[customerId]/preview/[proposalId]/page");
  const element = await PreviewPage({
    params: Promise.resolve({ customerId, proposalId }),
    searchParams: Promise.resolve(reviewId ? { r: reviewId } : {}),
  });
  return renderToStaticMarkup(element);
}

describe("two stored reviews sharing one proposal and identity", () => {
  it("binds the old preview page to the exact review id and answers plain status without actions", async () => {
    const { proposal, older, newer } = await twoReviews();

    const oldHtml = await renderPage("tenant-a", proposal.id, older.id);
    expect(oldHtml).toContain("This review has been replaced by a newer change.");
    expect(oldHtml).not.toContain("Stage this revision");
    expect(oldHtml).not.toContain("/frame?");
    expect(oldHtml).not.toContain("<iframe");
    expect(state.calls.filter((call) => call.includes("workspace.test") || call.includes("www.example.com"))).toEqual([]);

    const newHtml = await renderPage("tenant-a", proposal.id, newer.id);
    expect(newHtml).toContain("still being prepared");
    expect(newHtml).not.toContain("Stage this revision");
    expect(newHtml).not.toContain("<iframe");
    expect(newHtml).not.toContain("Publish");
    expect(newHtml).not.toContain(`r=${older.id}`);
  });

  it("binds the frame to the exact review id and rejects a superseded id with 409 without fetching workspace or live", async () => {
    const { proposal, older, newer } = await twoReviews();

    const oldAnswer = await frame("tenant-a", proposal.id, older.id);
    expect(oldAnswer.status).toBe(409);
    expect(await oldAnswer.text()).toContain("This review has been replaced by a newer change.");
    expect(state.calls.filter((call) => call.includes("workspace.test") || call.includes("www.example.com"))).toEqual([]);

    state.calls = [];
    const newAnswer = await frame("tenant-a", proposal.id, newer.id);
    // The prepared-revision lane is retired: a stored review with no staged build fails closed
    // and never asks the workspace's live server or the live site.
    expect(newAnswer.status).toBe(409);
    expect(await newAnswer.text()).toContain("no staged build");
    expect(state.calls.filter((call) => call.includes("workspace.test") || call.includes("www.example.com"))).toEqual([]);
  });

  it("does not let a token minted for review A fetch review B", async () => {
    const { proposal, older, newer } = await twoReviews();
    const answer = await frame("tenant-a", proposal.id, newer.id, older.id);
    expect(answer.status).toBe(404);
    expect(state.calls.filter((call) => call.includes("workspace.test") || call.includes("www.example.com"))).toEqual([]);
  });

  it("refuses a review id from another site/customer with the right token, without workspace or live fetch", async () => {
    const { proposal } = await twoReviews();
    state.sqlite!
      .prepare(
        `INSERT INTO site_reviews (id, site_id, customer_id, status, message, proposal_id, source_json,
           content_contract, content_digest, content_text, created_at, frozen_at)
         VALUES ('review-foreign', 'site-b', 'tenant-b', 'ready', 'Foreign', ?, ?, 'content-v1', ?, ?, '2026-12-10T00:00:00Z', '2026-12-10T00:00:00Z')`,
      )
      .run(
        proposal.id,
        JSON.stringify({ identity: IDENTITY }),
        "a".repeat(64),
        JSON.stringify({ settings: {}, menus: {}, entries: {} }),
      );
    const answer = await frame("tenant-a", proposal.id, "review-foreign");
    expect(answer.status).toBe(404);
    expect(state.calls.filter((call) => call.includes("workspace.test") || call.includes("www.example.com"))).toEqual([]);
  });

  it("binds the asset proxy to the exact review id: superseded/foreign ids are refused without fetching", async () => {
    const { proposal, older, newer } = await twoReviews();
    const { GET } = await import("@/app/c/[customerId]/preview/[proposalId]/asset/[...path]/route");
    const asset = (reviewId: string) =>
      GET(
        new Request(`https://app.test/c/tenant-a/preview/${proposal.id}/asset/src/main.js?r=${reviewId}`, {
          headers: { accept: "*/*" },
        }),
        { params: Promise.resolve({ customerId: "tenant-a", proposalId: proposal.id, path: ["src", "main.js"] }) },
      );

    const oldAnswer = await asset(older.id);
    expect(oldAnswer.status).toBe(409);
    expect(state.calls.filter((call) => call.includes("workspace.test") || call.includes("www.example.com"))).toEqual([]);

    // A request with no review id for a review-backed proposal cannot fall back to the newest row.
    const bareAnswer = await GET(
      new Request(`https://app.test/c/tenant-a/preview/${proposal.id}/asset/src/main.js`),
      { params: Promise.resolve({ customerId: "tenant-a", proposalId: proposal.id, path: ["src", "main.js"] }) },
    );
    expect(bareAnswer.status).toBe(409);
    expect(state.calls.filter((call) => call.includes("workspace.test") || call.includes("www.example.com"))).toEqual([]);

    state.calls = [];
    const newAnswer = await asset(newer.id);
    expect(newAnswer.status).toBe(409);
    expect(await newAnswer.text()).toContain("served from its own host");
    expect(state.calls.filter((call) => call.includes("workspace.test") || call.includes("www.example.com"))).toEqual([]);
  });

  it("refuses a frame request with no review id for a reviewed revision, without workspace or live fetch", async () => {
    const { proposal } = await twoReviews();
    const answer = await frame("tenant-a", proposal.id, null);
    expect(answer.status).toBe(409);
    expect(await answer.text()).toContain("must be named exactly");
    expect(state.calls.filter((call) => call.includes("workspace.test") || call.includes("www.example.com"))).toEqual([]);
  });

  it("refuses legacy code proposals' assets instead of proxying the workspace's live server", async () => {
    const { createProposal } = await import("@/lib/code-proposals");
    const proposal = await createProposal(state.database, {
      site_id: "site-a",
      customer_id: "tenant-a",
      message: "Legacy header change",
      branch: "",
      url: "",
      pull_request: false,
      files: [{ path: "src/Header.astro", find: "", replace: "- gap: 14px" }],
      preview: null,
      author: "owner",
      revision: {
        identity: IDENTITY,
        state: "prepared",
        baseCommit: "abc123",
        manifest: [],
        manifestTotal: 0,
        error: null,
        preparedAt: null,
      },
    });
    const { GET } = await import("@/app/c/[customerId]/preview/[proposalId]/asset/[...path]/route");
    const answer = await GET(
      new Request(`https://app.test/c/tenant-a/preview/${proposal.id}/asset/src/main.js`),
      { params: Promise.resolve({ customerId: "tenant-a", proposalId: proposal.id, path: ["src", "main.js"] }) },
    );
    expect(answer.status).toBe(409);
    expect(await answer.text()).toContain("served from its own host");
    expect(state.calls.filter((call) => call.includes("/live/"))).toEqual([]);
  });
});
