/**
 * Site configuration that is code, not CMS content (SITE-STANDARD rules 1 and 2).
 *
 * Costa Atlas owns its look, header/footer labels, global CSS/HTML and its code-written pages
 * (src/site/pages/*) in this repository. The CMS is a database of collections (listings, places,
 * signals, datasets); it holds no page copy, theme or code entries. Changing a value here is a
 * code change: it goes live through preview and the owner's press.
 *
 * These are the values Atlas has shipped with, moved out of the CMS `theme`/`code` entries and the
 * menu collection unchanged: the `atlas` design ("motion calm"), the index menu and the three
 * footer columns. URLs are written once, canonical and unprefixed; the design's shell localizes
 * them per request with the kit's locale helpers (default locale unprefixed, others under
 * `/<locale>`), including fragments such as `/method#what`.
 */

export type SiteMenuLink = { label: string; url: string; target?: string | null };
export type SiteMenu = { label?: string | null; items: SiteMenuLink[] };

export type SiteThemeConfig = {
	/** A design id from src/designs, or empty for the template's default look. */
	design?: string;
	/** Header name; `*asterisks*` mark the emphasised part. Empty uses the site title. */
	wordmark?: string;
	brand_color?: string;
	brand_text_color?: string;
	accent_color?: string;
	background_color?: string;
	surface_color?: string;
	text_color?: string;
	font_pairing?: "editorial" | "modern" | "warm" | "classic";
	corners?: "sharp" | "soft" | "round";
	flat_panels?: boolean;
	motion?: "none" | "calm" | "lively";
};

export type SiteCodeConfig = { css?: string; head?: string; bodyEnd?: string };

export type SiteConfig = {
	theme: SiteThemeConfig;
	code: SiteCodeConfig;
	menus: {
		primary: SiteMenu;
		footer_product: SiteMenu;
		footer_company: SiteMenu;
		footer_support: SiteMenu;
	};
};

export const SITE_CONFIG: SiteConfig = {
	theme: {
		design: "atlas",
		motion: "calm",
	},
	code: { css: "", head: "", bodyEnd: "" },
	menus: {
		primary: {
			label: "Index",
			items: [
				{ label: "Map", url: "/map" },
				{ label: "Listings", url: "/listings" },
				{ label: "Towns", url: "/towns" },
				{ label: "Pulse", url: "/pulse" },
				{ label: "Method", url: "/method" },
			],
		},
		footer_product: {
			label: "Index",
			items: [
				{ label: "Listings", url: "/listings" },
				{ label: "Towns", url: "/towns" },
				{ label: "Pulse", url: "/pulse" },
			],
		},
		footer_company: {
			label: "Data",
			items: [
				{ label: "What is measured", url: "/method#what" },
				{ label: "Freshness", url: "/method#freshness" },
				{ label: "Currency", url: "/method#currency" },
				{ label: "Sources", url: "/method#sources" },
			],
		},
		footer_support: {
			label: "Method",
			items: [
				{ label: "How this works", url: "/method" },
				{ label: "What is around", url: "/method#around" },
			],
		},
	},
};
