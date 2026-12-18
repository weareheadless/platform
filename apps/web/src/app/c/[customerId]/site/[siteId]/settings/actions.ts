"use server";

/**
 * The Google connect screen's action: ask CrawlSEO to verify the platform service account can
 * read the owner's Search Console / GA4 properties. Owner-driven; the result is recorded on the
 * `google:<siteId>` provisioning row and shown on the same screen.
 */
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { requireAccess } from "@/lib/auth";
import { db } from "@/lib/db";
import { saveSiteMailForwarding } from "@/lib/site-mail-forwarding";
import { checkGoogleConnect } from "@/lib/tenant-provisioning";

const clean = (formData: FormData, name: string, max: number) => String(formData.get(name) ?? "").trim().slice(0, max);

/**
 * The site email forwarding section's action: save the owner's forward-to address (and any other
 * addresses on the site's domain), create the Cloudflare destination address + routing rules, and
 * show the verification state on the same screen. Owner-driven.
 */
export async function saveMailForwardingAction(customerId: string, siteId: string, formData: FormData): Promise<void> {
  await requireAccess(customerId);
  const back = `/c/${customerId}/site/${siteId}/settings`;
  try {
    await saveSiteMailForwarding(await db(), customerId, siteId, {
      forwardTo: clean(formData, "forwardTo", 254),
      extraAddresses: clean(formData, "extraAddresses", 1000),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "The forwarding setting could not be saved.";
    revalidatePath(back);
    redirect(`${back}?error=${encodeURIComponent(message.slice(0, 300))}`);
  }
  revalidatePath(back);
  redirect(back);
}

export async function checkGoogleAction(customerId: string, siteId: string, formData: FormData): Promise<void> {
  await requireAccess(customerId);
  const back = `/c/${customerId}/site/${siteId}/settings`;
  try {
    await checkGoogleConnect(await db(), customerId, siteId, {
      gscProperty: clean(formData, "gscProperty", 300),
      ga4Property: clean(formData, "ga4Property", 120),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "The check could not run.";
    revalidatePath(back);
    redirect(`${back}?error=${encodeURIComponent(message.slice(0, 240))}`);
  }
  revalidatePath(back);
  redirect(back);
}
