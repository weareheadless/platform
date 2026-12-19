import { redirect } from "next/navigation";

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
      <>
        <header className="head">
          <h1>Website</h1>
        </header>
        <p className="empty">Choose a customer at the top to see their site.</p>
      </>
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
    <>
      <header className="head">
        <h1>Website</h1>
      </header>
      {elsewhere ? (
        <section className="empty big">
          <h2 className="display-xs">This site is managed elsewhere</h2>
          <p>Connect it and we work on its content where it lives. You can still review its search recommendations meanwhile.</p>
          <a className="btn btn-small" href={`/c/${customerId}/site/connect`}>Connect it so we can work on it</a>
          <a className="btn btn-small" href={`/c/${customerId}/seo`}>Open SEO recommendations</a>
        </section>
      ) : (
        <YourSite customerId={customerId} site={null} />
      )}
    </>
  );
}
