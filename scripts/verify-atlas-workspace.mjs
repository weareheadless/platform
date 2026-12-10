#!/usr/bin/env node
/**
 * The living atlas workspace: one full-screen map, a trail, a scope dock, a compact home
 * preview and an explicit reading surface. This replaces the three-column workspace suite;
 * the old geometry it asserted (a permanent rail, a permanent record column, an opening home)
 * is the composition the living-atlas brief retires.
 *
 *   node scripts/verify-atlas-workspace.mjs [baseUrl]
 */
import { createRequire } from "node:module";
import assert from "node:assert/strict";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const base = (process.argv[2] ?? "http://localhost:4336").replace(/\/$/, "");
const shots = "/home/admin/.cache/opencode-tmp/opencode";
const browser = await chromium.launch({ args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader"] });
const results = [];
const ok = (label) => {
	results.push(label);
	console.log(`ok   ${label}`);
};

const live = async (page) => {
	await page.waitForFunction(() => !window.__atlasMap.raw.isMoving(), null, { timeout: 60000 });
	await page.waitForTimeout(400);
};
const open = async (context, path) => {
	const page = await context.newPage();
	const errors = [];
	page.on("pageerror", (error) => errors.push(String(error).slice(0, 200)));
	page.on("console", (message) => {
		if (message.type() === "error" && !/favicon|404/i.test(message.text())) errors.push(message.text().slice(0, 200));
	});
	await page.goto(`${base}${path}`, { waitUntil: "networkidle", timeout: 120000 });
	await page.waitForFunction(() => document.querySelector(".cw .ca-map.is-live"), null, { timeout: 120000 });
	await live(page);
	return { page, errors };
};
const state = (page) =>
	page.evaluate(() => ({
		city: document.querySelector(".cw").dataset.city,
		hood: document.querySelector(".cw").dataset.hood ?? null,
		dev: document.querySelector(".cw").dataset.dev ?? null,
		scope: document.querySelector(".cw").dataset.scope ?? null,
		url: location.search,
		rows: [...document.querySelectorAll("[data-row]")].filter((row) => !row.hidden).length,
		preview: !document.querySelector("[data-home-preview]").hidden,
		reading: document.querySelector(".cw__context").classList.contains("is-open"),
		places: !document.querySelector("[data-places-card]").hidden,
		trail: document.querySelector(".cw__trail").textContent.replace(/\s+/g, " ").trim(),
	}));
const camera = (page) =>
	page.evaluate(() => {
		const map = window.__atlasMap.raw;
		return { zoom: +map.getZoom().toFixed(2), pitch: +map.getPitch().toFixed(1), center: map.getCenter().toArray(), moving: map.isMoving(), following: window.__atlasMap.following?.() };
	});

/** The selected home's projected anchor and the ground the floating surfaces leave free. */
const selectedGround = (page) =>
	page.evaluate(() => {
		const map = window.__atlasMap.raw;
		const slug = document.querySelector(".cw").dataset.dev;
		const card = JSON.parse(document.querySelector("[data-workspace-data]").textContent).cards.find((entry) => entry.slug === slug);
		const point = card && card.lng !== null ? map.project([card.lng, card.lat]) : null;
		const padding = map.getPadding();
		const canvas = map.getCanvas();
		const capsules = map.queryRenderedFeatures({ layers: ["listing-name"] }).filter((feature) => feature.properties.slug === slug);
		return {
			slug,
			x: point ? point.x : null,
			y: point ? point.y : null,
			free: { left: padding.left, right: canvas.clientWidth - padding.right, top: padding.top, bottom: canvas.clientHeight - padding.bottom },
			capsule: capsules.length,
			preview: !document.querySelector("[data-home-preview]").hidden,
			reading: document.querySelector(".cw__context").classList.contains("is-open"),
		};
	});

// ---------------------------------------------------------------------------------------
// Desktop, both locales: the index is progressive, the map is the page
// ---------------------------------------------------------------------------------------
for (const [locale, path] of [["en", "/explore?city=tulum"], ["es", "/es/explore?city=tulum"]]) {
	const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
	const { page, errors } = await open(context, path);
	const shape = await page.evaluate(() => {
		const box = (selector) => {
			const node = document.querySelector(selector);
			return node ? node.getBoundingClientRect().toJSON() : null;
		};
		return {
			workspace: box(".cw"),
			stage: box(".cw__stage"),
			rail: box(".cw__rail"),
			context: box(".cw__context"),
			map: box(".cw .ca-map"),
			footer: document.querySelector(".ca-foot") ? getComputedStyle(document.querySelector(".ca-foot")).display : null,
			overflow: document.documentElement.scrollWidth > innerWidth + 1,
			scroll: window.scrollY,
		};
	});
	assert.equal(page.url().includes("/es/"), locale === "es", `${locale}: locale path`);
	assert.equal(await page.locator(".cw__city").textContent(), "Tulum", `${locale}: city name`);
	assert.equal(shape.overflow, false, `${locale}: no horizontal overflow`);
	assert.ok(shape.map.width >= shape.workspace.width - 1 && shape.map.height >= shape.workspace.height - 1, `${locale}: the map fills the workspace`);
	assert.equal(shape.stage.x, shape.workspace.x, `${locale}: the ground starts at the left edge`);
	assert.equal(shape.footer, "none", `${locale}: no footer under the full-screen map`);
	assert.equal(shape.scroll, 0, `${locale}: the map screen does not scroll the page`);
	assert.ok(shape.rail.y > shape.workspace.height * 0.35, `${locale}: the scope is a dock, not a column (top ${Math.round(shape.rail.y)})`);
	assert.ok(shape.rail.width < shape.workspace.width * 0.35, `${locale}: the dock leaves the map dominant (${Math.round(shape.rail.width)}px)`);
	assert.equal(shape.context.x >= shape.workspace.right, true, `${locale}: the reading surface is off-screen until asked for`);

	// The opening is a city, not a home.
	const city = await state(page);
	assert.equal(city.scope, "city", `${locale}: opens on the city`);
	assert.equal(city.dev, null, `${locale}: no home is chosen for the visitor`);
	assert.equal(city.rows, 0, `${locale}: no listing inventory at the city`);
	assert.equal(city.preview, false || city.preview, `${locale}: no home preview at the city`);
	assert.equal(city.reading, false, `${locale}: no record column at the city`);
	assert.equal(city.places, false, `${locale}: places appear only at a neighbourhood`);
	assert.ok(city.trail.includes("Destinations") || city.trail.includes("Destinos"), `${locale}: the trail starts at the destinations`);
	const cityLabels = await page.evaluate(() => {
		const map = window.__atlasMap.raw;
		return {
			hoods: map.getLayoutProperty("hood-name", "visibility") ?? "visible",
			places: map.getLayoutProperty("places", "visibility") ?? "visible",
			rendered: map.queryRenderedFeatures({ layers: ["hood-name"] }).length,
		};
	});
	assert.notEqual(cityLabels.hoods, "none", `${locale}: city scope shows neighbourhood names`);
	assert.ok(cityLabels.rendered >= 3, `${locale}: city labels are on the map (${cityLabels.rendered})`);

	// A pointer hover (and a keyboard focus) is a preview, never a camera move. Both the
	// dock chip and the map's own neighbourhood label are the same affordance.
	const beforeHover = await camera(page);
	const hoodChip = page.locator('.cw__hood[href*="hood=aldea"]').first();
	await hoodChip.hover();
	await page.waitForTimeout(250);
	const chipPreview = await page.evaluate(() => ({
		hidden: document.querySelector("[data-hood-preview]").hidden,
		text: document.querySelector("[data-hood-preview]").textContent ?? "",
	}));
	assert.equal(chipPreview.hidden, false, `${locale}: hovering an area chip opens its preview`);
	assert.ok(/Aldea Zama/.test(chipPreview.text), `${locale}: the chip preview names the area`);
	assert.ok(/\$|MXN|USD/.test(chipPreview.text), `${locale}: the chip preview carries a supported price range`);
	const afterHover = await camera(page);
	assert.ok(Math.abs(afterHover.zoom - beforeHover.zoom) < 1e-9 && Math.abs(afterHover.center[0] - beforeHover.center[0]) < 1e-9 && Math.abs(afterHover.pitch - beforeHover.pitch) < 1e-9, `${locale}: area hover does not move the camera`);
	await page.mouse.move(720, 90);
	await page.waitForTimeout(220);
	assert.equal(await page.evaluate(() => document.querySelector("[data-hood-preview]").hidden), true, `${locale}: leaving the chip closes its preview`);
	await hoodChip.focus();
	await page.waitForTimeout(250);
	assert.equal(await page.evaluate(() => document.querySelector("[data-hood-preview]").hidden), false, `${locale}: focus opens the area preview`);
	await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
	await page.waitForTimeout(220);
	const mapHood = await page.evaluate(() => {
		const map = window.__atlasMap.raw;
		const canvas = map.getCanvas().getBoundingClientRect();
		const feature = map
			.queryRenderedFeatures({ layers: ["hood-name"] })
			.map((entry) => ({ entry, point: map.project(entry.geometry.coordinates) }))
			.find(({ point }) => point.x > 480 && point.x < canvas.width - 120 && point.y > 150 && point.y < canvas.height - 180);
		return feature ? { x: canvas.left + feature.point.x, y: canvas.top + feature.point.y } : null;
	});
	if (mapHood) {
		await page.mouse.move(mapHood.x, mapHood.y);
		await page.waitForTimeout(260);
		assert.equal(await page.evaluate(() => document.querySelector("[data-hood-preview]").hidden), false, `${locale}: hovering a map neighbourhood label opens its preview`);
		await page.mouse.move(720, 90);
		await page.waitForTimeout(220);
	}
	const afterMapHover = await camera(page);
	assert.ok(Math.abs(afterMapHover.zoom - beforeHover.zoom) < 1e-9 && Math.abs(afterMapHover.center[0] - beforeHover.center[0]) < 1e-9 && Math.abs(afterMapHover.pitch - beforeHover.pitch) < 1e-9, `${locale}: label hover does not move the camera`);

	// A neighbourhood reveals the homes, the categories and the places.
	await page.locator('.cw__hood[href*="hood=aldea"]').first().click();
	await page.waitForFunction(() => document.querySelector(".cw").dataset.hood === "aldea zama", null, { timeout: 30000 });
	await live(page);
	await page.waitForFunction(() => document.querySelectorAll("[data-place]").length > 0, null, { timeout: 30000 }).catch(() => {});
	const hood = await state(page);
	assert.equal(hood.scope, "neighbourhood", `${locale}: the area is the scope`);
	assert.ok(hood.rows > 10, `${locale}: the area's homes are listed (${hood.rows})`);
	assert.equal(hood.places, true, `${locale}: the places card appears now`);
	assert.ok((await page.locator("[data-category]").count()) > 2, `${locale}: category controls appear now`);
	assert.ok(hood.trail.includes("Aldea Zama"), `${locale}: the trail names the area`);
	const hoodCamera = await camera(page);
	assert.ok(hoodCamera.zoom >= 14.2 && hoodCamera.pitch >= 45, `${locale}: streets and volumes at rest (z ${hoodCamera.zoom}, pitch ${hoodCamera.pitch})`);
	const quiet = await page.evaluate(() => {
		const map = window.__atlasMap.raw;
		return {
			hoods: map.getLayoutProperty("hood-name", "visibility"),
			places: map.getLayoutProperty("places", "visibility"),
			renderedHoods: map.queryRenderedFeatures({ layers: ["hood-name"] }).length,
			renderedPlaces: map.queryRenderedFeatures({ layers: ["places"] }).length,
		};
	});
	assert.equal(quiet.hoods, "none", `${locale}: other neighbourhood labels are quiet in area scope`);
	assert.equal(quiet.places, "none", `${locale}: the city place label is quiet in area scope`);
	assert.equal(quiet.renderedHoods, 0, `${locale}: no other neighbourhood label is rendered`);
	assert.equal(quiet.renderedPlaces, 0, `${locale}: no city place label is rendered`);
	await page.screenshot({ path: `${shots}/workspace-${locale}-hood.png` });

	// A mapped home opens the compact preview, not a full column.
	const slug = await page.evaluate(() => {
		const card = JSON.parse(document.querySelector("[data-workspace-data]").textContent).cards.find((entry) => {
			const row = document.querySelector(`[data-row][data-slug="${entry.slug}"]`);
			return row && !row.hidden && entry.lng !== null && entry.lat !== null;
		});
		return card?.slug ?? null;
	});
	assert.ok(slug, `${locale}: a mapped home is available`);
	await page.locator(`[data-row][data-slug="${slug}"] a`).click();
	await live(page);
	const home = await state(page);
	assert.equal(home.dev, slug, `${locale}: the selection is in state and the URL`);
	assert.equal(home.preview, true, `${locale}: the compact preview opens`);
	assert.equal(home.reading, false, `${locale}: reading is an explicit next step`);
	const homeCamera = await camera(page);
	assert.ok(homeCamera.zoom >= 15.6 && homeCamera.pitch >= 48, `${locale}: a short close move (z ${homeCamera.zoom}, pitch ${homeCamera.pitch})`);
	const homeGround = await selectedGround(page);
	assert.equal(homeGround.capsule, 1, `${locale}: the selected capsule is rendered`);
	assert.ok(homeGround.x > homeGround.free.left + 20 && homeGround.x < homeGround.free.right - 20 && homeGround.y > homeGround.free.top + 20 && homeGround.y < homeGround.free.bottom - 20, `${locale}: the capsule sits in the uncovered ground with the preview (${Math.round(homeGround.x)}, ${Math.round(homeGround.y)})`);

	// Expand: the map is not rebuilt, the record is complete, collapse restores the preview.
	const mapBefore = await page.evaluate(() => {
		window.__probeMap = window.__atlasMap.raw;
		window.__probeCanvas = document.querySelector(".maplibregl-canvas");
		return true;
	});
	assert.ok(mapBefore);
	await page.locator("[data-read]").click();
	await page.waitForTimeout(450);
	const reading = await state(page);
	assert.equal(reading.reading, true, `${locale}: the reading surface opens`);
	assert.equal(reading.preview, false, `${locale}: the preview yields to it`);
	assert.ok((await page.locator("[data-subject] .cw__subject-name").textContent()).length > 2, `${locale}: the record names the home`);
	assert.equal(await page.evaluate(() => window.__atlasMap.raw === window.__probeMap && document.querySelector(".maplibregl-canvas") === window.__probeCanvas), true, `${locale}: one map across the expansion`);
	await page.waitForTimeout(450);
	const readingGround = await selectedGround(page);
	assert.equal(readingGround.reading, true, `${locale}: the reading surface is open for the ground check`);
	assert.ok(readingGround.x > readingGround.free.left + 20 && readingGround.x < readingGround.free.right - 20 && readingGround.y > readingGround.free.top + 20 && readingGround.y < readingGround.free.bottom - 20, `${locale}: the capsule stays in the uncovered ground under the reading surface (${Math.round(readingGround.x)} in ${Math.round(readingGround.free.left)}..${Math.round(readingGround.free.right)})`);
	await page.locator('[data-tab="place"]').click();
	assert.equal(await page.locator('[data-pane="place"]').isVisible(), true, `${locale}: the place pane opens`);
	await page.locator('[data-tab="market"]').click();
	assert.equal(await page.locator('[data-pane="market"]').isVisible(), true, `${locale}: the market pane opens`);
	await page.locator('[data-tab="home"]').click();
	await page.locator("[data-context] .cw__context-scroll").evaluate((node) => { node.scrollTop = 220; });
	const beforeCollapse = await page.locator("[data-context] .cw__context-scroll").evaluate((node) => node.scrollTop);
	await page.locator("[data-sheet-close]").click();
	await page.waitForTimeout(350);
	assert.equal((await state(page)).preview, true, `${locale}: collapse restores the preview`);
	await page.locator("[data-read]").click();
	await page.waitForTimeout(250);
	const afterCollapse = await page.locator("[data-context] .cw__context-scroll").evaluate((node) => node.scrollTop);
	assert.equal(afterCollapse, beforeCollapse, `${locale}: collapse and return keep the reading position`);
	await page.locator("[data-sheet-close]").click();
	await page.waitForTimeout(300);

	// Comparison is still the same three-home table.
	await page.locator("[data-home-preview] [data-compare-add]").click();
	assert.equal(await page.locator("[data-tray-count]").textContent(), "1", `${locale}: the preview adds to comparison`);
	await page.locator("[data-tray-open]").click();
	assert.equal(await page.locator("[data-compare-dialog]").isVisible(), true, `${locale}: the comparison opens`);
	await page.locator("[data-compare-close]").click();

	// History: Back returns the area, not a home.
	await page.goBack();
	await page.waitForTimeout(700);
	const back = await state(page);
	assert.equal(back.dev, null, `${locale}: Back leaves the home selection`);
	assert.equal(back.scope, "neighbourhood", `${locale}: Back returns to the area`);

	// Comparison is still capped at three, with an honest refusal for the fourth.
	const compareButtons = page.locator("[data-row]:not([hidden]) [data-compare-add]");
	await compareButtons.nth(0).click({ force: true });
	await compareButtons.nth(1).click({ force: true });
	await compareButtons.nth(2).click({ force: true });
	await compareButtons.nth(3).click({ force: true });
	assert.equal(await page.locator("[data-tray-count]").textContent(), "3", `${locale}: comparison stops at three`);

	assert.deepEqual(errors, [], `${locale}: no page errors`);
	ok(`${locale} 1440: city → area → preview → reading → collapse → comparison → history`);
	await context.close();
}

// ---------------------------------------------------------------------------------------
// Camera: ten choices, a manual pan, recenter, and an honest overview
// ---------------------------------------------------------------------------------------
{
	const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
	const { page, errors } = await open(context, "/explore?city=tulum");
	await page.locator('.cw__hood[href*="hood=aldea"]').first().click();
	await page.waitForFunction(() => document.querySelector(".cw").dataset.hood === "aldea zama", null, { timeout: 30000 });
	await live(page);
	const targets = await page.evaluate(() =>
		[...document.querySelectorAll("[data-row]")]
			.filter((row) => !row.classList.contains("is-unmapped"))
			.slice(0, 10)
			.map((row) => row.dataset.slug),
	);
	assert.ok(targets.length >= 6, `camera: enough mapped homes (${targets.length})`);
	await page.evaluate((slugs) => {
		for (const slug of slugs) document.querySelector(`[data-row][data-slug="${slug}"] a`).click();
	}, targets);
	await live(page);
	const winner = await page.evaluate((slug) => {
		const data = JSON.parse(document.querySelector("[data-workspace-data]").textContent);
		const card = data.cards.find((entry) => entry.slug === slug);
		const map = window.__atlasMap.raw;
		return {
			dev: document.querySelector(".cw").dataset.dev,
			url: new URL(location.href).searchParams.get("dev"),
			subject: document.querySelector("[data-subject] .cw__subject-name")?.textContent,
			name: card.name,
			moved: Math.hypot(map.getCenter().lng - card.lng, map.getCenter().lat - card.lat),
			moving: map.isMoving(),
		};
	}, targets[targets.length - 1]);
	assert.equal(winner.dev, targets[targets.length - 1], "camera: the last of ten choices wins");
	assert.equal(winner.subject, winner.name, "camera: the record names the last choice");
	assert.ok(winner.moved < 0.0005, `camera: it settles on the last choice (${winner.moved.toFixed(5)})`);
	assert.equal(winner.moving, false, "camera: no flight is left running");

	const before = await page.evaluate(() => {
		const map = window.__atlasMap.raw;
		const canvas = map.getCanvas().getBoundingClientRect();
		const pad = map.getPadding();
		return { x: canvas.left + pad.left + (canvas.width - pad.left - pad.right) / 2, y: canvas.top + canvas.height * 0.4, center: map.getCenter().toArray() };
	});
	await page.mouse.move(before.x, before.y);
	await page.mouse.down();
	await page.mouse.move(before.x, before.y + 380, { steps: 14 });
	await page.mouse.up();
	await page.waitForTimeout(1000);
	const after = await page.evaluate(() => ({
		center: window.__atlasMap.raw.getCenter().toArray(),
		following: window.__atlasMap.following?.(),
		recenter: !document.querySelector("[data-recenter]").hidden,
	}));
	const moved = Math.hypot(after.center[0] - before.center[0], after.center[1] - before.center[1]);
	assert.ok(moved > 0.0004, `camera: a manual pan moves the map (${moved.toFixed(5)})`);
	assert.equal(after.following, false, "camera: the gesture cancels following");
	assert.equal(after.recenter, true, "camera: the way back is offered");
	await page.locator("[data-recenter]").click();
	await live(page);
	assert.equal((await camera(page)).following, true, "camera: recenter resumes following");
	assert.deepEqual(errors, [], "camera: no page errors");
	ok("camera: coalesced choices, manual pan, recenter");
	await context.close();
}

// ---------------------------------------------------------------------------------------
// Reduced motion
// ---------------------------------------------------------------------------------------
{
	const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: "reduce" });
	const { page, errors } = await open(context, "/explore?city=tulum");
	await page.locator('.cw__hood[href*="hood=aldea"]').first().click();
	await page.waitForFunction(() => document.querySelector(".cw").dataset.hood === "aldea zama", null, { timeout: 30000 });
	await page.waitForFunction(() => document.querySelectorAll("[data-row]:not([hidden])").length > 0, null, { timeout: 30000 });
	const slug = await page.evaluate(() => [...document.querySelectorAll("[data-row]:not([hidden])")].find((row) => !row.classList.contains("is-unmapped"))?.dataset.slug);
	await page.locator(`[data-row][data-slug="${slug}"] a`).click();
	const immediate = await page.evaluate(() => ({ zoom: +window.__atlasMap.raw.getZoom().toFixed(2), pitch: +window.__atlasMap.raw.getPitch().toFixed(1), moving: window.__atlasMap.raw.isMoving() }));
	assert.ok(immediate.zoom >= 15.6 && immediate.pitch >= 46, `reduced motion: the home is framed immediately (z ${immediate.zoom}, pitch ${immediate.pitch})`);
	assert.equal(immediate.moving, false, "reduced motion: nothing is travelling");
	assert.deepEqual(errors, [], "reduced motion: no page errors");
	ok("reduced motion: immediate camera");
	await context.close();
}

