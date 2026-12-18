/**
 * Narrow, standalone opt-in client for Editorial's authenticated
 * `POST /v1/research-assessments` contract (Editorial `8a974d4`).
 *
 * It is deliberately not wired into any route, job, queue or shared Editorial client. A caller
 * supplies Editorial settings and an already validated `platform-market-intelligence-handoff/1`
 * produced by `HttpMarketIntelligenceClient.readCompletedRunForEditorial`. This client sends only
 * the strict four-field request body: schemaVersion, tenantId, runId and handoff. Caller-supplied
 * profile, time, scope, coverage or expected digest fields are never part of the request, and the
 * Editorial host must resolve trusted context independently.
 *
 * Before any POST the client also verifies that the nested provider tenant/run identities in the
 * handoff match the requested tenant/run, so a mismatched handoff cannot be forwarded. Transport
 * follows existing Editorial conventions: async settings lookup, bearer authorization, JSON
 * accept/content type, an abort timeout, `cache: "no-store"` and no retries. Redirects are
 * forbidden (`redirect: "error"`), response streams are bounded to a tiny assessment size with
 * cancellation on overflow, and the response must be consistent with the validated handoff
 * outcome as well as its exact scope, schema, decision and reason. Provider, request and response
 * prose is never echoed in an error.
 */
import {
  MARKET_INTELLIGENCE_EDITORIAL_HANDOFF_SCHEMA,
  type MarketIntelligenceEditorialHandoff,
} from "./market-intelligence-editorial-handoff";

const DEFAULT_TIMEOUT_MS = 15_000;

export const RESEARCH_ASSESSMENT_REQUEST_SCHEMA = "research-assessment/1" as const;
export const RESEARCH_ASSESSMENT_RESULT_SCHEMA = "research-assessment-result/1" as const;
export const RESEARCH_ASSESSMENT_PATH = "/v1/research-assessments" as const;
/** Assessment responses are tiny versioned decisions; anything larger is rejected. */
export const MAX_RESEARCH_ASSESSMENT_RESPONSE_BYTES = 16 * 1024;

export const RESEARCH_ASSESSMENT_DECISIONS = [
  "new",
  "update_existing",
  "skip",
  "needs_reporting",
  "hold",
] as const;

export type ResearchAssessmentDecision = (typeof RESEARCH_ASSESSMENT_DECISIONS)[number];

export type EditorialResearchAssessmentSettings = {
  baseUrl: string;
  token: string;
};

export type ResearchAssessmentRequest = {
  tenantId: string;
  runId: string;
  handoff: MarketIntelligenceEditorialHandoff;
};

export type ResearchAssessment = {
  schemaVersion: typeof RESEARCH_ASSESSMENT_RESULT_SCHEMA;
  tenantId: string;
  runId: string;
  decision: ResearchAssessmentDecision;
  reason: string;
};

export type EditorialResearchAssessmentUnavailableCode =
  | "editorial_not_configured"
  | "editorial_invalid_input"
  | "editorial_auth"
  | "editorial_not_found"
  | "editorial_bad_request"
  | "editorial_unavailable"
  | "editorial_failed"
  | "editorial_bad_response"
  | "editorial_response_too_large"
  | "editorial_timeout"
  | "editorial_unreachable";

export type EditorialResearchAssessmentResult =
  | { state: "assessed"; assessment: ResearchAssessment }
  | {
      state: "unavailable";
      code: EditorialResearchAssessmentUnavailableCode;
      detail: string;
    };

export type HttpEditorialResearchAssessmentClientOptions = {
  settings: () => Promise<EditorialResearchAssessmentSettings | null>;
  fetch?: typeof fetch;
  timeoutMs?: number;
};

type HandoffCategory =
  | "missing_companion"
  | "needs_research"
  | "no_material_change"
  | "findings";

const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;
const SHA256_DIGEST = /^sha256:[0-9a-f]{64}$/;
/** Editorial reasons are bounded machine codes, never prose, paths or provider text. */
const SAFE_REASON = /^[a-z][a-z0-9_]{0,119}$/;

/**
 * Actionable response reasons produced by Editorial's actual `commission.py`.
 * `hold` is an explicit Editorial hold and is allowed for every handoff outcome.
 * Unknown actionable reasons fail closed as an invalid response.
 */
