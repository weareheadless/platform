import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  database: null as unknown as import("@/lib/d1").D1Database,
  sqlite: null as unknown as Database.Database,
  jobs: [] as unknown[],
  enqueueError: null as string | null,
}));

vi.mock("@/lib/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db")>()),
  db: async () => state.database,
}));
vi.mock("@/lib/site-jobs", () => ({
  enqueueSiteJob: async (job: unknown) => {
    if (state.enqueueError) throw new Error(state.enqueueError);
    state.jobs.push(job);
    return "queued";
  },
}));

import { createProposal } from "@/lib/code-proposals";
import { recordReview } from "@/lib/site-reviews";
import { readSiteById } from "@/lib/sites";
import { retryPublish, retryableFailedPublish } from "@/lib/site-press";
import { seedTenant, testDatabase } from "./fixtures/fake-d1";

const IDENTITY = "rev-1111222233334444";

function world(): void {
  const { database, sqlite } = testDatabase();
  seedTenant(sqlite, "tenant-a");
  for (const [id, url] of [
    ["site-a", "https://a.example.com"],
    ["site-a2", "https://a2.example.com"],
  ] as const) {
    sqlite
      .prepare("INSERT INTO sites (id, customer_id, url, status, provider) VALUES (?, 'tenant-a', ?, 'ready', 'wix')")
      .run(id, url);
  }
  state.database = database;
  state.sqlite = sqlite;
  state.jobs = [];
  state.enqueueError = null;
}

async function proposal(siteId = "site-a", message = "Center the heading") {
  return createProposal(state.database, {
    site_id: siteId,
    customer_id: "tenant-a",
    message,
    branch: "",
    url: "",
    pull_request: false,
    files: [{ path: "src/Header.astro", find: "", replace: "- gap: 14px;\n+ gap: 12px;" }],
    preview: { html: [] },
    revision: { identity: IDENTITY, state: "prepared", baseCommit: "db6e951", manifest: [], manifestTotal: 0, error: null, preparedAt: null },
    author: "owner",
  });
}

async function review(proposalId: string, status: "failed" | "ready" = "failed", siteId = "site-a") {
  const site = (await readSiteById(state.database, siteId))!;
  const created = await recordReview(state.database, site, {
    message: "Center the heading",
    proposalId,
    identity: IDENTITY,
    baseCommit: "db6e951",
    author: "owner",
  });
  if (status !== "ready") state.sqlite.prepare("UPDATE site_reviews SET status = ? WHERE id = ?").run(status, created.id);
  return created;
}

function operation(input: {
  id?: string;
  proposalId?: string | null;
  reviewId?: string | null;
  status?: string;
  steps?: unknown[];
  createdAt?: string;
} = {}): void {
  state.sqlite
    .prepare(
      `INSERT INTO publish_operations (id, site_id, customer_id, kind, proposal_id, review_id, status, steps_json, error, requested_by, created_at, finished_at)
       VALUES (?, 'site-a', 'tenant-a', 'publish', ?, ?, ?, ?, 'the front upload was refused (HTTP 503)', 'owner', ?, ?)`,
    )
    .run(
      input.id ?? "op-failed",
      input.proposalId ?? null,
      input.reviewId ?? null,
      input.status ?? "failed",
      JSON.stringify(
        input.steps ?? [
          { name: "swap", status: "failed", attempt: 1, detail: "the front upload was refused (HTTP 503)", outcome: null, retryable: true, updatedAt: null },
        ],
      ),
      input.createdAt ?? "2026-12-14T10:00:00Z",
      "2026-12-14T10:01:00Z",
    );
}

function succeededRelease(createdAt: string): void {
  state.sqlite
    .prepare(
      "INSERT INTO site_releases (id, site_id, proposal_id, repo, branch, sha, state, requested_by, created_at, finished_at, kind, source) VALUES ('rel-ok', 'site-a', NULL, 'owner/site', 'main', ?, 'succeeded', 'owner', ?, ?, 'release', 'container')",
    )
    .run("a".repeat(40), createdAt, createdAt);
}

function notes(): string[] {
  return (
    state.sqlite.prepare("SELECT body FROM chat_messages WHERE site_id = 'site-a' ORDER BY rowid").all() as {
      body: string;
    }[]
  ).map((row) => row.body);
}

beforeEach(() => world());
afterEach(() => vi.restoreAllMocks());

