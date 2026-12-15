import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ReleaseJournal } from "@/lib/site-release";
import type { CodeProposal } from "@/lib/code-proposals";
import type { SiteRow } from "@/lib/sites";
import { readRelease, refreshRelease, startRelease, type ReleaseStepResult } from "@/lib/site-release";
import { claimReview, freezeReview, readReview } from "@/lib/site-reviews";
import { seedTenant, testDatabase } from "./fixtures/fake-d1";

/**
 * Safety boundaries around an uncertain release dispatch and release-triggered settlement:
 * a maybe-sent workflow dispatch is never resent on a missing/failed/ambiguous run lookup, a
 * terminal build settles only the operation linked by exact release_id, and a mixed review is
 * not settled until its linked operation has finished writing content.
 */

const site = {
  id: "site-a",
  customer_id: "tenant-a",
  url: "https://fixture.invalid",
  status: "ready",
  provider: "wix",
  code_repo: "weareheadless/fixture-site",
} as unknown as SiteRow;

const proposal = {
  id: "proposal-1",
  site_id: "site-a",
  customer_id: "tenant-a",
  message: "Set the line under the name wider",
  branch: "webmaster/set-the-line-wider-abc",
  url: "https://github.com/weareheadless/fixture-site/pull/7",
  pull_request: true,
  files: [{ path: "src/components/Header.astro", find: "letter-spacing: 0.3em", replace: "letter-spacing: 0.4em" }],
  preview: null,
  status: "proposed",
  author: null,
  created_at: "2026-12-14T00:00:00Z",
} as CodeProposal;

type Answer = { status: number; body?: unknown };
let answers: Answer[] = [];
let fetchCalls: { url: string; method: string; body: unknown }[] = [];

function answer(status: number, body?: unknown): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function world() {
  const { database, sqlite } = testDatabase();
  seedTenant(sqlite, "tenant-a");
  sqlite
    .prepare("INSERT INTO sites (id, customer_id, url, status, provider, code_repo) VALUES ('site-a', 'tenant-a', 'https://fixture.invalid', 'ready', 'wix', 'weareheadless/fixture-site')")
    .run();
  sqlite
    .prepare(
      "INSERT INTO code_proposals (id, site_id, customer_id, message, branch, url, pull_request, files_json, status, created_at) VALUES ('proposal-1', 'site-a', 'tenant-a', ?, ?, ?, 1, ?, 'proposed', ?)",
    )
    .run(proposal.message, proposal.branch, proposal.url, JSON.stringify(proposal.files), proposal.created_at);
  return { database, sqlite };
}

type JournalStep = { status: string; outcome?: Record<string, unknown> | null; detail?: string | null; retryable?: boolean };

function memoryJournal(initial: Record<string, JournalStep> = {}) {
  const steps = new Map<string, JournalStep>(Object.entries(initial));
  const journal: ReleaseJournal = {
    async read(name) {
      const step = steps.get(name);
      return step ? { ...step } : null;
    },
    async begin(name) {
      steps.set(name, { status: "running", outcome: null, detail: null, retryable: true });
    },
    async finish(name, result: ReleaseStepResult) {
      steps.set(name, {
        status: result.status,
        outcome: result.outcome ?? null,
        detail: result.detail ?? null,
        retryable: result.retryable ?? true,
      });
    },
  };
  return { journal, steps };
}

function mergeDone(): Record<string, JournalStep> {
  return {
    "code:workflow": { status: "succeeded" },
    "code:merge": { status: "succeeded", outcome: { sha: "merged-sha", merged: true } },
  };
}

function releaseRow(
  sqlite: ReturnType<typeof testDatabase>["sqlite"],
  input: { id: string; sha: string; reviewId?: string | null; proposalId?: string | null; state?: string },
) {
  sqlite
    .prepare(
      "INSERT INTO site_releases (id, site_id, proposal_id, repo, branch, sha, state, requested_by, created_at, review_id) VALUES (?, 'site-a', ?, 'weareheadless/fixture-site', 'webmaster/branch', ?, ?, 'operator', '2026-12-14T00:00:00Z', ?)",
    )
    .run(input.id, input.proposalId ?? "proposal-1", input.sha, input.state ?? "dispatched", input.reviewId ?? null);
}

