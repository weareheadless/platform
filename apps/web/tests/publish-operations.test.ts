import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * One durable Publish operation for a code review.
 *
 * Every test runs against the real migrations and the durable operation row. External calls are
 * faked at the fetch/connector boundaries; what is under test is the state machine: one active
 * operation per site, claim once, honest outcomes, and a retry that skips completed steps and
 * reconciles an uncertain one. Content is never held for approval, so an operation that names a
 * content change applies nothing.
 */

const state = vi.hoisted(() => ({
  database: null as unknown as import("@/lib/d1").D1Database,
  sqlite: null as unknown as Database.Database,
  env: {} as Record<string, unknown>,
  connectorCalls: [] as { name: string; args: Record<string, unknown> }[],
  writeSeq: 0,
  wixItem: { en: "Alpha" } as Record<string, unknown>,
  fetchCalls: [] as { url: string; method: string; body: unknown }[],
  answers: [] as { status: number; body?: unknown }[],
  containerRefuse: null as null | { status: number; body?: unknown },
  lastGrantId: null as string | null,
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
      state.writeSeq += 1;
      options?.onWrite?.(`write-${state.writeSeq}`);
      if (name === "content_update") {
        const data = (args.data ?? {}) as Record<string, unknown>;
        state.wixItem = { ...state.wixItem, ...data };
      }
      return JSON.stringify({ item: { id: String(args.id ?? "row-1"), data: state.wixItem } });
    },
  }),
}));
vi.mock("@/lib/connectors/wix-headless", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/connectors/wix-headless")>()),
  wixConnection: async () => ({ credential: { kind: "api-key", token: "t" }, status: "active" }),
  wixGet: async () => ({ id: "row-1", data: { ...state.wixItem } }),
}));

const { seedTenant, testDatabase } = await import("./fixtures/fake-d1");
const {
  canRetryOperation,
  createPublishOperation,
  listPublishOperations,
  readPublishOperation,
  retryPublishOperation,
  runPublishOperation,
} = await import("@/lib/publish-operations");
const { recordReview, claimReview, readReview } = await import("@/lib/site-reviews");
const { createProposal, readProposal } = await import("@/lib/code-proposals");
const { readSiteById } = await import("@/lib/sites");
const { readRelease, refreshRelease, releaseForReview, saveReleaseResult } = await import("@/lib/site-release");
const { retryableFailedPublish } = await import("@/lib/site-press");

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
  state.writeSeq = 0;
  state.wixItem = { en: "Alpha" };
  state.fetchCalls = [];
  state.answers = [];
  state.containerRefuse = null;
  state.lastGrantId = null;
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

beforeEach(async () => {
  process.env.GITHUB_CODE_TOKEN = "test-token";
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const { d, ...rest } = (await crypto.subtle.exportKey("jwk", pair.privateKey)) as JsonWebKey;
  process.env.SITE_SIGNING_JWK = JSON.stringify({ ...rest, d, kid: "publish-operations-test" });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      state.fetchCalls.push({ url, method: init?.method ?? "GET", body });
      if (url.endsWith("/publish")) {
        if (state.containerRefuse) return answer(state.containerRefuse.status, state.containerRefuse.body);
        const grant = (body as { grant?: { id?: string; commit?: string; dryRun?: boolean } } | null)?.grant ?? {};
        state.lastGrantId = typeof grant.id === "string" ? grant.id : null;
        return answer(202, { accepted: true, state: "running", grantId: grant.id, commit: grant.commit, dryRun: grant.dryRun });
      }
      const next = state.answers.shift();
      if (!next) throw new Error(`unexpected request: ${url}`);
      return answer(next.status, next.body);
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.GITHUB_CODE_TOKEN;
  delete process.env.SITE_SIGNING_JWK;
});

async function publishCode(customerId: string, siteId: string, proposalId: string, reviewId?: string | null) {
  const { publishRevisionAction } = await import("@/app/c/[customerId]/preview/actions");
  return publishRevisionAction(customerId, siteId, proposalId, reviewId).catch((error: unknown) => {
    if (error instanceof Error && error.message.startsWith("NEXT_REDIRECT")) return null;
    throw error;
  });
}

