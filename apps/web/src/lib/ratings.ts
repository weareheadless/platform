import type { D1Database } from "./d1";
import { all, first, nowIso } from "./db";
import type { ResearchFinding } from "./research";

/**
 * What the owner told us about each research finding. The store is the app's own table
 * (`research_ratings`, migration 0020): the engine is told best effort, but the owner's
 * decision is never lost waiting on it, and re-rating updates one row rather than stacking
 * a history.
 */

export type Rating = "relevant" | "ignored";

export type RatingRow = {
  findingId: string;
  rating: Rating;
  reason: string | null;
  updatedAt: string;
};

export function isRating(value: unknown): value is Rating {
  return value === "relevant" || value === "ignored";
}

export async function readRatings(database: D1Database, siteId: string): Promise<RatingRow[]> {
  return all<RatingRow>(
    database
      .prepare(
        `SELECT finding_id AS findingId, rating, reason, updated_at AS updatedAt
           FROM research_ratings WHERE site_id = ?1 ORDER BY updated_at DESC`,
      )
      .bind(siteId),
  );
}

export async function readRating(database: D1Database, siteId: string, findingId: string): Promise<RatingRow | null> {
  return first<RatingRow>(
    database
      .prepare(
        `SELECT finding_id AS findingId, rating, reason, updated_at AS updatedAt
           FROM research_ratings WHERE site_id = ?1 AND finding_id = ?2`,
      )
      .bind(siteId, findingId),
  );
}

/** Store the owner's judgement. One row per finding: rating again replaces the last. */
export async function saveRating(
  database: D1Database,
  siteId: string,
  findingId: string,
  rating: Rating,
  reason: string | null,
): Promise<RatingRow> {
  const now = nowIso();
  const cleanReason = reason?.trim() ? reason.trim().slice(0, 500) : null;
  await database
    .prepare(
      `INSERT INTO research_ratings (id, site_id, finding_id, rating, reason, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)
       ON CONFLICT (site_id, finding_id) DO UPDATE SET rating = excluded.rating, reason = excluded.reason, updated_at = excluded.updated_at`,
    )
    .bind(crypto.randomUUID(), siteId, findingId, rating, cleanReason, now)
    .run();
  return { findingId, rating, reason: cleanReason, updatedAt: now };
}

export type MattersPanel = { matters: string[]; ignored: string[] };

/**
 * "What we now know matters to you": the themes the owner marked relevant and the ones they
 * set aside, newest decision first. A rating for a finding not in this page's list is kept in
 * the store but cannot be named here, so it is left out rather than shown as an id.
 */
export function mattersPanel(ratings: RatingRow[], findings: ResearchFinding[]): MattersPanel {
  const byId = new Map(findings.map((finding) => [finding.id, finding] as const));
  const matters: string[] = [];
  const ignored: string[] = [];
  for (const row of ratings) {
    const finding = byId.get(row.findingId);
    if (!finding) continue;
    const label = finding.theme || finding.primaryQuery || finding.id;
    if (row.rating === "relevant") matters.push(label);
    else ignored.push(label);
  }
  return { matters, ignored };
}
