/**
 * Content jobs: the durable request, one claimable occurrence, and one resumable executor.
 *
 * A job is the owner's request ("make this article now", "every Monday"). A run is one
 * occurrence that tried to perform it. The distinction is kept in the data, not in two screens:
 * retrying a run resumes the same occurrence, and asking again is a new occurrence.
 *
 * The executor never starts a second generation for one occurrence. The generation key is
 * derived from (job, definition revision, occurrence) and persisted before Editorial is called,
 * so a crash after submission reconciles with the same key. Every returned identifier is
 * persisted before the stage advances, and every stage update is fenced by the lease owner.
 *
 * Generation, a saved draft and a live publication are three separate facts. A draft is
 * projected into the existing content ledger; delivery happens only for a publish-authorised
 * job whose frozen artifact was approved and assessed, through the destination adapter.
 *
 * The provider and Editorial clients are injected, as is the destination adapter. The production
 * wiring registers the real Wix Headless CMS adapter; a job whose destination is not a connected
 * Wix project holds at `destination_setup_required`, which is honest, not a mock.
 */
import { all, first } from "./db";
import type { D1Database, D1Value } from "./d1";
import {
  CONTENT_KINDS,
  destinationAuthorised,
  type ContentKind,
  type DestinationAdapter,
  type DestinationArtifact,
  type DestinationCapabilities,
  type DestinationSchema,
  type DestinationTarget,
} from "./content-destinations";
import {
  DUE_LATENESS_MS,
  SCHEDULE_KINDS,
  ScheduleError,
  isoInstant,
  isTimezone,
  nextOccurrence,
  nextOccurrenceAt,
  parseCron,
  type ContentSchedule,
  type ScheduleKind,
} from "./content-job-schedule";
import { readProfile } from "./profile";
import type { ContentJobMapping, MappingResult } from "./content-job-mapping";
import { readContentJobMapping } from "./content-job-mapping";
import { productionEditorialClient } from "./editorial-client";
import { parseEditorialEvidenceSummary, type EditorialEvidenceSummary } from "./editorial-evidence";
import { productionEvidenceProviderClient } from "./evidence-client";
import { contentDestinationFor } from "./content-destination-registry";
import { setting } from "./env";
import { genericRunMarkersSql, isAssessmentRun } from "./content-job-run-markers";
export {
  RESEARCH_ASSESSMENT_OCCURRENCE_PREFIX,
  RESEARCH_ASSESSMENT_STAGE_PREFIX,
  genericRunMarkersSql,
  isAssessmentRun,
} from "./content-job-run-markers";

export { CONTENT_KINDS, type ContentKind } from "./content-destinations";
export type { DestinationTarget } from "./content-destinations";

// --- Stored shapes ---------------------------------------------------------------------------

export type JobState = "active" | "paused" | "archived";
export type DeliveryAuthority = "draft" | "publish";

export type ContentTarget = {
  collection: string | null;
  entryId: string | null;
  baseRevision: string | null;
  /**
   * The paired drafts collection this destination's mapping names, when it names one. It is the
   * externally issued mapping's value, carried here so a job can express it; the adapter never
   * derives one from a tenant id.
   */
  draftsCollection?: string | null;
  /**
   * A BOOLEAN slot the site renders behind (for example `published`), when the mapping names one.
   * Whether it is a real BOOLEAN slot is checked against the destination's schema, not assumed.
   */
  visibilitySlot?: string | null;
};

export type ContentJob = {
  id: string;
  customerId: string;
  contentKind: ContentKind;
  instruction: string;
  subject: string | null;
  locales: string[];
  destinationRef: string;
  target: ContentTarget | null;
  schedule: ContentSchedule;
  nextDueAt: string | null;
  delivery: DeliveryAuthority;
  state: JobState;
  revision: number;
  missedSlots: number;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
};

export type ContentJobRun = {
  id: string;
  jobId: string;
  definitionRevision: number;
  definitionJson: string;
  occurrenceKey: string;
  trigger: "manual" | "schedule";
  stage: string;
  outcome: "running" | "succeeded" | "held" | "failed" | "missed" | "delivery_unknown";
  reasonCode: string | null;
  reasonDetail: string | null;
  leaseOwner: string | null;
  leaseExpiresAt: string | null;
  attempt: number;
  contextRevision: number | null;
  generationKey: string;
  /** The tenant and brief digest pinned before submit; observation compares against these, never a changed mapping. */
  submissionTenant: string | null;
  submissionDigest: string | null;
  providerManifestId: string | null;
  providerManifestHash: string | null;
  /** Derived from the manifest document's `passages.length`; persisted so a resume can rebuild. */
  providerManifestItemCount: number | null;
  /** The manifest document's gaps, carried verbatim as JSON. A gap is shown, never promoted. */
  providerGapsJson: string | null;
  editorialPostId: string | null;
  artifactHash: string | null;
  assessment: "verified" | "unassessed" | "held" | null;
  /** Safe evidence counts and bounded blocked-assessment reason, JSON-encoded; null on legacy rows. */
  editorialEvidenceJson: string | null;
  localeOutputsJson: string | null;
  /** The destination's `resolve` schema, as reported; null when it reported none. */
  destinationSchemaJson: string | null;
  approvalHash: string | null;
  approvalActor: string | null;
  deliveryOperationKey: string | null;
  externalEntryId: string | null;
  externalRevision: string | null;
  deliveryReceipt: string | null;
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
};

// Isolated research-assessment executions share this ledger but never participate in generic
// generation. The shared marker predicate uses only ordinary pre-migration columns so ordinary
// databases remain unchanged and either marker alone excludes.
const GENERIC_RUN_MARKERS_SQL = genericRunMarkersSql();

/** Optional stored generation policy; kept on frozen definitions, not used to bound observation. */
export type GenerationPolicy = { deadline_seconds?: number | string | null };

/** The frozen definition an execution works from. A later edit cannot rewrite it. */
export type FrozenDefinition = {
  jobId: string;
  customerId: string;
  definitionRevision: number;
  contentKind: ContentKind;
  instruction: string;
  subject: string | null;
  locales: string[];
  destinationRef: string;
  target: ContentTarget | null;
  delivery: DeliveryAuthority;
  schedule: ContentSchedule;
  /** A stored generation policy, when the brief carried one. */
  policy?: GenerationPolicy | null;
  /** A stored brief may carry the policy and locale list instead of the definition. */
  brief?: { policy?: GenerationPolicy | null; locales?: string[] } | null;
};

export class ContentJobError extends Error {
  constructor(readonly code: string, message?: string) {
    super(message ?? code);
  }
}

// --- The injected boundaries -----------------------------------------------------------------

/**
 * One gap in an evidence manifest. The provider's own `{field, why}` pair, carried verbatim:
 * the platform does not translate, promote or drop it.
 */
export type EvidenceGap = { field: string; why: string };

export type ManifestPassage = {
  passageId?: string;
  sourceId?: string;
  quote?: string;
  [key: string]: unknown;
};

/**
 * The `manifest/1` document, as `GET /v1/manifests/{hash}` returns it.
 *
 * Only the fields the platform reads are named; the rest is carried untouched. `passages` is
 * the citable unit, so `itemCount` is `passages.length` — the compose answer has no count.
 */
export type ManifestDocument = {
  schemaVersion: "manifest/1";
  id: string;
  hash: string;
  tenantId?: string;
  siteId?: string | null;
  purpose?: string;
  passages: ManifestPassage[];
  gaps: EvidenceGap[];
  createdAt?: string;
  expiresAt?: string;
  [key: string]: unknown;
};

export type EvidenceManifest = {
  id: string;
  hash: string;
  /** Derived from `passages.length`, never asked for. */
  itemCount: number;
  /** Every gap the document reports, plus any the platform had to add (see `locale_limit`). */
  gaps: EvidenceGap[];
  expiresAt: string | null;
  /** The whole document. Present on a compose result; a stored manifest names only its hash. */
  document?: ManifestDocument;
};

export type ManifestResult =
  | { state: "ok"; manifest: EvidenceManifest }
  | { state: "gap"; code: string; detail?: string }
  | { state: "failed"; code: string; detail?: string };

/**
 * The evidence provider's short submit/read calls. No paid research is started implicitly:
 * compose reads the owner context, the crawl and already-finished research runs.
 */
export interface EvidenceProviderClient {
  compose(input: {
    jobId: string;
    runId: string;
    customerId: string;
    definitionRevision: number;
    occurrenceKey: string;
    destinationRef: string;
    contentKind: ContentKind;
    subject: string | null;
    instruction: string;
    locales: string[];
    contextRevision: number | null;
    /** The externally issued site/project/tenant mapping resolved before any call. */
    mapping: ContentJobMapping;
  }): Promise<ManifestResult>;
}

/**
 * One locale's document. `fields` is the destination's own slot list, carried as structure: a
 * collection entry is delivered by slot name, and flattening it into `body` would lose it. A
 * non-collection document has none, and older stored rows have no `fields` key at all. An article
 * additionally carries the slug, excerpt, SEO pair and featured image its destination can write.
 */
export type EditorialOutput = {
  locale: string;
  title: string;
  body: string;
  hash: string;
  fields?: { slot: string; value: string }[];
  slug?: string;
  excerpt?: string;
  seo?: { title?: string; description?: string };
  image?: { url: string; alt?: string; credit?: string };
};

export type EditorialEvidence = {
  status?: string;
  supported?: number;
  unassessed?: number;
  unsupported?: number;
};

export type EditorialGeneration =
  | {
      /** `postId` is null while a submit's response is unknown; the same key is resubmitted. */
      state: "running";
      postId: string | null;
      code?: string;
      detail?: string;
    }
  | {
      state: "settled";
      postId: string;
      /** The primary (English/first requested) locale's artifact hash. */
      artifactHash: string;
      assessment: "verified" | "unassessed" | "held";
      outputs: EditorialOutput[];
      evidence?: EditorialEvidence;
      /** Safe persisted summary: aggregate counts, requested locale counts, bounded reason. */
      evidenceSummary?: EditorialEvidenceSummary;
      code?: string;
      detail?: string;
    }
  | { state: "held"; postId: string | null; code: string; detail?: string }
  | { state: "failed"; postId: string | null; code: string; detail?: string };

/** Editorial's typed contract, called with one stable key per occurrence. */
export interface EditorialClient {
  submit(input: {
    pinSubmission?: (tenant: string, digest: string) => Promise<boolean>;
    generationKey: string;
    contentKind: ContentKind;
    instruction: string;
    subject: string | null;
    locales: string[];
    manifest: EvidenceManifest;
    target: DestinationTarget;
    /**
     * The destination's resolved schema, when `resolve` reported one. The brief names only the
     * slots it says are writable, so a `collection_entry` asks Editorial for the collection's
     * own fields instead of a generic article.
     */
    schema?: DestinationSchema | null;
    /** The externally issued mapping resolved before any call. */
    mapping: ContentJobMapping;
    jobId: string;
    runId: string;
    customerId: string;
  }): Promise<EditorialGeneration>;
  observe(input: {
    generationKey: string;
    postId: string | null;
    contentKind: ContentKind;
    locales?: string[];
    tenant?: string | null;
  }): Promise<EditorialGeneration>;
}

export type ContentJobDeps = {
  /** Resolve a destination this customer may use. Null is a visible setup hold, never a guess. */
  destinationFor(customerId: string, target: DestinationTarget): Promise<DestinationAdapter | null>;
  /**
   * Resolve the externally issued mappings a job needs before any external call. A missing
   * value is a coded hold (`editorial_tenant_unmapped`, `destination_not_mapped`), never a
   * default and never the customer id.
   */
  mappingFor(customerId: string, destinationRef: string): Promise<MappingResult>;
  provider: EvidenceProviderClient;
  editorial: EditorialClient;
  /**
   * Fresh wall clock for decisions made after an awaited boundary. Production wiring sets
   * `Date.now`; tests inject a fixed or advancing clock.
   */
  now: () => number;
  /** Diagnostics only: tests inject a crash after a persisted boundary; production passes nothing. */
  afterStage?: (stage: string, run: ContentJobRun) => void | Promise<void>;
};

export type ContentJobExecution =
  | { state: "succeeded" | "held" | "failed" | "missed" | "delivery_unknown"; run: ContentJobRun }
  | { state: "running"; run: ContentJobRun }
  | { state: "not_running"; run: ContentJobRun | null }
  | { state: "lease_lost"; run: ContentJobRun | null };

// --- Reading jobs ----------------------------------------------------------------------------

export const JOB_COLUMNS = `j.id, j.customer_id AS customerId, j.content_kind AS contentKind, j.instruction, j.subject,
  j.locales_json AS localesJson, j.destination_ref AS destinationRef, j.target_json AS targetJson,
  j.schedule_kind AS scheduleKind, j.cron, j.once_at AS onceAt, j.timezone, j.next_due_at AS nextDueAt,
  j.delivery, j.state, j.revision, j.missed_slots AS missedSlots, j.created_by AS createdBy,
  j.created_at AS createdAt, j.updated_at AS updatedAt`;

const RUN_COLUMNS = `id, job_id AS jobId, definition_revision AS definitionRevision,
  definition_json AS definitionJson, occurrence_key AS occurrenceKey, trigger, stage, outcome,
  reason_code AS reasonCode, reason_detail AS reasonDetail, lease_owner AS leaseOwner,
  lease_expires_at AS leaseExpiresAt, attempt, context_revision AS contextRevision,
  generation_key AS generationKey, submission_tenant AS submissionTenant, submission_digest AS submissionDigest,
  provider_manifest_id AS providerManifestId,
  provider_manifest_hash AS providerManifestHash, provider_manifest_item_count AS providerManifestItemCount,
  provider_gaps_json AS providerGapsJson, editorial_post_id AS editorialPostId,
  artifact_hash AS artifactHash, assessment, editorial_evidence_json AS editorialEvidenceJson,
  locale_outputs_json AS localeOutputsJson,
  destination_schema_json AS destinationSchemaJson,
  approval_hash AS approvalHash, approval_actor AS approvalActor,
  delivery_operation_key AS deliveryOperationKey, external_entry_id AS externalEntryId,
  external_revision AS externalRevision, delivery_receipt AS deliveryReceipt,
  created_at AS createdAt, updated_at AS updatedAt, finished_at AS finishedAt`;

