import type { PageQuery, WorkBrief } from "@platform/contracts/brief";

import type { Item } from "./content";
import type { OpportunityRow } from "./crawlseo";
import type { D1Database } from "./d1";
import { first } from "./db";
import { llmSession } from "./llm";
import { STATE_COPY, dayLabel, ideaEvidence, ideaStatus, laneName, plainReason } from "./plain";
import {
  editorialActionCommandId,
  editorialApprovedNotice,
  editorialFeedAction,
  editorialNotice,
  type EditorialActionKind,
  type EditorialApprovalRow,
  type EditorialDismissalRow,
} from "./editorial-feed";
import {
  newsletterCardModel,
  newsletterGroupKey,
  newsletterNotice,
  type NewsletterCard,
  type NewsletterPickRow,
} from "./newsletter-feed";
import { RESEARCH_TYPE_LABEL, type ResearchFinding } from "./research";
import type { Rating, RatingRow } from "./ratings";
import type { PublishEvent } from "./site-publish";
import type { FeedMessage } from "./submissions";

/**
 * The feed: one chronological stream of everything happening in a business, newest first.
 *
 * This module is pure assembly. It takes the records the screens already read — items, the
 * CrawlSEO board and briefs, research findings, the site's messages, what went live, and the
 * position numbers — and turns them into one list of `FeedEntry`, each with its own preview,
 * a "why" in one sentence, what happens if the owner acts, and the plain buttons to do it.
 *
 * It decides order and membership, never meaning: a title, a reason and a preview all come
 * from the record. A judgement ("this is relevant to you") is the owner's, stored by
 * `lib/ratings.ts`, and a summary of the week is the model's, from these facts only.
 */

export const FEED_FILTERS = [
  { id: "all", label: "All" },
  { id: "needs", label: "Needs you" },
  { id: "research", label: "Research" },
  { id: "published", label: "Published" },
  { id: "messages", label: "Messages" },
  { id: "numbers", label: "Numbers" },
] as const;

export type FeedFilter = (typeof FEED_FILTERS)[number]["id"];

export function isFeedFilter(value: string | undefined): value is FeedFilter {
  return FEED_FILTERS.some((entry) => entry.id === value);
}

export type FeedPreview = {
  kind: "social" | "article" | "newsletter" | "page-change" | "message" | "publish" | "numbers" | "research";
  title?: string | null;
  mediaUrl?: string | null;
  mediaKind?: string | null;
  lines?: string;
  before?: string | null;
  after?: string | null;
  from?: string;
  query?: string;
  position?: number | null;
  previousPosition?: number | null;
  impressions?: number;
  clicks?: number;
  collection?: string;
  action?: string;
  /** Research only: the pages the finding was built from, so the owner can check it. */
  sources?: { title: string | null; url: string; provider: string | null }[];
};

export type FeedAction = { label: string; href: string; external?: boolean; variant?: "primary" | "quiet" };

/** The owner's durable Editorial actions on this exact card: retry/cancel, or approve/cancel. */
export type FeedOwnerAction = {
  postId: string;
  reason: "held" | "awaiting_approval";
  contentHash: string | null;
  contentRevision: number | null;
  approvalPublishes: boolean | null;
  approvedHash: string | null;
  approvedAt: string | null;
  /** Editorial's read-back state after approval, or the content-job delivery approval. */
  approvedState: string | null;
  /** The platform's own record that the owner dropped this item. */
  dropped: {
    reason: string;
    at: string;
    resultCode: string;
    state: string | null;
  } | null;
  actions: { kind: EditorialActionKind; commandId: string }[];
};

/** One fact a decision can show, with the source that recorded it. */
export type FeedProof = { value: string; label: string; source?: string };

export type FeedEntry = {
  id: string;
  source: "item" | "research" | "message" | "publish" | "numbers";
  /** The moment the thing happened, ISO, for the one chronological order. */
  at: string;
  /** A decision: pinned on top of the feed and shown under "Needs you". */
  needsYou: boolean;
  /** How much a decision matters, so the pinned block is ordered by impact, not time. */
  impact: number;
  /** Which filters show it. "all" is on everything. */
  filters: FeedFilter[];
  title: string;
  /** Lane · state · day, or SEO · evidence · status: the one line above the title. */
  eyebrow?: string;
  why: string | null;
  what: string | null;
  /** Up to three measured facts. Never a fabricated metric. */
  proof?: FeedProof[];
  preview: FeedPreview;
  actions: FeedAction[];
  /** Controls offered only when this card is an Editorial post waiting on the owner. */
  ownerAction?: FeedOwnerAction | null;
  /** One week's newsletter drafts, grouped so the owner chooses between them on one card. */
  newsletter?: NewsletterCard | null;
  advanced: { label: string; value: string }[];
  /** Research only: the owner's judgement, when they have made one. */
  rating?: { findingId: string; rating: Rating | null; reason: string | null };
};