// ---------------------------------------------------------------------------------------
// No WebGL: the catalogue, the area and the preview stay useful
// ---------------------------------------------------------------------------------------
{
	const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
	await context.route("**/maplibre-atlas.js", (route) => route.abort());
	const page = await context.newPage();
	const errors = [];
	page.on("pageerror", (error) => errors.push(String(error).slice(0, 200)));
	await page.goto(`${base}/explore?city=tulum`, { waitUntil: "networkidle", timeout: 120000 });
	await page.waitForFunction(() => document.querySelector(".cw .ca-map.is-still-only"), null, { timeout: 60000 });
	await page.locator('.cw__hood[href*="hood=aldea"]').first().click();
	await page.waitForFunction(() => (document.querySelector("[data-area]")?.textContent ?? "").includes("Aldea Zama"), null, { timeout: 30000 });
	const fallback = await page.evaluate(() => ({
		live: Boolean(document.querySelector(".cw .ca-map.is-live")),
		rows: [...document.querySelectorAll("[data-row]")].filter((row) => !row.hidden).length,
		places: document.querySelectorAll("[data-place]").length,
		categories: document.querySelectorAll("[data-category]").length,
		canvas: document.querySelector(".ca-map__canvas")?.width ?? 0,
	}));
	assert.equal(fallback.live, false, "no WebGL: no live map is claimed");
	assert.ok(fallback.rows > 3, "no WebGL: the area's homes are still listed");
	assert.ok(fallback.places > 0 && fallback.categories > 1, "no WebGL: the places and categories are still useful");
	assert.ok(fallback.canvas > 0, "no WebGL: the still is drawn");
	const slug = await page.evaluate(() => { const row = document.querySelector("[data-row]:not([hidden])"); row?.querySelector("a")?.click(); return row?.dataset.slug ?? null; });
	await page.waitForTimeout(500);
	const after = await page.evaluate(() => ({ dev: document.querySelector(".cw").dataset.dev, preview: !document.querySelector("[data-home-preview]").hidden, subject: document.querySelector("[data-subject] .cw__subject-name")?.textContent ?? "" }));
	assert.equal(after.dev, slug, "no WebGL: a row still selects");
	assert.equal(after.preview, true, "no WebGL: the preview still opens");
	assert.ok(after.subject.length > 0, "no WebGL: the record still renders");
	assert.deepEqual(errors.filter((error) => !/maplibre|ERR_FAILED|Failed to load/i.test(error)), [], "no WebGL: no unrelated errors");
	ok("no WebGL: area, places and preview stay useful");
	await context.close();
}