export type JobRow = Omit<ContentJob, "locales" | "target" | "schedule"> & {
  localesJson: string;
  targetJson: string | null;
  scheduleKind: ScheduleKind;
  cron: string | null;
  onceAt: string | null;
  timezone: string;
};

function parseJson<T>(value: string | null, fallback: T): T {
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

function frozenRequestedLocales(definition: FrozenDefinition): string[] {
  if (Array.isArray(definition.locales) && definition.locales.length) return definition.locales;
  return Array.isArray(definition.brief?.locales) ? definition.brief.locales : [];
}

function serializedEvidenceSummary(
  generation: Extract<EditorialGeneration, { state: "settled" }>,
  requestedLocales: readonly string[],
): string | null {
  // The write boundary filters against the frozen run definition, not only the HTTP client or
  // Jobs detail view: a typed double or tampered client summary must not persist foreign locales.
  const direct = parseEditorialEvidenceSummary(generation.evidenceSummary, requestedLocales);
  if (direct) return JSON.stringify(direct);
  if (generation.evidence) {
    const fallback = parseEditorialEvidenceSummary({ aggregate: generation.evidence, locales: [] }, requestedLocales);
    if (fallback) return JSON.stringify(fallback);
  }
  return null;
}

export function jobFromRow(row: JobRow): ContentJob {
  return {
    id: row.id,
    customerId: row.customerId,
    contentKind: row.contentKind,
    instruction: row.instruction,
    subject: row.subject,
    locales: parseJson<string[]>(row.localesJson, []),
    destinationRef: row.destinationRef,
    target: parseJson<ContentTarget | null>(row.targetJson, null),
    schedule: { kind: row.scheduleKind, timezone: row.timezone, cron: row.cron, onceAt: row.onceAt },
    nextDueAt: row.nextDueAt,
    delivery: row.delivery,
    state: row.state,
    revision: row.revision,
    missedSlots: row.missedSlots,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export async function readContentJob(database: D1Database, customerId: string | null, jobId: string): Promise<ContentJob | null> {
  const statement = customerId === null
    ? database.prepare(`SELECT ${JOB_COLUMNS} FROM content_jobs j WHERE j.id = ?1`).bind(jobId)
    : database.prepare(`SELECT ${JOB_COLUMNS} FROM content_jobs j WHERE j.id = ?1 AND j.customer_id = ?2`).bind(jobId, customerId);
  const row = await first<JobRow>(statement);
  return row ? jobFromRow(row) : null;
}

export async function readContentJobRun(database: D1Database, executionId: string): Promise<ContentJobRun | null> {
  const row = await first<ContentJobRun>(database.prepare(`SELECT ${RUN_COLUMNS} FROM content_job_runs WHERE id = ?1`).bind(executionId));
  return row ?? null;
}

export async function readContentJobRunForCustomer(
  database: D1Database,
  customerId: string | null,
  jobId: string,
  runId: string,
): Promise<ContentJobRun | null> {
  const run = await readContentJobRun(database, runId);
  if (!run || run.jobId !== jobId) return null;
  const job = await readContentJob(database, customerId, jobId);
  return job ? run : null;
}

/** Every attempt of one job, newest first. A job's history survives a schedule edit. */
export async function readContentJobRuns(
  database: D1Database,
  jobId: string,
  options: { limit: number; offset?: number },
): Promise<ContentJobRun[]> {
  return all<ContentJobRun>(
    database
      .prepare(`SELECT ${RUN_COLUMNS} FROM content_job_runs WHERE job_id = ?1 ORDER BY created_at DESC, id DESC LIMIT ?2 OFFSET ?3`)
      .bind(jobId, options.limit, options.offset ?? 0),
  );
}

/** Generic Jobs history only: assessment markers are excluded before ordering and pagination. */
export async function readOrdinaryContentJobRuns(
  database: D1Database,
  jobId: string,
  options: { limit: number; offset?: number },
): Promise<ContentJobRun[]> {
  return all<ContentJobRun>(
    database
      .prepare(`SELECT ${RUN_COLUMNS} FROM content_job_runs WHERE job_id = ?1 AND ${GENERIC_RUN_MARKERS_SQL} ORDER BY created_at DESC, id DESC LIMIT ?2 OFFSET ?3`)
      .bind(jobId, options.limit, options.offset ?? 0),
  );
}

export async function countContentJobRuns(database: D1Database, jobId: string): Promise<number> {
  const row = await first<{ n: number }>(database.prepare("SELECT COUNT(*) AS n FROM content_job_runs WHERE job_id = ?1").bind(jobId));
  return row?.n ?? 0;
}

/** Generic Jobs page count only: assessment rows are excluded before page totals. */
export async function countOrdinaryContentJobRuns(database: D1Database, jobId: string): Promise<number> {
  const row = await first<{ n: number }>(
    database.prepare(`SELECT COUNT(*) AS n FROM content_job_runs WHERE job_id = ?1 AND ${GENERIC_RUN_MARKERS_SQL}`).bind(jobId),
  );
  return row?.n ?? 0;
}

export type ContentJobListItem = ContentJob & {
  latestOutcome: ContentJobRun["outcome"] | null;
  latestStage: string | null;
  latestReasonCode: string | null;
  latestAt: string | null;
};

export type ContentJobFilter = {
  customerId: string | null;
  contentKind?: ContentKind | null;
  state?: JobState | null;
  /**
   * Only jobs that carry a schedule. `manual` means "when someone runs it", which is not a
   * schedule an owner turns on or off; the Schedules screen lists exactly the other two kinds.
   */
  scheduledOnly?: boolean;
};

function jobWhere(filter: ContentJobFilter): { sql: string; params: D1Value[] } {
  const clauses: string[] = [];
  const params: D1Value[] = [];
  if (filter.customerId !== null) {
    params.push(filter.customerId);
    clauses.push(`j.customer_id = ?${params.length}`);
  }
  if (filter.scheduledOnly) {
    // No bound value: the dialect is a fixed vocabulary, not caller input.
    clauses.push("j.schedule_kind != 'manual'");
  }
  if (filter.contentKind) {
    params.push(filter.contentKind);
    clauses.push(`j.content_kind = ?${params.length}`);
  }
  if (filter.state) {
    params.push(filter.state);
    clauses.push(`j.state = ?${params.length}`);
  }
  return { sql: clauses.length ? `WHERE ${clauses.join(" AND ")}` : "", params };
}

export async function listContentJobs(
  database: D1Database,
  filter: ContentJobFilter & { limit: number; offset?: number },
): Promise<ContentJobListItem[]> {
  const { sql, params } = jobWhere(filter);
  params.push(filter.limit, filter.offset ?? 0);
  const rows = await all<JobRow & { latestOutcome: ContentJobRun["outcome"] | null; latestStage: string | null; latestReasonCode: string | null; latestAt: string | null }>(
    database
      .prepare(
        `SELECT ${JOB_COLUMNS},
                r.outcome AS latestOutcome, r.stage AS latestStage,
                r.reason_code AS latestReasonCode, r.created_at AS latestAt
           FROM content_jobs j
           LEFT JOIN content_job_runs r ON r.id = (
             SELECT r2.id FROM content_job_runs r2
              WHERE r2.job_id = j.id AND ${genericRunMarkersSql("r2")}
              ORDER BY r2.created_at DESC, r2.id DESC LIMIT 1
           )
           ${sql}
          ORDER BY COALESCE(j.next_due_at, j.created_at) DESC
          LIMIT ?${params.length - 1} OFFSET ?${params.length}`,
      )
      .bind(...params),
  );
  return rows.map((row) => ({
    ...jobFromRow(row),
    latestOutcome: row.latestOutcome,
    latestStage: row.latestStage,
    latestReasonCode: row.latestReasonCode,
    latestAt: row.latestAt,
  }));
}

export async function countContentJobs(
  database: D1Database,
  filter: ContentJobFilter,
): Promise<{ total: number; byKind: Record<string, number>; byState: Record<string, number> }> {
  const { sql, params } = jobWhere(filter);
  const rows = await all<{ contentKind: string; state: string; n: number }>(
    database
      .prepare(`SELECT j.content_kind AS contentKind, j.state AS state, COUNT(*) AS n FROM content_jobs j ${sql} GROUP BY j.content_kind, j.state`)
      .bind(...params),
  );
  const byKind: Record<string, number> = {};
  const byState: Record<string, number> = {};
  let total = 0;
  for (const row of rows) {
    byKind[row.contentKind] = (byKind[row.contentKind] ?? 0) + row.n;
    byState[row.state] = (byState[row.state] ?? 0) + row.n;
    total += row.n;
  }
  return { total, byKind, byState };
}

// --- Creating and validating -----------------------------------------------------------------

export type CreateContentJobInput = {
  customerId: string;
  contentKind: ContentKind;
  instruction: string;
  subject?: string | null;
  locales?: string[];
  destinationRef: string;
  target?: Partial<ContentTarget> | null;
  schedule?: Partial<ContentSchedule> | null;
  delivery?: DeliveryAuthority;
  createdBy: string;
};

const MAX_INSTRUCTION = 4_000;
const MAX_LOCALES = 8;

/**
 * The normalised input, never a shortened one. An owner's instruction or an externally issued
 * destination id that is longer than the practical limit is refused with a coded error: clipping
 * it would store a job that quietly describes something the owner did not ask for.
 */
function bounded(cleaned: string, max: number, code: string, field: string): string {
  if (cleaned.length > max) throw new ContentJobError(code, `${field} is longer than ${max} characters`);
  return cleaned;
}

function text(value: unknown, max: number, field: string): string {
  const cleaned = String(value ?? "").replace(/\s+/g, " ").trim();
  if (!cleaned) throw new ContentJobError(`invalid_${field}`, `${field} is required`);
  return bounded(cleaned, max, `invalid_${field}`, field);
}

function optionalText(value: unknown, max: number, field: string, code = `invalid_${field}`): string | null {
  if (value === null || value === undefined) return null;
  const cleaned = String(value).replace(/\s+/g, " ").trim();
  return cleaned ? bounded(cleaned, max, code, field) : null;
}

export function validateLocales(values: unknown): string[] {
  const input = Array.isArray(values) ? values.map(String) : values === undefined ? [] : [String(values)];
  if (!input.length) return ["en"];
  if (input.length > MAX_LOCALES) throw new ContentJobError("too_many_locales", `at most ${MAX_LOCALES} locales`);
  const canonical: string[] = [];
  for (const value of input) {
    let resolved: string;
    try {
      resolved = Intl.getCanonicalLocales(value.trim())[0] ?? "";
    } catch {
      throw new ContentJobError("invalid_locale", `${value} is not a language tag`);
    }
    if (!resolved) throw new ContentJobError("invalid_locale", `${value} is not a language tag`);
    if (!canonical.includes(resolved)) canonical.push(resolved);
  }
  return canonical;
}

export function normalizeTarget(value: Partial<ContentTarget> | null | undefined): ContentTarget | null {
  if (!value) return null;
  const collection = optionalText(value.collection, 120, "collection", "invalid_target");
  const entryId = optionalText(value.entryId, 200, "entry id", "invalid_target");
  const baseRevision = optionalText(value.baseRevision, 200, "base revision", "invalid_target");
  const draftsCollection = optionalText(value.draftsCollection, 120, "drafts collection", "invalid_target");
  const visibilitySlot = optionalText(value.visibilitySlot, 120, "visibility slot", "invalid_target");
  if (!collection && !entryId && !baseRevision && !draftsCollection && !visibilitySlot) return null;
  if (entryId && !collection) throw new ContentJobError("invalid_target", "an existing entry needs its collection");
  return { collection, entryId, baseRevision, draftsCollection, visibilitySlot };
}

export function normalizeSchedule(input: Partial<ContentSchedule> | null | undefined, nowMs: number): { schedule: ContentSchedule; nextDueAt: string | null } {
  const kind = (input?.kind ?? "manual") as ScheduleKind;
  if (!SCHEDULE_KINDS.includes(kind)) throw new ContentJobError("invalid_schedule", `unknown schedule kind ${String(kind)}`);
  const timezone = String(input?.timezone ?? "UTC").trim();
  if (!isTimezone(timezone)) throw new ContentJobError("invalid_timezone", `${timezone} is not a timezone name`);
  const cron = optionalText(input?.cron, 120, "cron expression", "invalid_schedule");
  const onceAt = optionalText(input?.onceAt, 40, "date and time", "invalid_schedule");
  if (kind === "manual") {
    if (cron || onceAt) throw new ContentJobError("invalid_schedule", "a manual job has no due time");
    return { schedule: { kind, timezone, cron: null, onceAt: null }, nextDueAt: null };
  }
  if (kind === "once") {
    if (cron) throw new ContentJobError("invalid_schedule", "a once job has no recurring expression");
    const at = Date.parse(onceAt ?? "");
    if (!onceAt || Number.isNaN(at)) throw new ContentJobError("invalid_schedule", "a once job needs a date and time");
    if (at < nowMs - 60_000) throw new ContentJobError("schedule_in_past", "that time has already passed");
    return { schedule: { kind, timezone, cron: null, onceAt: isoInstant(at) }, nextDueAt: isoInstant(at) };
  }
  if (!cron) throw new ContentJobError("invalid_schedule", "a recurring job needs a five-field expression");
  if (onceAt) throw new ContentJobError("invalid_schedule", "a recurring job has no single date");
  try {
    parseCron(cron);
  } catch (error) {
    if (error instanceof ScheduleError) throw new ContentJobError("invalid_schedule", error.message);
    throw error;
  }
  const schedule: ContentSchedule = { kind, timezone, cron, onceAt: null };
  const next = nextOccurrence(schedule, isoInstant(nowMs));
  if (!next) throw new ContentJobError("schedule_no_future_occurrence", "the expression has no future occurrence");
  return { schedule, nextDueAt: next };
}

export async function generationKeyFor(jobId: string, revision: number, occurrenceKey: string): Promise<string> {
  const text = `content-job|${jobId}|${revision}|${occurrenceKey}`;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function createContentJob(
  database: D1Database,
  input: CreateContentJobInput,
  nowMs: number = Date.now(),
): Promise<ContentJob> {
  const customer = await first<{ id: string }>(database.prepare("SELECT id FROM customers WHERE id = ?1").bind(input.customerId));
  if (!customer) throw new ContentJobError("unknown_customer", "that account does not exist");
  if (!CONTENT_KINDS.includes(input.contentKind)) throw new ContentJobError("invalid_content_kind", "that content kind is not supported");
  const instruction = text(input.instruction, MAX_INSTRUCTION, "instruction");
  const subject = optionalText(input.subject, 300, "subject");
  const locales = validateLocales(input.locales);
  const destinationRef = optionalText(input.destinationRef, 200, "destination") ?? "";
  const target = normalizeTarget(input.target);
  if (input.contentKind === "collection_entry" && !target?.collection) {
    throw new ContentJobError("invalid_target", "a collection entry needs its collection");
  }
  const delivery = input.delivery ?? "draft";
  if (delivery !== "draft" && delivery !== "publish") throw new ContentJobError("invalid_authority", "delivery must be draft or publish");
  // A job with no destination produces an artifact and stops there: there is nowhere to write,
  // so it cannot also be authorised to publish. The boundary is the job shape, not the tenant.
  if (!destinationRef && delivery === "publish") {
    throw new ContentJobError("invalid_destination", "a job with no destination cannot publish; the artifact is the result");
  }
  const { schedule, nextDueAt } = normalizeSchedule(input.schedule, nowMs);
  if (destinationRef && !(await destinationAuthorised(database, input.customerId, destinationRef))) {
    throw new ContentJobError("destination_not_mapped", "that destination is not mapped to this account");
  }
  const id = crypto.randomUUID();
  const now = isoInstant(nowMs);
  await database
    .prepare(
      `INSERT INTO content_jobs (id, customer_id, content_kind, instruction, subject, locales_json,
         destination_ref, target_json, schedule_kind, cron, once_at, timezone, next_due_at, delivery,
         state, revision, created_by, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, 'active', 1, ?15, ?16, ?16)`,
    )
    .bind(
      id,
      input.customerId,
      input.contentKind,
      instruction,
      subject,
      JSON.stringify(locales),
      destinationRef,
      target ? JSON.stringify(target) : null,
      schedule.kind,
      schedule.cron,
      schedule.onceAt,
      schedule.timezone,
      nextDueAt,
      delivery,
      input.createdBy,
      now,
    )
    .run();
  return (await readContentJob(database, input.customerId, id))!;
}

// --- Claiming an occurrence ------------------------------------------------------------------

const LEASE_MS = 10 * 60_000;
const DUE_BATCH = 20;
const RECOVERY_BATCH = 10;
const MAX_ATTEMPTS = 5;
/**
 * How many spaced polls one execution makes while Editorial writes. Each poll is re-queued with
 * GENERATION_POLL_DELAY_SECONDS between it, so the observation window is real waiting.
 *
 * The window is structural rather than a stored brief deadline: Editorial may make several slow
 * model calls per locale (draft, up to two corrections, translation and judge), each allowed up
 * to 30 minutes. Per locale that is 4 × 1800 seconds, plus a fixed ten-minute margin, capped at
 * six hours (1080 polls at 20 seconds). This is shell policy, identical for every tenant; a
 * stored `deadline_seconds` neither shortens nor extends it.
 */
export const GENERATION_POLL_DELAY_SECONDS = 20;
const GENERATION_WRITER_SECONDS_PER_CALL = 30 * 60;
const GENERATION_CALLS_PER_LOCALE = 4;
const GENERATION_WINDOW_MARGIN_SECONDS = 10 * 60;
const MAX_GENERATION_WINDOW_SECONDS = 6 * 60 * 60;

export function generationPollBudget(definition: FrozenDefinition): number {
  const localeCount = definition.locales?.length || definition.brief?.locales?.length || 1;
  const windowSeconds = Math.min(
    localeCount * GENERATION_CALLS_PER_LOCALE * GENERATION_WRITER_SECONDS_PER_CALL + GENERATION_WINDOW_MARGIN_SECONDS,
    MAX_GENERATION_WINDOW_SECONDS,
  );
  return Math.max(1, Math.ceil(windowSeconds / GENERATION_POLL_DELAY_SECONDS));
}

const RUN_INSERT = `INSERT OR IGNORE INTO content_job_runs
  (id, job_id, definition_revision, definition_json, occurrence_key, trigger, stage, outcome,
   reason_code, lease_owner, lease_expires_at, attempt, generation_key, created_at, updated_at)
  VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'claimed', ?7, ?8, ?9, ?10, 1, ?11, ?12, ?12)`;

export function frozenDefinition(job: ContentJob): FrozenDefinition {
  return {
    jobId: job.id,
    customerId: job.customerId,
    definitionRevision: job.revision,
    contentKind: job.contentKind,
    instruction: job.instruction,
    subject: job.subject,
    locales: job.locales,
    destinationRef: job.destinationRef,
    target: job.target,
    delivery: job.delivery,
    schedule: job.schedule,
  };
}

async function insertExecution(
  database: D1Database,
  job: ContentJob,
  occurrenceKey: string,
  trigger: "manual" | "schedule",
  leaseOwner: string | null,
  nowMs: number,
  outcome: "running" | "missed" | "held" = "running",
  reasonCode: string | null = null,
): Promise<{ run: ContentJobRun; created: boolean }> {
  const id = crypto.randomUUID();
  const now = isoInstant(nowMs);
  const generationKey = await generationKeyFor(job.id, job.revision, occurrenceKey);
  const result = await database
    .prepare(RUN_INSERT)
    .bind(
      id,
      job.id,
      job.revision,
      JSON.stringify(frozenDefinition(job)),
      occurrenceKey,
      trigger,
      outcome,
      reasonCode,
      leaseOwner,
      leaseOwner ? isoInstant(nowMs + LEASE_MS) : null,
      generationKey,
      now,
    )
    .run();
  const row = await first<ContentJobRun>(
    database
      .prepare(`SELECT ${RUN_COLUMNS} FROM content_job_runs WHERE job_id = ?1 AND definition_revision = ?2 AND occurrence_key = ?3`)
      .bind(job.id, job.revision, occurrenceKey),
  );
  if (!row) throw new ContentJobError("claim_failed", "the occurrence could not be read back");
  if (outcome !== "running") {
    await database.prepare("UPDATE content_job_runs SET finished_at = ?2 WHERE id = ?1 AND outcome = ?3 AND finished_at IS NULL").bind(row.id, now, outcome).run();
    row.finishedAt = now;
  }
  return { run: row, created: (result.meta.changes ?? 0) > 0 };
}

/**
 * Claim "Run now". With a request id the same submission is one occurrence. Without one, a
 * second click while an execution is still running returns that execution; it never starts a
 * parallel generation. After it finishes, a click is a new explicit occurrence.
 */
export async function claimManualOccurrence(
  database: D1Database,
  customerId: string,
  jobId: string,
  options: { requestId?: string | null; owner?: string; now?: number } = {},
): Promise<{ job: ContentJob; run: ContentJobRun; created: boolean } | null> {
  const job = await readContentJob(database, customerId, jobId);
  if (!job) return null;
  const nowMs = options.now ?? Date.now();
  const now = isoInstant(nowMs);
  const owner = options.owner ?? `manual:${crypto.randomUUID()}`;
  const requestId = options.requestId?.trim() || null;
  if (!requestId) {
    const active = await first<ContentJobRun>(
      database
        .prepare(`SELECT ${RUN_COLUMNS} FROM content_job_runs WHERE job_id = ?1 AND outcome = 'running' AND lease_expires_at > ?2 AND ${GENERIC_RUN_MARKERS_SQL} ORDER BY created_at DESC LIMIT 1`)
        .bind(job.id, now),
    );
    if (active) return { job, run: active, created: false };
  }
  const occurrenceKey = `manual:${requestId ?? now}`;
  const inserted = await insertExecution(database, job, occurrenceKey, "manual", owner, nowMs);
  return { job, run: inserted.run, created: inserted.created };
}

export type DueClaim = { job: ContentJob; run: ContentJobRun; leaseOwner: string };

/**
 * A held execution that a person must resolve before the same work is worth paying for again.
 * A weekly job that keeps failing on the same missing fact would otherwise buy the same blocker
 * every week.
 */
const BLOCKING_HOLDS = new Set([
  "owner_facts_missing",
  "owner_facts_unconfirmed",
  "evidence_gap",
  "evidence_empty",
  "destination_setup_required",
  "destination_not_mapped",
  "editorial_tenant_unmapped",
  "editorial_auth",
  "editorial_invalid_brief",
  "generation_key_conflict",
  "submission_changed",
  "destination_schema_unsupported",
  "destination_draft_unsupported",
  "destination_publish_unsupported",
  "destination_revision_conflict",
  "artifact_unassessed",
  "artifact_held",
  "artifact_changed",
  "artifact_not_verifiable",
  "artifact_pending",
  "evidence_unavailable",
  "locale_not_delivered",
  "destination_locale_unmapped",
  "approval_required",
  "approval_stale",
  "blocked_by_open_hold",
]);

export async function openHold(database: D1Database, jobId: string): Promise<string | null> {
  const latest = await first<{ outcome: string; reason_code: string | null }>(
    database
      .prepare(`SELECT outcome, reason_code FROM content_job_runs WHERE job_id = ?1 AND outcome != 'missed' AND ${GENERIC_RUN_MARKERS_SQL} ORDER BY created_at DESC, id DESC LIMIT 1`)
      .bind(jobId),
  );
  return latest?.outcome === "held" && latest.reason_code && BLOCKING_HOLDS.has(latest.reason_code) ? latest.reason_code : null;
}

/**
 * One bounded due scan. Each due slot is claimed once; a slot older than the lateness window is
 * recorded as missed and the next future occurrence is scheduled, never replayed as a burst.
 * A job with an open blocker records a held occurrence instead of paying for the same blocker
 * again; an explicit Run now is the way to re-check it.
 */
export async function claimDueOccurrences(
  database: D1Database,
  nowMs: number,
  limit: number = DUE_BATCH,
): Promise<{ claims: DueClaim[]; missed: number; blocked: number }> {
  const now = isoInstant(nowMs);
  const due = await all<JobRow>(
    database
      .prepare(
        `SELECT ${JOB_COLUMNS} FROM content_jobs j
          WHERE j.state = 'active' AND j.next_due_at IS NOT NULL AND j.next_due_at <= ?1
          ORDER BY j.next_due_at LIMIT ?2`,
      )
      .bind(now, limit),
  );
  const claims: DueClaim[] = [];
  let missed = 0;
  let blocked = 0;
  for (const row of due) {
    const job = jobFromRow(row);
    const dueAt = job.nextDueAt!;
    const dueMs = Date.parse(dueAt);
    if (!Number.isFinite(dueMs)) continue;
    const late = nowMs - dueMs > DUE_LATENESS_MS;
    if (late) {
      const record = await insertExecution(database, job, `slot:${dueAt}`, "schedule", null, nowMs, "missed", "slot_missed");
      if (record.created) missed += 1;
      const next = nextOccurrenceAt(job.schedule, nowMs);
      await database
        .prepare(
          `UPDATE content_jobs SET next_due_at = ?3, missed_slots = missed_slots + ?4, updated_at = ?5
            WHERE id = ?1 AND revision = ?2 AND next_due_at = ?6`,
        )
        .bind(job.id, job.revision, next === null ? null : isoInstant(next), record.created ? 1 : 0, now, dueAt)
        .run();
      continue;
    }
    const blocker = await openHold(database, job.id);
    if (blocker) {
      const record = await insertExecution(database, job, `slot:${dueAt}`, "schedule", null, nowMs, "held", "blocked_by_open_hold");
      if (record.created) {
        blocked += 1;
        await database
          .prepare("UPDATE content_job_runs SET reason_detail = ?2 WHERE id = ?1 AND reason_detail IS NULL")
          .bind(record.run.id, `Open hold: ${blocker}`)
          .run();
      }
      const next = nextOccurrenceAt(job.schedule, nowMs);
      await database
        .prepare(
          `UPDATE content_jobs SET next_due_at = ?3, updated_at = ?4
            WHERE id = ?1 AND revision = ?2 AND next_due_at = ?5`,
        )
        .bind(job.id, job.revision, next === null ? null : isoInstant(next), now, dueAt)
        .run();
      continue;
    }
    const owner = `slot:${crypto.randomUUID()}`;
    const record = await insertExecution(database, job, `slot:${dueAt}`, "schedule", owner, nowMs);
    if (record.created) claims.push({ job, run: record.run, leaseOwner: owner });
    const next = nextOccurrenceAt(job.schedule, dueMs);
    await database
      .prepare(
        `UPDATE content_jobs SET next_due_at = ?3, updated_at = ?4
          WHERE id = ?1 AND revision = ?2 AND next_due_at = ?5`,
      )
      .bind(job.id, job.revision, next === null ? null : isoInstant(next), now, dueAt)
      .run();
  }
  return { claims, missed, blocked };
}

/**
 * Executions whose lease expired: a worker died, or its message was lost. They are handed a new
 * lease and re-enqueued, bounded, so a crash is recovered without a busy loop. Attempts are
 * counted; an execution that keeps failing becomes a visible failure, not an infinite retry.
 */
export async function recoverExpiredExecutions(database: D1Database, nowMs: number, limit: number = RECOVERY_BATCH, scheduledDraftsOnly = false): Promise<{ job: ContentJob; run: ContentJobRun; leaseOwner: string }[]> {
  const now = isoInstant(nowMs);
  const rows = await all<ContentJobRun>(
    database
      .prepare(
        `SELECT ${RUN_COLUMNS} FROM content_job_runs
          WHERE outcome = 'running' AND (lease_expires_at IS NULL OR lease_expires_at <= ?1)
          AND ${GENERIC_RUN_MARKERS_SQL}
          ${scheduledDraftsOnly ? `AND trigger = 'schedule'
            AND json_extract(definition_json, '$.contentKind') = 'article'
            AND json_extract(definition_json, '$.delivery') = 'draft'
            AND json_extract(definition_json, '$.destinationRef') = ''` : ""}
          ORDER BY updated_at LIMIT ?2`,
      )
      .bind(now, limit),
  );
  const recovered: { job: ContentJob; run: ContentJobRun; leaseOwner: string }[] = [];
  for (const run of rows) {
    if (isAssessmentRun(run)) continue;
    // Waiting on Editorial is not a crash loop: the post already exists, so picking an execution
    // up again only reads it and can neither spend nor write a second draft. Those executions are
    // recovered however many polls they have made; the generation window is what ends the wait.
    const observingEditorial = run.stage === "generation_submitted" && Boolean(run.editorialPostId);
    if (run.attempt >= MAX_ATTEMPTS && !observingEditorial) {
      await database
        .prepare(
          `UPDATE content_job_runs SET outcome = 'failed', reason_code = 'attempts_exhausted',
             reason_detail = 'The job kept stopping before it finished.', finished_at = ?2, lease_owner = NULL,
             lease_expires_at = NULL, updated_at = ?2 WHERE id = ?1 AND outcome = 'running' AND lease_owner IS ?3
             AND ${GENERIC_RUN_MARKERS_SQL}`,
        )
        .bind(run.id, now, run.leaseOwner)
        .run();
      continue;
    }
    const job = await readContentJob(database, null, run.jobId);
    if (!job || job.state === "archived") continue;
    const owner = `recover:${crypto.randomUUID()}`;
    const result = await database
      .prepare(
        `UPDATE content_job_runs SET lease_owner = ?2, lease_expires_at = ?3, attempt = attempt + 1, updated_at = ?4
          WHERE id = ?1 AND outcome = 'running' AND lease_owner IS ?5 AND (lease_expires_at IS NULL OR lease_expires_at <= ?4)
          AND ${GENERIC_RUN_MARKERS_SQL}`,
      )
      .bind(run.id, owner, isoInstant(nowMs + LEASE_MS), now, run.leaseOwner)
      .run();
    if (!result.meta.changes) continue;
    const updated = await readContentJobRun(database, run.id);
    if (updated) recovered.push({ job, run: updated, leaseOwner: owner });
  }
  return recovered;
}

// --- Editing a job ---------------------------------------------------------------------------

export async function setContentJobState(
  database: D1Database,
  customerId: string,
  jobId: string,
  state: "active" | "paused",
  nowMs: number = Date.now(),
): Promise<ContentJob | null> {
  const job = await readContentJob(database, customerId, jobId);
  if (!job) return null;
  const now = isoInstant(nowMs);
  let nextDueAt = job.nextDueAt;
  if (state === "active") {
    // Resume schedules the next future occurrence; a slot missed while paused is not replayed.
    const next = nextOccurrenceAt(job.schedule, nowMs);
    nextDueAt = next === null ? null : isoInstant(next);
  }
  await database
    .prepare("UPDATE content_jobs SET state = ?3, next_due_at = ?4, revision = revision + 1, updated_at = ?5 WHERE id = ?1 AND customer_id = ?2")
    .bind(job.id, customerId, state, nextDueAt, now)
    .run();
  return readContentJob(database, customerId, jobId);
}

export type SchedulePatch = {
  schedule: Partial<ContentSchedule>;
};

/** A schedule edit is revisioned; a message for the old revision cannot generate content. */
export async function rescheduleContentJob(
  database: D1Database,
  customerId: string,
  jobId: string,
  patch: SchedulePatch,
  nowMs: number = Date.now(),
): Promise<ContentJob | null> {
  const job = await readContentJob(database, customerId, jobId);
  if (!job) return null;
  const merged: Partial<ContentSchedule> = { ...job.schedule, ...patch.schedule };
  const { schedule, nextDueAt } = normalizeSchedule(merged, nowMs);
  const now = isoInstant(nowMs);
  await database
    .prepare(
      `UPDATE content_jobs SET schedule_kind = ?3, cron = ?4, once_at = ?5, timezone = ?6,
         next_due_at = ?7, state = 'active', revision = revision + 1, updated_at = ?8
       WHERE id = ?1 AND customer_id = ?2`,
    )
    .bind(job.id, customerId, schedule.kind, schedule.cron, schedule.onceAt, schedule.timezone, nextDueAt, now)
    .run();
  return readContentJob(database, customerId, jobId);
}

type StoredEditorialOutput = {
  locale: string;
  title: string;
  body: string;
  hash: string;
  fields?: { slot: string; value: string }[];
  slug?: string;
  excerpt?: string;
  seo?: { title?: string; description?: string };
  image?: { url: string; alt?: string; credit?: string };
};

type ArtifactVerification =
  | { ok: true }
  | { ok: false; code: string; detail: string };

const RECHECK_DETAIL = {
  changed: "The draft changed in Editorial after it was saved, so it was not approved or delivered. Run the job again to create a fresh draft.",
  unverified: "Editorial no longer reports this draft as verified, so it was not approved or delivered. Run the job again to create a fresh draft.",
  unpinned: "This draft has no pinned Editorial identity, so it cannot be approved or delivered. Start a new draft.",
  tenantUnpinned: "This pending Editorial post has no pinned tenant, so it cannot be observed safely. Start a new draft.",
  pending: "Editorial is still checking this draft, so it was not approved or delivered. Try again when it settles.",
  held: "Editorial held or refused this draft, so it was not approved or delivered.",
  evidenceUnavailable: "Editorial refused this content because its retained source evidence is missing or unreadable. The readable draft is kept, but it cannot be verified, approved or delivered.",
  malformed: "Editorial's answer could not be checked against the saved draft, so it was not approved or delivered.",
  unavailable: "Editorial could not be checked right now, so this draft was not approved or delivered. Try again later.",
};

const RECHECK_FAILURE_COPY: Record<string, string> = {
  editorial_not_configured: "Editorial is not connected to the platform yet, so this draft could not be checked or delivered.",
  editorial_auth: "Editorial did not accept the platform's credential, so this draft could not be checked or delivered.",
  editorial_not_found: "Editorial has no record of this draft any more, so it was not approved or delivered.",
  editorial_unavailable: RECHECK_DETAIL.unavailable,
  editorial_timeout: "Editorial did not answer in time, so this draft was not approved or delivered. Try again later.",
  editorial_bad_response: RECHECK_DETAIL.malformed,
  editorial_failed: "Editorial could not check this draft, so it was not approved or delivered.",
  editorial_tenant_unpinned: RECHECK_DETAIL.tenantUnpinned,
};

function verificationFailure(code: string, detail: string): ArtifactVerification {
  return { ok: false, code, detail };
}

function frozenDefinitionOf(run: ContentJobRun): FrozenDefinition | null {
  const parsed = parseJson<unknown>(run.definitionJson, null);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  return parsed as FrozenDefinition;
}

function normalizedEditorialOutputs(value: unknown): StoredEditorialOutput[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const allowed = new Set(["locale", "title", "body", "hash", "fields", "slug", "excerpt", "seo", "image"]);
  const outputs: StoredEditorialOutput[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;
    const record = entry as Record<string, unknown>;
    for (const key of Object.keys(record)) if (!allowed.has(key)) return null;
    if (
      typeof record.locale !== "string"
      || !record.locale
      || typeof record.title !== "string"
      || typeof record.body !== "string"
      || typeof record.hash !== "string"
      || !record.hash
    ) {
      return null;
    }
    let fields: { slot: string; value: string }[] | undefined;
    if (record.fields !== undefined) {
      if (!Array.isArray(record.fields)) return null;
      fields = [];
      for (const entryField of record.fields) {
        if (!entryField || typeof entryField !== "object" || Array.isArray(entryField)) return null;
        const field = entryField as Record<string, unknown>;
        if (Object.keys(field).some((key) => key !== "slot" && key !== "value")) return null;
        if (typeof field.slot !== "string" || !field.slot.trim() || typeof field.value !== "string") return null;
        fields.push({ slot: field.slot, value: field.value });
      }
    }
    let slug: string | undefined;
    if (record.slug !== undefined) {
      if (typeof record.slug !== "string") return null;
      slug = record.slug;
    }
    let excerpt: string | undefined;
    if (record.excerpt !== undefined) {
      if (typeof record.excerpt !== "string") return null;
      excerpt = record.excerpt;
    }
    let seo: { title?: string; description?: string } | undefined;
    if (record.seo !== undefined) {
      if (!record.seo || typeof record.seo !== "object" || Array.isArray(record.seo)) return null;
      const raw = record.seo as Record<string, unknown>;
      if (Object.keys(raw).some((key) => key !== "title" && key !== "description")) return null;
      if (raw.title !== undefined && typeof raw.title !== "string") return null;
      if (raw.description !== undefined && typeof raw.description !== "string") return null;
      if (raw.title === undefined && raw.description === undefined) return null;
      seo = {
        ...(raw.title !== undefined ? { title: raw.title } : {}),
        ...(raw.description !== undefined ? { description: raw.description } : {}),
      };
    }
    let image: { url: string; alt?: string; credit?: string } | undefined;
    if (record.image !== undefined) {
      if (!record.image || typeof record.image !== "object" || Array.isArray(record.image)) return null;
      const raw = record.image as Record<string, unknown>;
      if (Object.keys(raw).some((key) => key !== "url" && key !== "alt" && key !== "credit")) return null;
      if (typeof raw.url !== "string" || !raw.url) return null;
      if (raw.alt !== undefined && typeof raw.alt !== "string") return null;
      if (raw.credit !== undefined && typeof raw.credit !== "string") return null;
      image = {
        url: raw.url,
        ...(raw.alt !== undefined ? { alt: raw.alt } : {}),
        ...(raw.credit !== undefined ? { credit: raw.credit } : {}),
      };
    }
    outputs.push({
      locale: record.locale,
      title: record.title,
      body: record.body,
      hash: record.hash,
      ...(fields !== undefined ? { fields } : {}),
      ...(slug !== undefined ? { slug } : {}),
      ...(excerpt !== undefined ? { excerpt } : {}),
      ...(seo !== undefined ? { seo } : {}),
      ...(image !== undefined ? { image } : {}),
    });
  }
  return outputs;
}

async function verifyCurrentArtifact(
  run: ContentJobRun,
  definition: FrozenDefinition | null,
  editorial: EditorialClient,
): Promise<ArtifactVerification> {
  const postId = typeof run.editorialPostId === "string" ? run.editorialPostId.trim() : "";
  if (!postId || postId !== run.editorialPostId) {
    return verificationFailure("artifact_not_verifiable", RECHECK_DETAIL.unpinned);
  }
  const tenant = typeof run.submissionTenant === "string" ? run.submissionTenant.trim() : "";
  if (!tenant || tenant !== run.submissionTenant) {
    return verificationFailure("editorial_tenant_unpinned", RECHECK_DETAIL.tenantUnpinned);
  }
  const digest = typeof run.submissionDigest === "string" ? run.submissionDigest.trim() : "";
  if (!digest || digest !== run.submissionDigest) {
    return verificationFailure("artifact_not_verifiable", RECHECK_DETAIL.unpinned);
  }
  if (
    !definition
    || typeof definition.contentKind !== "string"
    || !CONTENT_KINDS.includes(definition.contentKind)
    || !Array.isArray(definition.locales)
    || definition.locales.length === 0
    || definition.locales.some((locale) => typeof locale !== "string" || !locale.trim() || locale !== locale.trim())
    || new Set(definition.locales.map((locale) => locale.toLowerCase())).size !== definition.locales.length
    || definition.jobId !== run.jobId
    || definition.definitionRevision !== run.definitionRevision
  ) {
    return verificationFailure("artifact_not_verifiable", RECHECK_DETAIL.unpinned);
  }
  if (typeof run.generationKey !== "string" || !run.generationKey.trim()) {
    return verificationFailure("artifact_not_verifiable", RECHECK_DETAIL.unpinned);
  }
  if (typeof run.artifactHash !== "string" || !run.artifactHash) {
    return verificationFailure("artifact_not_verifiable", RECHECK_DETAIL.malformed);
  }
  const storedData = parseJson<unknown>(run.localeOutputsJson, null);
  const storedOutputs = normalizedEditorialOutputs(storedData);
  if (!storedOutputs) return verificationFailure("artifact_not_verifiable", RECHECK_DETAIL.malformed);

  let observed: EditorialGeneration;
  try {
    observed = await editorial.observe({
      generationKey: run.generationKey,
      postId,
      contentKind: definition.contentKind,
      locales: definition.locales,
      tenant,
    });
  } catch {
    return verificationFailure("editorial_unavailable", RECHECK_DETAIL.unavailable);
  }
  if (!observed || typeof observed !== "object" || Array.isArray(observed)) {
    return verificationFailure("artifact_not_verifiable", RECHECK_DETAIL.malformed);
  }
  const rawObserved = observed as unknown as Record<string, unknown>;
  if (Object.prototype.hasOwnProperty.call(rawObserved, "refusal")) {
    const refusal = rawObserved.refusal;
    const reason =
      refusal && typeof refusal === "object" && !Array.isArray(refusal)
        ? (refusal as { reason?: unknown }).reason
        : undefined;
    if (reason === "evidence_unavailable") {
      return verificationFailure("evidence_unavailable", RECHECK_DETAIL.evidenceUnavailable);
    }
    return verificationFailure("artifact_held", RECHECK_DETAIL.held);
  }
  const state = rawObserved.state;
  if (state === "running") {
    const code =
      typeof observed.code === "string" && Object.prototype.hasOwnProperty.call(RECHECK_FAILURE_COPY, observed.code)
        ? observed.code
        : "artifact_pending";
    return verificationFailure(code, RECHECK_FAILURE_COPY[code] ?? RECHECK_DETAIL.pending);
  }
  if (state === "held") {
    if (observed.code === "evidence_unavailable") {
      return verificationFailure("evidence_unavailable", RECHECK_DETAIL.evidenceUnavailable);
    }
    return verificationFailure("artifact_held", RECHECK_DETAIL.held);
  }
  if (state === "failed") {
    const code =
      typeof observed.code === "string" && Object.prototype.hasOwnProperty.call(RECHECK_FAILURE_COPY, observed.code)
        ? observed.code
        : "editorial_failed";
    return verificationFailure(code, RECHECK_FAILURE_COPY[code] ?? RECHECK_DETAIL.unavailable);
  }
  if (state !== "settled") {
    return verificationFailure("artifact_not_verifiable", RECHECK_DETAIL.malformed);
  }
  const settled = observed as Extract<EditorialGeneration, { state: "settled" }>;
  if (typeof settled.postId !== "string" || !settled.postId) {
    return verificationFailure("artifact_not_verifiable", RECHECK_DETAIL.malformed);
  }
  if (settled.postId !== postId) {
    return verificationFailure("artifact_changed", RECHECK_DETAIL.changed);
  }
  if (settled.assessment === "held") {
    if (settled.code === "evidence_unavailable") {
      return verificationFailure("evidence_unavailable", RECHECK_DETAIL.evidenceUnavailable);
    }
    return verificationFailure("artifact_held", RECHECK_DETAIL.held);
  }
  if (settled.assessment === "unassessed") {
    return verificationFailure("artifact_changed", RECHECK_DETAIL.unverified);
  }
  if (settled.assessment !== "verified") {
    return verificationFailure("artifact_not_verifiable", RECHECK_DETAIL.malformed);
  }
  if (settled.evidenceSummary?.assessmentReason !== undefined) {
    return settled.evidenceSummary.assessmentReason === "evidence_unavailable"
      ? verificationFailure("evidence_unavailable", RECHECK_DETAIL.evidenceUnavailable)
      : verificationFailure("artifact_changed", RECHECK_DETAIL.unverified);
  }
  if (typeof settled.artifactHash !== "string" || !settled.artifactHash) {
    return verificationFailure("artifact_not_verifiable", RECHECK_DETAIL.malformed);
  }
  if (settled.artifactHash !== run.artifactHash) {
    return verificationFailure("artifact_changed", RECHECK_DETAIL.changed);
  }
  const observedOutputs = normalizedEditorialOutputs(settled.outputs);
  if (!observedOutputs) {
    return verificationFailure("artifact_not_verifiable", RECHECK_DETAIL.malformed);
  }
  if (JSON.stringify(observedOutputs) !== JSON.stringify(storedOutputs)) {
    return verificationFailure("artifact_changed", RECHECK_DETAIL.changed);
  }
  return { ok: true };
}

type ApprovalDependency =
  | EditorialClient
  | Pick<ContentJobDeps, "editorial">
  | { editorial?: EditorialClient; nowMs?: number }
  | null
  | undefined;

function resolveApprovalArgs(
  nowMsOrDeps: number | ApprovalDependency = Date.now(),
  maybeDeps?: ApprovalDependency,
): { nowMs: number; editorial: EditorialClient | null } {
  let nowMs = Date.now();
  let dependency: ApprovalDependency;
  if (typeof nowMsOrDeps === "number") {
    nowMs = nowMsOrDeps;
    dependency = maybeDeps;
  } else {
    dependency = nowMsOrDeps;
    if (
      dependency
      && typeof dependency === "object"
      && "nowMs" in dependency
      && typeof (dependency as { nowMs?: unknown }).nowMs === "number"
    ) {
      nowMs = (dependency as { nowMs: number }).nowMs;
    }
  }
  if (!dependency || typeof dependency !== "object") return { nowMs, editorial: null };
  if (typeof (dependency as EditorialClient).observe === "function") {
    return { nowMs, editorial: dependency as EditorialClient };
  }
  if ("editorial" in dependency) return { nowMs, editorial: dependency.editorial ?? null };
  return { nowMs, editorial: null };
}

async function recordApprovalFailure(
  database: D1Database,
  run: ContentJobRun,
  jobId: string,
  nowMs: number,
  failure: Extract<ArtifactVerification, { ok: false }>,
): Promise<void> {
  const now = isoInstant(nowMs);
  await database
    .prepare(
      `UPDATE content_job_runs
          SET outcome = 'held', reason_code = ?1, reason_detail = ?2, finished_at = ?3,
              updated_at = ?3, lease_owner = NULL, lease_expires_at = NULL
        WHERE id = ?4 AND job_id = ?5 AND outcome = 'held'
          AND artifact_hash IS ?6 AND assessment = 'verified'
          AND editorial_post_id IS ?7 AND locale_outputs_json IS ?8
          AND submission_tenant IS ?9 AND submission_digest IS ?10
          AND generation_key IS ?11 AND definition_json IS ?12
          AND approval_hash IS ?13 AND approval_actor IS ?14
          AND ${GENERIC_RUN_MARKERS_SQL}`,
    )
    .bind(
      failure.code,
      failure.detail.slice(0, 500),
      now,
      run.id,
      jobId,
      run.artifactHash,
      run.editorialPostId,
      run.localeOutputsJson,
      run.submissionTenant,
      run.submissionDigest,
      run.generationKey,
      run.definitionJson,
      run.approvalHash,
      run.approvalActor,
    )
    .run();
}

export async function approveContentJobArtifact(
  database: D1Database,
  customerId: string,
  jobId: string,
  runId: string,
  actor: string,
  nowMsOrDeps: number | ApprovalDependency = Date.now(),
  maybeDeps?: ApprovalDependency,
): Promise<{ run: ContentJobRun; leaseOwner: string } | { error: string }> {
  const { nowMs, editorial: providedEditorial } = resolveApprovalArgs(nowMsOrDeps, maybeDeps);
  const job = await readContentJob(database, customerId, jobId);
  if (!job) return { error: "job_not_found" };
  const run = await readContentJobRun(database, runId);
  if (!run || run.jobId !== job.id) return { error: "run_not_found" };
  if (isAssessmentRun(run)) return { error: "run_not_approvable" };
  if (run.outcome !== "held" && run.outcome !== "succeeded") return { error: "run_not_approvable" };
  if (!run.artifactHash) return { error: "no_artifact" };
  if (run.assessment !== "verified") return { error: "artifact_unassessed" };

  const editorial = providedEditorial ?? defaultContentJobDeps(database).editorial;
  const verified = await verifyCurrentArtifact(run, frozenDefinitionOf(run), editorial);
  if (!verified.ok) {
    await recordApprovalFailure(database, run, jobId, nowMs, verified);
    return { error: verified.code };
  }

  const owner = `approval:${crypto.randomUUID()}`;
  const now = isoInstant(nowMs);
  const result = await database
    .prepare(
      `UPDATE content_job_runs SET approval_hash = ?3, approval_actor = ?4, outcome = 'running',
         reason_code = NULL, reason_detail = NULL, finished_at = NULL,
         lease_owner = ?5, lease_expires_at = ?6, updated_at = ?7
       WHERE id = ?1 AND job_id = ?2 AND artifact_hash = ?3 AND assessment = 'verified'
         AND outcome IN ('held','succeeded')
         AND editorial_post_id IS ?8 AND submission_tenant IS ?9 AND submission_digest IS ?10
         AND locale_outputs_json IS ?11 AND generation_key IS ?12 AND definition_json IS ?13
         AND ${GENERIC_RUN_MARKERS_SQL}`,
    )
    .bind(
      run.id,
      jobId,
      run.artifactHash,
      actor,
      owner,
      isoInstant(nowMs + LEASE_MS),
      now,
      run.editorialPostId,
      run.submissionTenant,
      run.submissionDigest,
      run.localeOutputsJson,
      run.generationKey,
      run.definitionJson,
    )
    .run();
  if (!result.meta.changes) {
    const current = await readContentJobRun(database, run.id);
    if (current && current.assessment !== "verified") return { error: "artifact_unassessed" };
    if (
      current
      && (
        current.artifactHash !== run.artifactHash
        || current.localeOutputsJson !== run.localeOutputsJson
        || current.editorialPostId !== run.editorialPostId
        || current.submissionTenant !== run.submissionTenant
        || current.submissionDigest !== run.submissionDigest
        || current.generationKey !== run.generationKey
        || current.definitionJson !== run.definitionJson
      )
    ) {
      return { error: "artifact_changed" };
    }
    return { error: "run_not_approvable" };
  }
  return { run: (await readContentJobRun(database, run.id))!, leaseOwner: owner };
}

/**
 * Reconcile a delivery whose write may or may not have landed. The operation key is unchanged,
 * so a known entry is read back and a repeat write cannot create a second entry.
 */
export async function retryContentJobDelivery(
  database: D1Database,
  customerId: string,
  jobId: string,
  runId: string,
  nowMs: number = Date.now(),
): Promise<{ run: ContentJobRun; leaseOwner: string } | { error: string }> {
  const job = await readContentJob(database, customerId, jobId);
  if (!job) return { error: "job_not_found" };
  const run = await readContentJobRun(database, runId);
  if (!run || run.jobId !== job.id) return { error: "run_not_found" };
  if (isAssessmentRun(run)) return { error: "nothing_to_reconcile" };
  if (run.outcome !== "delivery_unknown") return { error: "nothing_to_reconcile" };
  const owner = `reconcile:${crypto.randomUUID()}`;
  const now = isoInstant(nowMs);
  const result = await database
    .prepare(
      `UPDATE content_job_runs SET outcome = 'running', reason_code = NULL, reason_detail = NULL,
         finished_at = NULL, lease_owner = ?3, lease_expires_at = ?4, updated_at = ?5
       WHERE id = ?1 AND job_id = ?2 AND outcome = 'delivery_unknown'
         AND ${GENERIC_RUN_MARKERS_SQL}`,
    )
    .bind(run.id, jobId, owner, isoInstant(nowMs + LEASE_MS), now)
    .run();
  if (!result.meta.changes) return { error: "nothing_to_reconcile" };
  return { run: (await readContentJobRun(database, run.id))!, leaseOwner: owner };
}

// --- The executor ----------------------------------------------------------------------------

const ALLOWED_UPDATE_COLUMNS = new Set([
  "stage",
  "outcome",
  "reason_code",
  "reason_detail",
  "lease_owner",
  "lease_expires_at",
  "attempt",
  "context_revision",
  "provider_manifest_id",
  "provider_manifest_hash",
  "provider_manifest_item_count",
  "provider_gaps_json",
  "editorial_post_id",
  "artifact_hash",
  "assessment",
  "editorial_evidence_json",
  "locale_outputs_json",
  "destination_schema_json",
  "approval_hash",
  "approval_actor",
  "delivery_operation_key",
  "external_entry_id",
  "external_revision",
  "delivery_receipt",
  "finished_at",
]);

async function updateRun(
  database: D1Database,
  run: ContentJobRun,
  leaseOwner: string,
  fields: Record<string, D1Value>,
  nowMs: number,
  deps: ContentJobDeps,
  advanceStage = true,
): Promise<ContentJobRun> {
  const keys = Object.keys(fields);
  for (const key of keys) if (!ALLOWED_UPDATE_COLUMNS.has(key)) throw new ContentJobError("internal_column", key);
  const sets = keys.map((key) => `${key} = ?`).join(", ");
  const values = keys.map((key) => fields[key]!);
  const result = await database
    .prepare(`UPDATE content_job_runs SET updated_at = ?, ${sets} WHERE id = ? AND lease_owner = ?`)
    .bind(isoInstant(nowMs), ...values, run.id, leaseOwner)
    .run();
  if (!result.meta.changes) throw new LeaseLost();
  const updated = await readContentJobRun(database, run.id);
  if (!updated) throw new ContentJobError("run_missing", "the execution disappeared");
  if (advanceStage && deps.afterStage) await deps.afterStage(updated.stage, updated);
  return updated;
}

class LeaseLost extends Error {}

async function finish(
  database: D1Database,
  run: ContentJobRun,
  leaseOwner: string,
  outcome: ContentJobRun["outcome"],
  reasonCode: string | null,
  reasonDetail: string | null,
  nowMs: number,
  deps: ContentJobDeps,
  fields: Record<string, D1Value> = {},
): Promise<ContentJobRun> {
  const updated = await updateRun(
    database,
    run,
    leaseOwner,
    {
      ...fields,
      outcome,
      reason_code: reasonCode,
      reason_detail: reasonDetail ? reasonDetail.slice(0, 500) : null,
      finished_at: isoInstant(nowMs),
      lease_owner: null,
      lease_expires_at: null,
    },
    nowMs,
    deps,
    false,
  );
  return updated;
}

function targetOf(definition: FrozenDefinition): DestinationTarget {
  return {
    reference: definition.destinationRef,
    collection: definition.target?.collection ?? null,
    entryId: definition.target?.entryId ?? null,
    baseRevision: definition.target?.baseRevision ?? null,
    draftsCollection: definition.target?.draftsCollection ?? null,
    visibilitySlot: definition.target?.visibilitySlot ?? null,
  };
}

/** Editorial's locale tags are the platform's own spelling, but a comparison never depends on it. */
function sameLocale(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

type ArtifactPlan =
  | { state: "ready"; artifact: DestinationArtifact }
  | { state: "held"; code: string; detail: string };

/**
 * The artifact a destination write carries. Every locale the job asked for must be expressed in
 * it: an entry holds one value per slot, so a locale with no output, or one whose own slots were
 * never named, cannot be delivered by guessing. Each case is a hold naming the locale — never a
 * write that leaves one requested language out and still reports success.
 */
function artifactOf(run: ContentJobRun, definition: FrozenDefinition): ArtifactPlan {
  const outputs = parseJson<EditorialOutput[]>(run.localeOutputsJson, []);
  const requested = definition.locales;
  const missing = requested.filter((locale) => !outputs.some((output) => sameLocale(output.locale, locale)));
  if (missing.length) {
    return { state: "held", code: "locale_not_delivered", detail: `The generation has no output for ${missing.join(", ")}.` };
  }
  const requestedOutputs = requested.map((locale) => outputs.find((output) => sameLocale(output.locale, locale))!);
  const fields: { slot: string; value: string }[] = [];
  // A collection entry is delivered by the destination's own slot names, exactly as observed.
  // When a document names slots for one requested locale and not another, the two cannot both be
  // written into one entry, so the run stops rather than delivering only the first.
  if (definition.contentKind === "collection_entry") {
    const named = requestedOutputs.filter((output) => (output.fields ?? []).length > 0);
    const unnamed = requestedOutputs.filter((output) => !(output.fields ?? []).length);
    if (named.length && unnamed.length) {
      return {
        state: "held",
        code: "locale_not_delivered",
        detail: `The entry names destination slots for ${named.map((output) => output.locale).join(", ")} but not for ${unnamed.map((output) => output.locale).join(", ")}.`,
      };
    }
    const claimed = new Map<string, { locale: string; value: string }>();
    for (const output of requestedOutputs) {
      for (const field of output.fields ?? []) {
        const slot = String(field.slot ?? "").trim();
        const value = String(field.value ?? "");
        const prior = claimed.get(slot);
        if (prior && prior.value !== value) {
          return {
            state: "held",
            code: "locale_not_delivered",
            detail: `"${slot}" holds one value in a CMS entry, and ${prior.locale} and ${output.locale} each wrote a different one.`,
          };
        }
        if (!prior) fields.push({ slot, value });
        claimed.set(slot, { locale: output.locale, value });
      }
    }
  }
  const primary = requestedOutputs[0] ?? outputs[0];
  return {
    state: "ready",
    artifact: {
      title: primary?.title ?? definition.subject ?? definition.instruction.slice(0, 120),
      body: primary?.body ?? "",
      locale: primary?.locale ?? requested[0] ?? "en",
      // Exactly the locales the job asked for, in its order: an extra artifact the service
      // returned is not something this delivery promised, and is not one it must map.
      locales: requestedOutputs,
      hash: run.artifactHash ?? "",
      ...(fields.length ? { fields } : {}),
      ...(primary?.slug ? { slug: primary.slug } : {}),
      ...(primary?.excerpt ? { excerpt: primary.excerpt } : {}),
      ...(primary?.seo ? { seo: primary.seo } : {}),
      ...(primary?.image ? { image: primary.image } : {}),
      ...(run.providerManifestHash
        ? {
            evidence: {
              manifestId: run.providerManifestId ?? "",
              manifestHash: run.providerManifestHash,
              gaps: parseJson<EvidenceGap[]>(run.providerGapsJson, []),
            },
          }
        : {}),
    },
  };
}

function operationKeyFor(run: ContentJobRun): string {
  return `delivery|${run.generationKey}|${run.artifactHash ?? ""}`;
}

const ITEM_KIND: Record<ContentKind, string> = {
  article: "article",
  collection_entry: "article",
  social: "social_post",
  newsletter: "newsletter",
};

const ITEM_LANE: Record<ContentKind, string> = {
  article: "articles",
  collection_entry: "articles",
  social: "social",
  newsletter: "newsletter",
};

/** Put the stored draft in the existing Posts ledger. One execution is one item. */
async function projectDraft(database: D1Database, job: ContentJob, run: ContentJobRun, nowMs: number): Promise<void> {
  const outputs = parseJson<EditorialOutput[]>(run.localeOutputsJson, []);
  const primary = outputs[0];
  const gaps = parseJson<EvidenceGap[]>(run.providerGapsJson, []);
  const waiting = job.delivery === "publish" || run.assessment !== "verified";
  const state = run.assessment === "held" ? "needs_you" : waiting ? "needs_you" : "ready";
  const notes = [`Job ${job.id}`, `Execution ${run.id}`, `Stage ${run.stage}`];
  if (gaps.length) notes.push(`Evidence gaps: ${gaps.map((gap) => gap.field).join(", ")}`);
  await database
    .prepare(
      `INSERT INTO items (id, customer_id, customer_key, lane_id, kind, state, title, body, locale,
         reason, notes, happened_at, source, source_ref, observed_at)
       VALUES (?1, ?2, 'platform:content-job', ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, 'platform:content-job', ?12, ?11)
       ON CONFLICT(source, source_ref) DO UPDATE SET
         state = excluded.state, title = excluded.title, body = excluded.body, locale = excluded.locale,
         reason = excluded.reason, notes = excluded.notes, happened_at = excluded.happened_at,
         observed_at = excluded.observed_at`,
    )
    .bind(
      run.id,
      job.customerId,
      ITEM_LANE[job.contentKind],
      ITEM_KIND[job.contentKind],
      state,
      primary?.title ?? job.subject ?? job.instruction.slice(0, 120),
      primary?.body ?? null,
      primary?.locale ?? job.locales[0] ?? null,
      run.reasonCode,
      JSON.stringify(notes),
      isoInstant(nowMs),
      run.id,
    )
    .run();
}

/** The delivery receipt: one fact, recorded on the same item the draft projected. */
async function markItemDelivered(
  database: D1Database,
  run: ContentJobRun,
  receipt: { url: string | null; live?: boolean },
  nowMs: number,
): Promise<void> {
  const live = receipt.live !== false;
  await database
    .prepare(
      `UPDATE items SET state = ?5, link_url = ?2, link_status = NULL,
         happened_at = ?3, observed_at = ?3, notes = ?4
       WHERE source = 'platform:content-job' AND source_ref = ?1`,
    )
    .bind(
      run.id,
      receipt.url,
      isoInstant(nowMs),
      JSON.stringify([`Job ${run.jobId}`, `Execution ${run.id}`, live ? "Delivered" : "Delivered as draft"]),
      live ? "published" : "ready",
    )
    .run();
}

/**
 * Keep waiting on a post Editorial has already accepted.
 *
 * A generation that timed out leaves the execution failed with the post id recorded, and the work
 * exists in Editorial. The honest continuation is observation — never a second generation — so a
 * person can put the same execution back into the queue. Refused when there is no post id, when
 * the execution did not fail for that reason, or when it is still leased by someone else.
 */
export async function resumeGenerationObservation(
  database: D1Database,
  runId: string,
  nowMs: number = Date.now(),
): Promise<{ run: ContentJobRun; leaseOwner: string } | null> {
  const run = await readContentJobRun(database, runId);
  if (!run) return null;
  if (isAssessmentRun(run)) return null;
  if (run.outcome !== "failed" || run.reasonCode !== "generation_incomplete" || !run.editorialPostId) return null;
  if (run.leaseOwner && run.leaseExpiresAt && Date.parse(run.leaseExpiresAt) > nowMs) return null;
  const leaseOwner = crypto.randomUUID();
  await database
    .prepare(
      `UPDATE content_job_runs
          SET outcome = 'running', stage = 'generation_submitted', reason_code = NULL,
              reason_detail = NULL, attempt = 1, lease_owner = ?2, lease_expires_at = ?3, updated_at = ?4
        WHERE id = ?1 AND ${GENERIC_RUN_MARKERS_SQL}`,
    )
    .bind(runId, leaseOwner, isoInstant(nowMs + LEASE_MS), isoInstant(nowMs))
    .run();
  const resumed = await readContentJobRun(database, runId);
  return resumed ? { run: resumed, leaseOwner } : null;
}

export function queueMessage(run: ContentJobRun, leaseOwner: string): ContentJobMessage {  return {
    kind: "content-job",
    version: 1,
    executionId: run.id,
    definitionRevision: run.definitionRevision,
    leaseOwner,
  };
}

/**
 * Run (or resume) one execution. Every returned identifier is stored before the next stage, so
 * a crash after any boundary is picked up here with the same generation key. An execution with
 * a terminal outcome is not resumed; "Run again" is a new occurrence and approval is explicit.
 */
export async function runContentJob(
  database: D1Database,
  input: ContentJobMessage,
  deps: ContentJobDeps,
  nowMs: number = Date.now(),
): Promise<ContentJobExecution> {
  let run = await readContentJobRun(database, input.executionId);
  if (!run) return { state: "not_running", run: null };
  if (isAssessmentRun(run)) {
    return { state: run.outcome === "running" ? "running" : run.outcome, run };
  }
  if (run.definitionRevision !== input.definitionRevision) {
    // A message for a previous schedule revision. Once work has started, its frozen definition
    // finishes; an unstarted claimed slot is retired rather than generating content.
    if (run.outcome === "running" && run.stage === "claimed") {
      const retired = await finish(database, run, input.leaseOwner, "missed", "stale_schedule_revision", null, nowMs, deps);
      return { state: "missed", run: retired };
    }
    return { state: "not_running", run };
  }
  if (run.outcome !== "running") return { state: run.outcome, run };
  if (!run.leaseOwner || run.leaseOwner !== input.leaseOwner) return { state: "lease_lost", run };
  if (!run.leaseExpiresAt || Date.parse(run.leaseExpiresAt) <= nowMs) return { state: "lease_lost", run };

  const definition = parseJson<FrozenDefinition | null>(run.definitionJson, null);
  if (!definition) {
    return { state: "failed", run: await finish(database, run, input.leaseOwner, "failed", "definition_missing", null, nowMs, deps) };
  }
  const job = await readContentJob(database, definition.customerId, definition.jobId);
  if (!job) {
    return { state: "failed", run: await finish(database, run, input.leaseOwner, "failed", "job_missing", null, nowMs, deps) };
  }
  const target = targetOf(definition);

  try {
    // 1. Resolve the real destination, its schema and its capabilities before any spend.
    // A job with no destination has none of that to resolve: its product is the artifact, so it
    // goes straight to reading the owner's context (which the evidence still needs).
    if (run.stage === "claimed" && !definition.destinationRef) {
      run = await updateRun(
        database,
        run,
        input.leaseOwner,
        { stage: "destination_resolved", destination_schema_json: null },
        nowMs,
        deps,
      );
    }
    if (run.stage === "claimed") {
      const adapter = await deps.destinationFor(definition.customerId, target);
      if (!adapter) {
        return { state: "held", run: await finish(database, run, input.leaseOwner, "held", "destination_setup_required", "No supported destination is connected for this job.", nowMs, deps) };
      }
      const resolved = await adapter.resolve(target, definition.contentKind);
      if (resolved.state === "setup_required") {
        return { state: "held", run: await finish(database, run, input.leaseOwner, "held", resolved.code, resolved.detail ?? null, nowMs, deps) };
      }
      if (resolved.state === "schema_unsupported") {
        return { state: "held", run: await finish(database, run, input.leaseOwner, "held", resolved.code, resolved.detail ?? null, nowMs, deps) };
      }
      // The job's own delivery authority must be a capability of the destination. A `draft` job
      // writes an unpublished entry (a CMS draft); a `publish` job needs a destination that can
      // publish. Either mismatch is a visible hold before any provider or Editorial spend.
      if (definition.delivery === "draft" && !resolved.capabilities.draft) {
        return { state: "held", run: await finish(database, run, input.leaseOwner, "held", "destination_draft_unsupported", "This destination cannot hold a draft.", nowMs, deps) };
      }
      if (definition.delivery === "publish" && !resolved.capabilities.publish) {
        return { state: "held", run: await finish(database, run, input.leaseOwner, "held", "destination_publish_unsupported", "This destination cannot publish; its drafts are delivered for the owner to publish.", nowMs, deps) };
      }
      // The two externally issued mappings are resolved before any provider or Editorial call,
      // so an unmapped job is a visible hold with no request made.
      const mapping = await deps.mappingFor(definition.customerId, definition.destinationRef);
      if (mapping.state !== "ok") {
        return { state: "held", run: await finish(database, run, input.leaseOwner, "held", mapping.code, mapping.detail, nowMs, deps) };
      }
      // Keep the ready schema: the brief is built in a later invocation and names its slots.
      // A destination that reports none stores none, never an empty invented schema.
      run = await updateRun(
        database,
        run,
        input.leaseOwner,
        { stage: "destination_resolved", destination_schema_json: resolved.schema ? JSON.stringify(resolved.schema) : null },
        nowMs,
        deps,
      );
    }

    // 2. Read the owner's own words. A draft or unconfirmed record is not owner-confirmed.
    if (run.stage === "destination_resolved") {
      const profile = await readProfile(database, definition.customerId);
      if (!profile) {
        return { state: "held", run: await finish(database, run, input.leaseOwner, "held", "owner_facts_missing", "There is no business record for this account yet.", nowMs, deps) };
      }
      if (profile.status !== "ready") {
        return { state: "held", run: await finish(database, run, input.leaseOwner, "held", "owner_facts_unconfirmed", "The business record is still a draft; confirm it before writing content.", nowMs, deps) };
      }
      run = await updateRun(database, run, input.leaseOwner, { stage: "context_read", context_revision: profile.revision }, nowMs, deps);
    }

    // 3. Pin the evidence manifest before Editorial is asked for anything.
    if (run.stage === "context_read" && !run.providerManifestId) {
      const mapping = await deps.mappingFor(definition.customerId, definition.destinationRef);
      if (mapping.state !== "ok") {
        return { state: "held", run: await finish(database, run, input.leaseOwner, "held", mapping.code, mapping.detail, nowMs, deps) };
      }
      const manifest = await deps.provider.compose({
        jobId: definition.jobId,
        runId: run.id,
        customerId: definition.customerId,
        definitionRevision: definition.definitionRevision,
        occurrenceKey: run.occurrenceKey,
        destinationRef: definition.destinationRef,
        contentKind: definition.contentKind,
        subject: definition.subject,
        instruction: definition.instruction,
        locales: definition.locales,
        contextRevision: run.contextRevision,
        mapping: mapping.mapping,
      });
      if (manifest.state === "failed") {
        return { state: "failed", run: await finish(database, run, input.leaseOwner, "failed", manifest.code, manifest.detail ?? null, nowMs, deps) };
      }
      if (manifest.state === "gap") {
        return { state: "held", run: await finish(database, run, input.leaseOwner, "held", manifest.code, manifest.detail ?? null, nowMs, deps) };
      }
      if (manifest.manifest.itemCount === 0) {
        return { state: "held", run: await finish(database, run, input.leaseOwner, "held", "evidence_empty", "The evidence set was empty, so nothing was written.", nowMs, deps) };
      }
      run = await updateRun(
        database,
        run,
        input.leaseOwner,
        {
          stage: "manifest_pinned",
          provider_manifest_id: manifest.manifest.id,
          provider_manifest_hash: manifest.manifest.hash,
          provider_manifest_item_count: manifest.manifest.itemCount,
          provider_gaps_json: JSON.stringify(manifest.manifest.gaps),
        },
        nowMs,
        deps,
      );
    }

    // 4. Submit once with the stable key, then observe; never regenerate while polling.
    if (run.stage === "manifest_pinned" || run.stage === "generation_submitted") {
      const manifest: EvidenceManifest = {
        id: run.providerManifestId!,
        hash: run.providerManifestHash ?? "",
        itemCount: run.providerManifestItemCount ?? 0,
        gaps: parseJson<EvidenceGap[]>(run.providerGapsJson, []),
        expiresAt: null,
      };
      let generation: EditorialGeneration;
      if (!run.editorialPostId) {
        const mapping = await deps.mappingFor(definition.customerId, definition.destinationRef);
        if (mapping.state !== "ok") {
          return { state: "held", run: await finish(database, run, input.leaseOwner, "held", mapping.code, mapping.detail, nowMs, deps) };
        }
        const submissionRunId = run.id;
        generation = await deps.editorial.submit({
          pinSubmission: async (tenant, digest) => {
            const result = await database.prepare(
              `UPDATE content_job_runs SET submission_tenant = ?1, submission_digest = ?2
               WHERE id = ?3 AND lease_owner = ?4 AND outcome = 'running' AND editorial_post_id IS NULL
                 AND ((submission_tenant IS NULL AND submission_digest IS NULL)
                   OR (submission_tenant = ?1 AND submission_digest = ?2))`,
            ).bind(tenant, digest, submissionRunId, input.leaseOwner).run();
            return result.meta.changes === 1;
          },
          generationKey: run.generationKey,
          contentKind: definition.contentKind,
          instruction: definition.instruction,
          subject: definition.subject,
          locales: definition.locales,
          manifest,
          target,
          schema: parseJson<DestinationSchema | null>(run.destinationSchemaJson, null),
          mapping: mapping.mapping,
          jobId: definition.jobId,
          runId: run.id,
          customerId: definition.customerId,
        });
      } else {
        const pinnedTenant = typeof run.submissionTenant === "string" ? run.submissionTenant.trim() : "";
        if (!pinnedTenant || pinnedTenant !== run.submissionTenant) {
          return {
            state: "failed",
            run: await finish(
              database,
              run,
              input.leaseOwner,
              "failed",
              "editorial_tenant_unpinned",
              "This pending Editorial post has no pinned tenant, so it cannot be observed safely. Start a new draft.",
              nowMs,
              deps,
            ),
          };
        }
        generation = await deps.editorial.observe({
          generationKey: run.generationKey,
          postId: run.editorialPostId,
          contentKind: definition.contentKind,
          locales: definition.locales,
          tenant: pinnedTenant,
        });
      }
      if (generation.state === "running") {
        // Editorial's own writer takes minutes, so the wait is measured in spaced polls, not in
        // how fast this loop can run: each poll is re-queued with a delay, and the execution keeps
        // its lease while it waits. `attempt` counts the polls of this generation, so a resumed
        // observation starts a fresh window against the post Editorial already has.
        // Queue time is not writing time. Keep a confirmed queued post visible and give it a
        // fresh writer window when it starts. A confirmed queue wait is not a writer failure.
        const queued = generation.code === "editorial_queued" && Boolean(generation.postId);
        if (!queued && run.attempt >= generationPollBudget(definition)) {
          return {
            state: "failed",
            run: await finish(
              database,
              run,
              input.leaseOwner,
              "failed",
              "generation_incomplete",
              generation.detail ?? "Editorial did not settle within this execution's window.",
              nowMs,
              deps,
              { editorial_post_id: generation.postId ?? run.editorialPostId },
            ),
          };
        }
        run = await updateRun(
          database,
          run,
          input.leaseOwner,
          {
            stage: "generation_submitted",
            editorial_post_id: generation.postId ?? run.editorialPostId,
            attempt: queued ? 1 : run.attempt + 1,
            // Waiting on a post is not a lost lease: the same owner keeps the execution while
            // Editorial writes, so no recovery sweep may start a second one behind it.
            lease_expires_at: isoInstant(nowMs + LEASE_MS),
            // A transient coded state (a timeout, a 503) stays visible while the execution
            // keeps polling, and is cleared by a later poll that has no code.
            reason_code: generation.code ?? null,
            reason_detail: generation.detail ?? null,
          },
          nowMs,
          deps,
        );
        return { state: "running", run };
      }
      if (generation.state === "failed") {
        return { state: "failed", run: await finish(database, run, input.leaseOwner, "failed", generation.code, generation.detail ?? null, nowMs, deps, { editorial_post_id: generation.postId ?? run.editorialPostId }) };
      }
      if (generation.state === "held") {
        return { state: "held", run: await finish(database, run, input.leaseOwner, "held", generation.code, generation.detail ?? null, nowMs, deps, { editorial_post_id: generation.postId ?? run.editorialPostId }) };
      }
      run = await updateRun(
        database,
        run,
        input.leaseOwner,
        {
          stage: "generation_settled",
          editorial_post_id: generation.postId,
          artifact_hash: generation.artifactHash,
          assessment: generation.assessment,
          editorial_evidence_json: serializedEvidenceSummary(generation, frozenRequestedLocales(definition)),
          locale_outputs_json: JSON.stringify(generation.outputs),
        },
        nowMs,
        deps,
      );
      if (generation.assessment === "held") {
        return { state: "held", run: await finish(database, run, input.leaseOwner, "held", generation.code ?? "artifact_held", generation.detail ?? null, nowMs, deps) };
      }
      // A job that asked for two languages and got one was not delivered in two. This is a hold
      // naming the missing one, not a draft or a success that quietly drops it.
      const missingLocales = definition.locales.filter((locale) => !generation.outputs.some((output) => sameLocale(output.locale, locale)));
      if (missingLocales.length) {
        return {
          state: "held",
          run: await finish(
            database,
            run,
            input.leaseOwner,
            "held",
            "locale_not_delivered",
            `The generation has no output for ${missingLocales.join(", ")}.`,
            nowMs,
            deps,
          ),
        };
      }
    }

    // 5. Show the draft or hold in the existing content ledger.
    if (run.stage === "generation_settled") {
      await projectDraft(database, job, run, nowMs);
      run = await updateRun(database, run, input.leaseOwner, { stage: "draft_projected" }, nowMs, deps);
    }

    // 6. Deliver the assessed artifact to the destination. A draft-authority job writes an
    // unpublished entry (a CMS draft) with no publication; a publish-authority job additionally
    // needs the platform's approval bound to this exact artifact.
    if (run.stage === "draft_projected") {
      // No destination is the artifact-only shape: the draft is the product, and there is
      // nothing to publish into even when the job is scheduled.
      if (!definition.destinationRef) {
        return { state: "succeeded", run: await finish(database, run, input.leaseOwner, "succeeded", null, "Artifact made; this job has no destination.", nowMs, deps) };
      }
      if (run.assessment !== "verified") {
        return { state: "held", run: await finish(database, run, input.leaseOwner, "held", "artifact_unassessed", "The draft is not assessed, so it was not delivered.", nowMs, deps) };
      }
      const wantsPublish = definition.delivery === "publish";
      if (wantsPublish && !run.approvalHash) {
        return { state: "held", run: await finish(database, run, input.leaseOwner, "held", "approval_required", "The draft is ready; it needs approval before delivery.", nowMs, deps) };
      }
      if (wantsPublish && run.approvalHash !== run.artifactHash) {
        return { state: "held", run: await finish(database, run, input.leaseOwner, "held", "approval_stale", "The artifact changed after approval, so this approval no longer applies.", nowMs, deps) };
      }
      if (run.deliveryReceipt) {
        const fields = run.externalEntryId ? { external_entry_id: run.externalEntryId } : {};
        return { state: "succeeded", run: await finish(database, run, input.leaseOwner, "succeeded", null, "Delivered and read back.", nowMs, deps, fields as Record<string, D1Value>) };
      }
      const adapter = await deps.destinationFor(definition.customerId, target);
      if (!adapter) {
        return { state: "held", run: await finish(database, run, input.leaseOwner, "held", "destination_setup_required", "The destination is no longer connected.", nowMs, deps) };
      }
      const capabilities: DestinationCapabilities = adapter.capabilities(target);
      if (wantsPublish && (!capabilities.publish || !capabilities.readback)) {
        return { state: "held", run: await finish(database, run, input.leaseOwner, "held", "destination_publish_unsupported", "This destination cannot publish and read the result back.", nowMs, deps) };
      }
      if (!wantsPublish && (!capabilities.draft || !capabilities.readback)) {
        return { state: "held", run: await finish(database, run, input.leaseOwner, "held", "destination_draft_unsupported", "This destination cannot hold and read back a draft.", nowMs, deps) };
      }
      // Recovery without a second write: an entry was written but its receipt was not stored.
      if (run.externalEntryId) {
        const readBack = await adapter.read({ target, entryId: run.externalEntryId });
        if (readBack.state !== "ok") {
          return { state: "delivery_unknown", run: await finish(database, run, input.leaseOwner, "delivery_unknown", "readback_failed", "The entry was written; its current state could not be read.", nowMs, deps) };
        }
        const receipt = { ...readBack, readAt: isoInstant(nowMs) };
        await markItemDelivered(database, run, readBack, nowMs);
        return { state: "succeeded", run: await finish(database, run, input.leaseOwner, "succeeded", null, "Delivered and read back.", nowMs, deps, { delivery_receipt: JSON.stringify(receipt), external_revision: readBack.revision }) };
      }
      const plan = artifactOf(run, definition);
      if (plan.state === "held") {
        return { state: "held", run: await finish(database, run, input.leaseOwner, "held", plan.code, plan.detail, nowMs, deps) };
      }
      // A fresh write needs a current Editorial verification, not only the saved assessment.
      // Receipt and external-entry reconciliation above deliberately stay readable without it.
      const verified = await verifyCurrentArtifact(run, definition, deps.editorial);
      // The run-start instant can be stale after the awaited observation. Use the fresh clock for
      // the fence, the lease-loss classification and every timestamp that follows it.
      nowMs = deps.now();
      if (!verified.ok) {
        return { state: "held", run: await finish(database, run, input.leaseOwner, "held", verified.code, verified.detail, nowMs, deps) };
      }
      const operationKey = run.deliveryOperationKey ?? operationKeyFor(run);
      // Fence after the re-observation await: the lease, approval, pins, hash, saved outputs,
      // operation key and untouched receipt/external entry must still be the verified ones before
      // this fresh destination write.
      const nowInstant = isoInstant(nowMs);
      const fence = await database
        .prepare(
          `UPDATE content_job_runs
              SET delivery_operation_key = ?1, updated_at = ?2
            WHERE id = ?3 AND lease_owner = ?4 AND outcome = 'running' AND stage = 'draft_projected'
              AND lease_expires_at IS NOT NULL AND lease_expires_at > ?2
              AND assessment = 'verified' AND artifact_hash = ?5 AND approval_hash IS ?13
              AND editorial_post_id = ?6 AND submission_tenant = ?7 AND submission_digest = ?8
              AND locale_outputs_json IS ?9 AND generation_key = ?10 AND definition_json = ?11
              AND delivery_operation_key IS ?12
              AND delivery_receipt IS NULL AND external_entry_id IS NULL`,
        )
        .bind(
          operationKey,
          nowInstant,
          run.id,
          input.leaseOwner,
          run.artifactHash,
          run.editorialPostId,
          run.submissionTenant,
          run.submissionDigest,
          run.localeOutputsJson,
          run.generationKey,
          run.definitionJson,
          run.deliveryOperationKey,
          run.approvalHash,
        )
        .run();
      if (!fence.meta.changes) {
        const latest = await readContentJobRun(database, run.id);
        if (!latest) return { state: "lease_lost", run: null };
        if (latest.outcome !== "running") return { state: latest.outcome, run: latest };
        if (
          latest.leaseOwner !== input.leaseOwner
          || !latest.leaseExpiresAt
          || Date.parse(latest.leaseExpiresAt) <= nowMs
        ) {
          return { state: "lease_lost", run: latest };
        }
        // A concurrent receipt, external entry, operation key or stage advance is reconciliation
        // progress, not artifact drift. Preserve that history and let the next pass continue it.
        if (
          latest.deliveryReceipt !== null
          || latest.externalEntryId !== null
          || latest.deliveryOperationKey !== run.deliveryOperationKey
          || latest.stage !== "draft_projected"
        ) {
          return { state: "running", run: latest };
        }
        return {
          state: "held",
          run: await finish(database, run, input.leaseOwner, "held", "artifact_changed", RECHECK_DETAIL.changed, nowMs, deps),
        };
      }
      // The fence already proved the row fields are unchanged; do not issue a second awaited SELECT
      // between the fence and the write.
      run = { ...run, deliveryOperationKey: operationKey, updatedAt: nowInstant };
      let written: Awaited<ReturnType<DestinationAdapter["write"]>>;
      try {
        written = await adapter.write({
          target,
          artifact: plan.artifact,
          kind: definition.contentKind,
          operationKey,
          expectedBaseRevision: target.baseRevision,
          action: wantsPublish ? "publish" : "draft",
        });
      } catch (error) {
        console.error("[content-jobs] delivery write", error);
        return {
          state: "delivery_unknown",
          run: await finish(database, run, input.leaseOwner, "delivery_unknown", "delivery_write_unknown", "The write outcome is unknown; check before retrying.", nowMs, deps),
        };
      }
      if (written.state === "conflict") {
        return { state: "held", run: await finish(database, run, input.leaseOwner, "held", written.code, written.detail ?? "The destination changed since the draft was made.", nowMs, deps) };
      }
      if (written.state === "unsupported") {
        return { state: "held", run: await finish(database, run, input.leaseOwner, "held", written.code, written.detail ?? null, nowMs, deps) };
      }
      if (written.state === "unknown") {
        return { state: "delivery_unknown", run: await finish(database, run, input.leaseOwner, "delivery_unknown", written.code, written.detail ?? null, nowMs, deps) };
      }
      run = await updateRun(
        database,
        run,
        input.leaseOwner,
        { stage: "delivered", external_entry_id: written.entryId, external_revision: written.revision },
        nowMs,
        deps,
      );
    }

    // 7. Read the external result back and store the receipt as its own fact.
    if (run.stage === "delivered") {
      const adapter = await deps.destinationFor(definition.customerId, target);
      if (!adapter) {
        return { state: "delivery_unknown", run: await finish(database, run, input.leaseOwner, "delivery_unknown", "destination_setup_required", "The entry was written; the destination is no longer connected to read it back.", nowMs, deps) };
      }
      const readBack = await adapter.read({ target, entryId: run.externalEntryId! });
      if (readBack.state !== "ok") {
        return { state: "delivery_unknown", run: await finish(database, run, input.leaseOwner, "delivery_unknown", "readback_failed", "The entry was written; its current state could not be read.", nowMs, deps) };
      }
      const receipt = { ...readBack, readAt: isoInstant(nowMs) };
      await markItemDelivered(database, run, readBack, nowMs);
      return { state: "succeeded", run: await finish(database, run, input.leaseOwner, "succeeded", null, "Delivered and read back.", nowMs, deps, { delivery_receipt: JSON.stringify(receipt), external_revision: readBack.revision }) };
    }

    if (run.stage === "receipt_read") {
      return { state: "succeeded", run: await finish(database, run, input.leaseOwner, "succeeded", null, "Delivered and read back.", nowMs, deps) };
    }
    return { state: "running", run };
  } catch (error) {
    if (error instanceof LeaseLost) return { state: "lease_lost", run: await readContentJobRun(database, run.id) };
    throw error;
  }
}

// --- Queue messages --------------------------------------------------------------------------

export type ContentJobMessage = {
  kind: "content-job";
  version: 1;
  executionId: string;
  definitionRevision: number;
  leaseOwner: string;
};

export function isContentJobMessage(body: unknown): body is ContentJobMessage {
  if (!body || typeof body !== "object") return false;
  const value = body as Record<string, unknown>;
  return value.kind === "content-job"
    && value.version === 1
    && typeof value.executionId === "string"
    && value.executionId.length > 0
    && typeof value.definitionRevision === "number"
    && Number.isInteger(value.definitionRevision)
    && typeof value.leaseOwner === "string"
    && value.leaseOwner.length > 0;
}

/**
 * A queue send. `delaySeconds` is how Cloudflare Queues spaces a re-queued observation: an
 * execution waiting on Editorial should come back in twenty seconds, not immediately.
 */
export type ContentJobSend = (message: ContentJobMessage, options?: { delaySeconds?: number }) => Promise<unknown>;

/** The Worker's queue, when this call has a Worker context (a page action does). */
export async function contentJobQueue(): Promise<ContentJobSend | null> {
  const { getCloudflareContext } = await import("@opennextjs/cloudflare");
  try {
    const { env } = await getCloudflareContext({ async: true });
    const queue = (env as unknown as { SITE_JOBS?: { send(body: unknown, options?: { delaySeconds?: number }): Promise<unknown> } }).SITE_JOBS;
    return queue ? (message, options) => queue.send(message, options) : null;
  } catch {
    return null;
  }
}

/** Hand an execution to the queue. There is no synchronous fallback for content jobs. */
export async function dispatchContentJob(
  database: D1Database,
  run: ContentJobRun,
  leaseOwner: string,
  send: ContentJobSend | null,
  nowMs: number = Date.now(),
): Promise<"queued" | "failed"> {
  if (isAssessmentRun(run)) return "failed";
  const stored = await first<{ stage: string; occurrenceKey: string }>(
    database
      .prepare("SELECT stage, occurrence_key AS occurrenceKey FROM content_job_runs WHERE id = ?1")
      .bind(run.id),
  );
  if (!stored || isAssessmentRun(stored)) return "failed";
  if (!send) {
    await markDispatchFailed(database, run, nowMs);
    return "failed";
  }
  try {
    await send(queueMessage(run, leaseOwner));
    return "queued";
  } catch (error) {
    console.error("[content-jobs] queue send", error);
    await markDispatchFailed(database, run, nowMs);
    return "failed";
  }
}

async function markDispatchFailed(database: D1Database, run: ContentJobRun, nowMs: number): Promise<void> {
  if (isAssessmentRun(run)) return;
  const now = isoInstant(nowMs);
  const definition = parseJson<FrozenDefinition | null>(run.definitionJson, null);
  if (run.trigger === "schedule" && definition?.contentKind === "article" &&
      definition.delivery === "draft" && definition.destinationRef === "") {
    // A lost queue acknowledgement is ambiguous. Leave the claim recoverable;
    // the next heartbeat rotates its lease, fencing any late message.
    await database.prepare(
      `UPDATE content_job_runs SET lease_expires_at = ?2, updated_at = ?2
       WHERE id = ?1 AND outcome = 'running' AND lease_owner = ?3 AND stage = ?4 AND updated_at = ?5
         AND ${GENERIC_RUN_MARKERS_SQL}`,
    ).bind(run.id, now, run.leaseOwner, run.stage, run.updatedAt).run();
    return;
  }
  await database
    .prepare(
      `UPDATE content_job_runs SET outcome = 'held', reason_code = 'queue_unavailable',
         reason_detail = 'The job was claimed but no queue was available to run it.',
         finished_at = ?2, lease_owner = NULL, lease_expires_at = NULL, updated_at = ?2
       WHERE id = ?1 AND outcome = 'running' AND lease_owner IS ?3
         AND ${GENERIC_RUN_MARKERS_SQL}`,
    )
    .bind(run.id, now, run.leaseOwner)
    .run();
}

/**
 * The shared scheduled sweep: claim bounded due slots and expired executions, then enqueue.
 * Without a queue each claim becomes a visible hold; this never runs generation inline.
 */
export async function sweepContentJobs(
  database: D1Database,
  send: ContentJobSend | null,
  nowMs: number = Date.now(),
  limit: number = DUE_BATCH,
): Promise<{ claimed: number; missed: number; blocked: number; dispatchFailed: number; recovered: number }> {
  const due = await claimDueOccurrences(database, nowMs, limit);
  let dispatchFailed = 0;
  for (const claim of due.claims) {
    if ((await dispatchContentJob(database, claim.run, claim.leaseOwner, send, nowMs)) === "failed") dispatchFailed += 1;
  }
  const recovered = await recoverExpiredExecutions(database, nowMs);
  for (const entry of recovered) {
    if ((await dispatchContentJob(database, entry.run, entry.leaseOwner, send, nowMs)) === "failed") dispatchFailed += 1;
  }
  return { claimed: due.claims.length, missed: due.missed, blocked: due.blocked, dispatchFailed, recovered: recovered.length };
}

/**
 * What the production path runs with.
 *
 * The clients are real HTTP clients, but each reads its own settings when a call is made. With
 * no `EVIDENCE_PROVIDER_URL`/`EVIDENCE_PROVIDER_TOKEN` or `EDITORIAL_URL`/`EDITORIAL_TOKEN`,
 * the call returns the same coded hold this layer has always returned and no request is made:
 * tests and local dev cannot accidentally start talking to a live service.
 *
 * The destination registry chooses by the site's hosting: a platform-hosted site uses the EmDash
 * adapter (draft posts), a Wix-hosted site its Wix connection. Either way it resolves only an
 * authorised site reference this account owns; anything else is null, so the job holds at
 * `destination_setup_required` before any destination call.
 */
export function defaultContentJobDeps(database: D1Database): ContentJobDeps {
  return {
    now: () => Date.now(),
    destinationFor: (customerId, target) => contentDestinationFor(database, customerId, target),
    mappingFor: (customerId, destinationRef) => readContentJobMapping(database, customerId, destinationRef),
    provider: productionEvidenceProviderClient(database, async () => {
      const baseUrl = (await setting("EVIDENCE_PROVIDER_URL"))?.replace(/\/$/, "") ?? "";
      const token = (await setting("EVIDENCE_PROVIDER_TOKEN")) ?? "";
      return baseUrl && token ? { baseUrl, token } : null;
    }),
    editorial: productionEditorialClient(database, async () => {
      const baseUrl = (await setting("EDITORIAL_URL"))?.replace(/\/$/, "") ?? "";
      const token = (await setting("EDITORIAL_TOKEN")) ?? "";
      return baseUrl && token ? { baseUrl, token } : null;
    }),
  };
}

// --- Plain words for the interface -----------------------------------------------------------

const REASON_COPY: Record<string, string> = {
  destination_setup_required: "The destination needs setup before this job can write anything.",
  destination_not_mapped: "That destination is not connected to this account.",
  editorial_tenant_unmapped: "This site is not mapped to an Editorial tenant yet.",
  editorial_auth: "Editorial did not accept the platform's credential.",
  editorial_invalid_brief: "The content request does not fit what Editorial can produce for this destination.",
  editorial_unavailable: "Editorial is not available right now; this run will try again.",
  editorial_timeout: "Editorial did not answer in time; the same request will be retried.",
  editorial_not_found: "Editorial has no record of this content any more.",
  editorial_bad_response: "Editorial answered with something the platform could not read.",
  editorial_tenant_unpinned: "This pending Editorial post has no pinned tenant, so it cannot be observed safely. Start a new draft.",
  generation_key_conflict: "This run's request was already used for different content; it needs a person.",
  provider_auth: "The research provider did not accept the platform's credential.",
  provider_bad_request: "The research provider rejected the request for this destination.",
  evidence_stale_context: "The business record changed while this evidence was being gathered.",
  evidence_timeout: "The research provider did not answer in time.",
  evidence_unreachable: "The research provider could not be reached.",
  evidence_bad_response: "The research provider answered with an evidence set the platform could not read.",
  research_list_unavailable: "The research provider cannot say which finished research exists, so nothing was written.",
  destination_schema_unsupported: "The destination does not support this content kind's fields.",
  destination_draft_unsupported: "This destination cannot hold a draft.",
  destination_cannot_hold_draft: "This destination has no unpublished surface, so the entry was not written.",
  destination_publish_unsupported: "This destination cannot publish; its drafts are delivered for the owner to publish.",
  destination_revision_conflict: "The page changed after the draft was made, so it was not overwritten.",
  destination_write_unsupported: "The destination refused this kind of write.",
  destination_kind_unsupported: "This destination holds collection entries, not this content kind.",
  destination_unknown_slot: "The entry names a field this destination does not have, so nothing was written.",
  destination_readonly_slot: "The entry targets a read-only destination field, so nothing was written.",
  destination_field_type: "A value does not fit the destination field's type, so nothing was written.",
  destination_slots_unmapped: "The entry does not name the destination's own fields, so nothing was written.",
  destination_required_slot_missing: "The entry leaves a field the destination requires empty, so nothing was written.",
  destination_entry_missing: "The entry to update no longer exists in the destination.",
  destination_auth: "Wix did not accept the credential for this site.",
  destination_write_refused: "Wix refused the write.",
  destination_unavailable: "The destination could not be read right now.",
  destination_read_failed: "The entry was written, but the destination could not be read back.",
  owner_facts_missing: "Add your business details before this job can write.",
  owner_facts_unconfirmed: "Confirm your business details before this job can write.",
  submission_changed: "Check the original Editorial request. Its account or brief changed during recovery.",
  evidence_empty: "There was no evidence to write from.",
  evidence_gap: "Some facts this content needs have not been gathered yet.",
  evidence_provider_failed: "The research step failed; nothing was written.",
  evidence_provider_not_configured: "The research step is not connected yet.",
  editorial_not_configured: "Editorial is not connected to the platform yet.",
  editorial_failed: "Editorial could not produce this content.",
  editorial_held: "Editorial held this content for a person to review.",
  artifact_held: "The written content was held and cannot be delivered.",
  artifact_changed: "The draft no longer matches the version that was assessed, so it was not approved or delivered. Run the job again to create a fresh draft.",
  artifact_not_verifiable: "This draft could not be checked against Editorial, so it was not approved or delivered.",
  artifact_pending: "Editorial is still checking this draft, so it was not approved or delivered. Try again when it settles.",
  evidence_unavailable: "Editorial's retained source evidence is missing, so this content cannot be verified or delivered. The readable draft is kept.",
  locale_not_delivered: "A language this job asked for was never written, so nothing was delivered.",
  destination_locale_unmapped: "This destination has no field for one of the requested languages, so nothing was written.",
  artifact_unassessed: "The draft has not been assessed yet, so it cannot be delivered.",
  approval_required: "The draft is ready; approve it before it goes to the site.",
  approval_stale: "The draft changed after approval, so approve it again.",
  approval_mismatch: "The approval does not match this draft.",
  queue_unavailable: "The job was claimed but could not be queued. Run it again.",
  attempts_exhausted: "The job stopped too many times and needs a person.",
  slot_missed: "This scheduled time was missed while the job was not running.",
  blocked_by_open_hold: "This scheduled time was skipped because an earlier run still needs a person.",
  generation_incomplete: "Editorial did not finish within this execution's attempts.",
  editorial_queued: "Waiting in Editorial's queue.",
  stale_schedule_revision: "This queued message came from an older schedule and was not run.",
  readback_failed: "The site was written, but its current state could not be read back.",
  delivery_write_unknown: "The site write may or may not have happened; check before retrying.",
  definition_missing: "The stored definition could not be read.",
  job_missing: "The job this execution belongs to no longer exists.",
};

export function plainJobReason(code: string | null): string | null {
  if (!code) return null;
  return REASON_COPY[code] ?? code.replace(/_/g, " ");
}

export function latestActionNeeded(job: ContentJobListItem): string | null {
  if (!job.latestOutcome) return job.state === "active" ? "Not run yet" : null;
  if (job.latestOutcome === "failed" || job.latestOutcome === "delivery_unknown") return "Needs a person";
  if (job.latestOutcome === "held") return plainJobReason(job.latestReasonCode) ?? "Waiting on a person";
  if (job.state === "paused") return "Paused";
  return null;
}