export type OpportunityBrief = { opportunity: OpportunityRow; brief: WorkBrief };

export type FeedInput = {
  customerId: string;
  siteId: string | null;
  items: Item[];
  opportunities: OpportunityRow[];
  briefs: OpportunityBrief[];
  research: ResearchFinding[];
  ratings: RatingRow[];
  messages: FeedMessage[];
  publishes: PublishEvent[];
  /** Platform approval records for the account, bound to the artifact hash the owner approved. */
  editorialApprovals?: EditorialApprovalRow[];
  /** Platform dismissal records for held posts the owner removed from their needs-you list. */
  editorialDismissals?: EditorialDismissalRow[];
  /** Durable newsletter picks, newest first, applied in HubSpot by the collector's next pull. */
  newsletterActions?: NewsletterPickRow[];
};

// --- Small shared helpers ---------------------------------------------------------------

function atOf(iso: string | null | undefined): string {
  return iso && !Number.isNaN(Date.parse(iso)) ? iso : "";
}

function when(at: string): number {
  const t = Date.parse(at);
  return Number.isNaN(t) ? 0 : t;
}

function clamp(text: string, max: number): string {
  const clean = text.trim().replace(/\s+/g, " ");
  return clean.length > max ? `${clean.slice(0, max - 1).trimEnd()}…` : clean;
}

function firstSentence(text: string): string {
  const match = text.trim().match(/^.*?[.!?](?=\s|$)/);
  return match ? match[0].trim() : text.trim();
}

function number(n: number): string {
  return n.toLocaleString("en-GB");
}

/** What each item kind does when the owner acts — the consequence, and that it can be undone. */
const WHAT_HAPPENS: Record<string, string> = {
  newsletter: "It goes out when you press Send in HubSpot. We never send it for you.",
  article: "It goes live on your blog, and you can undo it any time.",
  social_post: "It goes on your Facebook page, and you can take it down later.",
  page_change: "We make the change and measure what happens; you can undo it.",
};

// --- Items: what the lanes made ----------------------------------------------------------

const ITEM_KIND: Record<string, FeedPreview["kind"]> = {
  social_post: "social",
  article: "article",
  newsletter: "newsletter",
  page_change: "page-change",
};

function isNeedsYouItem(item: Item): boolean {
  return item.state === "needs_you" || item.state === "failed" || item.state === "unsent";
}

function itemImpact(item: Item): number {
  if (item.state === "failed" || item.state === "unsent") return 70;
  switch (item.kind) {
    case "newsletter":
      return 90;
    case "article":
      return 80;
    case "page_change":
      return 55;
    case "social_post":
      return 40;
    default:
      return 50;
  }
}

function itemTitle(item: Item): string {
  if (item.title) return item.title;
  const label = laneName(item.laneId);
  return item.state === "published" ? `${label} published` : label;
}

function itemPreview(item: Item): FeedPreview {
  const kind = ITEM_KIND[item.kind] ?? "article";
  const body = item.kind === "newsletter" ? "" : (item.body ?? "");
  if (item.kind === "page_change") {
    return { kind: "page-change", title: item.title, after: body || (item.title ?? ""), before: null };
  }
  return { kind, title: item.title, mediaUrl: item.mediaUrl, mediaKind: item.mediaKind, lines: clamp(body, 240) };
}

function itemActions(item: Item, base: string): FeedAction[] {
  const actions: FeedAction[] = [];
  if (item.linkUrl) actions.push({ label: item.kind === "article" ? "Read it" : "See it", href: item.linkUrl, external: true, variant: actions.length ? "quiet" : "primary" });
  const view = item.state === "published" ? "published" : item.state === "failed" || item.state === "unsent" ? "problems" : item.state === "needs_you" ? "waiting" : "next";
  actions.push({ label: item.state === "needs_you" ? "Review it" : "All posts", href: `${base}/content?view=${view}`, variant: actions.length ? "quiet" : "primary" });
  return actions.slice(0, 3);
}

