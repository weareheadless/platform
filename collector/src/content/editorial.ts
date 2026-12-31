import { DatabaseSync } from "node:sqlite";

import type { ContentItemDraft, ItemState } from "@platform/contracts/content";

/**
 * Editorial's posts, as content: what the gate held and why, what it approved, what failed,
 * and the articles it published with their real URLs. Read-only.
 *
 * The text shown is the newest artifact revision in the post's first locale; a held post's
 * reason is the gate's own words from its newest `held` event, never a paraphrase.
 */

type PostRow = { id: string; tenant: string; state: string; brief: string; error: string; created_at: string; updated_at: string };
type ArtifactRow = {
  post_id: string;
  locale: string;
  revision: number;
  content_hash: string;
  status: string;
  doc: string;
};
type ReceiptRow = { post_id: string; locale: string; url: string; at: string };
type EventRow = { post_id: string; data: string };

type ArtifactDoc = {
  title?: string;
  dek?: string;
  excerpt?: string;
  slug?: string;
  social?: { headline?: string; caption?: string; subline?: string; channel?: string } | null;
};

const RUNNING = new Set(["planning", "researching", "drafting", "verifying", "publishing"]);

export function editorialState(state: string, format: string): ItemState | null {
  if (state === "published") return "published";
  if (state === "held") return "needs_you";
  if (state === "failed") return "failed";
  // An article awaiting its owner's approval is the owner's decision, not a finished draft.
  if (state === "awaiting_approval") return "needs_you";
  if (state === "ready") return format === "article" ? "ready" : "approved";
  // An approved idea nobody made in time: kept, no longer offered, restorable in editorial.
  if (state === "expired") return "expired";
  if (RUNNING.has(state)) return "in_progress";
  return null; // cancelled, or a state this reader does not know: not content
}

export function editorialItem(
  post: PostRow,
  artifact: ArtifactDoc | null,
  receipts: ReceiptRow[],
  heldReason: string | null,
  artifactMeta?: { contentHash?: string; revision?: number },
): ContentItemDraft | null {
  let brief: {
    format?: string;
    locales?: string[];
    policy?: { publish?: boolean };
    topic?: { notes?: string; angle?: string; primary_keyword?: string };
  } = {};
  try {
    brief = JSON.parse(post.brief) as typeof brief;
  } catch {
    // The state and tenant still describe the post.
  }
  const format = brief.format === "article" ? "article" : "social";
  const state = editorialState(post.state, format);
  if (!state) return null;

  // Newest receipt per locale; an earlier URL for the same locale is a superseded publication.
  const byLocale = new Map<string, ReceiptRow>();
  for (const receipt of receipts) {
    if (!/^https?:\/\//.test(receipt.url)) continue;
    const current = byLocale.get(receipt.locale);
    if (!current || current.at < receipt.at) byLocale.set(receipt.locale, receipt);
  }
  const firstLocale = brief.locales?.[0] ?? "en";
  const primary = byLocale.get(firstLocale) ?? [...byLocale.values()][0];
  const notes: string[] = [];
  for (const [locale, receipt] of byLocale) if (receipt !== primary) notes.push(`${locale}: ${receipt.url}`);
  const superseded = receipts.filter((receipt) => /^https?:/.test(receipt.url) && ![...byLocale.values()].some((kept) => kept.url === receipt.url));
  if (superseded.length) notes.push(`${superseded.length} earlier URL(s) for this post were replaced`);

  const title = artifact?.social?.headline || artifact?.title || brief.topic?.primary_keyword || brief.topic?.notes || null;
  const body =
    format === "social"
      ? artifact?.social?.caption || artifact?.dek || artifact?.excerpt || brief.topic?.angle || null
      : artifact?.dek || artifact?.excerpt || brief.topic?.angle || null;

  let reason: string | null = null;
  if (state === "needs_you") {
    reason = post.state === "held"
      ? `The editorial gate held it: ${heldReason ?? "no reason recorded"}`
      : "Written and verified; waiting for approval before it is published.";
  } else if (state === "failed") {
    reason = post.error?.trim() || "Editorial recorded a failure without a message.";
  }

  return {
    sourceRef: post.id,
    lane: format === "article" ? "articles" : "social",
    kind: format === "article" ? "article" : "social_post",
    customerKey: { system: "editorial_tenant", value: post.tenant },
    state,
    title: title?.slice(0, 500) ?? null,
    body: body?.slice(0, 6000) ?? null,
    linkUrl: primary?.url ?? null,
    reason: reason?.slice(0, 4000) ?? null,
    channel: format === "article" ? "blog" : artifact?.social?.channel ?? "facebook_page",
    locale: primary?.locale ?? firstLocale,
    happenedAt: toIso(state === "published" ? primary?.at ?? post.updated_at : post.updated_at),
    notes,
    contentHash: artifactMeta?.contentHash?.trim() || null,
    contentRevision: typeof artifactMeta?.revision === "number" ? artifactMeta.revision : null,
    contentPublish: typeof brief.policy?.publish === "boolean" ? brief.policy.publish : null,
  };
}

function toIso(value: string | undefined | null): string | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : new Date(parsed).toISOString();
}

export function readEditorialContent(path: string, since: Date): ContentItemDraft[] {
  let database: DatabaseSync;
  try {
    database = new DatabaseSync(path, { readOnly: true });
  } catch {
    return [];
  }
  try {
    const posts = database
      .prepare("SELECT id, tenant, state, brief, error, created_at, updated_at FROM posts WHERE updated_at >= ? ORDER BY updated_at")
      .all(since.toISOString()) as unknown as PostRow[];
    if (posts.length === 0) return [];
    const ids = posts.map((post) => post.id);
    const marks = ids.map(() => "?").join(",");
    const artifacts = database
      .prepare(`SELECT post_id, locale, revision, content_hash, status, doc FROM artifacts WHERE post_id IN (${marks}) ORDER BY revision`)
      .all(...ids) as unknown as ArtifactRow[];
    const receipts = database
      .prepare(`SELECT post_id, locale, url, at FROM receipts WHERE post_id IN (${marks})`)
      .all(...ids) as unknown as ReceiptRow[];
    const held = database
      .prepare(`SELECT post_id, data FROM events WHERE type = 'held' AND post_id IN (${marks}) ORDER BY id`)
      .all(...ids) as unknown as EventRow[];

    const items: ContentItemDraft[] = [];
    for (const post of posts) {
      let locales: string[] = [];
      try {
        locales = (JSON.parse(post.brief) as { locales?: string[] }).locales ?? [];
      } catch {
        locales = [];
      }
      const mine = artifacts.filter((row) => row.post_id === post.id);
      const preferred = mine.filter((row) => row.locale === (locales[0] ?? "en"));
      const newest = (preferred.length ? preferred : mine).at(-1);
      let doc: ArtifactDoc | null = null;
      try {
        doc = newest ? (JSON.parse(newest.doc) as ArtifactDoc) : null;
      } catch {
        doc = null;
      }
      const lastHeld = held.filter((row) => row.post_id === post.id).at(-1);
      let reason: string | null = null;
      try {
        reason = lastHeld ? ((JSON.parse(lastHeld.data) as { reason?: string }).reason ?? null) : null;
      } catch {
        reason = null;
      }
      const item = editorialItem(post, doc, receipts.filter((row) => row.post_id === post.id), reason, {
        contentHash: newest?.content_hash,
        revision: newest?.revision,
      });
      if (item) items.push(item);
    }
    return items;
  } finally {
    database.close();
  }
}
