import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => new Map<string, string>());
const state = vi.hoisted(() => ({
  database: null as unknown as import("@/lib/d1").D1Database,
  sqlite: null as unknown as Database.Database,
  stageResult: null as unknown,
  publishResult: null as unknown,
  stageCalls: [] as unknown[],
  publishCalls: [] as unknown[],
  agent: null as unknown,
  sandbox: null as unknown,
  wakeCalls: [] as unknown[],
  retryResult: null as unknown,
  retryCalls: [] as unknown[],
}));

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
vi.mock("@/lib/site-press", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/site-press")>();
  return {
    ...real,
    stageChange: async (...args: unknown[]) => {
      state.stageCalls.push(args);
      return state.stageResult;
    },
    publishChange: async (...args: unknown[]) => {
      state.publishCalls.push(args);
      return state.publishResult;
    },
    retryPublish: async (...args: unknown[]) => {
      state.retryCalls.push(args);
      return state.retryResult;
    },
  };
});
vi.mock("@/lib/site-agent-api", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/site-agent-api")>();
  return {
    ...real,
    readSiteAgent: async () => state.agent,
    wakeSandbox: async (agent: unknown) => {
      state.wakeCalls.push(agent);
    },
    readSandbox: async () => state.sandbox,
  };
});

import { POST } from "@/app/api/ops/site-publish/route";
import { markStaged } from "@/lib/code-proposals";
import { retryableFailedPublish } from "@/lib/site-press";
import { readSiteForCustomer } from "@/lib/sites";
import { seedTenant, testDatabase } from "./fixtures/fake-d1";

const OPS = "ops-token-fixture";
const IDENTITY = "rev-1111222233334444";
const AGENT = {
  siteId: "site-a",
  workspaceId: "site-a",
  baseUrl: "https://workspace.test",
  token: "workspace-token",
  conversationId: 1,
};

function request(body: unknown, token: string | null = OPS): Request {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token !== null) headers.authorization = `Bearer ${token}`;
  return new Request("https://platform.test/api/ops/site-publish", { method: "POST", headers, body: JSON.stringify(body) });
}

function world(): void {
  const { database, sqlite } = testDatabase();
  seedTenant(sqlite, "tenant-a");
  sqlite
    .prepare(
      "INSERT INTO sites (id, customer_id, name, url, status, provider, code_repo) VALUES ('site-a', 'tenant-a', 'Fixture', 'https://a.example.com', 'ready', 'emdash', NULL)",
    )
    .run();
  state.database = database;
  state.sqlite = sqlite;
  state.stageResult = null;
  state.publishResult = null;
  state.stageCalls = [];
  state.publishCalls = [];
  state.agent = AGENT;
  state.sandbox = { state: "ready" };
  state.wakeCalls = [];
  state.retryResult = null;
  state.retryCalls = [];
}

function failedOperation(input: {
  id?: string;
  kind?: string;
  proposalId?: string | null;
  reviewId?: string | null;
  status?: string;
  steps?: unknown[];
  createdAt?: string;
  error?: string;
} = {}): void {
  state.sqlite!
    .prepare(
      `INSERT INTO publish_operations (id, site_id, customer_id, kind, proposal_id, review_id, status, steps_json, error, requested_by, created_at, finished_at)
       VALUES (?, 'site-a', 'tenant-a', ?, ?, ?, ?, ?, ?, 'owner', ?, ?)`,
    )
    .run(
      input.id ?? "op-failed",
      input.kind ?? "publish",
      input.proposalId ?? "prop-1",
      input.reviewId ?? "review-1",
      input.status ?? "failed",
      JSON.stringify(
        input.steps ?? [
          { name: "swap", status: "failed", attempt: 1, detail: "the front upload was refused (HTTP 503)", outcome: null, retryable: true, updatedAt: null },
        ],
      ),
      input.error ?? "the front upload was refused (HTTP 503)",
      input.createdAt ?? "2026-12-14T10:00:00Z",
      "2026-12-14T10:01:00Z",
    );
}

function succeededRelease(createdAt: string): void {
  state.sqlite!
    .prepare(
      "INSERT INTO site_releases (id, site_id, proposal_id, repo, branch, sha, state, requested_by, created_at, finished_at, kind, source) VALUES ('rel-ok', 'site-a', NULL, 'owner/site', 'main', ?, 'succeeded', 'owner', ?, ?, 'release', 'container')",
    )
    .run("a".repeat(40), createdAt, createdAt);
}

