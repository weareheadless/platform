/**
 * Content: the site's content manager (EmDash, cut down to pages, posts, photos and
 * categories), inside the app. Design and code are not here: the AI webmaster owns them.
 */
import { notFound } from "next/navigation";

import { requireAccess } from "@/lib/auth";
import { db } from "@/lib/db";
import { readSiteForCustomer } from "@/lib/sites";
import "@/components/setup-workspace.css";

export default async function SiteContentPage({ params }: { params: Promise<{ customerId: string; siteId: string }> }) {
  const { customerId, siteId } = await params;
  await requireAccess(customerId);
  const site = await readSiteForCustomer(await db(), customerId, siteId);
  if (!site) notFound();
  if (site.status !== "ready") {
    return (
      <div className="empty-state">
        <p>This content manager is available when the site is ready. You can return to Website to check its status.</p>
        <a className="btn btn-small" href={`/c/${customerId}/site/${site.id}/edit`}>Open Website</a>
      </div>
    );
  }
  return (
    <section className="cms">
      <div className="toolbar cms-toolbar">
        <strong>Pages &amp; photos <span className="muted">· {site.domain ?? "Site content"}</span></strong>
        <a className="chip" href={`/c/${customerId}/site/${site.id}/editor`} target="_blank" rel="noreferrer">
          Open in new tab ↗
        </a>
      </div>
      <iframe src={`/c/${customerId}/site/${site.id}/editor`} title="Pages and photos content manager" className="cms-frame" />
      <p className="muted small">Content is managed here; use Website to change design and layout. If the editor does not load, <a href={`/c/${customerId}/site/${site.id}/editor`} target="_blank" rel="noreferrer">open it in a new tab</a>.</p>
    </section>
  );
}
