import type { D1Database, D1Value } from "./d1";

/** What the lanes made, read from `items`. Every screen that shows content reads it here. */

export type Item = {
  id: string;
  customerId: string | null;
  customerName: string | null;
  laneId: string;
  kind: string;
  state: string;
  title: string | null;
  body: string | null;
  mediaUrl: string | null;
  mediaKind: string | null;
  linkUrl: string | null;
  linkStatus: number | null;
  linkLocation: string | null;
  actionUrl: string | null;
  reason: string | null;
  channel: string | null;
  locale: string | null;
  happenedAt: string | null;
  notes: string[];
  /** Source identity (the collector's source name and that source's own reference). */
  source?: string;
  sourceRef?: string;
  /** The content hash and revision of the exact artifact the owner sees. */
  contentHash?: string | null;
  contentRevision?: number | null;
  /** Whether approving it publishes it (Editorial policy, or a publish content job). */
  contentPublish?: boolean | null;
  /** For a projected content-job item, the Editorial post the execution created. */
  editorialPostId?: string | null;
  /** The content-job run's recorded approval hash, when one was approved. */
  jobApprovalHash?: string | null;
  /** Source artifact id (a newsletter's HubSpot draft id, for example). */
  externalId?: string | null;
  /** The artifact's own updated-at the source observed, for exact-version binding. */
  externalUpdatedAt?: string | null;
  /** Groups sibling options of one issue into one card. */
  groupKey?: string | null;
  /** A reader-facing preview or preheader the source wrote. */
  previewText?: string | null;
  /** Source-reported publish time; present only when the source reports it published. */
  publishedAt?: string | null;
};

export type ItemFilter = {
  customerId: string | null;
  states?: string[];
  lane?: string;
  sinceIso?: string;
  limit: number;
  offset?: number;
  /** Unmapped items have no customer; the operator's all-customers view shows them, a customer never. */
  includeUnmapped?: boolean;
  /** Put what a person acts on once (a newsletter send, an article approval) before social posts. */
  priority?: boolean;
};

function where(filter: ItemFilter): { sql: string; params: D1Value[] } {
  const clauses: string[] = [];
  const params: D1Value[] = [];
  if (filter.customerId) {
    params.push(filter.customerId);
    clauses.push(`i.customer_id = ?${params.length}`);
  } else if (!filter.includeUnmapped) {
    clauses.push("i.customer_id IS NOT NULL");
  }
  if (filter.states?.length) {
    const marks = filter.states.map((state) => {
      params.push(state);
      return `?${params.length}`;
    });
    clauses.push(`i.state IN (${marks.join(",")})`);
  }
  if (filter.lane) {
    params.push(filter.lane);
    clauses.push(`i.lane_id = ?${params.length}`);
  }
  if (filter.sinceIso) {
    params.push(filter.sinceIso);
    clauses.push(`i.happened_at >= ?${params.length}`);
  }
  return { sql: clauses.length ? `WHERE ${clauses.join(" AND ")}` : "", params };
}

/** Today and Marketing must group the same drafts, excluding archived alternatives before limiting. */
export function readFeedItems(db: D1Database, customerId: string) {
  return readItems(db, { customerId, states: LIVE_STATES, limit: 60 });
}

export async function readItems(db: D1Database, filter: ItemFilter): Promise<Item[]> {
  const { sql, params } = where(filter);
  params.push(filter.limit, filter.offset ?? 0);
  const rows = await db
    .prepare(
      `SELECT i.id, i.customer_id AS customerId, c.name AS customerName, i.lane_id AS laneId, i.kind, i.state,
              i.title, i.body, i.media_url AS mediaUrl, i.media_kind AS mediaKind, i.link_url AS linkUrl,
              i.link_status AS linkStatus, i.link_location AS linkLocation, i.action_url AS actionUrl,
              i.reason, i.channel, i.locale, i.happened_at AS happenedAt, i.notes,
              i.source, i.source_ref AS sourceRef, i.content_hash AS contentHash,
              i.content_revision AS contentRevision, i.content_publish AS contentPublish,
              r.editorial_post_id AS editorialPostId, r.approval_hash AS jobApprovalHash,
              i.external_id AS externalId, i.external_updated_at AS externalUpdatedAt,
              i.group_key AS groupKey, i.preview_text AS previewText, i.published_at AS publishedAt
         FROM items i LEFT JOIN customers c ON c.id = i.customer_id
         LEFT JOIN content_job_runs r ON (i.source = 'platform:content-job' AND r.id = i.source_ref)
         ${sql}
        ORDER BY ${filter.priority ? "CASE i.kind WHEN 'newsletter' THEN 0 WHEN 'article' THEN 1 WHEN 'page_change' THEN 2 ELSE 3 END," : ""}
                 COALESCE(i.happened_at, i.observed_at) DESC
        LIMIT ?${params.length - 1} OFFSET ?${params.length}`,
    )
    .bind(...params)
    .all<Omit<Item, "notes" | "contentPublish"> & { notes: string; contentPublish: number | null }>();
  return rows.results.map((row) => {
    let notes: string[] = [];
    try {
      notes = JSON.parse(row.notes) as string[];
    } catch {
      notes = [];
    }
    return { ...row, notes, contentPublish: row.contentPublish == null ? null : row.contentPublish === 1 };
  });
}

