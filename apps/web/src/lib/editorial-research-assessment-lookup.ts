/**
 * Isolated opt-in producer for Editorial's `research-assessment-lookup/1` trusted context resolver
 * (`quality-editorial-integration/src/editorial/research_assessment_resolver.py`).
 *
 * The producer is a pure read/validation adapter: it performs no network call, storage write,
 * credential read, route registration, job change or second ledger. A host injects four trusted,
 * tenant-scoped Platform reads:
 *
 * - `readAssignments({ tenantId, runId })` — immutable assignment records (zero eligible means no
 *   context; more than one eligible is rejected, never latest/first);
 * - `readConfirmedProfile({ tenantId, siteId })` — the current confirmed owner profile identity;
 * - `readProviderReadReceipt({ tenantId, siteId, runId })` — the immutable stored validated
 *   provider read receipt (companion status/digest, question and profile revision/hash);
 * - `readCoverage({ tenantId, siteId, topicIdentity })` — the stored coverage snapshot, if any,
 *   with an explicit stored wrapper `topicIdentity` pin that must exactly match the request.
 *
 * The assessment POST/handoff is never an input and no trusted pin is derived from it. Every
 * returned record is revalidated against its requested scope and pinned identity; any drift,
 * ambiguity, malformed record, outage or unconfirmed profile fails closed with one generic
 * unavailable error. Successful output is one strict `research-assessment-lookup/1` JSON object;
 * the Editorial host resolver owns the trusted clock and coverage freshness enforcement.
 */
import { z } from "zod";

export const RESEARCH_ASSESSMENT_LOOKUP_SCHEMA = "research-assessment-lookup/1" as const;

export const RESEARCH_ASSESSMENT_PURPOSES = [
  "article",
  "guide",
  "newsletter_edition",
  "social_copy",
  "site_copy",
  "translation",
  "collection_entry",
] as const;

export type ResearchAssessmentPurpose = (typeof RESEARCH_ASSESSMENT_PURPOSES)[number];

export type ResearchAssessmentLookupCompanion =
  | { status: "present"; digest: string }
  | { status: "missing"; digest: null };

export type ResearchAssessmentLookupTarget = {
  canonicalId: string;
  revision: string;
};

export type ResearchAssessmentLookupFact = {
  key: string;
  value: string;
  scope: string;
  qualification: string;
};

export type ResearchAssessmentLookupCoverageItem = {
  canonicalId: string;
  revision: string;
  topicIdentity: string;
  facts: ResearchAssessmentLookupFact[];
  aliases: string[];
  locales: string[];
  adapters: string[];
};

export type ResearchAssessmentLookupCoverage = {
  snapshotId: string;
  revision: string;
  scope: { tenantId: string; siteId: string };
  complete: boolean;
  observedAt: string;
  expiresAt: string;
  items: ResearchAssessmentLookupCoverageItem[];
};

export type ResearchAssessmentLookupAssignment = {
  assignmentId: string;
  eligible: true;
  purpose: ResearchAssessmentPurpose;
  question: string;
  changeLed: boolean;
  topicIdentity: string;
  companion: ResearchAssessmentLookupCompanion;
  contextExpiry: string;
  target: ResearchAssessmentLookupTarget | null;
  manifestId: string;
  coverage: ResearchAssessmentLookupCoverage | null;
};

export type ResearchAssessmentLookupResponse = {
  schemaVersion: typeof RESEARCH_ASSESSMENT_LOOKUP_SCHEMA;
  tenantId: string;
  runId: string;
  siteId: string;
  profile: { id: string; revision: number; hash: string };
  assignments: ResearchAssessmentLookupAssignment[];
};

/** Immutable Platform assignment record supplied by the injected scoped read. */
export type ImmutableResearchAssessment = {
  tenantId: string;
  siteId: string;
  runId: string;
  assignmentId: string;
  eligible: boolean;
  purpose: ResearchAssessmentPurpose;
  question: string;
  changeLed: boolean;
  topicIdentity: string;
  contextExpiry: string;
  /** Profile id pinned when the assignment was recorded. */
  profileId: string;
  /** Profile revision pinned when the assignment was recorded. */
  profileRevision: number;
  /** Profile hash pinned when the assignment was recorded. */
  profileHash: string;
  target?: ResearchAssessmentLookupTarget | null;
  manifestId?: string;
};