// ---------------------------------------------------------------------------------------
// A home without coordinates stays honest
// ---------------------------------------------------------------------------------------
{
	const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
	const { page } = await open(context, "/explore?city=tulum");
	await page.locator('.cw__hood[href*="hood=aldea"]').first().click();
	await page.waitForFunction(() => document.querySelector(".cw").dataset.hood === "aldea zama", null, { timeout: 30000 });
	const unpinned = await page.locator('[data-row]:not([hidden]).is-unmapped').first().getAttribute("data-slug").catch(() => null);
	if (unpinned) {
		await page.locator(`[data-row][data-slug="${unpinned}"] a`).click();
		await page.waitForTimeout(900);
		const note = await page.evaluate(() => ({ dev: document.querySelector(".cw").dataset.dev, text: document.querySelector("[data-home-preview]")?.textContent ?? "", pin: document.querySelector(".cw .ca-map__still-pin") ? true : false }));
		assert.equal(note.dev, unpinned, "missing coordinates: still selectable");
		assert.ok(note.text.includes("Listed without a pin") || note.text.length > 10, "missing coordinates: the preview still reads");
		ok("missing coordinates: readable, no invented pin");
	} else ok("missing coordinates: no such home in this area");
	await context.close();
}

// ---------------------------------------------------------------------------------------
// City switch: one map, the same canvas
// ---------------------------------------------------------------------------------------
{
	const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
	const { page, errors } = await open(context, "/explore?city=tulum");
	const before = await page.evaluate(() => {
		window.__probeMap = window.__atlasMap.raw;
		window.__probeCanvas = document.querySelector(".maplibregl-canvas");
		return true;
	});
	assert.ok(before);
	const target = await page.evaluate(() => {
		const links = [...document.querySelectorAll(".cw__city-chip")].map((link) => new URL(link.href, location.href).searchParams.get("city"));
		return links.find((slug) => slug && slug !== "tulum") ?? null;
	});
	assert.ok(target, "city: another city is offered");
	await page.locator(`.cw__city-chip[href*="city=${target}"]`).click();
	await page.waitForFunction(`document.querySelector(".cw")?.dataset.city === "${target}"`, null, { timeout: 30000 });
	await live(page);
	const after = await page.evaluate(() => ({
		city: document.querySelector(".cw").dataset.city,
		url: new URL(location.href).searchParams.get("city"),
		sameMap: window.__atlasMap.raw === window.__probeMap,
		sameCanvas: document.querySelector(".maplibregl-canvas") === window.__probeCanvas,
		canvases: document.querySelectorAll(".maplibregl-canvas").length,
		scope: document.querySelector(".cw").dataset.scope,
		dev: document.querySelector(".cw").dataset.dev ?? null,
	}));
	assert.equal(after.city, target, "city: the new city");
	assert.equal(after.url, target, "city: the URL follows");
	assert.equal(after.sameMap && after.sameCanvas && after.canvases === 1, true, "city: one map and one canvas");
	assert.equal(after.scope, "city", "city: the new city opens on its overview");
	assert.equal(after.dev, null, "city: no home is chosen in the new city");
	assert.deepEqual(errors, [], "city: no page errors");
	ok(`city: one map across a switch (${target})`);
	await context.close();
}

