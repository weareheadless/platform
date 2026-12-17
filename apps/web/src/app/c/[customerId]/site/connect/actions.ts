"use server";

/**
 * The connect screen's two actions: connect a Wix Headless site, and stop using it.
 *
 * The work itself is in lib/site-connect.ts, shared with the ops endpoint, so the screen and an
 * operator provision the same thing the same way.
 */
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { requireAccess } from "@/lib/auth";
import { db, first } from "@/lib/db";
import { ConnectError, connectWixSite } from "@/lib/site-connect";

const clean = (formData: FormData, name: string, max: number) => String(formData.get(name) ?? "").trim().slice(0, max);

export async function connectWixAction(customerId: string, formData: FormData): Promise<void> {
  const session = await requireAccess(customerId);
  const database = await db();
  const back = (code: string) => `/c/${customerId}/site/connect?error=${code}`;
  const config: Record<string, string | boolean> = {};
  for (const [field, name] of [
    ["publicKey", "publicKey"],
    ["instanceId", "instanceId"],
    ["contactFormId", "contactFormId"],
    ["cloudProvider", "cloudProvider"],
    ["cmsSource", "cmsSource"],
    ["pageSwitch", "pageSwitch"],
    ["branch", "branch"],
  ] as const) {
    const value = clean(formData, name, 300);
    if (!value) continue;
    if (field === "pageSwitch" && (value === "true" || value === "false")) config[field] = value === "true";
    else config[field] = value;
  }
  try {
    const result = await connectWixSite({
      database,
      customerId,
      url: clean(formData, "url", 300),
      clientId: clean(formData, "clientId", 200),
      clientSecret: clean(formData, "clientSecret", 400),
      connectedBy: session.sub,
      ...(Object.keys(config).length ? { config } : {}),
      ...(clean(formData, "wixSiteId", 200) ? { wixSiteId: clean(formData, "wixSiteId", 200) } : {}),
      ...(clean(formData, "wixCliApiKey", 4096) ? { wixCliApiKey: clean(formData, "wixCliApiKey", 4096) } : {}),
      ...(clean(formData, "wixCliAccountId", 100) ? { wixCliAccountId: clean(formData, "wixCliAccountId", 100) } : {}),
    });
    revalidatePath(`/c/${customerId}`);
    redirect(`/c/${customerId}/site/${result.siteId}/edit`);
  } catch (error) {
    // redirect() throws to leave the request; that is not a failure to report.
    if (error instanceof ConnectError) redirect(back(error.code));
    throw error;
  }
}

/** Stop using the connection: the sealed secret is deleted, so nothing can act on the site. */
export async function disconnectWixAction(customerId: string, siteId: string): Promise<void> {
  await requireAccess(customerId);
  const database = await db();
  const site = await first<{ provider: string; customer_id: string }>(database.prepare("SELECT provider, customer_id FROM sites WHERE id = ?1").bind(siteId));
  if (!site || site.customer_id !== customerId || site.provider !== "wix") redirect(`/c/${customerId}/settings`);
  await database.prepare("UPDATE site_connections SET status = 'revoked', secret_sealed = '' WHERE site_id = ?1").bind(siteId).run();
  revalidatePath(`/c/${customerId}/settings`);
  redirect(`/c/${customerId}/settings?disconnected=${encodeURIComponent(siteId)}`);
}