/** Current confirmed owner profile for the assignment's tenant/site. */
export type ConfirmedPlatformProfile = {
  tenantId: string;
  siteId: string;
  id: string;
  revision: number;
  hash: string;
  confirmed: boolean;
};

export type PlatformResearchCoverageFact = {
  key: string;
  value: string;
  scope?: string;
  qualification?: string;
};

export type PlatformResearchCoverageItem = {
  canonicalId: string;
  revision: string;
  topicIdentity: string;
  facts: readonly PlatformResearchCoverageFact[];
  aliases?: readonly string[];
  locales?: readonly string[];
  adapters?: readonly string[];
};

export type PlatformResearchCoverageSnapshot = {
  tenantId: string;
  siteId: string;
  /** Stored wrapper topic pin; must exactly match the requested assignment topic. */
  topicIdentity: string;
  snapshotId: string;
  revision: string;
  complete: boolean;
  observedAt: string;
  expiresAt: string;
  items: readonly PlatformResearchCoverageItem[];
};

/**
 * Immutable stored validated provider read receipt. The companion status/digest, question and
 * profile revision/hash are pinned to the tenant/site/run and must agree with the assignment and
 * current confirmed profile.
 */
export type ValidatedProviderReadReceipt = {
  tenantId: string;
  siteId: string;
  runId: string;
  assignmentId: string;
  question: string;
  profileRevision: number;
  profileHash: string;
  companion: ResearchAssessmentLookupCompanion;
};

export type PlatformResearchAssessmentReads = {
  readAssignments(scope: {
    tenantId: string;
    runId: string;
  }): Promise<readonly ImmutableResearchAssessment[] | null>;
  readConfirmedProfile(scope: {
    tenantId: string;
    siteId: string;
  }): Promise<ConfirmedPlatformProfile | null>;
  readProviderReadReceipt(scope: {
    tenantId: string;
    siteId: string;
    runId: string;
  }): Promise<ValidatedProviderReadReceipt | null>;
  readCoverage(scope: {
    tenantId: string;
    siteId: string;
    topicIdentity: string;
  }): Promise<PlatformResearchCoverageSnapshot | null>;
};

export type PlatformResearchAssessmentLookup = (
  tenantId: string,
  runId: string,
) => Promise<ResearchAssessmentLookupResponse | null>;

/** Generic fail-closed error; carries no lookup, reader, provider or secret detail. */
export class ResearchAssessmentLookupUnavailable extends Error {
  constructor() {
    super("Research assessment lookup is unavailable.");
    this.name = "ResearchAssessmentLookupUnavailable";
  }
}

const identifierSchema = z
  .string()
  .min(1)
  .max(120)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/);
const sha256Schema = z.string().regex(/^sha256:[0-9a-f]{64}$/);
const nonblankSchema = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine((value) => value.trim().length > 0, { message: "nonblank" });
const awareTimestampSchema = z
  .string()
  .refine(
    (value) =>
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(
        value,
      ) && Number.isFinite(Date.parse(value)),
    { message: "aware timestamp" },
  );
const purposeSchema = z.enum(RESEARCH_ASSESSMENT_PURPOSES);
const profileRevisionSchema = z.number().int().min(1);

const targetSchema = z.strictObject({
  canonicalId: nonblankSchema(500),
  revision: nonblankSchema(500),
});

const immutableAssignmentSchema = z.strictObject({
  tenantId: identifierSchema,
  siteId: identifierSchema,
  runId: identifierSchema,
  assignmentId: identifierSchema,
  eligible: z.boolean(),
  purpose: purposeSchema,
  question: nonblankSchema(2000),
  changeLed: z.boolean(),
  topicIdentity: nonblankSchema(2000),
  contextExpiry: awareTimestampSchema,
  profileId: identifierSchema,
  profileRevision: profileRevisionSchema,
  profileHash: sha256Schema,
  target: targetSchema.nullable().optional(),
  manifestId: z.union([z.literal(""), identifierSchema]).optional(),
});