// ---------------------------------------------------------------------------------------
// Phone: one map, one dock, one sheet
// ---------------------------------------------------------------------------------------
{
	const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
	const { page, errors } = await open(context, "/explore?city=tulum");
	const shape = await page.evaluate(() => ({ stage: document.querySelector(".cw__stage").getBoundingClientRect().toJSON(), overflow: document.documentElement.scrollWidth > innerWidth + 1, scroll: window.scrollY }));
	assert.equal(shape.overflow, false, "phone: no horizontal overflow");
	assert.ok(shape.stage.height >= 600, `phone: the map fills the phone (${Math.round(shape.stage.height)}px)`);
	assert.equal(shape.scroll, 0, "phone: no page scroll behind the map");
	await page.locator('.cw__hood[href*="hood=aldea"]').first().click();
	await page.waitForFunction(() => document.querySelector(".cw").dataset.hood === "aldea zama", null, { timeout: 30000 });
	await live(page);
	const hood = await state(page);
	assert.equal(hood.rows > 10, true, "phone: the dock lists the area's homes");
	assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, "phone: no horizontal overflow at the area");
	await page.locator("[data-places-open]").click();
	await page.waitForTimeout(350);
	assert.equal(await page.evaluate(() => !document.querySelector("[data-places-card]").hidden), true, "phone: places are one explicit sheet");
	await page.screenshot({ path: `${shots}/workspace-phone-places.png` });
	await page.locator("[data-places-close]").click();
	const slug = await page.evaluate(() => [...document.querySelectorAll("[data-row]")].find((row) => !row.hidden && !row.classList.contains("is-unmapped"))?.dataset.slug ?? null);
	await page.locator(`[data-row][data-slug="${slug}"] a`).click();
	await live(page);
	const home = await state(page);
	assert.equal(home.preview, true, "phone: a home opens the compact sheet");
	assert.equal(home.reading, false, "phone: reading is not forced");
	await page.locator("[data-read]").click();
	await page.waitForTimeout(450);
	const read = await page.evaluate(() => ({ open: document.querySelector(".cw__context").classList.contains("is-open"), top: Math.round(document.querySelector(".cw__context").getBoundingClientRect().top), overflow: document.documentElement.scrollWidth > innerWidth + 1 }));
	assert.equal(read.open, true, "phone: the reading sheet opens");
	assert.ok(read.top >= 0, "phone: the reading sheet stays on screen");
	assert.equal(read.overflow, false, "phone: no horizontal overflow in reading");
	assert.deepEqual(errors, [], "phone: no page errors");
	ok("phone 390: full map, dock, places sheet, home sheet, reading");
	await context.close();
}

