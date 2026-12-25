"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { requireAccess } from "@/lib/auth";
import { decidePlanItem, type CrawlseoPlanDecision } from "@/lib/crawlseo";
import { readCrawlseoRefs } from "@/lib/crawlseo-refs";
import { db } from "@/lib/db";

/** The site ref the SEO tab reads: the newest dashboard site when there is one, else the project. */
async function planSiteRef(database: Awaited<ReturnType<typeof db>>, customerId: string): Promise<string | null> {
  const siteRows = await database
    .prepare("SELECT id FROM sites WHERE customer_id = ?1 ORDER BY created_at DESC")
    .bind(customerId)
    .all<{ id: string }>();
  const refs = await readCrawlseoRefs(database, customerId);
  return refs.site(siteRows.results?.[0]?.id ?? null);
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
  _formData?: FormData,
): Promise<void> {
  const session = await requireAccess(customerId);
  const database = await db();
  const siteRef = await planSiteRef(database, customerId);
  if (!siteRef) redirect(`/c/${customerId}/seo?plan_notice=no-site`);

  const decidedBy = session.name?.trim() || session.email?.trim() || session.sub;
  let failed = false;
  try {
    await decidePlanItem(siteRef, itemId, decision, decidedBy);
  } catch (error) {
    failed = true;
    console.error("[seo-plan] decision failed", error instanceof Error ? error.message : error);
  }
  if (failed) redirect(`/c/${customerId}/seo?plan_notice=refused`);
  revalidatePath(`/c/${customerId}/seo`);
}
