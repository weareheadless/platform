/**
 * The owner's Marketing workspace as one projection of records that already exist: the team's
 * review (`readPriorities`), the grouped newsletter decision the feed builds, the content jobs and
 * their latest runs, and collected research. Pure: nothing here reads, writes or decides meaning.
 *
 * Each record keeps its own source. A research finding is never shown as a specialist finding, a
 * job is never joined to a proposal without a recorded link, and a missing record is said to be
 * missing, never zero and never "none exists".
 */
import type { ContentJobListItem } from "./content-jobs";
import { compareReviewTimes } from "./marketing-time";
import type { FeedEntry } from "./feed";
import type { readMarketingQuestions } from "./marketing-conversation";
import type { priorities, readPriorities } from "./marketing-priorities";
import type { ResearchFinding, ResearchList } from "./research";
import type { z } from "zod";

export const MARKETING_VIEWS = ["brief", "strategy", "investigations", "opportunities", "delivery", "results"] as const;
export type MarketingView = (typeof MARKETING_VIEWS)[number];
export const VIEW_LABEL: Record<MarketingView, string> = {
  brief: "Briefing", strategy: "Strategy", investigations: "Investigations",
  opportunities: "Opportunities", delivery: "Delivery", results: "Results",
};

export type Review = z.infer<typeof priorities>;
export type ReviewRead = Awaited<ReturnType<typeof readPriorities>> | null;
export type ReviewItem = Review["items"][number];
export type Questions = Awaited<ReturnType<typeof readMarketingQuestions>> | null;

type Query = Record<string, string | string[] | undefined>;
const one = (value: string | string[] | undefined) => (typeof value === "string" && value.trim() ? value.trim() : null);

/** Which view and detail a URL asks for. An unknown view is the briefing, never a guess. */
export function readMarketingLocation(query: Query) {
  const raw = one(query.view);
  const view = (MARKETING_VIEWS as readonly string[]).includes(raw ?? "") ? (raw as MarketingView) : "brief";
  return { view, role: view === "investigations" ? one(query.role) : null, item: view === "opportunities" ? one(query.item) : null };
}

/** The one href builder for every Marketing view: the site always travels with it. */
export function marketingViewHref(customerId: string, siteId: string | null, view: MarketingView = "brief",
  detail: { role?: string; item?: string } = {}) {
  const query = new URLSearchParams();
  if (siteId) query.set("siteId", siteId);
  if (view !== "brief") query.set("view", view);
  if (detail.role) query.set("role", detail.role);
  if (detail.item) query.set("item", detail.item);
  const search = query.toString();
  return `/c/${encodeURIComponent(customerId)}/marketing${search ? `?${search}` : ""}`;
}

const ROLES: Record<string, string> = {
  competition: "Competitor research", market: "Market research", analytics: "Analytics",
  search: "Search & AI visibility", website: "Website experience", brand: "Brand & messaging",
  copywriting: "Copywriting", social: "Social media",
};
export const roleLabel = (role: string) => (Object.hasOwn(ROLES, role) ? ROLES[role]! : "Research");

/** Evidence categories only: source references are internal and never shown. */
export function sourceKinds(sources: string[]) {
  return [...new Set(sources.map((source) => {
    const kind = source.split(":", 1)[0];
    if (kind === "pages") return "Site pages";
    if (kind === "competition") return "Search results";
    if (kind === "search") return "Search data";
    if (kind === "findings") return "Research synthesis";
    if (kind === "analytics") return "Analytics";
    return "Reviewed evidence";
  }))];
}

/** An external link the owner may open: http(s) only, never one carrying credentials. */
export function safeExternalUrl(value: string | null | undefined) {
  if (!value) return null;
  try {
    const url = new URL(value);
    if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password) return null;
    return url.toString();
  } catch {
    return null;
  }
}

export type EvidenceLine = { key: string; kind: string; label: string | null; url: string | null; date: string | null };

/**
 * The readable record behind each source of one finding or proposal, joined on the exact cycle and
 * source. A source with no attached record stays in the list as missing; the raw ref never shows.
 */
