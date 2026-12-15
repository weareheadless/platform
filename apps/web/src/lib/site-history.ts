/**
 * What changed on a connected site, and one button per change to put it back.
 *
 * Two ledgers tell the owner's story. `site_writes` records every connector write: the fields it
 * changed, the values they held, and whether it published. `site_releases` records every source
 * release that went live, including a rollback of one. A release is not a connector write — the
 * connector cannot undo a repository build — so the history reads both, keeps them apart, and
 * never offers a release to the write undo.
 *
 * Undo used to read only the current turn's list, so a change made before that list existed had
 * no button at all. This reads the write ledger itself, groups the writes a turn made into one
 * entry, and says what each entry did.
 */
import type { D1Database } from "./d1";

import { all } from "./db";
import type { WriteRow } from "./site-undo";

export type HistoryEdit = { label: string; before: string; after: string };

export type HistoryChangeEntry = {
  kind: "change";
  /** The newest write in the entry. */
  at: string;
  author: string | null;
  /** The writes to reverse, in the order they were made. */
  ids: string[];
  /** What the assistant said it did, in its own sentence: how the owner thinks of the change. */
  title: string;
  edits: HistoryEdit[];
};

export type HistoryReleaseEntry = {
  kind: "release";
  /** The release row's own id; never a write id, and never passed to connector undo. */
  id: string;
  /** When the release finished (or was created, for an old row without a finish time). */
  at: string;
  author: string | null;
  /** A release has nothing the connector can put back. */
  ids: [];
  title: string;
  edits: [];
  /** A release publishes a change; a rollback restores one that already went live. */
  releaseKind: "release" | "rollback";
  /** The state shown beside the entry: published, or rolled back. */
  status: "published" | "rollback";
  /** The proposal this entry names, only when it exists on this site and customer. */
  proposalId: string | null;
  /** The exact stored review, only when it belongs to this site, customer and proposal. */
  reviewId: string | null;
  /** The review page to open, when the release names a valid proposal on this site. */
  href: string | null;
  /** For a rollback, the release it restored. */
  restores: string | null;
};

export type HistoryEntry = HistoryChangeEntry | HistoryReleaseEntry;

/** Fields the provider owns; they never show as a change the owner made. */
const SYSTEM = /^_|^(createdDate|updatedDate|lastPublishedDate|revision|owner|id)$/;

const show = (value: unknown): string => {
  if (value === undefined || value === null) return "";
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text.length > 160 ? `${text.slice(0, 157)}…` : text;
};

function parse(value: string | null): Record<string, unknown> | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** The first sentence of a reply, trimmed: the change in the words the owner already read. */
export function firstSentence(body: string): string {
  const line = body.replace(/\s+/g, " ").trim();
  const end = line.search(/(?<!\.)\.(\s|$)/);
  const text = end > 20 ? line.slice(0, end + 1) : line;
  return text.length > 160 ? `${text.slice(0, 157)}…` : text;
}

function target(target: string): string {
  const at = target.indexOf(":");
  return at > 0 ? target.slice(0, at) : target;
}

/** One row's effect, in the owner's words. */
export function describeWrite(row: WriteRow): HistoryEdit[] {
  const collection = target(row.target);
  const before = parse(row.before_json);
  const after = parse(row.after_json);
  if (row.kind === "cms-create") return [{ label: `New item in ${collection}`, before: "", after: after ? show(after.name ?? after.title ?? after.label ?? "added") : "added" }];
  if (!after) return [{ label: `${collection} item`, before: show(before), after: "removed" }];

  /* The ledger records what the call sent, so the fields it names are the change. A key the call
     did not send was not touched, however the full item before it looked. */
  const keys = Object.keys(after).filter((key) => !SYSTEM.test(key));
  const edits: HistoryEdit[] = [];
  for (const key of keys) {
    const was = before?.[key];
    const is = after[key];
    if (row.before_json && JSON.stringify(was) === JSON.stringify(is)) continue;
    // A publish is recorded as its own one-key marker.
    if (key === "published") {
      edits.push({ label: collection, before: was ? "published" : "not published", after: is ? "published" : "not published" });
      continue;
    }
    edits.push({ label: `${collection} · ${key}`, before: show(was), after: show(is) });
  }
  return edits;
}

function releaseTime(row: ReleaseRow): string {
  return row.finished_at ?? row.created_at;
}

function compareNewestFirst(a: HistoryEntry, b: HistoryEntry): number {
  const left = Date.parse(a.at);
  const right = Date.parse(b.at);
  const byTime = (Number.isNaN(right) ? 0 : right) - (Number.isNaN(left) ? 0 : left);
  if (byTime !== 0) return byTime;
  if (a.at !== b.at) return a.at < b.at ? 1 : -1;
  /* At the same instant a release is newer than a connector write: undoing the write afterwards
     could put old source or content back over the release, so never offer that stale undo. */
  if (a.kind !== b.kind) return a.kind === "release" ? -1 : 1;
  return 0;
}

type ReleaseRow = {
  id: string;
  proposal_id: string | null;
  restores: string | null;
  requested_by: string | null;
  created_at: string;
  finished_at: string | null;
  kind: string | null;
  proposal_title: string | null;
  proposal_customer_id: string | null;
  valid_review_id: string | null;
};