async function claimedReview(
  database: ReturnType<typeof testDatabase>["database"],
  input: { identity: string; proposalId?: string | null; changeId?: string | null },
) {
  const review = await freezeReview(database, site, {
    message: proposal.message,
    proposalId: input.proposalId ?? null,
    changeId: input.changeId ?? null,
    identity: input.identity,
    author: "owner",
    content: { contract: "content-v1", digest: "", body: { settings: { title: "Fixture" }, menus: {}, entries: {} } },
  });
  expect(await claimReview(database, "site-a", review.id)).toBe(true);
  return review;
}

function insertPending(sqlite: ReturnType<typeof testDatabase>["sqlite"], id: string, status: string, calls = 1) {
  const callsJson = JSON.stringify(Array.from({ length: calls }, () => ({ tool: "content_update", args: {} })));
  sqlite
    .prepare(
      "INSERT INTO pending_changes (id, site_id, customer_id, message, calls_json, status, author, created_at) VALUES (?, 'site-a', 'tenant-a', 'Change the words', ?, ?, 'owner', '2026-12-14T00:00:00Z')",
    )
    .run(id, callsJson, status);
}

function insertOperation(
  sqlite: ReturnType<typeof testDatabase>["sqlite"],
  input: {
    id: string;
    reviewId?: string | null;
    changeId?: string | null;
    proposalId?: string | null;
    releaseId?: string | null;
    status?: string;
    steps?: unknown[];
    error?: string | null;
    finishedAt?: string | null;
  },
) {
  sqlite
    .prepare(
      `INSERT INTO publish_operations
        (id, site_id, customer_id, review_id, change_id, proposal_id, release_id, status, steps_json, error, requested_by, created_at, finished_at)
       VALUES (?, 'site-a', 'tenant-a', ?, ?, ?, ?, ?, ?, ?, 'owner', '2026-12-14T00:00:00Z', ?)`,
    )
    .run(
      input.id,
      input.reviewId ?? null,
      input.changeId ?? null,
      input.proposalId ?? null,
      input.releaseId ?? null,
      input.status ?? "running",
      JSON.stringify(input.steps ?? []),
      input.error ?? null,
      input.finishedAt ?? null,
    );
}

beforeEach(() => {
  answers = [];
  fetchCalls = [];
  process.env.GITHUB_CODE_TOKEN = "test-token";
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      fetchCalls.push({ url, method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : null });
      const next = answers.shift();
      if (!next) throw new Error(`unexpected request: ${url}`);
      return answer(next.status, next.body);
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.GITHUB_CODE_TOKEN;
});

