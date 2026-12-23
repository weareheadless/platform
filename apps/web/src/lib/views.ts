import type { D1Database } from "./d1";

/**
 * Read models. Every screen is a projection of `runs`, `bindings`, `customers` and the lane
 * configs; no screen keeps its own store and no number here is synthesised. A value the
 * ledger does not hold is `null`, and the interface renders it as unknown.
 */

function timeAgoShort(iso: string | null): string {
  if (!iso) return "unknown";
  const hours = (Date.now() - Date.parse(iso)) / 3_600_000;
  if (!Number.isFinite(hours)) return "unknown";
  if (hours < 1) return "under an hour";
  if (hours < 36) return `${Math.round(hours)} h`;
  return `${Math.round(hours / 24)} d`;
}

export type Lane = {
  id: string;
  name: string;
  description: string;
  staleAfterH: number;
  /** The stage that is this lane's own cycle; NULL means every run counts. */
  cycleStage: string | null;
};

export type LaneRow = Lane & {
  enabled: number | null;
  scheduleText: string | null;
  scheduleControlled: number | null;
  adapter: string | null;
  lastStatus: string | null;
  lastStartedAt: string | null;
  lastSummary: string | null;
  lastCustomerId: string | null;
  runs30d: number;
  failed30d: number;
  configured: boolean;
};

export type AttentionItem = {
  kind: "run" | "live" | "binding" | "unmapped" | "stale";
  tone: "error" | "warning" | "info";
  text: string;
  href: string;
};

export type CustomerSummary = {
  id: string;
  name: string;
  domain: string | null;
  runs30d: number;
  failed14d: number;
};

export async function readCustomers(db: D1Database): Promise<CustomerSummary[]> {
  const rows = await db
    .prepare(
      `SELECT c.id, c.name, c.domain,
              (SELECT COUNT(*) FROM runs r WHERE r.customer_id = c.id AND r.started_at >= strftime('%Y-%m-%dT%H:%M:%SZ','now','-30 days')) AS runs30d,
              (SELECT COUNT(*) FROM runs r WHERE r.customer_id = c.id AND r.status IN ('failed','stalled','unknown') AND r.started_at >= strftime('%Y-%m-%dT%H:%M:%SZ','now','-14 days')) AS failed14d
         FROM customers c
        WHERE c.status != 'retired'
        ORDER BY c.name`,
    )
    .all<CustomerSummary>();
  return rows.results;
}

export async function readCustomer(db: D1Database, id: string): Promise<CustomerSummary | null> {
  const customers = await readCustomers(db);
  return customers.find((customer) => customer.id === id) ?? null;
}

export async function readLanes(db: D1Database, customerId: string | null): Promise<LaneRow[]> {
  const lanes = await db
    .prepare("SELECT id, name, description, stale_after_h AS staleAfterH, cycle_stage AS cycleStage FROM lanes ORDER BY rowid")
    .all<Lane>();

  const results: LaneRow[] = [];
  for (const lane of lanes.results) {
    const config = customerId
      ? await db
          .prepare(
            "SELECT enabled, schedule_text, schedule_controlled, adapter FROM lane_configs WHERE customer_id = ?1 AND lane_id = ?2",
          )
          .bind(customerId, lane.id)
          .first<{ enabled: number; schedule_text: string | null; schedule_controlled: number; adapter: string | null }>()
      : null;

    // "All customers": the newest run of this lane across every customer. When the lane names
    // a cycle stage, the headline is the cycle — a failure there cannot be hidden by a newer
    // item that merely passed through another stage of the same lane.
    const scope = customerId ? "AND customer_id = ?1" : "";
    const params = customerId ? [customerId] : [];
    const cycle = lane.cycleStage ? `AND stage = '${lane.cycleStage.replace(/'/g, "''")}'` : "";
    const last = await db
      .prepare(
        `SELECT status, started_at AS startedAt, summary, customer_id AS customerId
           FROM runs WHERE lane_id = '${lane.id}' ${cycle} ${scope}
          ORDER BY COALESCE(started_at, observed_at) DESC LIMIT 1`,
      )
      .bind(...params)
      .first<{ status: string; startedAt: string | null; summary: string | null; customerId: string | null }>();
    const counts = await db
      .prepare(
        `SELECT COUNT(*) AS total, SUM(CASE WHEN status IN ('failed','stalled','unknown') THEN 1 ELSE 0 END) AS failed
           FROM runs WHERE lane_id = '${lane.id}' ${scope}
            AND started_at >= strftime('%Y-%m-%dT%H:%M:%SZ','now','-30 days')`,
      )
      .bind(...params)
      .first<{ total: number; failed: number | null }>();

    results.push({
      ...lane,
      enabled: config?.enabled ?? null,
      scheduleText: config?.schedule_text ?? null,
      scheduleControlled: config?.schedule_controlled ?? null,
      adapter: config?.adapter ?? null,
      lastStatus: last?.status ?? null,
      lastStartedAt: last?.startedAt ?? null,
      lastSummary: last?.summary ?? null,
      lastCustomerId: last?.customerId ?? null,
      runs30d: counts?.total ?? 0,
      failed30d: counts?.failed ?? 0,
      configured: Boolean(config),
    });
  }
  return results;
}