const confirmedProfileSchema = z.strictObject({
  tenantId: identifierSchema,
  siteId: identifierSchema,
  id: identifierSchema,
  revision: profileRevisionSchema,
  hash: sha256Schema,
  confirmed: z.boolean(),
});

const companionSchema = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("present"), digest: sha256Schema }),
  z.strictObject({ status: z.literal("missing"), digest: z.null() }),
]);

const providerReadReceiptSchema = z.strictObject({
  tenantId: identifierSchema,
  siteId: identifierSchema,
  runId: identifierSchema,
  assignmentId: identifierSchema,
  question: nonblankSchema(2000),
  profileRevision: profileRevisionSchema,
  profileHash: sha256Schema,
  companion: companionSchema,
});

const coverageFactSchema = z.strictObject({
  key: nonblankSchema(500),
  value: nonblankSchema(4000),
  scope: z.string().max(4000).optional(),
  qualification: z.string().max(4000).optional(),
});

const coverageItemSchema = z.strictObject({
  canonicalId: nonblankSchema(500),
  revision: nonblankSchema(500),
  topicIdentity: nonblankSchema(2000),
  facts: z.array(coverageFactSchema),
  aliases: z.array(z.string()).optional(),
  locales: z.array(z.string()).optional(),
  adapters: z.array(z.string()).optional(),
});

const coverageSnapshotSchema = z
  .strictObject({
    tenantId: identifierSchema,
    siteId: identifierSchema,
    topicIdentity: nonblankSchema(2000),
    snapshotId: nonblankSchema(500),
    revision: nonblankSchema(500),
    complete: z.boolean(),
    observedAt: awareTimestampSchema,
    expiresAt: awareTimestampSchema,
    items: z.array(coverageItemSchema),
  })
  .refine((coverage) => Date.parse(coverage.observedAt) < Date.parse(coverage.expiresAt), {
    message: "coverage window",
  });

const lookupProfileSchema = z.strictObject({
  id: identifierSchema,
  revision: profileRevisionSchema,
  hash: sha256Schema,
});

const lookupFactSchema = z.strictObject({
  key: nonblankSchema(500),
  value: nonblankSchema(4000),
  scope: z.string().max(4000),
  qualification: z.string().max(4000),
});

const lookupCoverageItemSchema = z.strictObject({
  canonicalId: nonblankSchema(500),
  revision: nonblankSchema(500),
  topicIdentity: nonblankSchema(2000),
  facts: z.array(lookupFactSchema),
  aliases: z.array(z.string()),
  locales: z.array(z.string()),
  adapters: z.array(z.string()),
});

const lookupCoverageSchema = z
  .strictObject({
    snapshotId: nonblankSchema(500),
    revision: nonblankSchema(500),
    scope: z.strictObject({
      tenantId: identifierSchema,
      siteId: identifierSchema,
    }),
    complete: z.boolean(),
    observedAt: awareTimestampSchema,
    expiresAt: awareTimestampSchema,
    items: z.array(lookupCoverageItemSchema),
  })
  .refine((coverage) => Date.parse(coverage.observedAt) < Date.parse(coverage.expiresAt), {
    message: "coverage window",
  });

const lookupAssignmentSchema = z.strictObject({
  assignmentId: identifierSchema,
  eligible: z.literal(true),
  purpose: purposeSchema,
  question: nonblankSchema(2000),
  changeLed: z.boolean(),
  topicIdentity: nonblankSchema(2000),
  companion: companionSchema,
  contextExpiry: awareTimestampSchema,
  target: targetSchema.nullable(),
  manifestId: z.union([z.literal(""), identifierSchema]),
  coverage: lookupCoverageSchema.nullable(),
});

/** Strict `research-assessment-lookup/1` response contract emitted by the producer. */
export const researchAssessmentLookupResponseSchema = z.strictObject({
  schemaVersion: z.literal(RESEARCH_ASSESSMENT_LOOKUP_SCHEMA),
  tenantId: identifierSchema,
  runId: identifierSchema,
  siteId: identifierSchema,
  profile: lookupProfileSchema,
  assignments: z.array(lookupAssignmentSchema).length(1),
});

