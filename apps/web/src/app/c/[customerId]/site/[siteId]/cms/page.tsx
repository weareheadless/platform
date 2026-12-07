/**
 * Content: the site's content manager (EmDash, cut down to pages, posts, photos and
 * categories), inside the app. Design and code are not here: the AI webmaster owns them.
 */
import { notFound } from "next/navigation";

import { Icon } from "@/components/icon";
import { requireAccess } from "@/lib/auth";
import { db } from "@/lib/db";
import { readSiteForCustomer } from "@/lib/sites";

export default async function SiteContentPage({ params }: { params: Promise<{ customerId: string; siteId: string }> }) {
  const { customerId, siteId } = await params;
  await requireAccess(customerId);
  const site = await readSiteForCustomer(await db(), customerId, siteId);
  if (!site) notFound();
  if (site.status !== "ready") {
    return (
      <div className="empty-state">
        <span className="empty-icon"><Icon name="layers" size={22} /></span>
        <p>Your pages, posts and photos appear here once this website is online.</p>
      </div>
    );
  }
  return (
    <section className="cms">
      <div className="toolbar">
        <div className="toolbar-text">
          <strong>Your pages &amp; photos</strong>
          <span className="muted">The words and pictures on your site: products and services, blog posts, testimonials, questions and photos. Your site shows them; for design and layout, ask your AI webmaster in Website.</span>
        </div>
        <a className="chip" href={`/c/${customerId}/site/${site.id}/editor`} target="_blank" rel="noreferrer">
          New tab <Icon name="external" size={14} />
        </a>
      </div>
      <div className="bezel bezel-fill">
        <div className="bezel-core">
          <iframe src={`/c/${customerId}/site/${site.id}/editor`} title="Your pages and photos" className="cms-frame" />
        </div>
      </div>
    </section>
  );
}