async function change(options: { staged?: boolean } = {}) {
  const { createProposal } = await import("@/lib/code-proposals");
  const created = await createProposal(state.database, {
    site_id: "site-a",
    customer_id: "tenant-a",
    message: "A source change",
    branch: "",
    url: "",
    pull_request: false,
    files: [{ path: "src/Header.astro", find: "", replace: "- gap: 14px;\n+ gap: 12px;" }],
    preview: { html: [] },
    revision: { identity: IDENTITY, state: "prepared", baseCommit: "db6e951", manifest: [], manifestTotal: 0, error: null, preparedAt: null },
    author: "owner",
  });
  if (options.staged) {
    await markStaged(state.database, created.id, {
      branch: "change/rev-1111222233334444",
      revision: IDENTITY,
      sha: "sha-1",
      tree: "tree-1",
    });
  }
  return created;
}

async function storedReview(proposalId: string, status: "ready" | "preparing" = "ready"): Promise<string> {
  const { recordReview } = await import("@/lib/site-reviews");
  const site = (await readSiteForCustomer(state.database, "tenant-a", "site-a"))!;
  const review = await recordReview(state.database, site, {
    message: "A source change",
    proposalId,
    identity: IDENTITY,
    baseCommit: "db6e951",
    author: "owner",
  });
  if (status !== "ready") {
    state.sqlite.prepare("UPDATE site_reviews SET status = ? WHERE id = ?").run(status, review.id);
  }
  return review.id;
}

beforeEach(() => {
  env.clear();
  env.set("OPS_TOKEN", OPS);
  world();
});
afterEach(() => vi.restoreAllMocks());