export type ResearchAssessmentLookupResponseValidation =
  | { ok: true; value: ResearchAssessmentLookupResponse }
  | { ok: false };

/**
 * Validate a decoded lookup value against the strict response wire, the requested tenant/run
 * scope, nested coverage scope and target pins. The caller must pass the value parsed back from
 * the exact response bytes (a serialization replacement such as `toJSON` must be judged by what
 * will actually be sent). Any mismatch fails closed without detail.
 */
export function parseResearchAssessmentLookupResponse(
  raw: unknown,
  expected: { tenantId: string; runId: string },
): ResearchAssessmentLookupResponseValidation {
  const parsed = researchAssessmentLookupResponseSchema.safeParse(raw);
  if (!parsed.success) return { ok: false };
  const value = parsed.data as ResearchAssessmentLookupResponse;
  if (value.tenantId !== expected.tenantId || value.runId !== expected.runId) {
    return { ok: false };
  }
  const assignment = value.assignments[0];
  if (!assignment || assignment.eligible !== true) return { ok: false };
  const coverage = assignment.coverage;
  if (
    coverage !== null &&
    (coverage.scope.tenantId !== value.tenantId || coverage.scope.siteId !== value.siteId)
  ) {
    return { ok: false };
  }
  if (assignment.target !== null) {
    if (coverage === null) return { ok: false };
    const matches = coverage.items.filter(
      (item) => item.canonicalId === assignment.target!.canonicalId,
    );
    if (matches.length !== 1) return { ok: false };
    const item = matches[0]!;
    if (
      item.topicIdentity !== assignment.topicIdentity ||
      item.revision !== assignment.target.revision
    ) {
      return { ok: false };
    }
  }
  return { ok: true, value };
}

function fail(): never {
  throw new ResearchAssessmentLookupUnavailable();
}

function normalizedCoverage(
  raw: PlatformResearchCoverageSnapshot,
  scope: { tenantId: string; siteId: string; topicIdentity: string },
): ResearchAssessmentLookupCoverage {
  const parsed = coverageSnapshotSchema.safeParse(raw);
  if (!parsed.success) fail();
  const coverage = parsed.data;
  if (
    coverage.tenantId !== scope.tenantId ||
    coverage.siteId !== scope.siteId ||
    coverage.topicIdentity !== scope.topicIdentity
  ) {
    fail();
  }
  return {
    snapshotId: coverage.snapshotId,
    revision: coverage.revision,
    scope: { tenantId: scope.tenantId, siteId: scope.siteId },
    complete: coverage.complete,
    observedAt: coverage.observedAt,
    expiresAt: coverage.expiresAt,
    items: coverage.items.map((item) => ({
      canonicalId: item.canonicalId,
      revision: item.revision,
      topicIdentity: item.topicIdentity,
      facts: item.facts.map((fact) => ({
        key: fact.key,
        value: fact.value,
        scope: fact.scope ?? "",
        qualification: fact.qualification ?? "",
      })),
      aliases: [...(item.aliases ?? [])],
      locales: [...(item.locales ?? [])],
      adapters: [...(item.adapters ?? [])],
    })),
  };
}

