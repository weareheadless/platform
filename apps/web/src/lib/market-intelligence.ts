/**
 * Opt-in consumer of the evidence provider's `market-intelligence/1` companion.
 *
 * This module is deliberately isolated: nothing calls it automatically, it never starts
 * research, and it only performs two tenant-scoped authenticated `GET` reads for an existing
 * completed run:
 *
 *   GET /v1/research-runs/:id?tenantId=<owning tenant>                         (research-run/1)
 *   GET /v1/research-runs/:id?tenantId=<owning tenant>&view=market-intelligence (companion)
 *
 * The legacy document remains the source of truth for coarse findings and retained sources; the
 * companion is accepted only when it pairs with the exact legacy document (canonical digest using
 * the provider's canonical JSON), names the caller's trusted assignment/profile/identity, and
 * every cited read ref resolves to the retained legacy source's URL, content hash and excerpt
 * hash. A missing companion is a typed `unavailable`, never `no_material_change`. Findings,
 * business implications/opinions and uncertainty are kept as separate fields so advice is never
 * promoted to evidence.
 */
import { z } from "zod";

import type { ProviderSettings } from "./evidence-client";
import {
  MARKET_INTELLIGENCE_EDITORIAL_HANDOFF_SCHEMA,
  type MarketIntelligenceEditorialHandoff,
} from "./market-intelligence-editorial-handoff";

const DEFAULT_TIMEOUT_MS = 15_000;
const EXCERPT_CHAR_LIMIT = 2000;

const identifierSchema = z
  .string()
  .min(1)
  .max(120)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);
const sha256Schema = z.string().regex(/^sha256:[0-9a-f]{64}$/);
const timestampSchema = z.string().datetime({ offset: true });
const reportTextSchema = z.string().min(1).max(4000);
const reportListSchema = z.array(reportTextSchema).max(20);
const sourceRefListSchema = z.array(identifierSchema).max(20);

const researchPurposeSchema = z.enum([
  "article",
  "guide",
  "newsletter_edition",
  "social_copy",
  "site_copy",
  "translation",
  "collection_entry",
  "market",
]);
const researchStatusSchema = z.enum([
  "queued",
  "running",
  "completed",
  "completed_with_gaps",
  "failed",
  "cancelled",
]);
const researchSourceKindSchema = z.enum(["search", "fetch", "crawl"]);
const researchSourceTypeSchema = z.string().min(1).max(60).nullable();
const researchSourceQualitySchema = z
  .enum(["official", "primary", "secondary", "untrusted", "search grounding", "unverified"])
  .nullable();
const localeSchema = z
  .string()
  .min(2)
  .max(35)
  .regex(/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/);

const researchSourceSchema = z.strictObject({
  sourceId: identifierSchema,
  kind: researchSourceKindSchema,
  url: z.string().max(2000),
  title: z.string().max(500).nullable(),
  publisher: z.string().max(200).nullable(),
  publishedAt: timestampSchema.nullable(),
  fetchedAt: timestampSchema,
  contentHash: sha256Schema,
  language: localeSchema.nullable(),
  query: z.string().max(200).nullable(),
  excerpt: z.string().max(2000),
  sourceType: researchSourceTypeSchema.optional(),
  sourceQuality: researchSourceQualitySchema.optional(),
  authority: z.number().int().min(0).max(10).nullable().optional(),
});

const researchFindingSchema = z.strictObject({
  findingId: identifierSchema,
  statement: z.string().min(1).max(2000),
  sourceIds: z.array(identifierSchema).min(1),
  observedAt: timestampSchema,
});

const researchGapSchema = z.strictObject({
  field: identifierSchema,
  why: z.string().min(1).max(2000),
});

const researchCoverageSchema = z.strictObject({
  queries: z.number().int().min(0),
  sourcesConsidered: z.number().int().min(0),
  sourcesKept: z.number().int().min(0),
  truncated: z.boolean(),
});

const researchResultSchema = z.strictObject({
  schemaVersion: z.literal("research-run/1"),
  kind: z.literal("research_result"),
  runId: identifierSchema,
  tenantId: identifierSchema,
  siteId: identifierSchema.nullable(),
  purpose: researchPurposeSchema,
  question: z.string().min(8).max(2000),
  status: researchStatusSchema,
  startedAt: timestampSchema.nullable(),
  finishedAt: timestampSchema.nullable(),
  providers: z.array(
    z.strictObject({
      name: identifierSchema,
      version: z.string().max(120).nullable(),
      calls: z.number().int().min(0),
      model: z.string().max(120).nullable(),
    }),
  ),
  sources: z.array(researchSourceSchema),
  findings: z.array(researchFindingSchema),
  gaps: z.array(researchGapSchema),
  coverage: researchCoverageSchema,
  cost: z.strictObject({
    costUsd: z.number().min(0).max(10_000),
    providerCalls: z.number().int().min(0),
    wallSeconds: z.number().min(0),
  }),
  error: z
    .strictObject({
      code: identifierSchema,
      message: z.string().max(2000),
      retryable: z.boolean(),
    })
    .nullable(),
});

const marketOutcomeSchema = z.enum(["findings", "no_material_change", "needs_research"]);
const confidenceSchema = z.enum(["high", "medium", "low"]);
const stopReasonSchema = z.enum([
  "budget_exhausted",
  "max_rounds",
  "no_progress",
  "blocked",
]);

const profileSchema = z.strictObject({
  revision: z.number().int().min(1),
  hash: sha256Schema,
});

const queryConstraintsSchema = z.strictObject({
  market: z.string().max(2000).nullable(),
  city: z.string().max(2000).nullable(),
  neighborhoods: z.array(z.string().min(1).max(200)).max(12),
  topics: z.array(z.string().min(1).max(200)).max(20),
  languages: z.array(localeSchema).max(4),
});

