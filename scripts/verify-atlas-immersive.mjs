#!/usr/bin/env node
/**
 * The immersive workspace slice: city → neighbourhood → home → place, on desktop and phone,
 * in both locales, with one map, a cancellable camera, category toggles, the accessible list
 * equivalent and the honest reveal.
 *
 *   node scripts/verify-atlas-immersive.mjs [baseUrl]
 *
 * This suite is about the journey and its contracts, not about taste. Visual approval is the
 * user's gate; the screenshots it leaves are for that review.
 */
import { createRequire } from "node:module";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const base = (process.argv[2] ?? "http://localhost:4336").replace(/\/$/, "");
const shots = "/home/admin/hp-atlas-living/docs/evidence/immersive-phase1";
mkdirSync(shots, { recursive: true });

const browser = await chromium.launch({ args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader"] });
const results = [];
const ok = (label) => {
	results.push(label);
	console.log(`ok   ${label}`);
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
	await page.waitForFunction(() => window.__atlasMap && !window.__atlasMap.raw.isMoving(), null, { timeout: 60000 });
	await page.waitForTimeout(350);
	return { page, errors };
};

const camera = (page) =>
	page.evaluate(() => {
		const map = window.__atlasMap.raw;
		return { zoom: +map.getZoom().toFixed(2), pitch: +map.getPitch().toFixed(1), center: map.getCenter().toArray(), moving: map.isMoving(), following: window.__atlasMap.following?.() };
	});

const state = (page) =>
	page.evaluate(() => ({
		city: document.querySelector(".cw").dataset.city,
		hood: document.querySelector(".cw").dataset.hood ?? null,
		dev: document.querySelector(".cw").dataset.dev ?? null,
		scope: document.querySelector(".cw").dataset.scope ?? null,
		url: location.search,
		rows: [...document.querySelectorAll("[data-row]")].filter((row) => !row.hidden).length,
		areaVisible: !document.querySelector("[data-area-scroll]")?.hidden,
		recordVisible: !document.querySelector(".cw__context-scroll:not([data-area-scroll])")?.hidden,
		areaText: document.querySelector("[data-area]")?.textContent ?? "",
		stageScope: document.querySelector("[data-stage-scope]")?.textContent ?? "",
		stageNote: document.querySelector("[data-stage-note]")?.textContent ?? "",
	}));

const waitSettled = async (page) => {
	await page.waitForFunction(() => window.__atlasMap && !window.__atlasMap.raw.isMoving(), null, { timeout: 30000 });
	await page.waitForTimeout(350);
};

/**
 * A screenshot is only evidence if the canvas is the size of its container and the map has
 * painted after the last layout change. A capture taken mid-resize tears the map.
 */
const captureSettled = async (page) => {
	await page.waitForTimeout(450);
	await page.evaluate(async () => {
		const map = window.__atlasMap.raw;
		if (map.isMoving()) await new Promise((resolve) => map.once("moveend", resolve));
		map.resize();
		map.triggerRepaint();
		await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
	});
	await page.waitForTimeout(180);
	const rects = await page.evaluate(() => {
		const canvas = window.__atlasMap.raw.getCanvas();
		const container = document.querySelector("[data-map-mount]");
		const c = canvas.getBoundingClientRect();
		const p = container.getBoundingClientRect();
		return { canvas: { x: c.x, y: c.y, w: c.width, h: c.height }, container: { x: p.x, y: p.y, w: p.width, h: p.height } };
	});
	assert.ok(
		Math.abs(rects.canvas.w - rects.container.w) < 1 && Math.abs(rects.canvas.h - rects.container.h) < 1,
		`capture: canvas ${Math.round(rects.canvas.w)}x${Math.round(rects.canvas.h)} equals container ${Math.round(rects.container.w)}x${Math.round(rects.container.h)}`,
	);
};

const poiSource = (page) =>
	page.evaluate(() => {
		const source = window.__atlasMap.raw.getSource("pois");
		const data = source?.serialize?.().data;
		return { count: data?.features?.length ?? 0, features: (data?.features ?? []).map((feature) => feature.properties) };
	});

const overlayCollisions = (page) =>
	page.evaluate(() => {
		const box = (selector) => {
			const node = document.querySelector(selector);
			if (!node || node.hidden) return null;
			const rect = node.getBoundingClientRect();
			if (!rect.width || !rect.height) return null;
			return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
		};
		const hit = (a, b) => a && b && a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
		const items = {
			head: box(".cw__stage-head"),
			tools: box(".cw__stage-tools"),
			attrib: box(".cw__stage .ca-map__attrib"),
			scale: box(".cw__stage .maplibregl-ctrl-scale"),
			tray: box(".cw__stage .cw__tray"),
		};
		const pairs = [];
		for (const [a, b] of [
			["tools", "head"],
			["tools", "attrib"],
			["tools", "scale"],
			["tools", "tray"],
			["attrib", "scale"],
			["attrib", "tray"],
			["scale", "tray"],
		]) {
			if (hit(items[a], items[b])) pairs.push(`${a}×${b}`);
		}
		return pairs;
	});

const composition = (page) =>
	page.evaluate(() => {
		const map = window.__atlasMap.raw;
		const padding = map.getPadding();
		const canvas = map.getCanvas();
		const context = document.querySelector(".cw__context");
		const style = getComputedStyle(context);
		return {
			width: innerWidth,
			safe: canvas.clientWidth - padding.left - padding.right,
			share: +((canvas.clientWidth - padding.left - padding.right) / innerWidth).toFixed(3),
			padding,
			position: style.position,
			visibility: style.visibility,
			toggle: getComputedStyle(document.querySelector("[data-drawer]")).display,
			stageHeight: Math.round(document.querySelector(".cw__stage").getBoundingClientRect().height),
		};
	});

const pinInside = (page) =>
	page.evaluate(() => {
		const map = window.__atlasMap.raw;
		const card = JSON.parse(document.querySelector("[data-workspace-data]").textContent).cards.find((entry) => entry.slug === document.querySelector(".cw").dataset.dev);
		if (!map || !card) return null;
		const point = map.project([card.lng, card.lat]);
		const padding = map.getPadding();
		const canvas = map.getCanvas();
		return {
			x: point.x,
			y: point.y,
			free: { left: padding.left, right: canvas.clientWidth - padding.right, top: padding.top, bottom: canvas.clientHeight - padding.bottom },
		};
	});

// ---------------------------------------------------------------------------------------
// Desktop: the whole journey, EN
// ---------------------------------------------------------------------------------------
{
	const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
	const { page, errors } = await open(context, "/explore?city=tulum");
	const map = await page.evaluate(() => {
		window.__probeMap = window.__atlasMap.raw;
		window.__probeCanvas = document.querySelector(".maplibregl-canvas");
		return { same: true };
	});
	assert.ok(map.same);

	// City: areas, one selected home, and no cloud of prices.
	const city = await state(page);
	assert.equal(city.scope, "city");
	assert.ok(city.rows >= 100, `city: every home is listed (${city.rows})`);
	assert.equal(city.areaVisible, false);
	const cityMap = await page.evaluate(() => {
		const map = window.__atlasMap.raw;
		const hoods = new Set(map.queryRenderedFeatures({ layers: ["hood-name"] }).map((feature) => feature.properties.key));
		const prices = map.queryRenderedFeatures({ layers: ["listing-price"] });
		const focused = new Set(
			map
				.querySourceFeatures("listings")
				.filter((feature) => feature.properties.focused === 1)
				.map((feature) => feature.properties.slug),
		);
		return { hoods: hoods.size, prices: prices.length, focused: [...focused] };
	});
	assert.ok(cityMap.hoods >= 3, `city: neighbourhood labels are on the map (${cityMap.hoods})`);
	assert.equal(cityMap.prices, 0, "city: no individual price labels at the overview");
	assert.equal(cityMap.focused.length, 1, "city: exactly one selected home is marked");
	await page.screenshot({ path: `${shots}/desktop-city-en.jpg`, type: "jpeg", quality: 86 });

	// Hover is a preview, never a camera move.
	const before = await camera(page);
	await page.locator('.cw__hood[href*="hood=aldea"]').first().hover();
	await page.waitForTimeout(300);
	const preview = await page.evaluate(() => ({
		hidden: document.querySelector("[data-hood-preview]").hidden,
		text: document.querySelector("[data-hood-preview]").textContent ?? "",
	}));
	assert.equal(preview.hidden, false, "area hover: a preview appears");
	assert.ok(/Aldea Zama/.test(preview.text), "area hover: the preview names the area");
	assert.ok(/\$|MXN|USD/.test(preview.text), "area hover: the preview carries a supported price range");
	const afterHover = await camera(page);
	assert.ok(Math.abs(afterHover.zoom - before.zoom) < 1e-9 && Math.abs(afterHover.center[0] - before.center[0]) < 1e-9, "area hover: the camera does not move");

	// Click commits the area.
	await page.locator('.cw__hood[href*="hood=aldea"]').first().click();
	await page.waitForFunction(() => document.querySelector(".cw").dataset.hood === "aldea zama", null, { timeout: 30000 });
	await waitSettled(page);
	await page.waitForFunction(() => (document.querySelector("[data-area]")?.textContent ?? "").includes("Aldea Zama"), null, { timeout: 30000 });
	await page.waitForFunction(() => document.querySelectorAll("[data-place]").length > 0, null, { timeout: 30000 });
	const area = await state(page);
	assert.equal(area.scope, "neighbourhood");
	assert.equal(area.hood, "aldea zama");
	assert.equal(area.rows, 22, `area: the rail is the area's homes (${area.rows})`);
	assert.equal(area.areaVisible, true);
	assert.ok(area.url.includes("hood=aldea"), "area: the URL names the area");
	assert.ok(area.stageScope.includes("Aldea Zama"), "area: the breadcrumb names the area");
	const areaCamera = await camera(page);
	assert.ok(areaCamera.zoom >= 14.2 && areaCamera.zoom <= 15.5, `area: the camera frames the area (z ${areaCamera.zoom})`);
	assert.ok(areaCamera.pitch >= 45 && areaCamera.pitch <= 55, `area: the camera is tilted enough to expose walls (pitch ${areaCamera.pitch})`);
	assert.ok(area.areaText.includes("homes"), "area: the dossier states the home count");
	assert.ok(area.areaText.includes("Published prices"), "area: the dossier states the price range label");
	assert.ok(/of \d+ priced/.test(area.areaText), "area: the range states its sample size");
	assert.ok(area.areaText.includes("Approximate area"), "area: the area cue is disclosed as approximate");
	assert.ok(area.stageNote.includes("on the map") && area.stageNote.includes("in the list"), `area: the map subset is acknowledged ("${area.stageNote}")`);

	// The curated subset and its budget: five price labels, five place labels at most.
	const source = await poiSource(page);
	assert.ok(source.count > 0 && source.count <= 40, `area: the map draws a curated subset (${source.count})`);
	const drawn = await page.evaluate(() => {
		const map = window.__atlasMap.raw;
		return {
			labels: new Set(map.queryRenderedFeatures({ layers: ["poi-label"] }).map((feature) => feature.id)).size,
			prices: new Set(map.queryRenderedFeatures({ layers: ["listing-price"] }).map((feature) => feature.id)).size,
			hoods: map.queryRenderedFeatures({ layers: ["hood-name"] }).length,
			places: map.queryRenderedFeatures({ layers: ["places"] }).length,
		};
	});
	assert.ok(drawn.labels > 0 && drawn.labels <= 5, `area: at most five place labels are drawn (${drawn.labels})`);
	assert.ok(drawn.prices > 0 && drawn.prices <= 5, `area: at most five price labels are drawn (${drawn.prices})`);
	assert.equal(drawn.hoods, 0, "area: other neighbourhood labels are quiet in area scope");
	assert.equal(drawn.places, 0, "area: the city place label does not compete with the area");
	assert.ok(area.stageNote.includes("labelled"), `area: the stage states the label budget ("${area.stageNote}")`);
	assert.ok(area.areaText.includes("on the map") && area.areaText.includes("in the list"), "area: the dossier states shown of total");
	await page.screenshot({ path: `${shots}/desktop-area-en.jpg`, type: "jpeg", quality: 86 });

	// A manual pan: no rendered price or place label may have its anchor under a panel.
	const panBox = await page.evaluate(() => {
		const map = window.__atlasMap.raw;
		const canvas = map.getCanvas().getBoundingClientRect();
		const pad = map.getPadding();
		return { x: canvas.left + pad.left + (canvas.width - pad.left - pad.right) / 2, y: canvas.top + canvas.height * 0.45 };
	});
	await page.mouse.move(panBox.x, panBox.y);
	await page.mouse.down();
	await page.mouse.move(panBox.x + 260, panBox.y, { steps: 12 });
	await page.mouse.up();
	await page.waitForTimeout(700);
	const edges = await page.evaluate(() => {
		const map = window.__atlasMap.raw;
		const pad = map.getPadding();
		const canvas = map.getCanvas();
		const features = [
			...map.queryRenderedFeatures({ layers: ["listing-price"] }).map((feature) => ({ feature, source: "listings" })),
			...map.queryRenderedFeatures({ layers: ["poi-label"] }).map((feature) => ({ feature, source: "pois" })),
		];
		// The symbol is still in the query when its text is transparent, so the test asks the
		// edge state, not the query: an anchor under a panel must be marked and its text hidden.
		const wrong = features.filter(({ feature, source }) => {
			const point = map.project(feature.geometry.coordinates);
			const margin = source === "listings" ? 54 : 70;
			const nearEdge =
				point.x < pad.left + margin ||
				point.x > canvas.clientWidth - pad.right - margin ||
				point.y < pad.top + 14 ||
				point.y > canvas.clientHeight - pad.bottom - margin;
			const edge = map.getFeatureState({ source, id: feature.id })?.edge === true;
			return nearEdge !== edge;
		});
		return { total: features.length, wrong: wrong.length };
	});
	assert.equal(edges.wrong, 0, `edge: every label near a panel edge is marked and no other is (${edges.wrong} of ${edges.total})`);

	// Category toggles are real, with counts and an explicit empty state. All categories start
	// pressed; a chip turns its category off, and pressing it again restores it.
	await page.locator('[data-category="beach"]').click();
	await page.waitForTimeout(250);
	const withoutBeach = await poiSource(page);
	assert.ok(withoutBeach.count > 0, "categories: the remaining categories still draw places");
	assert.equal(withoutBeach.features.some((feature) => feature.category === "beach"), false, "categories: the toggled-off category is absent");
	await page.locator('[data-category="beach"]').click();
	await page.waitForTimeout(250);
	assert.ok((await poiSource(page)).features.some((feature) => feature.category === "beach"), "categories: pressing it again restores it");
	await page.locator('[data-category="none"]').click();
	await page.waitForTimeout(250);
	const none = await poiSource(page);
	assert.equal(none.count, 0, "categories: clear-all draws no places");
	assert.ok((await state(page)).areaText.includes("No published place matches"), "categories: the empty state is explicit");
	await page.locator('[data-category="*"]').click();
	await page.waitForTimeout(250);
	assert.ok((await poiSource(page)).count > 0, "categories: All restores the subset");

	// The accessible list selects a place without destroying anything.
	const firstName = await page.locator("[data-place]").first().locator(".cw__place-name").textContent();
	await page.locator("[data-place]").first().click();
	await page.waitForTimeout(300);
	const poi = await page.evaluate(() => ({
		hidden: document.querySelector("[data-poi-card]").hidden,
		text: document.querySelector("[data-poi-card]").textContent ?? "",
		dev: document.querySelector(".cw").dataset.dev ?? null,
	}));
	assert.equal(poi.hidden, false, "place: selecting a list row opens the detail surface");
	assert.ok(poi.text.includes(firstName.trim()), "place: the surface names the chosen place");
	assert.ok(poi.text.includes("Opening hours not published") && poi.text.includes("Accessibility not published"), "place: missing facts stay unknown");
	assert.ok(poi.text.includes("Show on map"), "place: the map action is explicit");
	assert.equal(poi.dev, null, "place: selecting a place does not invent a home");
	await page.waitForFunction(() => window.__atlasMap.raw.queryRenderedFeatures({ layers: ["poi-selected-label"] }).length >= 1, null, { timeout: 5000 }).catch(() => {});
	const selectedLabel = await page.evaluate(() => window.__atlasMap.raw.queryRenderedFeatures({ layers: ["poi-selected-label"] }).length);
	assert.equal(selectedLabel, 1, "place: the selected place has one label, not a duplicate");
	await page.screenshot({ path: `${shots}/desktop-poi-en.jpg`, type: "jpeg", quality: 86 });

	// "Show on map" is a deliberate flight, not a side effect.
	const poiPoint = await page.evaluate(() => {
		const map = window.__atlasMap.raw;
		const id = document.querySelector('[data-place][aria-pressed="true"]')?.dataset.place;
		if (!id) return null;
		const feature = map.querySourceFeatures("pois").find((entry) => String(entry.id) === id);
		return feature ? feature.geometry.coordinates : null;
	});
	await page.locator("[data-poi-show]").click();
	await waitSettled(page);
	const flown = await camera(page);
	if (poiPoint) {
		assert.ok(Math.hypot(flown.center[0] - poiPoint[0], flown.center[1] - poiPoint[1]) < 0.0015, "place: Show on map flies to the place");
		assert.ok(flown.zoom >= 15.6, `place: the flight is close enough to read (z ${flown.zoom})`);
	}
	await page.locator("[data-poi-close]").click();
	await waitSettled(page);
	const restored = await camera(page);
	assert.ok(restored.zoom >= 14.2 && restored.zoom <= 15.5, "place: closing restores the area view");

	// A home: one coral capsule, inside the free ground. Choose one with a current price so
	// the capsule has something to say.
	const priced = await page.evaluate(() => {
		const data = JSON.parse(document.querySelector("[data-workspace-data]").textContent);
		const visible = new Set([...document.querySelectorAll("[data-row]")].filter((row) => !row.hidden).map((row) => row.dataset.slug));
		return data.cards.find((card) => visible.has(card.slug) && card.lng !== null && card.lat !== null && card.priceAmount !== null && card.state !== "expired")?.slug ?? null;
	});
	assert.ok(priced, "home: the catalogue has a priced, mapped home");
	await page.locator(`[data-row][data-slug="${priced}"] a`).click();
	await waitSettled(page);
	const home = await state(page);
	assert.equal(home.scope, "home");
	assert.ok(home.dev, "home: the selection is in state and the URL");
	const homeCamera = await camera(page);
	assert.ok(homeCamera.zoom >= 15.6 && homeCamera.pitch >= 48, `home: the camera closes and tilts (z ${homeCamera.zoom}, pitch ${homeCamera.pitch})`);
	const pin = await pinInside(page);
	assert.ok(pin && pin.x > pin.free.left + 20 && pin.x < pin.free.right - 20 && pin.y > pin.free.top + 20 && pin.y < pin.free.bottom - 20, "home: the marker is inside the free ground, not under a panel");
	const capsule = await page.evaluate(() => {
		const map = window.__atlasMap.raw;
		const feature = map.queryRenderedFeatures({ layers: ["listing-name"] })[0];
		return feature ? { title: feature.properties.title, price: feature.properties.price, priced: feature.properties.priced } : null;
	});
	assert.ok(capsule, "home: the selected capsule is rendered");
	assert.equal(capsule.priced, 1, "home: the capsule carries a published price");
	assert.ok(capsule.price && capsule.price.length > 1, "home: the capsule has a price string");
	assert.equal(home.recordVisible, true, "home: the record is open");
	await page.screenshot({ path: `${shots}/desktop-home-en.jpg`, type: "jpeg", quality: 86 });

	// An idle map stops painting. One residual repaint can follow the last tile; a second
	// window with no render is the proof that nothing is looping.
	await page.waitForTimeout(2000);
	const idleRenders = await page.evaluate(() => window.__atlasMap.renders());
	await page.waitForTimeout(2000);
	const idleRendersMid = await page.evaluate(() => window.__atlasMap.renders());
	await page.waitForTimeout(2000);
	const idleRendersEnd = await page.evaluate(() => window.__atlasMap.renders());
	assert.ok(idleRendersMid - idleRenders <= 2, `idle: residual tile repaints settle (${idleRenders} → ${idleRendersMid})`);
	assert.equal(idleRendersEnd, idleRendersMid, `idle: no ongoing map render loop (${idleRendersMid} → ${idleRendersEnd})`);

	// A place selected from the map keeps the home.
	const clickPoint = await page.evaluate(() => {
		const map = window.__atlasMap.raw;
		const canvas = map.getCanvas().getBoundingClientRect();
		const pad = map.getPadding();
		const feature = map
			.queryRenderedFeatures({ layers: ["pois"] })
			.map((entry) => ({ entry, point: map.project(entry.geometry.coordinates) }))
			.find(({ point }) => point.x > pad.left + 40 && point.x < canvas.width - pad.right - 40 && point.y > pad.top + 40 && point.y < canvas.height - pad.bottom - 40);
		if (!feature) return null;
		return { x: canvas.left + feature.point.x, y: canvas.top + feature.point.y };
	});
	if (clickPoint) {
		await page.mouse.click(clickPoint.x, clickPoint.y);
		await page.waitForTimeout(400);
		const still = await state(page);
		assert.equal(still.dev, home.dev, "place: a map place selection keeps the home");
		assert.equal(await page.evaluate(() => document.querySelector("[data-poi-card]").hidden), false, "place: a map place selection opens the surface");
		await page.locator("[data-poi-close]").click();
		await waitSettled(page);
		const backHome = await camera(page);
		assert.ok(Math.hypot(backHome.center[0] - homeCamera.center[0], backHome.center[1] - homeCamera.center[1]) < 0.0008, "place: closing returns to the home view");
	} else {
		console.log("skip  place: no rendered place in the home frame to click");
	}

	// Closing the record returns to the area, not the city.
	await page.locator("[data-record-back]").click();
	await waitSettled(page);
	const closed = await state(page);
	assert.equal(closed.scope, "neighbourhood", "home: closing the record returns to the area");
	assert.equal(closed.hood, "aldea zama");
	assert.ok(!closed.url.includes("dev="), "home: closing removes the home from the URL");

	// Back to the city.
	await page.locator("[data-stage-back]").click();
	await waitSettled(page);
	const cityAgain = await state(page);
	assert.equal(cityAgain.scope, "city");
	assert.equal(cityAgain.rows, 145, "city: every home returns");
	assert.ok(!cityAgain.url.includes("hood="), "city: the area leaves the URL");

	// One map for the whole journey.
	assert.equal(await page.evaluate(() => window.__atlasMap.raw === window.__probeMap && document.querySelector(".maplibregl-canvas") === window.__probeCanvas), true, "one map instance across every transition");

	assert.deepEqual(errors, [], "desktop EN: no page errors");
	ok("desktop EN: city, area, place, home, category filters, one map");
	await context.close();
}

// ---------------------------------------------------------------------------------------
// Camera contract: a gesture cancels following, a passive update cannot pull back
// ---------------------------------------------------------------------------------------
{
	const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
	const { page, errors } = await open(context, "/explore?city=tulum");
	await page.locator("[data-row]:not([hidden]):not(.is-unmapped) a").first().click();
	await waitSettled(page);
	const before = await camera(page);
	const box = await page.evaluate(() => {
		const map = window.__atlasMap.raw;
		const canvas = map.getCanvas().getBoundingClientRect();
		const pad = map.getPadding();
		return { x: canvas.left + pad.left + (canvas.width - pad.left - pad.right) / 2, y: canvas.top + canvas.height * 0.4 };
	});
	await page.mouse.move(box.x, box.y);
	await page.mouse.down();
	await page.mouse.move(box.x + 80, box.y + 380, { steps: 14 });
	await page.mouse.up();
	await page.waitForTimeout(500);
	const afterDrag = await camera(page);
	assert.equal(afterDrag.following, false, "camera: a drag cancels following");
	assert.ok(Math.hypot(afterDrag.center[0] - before.center[0], afterDrag.center[1] - before.center[1]) > 0.0004, "camera: the drag moved the map");

	// A passive selection update must not reframe.
	await page.evaluate(() => {
		const slug = document.querySelector(".cw").dataset.dev;
		document.querySelector("[data-map]").dispatchEvent(
			new CustomEvent("atlas:workspace-select", { detail: { selected: slug, scope: "home", labels: [], explicit: false } }),
		);
	});
	await page.waitForTimeout(700);
	const afterPassive = await camera(page);
	assert.ok(Math.hypot(afterPassive.center[0] - afterDrag.center[0], afterPassive.center[1] - afterDrag.center[1]) < 1e-9, "camera: a passive update cannot pull a manual camera back");

	// An explicit recenter resumes following.
	await page.locator("[data-recenter]").click();
	await waitSettled(page);
	assert.equal((await camera(page)).following, true, "camera: recenter resumes following");
	assert.deepEqual(errors, [], "camera: no page errors");
	ok("camera: drag cancels, passive update is ignored, recenter resumes");
	await context.close();
}

// ---------------------------------------------------------------------------------------
// Reduced motion
// ---------------------------------------------------------------------------------------
{
	const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: "reduce" });
	const { page, errors } = await open(context, "/explore?city=tulum");
	await page.locator("[data-row]:not([hidden]):not(.is-unmapped) a").first().click();
	const immediate = await page.evaluate(() => ({
		zoom: +window.__atlasMap.raw.getZoom().toFixed(2),
		pitch: +window.__atlasMap.raw.getPitch().toFixed(1),
		moving: window.__atlasMap.raw.isMoving(),
	}));
	assert.ok(immediate.zoom >= 15.6 && immediate.pitch >= 48, `reduced motion: the home is framed immediately (z ${immediate.zoom})`);
	assert.equal(immediate.moving, false, "reduced motion: nothing is travelling");
	assert.deepEqual(errors, [], "reduced motion: no page errors");
	ok("reduced motion: immediate camera");
	await context.close();
}

