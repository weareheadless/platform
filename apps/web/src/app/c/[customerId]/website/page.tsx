import { redirect } from "next/navigation";

import "@/components/owner-preview/spaces.css";
import { YourSite } from "@/components/your-site";
import { requireAccess } from "@/lib/auth";
import { db } from "@/lib/db";
import { readSite } from "@/lib/sites";
import { readBindings } from "@/lib/views";

/**
 * The Website tab: the site itself.
 *
 * An account with a hosted site lands in its workspace — the chat and the live site — because
 * that is where the site is changed. An account whose site lives elsewhere (Wix, WordPress) is
 * told so rather than being offered a site we cannot edit. Everything about search is the SEO
 * tab, which is a different job: there you read what to change, here you change it.
 */
export default async function WebsiteTab({ params }: { params: Promise<{ customerId: string }> }) {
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
  const [hosted, bindings] = await Promise.all([
    readSite(database, customerId),
    readBindings(database, customerId),
  ]);
  if (hosted) redirect(`/c/${customerId}/site/${hosted.id}/edit`);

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
