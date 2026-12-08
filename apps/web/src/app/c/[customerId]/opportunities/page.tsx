import { redirect } from "next/navigation";

/**
 * The recommendations used to live here, under the Website tab. They are the SEO tab now, and
 * this path only forwards: old bookmarks, feed links and the site workspace's link all keep
 * working, and no page renders twice under two names.
 */
export default async function OpportunitiesRedirect({
  params,
  searchParams,
}: {
  params: Promise<{ customerId: string }>;
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const { customerId } = await params;
  const query = await searchParams;
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) if (value) search.set(key, value);
  const text = search.toString();
  redirect(`/c/${customerId}/seo${text ? `?${text}` : ""}`);
}