describe("uncertain dispatch reconciliation", () => {
  for (const status of ["running", "uncertain"]) {
    it(`fails closed without resending when a ${status} dispatch's runs lookup finds nothing`, async () => {
      const { database } = world();
      const { journal, steps } = memoryJournal({
        ...mergeDone(),
        "code:dispatch": { status },
      });
      answers = [{ status: 200, body: { workflow_runs: [] } }];

      const result = await startRelease(database, site, proposal, "operator", null, journal);

      expect(result.release).toBeNull();
      expect(result.error).toContain("listed no run");
      expect(fetchCalls.map((call) => `${call.method} ${call.url.replace("https://api.github.com", "")}`)).toEqual([
        "GET /repos/weareheadless/fixture-site/actions/runs?head_sha=merged-sha&per_page=5",
      ]);
      expect(steps.get("code:dispatch")?.status).toBe("uncertain");
    });
  }

  it("fails closed without resending when the runs lookup itself fails", async () => {
    const { database } = world();
    const { journal } = memoryJournal({
      ...mergeDone(),
      "code:dispatch": { status: "uncertain" },
    });
    answers = [{ status: 502, body: { message: "bad gateway" } }];

    const result = await startRelease(database, site, proposal, "operator", null, journal);

    expect(result.release).toBeNull();
    expect(result.error).toContain("could not be confirmed (502)");
    expect(fetchCalls.some((call) => call.method === "POST")).toBe(false);
    expect((await database.prepare("SELECT COUNT(*) AS n FROM site_releases").first<{ n: number }>())?.n).toBe(0);
  });

  it("fails closed without resending when the runs lookup throws", async () => {
    const { database } = world();
    const { journal } = memoryJournal({
      ...mergeDone(),
      "code:dispatch": { status: "running" },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("network down");
      }),
    );

    const result = await startRelease(database, site, proposal, "operator", null, journal);

    expect(result.release).toBeNull();
    expect(result.error).toContain("could not be confirmed (network down)");
  });

  it("reconciles only an exact, provably same run and never resends", async () => {
    const { database } = world();
    const { journal, steps } = memoryJournal({
      ...mergeDone(),
      "code:dispatch": { status: "uncertain" },
    });
    answers = [
      {
        status: 200,
        body: {
          workflow_runs: [
            { id: 12, status: "in_progress", conclusion: null, html_url: "https://github.com/run/12", head_sha: "merged-sha" },
          ],
        },
      },
    ];

    const result = await startRelease(database, site, proposal, "operator", null, journal);

    expect(result.error).toBeNull();
    expect(result.release).toMatchObject({ runId: "12", runUrl: "https://github.com/run/12", sha: "merged-sha" });
    expect(fetchCalls.some((call) => call.method === "POST")).toBe(false);
    expect(steps.get("code:dispatch")).toMatchObject({
      status: "succeeded",
      outcome: { runId: "12", runUrl: "https://github.com/run/12", reconciled: true },
    });
  });

  it("does not reconcile a prefix-only match, another workflow, a push run, or multiple runs", async () => {
    const candidates: unknown[][] = [
      [{ id: 1, status: "in_progress", conclusion: null, html_url: "https://github.com/run/1", head_sha: "merged" }],
      [{ id: 2, status: "in_progress", conclusion: null, html_url: "https://github.com/run/2", head_sha: "merged-sha", path: ".github/workflows/other.yml" }],
      [{ id: 3, status: "in_progress", conclusion: null, html_url: "https://github.com/run/3", head_sha: "merged-sha", event: "push" }],
      [
        { id: 4, status: "in_progress", conclusion: null, html_url: "https://github.com/run/4", head_sha: "merged-sha" },
        { id: 5, status: "queued", conclusion: null, html_url: "https://github.com/run/5", head_sha: "merged-sha" },
      ],
    ];
    for (const runs of candidates) {
      const { database } = world();
      const { journal } = memoryJournal({ ...mergeDone(), "code:dispatch": { status: "uncertain" } });
      fetchCalls = [];
      answers = [{ status: 200, body: { workflow_runs: runs } }];
      const result = await startRelease(database, site, proposal, "operator", null, journal);
      expect(result.release).toBeNull();
      expect(result.error).toContain("could not be confirmed");
      expect(fetchCalls.some((call) => call.method === "POST")).toBe(false);
    }
  });

  it("does not resend a 5xx dispatch on a failed runs lookup, and reconciles it later when the same run appears", async () => {
    const { database } = world();
    const { journal, steps } = memoryJournal({ "code:workflow": { status: "succeeded" } });
    // First attempt: merge succeeds, dispatch answers 500 (may have been accepted).
    answers = [
      { status: 200, body: { sha: "merged-sha" } },
      { status: 500, body: { message: "dispatch unavailable" } },
    ];
    const first = await startRelease(database, site, proposal, "operator", null, journal);
    expect(first.release).toBeNull();
    expect(first.error).toContain("could not be started (500)");
    expect(steps.get("code:dispatch")).toMatchObject({ status: "failed", outcome: { httpStatus: 500 }, retryable: true });
    expect(fetchCalls.filter((call) => call.method === "POST")).toHaveLength(1);

    // Retry while the runs lookup fails: no second dispatch is sent.
    fetchCalls = [];
    answers = [{ status: 503, body: { message: "runs unavailable" } }];
    const second = await startRelease(database, site, proposal, "operator", null, journal);
    expect(second.release).toBeNull();
    expect(second.error).toContain("could not be confirmed (503)");
    expect(fetchCalls.some((call) => call.method === "POST")).toBe(false);
    expect(steps.get("code:dispatch")?.status).toBe("uncertain");

    // Retry once the run is listed: reconcile it without dispatching again.
    fetchCalls = [];
    answers = [
      {
        status: 200,
        body: {
          workflow_runs: [
            { id: 77, status: "queued", conclusion: null, html_url: "https://github.com/run/77", head_sha: "merged-sha" },
          ],
        },
      },
    ];
    const third = await startRelease(database, site, proposal, "operator", null, journal);
    expect(third.error).toBeNull();
    expect(third.release?.runId).toBe("77");
    expect(fetchCalls.some((call) => call.method === "POST")).toBe(false);
  });

  it("still resends a 4xx dispatch, which definitely did not create a run", async () => {
    const { database } = world();
    const { journal } = memoryJournal({
      ...mergeDone(),
      "code:dispatch": { status: "failed", outcome: { httpStatus: 422 }, retryable: false },
    });
    answers = [{ status: 204 }];

    const result = await startRelease(database, site, proposal, "operator", null, journal);

    expect(result.error).toBeNull();
    expect(result.release?.state).toBe("dispatched");
    expect(fetchCalls.map((call) => `${call.method} ${call.url.replace("https://api.github.com", "")}`)).toEqual([
      "POST /repos/weareheadless/fixture-site/actions/workflows/build.yml/dispatches",
    ]);
  });
});

