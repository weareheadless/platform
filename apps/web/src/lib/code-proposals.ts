/**
 * A proposed change to a site's source: the branch, the edits, the sketch, and who proposed it.
 *
 * The pull request is where the change is reviewed and merged; this row is what the dashboard
 * can show without calling GitHub on every render, and it is the record of what the owner was
 * offered. A proposal never changes the site by itself: the release stays a person's act.
 */
import type { D1Database } from "./d1";

import { readPreview, type PreviewPatch } from "./code-preview";
import { first, nowIso } from "./db";

export type ProposedFile = { path: string; find: string; replace: string };

export type CodeProposal = {
  id: string;
  site_id: string;
  customer_id: string;
  /** One line, in the owner's words: what the change does. */
  message: string;
  branch: string;
  /** The pull request, or the comparison when the credential may not open one. */
  url: string;
  pull_request: boolean;
  files: ProposedFile[];
  /** The rendered sketch, when the model stated one. */
  preview: PreviewPatch | null;
  status: "proposed" | "released" | "withdrawn";
  author: string | null;
  created_at: string;
};

type Row = {
  id: string;
  site_id: string;
  customer_id: string;
  message: string;
  branch: string;
  url: string;
  pull_request: number;
  files_json: string;
  preview_json: string | null;
  status: CodeProposal["status"];
  author: string | null;
  created_at: string;
};

function show(row: Row): CodeProposal {
  return {
    ...row,
    pull_request: Boolean(row.pull_request),
    files: JSON.parse(row.files_json) as ProposedFile[],
    /* Normalised on the way out as well as in: a row written before a swap that changed nothing
       stopped counting as a change is otherwise a preview that lands nowhere. */
    preview: row.preview_json ? readPreview(JSON.parse(row.preview_json)) : null,
  };
}

export async function createProposal(
  database: D1Database,
  input: Omit<CodeProposal, "id" | "status" | "created_at"> & { id?: string },
): Promise<CodeProposal> {
  const id = input.id ?? crypto.randomUUID();
  const created_at = nowIso();
  await database
    .prepare(
      "INSERT INTO code_proposals (id, site_id, customer_id, message, branch, url, pull_request, files_json, preview_json, status, author, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 'proposed', ?10, ?11)",
    )
    .bind(
      id,
      input.site_id,
      input.customer_id,
      input.message,
      input.branch,
      input.url,
      input.pull_request ? 1 : 0,
      JSON.stringify(input.files),
      input.preview ? JSON.stringify(input.preview) : null,
      input.author,
      created_at,
    )
    .run();
  return { ...input, id, status: "proposed", created_at };
}

export async function readProposal(database: D1Database, id: string): Promise<CodeProposal | null> {
  const row = await first<Row>(database.prepare("SELECT * FROM code_proposals WHERE id = ?1").bind(id));
  return row ? show(row) : null;
}

/**
 * The change this customer is being offered right now, if any: what the frame opens on.
 *
 * A source change has no status of its own after the pull request is merged — nothing here sees
 * the merge — so an old proposal would otherwise open the editor on a sketch forever. Two weeks
 * is long enough to look at a change and short enough that the frame returns to the live site.
 */
/**
 * The change the owner's workspace is holding right now, if the last one recorded is still it.
 *
 * A workspace turn edits the checkout; the change it leaves is not a new proposal each time the
 * turn is asked to look at it. This is the row to refresh rather than a second copy of the same
 * change beside it in the list.
 */
export async function latestWorkspaceProposal(database: D1Database, siteId: string): Promise<CodeProposal | null> {
  const row = await database
    .prepare("SELECT * FROM code_proposals WHERE site_id = ?1 AND branch = '' AND status = 'proposed' ORDER BY created_at DESC LIMIT 1")
    .bind(siteId)
    .first<Row>();
  return row ? show(row) : null;
}

export async function latestProposal(database: D1Database, customerId: string): Promise<CodeProposal | null> {
  const since = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000).toISOString();
  const { results } = await database
    .prepare(
      "SELECT * FROM code_proposals WHERE customer_id = ?1 AND status = 'proposed' AND created_at > ?2 ORDER BY created_at DESC LIMIT 8",
    )
    .bind(customerId, since)
    .all<Row>();
  const shown = (results ?? []).map(show);
  /* The newest change the page can actually be shown with. A change carried by a CSS rule is
     drawn; one that only moves something behind a click is not, and opening the frame on it
     would show the live page under a Preview flag — the thing the owner called broken. */
  return shown.find((proposal) => proposal.preview) ?? shown[0] ?? null;
}
