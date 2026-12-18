import type { APIRoute } from "astro";
import { getSite } from "../kit/emdash";
import frontRoutes from "../../front-routes.json";
import {
	collectionSitemapData,
	parseFrontRoutes,
	renderSitemapIndex,
	SITEMAP_COLLECTIONS,
} from "../utils/sitemap";

export const prerender = false;

export const GET: APIRoute = async ({ request }) => {
	const origin = new URL(request.url).origin;
	try {
		const site = await getSite();
		const siteLocales = { locales: site.locales, defaultLocale: site.defaultLocale };
		const collections = [];
		for (const collection of Object.keys(SITEMAP_COLLECTIONS)) {
			const data = await collectionSitemapData(collection, siteLocales);
			if (data.rows.length) collections.push({ collection, pages: data.pages, lastmods: data.lastmods });
		}
		const xml = renderSitemapIndex(origin, collections, parseFrontRoutes(frontRoutes) !== null);
		return new Response(xml, {
			status: 200,
			headers: { "content-type": "application/xml; charset=utf-8", "cache-control": "public, max-age=3600" },
		});
	} catch (error) {
		console.error("[sitemap] failed to generate index", error);
		return new Response("<!-- Failed to generate sitemap -->", { status: 500, headers: { "content-type": "application/xml" } });
	}
};