export async function countItems(db: D1Database, filter: Omit<ItemFilter, "limit" | "offset">): Promise<Record<string, number>> {
  const { sql, params } = where({ ...filter, states: undefined, limit: 0 });
  const rows = await db
    .prepare(`SELECT i.state, COUNT(*) AS n FROM items i ${sql} GROUP BY i.state`)
    .bind(...params)
    .all<{ state: string; n: number }>();
  return Object.fromEntries(rows.results.map((row) => [row.state, row.n]));
}

export const STATE_LABEL: Record<string, string> = {
  published: "Published",
  ready: "Made, waiting to go out",
  approved: "Approved, not made yet",
  in_progress: "Being made",
  needs_you: "Needs you",
  failed: "Failed",
  unsent: "Never sent",
  expired: "Expired, never made",
};

/** Every state a person still acts on or reads; an expired idea is kept but no longer offered. */
export const LIVE_STATES = ["published", "ready", "approved", "in_progress", "needs_you", "failed", "unsent"];

export const LANE_LABEL: Record<string, string> = {
  website: "Website",
  social: "Social",
  articles: "Article",
  newsletter: "Newsletter",
};

/** A redirect or an error on a published URL is a fact the reader must see. */
export function linkProblem(item: Pick<Item, "linkStatus" | "linkLocation" | "linkUrl">): string | null {
  if (!item.linkStatus || !item.linkUrl) return null;
  if (item.linkStatus >= 300 && item.linkStatus < 400) {
    const target = item.linkLocation ?? "somewhere else";
    let home = false;
    try {
      const to = new URL(target, item.linkUrl);
      home = to.pathname === "/" || to.pathname === "";
    } catch {
      home = false;
    }
    return home
      ? "This link now sends readers to your homepage instead of here."
      : `This link now sends readers to another address: ${target}`;
  }
  if (item.linkStatus >= 400) return `This link is broken: readers see an error page (${item.linkStatus}).`;
  return null;
}

/** How many items of each kind sit in one state, for one customer or all of them. */
export async function countByKind(db: D1Database, customerId: string | null, state: string): Promise<Record<string, number>> {
  const { sql, params } = where({ customerId, states: [state], limit: 0 });
  const rows = await db
    .prepare(`SELECT i.kind, COUNT(*) AS n FROM items i ${sql} GROUP BY i.kind`)
    .bind(...params)
    .all<{ kind: string; n: number }>();
  return Object.fromEntries(rows.results.map((row) => [row.kind, row.n]));
}

/** Published items whose link no longer lands where it should (a redirect or an error). */
export async function readLinkProblems(db: D1Database, customerId: string | null): Promise<Item[]> {
  const items = await readItems(db, { customerId, states: ["published"], limit: 200 });
  return items.filter((item) => linkProblem(item) !== null);
}

/** For the operator: what is waiting on a person, customer by customer. */
export async function needsByCustomer(db: D1Database): Promise<{ customerId: string; name: string; needs: number; failed: number; published30d: number }[]> {
  const rows = await db
    .prepare(
      `SELECT c.id AS customerId, c.name,
              SUM(CASE WHEN i.state = 'needs_you' THEN 1 ELSE 0 END) AS needs,
              SUM(CASE WHEN i.state IN ('failed','unsent') THEN 1 ELSE 0 END) AS failed,
              SUM(CASE WHEN i.state = 'published' AND i.happened_at >= strftime('%Y-%m-%dT%H:%M:%SZ','now','-30 days') THEN 1 ELSE 0 END) AS published30d
         FROM customers c LEFT JOIN items i ON i.customer_id = c.id
        WHERE c.status != 'retired'
        GROUP BY c.id, c.name
        ORDER BY needs DESC, c.name`,
    )
    .all<{ customerId: string; name: string; needs: number | null; failed: number | null; published30d: number | null }>();
  return rows.results.map((row) => ({ ...row, needs: row.needs ?? 0, failed: row.failed ?? 0, published30d: row.published30d ?? 0 }));
}
