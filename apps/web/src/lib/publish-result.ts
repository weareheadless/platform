/**
 * Apply the container's asynchronous publish result reported to the dashboard internal route.
 *
 * The sandbox Durable Object posts one report per granted publish (authenticated as the gateway
 * with a platform tenant assertion, same pattern as the Wix CLI token route). This module owns
 * the tenant check, the idempotent grant update and the matching release row settlement: commit,
 * time, result and URL or preview.
 */
import type { D1Database } from "./d1";
import { nowIso } from "./db";
import { readPublishGrant, recordPublishGrantResult, type PublishGrant } from "./publish-grants";
import { readRelease, saveReleaseResult } from "./site-release";

export type ContainerPublishResultReport = {
  grantId: string;
  state: "succeeded" | "failed";
  commit?: string | null;
  url?: string | null;
  detail?: string | null;
  dryRun?: boolean;
  pushed?: boolean | null;
  previewId?: string | null;
  previewUrl?: string | null;
  finishedAt?: string | null;
};

export type ApplyPublishResult =
  | { ok: true; grant: PublishGrant; duplicate: boolean }
  | { ok: false; status: number; error: string };

const clean = (value: unknown, limit: number): string | null => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, limit) : null;
};

export async function applyContainerPublishResult(
  database: D1Database,
  tenant: string,
  report: ContainerPublishResultReport,
): Promise<ApplyPublishResult> {
  const grant = await readPublishGrant(database, report.grantId);
  if (!grant || grant.tenant !== tenant) return { ok: false, status: 404, error: "unknown_grant" };
  if (grant.status === "succeeded" || grant.status === "failed") {
    return { ok: true, grant, duplicate: true };
  }
  const commit = clean(report.commit, 128) ?? grant.commit;
  if (commit !== grant.commit) return { ok: false, status: 400, error: "commit_mismatch" };
  if (typeof report.dryRun === "boolean" && report.dryRun !== grant.dryRun) {
    return { ok: false, status: 400, error: "dry_run_mismatch" };
  }
  if (report.state !== "succeeded" && report.state !== "failed") {
    return { ok: false, status: 400, error: "invalid_state" };
  }
  const ok = report.state === "succeeded";
  const stamp = clean(report.finishedAt, 64) ?? nowIso();
  const url = clean(report.url, 500);
  const previewId = clean(report.previewId, 200);
  const previewUrl = clean(report.previewUrl, 500);
  const existingRelease = grant.releaseId ? await readRelease(database, grant.releaseId) : null;
  const reportedDetail = clean(report.detail, 600);
  const rawDetail = reportedDetail ?? "The container publish failed.";
  /* A rollback whose commit was pushed but whose live result failed did change the source: say
     so plainly instead of claiming the site is unchanged. A succeeded publish that still reports
     a caveat (the commit could not be pushed, or the live site still answered an earlier version)
     keeps that detail so the live result is not shown as cleaner than it was. */
  const detail = ok
    ? reportedDetail
    : report.pushed === true && existingRelease?.kind === "rollback"
      ? `The rollback pushed its commit, so the source restored, not live: ${rawDetail}`
      : rawDetail;
  const updated = await recordPublishGrantResult(database, {
    id: grant.id,
    ok,
    detail,
    url: ok ? url : null,
    commit,
    finishedAt: stamp,
    previewId: ok ? previewId : null,
    previewUrl: ok ? previewUrl : null,
  });
  if (grant.releaseId && existingRelease && existingRelease.state !== "succeeded" && existingRelease.state !== "failed") {
    await saveReleaseResult(database, {
      ...existingRelease,
      state: ok ? "succeeded" : "failed",
      detail,
      finishedAt: stamp,
      publishedUrl: ok ? url ?? existingRelease.publishedUrl ?? null : existingRelease.publishedUrl ?? null,
      previewId: ok ? previewId ?? existingRelease.previewId ?? null : existingRelease.previewId ?? null,
      previewUrl: ok ? previewUrl ?? existingRelease.previewUrl ?? null : existingRelease.previewUrl ?? null,
    });
  }
  if (ok && grant.proposalId) {
    await database.prepare("UPDATE code_proposals SET status = 'released' WHERE id = ?1").bind(grant.proposalId).run();
  }
  return { ok: true, grant: updated ?? { ...grant, status: ok ? "succeeded" : "failed", resultDetail: detail }, duplicate: false };
}