function ownerActionFor(
  item: Item,
  customerId: string,
  siteId: string,
  approvals: EditorialApprovalRow[],
  dismissals: EditorialDismissalRow[],
): FeedOwnerAction | null {
  const action = editorialFeedAction(item, approvals, dismissals);
  if (!action) return null;
  return {
    postId: action.postId,
    reason: action.reason,
    contentHash: action.contentHash,
    contentRevision: action.contentRevision,
    approvalPublishes: action.approvalPublishes,
    approvedHash: action.approvedHash ?? null,
    approvedAt: action.approvedAt ?? null,
    approvedState: action.approvedState ?? null,
    dropped: action.dropped ?? null,
    actions: action.actions.map((kind) => ({
      kind,
      commandId: editorialActionCommandId({
        customerId,
        siteId,
        itemId: item.id,
        postId: action.postId,
        action: kind,
        contentHash: action.contentHash,
        contentRevision: action.contentRevision,
        locale: item.locale,
        stamp: item.happenedAt,
      }),
    })),
  };
}

const APPROVED_STATE_LABEL: Record<string, string> = {
  published: "Published",
  ready: "Ready to go out",
  publishing: "Being published",
  approved_delivery: "Approved",
  queued: "Approved",
  failed: "Didn't go out",
};

function itemEntry(
  item: Item,
  customerId: string,
  siteId: string,
  approvals: EditorialApprovalRow[] = [],
  dismissals: EditorialDismissalRow[] = [],
): FeedEntry {
  const base = `/c/${customerId}`;
  const reason = plainReason(item.reason, item.state, item.kind);
  const state = STATE_COPY[item.state] ?? { label: item.state, tone: "calm" as const };
  const published = item.state === "published";
  const ownerAction = ownerActionFor(item, customerId, siteId, approvals, dismissals);
  const dropped = ownerAction?.dropped ?? null;
  const approved = Boolean(
    !dropped &&
      ownerAction?.contentHash &&
      ownerAction.approvedHash === ownerAction.contentHash,
  );
  const approvalResolved = approved && ownerAction?.approvedState !== "failed";
  const needsYou = dropped || approvalResolved ? false : isNeedsYouItem(item);
  const approvedLine = approved ? editorialApprovedNotice(ownerAction?.approvedState).line : null;
  const droppedLine = dropped ? editorialNotice(dropped.resultCode).line : null;
  const stateLabel = dropped
    ? "Dropped by you"
    : approved
      ? APPROVED_STATE_LABEL[ownerAction?.approvedState ?? ""] ?? "Approved"
      : state.label;
  const why = dropped
    ? `You dropped this: ${dropped.reason}`
    : approved
      ? approvedLine
      : reason.lines.join(" ") || (published ? `Went out ${dayLabel(item.happenedAt)}.` : null);
  const actions = dropped
    ? [{ label: "All posts", href: `${base}/content` }]
    : approvalResolved
      ? [{ label: "All posts", href: `${base}/content?view=next` }]
      : itemActions(item, base).map((link) => (ownerAction ? { ...link, variant: "quiet" as const } : link));
  return {
    id: `item:${item.id}`,
    source: "item",
    at: atOf(item.happenedAt),
    needsYou,
    impact: needsYou ? itemImpact(item) : 0,
    filters: published ? ["published", "all"] : needsYou ? ["needs", "all"] : ["all"],
    title: itemTitle(item),
    eyebrow: [laneName(item.laneId), stateLabel, item.happenedAt ? dayLabel(item.happenedAt) : null]
      .filter(Boolean)
      .join(" · "),
    why,
    what: needsYou ? WHAT_HAPPENS[item.kind] ?? null : null,
    preview: itemPreview(item),
    actions,
    ...(ownerAction ? { ownerAction } : {}),
    advanced: [
      { label: "State", value: droppedLine ?? stateLabel },
      { label: "Kind", value: item.kind },
      { label: "Lane", value: item.laneId },
      ...(item.contentHash ? [{ label: "Version", value: item.contentHash.slice(0, 19) }] : []),
      ...(item.channel ? [{ label: "Channel", value: item.channel }] : []),
      ...(item.linkStatus ? [{ label: "Link status", value: String(item.linkStatus) }] : []),
      ...(reason.detail ? [{ label: "Gate", value: reason.detail }] : []),
    ],
  };
}

