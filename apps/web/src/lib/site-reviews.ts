/**
 * Durable review records owned by the dashboard, frozen once.
 *
 * A review saves the exact source revision and the exact content bytes it renders before the owner
 * is shown it. The row lives outside the workspace, so a preview read can only restore stored
 * inputs — never recapture live CMS data or select a different review. Superseded rows stay
 * readable by id with their immutable content.
 */
import type { D1Database } from "./d1";

import { nowIso } from "./db";
import { buildReviewContent, canonicalJson, type ReviewContent, type ReviewContentBody } from "./review-content";
import { expectedBases, reviewMatchesChange } from "./review-match";
import { forgetReviewHost, forgetReviewHosts } from "./review-host";
import { readReviewContent, readSiteAgent, workspaceCall } from "./site-agent-api";
import type { PendingChange } from "./site-pending";
import type { SiteRow } from "./sites";


export type SiteReviewStatus = "preparing" | "ready" | "publishing" | "published" | "failed" | "superseded";

export type SiteReviewSource = {
  identity?: string;
  base_commit?: string;
  tree?: string;
};

export type SiteReview = {
  id: string;
  site_id: string;
  customer_id: string;
  status: SiteReviewStatus;
  message: string;
  proposal_id: string | null;
  change_id: string | null;
  source: SiteReviewSource | null;
  content_contract: string | null;
  content_digest: string | null;
  content_text: string | null;
  calls: unknown[];
  bases: Record<string, unknown>;
  author: string | null;
  error: string | null;
  created_at: string;
  frozen_at: string | null;
  finished_at: string | null;
  superseded_by: string | null;
};

type ReviewRow = {
  id: string;
  site_id: string;
  customer_id: string;
  status: SiteReviewStatus;
  message: string;
  proposal_id: string | null;
  change_id: string | null;
  source_json: string | null;
  content_contract: string | null;
  content_digest: string | null;
  content_text: string | null;
  calls_json: string;
  bases_json: string;
  author: string | null;
  error: string | null;
  created_at: string;
  frozen_at: string | null;
  finished_at: string | null;
  superseded_by: string | null;
};

export type FreezeReviewInput = {
  message: string;
  proposalId?: string | null;
  changeId?: string | null;
  identity?: string | null;
  baseCommit?: string | null;
  tree?: string | null;
  calls?: unknown;
  bases?: unknown;
  author?: string | null;
  content?: ReviewContent;
};

export type ReviewRestoreResult = { digest: string };

/** A workspace refusal while restoring stored review content. */
export class ReviewRestoreError extends Error {}

/** A review that could not be tied to the exact source it renders, so it must not be ready. */
export class ReviewSourceProvenanceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReviewSourceProvenanceError";
  }
}

export function isReviewSourceProvenanceError(error: unknown): boolean {
  return error instanceof Error && error.name === "ReviewSourceProvenanceError";
}

