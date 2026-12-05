/**
 * Content: the site's content manager (EmDash, cut down to pages, posts, photos and
 * categories), inside the app. Design and code are not here: the AI webmaster owns them.
 */
import Link from "next/link";

import { Icon } from "@/components/icon";
import { requireAccess } from "@/lib/auth";
import { db } from "@/lib/db";
import { readSite } from "@/lib/sites";

export default async function ContentPage({ params }: { params: Promise<{ customerId: string }> }) {
  const { customerId } = await params;
  await requireAccess(customerId);
  const site = customerId === "all" ? null : await readSite(await db(), customerId);
  if (!site || site.status !== "ready") {
    return (
      <div className="empty-state">
        <span className="empty-icon"><Icon name="layers" size={22} /></span>
        <p>{customerId === "all" ? "Choose a customer to see their content." : "Your pages, posts and photos appear here once your website is online."}</p>
        {customerId !== "all" ? <Link className="btn btn-small" href={`/c/${customerId}/opportunities`}>Create my website</Link> : null}
      </div>
    );
  }
  return (
    <section className="cms">
      <div className="toolbar">
        <div className="toolbar-text">
          <strong>Your content</strong>
          <span className="muted">Products and services, blog posts, testimonials, questions and photos. Your site shows them; for design and layout, ask your AI webmaster in Website.</span>
        </div>
        <a className="chip" href={`/c/${customerId}/editor`} target="_blank" rel="noreferrer">
          New tab <Icon name="external" size={14} />
        </a>
      </div>
      <div className="bezel bezel-fill">
        <div className="bezel-core">
          <iframe src={`/c/${customerId}/editor`} title="Your content" className="cms-frame" />
        </div>
      </div>
    </section>
  );
}