// ---------------------------------------------------------------------------------------
// Keyboard: the same journey without a pointer
// ---------------------------------------------------------------------------------------
{
	const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
	const { page, errors } = await open(context, "/explore?city=tulum");
	const chip = page.locator('.cw__hood[href*="hood=region"]').first();
	await chip.focus();
	await page.keyboard.press("Enter");
	await page.waitForFunction(() => document.querySelector(".cw").dataset.scope === "neighbourhood", null, { timeout: 30000 });
	await waitSettled(page);
	assert.equal((await state(page)).scope, "neighbourhood", "keyboard: Enter on an area chip commits the area");
	const chipCategory = page.locator('[data-category="beach"]');
	await chipCategory.focus();
	await page.keyboard.press("Enter");
	await page.waitForTimeout(250);
	assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("data-category")), "beach", "keyboard: focus stays on the category chip");
	const place = page.locator("[data-place]").first();
	await place.focus();
	await page.keyboard.press("Enter");
	await page.waitForTimeout(300);
	assert.equal(await page.evaluate(() => document.querySelector("[data-poi-card]").hidden), false, "keyboard: Enter on a place row opens the place");
	assert.equal(await page.evaluate(() => document.activeElement?.matches('[data-place][aria-pressed="true"]')), true, "keyboard: focus stays on the chosen place");
	assert.deepEqual(errors, [], "keyboard: no page errors");
	ok("keyboard: area and place are reachable without a pointer");
	await context.close();
}

