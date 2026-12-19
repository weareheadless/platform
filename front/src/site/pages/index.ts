/**
 * The site's pages, as code (SITE-STANDARD rule 1).
 *
 * Each module in this folder exports a page object with its own title, description and sections.
 * Add a page by adding a module here and listing its slug below; remove one by taking it out.
 * Page copy is changed in code, reviewed in preview and published by the owner's press. The CMS
 * holds collections, never pages.
 */
import type { PageContentBlock } from "../../../emdash-env";
import { HOME_PAGE } from "./home";
import { PRICING_PAGE } from "./pricing";
import { CONTACT_PAGE } from "./contact";

export type CodePage = {
	title: string;
	description?: string;
	/** A share image URL (root-relative or absolute), e.g. the SEO panel's image. */
	image?: string;
	content: PageContentBlock[];
};

export const SITE_PAGES: Record<string, CodePage> = {
	home: HOME_PAGE as CodePage,
	pricing: PRICING_PAGE as CodePage,
	contact: CONTACT_PAGE as CodePage,
};

export function pageOf(slug: string): CodePage | null {
	return Object.prototype.hasOwnProperty.call(SITE_PAGES, slug) ? SITE_PAGES[slug]! : null;
}
