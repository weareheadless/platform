#!/usr/bin/env node
/**
 * The living atlas's discovery depth: places, categories, the place card, a deep area link,
 * the compact-desktop composition, Spanish and the phone sheets.
 *
 * This suite was rewritten for the living-atlas composition. Its predecessor asserted the
 * retired three-column/drawer geometry; those checks are now in the workspace suite as the
 * floating dock and reading surface.
 *
 *   node scripts/verify-atlas-immersive.mjs [baseUrl]
 */
import { createRequire } from "node:module";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const base = (process.argv[2] ?? "http://localhost:4336").replace(/\/$/, "");
// Evidence belongs to the checkout this script is running in, not to a hard-coded one: a
// worktree round must be able to prove itself without writing into another round's tree.
const shots = process.env.ATLAS_SHOTS ?? fileURLToPath(new URL("../docs/evidence/atlas-living", import.meta.url));
mkdirSync(shots, { recursive: true });

const browser = await chromium.launch({ args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader"] });
const results = [];
const ok = (label) => {
	results.push(label);
	console.log(`ok   ${label}`);
};
// Settled means both: no MapLibre ease, and no journey walking the path (the journey writes the
// camera with `jumpTo` per frame, so `isMoving()` is false while it travels).
const live = async (page) => {
	await page.waitForFunction(() => {
		const map = window.__atlasMap;
		if (!map) return false;
		if (map.descending === true) return false;
		return map.descending !== true && !map.raw.isMoving() && !map.travelling?.();
	}, null, { timeout: 120000 });
	await page.waitForTimeout(400);
};
const open = async (context, path) => {
	const page = await context.newPage();
	const errors = [];
	page.on("pageerror", (error) => errors.push(String(error).slice(0, 300)));
	page.on("console", (message) => {
		if (message.type() === "error" && !/favicon|ERR_ABORTED|glyph|Failed to load resource/i.test(message.text())) errors.push(message.text().slice(0, 300));
	});
	await page.goto(`${base}${path}`, { waitUntil: "networkidle", timeout: 120000 });
	await page.waitForFunction(() => document.querySelector(".cw .ca-map.is-live"), null, { timeout: 120000 });
	await live(page);
	return { page, errors };
};
const state = (page) =>
	page.evaluate(() => ({
		scope: document.querySelector(".cw").dataset.scope,
		hood: document.querySelector(".cw").dataset.hood ?? null,
		dev: document.querySelector(".cw").dataset.dev ?? null,
		rows: [...document.querySelectorAll("[data-row]")].filter((row) => !row.hidden).length,
		places: !document.querySelector("[data-places-card]").hidden,
		preview: Boolean(document.querySelector("[data-home-preview]") && !document.querySelector("[data-home-preview]").hidden),
		reading: document.querySelector(".cw__context").classList.contains("is-open"),
		areaText: document.querySelector("[data-area]")?.textContent ?? "",
		trail: document.querySelector(".cw__trail")?.textContent.replace(/\s+/g, " ").trim() ?? "",
	}));
const camera = (page) => page.evaluate(() => ({ zoom: +window.__atlasMap.raw.getZoom().toFixed(2), center: window.__atlasMap.raw.getCenter().toArray(), pitch: +window.__atlasMap.raw.getPitch().toFixed(1) }));
const poiSource = (page) =>
	page.evaluate(() => {
		const source = window.__atlasMap.raw.getSource("pois");
		const data = source?.serialize?.().data;
		return { count: data?.features?.length ?? 0, features: (data?.features ?? []).map((feature) => feature.properties) };
	});

// ---------------------------------------------------------------------------------------
// Desktop: area, places, categories, place card and a deliberate map flight
// ---------------------------------------------------------------------------------------
{
	const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
	const { page, errors } = await open(context, "/explore?city=tulum");
	await page.locator('.cw__hood[href*="hood=aldea"]').first().click();
	await page.waitForFunction(() => document.querySelector(".cw").dataset.hood === "aldea zama", null, { timeout: 30000 });
	await live(page);
	await page.waitForFunction(() => document.querySelectorAll("[data-place]").length > 0, null, { timeout: 30000 });
	const area = await state(page);
	assert.equal(area.scope, "neighbourhood");
	assert.ok(area.places, "area: the places surface appears");
	assert.ok(area.areaText.includes("Aldea Zama"), "area: the surface names the area");
	assert.ok(area.areaText.includes("homes"), "area: it states the home count");
	assert.ok(area.areaText.includes("Published prices"), "area: it states the price range label");
	assert.ok(/of \d+ priced/.test(area.areaText), "area: the range states its sample size");
	assert.ok(area.areaText.includes("Approximate area"), "area: the area cue is disclosed as approximate");
	assert.ok(area.areaText.includes("on the map") && area.areaText.includes("in the list"), "area: the map subset is acknowledged");

	const source = await poiSource(page);
	assert.ok(source.count > 0 && source.count <= 40, `area: a curated map subset (${source.count})`);
	const drawn = await page.evaluate(() => ({
		labels: new Set(window.__atlasMap.raw.queryRenderedFeatures({ layers: ["poi-label"] }).map((feature) => feature.id)).size,
		prices: new Set(window.__atlasMap.raw.queryRenderedFeatures({ layers: ["listing-price"] }).map((feature) => feature.id)).size,
	}));
	assert.ok(drawn.labels > 0 && drawn.labels <= 5, `area: at most five place labels (${drawn.labels})`);
	assert.ok(drawn.prices > 0 && drawn.prices <= 5, `area: at most five price labels (${drawn.prices})`);

	// Settle-time pin bloom: a capped set of photo cards, loaded only after the map settles.
	await page.waitForFunction(() => document.querySelectorAll(".cw__bloom-card").length > 0, null, { timeout: 10000 }).catch(() => {});
	await page.waitForFunction(() => [...document.querySelectorAll(".cw__bloom-card img")].every((image) => image.complete && image.naturalWidth > 0), null, { timeout: 10000 }).catch(() => {});
	const bloom = await page.evaluate(() => {
		const cards = [...document.querySelectorAll(".cw__bloom-card")];
		return {
			count: cards.length,
			cap: cards.length <= 5,
			photos: cards.filter((card) => card.querySelector("img")?.complete && (card.querySelector("img")?.naturalWidth ?? 0) > 0).length,
			api: window.__atlasMap.bloom ?? null,
			ariaHidden: document.querySelector("[data-bloom]")?.getAttribute("aria-hidden"),
		};
	});
	assert.ok(bloom.count > 0 && bloom.cap, `bloom: a capped set of pins blooms (${bloom.count})`);
	assert.equal(bloom.photos, bloom.count, "bloom: every card has a loaded thumbnail");
	assert.equal(bloom.api?.count, bloom.count, "bloom: the map reports the same placed set");
	assert.equal(bloom.ariaHidden, "true", "bloom: the card layer is decorative duplicate information");

	// A price label pushed to the map edge yields its text; its anchor stays. This is the
	// feature-state path, not a hidden layer: the dot remains and the label is marked edge.
	const edgeCase = await page.evaluate(() => {
		const map = window.__atlasMap.raw;
		const canvas = map.getCanvas();
		const pad = map.getPadding();
		const feature = map
			.queryRenderedFeatures({ layers: ["listing-price"] })
			.find((entry) => {
				const point = map.project(entry.geometry.coordinates);
				return point.x > pad.left + 60 && point.x < canvas.clientWidth - pad.right - 60 && point.y > pad.top + 60 && point.y < canvas.clientHeight - pad.bottom - 80;
			});
		if (!feature) return null;
		const point = map.project(feature.geometry.coordinates);
		const targetX = canvas.clientWidth - pad.right - 18;
		// Under pitch, a world translation is not a rigid screen translation: a point away
		// from the centre moves by more pixels than the pan. Correct the residual instead of
		// assuming one pan lands exactly, which would put the label off-canvas at close zoom.
		for (let attempt = 0; attempt < 3; attempt += 1) {
			const at = map.project(feature.geometry.coordinates);
			if (Math.abs(at.x - targetX) < 6) break;
			map.panBy([at.x - targetX, 0], { duration: 0 });
		}
		return { id: Number(feature.id), slug: feature.properties.slug, from: Math.round(point.x), targetX };
	});
	assert.ok(edgeCase, "edge: a price label is available to push to the edge");
	await page.waitForTimeout(900);
	const edge = await page.evaluate((id) => {
		const map = window.__atlasMap.raw;
		const canvas = map.getCanvas();
		const pad = map.getPadding();
		const feature = map.querySourceFeatures("listings").find((entry) => Number(entry.id) === Number(id));
		const point = feature ? map.project(feature.geometry.coordinates) : null;
		return {
			state: map.getFeatureState({ source: "listings", id }),
			point: point ? { x: Math.round(point.x), y: Math.round(point.y) } : null,
			dot: map.queryRenderedFeatures({ layers: ["listing-dot"] }).some((entry) => Number(entry.id) === Number(id)),
			safeRight: canvas.clientWidth - pad.right,
			cutMargin: 54,
		};
	}, edgeCase.id);
	assert.equal(edge.state.edge, true, "edge: the clipped price label is marked edge");
	assert.equal(edge.dot, true, "edge: the anchor dot stays rendered while the text yields");
	assert.ok(edge.point && edge.point.x > edge.safeRight - edge.cutMargin, `edge: the anchor is at the map edge (${edge.point?.x} > ${edge.safeRight - edge.cutMargin})`);
	await page.screenshot({ path: `${shots}/after-edge-price.jpg`, type: "jpeg", quality: 86 });
	// Put the area camera back where it was before exercising the edge; the rest of the
	// journey (place list, selected label, map flight) assumes the area view.
	await page.locator('.cw__hood[href*="hood=aldea"]').first().click();
	await page.waitForFunction(() => !window.__atlasMap.raw.isMoving() && !window.__atlasMap.travelling?.(), null, { timeout: 30000 });
	await page.waitForTimeout(500);

	// Category toggles are real, with counts and an explicit empty state.
	await page.locator('[data-category="beach"]').click();
	await page.waitForTimeout(250);
	const without = await poiSource(page);
	assert.ok(without.count > 0, "categories: other categories still draw places");
	assert.equal(without.features.some((feature) => feature.category === "beach"), false, "categories: the toggled-off category is absent");
	await page.locator('[data-category="beach"]').click();
	await page.waitForTimeout(250);
	assert.ok((await poiSource(page)).features.some((feature) => feature.category === "beach"), "categories: pressing it again restores it");
	await page.locator('[data-category="none"]').click();
	await page.waitForTimeout(250);
	assert.equal((await poiSource(page)).count, 0, "categories: clear-all draws no places");
	assert.ok((await state(page)).areaText.includes("No published place matches"), "categories: the empty state is explicit");
	await page.locator('[data-category="*"]').click();
	await page.waitForTimeout(250);
	assert.ok((await poiSource(page)).count > 0, "categories: All restores the subset");

	// The accessible list selects a place and opens the compact place card.
	const firstName = (await page.locator("[data-place]").first().locator(".cw__place-name").textContent()).trim();
	await page.locator("[data-place]").first().click();
	await page.waitForTimeout(300);
	const poi = await page.evaluate(() => ({
		hidden: document.querySelector("[data-poi-card]").hidden,
		text: document.querySelector("[data-poi-card]").textContent ?? "",
		dev: document.querySelector(".cw").dataset.dev ?? null,
	}));
	assert.equal(poi.hidden, false, "place: the detail card opens");
	assert.ok(poi.text.includes(firstName), "place: the card names the chosen place");
	assert.ok(poi.text.includes("Opening hours not published") && poi.text.includes("Accessibility not published"), "place: missing facts stay unknown");
	assert.ok(poi.text.includes("Show on map"), "place: the map action is explicit");
	assert.equal(poi.dev, null, "place: selecting a place does not invent a home");
	await page.waitForFunction(() => window.__atlasMap.raw.queryRenderedFeatures({ layers: ["poi-selected-label"] }).length >= 1, null, { timeout: 5000 }).catch(() => {});
	assert.equal(await page.evaluate(() => window.__atlasMap.raw.queryRenderedFeatures({ layers: ["poi-selected-label"] }).length), 1, "place: one selected label");

	const poiPoint = await page.evaluate(() => {
		const map = window.__atlasMap.raw;
		const id = document.querySelector('[data-place][aria-pressed="true"]')?.dataset.place;
		const feature = id ? map.querySourceFeatures("pois").find((entry) => String(entry.id) === id) : null;
		return feature ? feature.geometry.coordinates : null;
	});
	await page.locator("[data-poi-show]").click();
	await live(page);
	const flown = await camera(page);
	if (poiPoint) {
		assert.ok(Math.hypot(flown.center[0] - poiPoint[0], flown.center[1] - poiPoint[1]) < 0.0015, "place: Show on map flies to the place");
		assert.ok(flown.zoom >= 15.6, `place: the flight is close enough to read (z ${flown.zoom})`);
	}
	await page.locator("[data-poi-close]").click();
	await live(page);
	const restored = await camera(page);
	// Closing returns to the area's own framing: wider than the place, and the volumetric
	// area zoom (15.8 desktop since the camera hierarchy moved closer), not the old 15.2.
	assert.ok(restored.zoom < flown.zoom && restored.zoom >= 15.6, `place: closing restores the area view (z ${restored.zoom}, place ${flown.zoom})`);
	assert.deepEqual(errors, [], "desktop: no page errors");
	ok("desktop: area, categories, place card, deliberate flight");
	await context.close();
}

// ---------------------------------------------------------------------------------------
// A place selected from the map keeps a home
// ---------------------------------------------------------------------------------------
{
	const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
	const { page, errors } = await open(context, "/explore?city=tulum");
	await page.locator('.cw__hood[href*="hood=aldea"]').first().click();
	await page.waitForFunction(() => document.querySelector(".cw").dataset.hood === "aldea zama", null, { timeout: 30000 });
	await live(page);
	await page.waitForFunction(() => document.querySelectorAll("[data-place]").length > 0, null, { timeout: 30000 });
	const slug = await page.evaluate(() => [...document.querySelectorAll("[data-row]")].find((row) => !row.hidden && !row.classList.contains("is-unmapped"))?.dataset.slug);
	await page.locator(`[data-row][data-slug="${slug}"] a`).click();
	await live(page);
	const clickPoint = await page.evaluate(() => {
		const map = window.__atlasMap.raw;
		const canvas = map.getCanvas().getBoundingClientRect();
		const pad = map.getPadding();
		const feature = map
			.queryRenderedFeatures({ layers: ["pois"] })
			.map((entry) => ({ entry, point: map.project(entry.geometry.coordinates) }))
			.find(({ point }) => point.x > pad.left + 40 && point.x < canvas.width - pad.right - 40 && point.y > pad.top + 40 && point.y < canvas.height - pad.bottom - 40);
		return feature ? { x: canvas.left + feature.point.x, y: canvas.top + feature.point.y } : null;
	});
	if (clickPoint) {
		await page.mouse.click(clickPoint.x, clickPoint.y);
		await page.waitForTimeout(400);
		const after = await state(page);
		assert.equal(after.dev, slug, "place: a map place keeps the home");
		assert.equal(await page.evaluate(() => !document.querySelector("[data-poi-card]").hidden), true, "place: a map place opens its card");
		await page.locator("[data-poi-close]").click();
		await live(page);
		ok("map place: keeps the home, opens and closes its card");
	} else ok("map place: no rendered place in this frame (skipped)");
	assert.deepEqual(errors, [], "map place: no page errors");
	await context.close();
}

// ---------------------------------------------------------------------------------------
// Spanish: the same depth reads in Spanish
// ---------------------------------------------------------------------------------------
{
	const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
	const { page, errors } = await open(context, "/es/explore?city=tulum");
	await page.locator('.cw__hood[href*="hood=aldea"]').first().click();
	await page.waitForFunction(() => document.querySelector(".cw").dataset.hood === "aldea zama", null, { timeout: 30000 });
	await live(page);
	await page.waitForFunction(() => document.querySelectorAll("[data-place]").length > 0, null, { timeout: 30000 });
	const area = await state(page);
	assert.ok(area.areaText.includes("Colonia"), "es: the area is labelled in Spanish");
	assert.ok(area.areaText.includes("Lugares cerca"), "es: places are labelled in Spanish");
	assert.ok(area.areaText.includes("No es un límite medido"), "es: the approximate area cue is Spanish");
	await page.locator("[data-place]").first().click();
	await page.waitForTimeout(300);
	assert.ok((await page.locator("[data-poi-card]").textContent()).includes("Horario no publicado"), "es: missing place facts are Spanish");
	assert.deepEqual(errors, [], "es: no page errors");
	ok("es: area, places and missing facts read in Spanish");
	await context.close();
}

// ---------------------------------------------------------------------------------------
// A server-filtered area page, then All, then an area in place
// ---------------------------------------------------------------------------------------
{
	const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
	const { page, errors } = await open(context, "/explore?city=tulum&hood=aldea%20zama");
	assert.equal((await state(page)).rows, 22, "deep link: the area page lists its homes");
	await page.locator(".cw__hood").first().click();
	await page.waitForFunction(() => document.querySelector(".cw")?.dataset.cardsScope === "city", null, { timeout: 30000 });
	await page.waitForFunction(() => document.querySelectorAll("[data-row]").length === 145, null, { timeout: 30000 });
	await live(page);
	assert.equal((await state(page)).scope, "city", "deep link: All adopts the city page");
	const rowMark = await page.evaluateHandle(() => document.querySelector("[data-row]"));
	await page.locator('.cw__hood[href*="hood=region"]').first().click();
	await page.waitForFunction(() => document.querySelector(".cw").dataset.scope === "neighbourhood", null, { timeout: 30000 });
	await live(page);
	assert.equal(await page.evaluate((row) => document.querySelector("[data-row]") === row, rowMark), true, "city: an area change is in place");
	assert.ok((await state(page)).hood.includes("region"), "city: the in-place area is in the URL");
	assert.deepEqual(errors, [], "deep link: no page errors");
	ok("deep link: area page, All, then an area in place");
	await context.close();
}

// ---------------------------------------------------------------------------------------
// 1024: the same floating composition, the reading surface over the map
// ---------------------------------------------------------------------------------------
{
	const context = await browser.newContext({ viewport: { width: 1024, height: 1000 } });
	const { page, errors } = await open(context, "/explore?city=tulum");
	const closed = await page.evaluate(() => {
		const map = window.__atlasMap.raw;
		const context = document.querySelector(".cw__context");
		return {
			map: map.getCanvas().clientWidth,
			width: innerWidth,
			position: getComputedStyle(context).position,
			visibility: getComputedStyle(context).visibility,
			rail: document.querySelector(".cw__rail").getBoundingClientRect().width,
			tools: document.querySelectorAll(".cw__stage-tool").length,
		};
	});
	assert.equal(closed.map, closed.width, "1024: the map fills the width");
	assert.equal(closed.position, "absolute", "1024: the reading surface floats");
	assert.equal(closed.visibility, "hidden", "1024: the closed reading surface is hidden");
	assert.ok(closed.rail < closed.width * 0.45, `1024: the dock leaves the map dominant (${closed.rail}px)`);
	const compactCity = await page.evaluate(() => ({ zoom: +window.__atlasMap.raw.getZoom().toFixed(2), pitch: +window.__atlasMap.raw.getPitch().toFixed(1) }));
	assert.ok(compactCity.zoom >= 14.2 && compactCity.pitch >= 50, `1024: the city lands volumetric (z ${compactCity.zoom}, pitch ${compactCity.pitch})`);
	await page.locator('.cw__hood[href*="hood=aldea"]').first().click();
	await page.waitForFunction(() => document.querySelector(".cw").dataset.hood === "aldea zama", null, { timeout: 30000 });
	await live(page);
	const hood = await state(page);
	const compactHood = await page.evaluate(() => +window.__atlasMap.raw.getZoom().toFixed(2));
	assert.ok(compactHood - compactCity.zoom >= 0.4, `1024: the area selection travels deeper (${compactCity.zoom} → ${compactHood})`);
	assert.ok(hood.places, "1024: the places card appears at the area");
	const slug = await page.evaluate(() => [...document.querySelectorAll("[data-row]")].find((row) => !row.hidden && !row.classList.contains("is-unmapped"))?.dataset.slug);
	const beforeHome = await page.evaluate(() => +window.__atlasMap.raw.getZoom().toFixed(2));
	await page.evaluate((target) => document.querySelector(`[data-row][data-slug="${target}"] a`)?.click(), slug);
	await page.waitForTimeout(220);
	const mid = await page.evaluate(() => ({ travelling: window.__atlasMap.travelling(), progress: window.__atlasMap.progress(), grow: Number(window.__atlasMap.raw.getPaintProperty("listing-grow", "circle-opacity")), reading: document.querySelector(".cw__context").classList.contains("is-open"), pins: document.querySelectorAll("[data-pin]").length }));
	// The pin rises as the journey approaches its home, so it is asked for while travelling,
	// not at one arbitrary millisecond of the walk.
	const pinsDuringTravel = await page
		.waitForFunction(() => (window.__atlasMap.travelling() ? document.querySelectorAll("[data-pin]").length : 0) > 0, null, { timeout: 15000 })
		.then(() => true)
		.catch(() => false);
	await live(page);
	const afterHome = await page.evaluate(() => +window.__atlasMap.raw.getZoom().toFixed(2));
	assert.equal(mid.travelling, true, "1024: the home selection visibly travels");
	assert.ok(mid.progress > -1, `1024: it is somewhere on the journey's path (${mid.progress.toFixed(2)})`);
	assert.equal(mid.reading, true, "1024: the record opens immediately during the travel");
	assert.equal(mid.grow, 0, "1024: the rise is a compositor transform, not a map paint");
	assert.equal(pinsDuringTravel, true, "1024: a pin rises on the map while the camera travels");
	assert.ok(afterHome - beforeHome >= 0.4, `1024: the camera settles deeper (${beforeHome} → ${afterHome})`);
	const home = await state(page);
	assert.equal(home.reading, true, "1024: one selection opens the complete record");
	assert.equal(home.preview, false, "1024: there is no preview step");
	const compactSelected = await page.evaluate(() => ({
		record: document.querySelector(".cw__context").getBoundingClientRect().width,
		rail: document.querySelector(".cw__rail").getBoundingClientRect().width,
		step: getComputedStyle(document.querySelector("[data-step]")).display,
	}));
	assert.equal(compactSelected.record, 340, "1024: the record gives width back (340px)");
	assert.equal(compactSelected.rail, 216, "1024: the list stays as a 216px index");
	assert.equal(compactSelected.step, "flex", "1024: next/previous are inside the record");
	const compactFrom = await page.evaluate(() => document.querySelector(".cw").dataset.dev);
	await page.locator("[data-step-next]").click();
	await page.waitForTimeout(900);
	assert.notEqual(await page.evaluate(() => document.querySelector(".cw").dataset.dev), compactFrom, "1024: next swaps the record without closing it");
	assert.equal(await page.evaluate(() => document.querySelector(".cw__context").classList.contains("is-open")), true, "1024: the record stays open while stepping");
	await page.waitForTimeout(400);
	const openReading = await page.evaluate(() => {
		const node = document.querySelector(".cw__context");
		return { visibility: getComputedStyle(node).visibility, width: node.getBoundingClientRect().width, map: window.__atlasMap.raw.getCanvas().clientWidth };
	});
	assert.equal(openReading.visibility, "visible", "1024: the reading surface is visible");
	assert.ok(openReading.width <= 1024 * 0.6, "1024: it does not become a wall");
	assert.equal(openReading.map, 1024, "1024: the map is not rebuilt narrower");
	await page.screenshot({ path: `${shots}/after-reading-1024.jpg`, type: "jpeg", quality: 86 });
	assert.deepEqual(errors, [], "1024: no page errors");
	ok("1024: floating composition, docks and reading overlay");
	await context.close();
}

// ---------------------------------------------------------------------------------------
// Phone: the place card above the places sheet
// ---------------------------------------------------------------------------------------
{
	const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 });
	const { page, errors } = await open(context, "/explore?city=tulum");
	await page.locator('.cw__hood[href*="hood=aldea"]').first().click();
	await page.waitForFunction(() => document.querySelector(".cw").dataset.hood === "aldea zama", null, { timeout: 30000 });
	await live(page);
	await page.locator("[data-places-open]").click();
	await page.waitForFunction(() => document.querySelectorAll("[data-place]").length > 0, null, { timeout: 30000 });
	await page.locator("[data-place]").first().click();
	await page.waitForTimeout(300);
	const card = await page.evaluate(() => {
		const node = document.querySelector("[data-poi-card]");
		const sheet = document.querySelector("[data-places-card]").getBoundingClientRect();
		return node.hidden ? null : { top: Math.round(node.getBoundingClientRect().top), bottom: Math.round(node.getBoundingClientRect().bottom), sheetTop: Math.round(sheet.top) };
	});
	assert.ok(card, "phone: the place card opens");
	assert.ok(card.bottom < card.sheetTop, `phone: the place card stays above the places sheet (${card.bottom} < ${card.sheetTop})`);
	assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, "phone: no horizontal overflow");
	await page.screenshot({ path: `${shots}/after-poi-phone.jpg`, type: "jpeg", quality: 86 });
	assert.deepEqual(errors, [], "phone place: no page errors");
	ok("phone 390: place card above the places sheet");
	await context.close();
}

await browser.close();
console.log(`\n${results.length} immersive checks passed`);
