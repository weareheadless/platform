/**
 * The front's own static pages, declared by the site's front build.
 *
 * A front repository may declare the public pages its source owns in `front-routes.json`; its
 * build copies that file to `/_front/front-routes.json`. EmDash's sitemap only knows entries in
 * the CMS, so without this the engine's `/sitemap.xml` omits every hand-written page. The engine
 * reads the manifest from the site's own assets and serves `/sitemap-front.xml` beside the
 * collection sitemaps; the index links it only when the manifest exists.
 */

export type FrontRoute = { path: string; alternates?: Record<string, string> };
export type FrontRoutesManifest = { version: 1; routes: FrontRoute[] };

import { readStagedAssetText, type StagedEnvLike } from "./staged-assets.ts";

export const FRONT_ROUTES_ASSET = "/_front/front-routes.json";
export const FRONT_SITEMAP_PATH = "/sitemap-front.xml";

const routePath = (value: unknown): value is string =>
	typeof value === "string" && value.startsWith("/") && !value.startsWith("//") && !/[?#\s]/.test(value) && !value.split("/").includes("..");

/** Parse and validate the manifest; null when it is absent or malformed. */
export function parseFrontRoutes(input: unknown): FrontRoutesManifest | null {
	if (!input || typeof input !== "object" || (input as { version?: unknown }).version !== 1) return null;
	const rawRoutes = (input as { routes?: unknown }).routes;
	if (!Array.isArray(rawRoutes)) return null;
	const routes: FrontRoute[] = [];
	const paths = new Set<string>();
	for (const entry of rawRoutes) {
		if (!entry || typeof entry !== "object") return null;
		const raw = entry as { path?: unknown; alternates?: unknown };
		if (!routePath(raw.path) || paths.has(raw.path)) return null;
		paths.add(raw.path);
		const route: FrontRoute = { path: raw.path };
		if (raw.alternates !== undefined) {
			if (!raw.alternates || typeof raw.alternates !== "object" || Array.isArray(raw.alternates)) return null;
			const alternates: Record<string, string> = {};
			for (const [lang, href] of Object.entries(raw.alternates as Record<string, unknown>)) {
				if (!/^(?:x-default|[a-z]{2,3}(?:-[a-z0-9]{2,8})*)$/i.test(lang) || !routePath(href)) return null;
				alternates[lang] = href;
			}
			if (Object.keys(alternates).length) route.alternates = alternates;
		}
		routes.push(route);
	}
	for (const route of routes) {
		for (const href of Object.values(route.alternates ?? {})) {
			if (!paths.has(href)) return null;
		}
	}
	return { version: 1, routes };
}

/** Read the manifest from the site's own static assets or staged release; null when no front build declared one. */
export async function loadFrontRoutes(
	env: ({ ASSETS?: { fetch: (input: Request) => Promise<Response> } } & StagedEnvLike) | undefined,
	requestUrl: string,
): Promise<FrontRoutesManifest | null> {
	if (env?.ASSETS) {
		try {
			const response = await env.ASSETS.fetch(new Request(new URL(FRONT_ROUTES_ASSET, requestUrl), { method: "GET" }));
			if (response.status === 200) return parseFrontRoutes(await response.json());
			await response.body?.cancel?.();
		} catch (error) {
			console.error("[front-routes] could not read", FRONT_ROUTES_ASSET, error);
		}
	}
	const text = await readStagedAssetText(env, FRONT_ROUTES_ASSET);
	if (text === null) return null;
	try {
		return parseFrontRoutes(JSON.parse(text));
	} catch (error) {
		console.error("[front-routes] could not parse staged", FRONT_ROUTES_ASSET, error);
		return null;
	}
}

function escapeXml(value: string): string {
	return value.replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[character]!);
}

function absolute(origin: string, path: string): string {
	return `${origin.replace(/\/+$/, "")}${path}`;
}

/** `/sitemap-front.xml`: every route the front declared, with its hreflang alternates. */
export function renderFrontSitemap(manifest: FrontRoutesManifest, origin: string): string {
	const lines = [
		'<?xml version="1.0" encoding="UTF-8"?>',
		'<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">',
	];
	for (const route of manifest.routes) {
		lines.push("  <url>");
		lines.push(`    <loc>${escapeXml(absolute(origin, route.path))}</loc>`);
		for (const [lang, href] of Object.entries(route.alternates ?? {})) {
			lines.push(`    <xhtml:link rel="alternate" hreflang="${escapeXml(lang)}" href="${escapeXml(absolute(origin, href))}"/>`);
		}
		lines.push("  </url>");
	}
	lines.push("</urlset>", "");
	return lines.join("\n");
}

/** Add the front sitemap to a sitemap index, leaving it byte-identical when there is no manifest. */
export function addFrontSitemapToIndex(xml: string, origin: string): string {
	const loc = absolute(origin, FRONT_SITEMAP_PATH);
	if (xml.includes(`<loc>${escapeXml(loc)}</loc>`)) return xml;
	if (!/<sitemapindex\b/i.test(xml)) return xml;
	const insertAt = xml.toLowerCase().lastIndexOf("</sitemapindex>");
	if (insertAt < 0) return xml;
	const entry = `  <sitemap>\n    <loc>${escapeXml(loc)}</loc>\n  </sitemap>\n`;
	return `${xml.slice(0, insertAt)}${entry}${xml.slice(insertAt)}`;
}