function newsletterEntry(
  items: Item[],
  customerId: string,
  siteId: string,
  actions: NewsletterPickRow[],
): FeedEntry | null {
  if (!items.length) return null;
  const groupKey = newsletterGroupKey(items[0]!);
  const pick =
    actions.find((row) => row.customerId === customerId && row.groupKey === groupKey && (!siteId || row.siteId === siteId)) ?? null;
  const card = newsletterCardModel(items, pick, customerId, siteId);
  if (!card) return null;
  const sent = card.sent;
  const publishedWithoutDate = !sent && card.options.some((option) => option.state === "published");
  const needsYou = !sent && card.options.some((option) => ["needs_you", "failed", "unsent"].includes(option.state));
  const at = card.sentAt ?? items[0]?.happenedAt ?? "";
  const pickPending = card.pick?.status === "pending" || card.pick?.status === "sending";
  const pickFailed = card.pick?.status === "failed" || card.pick?.status === "uncertain";
  const stateLabel = sent
    ? "Sent"
    : card.ready
      ? "Ready to send"
      : pickPending
        ? "Setting up"
        : publishedWithoutDate
          ? "Published"
          : needsYou
            ? "Needs you"
            : "Completed";
  const why = sent
    ? `Sent in HubSpot on ${dayLabel(card.sentAt)}.`
    : card.ready
      ? "Your subscribers are on this draft and the other option is archived. Press Send in HubSpot when it's ready."
      : pickPending
        ? "Setting this up in HubSpot. Refresh in a moment."
        : pickFailed && card.pick
          ? newsletterNotice(card.pick.code, card.pick.state).line
          : card.options.length > 1
            ? "Two drafts are ready for this week. Pick the one you want to send."
            : "Composed in HubSpot and not sent.";
  const what = sent || publishedWithoutDate ? null : WHAT_HAPPENS.newsletter ?? null;
  const base = `/c/${customerId}`;
  return {
    id: `item:${items[0]!.id}`,
    source: "item",
    at: atOf(at),
    needsYou,
    impact: needsYou ? itemImpact(items[0]!) : 0,
    filters: sent || publishedWithoutDate ? ["published", "all"] : needsYou ? ["needs", "all"] : ["all"],
    title: card.title,
    eyebrow: ["Newsletter", stateLabel, at ? dayLabel(at) : null].filter(Boolean).join(" · "),
    why,
    what,
    preview: { kind: "newsletter", title: card.title },
    actions: sent
      ? [{ label: "All posts", href: `${base}/content?view=published`, variant: "quiet" }]
      : card.ready
        ? [{ label: "All posts", href: `${base}/content?view=waiting`, variant: "quiet" }]
        : [{ label: "All posts", href: `${base}/content`, variant: "quiet" }],
    newsletter: card,
    advanced: [
      { label: "Week", value: card.groupKey },
      ...card.options.map((option) => ({
        label: option.label,
        value: `${option.externalId ?? "No draft id"} · updated ${option.externalUpdatedAt ?? "unknown"} · ${option.state}`,
      })),
      ...(card.pick
        ? [{ label: "Pick", value: `${card.pick.status}${card.pick.code ? ` · ${card.pick.code}` : ""}` }]
        : []),
      ...(card.pick?.appliedListId ? [{ label: "Subscriber list", value: card.pick.appliedListId }] : []),
      ...(card.sentAt ? [{ label: "Published in HubSpot", value: card.sentAt }] : []),
    ],
  };
}

// --- Opportunities: the website decisions ------------------------------------------------

function totalImpressions(brief: WorkBrief | undefined): number {
  return (brief?.pageQueries ?? []).reduce((sum, query) => sum + query.impressions, 0);
}

function totalClicks(brief: WorkBrief | undefined): number {
  return (brief?.pageQueries ?? []).reduce((sum, query) => sum + query.clicks, 0);
}

/**
 * The three facts a search decision stands on, in the order the owner reads them.
 *
 * A brief is read for the decisions that can be shown in full; the board row already carries
 * its strongest measured query, so every decision behind those still stands on a measurement
 * instead of going blank when its brief was not read this render.
 */
function searchProof(opportunity: OpportunityRow, brief: WorkBrief | undefined): FeedProof[] {
  if (!brief) {
    const evidence = opportunity.evidence;
    if (!evidence) return [];
    const source = `Google · last ${evidence.windowDays ?? 28} days`;
    return [
      ...(evidence.impressions > 0 ? [{ value: number(evidence.impressions), label: "impressions", source }] : []),
      ...(evidence.clicks > 0 ? [{ value: number(evidence.clicks), label: "clicks", source }] : []),
      ...(evidence.position != null ? [{ value: `#${Math.round(evidence.position)}`, label: "position", source }] : []),
    ].slice(0, 3);
  }
  const impressions = totalImpressions(brief);
  const clicks = totalClicks(brief);
  const position = averagePosition(brief.pageQueries);
  const window = brief.pageQueryWindowDays ? `Google · last ${brief.pageQueryWindowDays} days` : "Google Search Console";
  return [
    ...(impressions > 0 ? [{ value: number(impressions), label: "impressions", source: window }] : []),
    ...(clicks > 0 ? [{ value: number(clicks), label: "clicks", source: window }] : []),
    ...(position != null ? [{ value: `#${Math.round(position)}`, label: "position", source: window }] : []),
  ].slice(0, 3);
}

