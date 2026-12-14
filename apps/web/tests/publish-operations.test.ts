import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { DraftGateway, DraftView, MenuGateway } from "@/lib/site-pending";
import type { PublishExpectation } from "@/lib/site-publish";
import { PublishConflictError, PublishVerificationError } from "@/lib/site-publish";

/**
 * Step 5: one durable Publish operation for content, code and mixed reviews.
 *
 * Every test runs against the real migrations and the durable operation row. External calls are
 * faked at the fetch/connector/draft boundaries; what is under test is the state machine: one
 * active operation per site, claim once, zero GitHub calls for content-only, honest partial
 * outcomes, and a retry that skips completed steps and reconciles an uncertain one.
 */

const state = vi.hoisted(() => ({
  database: null as unknown as import("@/lib/d1").D1Database,
  sqlite: null as unknown as Database.Database,
  env: {} as Record<string, unknown>,
  connectorCalls: [] as { name: string; args: Record<string, unknown> }[],
  writeSeq: 0,
  snapshotCalls: 0,
  wixItem: { en: "Alpha" } as Record<string, unknown>,
  fetchCalls: [] as { url: string; method: string; body: unknown }[],
  answers: [] as { status: number; body?: unknown }[],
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
vi.mock("@/lib/snapshots", () => ({
  takeSnapshot: async () => {
    state.snapshotCalls += 1;
    return { snapshotId: `snap-${state.snapshotCalls}` };
  },
}));

const { seedTenant, testDatabase } = await import("./fixtures/fake-d1");
const {
  canRetryOperation,
  cancelQueuedOperation,
  createPublishOperation,
  listPublishOperations,
  readPublishOperation,
  retryPublishOperation,
  runPublishOperation,
} = await import("@/lib/publish-operations");
const { freezeReview, claimReview, readReview, settleReview } = await import("@/lib/site-reviews");
const { createPending, readPending } = await import("@/lib/site-pending");
const { createProposal, markStaged, readProposal } = await import("@/lib/code-proposals");
const { readSiteById } = await import("@/lib/sites");
const { latestRelease, refreshRelease, releaseForReview } = await import("@/lib/site-release");
const { frontRunName } = await import("@/lib/front-dispatch");

type SiteRow = Parameters<typeof createPending>[1];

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
  state.snapshotCalls = 0;
  state.wixItem = { en: "Alpha" };
  state.fetchCalls = [];
  state.answers = [];
  state.env = {};
  return { database, sqlite };
}

const contentBody = { contract: "content-v1" as const, digest: "", body: { settings: { title: "Fixture" }, menus: {}, entries: {} } };

const PLATFORM = "owner/platform";
const MIXED_IDENTITY = "rev-mixed-11112222";
const MIXED_BASE = "db6e9511475f4061130c57ca453a1ae959652e14";
const STAGED_SHA = "3f786850e387550fdab836ed7e6dc881de23001b";
const MERGED_SHA = "4a897961f4986610ebc948fe8f7dd992ef34112c";
const TREE = "9b2b1a3f4c5d6e7f8091a2b3c4d5e6f708192a3b";

function hostedRun(id: number, status = "queued", conclusion: string | null = null) {
  return {
    id,
    event: "workflow_dispatch",
    path: ".github/workflows/build.yml",
    head_branch: "main",
    display_title: frontRunName({ site: "site-a", sha: MERGED_SHA, tree: TREE }),
    created_at: new Date(Date.now() - 1_000).toISOString(),
    status,
    conclusion,
    html_url: `https://github.com/${PLATFORM}/actions/runs/${id}`,
    head_sha: "platform-main-head-is-not-the-site-commit",
  };
}

async function freezeContentReview(
  database: import("@/lib/d1").D1Database,
  site: SiteRow,
  pending: { id: string; message: string; calls: unknown[] },
  identity = "rev-1111222233334444",
) {
  return freezeReview(database, site, {
    message: pending.message,
    changeId: pending.id,
    identity,
    author: "owner",
    calls: pending.calls,
    content: contentBody,
  });
}

function fakeDrafts(
  entries: Record<string, { liveRevision: string | null; draftRevision: string | null; live: Record<string, unknown> | null; rev?: string }>,
) {
  const published: string[] = [];
  const publishedRevs: { key: string; rev: string }[] = [];
  let failNext: string | null = null;
  let applyBeforeThrow = false;
  let failKind: "network" | "conflict" | "verification" = "network";
  const gateway: DraftGateway = {
    view: async (_database, _site, collection, id): Promise<DraftView> => {
      const entry = entries[`${collection}/${id}`];
      if (!entry) throw new Error("that entry could not be read");
      return {
        live: entry.live,
        draft: { title: "Draft" },
        liveRevision: entry.liveRevision,
        draftRevision: entry.draftRevision,
        rev: entry.rev ?? `rev:${entry.liveRevision ?? "none"}:${entry.draftRevision ?? "none"}`,
        title: "Draft",
      };
    },
    publish: async (_database, _site, collection, id, _title, _author, expected?: PublishExpectation) => {
      const key = `${collection}/${id}`;
      published.push(key);
      if (expected) publishedRevs.push({ key, rev: expected.rev });
      if (failNext === key) {
        failNext = null;
        if (failKind === "conflict") throw new PublishConflictError();
        if (applyBeforeThrow) {
          const entry = entries[key]!;
          entry.liveRevision = entry.draftRevision;
          entry.draftRevision = null;
        }
        if (failKind === "verification") throw new PublishVerificationError("The publish could not be verified: live revision differs from the approved draft.");
        throw new Error("network reset while publishing");
      }
      const entry = entries[key]!;
      entry.liveRevision = entry.draftRevision;
      entry.draftRevision = null;
    },
    discard: async () => undefined,
  };
  return {
    gateway,
    published,
    publishedRevs,
    fail(key: string, options: { applyBeforeThrow?: boolean; kind?: "network" | "conflict" | "verification" } = {}) {
      failNext = key;
      applyBeforeThrow = Boolean(options.applyBeforeThrow);
      failKind = options.kind ?? "network";
    },
  };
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

function contentCall(id = "row-1") {
  return {
    tool: "content_update" as const,
    args: { collection: "SiteText", id, data: { en: "Alpha changed" } },
    swaps: [],
    expect: { en: "Alpha" },
  };
}

beforeEach(async () => {
  process.env.GITHUB_CODE_TOKEN = "test-token";
  process.env.GITHUB_PLATFORM_REPO = PLATFORM;
  delete process.env.GITHUB_PLATFORM_REF;
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const { d, ...rest } = (await crypto.subtle.exportKey("jwk", pair.privateKey)) as JsonWebKey;
  process.env.SITE_SIGNING_JWK = JSON.stringify({ ...rest, d, kid: "publish-operations-test" });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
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
  delete process.env.GITHUB_PLATFORM_REPO;
  delete process.env.SITE_SIGNING_JWK;
});

async function approve(customerId: string, siteId: string, changeId: string, reviewId?: string | null) {
  const { approvePendingAction } = await import("@/app/c/[customerId]/preview/actions");
  return approvePendingAction(customerId, siteId, changeId, reviewId).catch((error: unknown) => {
    if (error instanceof Error && error.message.startsWith("NEXT_REDIRECT")) return null;
    throw error;
  });
}

async function publishCode(customerId: string, siteId: string, proposalId: string, reviewId?: string | null) {
  const { publishRevisionAction } = await import("@/app/c/[customerId]/preview/actions");
  return publishRevisionAction(customerId, siteId, proposalId, reviewId).catch((error: unknown) => {
    if (error instanceof Error && error.message.startsWith("NEXT_REDIRECT")) return null;
    throw error;
  });
}

describe("content-only publishing through the operation", () => {
  it("refuses a held Wix approval before creating an operation, applying the CMS change or claiming the review", async () => {
    const { database } = makeWorld("wix", "owner/site");
    const site = (await readSiteById(database, "site-a"))!;
    const pending = await createPending(database, site, "Change the words", [contentCall()], "owner");
    const review = await freezeContentReview(database, site, pending);

    await approve("tenant-a", "site-a", pending.id, review.id);

    const operations = await listPublishOperations(database, "site-a");
    expect(operations).toEqual([]);
    expect(state.connectorCalls).toEqual([]);
    expect(state.wixItem.en).toBe("Alpha");
    expect((await readPending(database, pending.id))!.status).toBe("pending");
    expect((await readReview(database, review.id))!.status).toBe("ready");
    expect(state.fetchCalls).toEqual([]);
    const messages = state.sqlite.prepare("SELECT body FROM chat_messages WHERE site_id = 'site-a' ORDER BY rowid DESC LIMIT 1").all() as { body: string }[];
    expect(messages.at(-1)?.body).toContain("Wix's native preview does not include held CMS or Custom Code changes");
    expect(messages.at(-1)?.body).toContain("cannot be approved here");
  });

  it("refuses both concurrent presses of a held Wix change without claiming or publishing", async () => {
    const { database } = makeWorld("wix", "owner/site");
    const site = (await readSiteById(database, "site-a"))!;
    const pending = await createPending(database, site, "Change the words", [contentCall()], "owner");
    const review = await freezeContentReview(database, site, pending);

    await Promise.all([
      approve("tenant-a", "site-a", pending.id, review.id),
      approve("tenant-a", "site-a", pending.id, review.id),
    ]);

    expect(state.connectorCalls).toEqual([]);
    expect(await listPublishOperations(database, "site-a")).toEqual([]);
    expect((await readReview(database, review.id))!.status).toBe("ready");
    expect((await readPending(database, pending.id))!.status).toBe("pending");
  });

  it("runs one operation once even when two queue deliveries arrive at the same time", async () => {
    const { database } = makeWorld("wix", "owner/site");
    const site = (await readSiteById(database, "site-a"))!;
    const pending = await createPending(database, site, "Change the words", [contentCall()], "owner");
    // A legacy content operation with no review claim, so only the operation's own run lease
    // protects the external write from a duplicate queue message.
    const operation = await createPublishOperation(database, site, {
      changeId: pending.id,
      requestedBy: "owner",
    });

    await Promise.all([
      runPublishOperation(database, operation.operation!.id),
      runPublishOperation(database, operation.operation!.id),
    ]);

    expect(state.connectorCalls).toHaveLength(1);
    expect(state.wixItem.en).toBe("Alpha changed");
    expect((await readPublishOperation(database, operation.operation!.id))!.status).toBe("succeeded");
    expect((await readPending(database, pending.id))!.status).toBe("applied");
  });

  it("refuses a held Wix approval while another operation is active, leaving that operation and the review unchanged", async () => {
    const { database } = makeWorld("wix", "owner/site");
    const site = (await readSiteById(database, "site-a"))!;
    const pending = await createPending(database, site, "Change the words", [contentCall()], "owner");
    const review = await freezeContentReview(database, site, pending);
    const first = await createPublishOperation(database, site, { reviewId: "older-review", changeId: "older-change", requestedBy: "owner" });
    expect(first.error).toBeNull();
    // Simulate the first operation still running when the Wix press arrives.
    await database.prepare("UPDATE publish_operations SET status = 'running', started_at = '2026-12-14T00:00:00Z' WHERE id = ?1").bind(first.operation!.id).run();
    const blocked = await createPublishOperation(database, site, { changeId: "another-change", requestedBy: "owner" });
    expect(blocked.operation).toBeNull();
    expect(blocked.error).toContain("already running for this site");

    await approve("tenant-a", "site-a", pending.id, review.id);

    expect(state.connectorCalls).toHaveLength(0);
    expect((await readReview(database, review.id))!.status).toBe("ready");
    expect((await readPending(database, pending.id))!.status).toBe("pending");
    expect((await listPublishOperations(database, "site-a")).filter((op) => op.status === "running")).toHaveLength(1);
    const messages = state.sqlite.prepare("SELECT body FROM chat_messages WHERE site_id = 'site-a'").all() as { body: string }[];
    expect(messages.at(-1)?.body).toContain("Wix's native preview does not include held CMS or Custom Code changes");
  });

  it("refuses a held Wix approval before any queue call, leaving no operation and the review ready", async () => {
    const { database } = makeWorld("wix", "owner/site");
    const site = (await readSiteById(database, "site-a"))!;
    const pending = await createPending(database, site, "Change the words", [contentCall()], "owner");
    const review = await freezeContentReview(database, site, pending);
    let sent = 0;
    state.env = {
      SITE_JOBS: {
        send: async () => {
          sent += 1;
          throw new Error("queue down");
        },
      },
    };

    await approve("tenant-a", "site-a", pending.id, review.id);

    expect(sent).toBe(0);
    expect(state.connectorCalls).toHaveLength(0);
    expect((await readReview(database, review.id))!.status).toBe("ready");
    expect((await readReview(database, review.id))!.error).toBeNull();
    expect(await listPublishOperations(database, "site-a")).toEqual([]);
    const messages = state.sqlite.prepare("SELECT body FROM chat_messages WHERE site_id = 'site-a'").all() as { body: string }[];
    expect(messages.at(-1)?.body).toContain("cannot be approved here");
  });
});

describe("content preflight and partial failures", () => {
  it("fails stale preflight before any write, fails the review, and offers no retry", async () => {
    const { database } = makeWorld("emdash");
    const site = (await readSiteById(database, "site-a"))!;
    const pending = await createPending(
      database,
      site,
      "Extend the spring offer.",
      [
        {
          tool: "publish_draft",
          args: { collection: "pages", id: "pg_home", title: "Spring offers" },
          swaps: [],
          expect: { live_revision: "live-1", draft_revision: "draft-1" },
        },
      ],
      "webmaster",
    );
    const review = await freezeContentReview(database, site, pending);
    expect(await claimReview(database, "site-a", review.id)).toBe(true);
    const operation = await createPublishOperation(database, site, { reviewId: review.id, changeId: pending.id, requestedBy: "owner" });
    const drafts = fakeDrafts({ "pages/pg_home": { liveRevision: "live-2", draftRevision: "draft-9", live: { title: "Moved" } } });

    await runPublishOperation(database, operation.operation!.id, { drafts: drafts.gateway });

    const after = (await readPublishOperation(database, operation.operation!.id))!;
    expect(after.status).toBe("failed");
    expect(after.steps).toEqual(expect.arrayContaining([expect.objectContaining({ name: "content:preflight", status: "failed", retryable: false })]));
    expect(drafts.published).toEqual([]);
    expect((await readPending(database, pending.id))!.status).toBe("stale");
    const failed = (await readReview(database, review.id))!;
    expect(failed.status).toBe("failed");
    expect(failed.error).toContain("The site changed since this was prepared");
    expect(state.fetchCalls).toEqual([]);
    expect(canRetryOperation(after)).toBe(false);
    // The preview stays drawable and says why it failed; no retry press is offered for a stale base.
    const { readChange } = await import("@/lib/change-view");
    const shown = await readChange(database, pending.id, failed);
    expect(shown?.previewProblem).toBeNull();
    expect(shown?.approvalProblem).toContain("The site changed since");
    const retried = await retryPublishOperation(database, after.id);
    expect(retried.error).toBeTruthy();
    // Running the terminal failed operation again does nothing.
    await runPublishOperation(database, after.id, { drafts: drafts.gateway });
    expect(drafts.published).toEqual([]);
  });

  it("records partial failure, skips the successful call on retry, and completes after reconciling the uncertain one", async () => {
    const { database } = makeWorld("emdash");
    const site = (await readSiteById(database, "site-a"))!;
    const calls = [
      {
        tool: "publish_draft" as const,
        args: { collection: "pages", id: "pg_one", title: "One" },
        swaps: [],
        expect: { live_revision: "live-1", draft_revision: "draft-1" },
      },
      {
        tool: "publish_draft" as const,
        args: { collection: "pages", id: "pg_two", title: "Two" },
        swaps: [],
        expect: { live_revision: "live-2", draft_revision: "draft-2" },
      },
    ];
    const pending = await createPending(database, site, "Two page changes.", calls, "webmaster");
    const review = await freezeContentReview(database, site, pending);
    expect(await claimReview(database, "site-a", review.id)).toBe(true);
    const operation = await createPublishOperation(database, site, { reviewId: review.id, changeId: pending.id, requestedBy: "owner" });
    const drafts = fakeDrafts({
      "pages/pg_one": { liveRevision: "live-1", draftRevision: "draft-1", live: { title: "Old one" } },
      "pages/pg_two": { liveRevision: "live-2", draftRevision: "draft-2", live: { title: "Old two" } },
    });
    drafts.fail("pages/pg_two");

    await runPublishOperation(database, operation.operation!.id, { drafts: drafts.gateway });

    const partial = (await readPublishOperation(database, operation.operation!.id))!;
    expect(partial.status).toBe("partial");
    expect(partial.steps).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "content:call:0", status: "succeeded", attempt: 1 }),
        expect.objectContaining({ name: "content:call:1", status: "uncertain", attempt: 1 }),
      ]),
    );
    expect(drafts.published).toEqual(["pages/pg_one", "pages/pg_two"]);
    const failed = (await readReview(database, review.id))!;
    expect(failed.status).toBe("failed");
    expect(failed.error).toContain("may have partly reached the site");
    expect((await readPending(database, pending.id))!.status).toBe("pending");
    expect(canRetryOperation(partial)).toBe(true);
    const { readChange } = await import("@/lib/change-view");
    const shown = await readChange(database, pending.id, failed);
    expect(shown?.previewProblem).toBeNull();
    expect(shown?.approvalProblem).toContain("may have partly reached the site");

    const retried = await retryPublishOperation(database, partial.id);
    expect(retried.error).toBeNull();
    expect((await readReview(database, review.id))!.status).toBe("publishing");
    await runPublishOperation(database, partial.id, { drafts: drafts.gateway });

    // The first call was not repeated; only the unfinished second call was sent again.
    expect(drafts.published).toEqual(["pages/pg_one", "pages/pg_two", "pages/pg_two"]);
    const done = (await readPublishOperation(database, partial.id))!;
    expect(done.status).toBe("succeeded");
    expect(done.steps).toEqual(expect.arrayContaining([expect.objectContaining({ name: "content:call:0", status: "succeeded", attempt: 1 })]));
    expect((await readPending(database, pending.id))!.status).toBe("applied");
    expect((await readReview(database, review.id))!.status).toBe("published");
    expect(state.fetchCalls).toEqual([]);
    // A hosted site's snapshot is taken once, before the first apply, and reused by the retry.
    expect(state.snapshotCalls).toBe(1);
    const approval = state.sqlite
      .prepare("SELECT snapshot_id FROM chat_messages WHERE site_id = 'site-a' ORDER BY rowid DESC LIMIT 1")
      .get() as { snapshot_id: string | null };
    expect(approval.snapshot_id).toBe("snap-1");
  });

  it("reconciles an uncertain draft publish as already applied when the draft revision is now live, without repeating it", async () => {
    const { database } = makeWorld("emdash");
    const site = (await readSiteById(database, "site-a"))!;
    const pending = await createPending(
      database,
      site,
      "Publish the draft.",
      [
        {
          tool: "publish_draft",
          args: { collection: "pages", id: "pg_home", title: "Home" },
          swaps: [],
          expect: { live_revision: "live-1", draft_revision: "draft-1" },
        },
      ],
      "webmaster",
    );
    const review = await freezeContentReview(database, site, pending);
    expect(await claimReview(database, "site-a", review.id)).toBe(true);
    const operation = await createPublishOperation(database, site, { reviewId: review.id, changeId: pending.id, requestedBy: "owner" });
    const drafts = fakeDrafts({ "pages/pg_home": { liveRevision: "live-1", draftRevision: "draft-1", live: { title: "Old" } } });
    drafts.fail("pages/pg_home", { applyBeforeThrow: true });

    await runPublishOperation(database, operation.operation!.id, { drafts: drafts.gateway });
    expect((await readPublishOperation(database, operation.operation!.id))!.status).toBe("partial");
    expect(drafts.published).toEqual(["pages/pg_home"]);

    await retryPublishOperation(database, operation.operation!.id);
    await runPublishOperation(database, operation.operation!.id, { drafts: drafts.gateway });

    // The view says the draft is now live: reconciled succeeded, never published a second time.
    expect(drafts.published).toEqual(["pages/pg_home"]);
    const done = (await readPublishOperation(database, operation.operation!.id))!;
    expect(done.status).toBe("succeeded");
    expect(done.steps).toEqual(expect.arrayContaining([expect.objectContaining({ name: "content:call:0", status: "succeeded" })]));
    expect((await readPending(database, pending.id))!.status).toBe("applied");
    expect((await readReview(database, review.id))!.status).toBe("published");
  });

  it("reconciles an uncertain menu write against the menu state instead of applying it twice", async () => {
    const { database } = makeWorld("emdash");
    const site = (await readSiteById(database, "site-a"))!;
    const pending = await createPending(
      database,
      site,
      "Rename the menu heading.",
      [
        {
          tool: "menu_update",
          args: { name: "primary", label: "Everything" },
          swaps: [],
          expect: { label: "Primary" },
        },
      ],
      "webmaster",
    );
    const review = await freezeContentReview(database, site, pending);
    expect(await claimReview(database, "site-a", review.id)).toBe(true);
    const operation = await createPublishOperation(database, site, { reviewId: review.id, changeId: pending.id, requestedBy: "owner" });
    const menu = { label: "Primary" };
    let calls = 0;
    const menus: MenuGateway = {
      read: async () => ({ label: menu.label, items: [] }),
      apply: async (_database, _site, _tool, args) => {
        calls += 1;
        menu.label = String(args.label);
        if (calls === 1) throw new Error("timed out after the menu was written");
      },
    };

    await runPublishOperation(database, operation.operation!.id, { menus });
    expect((await readPublishOperation(database, operation.operation!.id))!.status).toBe("partial");
    expect(calls).toBe(1);
    await retryPublishOperation(database, operation.operation!.id);
    await runPublishOperation(database, operation.operation!.id, { menus });
    // The menu already holds the proposed heading: reconciled succeeded, never applied again.
    expect(calls).toBe(1);
    expect((await readPublishOperation(database, operation.operation!.id))!.status).toBe("succeeded");
    expect((await readPending(database, pending.id))!.status).toBe("applied");
    expect((await readReview(database, review.id))!.status).toBe("published");
  });
});

