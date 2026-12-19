/**
 * The site's pages, as code (SITE-STANDARD rule 1). Generated from the site's CMS dump.
 */
import type { PageContentBlock } from "../../../../../emdash-env";
import { HOME_PAGE } from "./home";
import { CONTACT_PAGE } from "./contact";

export type CodePage = {
	title: string;
	description?: string;
	image?: string;
	content: PageContentBlock[];
};

export const SITE_PAGES: Record<string, CodePage> = {
	"home": HOME_PAGE as CodePage,
	"contact": CONTACT_PAGE as CodePage,
};

export function pageOf(slug: string): CodePage | null {
	return Object.prototype.hasOwnProperty.call(SITE_PAGES, slug) ? SITE_PAGES[slug]! : null;
}
