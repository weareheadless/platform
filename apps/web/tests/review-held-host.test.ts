import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A held review's frame is served from its own host, not from the workspace's live dev server.
 *
 * The frame asks the workspace to prepare exactly the staged commit and tree, puts a random label
 * in the host map, and redirects the iframe there. The review host reads the site's live EmDash
 * content route; no content is frozen or restored for the preview. A review with no staged tree
 * says so and never falls through to the live site.
 */

const state = vi.hoisted(() => ({
  database: null as unknown as import("@/lib/d1").D1Database,
  kv: new Map<string, string>(),
  kvPuts: [] as { key: string; value: string; ttl: number | null }[],
  calls: [] as string[],
  prepareBodies: [] as unknown[],
  stageBodies: [] as unknown[],
  previewStatus: 200,
  previewBody: null as string | null,
  wakeCalls: 0,
}));

vi.mock("@/lib/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db")>()),
  db: async () => state.database,
}));

const { seedTenant, testDatabase } = await import("./fixtures/fake-d1");

const SHA = "24556d3374a895411954d73530531f697adfd2ed";
const TREE = "65b9d00080d8e77cf233ea99a9f67f443d93ed03";
const BASE = "ce362c864135a2ac4476a3c0c0c2c04bfb71afd3";
const IDENTITY = "rev-24556d3374a8";
const WORKSPACE_ID = "workspace-astrid";
const WORKSPACE_BASE = "https://workspace.test/v1/workspace";

function kvKey(url: URL): string {
  return decodeURIComponent(url.pathname.split("/values/")[1] ?? "");
}

function cloudflareResponse(url: URL, init?: RequestInit): Response {
  const method = (init?.method ?? "GET").toUpperCase();
  const key = kvKey(url);
  if (method === "GET") {
    const value = state.kv.get(key);
    return value === undefined
      ? new Response("not found", { status: 404 })
      : new Response(value, { status: 200, headers: { "content-type": "text/plain" } });
  }
  if (method === "PUT") {
    const value = typeof init?.body === "string" ? init.body : "";
    const ttlRaw = url.searchParams.get("expiration_ttl");
    state.kv.set(key, value);
    state.kvPuts.push({ key, value, ttl: ttlRaw === null ? null : Number(ttlRaw) });
    return new Response(JSON.stringify({ success: true, result: null }), { status: 200 });
  }
  if (method === "DELETE") {
    state.kv.delete(key);
    return new Response(JSON.stringify({ success: true, result: null }), { status: 200 });
  }
  return new Response("not found", { status: 404 });
}

let sqlite: Database.Database;

