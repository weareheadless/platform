/**
 * Isolated, unregistered queue router for the existing Platform `content-job/1` messages.
 *
 * NOT wired: the Worker, queue consumer, scheduler or any shared entrypoint does not import this
 * module. It exists to route one captured existing content-job message between the existing
 * generic content-job executor and the isolated research-assessment executor without adding an
 * assessment marker to the message contract.
 *
 * Routing is resolved only from the authoritative stored run and job:
 * - the message must validate with `isContentJobMessage`;
 * - the stored run must exist and match the message's definition revision;
 * - the stored frozen definition must resolve to the stored job and owner;
 * - assessment routing requires BOTH an assessment stage prefix and the namespaced assessment
 *   occurrence prefix on the stored row. If only one marker is present, the router fails closed
 *   with no executor calls;
 * - ordinary runs (both markers absent) route to the injected generic executor using only
 *   existing migration columns, so a pre-migration database works normally;
 * - consistent assessment runs route to the existing real
 *   `executeResearchAssessmentRun` with injected assessment dependencies, forwarding any explicit
 *   recovery lease unchanged and never inferring one from the row.
 *
 * The message itself never selects assessment vs generation, even if it carries extra fields.
 */
import type { D1Database } from "./d1";
import {
  isContentJobMessage,
  readContentJob,
  readContentJobRun,
  type ContentJobExecution,
  type ContentJobMessage,
} from "./content-jobs";
import { RESEARCH_ASSESSMENT_OCCURRENCE_PREFIX } from "./content-job-research-assessment";
import {
  executeResearchAssessmentRun,
  type ExecuteResearchAssessmentOutcome,
  type ResearchAssessmentExecutorDeps,
  type ResearchAssessmentRecoveryLease,
} from "./content-job-research-assessment-executor";

const ASSESSMENT_STAGE_PREFIX = "research_assessment_" as const;

export type ContentJobQueueGenericExecutor = (
  database: D1Database,
  message: ContentJobMessage,
  nowMs: number,
) => Promise<ContentJobExecution>;

export type ContentJobQueueRouterDeps = {
  /** Injected dependencies for the isolated assessment executor. */
  assessment: ResearchAssessmentExecutorDeps;
  /** Injected generic content-job executor, closed over its own destination/provider/editorial deps. */
  genericExecutor: ContentJobQueueGenericExecutor;
  /** Fresh clock for the generic executor call; defaults to `Date.now`. */
  now?: () => number;
};

export type ContentJobQueueRouterRejectReason =
  | "malformed_message"
  | "not_found"
  | "stale_message"
  | "invalid_run_definition"
  | "job_missing"
  | "assessment_marker_conflict";

export type ContentJobQueueRouterOutcome =
  | { route: "assessment"; outcome: ExecuteResearchAssessmentOutcome }
  | { route: "generation"; outcome: ContentJobExecution }
  | { route: "rejected"; reason: ContentJobQueueRouterRejectReason };

export type RouteContentJobMessageInput = {
  database: D1Database;
  /** The raw queue message body; it is validated before any authoritative read. */
  message: unknown;
  /**
   * Explicit expected recovery lease forwarded only to the assessment executor. Never inferred
   * from the current row and never supplied to the generic executor.
   */
  recoveryLease?: ResearchAssessmentRecoveryLease;
};

type RunDefinitionBinding = {
  jobId: string;
  customerId: string;
  definitionRevision: number;
};

function parseRunDefinitionBinding(definitionJson: string): RunDefinitionBinding | null {
  try {
    const parsed = JSON.parse(definitionJson) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const record = parsed as Record<string, unknown>;
    if (
      typeof record.jobId !== "string" ||
      !record.jobId ||
      typeof record.customerId !== "string" ||
      !record.customerId ||
      typeof record.definitionRevision !== "number" ||
      !Number.isInteger(record.definitionRevision)
    ) {
      return null;
    }
    return {
      jobId: record.jobId,
      customerId: record.customerId,
      definitionRevision: record.definitionRevision,
    };
  } catch {
    return null;
  }
}

/**
 * Route one captured existing `content-job/1` message using only authoritative stored state.
 *
 * - Malformed message, missing run/job, stale definition revision, malformed stored run
 *   definition and conflicting assessment stage/occurrence markers all fail closed with no
 *   executor calls.
 * - Assessment routing requires both stored markers; ordinary rows route to the injected generic
 *   executor before any proposed assessment column is queried.
 */
export async function routeContentJobMessage(
  input: RouteContentJobMessageInput,
  deps: ContentJobQueueRouterDeps,
): Promise<ContentJobQueueRouterOutcome> {
  if (!isContentJobMessage(input.message)) {
    return { route: "rejected", reason: "malformed_message" };
  }
  const message = input.message;

  const run = await readContentJobRun(input.database, message.executionId);
  if (!run) return { route: "rejected", reason: "not_found" };
  if (run.definitionRevision !== message.definitionRevision) {
    return { route: "rejected", reason: "stale_message" };
  }

  const definition = parseRunDefinitionBinding(run.definitionJson);
  if (
    !definition ||
    definition.jobId !== run.jobId ||
    definition.definitionRevision !== run.definitionRevision
  ) {
    return { route: "rejected", reason: "invalid_run_definition" };
  }

  const job = await readContentJob(input.database, definition.customerId, run.jobId);
  if (!job || job.id !== run.jobId || job.customerId !== definition.customerId) {
    return { route: "rejected", reason: "job_missing" };
  }

  const assessmentStage =
    typeof run.stage === "string" && run.stage.startsWith(ASSESSMENT_STAGE_PREFIX);
  const assessmentOccurrence =
    typeof run.occurrenceKey === "string" &&
    run.occurrenceKey.startsWith(RESEARCH_ASSESSMENT_OCCURRENCE_PREFIX);

  if (assessmentStage !== assessmentOccurrence) {
    return { route: "rejected", reason: "assessment_marker_conflict" };
  }

  if (assessmentStage) {
    const outcome = await executeResearchAssessmentRun(
      {
        database: input.database,
        customerId: job.customerId,
        message,
        ...(input.recoveryLease ? { recoveryLease: input.recoveryLease } : {}),
      },
      deps.assessment,
    );
    return { route: "assessment", outcome };
  }

  const nowMs = (deps.now ?? Date.now)();
  const outcome = await deps.genericExecutor(input.database, message, nowMs);
  return { route: "generation", outcome };
}
