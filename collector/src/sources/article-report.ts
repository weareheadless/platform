import { readFile } from "node:fs/promises";

import type { RunDraft, RunInput } from "@platform/contracts/ingest";

import type { Source } from "../index.helpers";
import { iso } from "../time";

type Report = {
  completed_at?: string;
  completion_status?: string;
  mode?: string;
  state?: string;
  editorial_outcome?: string;
  post_id?: string;
  error?: string;
  receipts?: { locale?: string; url?: string; external_id?: string; adapter?: string }[];
};

/**
 * The REAIupdate weekly article cron's report. One file, overwritten each run: the file is
 * the run, keyed on `completed_at` so a re-read updates the same row.
 */
export function reportRun(report: Report, customerKey: { system: string; value: string }): RunDraft {
  const status =
    report.completion_status === "success" ? "succeeded" : report.completion_status === "failed" ? "failed" : "unknown";
  const artifacts: RunDraft["artifacts"] = [];
  for (const receipt of report.receipts ?? []) {
    if (receipt.url) {
      artifacts.push({ kind: "url", label: receipt.locale ?? null, url: receipt.url, externalId: receipt.external_id ?? null });
    }
  }
  return {
    sourceRef: iso(report.completed_at) ?? new Date().toISOString(),
    lane: "articles",
    customerKey,
    stage: "cron",
    status: report.post_id ? status : "unknown",
    startedAt: iso(report.completed_at),
    finishedAt: iso(report.completed_at),
    trigger: "schedule",
    summary: [report.state, report.editorial_outcome].filter(Boolean).join(" · ").slice(0, 200) || null,
    ...(report.error ? { errorCode: "ARTICLE_CRON_FAILED", errorDetail: report.error.slice(0, 4000) } : {}),
    ...(report.post_id
      ? {}
      : { raw: JSON.stringify(report).slice(0, 20000) }),
    artifacts,
  };
}

export function articleReportSource(path: string, customerKeyExpression: string): Source {
  return {
    name: "reaiupdate:weekly-article",
    async collect(): Promise<RunDraft[]> {
      let raw: string;
      try {
        raw = await readFile(path, "utf8");
      } catch {
        return [];
      }
      const report = JSON.parse(raw) as Report;
      if (!report.completed_at && !report.completion_status) return [];
      if (!customerKeyExpression) {
        throw new Error("ARTICLE_REPORT_CUSTOMER_KEY is not set: the report names no customer of its own");
      }
      const [system, ...rest] = customerKeyExpression.split(":");
      const value = rest.join(":");
      if (!system || !value) throw new Error("ARTICLE_REPORT_CUSTOMER_KEY must be system:value");
      return [reportRun(report, { system, value })];
    },
  };
}
