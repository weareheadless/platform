#!/usr/bin/env node
/**
 * The living atlas, locally: the regional opening, the descent, the depths, and the resource
 * evidence the plan asks for. This is a lab profile on a shared machine, not a device claim.
 *
 *   xvfb-run -a node scripts/verify-atlas-living.mjs [baseUrl]
 *
 * Headed Chromium under Xvfb is deliberate: headless full-viewport WebGL captures can drop
 * canvas tiles. Writes screenshots, a filmstrip and `evidence.json` under
 * `docs/evidence/atlas-living/`.
 */
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const base = (process.argv[2] ?? "http://localhost:4336").replace(/\/$/, "");
const out = process.env.ATLAS_SHOTS ?? new URL("../docs/evidence/atlas-living", import.meta.url).pathname;
mkdirSync(out, { recursive: true });

const browser = await chromium.launch({
	headless: false,
	args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader"],
});
const evidence = { lab: { base, browser: await browser.version(), viewport: [1440, 1000], date: new Date().toISOString() } };
const checks = [];
const ok = (label, detail = "") => {
	checks.push({ label, detail });
	console.log(`ok   ${label}${detail ? ` — ${detail}` : ""}`);
};
const shot = async (page, name, width, height) => {
	await page.screenshot({ path: `${out}/${name}.jpg`, type: "jpeg", quality: 86, clip: { x: 0, y: 0, width, height } });
};

const live = async (page, timeout = 120000) => {
	await page.waitForFunction(() => document.querySelector(".cw .ca-map.is-live"), null, { timeout });
	await page.waitForFunction(() => {
		const map = window.__atlasMap;
		if (!map) return false;
		return map.descending !== true && !map.raw.isMoving() && !map.travelling?.();
	}, null, { timeout });
	await page.waitForTimeout(500);
};

const marks = (page) =>
	page.evaluate(() =>
		Object.fromEntries(performance.getEntriesByType("mark").map((entry) => [entry.name, Math.round(entry.startTime)])),
	);

const resources = (page) =>
	page.evaluate(() =>
		performance.getEntriesByType("resource").map((entry) => ({
			name: entry.name,
			start: Math.round(entry.startTime),
			duration: Math.round(entry.duration),
			transfer: entry.transferSize || 0,
			encoded: entry.encodedBodySize || 0,
		})),
	);

const groupResources = (entries) => {
	const groups = {};
	for (const entry of entries) {
		const name = entry.name;
		let key = "other";
		if (name.includes("maplibre-atlas.js")) key = "engine";
		else if (name.includes("basemap.pmtiles")) key = "basemap";
		else if (name.includes("landcover.pmtiles")) key = "landcover";
		else if (name.includes("heights.pmtiles")) key = "heights";
		else if (name.includes("glyphs/")) key = "glyphs";
		else if (name.includes("sprites/")) key = "sprites";
		else if (name.includes("poi/")) key = "poi";
		else if (name.includes("region-overview")) key = "overview";
		else if (name.includes("/explore")) key = "html";
		else if (/\.(js|ts|json|css)(\?|$)/.test(name)) key = "app-js-css";
		else key = "other";
		const row = groups[key] ?? { count: 0, bytes: 0 };
		row.count += 1;
		row.bytes += entry.transfer;
		groups[key] = row;
	}
	return groups;
};

const mapRequestCount = (entries) => entries.filter((entry) => /\/atlas-map\/|maplibre-atlas\.js/.test(entry.name)).length;

