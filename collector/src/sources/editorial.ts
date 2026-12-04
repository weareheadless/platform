import { DatabaseSync } from "node:sqlite";

import { RunInput, type RunDraft } from "@platform/contracts/ingest";

import type { Source } from "../index.helpers";
import { iso } from "../time";

/**
 * Editorial's own record, read read-only.
 *
 * Editorial is the gate for social and articles: a post's state is the gate's answer, and a
 * post that has not moved for `STALL_AFTER_H` is stalled even if its state says "drafting".
 * Two installs exist; each is its own source so the duplication stays visible as duplicated
 * history rather than being silently merged.
 */

export const STALL_AFTER_H = 2;

type PostRow = {
  id: string;
  tenant: string;
  state: string;
  brief: string;
  error: string;
  idempotency_key: string;
  created_at: string;
  updated_at: string;
};

const RUNNING_STATES = new Set(["planning", "researching", "drafting", "verifying", "publishing"]);

export function postRun(post: PostRow, now = Date.now()): RunDraft {
  let brief: {
    format?: string;
    topic?: { primary_keyword?: string };
    policy?: { publish?: boolean };
  } = {};
  try {
    brief = JSON.parse(post.brief) as typeof brief;
  } catch {
    // A brief that does not parse still has a state and a tenant; the run keeps going.
  }

  const lane = brief.format === "article" ? "articles" : "social";
  const stage = lane === "articles" ? "editorial" : "gate";
  const updated = Date.parse(post.updated_at);
  const stalled = Number.isFinite(updated) && now - updated > STALL_AFTER_H * 3_600_000;

  let status: RunInput["status"];
  switch (post.state) {
    case "published":
      status = "succeeded";
      break;
    case "ready":
      status = lane === "social" ? "succeeded" : "waiting_human";
      break;
    case "held":
      status = "waiting_human";
      break;
    case "failed":
      status = "failed";
      break;
    case "cancelled":
      status = "skipped";
      break;
    default:
      status = RUNNING_STATES.has(post.state) && stalled ? "stalled" : RUNNING_STATES.has(post.state) ? "running" : "unknown";
  }

  const summary = brief.topic?.primary_keyword?.trim() || post.idempotency_key || post.state;
  // The editorial row keeps its own last error; a failed post is useless without it.
  const errorText = (post.error ?? "").trim();

  return {
    sourceRef: post.id,
    lane,
    customerKey: { system: "editorial_tenant", value: post.tenant },
    stage,
    status,
    startedAt: iso(post.created_at),
    finishedAt: status === "running" || status === "stalled" ? null : iso(post.updated_at),
    trigger: "manual",
    summary: summary.slice(0, 200),
    ...(errorText ? { errorCode: "EDITORIAL_FAILED", errorDetail: errorText.slice(0, 4000) } : {}),
    ...(status === "unknown" ? { raw: JSON.stringify(post).slice(0, 20000) } : {}),
  };
}

type ReceiptRow = {
  post_id: string;
  locale: string;
  adapter: string;
  external_id: string;
  url: string;
};

/** Receipts are the published URLs; they become the run's artifacts. */
export function attachReceipts(runs: RunDraft[], receipts: ReceiptRow[]): RunDraft[] {
  const byRef = new Map(runs.map((run) => [run.sourceRef, run]));
  for (const receipt of receipts) {
    const run = byRef.get(receipt.post_id);
    if (!run) continue;
    if (receipt.url) {
      (run.artifacts ??= []).push({ kind: "url", label: receipt.locale, url: receipt.url, externalId: receipt.external_id || null });
    }
  }
  return runs;
}

export function readEditorial(path: string, since: Date): { posts: RunDraft[]; receipts: ReceiptRow[] } {
  // node:sqlite opens read-write by default; the query itself only reads, and the file is
  // owned by the editorial service, never written here.
  const database = new DatabaseSync(path, { readOnly: true });
  try {
    const sinceIso = since.toISOString();
    const posts = database
      .prepare(
        `SELECT id, tenant, state, brief, error, idempotency_key, created_at, updated_at
           FROM posts WHERE updated_at >= ? ORDER BY updated_at`,
      )
      .all(sinceIso) as unknown as PostRow[];
    const ids = posts.map((post) => post.id);
    let receipts: ReceiptRow[] = [];
    if (ids.length > 0) {
      const placeholders = ids.map(() => "?").join(",");
      receipts = database
        .prepare(`SELECT post_id, locale, adapter, external_id, url FROM receipts WHERE post_id IN (${placeholders})`)
        .all(...ids) as unknown as ReceiptRow[];
    }
    const runs = posts.map((post) => postRun(post));
    return { posts: attachReceipts(runs, receipts), receipts };
  } finally {
    database.close();
  }
}

export function editorialSource(name: string, path: string): Source {
  return {
    name,
    async collect(since: Date): Promise<RunInput[]> {
      // Parsed through the contract so defaults apply once, at the boundary.
      return readEditorial(path, since).posts.map((run) => RunInput.parse(run));
    },
  };
}
