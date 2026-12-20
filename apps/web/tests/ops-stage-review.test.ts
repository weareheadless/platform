import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => new Map<string, string>());
const state = vi.hoisted(() => ({ database: null as unknown, contentFailure: null as string | null }));

vi.mock("@/lib/env", () => ({
  setting: async (name: string) => env.get(name),
  requireSetting: async (name: string) => {
    const value = env.get(name);
    if (!value) throw new Error(`${name} is not configured`);
    return value;
  },
}));
vi.mock("@/lib/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db")>()),
  db: async () => state.database,
}));
/* The live content read is what a real review freezes; the route's job is the record around it, so
   the body is stubbed and the freeze that stores it stays real. */
vi.mock("@/lib/review-content", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/review-content")>();
  return {
    ...real,
    buildReviewContent: async () => {
      if (state.contentFailure) throw new Error(state.contentFailure);
      return { contract: real.REVIEW_CONTENT_CONTRACT, digest: "digest-fixture", body: { settings: {}, menus: [], entries: [], patterns: [] } };
    },
  };
});

import { POST } from "@/app/api/ops/stage-review/route";
import { seedTenant, testDatabase } from "./fixtures/fake-d1";

const OPS = "ops-token-fixture";
const REPO = "weareheadless/fixture-site";
const SITE = "site-a";
const CUSTOMER = "tenant-a";
const BRANCH = "feat/site-standard";
const SHA = "24556d3a4c1b1f9e2d8b7a6c5d4e3f2a1b0c9d8e";
const BASE = "db6e9511475f4061130c57ca453a1ae959652e14";
const TREE = "5fe8d28260b4f631bfd2a925bb2e24fe40a8a1d2";
const IDENTITY = `rev-${SHA.slice(0, 12)}`;

type Call = { method: string; url: string; body: Record<string, unknown> | null };
let calls: Call[] = [];
let sqlite: ReturnType<typeof testDatabase>["sqlite"];

function respond(status: number, body?: unknown): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

type Route = (call: Call) => Response | undefined;

function request(body: unknown, token: string | null = OPS): Request {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token !== null) headers.authorization = `Bearer ${token}`;
  return new Request("https://platform.test/api/ops/stage-review", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

function world(routes: Route[]): void {
  const made = testDatabase();
  sqlite = made.sqlite;
  state.database = made.database;
  seedTenant(sqlite, CUSTOMER);
  sqlite
    .prepare("INSERT INTO sites (id, customer_id, url, status, provider, code_repo) VALUES (?, ?, 'https://fixture.invalid', 'ready', 'emdash', ?)")
    .run(SITE, CUSTOMER, REPO);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const call: Call = {
        method: init?.method ?? "GET",
        url: String(input),
        body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null,
      };
      calls.push(call);
      for (const route of routes) {
        const answered = route(call);
        if (answered) return answered;
      }
      throw new Error(`unexpected request: ${call.method} ${call.url}`);
    }),
  );
}

/** The commit, its tree and its base, as the real Git API answers them. */
function repoRoutes(overrides: { head?: string; tree?: string | null; commit?: number } = {}): Route {
  return (call) => {
    const path = decodeURIComponent(call.url.replace("https://api.github.com", ""));
    if (path === `/repos/${REPO}/git/ref/heads/${BRANCH}`) return respond(200, { object: { sha: overrides.head ?? SHA } });
    if (path === `/repos/${REPO}/git/commits/${SHA}`) {
      if (overrides.commit) return respond(overrides.commit, { message: "Not Found" });
      return respond(200, { sha: SHA, tree: { sha: overrides.tree === null ? undefined : (overrides.tree ?? TREE) }, parents: [{ sha: BASE }] });
    }
    if (path === `/repos/${REPO}/git/trees/${TREE}`) return respond(200, { sha: TREE });
    return undefined;
  };
}

function pullRequestRoute(status = 201): Route {
  return (call) => {
    if (call.url === `https://api.github.com/repos/${REPO}/pulls` && call.method === "POST") {
      return status === 201 ? respond(201, { html_url: `https://github.com/${REPO}/pull/12` }) : respond(status, { message: "Validation Failed" });
    }
    return undefined;
  };
}

