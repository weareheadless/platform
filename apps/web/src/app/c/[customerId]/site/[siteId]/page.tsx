import { notFound, redirect } from "next/navigation";

import { renderLiveToday } from "@/components/owner-today";
import { YourSite } from "@/components/your-site";
import { requireAccess } from "@/lib/auth";
import { db } from "@/lib/db";
import { readDesigns, readSiteForCustomer } from "@/lib/sites";

/** Query keys that belong to the site workspace (billing, domain, tabs); old links keep working. */
const WORKSPACE_KEYS = ["tab", "cursor", "billing", "cs", "domain", "domain_error", "domain_search", "domain_bought", "delete"] as const;

/**
 * One site's Today, the owner's home (the same page `/feed?siteId=` shows; the feed's actions
 * return here). A site still being made shows the creation screen instead; a link that meant the
 * workspace (a billing return, a domain search) is sent there.
 */
export default async function SiteFeedPage({
  params,
  searchParams,
}: {
  params: Promise<{ customerId: string; siteId: string }>;
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const { customerId, siteId } = await params;
  const session = await requireAccess(customerId);
  const query = await searchParams;
  const database = await db();
  const site = await readSiteForCustomer(database, customerId, siteId);
  if (!site) notFound();

  const forwarded = WORKSPACE_KEYS.filter((key) => query[key]);
  if (forwarded.length) {
    const kept = new URLSearchParams();
    for (const key of forwarded) kept.set(key, query[key]!);
    redirect(`/c/${customerId}/site/${siteId}/edit?${kept.toString()}`);
  }

  if (site.status !== "ready") {
    const customer = await database.prepare("SELECT name FROM customers WHERE id = ?1").bind(customerId).first<{ name: string }>();
    return <YourSite customerId={customerId} customerName={customer?.name ?? ""} site={site} designs={await readDesigns().catch(() => ({}))} />;
  }

  return renderLiveToday({ database, session, customerId, site, query });
}