describe("POST /api/ops/site-publish", () => {
  it("refuses a missing or wrong ops token", async () => {
    expect((await POST(request({ customerId: "tenant-a", siteId: "site-a" }, null))).status).toBe(403);
    expect((await POST(request({ customerId: "tenant-a", siteId: "site-a" }, "wrong"))).status).toBe(403);
  });

  it("answers 404 for a site that is not that customer's", async () => {
    expect((await POST(request({ customerId: "tenant-b", siteId: "site-a" }))).status).toBe(404);
  });

  it("answers nothing-waiting when there is no change waiting", async () => {
    const answer = await POST(request({ customerId: "tenant-a", siteId: "site-a" }));
    expect(answer.status).toBe(200);
    expect(await answer.json()).toEqual({ step: "nothing-waiting" });
    expect(state.stageCalls).toEqual([]);
    expect(state.publishCalls).toEqual([]);
  });

  it("wakes a sleeping workspace and answers waking without pressing", async () => {
    const proposal = await change();
    await storedReview(proposal.id);
    for (const sleeping of ["absent", "starting", "failed"] as const) {
      state.sandbox = { state: sleeping };
      state.wakeCalls = [];
      const answer = await POST(request({ customerId: "tenant-a", siteId: "site-a" }));
      expect(answer.status).toBe(200);
      expect(await answer.json()).toEqual({ step: "waking", state: sleeping });
      expect(state.wakeCalls).toEqual([AGENT]);
      expect(state.stageCalls).toEqual([]);
      expect(state.publishCalls).toEqual([]);
    }
  });

  it("answers 409 when the site has no workspace", async () => {
    await change();
    state.agent = null;
    const answer = await POST(request({ customerId: "tenant-a", siteId: "site-a" }));
    expect(answer.status).toBe(409);
    expect(await answer.json()).toEqual({ error: "the site has no workspace" });
    expect(state.wakeCalls).toEqual([]);
    expect(state.stageCalls).toEqual([]);
    expect(state.publishCalls).toEqual([]);
  });

  it("makes the stage press with the ready review id and answers staged", async () => {
    const proposal = await change();
    const reviewId = await storedReview(proposal.id);
    state.stageResult = {
      ok: true,
      proposalId: proposal.id,
      staged: { branch: "change/rev-1111222233334444", revision: IDENTITY, sha: "sha-1", tree: "tree-1", at: null },
      revision: IDENTITY,
    };

    const answer = await POST(request({ customerId: "tenant-a", siteId: "site-a" }));
    expect(answer.status).toBe(200);
    expect(await answer.json()).toEqual({ step: "staged", proposalId: proposal.id, revision: IDENTITY });
    expect(state.publishCalls).toEqual([]);
    expect(state.stageCalls).toHaveLength(1);
    const [database, site, proposalId, passedReviewId, author] = state.stageCalls[0] as [unknown, { id: string }, string, string | null, string];
    expect(database).toBe(state.database);
    expect(site.id).toBe("site-a");
    expect(proposalId).toBe(proposal.id);
    expect(passedReviewId).toBe(reviewId);
    expect(author).toBe("weareheadless");
  });

  it("answers preparing for a publish press whose stored review is still preparing", async () => {
    const proposal = await change({ staged: true });
    const reviewId = await storedReview(proposal.id, "preparing");

    const answer = await POST(request({ customerId: "tenant-a", siteId: "site-a" }));
    expect(answer.status).toBe(200);
    expect(await answer.json()).toEqual({ step: "preparing", reviewId });
    expect(state.publishCalls).toEqual([]);
    expect(state.stageCalls).toEqual([]);
  });

  it("makes the publish press with the ready review id and answers publishing", async () => {
    const proposal = await change({ staged: true });
    const reviewId = await storedReview(proposal.id);
    state.publishResult = { ok: true, proposalId: proposal.id, reviewId, operationId: "op-1" };

    const answer = await POST(request({ customerId: "tenant-a", siteId: "site-a" }));
    expect(answer.status).toBe(200);
    expect(await answer.json()).toEqual({ step: "publishing", proposalId: proposal.id, reviewId, operationId: "op-1" });
    expect(state.stageCalls).toEqual([]);
    expect(state.publishCalls).toHaveLength(1);
    const [database, site, proposalId, passedReviewId, author] = state.publishCalls[0] as [unknown, { id: string }, string, string | null, string];
    expect(database).toBe(state.database);
    expect(site.id).toBe("site-a");
    expect(proposalId).toBe(proposal.id);
    expect(passedReviewId).toBe(reviewId);
    expect(author).toBe("weareheadless");
  });

  it("retries a failed retryable publish operation when no change is waiting", async () => {
    failedOperation({ proposalId: "prop-1", reviewId: "rev-1" });
    state.retryResult = { ok: true, proposalId: "prop-1", reviewId: "rev-1", operationId: "op-failed" };

    const answer = await POST(request({ customerId: "tenant-a", siteId: "site-a" }));
    expect(answer.status).toBe(200);
    expect(await answer.json()).toEqual({ step: "retrying", operationId: "op-failed" });
    expect(state.wakeCalls).toEqual([AGENT]);
    expect(state.retryCalls).toHaveLength(1);
    const [database, site, proposalId, reviewId, author] = state.retryCalls[0] as [
      unknown,
      { id: string },
      string | null,
      string | null,
      string,
    ];
    expect(database).toBe(state.database);
    expect(site.id).toBe("site-a");
    expect(proposalId).toBe("prop-1");
    expect(reviewId).toBe("rev-1");
    expect(author).toBe("weareheadless");
    expect(state.stageCalls).toEqual([]);
    expect(state.publishCalls).toEqual([]);
  });

  it("does not offer or run a retry for a failed retryable rollback", async () => {
    failedOperation({ kind: "rollback", proposalId: null, reviewId: null });

    expect(await retryableFailedPublish(state.database, "site-a")).toBeNull();
    const answer = await POST(request({ customerId: "tenant-a", siteId: "site-a" }));
    expect(answer.status).toBe(200);
    expect(await answer.json()).toEqual({ step: "nothing-waiting" });
    expect(state.retryCalls).toEqual([]);
    expect(state.wakeCalls).toEqual([]);
  });

  it("answers nothing-waiting when the failed publish is not retryable", async () => {
    failedOperation({
      steps: [{ name: "code:dispatch", status: "failed", attempt: 1, detail: "422", outcome: null, retryable: false, updatedAt: null }],
    });

    const answer = await POST(request({ customerId: "tenant-a", siteId: "site-a" }));
    expect(answer.status).toBe(200);
    expect(await answer.json()).toEqual({ step: "nothing-waiting" });
    expect(state.retryCalls).toEqual([]);
    expect(state.wakeCalls).toEqual([]);
  });

  it("answers nothing-waiting when a newer release succeeded after the failed operation", async () => {
    failedOperation({ createdAt: "2026-12-14T10:00:00Z" });
    succeededRelease("2026-12-14T10:05:00Z");

    const answer = await POST(request({ customerId: "tenant-a", siteId: "site-a" }));
    expect(answer.status).toBe(200);
    expect(await answer.json()).toEqual({ step: "nothing-waiting" });
    expect(state.retryCalls).toEqual([]);
    expect(state.wakeCalls).toEqual([]);
  });

  it("answers 409 with the refusal sentence from either press", async () => {
    const proposal = await change();
    await storedReview(proposal.id);
    state.stageResult = {
      refused: "That review is not this change's preview, so nothing was committed. Reload the workspace and look at the change that is waiting now.",
      where: "editor",
    };

    let answer = await POST(request({ customerId: "tenant-a", siteId: "site-a" }));
    expect(answer.status).toBe(409);
    expect(await answer.json()).toEqual({
      error: "That review is not this change's preview, so nothing was committed. Reload the workspace and look at the change that is waiting now.",
    });

    const staged = await change({ staged: true });
    const stagedReview = await storedReview(staged.id);
    state.publishResult = {
      refused: "That review has already been published or replaced, so nothing was published. Look at the change that is waiting now.",
      where: "editor",
      inQuery: true,
    };
    answer = await POST(request({ customerId: "tenant-a", siteId: "site-a" }));
    expect(answer.status).toBe(409);
    expect(await answer.json()).toEqual({
      error: "That review has already been published or replaced, so nothing was published. Look at the change that is waiting now.",
    });
    void stagedReview;
  });
});
