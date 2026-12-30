import { z } from "zod";
import { crawlseoGet, CrawlSeoHttpError } from "./crawlseo";
import type { D1Database } from "./d1";
import { readScopedMarketingStrategy, marketingRevision, type MarketingRefs, type MarketingViewer } from "./marketing-strategy";

const text = z.string().regex(/\S/);
const proposal = z.object({
  title: text, case: text, change: text, uncertainty: text, measure: text,
  // Historical reviews can coexist with newer proposals after a partial review.
  observation: text.optional(), ownerRole: text.optional(),
  sources: z.array(text).refine(sources => sources.some(source => source !== "context")),
});
export const priorities = z.object({
  status: z.enum(["reviewed", "unreviewed", "failed", "running", "pending"]),
  planRevision: marketingRevision,
  items: z.array(z.object({
    id: text, revision: marketingRevision, planRevision: marketingRevision.optional(),
    status: z.enum(["conditional", "proposed", "accepted", "pending", "hold", "stale", "unreviewed"]),
    reasoning: text, objective: text.optional(), cutoff: z.string().datetime({ offset: true }).optional(),
    cycle: text.optional(), dependsOn: z.array(text), proposal: proposal.nullable(),
  })),
  questions: z.array(z.object({
    question: text, revision: marketingRevision, fact: text, baseRevision: marketingRevision,
    status: z.literal("open"), requests: z.array(z.object({ opportunity: text, opportunityRevision: marketingRevision })),
  })),
}).refine(view => new Set(view.items.map(item => item.id)).size === view.items.length && view.items.every(item => {
  const current = item.planRevision === view.planRevision && item.cycle && item.cutoff && item.objective;
  if (item.status === "conditional" || item.status === "proposed") return Boolean(current && item.proposal);
  return !item.proposal && (item.status !== "hold" || current);
}));

function path(refs: MarketingRefs, suffix = "") {
  return `/api/internal/platform/projects/${encodeURIComponent(refs.projectRef)}/strategy${suffix}?siteId=${encodeURIComponent(refs.siteRef)}`;
}

export async function readPriorities(database: D1Database, viewer: MarketingViewer, customerId: string, siteId: string) {
  try {
    const result = await readScopedMarketingStrategy(database, viewer, { customerId, siteId }, {
      async resolve(refs) {
        const scope = await crawlseoGet<{ business: string; project: string; site: string }>(path(refs, "/scope"));
        return { ...refs, business: scope.business, project: scope.project, site: scope.site };
      },
      read: refs => crawlseoGet(path(refs)),
    });
    return result ? priorities.parse(result.view) : "unconnected";
  } catch (error) {
    return error instanceof CrawlSeoHttpError && error.status === 404 ? "unconnected" : "unavailable";
  }
}
