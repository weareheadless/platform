/**
 * Unregistered manual research-assessment action boundary.
 *
 * NOT registered as a Next.js server action: this module exports no server-action entrypoint,
 * has no framework route, no Worker or queue import, and reads no env var or credential. It
 * follows the existing Jobs action authorization shape — `requireAccess(customerId)` first, then
 * the database and the isolated admission service — with all dependencies injected by the future
 * wrapper.
 *
 * The boundary accepts only an exact authorized owner, a job id and a strict one-field form
 * (`requestId`). It rejects `"all"`, a session for another owner, repeated/extra form keys and
 * caller-supplied assignment/profile/receipt/coverage/queue pins before touching the database or
 * resolver. Its returned value is either the exact safe assessment receipt redirect or one fixed
 * safe error; no record, receipt object, service rejection reason or exception detail is exposed.
 */
import type { D1Database } from "./d1";
import {
  requestManualResearchAssessmentAdmission,
  type ManualResearchAssessmentAdmissionDeps,
} from "./content-job-research-assessment-admission";
import { researchAssessmentReceiptHref } from "./content-job-research-assessment-receipt";
import type { Session } from "./session";

export const MANUAL_RESEARCH_ASSESSMENT_ACTION_ERROR = "assessment_unavailable" as const;

export type ManualResearchAssessmentActionDeps = {
  /** The existing Jobs auth pattern; denial is handled by the host (redirect/throw) before DB. */
  requireAccess(customerId: string): Promise<Session>;
  /** The existing database boundary; called only after trusted authorization and form checks. */
  db(): Promise<D1Database>;
  /** Trusted scoped assignment resolver supplied by the host. */
  resolveAssignment: ManualResearchAssessmentAdmissionDeps["resolveAssignment"];
  /** Existing queue send, or null when no queue is configured. */
  send: ManualResearchAssessmentAdmissionDeps["send"];
  /** Fresh trusted clock passed to the admission service. */
  now?: () => number;
};

export type ManualResearchAssessmentActionOutcome =
  | { kind: "redirect"; location: string }
  | { kind: "error"; error: typeof MANUAL_RESEARCH_ASSESSMENT_ACTION_ERROR };

const IDENTIFIER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;

function isIdentifier(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length >= 1 &&
    value.length <= 120 &&
    IDENTIFIER_PATTERN.test(value)
  );
}

function fixedError(): ManualResearchAssessmentActionOutcome {
  return { kind: "error", error: MANUAL_RESEARCH_ASSESSMENT_ACTION_ERROR };
}

/**
 * The form is exactly one `requestId`. Repeated keys, missing/extra keys, non-string values,
 * pins or any other caller-supplied scope field reject before DB or resolver access.
 */
function parseRequestIdForm(formData: unknown): string | null {
  if (!formData || typeof formData !== "object") return null;
  const entries = (formData as FormData).entries;
  if (typeof entries !== "function") return null;
  let seen = 0;
  let requestId: string | null = null;
  try {
    for (const [key, value] of (formData as FormData).entries()) {
      seen += 1;
      if (seen !== 1 || key !== "requestId" || typeof value !== "string") return null;
      requestId = value;
    }
  } catch {
    return null;
  }
  if (seen !== 1 || requestId === null || !isIdentifier(requestId)) return null;
  return requestId;
}

function sessionIsExactOwner(session: unknown, customerId: string): boolean {
  if (!session || typeof session !== "object") return false;
  const record = session as Record<string, unknown>;
  if (record.role === "operator") return true;
  return record.role === "customer" && record.customerId === customerId;
}

/**
 * Run one authorized manual research-assessment action attempt and return only a safe exact
 * receipt redirect or the fixed safe error. `requireAccess` rejection propagates unchanged, as
 * in the existing Jobs actions, and happens before any database or resolver call.
 */
export async function requestManualResearchAssessmentAction(
  customerId: string,
  jobId: string,
  formData: FormData,
  deps: ManualResearchAssessmentActionDeps,
): Promise<ManualResearchAssessmentActionOutcome> {
  const session = await deps.requireAccess(customerId);
  if (!sessionIsExactOwner(session, customerId)) return fixedError();
  if (!isIdentifier(customerId) || customerId === "all") return fixedError();
  if (!isIdentifier(jobId)) return fixedError();
  const requestId = parseRequestIdForm(formData);
  if (!requestId) return fixedError();

  let database: D1Database;
  try {
    database = await deps.db();
  } catch {
    return fixedError();
  }
  if (!database || typeof database.prepare !== "function") return fixedError();

  let admission: Awaited<ReturnType<typeof requestManualResearchAssessmentAdmission>>;
  try {
    admission = await requestManualResearchAssessmentAdmission(
      {
        database,
        authorizedCustomer: { customerId },
        jobId,
        requestId,
      },
      {
        resolveAssignment: deps.resolveAssignment,
        send: deps.send,
        ...(deps.now ? { now: deps.now } : {}),
      },
    );
  } catch {
    return fixedError();
  }
  if (admission.state === "rejected") return fixedError();

  const receipt = admission.receipt;
  if (
    receipt.ownerId !== customerId ||
    receipt.jobId !== jobId ||
    !isIdentifier(receipt.executionId) ||
    receipt.href !== researchAssessmentReceiptHref(customerId, jobId, receipt.executionId)
  ) {
    return fixedError();
  }
  return { kind: "redirect", location: receipt.href };
}
