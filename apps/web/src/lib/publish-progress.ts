/**
 * Real progress of one container publish, as the release row records it.
 *
 * The container reports each real transition (verify, build, upload, swap, verify-live) and the
 * swap is reported by the dashboard route that performs it. Nothing is inferred from elapsed time:
 * a reload reads the release row's last reported step and status and redraws the same bar, current
 * step and elapsed time; the row's terminal state ends it as Live with its link or an error.
 */
import type { D1Database } from "./d1";
import { first, nowIso } from "./db";
import { readPublishGrant } from "./publish-grants";
import type { PublishOperation } from "./publish-operations";
import type { SiteRelease } from "./site-release";

export const PUBLISH_PROGRESS_STEPS = [
  "verify",
  "build",
  "upload",
  "swap",
  "verify-live",
] as const;
export type PublishProgressStep = (typeof PUBLISH_PROGRESS_STEPS)[number];
export type PublishProgressStatus = "running" | "succeeded" | "failed";

export const PUBLISH_PROGRESS_LABELS: Record<PublishProgressStep, string> = {
  verify: "Verify",
  build: "Build",
  upload: "Upload",
  swap: "Swap",
  "verify-live": "Verify live",
};

export type ReleaseProgress = {
  step: PublishProgressStep;
  status: PublishProgressStatus;
  detail: string | null;
  at: string;
};

export function isPublishProgressStep(value: unknown): value is PublishProgressStep {
  return (
    typeof value === "string" &&
    (PUBLISH_PROGRESS_STEPS as readonly string[]).includes(value)
  );
}

export function isPublishProgressStatus(
  value: unknown,
): value is PublishProgressStatus {
  return value === "running" || value === "succeeded" || value === "failed";
}

export function parseReleaseProgress(
  step: unknown,
  status: unknown,
  detail: unknown,
  at: unknown,
): ReleaseProgress | null {
  if (!isPublishProgressStep(step) || !isPublishProgressStatus(status)) {
    return null;
  }
  const trimmed =
    typeof detail === "string" && detail.trim() ? detail.trim().slice(0, 300) : null;
  return {
    step,
    status,
    detail: trimmed,
    at: typeof at === "string" ? at : "",
  };
}

export type ApplyProgressResult =
  | { ok: true; applied: boolean }
  | { ok: false; status: number; error: string };

/**
 * Record one reported transition on the release linked to this grant.
 *
 * The grant resolves the tenant, site and release; nothing in the report can name another row.
 * Transitions only move forward: a late or duplicated report never rewinds the step, turns a
 * completed step back to running, or replaces a recorded failure. Terminal release rows ignore
 * late reports.
 */
export async function applyPublishProgress(
  database: D1Database,
  tenant: string,
  input: {
    grantId: unknown;
    step: unknown;
    status: unknown;
    detail?: unknown;
  },
): Promise<ApplyProgressResult> {
  const grantId = typeof input.grantId === "string" ? input.grantId.trim() : "";
  if (!grantId || grantId.length > 128) {
    return { ok: false, status: 400, error: "invalid_grant_id" };
  }
  if (!isPublishProgressStep(input.step)) {
    return { ok: false, status: 400, error: "invalid_step" };
  }
  if (!isPublishProgressStatus(input.status)) {
    return { ok: false, status: 400, error: "invalid_status" };
  }
  if (input.detail !== undefined && input.detail !== null && typeof input.detail !== "string") {
    return { ok: false, status: 400, error: "invalid_detail" };
  }
  const grant = await readPublishGrant(database, grantId);
  if (!grant || grant.tenant !== tenant) {
    return { ok: false, status: 404, error: "unknown_grant" };
  }
  if (!grant.releaseId) return { ok: false, status: 404, error: "no_release" };
  const row = await first<{
    id: string;
    state: string;
    progress_step: string | null;
    progress_status: string | null;
  }>(
    database
      .prepare(
        "SELECT id, state, progress_step, progress_status FROM site_releases WHERE id = ?1 AND site_id = ?2",
      )
      .bind(grant.releaseId, grant.siteId),
  );
  if (!row) return { ok: false, status: 404, error: "unknown_release" };
  if (row.state === "succeeded" || row.state === "failed") {
    return { ok: true, applied: false };
  }
  const nextIndex = PUBLISH_PROGRESS_STEPS.indexOf(input.step);
  const oldIndex =
    row.progress_step && isPublishProgressStep(row.progress_step)
      ? PUBLISH_PROGRESS_STEPS.indexOf(row.progress_step)
      : -1;
  if (nextIndex < oldIndex) return { ok: true, applied: false };
  if (nextIndex === oldIndex) {
    if (row.progress_status === "failed") return { ok: true, applied: false };
    if (row.progress_status === "succeeded" && input.status === "running") {
      return { ok: true, applied: false };
    }
  }
  const detail =
    typeof input.detail === "string" && input.detail.trim()
      ? input.detail.trim().slice(0, 300)
      : null;
  await database
    .prepare(
      "UPDATE site_releases SET progress_step = ?2, progress_status = ?3, progress_detail = ?4, progress_at = ?5 WHERE id = ?1",
    )
    .bind(row.id, input.step, input.status, detail, nowIso())
    .run();
  return { ok: true, applied: true };
}