describe("exact release_id operation settlement", () => {
  it("does not settle a newer operation that only shares the release's review id", async () => {
    const { database, sqlite } = world();
    const review = await claimedReview(database, { identity: "rev-1", proposalId: "proposal-1" });
    releaseRow(sqlite, { id: "release-1", sha: "merged-sha", reviewId: review.id });
    insertOperation(sqlite, {
      id: "operation-other",
      reviewId: review.id,
      proposalId: "proposal-1",
      releaseId: null,
      status: "failed",
      error: "earlier failure",
      finishedAt: "2026-12-14T00:01:00Z",
    });
    const release = (await readRelease(database, "release-1"))!;
    answers = [
      { status: 200, body: { workflow_runs: [{ id: 99, status: "completed", conclusion: "success", html_url: "https://github.com/run/99", head_sha: "merged-sha" }] } },
    ];

    await refreshRelease(database, release);

    const op = await database.prepare("SELECT status, error, finished_at FROM publish_operations WHERE id = 'operation-other'").first<{
      status: string;
      error: string | null;
      finished_at: string | null;
    }>();
    expect(op).toEqual({ status: "failed", error: "earlier failure", finished_at: "2026-12-14T00:01:00Z" });
    // The legacy release still settles the review it claimed.
    expect((await readReview(database, review.id))?.status).toBe("published");
  });

  it("settles the operation linked by exact release_id and preserves a legacy release with no operation", async () => {
    const { database, sqlite } = world();
    const legacy = await claimedReview(database, { identity: "rev-legacy", proposalId: "proposal-1" });
    releaseRow(sqlite, { id: "release-legacy", sha: "merged-sha", reviewId: legacy.id });
    answers = [
      { status: 200, body: { workflow_runs: [{ id: 10, status: "completed", conclusion: "success", html_url: "https://github.com/run/10", head_sha: "merged-sha" }] } },
    ];
    await refreshRelease(database, (await readRelease(database, "release-legacy"))!);
    expect((await readReview(database, legacy.id))?.status).toBe("published");

    const linked = await claimedReview(database, { identity: "rev-linked", proposalId: "proposal-1" });
    releaseRow(sqlite, { id: "release-linked", sha: "merged-sha-2", reviewId: linked.id });
    insertOperation(sqlite, {
      id: "operation-linked",
      reviewId: linked.id,
      proposalId: "proposal-1",
      releaseId: "release-linked",
      status: "running",
      steps: [{ name: "code:release", status: "succeeded" }],
    });
    answers = [
      { status: 200, body: { workflow_runs: [{ id: 11, status: "completed", conclusion: "success", html_url: "https://github.com/run/11", head_sha: "merged-sha-2" }] } },
    ];
    await refreshRelease(database, (await readRelease(database, "release-linked"))!);

    const op = await database.prepare("SELECT status, finished_at FROM publish_operations WHERE id = 'operation-linked'").first<{
      status: string;
      finished_at: string | null;
    }>();
    expect(op?.status).toBe("succeeded");
    expect(op?.finished_at).not.toBeNull();
    expect((await readReview(database, linked.id))?.status).toBe("published");
  });
});