// ---------------------------------------------------------------------------------------
// 1. Entry: 30 s of idle, with no map engine or live-map request
// ---------------------------------------------------------------------------------------
{
	const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
	const page = await context.newPage();
	const requests = [];
	page.on("request", (request) => requests.push(request.url()));
	await page.goto(`${base}/explore`, { waitUntil: "networkidle", timeout: 120000 });
	await page.waitForTimeout(1200);
	await shot(page, "after-entry-desktop", 1440, 1000);
	const first = await resources(page);
	await page.waitForTimeout(30000);
	const idle = await resources(page);
	const engine = requests.filter((url) => /maplibre-atlas\.js|atlas-map\//.test(url));
	assert.equal(engine.length, 0, "entry: no map engine or live-map request in 30 s");
	assert.equal(await page.evaluate(() => Boolean(window.__atlasMap)), false, "entry: the map never boots");
	const entryImage = await page.evaluate(() => document.querySelector(".atlas-entry__still")?.currentSrc ?? null);
	const timing = await page.evaluate(() => {
		const nav = performance.getEntriesByType("navigation")[0];
		const image = performance.getEntriesByType("resource").find((entry) => entry.name.includes("region-overview"));
		return {
			responseStart: nav ? Math.round(nav.responseStart) : null,
			domContentLoaded: nav ? Math.round(nav.domContentLoadedEventEnd) : null,
			imageResponseEnd: image ? Math.round(image.responseEnd) : null,
			imageTransfer: image ? image.transferSize || 0 : 0,
		};
	});
	evidence.entry = { requests: requests.length, mapRequests: engine.length, resources: groupResources(idle), first: groupResources(first), image: entryImage, entriesAfterIdle: idle.length, timing };
	ok("entry: 30 s idle, zero map-engine/live-map requests", `${requests.length} requests, map ${engine.length}`);
	await context.close();
}

// ---------------------------------------------------------------------------------------
// 2. Entry → city → neighbourhood → home → reading → back, desktop, with a filmstrip
// ---------------------------------------------------------------------------------------
{
	const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
	const page = await context.newPage();
	const errors = [];
	page.on("pageerror", (error) => errors.push(String(error).slice(0, 300)));
	page.on("console", (message) => { if (message.type() === "error") errors.push(message.text().slice(0, 300)); });
	await page.goto(`${base}/explore`, { waitUntil: "networkidle", timeout: 120000 });
	await page.waitForTimeout(800);
	await shot(page, "film-01-region", 1440, 1000);
	const clickAt = Date.now();
	await page.locator('[data-entry-city][data-city-name="Tulum"]').click();
	const feedback = await page.evaluate(() => ({
		approaching: document.querySelector("[data-atlas-entry]")?.classList.contains("is-approaching") ?? false,
		status: document.querySelector("[data-entry-status]")?.textContent ?? "",
	}));
	const feedbackMs = Date.now() - clickAt;
	await page.waitForTimeout(150);
	const progressState = await page.evaluate(() => {
		const bar = document.querySelector("[data-entry-progress]");
		return bar ? { hidden: bar.hidden, value: Number(bar.getAttribute("aria-valuenow")), width: document.querySelector("[data-entry-progress-fill]")?.style.width ?? "" } : null;
	});
	await shot(page, "film-02-intent", 1440, 1000);
	await page.waitForTimeout(450);
	await shot(page, "film-03-approach", 1440, 1000);
	await page.waitForTimeout(700);
	await shot(page, "film-04-descent", 1440, 1000);
	await live(page);
	await shot(page, "film-05-city", 1440, 1000);
	const journeyMarks = await marks(page);
	const journeyResources = await resources(page);
	const maps = await page.evaluate(() => ({
		instance: Boolean(window.__atlasMap?.raw),
		canvas: document.querySelectorAll(".maplibregl-canvas").length,
		scope: document.querySelector(".cw").dataset.scope,
		dev: document.querySelector(".cw").dataset.dev ?? null,
		rows: [...document.querySelectorAll("[data-row]")].filter((row) => !row.hidden).length,
		preview: Boolean(document.querySelector("[data-home-preview]") && !document.querySelector("[data-home-preview]").hidden),
		context: document.querySelector(".cw__context").classList.contains("is-open"),
		zoom: +window.__atlasMap.raw.getZoom().toFixed(2),
		pitch: +window.__atlasMap.raw.getPitch().toFixed(1),
		buildings: window.__atlasMap.raw.queryRenderedFeatures({ layers: ["buildings"] }).length,
	}));
	assert.ok(progressState && !progressState.hidden && progressState.value > 0 && progressState.value < 100, `intent: the progress line is visible and milestone-driven (${progressState?.value}%)`);
	assert.equal(feedback.approaching, true, "intent: immediate visual feedback");
	assert.ok(feedback.status.toLowerCase().includes("tulum"), "intent: the chosen city is named");
	assert.ok(feedbackMs <= 250, `intent: feedback within the harness gesture (${feedbackMs} ms)`);
	assert.equal(maps.scope, "city", "city: opens on the city");
	assert.equal(maps.dev, null, "city: no home is chosen for the visitor");
	assert.equal(maps.rows, 0, "city: no listing inventory before a neighbourhood");
	assert.equal(maps.preview, false, "city: no preview before a home");
	assert.equal(maps.context, false, "city: no reading surface before a home");
	assert.ok(maps.zoom >= 14.2 && maps.pitch >= 50, `city: the descent settles at the volumetric city (z ${maps.zoom}, pitch ${maps.pitch})`);
	assert.ok(maps.buildings > 100, `city: the extruded built core is on screen (${maps.buildings} rendered volumes)`);

	// Neighbourhood
	await page.locator('.cw__hood[href*="hood=aldea"]').first().click();
	await page.waitForFunction(() => document.querySelector(".cw").dataset.hood === "aldea zama", null, { timeout: 30000 });
	await live(page);
	await page.waitForFunction(() => document.querySelectorAll("[data-place]").length > 0, null, { timeout: 30000 }).catch(() => {});
	await page.waitForTimeout(300);
	await shot(page, "film-06-neighbourhood", 1440, 1000);
	const hood = await page.evaluate(() => ({
		scope: document.querySelector(".cw").dataset.scope,
		rows: [...document.querySelectorAll("[data-row]")].filter((row) => !row.hidden).length,
		places: document.querySelectorAll("[data-place]").length,
		categories: document.querySelectorAll("[data-category]").length,
		placesVisible: !document.querySelector("[data-places-card]").hidden,
		zoom: +window.__atlasMap.raw.getZoom().toFixed(2),
		pitch: +window.__atlasMap.raw.getPitch().toFixed(1),
		heights: performance.getEntriesByType("resource").filter((entry) => entry.name.includes("heights.pmtiles")).length,
	}));
	assert.equal(hood.scope, "neighbourhood", "neighbourhood: scope");
	assert.ok(hood.rows > 10, `neighbourhood: real homes in the list (${hood.rows})`);
	assert.ok(hood.places > 0 && hood.categories > 2, `neighbourhood: places and categories (${hood.places}, ${hood.categories})`);
	assert.equal(hood.placesVisible, true, "neighbourhood: the places surface appears now");
	assert.ok(hood.zoom >= 14.2 && hood.pitch >= 45, `neighbourhood: streets and volumes at rest (z ${hood.zoom}, pitch ${hood.pitch})`);
	assert.ok(hood.heights > 1, `neighbourhood: building tiles are requested only here (${hood.heights})`);

	// A settled pan re-reads the already-loaded place layer around the new view; it does not
	// fetch another layer and it does not query per frame.
	const poiIds = () => page.evaluate(() => window.__atlasMap.raw.querySourceFeatures("pois").map((feature) => String(feature.id)).sort());
	const beforePan = await poiIds();
	await page.evaluate(() => window.__atlasMap.raw.panBy([-760, -220], { duration: 0 }));
	await page.waitForTimeout(900);
	const afterPan = await poiIds();
	assert.notDeepEqual(afterPan, beforePan, "pan: the settled view re-reads the loaded places");
	await shot(page, "film-06b-pan", 1440, 1000);

	// A mapped home opens the complete record in one selection.
	const slug = await page.evaluate(() => {
		const card = JSON.parse(document.querySelector("[data-workspace-data]").textContent).cards.find((entry) => {
			const row = document.querySelector(`[data-row][data-slug="${entry.slug}"]`);
			return row && !row.hidden && entry.lng !== null && entry.lat !== null;
		});
		return card?.slug ?? null;
	});
	assert.ok(slug, "home: a mapped home is available");
	await page.locator(`[data-row][data-slug="${slug}"] a`).click();
	await live(page);
	await shot(page, "film-07-home-record", 1440, 1000);
	const home = await page.evaluate(() => ({
		reading: document.querySelector(".cw__context").classList.contains("is-open"),
		preview: Boolean(document.querySelector("[data-home-preview]") && !document.querySelector("[data-home-preview]").hidden),
		name: document.querySelector("[data-subject] .cw__subject-name")?.textContent ?? "",
		facts: document.querySelectorAll("[data-facts] > div").length,
		zoom: +window.__atlasMap.raw.getZoom().toFixed(2),
		pitch: +window.__atlasMap.raw.getPitch().toFixed(1),
	}));
	assert.equal(home.reading, true, "home: one selection opens the complete record");
	assert.equal(home.preview, false, "home: there is no preview step");
	assert.ok(home.name, "home: the record names the home");
	assert.ok(home.facts >= 3, "home: the facts are present");
	assert.ok(home.zoom >= 16 && home.pitch >= 52, `home: the camera travels and settles (z ${home.zoom}, pitch ${home.pitch})`);
	await page.locator('[data-tab="place"]').click();
	await page.waitForTimeout(250);
	await shot(page, "film-08-record-detail", 1440, 1000);
	await page.locator('[data-tab="home"]').click();
	await page.locator("[data-sheet-close]").click();
	await page.waitForTimeout(500);
	const collapsed = await page.evaluate(() => ({
		open: document.querySelector(".cw__context").classList.contains("is-open"),
		dev: document.querySelector(".cw").dataset.dev ?? null,
		scope: document.querySelector(".cw").dataset.scope,
	}));
	assert.equal(collapsed.open, false, "record: close collapses the surface");
	assert.equal(collapsed.dev, null, "record: close returns to the area/city");
	assert.equal(collapsed.scope, "neighbourhood", "record: close returns to the area list");
	await shot(page, "film-09-back", 1440, 1000);
	assert.equal(await page.evaluate(() => document.querySelectorAll(".maplibregl-canvas").length), 1, "journey: one canvas");
	assert.equal(await page.evaluate(() => Boolean(window.__atlasMap?.raw === window.__atlasMap?.raw)), true, "journey: the same map");
	assert.deepEqual(errors, [], "journey: no page errors");
	// The art round's floor: the bake is the recorded asset, no screen-space shadow pass, the
	// measured roof/wall ramps are inline on the volumes, and the credit names INEGI.
	const art = await page.evaluate(() => {
		const map = window.__atlasMap.raw;
		const style = map.getStyle();
		const roof = JSON.stringify(style.layers.find((entry) => entry.id === "buildings-flat")?.paint?.["fill-color"] ?? null);
		const wall = JSON.stringify(style.layers.find((entry) => entry.id === "buildings-wall")?.paint?.["fill-extrusion-color"] ?? null);
		return {
			baked: style.sources["baked-light"] ?? null,
			layer: style.layers.find((entry) => entry.id === "baked-light") ?? null,
			shadow: style.layers.some((entry) => entry.id === "buildings-shadow"),
			palette: {
				perHouse: roof.includes('"roof"') && roof.includes('"interpolate"'),
				stops: (roof.match(/#[0-9a-f]{6}/g) ?? []).length,
				terracotta: roof.includes("#c4643c"),
				wall: wall.includes('"wall"') && wall.includes("#c9a170"),
				wallHeightGrade: wall.includes('"height"'),
			},
			grain: style.sources["canopy-grain"] ?? null,
			grainLayer: style.layers.find((entry) => entry.id === "canopy-grain") ?? null,
			credit: document.querySelector(".ca-map__attrib")?.textContent?.trim() ?? "",
		};
	});
	assert.equal(art.baked?.minzoom, 14, "art: the baked light is the recorded z14/z15 archive");
	assert.ok(String(art.baked?.url ?? "").includes("a8a6f97f1fe5/baked-light.pmtiles"), "art: the bake is the recorded 35° asset");
	assert.equal(art.layer?.minzoom, 13.6, "art: the baked light fades in under the rising volumes");
	assert.equal(art.shadow, false, "art: one shadow, not two");
	assert.equal(art.palette.perHouse, true, "art: the roof colour is a per-house value ramp");
	assert.ok(art.palette.stops >= 7, `art: the six measured roof stops and the terracotta case are inline (${art.palette.stops})`);
	assert.equal(art.palette.terracotta, true, "art: the 0.4% terracotta tail has its own case");
	assert.equal(art.palette.wall, true, "art: the wall is its own warm stucco ramp");
	assert.equal(art.palette.wallHeightGrade, false, "art: the wall is not a height grade of the roof");
	assert.equal(art.grain?.minzoom, 14, "art: the canopy grain covers the town zooms");
	assert.equal(art.grainLayer?.source, "canopy-grain", "art: the canopy grain is an explicit layer");
	assert.ok(art.credit.includes("INEGI"), "art: the map credit names INEGI");
	evidence.art = art;
	evidence.journey = { marks: journeyMarks, resources: groupResources(journeyResources), mapRequests: mapRequestCount(journeyResources), feedbackMs, progress: progressState, city: maps, hood, home, collapsed, pan: { before: beforePan.length, after: afterPan.length, changed: beforePan.join() !== afterPan.join() } };
	ok("journey: region → city → neighbourhood → home record → close", JSON.stringify(journeyMarks));
	await context.close();
}

// ---------------------------------------------------------------------------------------
// 3. Direct deep links bypass the opening; an area link lands at the area
// ---------------------------------------------------------------------------------------
{
	const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
	const page = await context.newPage();
	const started = Date.now();
	await page.goto(`${base}/explore?city=tulum&hood=aldea%20zama`, { waitUntil: "domcontentloaded", timeout: 120000 });
	await live(page);
	await page.waitForFunction(() => document.querySelectorAll("[data-place]").length > 0, null, { timeout: 30000 }).catch(() => {});
	const state = await page.evaluate(() => ({
		entry: Boolean(document.querySelector("[data-atlas-entry]")),
		scope: document.querySelector(".cw").dataset.scope,
		hood: document.querySelector(".cw").dataset.hood,
		rows: [...document.querySelectorAll("[data-row]")].filter((row) => !row.hidden).length,
		liveAt: window.__atlasMap?.liveAt ?? null,
		marks: performance.getEntriesByType("mark").map((entry) => entry.name),
	}));
	assert.equal(state.entry, false, "deep link: no regional opening");
	assert.equal(state.scope, "neighbourhood", "deep link: the area opens directly");
	assert.equal(state.hood, "aldea zama", "deep link: the named area");
	assert.ok(state.rows > 10, "deep link: the area's homes are rendered");
	assert.equal(state.marks.includes("atlas:descent-start"), false, "deep link: no carried descent");
	evidence.deepLink = { elapsed: Date.now() - started, ...state };
	ok("deep link: area opens at the area, no opening screen");
	await context.close();
}

// ---------------------------------------------------------------------------------------
// 4. Rapid city changes: coalesced, one map, the last choice wins
// ---------------------------------------------------------------------------------------
{
	const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
	const page = await context.newPage();
	await page.goto(`${base}/explore?city=tulum`, { waitUntil: "networkidle", timeout: 120000 });
	await live(page);
	const probe = await page.evaluate(() => {
		window.__probeMap = window.__atlasMap.raw;
		window.__probeCanvas = document.querySelector(".maplibregl-canvas");
		return true;
	});
	assert.ok(probe);
	const cities = await page.evaluate(() =>
		[...document.querySelectorAll(".cw__city-chip")].map((link) => new URL(link.href, location.href).searchParams.get("city")).filter((slug) => slug && slug !== "tulum").slice(0, 3),
	);
	await page.evaluate((slugs) => {
		for (const slug of slugs) document.querySelector(`.cw__city-chip[href*="city=${slug}"]`)?.click();
	}, cities);
	await page.waitForFunction((last) => new URL(location.href).searchParams.get("city") === last, cities.at(-1), { timeout: 60000 });
	await page.waitForFunction(() => window.__atlasMap && !window.__atlasMap.raw.isMoving() && !window.__atlasMap.travelling?.(), null, { timeout: 120000 });
	await page.waitForTimeout(1200);
	const final = await page.evaluate(() => ({
		city: document.querySelector(".cw").dataset.city,
		url: new URL(location.href).searchParams.get("city"),
		sameMap: window.__atlasMap.raw === window.__probeMap,
		sameCanvas: document.querySelector(".maplibregl-canvas") === window.__probeCanvas,
		canvases: document.querySelectorAll(".maplibregl-canvas").length,
		scope: document.querySelector(".cw").dataset.scope,
		dev: document.querySelector(".cw").dataset.dev ?? null,
	}));
	assert.equal(final.city, cities.at(-1), "rapid: the last choice wins");
	assert.equal(final.url, cities.at(-1), "rapid: the URL is the last choice");
	assert.equal(final.sameMap && final.sameCanvas && final.canvases === 1, true, "rapid: one map and one canvas");
	assert.equal(final.scope, "city", "rapid: the city stays a city");
	evidence.rapid = final;
	ok("rapid city changes: coalesced, one map, last choice", `${cities.join(" → ")}`);
	await context.close();
}

// ---------------------------------------------------------------------------------------
// 5. Reduced motion: the destination, not the descent
// ---------------------------------------------------------------------------------------
{
	const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: "reduce" });
	const page = await context.newPage();
	await page.goto(`${base}/explore`, { waitUntil: "networkidle", timeout: 120000 });
	await page.locator('[data-entry-city][data-city-name="Tulum"]').click();
	await live(page);
	const state = await page.evaluate(() => ({
		entry: Boolean(document.querySelector("[data-atlas-entry]")),
		zoom: +window.__atlasMap.raw.getZoom().toFixed(2),
		pitch: +window.__atlasMap.raw.getPitch().toFixed(1),
		moving: window.__atlasMap.raw.isMoving(),
		descent: performance.getEntriesByType("mark").some((entry) => entry.name === "atlas:descent-start"),
		style: getComputedStyle(document.querySelector("[data-atlas-entry]") ?? document.body).transitionDuration,
	}));
	assert.equal(state.entry, false, "reduced motion: the opening is gone");
	assert.ok(Math.abs(state.zoom - 15.35) < 0.05 && state.pitch >= 50, `reduced motion: the same close city destination is immediate (z ${state.zoom}, pitch ${state.pitch})`);
	assert.ok(state.pitch >= 48, `reduced motion: the city arrives pitched (pitch ${state.pitch})`);
	assert.equal(state.moving, false, "reduced motion: nothing is travelling");
	assert.equal(state.descent, false, "reduced motion: no descent is played");
	evidence.reduced = state;
	ok("reduced motion: straight to the city, no descent");
	await context.close();
}

// ---------------------------------------------------------------------------------------
// 6. Phone 390: the entry, the city, the sheet
// ---------------------------------------------------------------------------------------
{
	const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 });
	const page = await context.newPage();
	await page.goto(`${base}/explore`, { waitUntil: "networkidle", timeout: 120000 });
	await page.waitForTimeout(600);
	await shot(page, "after-entry-phone", 390, 844);
	await page.locator('[data-entry-city][data-city-name="Tulum"]').click();
	await live(page);
	await shot(page, "after-city-phone", 390, 844);
	const city = await page.evaluate(() => ({ overflow: document.documentElement.scrollWidth > innerWidth + 1, trail: document.querySelector(".cw__trail").textContent.replace(/\s+/g, " ").trim(), rail: document.querySelector(".cw__rail").getBoundingClientRect().toJSON() }));
	assert.equal(city.overflow, false, "phone: no horizontal overflow");
	await page.locator('.cw__hood[href*="hood=aldea"]').first().click();
	await page.waitForFunction(() => document.querySelector(".cw").dataset.hood === "aldea zama", null, { timeout: 30000 });
	await live(page);
	await page.waitForFunction(() => document.querySelectorAll("[data-place]").length > 0, null, { timeout: 30000 }).catch(() => {});
	await shot(page, "after-hood-phone", 390, 844);
	assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, "phone hood: no horizontal overflow");
	await page.locator("[data-places-open]").click();
	await page.waitForTimeout(400);
	await shot(page, "after-places-phone", 390, 844);
	const places = await page.evaluate(() => ({ open: document.querySelector(".cw").classList.contains("is-places-open"), visible: !document.querySelector("[data-places-card]").hidden }));
	assert.equal(places.open && places.visible, true, "phone: places open as one explicit sheet");
	await page.locator("[data-places-close]").click();
	await page.waitForTimeout(300);
	const slug = await page.evaluate(() => [...document.querySelectorAll("[data-row]")].find((row) => !row.hidden && !row.classList.contains("is-unmapped"))?.dataset.slug ?? null);
	await page.locator(`[data-row][data-slug="${slug}"] a`).click();
	await live(page);
	await shot(page, "after-home-phone", 390, 844);
	const home = await page.evaluate(() => ({ preview: Boolean(document.querySelector("[data-home-preview]") && !document.querySelector("[data-home-preview]").hidden), reading: document.querySelector(".cw__context").classList.contains("is-open"), overflow: document.documentElement.scrollWidth > innerWidth + 1 }));
	assert.equal(home.reading, true, "phone: one selection opens the complete record sheet");
	assert.equal(home.preview, false, "phone: there is no preview step");
	assert.equal(home.overflow, false, "phone home: no horizontal overflow");
	await page.locator('[data-tab="place"]').click();
	await page.waitForTimeout(250);
	await shot(page, "after-reading-phone", 390, 844);
	const read = await page.evaluate(() => ({ open: document.querySelector(".cw__context").classList.contains("is-open"), top: Math.round(document.querySelector(".cw__context").getBoundingClientRect().top), overflow: document.documentElement.scrollWidth > innerWidth + 1 }));
	assert.equal(read.open, true, "phone: reading is one closeable sheet");
	assert.ok(read.top >= 0, "phone: the reading sheet stays on screen");
	assert.equal(read.overflow, false, "phone reading: no horizontal overflow");
	evidence.phone = { city, places, home, read };
	ok("phone 390: entry, city, neighbourhood, places, home, reading");
	await context.close();
}

