/**
 * Test-only simulation of an assessment-specific recovery re-lease.
 *
 * Generic `recoverExpiredExecutions`/`sweepContentJobs` deliberately exclude assessment rows, so
 * executor/assessment tests use this helper to stage the post-recovery state they exercise. Never
 * imported by production code.
 */
import type { D1Database } from "@/lib/d1";
import {
  readContentJob,
  readContentJobRun,
  type ContentJob,
  type ContentJobRun,
} from "@/lib/content-jobs";
import { isoInstant } from "@/lib/content-job-schedule";
import { RESEARCH_ASSESSMENT_LEASE_MS } from "@/lib/content-job-research-assessment";

export async function recoverAssessmentRunForTest(
  database: D1Database,
  runId: string,
  nowMs: number,
): Promise<{ job: ContentJob; run: ContentJobRun; leaseOwner: string } | null> {
  const run = await readContentJobRun(database, runId);
  if (!run || run.outcome !== "running") return null;
  if (
    !run.stage.startsWith("research_assessment_") &&
    !run.occurrenceKey.startsWith("research_assessment:")
  ) {
    return null;
  }
  const now = isoInstant(nowMs);
  if (run.leaseExpiresAt !== null && Date.parse(run.leaseExpiresAt) > nowMs) return null;
  const job = await readContentJob(database, null, run.jobId);
  if (!job || job.state === "archived") return null;
  const leaseOwner = `recover:${crypto.randomUUID()}`;
  const result = await database
    .prepare(
      `UPDATE content_job_runs SET lease_owner = ?2, lease_expires_at = ?3, attempt = attempt + 1, updated_at = ?4
        WHERE id = ?1 AND outcome = 'running' AND lease_owner IS ?5
          AND (lease_expires_at IS NULL OR lease_expires_at <= ?4)`,
    )
    .bind(run.id, leaseOwner, isoInstant(nowMs + RESEARCH_ASSESSMENT_LEASE_MS), now, run.leaseOwner)
    .run();
  if (!result.meta.changes) return null;
  const updated = await readContentJobRun(database, run.id);
  return updated ? { job, run: updated, leaseOwner } : null;
}
