"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { requireAccess } from "@/lib/auth";
import { decidePlanItem, type CrawlseoPlanDecision } from "@/lib/crawlseo";
import { readCrawlseoRefs } from "@/lib/crawlseo-refs";
import { resolveDashboardSiteSelection } from "@/lib/dashboard-site-selection";
import { db } from "@/lib/db";

async function planSiteRef(
  database: Awaited<ReturnType<typeof db>>,
  customerId: string,
  requestedSiteId?: string | null,
): Promise<{ siteRef: string | null; siteId: string | null; refused: boolean }> {
  const siteRows = await database
    .prepare("SELECT id FROM sites WHERE customer_id = ?1 ORDER BY created_at, id")
    .bind(customerId)
    .all<{ id: string }>();
  const selected = resolveDashboardSiteSelection((siteRows.results ?? []).map((site) => site.id), requestedSiteId);
  const refs = await readCrawlseoRefs(database, customerId);
  if (!selected.ok) return { siteRef: null, siteId: null, refused: true };
  const siteRef = refs.site(selected.siteId);
  return {
    siteRef: selected.siteId && siteRef === refs.project ? null : siteRef,
    siteId: selected.siteId,
    refused: false,
  };
}

/**
 * Accept or dismiss one plan item from the SEO tab. CrawlSEO owns the item and
 * records the decision; the platform only carries the owner's choice back and
 * refreshes the page. Accepting records the decision only and creates no task.
 */
export async function decidePlanItemAction(
  customerId: string,
  itemId: string,
  decision: CrawlseoPlanDecision,
  localSiteId?: string,
  _formData?: FormData,
): Promise<void> {
  const session = await requireAccess(customerId);
  const database = await db();
  const selection = await planSiteRef(database, customerId, localSiteId);
  const suffix = selection.siteId ? `&siteId=${encodeURIComponent(selection.siteId)}` : "";
  if (selection.refused) redirect(`/c/${customerId}/seo?plan_notice=select-site`);
  if (!selection.siteRef) redirect(`/c/${customerId}/seo?plan_notice=no-site${suffix}`);

  const decidedBy = session.name?.trim() || session.email?.trim() || session.sub;
  let failed = false;
  try {
    await decidePlanItem(selection.siteRef, itemId, decision, decidedBy);
  } catch (error) {
    failed = true;
    console.error("[seo-plan] decision failed", error instanceof Error ? error.message : error);
  }
  if (failed) redirect(`/c/${customerId}/seo?plan_notice=refused${suffix}`);
  revalidatePath(`/c/${customerId}/seo`);
}
