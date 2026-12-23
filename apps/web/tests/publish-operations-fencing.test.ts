import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The publish runner's lease is a fence, duplicate deliveries are rescheduled
 * instead of acked away, the operation stays active until its release is terminal, a failed
 * watcher enqueue is recoverable, and claimed reviews must match the operation.
 */

const state = vi.hoisted(() => ({
  database: null as unknown as import("@/lib/d1").D1Database,
  sqlite: null as unknown as Database.Database,
  env: {} as Record<string, unknown>,
  connectorCalls: [] as { name: string; args: Record<string, unknown> }[],
  snapshotCalls: 0,
  fetchCalls: [] as { url: string; method: string; body: unknown }[],
  answers: [] as { status: number; body?: unknown }[],
  beforeFetch: null as null | ((url: string) => void),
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
vi.mock("@opennextjs/cloudflare", () => ({
  getCloudflareContext: async () => ({ env: state.env, ctx: { waitUntil: (work: Promise<unknown>) => void work.catch(() => undefined) } }),
}));
vi.mock("@/lib/site-connector", () => ({
  connectorFor: async (_database: unknown, _site: unknown, options?: { onWrite?: (writeId: string) => void }) => ({
    provider: "wix",
    tools: [],
    call: async (name: string, args: Record<string, unknown>) => {
      state.connectorCalls.push({ name, args });
      options?.onWrite?.("write-1");
      return JSON.stringify({ item: { id: String(args.id ?? "row-1"), data: { en: "Alpha changed" } } });
    },
  }),
}));
vi.mock("@/lib/connectors/wix-headless", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/connectors/wix-headless")>()),
  wixConnection: async () => ({ credential: { kind: "api-key", token: "t" }, status: "active" }),
  wixGet: async () => ({ id: "row-1", data: { en: "Alpha" } }),
}));
vi.mock("@/lib/snapshots", () => ({
  takeSnapshot: async () => {
    state.snapshotCalls += 1;
    return { snapshotId: `snap-${state.snapshotCalls}` };
  },
}));

const { seedTenant, testDatabase } = await import("./fixtures/fake-d1");
const {
  PublishLeaseLostError,
  PublishWatcherEnqueueError,
  createPublishOperation,
  readPublishOperation,
  runPublishOperation,
} = await import("@/lib/publish-operations");
const { runSiteJob } = await import("@/lib/site-jobs");
const { recordReview, claimReview, readReview } = await import("@/lib/site-reviews");
const { createProposal } = await import("@/lib/code-proposals");
const { readSiteById } = await import("@/lib/sites");
const { latestRelease, refreshRelease, releaseForReview } = await import("@/lib/site-release");

function answer(status: number, body?: unknown): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function makeWorld(provider = "wix", codeRepo: string | null = null) {
  const { database, sqlite } = testDatabase();
  seedTenant(sqlite, "tenant-a");
  sqlite
    .prepare("INSERT INTO sites (id, customer_id, name, url, status, provider, code_repo) VALUES ('site-a', 'tenant-a', 'Fixture', 'https://site.test', 'ready', ?, ?)")
    .run(provider, codeRepo);
  state.database = database;
  state.sqlite = sqlite;
  state.connectorCalls = [];
  state.snapshotCalls = 0;
  state.fetchCalls = [];
  state.answers = [];
  state.beforeFetch = null;
  state.env = {};
  return { database, sqlite };
}

function proposalInput(overrides: Partial<Parameters<typeof createProposal>[1]> = {}) {
  return {
    site_id: "site-a",
    customer_id: "tenant-a",
    message: "Change the header spacing",
    branch: "webmaster/header-spacing-1",
    url: "https://github.com/owner/site/pull/7",
    pull_request: true,
    files: [{ path: "src/Header.astro", find: "gap: 14px", replace: "gap: 12px" }],
    preview: null,
    author: "owner",
    ...overrides,
  };
}

const isoAfter = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

beforeEach(() => {
  process.env.GITHUB_CODE_TOKEN = "test-token";
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      state.beforeFetch?.(url);
      state.fetchCalls.push({ url, method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : null });
      const next = state.answers.shift();
      if (!next) throw new Error(`unexpected request: ${url}`);
      return answer(next.status, next.body);
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.GITHUB_CODE_TOKEN;
});

async function codeWorld() {
  const { database } = makeWorld("wix", "owner/site");
  const site = (await readSiteById(database, "site-a"))!;
  const proposal = await createProposal(database, proposalInput());
  const review = await recordReview(database, site, {
    message: proposal.message,
    proposalId: proposal.id,
    author: "owner",
  });
  expect(await claimReview(database, "site-a", review.id)).toBe(true);
  const operation = await createPublishOperation(database, site, { reviewId: review.id, proposalId: proposal.id, requestedBy: "owner" });
  state.answers = [
    { status: 200, body: { id: 1 } },
    { status: 200, body: { sha: "merged-sha" } },
    { status: 204 },
  ];
  return { database, site, proposal, review, operation: operation.operation! };
}

describe("runner lease fencing", () => {
  it("rejects and fences a runner whose token was replaced during an external write", async () => {
    const { database, review, operation } = await codeWorld();
    const opId = operation.id;
    state.beforeFetch = (url) => {
      /* Another runner takes the lease while this runner's merge is in flight. */
      if (url.includes("/merge")) state.sqlite.prepare("UPDATE publish_operations SET run_token = 'other-runner' WHERE id = ?").run(opId);
    };

    await expect(runPublishOperation(database, opId, { enqueue: async () => undefined })).rejects.toBeInstanceOf(PublishLeaseLostError);

    const after = (await readPublishOperation(database, opId))!;
    expect(after.runToken).toBe("other-runner");
    expect(after.status).toBe("running");
    expect(after.finishedAt).toBeNull();
    expect(after.error).toBeNull();
    expect((await readReview(database, review.id))!.status).toBe("publishing");
    const notes = state.sqlite.prepare("SELECT COUNT(*) AS n FROM chat_messages WHERE site_id = 'site-a'").get() as { n: number };
    expect(notes.n).toBe(0);
  });
});

describe("release wait and watcher recovery", () => {
  it("keeps the operation active until the release is terminal and links release_id before the watcher", async () => {
    const { database, review, operation } = await codeWorld();
    const watchers: { kind: string; siteId: string; releaseId: string; proposalId: string }[] = [];
    let linkedAtWatch: { status: string; release_id: string | null; finished_at: string | null } | null = null;

    await runPublishOperation(database, operation.id, {
      enqueue: async (job) => {
        watchers.push(job);
        linkedAtWatch = state.sqlite
          .prepare("SELECT status, release_id, finished_at FROM publish_operations WHERE id = ?")
          .get(operation.id) as { status: string; release_id: string | null; finished_at: string | null };
      },
    });

    const release = (await releaseForReview(database, review.id))!;
    expect(watchers).toEqual([{ kind: "release-watch", siteId: "site-a", releaseId: release.id, proposalId: expect.any(String) }]);
    expect(linkedAtWatch).toEqual({ status: "running", release_id: release.id, finished_at: null });
    const active = (await readPublishOperation(database, operation.id))!;
    expect(active.status).toBe("running");
    expect(active.releaseId).toBe(release.id);
    expect(active.finishedAt).toBeNull();
    expect(active.steps).toEqual(expect.arrayContaining([expect.objectContaining({ name: "release:watch", status: "succeeded" })]));
    expect((await readReview(database, review.id))!.status).toBe("publishing");

    state.answers = [
      { status: 200, body: { workflow_runs: [{ id: 99, status: "completed", conclusion: "success", html_url: "https://github.com/run/99", head_sha: "merged-sha" }] } },
    ];
    await refreshRelease(database, (await latestRelease(database, "site-a"))!);
    const done = (await readPublishOperation(database, operation.id))!;
    expect(done.status).toBe("succeeded");
    expect(done.finishedAt).not.toBeNull();
    expect((await readReview(database, review.id))!.status).toBe("published");
  });

  it("recovers a watcher enqueue failure on redelivery without repeating the external release steps", async () => {
    const { database, review, operation } = await codeWorld();

    await expect(
      runPublishOperation(database, operation.id, {
        enqueue: async () => {
          throw new Error("queue down");
        },
      }),
    ).rejects.toBeInstanceOf(PublishWatcherEnqueueError);

    const release = (await releaseForReview(database, review.id))!;
    const afterFailure = (await readPublishOperation(database, operation.id))!;
    expect(afterFailure.status).toBe("running");
    expect(afterFailure.releaseId).toBe(release.id);
    expect(afterFailure.finishedAt).toBeNull();
    expect(afterFailure.runToken).toBeNull();
    expect(afterFailure.leaseExpiresAt).toBeNull();
    expect(afterFailure.steps).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: "release:watch", status: "failed", detail: "queue down" })]),
    );
    expect((await readReview(database, review.id))!.status).toBe("publishing");
    expect(state.fetchCalls).toHaveLength(3);

    state.fetchCalls = [];
    const watchers: unknown[] = [];
    await runPublishOperation(database, operation.id, {
      enqueue: async (job) => {
        watchers.push(job);
      },
    });

    // Recovery only queued the watcher; merge and dispatch were not repeated.
    expect(state.fetchCalls).toEqual([]);
    expect(watchers).toEqual([
      { kind: "release-watch", siteId: "site-a", releaseId: release.id, proposalId: expect.any(String) },
    ]);
    const recovered = (await readPublishOperation(database, operation.id))!;
    expect(recovered.status).toBe("running");
    expect(recovered.steps).toEqual(expect.arrayContaining([expect.objectContaining({ name: "release:watch", status: "succeeded" })]));
    const notes = state.sqlite.prepare("SELECT COUNT(*) AS n FROM chat_messages WHERE site_id = 'site-a'").get() as { n: number };
    expect(notes.n).toBe(0);

    state.answers = [
      { status: 200, body: { workflow_runs: [{ id: 100, status: "completed", conclusion: "success", html_url: "https://github.com/run/100", head_sha: "merged-sha" }] } },
    ];
    await refreshRelease(database, (await latestRelease(database, "site-a"))!);
    expect((await readPublishOperation(database, operation.id))!.status).toBe("succeeded");
    expect((await readReview(database, review.id))!.status).toBe("published");
  });
});