function averagePosition(queries: PageQuery[]): number | null {
  const weighted = queries.filter((query) => query.position != null && query.impressions > 0);
  if (!weighted.length) return null;
  const impressions = weighted.reduce((sum, query) => sum + query.impressions, 0);
  const total = weighted.reduce((sum, query) => sum + (query.position ?? 0) * query.impressions, 0);
  return impressions ? total / impressions : null;
}

function opportunityWhy(opportunity: OpportunityRow, brief: WorkBrief | undefined): string {
  const action = brief?.action ?? opportunity.action ?? opportunity.title;
  if (!brief) {
    const evidence = opportunity.evidence;
    if (!evidence) return action;
    const rank = evidence.position != null ? ` and you're usually #${Math.round(evidence.position)}` : "";
    return evidence.impressions > 0
      ? `Seen ${number(evidence.impressions)} times in Google for “${evidence.query}”${rank}.`
      : action;
  }
  const impressions = totalImpressions(brief);
  const position = averagePosition(brief.pageQueries);
  // With a measurement, the reason is the measurement; the action is what the CTA does.
  if (impressions > 0 && position != null) {
    return `Seen ${number(impressions)} times in Google and you're usually #${Math.round(position)}.`;
  }
  return action;
}

function opportunityEntry(opportunity: OpportunityRow, brief: WorkBrief | undefined, customerId: string): FeedEntry {
  const impressions = totalImpressions(brief);
  const queries = [...(brief?.pageQueries ?? [])].sort((a, b) => b.impressions - a.impressions);
  return {
    id: `opportunity:${opportunity.id}`,
    source: "item",
    at: "",
    needsYou: true,
    impact: 50 + Math.min(impressions / 100, 30),
    filters: ["needs", "all"],
    title: opportunity.title,
    eyebrow: ["SEO", ideaEvidence(opportunity.evidenceClass)?.label, ideaStatus(opportunity.status).label]
      .filter(Boolean)
      .join(" · "),
    why: opportunityWhy(opportunity, brief),
    proof: searchProof(opportunity, brief),
    what: "We make the change and measure what happens; you can undo it.",
    preview: { kind: "page-change", title: opportunity.title, after: brief?.action ?? opportunity.action ?? "", before: null },
    actions: [
      { label: "See the idea", href: `/c/${customerId}/opportunities/${opportunity.id}`, variant: "primary" },
      { label: "All recommendations", href: `/c/${customerId}/seo`, variant: "quiet" },
    ],
    advanced: [
      { label: "Opportunity", value: opportunity.id },
      { label: "Type", value: opportunity.type ?? "—" },
      { label: "Page", value: opportunity.newPage ? "A new page" : opportunity.pageUrl ?? "Whole site" },
      ...(brief?.successMeasure ? [{ label: "Success measure", value: brief.successMeasure }] : []),
      ...(brief?.rationale ? [{ label: "Rationale", value: brief.rationale }] : []),
      { label: "Queries measured", value: String(brief?.pageQueryCount ?? 0) },
      ...(brief?.pageQueryWindowDays ? [{ label: "Window", value: `${brief.pageQueryWindowDays} days` }] : []),
      ...queries.slice(0, 8).map((query) => ({
        label: `“${query.query}”`,
        value: `${number(query.impressions)} seen · ${number(query.clicks)} clicks · #${query.position != null ? Math.round(query.position) : "—"}`,
      })),
    ],
  };
}

// --- Numbers: where the business stands on Google ----------------------------------------

function numbersEntries(briefs: OpportunityBrief[], customerId: string): FeedEntry[] {
  const entries: FeedEntry[] = [];
  for (const { opportunity, brief } of briefs) {
    const queries = [...(brief.pageQueries ?? [])].sort((a, b) => b.impressions - a.impressions).slice(0, 3);
    for (const query of queries) {
      if (query.impressions <= 0 && query.position == null) continue;
      entries.push({
        id: `numbers:${opportunity.id}:${query.query}`,
        source: "numbers",
        at: "",
        needsYou: false,
        impact: 0,
        filters: ["numbers", "all"],
        title: `“${query.query}” is at #${query.position != null ? Math.round(query.position) : "—"}`,
        eyebrow: "Search · Google",
        why: null,
        proof: [
          ...(query.impressions > 0 ? [{ value: number(query.impressions), label: "impressions", source: "Google" }] : []),
          ...(query.clicks > 0 ? [{ value: number(query.clicks), label: "clicks", source: "Google" }] : []),
          ...(query.position != null ? [{ value: `#${Math.round(query.position)}`, label: "position", source: "Google" }] : []),
        ],
        what: null,
        preview: { kind: "numbers", query: query.query, position: query.position, previousPosition: null, impressions: query.impressions, clicks: query.clicks },
        actions: [{ label: "See the idea", href: `/c/${customerId}/opportunities/${opportunity.id}`, variant: "quiet" }],
        advanced: [
          { label: "Query", value: query.query },
          { label: "Impressions", value: number(query.impressions) },
          { label: "Clicks", value: number(query.clicks) },
          { label: "Position", value: query.position != null ? `#${Math.round(query.position)}` : "—" },
          { label: "Opportunity", value: opportunity.id },
        ],
      });
    }
  }
  return entries.slice(0, 12);
}