const assignmentSchema = z.strictObject({
  identity: z.strictObject({
    tenantId: identifierSchema,
    siteId: identifierSchema.nullable(),
    runId: identifierSchema,
  }),
  question: z.string().min(1).max(2000),
  purpose: researchPurposeSchema,
  profile: profileSchema,
  scope: z.strictObject({
    market: z.string().max(2000).nullable(),
    geography: z.string().max(2000).nullable(),
  }),
  queryConstraints: queryConstraintsSchema,
  time: z.strictObject({
    from: z.string().max(500).nullable(),
    to: z.string().max(500).nullable(),
    asOf: z.string().max(500).nullable(),
  }),
});

/**
 * A quoted, role-labelled span from one of the finding's read documents. The provider
 * verifies the quote, digest and offsets before it serves a companion; this consumer
 * accepts the shape so it keeps reading companions that carry support (and older ones
 * that do not).
 */
const findingSupportSchema = z
  .strictObject({
    ref: identifierSchema,
    sourceId: identifierSchema,
    url: z.string().min(1).max(2000),
    contentHash: sha256Schema,
    quote: z.string().min(1).max(1200),
    quoteDigest: sha256Schema,
    start: z.number().int().min(0),
    end: z.number().int().min(1),
    origin: z.string().min(1).max(200),
    role: z.enum(["issuer", "original_reporting", "republication"]),
  })
  .refine((support) => support.end > support.start, {
    message: "finding support span offsets must be ordered",
    path: ["end"],
  });

const findingSchema = z.strictObject({
  findingId: identifierSchema,
  statement: reportTextSchema,
  whatChanged: reportTextSchema,
  affectedSegments: reportListSchema,
  confidence: confidenceSchema,
  sourceRefs: sourceRefListSchema,
  /** Optional for pre-support companions; the provider emits it on every new finding. */
  support: z.array(findingSupportSchema).max(20).optional(),
});

/**
 * A claim in the standing market picture. Unlike a weekly finding, a carried-forward
 * claim may keep an empty `whatChanged` and its original `asOf`, and its support is
 * self-contained rather than bound to this run's read sources.
 */
const standingClaimSchema = z.strictObject({
  findingId: identifierSchema,
  statement: reportTextSchema,
  whatChanged: z.string().max(4000),
  affectedSegments: reportListSchema,
  confidence: confidenceSchema,
  sourceRefs: sourceRefListSchema,
  support: z.array(findingSupportSchema).min(1).max(20),
  asOf: z.string().min(1).max(500),
});

const standingClaimListSchema = z.array(standingClaimSchema).max(20);

const standingMarketSchema = z.strictObject({
  asOf: z.string().min(1).max(500),
  sections: z.strictObject({
    state: standingClaimListSchema,
    thesis: standingClaimListSchema,
    decisionPosition: standingClaimListSchema,
    context: standingClaimListSchema,
    regulation: standingClaimListSchema,
    forces: z.strictObject({
      tailwinds: standingClaimListSchema,
      headwinds: standingClaimListSchema,
    }),
    segments: standingClaimListSchema,
    catalog: standingClaimListSchema,
  }),
  narrative: z
    .strictObject({
      text: reportTextSchema,
      derivedFromClaims: z.array(identifierSchema).max(20),
    })
    .optional(),
  gaps: z.array(researchGapSchema).max(20),
  confidence: confidenceSchema,
});

const reportSchema = z.strictObject({
  outcome: marketOutcomeSchema,
  findings: z.array(findingSchema).max(20),
  whatChanged: reportListSchema,
  affectedSegments: reportListSchema,
  comparisonBaseline: z.string().max(4000).nullable(),
  businessImplications: reportListSchema,
  confidence: confidenceSchema,
  counterevidence: reportListSchema,
  unresolvedConflicts: reportListSchema,
  unresolvedQuestions: reportListSchema,
  sourceRefs: sourceRefListSchema,
});

const investigationSchema = z.strictObject({
  id: identifierSchema,
  status: z.enum(["report", "stopped"]),
  outcome: marketOutcomeSchema,
  stopReason: stopReasonSchema.nullable(),
  rounds: z.number().int().min(0).max(1000),
  unresolvedQuestions: reportListSchema,
});

const readSourceSelectionSchema = z
  .strictObject({
    kind: z.enum(["complete_document", "selected_passage"]),
    unit: z.literal("unicode_code_point"),
    start: z.number().int().min(0),
    end: z.number().int().min(1),
  })
  .refine((selection) => selection.end > selection.start, {
    message: "read source selection offsets must be ordered",
    path: ["end"],
  });

const readSourceSchema = z.strictObject({
  ref: identifierSchema,
  sourceId: identifierSchema,
  url: z.string().max(2000),
  contentHash: sha256Schema,
  excerptDigest: sha256Schema,
  selection: readSourceSelectionSchema.optional(),
});

const searchDemandStatusSchema = z.enum(["available", "unavailable", "not_mapped"]);

const searchDemandEvidenceSchema = z.strictObject({
  query: z.string().min(1).max(2000),
  impressions: z.number().int().min(0),
  clicks: z.number().int().min(0),
  position: z.number().finite().nullable(),
  windowDays: z.number().int().min(1),
});

const searchDemandOpportunitySchema = z.strictObject({
  id: identifierSchema,
  title: z.string().max(2000),
  summary: z.string().max(8000).nullable(),
  type: z.string().max(200).nullable(),
  status: z.string().min(1).max(60),
  pageUrl: z.string().max(2000).nullable(),
  newPage: z.boolean().nullable(),
  action: z.string().max(4000).nullable(),
  successMeasure: z.string().max(4000).nullable(),
  decisionReady: z.boolean(),
  evidenceClass: z.string().max(100).nullable().optional(),
  score: z.number().finite().nullable().optional(),
  queries: z.array(z.string().max(2000)).max(200).optional(),
  evidence: searchDemandEvidenceSchema.nullable().optional(),
  firstDetectedAt: timestampSchema.nullable().optional(),
  updatedAt: timestampSchema.nullable().optional(),
});