// ---------------------------------------------------------------------------------------
// Spanish
// ---------------------------------------------------------------------------------------
{
	const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
	const { page, errors } = await open(context, "/es/explore?city=tulum");
	await page.screenshot({ path: `${shots}/desktop-city-es.jpg`, type: "jpeg", quality: 86 });
	await page.locator('.cw__hood[href*="hood=aldea"]').first().click();
	await page.waitForFunction(() => document.querySelector(".cw").dataset.hood === "aldea zama", null, { timeout: 30000 });
	await waitSettled(page);
	const area = await state(page);
	assert.ok(area.areaText.includes("Colonia"), "es: the area is labelled in Spanish");
	assert.ok(area.areaText.includes("Lugares cerca"), "es: places are labelled in Spanish");
	assert.ok(area.stageNote.includes("en el mapa"), `es: the shown-of-total acknowledgement is Spanish ("${area.stageNote}")`);
	assert.ok(area.areaText.includes("No es un límite medido"), "es: the approximate area cue is disclosed in Spanish");
	await page.screenshot({ path: `${shots}/desktop-area-es.jpg`, type: "jpeg", quality: 86 });
	await page.locator("[data-place]").first().click();
	await page.waitForTimeout(300);
	await page.screenshot({ path: `${shots}/desktop-poi-es.jpg`, type: "jpeg", quality: 86 });
	await page.locator("[data-poi-close]").click();
	await page.waitForTimeout(200);
	await page.locator("[data-row]:not([hidden]):not(.is-unmapped) a").first().click();
	await waitSettled(page);
	assert.equal((await state(page)).scope, "home", "es: the home record opens");
	await page.screenshot({ path: `${shots}/desktop-home-es.jpg`, type: "jpeg", quality: 86 });
	assert.deepEqual(errors, [], "es: no page errors");
	ok("es: the area dossier and the home record read in Spanish");
	await context.close();
}

