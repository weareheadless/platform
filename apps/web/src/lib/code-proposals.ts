/**
 * A proposed change to a site's source: the branch, the edits, the sketch, and who proposed it.
 *
 * The pull request is where the change is reviewed and merged; this row is what the dashboard
 * can show without calling GitHub on every render, and it is the record of what the owner was
 * offered. A proposal never changes the site by itself: the release stays a person's act.
 *
 * A change made in the workspace also carries the **revision** it was prepared as (see
 * `preview-revision.ts`): the site's own source, served by its own runtime, which is what the
 * design window draws. The sketch below it is the older approximation, kept and labelled for the
 * case where a revision cannot be prepared.
 */
import type { D1Database } from "./d1";

import { readPreview, type PreviewPatch } from "./code-preview";
import { readRevision, type PreviewRevision } from "./preview-revision";
import { startReviewBuild } from "./site-agent-api";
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
  preview: PreviewPatch | null;
  /** The real revision of the site's source, when one was prepared. */
  revision: PreviewRevision | null;
  /**
   * The revision that was committed to a branch, so a release can build exactly it.
   *
   * A prepared revision lives on the preview host; releasing it means committing its snapshot
   * somewhere the site's own workflow can build. These four are that commit. `staged_revision`
   * naming `revision.identity` is what makes a press exact — a row whose newer edit was prepared
   * after the stage has a different revision, and its stage is stale, not current.
   */
  staged: { branch: string; revision: string; sha: string; tree: string; at: string } | null;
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
  staged_branch: string | null;
  staged_revision: string | null;
  staged_sha: string | null;
  staged_tree: string | null;
  staged_at: string | null;
};

/** The one column both the sketch and the revision live in, as a shape this file writes. */
function record(preview: PreviewPatch | null, revision: PreviewRevision | null): string | null {
  if (!preview && !revision) return null;
  return JSON.stringify({ ...(preview ?? {}), ...(revision ? { revision } : {}) });
}

function show(row: Row): CodeProposal {
  let stored: Record<string, unknown> | null = null;
  try {
    stored = row.preview_json ? (JSON.parse(row.preview_json) as Record<string, unknown>) : null;
  } catch {
    stored = null;
  }
  const revision = stored ? readRevision(stored.revision) : null;
  return {
    ...row,
    pull_request: Boolean(row.pull_request),
    files: JSON.parse(row.files_json) as ProposedFile[],
    /* Normalised on the way out as well as in: a row written before a swap that changed nothing
       stopped counting as a change is otherwise a preview that lands nowhere. */
    preview: stored ? readPreview(stored) : null,
    revision,
    staged:
      row.staged_branch && row.staged_revision && row.staged_sha && row.staged_tree && row.staged_at
        ? { branch: row.staged_branch, revision: row.staged_revision, sha: row.staged_sha, tree: row.staged_tree, at: row.staged_at }
        : null,
  };
}

export async function createProposal(
  database: D1Database,
  input: Omit<CodeProposal, "id" | "status" | "created_at" | "revision" | "staged"> & { id?: string; revision?: PreviewRevision | null },
): Promise<CodeProposal> {
  const id = input.id ?? crypto.randomUUID();
  const created_at = nowIso();
  const revision = input.revision ?? null;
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
      record(input.preview, revision),
      input.author,
      created_at,
    )
    .run();
  return { ...input, id, revision, staged: null, status: "proposed", created_at };
}

/**
 * Point an existing change at what has been prepared since it was recorded.
 *
 * A revision is prepared after the turn that made the change, so the row is written before its
 * revision is ready. Re-recording the same change (the turn asked to look again leaves the same
 * working copy) refreshes this one column rather than adding a second row for one change.
 */
export async function setProposalRevision(
  database: D1Database,
  id: string,
  preview: PreviewPatch | null,
  revision: PreviewRevision | null,
): Promise<void> {
  await database
    .prepare("UPDATE code_proposals SET preview_json = ?1 WHERE id = ?2")
    .bind(record(preview, revision), id)
    .run();
}

/**
 * Record that one revision of this change was committed to a branch a release can build.
 *
 * Stored apart from `branch`, which keeps its own meaning (the branch the turn's change was
 * proposed on, empty for a workspace edit). This is the stage: which revision, which commit, which
 * tree — the three things a press has to match for the release to be exactly what was looked at.
 */
export async function markStaged(
  database: D1Database,
  id: string,
  staged: { branch: string; revision: string; sha: string; tree: string; url?: string | null; pullRequest?: boolean },
): Promise<void> {
  await database
    .prepare(
      "UPDATE code_proposals SET staged_branch = ?1, staged_revision = ?2, staged_sha = ?3, staged_tree = ?4, staged_at = ?5, url = COALESCE(?6, url), pull_request = CASE WHEN ?7 IS NULL THEN pull_request ELSE ?7 END WHERE id = ?8",
    )
    .bind(
      staged.branch,
      staged.revision,
      staged.sha,
      staged.tree,
      nowIso(),
      staged.url ?? null,
      staged.pullRequest === undefined ? null : staged.pullRequest ? 1 : 0,
      id,
    )
    .run();
  /* The held review is a production build of exactly this commit and tree. Ask the workspace
     to prepare and build it once, in the background, as soon as it is staged; a view then only
     serves the finished build or its state. This is best effort: a workspace that is asleep or
     unreachable leaves the review's view to report the truth and start the build in the
     background itself, and never makes staging fail. */
  const row = await database.prepare("SELECT site_id FROM code_proposals WHERE id = ?1").bind(id).first<{ site_id: string }>();
  if (row?.site_id) {
    await startReviewBuild(database, row.site_id, {
      sha: staged.sha,
      tree: staged.tree,
      revision: staged.revision,
    });
  }
}

