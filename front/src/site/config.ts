/**
 * Site configuration that is code, not CMS content (SITE-STANDARD rules 1 and 2).
 *
 * A site repository owns its look, header/footer labels, global CSS/HTML and its code-written
 * pages (src/site/pages/*). The CMS is a database of collections; it holds no page copy, theme
 * or code entries. The AI edits this file (and the page modules) in the site repository, and the
 * change goes live through preview and the owner's press.
 *
 * The values below are the template's sample company ("Halden"). They are starter copy, not a
 * runtime default read from any collection.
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
		font_pairing: "editorial",
		corners: "soft",
		flat_panels: false,
		motion: "calm",
	},
	code: { css: "", head: "", bodyEnd: "" },
	menus: {
		primary: {
			label: "Primary",
			items: [
				{ label: "Platform", url: "/#platform" },
				{ label: "Monitoring", url: "/#monitoring" },
				{ label: "Customers", url: "/#customers" },
				{ label: "Pricing", url: "/pricing" },
				{ label: "Book a demo", url: "/contact" },
			],
		},
		footer_product: {
			label: "Product",
			items: [
				{ label: "Platform", url: "/#platform" },
				{ label: "Monitoring", url: "/#monitoring" },
				{ label: "Pricing", url: "/pricing" },
			],
		},
		footer_company: {
			label: "Company",
			items: [
				{ label: "Customers", url: "/#customers" },
				{ label: "FAQ", url: "/#faq" },
				{ label: "Contact", url: "/contact" },
			],
		},
		footer_support: {
			label: "Support",
			items: [{ label: "Contact us", url: "/contact" }],
		},
	},
};