// ---------------------------------------------------------------------------------------
// Phone 390: band, sheet, place card
// ---------------------------------------------------------------------------------------
{
	const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
	const { page, errors } = await open(context, "/explore?city=tulum");
	const shape = await page.evaluate(() => {
		const stage = document.querySelector(".cw__stage").getBoundingClientRect();
		return { height: Math.round(stage.height), overflow: document.documentElement.scrollWidth > window.innerWidth + 1 };
	});
	assert.ok(shape.height >= 240, `phone: the band has height (${shape.height})`);
	assert.equal(shape.overflow, false, "phone: no horizontal overflow");
	await page.screenshot({ path: `${shots}/phone-city-en.jpg`, type: "jpeg", quality: 86, clip: { x: 0, y: 0, width: 390, height: 844 } });
	await page.locator('.cw__hood[href*="hood=aldea"]').first().click();
	await page.waitForFunction(() => document.querySelector(".cw").dataset.hood === "aldea zama", null, { timeout: 30000 });
	await waitSettled(page);
	const area = await state(page);
	assert.equal(area.scope, "neighbourhood");
	assert.equal(await page.locator(".cw__context.is-open").count(), 1, "phone: the area dossier opens as a sheet");
	const phoneCamera = await camera(page);
	// The phone band fits the whole area at a lower zoom than the desktop range: 390 px of
	// band cannot hold a 2.8 km area at z14.2 without cropping it.
	assert.ok(phoneCamera.zoom >= 13.0 && phoneCamera.zoom <= 15.5, `phone: the band frames the area (z ${phoneCamera.zoom})`);
	assert.ok(phoneCamera.pitch >= 34 && phoneCamera.pitch <= 50, `phone: the band keeps a bounded tilt (pitch ${phoneCamera.pitch})`);
	await page.screenshot({ path: `${shots}/phone-area-sheet-en.jpg`, type: "jpeg", quality: 86, clip: { x: 0, y: 0, width: 390, height: 844 } });

	// A place card lives in the band, above the sheet.
	await page.locator("[data-place]").first().click();
	await page.waitForTimeout(300);
	const card = await page.evaluate(() => {
		const node = document.querySelector("[data-poi-card]");
		const sheet = document.querySelector(".cw__context").getBoundingClientRect();
		return node.hidden ? null : { top: Math.round(node.getBoundingClientRect().top), bottom: Math.round(node.getBoundingClientRect().bottom), sheetTop: Math.round(sheet.top) };
	});
	assert.ok(card, "phone: the place card opens");
	assert.ok(card.bottom < card.sheetTop, `phone: the place card stays above the sheet (${card.bottom} < ${card.sheetTop})`);
	await page.screenshot({ path: `${shots}/phone-poi-en.jpg`, type: "jpeg", quality: 86, clip: { x: 0, y: 0, width: 390, height: 844 } });
	await page.locator("[data-poi-close]").click();
	await page.waitForTimeout(300);

	// The sheet closes; a home opens it again with the pin above it.
	await page.locator("[data-sheet-close]").click();
	await page.waitForTimeout(300);
	const phoneHome = await page.evaluate(() => [...document.querySelectorAll("[data-row]")].filter((row) => !row.hidden && !row.classList.contains("is-unmapped"))[0]?.dataset.slug ?? null);
	await page.locator(`[data-row][data-slug="${phoneHome}"] a`).click();
	await waitSettled(page);
	const sheetTop = await page.evaluate(() => Math.round(document.querySelector(".cw__context").getBoundingClientRect().top));
	const pin = await pinInside(page);
	assert.ok(pin && pin.y < sheetTop - 10, `phone: the selected pin stays above the sheet (${Math.round(pin?.y ?? -1)} < ${sheetTop})`);
	await page.screenshot({ path: `${shots}/phone-home-sheet-en.jpg`, type: "jpeg", quality: 86, clip: { x: 0, y: 0, width: 390, height: 844 } });
	assert.deepEqual(errors, [], "phone: no page errors");
	ok("phone 390: band, area sheet, place card, home sheet");
	await context.close();
}

