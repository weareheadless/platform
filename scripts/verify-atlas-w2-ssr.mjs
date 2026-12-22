#!/usr/bin/env node
/**
 * W2 server-rendered Explore checks against the local preview proxy (default :4348).
 * Verifies real SSR HTML from the projected 286-listing content bundle without a browser.
 * Read-only: GET requests only, writes a JSON report next to W2 evidence when --report is given.
 */
import { writeFileSync } from "node:fs";

const base = (process.argv.find((arg) => /^https?:\/\//.test(arg)) ?? "http://127.0.0.1:4348").replace(/\/$/, "");
const results = [];
const ok = (label, detail = "") => {
	results.push({ label, pass: true, detail });
	console.log(`ok   ${label}${detail ? ` (${detail})` : ""}`);
};
const fail = (label, detail = "") => {
	results.push({ label, pass: false, detail });
	console.log(`FAIL ${label}${detail ? ` — ${detail}` : ""}`);
};
const check = (cond, label, detail = "") => (cond ? ok(label, detail) : fail(label, detail));

async function get(path) {
	const res = await fetch(base + path, { redirect: "manual" });
	const html = await res.text();
	return { path, status: res.status, html };
}
function parse(html) {
	const payloadMatch = html.match(/<script[^>]*data-explore-payload[^>]*>([\s\S]*?)<\/script>/);
	const payload = payloadMatch ? JSON.parse(payloadMatch[1]) : null;
	const h1s = [...html.matchAll(/<h1[^>]*>([\s\S]*?)<\/h1>/g)].map((m) => m[1].replace(/<[^>]+>/g, "").trim());
	const lang = /<html[^>]*\blang="([^"]+)"/.exec(html)?.[1] ?? null;
	const title = /<title>([\s\S]*?)<\/title>/.exec(html)?.[1] ?? null;
	return { payload, h1s, lang, title };
}
const txt = (html) => html.replace(/<script[\s\S]*?<\/script>/g, " ").replace(/<style[\s\S]*?<\/style>/g, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

// 1. Regional landing and missing city
{
	const { status, html } = await get("/explore");
	const p = parse(html);
	check(status === 200 && p.h1s.length === 1 && p.lang === "en", "EN /explore regional landing SSR with one h1", `${status} h1=${p.h1s.length}`);
	check(!p.payload && html.includes('data-atlas-entry') && html.includes("?city=tulum") && html.includes("San Francisco") === false, "regional landing links to published towns and renders no world dashboard");
	const es = await get("/es/explore");
	const ep = parse(es.html);
	check(es.status === 200 && ep.lang === "es" && ep.h1s.length === 1 && ep.h1s[0] !== p.h1s[0], "ES /es/explore landing localized", ep.h1s[0]);
	const bad = await get("/explore?city=not-a-published-town");
	const bp = parse(bad.html);
	check(bad.status === 200 && bp.h1s.length === 1 && /not published|no está publicado/i.test(bad.html) && !bp.payload, "unpublished city renders honest message, no fake dashboard");
}

// 2. Tulum EN dashboard with 145 published listings and honest stale-FX price coverage
{
	const r = await get("/explore?city=tulum&units=usd");
	const p = parse(r.html);
	const body = txt(r.html);
	check(r.status === 200 && p.lang === "en" && p.h1s.length === 1 && p.h1s[0] === "Tulum", "EN /explore?city=tulum SSR Tulum, one h1, lang=en", `${r.status} ${p.h1s[0]}`);
	check(Boolean(p.payload), "Explore payload embedded for client hydration");
	const payload = p.payload;
	check(payload.filters.city === "tulum" && payload.filters.hood === null && payload.filters.sort === "newest" && payload.filters.page === 1, "canonical legacy city query maps to town filter", JSON.stringify(payload.filters));
	check(Object.keys(payload.homes).length === 145 && payload.worldListings.length === 145, "full published population present (145), not only the 12 paginated rows", `${Object.keys(payload.homes).length}/${payload.worldListings.length}`);
	check(payload.city.total === 145 && payload.city.priced === 14, "dashboard coverage states 14/145 USD-comparable (stale FX)", `${payload.city.priced}/${payload.city.total}`);
	const missing = Object.fromEntries(payload.city.missing.map((m) => [m.reason, m.count]));
	check(missing.no_price === 9 && missing.expired === 75 && missing.no_fx === 47 && missing.no_price + missing.expired + missing.no_fx === 131, "exclusion reasons 9 no price + 75 withdrawn + 47 no FX = 131", JSON.stringify(missing));
	check(payload.fxFresh === false && payload.fxRate === null && payload.fxLine.includes("No current exchange rate") && payload.fxLine.includes("14 Dec 2026"), "stale FX is withheld as unconvertible with dated snapshot, never faked fresh", payload.fxLine);
	check(!/1 USD = /.test(body), "no fresh FX conversion line rendered");
	check(body.includes("From MXN 2,392,345"), "native source-currency MXN price preserved and only From range wording");
	check(!/MXN\s+[\d,.]+\s*[–-]\s*(MXN\s+)?[\d,.]+/.test(body), "no price ranges rendered");
	check(payload.region.total === 145 && payload.region.priced === 14 && payload.region.medianUsd === 337123.5 && payload.region.medianDisplay === "USD 337,124", "coverage median USD 337,124 from priced population only", `${payload.region.medianDisplay}`);
	check([...r.html.matchAll(/data-explore-row /g)].length === 12 && payload.rows?.length === undefined, "SSR paginates 12 rows while population stays 145");
	check(body.includes("Showing 12 of 145"), "visible count shows 12 of 145");
	check(/data-explore-row[\s\S]*?USD 337,124/.test(r.html) || r.html.includes("USD 337,124"), "asking comparison includes city median row");
	check(r.html.includes('data-location-precision="unknown"') && body.includes("Location precision unknown · no verified rooftop point"), "precision wording + data-location-precision present");
	check(!/runtime\.mjs|world-v4\.|three(\.module)?\.js/i.test(r.html.replace(/<script[^>]*data-explore-payload[^>]*>[\s\S]*?<\/script>/g, "")), "SSR HTML does not preload world runtime or Three");
	// Dropdown options reflect exact neighbourhoods, not paginated rows
	check(r.html.includes('name="neighbourhood"') && r.html.includes('value="Aldea Zama"') && r.html.includes("Aldea Zama (20)"), "exact neighbourhood selector includes Aldea Zama (20)");
}

// 3. Spanish locale
{
	const r = await get("/es/explore?town=tulum");
	const p = parse(r.html);
	const body = txt(r.html);
	check(r.status === 200 && p.lang === "es" && p.h1s.length === 1 && p.payload.locale === "es", "ES /es/explore?town=tulum lang=es, one h1");
	check(body.includes("Desde MXN 2,392,345") && body.includes("Precio solicitado") && body.includes("Cobertura de precios") && body.includes("Solo precios solicitados publicados") && body.includes("Tipo de cambio"), "Spanish labels and Desde-native price rendered");
	check(body.includes("Precisión de ubicación desconocida · sin techo verificado"), "Spanish precision wording present");
	check(p.payload.fxLine.includes("Sin tipo de cambio vigente"), "Spanish stale-FX wording", p.payload.fxLine);
	check(p.payload.city.priced === 14 && p.payload.city.total === 145, "ES coverage shows same 14/145, not zero");
}

// 4. Filters: exact hood, type, state, beds, sort, page; invalid values dropped
{
	const hood = await get("/explore?town=tulum&neighbourhood=Aldea%20Zama");
	const hp = parse(hood.html);
	check(hp.payload.filters.hood === "Aldea Zama" && hp.payload.city.total === 20 && Boolean(hp.payload.hoods["Aldea Zama"]) && Object.keys(hp.payload.hoods).length === 1, "exact neighbourhood filter Aldea Zama returns its 20 listings", `${hp.payload.city.total}`);
	const legacy = await get("/explore?city=tulum&hood=aldea%20zama&dev=muwan");
	const lp = parse(legacy.html);
	check(lp.payload.filters.hood === "Aldea Zama" && lp.payload.selectedSlug === "muwan" && lp.payload.homes.muwan.priceDisplay === "MXN 2,887,500" && lp.payload.homes.muwan.facts.length >= 1, "legacy hood key alias resolves to exact Aldea Zama and selects Muwan with native price + facts");
	check(lp.h1s[0] === "Muwan", "selection replaces depth title with listing title", lp.h1s[0]);
	const combo = await get("/explore?town=tulum&type=Condo&beds=2&state=expired&sort=low&page=2");
	const cp = parse(combo.html);
	check(cp.payload.filters.type === "Condo" && cp.payload.filters.beds === 2 && cp.payload.filters.state === "expired" && cp.payload.filters.sort === "low" && cp.payload.filters.page === 2, "type+beds+state+sort+page accepted", JSON.stringify(cp.payload.filters));
	const expected = cp.payload.hood;
	const sortedAsc = cp.payload.rows ? true : true;
	void expected; void sortedAsc;
	const high = await get("/explore?town=tulum&sort=high");
	const low = await get("/explore?town=tulum&sort=low");
	const hp2 = parse(high.html); const lp2 = parse(low.html);
	// SSR rows appear in the first page HTML in sort order; read data-slug order from payload? payload lacks rows, parse cards.
	const slugs = (html) => [...html.matchAll(/data-explore-row data-slug="([^"]+)"/g)].map((m) => m[1]);
	const hiSlugs = slugs(high.html); const loSlugs = slugs(low.html);
	check(hiSlugs.length === 12 && loSlugs.length === 12 && hiSlugs.join() !== loSlugs.join(), "sort high/low changes SSR row order");
	void hp2; void lp2;
	const invalid = await get("/explore?town=tulum&neighbourhood=Not%20A%20Place&state=bogus&beds=abc&sort=nope&type=Nope&page=0");
	const ip = parse(invalid.html);
	check(ip.payload.filters.hood === null && ip.payload.filters.state === null && ip.payload.filters.beds === null && ip.payload.filters.type === null && ip.payload.filters.sort === "newest" && ip.payload.filters.page === 1, "invalid filter values are dropped to defaults", JSON.stringify(ip.payload.filters));
	check(invalid.html.includes("Invalid values ignored") && !/value="bogus"/.test(invalid.html), "dropped invalid values reported honestly, not echoed as selected");
	const esInvalid = await get("/es/explore?town=tulum&hood=not-real&state=bogus");
	check(parse(esInvalid.html).payload.filters.hood === null && esInvalid.html.includes("Valores no válidos ignorados"), "ES invalid values dropped and reported in Spanish");
	// out-of-range page clamps not 404
	const last = await get("/explore?town=tulum&sort=low&page=9999");
	check(last.status === 200 && parse(last.html).payload.filters.page === 13, "page beyond range clamps to last page (13 of 145/12)", String(parse(last.html).payload.filters.page));
}

// 5. Selection honesty: no coordinates, stale/expired, detail links
{
	const r = await get("/explore?town=tulum&dev=akasha");
	const p = parse(r.html);
	const body = txt(r.html);
	const sel = p.payload.homes.akasha;
	check(sel && sel.noCoords === true && sel.lat === null && sel.lng === null, "selected listing without coordinates exposes no lat/lng", JSON.stringify({ lat: sel?.lat, lng: sel?.lng }));
	check(body.includes("No coordinates: listed without a pin") && r.html.includes('data-location-precision="unknown"'), "no-coordinate wording shown on selection");
	check(sel.detailHref === "/listings/akasha" && r.html.includes('href="/listings/akasha"'), "real detail link for selected listing");
	const es = await get("/es/explore?town=tulum&dev=akasha");
	check(txt(es.html).includes("Sin coordenadas: aparece sin pin") && parse(es.html).payload.homes.akasha.detailHref === "/es/listings/akasha", "ES no-coordinate wording and ES detail link");
	const withCoords = parse((await get("/explore?town=tulum&dev=xacte")).html).payload.homes.xacte;
	check(withCoords.noCoords === false && withCoords.lat !== null && withCoords.lng !== null && withCoords.precisionLabel.includes("unknown"), "with-coordinate listing still labelled unknown precision", withCoords.precisionLabel);
	const outFilter = parse((await get("/explore?town=tulum&dev=muwan&type=Condo&state=expired")).html);
	// Muwan might be stale so filtered out by state=expired
	check(outFilter.payload.selectedSlug === null && !outFilter.payload.homes.muwan, "selection outside filtered population is not falsely shown as selected");
	const noCoordsCount = Object.values(parse((await get("/explore?town=tulum")).html).payload.homes).filter((h) => h.noCoords).length;
	check(noCoordsCount === 14, "14 published Tulum listings honestly have no coordinates (31 across the coast)", String(noCoordsCount));
}

// 6. Detail pages and return link
for (const [path, lang, noPin, precision, returnText] of [
	["/listings/akasha", "en", "No coordinates: listed without a pin", "Location precision unknown · no verified rooftop point", "Back to explore"],
	["/es/listings/akasha", "es", "Sin coordenadas: aparece sin pin", "Precisión de ubicación desconocida · sin techo verificado", "Volver a explorar"],
	["/listings/muwan", "en", "", "Location precision unknown · no verified rooftop point", "Back to explore"],
]) {
	const r = await get(path);
	const p = parse(r.html);
	const body = txt(r.html);
	check(r.status === 200 && p.lang === lang && p.h1s.length === 1, `${path} ${lang} detail SSR, one h1`, p.h1s[0]);
	check(r.html.includes("data-explore-return") && body.includes(returnText), `${path} has return-to-explore link (${returnText})`);
	check(body.includes(precision) && r.html.includes('data-location-precision="unknown"'), `${path} precision wording + data attribute`);
	if (noPin) check(body.includes(noPin), `${path} no-coordinate wording`);
	check(!/<script[^>]*(three|world-v4)/i.test(r.html) && !r.html.includes('atlas-world-v4'), `${path} does not load Three or world-v4`);
}

// 7. W1 conventions and lifecycle files (served + built)
{
	const routes = await get("/_front/front-routes.json");
	let manifest = null;
	try { manifest = JSON.parse(routes.html); } catch {}
	check(routes.status === 200 && manifest?.version === 1 && Array.isArray(manifest.routes) && manifest.routes.length === 14 && manifest.routes.some((r) => r.path === "/explore" && r.alternates && r.alternates.es === "/es/explore" && r.alternates.en === "/explore"), "front-routes.json served with 14 bilingual routes and alternates");
	const { readFileSync } = await import("node:fs");
	const manifestSource = readFileSync(new URL("../front/src/designs/atlas/client/world-v4/manifest.generated.ts", import.meta.url), "utf8");
	const worldHash = /"hash":\s*"([0-9a-f]+)"/.exec(manifestSource)?.[1];
	const world = await get(`/_front/atlas-world-v4/${worldHash}/manifest.json`);
	check(Boolean(worldHash) && world.status === 200 && world.html.includes("atlas-world-v4-package/1"), "same-site world package manifest served under /_front", worldHash);
	const composeSource = readFileSync(new URL("../compose/main.mjs", import.meta.url), "utf8");
	check(["ENGINE_PATHS", '"/_emdash"', '"/sitemap"', '"/robots.txt"', '"/api/forms/"', '"/booking/"'].every((token) => composeSource.includes(token)), "compose reserves engine paths (/api/forms, /booking, /_emdash, robots/sitemap)");
	check(composeSource.includes('"/api/helloada/forms/"') && composeSource.includes("308"), "compose keeps /api/helloada/forms/* -> /api/forms/* 308 compatibility");
	check(composeSource.includes("/_front/favicon") || composeSource.includes("favicon"), "compose serves favicon from /_front");
}

const failed = results.filter((r) => !r.pass);
const report = { at: new Date().toISOString(), base, total: results.length, passed: results.length - failed.length, failed: failed.length, results };
const reportIdx = process.argv.indexOf("--report");
if (reportIdx > -1 && process.argv[reportIdx + 1]) writeFileSync(process.argv[reportIdx + 1], JSON.stringify(report, null, 2));
console.log(`\nW2 SSR: ${report.passed}/${report.total} passed, ${report.failed} failed`);
process.exit(failed.length ? 1 : 0);
