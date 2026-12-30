import { afterEach, describe, expect, it } from "vitest";

import {
  HttpEditorialActionClient,
  performEditorialAction,
  readEditorialApproval,
  readEditorialDismissals,
  type EditorialActionClient,
  type EditorialActionDeps,
  type EditorialPostSnapshot,
  type EditorialRead,
  type EditorialWrite,
} from "@/lib/editorial-actions";
import { queueMessage, readContentJobRun, type ContentJobMessage, type ContentJobSend } from "@/lib/content-jobs";
import {
  editorialActionCommandId,
  editorialActionCopy,
  editorialFeedAction,
  editorialNotice,
} from "@/lib/editorial-feed";
import { seedTenant, testDatabase } from "./fixtures/fake-d1";
import { startStub, type Stub } from "./fixtures/http-stub";
import type { D1Database } from "@/lib/d1";

/**
 * The owner's durable actions on Editorial posts, exercised against the real migrations.
 * Every test asserts the external effect and the forbidden one: one effect per command id,
 * no call for a wrong customer/site or a stale hash, and no replay after an uncertain answer.
 */

const NOW = Date.parse("2026-12-20T12:00:00Z");
const TENANT_A = "fixture-site-editorial";

function snapshot(
  postId: string,
  state: string,
  hash = "sha256:v1",
  revision = 2,
  tenant = TENANT_A,
  extra: { publish?: boolean; approvalHashes?: Record<string, string> } = {},
): EditorialPostSnapshot {
  return {
    id: postId,
    tenant,
    state,
    locales: ["en"],
    publish: extra.publish ?? false,
    artifacts: {
      en: { locale: "en", revision, status: state === "awaiting_approval" ? "verified" : "held", hash },
    },
    approval: {
      hashes: extra.approvalHashes ?? {},
      approvedAt: "",
      approvedBy: "",
      reference: "",
    },
    error: "",
  };
}

class FakeEditorial implements EditorialActionClient {
  posts = new Map<string, EditorialPostSnapshot>();
  reads: string[] = [];
  /** Ordered log of every write call. */
  calls: { action: "retry" | "cancel" | "approve"; postId: string; reason?: string; reference?: string }[] = [];
  retryMode: "normal" | "uncertain" = "normal";
  cancelMode: "normal" | "uncertain" = "normal";
  approveMode: "normal" | "uncertain" | "mismatch" | "publish_failed" = "normal";
  readMode: "normal" | "unavailable" | "not_found" = "normal";

  async readPost(postId: string): Promise<EditorialRead> {
    this.reads.push(postId);
    if (this.readMode === "unavailable") return { state: "unavailable" };
    if (this.readMode === "not_found") return { state: "not_found" };
    const post = this.posts.get(postId);
    return post ? { state: "ok", post } : { state: "not_found" };
  }

  async retry(postId: string, reason: string): Promise<EditorialWrite> {
    this.calls.push({ action: "retry", postId, reason });
    if (this.retryMode === "uncertain") return { state: "uncertain" };
    const post = this.posts.get(postId);
    if (!post) return { state: "not_found" };
    post.state = "queued";
    return { state: "ok", post };
  }

  async cancel(postId: string, reason: string): Promise<EditorialWrite> {
    this.calls.push({ action: "cancel", postId, reason });
    if (this.cancelMode === "uncertain") return { state: "uncertain" };
    const post = this.posts.get(postId);
    if (!post) return { state: "not_found" };
    // The deployed Editorial cancel returns a terminal post unchanged.
    if (!["published", "cancelled", "held", "failed"].includes(post.state)) post.state = "cancelled";
    return { state: "ok", post };
  }

  async approve(postId: string, reference: string): Promise<EditorialWrite> {
    this.calls.push({ action: "approve", postId, reference });
    if (this.approveMode === "uncertain") return { state: "uncertain" };
    const post = this.posts.get(postId);
    if (!post) return { state: "not_found" };
    if (post.state !== "awaiting_approval") {
      return { state: "refused", status: 409, detail: `post is ${post.state}, not awaiting_approval` };
    }
    const hashes = Object.fromEntries(
      Object.entries(post.artifacts)
        .filter(([, artifact]) => Boolean(artifact.hash))
        .map(([locale, artifact]) => [locale, artifact.hash]),
    );
    if (this.approveMode === "mismatch") hashes.en = "sha256:different-version";
    if (this.approveMode === "publish_failed") {
      post.approval = {
        hashes,
        approvedAt: "2026-12-20T12:00:00.000Z",
        approvedBy: "platform-worker",
        reference,
      };
      post.state = "failed";
      post.error = "destination refused the publish";
      // The real HTTP client treats a 5xx (Editorial's publish-failure answer) as uncertain,
      // then reads the post back to learn the approval was recorded and the publish failed.
      return { state: "uncertain" };
    }
    post.approval = {
      hashes,
      approvedAt: "2026-12-20T12:00:00.000Z",
      approvedBy: "platform-worker",
      reference,
    };
    post.state = post.publish ? "published" : "ready";
    return { state: "ok", post };
  }
}

function setup() {
  const { database, sqlite } = testDatabase();
  seedTenant(sqlite, "tenant-a", "fixture-site");
  seedTenant(sqlite, "tenant-b", "fixture-site-b");
  sqlite.prepare("INSERT INTO sites (id, customer_id, url, status) VALUES (?, ?, ?, 'ready')").run("fixture-site", "tenant-a", "https://fixture-a.test");
  sqlite.prepare("INSERT INTO sites (id, customer_id, url, status) VALUES (?, ?, ?, 'ready')").run("fixture-site-b", "tenant-b", "https://fixture-b.test");
  const editorial = new FakeEditorial();
  return { database, sqlite, editorial, deps: { editorial } };
}

type ItemSeed = {
  id: string;
  customerId?: string;
  customerKey?: string;
  kind?: "social_post" | "article";
  state?: string;
  reason?: string;
  source?: string;
  sourceRef?: string;
  contentHash?: string | null;
  contentRevision?: number | null;
  contentPublish?: number | null;
  locale?: string;
  happenedAt?: string;
};

