/**
 * The rest of the business, at the top of every turn.
 *
 * The assistant edited a site while knowing only the site. The owner's own questions are wider —
 * "what should I do next", "how is the traffic", "what went out this week" — and the answers live
 * in the platform's records: the search board with its measured evidence, the analytics window,
 * and the content that has actually been delivered. The dashboard block already carries what is
 * waiting and what went out as posts; this adds the three things an owner would expect the person
 * who works on their site to have read before answering.
 *
 * Nothing here computes a number of its own. Every line is a record read just now, or a plain
 * statement that the record is missing or unreadable — never a filled-in estimate, and never a
 * failed read shown as a zero. The reads are bounded and cached upstream, so a slow search project
 * delays no turn: it is dropped, and the turn says it could not be read.
 */
import { listOpportunities, readAnalytics, type OpportunityRow, type SearchAnalytics } from "./crawlseo";
import { all } from "./db";
import type { D1Database } from "./d1";
import { timeAgo } from "./format";
import { PRIORITY_LABEL, priorityOf, sortOpportunities } from "./priority";
import { readBindings } from "./views";

export type SeoBrief = {
  /** The strongest rows, highest priority first. */
  rows: { title: string; priority: string; evidence: string }[];
  /** How the board divides up, for "what is in the queue". */
  now: number;
  next: number;
  open: number;
};

export type TrafficBrief = {
  sessions: number;
  sessionsDelta: number | null;
  clicks: number;
  impressions: number;
  topPage: { path: string; views: number } | null;
  topQuery: { query: string; clicks: number } | null;
  windowDays: number;
};

export type SocialBrief = { subject: string | null; kind: string; at: string | null }[];

export type BriefingFacts = {
  seo: SeoBrief | null;
  traffic: TrafficBrief | null;
  social: SocialBrief | null;
  /** Why a block is missing, in the owner's words, when the read failed rather than being absent. */
  missing: string[];
};

const BUDGET_MS = 4_000;
const MAX_ROWS = 4;

/** A read that never arrives must end the block, not the turn. */
async function within<T>(promise: Promise<T>, ms = BUDGET_MS): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`read took longer than ${ms} ms`)), ms)),
  ]);
}

/** The evidence line for one row: what was measured, or the plain truth that nothing was. */
export function evidenceLine(row: OpportunityRow): string {
  const measured = row.evidence;
  if (measured) {
    const position = measured.position === null ? "unranked" : `position ${measured.position.toFixed(1)}`;
    return `${measured.clicks.toLocaleString("en")} clicks from ${measured.impressions.toLocaleString("en")} impressions at ${position} for "${measured.query}" over ${measured.windowDays} days`;
  }
  if (row.evidenceClass === "technical") return "technical finding from the site's own markup; nothing in search measured for it";
  if (row.evidenceClass === "estimated") return "estimated from the site's structure; not measured in search";
  if (row.evidenceClass === "hypothesis") return "a hypothesis — nothing measured in search behind it";
  return "no evidence recorded";
}

/** The board's shape, from the page of rows it was read with. */
export function seoBrief(rows: OpportunityRow[], counts?: { byStatus?: Record<string, number> }): SeoBrief {
  const ranked = sortOpportunities(rows, "priority");
  const tally = { now: 0, next: 0, later: 0, unscored: 0 };
  for (const row of rows) tally[priorityOf(row)] += 1;
  return {
    rows: ranked.slice(0, MAX_ROWS).map((row) => ({ title: row.title, priority: PRIORITY_LABEL[priorityOf(row)], evidence: evidenceLine(row) })),
    now: tally.now,
    next: tally.next,
    open: counts?.byStatus ? Object.values(counts.byStatus).reduce((sum, value) => sum + value, 0) : rows.length,
  };
}

/** The analytics window, reduced to what a person asks about. */
export function trafficBrief(read: SearchAnalytics): TrafficBrief | null {
  const ga4 = read.ga4;
  if (ga4.status !== "available" || !ga4.data) return null;
  const week = ga4.data.current_week ?? {};
  const previous = ga4.data.previous_week ?? {};
  const gsc = read.gsc.totals ?? null;
  const sessions = week.sessions ?? 0;
  const delta =
    typeof week.sessions === "number" && typeof previous.sessions === "number" && previous.sessions > 0
      ? Math.round(((week.sessions - previous.sessions) / previous.sessions) * 100)
      : null;
  const topPage = ga4.data.top_pages?.[0] ?? null;
  const topQueryRow = gsc ? read.gsc.queries?.[0] ?? null : null;
  const start = read.requestedPeriod.startDate;
  const end = read.requestedPeriod.endDate;
  const windowDays = Math.max(1, Math.round((Date.parse(end) - Date.parse(start)) / 86_400_000) + 1);
  return {
    sessions,
    sessionsDelta: delta,
    clicks: gsc?.clicks ?? 0,
    impressions: gsc?.impressions ?? 0,
    topPage: topPage ? { path: topPage.path, views: topPage.views } : null,
    topQuery: topQueryRow?.query ? { query: topQueryRow.query, clicks: topQueryRow.clicks } : null,
    windowDays,
  };
}