describe("queue redelivery within a lease", () => {
  it("reschedules a duplicate delivery while the lease is live, then resumes once the lease expires", async () => {
    const { database } = makeWorld("wix", "owner/site");
    const site = (await readSiteById(database, "site-a"))!;
    const operation = await createPublishOperation(database, site, { changeId: "chg-legacy", requestedBy: "owner" });
    const opId = operation.operation!.id;
    state.sqlite
      .prepare("UPDATE publish_operations SET status = 'running', run_token = 'crashed-runner', lease_expires_at = ? WHERE id = ?")
      .run(isoAfter(Date.now() + 60_000), opId);
    const send = vi.fn(async () => undefined);
    state.env = { SITE_JOBS: { send } };
    const job = { kind: "publish-review" as const, siteId: "site-a", operationId: opId };

    await runSiteJob(job);

    expect(send).toHaveBeenCalledTimes(1);
    const [body, options] = send.mock.calls[0] as unknown as [unknown, { delaySeconds: number }];
    expect(body).toEqual(job);
    expect(options.delaySeconds).toBeGreaterThanOrEqual(55);
    expect(options.delaySeconds).toBeLessThanOrEqual(70);
    expect(state.connectorCalls).toEqual([]);

    /* The crashed runner never returns; after its lease expires a redelivery resumes the work. */
    state.sqlite.prepare("UPDATE publish_operations SET lease_expires_at = '2000-01-01T00:00:00Z' WHERE id = ?").run(opId);
    send.mockClear();
    await runSiteJob(job);

    expect(send).not.toHaveBeenCalled();
    // The resumed run reaches the change itself: content is no longer held for approval, so
    // nothing is written and the operation fails cleanly.
    expect(state.connectorCalls).toEqual([]);
    const resumed = (await readPublishOperation(database, opId))!;
    expect(resumed.status).toBe("failed");
    expect(resumed.error).toContain("no longer held for approval");
  });
});