// ---------------------------------------------------------------------------------------
// Phone, Spanish: the same band and sheet
// ---------------------------------------------------------------------------------------
{
	const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
	const { page, errors } = await open(context, "/es/explore?city=tulum");
	await page.locator('.cw__hood[href*="hood=aldea"]').first().click();
	await page.waitForFunction(() => document.querySelector(".cw").dataset.hood === "aldea zama", null, { timeout: 30000 });
	await waitSettled(page);
	await page.waitForFunction(() => document.querySelectorAll("[data-place]").length > 0, null, { timeout: 30000 });
	const area = await state(page);
	assert.ok(area.areaText.includes("Lugares cerca"), "es phone: the sheet reads in Spanish");
	await page.screenshot({ path: `${shots}/phone-area-sheet-es.jpg`, type: "jpeg", quality: 86, clip: { x: 0, y: 0, width: 390, height: 844 } });
	assert.deepEqual(errors, [], "es phone: no page errors");
	ok("phone 390 ES: area sheet");
	await context.close();
}

// ---------------------------------------------------------------------------------------
// A server-filtered area page, then the city, then an area in place
// ---------------------------------------------------------------------------------------
{
	const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
	const { page, errors } = await open(context, "/explore?city=tulum&hood=aldea%20zama");
	const start = await state(page);
	assert.equal(start.scope, "neighbourhood", "deep link: the area page opens at the area");
	assert.equal(start.rows, 22);
	// The "All" chip is a page swap on a server-filtered area page.
	await page.locator(".cw__hood").first().click();
	await page.waitForFunction(() => document.querySelector(".cw")?.dataset.cardsScope === "city", null, { timeout: 30000 });
	await page.waitForFunction(() => document.querySelectorAll("[data-row]").length === 145, null, { timeout: 30000 });
	await waitSettled(page);
	assert.equal((await state(page)).rows, 145, "deep link: All adopts the city page");
	// The adopted page holds every card: an area is now an in-place change. An in-place change
	// keeps the same row elements; a page swap replaces them.
	const rowMark = await page.evaluateHandle(() => document.querySelector("[data-row]"));
	await page.locator('.cw__hood[href*="hood=region"]').first().click();
	await page.waitForFunction(() => document.querySelector(".cw").dataset.scope === "neighbourhood", null, { timeout: 30000 });
	await waitSettled(page);
	const sameRows = await page.evaluate((row) => document.querySelector("[data-row]") === row, rowMark);
	assert.equal(sameRows, true, "city: an area change after the swap is in place, not a page swap");
	assert.ok((await state(page)).url.includes("hood=region"), "city: the in-place area is in the URL");
	assert.deepEqual(errors, [], "city swap: no page errors");
	ok("deep link: area page, All, then an area in place");
	await context.close();
}