// --- Research findings -------------------------------------------------------------------

function researchEntry(finding: ResearchFinding, rating: RatingRow | undefined): FeedEntry {
  const typeLabel = RESEARCH_TYPE_LABEL[finding.type] ?? "A research finding";
  const sources = finding.sources.length;
  /* The engine stores confidence as a whole percentage; a run that wrote `1` meant "certain", not
     "1%", and presenting that as a measured number would be a fabricated metric. Below 5 it is
     left out rather than shown at face value. */
  const confidence = finding.confidence !== null && finding.confidence >= 5 ? finding.confidence : null;
  return {
    id: `research:${finding.id}`,
    source: "research",
    at: atOf(finding.createdAt),
    needsYou: false,
    impact: 0,
    filters: ["research", "all"],
    title: finding.theme,
    eyebrow: `Research · ${typeLabel}`,
    proof: [
      ...(confidence !== null ? [{ value: `${confidence}%`, label: "confidence", source: "Research" }] : []),
      ...(sources ? [{ value: number(sources), label: sources === 1 ? "source" : "sources", source: "Research" }] : []),
    ],
    why: `${typeLabel}${confidence !== null ? ` · ${confidence}% confidence` : ""}${sources ? ` · ${number(sources)} ${sources === 1 ? "source" : "sources"}` : ""}.`,
    what: "Tell us if it's relevant, and we'll chase it; if not, we'll stop.",
    preview: {
      kind: "research",
      title: finding.theme,
      lines: clamp(firstSentence(finding.summary), 260),
      query: finding.primaryQuery ?? undefined,
      // The evidence, not a repetition of the summary: what was read to reach this finding.
      sources: finding.sources.slice(0, 3).map((source) => ({ title: source.title, url: source.url, provider: source.provider })),
    },
    actions: [],
    advanced: [
      { label: "Finding", value: finding.id },
      ...(finding.runId ? [{ label: "Run", value: finding.runId }] : []),
      { label: "Type", value: finding.type },
      { label: "Confidence", value: finding.confidence === null ? "Unknown" : `${finding.confidence}%` },
      ...(finding.sentiment ? [{ label: "Sentiment", value: finding.sentiment }] : []),
      ...(finding.urgency ? [{ label: "Urgency", value: finding.urgency }] : []),
      ...(finding.suggestedActionKind ? [{ label: "Suggested", value: finding.suggestedActionKind }] : []),
      ...finding.sources.slice(0, 6).map((source) => ({ label: source.provider ?? "Source", value: source.url })),
    ],
    rating: { findingId: finding.id, rating: rating?.rating ?? null, reason: rating?.reason ?? null },
  };
}

// --- Messages ----------------------------------------------------------------------------

function messageEntry(message: FeedMessage): FeedEntry {
  const failed = message.status === "failed";
  return {
    id: `message:${message.ref}`,
    source: "message",
    at: atOf(message.at),
    needsYou: failed,
    impact: failed ? 65 : 0,
    filters: ["messages", "all"],
    title: "A message from your website",
    eyebrow: ["Message", message.at ? dayLabel(message.at) : null].filter(Boolean).join(" · "),
    why: "A visitor wrote through your website's form.",
    what: failed ? "We couldn't send the notification email. Open Leads to read the message."
      : message.status === "sent" ? "We sent you an email about this message."
      : message.status === "queued" ? "Your notification email is queued."
      : "No notification email was recorded.",
    preview: { kind: "message", from: message.from, lines: message.line },
    actions: [],
    advanced: [
      { label: "Submission", value: message.ref },
      { label: "Delivery", value: message.status },
      ...(message.form ? [{ label: "Form", value: message.form }] : []),
      ...(message.page ? [{ label: "Page", value: message.page }] : []),
    ],
  };
}

// --- What went live ----------------------------------------------------------------------