export function evidenceFor(review: Review, cycle: string | null | undefined, sources: string[]): EvidenceLine[] {
  return [...new Set(sources.filter((source) => source !== "context"))].map((source, index) => {
    const record = cycle ? review.evidence?.find((e) => e.cycle === cycle && e.source === source) : undefined;
    const date = record?.date && !Number.isNaN(Date.parse(record.date)) ? record.date : null;
    return { key: `${index}`, kind: sourceKinds([source])[0]!, label: record?.label ?? null, url: safeExternalUrl(record?.url), date };
  });
}

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const day = (iso: string | null | undefined) => {
  if (!iso || Number.isNaN(Date.parse(iso))) return null;
  return new Date(iso).toLocaleDateString("en-GB", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" });
};

/* ------------------------------------------------------------------ Review */

export type ReviewState = (
  | { kind: "none" | "unavailable" | "unconnected" | "failed" | "running" | "unreviewed"; line: string }
  | { kind: "reviewed" | "pending"; line: string; review: Review }
) & { refresh?: NonNullable<ReturnType<typeof reviewRefresh>> };

/** The weekly attempt is separate from the completed review and never proves work is active. */
export function reviewRefresh(read: Review) {
  const attempt = read.refresh;
  if (!attempt) return null;
  // A partial cycle can cover the attempt without changing the full strategy's date.
  // Older responses may only have the strategy cutoff.
  const completed = read.cutoff ?? read.strategy?.cutoff;
  if (completed && !(compareReviewTimes(attempt.cutoff, completed) > 0)) return null;
  const when = day(attempt.attemptedAt);
  return attempt.state === "failed" ? {
    ...attempt,
    title: `Marketing review attempt failed on ${when}`,
    detail: "Marketing is responsible for checking what failed and deciding whether another attempt is needed.",
    status: "Latest attempt failed",
  } : {
    ...attempt,
    title: `Marketing review attempt started on ${when}`,
    detail: "Completion is unconfirmed. Marketing is responsible for checking whether it finished.",
    status: "Completion unconfirmed",
  };
}

export function reviewState(read: ReviewRead): ReviewState {
  if (!read) return { kind: "none", line: "Choose a website to see the team’s review." };
  if (read === "unavailable") return { kind: "unavailable", line: "The team’s review couldn’t be loaded. Please try again later." };
  if (read === "unconnected") return { kind: "unconnected", line: "No team review is connected to this website, so none can be shown here." };
  const refresh = reviewRefresh(read);
  const attempt = refresh ? { refresh } : {};
  if (read.status === "failed") return { kind: "failed", ...attempt, line: "The latest review didn’t finish. There’s no new decision for you from it." };
  if (refresh && (read.status === "unreviewed" || read.status === "running")) {
    return { kind: "unreviewed", refresh, line: "No completed Marketing review is recorded for this website." };
  }
  if (read.status === "running") return { kind: "running", line: "The team is reviewing this website. No decision is needed yet." };
  if (read.status === "unreviewed") return { kind: "unreviewed", line: "The team hasn’t reviewed this website yet." };
  const cutoff = day(read.strategy?.cutoff);
  if (read.status === "pending") {
    return { kind: "pending", review: read, ...attempt, line: `An update to this review is pending.${cutoff ? ` Showing the review with evidence through ${cutoff}.` : ""}` };
  }
  return { kind: "reviewed", review: read, ...attempt, line: cutoff ? `Team review · evidence through ${cutoff}` : "Team review" };
}

export const reviewOf = (state: ReviewState) => ("review" in state ? state.review : null);

/** Proposals and holds a current owner can read; incomplete older suggestions stay withheld. */
export function currentItems(review: Review) {
  return review.items.filter((item) => item.status === "accepted" || item.status === "hold" ||
    Boolean(item.proposal?.ownerRole && item.proposal.observation));
}

/** Older or incomplete suggestions exist that need a fresh review (shown as a note, never offered). */
export function hasWithheld(review: Review) {
  const current = new Set(currentItems(review));
  return review.items.some((item) => !current.has(item) && item.status !== "accepted" && item.status !== "hold");
}

export const findingCount = (review: Review) => (review.investigations ?? []).reduce((n, r) => n + r.findings.length, 0);

/**
 * The questions this item waits on, and which of them reached the owner's conversation. A
 * question in the review that no message carries was not delivered, and is said so.
 */
export function sameQuestion(q: Review["questions"][number], m: NonNullable<Questions>[number], siteId: string) {
  return (m.site_id === null || m.site_id === siteId) && q.revision === m.question_revision &&
    q.fact === m.question_fact_id && q.baseRevision === m.question_base_revision &&
    (q.question === m.id || (m.site_id === siteId && q.question === m.body));
}

export function itemQuestions(review: Review, item: ReviewItem, questions: Questions, siteId: string) {
  const open = review.questions.filter((q) => item.dependsOn.includes(q.fact) &&
    q.requests.some((r) => r.opportunity === item.id && r.opportunityRevision === item.revision) &&
    !questions?.some(m => m.closed && sameQuestion(q, m, siteId)));
  const sent = questions?.filter((m) => !m.closed && open.some((q) => sameQuestion(q, m, siteId))) ?? null;
  // The team's own words for why this item needs the fact, when the review recorded them.
  const reasons = open.flatMap((q) => q.requests.filter((r) => r.opportunity === item.id &&
    r.opportunityRevision === item.revision && r.reason).map((r) => r.reason!));
  return { open, sent, reasons: [...new Set(reasons)] };
}

export function itemTitle(item: ReviewItem, index: number) {
  return item.proposal?.title ?? (item.status === "hold" ? `Idea ${index + 1} · Why we’re waiting` : "Plan accepted");
}

export function itemStatus(item: ReviewItem, sent: number) {
  if (item.status === "conditional") return sent ? "Question open" : "Needs verification";
  if (item.status === "proposed") return "Proposed";
  if (item.status === "accepted") return "Accepted";
  return "On hold";
}

/**
 * Specialist findings that share a source with this proposal, from the same investigation cycle.
 * Shared evidence is a fact about references; it does not mean the specialist endorsed the idea.
 */
export function sharedFindings(review: Review, item: ReviewItem) {
  const action = item.proposal;
  const reports = review.investigations ?? [];
  return (item.contributors ?? []).map((role) => {
    const report = reports.find((r) => r.role === role);
    const finding = action && report ? report.findings.findIndex((f) =>
      f.sources.some((source) => source !== "context" && action.sources.includes(source))) : -1;
    const linked = Boolean(item.cycle && item.cycle === review.investigationCycle && finding >= 0);
    return { role, label: roleLabel(role), finding: linked ? finding : null };
  });
}

/* ------------------------------------------------------------------ Operational records */

export type NewsletterDecision = {
  id: string;
  title: string;
  line: string | null;
  what: string | null;
  at: string | null;
  options: { label: string; subject: string; preview: string | null }[];
};

/** The grouped newsletter choices the feed shows, as they are there. The pick happens there. */
export function newsletterDecisions(entries: FeedEntry[]): NewsletterDecision[] {
  return entries.filter((entry) => entry.newsletter && entry.needsYou).map((entry) => ({
    id: entry.id,
    title: entry.title,
    line: entry.why,
    what: entry.what,
    at: entry.at || null,
    options: entry.newsletter!.options.map((o) => ({ label: o.label, subject: o.subject, preview: o.previewText })),
  }));
}

const FAILED: ContentJobListItem["latestOutcome"][] = ["failed", "missed", "delivery_unknown"];
export const isFailedWork = (job: ContentJobListItem) => FAILED.includes(job.latestOutcome);

/** Collected research, with its collection date apart from each source's own date. */
export function researchCollection(list: ResearchList | null) {
  if (!list || list.failed) return { state: "unavailable" as const, items: [] as ResearchFinding[], total: null, latest: null };
  if (list.notConfigured) return { state: "unconnected" as const, items: [], total: null, latest: null };
  const dates = list.items.map(collectedAt).filter((d): d is string => Boolean(d)).sort();
  return { state: "ready" as const, items: list.items, total: list.total, latest: dates.at(-1) ?? null };
}
export const collectedAt = (f: ResearchFinding) => f.runCompletedAt || f.createdAt || null;
