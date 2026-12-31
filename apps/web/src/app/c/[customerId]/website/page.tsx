import { notFound, redirect } from "next/navigation";

import "@/components/owner-preview/spaces.css";
import { SiteChoice } from "@/components/site-choice";
import { YourSite } from "@/components/your-site";
import { requireAccess } from "@/lib/auth";
import { resolveDashboardSiteSelection } from "@/lib/dashboard-site-selection";
import { db } from "@/lib/db";
import { listSitesForSwitcher } from "@/lib/sites";
import { readBindings } from "@/lib/views";

/**
 * The Website tab: the site itself.
 *
 * A selected or sole hosted site opens its workspace — the chat and the live site — because
 * that is where the site is changed. Otherwise the owner chooses a site, or sees the first-site
 * or externally managed fallback.
 */
export default async function WebsiteTab({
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
      <div className="ws-root">
        <section className="ws-space" aria-labelledby="ws-website-title">
          <p className="ws-eyebrow">Website</p>
          <h1 id="ws-website-title" className="ws-title">Website</h1>
          <p className="ws-empty">Choose a customer at the top to see their site.</p>
        </section>
      </div>
    );
  }

  const database = await db();
  const requested = (await searchParams)?.siteId;
  const sites = await listSitesForSwitcher(database, customerId);
  const selection = resolveDashboardSiteSelection(sites.map((site) => site.id), requested);
  if (!selection.ok) {
    if (sites.length === 0) notFound();
    return <SiteChoice customerId={customerId} sites={sites} section="website" />;
  }
  if (selection.siteId !== null) redirect(`/c/${customerId}/site/${encodeURIComponent(selection.siteId)}/edit`);

  const customer = await database.prepare("SELECT id FROM customers WHERE id = ?1 AND status != 'retired'").bind(customerId).first();
  if (!customer) notFound();
  const bindings = await readBindings(database, customerId);
  const elsewhere = bindings.some((binding) => binding.system === "platform" || binding.system === "wix_site");
  return (
    <div className="ws-root">
      <section className="ws-space" aria-labelledby="ws-website-title">
        <p className="ws-eyebrow">Website</p>
        <h1 id="ws-website-title" className="ws-title">Website</h1>
        {elsewhere ? (
          <div className="ws-missing">
            <h2 className="ws-h3">This site is managed elsewhere</h2>
            <p className="ws-muted">Connect it and we work on its content where it lives. You can still review its search recommendations meanwhile.</p>
            <div className="ws-actions">
              <a className="ws-cta" href={`/c/${customerId}/site/connect`}>Connect it so we can work on it</a>
              <a className="ws-ghost" href={`/c/${customerId}/seo`}>Open SEO recommendations</a>
              <a className="ws-ghost" href={`/c/${customerId}/analytics`}>Analytics →</a>
            </div>
          </div>
        ) : (
          <YourSite customerId={customerId} site={null} />
        )}
      </section>
    </div>
  );
}