beforeEach(() => {
  process.env.SESSION_SECRET = "test-secret";
  process.env.CLOUDFLARE_ACCOUNT_ID = "a".repeat(32);
  process.env.CLOUDFLARE_SITES_TOKEN = "sites-token";
  state.kv.clear();
  state.kvPuts = [];
  state.calls = [];
  state.prepareBodies = [];
  state.stageBodies = [];
  state.previewStatus = 200;
  state.previewBody = null;
  state.wakeCalls = 0;
  const made = testDatabase();
  sqlite = made.sqlite;
  seedTenant(sqlite, "tenant-a");
  sqlite
    .prepare("INSERT INTO sites (id, customer_id, url, status, provider, hosting, code_repo) VALUES ('site-a', 'tenant-a', 'https://site.test', 'ready', 'emdash', 'platform', 'owner/site')")
    .run();
  sqlite
    .prepare(
      "INSERT INTO site_agents (site_id, workspace_id, base_url, token, conversation_id, created_at, updated_at) VALUES ('site-a', ?, ?, 'ws-token', 7, '2026-12-10T00:00:00Z', '2026-12-10T00:00:00Z')",
    )
    .run(WORKSPACE_ID, WORKSPACE_BASE);
  state.database = made.database;

  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = (init?.method ?? "GET").toUpperCase();
    if (url.hostname === "api.cloudflare.com") return cloudflareResponse(url, init);
    state.calls.push(`${method} ${url.origin}${url.pathname}`);
    if (url.hostname !== "workspace.test") return new Response("unexpected fetch", { status: 500 });
    if (url.pathname.endsWith("/wake") && method === "POST") {
      state.wakeCalls += 1;
      return new Response(JSON.stringify({ state: "starting" }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (url.pathname.endsWith("/preview") && method === "GET") {
      if (state.previewStatus !== 200) {
        return new Response(
          state.previewBody ?? JSON.stringify({ error: "the sandbox is not running; call ensure and bootstrap" }),
          { status: state.previewStatus, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ attempt: { identity: IDENTITY, state: "prepared" }, serving: null }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url.pathname.endsWith("/review-stage") && method === "POST") {
      state.stageBodies.push(JSON.parse(String(init?.body ?? "{}")));
      return new Response(JSON.stringify({ accepted: true, identity: IDENTITY, state: "building" }), {
        status: 202,
        headers: { "content-type": "application/json" },
      });
    }
    if (url.pathname.endsWith("/prepare") && method === "POST") {
      state.prepareBodies.push(JSON.parse(String(init?.body ?? "{}")));
      return new Response(JSON.stringify({ identity: IDENTITY }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url.pathname.includes("/live")) {
      return new Response("<!doctype html><html><body>live page must not be drawn</body></html>", { status: 200 });
    }
    return new Response("Not found", { status: 404 });
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.CLOUDFLARE_ACCOUNT_ID;
  delete process.env.CLOUDFLARE_SITES_TOKEN;
});

async function heldReview(options: { staged?: { sha: string; tree: string; revision?: string }; reviewTree?: string } = {}) {
  const { createProposal, markStaged } = await import("@/lib/code-proposals");
  const { freezeReview } = await import("@/lib/site-reviews");
  const proposal = await createProposal(state.database, {
    site_id: "site-a",
    customer_id: "tenant-a",
    message: "Standard site front",
    branch: "",
    url: "",
    pull_request: false,
    files: [],
    preview: null,
    author: "operator",
    revision: {
      identity: IDENTITY,
      state: "prepared",
      baseCommit: BASE,
      tree: options.staged?.tree === undefined ? TREE : TREE,
      manifest: [],
      manifestTotal: 0,
      error: null,
      preparedAt: "2026-12-20T21:02:21Z",
    },
  });
  if (options.staged) {
    await markStaged(state.database, proposal.id, {
      branch: "feat/site-standard",
      revision: options.staged.revision ?? IDENTITY,
      sha: options.staged.sha,
      tree: options.staged.tree,
    });
    /* The stage action already asks the workspace to build; these tests observe the frame. */
    state.calls = [];
    state.stageBodies = [];
  }
  const site = { id: "site-a", customer_id: "tenant-a", provider: "emdash", hosting: "platform", code_repo: "owner/site" } as never;
  const review = await freezeReview(state.database, site, {
    message: proposal.message,
    proposalId: proposal.id,
    identity: IDENTITY,
    baseCommit: BASE,
    tree: options.reviewTree ?? TREE,
    author: "operator",
    content: {
      contract: "content-v1",
      digest: "",
      body: { settings: { title: "Astrid Rincón" }, menus: {}, entries: {} },
    },
  });
  return { proposal, review };
}

async function frame(proposalId: string, reviewId: string, path = "/") {
  const { frameToken } = await import("@/lib/preview-frame-token");
  const token = await frameToken("tenant-a", proposalId, reviewId);
  const { GET } = await import("@/app/c/[customerId]/preview/[proposalId]/frame/route");
  const target = `https://app.test/c/tenant-a/preview/${proposalId}/frame?k=${encodeURIComponent(token)}&r=${encodeURIComponent(reviewId)}&path=${encodeURIComponent(path)}`;
  return GET(new Request(target), { params: Promise.resolve({ customerId: "tenant-a", proposalId }) });
}

describe("staging a held review", () => {
  const stagedRevision = {
    identity: "rev-1b94c75ac088f843",
    state: "prepared" as const,
    baseCommit: BASE,
    tree: TREE,
    manifest: [],
    manifestTotal: 0,
    error: null,
    preparedAt: "2026-12-22T18:58:29Z",
  };

  it("asks the workspace to build the staged commit and tree at stage time, not the revision's content hash", async () => {
    const { createProposal, markStaged } = await import("@/lib/code-proposals");
    const proposal = await createProposal(state.database, {
      site_id: "site-a",
      customer_id: "tenant-a",
      message: "A staged change",
      branch: "",
      url: "",
      pull_request: false,
      files: [],
      preview: null,
      author: "owner",
      revision: stagedRevision,
    });
    state.calls = [];
    state.stageBodies = [];
    await markStaged(state.database, proposal.id, {
      branch: "webmaster/a-staged-change",
      revision: stagedRevision.identity,
      sha: SHA,
      tree: TREE,
    });
    expect(state.calls).toContain("POST https://workspace.test/v1/workspace/review-stage");
    expect(state.stageBodies).toEqual([{ commit: SHA, tree: TREE, retry: true }]);
  });

  it("does not ask for a build when the stage has no commit or tree", async () => {
    const { createProposal, markStaged } = await import("@/lib/code-proposals");
    const proposal = await createProposal(state.database, {
      site_id: "site-a",
      customer_id: "tenant-a",
      message: "An incomplete stage",
      branch: "",
      url: "",
      pull_request: false,
      files: [],
      preview: null,
      author: "owner",
      revision: stagedRevision,
    });
    state.calls = [];
    state.stageBodies = [];
    await markStaged(state.database, proposal.id, {
      branch: "webmaster/incomplete",
      revision: stagedRevision.identity,
      sha: "",
      tree: TREE,
    });
    expect(state.stageBodies).toEqual([]);
  });
});

describe("a held review's frame", () => {
  it("asks the workspace to build the staged commit, mints its host and redirects there over live content", async () => {
    const { proposal, review } = await heldReview({ staged: { sha: SHA, tree: TREE } });
    const answer = await frame(proposal.id, review.id, "/contacto?x=1");

    expect(answer.status).toBe(307);
    const location = answer.headers.get("location") ?? "";
    expect(location).toMatch(/^https:\/\/r[a-z2-7]{16}\.weareheadless\.site\/contacto\?x=1$/);
    const label = location.split(".")[0]!.replace(/^https:\/\//, "");
    expect(state.kv.get(`${label}.weareheadless.site`)).toBe(`review:${WORKSPACE_ID}:${IDENTITY}`);
    expect(state.kv.get(`review-host:${review.id}`)).toBe(label);
    expect(state.kvPuts).toHaveLength(2);
    expect(state.kvPuts.every((put) => put.ttl === 1800)).toBe(true);
    expect(answer.headers.get("x-preview-revision")).toBe(IDENTITY);
    expect(answer.headers.get("x-preview-content")).toBeNull();

    expect(state.previewStatus).toBe(200);
    expect(state.prepareBodies).toEqual([]);
    expect(state.stageBodies).toEqual([{ commit: SHA, tree: TREE, retry: false }]);
    expect(state.calls.filter((call) => call.includes("/review-content") || call.includes("/live"))).toEqual([]);
  }, 20_000);

  it("refreshes and reuses the same label on the next frame load", async () => {
    const { proposal, review } = await heldReview({ staged: { sha: SHA, tree: TREE } });
    const first = await frame(proposal.id, review.id);
    const location = first.headers.get("location")!;
    state.kvPuts = [];
    const second = await frame(proposal.id, review.id, "/contact");
    expect(second.status).toBe(307);
    expect(second.headers.get("location")).toBe(location.replace(/\/$/, "/contact"));
    expect(state.kvPuts.map((put) => put.key).sort()).toEqual(
      [location.replace(/^https:\/\//, "").replace(/\/$/, ""), `review-host:${review.id}`].sort(),
    );
    expect(state.kvPuts.every((put) => put.ttl === 1800)).toBe(true);
    // The second draw asks for the staged build again (a no-op once built): content is live.
    expect(state.prepareBodies).toEqual([]);
    expect(state.stageBodies).toHaveLength(2);
    expect(state.calls.filter((call) => call.includes("/review-content"))).toEqual([]);
  });

  it("wakes a sleeping workspace and shows the starting document instead of failing the review", async () => {
    const { proposal, review } = await heldReview({ staged: { sha: SHA, tree: TREE } });
    state.previewStatus = 503;
    const answer = await frame(proposal.id, review.id);
    expect(answer.status).toBe(200);
    expect(answer.headers.get("x-preview-state")).toBe("starting");
    expect(answer.headers.get("x-preview-revision")).toBe(IDENTITY);
    expect(await answer.text()).toContain("Your preview is starting");
    expect(state.wakeCalls).toBe(1);
    expect(state.kv.size).toBe(0);
    expect(state.prepareBodies).toEqual([]);
    expect(state.stageBodies).toEqual([]);
  });

  it("treats a container that is not listening yet as starting, not as a refused review", async () => {
    const { proposal, review } = await heldReview({ staged: { sha: SHA, tree: TREE } });
    state.previewStatus = 500;
    state.previewBody = JSON.stringify({ error: "Error: The container is not listening in the TCP address 10.0.0.1:8788" });
    const answer = await frame(proposal.id, review.id);
    expect(answer.status).toBe(200);
    expect(answer.headers.get("x-preview-state")).toBe("starting");
    expect(await answer.text()).toContain("Your preview is starting");
    expect(state.wakeCalls).toBe(1);
    expect(state.kv.size).toBe(0);
    expect(state.stageBodies).toEqual([]);
  });

  it("reports a real workspace refusal instead of looping the starting page", async () => {
    const { proposal, review } = await heldReview({ staged: { sha: SHA, tree: TREE } });
    state.previewStatus = 422;
    state.previewBody = JSON.stringify({ error: "the workspace state is unreadable" });
    const answer = await frame(proposal.id, review.id);
    expect(answer.status).toBe(503);
    expect(await answer.text()).toContain("the workspace state is unreadable");
    expect(state.wakeCalls).toBe(0);
    expect(state.stageBodies).toEqual([]);
  });

  it("says a held review has no staged tree rather than drawing the live site", async () => {
    const { proposal, review } = await heldReview();
    const answer = await frame(proposal.id, review.id);
    expect(answer.status).toBe(200);
    expect(await answer.text()).toContain("no staged commit and tree");
    expect(state.calls).toEqual([]);
    expect(state.kv.size).toBe(0);
  });

  it("refuses when the review's tree does not match the staged tree, before any workspace call", async () => {
    const { proposal, review } = await heldReview({
      staged: { sha: SHA, tree: TREE },
      reviewTree: "0".repeat(40),
    });
    const answer = await frame(proposal.id, review.id);
    expect(answer.status).toBe(409);
    expect(await answer.text()).toContain("recorded source does not match the staged commit and tree");
    expect(state.calls).toEqual([]);
    expect(state.kv.size).toBe(0);
  });

  it("draws a workspace revision by its content hash from the staged commit's review host", async () => {
    const contentIdentity = "rev-1b94c75ac088f843";
    const { createProposal, markStaged } = await import("@/lib/code-proposals");
    const { freezeReview } = await import("@/lib/site-reviews");
    const proposal = await createProposal(state.database, {
      site_id: "site-a",
      customer_id: "tenant-a",
      message: "Standard site front",
      branch: "",
      url: "",
      pull_request: false,
      files: [],
      preview: null,
      author: "owner",
      revision: {
        identity: contentIdentity,
        state: "prepared",
        baseCommit: BASE,
        tree: TREE,
        manifest: [],
        manifestTotal: 0,
        error: null,
        preparedAt: "2026-12-22T19:22:52Z",
      },
    });
    await markStaged(state.database, proposal.id, {
      branch: "webmaster/a-staged-change",
      revision: contentIdentity,
      sha: SHA,
      tree: TREE,
    });
    state.calls = [];
    state.stageBodies = [];
    const review = await freezeReview(
      state.database,
      { id: "site-a", customer_id: "tenant-a", provider: "emdash", hosting: "platform", code_repo: "owner/site" } as never,
      {
        message: proposal.message,
        proposalId: proposal.id,
        identity: contentIdentity,
        baseCommit: BASE,
        tree: TREE,
        author: "owner",
        content: {
          contract: "content-v1",
          digest: "",
          body: { settings: { title: "Astrid Rincón" }, menus: {}, entries: {} },
        },
      },
    );
    const answer = await frame(proposal.id, review.id);
    expect(answer.status).toBe(307);
    const location = answer.headers.get("location") ?? "";
    expect(location).toMatch(/^https:\/\/r[a-z2-7]{16}\.weareheadless\.site\/$/);
    const label = location.split(".")[0]!.replace(/^https:\/\//, "");
    expect(state.kv.get(`${label}.weareheadless.site`)).toBe(`review:${WORKSPACE_ID}:${IDENTITY}`);
    expect(state.kv.get(`review-host:${review.id}`)).toBe(label);
    expect(answer.headers.get("x-preview-revision")).toBe(contentIdentity);
    expect(state.stageBodies).toEqual([{ commit: SHA, tree: TREE, retry: false }]);
    expect(state.calls.filter((call) => call.includes("/review-content") || call.includes("/live"))).toEqual([]);
  });
});
