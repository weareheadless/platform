/**
 * The activity ledger, for the assistant to read.
 *
 * The opening snapshot says what the dashboard holds now. This is the deeper question: what
 * happened last month, which runs failed, what the article lane did on Tuesday. It reads the
 * same `runs` and `items` rows the Activity and Posts screens read — no summarising, no
 * re-deriving — and says so when a window holds nothing.
 *
 * The format is pure so the rules are pinned by tests; the reader is one bounded query each.
 */
import { all } from "./db";
import type { D1Database } from "./d1";
import { timeAgo } from "./format";

export const LEDGER_STATUSES = ["succeeded", "failed", "waiting_human", "running", "skipped", "stalled", "unknown"] as const;

export type LedgerQuery = { sinceDays: number; status: string | null; lane: string | null; limit: number };

/** What the model may ask for, defaulted and bounded — a tool call never picks its own limits. */
export function ledgerQuery(args: Record<string, unknown>): LedgerQuery {
  const days = typeof args.sinceDays === "number" && Number.isFinite(args.sinceDays) ? Math.trunc(args.sinceDays) : 14;
  const limit = typeof args.limit === "number" && Number.isFinite(args.limit) ? Math.trunc(args.limit) : 20;
  const status = typeof args.status === "string" && (LEDGER_STATUSES as readonly string[]).includes(args.status) ? args.status : null;
  const lane = typeof args.lane === "string" && /^[a-z][a-z0-9_-]{0,30}$/i.test(args.lane) ? args.lane : null;
  return { sinceDays: Math.min(90, Math.max(1, days)), status, lane, limit: Math.min(40, Math.max(1, limit)) };
}

export type LedgerRun = {
  lane: string;
  status: string;
  stage: string | null;
  summary: string | null;
  errorCode: string | null;
  errorDetail: string | null;
  at: string | null;
};

export type LedgerItem = { lane: string; state: string; title: string | null; at: string | null };

const clip = (value: string | null, max: number) => (value ? value.replace(/\s+/g, " ").trim().slice(0, max) : null);

/** The block the model reads: dated rows, and nothing it could mistake for a total. */
export function formatLedger(query: LedgerQuery, runs: LedgerRun[], items: LedgerItem[]): string {
  const window = `last ${query.sinceDays} ${query.sinceDays === 1 ? "day" : "days"}`;
  const filters = [query.lane ? `lane ${query.lane}` : null, query.status ? `status ${query.status}` : null].filter(Boolean).join(", ");
  const lines: string[] = [];
  lines.push(`ACTIVITY LEDGER — ${window}${filters ? `, ${filters}` : ""}`);
  if (!runs.length) {
    lines.push("No runs are recorded in that window.");
  } else {
    lines.push(`${runs.length} run${runs.length === 1 ? "" : "s"}, newest first:`);
    for (const run of runs) {
      const at = run.at ? `${run.at.slice(0, 16).replace("T", " ")} (${timeAgo(run.at)})` : "time not recorded";
      const summary = clip(run.summary, 160);
      const error = clip(run.errorDetail ?? run.errorCode, 200);
      lines.push(
        `- ${at} — ${run.lane}${run.stage ? ` / ${run.stage}` : ""} — ${run.status}${summary ? ` — "${summary}"` : ""}${error ? ` — error: ${error}` : ""}`,
      );
    }
  }
  if (items.length) {
    lines.push("Posts and entries in the same window:");
    for (const item of items) {
      lines.push(`- ${item.at ? item.at.slice(0, 10) : "date not recorded"} — ${item.lane} ${item.state}${item.title ? ` — "${clip(item.title, 120)}"` : ""}`);
    }
  }
  lines.push("This is every row in the window, not a count of something else. If what the owner asks is not here, say the record does not hold it.");
  return lines.join("\n");
}

export async function readLedger(database: D1Database, customerId: string, args: Record<string, unknown>): Promise<string> {
  const query = ledgerQuery(args);
  const since = new Date(Date.now() - query.sinceDays * 86_400_000).toISOString();
  const runs = await all<LedgerRun>(
    database
      .prepare(
        `SELECT lane_id AS lane, status, stage, summary, error_code AS errorCode, error_detail AS errorDetail,
                COALESCE(started_at, observed_at) AS at
           FROM runs
          WHERE customer_id = ?1 AND COALESCE(started_at, observed_at) >= ?2
            ${query.status ? "AND status = ?3" : ""}
            ${query.lane ? `AND lane_id = ?${query.status ? 4 : 3}` : ""}
          ORDER BY COALESCE(started_at, observed_at) DESC
          LIMIT ${query.limit}`,
      )
      .bind(...[customerId, since, query.status, query.lane].filter((value) => value !== null) as string[]),
  );
  const items = await all<LedgerItem>(
    database
      .prepare(
        `SELECT lane_id AS lane, state, title, COALESCE(happened_at, observed_at) AS at
           FROM items
          WHERE customer_id = ?1 AND COALESCE(happened_at, observed_at) >= ?2
          ORDER BY COALESCE(happened_at, observed_at) DESC
          LIMIT 10`,
      )
      .bind(customerId, since),
  );
  return formatLedger(query, runs, items);
}

/** The tool the model is offered. Kept beside the reader so the two cannot drift. */
export const LEDGER_TOOL = {
  type: "function" as const,
  function: {
    name: "ledger_read",
    description:
      "Read the account's activity ledger: the runs the channels made, what each returned or failed with, and the posts and entries in the same window. Use it when the owner asks what happened, why something failed or is waiting, or what was published — the opening snapshot only holds the latest of each. Read-only; it changes nothing.",
    parameters: {
      type: "object",
      properties: {
        sinceDays: { type: "integer", minimum: 1, maximum: 90, description: "How far back to read, in days. Defaults to 14." },
        status: { type: "string", enum: [...LEDGER_STATUSES], description: "Only runs in this state, such as failed or waiting_human." },
        lane: { type: "string", description: "Only this channel, such as article, guide, social or newsletter." },
        limit: { type: "integer", minimum: 1, maximum: 40, description: "How many runs. Defaults to 20." },
      },
    },
  },
};