describe("mixed review settlement waits for content writing", () => {
  it("does not settle a mixed review or its operation while content writing has not started", async () => {
    const { database, sqlite } = world();
    const review = await claimedReview(database, { identity: "rev-mixed", proposalId: "proposal-1", changeId: "change-1" });
    insertPending(sqlite, "change-1", "pending");
    releaseRow(sqlite, { id: "release-mixed", sha: "merged-sha", reviewId: review.id });
    insertOperation(sqlite, {
      id: "operation-mixed",
      reviewId: review.id,
      changeId: "change-1",
      proposalId: "proposal-1",
      releaseId: "release-mixed",
      status: "running",
      steps: [
        { name: "content:preflight", status: "succeeded" },
        { name: "code:release", status: "succeeded" },
      ],
    });
    answers = [
      { status: 200, body: { workflow_runs: [{ id: 99, status: "completed", conclusion: "success", html_url: "https://github.com/run/99", head_sha: "merged-sha" }] } },
    ];

    await refreshRelease(database, (await readRelease(database, "release-mixed"))!);

    expect((await readReview(database, review.id))?.status).toBe("publishing");
    const op = await database.prepare("SELECT status, finished_at FROM publish_operations WHERE id = 'operation-mixed'").first<{
      status: string;
      finished_at: string | null;
    }>();
    expect(op).toEqual({ status: "running", finished_at: null });
  });

  it("leaves a mixed review publishing while its content call is still running", async () => {
    const { database, sqlite } = world();
    const review = await claimedReview(database, { identity: "rev-mixed-running", proposalId: "proposal-1", changeId: "change-running" });
    insertPending(sqlite, "change-running", "pending", 2);
    releaseRow(sqlite, { id: "release-running", sha: "merged-sha", reviewId: review.id });
    insertOperation(sqlite, {
      id: "operation-running",
      reviewId: review.id,
      changeId: "change-running",
      proposalId: "proposal-1",
      releaseId: "release-running",
      status: "running",
      steps: [
        { name: "content:preflight", status: "succeeded" },
        { name: "content:call:0", status: "succeeded" },
        { name: "content:call:1", status: "running" },
      ],
    });
    answers = [
      { status: 200, body: { workflow_runs: [{ id: 99, status: "completed", conclusion: "success", html_url: "https://github.com/run/99", head_sha: "merged-sha" }] } },
    ];

    await refreshRelease(database, (await readRelease(database, "release-running"))!);

    expect((await readReview(database, review.id))?.status).toBe("publishing");
  });

  it("settles the mixed review once content writing is complete, and keeps a content failure from becoming published", async () => {
    const { database, sqlite } = world();
    const done = await claimedReview(database, { identity: "rev-mixed-done", proposalId: "proposal-1", changeId: "change-done" });
    insertPending(sqlite, "change-done", "applied");
    releaseRow(sqlite, { id: "release-done", sha: "merged-sha", reviewId: done.id });
    insertOperation(sqlite, {
      id: "operation-done",
      reviewId: done.id,
      changeId: "change-done",
      proposalId: "proposal-1",
      releaseId: "release-done",
      status: "running",
      steps: [
        { name: "content:preflight", status: "succeeded" },
        { name: "content:call:0", status: "succeeded" },
      ],
    });
    answers = [
      { status: 200, body: { workflow_runs: [{ id: 99, status: "completed", conclusion: "success", html_url: "https://github.com/run/99", head_sha: "merged-sha" }] } },
    ];
    await refreshRelease(database, (await readRelease(database, "release-done"))!);
    expect((await readReview(database, done.id))?.status).toBe("published");

    const failedContent = await claimedReview(database, { identity: "rev-mixed-failed", proposalId: "proposal-1", changeId: "change-failed" });
    insertPending(sqlite, "change-failed", "pending");
    releaseRow(sqlite, { id: "release-failed-content", sha: "merged-sha-2", reviewId: failedContent.id });
    insertOperation(sqlite, {
      id: "operation-failed-content",
      reviewId: failedContent.id,
      changeId: "change-failed",
      proposalId: "proposal-1",
      releaseId: "release-failed-content",
      status: "running",
      steps: [
        { name: "content:preflight", status: "succeeded" },
        { name: "content:call:0", status: "uncertain" },
      ],
    });
    answers = [
      { status: 200, body: { workflow_runs: [{ id: 100, status: "completed", conclusion: "success", html_url: "https://github.com/run/100", head_sha: "merged-sha-2" }] } },
    ];
    await refreshRelease(database, (await readRelease(database, "release-failed-content"))!);

    const settled = (await readReview(database, failedContent.id))!;
    expect(settled.status).toBe("failed");
    expect(settled.error).toContain("content changes did not finish");
    const op = await database.prepare("SELECT status, error FROM publish_operations WHERE id = 'operation-failed-content'").first<{
      status: string;
      error: string | null;
    }>();
    expect(op?.status).toBe("partial");
    expect(op?.error).toContain("content changes did not finish");
  });
});

