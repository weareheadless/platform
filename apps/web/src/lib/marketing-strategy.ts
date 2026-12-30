import { z } from "zod";
import { crawlseoProjectRef, crawlseoSiteRef, readCrawlseoRefs } from "./crawlseo-refs";
import type { D1Database } from "./d1";

export const marketingId = z.string().min(1).max(200).regex(/^[^:\s]+$/);
export const marketingRevision = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER - 1);

const nativeScope = z.object({
  business: marketingId,
  project: z.string().min(1),
  site: z.string().min(1),
});

const strategySchema = z.object({
  scope: nativeScope.strict(),
  planRevision: marketingRevision,
  items: z.array(z.object({
    id: z.string().min(1),
    revision: marketingRevision,
    status: z.string(),
    planRevision: marketingRevision.optional(),
    proposal: z.unknown(),
  }).passthrough()),
}).passthrough();

export type MarketingStrategy = z.infer<typeof strategySchema>;
export type MarketingScope = z.infer<typeof nativeScope>;
export type MarketingTarget = { customerId: string; siteId: string };
export type MarketingViewer = {
  actorId: string;
  canAccess(customerId: string): Promise<boolean>;
  canDecide(customerId: string): Promise<boolean>;
};
export type MarketingRefs = MarketingTarget & { projectRef: string; siteRef: string };
export type MarketingPeer = {
  resolve(refs: MarketingRefs): Promise<(MarketingRefs & MarketingScope) | null>;
  read(refs: MarketingRefs): Promise<unknown>;
};

export async function readMarketingRefs(database: D1Database, target: MarketingTarget): Promise<MarketingRefs | null> {
  const { customerId, siteId } = target;
  if (!marketingId.safeParse(customerId).success || !marketingId.safeParse(siteId).success) return null;
  const site = await database.prepare(
    "SELECT id FROM sites WHERE id = ? AND customer_id = ? AND status = 'ready'",
  ).bind(siteId, customerId).first();
  if (!site) return null;
  const refs = await readCrawlseoRefs(database, customerId);
  const projectRef = crawlseoProjectRef(customerId);
  const siteRef = crawlseoSiteRef(customerId, siteId);
  if (refs.project !== projectRef || refs.site(siteId) !== siteRef) return null;
  return { customerId, siteId, projectRef, siteRef };
}

export async function readScopedMarketingStrategy(
  database: D1Database, viewer: MarketingViewer, target: MarketingTarget, peer: MarketingPeer,
): Promise<{ refs: MarketingRefs; view: MarketingStrategy } | null> {
  if (!marketingId.safeParse(viewer.actorId).success || !await viewer.canAccess(target.customerId)) return null;
  const refs = await readMarketingRefs(database, target);
  if (!refs) return null;
  const resolve = async () => {
    const mapping = await peer.resolve(refs);
    if (!mapping || mapping.customerId !== refs.customerId || mapping.siteId !== refs.siteId ||
        mapping.projectRef !== refs.projectRef || mapping.siteRef !== refs.siteRef ||
        mapping.business !== refs.customerId) return null;
    const scope = nativeScope.safeParse(mapping);
    return scope.success ? scope.data : null;
  };
  const scope = await resolve();
  if (!scope) return null;
  const parsed = strategySchema.safeParse(await peer.read(refs));
  if (!parsed.success || parsed.data.scope.business !== scope.business ||
      parsed.data.scope.project !== scope.project || parsed.data.scope.site !== scope.site) return null;
  if (!await viewer.canAccess(target.customerId) || !await readMarketingRefs(database, target)) return null;
  const current = await resolve();
  if (!current || current.project !== scope.project || current.site !== scope.site ||
      !await readMarketingRefs(database, target) || !await viewer.canAccess(target.customerId)) return null;
  return { refs, view: parsed.data };
}
