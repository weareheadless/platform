/**
 * Site configuration that is code, not CMS content (SITE-STANDARD rules 1 and 2).
 * Generated from the site's CMS dump (theme, code, menus).
 */

export type SiteMenuLink = { label: string; url: string; target?: string | null };
export type SiteMenu = { label?: string | null; items: SiteMenuLink[] };

export type SiteThemeConfig = {
	design?: string;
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
		design: "studio",
		wordmark: "weare*headless*.com",
		font_pairing: "editorial",
		corners: "soft",
		flat_panels: false,
		motion: "none"
	},
	code: {
		css: "",
		head: "",
		bodyEnd: ""
	},
	menus: {
		primary: {
			label: "Primary",
			items: [
				{
					label: "Plans",
					url: "/#plans"
				},
				{
					label: "Work",
					url: "/#work"
				},
				{
					label: "The engine",
					url: "/engine"
				},
				{
					label: "Keep your site",
					url: "/#keep"
				},
				{
					label: "Developers",
					url: "/#developers"
				},
				{
					label: "Let's talk",
					url: "/#contact"
				}
			]
		},
		footer_product: {
			label: "Services",
			items: []
		},
		footer_company: {
			label: "Studio",
			items: []
		},
		footer_support: {
			label: "Help",
			items: []
		}
	}
};
