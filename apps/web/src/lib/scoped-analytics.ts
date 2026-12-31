import { crawlseoGet, readAnalytics, type SearchAnalytics } from "./crawlseo";
import { readMarketingRefs } from "./marketing-strategy";
import type { D1Database } from "./d1";
import type { DayWindow } from "./analytics-windows";

export class ScopedAnalyticsError extends Error {
  constructor(readonly reason: "unmapped" | "scope") {
    super(reason === "unmapped" ? "Missing analytics website mapping" : "Analytics scope could not be verified");
  }
}

/** Pin each requested window to the exact website and verify its native IDs and dates. */
export async function scopedAnalytics(database: D1Database, customerId: string, siteId: string,
  current: DayWindow, previous?: DayWindow): Promise<[SearchAnalytics, SearchAnalytics | null]> {
  const target = { customerId, siteId };
  const refs = await readMarketingRefs(database, target);
  if (!refs) throw new ScopedAnalyticsError("unmapped");
  const resolve = async () => {
    const native = await crawlseoGet<{ business: string; project: string; site: string }>(
      `/api/internal/platform/projects/${encodeURIComponent(refs.projectRef)}/strategy/scope?siteId=${encodeURIComponent(refs.siteRef)}`);
    if (native?.business !== customerId || typeof native.project !== "string" || !native.project.trim() ||
        typeof native.site !== "string" || !native.site.trim()) throw new ScopedAnalyticsError("scope");
    return native;
  };
  const scope = await resolve();
  const request = ({ start, end }: DayWindow) => readAnalytics(refs.projectRef, { startDate: start, endDate: end }, refs.siteRef);
  const verify = (result: SearchAnalytics, { start, end }: DayWindow) => {
    if (result?.projectId !== scope.project || result.siteId !== scope.site ||
        result.requestedPeriod?.startDate !== start || result.requestedPeriod.endDate !== end) throw new ScopedAnalyticsError("scope");
    return result;
  };
  const [selected, comparison] = await Promise.all([
    request(current).then((result) => verify(result, current)),
    // No comparison on transport failure. A reply for a different scope or period is not a
    // transport failure: reject the inconsistent pair.
    previous ? request(previous).then((result) => verify(result, previous), () => null) : null,
  ]);
  const after = await resolve();
  const local = await readMarketingRefs(database, target);
  if (after.project !== scope.project || after.site !== scope.site ||
      local?.projectRef !== refs.projectRef || local.siteRef !== refs.siteRef) throw new ScopedAnalyticsError("scope");
  return [selected, comparison];
}