const searchDemandSchema = z
  .strictObject({
    status: searchDemandStatusSchema,
    source: z.literal("crawlseo"),
    projectId: identifierSchema.nullable(),
    siteId: identifierSchema.nullable(),
    readAt: timestampSchema,
    reason: z.string().min(1).max(500).nullable(),
    truncated: z.boolean(),
    opportunities: z.array(searchDemandOpportunitySchema).max(50),
  })
  .superRefine((demand, context) => {
    if (demand.status === "available") {
      if (demand.reason !== null) {
        context.addIssue({
          code: "custom",
          path: ["reason"],
          message: "available search demand must not carry an unavailable reason",
        });
      }
      return;
    }
    if (demand.reason === null) {
      context.addIssue({
        code: "custom",
        path: ["reason"],
        message: "unavailable or not_mapped search demand must record its reason",
      });
    }
    if (demand.opportunities.length > 0) {
      context.addIssue({
        code: "custom",
        path: ["opportunities"],
        message: "unavailable or not_mapped search demand cannot carry opportunities",
      });
    }
    if (demand.truncated) {
      context.addIssue({
        code: "custom",
        path: ["truncated"],
        message: "unavailable or not_mapped search demand cannot be truncated",
      });
    }
    if (demand.status === "not_mapped" && (demand.projectId !== null || demand.siteId !== null)) {
      context.addIssue({
        code: "custom",
        path: ["projectId"],
        message: "not_mapped search demand cannot name a project or site",
      });
    }
  });

const missingCompanionErrorSchema = z.strictObject({
  schemaVersion: z.literal("error/1"),
  error: z.strictObject({
    code: z.literal("NOT_FOUND"),
    message: z.string().max(2000),
    retryable: z.literal(false),
  }),
});

const SAFE_MISSING_COMPANION_MESSAGE = "market intelligence companion is not available";

const marketIntelligenceEnvelopeSchema = z.strictObject({
  schemaVersion: z.literal("market-intelligence/1"),
  kind: z.literal("market_intelligence"),
  researchResultDigest: sha256Schema,
  assignment: assignmentSchema,
  investigation: investigationSchema,
  report: reportSchema.nullable(),
  /** Optional for stored/earlier captures: present only when the run produced standing claims. */
  standingMarket: standingMarketSchema.optional(),
  searchDemand: searchDemandSchema.optional(),
  readSources: z.array(readSourceSchema).max(100),
});

type ResearchResultDocument = z.infer<typeof researchResultSchema>;
type MarketIntelligenceEnvelope = z.infer<typeof marketIntelligenceEnvelopeSchema>;
export type MarketIntelligenceExpectedAssignment = z.infer<typeof assignmentSchema>;
export type MarketConfidence = z.infer<typeof confidenceSchema>;
export type MarketOutcome = z.infer<typeof marketOutcomeSchema>;
export type MarketStopReason = z.infer<typeof stopReasonSchema>;
export type MarketResearchPurpose = z.infer<typeof researchPurposeSchema>;
export type MarketQueryConstraints = z.infer<typeof queryConstraintsSchema>;
export type MarketAssignmentTime = z.infer<typeof assignmentSchema>["time"];

export type MarketIntelligenceUnavailableCode =
  | "expected_invalid"
  | "evidence_provider_not_configured"
  | "evidence_timeout"
  | "evidence_unreachable"
  | "provider_auth"
  | "research_not_found"
  | "research_not_finished"
  | "research_not_completed"
  | "evidence_provider_failed"
  | "evidence_bad_response"
  | "research_result_invalid"
  | "market_intelligence_missing"
  | "market_intelligence_bad_response"
  | "market_intelligence_invalid"
  | "identity_mismatch"
  | "assignment_mismatch"
  | "pairing_mismatch"
  | "source_mismatch"
  | "finding_mismatch"
  | "finding_id_mismatch";

export type MarketIntelligenceFinding = {
  findingId: string;
  statement: string;
  whatChanged: string;
  affectedSegments: string[];
  confidence: MarketConfidence;
  sourceRefs: string[];
  /** Resolved legacy source ids for each `sourceRef`, in ref order. */
  sourceIds: string[];
};

export type MarketIntelligenceSource = {
  ref: string;
  sourceId: string;
  url: string;
  title: string | null;
  publisher: string | null;
  publishedAt: string | null;
  fetchedAt: string;
  language: string | null;
  contentHash: string;
  excerptDigest: string;
  excerpt: string;
  sourceQuality: string | null;
  selection?: {
    kind: "complete_document" | "selected_passage";
    unit: "unicode_code_point";
    start: number;
    end: number;
  };
};

export type MarketIntelligenceUncertainty = {
  confidence: MarketConfidence | null;
  counterevidence: string[];
  unresolvedConflicts: string[];
  unresolvedQuestions: string[];
};

export type MarketIntelligenceInvestigation = {
  id: string;
  status: "report" | "stopped";
  outcome: MarketOutcome;
  stopReason: MarketStopReason | null;
  rounds: number;
  unresolvedQuestions: string[];
};

export type MarketIntelligenceBase = {
  runId: string;
  tenantId: string;
  siteId: string | null;
  question: string;
  purpose: MarketResearchPurpose;
  profile: { revision: number; hash: string };
  scope: { market: string | null; geography: string | null };
  queryConstraints: MarketQueryConstraints;
  time: MarketAssignmentTime;
  investigation: MarketIntelligenceInvestigation;
  whatChanged: string[];
  affectedSegments: string[];
  /** Opinions/advice from the report; never findings or evidence. */
  businessImplications: string[];
  uncertainty: MarketIntelligenceUncertainty;
  sources: MarketIntelligenceSource[];
  legacyStatus: "completed" | "completed_with_gaps";
  legacyGaps: Array<{ field: string; why: string }>;
  legacyDigest: string;
  envelopeDigest: string;
};