async function produceResearchAssessmentLookup(
  reads: PlatformResearchAssessmentReads,
  tenantId: string,
  runId: string,
): Promise<ResearchAssessmentLookupResponse | null> {
  if (!identifierSchema.safeParse(tenantId).success || !identifierSchema.safeParse(runId).success) {
    fail();
  }

  const rawAssignments = await reads.readAssignments({ tenantId, runId });
  if (rawAssignments === null) return null;
  if (!Array.isArray(rawAssignments)) fail();
  if (rawAssignments.length === 0) return null;

  const assignments = rawAssignments.map((raw) => {
    const parsed = immutableAssignmentSchema.safeParse(raw);
    if (!parsed.success) fail();
    return parsed.data;
  });
  const siteId = assignments[0]!.siteId;
  for (const assignment of assignments) {
    if (
      assignment.tenantId !== tenantId ||
      assignment.runId !== runId ||
      assignment.siteId !== siteId
    ) {
      fail();
    }
  }

  const eligible = assignments.filter((assignment) => assignment.eligible === true);
  if (eligible.length === 0) return null;
  if (eligible.length !== 1) fail();
  const assignment = eligible[0]!;

  const rawProfile = await reads.readConfirmedProfile({ tenantId, siteId });
  const parsedProfile = confirmedProfileSchema.safeParse(rawProfile);
  if (!parsedProfile.success) fail();
  const profile = parsedProfile.data;
  if (
    profile.tenantId !== tenantId ||
    profile.siteId !== siteId ||
    profile.confirmed !== true ||
    profile.id !== assignment.profileId ||
    profile.revision !== assignment.profileRevision ||
    profile.hash !== assignment.profileHash
  ) {
    fail();
  }

  const rawReceipt = await reads.readProviderReadReceipt({ tenantId, siteId, runId });
  const parsedReceipt = providerReadReceiptSchema.safeParse(rawReceipt);
  if (!parsedReceipt.success) fail();
  const receipt = parsedReceipt.data;
  if (
    receipt.tenantId !== tenantId ||
    receipt.siteId !== siteId ||
    receipt.runId !== runId ||
    receipt.assignmentId !== assignment.assignmentId ||
    receipt.question !== assignment.question ||
    receipt.profileRevision !== assignment.profileRevision ||
    receipt.profileHash !== assignment.profileHash
  ) {
    fail();
  }

  const rawCoverage = await reads.readCoverage({
    tenantId,
    siteId,
    topicIdentity: assignment.topicIdentity,
  });
  const coverage =
    rawCoverage === null
      ? null
      : normalizedCoverage(rawCoverage, {
          tenantId,
          siteId,
          topicIdentity: assignment.topicIdentity,
        });

  const target = assignment.target ?? null;
  if (target !== null) {
    if (coverage === null) fail();
    const matches = coverage.items.filter((item) => item.canonicalId === target.canonicalId);
    if (matches.length !== 1) fail();
    const item = matches[0]!;
    if (item.topicIdentity !== assignment.topicIdentity || item.revision !== target.revision) {
      fail();
    }
  }

  return {
    schemaVersion: RESEARCH_ASSESSMENT_LOOKUP_SCHEMA,
    tenantId,
    runId,
    siteId,
    profile: { id: profile.id, revision: profile.revision, hash: profile.hash },
    assignments: [
      {
        assignmentId: assignment.assignmentId,
        eligible: true,
        purpose: assignment.purpose,
        question: assignment.question,
        changeLed: assignment.changeLed,
        topicIdentity: assignment.topicIdentity,
        companion:
          receipt.companion.status === "present"
            ? { status: "present", digest: receipt.companion.digest }
            : { status: "missing", digest: null },
        contextExpiry: assignment.contextExpiry,
        target: target === null ? null : { canonicalId: target.canonicalId, revision: target.revision },
        manifestId: assignment.manifestId ?? "",
        coverage,
      },
    ],
  };
}

/**
 * Build the opt-in Platform lookup function for Editorial's trusted context resolver. The returned
 * function receives only `(tenantId, runId)`, calls only the injected scoped reads and returns
 * `null` when no assignment is eligible or a strict `research-assessment-lookup/1` JSON object.
 */
export function createPlatformResearchAssessmentLookup(
  reads: PlatformResearchAssessmentReads,
): PlatformResearchAssessmentLookup {
  if (
    !reads ||
    typeof reads.readAssignments !== "function" ||
    typeof reads.readConfirmedProfile !== "function" ||
    typeof reads.readProviderReadReceipt !== "function" ||
    typeof reads.readCoverage !== "function"
  ) {
    throw new TypeError("research assessment lookup reads must provide all four scoped reads");
  }
  return async (tenantId, runId) => {
    try {
      return await produceResearchAssessmentLookup(reads, tenantId, runId);
    } catch (error) {
      if (error instanceof ResearchAssessmentLookupUnavailable) throw error;
      throw new ResearchAssessmentLookupUnavailable();
    }
  };
}