export type ProgressStepView = {
  key: PublishProgressStep;
  label: string;
  status: "done" | "current" | "pending" | "failed";
};

export type PublishProgressView = {
  phase: "running" | "succeeded" | "failed";
  kind: "release" | "rollback";
  steps: ProgressStepView[];
  currentStep: PublishProgressStep;
  currentLabel: string;
  completed: number;
  total: number;
  startedAt: string;
  finishedAt: string | null;
  url: string | null;
  error: string | null;
};

function stepViews(
  statuses: Array<ProgressStepView["status"]>,
): ProgressStepView[] {
  return PUBLISH_PROGRESS_STEPS.map((key, index) => ({
    key,
    label: PUBLISH_PROGRESS_LABELS[key],
    status: statuses[index] ?? "pending",
  }));
}

function fromRelease(
  release: SiteRelease,
  phase: PublishProgressView["phase"],
  operation: PublishOperation | null,
  siteUrl: string,
): PublishProgressView {
  const total = PUBLISH_PROGRESS_STEPS.length;
  const statuses: Array<ProgressStepView["status"]> = Array.from(
    { length: total },
    () => "pending",
  );
  const progress = release.progress ?? null;
  let completed = 0;
  let currentIndex = 0;

  if (phase === "succeeded") {
    if (progress?.status === "failed") {
      const index = PUBLISH_PROGRESS_STEPS.indexOf(progress.step);
      for (let i = 0; i < index; i += 1) statuses[i] = "done";
      statuses[index] = "failed";
      completed = index;
      currentIndex = index;
    } else {
      statuses.fill("done");
      completed = total;
      currentIndex = total - 1;
    }
  } else if (phase === "failed") {
    if (progress) {
      const index = PUBLISH_PROGRESS_STEPS.indexOf(progress.step);
      for (let i = 0; i < index; i += 1) statuses[i] = "done";
      statuses[index] = "failed";
      completed = index;
      currentIndex = index;
    }
  } else if (progress) {
    const index = PUBLISH_PROGRESS_STEPS.indexOf(progress.step);
    for (let i = 0; i < index; i += 1) statuses[i] = "done";
    if (progress.status === "succeeded") {
      statuses[index] = "done";
      completed = index + 1;
      currentIndex = Math.min(index + 1, total - 1);
      if (index + 1 < total) statuses[index + 1] = "current";
    } else if (progress.status === "failed") {
      statuses[index] = "failed";
      completed = index;
      currentIndex = index;
    } else {
      statuses[index] = "current";
      completed = index;
      currentIndex = index;
    }
  } else {
    statuses[0] = "current";
    completed = 0;
    currentIndex = 0;
  }

  const currentStep = PUBLISH_PROGRESS_STEPS[currentIndex] ?? "verify";
  return {
    phase,
    kind: release.kind === "rollback" ? "rollback" : "release",
    steps: stepViews(statuses),
    currentStep,
    currentLabel: PUBLISH_PROGRESS_LABELS[currentStep],
    completed,
    total,
    startedAt: release.createdAt,
    finishedAt:
      phase === "running" ? null : (release.finishedAt ?? new Date().toISOString()),
    url: release.publishedUrl ?? siteUrl ?? null,
    error:
      phase === "failed"
        ? (release.detail ?? operation?.error ?? "The publish failed.")
        : (release.detail ?? null),
  };
}

/**
 * The panel state for a workspace or review page, read entirely from stored rows.
 *
 * A container release row is authoritative once it exists (running, succeeded or failed). Before
 * it exists, an active operation shows the first step with elapsed time from the press. A site
 * whose publishes are not container builds has no panel: its workflow never reports these steps.
 */
export function buildPublishProgress(input: {
  containerPublish: boolean;
  release: SiteRelease | null;
  operation: PublishOperation | null;
  activeOperation: PublishOperation | null;
  siteUrl: string;
}): PublishProgressView | null {
  if (!input.containerPublish) return null;
  const release =
    input.release && input.release.source === "container" ? input.release : null;
  const runningOperation =
    input.activeOperation ??
    (input.operation &&
    (input.operation.status === "queued" || input.operation.status === "running")
      ? input.operation
      : null);
  if (release) {
    const phase: PublishProgressView["phase"] =
      release.state === "succeeded"
        ? "succeeded"
        : release.state === "failed"
          ? "failed"
          : "running";
    return fromRelease(release, phase, runningOperation ?? input.operation, input.siteUrl);
  }
  if (!runningOperation) return null;
  const total = PUBLISH_PROGRESS_STEPS.length;
  const statuses: Array<ProgressStepView["status"]> = Array.from(
    { length: total },
    () => "pending",
  );
  statuses[0] = "current";
  return {
    phase: "running",
    kind: runningOperation.kind === "rollback" ? "rollback" : "release",
    steps: stepViews(statuses),
    currentStep: "verify",
    currentLabel: PUBLISH_PROGRESS_LABELS.verify,
    completed: 0,
    total,
    startedAt: runningOperation.startedAt ?? runningOperation.createdAt,
    finishedAt: null,
    url: null,
    error: null,
  };
}

/** The server render's clock for the progress overlay; kept here so the view reads one time. */
export function progressNow(): number {
  return Date.now();
}