function seedItem(sqlite: ReturnType<typeof testDatabase>["sqlite"], overrides: ItemSeed): void {
  const kind = overrides.kind ?? "social_post";
  sqlite
    .prepare(
      `INSERT INTO items
        (id, customer_id, customer_key, lane_id, kind, state, title, body, reason, locale, happened_at,
         notes, source, source_ref, observed_at, content_hash, content_revision, content_publish)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      overrides.id,
      overrides.customerId ?? "tenant-a",
      overrides.customerKey ?? `editorial_tenant:${TENANT_A}`,
      kind === "article" ? "articles" : "social",
      kind,
      overrides.state ?? "needs_you",
      kind === "article" ? "An article waiting" : "A held post",
      "Fixture body for the card.",
      overrides.reason ??
        (kind === "article"
          ? "Written and verified; waiting for approval before it is published."
          : "The editorial gate held it: FACT_UNSUPPORTED: a cover line states 89%"),
      overrides.locale ?? "en",
      overrides.happenedAt ?? "2026-12-20T10:00:00.000Z",
      overrides.source ?? "editorial:social",
      overrides.sourceRef ?? "post-held",
      "2026-12-20T10:00:00.000Z",
      overrides.contentHash !== undefined
        ? overrides.contentHash
        : (kind === "article" ? "sha256:v1" : "sha256:held"),
      overrides.contentRevision !== undefined
        ? overrides.contentRevision
        : (kind === "article" ? 2 : 1),
      overrides.contentPublish !== undefined
        ? overrides.contentPublish
        : (kind === "article" ? 1 : 0),
    );
}

function seedContentJob(sqlite: ReturnType<typeof testDatabase>["sqlite"]): { jobId: string; runId: string; itemId: string } {
  const now = "2026-12-20T10:00:00.000Z";
  sqlite
    .prepare(
      `INSERT INTO content_jobs
        (id, customer_id, content_kind, instruction, subject, locales_json, destination_ref,
         delivery, state, revision, created_by, created_at, updated_at)
       VALUES ('job-1', 'tenant-a', 'article', 'Write a fixture article', 'Fixture article',
               '["en"]', 'fixture-site', 'publish', 'active', 1, 'fixture-owner', ?, ?)`,
    )
    .run(now, now);
  sqlite
    .prepare(
      `INSERT INTO content_job_runs
        (id, job_id, definition_revision, definition_json, occurrence_key, trigger, stage, outcome,
         reason_code, generation_key, editorial_post_id, artifact_hash, assessment, created_at, updated_at)
       VALUES ('run-1', 'job-1', 1, '{}', 'manual:fixture', 'manual', 'draft_projected', 'held',
               'approval_required', 'fixture-generation', 'post-job', 'sha256:v1', 'verified', ?, ?)`,
    )
    .run(now, now);
  seedItem(sqlite, {
    id: "item-job",
    kind: "article",
    reason: "approval_required",
    source: "platform:content-job",
    sourceRef: "run-1",
    contentHash: "sha256:v1",
    contentRevision: null,
    contentPublish: 1,
  });
  return { jobId: "job-1", runId: "run-1", itemId: "item-job" };
}

type RunInput = {
  itemId: string;
  action: "retry" | "cancel" | "approve";
  commandId?: string;
  reason?: string;
  expectedHash?: string | null;
  expectedRevision?: number | null;
  customerId?: string;
  siteId?: string;
};

/** The same deterministic command id the feed builds for the item version it rendered. */
function cmd(ctx: ReturnType<typeof setup>, input: { itemId: string; action: "retry" | "cancel" | "approve"; customerId?: string; siteId?: string }): string {
  const row = ctx.sqlite
    .prepare(
      `SELECT i.id, i.customer_id AS customerId, i.source, i.source_ref AS sourceRef,
              i.content_hash AS contentHash, i.content_revision AS contentRevision,
              i.locale, i.happened_at AS happenedAt, r.editorial_post_id AS editorialPostId
         FROM items i LEFT JOIN content_job_runs r ON (i.source = 'platform:content-job' AND r.id = i.source_ref)
        WHERE i.id = ?`,
    )
    .get(input.itemId) as {
    customerId: string;
    source: string;
    sourceRef: string;
    contentHash: string | null;
    contentRevision: number | null;
    locale: string | null;
    happenedAt: string | null;
    editorialPostId: string | null;
  };
  return editorialActionCommandId({
    customerId: input.customerId ?? "tenant-a",
    siteId: input.siteId ?? "fixture-site",
    itemId: input.itemId,
    postId: row.source.startsWith("editorial:") ? row.sourceRef : (row.editorialPostId ?? ""),
    action: input.action,
    contentHash: row.contentHash,
    contentRevision: row.contentRevision,
    locale: row.locale,
    stamp: row.happenedAt,
  });
}

function run(ctx: ReturnType<typeof setup>, overrides: RunInput) {
  return performEditorialAction(
    ctx.database,
    {
      customerId: "tenant-a",
      siteId: "fixture-site",
      actor: "operator-1",
      nowMs: NOW,
      ...overrides,
    },
    ctx.deps,
  );
}

function commandRows(sqlite: ReturnType<typeof testDatabase>["sqlite"]) {
  return sqlite.prepare("SELECT id, status, result_code, result_state, reason FROM editorial_actions ORDER BY rowid").all() as {
    id: string;
    status: string;
    result_code: string | null;
    result_state: string | null;
    reason: string | null;
  }[];
}

const otherStubs: Stub[] = [];
afterEach(async () => {
  await Promise.all(otherStubs.splice(0).map((stub) => stub.close()));
});

describe("owner actions on Editorial posts", () => {
  it("tries a held post again once, even when the same command is submitted twice", async () => {
    const ctx = setup();
    seedItem(ctx.sqlite, { id: "item-held", sourceRef: "post-held" });
    ctx.editorial.posts.set("post-held", snapshot("post-held", "held", "", 1));
    const commandId = cmd(ctx, { itemId: "item-held", action: "retry" });
    const input = { itemId: "item-held", action: "retry" as const, commandId };

    const first = await run(ctx, input);
    expect(first).toMatchObject({ ok: true, code: "retry_sent", status: "succeeded", resultState: "queued", commandId });
    expect(ctx.editorial.calls).toEqual([{ action: "retry", postId: "post-held", reason: "" }]);
    expect(ctx.editorial.reads).toHaveLength(1);

    const second = await run(ctx, input);
    expect(second.code).toBe("retry_sent");
    expect(ctx.editorial.calls).toHaveLength(1);
    expect(ctx.editorial.reads).toHaveLength(1);
    expect(commandRows(ctx.sqlite)).toHaveLength(1);
    // The item is still the collector's record: it changes only when the collector sees it.
    expect(ctx.sqlite.prepare("SELECT state FROM items WHERE id = 'item-held'").get()).toEqual({ state: "needs_you" });
  });

  it("does not retry a post that is already queued, even from a fresh render's command id", async () => {
    const ctx = setup();
    seedItem(ctx.sqlite, { id: "item-held", sourceRef: "post-held" });
    ctx.editorial.posts.set("post-held", snapshot("post-held", "held", "", 1));
    expect((await run(ctx, { itemId: "item-held", action: "retry", commandId: cmd(ctx, { itemId: "item-held", action: "retry" }) })).ok).toBe(true);
    // A later read of the item changes the version stamp, so the card builds a new command id.
    ctx.sqlite.prepare("UPDATE items SET happened_at = '2026-12-20T10:01:00.000Z' WHERE id = 'item-held'").run();
    const second = await run(ctx, { itemId: "item-held", action: "retry", commandId: cmd(ctx, { itemId: "item-held", action: "retry" }) });
    expect(second).toMatchObject({ ok: true, code: "already_checking", resultState: "queued" });
    expect(ctx.editorial.calls).toHaveLength(1);
    expect(commandRows(ctx.sqlite)).toHaveLength(2);
  });

  it("drops a post with the owner's reason, reading the cancelled state back", async () => {
    const ctx = setup();
    seedItem(ctx.sqlite, { id: "item-article", kind: "article", sourceRef: "post-article" });
    ctx.editorial.posts.set("post-article", snapshot("post-article", "awaiting_approval", "sha256:v1", 2));
    const commandId = cmd(ctx, { itemId: "item-article", action: "cancel" });

    const first = await run(ctx, {
      itemId: "item-article",
      action: "cancel",
      commandId,
      reason: "Not right for us",
    });
    expect(first).toMatchObject({ ok: true, code: "cancelled", resultState: "cancelled" });
    expect(ctx.editorial.calls).toEqual([{ action: "cancel", postId: "post-article", reason: "Not right for us" }]);
    expect(ctx.sqlite.prepare("SELECT status FROM editorial_actions WHERE id = ?").get(commandId)).toEqual({
      status: "succeeded",
    });
    expect(commandRows(ctx.sqlite)[0]).toMatchObject({ reason: "Not right for us", result_code: "cancelled" });

    const second = await run(ctx, {
      itemId: "item-article",
      action: "cancel",
      commandId,
      reason: "Not right for us",
    });
    expect(second.code).toBe("cancelled");
    expect(ctx.editorial.calls).toHaveLength(1);
  });

  it("requires a reason to drop and records nothing without one", async () => {
    const ctx = setup();
    seedItem(ctx.sqlite, { id: "item-article", kind: "article", sourceRef: "post-article" });
    ctx.editorial.posts.set("post-article", snapshot("post-article", "awaiting_approval"));
    const outcome = await run(ctx, { itemId: "item-article", action: "cancel", commandId: cmd(ctx, { itemId: "item-article", action: "cancel" }), reason: "  " });
    expect(outcome).toMatchObject({ ok: false, code: "reason_required", status: "failed" });
    expect(ctx.editorial.calls).toHaveLength(0);
    expect(commandRows(ctx.sqlite)).toHaveLength(0);
    expect(outcome.notice.line).toBe("Add a short reason so we know why you're dropping it.");
  });

  it("approves a publish-policy post: pre-read hash gate, Editorial approve, published read-back", async () => {
    const ctx = setup();
    seedItem(ctx.sqlite, { id: "item-article", kind: "article", sourceRef: "post-article", contentHash: "sha256:v1", contentRevision: 2, contentPublish: 1 });
    ctx.editorial.posts.set("post-article", snapshot("post-article", "awaiting_approval", "sha256:v1", 2, TENANT_A, { publish: true }));
    const commandId = cmd(ctx, { itemId: "item-article", action: "approve" });

    const first = await run(ctx, {
      itemId: "item-article",
      action: "approve",
      commandId,
      expectedHash: "sha256:v1",
      expectedRevision: 2,
    });
    expect(first).toMatchObject({ ok: true, code: "approved", status: "succeeded", resultState: "published" });
    expect(first.notice.line).toBe("Editorial says this is published.");
    expect(ctx.editorial.calls).toEqual([{ action: "approve", postId: "post-article", reference: `platform-feed:${commandId}` }]);
    expect(ctx.editorial.reads).toHaveLength(2);
    expect(ctx.editorial.posts.get("post-article")!.state).toBe("published");
    expect(await readEditorialApproval(ctx.database, TENANT_A, "post-article", "sha256:v1", "en")).toMatchObject({
      actionId: commandId,
      actor: "operator-1",
      locale: "en",
    });
    // Platform approval does not mark the item published; the collector does when it sees it.
    expect(ctx.sqlite.prepare("SELECT state FROM items WHERE id = 'item-article'").get()).toEqual({ state: "needs_you" });
    expect(ctx.sqlite.prepare("SELECT COUNT(*) AS n FROM editorial_approvals").get()).toEqual({ n: 1 });
    expect(commandRows(ctx.sqlite)[0]).toMatchObject({ result_code: "approved", result_state: "published" });

    // A double press of the same command is one effect and no second Editorial call.
    const repeated = await run(ctx, {
      itemId: "item-article",
      action: "approve",
      commandId,
      expectedHash: "sha256:v1",
      expectedRevision: 2,
    });
    expect(repeated).toMatchObject({ ok: true, code: "approved", resultState: "published" });
    expect(ctx.editorial.calls).toHaveLength(1);
    expect(ctx.editorial.reads).toHaveLength(2);
    expect(commandRows(ctx.sqlite)).toHaveLength(1);

    // A new render names a new command, but the live approved hash still resolves to one approval.
    ctx.sqlite.prepare("UPDATE items SET happened_at = '2026-12-20T10:05:00.000Z' WHERE id = 'item-article'").run();
    const second = await run(ctx, {
      itemId: "item-article",
      action: "approve",
      commandId: cmd(ctx, { itemId: "item-article", action: "approve" }),
      expectedHash: "sha256:v1",
      expectedRevision: 2,
    });
    expect(second).toMatchObject({ ok: true, code: "already_approved", resultState: "published" });
    expect(ctx.editorial.calls).toHaveLength(1);
    expect(ctx.sqlite.prepare("SELECT COUNT(*) AS n FROM editorial_approvals").get()).toEqual({ n: 1 });
    expect(commandRows(ctx.sqlite).filter((row) => row.status === "succeeded")).toHaveLength(2);
  });

  it("approves a non-publish article to ready and shows Editorial's ready read-back", async () => {
    const ctx = setup();
    seedItem(ctx.sqlite, { id: "item-article", kind: "article", sourceRef: "post-article", contentHash: "sha256:v1", contentRevision: 2, contentPublish: 0 });
    ctx.editorial.posts.set("post-article", snapshot("post-article", "awaiting_approval", "sha256:v1", 2, TENANT_A, { publish: false }));
    const outcome = await run(ctx, {
      itemId: "item-article",
      action: "approve",
      commandId: cmd(ctx, { itemId: "item-article", action: "approve" }),
      expectedHash: "sha256:v1",
      expectedRevision: 2,
    });
    expect(outcome).toMatchObject({ ok: true, code: "approved", status: "succeeded", resultState: "ready" });
    expect(outcome.notice.line).toBe("Approved. It's ready to go out.");
    expect(ctx.editorial.calls).toEqual([
      { action: "approve", postId: "post-article", reference: `platform-feed:${cmd(ctx, { itemId: "item-article", action: "approve" })}` },
    ]);
    expect(ctx.editorial.reads).toHaveLength(2);
    expect(ctx.editorial.posts.get("post-article")!.state).toBe("ready");
    expect(ctx.sqlite.prepare("SELECT COUNT(*) AS n FROM editorial_approvals").get()).toEqual({ n: 1 });
  });

  it("refuses a read-back approval whose recorded hash differs and never calls approve again", async () => {
    const ctx = setup();
    seedItem(ctx.sqlite, { id: "item-article", kind: "article", sourceRef: "post-article", contentHash: "sha256:v1", contentRevision: 2, contentPublish: 1 });
    ctx.editorial.posts.set("post-article", snapshot("post-article", "awaiting_approval", "sha256:v1", 2, TENANT_A, { publish: true }));
    ctx.editorial.approveMode = "mismatch";
    const commandId = cmd(ctx, { itemId: "item-article", action: "approve" });
    const input = {
      itemId: "item-article",
      action: "approve" as const,
      commandId,
      expectedHash: "sha256:v1",
      expectedRevision: 2,
    };

    const first = await run(ctx, input);
    expect(first).toMatchObject({ ok: false, code: "approval_hash_mismatch", status: "failed", resultState: "published" });
    expect(first.notice.line).toBe(
      "Editorial approved a different version than the one you looked at. We didn't try again; refresh to see the current version.",
    );
    expect(ctx.editorial.calls).toHaveLength(1);
    expect(ctx.editorial.reads).toHaveLength(2);
    expect(ctx.sqlite.prepare("SELECT COUNT(*) AS n FROM editorial_approvals").get()).toEqual({ n: 0 });
    expect(commandRows(ctx.sqlite)[0]).toMatchObject({ status: "failed", result_code: "approval_hash_mismatch" });

    const repeated = await run(ctx, input);
    expect(repeated).toMatchObject({ ok: false, code: "approval_hash_mismatch" });
    expect(ctx.editorial.calls).toHaveLength(1);
    expect(ctx.editorial.reads).toHaveLength(2);
    expect(commandRows(ctx.sqlite)).toHaveLength(1);
    expect(ctx.sqlite.prepare("SELECT COUNT(*) AS n FROM editorial_approvals").get()).toEqual({ n: 0 });
  });

  it("reports a failed publish after a recorded approval plainly and never approves again", async () => {
    const ctx = setup();
    seedItem(ctx.sqlite, { id: "item-article", kind: "article", sourceRef: "post-article", contentHash: "sha256:v1", contentRevision: 2, contentPublish: 1 });
    ctx.editorial.posts.set("post-article", snapshot("post-article", "awaiting_approval", "sha256:v1", 2, TENANT_A, { publish: true }));
    // The real Editorial route answers a failed publish with 502 and records the approval first.
    ctx.editorial.approveMode = "publish_failed";
    const commandId = cmd(ctx, { itemId: "item-article", action: "approve" });
    const input = {
      itemId: "item-article",
      action: "approve" as const,
      commandId,
      expectedHash: "sha256:v1",
      expectedRevision: 2,
    };

    const first = await run(ctx, input);
    expect(first).toMatchObject({ ok: false, code: "approved_publish_failed", status: "failed", resultState: "failed" });
    expect(first.notice.line).toBe(
      "Editorial approved it, but it couldn't publish it. Refresh to see what is wrong.",
    );
    expect(ctx.editorial.calls).toHaveLength(1);
    expect(ctx.sqlite.prepare("SELECT COUNT(*) AS n FROM editorial_approvals").get()).toEqual({ n: 1 });
    expect(commandRows(ctx.sqlite)[0]).toMatchObject({ status: "failed", result_code: "approved_publish_failed" });

    const repeated = await run(ctx, input);
    expect(repeated).toMatchObject({ ok: false, code: "approved_publish_failed" });
    expect(ctx.editorial.calls).toHaveLength(1);
    expect(ctx.sqlite.prepare("SELECT COUNT(*) AS n FROM editorial_approvals").get()).toEqual({ n: 1 });
  });

  it("waits for a read-back after an uncertain approval and never replays the approve call", async () => {
    const ctx = setup();
    seedItem(ctx.sqlite, { id: "item-article", kind: "article", sourceRef: "post-article", contentHash: "sha256:v1", contentRevision: 2, contentPublish: 0 });
    const post = snapshot("post-article", "awaiting_approval", "sha256:v1", 2, TENANT_A, { publish: false });
    ctx.editorial.posts.set("post-article", post);
    ctx.editorial.approveMode = "uncertain";
    const commandId = cmd(ctx, { itemId: "item-article", action: "approve" });
    const input = {
      itemId: "item-article",
      action: "approve" as const,
      commandId,
      expectedHash: "sha256:v1",
      expectedRevision: 2,
    };

    const first = await run(ctx, input);
    expect(first).toMatchObject({ ok: false, code: "uncertain", status: "uncertain" });
    expect(ctx.editorial.calls).toHaveLength(1);
    expect(ctx.editorial.reads).toHaveLength(2);

    const second = await run(ctx, input);
    expect(second).toMatchObject({ ok: false, code: "uncertain", status: "uncertain" });
    expect(ctx.editorial.calls).toHaveLength(1);

    // Editorial actually applied it; the read-back settles the same command without a replay.
    post.approval = { hashes: { en: "sha256:v1" }, approvedAt: "2026-12-20T12:00:00.000Z", approvedBy: "platform-worker", reference: "" };
    post.state = "ready";
    const settled = await run(ctx, input);
    expect(settled).toMatchObject({ ok: true, code: "approved", status: "succeeded", resultState: "ready" });
    expect(ctx.editorial.calls).toHaveLength(1);
    expect(ctx.sqlite.prepare("SELECT COUNT(*) AS n FROM editorial_approvals").get()).toEqual({ n: 1 });
  });

  it("refuses a stale artifact hash or revision and writes no approval", async () => {
    const ctx = setup();
    seedItem(ctx.sqlite, { id: "item-article", kind: "article", sourceRef: "post-article", contentHash: "sha256:v1", contentRevision: 2 });
    ctx.editorial.posts.set("post-article", snapshot("post-article", "awaiting_approval", "sha256:v2", 3));

    const stale = await run(ctx, {
      itemId: "item-article",
      action: "approve",
      commandId: cmd(ctx, { itemId: "item-article", action: "approve" }),
      expectedHash: "sha256:v1",
      expectedRevision: 2,
    });
    expect(stale).toMatchObject({ ok: false, code: "stale_artifact", status: "failed" });
    expect(stale.notice.line).toBe("This article changed since you looked at it. Look at the new version before approving.");
    expect(ctx.sqlite.prepare("SELECT COUNT(*) AS n FROM editorial_approvals").get()).toEqual({ n: 0 });
    expect(ctx.editorial.calls).toHaveLength(0);
    expect(ctx.sqlite.prepare("SELECT state FROM items WHERE id = 'item-article'").get()).toEqual({ state: "needs_you" });

    const tampered = await run(ctx, {
      itemId: "item-article",
      action: "approve",
      commandId: cmd(ctx, { itemId: "item-article", action: "approve" }),
      expectedHash: "sha256:not-the-one-shown",
      expectedRevision: 2,
    });
    expect(tampered.code).toBe("stale_artifact");
    expect(ctx.sqlite.prepare("SELECT COUNT(*) AS n FROM editorial_approvals").get()).toEqual({ n: 0 });

    // Same hash but a new artifact revision: the exact version the owner saw is gone.
    ctx.editorial.posts.set("post-article", snapshot("post-article", "awaiting_approval", "sha256:v1", 3));
    const oldRevision = await run(ctx, {
      itemId: "item-article",
      action: "approve",
      commandId: cmd(ctx, { itemId: "item-article", action: "approve" }),
      expectedHash: "sha256:v1",
      expectedRevision: 2,
    });
    expect(oldRevision).toMatchObject({ ok: false, code: "stale_artifact" });
    expect(ctx.sqlite.prepare("SELECT COUNT(*) AS n FROM editorial_approvals").get()).toEqual({ n: 0 });
  });

  it("masks a post from a wrong customer or site and refuses a mismatched command id with no write", async () => {
    const ctx = setup();
    seedItem(ctx.sqlite, { id: "item-b", customerId: "tenant-b", customerKey: "editorial_tenant:fixture-site-b-editorial", sourceRef: "post-b" });
    seedItem(ctx.sqlite, { id: "item-held", sourceRef: "post-held" });
    seedItem(ctx.sqlite, { id: "item-other-tenant", customerKey: "editorial_tenant:other-editorial", sourceRef: "post-other" });
    ctx.editorial.posts.set("post-held", snapshot("post-held", "held", "", 1));
    ctx.editorial.posts.set("post-b", snapshot("post-b", "held", "", 1, "fixture-site-b-editorial"));
    ctx.editorial.posts.set("post-other", snapshot("post-other", "held", "", 1, "other-editorial"));

    const wrongCustomer = await run(ctx, { itemId: "item-b", action: "retry" });
    expect(wrongCustomer).toMatchObject({ ok: false, code: "wrong_customer" });

    const wrongSite = await run(ctx, { itemId: "item-held", siteId: "fixture-site-b", action: "retry" });
    expect(wrongSite).toMatchObject({ ok: false, code: "wrong_site" });

    const wrongTenant = await run(ctx, { itemId: "item-other-tenant", action: "retry" });
    expect(wrongTenant).toMatchObject({ ok: false, code: "wrong_site" });

    const staleForm = await run(ctx, { itemId: "item-held", action: "retry", commandId: "ea_forged-old-render" });
    expect(staleForm).toMatchObject({ ok: false, code: "command_mismatch" });
    expect(staleForm.notice.line).toBe("That action doesn't match this post, so nothing was changed.");

    expect(ctx.editorial.calls).toHaveLength(0);
    expect(ctx.editorial.reads).toHaveLength(0);
    expect(commandRows(ctx.sqlite)).toHaveLength(0);
    expect(wrongCustomer.notice.line).toBe("That post isn't on this account, so nothing was changed.");
    expect(wrongSite.notice.line).toBe("That post belongs to a different site, so nothing was changed.");
  });

  it("waits for a readback after an uncertain retry and never replays the write", async () => {
    const ctx = setup();
    seedItem(ctx.sqlite, { id: "item-held", sourceRef: "post-held" });
    ctx.editorial.posts.set("post-held", snapshot("post-held", "held", "", 1));
    ctx.editorial.retryMode = "uncertain";
    const commandId = cmd(ctx, { itemId: "item-held", action: "retry" });

    const first = await run(ctx, { itemId: "item-held", action: "retry", commandId });
    expect(first).toMatchObject({ ok: false, code: "uncertain", status: "uncertain" });
    expect(ctx.editorial.calls).toHaveLength(1);
    expect(ctx.editorial.reads).toHaveLength(2);

    const second = await run(ctx, { itemId: "item-held", action: "retry", commandId });
    expect(second).toMatchObject({ ok: false, code: "uncertain", status: "uncertain" });
    expect(ctx.editorial.calls).toHaveLength(1);
    expect(ctx.editorial.reads).toHaveLength(3);

    // The readback later sees Editorial moved the post, so the command settles without a write.
    ctx.editorial.posts.get("post-held")!.state = "queued";
    const settled = await run(ctx, { itemId: "item-held", action: "retry", commandId });
    expect(settled).toMatchObject({ ok: true, code: "retry_sent", status: "succeeded" });
    expect(ctx.editorial.calls).toHaveLength(1);
    expect(ctx.editorial.reads).toHaveLength(4);
  });

  it("reopens a failed command after a transient read failure without creating a second command", async () => {
    const ctx = setup();
    seedItem(ctx.sqlite, { id: "item-held", sourceRef: "post-held" });
    ctx.editorial.posts.set("post-held", snapshot("post-held", "held", "", 1));
    ctx.editorial.readMode = "unavailable";
    const commandId = cmd(ctx, { itemId: "item-held", action: "retry" });

    const first = await run(ctx, { itemId: "item-held", action: "retry", commandId });
    expect(first).toMatchObject({ ok: false, code: "editorial_unavailable", status: "failed" });
    expect(ctx.editorial.calls).toHaveLength(0);
    expect(commandRows(ctx.sqlite)).toHaveLength(1);

    ctx.editorial.readMode = "normal";
    const second = await run(ctx, { itemId: "item-held", action: "retry", commandId });
    expect(second).toMatchObject({ ok: true, code: "retry_sent", status: "succeeded" });
    expect(ctx.editorial.calls).toHaveLength(1);
    expect(commandRows(ctx.sqlite)).toHaveLength(1);
    expect(commandRows(ctx.sqlite)[0]).toMatchObject({ status: "succeeded", result_code: "retry_sent" });
  });

  it("never replays an uncertain cancel and settles it from a cancelled readback", async () => {
    const ctx = setup();
    seedItem(ctx.sqlite, { id: "item-article", kind: "article", sourceRef: "post-article" });
    ctx.editorial.posts.set("post-article", snapshot("post-article", "awaiting_approval"));
    ctx.editorial.cancelMode = "uncertain";
    const input = {
      itemId: "item-article",
      action: "cancel" as const,
      commandId: cmd(ctx, { itemId: "item-article", action: "cancel" }),
      reason: "Not ours",
    };

    const first = await run(ctx, input);
    expect(first).toMatchObject({ ok: false, code: "uncertain", status: "uncertain" });
    expect(ctx.editorial.calls).toHaveLength(1);
    const second = await run(ctx, input);
    expect(second.status).toBe("uncertain");
    expect(ctx.editorial.calls).toHaveLength(1);

    ctx.editorial.posts.get("post-article")!.state = "cancelled";
    const settled = await run(ctx, input);
    expect(settled).toMatchObject({ ok: true, code: "cancelled", status: "succeeded" });
    expect(ctx.editorial.calls).toHaveLength(1);
  });

  it("drops a held post by keeping the platform's own dismissal record and never calling Editorial cancel", async () => {
    const ctx = setup();
    seedItem(ctx.sqlite, { id: "item-held", sourceRef: "post-held" });
    ctx.editorial.posts.set("post-held", snapshot("post-held", "held", "", 1));
    const commandId = cmd(ctx, { itemId: "item-held", action: "cancel" });
    const input = {
      itemId: "item-held",
      action: "cancel" as const,
      commandId,
      reason: "Does not fit",
    };
    const outcome = await run(ctx, input);
    expect(outcome).toMatchObject({ ok: true, code: "dismissed_by_owner", status: "succeeded", resultState: "held" });
    expect(outcome.notice.line).toBe("Dropped by you. It won't go out.");
    expect(ctx.editorial.calls).toHaveLength(0);
    expect(ctx.editorial.reads).toHaveLength(1);
    expect(commandRows(ctx.sqlite)[0]).toMatchObject({ status: "succeeded", result_code: "dismissed_by_owner", reason: "Does not fit" });
    expect(await readEditorialDismissals(ctx.database, "tenant-a")).toEqual([
      {
        itemId: "item-held",
        postId: "post-held",
        reason: "Does not fit",
        resultCode: "dismissed_by_owner",
        resultState: "held",
        at: "2026-12-20T12:00:00.000Z",
      },
    ]);

    // Double press is one durable command and one platform effect.
    const repeated = await run(ctx, input);
    expect(repeated).toMatchObject({ ok: true, code: "dismissed_by_owner" });
    expect(ctx.editorial.calls).toHaveLength(0);
    expect(ctx.editorial.reads).toHaveLength(1);
    expect(commandRows(ctx.sqlite)).toHaveLength(1);
  });

  it("drops a failed post by the platform's own dismissal record, never calling Editorial cancel", async () => {
    const ctx = setup();
    seedItem(ctx.sqlite, { id: "item-held", sourceRef: "post-held" });
    ctx.editorial.posts.set("post-held", snapshot("post-held", "failed", "", 1));
    const input = {
      itemId: "item-held",
      action: "cancel" as const,
      commandId: cmd(ctx, { itemId: "item-held", action: "cancel" }),
      reason: "Failed for the wrong reasons",
    };
    const outcome = await run(ctx, input);
    expect(outcome).toMatchObject({ ok: true, code: "dismissed_by_owner", resultState: "failed" });
    expect(ctx.editorial.calls).toHaveLength(0);
    expect(ctx.editorial.reads).toHaveLength(1);
    expect(commandRows(ctx.sqlite)[0]).toMatchObject({
      status: "succeeded",
      result_code: "dismissed_by_owner",
      reason: "Failed for the wrong reasons",
      result_state: "failed",
    });
  });

  it("reports an already cancelled or published post without calling Editorial cancel", async () => {
    const ctx = setup();
    seedItem(ctx.sqlite, { id: "item-cancelled", sourceRef: "post-cancelled" });
    seedItem(ctx.sqlite, { id: "item-published", sourceRef: "post-published", state: "needs_you" });
    ctx.editorial.posts.set("post-cancelled", snapshot("post-cancelled", "cancelled", "", 1));
    ctx.editorial.posts.set("post-published", snapshot("post-published", "published", "", 1));
    const cancelled = await run(ctx, {
      itemId: "item-cancelled",
      action: "cancel",
      commandId: cmd(ctx, { itemId: "item-cancelled", action: "cancel" }),
      reason: "Already gone",
    });
    expect(cancelled).toMatchObject({ ok: true, code: "already_cancelled" });
    const published = await run(ctx, {
      itemId: "item-published",
      action: "cancel",
      commandId: cmd(ctx, { itemId: "item-published", action: "cancel" }),
      reason: "Too late",
    });
    expect(published).toMatchObject({ ok: false, code: "already_published" });
    expect(ctx.editorial.calls).toHaveLength(0);
  });

  it("approves a content-job item through the Jobs page's approval hash and queue dispatch, once", async () => {
    const ctx = setup();
    const { itemId, runId } = seedContentJob(ctx.sqlite);
    const sent: ContentJobMessage[] = [];
    const send: ContentJobSend = async (message) => {
      sent.push(message);
    };
    const deps: EditorialActionDeps = { editorial: ctx.editorial, contentJobSend: send };
    const commandId = cmd(ctx, { itemId, action: "approve" });
    const input = {
      customerId: "tenant-a",
      siteId: "fixture-site",
      actor: "operator-1",
      nowMs: NOW,
      itemId,
      action: "approve" as const,
      commandId,
      expectedHash: "sha256:v1",
      expectedRevision: null,
    };

    const outcome = await performEditorialAction(ctx.database, input, deps);
    expect(outcome).toMatchObject({ ok: true, code: "approved", status: "succeeded", resultState: "approved_delivery" });
    expect(outcome.notice.line).toBe("Approved. It's going out now.");
    expect(ctx.editorial.calls).toHaveLength(0);
    expect(ctx.editorial.reads).toHaveLength(0);
    // The approval binds the artifact hash, runs through the exact Jobs-page functions and
    // queue message, and hands that same execution to the queue.
    expect(sent).toHaveLength(1);
    const leasedRun = (await readContentJobRun(ctx.database, runId))!;
    expect(sent[0]).toEqual(queueMessage(leasedRun, String(leasedRun.leaseOwner)));
    expect(sent[0]).toMatchObject({ kind: "content-job", version: 1, executionId: runId, definitionRevision: 1 });
    const runRow = ctx.sqlite
      .prepare("SELECT approval_hash, approval_actor, outcome, lease_owner FROM content_job_runs WHERE id = ?")
      .get(runId) as { approval_hash: string | null; approval_actor: string | null; outcome: string; lease_owner: string | null };
    expect(runRow).toMatchObject({ approval_hash: "sha256:v1", approval_actor: "operator-1", outcome: "running" });
    expect(sent[0]!.leaseOwner).toBe(runRow.lease_owner);
    expect(ctx.sqlite.prepare("SELECT COUNT(*) AS n FROM editorial_approvals").get()).toEqual({ n: 1 });
    expect(commandRows(ctx.sqlite)[0]).toMatchObject({ status: "succeeded", result_code: "approved", result_state: "approved_delivery" });

    const repeated = await performEditorialAction(ctx.database, input, deps);
    expect(repeated).toMatchObject({ ok: true, code: "approved", resultState: "approved_delivery" });
    expect(sent).toHaveLength(1);
  });
});

describe("the HTTP action client reuses the content-job Editorial connection", () => {
  it("reads the post and posts retry and cancel with the bearer token and reason", async () => {
    const stub = await startStub((request) => {
      if (request.method === "GET" && request.pathname === "/v1/posts/post_1") {
        return {
          status: 200,
          json: {
            id: "post_1",
            tenant: "t1",
            state: "awaiting_approval",
            brief: { locales: ["en"] },
            artifacts: { en: { locale: "en", revision: 2, status: "verified", content_hash: "sha256:v1" } },
          },
        };
      }
      if (request.pathname === "/v1/posts/post_1/retry") {
        return { status: 200, json: { id: "post_1", tenant: "t1", state: "queued", artifacts: {} } };
      }
      if (request.pathname === "/v1/posts/post_1/cancel") {
        return { status: 200, json: { id: "post_1", tenant: "t1", state: "cancelled", artifacts: {} } };
      }
      if (request.pathname === "/v1/posts/missing/retry") return { status: 404, json: { error: "not found" } };
      if (request.pathname === "/v1/posts/down/retry") return { status: 503, json: { error: "unavailable" } };
      return { status: 404, json: { error: "not found" } };
    });
    otherStubs.push(stub);
    const client = new HttpEditorialActionClient({
      settings: async () => ({ baseUrl: stub.url, token: "fixture-editorial-token" }),
      timeoutMs: 1000,
    });

    const read = await client.readPost("post_1");
    expect(read).toMatchObject({
      state: "ok",
      post: { id: "post_1", tenant: "t1", state: "awaiting_approval", artifacts: { en: { revision: 2, hash: "sha256:v1" } } },
    });
    const retried = await client.retry("post_1", "Owner asked");
    expect(retried).toMatchObject({ state: "ok", post: { state: "queued" } });
    const cancelled = await client.cancel("post_1", "Not right");
    expect(cancelled).toMatchObject({ state: "ok", post: { state: "cancelled" } });
    expect(await client.retry("missing", "")).toEqual({ state: "not_found" });
    expect(await client.retry("down", "")).toEqual({ state: "uncertain" });

    expect(stub.paths()).toEqual([
      "/v1/posts/post_1",
      "/v1/posts/post_1/retry",
      "/v1/posts/post_1/cancel",
      "/v1/posts/missing/retry",
      "/v1/posts/down/retry",
    ]);
    for (const request of stub.requests) {
      expect(request.headers.authorization).toBe("Bearer fixture-editorial-token");
      expect(request.headers["x-tenant-assertion"]).toBeUndefined();
    }
    const retryRequest = stub.requests.find((request) => request.pathname === "/v1/posts/post_1/retry")!;
    expect(retryRequest.body).toEqual({ reason: "Owner asked" });
    const cancelRequest = stub.requests.find((request) => request.pathname === "/v1/posts/post_1/cancel")!;
    expect(cancelRequest.body).toEqual({ reason: "Not right" });
  });
});

describe("feed action classification and plain words", () => {
  const base = {
    id: "item-1",
    customerId: "acme",
    customerName: "Acme",
    laneId: "social",
    kind: "social_post",
    state: "needs_you",
    title: "A post",
    body: null,
    mediaUrl: null,
    mediaKind: null,
    linkUrl: null,
    linkStatus: null,
    linkLocation: null,
    actionUrl: null,
    reason: "The editorial gate held it: FACT_UNSUPPORTED: 89%",
    channel: "facebook_page",
    locale: "en",
    happenedAt: "2026-12-20T10:00:00Z",
    notes: [],
    source: "editorial:social",
    sourceRef: "post-1",
    contentHash: "sha256:held",
    contentRevision: 2,
  };

  it("offers try again and drop on a held post, and approve and drop on an article waiting for approval", () => {
    const held = editorialFeedAction(base)!;
    expect(held).toMatchObject({ postId: "post-1", reason: "held", actions: ["retry", "cancel"], contentHash: "sha256:held" });

    const awaiting = editorialFeedAction({
      ...base,
      kind: "article",
      reason: "Written and verified; waiting for approval before it is published.",
      sourceRef: "post-2",
      contentHash: "sha256:v1",
    })!;
    expect(awaiting).toMatchObject({
      postId: "post-2",
      reason: "awaiting_approval",
      actions: ["approve", "cancel"],
      contentLocale: "en",
    });

    const jobApproval = editorialFeedAction({
      ...base,
      kind: "article",
      source: "platform:content-job",
      sourceRef: "run-1",
      editorialPostId: "post-3",
      reason: "approval_required",
    })!;
    expect(jobApproval).toMatchObject({ postId: "post-3", reason: "awaiting_approval", actions: ["approve", "cancel"] });

    const heldJob = editorialFeedAction({
      ...base,
      source: "platform:content-job",
      sourceRef: "run-2",
      editorialPostId: "post-4",
      reason: "artifact_held",
    })!;
    expect(heldJob).toMatchObject({ postId: "post-4", reason: "held", actions: ["retry", "cancel"] });

    expect(editorialFeedAction({ ...base, state: "published" })).toBeNull();
    expect(editorialFeedAction({ ...base, source: "cicero", sourceRef: "p" })).toBeNull();
    expect(editorialFeedAction({ ...base, reason: "Not an Editorial hold" })).toBeNull();
    expect(editorialFeedAction({ ...base, source: "platform:content-job", sourceRef: "run-3", editorialPostId: null })).toBeNull();
  });

  it("matches an approval only to the exact artifact hash and locale the owner saw", () => {
    const awaiting = {
      ...base,
      kind: "article",
      reason: "Written and verified; waiting for approval before it is published.",
      sourceRef: "post-2",
      contentHash: "sha256:v1",
    };
    const approved = editorialFeedAction(awaiting, [
      { postId: "post-2", artifactHash: "sha256:v1", artifactRevision: 2, locale: "en", approvedAt: "2026-12-20T11:00:00Z" },
    ])!;
    expect(approved).toMatchObject({ approvedHash: "sha256:v1", approvedAt: "2026-12-20T11:00:00Z" });
    const old = editorialFeedAction(awaiting, [
      { postId: "post-2", artifactHash: "sha256:old", artifactRevision: 1, locale: "en", approvedAt: "2026-12-19T11:00:00Z" },
    ])!;
    expect(old.approvedHash).toBeNull();
    const otherLanguage = editorialFeedAction(awaiting, [
      { postId: "post-2", artifactHash: "sha256:v1", artifactRevision: 2, locale: "es", approvedAt: "2026-12-20T11:00:00Z" },
    ])!;
    expect(otherLanguage.approvedHash).toBeNull();
  });

  it("gives one stable command id for the exact item version and a new one when it changes", () => {
    const input = {
      customerId: "acme",
      siteId: "site-1",
      itemId: "item-1",
      postId: "post-1",
      action: "retry" as const,
      contentHash: "sha256:held",
      contentRevision: 2,
      locale: "en",
      stamp: "2026-12-20T10:00:00Z",
    };
    const first = editorialActionCommandId(input);
    expect(editorialActionCommandId({ ...input })).toBe(first);
    expect(editorialActionCommandId({ ...input, action: "cancel" })).not.toBe(first);
    expect(editorialActionCommandId({ ...input, contentRevision: 3 })).not.toBe(first);
    expect(editorialActionCommandId({ ...input, locale: "es" })).not.toBe(first);
    expect(editorialActionCommandId({ ...input, stamp: "2026-12-21T10:00:00Z" })).not.toBe(first);
  });

  it("says what each action will do and explains every refusal in plain words", () => {
    expect(editorialActionCopy("retry", "held")).toEqual({
      label: "Try again",
      note: "Editorial checks it again. Nothing goes out until it passes.",
    });
    expect(editorialActionCopy("approve", "awaiting_approval", { publish: true }).note).toBe("This publishes it on your site");
    expect(editorialActionCopy("approve", "awaiting_approval", { publish: false }).note).toBe("It's approved and ready to go out");
    expect(editorialActionCopy("approve", "awaiting_approval").note).toBe("It's approved and ready to go out");
    expect(editorialActionCopy("cancel", "held").note).toBe("Drops this post so it won't go out. This can't be undone.");
    expect(editorialActionCopy("cancel", "awaiting_approval").note).toBe("Drops this article so it won't go out. This can't be undone.");

    expect(editorialNotice("stale_artifact").line).toBe("This article changed since you looked at it. Look at the new version before approving.");
    expect(editorialNotice("not_held").line).toBe("This post isn't held any more, so there's nothing to try again.");
    expect(editorialNotice("uncertain").line).toContain("won't send it again");
    expect(editorialNotice("approved", "published").line).toBe("Editorial says this is published.");
    expect(editorialNotice("approved", "ready").line).toBe("Approved. It's ready to go out.");
    expect(editorialNotice("approved", "publishing").line).toBe("Approved. Editorial is publishing it now.");
    expect(editorialNotice("approved", "failed").tone).toBe("bad");
    expect(editorialNotice("approved", "approved_delivery").line).toBe("Approved. It's going out now.");
    expect(editorialNotice("wrong_site").line).toBe("That post belongs to a different site, so nothing was changed.");
    expect(editorialNotice("not_cancelled").line).toBe("Editorial kept this post as it was, so it wasn't dropped.");
    expect(editorialNotice("dismissed_by_owner").line).toBe("Dropped by you. It won't go out.");
    expect(editorialNotice("approval_hash_mismatch").line).toContain("different version");
    for (const code of [
      "stale_artifact",
      "not_awaiting_approval",
      "not_held",
      "not_cancelled",
      "already_published",
      "wrong_customer",
      "wrong_site",
      "editorial_unavailable",
      "editorial_auth",
      "post_not_found",
      "reason_required",
      "invalid_action",
      "uncertain",
    ]) {
      const notice = editorialNotice(code);
      expect(notice.line.length).toBeGreaterThan(10);
      expect(notice.line).not.toContain("_");
      expect(notice.tone === "good" || notice.tone === "bad" || notice.tone === "calm").toBe(true);
    }
  });
});
