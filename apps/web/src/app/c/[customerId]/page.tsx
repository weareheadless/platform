import { redirect } from "next/navigation";

export default async function CustomerIndex({ params, searchParams }: {
  params: Promise<{ customerId: string }>;
  searchParams: Promise<{ siteId?: string | string[] }>;
}) {
  const { customerId } = await params;
  const feed = `/c/${encodeURIComponent(customerId)}/feed`;
  if (customerId === "all") redirect(feed);

  const { siteId } = await searchParams;
  // Keep empty and repeated selections intact so Today can refuse them.
  const query = new URLSearchParams();
  if (Array.isArray(siteId)) {
    for (const value of siteId) query.append("siteId", value);
  } else if (siteId !== undefined) {
    query.set("siteId", siteId);
  }
  const suffix = query.toString();
  redirect(suffix ? `${feed}?${suffix}` : feed);
}