// ---------------------------------------------------------------------------------------
// 1024: the record is a drawer, the map keeps its half
// ---------------------------------------------------------------------------------------
{
	const context = await browser.newContext({ viewport: { width: 1024, height: 1000 } });
	const { page, errors } = await open(context, "/explore?city=tulum");
	const base = await composition(page);
	assert.ok(base.share >= 0.5, `1024: the closed drawer leaves the map ${Math.round(base.share * 100)}%`);
	assert.equal(base.position, "absolute", "1024: the record is out of the grid");
	assert.equal(base.visibility, "hidden", "1024: the closed drawer is not visible or focusable");
	assert.equal(base.toggle, "flex", "1024: the drawer control is offered");
	await captureSettled(page);
	await page.screenshot({ path: `${shots}/desktop-city-1024-closed-en.jpg`, type: "jpeg", quality: 86 });

	// City scope: opening the record must not change the camera or the scope.
	const cityBefore = await page.evaluate(() => ({ zoom: +window.__atlasMap.raw.getZoom().toFixed(3), pitch: +window.__atlasMap.raw.getPitch().toFixed(2), center: window.__atlasMap.raw.getCenter().toArray(), scope: document.querySelector(".cw").dataset.scope }));
	await page.locator("[data-drawer]").click();
	await captureSettled(page);
	const cityOpen = await page.evaluate(() => ({ zoom: +window.__atlasMap.raw.getZoom().toFixed(3), pitch: +window.__atlasMap.raw.getPitch().toFixed(2), center: window.__atlasMap.raw.getCenter().toArray(), scope: document.querySelector(".cw").dataset.scope }));
	assert.equal(cityOpen.zoom, cityBefore.zoom, "1024: opening the record does not zoom the city");
	assert.equal(cityOpen.pitch, cityBefore.pitch, "1024: opening the record does not change the city pitch");
	assert.deepEqual(cityOpen.center, cityBefore.center, "1024: opening the record does not move the city target");
	assert.equal(cityOpen.scope, cityBefore.scope, "1024: opening the record does not change the scope");
	assert.deepEqual(await overlayCollisions(page), [], "1024: no overlay collides with the open drawer (city)");
	await page.screenshot({ path: `${shots}/desktop-city-1024-open-en.jpg`, type: "jpeg", quality: 86 });
	await page.locator("[data-sheet-close]").click();
	await page.waitForTimeout(500);

	await page.locator('.cw__hood[href*="hood=aldea"]').first().click();
	await page.waitForFunction(() => document.querySelector(".cw").dataset.hood === "aldea zama", null, { timeout: 30000 });
	await waitSettled(page);
	await page.waitForFunction(() => document.querySelectorAll("[data-place]").length > 0, null, { timeout: 30000 });
	const openDrawer = await composition(page);
	assert.equal(openDrawer.visibility, "visible", "1024: choosing an area opens the drawer");
	assert.equal(await page.evaluate(() => document.querySelector(".cw__context").classList.contains("is-open")), true);
	assert.equal(await page.evaluate(() => document.querySelector("[data-drawer]").getAttribute("aria-expanded")), "true");
	assert.ok(openDrawer.share < base.share, "1024: an open drawer reserves its ground");
	assert.ok((await state(page)).areaText.includes("Aldea Zama"), "1024: the drawer carries the area dossier");
	assert.deepEqual(await overlayCollisions(page), [], "1024: no overlay collides with the open drawer (area)");
	await captureSettled(page);
	await page.screenshot({ path: `${shots}/desktop-area-1024-en.jpg`, type: "jpeg", quality: 86 });

	// Closing the drawer must leave the area camera where it was.
	const areaBefore = await page.evaluate(() => ({ zoom: +window.__atlasMap.raw.getZoom().toFixed(3), pitch: +window.__atlasMap.raw.getPitch().toFixed(2), center: window.__atlasMap.raw.getCenter().toArray(), scope: document.querySelector(".cw").dataset.scope }));
	await page.locator("[data-sheet-close]").click();
	await captureSettled(page);
	const areaClosed = await page.evaluate(() => ({ zoom: +window.__atlasMap.raw.getZoom().toFixed(3), pitch: +window.__atlasMap.raw.getPitch().toFixed(2), center: window.__atlasMap.raw.getCenter().toArray(), scope: document.querySelector(".cw").dataset.scope }));
	assert.equal(areaClosed.zoom, areaBefore.zoom, "1024: closing the record does not zoom the area");
	assert.equal(areaClosed.pitch, areaBefore.pitch, "1024: closing the record does not change the area pitch");
	assert.deepEqual(areaClosed.center, areaBefore.center, "1024: closing the record does not move the area target");
	assert.equal(areaClosed.scope, areaBefore.scope, "1024: closing the record does not change the scope");
	assert.deepEqual(await overlayCollisions(page), [], "1024: no overlay collides with the closed drawer");
	await page.screenshot({ path: `${shots}/desktop-area-1024-closed-en.jpg`, type: "jpeg", quality: 86 });

	// Select a home, then close its record: the marker is the subject of the nudge test.
	await page.locator("[data-row]:not([hidden]):not(.is-unmapped) a").first().click();
	await waitSettled(page);
	await page.locator("[data-sheet-close]").click();
	await page.waitForTimeout(450);

	// A marker that would sit under the drawer is nudged by the smallest pan, not by a zoom.
	const nudgeBefore = await page.evaluate(() => {
		const map = window.__atlasMap.raw;
		map.panBy([-260, 0], { duration: 0 });
		return { zoom: +map.getZoom().toFixed(3), pitch: +map.getPitch().toFixed(2) };
	});
	await page.waitForTimeout(350);
	const markerBefore = await page.evaluate(() => {
		const map = window.__atlasMap.raw;
		const data = JSON.parse(document.querySelector("[data-workspace-data]").textContent);
		const card = data.cards.find((row) => row.slug === document.querySelector(".cw").dataset.dev);
		const point = map.project([card.lng, card.lat]);
		const padding = map.getPadding();
		return { x: point.x, safeRight: map.getCanvas().clientWidth - padding.right };
	});
	// The open drawer is 340 px: the safe right loses that, and the centre shifts by half of it.
	assert.ok(
		markerBefore.x - 170 > markerBefore.safeRight - 340 - 24,
		`1024 nudge: the marker starts under the drawer once padding is applied (marker ${Math.round(markerBefore.x)}, after padding ${Math.round(markerBefore.x - 170)}, clear at ${Math.round(markerBefore.safeRight - 340 - 24)})`,
	);
	await page.locator("[data-drawer]").click();
	await page.waitForTimeout(700);
	const nudged = await page.evaluate(() => {
		const map = window.__atlasMap.raw;
		const data = JSON.parse(document.querySelector("[data-workspace-data]").textContent);
		const card = data.cards.find((row) => row.slug === document.querySelector(".cw").dataset.dev);
		const point = map.project([card.lng, card.lat]);
		const padding = map.getPadding();
		return {
			zoom: +map.getZoom().toFixed(3),
			pitch: +map.getPitch().toFixed(2),
			x: point.x,
			safeRight: map.getCanvas().clientWidth - padding.right,
		};
	});
	assert.equal(nudged.zoom, nudgeBefore.zoom, "1024 nudge: the nudge does not zoom");
	assert.equal(nudged.pitch, nudgeBefore.pitch, "1024 nudge: the nudge does not change the pitch");
	assert.ok(nudged.x <= nudged.safeRight - 24 + 2, `1024 nudge: the marker clears the drawer (${Math.round(nudged.x)} <= ${Math.round(nudged.safeRight - 24)})`);
	assert.ok(nudged.x > nudged.safeRight - 24 - 24, "1024 nudge: the offset is the smallest that clears it, not a recenter");

	// With the drawer open, no label anchor may sit under it.
	const panBox = await page.evaluate(() => {
		const map = window.__atlasMap.raw;
		const canvas = map.getCanvas().getBoundingClientRect();
		const pad = map.getPadding();
		return { x: canvas.left + pad.left + (canvas.width - pad.left - pad.right) / 2, y: canvas.top + canvas.height * 0.45 };
	});
	await page.mouse.move(panBox.x, panBox.y);
	await page.mouse.down();
	await page.mouse.move(panBox.x + 180, panBox.y, { steps: 10 });
	await page.mouse.up();
	await page.waitForTimeout(700);
	const edges = await page.evaluate(() => {
		const map = window.__atlasMap.raw;
		const pad = map.getPadding();
		const canvas = map.getCanvas();
		const features = [
			...map.queryRenderedFeatures({ layers: ["listing-price"] }).map((feature) => ({ feature, source: "listings" })),
			...map.queryRenderedFeatures({ layers: ["poi-label"] }).map((feature) => ({ feature, source: "pois" })),
		];
		const wrong = features.filter(({ feature, source }) => {
			const point = map.project(feature.geometry.coordinates);
			const margin = source === "listings" ? 54 : 70;
			const nearEdge =
				point.x < pad.left + margin ||
				point.x > canvas.clientWidth - pad.right - margin ||
				point.y < pad.top + 14 ||
				point.y > canvas.clientHeight - pad.bottom - margin;
			const edge = map.getFeatureState({ source, id: feature.id })?.edge === true;
			return nearEdge !== edge;
		});
		return { total: features.length, wrong: wrong.length };
	});
	assert.ok(edges.total > 0, "1024: labels remain after the pan");
	assert.equal(edges.wrong, 0, `1024: every label near a panel edge is marked (${edges.wrong} of ${edges.total})`);

	// A selected home stays left of the drawer.
	await page.locator("[data-row]:not([hidden]):not(.is-unmapped) a").first().click();
	await waitSettled(page);
	const pin = await pinInside(page);
	const drawerLeft = await page.evaluate(() => Math.round(document.querySelector(".cw__context").getBoundingClientRect().left));
	assert.ok(pin && pin.x > pin.free.left + 20 && pin.x < pin.free.right - 20, "1024: the selected home is inside the free ground");
	assert.ok(pin && pin.x < drawerLeft, `1024: the selected marker is left of the drawer (${Math.round(pin?.x ?? -1)} < ${drawerLeft})`);

	await page.locator("[data-sheet-close]").click();
	await page.waitForFunction(() => getComputedStyle(document.querySelector(".cw__context")).visibility === "hidden", null, { timeout: 5000 });
	await page.waitForTimeout(200);
	const closed = await composition(page);
	assert.ok(closed.share >= 0.5, `1024: closing the drawer restores ${Math.round(closed.share * 100)}%`);
	assert.equal(closed.visibility, "hidden", "1024: the closed drawer is hidden");

	// Keyboard: the drawer opens and closes without a pointer.
	const toggle = page.locator("[data-drawer]");
	await toggle.focus();
	await page.keyboard.press("Enter");
	await page.waitForTimeout(500);
	assert.equal(await page.evaluate(() => document.querySelector(".cw__context").classList.contains("is-open")), true, "1024: Enter opens the drawer");
	await page.keyboard.press("Escape");
	await page.waitForTimeout(400);
	assert.equal(await page.evaluate(() => document.querySelector(".cw__context").classList.contains("is-open")), false, "1024: Escape closes the drawer");
	assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute("data-drawer")), true, "1024: focus returns to the drawer control");
	assert.deepEqual(errors, [], "1024: no page errors");
	ok("1024: drawer composition, marker clearance, keyboard");
	await context.close();
}

