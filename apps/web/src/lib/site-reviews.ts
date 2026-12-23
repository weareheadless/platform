/**
 * Durable code-review records owned by the dashboard.
 *
 * A review names the exact source revision (identity, base commit, tree) of one code proposal
 * before the owner is shown it; the press claims exactly that row. Content is never stored here:
 * a review renders the live CMS. The content and change columns of older rows are history and are
 * not read. Superseded rows stay readable by id.
 */
import type { D1Database } from "./d1";

import { nowIso } from "./db";
import { forgetReviewHost, forgetReviewHosts } from "./review-host";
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
  author: string | null;
  error: string | null;
  created_at: string;
  frozen_at: string | null;
  finished_at: string | null;
  superseded_by: string | null;
};

export type RecordReviewInput = {
  message: string;
  proposalId: string;
  identity?: string | null;
  baseCommit?: string | null;
  tree?: string | null;
  author?: string | null;
};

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
    author: row.author,
    error: row.error,
    created_at: row.created_at,
    frozen_at: row.frozen_at,
    finished_at: row.finished_at,
    superseded_by: row.superseded_by,
  };
}

/**
 * The reusable review for this proposal and source identity, filtered in SQL. Failed and
 * superseded rows are history: a record never returns or revives one.
 */
async function reusableReview(database: D1Database, siteId: string, input: RecordReviewInput): Promise<SiteReview | null> {
  const identity = input.identity?.trim() || null;
  const clauses = [
    "site_id = ?1",
    "proposal_id = ?2",
    "change_id IS NULL",
    "status NOT IN ('superseded', 'failed')",
  ];
  const values: string[] = [siteId, input.proposalId];
  if (identity) {
    clauses.push("json_extract(source_json, '$.identity') = ?3");
    values.push(identity);
  } else {
    clauses.push("(source_json IS NULL OR json_extract(source_json, '$.identity') IS NULL)");
  }
  const row = await database
    .prepare(`SELECT * FROM site_reviews WHERE ${clauses.join(" AND ")} ORDER BY created_at DESC, rowid DESC LIMIT 1`)
    .bind(...values)
    .first<ReviewRow>();
  return row ? show(row) : null;
}

/**
 * Record one code review for a proposal's exact source revision, once.
 *
 * A review already recorded for this proposal and identity is returned as it is. Inserting a new
 * review supersedes earlier `ready`/`preparing` rows of the same site and never alters
 * `publishing` or `published` rows.
 */
export async function recordReview(database: D1Database, site: SiteRow, input: RecordReviewInput): Promise<SiteReview> {
  const existing = await reusableReview(database, site.id, input);
  if (existing) return existing;

  const id = crypto.randomUUID();
  const now = nowIso();
  const source = storedSource({ identity: input.identity, baseCommit: input.baseCommit, tree: input.tree });
  const sourceJson = Object.keys(source).length ? JSON.stringify(source) : null;
  const superseded = await database
    .prepare("SELECT id FROM site_reviews WHERE site_id = ?1 AND id != ?2 AND status IN ('ready', 'preparing')")
    .bind(site.id, id)
    .all<{ id: string }>();
  await database.batch([
    database
      .prepare(
        `INSERT INTO site_reviews
          (id, site_id, customer_id, status, message, proposal_id, change_id, source_json,
           author, error, created_at, frozen_at, finished_at, superseded_by)
         VALUES (?1, ?2, ?3, 'ready', ?4, ?5, NULL, ?6, ?7, NULL, ?8, ?8, NULL, NULL)`,
      )
      .bind(id, site.id, site.customer_id, input.message ?? "", input.proposalId, sourceJson, input.author ?? null, now),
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
  if (!saved) throw new Error(`The review record ${id} could not be read back.`);
  return saved;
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
 * Record a failed review for a proposal: linked to it, with the reason, never ready. Used when the
 * exact source of a revision cannot be established, so the change cannot be approved.
 */
export async function recordFailedReview(
  database: D1Database,
  site: SiteRow,
  input: Omit<RecordReviewInput, "proposalId"> & { proposalId: string | null; error: string },
): Promise<SiteReview> {
  const id = crypto.randomUUID();
  const now = nowIso();
  const source = storedSource({ identity: input.identity, baseCommit: input.baseCommit, tree: input.tree });
  const sourceJson = Object.keys(source).length ? JSON.stringify(source) : null;
  const reason = input.error.trim().slice(0, 400) || "The preview could not be prepared.";
  const superseded = await database
    .prepare("SELECT id FROM site_reviews WHERE site_id = ?1 AND id != ?2 AND status IN ('ready', 'preparing')")
    .bind(site.id, id)
    .all<{ id: string }>();
  await database.batch([
    database
      .prepare(
        `INSERT INTO site_reviews
          (id, site_id, customer_id, status, message, proposal_id, change_id, source_json,
           author, error, created_at, frozen_at, finished_at, superseded_by)
         VALUES (?1, ?2, ?3, 'failed', ?4, ?5, NULL, ?6, ?7, ?8, ?9, NULL, ?9, NULL)`,
      )
      .bind(id, site.id, site.customer_id, input.message ?? "", input.proposalId, sourceJson, input.author ?? null, reason, now),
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
