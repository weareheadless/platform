/**
 * What the dashboard holds, as the assistant sees it when the owner asks about it.
 *
 * The assistant used to know only the site it edits: its pages, its collections, the owner's
 * business record. An owner asking "what changed this week", "why is that post still waiting" or
 * "how is my traffic" got a guess or a change request. This is the other half of the answer: the
 * platform's own records for this account, read at the moment of the turn.
 *
 * The formatting is pure so the rules are pinned by tests; the reader does the cheap reads. A
 * value the records do not hold is named as missing rather than filled in — and a read that
 * failed is said to have failed, never shown as a quiet zero.
 */
import { trafficEvidence, windowsForRange, type DayWindow } from "./analytics-windows";
import { countItems, readItems } from "./content";
import type { SearchAnalytics } from "./crawlseo";
import { all } from "./db";
import type { D1Database } from "./d1";
import { timeAgo } from "./format";
import { scopedAnalytics, ScopedAnalyticsError } from "./scoped-analytics";
import { readAttention } from "./views";

type WindowTraffic = { clicks: number; impressions: number; sessions: number; observed: string | null };

export type DashboardTraffic =
  | ({ state: "read" } & WindowTraffic)
  | { state: "not-connected" }
  | { state: "unreadable" };

export type DashboardFacts = {
  /** Recorded exceptions, already in the owner's reading order. */
  attention: string[];
  /** The lane's last runs, newest first. */
  runs: { lane: string; status: string; summary: string | null; at: string | null }[];
  /** Item counts by state (published, ready, …). */
  counts: Record<string, number>;
  /** What is made and waiting to go out. */
  next: string[];
  /** What went out most recently. */
  recent: string[];
  /** Search and site traffic over the last four weeks, or why there are no numbers. */
  traffic: DashboardTraffic;
};

/** A read that never arrives is a failure to report, not a number to invent. */
async function withBudget<T>(promise: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`read took longer than ${ms} ms`)), ms)),
  ]);
}

/** The combined traffic total is reportable only when both sources cover the entire requested window. */
export function fullWindowTraffic(read: SearchAnalytics, window: DayWindow): WindowTraffic | null {
  if (read.requestedPeriod?.startDate !== window.start || read.requestedPeriod?.endDate !== window.end) return null;
  const { gsc, ga4 } = read;
  const { totals, coverage, daily } = trafficEvidence(read, window);
  if (!totals || coverage.recorded !== coverage.days) return null;
  const sessions = daily.reduce((sum, row) => sum + row.sessions, 0);
  return { clicks: totals.clicks, impressions: totals.impressions, sessions,
    observed: gsc.observedAt ?? ga4.observedAt };
}

async function readTraffic(database: D1Database, customerId: string, siteId?: string): Promise<DashboardTraffic> {
  if (!siteId) return { state: "unreadable" };
  const { current } = windowsForRange(28);
  try {
    // The same window the Analytics tab shows. Cached by the client, so a conversation costs one
    // measurement, not one per message — and it must never hold the turn open.
    const [analytics] = await withBudget(scopedAnalytics(database, customerId, siteId, current), 2_500);
    const traffic = fullWindowTraffic(analytics, current);
    return traffic ? { state: "read", ...traffic } : { state: "unreadable" };
  } catch (error) {
    if (error instanceof ScopedAnalyticsError && error.reason === "unmapped") return { state: "not-connected" };
    return { state: "unreadable" };
  }
}

/** Read the account's dashboard from the records the dashboard itself shows. */
export async function readDashboardFacts(database: D1Database, customerId: string, siteId?: string): Promise<DashboardFacts> {
  // D1 failures are not caught piecemeal: a block that says "nothing recorded" when the read
  // failed is a quiet lie, so the caller drops the whole block instead.
  const [attention, runs, counts, upcoming, published] = await Promise.all([
    readAttention(database, customerId),
    all<{ lane: string; status: string; summary: string | null; at: string | null }>(
      database
        .prepare(
          `SELECT lane_id AS lane, status, summary, COALESCE(started_at, observed_at) AS at
             FROM runs
            WHERE customer_id = ?1
            ORDER BY COALESCE(started_at, observed_at) DESC
            LIMIT 8`,
        )
        .bind(customerId),
    ),
    countItems(database, { customerId }),
    readItems(database, { customerId, states: ["ready", "in_progress"], limit: 4 }),
    readItems(database, { customerId, states: ["published"], limit: 3 }),
  ]);
  const traffic = await readTraffic(database, customerId, siteId);
  return {
    attention: attention.slice(0, 6).map((item) => item.text),
    runs: runs.map((run) => ({ ...run, at: run.at ?? null })),
    counts,
    next: upcoming.map((item) => item.title ?? item.kind).filter(Boolean),
    recent: published.map((item) => item.title ?? item.kind).filter(Boolean),
    traffic,
  };
}

const LISTS = (values: string[]) => values.map((value) => `"${value}"`).join(", ");
const NUMBER = (value: number) => value.toLocaleString("en");

/**
 * The block the assistant reads. It says what it is for, so the answer to "what changed?" is
 * this turn's records rather than a reconstruction from the conversation.
 */
export function dashboardSnapshot(facts: DashboardFacts): string {
  const lines: string[] = [];
  lines.push(facts.attention.length ? `Waiting on a person: ${facts.attention.join("; ")}.` : "Waiting on a person: nothing recorded.");
  lines.push(
    facts.runs.length
      ? `Recent runs: ${facts.runs.map((run) => `${run.lane} — ${run.status} ${timeAgo(run.at)}${run.summary ? ` (${run.summary})` : ""}`).join("; ")}.`
      : "Recent runs: none recorded.",
  );
  const published = facts.counts.published ?? 0;
  const waiting = facts.counts.ready ?? 0;
  lines.push(
    `Posts: ${published} published in total; ${waiting} made and waiting to go out.` +
      (facts.next.length ? ` Coming up: ${LISTS(facts.next)}.` : "") +
      (facts.recent.length ? ` Most recently out: ${LISTS(facts.recent)}.` : ""),
  );
  lines.push(
    facts.traffic.state === "read"
      ? `Traffic, last four weeks: ${NUMBER(facts.traffic.clicks)} clicks and ${NUMBER(facts.traffic.impressions)} impressions from search; ${NUMBER(facts.traffic.sessions)} sessions on the site` +
          (facts.traffic.observed ? ` (measured ${facts.traffic.observed}).` : ".")
      : facts.traffic.state === "not-connected"
        ? "Traffic: no search project is connected to this website, so there are no numbers."
        : "Traffic: the numbers could not be read just now. Say that, and offer to look again — never estimate them.",
  );
  return `
WHAT THE DASHBOARD HOLDS AS THIS TURN STARTS
These are the platform's own records, read just now — not a summary you may improve on. The owner may ask about any of it: what changed, why something is waiting, what a number means, what to do next. Answer from here and from the site you can read. If the answer is not here, say plainly that the record does not hold it. A question is a question: answer it, and change the site only when the owner asks for a change.
${lines.map((line) => `- ${line}`).join("\n")}`;
}