/**
 * The branch a release would build: the one this change was staged as, else the one its turn
 * proposed.
 *
 * The comparison is the point. A row keeps being the change while its revision moves; a stage made
 * for an older revision is not a stage of this one, and releasing it would publish source the page
 * is not showing. With no match there is no branch, so the button offered is "stage", not "release".
 */
export function releaseBranch(proposal: CodeProposal): string {
  if (proposal.staged && proposal.revision && proposal.staged.revision === proposal.revision.identity) return proposal.staged.branch;
  return proposal.branch ?? "";
}

export async function readProposal(database: D1Database, id: string): Promise<CodeProposal | null> {  const row = await first<Row>(database.prepare("SELECT * FROM code_proposals WHERE id = ?1").bind(id));
  return row ? show(row) : null;
}

/**
 * A proposed row is superseded when a newer row for the same site was released.
 *
 * Releasing changes only the released row's status; older proposed rows from the same site stay
 * in the table and would otherwise come back to the top of the list once the released one drops
 * out of the proposed query. A release on another site says nothing about this site's changes.
 * The tie-break on rowid keeps proposals written in the same millisecond in insertion order.
 */
const NOT_SUPERSEDED_BY_RELEASED = `NOT EXISTS (
  SELECT 1 FROM code_proposals released
  WHERE released.site_id = p.site_id
    AND released.status = 'released'
    AND (
      released.created_at > p.created_at
      OR (released.created_at = p.created_at AND released.rowid > p.rowid)
    )
)`;

/**
 * The change the owner's workspace is holding right now, if the last one recorded is still it.
 *
 * A workspace turn edits the checkout; the change it leaves is not a new proposal each time the
 * turn is asked to look at it. This is the row to refresh rather than a second copy of the same
 * change beside it in the list.
 */
export async function latestWorkspaceProposal(database: D1Database, siteId: string): Promise<CodeProposal | null> {
  const row = await database
    .prepare(
      `SELECT * FROM code_proposals p WHERE p.site_id = ?1 AND p.branch = '' AND p.status = 'proposed' AND ${NOT_SUPERSEDED_BY_RELEASED} ORDER BY p.created_at DESC, p.rowid DESC LIMIT 1`,
    )
    .bind(siteId)
    .first<Row>();
  return row ? show(row) : null;
}

/**
 * The newest change among these rows that the page can actually be shown with.
 *
 * A revision of the source is what the frame draws; a change carried only by a CSS rule is drawn
 * by its sketch; one that only moves something behind a click is neither, and opening the frame on
 * it would show the live page under a Preview flag — the thing the owner called broken. When none
 * can be drawn, the newest row is still the change being held.
 */
function offered(rows: Row[]): CodeProposal | null {
  const shown = rows.map(show);
  return shown.find((proposal) => proposal.revision || proposal.preview) ?? shown[0] ?? null;
}

/**
 * The change this customer is being offered right now, if any: what the frame opens on.
 *
 * A source change has no status of its own after the pull request is merged — nothing here sees
 * the merge — so an old proposal would otherwise open the editor on a sketch forever. Two weeks
 * is long enough to look at a change and short enough that the frame returns to the live site.
 *
 * Kept for callers that are about the customer rather than one site. The workspace reads the
 * site-scoped `latestProposalForSite` instead.
 */
export async function latestProposal(database: D1Database, customerId: string): Promise<CodeProposal | null> {
  const since = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000).toISOString();
  const { results } = await database
    .prepare(
      `SELECT * FROM code_proposals p WHERE p.customer_id = ?1 AND p.status = 'proposed' AND p.created_at > ?2 AND ${NOT_SUPERSEDED_BY_RELEASED} ORDER BY p.created_at DESC, p.rowid DESC LIMIT 8`,
    )
    .bind(customerId, since)
    .all<Row>();
  return offered(results ?? []);
}

/**
 * The change this site is being offered right now, if any.
 *
 * Scoped by site, not customer: one customer can have several sites, and a change proposed for
 * one of them is not the change waiting on another. The workspace and the publish press share
 * this choice (see `lib/site-review.ts`).
 */
export async function latestProposalForSite(database: D1Database, siteId: string): Promise<CodeProposal | null> {
  const since = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000).toISOString();
  const { results } = await database
    .prepare(
      `SELECT * FROM code_proposals p WHERE p.site_id = ?1 AND p.status = 'proposed' AND p.created_at > ?2 AND ${NOT_SUPERSEDED_BY_RELEASED} ORDER BY p.created_at DESC, p.rowid DESC LIMIT 8`,
    )
    .bind(siteId, since)
    .all<Row>();
  return offered(results ?? []);
}
