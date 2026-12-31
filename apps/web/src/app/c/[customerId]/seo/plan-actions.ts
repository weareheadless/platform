"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { requireAccess } from "@/lib/auth";
import { decidePlanItem, type CrawlseoPlanDecision } from "@/lib/crawlseo";
import { readCrawlseoRefs } from "@/lib/crawlseo-refs";
import { resolveDashboardSiteSelection } from "@/lib/dashboard-site-selection";
import { db } from "@/lib/db";
import { exactSeoPlanSite, type SeoPlanSite } from "@/lib/seo-plan-site";
import { listSitesForSwitcher } from "@/lib/sites";

/**
 * Accept or dismiss one plan item from the SEO tab. CrawlSEO owns the item and
 * records the decision; the platform only carries the owner's choice back and
 * refreshes the page. Accepting records the decision only and creates no task.
 */
export async function decidePlanItemAction(
  customerId: string,
  pinned: SeoPlanSite,
  itemId: string,
  decision: CrawlseoPlanDecision,
  _formData?: FormData,
): Promise<void> {
  if (typeof customerId !== "string" || !customerId || customerId === "all") return;
  const session = await requireAccess(customerId);
  const base = `/c/${encodeURIComponent(customerId)}/seo`;
  const siteId = pinned?.siteId;
  const hasSiteId = typeof siteId === "string" && siteId !== "" && siteId === siteId.trim();
  const noticeHref = (notice: string) => {
    const scope = new URLSearchParams();
    if (hasSiteId) scope.set("marketingSite", siteId);
    scope.set("plan_notice", notice);
    return `${base}?${scope}`;
  };
  if (
    !hasSiteId || typeof pinned?.siteRef !== "string" ||
    typeof itemId !== "string" || !itemId || itemId !== itemId.trim() ||
    (decision !== "accepted" && decision !== "dismissed")
  ) redirect(noticeHref("no-site"));

  const database = await db();
  const sites = await listSitesForSwitcher(database, customerId);
  const selection = resolveDashboardSiteSelection(sites.map((site) => site.id), siteId);
  if (!selection.ok || selection.siteId !== siteId) redirect(noticeHref("no-site"));
  const refs = await readCrawlseoRefs(database, customerId);
  const target = exactSeoPlanSite(refs, customerId, siteId);
  if (!target || target.siteRef !== pinned.siteRef) redirect(noticeHref("no-site"));

  const decidedBy = session.name?.trim() || session.email?.trim() || session.sub;
  let failed = false;
  try {
    await decidePlanItem(target.siteRef, itemId, decision, decidedBy);
  } catch (error) {
    failed = true;
    console.error("[seo-plan] decision failed", error instanceof Error ? error.message : error);
  }
  if (failed) redirect(noticeHref("refused"));
  revalidatePath(base);
}
