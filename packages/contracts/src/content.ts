import { z } from "zod";

import { CustomerKey, LaneId } from "./ingest";

/**
 * A content item: the thing a lane made, not the process that made it.
 *
 * A run says "the social cycle ran at 06:10 and failed". An item says "this post, with this
 * caption and this picture, went to Facebook on 4 December" or "this newsletter is composed in
 * HubSpot and nobody has sent it". The interface is built on items; runs are the activity log.
 *
 * States are facts the source records, never a judgement on quality:
 * - published:   it is out, and `linkUrl` points at it when the source knows where
 * - ready:       made and waiting for its slot (a rendered post not yet published)
 * - approved:    the gate passed it; nothing has been made from it yet
 * - in_progress: being made now
 * - needs_you:   a person must act; `reason` says why and `actionUrl` says where
 * - failed:      it was attempted and did not happen; `reason` is the source's own words
 * - unsent:      a draft whose week has passed without anyone sending it
 */
export const ItemState = z.enum(["published", "ready", "approved", "in_progress", "needs_you", "failed", "unsent", "expired"]);
export type ItemState = z.infer<typeof ItemState>;

export const ItemKind = z.enum(["social_post", "article", "newsletter", "page_change"]);
export type ItemKind = z.infer<typeof ItemKind>;

export const ContentItem = z.object({
  sourceRef: z.string().min(1).max(500),
  lane: LaneId,
  kind: ItemKind,
  customerKey: CustomerKey,
  state: ItemState,
  title: z.string().max(500).nullish(),
  body: z.string().max(6000).nullish(),
  /** Public URL of the picture or video, when the source serves one. */
  mediaUrl: z.string().url().max(2000).nullish(),
  mediaKind: z.enum(["image", "video"]).nullish(),
  /** Where the published thing lives. */
  linkUrl: z.string().url().max(2000).nullish(),
  /** HTTP status of a HEAD without redirects on `linkUrl`; a fact, not a verdict. */
  linkStatus: z.number().int().min(100).max(599).nullish(),
  linkLocation: z.string().max(2000).nullish(),
  /** Where a person acts on it (the HubSpot draft, for instance). */
  actionUrl: z.string().url().max(2000).nullish(),
  reason: z.string().max(4000).nullish(),
  channel: z.string().max(60).nullish(),
  locale: z.string().max(20).nullish(),
  /** When it was published, or made, or last changed: the moment the state describes. */
  happenedAt: z.string().datetime().nullish(),
  /** Small facts worth showing (what a newsletter used, an Instagram error). */
  notes: z.array(z.string().max(500)).max(20).default([]),
  /** The content hash of the exact artifact the owner sees, when the source names one. */
  contentHash: z.string().max(200).nullish(),
  /** The artifact revision the owner sees; an edited artifact increments it. */
  contentRevision: z.number().int().min(1).nullish(),
  /** Whether approving this exact version publishes it, according to the source's own policy. */
  contentPublish: z.boolean().nullish(),
  /** Stable id of the source artifact this item is, when the source names one (a draft id). */
  externalId: z.string().max(200).nullish(),
  /** The artifact's own updated-at the source observed; owner actions bind to this exact version. */
  externalUpdatedAt: z.string().datetime().nullish(),
  /** Groups sibling options of one issue so they show as one card. */
  groupKey: z.string().max(200).nullish(),
  /** A reader-facing preview or preheader the source wrote, when it has one. */
  previewText: z.string().max(1000).nullish(),
  /** Source-reported publish time; present only when the source reports the item published. */
  publishedAt: z.string().datetime().nullish(),
});
export type ContentItem = z.infer<typeof ContentItem>;
export type ContentItemDraft = z.input<typeof ContentItem>;

export const ITEM_BATCH = 300;

export const ItemsBody = z.object({
  source: z.string().min(1).max(100),
  items: z.array(ContentItem).max(ITEM_BATCH),
});
export type ItemsBody = z.infer<typeof ItemsBody>;
