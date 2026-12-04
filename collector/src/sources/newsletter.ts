import { DatabaseSync } from "node:sqlite";

import type { RunDraft, RunInput } from "@platform/contracts/ingest";

import type { Source } from "../index.helpers";
import { iso } from "../time";

type DraftRow = {
  newsletter_id: string;
  hubspot_email_id: string | null;
  master_email_id: string;
  status: string;
  attempts: number;
  last_error: string | null;
  created_at: string;
  updated_at: string;
};

/**
 * The newsletter composer's own store. A VERIFIED draft exists in HubSpot but has not been
 * sent: its correct status is "waiting for a person", not success and not failure.
 */
export function draftRun(row: DraftRow, portal: string): RunDraft {
  const status =
    row.status === "VERIFIED" ? "waiting_human" : row.status === "FAILED" ? "failed" : row.status === "DISCARDED" ? "skipped" : "unknown";
  const artifacts: RunDraft["artifacts"] = row.hubspot_email_id
    ? [
        {
          kind: "draft",
          label: row.newsletter_id,
          externalId: row.hubspot_email_id,
          url: portal
            ? `https://app.hubspot.com/email/${portal}/edit/${row.hubspot_email_id}/content`
            : null,
        },
      ]
    : [];
  return {
    sourceRef: row.newsletter_id,
    lane: "newsletter",
    customerKey: { system: "hubspot_portal", value: portal || "unknown" },
    stage: "draft",
    status,
    startedAt: iso(row.created_at),
    finishedAt: iso(row.updated_at),
    trigger: "schedule",
    summary: status === "waiting_human" ? "two drafts composed; a person sends one" : row.last_error ?? row.status,
    ...(row.last_error ? { errorCode: "NEWSLETTER_ERROR", errorDetail: row.last_error.slice(0, 4000) } : {}),
    artifacts,
  };
}

export function newsletterSource(path: string, portal: string): Source {
  return {
    name: "mcp:newsletter",
    async collect(): Promise<RunDraft[]> {
      let database: DatabaseSync;
      try {
        database = new DatabaseSync(path, { readOnly: true });
      } catch {
        return [];
      }
      try {
        const exists = database
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'hubspot_newsletter_drafts'")
          .get();
        if (!exists) return [];
        const rows = database
          .prepare(
            `SELECT newsletter_id, hubspot_email_id, master_email_id, status, attempts, last_error, created_at, updated_at
               FROM hubspot_newsletter_drafts ORDER BY created_at`,
          )
          .all() as unknown as DraftRow[];
        return rows.map((row) => draftRun(row, portal));
      } finally {
        database.close();
      }
    },
  };
}