const FINDINGS_ACTIONABLE_REASONS: Partial<Record<ResearchAssessmentDecision, ReadonlySet<string>>> = {
  new: new Set(["new_topic_uncovered"]),
  update_existing: new Set(["update_existing_missing_facts", "update_existing_fact_differs"]),
  skip: new Set(["skip_coverage_current"]),
  needs_reporting: new Set([
    "ambiguous_target",
    "contradictory_coverage",
    "contradictory_reporting",
    "contradictory_requirements",
    "cross_tenant_input",
    "duplicate_observation_id",
    "fact_scope_mismatch",
    "inconsistent_provenance_root",
    "ineligible_source",
    "insufficient_independent_provenance",
    "invalid_authority",
    "invalid_fact",
    "invalid_identity",
    "invalid_required_fact_ownership",
    "invalid_scope",
    "incorrect_authority",
    "missing_passage_refs",
    "missing_provenance_root",
    "missing_reporting",
    "missing_required_facts",
    "missing_source_identity",
    "missing_topic_identity",
    "scope_mismatch",
    "snapshot_mismatch",
    "stale_reporting",
    "target_revision_mismatch",
    "target_topic_mismatch",
    "unknown_coverage",
    "unknown_target",
  ]),
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOwn(record: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

function hasExactKeys(record: Record<string, unknown>, keys: readonly string[]): boolean {
  const own = Object.keys(record);
  return own.length === keys.length && keys.every((key) => hasOwn(record, key));
}

function isIdentifier(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length >= 1 &&
    value.length <= 120 &&
    IDENTIFIER.test(value)
  );
}

function unavailable(
  code: EditorialResearchAssessmentUnavailableCode,
  detail: string,
): EditorialResearchAssessmentResult {
  return { state: "unavailable", code, detail };
}

function providerResponse(raw: unknown): { status: number; body: unknown } | null {
  if (!isPlainObject(raw) || !hasExactKeys(raw, ["status", "body"])) return null;
  if (raw.body === undefined) return null;
  if (typeof raw.status !== "number" || !Number.isInteger(raw.status)) return null;
  return { status: raw.status, body: raw.body };
}

function validatedHandoff(raw: unknown): MarketIntelligenceEditorialHandoff | null {
  if (!isPlainObject(raw)) return null;
  if (
    !hasExactKeys(raw, [
      "schemaVersion",
      "legacyResponse",
      "companionResponse",
      "envelopeDigest",
    ])
  ) {
    return null;
  }
  if (raw.schemaVersion !== MARKET_INTELLIGENCE_EDITORIAL_HANDOFF_SCHEMA) return null;
  const legacy = providerResponse(raw.legacyResponse);
  const companion = providerResponse(raw.companionResponse);
  if (!legacy || !companion) return null;
  if (legacy.status !== 200) return null;
  if (companion.status !== 200 && companion.status !== 404) return null;
  if (companion.status === 200) {
    if (typeof raw.envelopeDigest !== "string" || !SHA256_DIGEST.test(raw.envelopeDigest)) {
      return null;
    }
    return {
      schemaVersion: MARKET_INTELLIGENCE_EDITORIAL_HANDOFF_SCHEMA,
      legacyResponse: { status: 200, body: legacy.body },
      companionResponse: { status: 200, body: companion.body },
      envelopeDigest: raw.envelopeDigest,
    };
  }
  if (raw.envelopeDigest !== null) return null;
  return {
    schemaVersion: MARKET_INTELLIGENCE_EDITORIAL_HANDOFF_SCHEMA,
    legacyResponse: { status: 200, body: legacy.body },
    companionResponse: { status: 404, body: companion.body },
    envelopeDigest: null,
  };
}

/**
 * Verify both nested provider identities against the requested tenant/run and classify the
 * validated handoff outcome. Identity mismatch fails closed before any request is made.
 */
function handoffCategory(
  handoff: MarketIntelligenceEditorialHandoff,
  tenantId: string,
  runId: string,
): HandoffCategory | null {
  const legacy = handoff.legacyResponse.body;
  if (!isPlainObject(legacy)) return null;
  if (legacy.tenantId !== tenantId || legacy.runId !== runId) return null;
  if (handoff.companionResponse.status === 404) return "missing_companion";
  const companion = handoff.companionResponse.body;
  if (!isPlainObject(companion)) return null;
  const assignment = companion.assignment;
  if (!isPlainObject(assignment) || !isPlainObject(assignment.identity)) return null;
  const identity = assignment.identity;
  if (identity.tenantId !== tenantId || identity.runId !== runId) return null;
  const investigation = companion.investigation;
  if (!isPlainObject(investigation)) return null;
  if (investigation.status === "stopped") return "needs_research";
  if (investigation.status !== "report") return null;
  if (investigation.outcome === "needs_research") return "needs_research";
  if (investigation.outcome === "no_material_change") return "no_material_change";
  if (investigation.outcome === "findings") return "findings";
  return null;
}

function validatedRequest(
  input: unknown,
):
  | {
      ok: true;
      tenantId: string;
      runId: string;
      handoff: MarketIntelligenceEditorialHandoff;
      category: HandoffCategory;
    }
  | { ok: false } {
  if (!isPlainObject(input)) return { ok: false };
  if (!hasExactKeys(input, ["tenantId", "runId", "handoff"])) return { ok: false };
  const tenantId = input.tenantId;
  const runId = input.runId;
  if (!isIdentifier(tenantId) || !isIdentifier(runId)) return { ok: false };
  const handoff = validatedHandoff(input.handoff);
  if (!handoff) return { ok: false };
  const category = handoffCategory(handoff, tenantId, runId);
  if (!category) return { ok: false };
  return { ok: true, tenantId, runId, handoff, category };
}

function isDecision(value: string): value is ResearchAssessmentDecision {
  return (RESEARCH_ASSESSMENT_DECISIONS as readonly string[]).includes(value);
}

function isConsistentWithHandoff(
  category: HandoffCategory,
  decision: ResearchAssessmentDecision,
  reason: string,
): boolean {
  if (decision === "hold") return true;
  if (category === "findings") {
    return FINDINGS_ACTIONABLE_REASONS[decision]?.has(reason) ?? false;
  }
  if (category === "no_material_change") {
    return decision === "skip" && reason === "no_material_change";
  }
  // Missing companion, needs_research and stopped investigations are explicit holds only.
  return false;
}

function validatedAssessment(
  body: unknown,
  expected: { tenantId: string; runId: string; category: HandoffCategory },
): ResearchAssessment | null {
  if (!isPlainObject(body)) return null;
  if (!hasExactKeys(body, ["schemaVersion", "tenantId", "runId", "decision", "reason"])) {
    return null;
  }
  if (body.schemaVersion !== RESEARCH_ASSESSMENT_RESULT_SCHEMA) return null;
  if (body.tenantId !== expected.tenantId || body.runId !== expected.runId) return null;
  if (typeof body.decision !== "string" || !isDecision(body.decision)) return null;
  if (typeof body.reason !== "string" || !SAFE_REASON.test(body.reason)) return null;
  if (!isConsistentWithHandoff(expected.category, body.decision, body.reason)) return null;
  return {
    schemaVersion: RESEARCH_ASSESSMENT_RESULT_SCHEMA,
    tenantId: body.tenantId,
    runId: body.runId,
    decision: body.decision,
    reason: body.reason,
  };
}

function isTimeout(error: unknown): boolean {
  const name = error && typeof error === "object" ? (error as { name?: unknown }).name : "";
  return name === "TimeoutError" || name === "AbortError";
}

async function discardResponseBody(response: Response): Promise<void> {
  const stream = response.body;
  if (!stream) return;
  await stream.cancel().catch(() => undefined);
}

async function cancelReader(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<void> {
  await reader.cancel().catch(() => undefined);
}

type BoundedRead =
  | { ok: true; text: string }
  | { ok: false; code: "editorial_response_too_large" | "editorial_unreachable" };

async function readBoundedResponseText(
  response: Response,
  maxBytes: number,
): Promise<BoundedRead> {
  const stream = response.body;
  if (!stream || typeof stream.getReader !== "function") {
    try {
      const text = await response.text();
      if (new TextEncoder().encode(text).byteLength > maxBytes) {
        return { ok: false, code: "editorial_response_too_large" };
      }
      return { ok: true, text };
    } catch {
      return { ok: false, code: "editorial_unreachable" };
    }
  }
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let total = 0;
  let text = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await cancelReader(reader);
        return { ok: false, code: "editorial_response_too_large" };
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    return { ok: true, text };
  } catch {
    await cancelReader(reader);
    return { ok: false, code: "editorial_unreachable" };
  } finally {
    reader.releaseLock();
  }
}

export class HttpEditorialResearchAssessmentClient {
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: HttpEditorialResearchAssessmentClientOptions) {
    this.fetchImpl = options.fetch ?? fetch;
  }

  /**
   * Submit one validated Platform handoff to Editorial and return its minimal assessment decision.
   * One call performs at most one POST; there is no redirect following or retry.
   */
  async assess(input: ResearchAssessmentRequest): Promise<EditorialResearchAssessmentResult> {
    const validated = validatedRequest(input);
    if (!validated.ok) {
      return unavailable(
        "editorial_invalid_input",
        "The Editorial research assessment input is invalid.",
      );
    }
    const settings = await this.options.settings();
    if (
      !settings ||
      typeof settings.baseUrl !== "string" ||
      !settings.baseUrl.trim() ||
      typeof settings.token !== "string" ||
      !settings.token.trim()
    ) {
      return unavailable(
        "editorial_not_configured",
        "The Editorial URL or token is not configured.",
      );
    }

    let payload: string;
    try {
      payload = JSON.stringify({
        schemaVersion: RESEARCH_ASSESSMENT_REQUEST_SCHEMA,
        tenantId: validated.tenantId,
        runId: validated.runId,
        handoff: validated.handoff,
      });
    } catch {
      return unavailable(
        "editorial_invalid_input",
        "The Editorial research assessment input is invalid.",
      );
    }

    const url = `${settings.baseUrl.replace(/\/$/, "")}${RESEARCH_ASSESSMENT_PATH}`;
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${settings.token}`,
          accept: "application/json",
          "content-type": "application/json",
        },
        body: payload,
        signal: AbortSignal.timeout(this.options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
        cache: "no-store",
        redirect: "error",
      });
    } catch (error) {
      if (isTimeout(error)) {
        return unavailable(
          "editorial_timeout",
          "Editorial did not answer the research assessment in time.",
        );
      }
      return unavailable(
        "editorial_unreachable",
        "Editorial could not be reached for research assessment.",
      );
    }

    if (response.redirected || (response.status >= 300 && response.status < 400)) {
      await discardResponseBody(response);
      return unavailable(
        "editorial_bad_response",
        "Editorial answered with an invalid research assessment response.",
      );
    }
    if (response.status === 401 || response.status === 403) {
      await discardResponseBody(response);
      return unavailable("editorial_auth", "Editorial refused the research assessment.");
    }
    if (response.status === 404) {
      await discardResponseBody(response);
      return unavailable(
        "editorial_not_found",
        "Editorial has no trusted assessment context for this research run.",
      );
    }
    if (response.status === 422) {
      await discardResponseBody(response);
      return unavailable(
        "editorial_bad_request",
        "Editorial rejected the research assessment request.",
      );
    }
    if (response.status === 503) {
      await discardResponseBody(response);
      return unavailable(
        "editorial_unavailable",
        "Editorial's research assessment is unavailable.",
      );
    }
    if (response.status !== 200) {
      await discardResponseBody(response);
      if (response.status >= 200 && response.status < 300) {
        return unavailable(
          "editorial_bad_response",
          "Editorial answered with an invalid research assessment response.",
        );
      }
      return unavailable(
        "editorial_failed",
        `Editorial returned ${response.status} assessing research.`,
      );
    }

    const read = await readBoundedResponseText(
      response,
      MAX_RESEARCH_ASSESSMENT_RESPONSE_BYTES,
    );
    if (!read.ok) {
      if (read.code === "editorial_response_too_large") {
        return unavailable(
          "editorial_response_too_large",
          "Editorial answered with an oversized research assessment response.",
        );
      }
      return unavailable(
        "editorial_unreachable",
        "Editorial could not be reached for research assessment.",
      );
    }
    let body: unknown;
    try {
      body = read.text ? JSON.parse(read.text) : null;
    } catch {
      return unavailable(
        "editorial_bad_response",
        "Editorial answered with an invalid research assessment response.",
      );
    }
    const assessment = validatedAssessment(body, {
      tenantId: validated.tenantId,
      runId: validated.runId,
      category: validated.category,
    });
    if (!assessment) {
      return unavailable(
        "editorial_bad_response",
        "Editorial answered with an invalid research assessment response.",
      );
    }
    return { state: "assessed", assessment };
  }
}