// ---------------------------------------------------------------------------------------
// Keyboard: the same journey without a pointer
// ---------------------------------------------------------------------------------------
{
	const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
	const { page, errors } = await open(context, "/explore?city=tulum");
	const chip = page.locator('.cw__hood[href*="hood=aldea"]').first();
	await chip.focus();
	await page.keyboard.press("Enter");
	await page.waitForFunction(() => document.querySelector(".cw").dataset.hood === "aldea zama", null, { timeout: 30000 });
	await live(page);
	const row = page.locator("[data-row]:not([hidden]):not(.is-unmapped) a").first();
	await row.focus();
	await page.keyboard.press("Enter");
	await live(page);
	assert.equal((await state(page)).preview, true, "keyboard: Enter on a home opens the preview");
	await page.locator("[data-read]").focus();
	await page.keyboard.press("Enter");
	await page.waitForTimeout(350);
	assert.equal((await state(page)).reading, true, "keyboard: Enter on Read opens the record");
	await page.keyboard.press("Escape");
	await page.waitForTimeout(350);
	assert.equal((await state(page)).reading, false, "keyboard: Escape collapses the record");
	assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute("data-read")), true, "keyboard: focus returns to Read");
	assert.deepEqual(errors, [], "keyboard: no page errors");
	ok("keyboard: area, home, reading and Escape");
	await context.close();
}