export async function readAttention(db: D1Database, customerId: string | null): Promise<AttentionItem[]> {
  const items: AttentionItem[] = [];
  const scope = customerId ? "AND r.customer_id = ?1" : "";
  const params = customerId ? [customerId] : [];

  // Failures, stalls and unreadable output are listed individually: each one is a different
  // thing to look at. "Waiting for a person" is grouped, because forty social posts waiting at
  // the gate is one fact about the gate, not forty tasks.
  const flagged = await db
    .prepare(
      `SELECT r.id, r.status, r.lane_id AS lane, r.stage, r.summary, r.error_code AS errorCode, r.customer_id AS customerId,
              c.name AS customerName, COALESCE(r.started_at, r.observed_at) AS at
         FROM runs r LEFT JOIN customers c ON c.id = r.customer_id
        WHERE r.status IN ('failed','stalled','unknown')
          AND COALESCE(r.started_at, r.observed_at) >= strftime('%Y-%m-%dT%H:%M:%SZ','now','-14 days') ${scope}
        ORDER BY COALESCE(r.started_at, r.observed_at) DESC LIMIT 20`,
    )
    .bind(...params)
    .all<{
      id: string;
      status: string;
      lane: string;
      stage: string;
      summary: string | null;
      errorCode: string | null;
      customerId: string | null;
      customerName: string | null;
      at: string;
    }>();

  for (const row of flagged.results) {
    const who = row.customerName ?? "Unmapped";
    const detail = row.errorCode ?? row.summary ?? row.stage;
    const label = row.status === "stalled" ? "started and stopped updating" : row.status === "unknown" ? "emitted output that could not be read" : "failed";
    items.push({
      kind: "run",
      tone: row.status === "unknown" ? "warning" : "error",
      text: `${who} · ${row.lane} ${label}: ${detail}`,
      href: row.customerId ? `/c/${row.customerId}/runs/${row.id}` : `/c/all/runs/${row.id}`,
    });
  }

  // A success whose every URL is a redirect to the site root: the run said it worked and
  // nothing is live there. This is the fact that the 2026-12-01 Susi report was missing.
  const dead = await db
    .prepare(
      `SELECT r.id, r.lane_id AS lane, r.customer_id AS customerId, c.name AS customerName,
              COUNT(a.url) AS urls, SUM(CASE WHEN a.live_status BETWEEN 300 AND 399
                AND (a.live_location LIKE '%/' OR a.live_location IS NULL) THEN 1 ELSE 0 END) AS redirected
         FROM runs r
         JOIN run_artifacts a ON a.run_id = r.id AND a.kind IN ('url','post','draft')
         LEFT JOIN customers c ON c.id = r.customer_id
        WHERE r.status = 'succeeded'
          AND COALESCE(r.started_at, r.observed_at) >= strftime('%Y-%m-%dT%H:%M:%SZ','now','-30 days') ${scope}
        GROUP BY r.id
       HAVING urls > 0 AND redirected = urls`,
    )
    .bind(...params)
    .all<{ id: string; lane: string; customerId: string | null; customerName: string | null; urls: number }>();

  for (const row of dead.results) {
    const who = row.customerName ?? "Unmapped";
    items.push({
      kind: "live",
      tone: "error",
      text: `${who} · ${row.lane}: reported success, but all ${row.urls} recorded URLs now redirect to the site root`,
      href: row.customerId ? `/c/${row.customerId}/runs/${row.id}` : `/c/all/runs/${row.id}`,
    });
  }

  const waiting = await db
    .prepare(
      `SELECT r.customer_id AS customerId, c.name AS customerName, r.lane_id AS lane, COUNT(*) AS n, MAX(COALESCE(r.started_at, r.observed_at)) AS at
         FROM runs r LEFT JOIN customers c ON c.id = r.customer_id
        WHERE r.status = 'waiting_human'
          AND COALESCE(r.started_at, r.observed_at) >= strftime('%Y-%m-%dT%H:%M:%SZ','now','-14 days') ${scope}
        GROUP BY r.customer_id, r.lane_id ORDER BY n DESC LIMIT 10`,
    )
    .bind(...params)
    .all<{ customerId: string | null; customerName: string | null; lane: string; n: number; at: string }>();

  for (const row of waiting.results) {
    const who = row.customerName ?? "Unmapped";
    items.push({
      kind: "run",
      tone: "info",
      text: `${who} · ${row.lane}: ${row.n} ${row.n === 1 ? "item is" : "items are"} waiting for a person (newest ${timeAgoShort(row.at)})`,
      href: row.customerId ? `/c/${row.customerId}/runs?status=waiting_human&lane=${row.lane}` : "/c/all/runs?status=waiting_human",
    });
  }

  // A binding warning is not a failure; it is a shape the interface must not hide: one
  // customer reached through two editorial tenants is two histories until they are merged.
  const ambiguous = await db
    .prepare(
      `SELECT b.customer_id AS customerId, c.name AS customerName, b.system, COUNT(*) AS n
         FROM bindings b JOIN customers c ON c.id = b.customer_id
        WHERE b.system IN ('editorial_tenant','cicero_brand')
        GROUP BY b.customer_id, b.system HAVING n > 1`,
    )
    .all<{ customerId: string; customerName: string; system: string; n: number }>();
  for (const row of ambiguous.results) {
    if (customerId && row.customerId !== customerId) continue;
    items.push({
      kind: "binding",
      tone: "info",
      text: `${row.customerName}: ${row.n} ${row.system} bindings — the history arrives from more than one name`,
      href: `/c/${row.customerId}/settings`,
    });
  }

  if (!customerId) {
    const unmapped = await db
      .prepare(
        `SELECT COUNT(*) AS n FROM runs
          WHERE customer_id IS NULL AND COALESCE(started_at, observed_at) >= strftime('%Y-%m-%dT%H:%M:%SZ','now','-14 days')`,
      )
      .first<{ n: number }>();
    if ((unmapped?.n ?? 0) > 0) {
      items.push({
        kind: "unmapped",
        tone: "warning",
        text: `${unmapped!.n} runs name a customer no binding claims`,
        href: "/c/all/runs?unmapped=1",
      });
    }
  }

  for (const lane of await readLanes(db, customerId)) {
    if (!lane.configured || !lane.lastStartedAt) continue;
    const ageHours = (Date.now() - Date.parse(lane.lastStartedAt)) / 3_600_000;
    if (ageHours > lane.staleAfterH) {
      const who = customerId ? "This customer" : "Every customer";
      items.push({
        kind: "stale",
        tone: "warning",
        text: `${who}: ${lane.name} has no run in ${Math.floor(ageHours)} h (expected within ${lane.staleAfterH} h)`,
        href: customerId ? `/c/${customerId}/runs?lane=${lane.id}` : "/c/all/runs",
      });
    }
  }

  return items;
}

