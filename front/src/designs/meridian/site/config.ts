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
		design: "meridian",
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
					label: "Services",
					url: "/#services"
				},
				{
					label: "First visit",
					url: "/#approach"
				},
				{
					label: "Questions",
					url: "/#questions"
				},
				{
					label: "Contact",
					url: "/contact"
				},
				{
					label: "Book an appointment",
					url: "/contact#book"
				}
			]
		},
		footer_product: {
			label: "Services",
			items: [
				{
					label: "Initial assessment",
					url: "/products/initial-assessment"
				},
				{
					label: "Manual therapy",
					url: "/products/manual-therapy"
				},
				{
					label: "Clinical Pilates",
					url: "/products/clinical-pilates"
				},
				{
					label: "All services",
					url: "/#services"
				}
			]
		},
		footer_company: {
			label: "Clinic",
			items: [
				{
					label: "Your first visit",
					url: "/#approach"
				},
				{
					label: "Contact",
					url: "/contact"
				}
			]
		},
		footer_support: {
			label: "Help",
			items: [
				{
					label: "Questions",
					url: "/#questions"
				},
				{
					label: "Book an appointment",
					url: "/contact#book"
				}
			]
		}
	}
};