function publishEntry(publish: PublishEvent, customerId: string, siteId: string | null): FeedEntry {
  const undid = publish.action === "undo";
  const discarded = publish.action === "discard";
  const verb = undid ? "was taken down" : discarded ? "was set aside" : "went live";
  return {
    id: `publish:${publish.id}`,
    source: "publish",
    at: atOf(publish.created_at),
    needsYou: false,
    impact: 0,
    filters: ["published", "all"],
    title: `“${publish.title}” ${verb}`,
    eyebrow: ["Website", publish.collection, dayLabel(publish.created_at)].filter(Boolean).join(" · "),
    why: "Visitors can see this on your site now.",
    what: "You can put the previous version back from your website's saved versions.",
    preview: { kind: "publish", title: publish.title, collection: publish.collection, action: publish.action },
    actions: siteId
      ? [{ label: "See your site", href: `/c/${customerId}/site/${siteId}/edit`, variant: "quiet" }]
      : [],
    advanced: [
      { label: "Publish", value: publish.id },
      { label: "Collection", value: publish.collection },
      { label: "Entry", value: publish.entry_id },
      { label: "Action", value: publish.action },
      { label: "Author", value: publish.author },
      ...(publish.live_before ? [{ label: "Live before", value: publish.live_before }] : []),
    ],
  };
}

// --- Assembly, order and filters ---------------------------------------------------------

export function assembleFeed(input: FeedInput): FeedEntry[] {
  const ratings = new Map(input.ratings.map((row) => [row.findingId, row]));
  const briefsById = new Map(input.briefs.map((entry) => [entry.opportunity.id, entry.brief]));
  const entries: FeedEntry[] = [];
  const newsletterPicks = [...(input.newsletterActions ?? [])].sort((a, b) => {
    const left = Date.parse(b.createdAt) || 0;
    const right = Date.parse(a.createdAt) || 0;
    return left - right || b.id.localeCompare(a.id);
  });
  const newsletterGroups = new Map<string, Item[]>();
  for (const item of input.items) {
    if (item.kind === "newsletter" && (item.laneId === "newsletter" || Boolean(item.groupKey))) {
      const key = newsletterGroupKey(item);
      const group = newsletterGroups.get(key) ?? [];
      group.push(item);
      newsletterGroups.set(key, group);
      continue;
    }
    entries.push(
      itemEntry(item, input.customerId, input.siteId ?? "", input.editorialApprovals ?? [], input.editorialDismissals ?? []),
    );
  }
  for (const group of newsletterGroups.values()) {
    const entry = newsletterEntry(group, input.customerId, input.siteId ?? "", newsletterPicks);
    if (entry) entries.push(entry);
  }
  for (const opportunity of input.opportunities) entries.push(opportunityEntry(opportunity, briefsById.get(opportunity.id), input.customerId));
  entries.push(...numbersEntries(input.briefs, input.customerId));
  for (const finding of input.research) entries.push(researchEntry(finding, ratings.get(finding.id)));
  for (const message of input.messages) entries.push(messageEntry(message));
  for (const publish of input.publishes) entries.push(publishEntry(publish, input.customerId, input.siteId));

  return entries;
}

export type OrderedFeed = { pinned: FeedEntry[]; stream: FeedEntry[] };

/** Decisions first, by impact; then everything else, newest first. */
export function orderFeed(entries: FeedEntry[]): OrderedFeed {
  const pinned = entries
    .filter((entry) => entry.needsYou)
    .sort((a, b) => b.impact - a.impact || when(b.at) - when(a.at) || a.id.localeCompare(b.id));
  const stream = entries
    .filter((entry) => !entry.needsYou)
    .sort((a, b) => when(b.at) - when(a.at) || a.id.localeCompare(b.id));
  return { pinned, stream };
}

export function filterFeed(entries: FeedEntry[], filter: FeedFilter): FeedEntry[] {
  if (filter === "all") return entries;
  return entries.filter((entry) => entry.filters.includes(filter));
}

/** The whole view: filter applied, then ordered into the pinned block and the stream. */
export function viewFeed(entries: FeedEntry[], filter: FeedFilter): OrderedFeed {
  return orderFeed(filterFeed(entries, filter));
}

/** How many entries each filter would show, for the chip counts. */
export function feedCounts(entries: FeedEntry[]): Record<FeedFilter, number> {
  const counts = {} as Record<FeedFilter, number>;
  for (const filter of FEED_FILTERS) counts[filter.id] = filterFeed(entries, filter.id).length;
  return counts;
}

// --- The weekly story --------------------------------------------------------------------

export type FeedFacts = {
  published: number;
  needsYou: number;
  messages: number;
  research: number;
  /** The single biggest position improvement in the week's briefs, when one is measured. */
  biggestMove: { query: string; from: number; to: number } | null;
};