export type RunRow = {
  id: string;
  lane: string;
  stage: string;
  status: string;
  startedAt: string | null;
  summary: string | null;
  errorCode: string | null;
  customerId: string | null;
  customerName: string | null;
  customerKey: string;
  source: string;
};

export async function readRuns(
  db: D1Database,
  filter: {
    customerId: string | null;
    lane?: string;
    stage?: string;
    status?: string;
    unmapped?: boolean;
    page: number;
    perPage: number;
  },
): Promise<{ rows: RunRow[]; total: number }> {
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (filter.customerId) {
    where.push(`r.customer_id = ?${params.length + 1}`);
    params.push(filter.customerId);
  } else if (filter.unmapped) {
    where.push("r.customer_id IS NULL");
  }
  if (filter.lane) {
    where.push(`r.lane_id = ?${params.length + 1}`);
    params.push(filter.lane);
  }
  if (filter.stage) {
    where.push(`r.stage = ?${params.length + 1}`);
    params.push(filter.stage);
  }
  if (filter.status) {
    where.push(`r.status = ?${params.length + 1}`);
    params.push(filter.status);
  }
  const clause = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
  const database = db;

  const total = await database.prepare(`SELECT COUNT(*) AS n FROM runs r ${clause}`).bind(...params).first<{ n: number }>();
  const rows = await database
    .prepare(
      `SELECT r.id, r.lane_id AS lane, r.stage, r.status, r.started_at AS startedAt, r.summary,
              r.error_code AS errorCode, r.customer_id AS customerId, c.name AS customerName,
              r.customer_key AS customerKey, r.source
         FROM runs r LEFT JOIN customers c ON c.id = r.customer_id ${clause}
        ORDER BY COALESCE(r.started_at, r.observed_at) DESC, r.id
        LIMIT ?${params.length + 1} OFFSET ?${params.length + 2}`,
    )
    .bind(...params, filter.perPage, (filter.page - 1) * filter.perPage)
    .all<RunRow>();

  return { rows: rows.results, total: total?.n ?? 0 };
}

