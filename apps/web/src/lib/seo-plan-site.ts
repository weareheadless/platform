import { crawlseoSiteRef, type CrawlseoRefs } from "./crawlseo-refs";

export type SeoPlanSite = { siteId: string; siteRef: string };

/** The project fallback in refs.site() is never a registration for a named website. */
export function exactSeoPlanSite(refs: CrawlseoRefs, customerId: string, siteId: string): SeoPlanSite | null {
  if (!siteId || siteId !== siteId.trim()) return null;
  const siteRef = crawlseoSiteRef(customerId, siteId);
  return refs.site(siteId) === siteRef ? { siteId, siteRef } : null;
}