describe("mixed review settlement after a failed build", () => {
  it("does not settle the mixed review when the build fails before content writing starts", async () => {
    const { database, sqlite } = world();
    const review = await claimedReview(database, { identity: "rev-mixed-fail-early", proposalId: "proposal-1", changeId: "change-fail-early" });
    insertPending(sqlite, "change-fail-early", "pending");
    releaseRow(sqlite, { id: "release-fail-early", sha: "merged-sha", reviewId: review.id });
    insertOperation(sqlite, {
      id: "operation-fail-early",
      reviewId: review.id,
      changeId: "change-fail-early",
      proposalId: "proposal-1",
      releaseId: "release-fail-early",
      status: "running",
      steps: [{ name: "content:preflight", status: "succeeded" }],
    });
    answers = [
      { status: 200, body: { workflow_runs: [{ id: 99, status: "completed", conclusion: "failure", html_url: "https://github.com/run/99", head_sha: "merged-sha" }] } },
      { status: 200, body: { jobs: [{ steps: [{ name: "Publish on Wix", conclusion: "failure" }] }] } },
    ];

    await refreshRelease(database, (await readRelease(database, "release-fail-early"))!);

    expect((await readReview(database, review.id))?.status).toBe("publishing");
    const op = await database.prepare("SELECT status, finished_at FROM publish_operations WHERE id = 'operation-fail-early'").first<{
      status: string;
      finished_at: string | null;
    }>();
    expect(op).toEqual({ status: "running", finished_at: null });
  });
});

