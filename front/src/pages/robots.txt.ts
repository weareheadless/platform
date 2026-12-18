/**
 * robots.txt with the request's own origin on its Sitemap line and the site's published robots
 * settings (custom robots.txt, AI-training opt-out). Mirrors the platform engine route; local
 * preview keeps the same content, uncached while the site is in staging.
 */
import type { APIRoute } from "astro";
import { getSiteSettings } from "../kit/emdash";

export const prerender = false;

const AI_TRAINING_CRAWLERS = [
	"Amazonbot",
	"Applebot-Extended",
	"Bytespider",
	"CCBot",
	"ClaudeBot",
	"Google-Extended",
	"GPTBot",
	"meta-externalagent",
];

const AI_TRAINING_RULES = [
	"# Disallow AI training",
	"User-agent: *",
	"Content-Signal: search=yes, ai-train=no",
	"Disallow:",
	...AI_TRAINING_CRAWLERS.flatMap((agent) => ["", `User-agent: ${agent}`, "Disallow: /"]),
].join("\n");

export const GET: APIRoute = async ({ request }) => {
	const origin = new URL(request.url).origin;
	const settings = await getSiteSettings();
	const sitemapUrl = `${origin}/sitemap.xml`;
	const cacheControl = settings.staging ? "no-store" : "public, max-age=86400";
	const disallowAiTraining = settings.seo?.disallowAiTraining === true;
	let content: string;
	if (typeof settings.seo?.robotsTxt === "string" && settings.seo.robotsTxt.trim()) {
		content = settings.seo.robotsTxt;
		if (disallowAiTraining) content = `${content.trimEnd()}\n\n${AI_TRAINING_RULES}\n`;
		if (!content.toLowerCase().includes("sitemap:")) content = `${content.trimEnd()}\n\nSitemap: ${sitemapUrl}\n`;
	} else {
		content = [
			"User-agent: *",
			"Allow: /",
			"",
			"# Disallow admin and API routes",
			"Disallow: /_emdash/",
			"",
			...(disallowAiTraining ? [AI_TRAINING_RULES, ""] : []),
			`Sitemap: ${sitemapUrl}`,
			"",
		].join("\n");
	}
	return new Response(content, {
		status: 200,
		headers: { "content-type": "text/plain; charset=utf-8", "cache-control": cacheControl },
	});
};