export type MarketIntelligenceReadResult =
  | (MarketIntelligenceBase & {
      state: "findings";
      findings: MarketIntelligenceFinding[];
      comparisonBaseline: string | null;
    })
  | (MarketIntelligenceBase & {
      state: "no_material_change";
      findings: [];
      comparisonBaseline: string;
    })
  | (MarketIntelligenceBase & {
      state: "needs_research";
      /** Always empty: a held outcome never exposes actionable findings. */
      findings: [];
      /** Report observations preserved from before the hold, not actionable findings. */
      heldFindings: MarketIntelligenceFinding[];
      comparisonBaseline: string | null;
    })
  | { state: "unavailable"; code: MarketIntelligenceUnavailableCode; detail: string };

export type MarketIntelligenceAvailableResult = Exclude<MarketIntelligenceReadResult, { state: "unavailable" }>;
export type MarketIntelligenceUnavailableResult = Extract<MarketIntelligenceReadResult, { state: "unavailable" }>;

/**
 * Opt-in Editorial read: the small public result plus the original validated GET response pair and
 * Platform-computed companion digest. Only `missing_companion` exposes a handoff without an
 * envelope digest; every other unavailable/tampered/malformed read has no handoff at all.
 */
export type MarketIntelligenceEditorialReadResult =
  | {
      state: "validated";
      result: MarketIntelligenceAvailableResult;
      handoff: MarketIntelligenceEditorialHandoff;
    }
  | {
      state: "missing_companion";
      result: MarketIntelligenceUnavailableResult;
      handoff: MarketIntelligenceEditorialHandoff;
    }
  | {
      state: "unavailable";
      result: MarketIntelligenceUnavailableResult;
      handoff: null;
    };

function unavailable(
  code: MarketIntelligenceUnavailableCode,
  detail: string,
): MarketIntelligenceUnavailableResult {
  return { state: "unavailable", code, detail };
}

type InternalReadAttempt =
  | {
      state: "validated";
      result: MarketIntelligenceAvailableResult;
      legacyResponse: { status: 200; body: unknown };
      companionResponse: { status: 200; body: unknown };
    }
  | {
      state: "missing_companion";
      result: MarketIntelligenceUnavailableResult;
      legacyResponse: { status: 200; body: unknown };
      companionResponse: { status: 404; body: unknown };
    }
  | {
      state: "unavailable";
      result: MarketIntelligenceUnavailableResult;
    };

function unavailableAttempt(
  code: MarketIntelligenceUnavailableCode,
  detail: string,
): InternalReadAttempt {
  return { state: "unavailable", result: unavailable(code, detail) };
}

class ValidationFailure extends Error {
  constructor(
    readonly code: MarketIntelligenceUnavailableCode,
    message: string,
  ) {
    super(message);
    this.name = "ValidationFailure";
  }
}