function cleanText(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/** The immutable source fields a review stores; a field is written only when it is known. */
function storedSource(input: { identity?: string | null; baseCommit?: string | null; tree?: string | null }): SiteReviewSource {
  const identity = cleanText(input.identity);
  const baseCommit = cleanText(input.baseCommit);
  const tree = cleanText(input.tree);
  const source: SiteReviewSource = {};
  if (identity) source.identity = identity;
  if (baseCommit) source.base_commit = baseCommit;
  /* A Git tree is a different object from a commit. Never accept the base commit as a stand-in
     for the reviewed tree; only an exact tree named by the workspace or verified staging does. */
  if (tree && tree !== baseCommit) source.tree = tree;
  return source;
}

/** A review that combines code and content is retired: refuse it rather than approve either half. */
export function mixedReviewProblem(review: Pick<SiteReview, "proposal_id" | "change_id">): string | null {
  if (review.proposal_id && review.change_id) {
    return "This review combines a code release and a content change, which is no longer supported. Nothing was applied; ask for the change again as a separate content change or code change.";
  }
  return null;
}

/**
 * Why a hosted review does not name the exact source it was frozen from, or null when it does.
 *
 * The workspace names the immutable source revision (`identity`). A hosted code review must also
 * name the base commit it was built from. Content reviews carry their frozen content and only
 * need the source identity. A legacy review that combines code and content is refused.
 */
export function sourceProvenanceProblem(review: Pick<SiteReview, "source" | "proposal_id" | "change_id">): string | null {
  const mixed = mixedReviewProblem(review);
  if (mixed) return mixed;
  const identity = cleanText(review.source?.identity);
  if (!identity) {
    return "This review does not record the exact source revision it was frozen from, so it cannot be approved. Ask for the change again.";
  }
  const baseCommit = cleanText(review.source?.base_commit);
  if (review.proposal_id && !baseCommit) {
    return "This review does not record the exact source commit it was frozen from, so it cannot be approved. Ask for the change again.";
  }
  return null;
}

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function parseJson<T>(value: string | null, fallback: T): T {
  if (value === null) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

function show(row: ReviewRow): SiteReview {
  const source = parseJson<SiteReviewSource | null>(row.source_json, null);
  return {
    id: row.id,
    site_id: row.site_id,
    customer_id: row.customer_id,
    status: row.status,
    message: row.message,
    proposal_id: row.proposal_id,
    change_id: row.change_id,
    source: source && typeof source === "object" ? source : null,
    content_contract: row.content_contract,
    content_digest: row.content_digest,
    content_text: row.content_text,
    calls: parseJson<unknown[]>(row.calls_json, []),
    bases: parseJson<Record<string, unknown>>(row.bases_json, {}),
    author: row.author,
    error: row.error,
    created_at: row.created_at,
    frozen_at: row.frozen_at,
    finished_at: row.finished_at,
    superseded_by: row.superseded_by,
  };
}

/**
 * One reusable review for this change/proposal and source identity, filtered in SQL. Failed and
 * superseded rows are history: a freeze never returns or revives one. When a digest is given, only
 * a row with that exact digest is read.
 */
async function reusableReview(
  database: D1Database,
  siteId: string,
  input: FreezeReviewInput,
  digest?: string | null,
): Promise<SiteReview | null> {
  const keys: { column: string; value: string }[] = [];
  if (input.proposalId) keys.push({ column: "proposal_id", value: input.proposalId });
  if (input.changeId) keys.push({ column: "change_id", value: input.changeId });
  if (!keys.length) return null;
  const identity = input.identity?.trim() || null;
  const clauses = [
    "site_id = ?1",
    ...keys.map((key, index) => `${key.column} = ?${index + 2}`),
    "status NOT IN ('superseded', 'failed')",
    "NOT (proposal_id IS NOT NULL AND change_id IS NOT NULL)",
  ];
  const values: string[] = [siteId, ...keys.map((key) => key.value)];
  if (identity) {
    clauses.push(`json_extract(source_json, '$.identity') = ?${values.length + 1}`);
    values.push(identity);
  } else {
    clauses.push("(source_json IS NULL OR json_extract(source_json, '$.identity') IS NULL)");
  }
  if (digest) {
    clauses.push(`content_digest = ?${values.length + 1}`);
    values.push(digest);
  }
  const row = await database
    .prepare(`SELECT * FROM site_reviews WHERE ${clauses.join(" AND ")} ORDER BY created_at DESC, rowid DESC LIMIT 1`)
    .bind(...values)
    .first<ReviewRow>();
  return row ? show(row) : null;
}

/**
 * Freeze one review's content once, always from the same stored bytes.
 *
 * The content is built once and serialised to canonical JSON text; the digest is sha256 over the
 * exact UTF-8 bytes stored in `content_text`. A review already frozen for this proposal/change and
 * source identity is returned as it is (no live read, no second row). Inserting a new review
 * supersedes earlier `ready`/`preparing` rows of the same site and never alters `publishing` or
 * `published` rows.
 */
export async function freezeReview(database: D1Database, site: SiteRow, input: FreezeReviewInput): Promise<SiteReview> {
  if (input.proposalId && input.changeId) {
    throw new Error("A review cannot combine a code proposal and a content change; freeze them separately.");
  }
  const identity = input.identity?.trim() || null;
  const suppliedText = input.content ? canonicalJson(input.content.body) : null;
  const suppliedDigest = suppliedText !== null ? await sha256(suppliedText) : null;

  const reuse = async (row: SiteReview): Promise<SiteReview> => row;

  const existing = await reusableReview(database, site.id, input, suppliedDigest);
  if (existing) return reuse(existing);

  const content = input.content ?? (await buildReviewContent(database, site));
  const text = canonicalJson(content.body);
  const digest = await sha256(text);

  // Recheck by digest after a build/freeze to keep a concurrent repeat from inserting a second row.
  if (suppliedDigest === null) {
    const match = await reusableReview(database, site.id, input, digest);
    if (match) return reuse(match);
  }

  const id = crypto.randomUUID();
  const now = nowIso();
  const source = storedSource({ identity, baseCommit: input.baseCommit, tree: input.tree });
  const sourceJson = Object.keys(source).length ? JSON.stringify(source) : null;
  const callsList = Array.isArray(input.calls) ? input.calls : [];
  const calls = JSON.stringify(callsList);
  const bases = JSON.stringify(expectedBases(callsList));

  const superseded = await database
    .prepare(
      "SELECT id FROM site_reviews WHERE site_id = ?1 AND id != ?2 AND status IN ('ready', 'preparing')",
    )
    .bind(site.id, id)
    .all<{ id: string }>();
  await database.batch([
    database
      .prepare(
        `INSERT INTO site_reviews
          (id, site_id, customer_id, status, message, proposal_id, change_id, source_json,
           content_contract, content_digest, content_text, calls_json, bases_json,
           author, error, created_at, frozen_at, finished_at, superseded_by)
         VALUES (?1, ?2, ?3, 'ready', ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, NULL, ?14, ?14, NULL, NULL)`,
      )
      .bind(
        id,
        site.id,
        site.customer_id,
        input.message ?? "",
        input.proposalId ?? null,
        input.changeId ?? null,
        sourceJson,
        content.contract,
        digest,
        text,
        calls,
        bases,
        input.author ?? null,
        now,
      ),
    database
      .prepare(
        `UPDATE site_reviews
            SET status = 'superseded', superseded_by = ?1, finished_at = ?2
          WHERE site_id = ?3 AND id != ?1 AND status IN ('ready', 'preparing')`,
      )
      .bind(id, now, site.id),
  ]);

  await forgetReviewHosts((superseded.results ?? []).map((row) => row.id));
  const saved = await readReview(database, id);
  if (!saved) throw new Error(`The review record ${id} could not be read back after freezing.`);
  return saved;
}

/**
 * Delete the review hosts of changes that were closed, superseded or applied.
 *
 * A pending change can be withdrawn or replaced without its own settle call; its review host
 * must still stop answering immediately instead of waiting out its 30-minute expiry. Failures
 * are logged by the host helper and never block the change itself.
 */
export async function forgetReviewHostsForChanges(database: D1Database, changeIds: string[]): Promise<void> {
  const ids = [...new Set(changeIds.filter((id): id is string => typeof id === "string" && Boolean(id.trim())))];
  if (!ids.length) return;
  try {
    const placeholders = ids.map((_, index) => `?${index + 1}`).join(", ");
    const rows = await database
      .prepare(`SELECT id FROM site_reviews WHERE change_id IN (${placeholders}) OR proposal_id IN (${placeholders})`)
      .bind(...ids, ...ids)
      .all<{ id: string }>();
    await forgetReviewHosts((rows.results ?? []).map((row) => row.id));
  } catch (error) {
    console.warn("[review-host] could not find the reviews of closed changes", error);
  }
}

export async function readReview(database: D1Database, id: string): Promise<SiteReview | null> {
  const row = await database.prepare("SELECT * FROM site_reviews WHERE id = ?1").bind(id).first<ReviewRow>();
  return row ? show(row) : null;
}

/**
 * Read one review by exact id and verify it belongs to this site, customer, change/proposal and
 * source identity. Anything that does not match is refused as absent — callers never fall back to
 * another row.
 */
export async function linkedReview(
  database: D1Database,
  reviewId: string,
  expected: {
    siteId: string;
    customerId: string;
    proposalId?: string | null;
    changeId?: string | null;
    identity?: string | null;
  },
): Promise<SiteReview | null> {
  const review = await readReview(database, reviewId);
  if (!review) return null;
  if (review.site_id !== expected.siteId) return null;
  if (review.customer_id !== expected.customerId) return null;
  /* A legacy review that combines code and content is refused, never bound to a press. */
  if (mixedReviewProblem(review)) return null;
  if (expected.proposalId && review.proposal_id !== expected.proposalId) return null;
  if (expected.changeId && review.change_id !== expected.changeId) return null;
  if (expected.identity !== undefined) {
    const wanted = expected.identity?.trim() || null;
    if ((review.source?.identity ?? null) !== wanted) return null;
  }
  return review;
}

/** The exact metadata of one change's latest review, without loading its stored content. */
export async function reviewRefForChange(
  database: D1Database,
  siteId: string,
  key: { proposalId?: string | null; changeId?: string | null; identity?: string | null },
): Promise<{ id: string; status: SiteReviewStatus; error: string | null } | null> {
  const row = await currentReviewRow(database, siteId, key);
  return row ? { id: row.id, status: row.status, error: row.error } : null;
}

async function currentReviewRow(
  database: D1Database,
  siteId: string,
  key: { proposalId?: string | null; changeId?: string | null; identity?: string | null },
): Promise<ReviewRow | null> {
  const link = key.proposalId
    ? { column: "proposal_id", value: key.proposalId }
    : key.changeId
      ? { column: "change_id", value: key.changeId }
      : null;
  if (!link) return null;
  const notMixed = "NOT (proposal_id IS NOT NULL AND change_id IS NOT NULL)";
  if (key.identity !== undefined) {
    const identity = key.identity?.trim() ?? null;
    if (identity) {
      return database
        .prepare(
          `SELECT * FROM site_reviews WHERE site_id = ?1 AND ${link.column} = ?2 AND ${notMixed} AND json_extract(source_json, '$.identity') = ?3 ORDER BY created_at DESC, rowid DESC LIMIT 1`,
        )
        .bind(siteId, link.value, identity)
        .first<ReviewRow>();
    }
    return database
      .prepare(
        `SELECT * FROM site_reviews WHERE site_id = ?1 AND ${link.column} = ?2 AND ${notMixed} AND (source_json IS NULL OR json_extract(source_json, '$.identity') IS NULL) ORDER BY created_at DESC, rowid DESC LIMIT 1`,
      )
      .bind(siteId, link.value)
      .first<ReviewRow>();
  }
  return database
    .prepare(`SELECT * FROM site_reviews WHERE site_id = ?1 AND ${link.column} = ?2 AND ${notMixed} ORDER BY created_at DESC, rowid DESC LIMIT 1`)
    .bind(siteId, link.value)
    .first<ReviewRow>();
}

/** The latest stored review for one change/proposal (filtered in SQL, one row). */
export async function currentReviewForChange(
  database: D1Database,
  siteId: string,
  key: { proposalId?: string | null; changeId?: string | null; identity?: string | null },
): Promise<SiteReview | null> {
  const row = await currentReviewRow(database, siteId, key);
  return row ? show(row) : null;
}

/**
 * Record a failed review for a held change: linked to the change, with the reason and no ready
 * content. Used when freezing a preview refuses, so the change cannot silently fall back to a
 * sketch and be approved.
 */
export async function recordFailedReview(
  database: D1Database,
  site: SiteRow,
  input: {
    message: string;
    proposalId?: string | null;
    changeId?: string | null;
    identity?: string | null;
    baseCommit?: string | null;
    tree?: string | null;
    calls?: unknown;
    author?: string | null;
    error: string;
  },
): Promise<SiteReview> {
  if (input.proposalId && input.changeId) {
    throw new Error("A review cannot combine a code proposal and a content change; freeze them separately.");
  }
  const id = crypto.randomUUID();
  const now = nowIso();
  const identity = input.identity?.trim() || null;
  const source = storedSource({ identity, baseCommit: input.baseCommit, tree: input.tree });
  const sourceJson = Object.keys(source).length ? JSON.stringify(source) : null;
  const callsList = Array.isArray(input.calls) ? input.calls : [];
  const reason = input.error.trim().slice(0, 400) || "The preview could not be prepared.";
  const superseded = await database
    .prepare(
      "SELECT id FROM site_reviews WHERE site_id = ?1 AND id != ?2 AND status IN ('ready', 'preparing')",
    )
    .bind(site.id, id)
    .all<{ id: string }>();
  await database.batch([
    database
      .prepare(
        `INSERT INTO site_reviews
          (id, site_id, customer_id, status, message, proposal_id, change_id, source_json,
           content_contract, content_digest, content_text, calls_json, bases_json,
           author, error, created_at, frozen_at, finished_at, superseded_by)
         VALUES (?1, ?2, ?3, 'failed', ?4, ?5, ?6, ?7, NULL, NULL, NULL, ?8, ?9, ?10, ?11, ?12, NULL, ?12, NULL)`,
      )
      .bind(
        id,
        site.id,
        site.customer_id,
        input.message ?? "",
        input.proposalId ?? null,
        input.changeId ?? null,
        sourceJson,
        JSON.stringify(callsList),
        JSON.stringify(expectedBases(callsList)),
        input.author ?? null,
        reason,
        now,
      ),
    database
      .prepare(
        `UPDATE site_reviews
            SET status = 'superseded', superseded_by = ?1, finished_at = ?2
          WHERE site_id = ?3 AND id != ?1 AND status IN ('ready', 'preparing')`,
      )
      .bind(id, now, site.id),
  ]);
  await forgetReviewHosts((superseded.results ?? []).map((row) => row.id));
  const saved = await readReview(database, id);
  if (!saved) throw new Error(`The failed review record ${id} could not be read back.`);
  return saved;
}

/** Whether a stored review's calls and bases still match the pending change it is shown with. */
export function pendingReviewMatches(review: SiteReview, change: Pick<PendingChange, "calls">): boolean {
  return reviewMatchesChange(review, change.calls ?? []);
}

function reviewFailureMessage(error: string | null): string {
  const why = error?.trim() ? ` (${error.trim().slice(0, 200)})` : "";
  return `This preview could not be prepared, so this change cannot be approved.${why} Ask for the change again.`;
}

/**
 * Why a pending change cannot be approved as shown, or null when approval can be offered. A hosted
 * repository site needs a complete ready stored review; a legacy site without a workspace keeps
 * its no-review path. `publishFailed` marks a frozen review whose *publish* operation failed,
 * which is different from a preview that could not be prepared.
 */
export function pendingReviewBlock(
  review: SiteReview | null,
  change: Pick<PendingChange, "calls">,
  hostedRepo: boolean,
  publishFailed = false,
): string | null {
  if (review) {
    const mixed = mixedReviewProblem(review);
    if (mixed) return mixed;
    if (review.status === "superseded") {
      return "This review has been replaced by a newer change, so this change cannot be approved here.";
    }
    if (review.status === "failed") {
      if (publishFailed) {
        return review.error?.trim() || "Publishing this change failed, so it cannot be approved again here.";
      }
      return reviewFailureMessage(review.error);
    }
    if (review.status === "publishing") {
      return "This change is being published now. Wait for it to finish.";
    }
    if (review.status !== "ready") {
      return "That review has already been published or replaced, so this change cannot be approved here.";
    }
    if (!pendingReviewMatches(review, change)) {
      return "This change no longer matches the preview you are looking at, so it cannot be approved. Ask for the change again.";
    }
    if (hostedRepo) {
      const provenance = sourceProvenanceProblem(review);
      if (provenance) return provenance;
    }
    return null;
  }
  if (hostedRepo) {
    return "This preview has not been prepared yet, so this change cannot be approved. Ask for the change again.";
  }
  return null;
}

/** Why a pending change's preview cannot be drawn at all, without reading the workspace/live site. */
export function pendingPreviewProblem(
  review: SiteReview | null,
  hostedRepo: boolean,
  publishFailed = false,
): string | null {
  if (review) {
    const mixed = mixedReviewProblem(review);
    if (mixed) return mixed;
    if (review.status === "superseded") return "This review has been replaced by a newer change.";
    if (review.status === "failed") {
      /* The frozen preview is still valid when only publishing failed; draw it and say what failed. */
      if (publishFailed) return null;
      return reviewFailureMessage(review.error);
    }
    if (hostedRepo) {
      const provenance = sourceProvenanceProblem(review);
      if (provenance) return provenance;
    }
    return null;
  }
  if (hostedRepo) {
    return "This preview has not been prepared yet, so this change cannot be shown or approved. Ask for the change again.";
  }
  return null;
}

/** The newest review of a site that has not been superseded. */
export async function currentReview(database: D1Database, siteId: string): Promise<SiteReview | null> {
  const row = await database
    .prepare("SELECT * FROM site_reviews WHERE site_id = ?1 AND status != 'superseded' ORDER BY created_at DESC, rowid DESC LIMIT 1")
    .bind(siteId)
    .first<ReviewRow>();
  return row ? show(row) : null;
}

/**
 * The latest review recorded for one proposal or held change (and source identity, when given).
 *
 * A code proposal's id is stored in `proposal_id`; a held content change's id is stored in
 * `change_id`. Both are the id in `/preview/:id`, so one lookup resolves either kind of review.
 */
export async function reviewForProposal(
  database: D1Database,
  siteId: string,
  proposalId: string,
  identity?: string | null,
): Promise<SiteReview | null> {
  const wanted = identity?.trim() || null;
  const row = wanted
    ? await database
        .prepare(
          `SELECT * FROM site_reviews
            WHERE site_id = ?1 AND (proposal_id = ?2 OR change_id = ?2)
              AND NOT (proposal_id IS NOT NULL AND change_id IS NOT NULL)
              AND json_extract(source_json, '$.identity') = ?3
            ORDER BY created_at DESC, rowid DESC LIMIT 1`,
        )
        .bind(siteId, proposalId, wanted)
        .first<ReviewRow>()
    : await database
        .prepare(
          "SELECT * FROM site_reviews WHERE site_id = ?1 AND (proposal_id = ?2 OR change_id = ?2) AND NOT (proposal_id IS NOT NULL AND change_id IS NOT NULL) ORDER BY created_at DESC, rowid DESC LIMIT 1",
        )
        .bind(siteId, proposalId)
        .first<ReviewRow>();
  return row ? show(row) : null;
}

/**
 * Claim one ready review for publishing: a single conditional UPDATE, so two concurrent presses
 * (or a superseded/published/failed review) cannot both succeed. True only when this call moved
 * exactly one row from `ready` to `publishing`. Stored content is never touched.
 */
export async function claimReview(database: D1Database, siteId: string, reviewId: string): Promise<boolean> {
  const result = await database
    .prepare("UPDATE site_reviews SET status = 'publishing' WHERE id = ?1 AND site_id = ?2 AND status = 'ready'")
    .bind(reviewId, siteId)
    .run();
  return (result.meta?.changes ?? 0) === 1;
}

/**
 * Record the outcome of a claimed review. A terminal outcome stamps `finished_at`; returning to
 * `ready` clears it and the error so a retry is possible. The stored content is immutable here.
 */
export async function settleReview(
  database: D1Database,
  reviewId: string,
  outcome: "published" | "failed" | "ready" | "superseded",
  error?: string | null,
): Promise<void> {
  if (outcome === "ready") {
    await database
      .prepare("UPDATE site_reviews SET status = 'ready', finished_at = NULL, error = NULL WHERE id = ?1")
      .bind(reviewId)
      .run();
    return;
  }
  await database
    .prepare("UPDATE site_reviews SET status = ?2, finished_at = COALESCE(finished_at, ?3), error = ?4 WHERE id = ?1")
    .bind(reviewId, outcome, nowIso(), outcome === "failed" ? (error ?? null) : null)
    .run();
  await forgetReviewHost(reviewId);
}

/**
 * Settle exactly the review a release claimed: only while it is still `publishing`, so a newer
 * review that happens to share the proposal id is never touched. True when this call settled it.
 */
export async function settleClaimedReview(
  database: D1Database,
  reviewId: string,
  outcome: "published" | "failed",
  error?: string | null,
): Promise<boolean> {
  const result = await database
    .prepare(
      "UPDATE site_reviews SET status = ?2, finished_at = COALESCE(finished_at, ?3), error = ?4 WHERE id = ?1 AND status = 'publishing'",
    )
    .bind(reviewId, outcome, nowIso(), outcome === "failed" ? (error ?? null) : null)
    .run();
  const moved = (result.meta?.changes ?? 0) === 1;
  if (moved) await forgetReviewHost(reviewId);
  return moved;
}

/**
 * Reopen exactly one failed review for an explicit retry of its publish operation. Only a review
 * that actually failed publishing can be reopened; it returns to `publishing` with no error.
 */
export async function reopenReviewForRetry(database: D1Database, reviewId: string): Promise<boolean> {
  const result = await database
    .prepare("UPDATE site_reviews SET status = 'publishing', finished_at = NULL, error = NULL WHERE id = ?1 AND status = 'failed'")
    .bind(reviewId)
    .run();
  return (result.meta?.changes ?? 0) === 1;
}

/** The newest stored review of a site that is not superseded, including failed publish attempts. */
export async function latestStoredReview(database: D1Database, siteId: string): Promise<SiteReview | null> {
  const row = await database
    .prepare("SELECT * FROM site_reviews WHERE site_id = ?1 AND status != 'superseded' ORDER BY created_at DESC, rowid DESC LIMIT 1")
    .bind(siteId)
    .first<ReviewRow>();
  return row ? show(row) : null;
}

/** The latest review recorded for one source identity on this site (filtered in SQL). */
export async function reviewByIdentity(database: D1Database, siteId: string, identity: string): Promise<SiteReview | null> {
  const row = await database
    .prepare(
      "SELECT * FROM site_reviews WHERE site_id = ?1 AND json_extract(source_json, '$.identity') = ?2 ORDER BY created_at DESC, rowid DESC LIMIT 1",
    )
    .bind(siteId, identity)
    .first<ReviewRow>();
  return row ? show(row) : null;
}

/** The stored content of a review, verified against its digest before it is handed out. */
export async function reviewContent(review: SiteReview): Promise<{ digest: string; text: string; body: ReviewContentBody }> {
  if (review.content_text === null || !review.content_digest) {
    throw new Error(`The stored review ${review.id} has no frozen content.`);
  }
  const actual = await sha256(review.content_text);
  if (actual !== review.content_digest) {
    throw new Error(`The stored review ${review.id}'s content does not match its digest.`);
  }
  let body: ReviewContentBody;
  try {
    body = JSON.parse(review.content_text) as ReviewContentBody;
  } catch {
    throw new Error(`The stored review ${review.id}'s content is not valid JSON.`);
  }
  return { digest: review.content_digest, text: review.content_text, body };
}

/**
 * Push a review's stored content back to the workspace that renders it, and nothing else.
 *
 * Never builds content and never reads the live site/CMS. A workspace that already holds the
 * review's digest is left alone; one that holds nothing (or another digest) receives the exact
 * stored bytes and digest. A connected site has no workspace content freeze for now, so its
 * review's digest is returned without calling any workspace.
 */
export async function restoreReviewContent(
  database: D1Database,
  site: SiteRow,
  review: SiteReview,
): Promise<ReviewRestoreResult | null> {
  const digest = review.content_digest;
  if (!digest) return null;
  if (site.provider === "wix") return { digest };
  const identity = review.source?.identity;
  if (!identity) return null;
  const agent = await readSiteAgent(database, site.id);
  if (!agent) return null;
  const held = await readReviewContent(agent, identity, review.id);
  if (held?.digest === digest) return { digest };
  /* Verify the stored bytes against their digest, then send those exact bytes — never a re-parsed
     and re-encoded object — so what the workspace verifies is byte for byte what was frozen. The
     review id travels with the write so the workspace records which review the content belongs
     to, never only the revision's current snapshot. */
  const verified = await reviewContent(review);
  const answered = await workspaceCall(
    `${agent.baseUrl}/revision/${encodeURIComponent(identity)}/review-content?review=${encodeURIComponent(review.id)}`,
    agent.token,
    {
      method: "POST",
      body: { digest: verified.digest, content_text: verified.text },
      timeout: 20_000,
    },
  );
  if (!answered.ok) {
    const said = await answered.text().catch(() => "");
    throw new ReviewRestoreError(
      `The workspace would not take this review's content (${answered.status})${said ? `: ${said.slice(0, 200)}` : ""}`,
    );
  }
  return { digest };
}
