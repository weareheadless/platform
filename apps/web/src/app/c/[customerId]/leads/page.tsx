import { notFound, redirect } from "next/navigation";

import { SiteChoice } from "@/components/site-choice";
import { YourSite } from "@/components/your-site";
import { requireAccess } from "@/lib/auth";
import { resolveDashboardSiteSelection } from "@/lib/dashboard-site-selection";
import { db } from "@/lib/db";
import { listSitesForSwitcher, readDesigns } from "@/lib/sites";

/**
 * Leads belong to one site: send the owner to the selected or sole site's Leads page,
 * let them choose among sites, or offer to make the first site.
 */
export default async function AccountLeadsPage({
  params,
  searchParams,
}: {
  params: Promise<{ customerId: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { customerId } = await params;
  await requireAccess(customerId);

  if (customerId === "all") {
    return (
      <>
        <header className="head">
          <h1>Leads</h1>
        </header>
        <p className="empty">Choose a customer at the top to see the messages their site received.</p>
      </>
    );
  }

  const database = await db();
  const requested = (await searchParams)?.siteId;
  const sites = await listSitesForSwitcher(database, customerId);
  const selection = resolveDashboardSiteSelection(sites.map((site) => site.id), requested);
  if (!selection.ok) {
    if (sites.length === 0) notFound();
    return <SiteChoice customerId={customerId} sites={sites} section="leads" />;
  }
  if (selection.siteId !== null) redirect(`/c/${customerId}/site/${encodeURIComponent(selection.siteId)}/leads`);

  const customer = await database.prepare("SELECT name FROM customers WHERE id = ?1 AND status != 'retired'").bind(customerId).first<{ name: string }>();
  if (!customer) notFound();
  return <YourSite customerId={customerId} customerName={customer.name} site={null} designs={await readDesigns().catch(() => ({}))} />;
}
