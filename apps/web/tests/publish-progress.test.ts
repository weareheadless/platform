/**
 * Real publish progress: stored on the release row, monotonic, and read back into one view.
 *
 * The step/status transitions are the ones the container's publish runner and the dashboard's
 * site-front route actually report. These tests pin that a later/out-of-order report cannot
 * rewind or overwrite a recorded failure, that a terminal release ignores late reports, and that
 * the view a reload draws names the current step and ends Live+link or the failure error.
 */
import { describe, expect, it } from "vitest";

import { issuePublishGrant, readPublishGrant } from "@/lib/publish-grants";
import {
  PUBLISH_PROGRESS_STEPS,
  applyPublishProgress,
  buildPublishProgress,
} from "@/lib/publish-progress";
import { readRelease } from "@/lib/site-release";
import { seedCustomer, testDatabase } from "./fixtures/fake-d1";

const COMMIT = "3f786850e387550fdab836ed7e6dc881de23001b";
const REPO = "weareheadless/site-progress-site";

function seed(database: ReturnType<typeof testDatabase>["database"], sqlite: ReturnType<typeof testDatabase>["sqlite"]) {
  seedCustomer(sqlite, "cust-progress");
  sqlite
    .prepare(
      "INSERT INTO sites (id, customer_id, name, url, status, provider, hosting, external_ref, code_repo, created_at, updated_at) VALUES ('site-p', 'cust-progress', 'Progress', 'https://progress.weareheadless.site', 'ready', 'emdash', 'platform', NULL, ?, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')",
    )
    .run(REPO);
  sqlite
    .prepare(
      "INSERT INTO site_releases (id, site_id, proposal_id, repo, branch, sha, state, requested_by, created_at, kind, source) VALUES ('rel-p', 'site-p', NULL, ?, 'main', ?, 'running', 'owner', '2026-12-22T10:00:00Z', 'release', 'container')",
    )
    .run(REPO, COMMIT);
  return database;
}

async function grantFor(
  database: ReturnType<typeof testDatabase>["database"],
  withRelease = true,
) {
  return issuePublishGrant(database, {
    tenant: "cust-progress",
    siteId: "site-p",
    commit: COMMIT,
    releaseId: withRelease ? "rel-p" : null,
  });
}

describe("applyPublishProgress", () => {
  it("records real transitions forward and ignores rewinds and late reports", async () => {
    const { database, sqlite } = testDatabase();
    seed(database, sqlite);
    const grant = await grantFor(database);

    expect(
      await applyPublishProgress(database, "cust-progress", {
        grantId: grant.id,
        step: "verify",
        status: "running",
      }),
    ).toEqual({ ok: true, applied: true });
    let release = await readRelease(database, "rel-p");
    expect(release?.progress).toMatchObject({ step: "verify", status: "running" });

    await applyPublishProgress(database, "cust-progress", {
      grantId: grant.id,
      step: "verify",
      status: "succeeded",
    });
    await applyPublishProgress(database, "cust-progress", {
      grantId: grant.id,
      step: "build",
      status: "running",
    });
    // A late verify report never rewinds from build.
    expect(
      await applyPublishProgress(database, "cust-progress", {
        grantId: grant.id,
        step: "verify",
        status: "running",
      }),
    ).toEqual({ ok: true, applied: false });
    release = await readRelease(database, "rel-p");
    expect(release?.progress).toMatchObject({ step: "build", status: "running" });

    // A failed step cannot be overwritten by the same step succeeding or running.
    await applyPublishProgress(database, "cust-progress", {
      grantId: grant.id,
      step: "upload",
      status: "failed",
      detail: "tree_mismatch",
    });
    expect(
      await applyPublishProgress(database, "cust-progress", {
        grantId: grant.id,
        step: "upload",
        status: "succeeded",
      }),
    ).toEqual({ ok: true, applied: false });
    release = await readRelease(database, "rel-p");
    expect(release?.progress).toMatchObject({
      step: "upload",
      status: "failed",
      detail: "tree_mismatch",
    });

    // A terminal release ignores any later report.
    sqlite
      .prepare("UPDATE site_releases SET state = 'succeeded', finished_at = '2026-12-22T10:05:00Z' WHERE id = 'rel-p'")
      .run();
    expect(
      await applyPublishProgress(database, "cust-progress", {
        grantId: grant.id,
        step: "verify-live",
        status: "failed",
      }),
    ).toEqual({ ok: true, applied: false });
    expect((await readRelease(database, "rel-p"))?.progress?.step).toBe("upload");
  });

  it("refuses another tenant, an unknown grant, a grant without a release and invalid steps", async () => {
    const { database, sqlite } = testDatabase();
    seed(database, sqlite);
    const grant = await grantFor(database);
    const noRelease = await grantFor(database, false);

    expect(
      await applyPublishProgress(database, "another-tenant", {
        grantId: grant.id,
        step: "verify",
        status: "running",
      }),
    ).toEqual({ ok: false, status: 404, error: "unknown_grant" });
    expect(
      await applyPublishProgress(database, "cust-progress", {
        grantId: "missing-grant",
        step: "verify",
        status: "running",
      }),
    ).toEqual({ ok: false, status: 404, error: "unknown_grant" });
    expect(
      await applyPublishProgress(database, "cust-progress", {
        grantId: noRelease.id,
        step: "verify",
        status: "running",
      }),
    ).toEqual({ ok: false, status: 404, error: "no_release" });
    expect(
      await applyPublishProgress(database, "cust-progress", {
        grantId: grant.id,
        step: "deploy",
        status: "running",
      }),
    ).toEqual({ ok: false, status: 400, error: "invalid_step" });
    expect(
      await applyPublishProgress(database, "cust-progress", {
        grantId: grant.id,
        step: "verify",
        status: "done",
      }),
    ).toEqual({ ok: false, status: 400, error: "invalid_status" });
    expect((await readPublishGrant(database, grant.id))?.releaseId).toBe("rel-p");
    expect((await readRelease(database, "rel-p"))?.progress ?? null).toBeNull();
  });
});

