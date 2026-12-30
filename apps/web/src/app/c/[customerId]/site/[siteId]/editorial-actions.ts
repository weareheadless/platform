"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { requireAccess } from "@/lib/auth";
import { contentJobQueue } from "@/lib/content-jobs";
import { db } from "@/lib/db";
import { performEditorialAction, productionEditorialActionClient } from "@/lib/editorial-actions";
import type { EditorialActionKind } from "@/lib/editorial-feed";

/**
 * One owner press on a feed card. Access uses the same `canSee` check as every page
 * (`requireAccess`), the command id is the stable id rendered for that exact item version, and
 * the result is shown back on the card in plain words. A wrong customer or site is refused by
 * `performEditorialAction` before any command row or Editorial call exists.
 */
export async function runEditorialFeedAction(
  customerId: string,
  siteId: string,
  itemId: string,
  action: EditorialActionKind,
  commandId: string,
  filter: string,
  formData: FormData,
): Promise<void> {
  const session = await requireAccess(customerId);
  const database = await db();
  const reasonRaw = formData.get("reason");
  const reason = typeof reasonRaw === "string" ? reasonRaw.slice(0, 300) : "";
  const hashRaw = formData.get("expectedHash");
  const expectedHash = typeof hashRaw === "string" && hashRaw.trim() ? hashRaw.trim() : null;
  const revisionRaw = formData.get("expectedRevision");
  const parsedRevision = typeof revisionRaw === "string" && revisionRaw.trim() ? Number(revisionRaw) : Number.NaN;
  const expectedRevision = Number.isFinite(parsedRevision) && parsedRevision > 0 ? Math.trunc(parsedRevision) : null;

  let outcomeCode = "editorial_refused";
  let outcomeState: string | null = null;
  try {
    const outcome = await performEditorialAction(
      database,
      {
        commandId,
        customerId,
        siteId,
        itemId,
        action,
        reason,
        expectedHash,
        expectedRevision,
        actor: session.sub,
      },
      {
        editorial: productionEditorialActionClient(),
        contentJobSend: action === "approve" ? await contentJobQueue() : null,
      },
    );
    outcomeCode = outcome.code;
    outcomeState = outcome.resultState ?? null;
  } catch (error) {
    console.error("[editorial-actions] action failed", error instanceof Error ? error.message : error);
  }

  revalidatePath(`/c/${customerId}/site/${siteId}`);
  const params = new URLSearchParams();
  if (filter && filter !== "all") params.set("filter", filter);
  params.set("actionItem", itemId);
  params.set("actionResult", outcomeCode);
  if (outcomeState) params.set("actionState", outcomeState);
  redirect(`/c/${customerId}/site/${siteId}?${params.toString()}`);
}
