/**
 * The site's pages, as code (SITE-STANDARD rule 1).
 *
 * Atlas draws every public page it serves in its design folder — src/designs/atlas/pages:
 * home, map, listings, towns, pulse, method and explore (plus the listing and town detail
 * pages resolved by the design's route resolver). Those were already code; the CMS `pages`
 * collection is not read anywhere in this front any more.
 *
 * This module is the front's generic code-page contract, the one the catch-all route reads
 * after the design routes: add a page by adding `src/site/pages/<slug>.ts` with `title`,
 * optional `description`/`image` and `content` (marketing blocks), then list it in
 * `SITE_PAGES`. Remove one by taking it out. A path with no design route and no entry here
 * is a true 404, never a CMS lookup.
 *
 * Atlas currently publishes no generic pages, so the registry is empty: adding /contact or
 * /pricing would be a new public route (and a new entry in front/front-routes.json), not a
 * migration of existing content.
 */
import type { PageContentBlock } from "../../../emdash-env";

export type CodePage = {
	title: string;
	description?: string;
	/** A share image URL (root-relative or absolute), e.g. the SEO panel's image. */
	image?: string;
	content: PageContentBlock[];
};

export const SITE_PAGES: Record<string, CodePage> = {};

export function pageOf(slug: string): CodePage | null {
	return Object.prototype.hasOwnProperty.call(SITE_PAGES, slug) ? SITE_PAGES[slug]! : null;
}
