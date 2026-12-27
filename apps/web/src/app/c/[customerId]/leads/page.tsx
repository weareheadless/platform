import { notFound, redirect } from "next/navigation";

import { YourSite } from "@/components/your-site";
import { requireAccess } from "@/lib/auth";
import { db } from "@/lib/db";
import { readDesigns, readSite } from "@/lib/sites";

/**
 * Leads belong to one site, the same way its Today feed does: this resolves the account's
 * newest site and sends the owner to its Leads page, or offers to make the first site. It is a
 * resolver only, so the nav link works on an account screen that named no site.
 */
export default async function AccountLeadsPage({ params }: { params: Promise<{ customerId: string }> }) {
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
  const site = await readSite(database, customerId);
  if (site) redirect(`/c/${customerId}/site/${site.id}/leads`);

  const customer = await database.prepare("SELECT name FROM customers WHERE id = ?1").bind(customerId).first<{ name: string }>();
  if (!customer) notFound();
  return <YourSite customerId={customerId} customerName={customer.name} site={null} designs={await readDesigns().catch(() => ({}))} />;
}