beforeEach(() => {
  calls = [];
  state.contentFailure = null;
  env.clear();
  env.set("OPS_TOKEN", OPS);
  env.set("GITHUB_CODE_TOKEN", "github-fixture");
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("POST /api/ops/stage-review", () => {
  it("holds the branch's own commit as a review through the product's rows", async () => {
    world([repoRoutes(), pullRequestRoute()]);

    const response = await POST(request({ siteId: SITE, branch: BRANCH, sha: SHA, message: "Oceánica standard front" }));

    expect(response.status).toBe(201);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      siteId: SITE,
      repo: REPO,
      branch: BRANCH,
      sha: SHA,
      baseCommit: BASE,
      tree: TREE,
      identity: IDENTITY,
      dryRun: false,
      pullRequest: true,
      url: `https://github.com/${REPO}/pull/12`,
      reused: false,
    });

    const proposal = sqlite.prepare("SELECT * FROM code_proposals WHERE id = ?").get(body.proposalId) as Record<string, unknown>;
    expect(proposal).toMatchObject({
      site_id: SITE,
      customer_id: CUSTOMER,
      status: "proposed",
      author: "operator",
      branch: "",
      staged_branch: BRANCH,
      staged_revision: IDENTITY,
      staged_sha: SHA,
      staged_tree: TREE,
      pull_request: 1,
    });
    expect(JSON.parse(String(proposal.preview_json)).revision).toMatchObject({ identity: IDENTITY, state: "prepared", baseCommit: BASE, tree: TREE });

    const review = sqlite.prepare("SELECT * FROM site_reviews WHERE id = ?").get(body.reviewId) as Record<string, unknown>;
    expect(review).toMatchObject({ site_id: SITE, customer_id: CUSTOMER, proposal_id: body.proposalId, status: "ready" });
    expect(review.content_text).toBeTruthy();
    expect(review.content_digest).toHaveLength(64);
    expect(JSON.parse(String(review.source_json))).toEqual({ identity: IDENTITY, base_commit: BASE, tree: TREE });
  });

  it("supersedes the site's other ready review the way any new review does", async () => {
    world([repoRoutes(), pullRequestRoute()]);
    sqlite
      .prepare("INSERT INTO site_reviews (id, site_id, customer_id, status, message, created_at) VALUES ('old-review', ?, ?, 'ready', 'earlier', '2026-12-01T00:00:00Z')")
      .run(SITE, CUSTOMER);

    const response = await POST(request({ siteId: SITE, branch: BRANCH, sha: SHA }));
    expect(response.status).toBe(201);
    const body = (await response.json()) as Record<string, unknown>;

    const old = sqlite.prepare("SELECT status, superseded_by FROM site_reviews WHERE id = 'old-review'").get() as Record<string, unknown>;
    expect(old).toEqual({ status: "superseded", superseded_by: body.reviewId });
  });

  it("refuses a branch that is no longer at the commit that was named, and writes nothing", async () => {
    world([repoRoutes({ head: BASE })]);

    const response = await POST(request({ siteId: SITE, branch: BRANCH, sha: SHA }));

    expect(response.status).toBe(409);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body.error).toBe("branch_moved");
    expect(String(body.detail)).toContain(BASE.slice(0, 12));
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM code_proposals").get()).toEqual({ n: 0 });
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM site_reviews").get()).toEqual({ n: 0 });
  });

  it("refuses a commit whose tree cannot be named or read", async () => {
    world([repoRoutes({ tree: null })]);
    const unnamed = await POST(request({ siteId: SITE, branch: BRANCH, sha: SHA }));
    expect(unnamed.status).toBe(409);
    expect(((await unnamed.json()) as Record<string, unknown>).error).toBe("commit_unreadable");

    world([repoRoutes({ commit: 404 })]);
    const unreadable = await POST(request({ siteId: SITE, branch: BRANCH, sha: SHA }));
    expect(unreadable.status).toBe(409);
    expect(((await unreadable.json()) as Record<string, unknown>).error).toBe("commit_unreadable");
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM code_proposals").get()).toEqual({ n: 0 });
  });

  it("plans without writing when asked for a dry run", async () => {
    world([repoRoutes()]);

    const response = await POST(request({ siteId: SITE, branch: BRANCH, sha: SHA, dryRun: true }));

    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ dryRun: true, tree: TREE, identity: IDENTITY, proposalId: null, reviewId: null });
    expect(calls.every((call) => call.method === "GET")).toBe(true);
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM code_proposals").get()).toEqual({ n: 0 });
  });

  it("withdraws the proposal it made when the review cannot be frozen", async () => {
    world([repoRoutes()]);
    state.contentFailure = "This site has no webmaster token, so its content cannot be frozen for a review.";

    const response = await POST(request({ siteId: SITE, branch: BRANCH, sha: SHA }));

    expect(response.status).toBe(502);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body.error).toBe("review_failed");
    expect(sqlite.prepare("SELECT status FROM code_proposals").all()).toEqual([{ status: "withdrawn" }]);
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM site_reviews").get()).toEqual({ n: 0 });
  });

  it("does not hand back a ready review that has no frozen content, but supersedes it", async () => {
    world([repoRoutes(), pullRequestRoute()]);
    /* The shape of a row recorded by hand: staged for this very commit, its review `ready`, but
       with nothing frozen behind it. Pressing it would draw nothing, so the route must freeze a
       real review and let the normal supersede retire this one. */
    sqlite
      .prepare(
        `INSERT INTO code_proposals (id, site_id, customer_id, message, branch, url, pull_request, files_json, status, author, created_at,
                                     staged_branch, staged_revision, staged_sha, staged_tree, staged_at)
         VALUES ('hand-row', ?, ?, 'hand', '', '', 0, '[]', 'proposed', 'operator', '2026-12-19T00:00:00Z',
                 ?, ?, ?, ?, '2026-12-19T00:00:00Z')`,
      )
      .run(SITE, CUSTOMER, BRANCH, IDENTITY, SHA, TREE);
    sqlite
      .prepare(
        `INSERT INTO site_reviews (id, site_id, customer_id, status, message, proposal_id, source_json, created_at)
         VALUES ('hand-review', ?, ?, 'ready', 'hand', 'hand-row', ?, '2026-12-19T00:00:00Z')`,
      )
      .run(SITE, CUSTOMER, JSON.stringify({ identity: IDENTITY, base_commit: BASE, tree: TREE }));

    const response = await POST(request({ siteId: SITE, branch: BRANCH, sha: SHA }));

    expect(response.status).toBe(201);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ reused: false });
    expect(body.proposalId).not.toBe("hand-row");
    expect(sqlite.prepare("SELECT status FROM code_proposals WHERE id = 'hand-row'").get()).toEqual({ status: "proposed" });
    expect(sqlite.prepare("SELECT status, superseded_by FROM site_reviews WHERE id = 'hand-review'").get()).toEqual({
      status: "superseded",
      superseded_by: body.reviewId,
    });
    const frozen = sqlite.prepare("SELECT content_digest, content_text FROM site_reviews WHERE id = ?").get(body.reviewId) as Record<string, unknown>;
    expect(frozen.content_digest).toBeTruthy();
    expect(frozen.content_text).toBeTruthy();
  });

  it("reuses the review it already staged for the same commit", async () => {
    world([repoRoutes(), pullRequestRoute()]);
    const first = (await (await POST(request({ siteId: SITE, branch: BRANCH, sha: SHA }))).json()) as Record<string, unknown>;

    const again = await POST(request({ siteId: SITE, branch: BRANCH, sha: SHA }));

    expect(again.status).toBe(200);
    const body = (await again.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ reused: true, proposalId: first.proposalId, reviewId: first.reviewId });
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM code_proposals").get()).toEqual({ n: 1 });
  });

  it("refuses without the operator token, and refuses an unknown field", async () => {
    world([repoRoutes()]);
    expect((await POST(request({ siteId: SITE, branch: BRANCH, sha: SHA }, null))).status).toBe(403);
    const unexpected = await POST(request({ siteId: SITE, branch: BRANCH, sha: SHA, tree: TREE }));
    expect(unexpected.status).toBe(400);
    expect(((await unexpected.json()) as Record<string, unknown>).error).toBe("unexpected_field");
  });
});
