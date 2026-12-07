/**
 * Publish the request's own origin on the absolute URLs EmDash stamps into its SEO surfaces.
 *
 * EmDash builds the sitemap index, every `sitemap-<collection>.xml` and the `robots.txt`
 * `Sitemap:` line from its configured site URL (`EMDASH_SITE_URL`, or a stored site url) — which
 * is the site's platform address. So a site served on its owner's domain listed the platform
 * address instead of the domain.
 *
 * Behind the dispatcher the request origin IS the canonical host: a request to a non-canonical
 * host is 301'd there before it reaches the site, and the dispatcher forwards the original Host.
 * So the request origin is the one to publish.
 *
 * The origin to replace is read from the output itself (the first `<loc>`, or the robots
 * `Sitemap:` line), so the rewrite is exact whatever EmDash was configured with — no guessing at
 * `EMDASH_SITE_URL` or the stored url, and an external image URL is left alone.
 */

const LOC_ORIGIN = /<loc>(https?:\/\/[^/\s<]+)/;
const ROBOTS_SITEMAP_ORIGIN = /Sitemap:\s*(https?:\/\/[^/\s]+)/i;

function swapOrigin(text: string, site: string | undefined, origin: string): string {
	return site && site !== origin ? text.split(site).join(origin) : text;
}

/** The origin of the first `<loc>` in a sitemap, rewritten to the request's origin. */
export function rewriteSitemapOrigin(xml: string, origin: string): string {
	return swapOrigin(xml, xml.match(LOC_ORIGIN)?.[1], origin);
}

/** The origin of the robots `Sitemap:` line, rewritten to the request's origin. */
export function rewriteRobotsOrigin(robots: string, origin: string): string {
	return swapOrigin(robots, robots.match(ROBOTS_SITEMAP_ORIGIN)?.[1], origin);
}