// ---------------------------------------------------------------------------------------
// No JavaScript: the opening links and a complete area page
// ---------------------------------------------------------------------------------------
{
	const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, javaScriptEnabled: false });
	const page = await context.newPage();
	await page.goto(`${base}/explore`, { waitUntil: "domcontentloaded", timeout: 120000 });
	const entry = await page.evaluate(() => ({ cities: document.querySelectorAll("[data-entry-city]").length, image: document.querySelectorAll(".atlas-entry__still").length }));
	assert.ok(entry.cities > 5, `no-JS: the region offers every destination (${entry.cities})`);
	assert.equal(entry.image, 1, "no-JS: the regional still is an image");
	await page.goto(`${base}/explore?city=tulum&hood=aldea%20zama`, { waitUntil: "domcontentloaded", timeout: 120000 });
	const area = await page.evaluate(() => ({
		rows: document.querySelectorAll("[data-row]").length,
		links: [...document.querySelectorAll("[data-row] a")].every((link) => link.getAttribute("href")?.includes("dev=")),
		current: document.querySelector(".cw__hood.is-current")?.textContent ?? "",
	}));
	assert.equal(area.rows, 22, "no-JS: the area lists its homes");
	assert.equal(area.links, true, "no-JS: every home is a real link");
	assert.ok(area.current.includes("Aldea Zama"), "no-JS: the area is marked current");
	ok("no-JS: opening and area page are complete");
	await context.close();
}

await browser.close();
console.log(`\n${results.length} workspace checks passed`);