function showRelease(row: ReleaseRow): HistoryReleaseEntry {
  const releaseKind = row.kind === "rollback" ? "rollback" : "release";
  const proposalId = row.proposal_title !== null ? row.proposal_id : null;
  const reviewId = proposalId && row.valid_review_id ? row.valid_review_id : null;
  const customerId = proposalId ? row.proposal_customer_id : null;
  const href =
    proposalId && customerId
      ? `/c/${encodeURIComponent(customerId)}/preview/${encodeURIComponent(proposalId)}${reviewId ? `?r=${encodeURIComponent(reviewId)}` : ""}`
      : null;
  const title =
    row.proposal_title ??
    (releaseKind === "rollback" ? "Rolled back to an earlier release" : "A published change to your site");
  return {
    kind: "release",
    id: row.id,
    at: releaseTime(row),
    author: row.requested_by ?? null,
    ids: [],
    title,
    edits: [],
    releaseKind,
    status: releaseKind === "rollback" ? "rollback" : "published",
    proposalId,
    reviewId,
    href,
    restores: row.restores,
  };
}

/** The last changes on a site, newest first: connector writes and successful releases together. */
export async function readHistory(database: D1Database, siteId: string, limit = 20): Promise<HistoryEntry[]> {
  const rows = await all<WriteRow>(
    database
      .prepare("SELECT id, kind, target, before_json, after_json, published, created_at, author FROM site_writes WHERE site_id = ?1 ORDER BY created_at DESC, rowid DESC LIMIT 300")
      .bind(siteId),
  );
  const writes: HistoryChangeEntry[] = [];
  for (const row of rows) {
    const previous = writes.at(-1);
    const gap = previous ? Date.parse(previous.at) - Date.parse(row.created_at) : Infinity;
    const sameTurn = previous && gap >= 0 && gap < 180_000 && previous.author === (row.author ?? null);
    if (sameTurn) {
      previous.ids.push(row.id);
      // Rows come newest first inside a turn, so the edits are prepended to read in order.
      previous.edits.unshift(...describeWrite(row));
      continue;
    }
    writes.push({ kind: "change", at: row.created_at, author: row.author ?? null, ids: [row.id], title: "", edits: describeWrite(row) });
    if (writes.length >= 300) break;
  }

  /* The field names are precise, but the owner remembers the sentence the assistant said: "Put
     Riviera Maya under your name". Take it from the reply to that turn — the message that owns
     the writes when it knows them, otherwise the first reply shortly after them (turns made
     before messages carried that list). */
  if (writes.length) {
    const messages = await all<{ body: string; created_at: string; undo_writes: string | null }>(
      database
        .prepare("SELECT body, created_at, undo_writes FROM chat_messages WHERE site_id = ?1 AND role = 'assistant' ORDER BY created_at DESC LIMIT 200")
        .bind(siteId),
    );
    for (const entry of writes) {
      const owns = messages.find((message) => {
        if (!message.undo_writes) return false;
        try {
          const ids = JSON.parse(message.undo_writes) as unknown;
          return Array.isArray(ids) && ids.some((id) => typeof id === "string" && entry.ids.includes(id));
        } catch {
          return false;
        }
      });
      const spoken =
        owns ??
        messages.find((message) => {
          const gap = Date.parse(message.created_at) - Date.parse(entry.at);
          return gap >= 0 && gap < 10 * 60_000;
        });
      entry.title = spoken ? firstSentence(spoken.body) : entry.edits.map((edit) => edit.label).join(" · ");
      if (!entry.title) entry.title = "A change on your site";
    }
  }

  /* Releases are site-scoped twice over: the release belongs to this site, and the proposal/review
     joined for its title and link must belong to the same site and customer. A failed or in-flight
     release is not a change that went live, so it is not history. */
  const releases = await all<ReleaseRow>(
    database
      .prepare(
        `SELECT r.id, p.id AS proposal_id, r.restores, r.requested_by, r.created_at, r.finished_at, r.kind,
                p.message AS proposal_title, p.customer_id AS proposal_customer_id,
                sr.id AS valid_review_id
           FROM site_releases r
           JOIN sites st ON st.id = r.site_id
           LEFT JOIN site_reviews sr
             ON sr.id = r.review_id AND sr.site_id = r.site_id AND sr.customer_id = st.customer_id
            AND (r.proposal_id IS NULL OR sr.proposal_id = r.proposal_id)
           LEFT JOIN code_proposals p
             ON p.id = COALESCE(r.proposal_id, sr.proposal_id)
            AND p.site_id = r.site_id AND p.customer_id = st.customer_id
          WHERE r.site_id = ?1 AND r.state = 'succeeded'
          ORDER BY COALESCE(r.finished_at, r.created_at) DESC, r.rowid DESC
          LIMIT 300`,
      )
      .bind(siteId),
  );

  return [...writes, ...releases.map(showRelease)].sort(compareNewestFirst).slice(0, limit);
}

/**
 * The change to offer as "Undo last change": the most recent connector write, unless a release
 * finished after it. A release is not a connector write and cannot be reversed there; offering a
 * write from before the release would put stale content over the newly published source.
 */
export async function lastChange(database: D1Database, siteId: string): Promise<HistoryChangeEntry | null> {
  const [entry] = await readHistory(database, siteId, 1);
  return entry?.kind === "change" ? entry : null;
}