function fail(code: MarketIntelligenceUnavailableCode, message: string): never {
  throw new ValidationFailure(code, message);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The provider's canonical JSON: object keys sorted by UTF-16 code unit at every depth, no
 * whitespace, array order preserved, `undefined` members omitted, strings/numbers via
 * `JSON.stringify`. This must stay byte-identical to provider `src/manifest/hash.ts` because
 * `researchResultDigest` is computed over it.
 */
function providerCanonicalJson(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("canonical JSON cannot carry a non-finite number");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => providerCanonicalJson(item)).join(",")}]`;
  }
  if (isPlainObject(value)) {
    const entries = Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
    const body = entries
      .map(([key, item]) => `${JSON.stringify(key)}:${providerCanonicalJson(item)}`)
      .join(",");
    return `{${body}}`;
  }
  throw new TypeError(`canonical JSON cannot carry ${typeof value}`);
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function sha256Prefixed(value: string): Promise<string> {
  return `sha256:${await sha256Hex(value)}`;
}

async function providerSourceId(url: string): Promise<string> {
  const hex = await sha256Hex(url);
  return `deepseek:${hex.slice(0, 16)}`;
}

export function parseMarketIntelligenceExpectedAssignment(
  raw: unknown,
): { ok: true; expected: MarketIntelligenceExpectedAssignment } | { ok: false; detail: string } {
  const parsed = assignmentSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      detail: "The expected market-intelligence assignment is not a valid strict assignment.",
    };
  }
  if (parsed.data.purpose !== "market") {
    return {
      ok: false,
      detail: "Only market research runs may be consumed as market intelligence.",
    };
  }
  return { ok: true, expected: parsed.data };
}

type LegacyCheck =
  | { ok: true; document: ResearchResultDocument }
  | { ok: false; code: MarketIntelligenceUnavailableCode; detail: string };

function checkLegacyDocument(raw: unknown, expected: MarketIntelligenceExpectedAssignment): LegacyCheck {
  const parsed = researchResultSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      code: "research_result_invalid",
      detail: "The legacy research answer is not a strict research-run/1 document.",
    };
  }
  const document = parsed.data;
  if (
    document.runId !== expected.identity.runId ||
    document.tenantId !== expected.identity.tenantId ||
    document.siteId !== expected.identity.siteId
  ) {
    return {
      ok: false,
      code: "identity_mismatch",
      detail: "The research result names a different run, tenant or site than the trusted assignment.",
    };
  }
  if (document.question !== expected.question || document.purpose !== expected.purpose) {
    return {
      ok: false,
      code: "assignment_mismatch",
      detail: "The research result question or purpose does not match the trusted assignment.",
    };
  }
  if (document.status !== "completed" && document.status !== "completed_with_gaps") {
    return {
      ok: false,
      code: "research_not_completed",
      detail: "The research run has not completed successfully, so no market intelligence is available.",
    };
  }
  const sourceIds = new Set<string>();
  const urls = new Set<string>();
  for (const source of document.sources) {
    if (sourceIds.has(source.sourceId) || urls.has(source.url)) {
      return {
        ok: false,
        code: "source_mismatch",
        detail: "The research result repeats a source id or URL, so source identity is ambiguous.",
      };
    }
    sourceIds.add(source.sourceId);
    urls.add(source.url);
  }
  for (const finding of document.findings) {
    if (finding.sourceIds.some((sourceId) => !sourceIds.has(sourceId))) {
      return {
        ok: false,
        code: "source_mismatch",
        detail: "A legacy research finding cites a source id absent from the retained sources.",
      };
    }
  }
  return { ok: true, document };
}

function assertEnvelopeInternal(envelope: MarketIntelligenceEnvelope): void {
  const { investigation, report, readSources } = envelope;
  if (investigation.status === "stopped") {
    if (investigation.outcome !== "needs_research") {
      fail("market_intelligence_invalid", "A stopped investigation must remain needs_research.");
    }
    if (investigation.stopReason === null) {
      fail("market_intelligence_invalid", "A stopped investigation must name its stop reason.");
    }
    if (report !== null || readSources.length !== 0) {
      fail("market_intelligence_invalid", "A stopped investigation cannot carry a report or source bindings.");
    }
    if (envelope.standingMarket !== undefined) {
      fail("market_intelligence_invalid", "A stopped investigation cannot carry a standing market picture.");
    }
    return;
  }
  if (investigation.stopReason !== null) {
    fail("market_intelligence_invalid", "A report investigation cannot carry a stop reason.");
  }
  if (report === null || report.outcome !== investigation.outcome) {
    fail("market_intelligence_invalid", "The report outcome does not match the investigation outcome.");
  }
  if (
    report.unresolvedQuestions.length !== investigation.unresolvedQuestions.length ||
    report.unresolvedQuestions.some((question, index) => question !== investigation.unresolvedQuestions[index])
  ) {
    fail("market_intelligence_invalid", "Investigation unresolvedQuestions do not match the report.");
  }
  if (report.outcome === "findings") {
    if (report.findings.length === 0 || report.sourceRefs.length === 0) {
      fail("market_intelligence_invalid", "A findings outcome needs findings and read source refs.");
    }
    if (report.findings.some((finding) => finding.sourceRefs.length === 0)) {
      fail("market_intelligence_invalid", "Each finding requires at least one read source ref.");
    }
    if (report.unresolvedConflicts.length > 0) {
      fail("market_intelligence_invalid", "Positive findings cannot carry unresolved material conflicts.");
    }
  }
  if (report.outcome === "no_material_change") {
    if (report.comparisonBaseline === null || report.comparisonBaseline.trim() === "") {
      fail("market_intelligence_invalid", "A no_material_change report needs a non-empty comparison baseline.");
    }
    if (report.findings.length > 0) {
      fail("market_intelligence_invalid", "A no_material_change report cannot carry findings.");
    }
    if (report.unresolvedConflicts.length > 0 || report.unresolvedQuestions.length > 0) {
      fail("market_intelligence_invalid", "no_material_change cannot carry unresolved conflicts or questions.");
    }
  }
}

function citedReportRefs(report: NonNullable<MarketIntelligenceEnvelope["report"]>): string[] {
  const ordered: string[] = [];
  const seen = new Set<string>();
  for (const ref of [...report.sourceRefs, ...report.findings.flatMap((finding) => finding.sourceRefs)]) {
    if (!seen.has(ref)) {
      seen.add(ref);
      ordered.push(ref);
    }
  }
  return ordered;
}

async function assertSourceBindings(
  envelope: MarketIntelligenceEnvelope,
  legacy: ResearchResultDocument,
): Promise<Map<string, z.infer<typeof readSourceSchema>>> {
  const byRef = new Map<string, z.infer<typeof readSourceSchema>>();
  const sourceIds = new Set<string>();
  for (const binding of envelope.readSources) {
    if (byRef.has(binding.ref) || sourceIds.has(binding.sourceId)) {
      fail("source_mismatch", "The market-intelligence view repeats a read ref or retained source binding.");
    }
    sourceIds.add(binding.sourceId);
    byRef.set(binding.ref, binding);
  }

  const cited = envelope.report ? citedReportRefs(envelope.report) : [];
  for (const ref of cited) {
    if (!byRef.has(ref)) {
      fail("source_mismatch", "The report cites a ref with no read source binding.");
    }
  }
  if (envelope.readSources.length !== cited.length) {
    fail("source_mismatch", "The market-intelligence view carries an unreferenced read source binding.");
  }

  const legacyById = new Map(legacy.sources.map((source) => [source.sourceId, source]));
  for (const binding of envelope.readSources) {
    const source = legacyById.get(binding.sourceId);
    if (!source) {
      fail("source_mismatch", "A read source binding names a source absent from the legacy result.");
    }
    if (source.url !== binding.url) {
      fail("source_mismatch", "A read source binding URL does not match the retained source URL.");
    }
    if (source.contentHash !== binding.contentHash) {
      fail("source_mismatch", "A read source binding contentHash does not match the retained source.");
    }
    if ((await sha256Prefixed(source.excerpt)) !== binding.excerptDigest) {
      fail("source_mismatch", "A read source binding excerptDigest does not match the retained excerpt.");
    }
    if (source.excerpt.length >= EXCERPT_CHAR_LIMIT) {
      fail("source_mismatch", "A cited source excerpt is clipped at the excerpt cap.");
    }
    if (legacy.gaps.some((gap) => gap.field === "excerpt_truncated" && gap.why.includes(source.sourceId))) {
      fail("source_mismatch", "The legacy result marks a cited source excerpt as truncated.");
    }
    if (binding.selection !== undefined) {
      if (binding.sourceId !== (await providerSourceId(binding.url))) {
        fail("source_mismatch", "A provenanced read binding sourceId does not match its exact URL.");
      }
      const excerptCodePoints = [...source.excerpt].length;
      const { kind, start, end } = binding.selection;
      if (end - start !== excerptCodePoints || (kind === "complete_document" && start !== 0)) {
        fail("source_mismatch", "A read source selection does not account for the retained excerpt.");
      }
      if (kind === "complete_document" && binding.contentHash !== binding.excerptDigest) {
        fail("source_mismatch", "A complete-document read binding must have a full content hash equal to its excerpt digest.");
      }
    }
  }
  return byRef;
}

async function stableFindingId(
  finding: { statement: string; whatChanged: string; affectedSegments: string[]; confidence: MarketConfidence },
  sourceIds: readonly string[],
): Promise<string> {
  const body = providerCanonicalJson({
    statement: finding.statement,
    whatChanged: finding.whatChanged,
    affectedSegments: [...finding.affectedSegments],
    confidence: finding.confidence,
    sourceIds: [...new Set(sourceIds)].sort(),
  });
  return `mkt_find:${(await sha256Hex(body)).slice(0, 24)}`;
}

function mapFinding(
  finding: NonNullable<MarketIntelligenceEnvelope["report"]>["findings"][number],
  byRef: ReadonlyMap<string, z.infer<typeof readSourceSchema>>,
): MarketIntelligenceFinding {
  const sourceIds = finding.sourceRefs.map((ref) => {
    const binding = byRef.get(ref);
    if (!binding) fail("source_mismatch", "A finding cites a ref with no read source binding.");
    return binding.sourceId;
  });
  return {
    findingId: finding.findingId,
    statement: finding.statement,
    whatChanged: finding.whatChanged,
    affectedSegments: [...finding.affectedSegments],
    confidence: finding.confidence,
    sourceRefs: [...finding.sourceRefs],
    sourceIds,
  };
}

function mapSources(
  envelope: MarketIntelligenceEnvelope,
  legacy: ResearchResultDocument,
  byRef: ReadonlyMap<string, z.infer<typeof readSourceSchema>>,
): MarketIntelligenceSource[] {
  const legacyById = new Map(legacy.sources.map((source) => [source.sourceId, source]));
  return envelope.readSources.map((binding) => {
    const source = legacyById.get(binding.sourceId);
    if (!source) fail("source_mismatch", "A read source binding names a source absent from the legacy result.");
    const resolved = byRef.get(binding.ref);
    if (!resolved) fail("source_mismatch", "A read source binding has no ref.");
    return {
      ref: binding.ref,
      sourceId: binding.sourceId,
      url: binding.url,
      title: source.title,
      publisher: source.publisher,
      publishedAt: source.publishedAt,
      fetchedAt: source.fetchedAt,
      language: source.language,
      contentHash: binding.contentHash,
      excerptDigest: binding.excerptDigest,
      excerpt: source.excerpt,
      sourceQuality: source.sourceQuality ?? null,
      ...(binding.selection === undefined ? {} : { selection: { ...binding.selection } }),
    };
  });
}

/**
 * Validate a legacy `research-run/1` document and its `market-intelligence/1` companion against
 * the caller's trusted assignment, then return the typed outcome. Pure apart from SHA-256 through
 * WebCrypto; no network or storage access.
 */
export async function validateMarketIntelligencePair(input: {
  expected: unknown;
  legacy: unknown;
  companion: unknown;
}): Promise<MarketIntelligenceReadResult> {
  try {
    const parsedExpected = parseMarketIntelligenceExpectedAssignment(input?.expected);
    if (!parsedExpected.ok) return unavailable("expected_invalid", parsedExpected.detail);
    const expected = parsedExpected.expected;

    const legacyCheck = checkLegacyDocument(input?.legacy, expected);
    if (!legacyCheck.ok) return unavailable(legacyCheck.code, legacyCheck.detail);
    const legacy = legacyCheck.document;

    const parsedEnvelope = marketIntelligenceEnvelopeSchema.safeParse(input?.companion);
    if (!parsedEnvelope.success) {
      return unavailable(
        "market_intelligence_invalid",
        "The market-intelligence answer is not a strict market-intelligence/1 document.",
      );
    }
    const envelope = parsedEnvelope.data;

    if (
      envelope.assignment.identity.tenantId !== expected.identity.tenantId ||
      envelope.assignment.identity.siteId !== expected.identity.siteId ||
      envelope.assignment.identity.runId !== expected.identity.runId
    ) {
      return unavailable(
        "identity_mismatch",
        "The market-intelligence assignment names a different run, tenant or site than the trusted assignment.",
      );
    }
    if (providerCanonicalJson(envelope.assignment) !== providerCanonicalJson(expected)) {
      return unavailable(
        "assignment_mismatch",
        "The market-intelligence assignment question, purpose, profile, scope, constraints or time does not match.",
      );
    }

    assertEnvelopeInternal(envelope);
    if (envelope.investigation.outcome === "no_material_change" && legacy.findings.length > 0) {
      return unavailable(
        "market_intelligence_invalid",
        "A no_material_change outcome cannot contradict affirmative legacy findings.",
      );
    }

    const legacyDigest = await sha256Prefixed(providerCanonicalJson(legacy));
    if (envelope.researchResultDigest !== legacyDigest) {
      return unavailable(
        "pairing_mismatch",
        "The market-intelligence companion does not pair with the legacy research-run/1 digest.",
      );
    }

    const byRef = await assertSourceBindings(envelope, legacy);
    if (envelope.report) {
      for (const finding of envelope.report.findings) {
        const sourceIds = finding.sourceRefs.map((ref) => {
          const binding = byRef.get(ref);
          if (!binding) fail("source_mismatch", "A finding cites a ref with no read source binding.");
          return binding.sourceId;
        });
        if (finding.findingId !== (await stableFindingId(finding, sourceIds))) {
          fail("finding_id_mismatch", "A finding id does not match its preserved content and sources.");
        }
      }
    }

    if (legacy.providers.some((provider) => provider.version === "market-analyst-turn.v1")) {
      const keyOf = (statement: string, sourceIds: readonly string[]): string =>
        JSON.stringify({ statement, sourceIds: [...new Set(sourceIds)].sort() });
      const legacyKeys = legacy.findings
        .map((finding) => keyOf(finding.statement, finding.sourceIds))
        .sort();
      const reportKeys = (envelope.report?.findings ?? [])
        .map((finding) => {
          const sourceIds = finding.sourceRefs.map((ref) => {
            const binding = byRef.get(ref);
            if (!binding) fail("source_mismatch", "A finding cites a ref with no read source binding.");
            return binding.sourceId;
          });
          return keyOf(finding.statement, sourceIds);
        })
        .sort();
      if (
        legacyKeys.length !== reportKeys.length ||
        legacyKeys.some((key, index) => key !== reportKeys[index])
      ) {
        fail(
          "finding_mismatch",
          "Investigative findings must match the legacy findings one-to-one by statement and resolved source ids.",
        );
      }
    }

    const envelopeDigest = await sha256Prefixed(providerCanonicalJson(envelope));
    const report = envelope.report;
    const base: MarketIntelligenceBase = {
      runId: expected.identity.runId,
      tenantId: expected.identity.tenantId,
      siteId: expected.identity.siteId,
      question: expected.question,
      purpose: expected.purpose,
      profile: { ...expected.profile },
      scope: { ...expected.scope },
      queryConstraints: {
        market: expected.queryConstraints.market,
        city: expected.queryConstraints.city,
        neighborhoods: [...expected.queryConstraints.neighborhoods],
        topics: [...expected.queryConstraints.topics],
        languages: [...expected.queryConstraints.languages],
      },
      time: { ...expected.time },
      investigation: {
        id: envelope.investigation.id,
        status: envelope.investigation.status,
        outcome: envelope.investigation.outcome,
        stopReason: envelope.investigation.stopReason,
        rounds: envelope.investigation.rounds,
        unresolvedQuestions: [...envelope.investigation.unresolvedQuestions],
      },
      whatChanged: report ? [...report.whatChanged] : [],
      affectedSegments: report ? [...report.affectedSegments] : [],
      businessImplications: report ? [...report.businessImplications] : [],
      uncertainty: {
        confidence: report ? report.confidence : null,
        counterevidence: report ? [...report.counterevidence] : [],
        unresolvedConflicts: report ? [...report.unresolvedConflicts] : [],
        unresolvedQuestions: [...envelope.investigation.unresolvedQuestions],
      },
      sources: mapSources(envelope, legacy, byRef),
      legacyStatus: legacy.status === "completed" ? "completed" : "completed_with_gaps",
      legacyGaps: legacy.gaps.map((gap) => ({ field: gap.field, why: gap.why })),
      legacyDigest,
      envelopeDigest,
    };

    if (envelope.investigation.outcome === "findings") {
      if (!report) fail("market_intelligence_invalid", "A findings outcome needs a report.");
      return {
        ...base,
        state: "findings",
        findings: report.findings.map((finding) => mapFinding(finding, byRef)),
        comparisonBaseline: report.comparisonBaseline,
      };
    }
    if (envelope.investigation.outcome === "no_material_change") {
      if (!report || report.comparisonBaseline === null) {
        fail("market_intelligence_invalid", "A no_material_change outcome needs a comparison baseline.");
      }
      return {
        ...base,
        state: "no_material_change",
        findings: [],
        comparisonBaseline: report.comparisonBaseline,
      };
    }
    return {
      ...base,
      state: "needs_research",
      findings: [],
      heldFindings: report ? report.findings.map((finding) => mapFinding(finding, byRef)) : [],
      comparisonBaseline: report ? report.comparisonBaseline : null,
    };
  } catch (error) {
    if (error instanceof ValidationFailure) return unavailable(error.code, error.message);
    throw error;
  }
}

function isTimeout(error: unknown): boolean {
  const name = error && typeof error === "object" ? (error as { name?: unknown }).name : "";
  return name === "TimeoutError" || name === "AbortError";
}

type Attempt =
  | { state: "response"; status: number; body: unknown; parsed: boolean }
  | { state: "timeout" }
  | { state: "unreachable" };

export type HttpMarketIntelligenceClientOptions = {
  settings: () => Promise<ProviderSettings | null>;
  fetch?: typeof fetch;
  timeoutMs?: number;
};

/**
 * Authenticated GET-only client for one existing completed run's legacy + companion pair.
 * It has no start/POST method, performs no retries and never sends an unscoped request.
 */
export class HttpMarketIntelligenceClient {
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: HttpMarketIntelligenceClientOptions) {
    this.fetchImpl = options.fetch ?? fetch;
  }

  /** Small public reader result for non-editorial consumers; no raw response bodies are exposed. */
  async readCompletedRun(expectedInput: unknown): Promise<MarketIntelligenceReadResult> {
    return (await this.readCompletedRunAttempt(expectedInput)).result;
  }

  /**
   * Opt-in in-memory handoff for Editorial's offline research commissioning adapter. Performs the
   * same single validated two-GET read; it never re-fetches and produces a handoff only after
   * Platform validation (or an explicit validated missing-companion 404).
   */
  async readCompletedRunForEditorial(expectedInput: unknown): Promise<MarketIntelligenceEditorialReadResult> {
    const attempt = await this.readCompletedRunAttempt(expectedInput);
    if (attempt.state === "validated") {
      return {
        state: "validated",
        result: attempt.result,
        handoff: {
          schemaVersion: MARKET_INTELLIGENCE_EDITORIAL_HANDOFF_SCHEMA,
          legacyResponse: attempt.legacyResponse,
          companionResponse: attempt.companionResponse,
          envelopeDigest: attempt.result.envelopeDigest,
        },
      };
    }
    if (attempt.state === "missing_companion") {
      return {
        state: "missing_companion",
        result: attempt.result,
        handoff: {
          schemaVersion: MARKET_INTELLIGENCE_EDITORIAL_HANDOFF_SCHEMA,
          legacyResponse: attempt.legacyResponse,
          companionResponse: attempt.companionResponse,
          envelopeDigest: null,
        },
      };
    }
    return { state: "unavailable", result: attempt.result, handoff: null };
  }

  private async readCompletedRunAttempt(expectedInput: unknown): Promise<InternalReadAttempt> {
    const parsedExpected = parseMarketIntelligenceExpectedAssignment(expectedInput);
    if (!parsedExpected.ok) return unavailableAttempt("expected_invalid", parsedExpected.detail);
    const expected = parsedExpected.expected;

    const settings = await this.options.settings();
    if (!settings || !settings.baseUrl || !settings.token) {
      return unavailableAttempt(
        "evidence_provider_not_configured",
        "The evidence provider URL or token is not configured.",
      );
    }

    const runId = expected.identity.runId;
    const tenantId = expected.identity.tenantId;
    const runPath = `/v1/research-runs/${encodeURIComponent(runId)}`;
    const legacyQuery = new URLSearchParams({ tenantId });
    const legacyAttempt = await this.get(settings, `${runPath}?${legacyQuery.toString()}`);
    if (legacyAttempt.state !== "response") return this.transportFailureAttempt(legacyAttempt);
    const legacyResponse = legacyAttempt;
    if (legacyResponse.status === 401 || legacyResponse.status === 403) {
      return unavailableAttempt("provider_auth", "The evidence provider refused the platform credential.");
    }
    if (legacyResponse.status === 404) {
      return unavailableAttempt("research_not_found", `The evidence provider has no research run ${runId} for this tenant.`);
    }
    if (legacyResponse.status === 202) {
      return unavailableAttempt("research_not_finished", `The evidence provider still reports research run ${runId} as unfinished.`);
    }
    if (legacyResponse.status !== 200) {
      return unavailableAttempt(
        "evidence_provider_failed",
        `The evidence provider returned ${legacyResponse.status} reading research.`,
      );
    }
    if (!legacyResponse.parsed || !isPlainObject(legacyResponse.body)) {
      return unavailableAttempt("evidence_bad_response", "The finished research answer was not a JSON research-run/1 document.");
    }
    const legacyCheck = checkLegacyDocument(legacyResponse.body, expected);
    if (!legacyCheck.ok) return unavailableAttempt(legacyCheck.code, legacyCheck.detail);

    const companionQuery = new URLSearchParams({ tenantId, view: "market-intelligence" });
    const companionAttempt = await this.get(settings, `${runPath}?${companionQuery.toString()}`);
    if (companionAttempt.state !== "response") return this.transportFailureAttempt(companionAttempt);
    const companionResponse = companionAttempt;
    if (companionResponse.status === 401 || companionResponse.status === 403) {
      return unavailableAttempt("provider_auth", "The evidence provider refused the platform credential.");
    }
    if (companionResponse.status === 404) {
      const parsedError = companionResponse.parsed
        ? missingCompanionErrorSchema.safeParse(companionResponse.body)
        : null;
      if (!parsedError?.success) {
        return unavailableAttempt(
          "market_intelligence_bad_response",
          "The missing-companion answer was not a strict error/1 NOT_FOUND response.",
        );
      }
      const missing = unavailable(
        "market_intelligence_missing",
        `The evidence provider has no market-intelligence companion for research run ${runId}; no legacy fallback was used.`,
      );
      return {
        state: "missing_companion",
        result: missing,
        legacyResponse: { status: 200, body: legacyResponse.body },
        companionResponse: {
          status: 404,
          body: {
            schemaVersion: "error/1",
            error: {
              code: "NOT_FOUND",
              message: SAFE_MISSING_COMPANION_MESSAGE,
              retryable: false,
            },
          },
        },
      };
    }
    if (companionResponse.status !== 200) {
      return unavailableAttempt(
        "evidence_provider_failed",
        `The evidence provider returned ${companionResponse.status} reading market intelligence.`,
      );
    }
    if (!companionResponse.parsed || !isPlainObject(companionResponse.body)) {
      return unavailableAttempt("market_intelligence_bad_response", "The market-intelligence view was not a JSON document.");
    }

    const validated = await validateMarketIntelligencePair({
      expected,
      legacy: legacyResponse.body,
      companion: companionResponse.body,
    });
    if (validated.state === "unavailable") return { state: "unavailable", result: validated };
    return {
      state: "validated",
      result: validated,
      legacyResponse: { status: 200, body: legacyResponse.body },
      companionResponse: { status: 200, body: companionResponse.body },
    };
  }

  private transportFailureAttempt(
    attempt: { state: "timeout" } | { state: "unreachable" },
  ): InternalReadAttempt {
    if (attempt.state === "timeout") {
      return unavailableAttempt("evidence_timeout", "The evidence provider did not answer in time.");
    }
    return unavailableAttempt("evidence_unreachable", "The evidence provider could not be reached.");
  }

  private async get(settings: ProviderSettings, path: string): Promise<Attempt> {
    const url = `${settings.baseUrl.replace(/\/$/, "")}${path}`;
    try {
      const response = await this.fetchImpl(url, {
        method: "GET",
        headers: {
          authorization: `Bearer ${settings.token}`,
          accept: "application/json",
        },
        signal: AbortSignal.timeout(this.options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
        cache: "no-store",
        redirect: "error",
      });
      const text = await response.text();
      let body: unknown = null;
      let parsed = true;
      try {
        body = text ? JSON.parse(text) : null;
      } catch {
        body = null;
        parsed = false;
      }
      return { state: "response", status: response.status, body, parsed };
    } catch (error) {
      if (isTimeout(error)) return { state: "timeout" };
      return { state: "unreachable" };
    }
  }
}
