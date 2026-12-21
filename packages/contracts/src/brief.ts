/**
 * CrawlSEO's work brief, as the platform reads it.
 *
 * This mirrors the shape `readWorkBrief` returns on CrawlSEO main
 * (`lib/opportunities/board.ts`), field for field. It is versioned: CrawlSEO's `schemaVersion`
 * must be "1.0" for the platform to render it, and a change there is a new version here, never
 * a silent widening.
 *
 * Field names are copied exactly, including `pageQueries`. An earlier draft of this file called
 * that field `queries` with a default of `[]`; every brief then parsed cleanly with no evidence
 * and the prompt said "no measured queries" over 25 real ones. A default on a payload field is
 * a silent truncation, so there are none here.
 *
 * Every optional field is optional because a brief that does not know something says so; the
 * interface renders "not recorded" rather than filling the gap.
 */
import { z } from "zod";

export const PageQuery = z.object({
  query: z.string(),
  impressions: z.number(),
  clicks: z.number(),
  /** Impression-weighted average position, or null when a query had no impressions. */
  position: z.number().nullish(),
});
export type PageQuery = z.infer<typeof PageQuery>;

export const ExecutionRecord = z
  .object({
    id: z.string().nullish(),
    executorKind: z.string().nullish(),
    executorId: z.string().nullish(),
    workKind: z.string().nullish(),
    commitSha: z.string().nullish(),
    pullRequestUrl: z.string().nullish(),
    deployedUrl: z.string().nullish(),
    note: z.string().nullish(),
    resultingStatus: z.string().nullish(),
    createdAt: z.string().nullish(),
  })
  .passthrough();
export type ExecutionRecord = z.infer<typeof ExecutionRecord>;

export const AttachedCard = z
  .object({
    id: z.string(),
    title: z.string().nullish(),
    status: z.string().nullish(),
    type: z.string().nullish(),
  })
  .passthrough();
export type AttachedCard = z.infer<typeof AttachedCard>;

export const WorkBrief = z.object({
  schemaVersion: z.literal("1.0"),
  opportunityId: z.string(),
  title: z.string(),
  summary: z.string().nullish(),
  status: z.string(),
  pageUrl: z.string().nullish(),
  newPage: z.boolean().nullish(),
  /** Every opportunity's own query list, from the recommendation. */
  queries: z.array(z.string()).nullish(),
  action: z.string().nullish(),
  successMeasure: z.string().nullish(),
  rationale: z.string().nullish(),
  targetPages: z.array(z.string()).nullish(),
  /** What the page is actually seen for, from Search Console, heaviest first. */
  pageQueries: z.array(PageQuery),
  pageQueryCount: z.number(),
  pageQueryWindowDays: z.number(),
  executions: z.array(ExecutionRecord),
  /**
   * A monthly initiative is one accepted outcome across several pages, not one
   * recommendation per card. These optional fields carry what the owner
   * accepted: the outcome, every page named, what done looks like, when the
   * next review measures it, the editorial rules the work obeys, and references
   * to the cards attached to it. They are absent on an ordinary single-card
   * brief.
   */
  initiativeId: z.string().nullish(),
  outcome: z.string().nullish(),
  pages: z.array(z.string()).nullish(),
  doneWhen: z.string().nullish(),
  reviewDate: z.string().nullish(),
  editorialRules: z.array(z.string()).nullish(),
  attachedCards: z.array(AttachedCard).nullish(),
  size: z.string().nullish(),
  priority: z.string().nullish(),
});
export type WorkBrief = z.infer<typeof WorkBrief>;

/** Order rows so a reader sees what a person can act on first. Not a verdict on the row. */
export function decisionReady(input: {
  status: string;
  pageUrl?: string | null;
  newPage?: boolean | null;
  action?: string | null;
  successMeasure?: string | null;
}): boolean {
  const actionable = input.status === "detected" || input.status === "accepted";
  const hasPage = Boolean(input.pageUrl) || input.newPage === true;
  return actionable && hasPage && Boolean(input.action?.trim()) && Boolean(input.successMeasure?.trim());
}