export function feedFacts(entries: FeedEntry[]): FeedFacts {
  let biggestMove: FeedFacts["biggestMove"] = null;
  let best = 0;
  for (const entry of entries) {
    if (entry.source !== "numbers") continue;
    const { query, position, previousPosition } = entry.preview;
    if (!query || position == null || previousPosition == null) continue;
    const gained = previousPosition - position;
    if (gained > best) {
      best = gained;
      biggestMove = { query, from: Math.round(previousPosition), to: Math.round(position) };
    }
  }
  return {
    published: entries.filter((entry) => entry.filters.includes("published")).length,
    needsYou: entries.filter((entry) => entry.needsYou).length,
    messages: entries.filter((entry) => entry.source === "message").length,
    research: entries.filter((entry) => entry.source === "research").length,
    biggestMove,
  };
}

function joinClauses(clauses: string[]): string {
  if (clauses.length <= 1) return clauses[0] ?? "";
  return `${clauses.slice(0, -1).join(", ")} and ${clauses.at(-1)}`;
}

/** The plain sentence shown when the model has not written the week's story (or could not). */
export function fallbackStory(facts: FeedFacts): string {
  const clauses: string[] = [];
  if (facts.published) clauses.push(`${facts.published} ${facts.published === 1 ? "thing" : "things"} went out`);
  if (facts.messages) clauses.push(`${facts.messages} ${facts.messages === 1 ? "message" : "messages"} came in`);
  if (facts.biggestMove) clauses.push(`“${facts.biggestMove.query}” moved from #${facts.biggestMove.from} to #${facts.biggestMove.to}`);
  if (facts.needsYou) clauses.push(`${facts.needsYou} ${facts.needsYou === 1 ? "thing is" : "things are"} waiting for you`);
  if (!clauses.length) return "A quiet week: nothing went out, and nothing is waiting on you.";
  return `This week: ${joinClauses(clauses)}.`;
}

/** The Monday of the current UTC week, as a date. One story per site per week. */
export function weekStart(now: Date = new Date()): string {
  const date = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const day = date.getUTCDay(); // 0 = Sunday
  const backToMonday = day === 0 ? 6 : day - 1;
  date.setUTCDate(date.getUTCDate() - backToMonday);
  return date.toISOString().slice(0, 10);
}

export type StoryGenerator = (facts: FeedFacts) => Promise<string | null>;

const STORY_SYSTEM =
  "You write one short paragraph for a small-business owner, summarising their week. Use ONLY the numbers and facts given: never invent a number, a name, a query or an event. Plain everyday words, no jargon, no greeting, no sign-off. One or two sentences, at most 45 words.";

/** The model's story, from the facts alone. Never throws: a failure is null, and the caller falls back. */
export async function generateStoryWithModel(facts: FeedFacts): Promise<string | null> {
  const complete = await llmSession();
  const answer = await complete<{ content: string | null }>({
    messages: [
      { role: "system", content: STORY_SYSTEM },
      { role: "user", content: `This week's facts, as JSON:\n${JSON.stringify(facts)}` },
    ],
    // The model thinks at its own default, and the thinking comes out of this ceiling: 45 words
    // of output can sit behind a few hundred tokens of reasoning.
    max_tokens: 2000,
  });
  const text = (answer.message.content ?? "").trim();
  return text || null;
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export type WeeklyStory = { text: string; generated: boolean; cached: boolean };

/**
 * One paragraph for the week, cached per site per week in `feed_stories`.
 *
 * A cached row is returned as-is. Otherwise the generator (the model, by default) writes it and
 * the text is cached; a generator that fails or returns nothing leaves the cache untouched, so
 * the plain fallback is shown live and the next load tries again.
 */
export async function weeklyStory(
  database: D1Database,
  siteId: string,
  facts: FeedFacts,
  generate: StoryGenerator = generateStoryWithModel,
  // The story is generated while the page is being rendered, and the model now thinks first.
  timeoutMs = 10_000,
): Promise<WeeklyStory> {
  const start = weekStart();
  const cached = await first<{ text: string }>(
    database.prepare("SELECT text FROM feed_stories WHERE site_id = ?1 AND week_start = ?2").bind(siteId, start),
  );
  if (cached?.text) return { text: cached.text, generated: true, cached: true };

  let written: string | null = null;
  try {
    written = await withTimeout(generate(facts), timeoutMs);
  } catch {
    written = null;
  }
  const text = written?.trim();
  if (text) {
    await database
      .prepare(
        `INSERT INTO feed_stories (site_id, week_start, text, model) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT (site_id, week_start) DO NOTHING`,
      )
      .bind(siteId, start, text, "deepseek-v4.1-flash")
      .run();
    return { text, generated: true, cached: false };
  }
  return { text: fallbackStory(facts), generated: false, cached: false };
}