describe("code publishing through the operation", () => {
  it("merges and dispatches once, records the release id/review id, and waits for the release to settle the review", async () => {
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
      { status: 200, body: { id: 1 } }, // workflow exists
      { status: 200, body: { sha: "merged-sha" } }, // merge
      { status: 204 }, // dispatch
    ];
    const watchers: { kind: string; releaseId: string; proposalId: string }[] = [];

    await runPublishOperation(database, operation.operation!.id, {
      enqueue: async (job) => {
        watchers.push(job);
      },
    });

    const after = (await readPublishOperation(database, operation.operation!.id))!;
    expect(after.status).toBe("running");
    expect(after.finishedAt).toBeNull();
    expect(after.releaseId).toBeTruthy();
    expect(after.steps).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "code:workflow", status: "succeeded" }),
        expect.objectContaining({ name: "code:merge", status: "succeeded", outcome: expect.objectContaining({ sha: "merged-sha" }) }),
        expect.objectContaining({ name: "code:dispatch", status: "succeeded" }),
        expect.objectContaining({ name: "code:release", status: "succeeded", outcome: expect.objectContaining({ releaseId: after.releaseId }) }),
      ]),
    );
    expect(state.fetchCalls.map((call) => `${call.method} ${new URL(call.url).pathname}`)).toEqual([
      "GET /repos/owner/site/actions/workflows/build.yml",
      "PUT /repos/owner/site/pulls/7/merge",
      "POST /repos/owner/site/actions/workflows/build.yml/dispatches",
    ]);
    const release = await releaseForReview(database, review.id);
    expect(release).not.toBeNull();
    expect(release).toMatchObject({ id: after.releaseId, reviewId: review.id, sha: "merged-sha", state: "dispatched", proposalId: proposal.id });
    expect((state.sqlite.prepare("SELECT COUNT(*) AS n FROM site_releases WHERE site_id = 'site-a'").get() as { n: number }).n).toBe(1);
    expect((await readProposal(database, proposal.id))!.status).toBe("released");
    expect((await readReview(database, review.id))!.status).toBe("publishing");
    expect(watchers).toEqual([{ kind: "release-watch", siteId: "site-a", releaseId: release!.id, proposalId: proposal.id }]);

    state.answers = [{ status: 200, body: { workflow_runs: [{ id: 99, status: "completed", conclusion: "success", html_url: "https://github.com/run/99", head_sha: "merged-sha" }] } }];
    await refreshRelease(database, release!);
    expect((await readReview(database, review.id))!.status).toBe("published");
    expect((await readPublishOperation(database, after.id))!.status).toBe("succeeded");
  });

  it("settles the exact review failed with the build error when the release fails", async () => {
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
    await runPublishOperation(database, operation.operation!.id, { enqueue: async () => undefined });
    const release = (await releaseForReview(database, review.id))!;

    state.answers = [
      { status: 200, body: { workflow_runs: [{ id: 99, status: "completed", conclusion: "failure", html_url: "https://github.com/run/99", head_sha: "merged-sha" }] } },
      { status: 200, body: { jobs: [{ steps: [{ name: "Publish on Wix", conclusion: "failure" }] }] } },
    ];
    await refreshRelease(database, release);
    const failed = (await readReview(database, review.id))!;
    expect(failed.status).toBe("failed");
    expect(failed.error).toBe('The build failed at "Publish on Wix".');
    const after = (await readPublishOperation(database, operation.operation!.id))!;
    expect(after.status).toBe("failed");
    expect(after.error).toBe('The build failed at "Publish on Wix".');
    expect((state.sqlite.prepare("SELECT COUNT(*) AS n FROM site_releases WHERE site_id = 'site-a'").get() as { n: number }).n).toBe(1);
  });

  it("does not merge or dispatch twice after a 5xx dispatch refusal: reconciles the run by commit on retry", async () => {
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
      { status: 500, body: { message: "dispatch unavailable" } },
    ];

    await runPublishOperation(database, operation.operation!.id, { enqueue: async () => undefined });

    const failed = (await readPublishOperation(database, operation.operation!.id))!;
    expect(failed.status).toBe("failed");
    expect(failed.steps).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "code:merge", status: "succeeded" }),
        expect.objectContaining({ name: "code:dispatch", status: "failed" }),
      ]),
    );
    expect((await readReview(database, review.id))!.status).toBe("failed");
    expect((state.sqlite.prepare("SELECT COUNT(*) AS n FROM site_releases WHERE site_id = 'site-a'").get() as { n: number }).n).toBe(0);
    expect(canRetryOperation(failed)).toBe(true);

    const firstRunCalls = state.fetchCalls.length;
    state.fetchCalls = [];
    state.answers = [{ status: 200, body: { workflow_runs: [{ id: 77, status: "queued", conclusion: null, html_url: "https://github.com/run/77", head_sha: "merged-sha" }] } }];
    await retryPublishOperation(database, failed.id);
    await runPublishOperation(database, failed.id, { enqueue: async () => undefined });

    // The merge is never repeated and the 5xx dispatch is reconciled, not sent again.
    expect(state.fetchCalls.map((call) => `${call.method} ${new URL(call.url).pathname}`)).toEqual([
      "GET /repos/owner/site/actions/runs",
    ]);
    expect(firstRunCalls).toBe(3);
    const totalMerges = [...state.fetchCalls].filter((call) => call.url.endsWith("/merge")).length;
    expect(totalMerges).toBe(0);
    expect((await readPublishOperation(database, failed.id))!.status).toBe("running");
    const release = await releaseForReview(database, review.id);
    expect(release?.state).toBe("dispatched");
    expect(release?.runId).toBe("77");
    expect((state.sqlite.prepare("SELECT COUNT(*) AS n FROM site_releases WHERE site_id = 'site-a'").get() as { n: number }).n).toBe(1);
  });

  it("reconciles an uncertain merge from the pull request before dispatching, without merging again", async () => {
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
    // A crashed earlier attempt left workflow done and merge in flight (intent persisted).
    await database
      .prepare("UPDATE publish_operations SET steps_json = ?2 WHERE id = ?1")
      .bind(
        operation.operation!.id,
        JSON.stringify([
          { name: "code:workflow", status: "succeeded", attempt: 1, detail: null, outcome: null, retryable: true, updatedAt: null },
          { name: "code:merge", status: "running", attempt: 1, detail: null, outcome: null, retryable: true, updatedAt: null },
        ]),
      )
      .run();
    state.answers = [
      { status: 200, body: { merged: true, merge_commit_sha: "merged-sha" } },
      { status: 204 },
    ];

    await runPublishOperation(database, operation.operation!.id, { enqueue: async () => undefined });

    expect(state.fetchCalls.map((call) => `${call.method} ${new URL(call.url).pathname}`)).toEqual([
      "GET /repos/owner/site/pulls/7",
      "POST /repos/owner/site/actions/workflows/build.yml/dispatches",
    ]);
    expect((await readPublishOperation(database, operation.operation!.id))!.status).toBe("running");
    expect((await releaseForReview(database, review.id))?.sha).toBe("merged-sha");
  });

  it("re-dispatches a failed swap release without merging again and resets only the handoff steps", async () => {
    const { database, sqlite } = makeWorld("wix", "owner/site");
    const site = (await readSiteById(database, "site-a"))!;
    const proposal = await createProposal(database, proposalInput());
    const review = await recordReview(database, site, {
      message: proposal.message,
      proposalId: proposal.id,
      author: "owner",
    });
    expect(await claimReview(database, "site-a", review.id)).toBe(true);
    const operation = (await createPublishOperation(database, site, { reviewId: review.id, proposalId: proposal.id, requestedBy: "owner" })).operation!;
    const watchers: unknown[] = [];
    state.answers = [
      { status: 200, body: { id: 1 } },
      { status: 200, body: { sha: "merged-sha" } },
      { status: 204 },
    ];
    await runPublishOperation(database, operation.id, {
      enqueue: async (job) => {
        watchers.push(job);
      },
    });

    const ran = (await readPublishOperation(database, operation.id))!;
    expect(ran.status).toBe("running");
    expect(ran.releaseId).toBeTruthy();
    expect(ran.steps.every((step) => step.status === "succeeded")).toBe(true);
    const firstRelease = (await readRelease(database, ran.releaseId!))!;
    await database
      .prepare(
        "UPDATE site_releases SET progress_step = 'swap', progress_status = 'failed', progress_detail = ?2, progress_at = ?3 WHERE id = ?1",
      )
      .bind(firstRelease.id, "the front upload was refused (HTTP 503)", "2026-12-14T10:01:00Z")
      .run();
    await saveReleaseResult(database, {
      ...firstRelease,
      state: "failed",
      detail: "the front upload was refused (HTTP 503)",
      finishedAt: "2026-12-14T10:01:00Z",
    });
    const failed = (await readPublishOperation(database, operation.id))!;
    expect(failed.status).toBe("failed");
    expect((await readReview(database, review.id))!.status).toBe("failed");

    state.answers = [{ status: 200, body: { object: { sha: "merged-sha" } } }];
    expect((await retryableFailedPublish(database, "site-a"))?.id).toBe(operation.id);
    const retried = await retryPublishOperation(database, operation.id);
    expect(retried.error).toBeNull();
    const queued = (await readPublishOperation(database, operation.id))!;
    expect(queued.status).toBe("queued");
    expect(queued.steps.map((step) => step.name)).toEqual(["code:workflow", "code:preflight", "code:merge"]);
    expect(queued.steps).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "code:preflight", status: "succeeded" }),
        expect.objectContaining({
          name: "code:merge",
          status: "succeeded",
          outcome: expect.objectContaining({ sha: "merged-sha" }),
        }),
      ]),
    );

    state.fetchCalls = [];
    state.answers = [{ status: 204 }];
    await runPublishOperation(database, operation.id, {
      enqueue: async (job) => {
        watchers.push(job);
      },
    });

    expect(state.fetchCalls.map((call) => `${call.method} ${new URL(call.url).pathname}`)).toEqual([
      "POST /repos/owner/site/actions/workflows/build.yml/dispatches",
    ]);
    const releases = sqlite
      .prepare("SELECT id, sha, state, review_id FROM site_releases WHERE site_id = 'site-a' ORDER BY rowid")
      .all() as { id: string; sha: string; state: string; review_id: string | null }[];
    expect(releases).toHaveLength(2);
    expect(releases[0]).toMatchObject({ id: firstRelease.id, state: "failed" });
    expect(releases[1]).toMatchObject({ sha: "merged-sha", state: "dispatched", review_id: review.id });
    expect(releases[1]!.id).not.toBe(firstRelease.id);
    expect((await readProposal(database, proposal.id))!.status).toBe("released");
    expect(watchers).toHaveLength(2);
    expect((await readPublishOperation(database, operation.id))!.status).toBe("running");
  });
});
describe("content is no longer held; an operation that names a content change applies nothing", () => {
  it("refuses to create an operation that names both a content change and a code proposal", async () => {
    const { database } = makeWorld("wix", "owner/site");
    const site = (await readSiteById(database, "site-a"))!;
    const proposal = await createProposal(database, proposalInput());
    const refused = await createPublishOperation(database, site, { changeId: "chg-1", proposalId: proposal.id, requestedBy: "owner" });
    expect(refused.operation).toBeNull();
    expect(refused.error).toContain("cannot combine a code release and a content change");
    expect((await listPublishOperations(database, "site-a")).length).toBe(0);
  });

  it("refuses a rollback operation that tries to carry content or a code proposal", async () => {
    const { database } = makeWorld("wix", "owner/site");
    const site = (await readSiteById(database, "site-a"))!;
    const withContent = await createPublishOperation(database, site, { kind: "rollback", rollbackTargetId: "rel-1", changeId: "chg-1" });
    expect(withContent.operation).toBeNull();
    expect(withContent.error).toContain("rollback is a code release only");
    const withProposal = await createPublishOperation(database, site, { kind: "rollback", rollbackTargetId: "rel-1", proposalId: "proposal-1" });
    expect(withProposal.operation).toBeNull();
    expect(withProposal.error).toContain("rollback is a code release only");
  });

  it("fails a queued content operation cleanly, with no content write and no GitHub call", async () => {
    const { database, sqlite } = makeWorld("wix", "owner/site");
    sqlite
      .prepare(
        `INSERT INTO publish_operations (id, site_id, customer_id, kind, change_id, status, steps_json, created_at)
         VALUES ('content-op', 'site-a', 'tenant-a', 'publish', 'chg-1', 'queued', '[]', '2026-12-17T10:00:00Z')`,
      )
      .run();
    const op = await runPublishOperation(database, "content-op");
    expect(op?.status).toBe("failed");
    expect(op?.error).toContain("no longer held for approval");
    expect(state.connectorCalls).toEqual([]);
    expect(state.fetchCalls).toEqual([]);
  });

  it("fails a legacy mixed operation fail-closed before any code call", async () => {
    const { database, sqlite } = makeWorld("wix", "owner/site");
    sqlite
      .prepare(
        `INSERT INTO publish_operations (id, site_id, customer_id, kind, change_id, proposal_id, status, steps_json, created_at)
         VALUES ('mixed-op', 'site-a', 'tenant-a', 'publish', 'chg-1', 'proposal-1', 'queued', '[]', '2026-12-17T10:00:00Z')`,
      )
      .run();
    const op = await runPublishOperation(database, "mixed-op");
    expect(op?.status).toBe("failed");
    expect(op?.error).toContain("combined code and content");
    expect(state.fetchCalls).toEqual([]);
  });
});
