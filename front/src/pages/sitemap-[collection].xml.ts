import type { APIRoute } from "astro";
import { getSite } from "../kit/emdash";
import {
	collectionSitemapData,
	parseCollectionSitemapName,
	renderCollectionSitemapPage,
	SITEMAP_COLLECTIONS,
	SITEMAP_PAGE_SIZE,
} from "../utils/sitemap";

export const prerender = false;

const xmlNotFound = (body: string) => new Response(body, { status: 404, headers: { "content-type": "application/xml" } });

export const GET: APIRoute = async ({ params, request }) => {
	const name = String((params as { collection?: string }).collection ?? "");
	const parsed = parseCollectionSitemapName(name);
	if (!parsed || !SITEMAP_COLLECTIONS[parsed.collection]) return xmlNotFound("<!-- Sitemap not found -->");
	try {
		const site = await getSite();
		const siteLocales = { locales: site.locales, defaultLocale: site.defaultLocale };
		const data = await collectionSitemapData(parsed.collection, siteLocales);
		if (!data.rows.length || parsed.page > data.pages) return xmlNotFound("<!-- Collection not found or empty -->");
		const pageRows = data.rows.slice((parsed.page - 1) * SITEMAP_PAGE_SIZE, parsed.page * SITEMAP_PAGE_SIZE);
		const xml = renderCollectionSitemapPage(parsed.collection, pageRows, data.rows, new URL(request.url).origin, siteLocales);
		if (!xml) return xmlNotFound("<!-- Collection not found or empty -->");
		return new Response(xml, {
			status: 200,
			headers: { "content-type": "application/xml; charset=utf-8", "cache-control": "public, max-age=3600" },
		});
	} catch (error) {
		console.error("[sitemap] failed to generate", parsed.collection, error);
		return new Response("<!-- Failed to generate sitemap -->", { status: 500, headers: { "content-type": "application/xml" } });
	}
};