describe("retryPublish", () => {
  it("refuses a change on another site and says so", async () => {
    const other = await proposal("site-a2");
    const site = (await readSiteById(state.database, "site-a"))!;

    const result = await retryPublish(state.database, site, other.id, null, "owner");

    expect(result).toEqual({ refused: "That change is not on this site, so nothing was retried.", where: "editor" });
    expect(notes()).toEqual(["That change is not on this site, so nothing was retried."]);
    expect(state.jobs).toEqual([]);
  });

  it("refuses a review that is not this change's preview and says so", async () => {
    const change = await proposal();
    await review(change.id);
    const site = (await readSiteById(state.database, "site-a"))!;

    const result = await retryPublish(state.database, site, change.id, "missing-review", "owner");

    expect(result).toEqual({ refused: "That review is not this change's preview, so nothing was retried.", where: "editor" });
    expect(notes()).toEqual(["That review is not this change's preview, so nothing was retried."]);
    expect(state.jobs).toEqual([]);
  });

  it("refuses a review that has not failed publishing", async () => {
    const change = await proposal();
    const stored = await review(change.id, "ready");
    const site = (await readSiteById(state.database, "site-a"))!;

    const result = await retryPublish(state.database, site, change.id, stored.id, "owner");

    expect(result).toEqual({
      refused: "That review has not failed publishing, so there is nothing to retry.",
      where: "preview",
      reviewId: stored.id,
    });
    expect(notes()).toEqual(["That review has not failed publishing, so there is nothing to retry."]);
    expect(state.jobs).toEqual([]);
  });

  it("refuses when the failed operation is not safely retryable", async () => {
    const change = await proposal();
    const stored = await review(change.id);
    operation({
      proposalId: change.id,
      reviewId: stored.id,
      steps: [{ name: "code:dispatch", status: "failed", attempt: 1, detail: "422", outcome: null, retryable: false, updatedAt: null }],
    });
    const site = (await readSiteById(state.database, "site-a"))!;

    const result = await retryPublish(state.database, site, change.id, stored.id, "owner");

    expect(result).toEqual({
      refused: "That publish cannot be retried safely. Ask for the change again.",
      where: "preview",
      reviewId: stored.id,
    });
    expect(notes()).toEqual(["That publish cannot be retried safely. Ask for the change again."]);
    expect(state.jobs).toEqual([]);
  });

  it("reopens the failed operation and review, notes the retry and queues the job", async () => {
    const change = await proposal("site-a", "Center the heading");
    const stored = await review(change.id);
    operation({ id: "op-1", proposalId: change.id, reviewId: stored.id });
    const site = (await readSiteById(state.database, "site-a"))!;

    const result = await retryPublish(state.database, site, change.id, stored.id, "owner");

    expect(result).toEqual({ ok: true, proposalId: change.id, reviewId: stored.id, operationId: "op-1" });
    expect(state.jobs).toEqual([{ kind: "publish-review", siteId: "site-a", operationId: "op-1" }]);
    expect(notes()).toEqual(["Retrying: Center the heading. I will say here when it is done."]);
    expect(state.sqlite.prepare("SELECT status, error FROM publish_operations WHERE id = 'op-1'").get()).toEqual({
      status: "queued",
      error: null,
    });
    expect(state.sqlite.prepare("SELECT status FROM site_reviews WHERE id = ?").get(stored.id)).toEqual({ status: "publishing" });
  });

  it("fails the retry honestly when the job cannot be queued", async () => {
    const change = await proposal();
    const stored = await review(change.id);
    operation({ id: "op-1", proposalId: change.id, reviewId: stored.id });
    state.enqueueError = "queue unavailable";
    const site = (await readSiteById(state.database, "site-a"))!;

    const result = await retryPublish(state.database, site, change.id, stored.id, "owner");

    const sentence = "Retry refused: the publish could not be queued (queue unavailable).";
    expect(result).toEqual({ refused: sentence, where: "preview", reviewId: stored.id });
    expect(notes()).toEqual([
      "Retrying: Center the heading. I will say here when it is done.",
      sentence,
    ]);
    expect(state.jobs).toEqual([]);
    expect(state.sqlite.prepare("SELECT status, error FROM publish_operations WHERE id = 'op-1'").get()).toEqual({
      status: "failed",
      error: "The retry could not be queued (queue unavailable).",
    });
    expect(state.sqlite.prepare("SELECT status, error FROM site_reviews WHERE id = ?").get(stored.id)).toEqual({
      status: "failed",
      error: "The retry could not be queued (queue unavailable).",
    });
  });
});

describe("retryableFailedPublish", () => {
  it("returns only the latest retryable operation with no newer succeeded release", async () => {
    operation({ id: "op-failed", createdAt: "2026-12-14T10:00:00Z" });
    expect((await retryableFailedPublish(state.database, "site-a"))?.id).toBe("op-failed");

    succeededRelease("2026-12-14T10:05:00Z");
    expect(await retryableFailedPublish(state.database, "site-a")).toBeNull();

    state.sqlite.prepare("DELETE FROM site_releases WHERE id = 'rel-ok'").run();
    operation({
      id: "op-later",
      createdAt: "2026-12-14T10:10:00Z",
      steps: [{ name: "code:dispatch", status: "failed", attempt: 1, detail: "422", outcome: null, retryable: false, updatedAt: null }],
    });
    expect(await retryableFailedPublish(state.database, "site-a")).toBeNull();
  });
});
