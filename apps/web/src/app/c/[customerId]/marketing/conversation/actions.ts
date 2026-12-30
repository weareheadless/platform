"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { readMarketingOwner } from "@/lib/auth";
import { db } from "@/lib/db";
import { confirmMarketingMessage, marketingHref, postMarketingMessage, withdrawMarketingFact } from "@/lib/marketing-conversation";
import type { MarketingFactKind } from "@/lib/marketing-facts";

function returnToThread(customerId: string, siteId: string | null, result: string): never {
  if (result === "saved" || result === "accepted" || result === "withdrawn") {
    revalidatePath(`/c/${encodeURIComponent(customerId)}`, "layout");
  }
  const url = marketingHref(customerId, siteId);
  redirect(`${url}${siteId ? "&" : "?"}result=${result}`);
}

export async function sendMarketingMessage(customerId: string, selectedSite: string | null, retryId: string,
  reply: { id: string; siteId: string | null } | null, form: FormData) {
  const owner = await readMarketingOwner(customerId);
  if (!owner) returnToThread(customerId, selectedSite, "refused");
  const siteId = reply ? reply.siteId : form.get("siteId");
  const result = await postMarketingMessage(await db(), customerId, owner, {
    retryId, siteId: siteId === "" ? null : siteId, body: form.get("body"), replyTo: reply?.id ?? null,
  });
  returnToThread(customerId, selectedSite, result);
}

export async function saveMarketingKnowledge(
  customerId: string, selectedSite: string | null, messageId: string, form: FormData,
) {
  const owner = await readMarketingOwner(customerId);
  if (!owner) returnToThread(customerId, selectedSite, "refused");
  const result = await confirmMarketingMessage(await db(), customerId, owner, messageId, form.get("kind"));
  returnToThread(customerId, selectedSite, result);
}

export async function removeMarketingKnowledge(
  customerId: string, selectedSite: string | null, input: {
    retryId: string; siteId: string | null; factId: string; baseRevision: number; kind: MarketingFactKind;
  },
) {
  const owner = await readMarketingOwner(customerId);
  if (!owner) returnToThread(customerId, selectedSite, "refused");
  const result = await withdrawMarketingFact(await db(), customerId, owner, input);
  returnToThread(customerId, selectedSite, result === "accepted" || result === "replay" ? "withdrawn" : result);
}
