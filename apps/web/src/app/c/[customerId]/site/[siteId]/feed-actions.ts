"use server";

import { revalidatePath } from "next/cache";

import { requireAccess } from "@/lib/auth";
import { db } from "@/lib/db";
import { isRating, saveRating } from "@/lib/ratings";
import { forwardRating } from "@/lib/research";
import { readSiteForCustomer } from "@/lib/sites";
import { readBindings } from "@/lib/views";

/**
 * The owner's judgement about a research finding, from the feed. It is stored first, so the
 * decision is never lost; CrawlSEO is told afterwards, best effort. A forward that fails is a
 * retry on the next rating, not a reason to refuse the tap.
 */
export async function rateFindingAction(customerId: string, siteId: string, findingId: string, formData: FormData): Promise<void> {
  await requireAccess(customerId);
  const database = await db();
  const site = await readSiteForCustomer(database, customerId, siteId);
  if (!site) return;

  const rating = String(formData.get("rating") ?? "");
  if (!isRating(rating)) return;
  const rawReason = formData.get("reason");
  const reason = typeof rawReason === "string" && rawReason.trim() ? rawReason.trim().slice(0, 500) : null;

  await saveRating(database, site.id, findingId, rating, reason);

  const researchSiteId = (await readBindings(database, customerId)).find((binding) => binding.system === "crawlseo_site")?.value ?? null;
  if (researchSiteId) await forwardRating(researchSiteId, findingId, rating, reason).catch(() => false);

  revalidatePath(`/c/${customerId}/site/${siteId}`);
  revalidatePath(`/c/${customerId}/feed`);
}