describe("conditional publish outcomes through the operation", () => {
  it("publishes with the fresh view's _rev when the approved draft is confirmed live", async () => {
    const { database } = makeWorld("emdash");
    const site = (await readSiteById(database, "site-a"))!;
    const pending = await createPending(
      database,
      site,
      "Publish the draft.",
      [
        {
          tool: "publish_draft",
          args: { collection: "pages", id: "pg_home", title: "Home" },
          swaps: [],
          expect: { live_revision: "live-1", draft_revision: "draft-1" },
        },
      ],
      "webmaster",
    );
    const review = await freezeContentReview(database, site, pending);
    expect(await claimReview(database, "site-a", review.id)).toBe(true);
    const operation = await createPublishOperation(database, site, { reviewId: review.id, changeId: pending.id, requestedBy: "owner" });
    const drafts = fakeDrafts({
      "pages/pg_home": { liveRevision: "live-1", draftRevision: "draft-1", live: { title: "Old" }, rev: "rev-pg-home" },
    });

    await runPublishOperation(database, operation.operation!.id, { drafts: drafts.gateway });

    expect(drafts.publishedRevs).toEqual([{ key: "pages/pg_home", rev: "rev-pg-home" }]);
    expect((await readPending(database, pending.id))!.status).toBe("applied");
    expect((await readPublishOperation(database, operation.operation!.id))!.status).toBe("succeeded");
    expect((await readReview(database, review.id))!.status).toBe("published");
  });

  it("treats a stale conditional publish refusal as a clean failure with no retry offered", async () => {
    const { database } = makeWorld("emdash");
    const site = (await readSiteById(database, "site-a"))!;
    const pending = await createPending(
      database,
      site,
      "Publish the draft.",
      [
        {
          tool: "publish_draft",
          args: { collection: "pages", id: "pg_home", title: "Home" },
          swaps: [],
          expect: { live_revision: "live-1", draft_revision: "draft-1" },
        },
      ],
      "webmaster",
    );
    const review = await freezeContentReview(database, site, pending);
    expect(await claimReview(database, "site-a", review.id)).toBe(true);
    const operation = await createPublishOperation(database, site, { reviewId: review.id, changeId: pending.id, requestedBy: "owner" });
    const drafts = fakeDrafts({ "pages/pg_home": { liveRevision: "live-1", draftRevision: "draft-1", live: { title: "Old" } } });
    drafts.fail("pages/pg_home", { kind: "conflict" });

    await runPublishOperation(database, operation.operation!.id, { drafts: drafts.gateway });

    const failed = (await readPublishOperation(database, operation.operation!.id))!;
    expect(failed.status).toBe("failed");
    expect(failed.error).toContain("The site changed since this was prepared");
    expect(failed.steps).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: "content:call:0", status: "failed", retryable: false })]),
    );
    expect((await readPending(database, pending.id))!.status).toBe("stale");
    expect((await readReview(database, review.id))!.status).toBe("failed");
    expect((await readReview(database, review.id))!.error).toContain("The site changed since this was prepared");
    expect(canRetryOperation(failed)).toBe(false);
    const note = state.sqlite
      .prepare("SELECT body FROM chat_messages WHERE site_id = 'site-a' ORDER BY rowid DESC LIMIT 1")
      .get() as { body: string };
    expect(note.body).toContain("nothing on your live site moved");
  });

  it("treats an unverifiable publish success as uncertain, keeps the change pending, and reconciles without a second publish", async () => {
    const { database } = makeWorld("emdash");
    const site = (await readSiteById(database, "site-a"))!;
    const pending = await createPending(
      database,
      site,
      "Publish the draft.",
      [
        {
          tool: "publish_draft",
          args: { collection: "pages", id: "pg_home", title: "Home" },
          swaps: [],
          expect: { live_revision: "live-1", draft_revision: "draft-1" },
        },
      ],
      "webmaster",
    );
    const review = await freezeContentReview(database, site, pending);
    expect(await claimReview(database, "site-a", review.id)).toBe(true);
    const operation = await createPublishOperation(database, site, { reviewId: review.id, changeId: pending.id, requestedBy: "owner" });
    const drafts = fakeDrafts({ "pages/pg_home": { liveRevision: "live-1", draftRevision: "draft-1", live: { title: "Old" } } });
    drafts.fail("pages/pg_home", { kind: "verification", applyBeforeThrow: true });

    await runPublishOperation(database, operation.operation!.id, { drafts: drafts.gateway });

    const partial = (await readPublishOperation(database, operation.operation!.id))!;
    expect(partial.status).toBe("partial");
    expect(partial.error).toContain("could not be verified");
    expect(partial.steps).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: "content:call:0", status: "uncertain", retryable: true })]),
    );
    expect((await readPending(database, pending.id))!.status).toBe("pending");
    expect((await readReview(database, review.id))!.status).toBe("failed");
    expect(drafts.published).toEqual(["pages/pg_home"]);
    expect(canRetryOperation(partial)).toBe(true);

    const retried = await retryPublishOperation(database, partial.id);
    expect(retried.error).toBeNull();
    await runPublishOperation(database, partial.id, { drafts: drafts.gateway });

    // The draft is already live: reconciliation marks it succeeded and never repeats the POST.
    expect(drafts.published).toEqual(["pages/pg_home"]);
    expect((await readPending(database, pending.id))!.status).toBe("applied");
    const done = (await readPublishOperation(database, partial.id))!;
    expect(done.status).toBe("succeeded");
    expect(done.steps).toEqual(expect.arrayContaining([expect.objectContaining({ name: "content:call:0", status: "succeeded" })]));
    expect((await readReview(database, review.id))!.status).toBe("published");
  });

  it("records a stale publish conflict cleanly and publishes no later item in the batch", async () => {
    const { database } = makeWorld("emdash");
    const site = (await readSiteById(database, "site-a"))!;
    const pending = await createPending(
      database,
      site,
      "Two page changes.",
      [
        {
          tool: "publish_draft",
          args: { collection: "pages", id: "pg_one", title: "One" },
          swaps: [],
          expect: { live_revision: "live-1", draft_revision: "draft-1" },
        },
        {
          tool: "publish_draft",
          args: { collection: "pages", id: "pg_two", title: "Two" },
          swaps: [],
          expect: { live_revision: "live-2", draft_revision: "draft-2" },
        },
        {
          tool: "publish_draft",
          args: { collection: "pages", id: "pg_three", title: "Three" },
          swaps: [],
          expect: { live_revision: "live-3", draft_revision: "draft-3" },
        },
      ],
      "webmaster",
    );
    const review = await freezeContentReview(database, site, pending);
    expect(await claimReview(database, "site-a", review.id)).toBe(true);
    const operation = await createPublishOperation(database, site, { reviewId: review.id, changeId: pending.id, requestedBy: "owner" });
    const drafts = fakeDrafts({
      "pages/pg_one": { liveRevision: "live-1", draftRevision: "draft-1", live: { title: "Old one" } },
      "pages/pg_two": { liveRevision: "live-2", draftRevision: "draft-2", live: { title: "Old two" } },
      "pages/pg_three": { liveRevision: "live-3", draftRevision: "draft-3", live: { title: "Old three" } },
    });
    drafts.fail("pages/pg_two", { kind: "conflict" });

    await runPublishOperation(database, operation.operation!.id, { drafts: drafts.gateway });

    const after = (await readPublishOperation(database, operation.operation!.id))!;
    expect(after.status).toBe("partial");
    expect(after.error).toContain("The site changed since this was prepared");
    expect(after.steps).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "content:call:0", status: "succeeded", attempt: 1 }),
        expect.objectContaining({ name: "content:call:1", status: "failed", retryable: false }),
      ]),
    );
    expect(after.steps.some((step) => step.name === "content:call:2")).toBe(false);
    expect(drafts.published).toEqual(["pages/pg_one", "pages/pg_two"]);
    expect((await readPending(database, pending.id))!.status).toBe("stale");
    expect(canRetryOperation(after)).toBe(false);
    const refused = await retryPublishOperation(database, after.id);
    expect(refused.error).toBeTruthy();
    await runPublishOperation(database, after.id, { drafts: drafts.gateway });
    expect(drafts.published).toEqual(["pages/pg_one", "pages/pg_two"]);
    expect((await readPending(database, pending.id))!.status).toBe("stale");
  });

  it("stops a batch on an unverifiable publish success without applying the change", async () => {
    const { database } = makeWorld("emdash");
    const site = (await readSiteById(database, "site-a"))!;
    const pending = await createPending(
      database,
      site,
      "Two page changes.",
      [
        {
          tool: "publish_draft",
          args: { collection: "pages", id: "pg_one", title: "One" },
          swaps: [],
          expect: { live_revision: "live-1", draft_revision: "draft-1" },
        },
        {
          tool: "publish_draft",
          args: { collection: "pages", id: "pg_two", title: "Two" },
          swaps: [],
          expect: { live_revision: "live-2", draft_revision: "draft-2" },
        },
      ],
      "webmaster",
    );
    const review = await freezeContentReview(database, site, pending);
    expect(await claimReview(database, "site-a", review.id)).toBe(true);
    const operation = await createPublishOperation(database, site, { reviewId: review.id, changeId: pending.id, requestedBy: "owner" });
    const drafts = fakeDrafts({
      "pages/pg_one": { liveRevision: "live-1", draftRevision: "draft-1", live: { title: "Old one" } },
      "pages/pg_two": { liveRevision: "live-2", draftRevision: "draft-2", live: { title: "Old two" } },
    });
    drafts.fail("pages/pg_one", { kind: "verification", applyBeforeThrow: true });

    await runPublishOperation(database, operation.operation!.id, { drafts: drafts.gateway });

    const after = (await readPublishOperation(database, operation.operation!.id))!;
    expect(after.status).toBe("partial");
    expect(after.steps).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: "content:call:0", status: "uncertain" })]),
    );
    expect(after.steps.some((step) => step.name === "content:call:1")).toBe(false);
    expect(drafts.published).toEqual(["pages/pg_one"]);
    expect((await readPending(database, pending.id))!.status).toBe("pending");
  });
});

