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

export async function readItems(db: D1Database, filter: ItemFilter): Promise<Item[]> {
  const { sql, params } = where(filter);
  params.push(filter.limit, filter.offset ?? 0);
  const rows = await db
    .prepare(
      `SELECT i.id, i.customer_id AS customerId, c.name AS customerName, i.lane_id AS laneId, i.kind, i.state,
              i.title, i.body, i.media_url AS mediaUrl, i.media_kind AS mediaKind, i.link_url AS linkUrl,
              i.link_status AS linkStatus, i.link_location AS linkLocation, i.action_url AS actionUrl,
              i.reason, i.channel, i.locale, i.happened_at AS happenedAt, i.notes
         FROM items i LEFT JOIN customers c ON c.id = i.customer_id
         ${sql}
        ORDER BY ${filter.priority ? "CASE i.kind WHEN 'newsletter' THEN 0 WHEN 'article' THEN 1 WHEN 'page_change' THEN 2 ELSE 3 END," : ""}
                 COALESCE(i.happened_at, i.observed_at) DESC
        LIMIT ?${params.length - 1} OFFSET ?${params.length}`,
    )
    .bind(...params)
    .all<Omit<Item, "notes"> & { notes: string }>();
  return rows.results.map((row) => {
    let notes: string[] = [];
    try {
      notes = JSON.parse(row.notes) as string[];
    } catch {
      notes = [];
    }
    return { ...row, notes };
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
};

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
    return home ? `This URL now redirects to the homepage (${item.linkStatus}).` : `This URL now redirects to ${target} (${item.linkStatus}).`;
  }
  if (item.linkStatus >= 400) return `This URL answers ${item.linkStatus}.`;
  return null;
}