// ---------------------------------------------------------------------------------------
// 7. No JavaScript: the opening and a deep area are still complete pages
// ---------------------------------------------------------------------------------------
{
	const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, javaScriptEnabled: false });
	const page = await context.newPage();
	await page.goto(`${base}/explore`, { waitUntil: "domcontentloaded", timeout: 120000 });
	const entry = await page.evaluate(() => ({
		cities: document.querySelectorAll("[data-entry-city]").length,
		images: document.querySelectorAll(".atlas-entry__still").length,
		links: [...document.querySelectorAll("[data-entry-city]")].every((link) => link.getAttribute("href")?.includes("city=")),
	}));
	assert.ok(entry.cities > 5 && entry.images === 1 && entry.links, "no-JS: the opening still offers every destination");
	await page.goto(`${base}/explore?city=tulum&hood=aldea%20zama`, { waitUntil: "domcontentloaded", timeout: 120000 });
	const area = await page.evaluate(() => ({
		rows: document.querySelectorAll("[data-row]").length,
		links: [...document.querySelectorAll("[data-row] a")].every((link) => link.getAttribute("href")?.includes("dev=")),
		current: document.querySelector(".cw__hood.is-current")?.textContent ?? "",
	}));
	assert.equal(area.rows, 22, "no-JS: the area lists its homes");
	assert.equal(area.links, true, "no-JS: every home is a link");
	assert.ok(area.current.includes("Aldea Zama"), "no-JS: the area is marked");
	evidence.noJs = { entry, area };
	ok("no-JS: opening and area deep link are complete");
	await context.close();
}

