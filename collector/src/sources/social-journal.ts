import type { RunDraft } from "@platform/contracts/ingest";

import { readJournal, type JournalEntry } from "../journal";
import type { Source } from "../index.helpers";

export type TenantBlock = {
  tenant: string;
  status: RunDraft["status"];
  startedAt: string | null;
  finishedAt: string | null;
  summary: string | null;
  errorCode: string | null;
  errorDetail: string | null;
};

const EXIT = /^(\S+): exit (\d+)$/;
const NOT_DUE = /^(\S+): (\d+)\/(\d+) this week, not due$/;
const DUE = /^(\S+): (\d+)\/(\d+) this week, due$/;
/**
 * The cycle refuses to post when it cannot count the week's posts, and calls that "skipped".
 * It is recorded as a failure with a dependency code: the customer paid for a post this week
 * and the lane produced none, which is exactly the thing this ledger exists to show.
 */
const NO_COUNT = /^(\S+): cannot count this week's posts \((.*)\), skipped$/;

function isoFromMicros(value: string | undefined): string | null {
  if (!value) return null;
  const micros = Number(value);
  if (!Number.isFinite(micros)) return null;
  return new Date(micros / 1000).toISOString();
}

/**
 * The refusal a cycle printed for the tenant that is about to exit non-zero.
 *
 * The cycle logs one JSON object per stage across several journal lines, and each top-level
 * object starts with a line whose first character is `{`. The last such object before the
 * exit line belongs to that tenant. If none parses, the raw lines are kept as the detail so
 * nothing is dropped.
 */
export function errorFromLines(lines: string[]): { code: string | null; detail: string | null } {
  const text = lines.join("\n").trim();
  let parsed: Record<string, unknown> | null = null;
  try {
    parsed = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return { code: null, detail: text.slice(0, 4000) || null };
  }
  const post = (parsed.post as Record<string, unknown> | undefined) ?? parsed;
  const detail = post.detail;
  return {
    code: typeof post.code === "string" ? post.code : null,
    detail: typeof detail === "string" ? detail.slice(0, 4000) : detail ? JSON.stringify(detail).slice(0, 4000) : null,
  };
}

/**
 * Parse one cycle's journal entries into a result per tenant.
 *
 * A change in the cycle's output format must show up as an `unknown` run with the tail of the
 * cycle, never as silence: the social cycle is under active development by another agent.
 */
export function parseCycle(entries: JournalEntry[]): { results: TenantBlock[]; unreadable: string | null } {
  const results: TenantBlock[] = [];
  const ordered = [...entries].sort(
    (left, right) => Number(left.__REALTIME_TIMESTAMP ?? 0) - Number(right.__REALTIME_TIMESTAMP ?? 0),
  );

  let block: string[] = [];
  for (const entry of ordered) {
    const message = typeof entry.MESSAGE === "string" ? entry.MESSAGE : "";
    const trimmed = message.trim();
    const at = isoFromMicros(entry.__REALTIME_TIMESTAMP);

    const exit = EXIT.exec(trimmed);
    if (exit) {
      const tenant = exit[1]!;
      const code = Number(exit[2]);
      const failure = code === 0 ? { code: null, detail: null } : errorFromLines(block);
      results.push({
        tenant,
        status: code === 0 ? "succeeded" : "failed",
        startedAt: null,
        finishedAt: at,
        summary:
          code === 0
            ? null
            : (failure.code ??
              failure.detail?.split("\n").map((line) => line.trim()).find((line) => line.length > 0)?.slice(0, 120) ??
              `exit ${code}`),
        errorCode: failure.code,
        errorDetail: failure.detail,
      });
      block = [];
      continue;
    }

    const notDue = NOT_DUE.exec(trimmed);
    if (notDue) {
      results.push({
        tenant: notDue[1]!,
        status: "skipped",
        startedAt: null,
        finishedAt: at,
        summary: `${notDue[2]}/${notDue[3]} this week, not due`,
        errorCode: null,
        errorDetail: null,
      });
      block = [];
      continue;
    }

    const due = DUE.exec(trimmed);
    if (due) {
      // Progress: the tenant is due and its work follows on the next lines.
      block = [];
      continue;
    }

    const noCount = NO_COUNT.exec(trimmed);
    if (noCount) {
      results.push({
        tenant: noCount[1]!,
        status: "failed",
        startedAt: null,
        finishedAt: at,
        summary: "could not count this week's posts, so nothing was posted",
        errorCode: "CICERO_UNAVAILABLE",
        errorDetail: noCount[2]!.slice(0, 4000),
      });
      block = [];
      continue;
    }

    // A top-level JSON object starts on a line that begins with "{". Everything after it
    // belongs to that object until the next one starts or a tenant line closes it.
    if (trimmed.startsWith("{")) {
      block = [message];
      continue;
    }
    if (block.length > 0) {
      block.push(message);
      if (block.length > 400) block.shift();
    }
  }

  const unreadable =
    results.length === 0 && ordered.length > 0
      ? ordered
          .slice(-40)
          .map((entry) => entry.MESSAGE)
          .filter((message): message is string => typeof message === "string")
          .join("\n")
          .slice(0, 20000)
      : null;

  return { results, unreadable };
}

export function socialJournalSource(unit: string): Source {
  return {
    name: "journal:social-cycle",
    async collect(since: Date): Promise<RunDraft[]> {
      const entries = await readJournal(unit, since);
      const byInvocation = new Map<string, JournalEntry[]>();
      for (const entry of entries) {
        const invocation = entry._SYSTEMD_INVOCATION_ID ?? "unknown-invocation";
        const bucket = byInvocation.get(invocation);
        if (bucket) bucket.push(entry);
        else byInvocation.set(invocation, [entry]);
      }

      const runs: RunDraft[] = [];
      for (const [invocation, cycleEntries] of byInvocation) {
        const { results, unreadable } = parseCycle(cycleEntries);
        const startedAt = cycleEntries.length > 0 ? isoFromMicros(cycleEntries[0]?.__REALTIME_TIMESTAMP) : null;

        if (results.length === 0) {
          runs.push({
            sourceRef: `${invocation}:unreadable`,
            lane: "social",
            customerKey: { system: "cicero_brand", value: "unreadable" },
            stage: "cycle",
            status: "unknown",
            startedAt,
            finishedAt: null,
            trigger: "schedule",
            summary: "a social cycle produced no result this collector could read",
            raw: unreadable ?? "the cycle produced no output",
          });
          continue;
        }

        for (const result of results) {
          runs.push({
            sourceRef: `${invocation}:${result.tenant}`,
            lane: "social",
            customerKey: { system: "cicero_brand", value: result.tenant },
            stage: "cycle",
            status: result.status,
            startedAt: result.startedAt ?? startedAt,
            finishedAt: result.finishedAt,
            trigger: "schedule",
            summary: result.summary,
            errorCode: result.errorCode,
            errorDetail: result.errorDetail,
          });
        }
      }
      return runs;
    },
  };
}
