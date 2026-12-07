import { requireAccess } from "@/lib/auth";
import { db } from "@/lib/db";
import { FREE_SITES_PER_ACCOUNT } from "@/lib/site-limits";
import { readDesigns } from "@/lib/sites";
import { YourSite } from "@/components/your-site";

/** Making one more site for this account: the same brief and design form as the first one. */
export default async function NewSitePage({
  params,
  searchParams,
}: {
  params: Promise<{ customerId: string }>;
  searchParams: Promise<{ notice?: string }>;
}) {
  const { customerId } = await params;
  await requireAccess(customerId);
  if (customerId === "all") {
    return <p className="empty big">Choose a customer at the top to make a site.</p>;
  }
  const query = await searchParams;
  const database = await db();
  const customer = await database.prepare("SELECT name FROM customers WHERE id = ?1").bind(customerId).first<{ name: string }>();
  return (
    <>
      {query.notice === "free-limit" ? (
        <p className="heads-up">
          You already have {FREE_SITES_PER_ACCOUNT} sites without a plan. To make another, add a plan to one of your existing sites, or delete one.
        </p>
      ) : null}
      <YourSite customerId={customerId} customerName={customer?.name ?? ""} site={null} designs={await readDesigns().catch(() => ({}))} />
    </>
  );
}
