#!/usr/bin/env node
/**
 * Atlas W3 HTTP verification (no browser, read-only GETs) against the local preview.
 * Records per-strand JSON reports under docs/evidence/atlas-website-readiness/w3/.
 *
 *   node scripts/verify-atlas-w3-http.mjs [baseUrl] [outRoot]
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const base = (process.argv[2] ?? "http://127.0.0.1:4348").replace(/\/$/, "");
const outRoot = process.argv[3] ?? "docs/evidence/atlas-website-readiness/w3";
// Canonical origin the served site declares for itself (staging overrides it; local
// front preview answers on 4349 while the proxy base is 4348).
const siteOrigin = (process.env.ATLAS_SITE_ORIGIN ?? new URL(base).origin).replace(/\/$/, "");
const reports = { seo: [], locales: [], sitemap: [], "404s": [] };
let passed = 0;
let failed = 0;

function check(strand, label, condition, detail = "") {
	const pass = Boolean(condition);
	if (pass) passed += 1;
	else failed += 1;
	reports[strand].push({ label, pass, detail });
	console.log(`${pass ? "ok  " : "FAIL"} [${strand}] ${label}${detail ? ` (${detail})` : ""}`);
}

async function get(path) {
	const res = await fetch(base + path, { redirect: "manual" });
	const body = await res.text();
	return { path, status: res.status, type: res.headers.get("content-type") ?? "", body };
}

function decode(value) {
	return value
		.replace(/&#39;/g, "'")
		.replace(/&quot;/g, '"')
		.replace(/&amp;/g, "&")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">");
}
function attrs(tag) {
	const out = {};
	for (const m of tag.matchAll(/([a-zA-Z0-9:-]+)="([^"]*)"/g)) out[m[1].toLowerCase()] = decode(m[2]);
	return out;
}
function parseHead(html) {
	const head = html.slice(0, html.indexOf("</head>") + 7);
	const metas = [...head.matchAll(/<meta\b[^>]*>/g)].map((m) => attrs(m[0]));
	const links = [...head.matchAll(/<link\b[^>]*>/g)].map((m) => attrs(m[0]));
	const ld = [...html.matchAll(/<script\b[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
	const h1s = [...html.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/g)].map((m) => decode(m[1].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim()));
	return {
		htmlLang: /<html\b[^>]*\blang="([^"]+)"/.exec(html)?.[1] ?? null,
		title: decode(/<title>([\s\S]*?)<\/title>/.exec(html)?.[1] ?? ""),
		description: metas.find((m) => m.name === "description")?.content ?? null,
		robots: metas.filter((m) => m.name === "robots").map((m) => m.content),
		canonical: links.find((l) => l.rel === "canonical")?.href ?? null,
		alternates: links.filter((l) => l.rel === "alternate").map((l) => ({ hreflang: l.hreflang, href: l.href })),
		icons: links.filter((l) => l.rel === "icon"),
		ld: ld.map((raw) => {
			try { return { valid: true, value: JSON.parse(raw), raw }; }
			catch (error) { return { valid: false, error: String(error), raw }; }
		}),
		h1s,
	};
}
function pathOf(href) {
	try { return new URL(href, base).pathname; } catch { return null; }
}
function navLinks(html) {
	return [...html.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>/g)].map((m) => decode(m[1]));
}
function linksWithAttr(html, selectorAttr, value) {
	// Matches an anchor whose attribute list contains selectorAttr="value"; returns its href.
	const links = [...html.matchAll(/<a\b([^>]*)>/g)];
	return links
		.map((m) => attrs(`<a ${m[1]}>`))
		.filter((a) => a[selectorAttr] === value)
		.map((a) => ({ href: a.href, text: "" }));
}

// ---------------------------------------------------------------------------------------------
// 1. SEO heads (localized title/description/canonical/alternates/noindex/favicon/JSON-LD)
// ---------------------------------------------------------------------------------------------
const pairs = [
	["/", "/es", "home"],
	["/listings", "/es/listings", "listings"],
	["/towns", "/es/towns", "towns"],
	["/pulse", "/es/pulse", "pulse"],
	["/method", "/es/method", "method"],
	["/explore", "/es/explore", "explore landing"],
	["/map", "/es/map", "map"],
	["/listings/muwan", "/es/listings/muwan", "listing detail"],
	["/towns/tulum", "/es/towns/tulum", "town detail"],
];
const heads = new Map();
for (const [enPath, esPath, label] of pairs) {
	const en = await get(enPath);
	const es = await get(esPath);
	const enHead = parseHead(en.body);
	const esHead = parseHead(es.body);
	heads.set(enPath, enHead);
	heads.set(esPath, esHead);
	check("seo", `${label} EN 200 html lang/title/description`, en.status === 200 && enHead.htmlLang === "en" && enHead.title && enHead.description, `${en.status} ${enHead.title}`);
	check("seo", `${label} ES 200 html lang/title/description`, es.status === 200 && esHead.htmlLang === "es" && esHead.title && esHead.description, `${es.status} ${esHead.title}`);
	check("seo", `${label} ES title/description localized (differs from EN)`, esHead.title !== enHead.title || esHead.description !== enHead.description, `${enHead.title} / ${esHead.title}`);
	check("seo", `${label} preview noindex,nofollow on EN+ES`, enHead.robots.some((r) => /noindex/i.test(r)) && enHead.robots.some((r) => /nofollow/i.test(r)) && esHead.robots.some((r) => /noindex/i.test(r)) && esHead.robots.some((r) => /nofollow/i.test(r)), `${enHead.robots} / ${esHead.robots}`);
	check("seo", `${label} canonical self on EN+ES`, pathOf(enHead.canonical) === enPath && pathOf(esHead.canonical) === esPath, `${enHead.canonical} / ${esHead.canonical}`);
	for (const [head, lang, path] of [[enHead, "en", enPath], [esHead, "es", esPath]]) {
		const alts = Object.fromEntries(head.alternates.map((a) => [a.hreflang, pathOf(a.href)]));
		check("seo", `${label} ${lang} → ${path} hreflang en/es/x-default`, alts.en === enPath && alts.es === esPath && alts["x-default"] === enPath, JSON.stringify(alts));
		check("seo", `${label} ${lang} → ${path} favicon`, head.icons.some((i) => i.href === "/_front/favicon.svg"), JSON.stringify(head.icons));
		check("seo", `${label} ${lang} → ${path} JSON-LD valid`, head.ld.length > 0 && head.ld.every((entry) => entry.valid), `${head.ld.length} blocks`);
	}
	check("seo", `${label} exactly one h1 EN+ES`, enHead.h1s.length === 1 && esHead.h1s.length === 1, `${enHead.h1s.length}/${esHead.h1s.length}`);
}
// Listing JSON-LD carries Product facts with no fabricated offer/availability.
for (const path of ["/listings/muwan", "/es/listings/muwan", "/listings/abund", "/es/listings/abund"]) {
	const page = await get(path);
	const head = parseHead(page.body);
	const product = head.ld.map((entry) => entry.value).find((value) => value?.["@type"] === "Product");
	const rawProduct = head.ld.find((entry) => entry.valid && entry.value?.["@type"] === "Product")?.raw ?? "";
	check("seo", `${path} Product JSON-LD with no fabricated offers/availability`, product && !("offers" in product) && !/schema\.org\/(InStock|LimitedAvailability|OutOfStock)/.test(rawProduct), rawProduct.slice(0, 160));
}
{
	const page = await get("/es/listings/muwan");
	const head = parseHead(page.body);
	const product = head.ld.map((entry) => entry.value).find((value) => value?.["@type"] === "Product");
	check("seo", "/es/listings/muwan Product inLanguage es and localized description", product?.inLanguage === "es" && /Muwan se ubica/.test(product?.description ?? ""), String(product?.inLanguage));
	const home = parseHead((await get("/")).body);
	const sites = home.ld.map((entry) => entry.value).filter((value) => value?.["@type"] === "WebSite");
	const site = sites[0];
	check("seo", "home has one complete WebSite JSON-LD (@id, name, url) and no duplicate", sites.length === 1 && Boolean(site?.["@id"]) && Boolean(site?.name) && Boolean(site?.url), JSON.stringify(sites));
}
check("seo", "ES listing meta description is published Spanish prose", /Muwan se ubica/.test(heads.get("/es/listings/muwan").description ?? "") && heads.get("/es/listings/muwan").description !== heads.get("/listings/muwan").description, "localized description");

// ---------------------------------------------------------------------------------------------
// 2. Locale routing / Shell / translated alternates
// ---------------------------------------------------------------------------------------------
{
	const enListings = await get("/listings?town=tulum&sort=name");
	const esListings = await get("/es/listings?town=tulum&sort=name");
	const enNav = navLinks(enListings.body);
	const esNav = navLinks(esListings.body);
	check("locales", "EN page nav uses unprefixed default-locale links", enNav.includes("/listings") && enNav.includes("/towns") && enNav.includes("/method") && !enNav.includes("/es/listings"), enNav.filter((h) => h.startsWith("/")).slice(0, 12).join(","));
	check("locales", "ES page nav uses /es-prefixed links", esNav.includes("/es/listings") && esNav.includes("/es/towns") && esNav.includes("/es/method") && esNav.includes("/es"), esNav.filter((h) => h.startsWith("/")).slice(0, 12).join(","));
	check("locales", "ES Shell language switch returns to EN and preserves the query", esListings.body.includes('href="/listings?town=tulum&amp;sort=name"') || esListings.body.includes('href="/listings?town=tulum&sort=name"'), "query preserved");
	check("locales", "EN Shell language switch goes to /es and preserves the query", enListings.body.includes('href="/es/listings?town=tulum&amp;sort=name"') || enListings.body.includes('href="/es/listings?town=tulum&sort=name"'), "query preserved");
	const esHome = await get("/es");
	check("locales", "ES home wordmark points /es and EN switch points /", esHome.body.includes('class="ca-wordmark" href="/es"') && esHome.body.includes('hreflang="en"'), "");
	check("locales", "EN home wordmark points / and ES switch points /es", (await get("/")).body.includes('class="ca-lang" href="/es"'), "");
	const akashaHead = parseHead((await get("/es/listings/akasha")).body);
	const akashaAlts = Object.fromEntries(akashaHead.alternates.map((x) => [x.hreflang, pathOf(x.href)]));
	check("locales", "ES listing detail alternates translated slugs (same-slug projection) and canonical self", akashaHead.canonical?.endsWith("/es/listings/akasha") && akashaAlts.en === "/listings/akasha" && akashaAlts.es === "/es/listings/akasha" && akashaAlts["x-default"] === "/listings/akasha", "akasha");
	const esTown = parseHead((await get("/es/towns/tulum")).body);
	check("locales", "ES town head meta description localized", /\d+ listados en Tulum/.test(esTown.description ?? ""), String(esTown.description));
	check("locales", "ES detail back-to-explore link stays in /es", (await get("/es/listings/muwan")).body.includes('/es/explore?city=tulum&dev=muwan') || (await get("/es/listings/muwan")).body.includes('/es/explore?city=tulum&amp;dev=muwan'), "back link");
	const exploreUnknown = await get("/explore?city=not-real");
	check("locales", "/explore?city=not-real remains honest 200 message (W2 contract, no fake place)", exploreUnknown.status === 200 && /not published|no est[aá] publicado/i.test(exploreUnknown.body) && !exploreUnknown.body.includes("data-explore-row"), `${exploreUnknown.status}`);
}

// ---------------------------------------------------------------------------------------------
// 3. True 404s (HTTP status, localized NotFound, unsupported locales, noindex)
// ---------------------------------------------------------------------------------------------
{
	const cases = [
		["/listings/not-a-real-listing", 404, "en", "This page is not part of the index."],
		["/es/listings/not-a-real-listing", 404, "es", "Esta página no forma parte del índice."],
		["/towns/not-a-real-town", 404, "en", "This page is not part of the index."],
		["/es/towns/not-a-real-town", 404, "es", "Esta página no forma parte del índice."],
		["/404", 404, "en", "This page is not part of the index."],
		["/es/404", 404, "es", "Esta página no forma parte del índice."],
		["/not-a-real-path", 404, "en", "This page is not part of the index."],
		["/es/not-a-real-path", 404, "es", "Esta página no forma parte del índice."],
		["/en", 404, "en", "This page is not part of the index."],
		["/en/listings", 404, "en", "This page is not part of the index."],
		["/fr", 404, "en", "This page is not part of the index."],
		["/fr/listings", 404, "en", "This page is not part of the index."],
		["/fr/towns/tulum", 404, "en", "This page is not part of the index."],
		["/de/explore", 404, "en", "This page is not part of the index."],
	];
	for (const [path, status, lang, heading] of cases) {
		const res = await get(path);
		const head = parseHead(res.body);
		check("404s", `${path} → HTTP ${status}, localized NotFound ${lang}, noindex`, res.status === status && head.htmlLang === lang && head.h1s[0] === heading && head.robots.some((r) => /noindex/i.test(r)), `${res.status} lang=${head.htmlLang} h1=${JSON.stringify(head.h1s[0])}`);
		const expectedHome = lang === "es" ? "/es" : "/";
		const expectedListings = lang === "es" ? "/es/listings" : "/listings";
		check("404s", `${path} NotFound links stay in ${lang}`, res.body.includes(`class="ca-btn ca-btn--solid" href="${expectedHome}"`) && res.body.includes(`class="ca-btn ca-btn--ghost" href="${expectedListings}"`), `${expectedHome} ${expectedListings}`);
	}
	const known = [
		["/listings/muwan", 200], ["/es/listings/muwan", 200],
		["/towns/tulum", 200], ["/es/towns/tulum", 200],
		["/listings", 200], ["/es/listings", 200],
		["/404", 404], ["/es/404", 404],
	];
	const table = [];
	for (const [path, expected] of known) {
		const res = await get(path);
		const head = parseHead(res.body);
		table.push({ path, status: res.status, expected, lang: head.htmlLang, h1: head.h1s[0] ?? null, robots: head.robots });
	}
	check("404s", "known pages 200 while /404 and /es/404 stay 404", table.every((row) => row.status === row.expected), JSON.stringify(table.map((r) => [r.path, r.status])));
	reports["404s"].table = table;
}

// ---------------------------------------------------------------------------------------------
// 4. Sitemap / robots / favicon (match engine sitemap rules)
// ---------------------------------------------------------------------------------------------
{
	const index = await get("/sitemap.xml");
	const indexLocs = [...index.body.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => pathOf(m[1]));
	check("sitemap", "/sitemap.xml 200 XML index with front + listings + places", index.status === 200 && index.type.includes("xml") && indexLocs.join(",") === "/sitemap-front.xml,/sitemap-listings.xml,/sitemap-places.xml", indexLocs.join(","));
	const front = await get("/sitemap-front.xml");
	const frontUrls = [...front.body.matchAll(/<url>/g)].length;
	check("sitemap", "/sitemap-front.xml lists all 12 declared front routes with xhtml alternates and no map route", front.status === 200 && frontUrls === 12 && front.body.includes(`<loc>${siteOrigin}/</loc>`) && front.body.includes(`hreflang="es" href="${siteOrigin}/es"`) && front.body.includes('hreflang="x-default"') && !front.body.includes(`<loc>${siteOrigin}/map</loc>`) && !front.body.includes(`<loc>${siteOrigin}/es/map</loc>`), `${frontUrls} urls`);
	const listings = await get("/sitemap-listings.xml");
	const listingUrls = [...listings.body.matchAll(/<url>/g)].length;
	check("sitemap", "/sitemap-listings.xml 200, 144 localized listing URLs (72 indexable EN + 72 ES) and no thin listing", listings.status === 200 && listingUrls === 144 && !listings.body.includes(`<loc>${siteOrigin}/listings/namaste</loc>`) && !listings.body.includes(`<loc>${siteOrigin}/es/listings/namaste</loc>`) && !/<loc>[^<]*\?/.test(listings.body), `${listings.status} ${listingUrls}`);
	check("sitemap", "listing sitemap localized URLs + translation alternates + x-default", listings.body.includes(`<loc>${siteOrigin}/listings/abund</loc>`) && listings.body.includes(`<loc>${siteOrigin}/es/listings/abund</loc>`) && listings.body.includes(`<xhtml:link rel="alternate" hreflang="es" href="${siteOrigin}/es/listings/abund" />`) && listings.body.includes(`<xhtml:link rel="alternate" hreflang="x-default" href="${siteOrigin}/listings/abund" />`), "abund");
	const originRe = siteOrigin.replace(/\./g, "\\.");
	check("sitemap", "listing sitemap has no non-default locale unprefixed", !new RegExp(`<loc>${originRe}/listings/[^<]+</loc>[\\s\\S]{0,80}<xhtml:link rel="alternate" hreflang="es" href="${originRe}/listings/`).test(listings.body), "none");
	const places = await get("/sitemap-places.xml");
	check("sitemap", "/sitemap-places.xml lists published EN place rows only (no fabricated ES rows)", places.status === 200 && places.body.includes(`<loc>${siteOrigin}/towns/tulum</loc>`) && !places.body.includes(`<loc>${siteOrigin}/es/towns/tulum</loc>`), `${places.status}`);
	const missing = await get("/sitemap-unknown.xml");
	const missingPage = await get("/sitemap-listings-2.xml");
	check("sitemap", "unknown/empty collection sitemap names return XML 404", missing.status === 404 && missing.type.includes("xml") && missingPage.status === 404, `${missing.status}/${missingPage.status}`);
	const robots = await get("/robots.txt");
	check("sitemap", "/robots.txt 200 text/plain with origin Sitemap line and admin disallow", robots.status === 200 && robots.type.includes("text/plain") && robots.body.includes(`Sitemap: ${siteOrigin}/sitemap.xml`) && robots.body.includes("Disallow: /_emdash/"), robots.body.replace(/\n/g, " | ").slice(0, 140));
	const favicon = await get("/favicon.ico");
	check("sitemap", "/favicon.ico 200 image", favicon.status === 200 && favicon.type.startsWith("image/") && favicon.body.includes("<svg"), `${favicon.status} ${favicon.type}`);
	const faviconSvg = await get("/_front/favicon.svg");
	check("sitemap", "/_front/favicon.svg 200 image/svg+xml", faviconSvg.status === 200 && faviconSvg.type.includes("image/svg+xml"), `${faviconSvg.status} ${faviconSvg.type}`);
}

// ---------------------------------------------------------------------------------------------
// Write per-strand reports
// ---------------------------------------------------------------------------------------------
for (const [strand, list] of Object.entries(reports)) {
	const dir = join(outRoot, strand);
	mkdirSync(dir, { recursive: true });
	const entries = Array.isArray(list) ? list : [];
	writeFileSync(join(dir, "http.json"), `${JSON.stringify({ base, generatedAt: new Date().toISOString(), passed: entries.filter((e) => e.pass).length, failed: entries.filter((e) => !e.pass).length, checks: entries, ...(list.table ? { table: list.table } : {}) }, null, 2)}\n`);
}
console.log(`\nW3 HTTP: ${passed}/${passed + failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