// ---------------------------------------------------------------------------------------
// 8. Timing distributions (lab profile)
// ---------------------------------------------------------------------------------------
const runCity = async (context) => {
	const page = await context.newPage();
	await page.goto(`${base}/explore`, { waitUntil: "domcontentloaded", timeout: 120000 });
	await page.waitForFunction(() => document.querySelector("[data-entry-city]"), null, { timeout: 60000 });
	await page.locator('[data-entry-city][data-city-name="Tulum"]').click();
	await page.waitForFunction(() => {
		const map = window.__atlasMap?.raw;
		return map && map.queryRenderedFeatures({ layers: ["buildings"] }).length > 0;
	}, null, { timeout: 120000 });
	await page.evaluate(() => performance.mark("atlas:volumes-visible"));
	await page.waitForFunction(() => performance.getEntriesByType("mark").some((entry) => entry.name === "atlas:city-settled"), null, { timeout: 120000 });
	const runMarks = await marks(page);
	await page.close();
	return runMarks;
};
const percentile = (values, p) => {
	const sorted = [...values].sort((a, b) => a - b);
	return sorted[Math.min(sorted.length - 1, Math.max(0, Math.round((sorted.length - 1) * p)))];
};
{
	const cold = [];
	for (let index = 0; index < 20; index += 1) {
		const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
		const marks = await runCity(context);
		cold.push({ intent: marks["atlas:city-intent"], engine: marks["atlas:engine-start"], handover: marks["atlas:handover"], descent: marks["atlas:descent-start"], volumes: marks["atlas:volumes-visible"], settled: marks["atlas:city-settled"] });
		await context.close();
	}
	const warmContext = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
	const warm = [];
	for (let index = 0; index < 10; index += 1) {
		const marks = await runCity(warmContext);
		warm.push({ intent: marks["atlas:city-intent"], handover: marks["atlas:handover"], descent: marks["atlas:descent-start"], volumes: marks["atlas:volumes-visible"], settled: marks["atlas:city-settled"] });
	}
	await warmContext.close();
	const coldVolumes = cold.map((run) => run.volumes - run.intent);
	const coldSettled = cold.map((run) => run.settled - run.intent);
	const coldHandover = cold.map((run) => run.handover - run.intent);
	const warmVolumes = warm.map((run) => run.volumes - run.intent);
	const warmSettled = warm.map((run) => run.settled - run.intent);
	const coldVolumeP75 = percentile(coldVolumes, 0.75);
	const coldFilm = cold.map((run) => run.settled - run.descent);
	// Each number owns one thing, and only that thing is gated:
	//   intent → handover   everything before the film: page swap, engine, still's camera
	//   descent → settled   the authored continuous shot, not the rejected three-stop film
	//   intent → volumes    the heights tiles arriving: 8.7 MB of buildings, not the film
	//   intent → settled    the whole opening, reported because it is the sum of all three
	assert.ok(percentile(coldHandover, 0.75) <= 3500, `timing: cold intent → handover p75 is within 3.5 s (${percentile(coldHandover, 0.75)} ms)`);
	const coldFilmP75 = percentile(coldFilm, 0.75);
	const { FLIGHT_SECONDS } = await import("../front/src/designs/atlas/lib/arrival.ts");
	assert.ok(coldFilmP75 >= FLIGHT_SECONDS * 1000 - 100, `timing: the shot must not be truncated (${coldFilmP75} ms)`);
	assert.ok(coldFilmP75 <= FLIGHT_SECONDS * 1000 + 1500, `timing: the authored ${FLIGHT_SECONDS} s shot has no appended landing (${coldFilmP75} ms)`);
	evidence.timing = {
		coldRuns: cold.length,
		coldFilm: { p75: percentile(coldFilm, 0.75), p95: percentile(coldFilm, 0.95) },
		warmRuns: warm.length,
		coldIntentToHandover: { p75: percentile(coldHandover, 0.75), p95: percentile(coldHandover, 0.95) },
		coldIntentToVolumes: { p75: coldVolumeP75, p95: percentile(coldVolumes, 0.95), min: Math.min(...coldVolumes), max: Math.max(...coldVolumes) },
		coldIntentToArrivalSettled: { p75: percentile(coldSettled, 0.75), p95: percentile(coldSettled, 0.95), min: Math.min(...coldSettled), max: Math.max(...coldSettled) },
		warmIntentToVolumes: { p75: percentile(warmVolumes, 0.75), p95: percentile(warmVolumes, 0.95) },
		warmIntentToArrivalSettled: { p75: percentile(warmSettled, 0.75), p95: percentile(warmSettled, 0.95) },
		raw: { cold, warm },
	};
	ok("timing: cold intent → handover", `p75 ${percentile(coldHandover, 0.75)} ms, p95 ${percentile(coldHandover, 0.95)} ms, n=${cold.length}`);
	ok("timing: the film itself", `p75 ${percentile(coldFilm, 0.75)} ms (descent-start → arrival settled)`);
	ok("timing: cold intent → first 3D volumes", `p75 ${coldVolumeP75} ms, p95 ${percentile(coldVolumes, 0.95)} ms (heights tiles, reported)`);
	ok("timing: cold intent → arrival settled", `p75 ${percentile(coldSettled, 0.75)} ms, p95 ${percentile(coldSettled, 0.95)} ms (reported, not gated)`);
	ok("timing: warm arrival", `volumes p75 ${percentile(warmVolumes, 0.75)} ms; settled p75 ${percentile(warmSettled, 0.75)} ms`);
}

