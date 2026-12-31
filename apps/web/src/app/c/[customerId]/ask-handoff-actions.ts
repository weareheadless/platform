"use server";

/**
 * Moving an unsent question from Ask to the Marketing conversation, in two explicit steps.
 *
 * Reviewing reads only: which website the message would be recorded for and whether this person
 * may record it. Recording is a separate press, and it is the Marketing conversation's own write
 * (`postMarketingMessage`): the designated marketing owner's grant is checked and fenced in D1, and
 * the website must be this customer's own ready site. Neither step touches the site agent's thread,
 * queues a job or answers on the team's behalf.
 */
import { revalidatePath } from "next/cache";
import { handoffText } from "@/lib/ask-handoff";
import { resolveAssistantSite } from "@/lib/assistant-site";
import { readMarketingOwner, requireAccess } from "@/lib/auth";
import { db } from "@/lib/db";
import { marketingHref, postMarketingMessage } from "@/lib/marketing-conversation";

export type HandoffReview =
  | { status: "ready"; siteId: string; siteName: string; canRecord: boolean; designationId: string | null }
  | { status: "no_site" };

export type HandoffResult =
  | { status: "recorded"; siteId: string; siteName: string; href: string }
  | { status: "not_owner" | "no_site" | "site_changed" | "empty" | "too_long" | "refused" | "conflict" | "invalid" };

/** What the review shows. A business-wide grant is the only thing that may record. */
export async function reviewMarketingHandoffAction(customerId: string, siteId: string | null): Promise<HandoffReview> {
  await requireAccess(customerId);
  const resolved = await resolveAssistantSite(await db(), customerId, siteId);
  if (!resolved.ok) return { status: "no_site" };
  const owner = await readMarketingOwner(customerId);
  return { status: "ready", siteId: resolved.site.id, siteName: resolved.site.name ?? resolved.site.id, canRecord: Boolean(owner), designationId: owner?.designationId ?? null };
}

/**
 * Record the reviewed words for the website the owner confirmed. `confirmedSiteId` is the site the
 * review showed; if the selection now resolves to anything else, nothing is recorded.
 */
export async function recordMarketingHandoffAction(customerId: string, siteId: string | null, confirmedSiteId: string,
  retryId: string, text: string, designationId: string | null): Promise<HandoffResult> {
  await requireAccess(customerId);
  const database = await db();
  const resolved = await resolveAssistantSite(database, customerId, siteId);
  if (!resolved.ok) return { status: "no_site" };
  if (resolved.site.id !== confirmedSiteId) return { status: "site_changed" };
  const words = handoffText(text);
  if (!words.ok) return { status: words.reason };
  const owner = await readMarketingOwner(customerId);
  if (!owner || owner.designationId !== designationId) return { status: "not_owner" };
  const result = await postMarketingMessage(database, customerId, owner, {
    retryId, siteId: resolved.site.id, replyTo: null, body: words.body,
  });
  if (result !== "saved") return { status: result };
  revalidatePath(`/c/${encodeURIComponent(customerId)}`, "layout");
  return {
    status: "recorded", siteId: resolved.site.id, siteName: resolved.site.name ?? resolved.site.id,
    href: marketingHref(customerId, resolved.site.id),
  };
}
