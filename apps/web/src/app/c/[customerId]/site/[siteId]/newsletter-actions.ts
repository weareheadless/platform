"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { requireAccess } from "@/lib/auth";
import { db } from "@/lib/db";
import { performNewsletterPick } from "@/lib/newsletter-actions";

/**
 * One owner press on a newsletter option. Access uses the same `canSee` check as every page
 * (`requireAccess`), the command id is the stable id rendered for that exact pair of drafts, and
 * the result is shown back on the card in plain words. The collector applies the pick in HubSpot
 * on its next pull; this action never calls HubSpot and never sends an email.
 */
export async function runNewsletterFeedAction(
  customerId: string,
  siteId: string,
  groupKey: string,
  commandId: string,
  filter: string,
  formData: FormData,
): Promise<void> {
  const session = await requireAccess(customerId);
  const database = await db();
  const text = (name: string): string | null => {
    const value = formData.get(name);
    return typeof value === "string" && value.trim() ? value.trim() : null;
  };
  let outcomeCode = "hubspot_refused";
  let outcomeState: string | null = null;
  const itemId = await chosenItemIdFromForm(database, customerId, groupKey, text("expectedChosenExternalId"));
  if (!itemId) {
    outcomeCode = "stale_artifact";
  } else {
    try {
      const outcome = await performNewsletterPick(database, {
        commandId,
        customerId,
        siteId,
        groupKey,
        itemId,
        expectedChosenExternalId: text("expectedChosenExternalId"),
        expectedChosenUpdatedAt: text("expectedChosenUpdatedAt"),
        expectedOtherItemId: text("expectedOtherItemId"),
        expectedOtherExternalId: text("expectedOtherExternalId"),
        expectedOtherUpdatedAt: text("expectedOtherUpdatedAt"),
        actor: session.sub,
      });
      outcomeCode = outcome.code;
      outcomeState = outcome.resultState ?? null;
    } catch (error) {
      console.error("[newsletter-actions] action failed", error instanceof Error ? error.message : error);
    }
  }

  revalidatePath(`/c/${customerId}/site/${siteId}`);
  const params = new URLSearchParams();
  if (filter && filter !== "all") params.set("filter", filter);
  params.set("newsletterGroup", groupKey);
  params.set("newsletterResult", outcomeCode);
  if (outcomeState) params.set("newsletterState", outcomeState);
  redirect(`/c/${customerId}/site/${siteId}?${params.toString()}`);
}

/**
 * The form carries the chosen draft's id and version; the item is looked up by that exact
 * external id in the week's group, never by trusting a browser-supplied row id.
 */
async function chosenItemIdFromForm(
  database: Awaited<ReturnType<typeof db>>,
  customerId: string,
  groupKey: string,
  externalId: string | null,
): Promise<string> {
  if (!externalId) return "";
  const row = await database
    .prepare(
      `SELECT id, group_key AS groupKey, source_ref AS sourceRef FROM items
        WHERE customer_id = ?1 AND kind = 'newsletter' AND external_id = ?2
        ORDER BY observed_at DESC LIMIT 10`,
    )
    .bind(customerId, externalId)
    .all<{ id: string; groupKey: string | null; sourceRef: string }>();
  for (const item of row.results) {
    const week = item.groupKey?.trim() || (item.sourceRef ?? "").replace(/-[a-z]$/i, "") || item.id;
    if (week === groupKey) return item.id;
  }
  return "";
}
