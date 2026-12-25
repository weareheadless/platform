"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { requireAccess } from "@/lib/auth";
import {
  decidePlanItem,
  type CrawlseoPlanDecision,
  type CrawlseoPlanDecisionTarget,
} from "@/lib/crawlseo";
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
 * Approve or dismiss ("Not this") one plan task from the SEO tab. CrawlSEO owns
 * the task, records the decision and creates the work through its existing
 * dispatch (site agent task, editorial brief or owner question); nothing
 * publishes until the owner confirms the prepared change. The platform only
 * carries the owner's choice back and refreshes the page.
 */
export async function decidePlanItemAction(
  customerId: string,
  target: string | CrawlseoPlanDecisionTarget,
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
    await decidePlanItem(siteRef, target, decision, decidedBy);
  } catch (error) {
    failed = true;
    console.error("[seo-plan] decision failed", error instanceof Error ? error.message : error);
  }
  if (failed) redirect(`/c/${customerId}/seo?plan_notice=refused`);
  revalidatePath(`/c/${customerId}/seo`);
}