describe("buildPublishProgress", () => {
  it("shows the reported step and ends Live with its link after success", async () => {
    const { database, sqlite } = testDatabase();
    seed(database, sqlite);
    const grant = await grantFor(database);
    await applyPublishProgress(database, "cust-progress", {
      grantId: grant.id,
      step: "verify",
      status: "succeeded",
    });
    let release = await readRelease(database, "rel-p");
    let view = buildPublishProgress({
      containerPublish: true,
      release,
      operation: null,
      activeOperation: null,
      siteUrl: "https://progress.weareheadless.site",
    });
    expect(view?.phase).toBe("running");
    expect(view?.completed).toBe(1);
    expect(view?.currentStep).toBe("build");
    expect(view?.currentLabel).toBe("Build");
    expect(view?.steps.map((step) => [step.key, step.status])).toEqual([
      ["verify", "done"],
      ["build", "current"],
      ["upload", "pending"],
      ["swap", "pending"],
      ["verify-live", "pending"],
    ]);
    expect(view?.startedAt).toBe("2026-12-22T10:00:00Z");
    expect(view?.finishedAt).toBeNull();

    sqlite
      .prepare(
        "UPDATE site_releases SET state = 'succeeded', finished_at = '2026-12-22T10:04:00Z', published_url = 'https://progress.weareheadless.site' WHERE id = 'rel-p'",
      )
      .run();
    release = await readRelease(database, "rel-p");
    view = buildPublishProgress({
      containerPublish: true,
      release,
      operation: null,
      activeOperation: null,
      siteUrl: "https://progress.weareheadless.site",
    });
    expect(view?.phase).toBe("succeeded");
    expect(view?.completed).toBe(PUBLISH_PROGRESS_STEPS.length);
    expect(view?.steps.every((step) => step.status === "done")).toBe(true);
    expect(view?.url).toBe("https://progress.weareheadless.site");
    expect(view?.finishedAt).toBe("2026-12-22T10:04:00Z");
    expect(view?.error).toBeNull();
  });

  it("shows the failure error on the real failed step, and the first step before a release exists", async () => {
    const { database, sqlite } = testDatabase();
    seed(database, sqlite);
    const grant = await grantFor(database);
    await applyPublishProgress(database, "cust-progress", {
      grantId: grant.id,
      step: "verify",
      status: "succeeded",
    });
    await applyPublishProgress(database, "cust-progress", {
      grantId: grant.id,
      step: "build",
      status: "running",
    });
    await applyPublishProgress(database, "cust-progress", {
      grantId: grant.id,
      step: "build",
      status: "failed",
      detail: "npm run build failed",
    });
    sqlite
      .prepare(
        "UPDATE site_releases SET state = 'failed', finished_at = '2026-12-22T10:02:00Z', detail = 'npm run build failed' WHERE id = 'rel-p'",
      )
      .run();
    const release = await readRelease(database, "rel-p");
    const failed = buildPublishProgress({
      containerPublish: true,
      release,
      operation: null,
      activeOperation: null,
      siteUrl: "https://progress.weareheadless.site",
    });
    expect(failed?.phase).toBe("failed");
    expect(failed?.completed).toBe(1);
    expect(failed?.error).toBe("npm run build failed");
    expect(failed?.steps.map((step) => step.status).slice(0, 3)).toEqual([
      "done",
      "failed",
      "pending",
    ]);

    const beforeRelease = buildPublishProgress({
      containerPublish: true,
      release: null,
      operation: {
        id: "op-1",
        siteId: "site-p",
        customerId: "cust-progress",
        kind: "publish",
        rollbackTargetId: null,
        reviewId: null,
        changeId: null,
        proposalId: "prop-1",
        releaseId: null,
        status: "running",
        steps: [],
        error: null,
        requestedBy: "owner",
        createdAt: "2026-12-22T09:59:00Z",
        startedAt: "2026-12-22T09:59:05Z",
        finishedAt: null,
        snapshotId: null,
        undoWrites: [],
        runToken: "token",
        leaseExpiresAt: null,
      },
      activeOperation: null,
      siteUrl: "https://progress.weareheadless.site",
    });
    expect(beforeRelease?.phase).toBe("running");
    expect(beforeRelease?.currentStep).toBe("verify");
    expect(beforeRelease?.completed).toBe(0);
    expect(beforeRelease?.startedAt).toBe("2026-12-22T09:59:05Z");

    expect(
      buildPublishProgress({
        containerPublish: false,
        release,
        operation: null,
        activeOperation: null,
        siteUrl: "https://progress.weareheadless.site",
      }),
    ).toBeNull();
  });
});