/** The block the turn reads. Pure, so its wording is pinned by a test. */
export function briefingText(facts: BriefingFacts): string {
  const lines: string[] = [];
  if (facts.seo) {
    lines.push(
      facts.seo.rows.length
        ? `Search board (highest priority first): ${facts.seo.rows
            .map((row, index) => `${index + 1}) ${row.priority} — ${row.title}. Measured: ${row.evidence}.`)
            .join(" ")} ${facts.seo.now} now and ${facts.seo.next} next on the board, ${facts.seo.open} open in all.`
        : "Search board: nothing is open on it.",
    );
  } else if (facts.missing.includes("seo")) {
    lines.push("Search board: it could not be read just now. Say that rather than guessing what is on it.");
  } else {
    lines.push("Search board: no search project is connected to this account, so there is no board and no numbers.");
  }
  if (facts.traffic) {
    const delta =
      facts.traffic.sessionsDelta === null
        ? ""
        : facts.traffic.sessionsDelta === 0
          ? ", level with the week before"
          : `, ${facts.traffic.sessionsDelta > 0 ? "up" : "down"} ${Math.abs(facts.traffic.sessionsDelta)}% on the week before`;
    lines.push(
      `Traffic, last ${facts.traffic.windowDays} days: ${facts.traffic.sessions.toLocaleString("en")} sessions${delta}; ${facts.traffic.clicks.toLocaleString("en")} clicks from ${facts.traffic.impressions.toLocaleString("en")} impressions in search` +
        (facts.traffic.topPage ? `; busiest page ${facts.traffic.topPage.path} (${facts.traffic.topPage.views.toLocaleString("en")} views)` : "") +
        (facts.traffic.topQuery ? `; strongest query "${facts.traffic.topQuery.query}" (${facts.traffic.topQuery.clicks.toLocaleString("en")} clicks)` : "") +
        ".",
    );
  } else if (facts.missing.includes("traffic")) {
    lines.push("Traffic: the numbers could not be read just now. Offer to look again; never estimate them.");
  }
  if (facts.social) {
    lines.push(
      facts.social.length
        ? `Already sent out: ${facts.social.map((item) => `${item.kind === "social" ? "a social post" : item.kind}${item.subject ? ` — "${item.subject}"` : ""} ${timeAgo(item.at)}`).join("; ")}.`
        : "Already sent out: nothing has been delivered yet.",
    );
  } else if (facts.missing.includes("social")) {
    lines.push("Already sent out: the delivery record could not be read just now.");
  }
  if (!lines.length) return "";
  return `\n\nTHE REST OF THE BUSINESS AS THIS TURN STARTS\nRead just now, from the platform's own records. If the owner asks what to do next, what the numbers say or what has gone out, answer from these — do not invent a figure, and do not describe the site from memory.\n${lines.map((line) => `- ${line}`).join("\n")}`;
}

/** Read the briefing for one turn. Never throws: a missing block is said, not hidden. */
export async function readBriefing(database: D1Database, customerId: string): Promise<string> {
  const missing: string[] = [];
  const projectId = await readBindings(database, customerId)
    .then((bindings) => bindings.find((binding) => binding.system === "crawlseo_project")?.value ?? null)
    .catch(() => null);

  let seo: SeoBrief | null = null;
  let traffic: TrafficBrief | null = null;
  if (projectId) {
    const end = new Date();
    end.setUTCDate(end.getUTCDate() - 1);
    const start = new Date(end);
    start.setUTCDate(start.getUTCDate() - 27);
    const [board, analytics] = await Promise.allSettled([
      within(listOpportunities(projectId, { open: true, limit: 25 })),
      within(
        readAnalytics(projectId, {
          startDate: start.toISOString().slice(0, 10),
          endDate: end.toISOString().slice(0, 10),
        }),
      ),
    ]);
    if (board.status === "fulfilled") seo = seoBrief(board.value.items, board.value.counts);
    else {
      console.error(`[briefing] ${customerId} search board unreadable`, board.reason);
      missing.push("seo");
    }
    if (analytics.status === "fulfilled") traffic = trafficBrief(analytics.value);
    else {
      console.error(`[briefing] ${customerId} analytics unreadable`, analytics.reason);
      missing.push("traffic");
    }
  }

  let social: SocialBrief | null = null;
  try {
    const rows = await within(
      all<{ subject: string | null; content_kind: string; finished_at: string | null }>(
        database
          .prepare(
            `SELECT j.subject AS subject, j.content_kind AS content_kind, MAX(r.finished_at) AS finished_at
               FROM content_job_runs r
               JOIN content_jobs j ON j.id = r.job_id
              WHERE j.customer_id = ?1 AND r.outcome = 'succeeded'
              GROUP BY j.id
              ORDER BY finished_at DESC
              LIMIT 3`,
          )
          .bind(customerId),
      ),
    );
    social = rows.map((row) => ({ subject: row.subject, kind: row.content_kind, at: row.finished_at }));
  } catch (error) {
    console.error(`[briefing] ${customerId} social deliveries unreadable`, error);
    missing.push("social");
  }

  return briefingText({ seo, traffic, social, missing });
}
