import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => new Map<string, string>());
const state = vi.hoisted(() => ({ database: null as unknown, reviewFailure: null as string | null }));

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
/* The route's job is the record around the review; a refusal to record is injected here. */
vi.mock("@/lib/site-reviews", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/site-reviews")>();
  return {
    ...real,
    recordReview: async (...args: Parameters<typeof real.recordReview>) => {
      if (state.reviewFailure) throw new Error(state.reviewFailure);
      return real.recordReview(...args);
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
const STALE_MAIN = "cce2dc4835e5b1e4f7a3c2d1b0a9f8e7d6c5b4a3";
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

/** The commit, its tree, its base and the repository's main head, as the real Git API answers them. */
function repoRoutes(overrides: { head?: string; tree?: string | null; commit?: number; main?: string } = {}): Route {
  return (call) => {
    const path = decodeURIComponent(call.url.replace("https://api.github.com", ""));
    if (path === `/repos/${REPO}/git/ref/heads/${BRANCH}`) return respond(200, { object: { sha: overrides.head ?? SHA } });
    if (path === `/repos/${REPO}/git/ref/heads/main`) return respond(200, { object: { sha: overrides.main ?? BASE } });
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
  state.reviewFailure = null;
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
    expect(review.content_text).toBeNull();
    expect(review.content_digest).toBeNull();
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

  it("stages a commit whose parent is the repository's current main head", async () => {
    world([repoRoutes({ main: BASE }), pullRequestRoute()]);

    const response = await POST(request({ siteId: SITE, branch: BRANCH, sha: SHA }));

    expect(response.status).toBe(201);
    expect(calls.some((call) => call.url === `https://api.github.com/repos/${REPO}/git/ref/heads/main`)).toBe(true);
    expect((await response.json()) as Record<string, unknown>).toMatchObject({ baseCommit: BASE, reused: false });
  });

  it("refuses a commit whose parent is not main's head, and writes nothing", async () => {
    /* The squash-merge shape: the same tree as main, but on a history main no longer holds. */
    world([repoRoutes({ main: STALE_MAIN })]);

    const response = await POST(request({ siteId: SITE, branch: BRANCH, sha: SHA }));

    expect(response.status).toBe(409);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ error: "stale_base", baseCommit: BASE, main: STALE_MAIN });
    expect(String(body.message)).toContain(`${BASE.slice(0, 12)} vs ${STALE_MAIN.slice(0, 12)}`);
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM code_proposals").get()).toEqual({ n: 0 });
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM site_reviews").get()).toEqual({ n: 0 });
    expect(calls.every((call) => call.method === "GET")).toBe(true);
  });

  it("refuses a stale base on a dry run too", async () => {
    world([repoRoutes({ main: STALE_MAIN })]);

    const response = await POST(request({ siteId: SITE, branch: BRANCH, sha: SHA, dryRun: true }));

    expect(response.status).toBe(409);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ error: "stale_base", baseCommit: BASE, main: STALE_MAIN });
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM code_proposals").get()).toEqual({ n: 0 });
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

  it("withdraws the proposal it made when the review cannot be recorded", async () => {
    world([repoRoutes()]);
    state.reviewFailure = "the review row could not be written";

    const response = await POST(request({ siteId: SITE, branch: BRANCH, sha: SHA }));

    expect(response.status).toBe(502);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body.error).toBe("review_failed");
    expect(sqlite.prepare("SELECT status FROM code_proposals").all()).toEqual([{ status: "withdrawn" }]);
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM site_reviews").get()).toEqual({ n: 0 });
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
