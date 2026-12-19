/**
 * The account's Content tab: it sends the account to its most recent site's content manager, or
 * shows the empty state when it has no site.
 */
import Link from "next/link";
import { redirect } from "next/navigation";

import { Icon } from "@/components/icon";
import { requireAccess } from "@/lib/auth";
import { db } from "@/lib/db";
import { readSite } from "@/lib/sites";

export default async function ContentPage({ params }: { params: Promise<{ customerId: string }> }) {
  const { customerId } = await params;
  await requireAccess(customerId);
  const site = customerId === "all" ? null : await readSite(await db(), customerId);
  if (site) redirect(`/c/${customerId}/site/${site.id}/cms`);
  return (
    <div className="empty-state">
      <span className="empty-icon"><Icon name="layers" size={22} /></span>
      <p>{customerId === "all" ? "Choose a customer to see their content." : "Your pages, posts and photos appear here once your website is online."}</p>
      {customerId !== "all" ? <Link className="btn btn-small" href={`/c/${customerId}/site/new`}>Tell us about your business</Link> : null}
    </div>
  );
}
