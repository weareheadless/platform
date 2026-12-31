import { z } from "zod";
import { crawlseoGet, CrawlSeoHttpError } from "./crawlseo";
import type { D1Database } from "./d1";
import { compareReviewTimes } from "./marketing-time";
import { readScopedMarketingStrategy, marketingRevision, type MarketingRefs, type MarketingViewer } from "./marketing-strategy";

const text = z.string().regex(/\S/);
const proposal = z.object({
  title: text, case: text, change: text, uncertainty: text, measure: text,
  // Historical reviews can coexist with newer proposals after a partial review.
  observation: text.optional(), ownerRole: text.optional(),
  sources: z.array(text).refine(sources => sources.some(source => source !== "context")),
});
const date = z.string().datetime({ offset: true });
const utc = z.string().datetime().regex(/T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/);
const refresh = z.object({
  state: z.enum(["started", "failed"]),
  cutoff: utc,
  attemptedAt: utc,
  attempt: z.number().int().positive().safe(),
}).strict().refine(({ cutoff, attemptedAt }) => {
  return compareReviewTimes(cutoff, attemptedAt) <= 0 &&
    compareReviewTimes(attemptedAt, new Date(Date.now()).toISOString()) <= 0;
});
const period = z.object({ start: date, end: date, value: z.number().nonnegative().nullable(), missingReason: text.optional() });
export const priorities = z.object({
  // An unreadable attempt must not make an otherwise valid review unreadable.
  refresh: refresh.optional().catch(undefined),
  // Latest completed cycle, which can be a partial review newer than the full strategy.
  cutoff: date.optional().catch(undefined),
  investigationCycle: text.optional(),
  strategy: z.object({ objective: text, audience: text, offer: text, channels: z.array(text), rationale: text,
    measure: text, window: text, continuity: text, cutoff: date }).optional(),
  investigations: z.array(z.object({ role: text,
    // The specialist's own coverage note, including when it found nothing.
    notes: text.optional(),
    findings: z.array(z.object({
      observation: text, implication: text, uncertainty: text, sources: z.array(text).min(1),
    })) })).optional(),
  // Readable records behind source references, keyed by the exact cycle and `collection:id` source.
  evidence: z.array(z.object({
    cycle: text, source: z.string().regex(/^[^:\s]+:\S+$/), label: text,
    url: z.string().optional(), date: z.string().optional(),
  })).optional(),
  outcomes: z.array(z.object({
    baseline: z.object({ data: z.object({
      metric: z.enum(["qualifiedVisits", "qualifiedLeads", "bookings", "sales", "revenue", "contribution"]),
      unit: text, before: period, comparisonLimits: text,
    }) }),
    observation: z.object({ data: z.object({ after: period }) }),
    delivery: z.object({ data: z.object({ verifiedAt: date }) }),
    causalAttribution: z.literal("unestablished"),
  })).optional(),
  status: z.enum(["reviewed", "unreviewed", "failed", "running", "pending"]),
  planRevision: marketingRevision,
  items: z.array(z.object({
    id: text, revision: marketingRevision, planRevision: marketingRevision.optional(),
    contributors: z.array(text).optional(),
    status: z.enum(["conditional", "proposed", "accepted", "pending", "hold", "stale", "unreviewed"]),
    reasoning: text, objective: text.optional(), cutoff: z.string().datetime({ offset: true }).optional(),
    cycle: text.optional(), dependsOn: z.array(text), proposal: proposal.nullable(),
  })),
  questions: z.array(z.object({
    question: text, revision: marketingRevision, fact: text, baseRevision: marketingRevision,
    status: z.literal("open"), requests: z.array(z.object({ opportunity: text, opportunityRevision: marketingRevision, reason: text.optional() })),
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