describe("claimed review validation", () => {
  it("rejects a missing claimed review without writing anything", async () => {
    const { database } = makeWorld("wix", "owner/site");
    const site = (await readSiteById(database, "site-a"))!;
    const proposal = await createProposal(database, proposalInput());
    const operation = await createPublishOperation(database, site, {
      reviewId: "missing-review",
      proposalId: proposal.id,
      requestedBy: "owner",
    });

    await runPublishOperation(database, operation.operation!.id);

    const after = (await readPublishOperation(database, operation.operation!.id))!;
    expect(after.status).toBe("failed");
    expect(after.error).toContain("stored review could not be read");
    expect(state.fetchCalls).toEqual([]);
  });

  it("rejects a claimed review that belongs to a different proposal and never settles it", async () => {
    const { database } = makeWorld("wix", "owner/site");
    const site = (await readSiteById(database, "site-a"))!;
    const one = await createProposal(database, proposalInput({ branch: "webmaster/one" }));
    const two = await createProposal(database, proposalInput({ branch: "webmaster/two" }));
    const reviewTwo = await recordReview(database, site, { message: two.message, proposalId: two.id, author: "owner" });
    expect(await claimReview(database, "site-a", reviewTwo.id)).toBe(true);
    const operation = await createPublishOperation(database, site, {
      reviewId: reviewTwo.id,
      proposalId: one.id,
      requestedBy: "owner",
    });

    await runPublishOperation(database, operation.operation!.id);

    const after = (await readPublishOperation(database, operation.operation!.id))!;
    expect(after.status).toBe("failed");
    expect(after.error).toContain("does not match");
    expect(state.fetchCalls).toEqual([]);
    expect((await readReview(database, reviewTwo.id))!.status).toBe("publishing");
  });

  it("rejects a review that was never claimed for publishing", async () => {
    const { database } = makeWorld("wix", "owner/site");
    const site = (await readSiteById(database, "site-a"))!;
    const proposal = await createProposal(database, proposalInput());
    const review = await recordReview(database, site, { message: proposal.message, proposalId: proposal.id, author: "owner" });
    const operation = await createPublishOperation(database, site, { reviewId: review.id, proposalId: proposal.id, requestedBy: "owner" });

    await runPublishOperation(database, operation.operation!.id);

    const after = (await readPublishOperation(database, operation.operation!.id))!;
    expect(after.status).toBe("failed");
    expect(after.error).toContain("not claimed");
    expect(state.fetchCalls).toEqual([]);
    expect((await readReview(database, review.id))!.status).toBe("ready");
  });
});