// ---------------------------------------------------------------------------------------
// 1280: three columns keep the map above half
// ---------------------------------------------------------------------------------------
{
	const context = await browser.newContext({ viewport: { width: 1280, height: 1000 } });
	const { page, errors } = await open(context, "/explore?city=tulum");
	const base = await composition(page);
	assert.ok(base.share >= 0.5, `1280: three columns leave the map ${Math.round(base.share * 100)}%`);
	assert.equal(base.position, "relative", "1280: the record is a column");
	assert.equal(base.toggle, "none", "1280: no drawer control is shown");
	assert.deepEqual(await overlayCollisions(page), [], "1280: no overlay collides");
	await captureSettled(page);
	await page.screenshot({ path: `${shots}/desktop-city-1280-en.jpg`, type: "jpeg", quality: 86 });
	assert.deepEqual(errors, [], "1280: no page errors");
	ok(`1280: ${Math.round(base.share * 100)}% unobscured, three columns`);
	await context.close();
}

// ---------------------------------------------------------------------------------------
// 900: the phone band (below the desktop breakpoint)
// ---------------------------------------------------------------------------------------
{
	const context = await browser.newContext({ viewport: { width: 900, height: 1000 } });
	const { page, errors } = await open(context, "/explore?city=tulum");
	const base = await composition(page);
	assert.equal(base.position, "fixed", "900: the record is a sheet");
	assert.ok(base.share >= 0.9, `900: the band is ${Math.round(base.share * 100)}% of the width`);
	assert.ok(base.stageHeight >= 300, `900: the band has height (${base.stageHeight})`);
	assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1), false, "900: no horizontal overflow");
	assert.deepEqual(await overlayCollisions(page), [], "900: no overlay collides");
	assert.deepEqual(errors, [], "900: no page errors");
	ok(`900: band ${Math.round(base.share * 100)}% of width`);
	await context.close();
}

