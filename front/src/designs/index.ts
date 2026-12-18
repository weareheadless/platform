/**
 * The design packs. A design is a folder src/designs/<id>/ holding everything it needs:
 *
 *   design.json   name, what it suits, fonts (loaded by astro.config.mjs), its pages
 *   blocks.json   its section types, each named <id>_<name> (composed into seed/seed.json)
 *   blocks/*.astro one component per section type: blocks/Hero.astro renders <id>_hero
 *   Shell.astro   its header, footer and page frame (props: ShellProps, plus a slot)
 *   design.css    all its CSS, scoped under html[data-design="<id>"]; injected only when active
 *   motion.ts     its effects (default export, run after first paint); loaded only when active
 *   pack.json     its starter: theme, settings, menus, pages and collection entries
 *   recipe.md     the creative brief the AI follows to fill it for a business
 *   Product.astro its product page, Post.astro its blog post page (optional; props { entry })
 *
 * Nothing outside the folder names a design, so designs are added or changed independently.
 */
import type { AstroComponentFactory } from "astro/runtime/server/index.js";

export type DesignInfo = {
	id: string;
	name: string;
	tagline: string;
	bestFor: string[];
	ecommerce: boolean;
	fontVars: { body: string; display: string };
	pages: string[];
};

export type ShellProps = {
	siteTitle: string;
	siteTagline: string | null;
	siteLogo: { url: string; alt?: string; width?: number; height?: number } | null;
	nav: { label: string; url: string; target?: string | null }[];
	buttons: { label: string; url: string; target?: string | null }[];
	footerColumns: { heading?: string | null; items: { label: string; url: string }[] }[];
	year: number;
	path: string;
	/** The page's language: the site's default locale (unprefixed) or another configured locale. */
	locale: string;
	/** The site's published locale setup (default unprefixed, other locales under `/<locale>`). */
	siteLocales?: { locales: string[]; defaultLocale: string };
	/** The site's header name, when the theme sets one; `*asterisks*` mark the bold part. */
	wordmark?: string | null;
	/** The photographers of the photos on this page, for the footer's credit line. */
	photoCredits?: { name: string; url?: string | null }[];
};

const infos = import.meta.glob<DesignInfo>("./*/design.json", { eager: true, import: "default" });
const shells = import.meta.glob<AstroComponentFactory>("./*/Shell.astro", { eager: true, import: "default" });
const styles = import.meta.glob<string>("./*/design.css", { eager: true, query: "?raw", import: "default" });
const packs = import.meta.glob<Record<string, unknown>>("./*/pack.json", { eager: true, import: "default" });
const products = import.meta.glob<AstroComponentFactory>("./*/Product.astro", { eager: true, import: "default" });
const posts = import.meta.glob<AstroComponentFactory>("./*/Post.astro", { eager: true, import: "default" });
const blocks = import.meta.glob<AstroComponentFactory>("./*/blocks/*.astro", { eager: true, import: "default" });

const idOf = (path: string) => path.split("/")[1]!;

export const DESIGNS: Record<string, DesignInfo> = Object.fromEntries(Object.entries(infos).map(([path, info]) => [idOf(path), { ...info, id: idOf(path) }]));

export function designOf(id: string | null | undefined): DesignInfo | null {
	return id && DESIGNS[id] ? DESIGNS[id] : null;
}

export function shellOf(id: string): AstroComponentFactory | null {
	return shells[`./${id}/Shell.astro`] ?? null;
}

/** The design's CSS, whitespace collapsed (it is inlined in every page of a site using it). */
const cssCache = new Map<string, string>();
export function cssOf(id: string): string {
	if (!cssCache.has(id)) {
		const raw = styles[`./${id}/design.css`] ?? "";
		cssCache.set(id, raw.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\s+/g, " ").replace(/\s*([{};,>])\s*/g, "$1").replace(/:\s+/g, ":").replace(/;}/g, "}").trim());
	}
	return cssCache.get(id)!;
}

/** The design's own product page and post page (optional; the default page is used otherwise). */
export function productPageOf(id: string | undefined): AstroComponentFactory | null {
	return id ? (products[`./${id}/Product.astro`] ?? null) : null;
}
export function postPageOf(id: string | undefined): AstroComponentFactory | null {
	return id ? (posts[`./${id}/Post.astro`] ?? null) : null;
}

export function packOf(id: string): Record<string, unknown> | null {
	return packs[`./${id}/pack.json`] ?? null;
}

/** Section components of every design, by section type: <id>_<file name in snake case>. */
export const DESIGN_BLOCKS: Record<string, AstroComponentFactory> = Object.fromEntries(
	Object.entries(blocks).map(([path, component]) => {
		const [, id, , file] = path.split("/");
		const name = file!.replace(/\.astro$/, "").replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
		return [`${id}_${name}`, component];
	}),
);
