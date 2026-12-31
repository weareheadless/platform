/**
 * The account's Content tab opens the selected or sole site's content manager.
 */
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { Icon } from "@/components/icon";
import { SiteChoice } from "@/components/site-choice";
import { requireAccess } from "@/lib/auth";
import { resolveDashboardSiteSelection } from "@/lib/dashboard-site-selection";
import { db } from "@/lib/db";
import { listSitesForSwitcher } from "@/lib/sites";

export default async function ContentPage({ params, searchParams }: {
  params: Promise<{ customerId: string }>;
  searchParams?: Promise<{ siteId?: string | string[] }>;
}) {
  const { customerId } = await params;
  await requireAccess(customerId);
  const account = `/c/${encodeURIComponent(customerId)}`;
  if (customerId !== "all") {
    const sites = await listSitesForSwitcher(await db(), customerId);
    const selection = resolveDashboardSiteSelection(sites.map((site) => site.id), (await searchParams)?.siteId);
    if (!selection.ok) {
      if (sites.length === 0) notFound();
      return <SiteChoice customerId={customerId} sites={sites} section="cms" />;
    }
    if (selection.siteId !== null) redirect(`${account}/site/${encodeURIComponent(selection.siteId)}/cms`);
  }
  return (
    <div className="empty-state">
      <span className="empty-icon"><Icon name="layers" size={22} /></span>
      <p>{customerId === "all" ? "Choose a customer to see their content." : "Your pages, posts and photos appear here once your website is online."}</p>
      {customerId !== "all" ? <Link className="btn btn-small" href={`${account}/site/new`}>Tell us about your business</Link> : null}
    </div>
  );
}