// ---------------------------------------------------------------------------------------
// No WebGL: the catalogue and the place list remain useful
// ---------------------------------------------------------------------------------------
{
	const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
	await context.route("**/maplibre-atlas.js", (route) => route.abort());
	const page = await context.newPage();
	const errors = [];
	page.on("pageerror", (error) => errors.push(String(error).slice(0, 300)));
	await page.goto(`${base}/explore?city=tulum`, { waitUntil: "networkidle", timeout: 120000 });
	await page.waitForFunction(() => document.querySelector(".cw .ca-map.is-still-only"), null, { timeout: 60000 });
	await page.locator('.cw__hood[href*="hood=aldea"]').first().click();
	await page.waitForFunction(() => (document.querySelector("[data-area]")?.textContent ?? "").includes("Aldea Zama"), null, { timeout: 30000 });
	await page.waitForFunction(() => document.querySelectorAll("[data-place]").length > 0, null, { timeout: 30000 });
	await page.locator("[data-place]").first().click();
	await page.waitForTimeout(300);
	const fallback = await page.evaluate(() => ({
		card: !document.querySelector("[data-poi-card]").hidden,
		show: Boolean(document.querySelector("[data-poi-show]")),
		rows: document.querySelectorAll("[data-place]").length,
	}));
	assert.equal(fallback.card, true, "no WebGL: the place detail still opens");
	assert.equal(fallback.show, false, "no WebGL: no map action is offered");
	assert.ok(fallback.rows > 0, "no WebGL: the place list is complete");
	assert.deepEqual(errors.filter((error) => !/maplibre|ERR_FAILED|Failed to load/i.test(error)), [], "no WebGL: no unrelated errors");
	ok("no WebGL: area dossier and place list stay useful");
	await context.close();
}

// ---------------------------------------------------------------------------------------
// No JavaScript: an area deep link is still a complete page
// ---------------------------------------------------------------------------------------
{
	const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, javaScriptEnabled: false });
	const page = await context.newPage();
	await page.goto(`${base}/explore?city=tulum&hood=aldea%20zama`, { waitUntil: "domcontentloaded", timeout: 120000 });
	const fallback = await page.evaluate(() => ({
		rows: document.querySelectorAll("[data-row]").length,
		current: document.querySelector(".cw__hood.is-current")?.textContent?.trim() ?? null,
		subject: document.querySelector(".cw__subject-name")?.textContent?.trim() ?? null,
		area: Boolean(document.querySelector("[data-area-scroll]")),
	}));
	assert.equal(fallback.rows, 22, "no-JS: the area page lists the area's homes");
	assert.ok(fallback.current && fallback.current.includes("Aldea Zama"), "no-JS: the area is marked as current");
	assert.ok(fallback.subject, "no-JS: a home record is server-rendered");
	assert.equal(fallback.area, true, "no-JS: the dossier container exists (empty until enhanced)");
	ok("no-JS: the area deep link remains useful");
	await context.close();
}

await browser.close();
console.log(`\n${results.length} immersive checks passed`);