export type RunDetail = RunRow & {
  finishedAt: string | null;
  trigger: string;
  errorDetail: string | null;
  costMicros: number | null;
  sourceRef: string;
  raw: string | null;
  observedAt: string;
  artifacts: {
    kind: string;
    label: string | null;
    url: string | null;
    externalId: string | null;
    liveStatus: number | null;
    liveLocation: string | null;
    checkedAt: string | null;
  }[];
};

export async function readRun(db: D1Database, id: string): Promise<RunDetail | null> {
  const row = await db
    .prepare(
      `SELECT r.id, r.lane_id AS lane, r.stage, r.status, r.started_at AS startedAt, r.finished_at AS finishedAt,
              r.trigger, r.summary, r.error_code AS errorCode, r.error_detail AS errorDetail, r.cost_micros AS costMicros,
              r.customer_id AS customerId, c.name AS customerName, r.customer_key AS customerKey, r.source,
              r.source_ref AS sourceRef, r.raw, r.observed_at AS observedAt
         FROM runs r LEFT JOIN customers c ON c.id = r.customer_id WHERE r.id = ?1`,
    )
    .bind(id)
    .first<Omit<RunDetail, "artifacts">>();
  if (!row) return null;
  const artifacts = await db
    .prepare(
      `SELECT kind, label, url, external_id AS externalId, live_status AS liveStatus,
              live_location AS liveLocation, checked_at AS checkedAt
         FROM run_artifacts WHERE run_id = ?1 ORDER BY kind, label`,
    )
    .bind(id)
    .all<RunDetail["artifacts"][number]>();
  return { ...row, artifacts: artifacts.results };
}

export async function readBindings(
  db: D1Database,
  customerId: string,
): Promise<{ system: string; value: string; note: string | null }[]> {
  const rows = await db
    .prepare("SELECT system, value, note FROM bindings WHERE customer_id = ?1 ORDER BY system, value")
    .bind(customerId)
    .all<{ system: string; value: string; note: string | null }>();
  return rows.results;
}

/**
 * The CrawlSEO site id mapped to one dashboard site. A customer may own several sites and the
 * mapping is per site: the `crawlseo_site` binding whose note is `site:<siteId>`. A legacy binding
 * with no note is accepted only when it is the customer's one `crawlseo_site` binding. Anything
 * else is no mapping, never a first pick.
 */
export function crawlseoSiteOf(
  bindings: { system: string; value: string; note: string | null }[],
  siteId: string | null | undefined,
): string | null {
  const sites = bindings.filter((binding) => binding.system === "crawlseo_site");
  const own = siteId ? sites.filter((binding) => binding.note === `site:${siteId}`) : [];
  if (own.length === 1) return own[0]!.value.trim() || null;
  if (own.length === 0 && sites.length === 1 && !sites[0]!.note) return sites[0]!.value.trim() || null;
  return null;
}

export async function readLastCollected(db: D1Database): Promise<string | null> {
  const row = await db.prepare("SELECT MAX(observed_at) AS at FROM runs").first<{ at: string | null }>();
  return row?.at ?? null;
}