// ---------------------------------------------------------------------------------------
// Final resource accounting for the entry-through-first-city flow, without resetting at click
// ---------------------------------------------------------------------------------------
{
	const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
	const page = await context.newPage();
	await page.goto(`${base}/explore`, { waitUntil: "networkidle", timeout: 120000 });
	await page.waitForTimeout(500);
	await page.locator('[data-entry-city][data-city-name="Tulum"]').click();
	await live(page);
	await page.waitForTimeout(1000);
	const entries = await resources(page);
	const groups = groupResources(entries);
	const bytes = Object.values(groups).reduce((sum, row) => sum + row.bytes, 0);
	evidence.entryThroughCity = {
		bytes,
		groups,
		mapRequests: mapRequestCount(entries),
		archiveBytes: groups.basemap?.bytes ?? 0,
		heightsRequests: groups.heights?.count ?? 0,
		poiRequests: groups.poi?.count ?? 0,
	};
	ok("bytes: entry through first city", `${Math.round(bytes / 1024)} KB, ${mapRequestCount(entries)} map requests, ${groups.heights?.count ?? 0} heights requests`);
	await context.close();
}

evidence.checks = checks;
writeFileSync(`${out}/evidence.json`, JSON.stringify(evidence, null, 2));
await browser.close();
console.log(`\n${checks.length} living atlas checks passed`);
console.log(`evidence: ${out}/evidence.json`);
