/** Preserve the website on dashboard links only. External URLs and website paths stand alone. */
export function feedHref(base: string, href: string, siteId?: string | null): string {
  if (!siteId || !href.startsWith(`${base}/`)) return href;
  const section = href.slice(base.length + 1).split(/[/?#]/, 1)[0];
  if (!section || !["analytics", "content", "opportunities", "seo"].includes(section)) return href;
  const key = section === "analytics" ? "siteId" : "marketingSite";
  return `${href}${href.includes("?") ? "&" : "?"}${key}=${encodeURIComponent(siteId)}`;
}