describe("code publishing through the operation", () => {
  it("merges and dispatches once, records the release id/review id, and waits for the release to settle the review", async () => {
    const { database } = makeWorld("wix", "owner/site");
    const site = (await readSiteById(database, "site-a"))!;
    const proposal = await createProposal(database, proposalInput());
    const review = await freezeReview(database, site, {
      message: proposal.message,
      proposalId: proposal.id,
      author: "owner",
      content: contentBody,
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
    const review = await freezeReview(database, site, {
      message: proposal.message,
      proposalId: proposal.id,
      author: "owner",
      content: contentBody,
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
    const review = await freezeReview(database, site, {
      message: proposal.message,
      proposalId: proposal.id,
      author: "owner",
      content: contentBody,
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
    const review = await freezeReview(database, site, {
      message: proposal.message,
      proposalId: proposal.id,
      author: "owner",
      content: contentBody,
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
});

describe("mixed content and code review under one operation", () => {
  async function mixedWorld() {
    const made = makeWorld("emdash", "owner/site");
    const database = made.database;
    const site = (await readSiteById(database, "site-a"))!;
    const pending = await createPending(
      database,
      site,
      "Update the words and the spacing.",
      [
        {
          tool: "publish_draft" as const,
          args: { collection: "pages", id: "pg_home", title: "Home" },
          swaps: [],
          expect: { live_revision: "live-1", draft_revision: "draft-1" },
        },
      ],
      "webmaster",
    );
    const proposal = await createProposal(
      database,
      proposalInput({
        message: "Change the spacing",
        revision: {
          identity: MIXED_IDENTITY,
          state: "prepared",
          baseCommit: MIXED_BASE,
          tree: TREE,
          manifest: [],
          manifestTotal: 0,
          error: null,
          preparedAt: null,
        },
      }),
    );
    await markStaged(database, proposal.id, {
      branch: proposal.branch,
      revision: MIXED_IDENTITY,
      sha: STAGED_SHA,
      tree: TREE,
    });
    const review = await freezeReview(database, site, {
      message: "Update the words and the spacing.",
      changeId: pending.id,
      proposalId: proposal.id,
      identity: MIXED_IDENTITY,
      baseCommit: MIXED_BASE,
      tree: TREE,
      author: "owner",
      calls: pending.calls,
      content: contentBody,
    });
    expect(await claimReview(database, "site-a", review.id)).toBe(true);
    const operation = await createPublishOperation(database, site, {
      reviewId: review.id,
      changeId: pending.id,
      proposalId: proposal.id,
      requestedBy: "owner",
    });
    const drafts = fakeDrafts({ "pages/pg_home": { liveRevision: "live-1", draftRevision: "draft-1", live: { title: "Old" } } });
    return { database, site, pending, proposal, review, operation: operation.operation!, drafts };
  }

  it("applies content and starts code release, reports partial when the build dispatch fails, and retries only the code half", async () => {
    const { database, pending, proposal, review, operation, drafts } = await mixedWorld();
    state.answers = [
      { status: 200, body: { sha: MERGED_SHA } },
      { status: 200, body: { tree: { sha: TREE } } },
      { status: 500, body: { message: "dispatch unavailable" } },
    ];
    const watchers: { kind: string; releaseId: string; proposalId: string }[] = [];

    await runPublishOperation(database, operation.id, {
      drafts: drafts.gateway,
      enqueue: async (job) => {
        watchers.push(job);
      },
    });

    expect(drafts.published).toEqual(["pages/pg_home"]);
    expect((await readPending(database, pending.id))!.status).toBe("applied");
    const partial = (await readPublishOperation(database, operation.id))!;
    expect(partial.status).toBe("partial");
    expect(partial.error).toContain("Content changes are live");
    expect(partial.error).toContain("did not confirm the release");
    const failed = (await readReview(database, review.id))!;
    expect(failed.status).toBe("failed");
    expect(failed.error).toContain("Content changes are live");
    expect((state.sqlite.prepare("SELECT COUNT(*) AS n FROM site_releases WHERE site_id = 'site-a'").get() as { n: number }).n).toBe(0);
    expect(partial.steps).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "content:call:0", status: "succeeded" }),
        expect.objectContaining({ name: "code:merge", status: "succeeded" }),
        expect.objectContaining({ name: "code:dispatch", status: "uncertain" }),
      ]),
    );

    state.fetchCalls = [];
    state.answers = [{ status: 200, body: { workflow_runs: [hostedRun(88)] } }];
    await retryPublishOperation(database, operation.id);
    await runPublishOperation(database, operation.id, {
      drafts: drafts.gateway,
      enqueue: async (job) => {
        watchers.push(job);
      },
    });

    // Content already applied: no second CMS publish, no second merge; the dispatch is reconciled.
    expect(drafts.published).toEqual(["pages/pg_home"]);
    expect(state.fetchCalls.map((call) => `${call.method} ${new URL(call.url).pathname}`)).toEqual([
      `GET /repos/${PLATFORM}/actions/workflows/build.yml/runs`,
    ]);
    const release = await releaseForReview(database, review.id);
    expect(release?.state).toBe("dispatched");
    expect(release?.repo).toBe(PLATFORM);
    expect(release?.runId).toBe("88");
    expect(watchers).toHaveLength(1);
    expect((await readPublishOperation(database, operation.id))!.status).toBe("running");
    expect((await readReview(database, review.id))!.status).toBe("publishing");

    state.answers = [{ status: 200, body: hostedRun(88, "completed", "success") }];
    await refreshRelease(database, release!);
    expect((await readReview(database, review.id))!.status).toBe("published");
    expect((await readProposal(database, proposal.id))!.status).toBe("released");
  });

  it("reports partial honestly when content is live but the release build later fails", async () => {
    const { database, pending, review, operation, drafts } = await mixedWorld();
    state.answers = [
      { status: 200, body: { sha: MERGED_SHA } },
      { status: 200, body: { tree: { sha: TREE } } },
      { status: 200, body: { workflow_run_id: 99, run_url: `https://api.github.com/repos/${PLATFORM}/actions/runs/99` } },
    ];
    await runPublishOperation(database, operation.id, { drafts: drafts.gateway, enqueue: async () => undefined });
    const release = (await releaseForReview(database, review.id))!;
    expect((await readPending(database, pending.id))!.status).toBe("applied");
    expect((await readPublishOperation(database, operation.id))!.status).toBe("running");

    state.answers = [
      { status: 200, body: hostedRun(99, "completed", "failure") },
      { status: 200, body: { jobs: [{ steps: [{ name: "Publish on Wix", conclusion: "failure" }] }] } },
    ];
    await refreshRelease(database, release);

    const op = (await readPublishOperation(database, operation.id))!;
    expect(op.status).toBe("partial");
    expect(op.error).toContain("Content changes are live");
    expect(op.error).toContain('The build failed at "Publish on Wix"');
    const failed = (await readReview(database, review.id))!;
    expect(failed.status).toBe("failed");
    expect(failed.error).toContain("Content changes are live");
  });

  it("keeps both failures honest when a mixed release also fails after an uncertain content write", async () => {
    const { database, review, operation, drafts } = await mixedWorld();
    drafts.fail("pages/pg_home");
    state.answers = [
      { status: 200, body: { sha: MERGED_SHA } },
      { status: 200, body: { tree: { sha: TREE } } },
      { status: 200, body: { workflow_run_id: 99, run_url: `https://api.github.com/repos/${PLATFORM}/actions/runs/99` } },
    ];
    await runPublishOperation(database, operation.id, { drafts: drafts.gateway, enqueue: async () => undefined });
    const release = (await releaseForReview(database, review.id))!;
    const active = (await readPublishOperation(database, operation.id))!;
    expect(active.status).toBe("running");
    expect(active.error).toContain("network reset");

    state.answers = [
      { status: 200, body: hostedRun(99, "completed", "failure") },
      { status: 200, body: { jobs: [{ steps: [{ name: "Publish on Wix", conclusion: "failure" }] }] } },
    ];
    await refreshRelease(database, release);

    const failed = (await readPublishOperation(database, operation.id))!;
    expect(failed.status).toBe("partial");
    expect(failed.error).toContain("network reset");
    expect(failed.error).toContain('The build failed at "Publish on Wix"');
    expect((await readReview(database, review.id))!.status).toBe("failed");
  });

  it("presents both halves on the preview surface and uses one review for both presses", async () => {
    const { database, pending, proposal, review } = await mixedWorld();
    const { readChange } = await import("@/lib/change-view");
    const { isCurrentReview } = await import("@/lib/site-review");
    const shownPending = await readChange(database, pending.id, review);
    expect(shownPending?.files).toEqual(proposal.files);
    expect(shownPending?.edits.length).toBeGreaterThan(0);
    const shownCode = await readChange(database, proposal.id, review);
    expect(shownCode?.edits.length).toBeGreaterThan(0);
    expect(await isCurrentReview(database, "site-a", { kind: "pending", id: pending.id })).toBe(true);
    expect(await isCurrentReview(database, "site-a", { kind: "code", id: proposal.id })).toBe(true);
  });

  it("refuses a mixed Wix approval press because the native preview cannot represent its held half", async () => {
    const { database } = makeWorld("wix", "owner/site");
    const site = (await readSiteById(database, "site-a"))!;
    const pending = await createPending(database, site, "Words and spacing", [contentCall()], "owner");
    const proposal = await createProposal(database, proposalInput({ message: "Spacing change" }));
    const review = await freezeReview(database, site, {
      message: "Words and spacing",
      changeId: pending.id,
      proposalId: proposal.id,
      identity: "rev-mixed-action",
      author: "owner",
      calls: pending.calls,
      content: contentBody,
    });

    await approve("tenant-a", "site-a", pending.id, review.id);

    expect(await listPublishOperations(database, "site-a")).toEqual([]);
    expect(state.connectorCalls).toEqual([]);
    expect(state.fetchCalls).toEqual([]);
    expect((await readPending(database, pending.id))!.status).toBe("pending");
    expect(state.wixItem.en).toBe("Alpha");
    expect((await readProposal(database, proposal.id))!.status).toBe("proposed");
    expect((await readReview(database, review.id))!.status).toBe("ready");
    expect((state.sqlite.prepare("SELECT COUNT(*) AS n FROM site_releases WHERE site_id = 'site-a'").get() as { n: number }).n).toBe(0);
    const messages = state.sqlite.prepare("SELECT body FROM chat_messages WHERE site_id = 'site-a' ORDER BY rowid DESC LIMIT 1").all() as { body: string }[];
    expect(messages.at(-1)?.body).toContain("Wix's native preview does not include held CMS or Custom Code changes");
  });

  it("retries a mixed operation only from the explicit retry press, for either half's change page", async () => {
    const { database, pending, proposal, review, operation, drafts } = await mixedWorld();
    state.answers = [
      { status: 200, body: { sha: MERGED_SHA } },
      { status: 200, body: { tree: { sha: TREE } } },
      { status: 500, body: { message: "dispatch unavailable" } },
    ];
    await runPublishOperation(database, operation.id, { drafts: drafts.gateway, enqueue: async () => undefined });
    expect((await readPublishOperation(database, operation.id))!.status).toBe("partial");
    expect((await readReview(database, review.id))!.status).toBe("failed");

    state.fetchCalls = [];
    state.answers = [{ status: 200, body: { workflow_runs: [hostedRun(89)] } }];
    const { retryPublishAction } = await import("@/app/c/[customerId]/preview/actions");
    await retryPublishAction("tenant-a", "site-a", proposal.id, review.id).catch((error: unknown) => {
      if (error instanceof Error && error.message.startsWith("NEXT_REDIRECT")) return null;
      throw error;
    });

    // The retry press resumed only the unfinished dispatch; content stayed applied and the
    // 5xx dispatch was reconciled against the run list instead of sent twice.
    expect(drafts.published).toEqual(["pages/pg_home"]);
    expect(state.fetchCalls.map((call) => `${call.method} ${new URL(call.url).pathname}`)).toEqual([
      `GET /repos/${PLATFORM}/actions/workflows/build.yml/runs`,
    ]);
    expect((await readPublishOperation(database, operation.id))!.status).toBe("running");
    expect((await readReview(database, review.id))!.status).toBe("publishing");
    expect((await readPending(database, pending.id))!.status).toBe("applied");
    const messages = state.sqlite.prepare("SELECT body FROM chat_messages WHERE site_id = 'site-a' ORDER BY rowid").all() as { body: string }[];
    expect(messages.some((row) => row.body.includes("Retrying:"))).toBe(true);
    // No success claim while the code release is still building.
    expect(messages.at(-1)?.body).not.toContain("It is live on the site now.");
  });

  it("reports partial when code succeeds and content fails, and retries only the content half", async () => {
    const { database, pending, review, operation, drafts } = await mixedWorld();
    drafts.fail("pages/pg_home", { applyBeforeThrow: false });
    state.answers = [
      { status: 200, body: { sha: MERGED_SHA } },
      { status: 200, body: { tree: { sha: TREE } } },
      { status: 200, body: { workflow_run_id: 90, run_url: `https://api.github.com/repos/${PLATFORM}/actions/runs/90` } },
    ];
    await runPublishOperation(database, operation.id, { drafts: drafts.gateway, enqueue: async () => undefined });

    expect(drafts.published).toEqual(["pages/pg_home"]);
    const release = await releaseForReview(database, review.id);
    expect(release).not.toBeNull();
    expect(release?.state).toBe("dispatched");
    const active = (await readPublishOperation(database, operation.id))!;
    expect(active.status).toBe("running");
    expect(active.error).toContain("code release was started");
    expect(active.error).toContain("network reset");
    expect((await readReview(database, review.id))!.status).toBe("publishing");
    expect((await readPending(database, pending.id))!.status).toBe("pending");
    expect((state.sqlite.prepare("SELECT COUNT(*) AS n FROM site_releases WHERE site_id = 'site-a'").get() as { n: number }).n).toBe(1);

    /* The release must finish before the operation becomes retryable for its unfinished content. */
    state.fetchCalls = [];
    state.answers = [{ status: 200, body: hostedRun(90, "completed", "success") }];
    await refreshRelease(database, release!);
    const partial = (await readPublishOperation(database, operation.id))!;
    expect(partial.status).toBe("partial");
    expect(partial.error).toContain("code release was started");
    expect(partial.error).toContain("network reset");
    expect((await readReview(database, review.id))!.status).toBe("failed");

    state.fetchCalls = [];
    state.answers = [];
    await retryPublishOperation(database, operation.id);
    await runPublishOperation(database, operation.id, { drafts: drafts.gateway, enqueue: async () => undefined });

    // The code release already exists: no GitHub call repeats; only the failed CMS call is retried.
    expect(state.fetchCalls).toEqual([]);
    expect(drafts.published).toEqual(["pages/pg_home", "pages/pg_home"]);
    expect((await readPending(database, pending.id))!.status).toBe("applied");
    expect((state.sqlite.prepare("SELECT COUNT(*) AS n FROM site_releases WHERE site_id = 'site-a'").get() as { n: number }).n).toBe(1);
    const finalOp = (await readPublishOperation(database, operation.id))!;
    expect(finalOp.status).toBe("succeeded");
    expect((await readReview(database, review.id))!.status).toBe("published");
  });

  it("keeps code progress and release_id on a stale CMS conflict after dispatch, and never repeats GitHub on retry", async () => {
    const { database, pending, review, operation, drafts } = await mixedWorld();
    drafts.fail("pages/pg_home", { kind: "conflict" });
    state.answers = [
      { status: 200, body: { sha: MERGED_SHA } },
      { status: 200, body: { tree: { sha: TREE } } },
      { status: 200, body: { workflow_run_id: 91, run_url: `https://api.github.com/repos/${PLATFORM}/actions/runs/91` } },
    ];
    await runPublishOperation(database, operation.id, { drafts: drafts.gateway, enqueue: async () => undefined });

    expect(drafts.published).toEqual(["pages/pg_home"]);
    expect((await readPending(database, pending.id))!.status).toBe("stale");
    const release = await releaseForReview(database, review.id);
    expect(release?.state).toBe("dispatched");
    const active = (await readPublishOperation(database, operation.id))!;
    expect(active.status).toBe("running");
    expect(active.releaseId).toBe(release!.id);
    expect(active.error).toContain("code release was started");
    expect(active.error).toContain("The site changed since this was prepared");
    expect(active.steps).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "content:call:0", status: "failed", retryable: false }),
        expect.objectContaining({ name: "code:dispatch", status: "succeeded" }),
      ]),
    );
    expect((await readReview(database, review.id))!.status).toBe("publishing");
    expect(state.fetchCalls).toHaveLength(3);

    state.fetchCalls = [];
    state.answers = [{ status: 200, body: hostedRun(91, "completed", "success") }];
    await refreshRelease(database, release!);
    const partial = (await readPublishOperation(database, operation.id))!;
    expect(partial.status).toBe("partial");
    expect(partial.releaseId).toBe(release!.id);
    expect(partial.error).toContain("The site changed since this was prepared");
    expect((await readReview(database, review.id))!.status).toBe("failed");
    expect((await readPending(database, pending.id))!.status).toBe("stale");

    state.fetchCalls = [];
    const refused = await retryPublishOperation(database, operation.id);
    expect(refused.error).toBeTruthy();
    await runPublishOperation(database, operation.id, { drafts: drafts.gateway, enqueue: async () => undefined });
    expect(state.fetchCalls).toEqual([]);
    expect(drafts.published).toEqual(["pages/pg_home"]);
    expect((await readPending(database, pending.id))!.status).toBe("stale");
    expect((await readReview(database, review.id))!.status).toBe("failed");
  });

  it("keeps code progress and release_id on an unverifiable CMS publish after dispatch, and retries only the content half", async () => {
    const { database, pending, review, operation, drafts } = await mixedWorld();
    drafts.fail("pages/pg_home", { kind: "verification", applyBeforeThrow: true });
    state.answers = [
      { status: 200, body: { sha: MERGED_SHA } },
      { status: 200, body: { tree: { sha: TREE } } },
      { status: 200, body: { workflow_run_id: 92, run_url: `https://api.github.com/repos/${PLATFORM}/actions/runs/92` } },
    ];
    await runPublishOperation(database, operation.id, { drafts: drafts.gateway, enqueue: async () => undefined });

    expect(drafts.published).toEqual(["pages/pg_home"]);
    expect((await readPending(database, pending.id))!.status).toBe("pending");
    const release = await releaseForReview(database, review.id);
    expect(release?.state).toBe("dispatched");
    const active = (await readPublishOperation(database, operation.id))!;
    expect(active.status).toBe("running");
    expect(active.releaseId).toBe(release!.id);
    expect(active.error).toContain("code release was started");
    expect(active.error).toContain("could not be verified");
    expect(active.steps).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: "content:call:0", status: "uncertain" })]),
    );
    expect((await readReview(database, review.id))!.status).toBe("publishing");
    expect(state.fetchCalls).toHaveLength(3);

    state.fetchCalls = [];
    state.answers = [{ status: 200, body: hostedRun(92, "completed", "success") }];
    await refreshRelease(database, release!);
    const partial = (await readPublishOperation(database, operation.id))!;
    expect(partial.status).toBe("partial");
    expect(partial.releaseId).toBe(release!.id);
    expect(partial.error).toContain("could not be verified");
    expect((await readReview(database, review.id))!.status).toBe("failed");
    expect((await readPending(database, pending.id))!.status).toBe("pending");

    state.fetchCalls = [];
    state.answers = [];
    const retried = await retryPublishOperation(database, operation.id);
    expect(retried.error).toBeNull();
    await runPublishOperation(database, operation.id, { drafts: drafts.gateway, enqueue: async () => undefined });

    // Code already released: no GitHub call repeats; content reconciles without a second POST.
    expect(state.fetchCalls).toEqual([]);
    expect(drafts.published).toEqual(["pages/pg_home"]);
    expect((await readPending(database, pending.id))!.status).toBe("applied");
    const done = (await readPublishOperation(database, operation.id))!;
    expect(done.status).toBe("succeeded");
    expect((await state.sqlite.prepare("SELECT COUNT(*) AS n FROM site_releases WHERE site_id = 'site-a'").get() as { n: number }).n).toBe(1);
    expect((await readReview(database, review.id))!.status).toBe("published");
  });
});

