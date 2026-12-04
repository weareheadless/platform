/**
 * CrawlSEO's work brief, as the platform reads it.
 *
 * This is a copy of the shape `readWorkBrief` returns on CrawlSEO main
 * (`lib/opportunities/board.ts`). It is versioned: CrawlSEO's `schemaVersion` must be "1.0"
 * for the platform to render it, and a change there is a new version here, never a silent
 * widening. Every field is optional-or-null because a brief that does not know something
 * says so; the interface must render "not recorded" rather than fill the gap.
 */
import { z } from "zod";

export const PageQuery = z.object({
  query: z.string(),
  impressions: z.number(),
  position: z.number().nullish(),
});
export type PageQuery = z.infer<typeof PageQuery>;

export const ExecutionRecord = z
  .object({
    status: z.string().nullish(),
    externalExecutor: z.string().nullish(),
    createdAt: z.string().nullish(),
    updatedAt: z.string().nullish(),
  })
  .passthrough();
export type ExecutionRecord = z.infer<typeof ExecutionRecord>;

export const WorkBrief = z.object({
  schemaVersion: z.literal("1.0"),
  opportunityId: z.string(),
  title: z.string(),
  summary: z.string().nullish(),
  status: z.string(),
  pageUrl: z.string().nullish(),
  newPage: z.boolean().nullish(),
  queries: z.array(PageQuery).default([]),
  action: z.string().nullish(),
  successMeasure: z.string().nullish(),
  pageQueryCount: z.number().nullish(),
  pageQueryWindowDays: z.number().nullish(),
  executions: z.array(ExecutionRecord).default([]),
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
