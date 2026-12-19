/**
 * The site's look is code (SITE-STANDARD rule 2): the design choice, motion and tokens live in
 * `src/site/config.ts`, and the site's CSS in `src/styles/theme.css`, not in a CMS collection.
 * A change goes live through preview and the owner's press like any other code change. Only the
 * font pairings below are loaded (astro.config.mjs); a theme picks one by name. Colours are
 * plain hex values and apply to light and dark mode alike; leave one empty to keep the
 * template's default.
 */
import { designOf, type DesignInfo } from "../designs";
import { SITE_CONFIG, type SiteThemeConfig } from "../site/config";

export const FONT_PAIRINGS = {
	editorial: { body: "--font-inter", display: "--font-instrument" },
	modern: { body: "--font-dm-sans", display: "--font-space-grotesk" },
	warm: { body: "--font-dm-sans", display: "--font-fraunces" },
	classic: { body: "--font-inter", display: "--font-playfair" },
} as const;
export type FontPairing = keyof typeof FONT_PAIRINGS;

const CORNERS = {
	sharp: { sm: "2px", base: "3px", lg: "4px", xl: "6px", media: "6px", sheet: "8px" },
	soft: null, // the template's defaults
	round: { sm: "12px", base: "16px", lg: "24px", xl: "28px", media: "36px", sheet: "clamp(28px, 3vw, 44px)" },
} as const;

const HEX = /^#[0-9a-fA-F]{6}$/;

export const MOTION = ["none", "calm", "lively"] as const;
export type Motion = (typeof MOTION)[number];

export type ResolvedTheme = { css: string; fonts: { body: string; display: string }; motion: Motion; design: DesignInfo | null; wordmark: string | null; isPreview: boolean };

function color(value: string | undefined): string | null {
	return value && HEX.test(value.trim()) ? value.trim() : null;
}

export function themeCss(data: SiteThemeConfig): { css: string; fonts: { body: string; display: string }; motion: Motion; design: DesignInfo | null; wordmark: string | null } {
	const design = designOf(data.design);
	const pairing = (data.font_pairing && data.font_pairing in FONT_PAIRINGS ? data.font_pairing : "editorial") as FontPairing;
	// A design brings its own fonts; the pairing applies to the default look only.
	const fonts = design ? design.fontVars : FONT_PAIRINGS[pairing];
	const rules: string[] = [`--font-body: var(${fonts.body});`, `--font-display: var(${fonts.display});`];
	const set = (name: string, value: string | null) => value && rules.push(`${name}: ${value};`);
	set("--color-brand", color(data.brand_color));
	set("--color-on-brand", color(data.brand_text_color));
	set("--color-accent", color(data.accent_color));
	set("--color-bg", color(data.background_color));
	set("--color-surface", color(data.surface_color));
	set("--color-text", color(data.text_color));
	// The same choices for a design, which reads them as var(--t-brand, <its own default>).
	set("--t-brand", color(data.brand_color));
	set("--t-on-brand", color(data.brand_text_color));
	set("--t-accent", color(data.accent_color));
	set("--t-bg", color(data.background_color));
	set("--t-surface", color(data.surface_color));
	set("--t-text", color(data.text_color));
	const corners = CORNERS[(data.corners ?? "soft") as keyof typeof CORNERS];
	if (corners) {
		set("--radius-sm", corners.sm);
		set("--radius", corners.base);
		set("--radius-lg", corners.lg);
		set("--radius-xl", corners.xl);
		set("--radius-media", corners.media);
		set("--radius-sheet", corners.sheet);
	}
	if (data.flat_panels) {
		set("--glow-daylight", "none");
		set("--glow-dusk", "none");
	}
	const motion = (MOTION as readonly string[]).includes(data.motion ?? "") ? (data.motion as Motion) : "calm";
	return { css: `:root{${rules.join("")}}`, fonts, motion, design, wordmark: data.wordmark?.trim() || null };
}

/** The site's code theme. Kept async so callers do not depend on where the config lives. */
export async function resolveTheme(): Promise<ResolvedTheme> {
	return { ...themeCss(SITE_CONFIG.theme), isPreview: false };
}
