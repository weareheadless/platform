import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import type { ContentItemDraft } from "@platform/contracts/content";

/**
 * Cicero's own files, as content.
 *
 * - `social/publications/*.json`: a post that went out (or is scheduled), with its caption and
 *   the platform's post id.
 * - `social/renders/<id>/receipt.json`: what was rendered for it (the picture or the video).
 * - `social/posts/<slug>/post.json`: a post Cicero made that has not gone out yet.
 *
 * Media is served publicly by the box under `mediaBase/<brand>/<path>`; the item carries that
 * URL so the interface shows the actual picture. Nothing here is written back.
 */

type Publication = {
  idempotency_key?: string;
  render_id?: string;
  status?: string;
  provider_post_id?: string;
  media?: string;
  caption?: string;
  published_at?: string;
  scheduled_for?: string;
  instagram?: { error?: string; provider_post_id?: string } | null;
};

type Receipt = { image?: string; video?: string; subject?: string; channel?: string; locale?: string };

type MadePost = {
  status?: string;
  createdAt?: string;
  reason?: unknown;
  editorNote?: unknown;
  final?: { caption?: string } | null;
  renders?: { url?: string; index?: number }[];
  video?: { url?: string } | string | null;
};

const VIDEO = /\.(mp4|mov|webm)$/i;

export function normalizeCaption(caption: string | undefined | null): string {
  return (caption ?? "").replace(/\s+/g, " ").trim().toLowerCase();
}

function mediaUrl(mediaBase: string, brand: string, path: string | undefined): string | null {
  if (!path || !mediaBase) return null;
  if (/^https?:\/\//.test(path)) return path;
  return `${mediaBase.replace(/\/$/, "")}/${encodeURIComponent(brand)}/${path.replace(/^\/+/, "")}`;
}

export function publicationItem(
  brand: string,
  fileName: string,
  publication: Publication,
  receipt: Receipt | null,
  mediaBase: string,
): ContentItemDraft {
  const published = publication.status === "published";
  const path = receipt?.video ?? receipt?.image;
  const notes: string[] = [];
  if (publication.instagram?.error) notes.push(`Instagram did not take it: ${publication.instagram.error}`);
  if (publication.instagram?.provider_post_id) notes.push("Also on Instagram");

  return {
    sourceRef: `${brand}/${fileName}`,
    lane: "social",
    kind: "social_post",
    customerKey: { system: "cicero_brand", value: brand },
    state: published ? "published" : publication.status === "scheduled" ? "ready" : "failed",
    title: receipt?.subject?.slice(0, 500) ?? null,
    body: publication.caption?.slice(0, 6000) ?? null,
    mediaUrl: mediaUrl(mediaBase, brand, path),
    mediaKind: path ? (VIDEO.test(path) ? "video" : "image") : null,
    linkUrl: publication.provider_post_id ? `https://www.facebook.com/${publication.provider_post_id}` : null,
    reason: published || publication.status === "scheduled" ? null : `Cicero recorded status "${publication.status ?? "none"}"`,
    channel: receipt?.channel ?? "facebook_page",
    locale: receipt?.locale ?? null,
    happenedAt: toIso(publication.published_at ?? publication.scheduled_for),
    notes,
  };
}

export function madePostItem(brand: string, slug: string, post: MadePost): ContentItemDraft | null {
  const caption = post.final?.caption;
  const renders = (post.renders ?? []).filter((render) => render.url).sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
  const videoUrl = typeof post.video === "string" ? post.video : post.video?.url;
  const made = post.status === "made";
  const reason = typeof post.reason === "string" ? post.reason : null;
  const notes: string[] = [];
  if (renders.length > 1) notes.push(`${renders.length} frames (carousel)`);
  if (typeof post.editorNote === "string" && post.editorNote.trim()) notes.push(`Editor: ${post.editorNote.trim().slice(0, 400)}`);

  return {
    sourceRef: `${brand}/posts/${slug}`,
    lane: "social",
    kind: "social_post",
    customerKey: { system: "cicero_brand", value: brand },
    state: made ? "ready" : post.status === "refused" || post.status === "failed" ? "failed" : "in_progress",
    title: slug.replace(/^\d{4}-\d{2}-\d{2}-/, "").replace(/-/g, " ").slice(0, 200),
    body: caption?.slice(0, 6000) ?? null,
    mediaUrl: videoUrl && /^https?:/.test(videoUrl) ? videoUrl : renders[0]?.url ?? null,
    mediaKind: videoUrl && /^https?:/.test(videoUrl) ? "video" : renders[0]?.url ? "image" : null,
    reason: made ? null : reason,
    channel: "facebook_page",
    happenedAt: toIso(post.createdAt),
    notes,
  };
}

function toIso(value: string | undefined): string | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : new Date(parsed).toISOString();
}

async function readJson<T>(path: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as T;
  } catch {
    return null;
  }
}

async function list(path: string): Promise<string[]> {
  try {
    return await readdir(path);
  } catch {
    return [];
  }
}

export async function readCiceroContent(brandsDir: string, mediaBase: string, since: Date): Promise<ContentItemDraft[]> {
  const items: ContentItemDraft[] = [];
  for (const brand of await list(brandsDir)) {
    const social = join(brandsDir, brand, "social");
    const publishedCaptions = new Set<string>();

    for (const file of await list(join(social, "publications"))) {
      if (!file.endsWith(".json")) continue;
      const publication = await readJson<Publication>(join(social, "publications", file));
      if (!publication) continue;
      const at = Date.parse(publication.published_at ?? publication.scheduled_for ?? "");
      publishedCaptions.add(normalizeCaption(publication.caption));
      if (Number.isFinite(at) && at < since.getTime()) continue;
      const receipt = publication.render_id
        ? await readJson<Receipt>(join(social, "renders", publication.render_id, "receipt.json"))
        : null;
      items.push(publicationItem(brand, file, publication, receipt, mediaBase));
    }

    for (const slug of await list(join(social, "posts"))) {
      const post = await readJson<MadePost>(join(social, "posts", slug, "post.json"));
      if (!post) continue;
      // A made post that already went out is the publication above, not a second item.
      if (post.final?.caption && publishedCaptions.has(normalizeCaption(post.final.caption))) continue;
      const at = Date.parse(post.createdAt ?? "");
      if (Number.isFinite(at) && at < since.getTime()) continue;
      const item = madePostItem(brand, slug, post);
      if (item) items.push(item);
    }
  }
  return items;
}