describe("mixed review without an exact release_id link", () => {
  it("does not fall back to settling an operation by review id and leaves the mixed review publishing", async () => {
    const { database, sqlite } = world();
    const review = await claimedReview(database, { identity: "rev-mixed-unlinked", proposalId: "proposal-1", changeId: "change-unlinked" });
    insertPending(sqlite, "change-unlinked", "pending");
    releaseRow(sqlite, { id: "release-unlinked", sha: "merged-sha", reviewId: review.id });
    insertOperation(sqlite, {
      id: "operation-unlinked",
      reviewId: review.id,
      changeId: "change-unlinked",
      proposalId: "proposal-1",
      releaseId: null,
      status: "running",
      steps: [{ name: "content:preflight", status: "succeeded" }],
    });
    answers = [
      { status: 200, body: { workflow_runs: [{ id: 99, status: "completed", conclusion: "success", html_url: "https://github.com/run/99", head_sha: "merged-sha" }] } },
    ];

    await refreshRelease(database, (await readRelease(database, "release-unlinked"))!);

    expect((await readReview(database, review.id))?.status).toBe("publishing");
    const op = await database.prepare("SELECT status, finished_at FROM publish_operations WHERE id = 'operation-unlinked'").first<{
      status: string;
      finished_at: string | null;
    }>();
    expect(op).toEqual({ status: "running", finished_at: null });
  });

describe("rollback operation settlement", () => {
  it("settles a rollback operation by exact release_id when its build is verified live", async () => {
    const { database, sqlite } = world();
    releaseRow(sqlite, { id: "rollback-ok", sha: "rollback-sha", reviewId: null, state: "dispatched" });
    sqlite.prepare("UPDATE site_releases SET kind = 'rollback', restores = 'rel-old', proposal_id = NULL WHERE id = 'rollback-ok'").run();
    insertOperation(sqlite, {
      id: "operation-rollback-ok",
      releaseId: "rollback-ok",
      status: "running",
      steps: [{ name: "rollback:dispatch", status: "succeeded" }],
    });
    sqlite.prepare("UPDATE publish_operations SET kind = 'rollback', rollback_target_id = 'rel-old' WHERE id = 'operation-rollback-ok'").run();
    answers = [
      { status: 200, body: { workflow_runs: [{ id: 31, status: "completed", conclusion: "success", html_url: "https://github.com/run/31", head_sha: "rollback-sha" }] } },
    ];

    await refreshRelease(database, (await readRelease(database, "rollback-ok"))!);

    const op = await database
      .prepare("SELECT status, error, finished_at FROM publish_operations WHERE id = 'operation-rollback-ok'")
      .first<{ status: string; error: string | null; finished_at: string | null }>();
    expect(op?.status).toBe("succeeded");
    expect(op?.error).toBeNull();
    expect(op?.finished_at).not.toBeNull();
    expect((await readRelease(database, "rollback-ok"))?.state).toBe("succeeded");
  });

  it("fails a rollback operation when its build fails", async () => {
    const { database, sqlite } = world();
    releaseRow(sqlite, { id: "rollback-fail", sha: "rollback-sha", reviewId: null, state: "dispatched" });
    sqlite.prepare("UPDATE site_releases SET kind = 'rollback', restores = 'rel-old', proposal_id = NULL WHERE id = 'rollback-fail'").run();
    insertOperation(sqlite, {
      id: "operation-rollback-fail",
      releaseId: "rollback-fail",
      status: "running",
      steps: [{ name: "rollback:dispatch", status: "succeeded" }],
    });
    sqlite.prepare("UPDATE publish_operations SET kind = 'rollback', rollback_target_id = 'rel-old' WHERE id = 'operation-rollback-fail'").run();
    answers = [
      { status: 200, body: { workflow_runs: [{ id: 32, status: "completed", conclusion: "failure", html_url: "https://github.com/run/32", head_sha: "rollback-sha" }] } },
      { status: 200, body: { jobs: [{ steps: [{ name: "Build front", conclusion: "failure" }] }] } },
    ];

    await refreshRelease(database, (await readRelease(database, "rollback-fail"))!);

    const op = await database
      .prepare("SELECT status, error, finished_at FROM publish_operations WHERE id = 'operation-rollback-fail'")
      .first<{ status: string; error: string | null; finished_at: string | null }>();
    expect(op?.status).toBe("failed");
    expect(op?.error).toContain('The build failed at "Build front".');
    expect(op?.finished_at).not.toBeNull();
    expect((await readRelease(database, "rollback-fail"))?.state).toBe("failed");
  });
});
});
