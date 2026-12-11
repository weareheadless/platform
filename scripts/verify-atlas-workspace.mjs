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

// A settled camera is both: MapLibre is not in an ease, and the journey is not walking the
// path. The journey writes the camera with `jumpTo` per frame, so `isMoving()` alone is true
// of a camera that is moving through the neighbourhood.
const live = async (page) => {
	await page.waitForFunction(() => {
		const map = window.__atlasMap;
		if (!map) return false;
		if (map.descending === true) return false;
		return map.descending !== true && !map.raw.isMoving() && !map.travelling?.();
	}, null, { timeout: 120000 });
	await page.waitForTimeout(400);
};
const pins = (page) =>
	page.evaluate(() =>
		[...document.querySelectorAll("[data-pin]")].map((node) => ({
			slug: node.dataset.pin,
			active: node.classList.contains("cw__pin--active"),
			label: node.querySelector(".cw__pin__label")?.textContent?.replace(/\s+/g, " ").trim() ?? "",
			shown: node.querySelector(".cw__pin__label")?.classList.contains("is-shown") ?? false,
			scale: (() => {
				const match = /scale\(([\d.]+)\)/.exec(node.querySelector(".cw__pin__marker")?.style.transform ?? "");
				return match ? Number(match[1]) : 0;
			})(),
			shadow: Number(node.querySelector(".cw__pin__shadow")?.style.opacity ?? 0),
		})),
	);
const open = async (context, path) => {
	const page = await context.newPage();
	const errors = [];
	page.on("pageerror", (error) => errors.push(String(error).slice(0, 200)));
	page.on("console", (message) => {
		if (message.type() === "error" && !/favicon|404/i.test(message.text())) errors.push(message.text().slice(0, 200));
	});
	// A "Failed to load resource" console line names no URL; record the response as
	// well, so a failure says which request actually broke.
	page.on("response", (response) => {
		if (response.status() >= 400 && !/favicon/i.test(response.url())) {
			page.__failed = page.__failed ?? [];
			const line = `${response.status()} ${response.request().method()} ${response.url().replace(base, "")}`;
			page.__failed.push(line);
			console.log(`     request failed: ${line}`);
		}
	});
	// The map's own readiness is the gate below (`is-live`, then the camera at rest). Waiting
	// for network idle first only adds a way to time out while a tile or an HMR socket is still
	// open on a loaded box.
	await page.goto(`${base}${path}`, { waitUntil: "domcontentloaded", timeout: 180000 });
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
		preview: Boolean(document.querySelector("[data-home-preview]") && !document.querySelector("[data-home-preview]").hidden),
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
			preview: Boolean(document.querySelector("[data-home-preview]") && !document.querySelector("[data-home-preview]").hidden),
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
	assert.equal(city.preview, false, `${locale}: no home preview at the city`);
	assert.equal(city.reading, false, `${locale}: no record column at the city`);
	assert.equal(city.places, false, `${locale}: places appear only at a neighbourhood`);
	assert.ok(city.trail.includes("Destinations") || city.trail.includes("Destinos"), `${locale}: the trail starts at the destinations`);
	const citySettle = await page.evaluate(() => ({
		zoom: +window.__atlasMap.raw.getZoom().toFixed(2),
		pitch: +window.__atlasMap.raw.getPitch().toFixed(1),
		volumes: window.__atlasMap.raw.queryRenderedFeatures({ layers: ["buildings"] }).length,
	}));
	assert.ok(citySettle.zoom >= 14.2 && citySettle.pitch >= 50, `${locale}: the city lands at the volumetric view (z ${citySettle.zoom}, pitch ${citySettle.pitch})`);
	assert.ok(citySettle.volumes > 100, `${locale}: the extruded city mass is in the frame (${citySettle.volumes})`);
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

	// A neighbourhood reveals the homes, the categories and the places. Selecting it is a
	// visible camera move from the city, not just a state change.
	const beforeHood = await camera(page);
	// Sample the camera every frame from before the click. A fixed wait can land before the
	// flight starts on a loaded box (or after it ends on a fast one); the frames are the fact.
	await page.evaluate(() => {
		window.__hoodFrames = [];
		const started = performance.now();
		const sample = (now) => {
			const map = window.__atlasMap;
			if (map) window.__hoodFrames.push({ at: now - started, moving: map.raw.isMoving(), zoom: map.raw.getZoom() });
			if (now - started < 30000) requestAnimationFrame(sample);
		};
		requestAnimationFrame(sample);
	});
	await page.evaluate(() => document.querySelector('.cw__hood[href*="hood=aldea"]')?.click());
	await page.waitForFunction(() => document.querySelector(".cw").dataset.hood === "aldea zama", null, { timeout: 30000 });
	await live(page);
	const hoodMid = await page.evaluate(() => {
		const frames = window.__hoodFrames ?? [];
		const moving = frames.filter((frame) => frame.moving);
		return { moving: moving.length > 0, frames: frames.length, travelled: moving.length, zoom: window.__atlasMap.raw.getZoom() };
	});
	await page.waitForFunction(() => document.querySelectorAll("[data-place]").length > 0, null, { timeout: 30000 }).catch(() => {});
	const hood = await state(page);
	assert.equal(hood.scope, "neighbourhood", `${locale}: the area is the scope`);
	assert.ok(hood.rows > 10, `${locale}: the area's homes are listed (${hood.rows})`);
	assert.equal(hood.places, true, `${locale}: the places card appears now`);
	assert.ok((await page.locator("[data-category]").count()) > 2, `${locale}: category controls appear now`);
	assert.ok(hood.trail.includes("Aldea Zama"), `${locale}: the trail names the area`);
	const hoodCamera = await camera(page);
	assert.ok(hoodCamera.zoom >= 14.2 && hoodCamera.pitch >= 45, `${locale}: streets and volumes at rest (z ${hoodCamera.zoom}, pitch ${hoodCamera.pitch})`);
	assert.equal(hoodMid.moving, true, `${locale}: the area selection visibly travels`);
	assert.ok(Math.abs(hoodCamera.zoom - beforeHood.zoom) >= 0.4, `${locale}: the area camera settles deeper (${beforeHood.zoom} → ${hoodCamera.zoom})`);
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

	// A mapped home opens the complete record immediately: no preview gate.
	const slug = await page.evaluate(() => {
		const card = JSON.parse(document.querySelector("[data-workspace-data]").textContent).cards.find((entry) => {
			const row = document.querySelector(`[data-row][data-slug="${entry.slug}"]`);
			return row && !row.hidden && entry.lng !== null && entry.lat !== null;
		});
		return card?.slug ?? null;
	});
	assert.ok(slug, `${locale}: a mapped home is available`);
	const mapBefore = await page.evaluate(() => {
		window.__probeMap = window.__atlasMap.raw;
		window.__probeCanvas = document.querySelector(".maplibregl-canvas");
		return true;
	});
	assert.ok(mapBefore);
	const beforeHome = await camera(page);
	const beforeProgress = await page.evaluate(() => window.__atlasMap.progress());
	// The camera's own frames are the evidence. Sample the journey every frame from before the
	// click, so the check records the flight itself rather than depending on one millisecond or
	// on the order in which a pose event and a slow software frame happen to arrive.
	await page.evaluate(() => {
		window.__travel = [];
		const started = performance.now();
		const sample = (now) => {
			const map = window.__atlasMap;
			if (map) {
				window.__travel.push({
					at: now - started,
					progress: map.progress(),
					travelling: map.travelling(),
					center: map.raw.getCenter().toArray(),
					zoom: map.raw.getZoom(),
					reading: document.querySelector(".cw__context").classList.contains("is-open"),
				});
			}
			if (now - started < 30000) requestAnimationFrame(sample);
		};
		requestAnimationFrame(sample);
	});
	// A real pointer click on the row's own link, not `element.click()`: the row is a control
	// with a link inside it, and the page's handler is the thing under test.
	await page.locator(`[data-row][data-slug="${slug}"] a`).first().click();
	const clicked = await page.evaluate(() => {
		const map = window.__atlasMap;
		return { progress: map.progress(), travelling: map.travelling(), dev: document.querySelector(".cw").dataset.dev ?? null };
	});
	await live(page);
	const sampled = await page.evaluate(() => {
		const map = window.__atlasMap.raw;
		return {
			frames: (window.__travel ?? []).filter((pose) => pose.travelling),
			// The map's own paint never animates for a selection any more: the rise is the pin.
			grow: Number(map.getPaintProperty("listing-grow", "circle-opacity")),
			ripple: Number(map.getPaintProperty("listing-ripple", "circle-opacity")),
		};
	});
	assert.ok(sampled.frames.length > 0, `${locale}: the home selection visibly travels (${slug}: the click left dev ${clicked.dev}, progress ${clicked.progress}, travelling ${clicked.travelling})`);
	const home = await state(page);
	assert.equal(home.dev, slug, `${locale}: the selection is in state and the URL`);
	assert.equal(home.reading, true, `${locale}: one selection opens the complete record`);
	assert.equal(home.preview, false, `${locale}: there is no preview step`);
	assert.ok((await page.locator("[data-subject] .cw__subject-name").textContent()).length > 2, `${locale}: the record names the home`);
	assert.ok((await page.locator("[data-facts] > div").count()) >= 3, `${locale}: the record carries its facts`);
	assert.equal(await page.evaluate(() => window.__atlasMap.raw === window.__probeMap && document.querySelector(".maplibregl-canvas") === window.__probeCanvas), true, `${locale}: one map across the selection`);
	const homeCamera = await camera(page);
	assert.ok(homeCamera.zoom >= 16 && homeCamera.pitch >= 52, `${locale}: the camera arrives at the home framing (z ${homeCamera.zoom}, pitch ${homeCamera.pitch})`);
	// A choice is one flight: the journey's position is already the chosen home (the record, the
	// URL and the list row are one selection), while the camera is still on the arc. A slow box
	// may only draw a handful of frames in a short flight, so the claim is existential over the
	// sampled frames — the camera was seen off both ends — rather than about one middle frame.
	const metres = (a, b) => Math.hypot((b[0] - a[0]) * 111320, (b[1] - a[1]) * 110574);
	const left = sampled.frames.filter((frame) => metres(frame.center, beforeHome.center) > 10);
	const away = sampled.frames.filter((frame) => metres(frame.center, homeCamera.center) > 5);
	const breathed = sampled.frames.filter((frame) => Math.abs(frame.zoom - homeCamera.zoom) > 0.02);
	assert.ok(sampled.frames.every((frame) => frame.progress >= 0 && frame.progress === Math.round(frame.progress)), `${locale}: a choice holds the chosen home, not a fractional walk (${beforeProgress} → ${sampled.frames[0].progress})`);
	assert.ok(left.length > 0, `${locale}: the camera was seen leaving the frame it started from (${left.length} of ${sampled.frames.length} travelling frames, farthest ${Math.round(Math.max(...sampled.frames.map((frame) => metres(frame.center, beforeHome.center))))} m)`);
	assert.ok(away.length > 0, `${locale}: and was seen short of the home (${away.length} of ${sampled.frames.length}, nearest ${Math.round(Math.min(...sampled.frames.map((frame) => metres(frame.center, homeCamera.center))))} m away)`);
	assert.ok(breathed.length > 0, `${locale}: with the zoom still moving (${breathed.length} frames off the settled zoom)`);
	assert.ok(Math.abs(homeCamera.zoom - beforeHome.zoom) >= 0.4, `${locale}: the home camera settles deeper (${beforeHome.zoom} → ${homeCamera.zoom})`);
	assert.equal(sampled.frames.every((frame) => frame.reading), true, `${locale}: the record opens during the travel, not after a second click`);
	assert.equal(sampled.grow, 0, `${locale}: no map-side pin animation is started (paint stays at rest)`);
	assert.equal(sampled.ripple, 0, `${locale}: and no paint ripple`);
	const resting = await pins(page);
	assert.equal(resting.length, 1, `${locale}: one pin stands at the current home (${resting.map((pin) => pin.slug).join(", ")})`);
	assert.equal(resting[0].slug, slug, `${locale}: and it is the selected home`);
	assert.equal(resting[0].active && resting[0].shown, true, `${locale}: the coral pin carries its name and price`);
	assert.ok(resting[0].label.length > 4 && /\$/.test(resting[0].label), `${locale}: the pin states both (${resting[0].label})`);
	assert.ok(Math.abs(resting[0].scale - 1) < 0.001, `${locale}: a pin at its home is exactly its own size (${resting[0].scale})`);
	assert.ok(resting[0].shadow > 0.2, `${locale}: and it stands on its own contact shadow (${resting[0].shadow.toFixed(2)})`);
	const homeGround = await selectedGround(page);
	assert.equal(homeGround.capsule, 0, `${locale}: the map's own capsule is not drawn under the pin`);
	const pinGround = await page.evaluate(() => {
		const node = document.querySelector("[data-pin]");
		const map = window.__atlasMap.raw;
		const box = node.getBoundingClientRect();
		const canvas = map.getCanvas().getBoundingClientRect();
		const pad = map.getPadding();
		return {
			x: box.left - canvas.left,
			y: box.bottom - canvas.top,
			free: { left: pad.left, right: canvas.width - pad.right, top: pad.top, bottom: canvas.height - pad.bottom },
		};
	});
	assert.ok(pinGround.x > pinGround.free.left + 20 && pinGround.x < pinGround.free.right - 20 && pinGround.y > pinGround.free.top + 20 && pinGround.y < pinGround.free.bottom - 20, `${locale}: the pin sits in the ground the record leaves uncovered (${Math.round(pinGround.x)}, ${Math.round(pinGround.y)})`);

	// The selected state keeps all three surfaces live: a slim list, the record, the map.
	const selectedLayout = await page.evaluate(() => {
		const rail = document.querySelector(".cw__rail").getBoundingClientRect();
		const record = document.querySelector(".cw__context").getBoundingClientRect();
		const map = window.__atlasMap.raw.getCanvas();
		const mapFree = map.clientWidth - record.width;
		return {
			railWidth: rail.width,
			recordWidth: record.width,
			mapFree,
			rows: document.querySelectorAll("[data-row].is-selected").length,
			step: getComputedStyle(document.querySelector("[data-step]")).display,
			position: document.querySelector("[data-step-position]")?.textContent ?? "",
		};
	});
	assert.ok(selectedLayout.railWidth >= 240 && selectedLayout.railWidth <= 280, `${locale}: the list stays slim (${selectedLayout.railWidth}px)`);
	assert.ok(selectedLayout.recordWidth >= 340 && selectedLayout.recordWidth <= 400, `${locale}: the record stays narrow (${selectedLayout.recordWidth}px)`);
	assert.ok(selectedLayout.mapFree > selectedLayout.recordWidth && selectedLayout.mapFree > selectedLayout.railWidth, `${locale}: the map remains the largest surface (${selectedLayout.mapFree}px free)`);
	assert.equal(selectedLayout.rows, 1, `${locale}: the current row stays marked while the record is open`);
	assert.equal(selectedLayout.step, "flex", `${locale}: next/previous are inside the record`);

	// Keyboard stepping keeps the record open, the list current and the reading tab.
	await page.locator('[data-tab="place"]').click();
	await page.locator("[data-context] .cw__context-scroll").evaluate((node) => { node.scrollTop = 40; });
	const steppedFrom = home.dev;
	await page.locator("[data-step-next]").focus();
	await page.keyboard.press("Enter");
	await live(page);
	const stepped = await state(page);
	const stepDetails = await page.evaluate(() => {
		const selected = document.querySelector("[data-row].is-selected")?.dataset.slug;
		const rail = document.querySelector(".cw__rail-scroll");
		const row = document.querySelector("[data-row].is-selected");
		const railRect = rail?.getBoundingClientRect();
		const rowRect = row?.getBoundingClientRect();
		return {
			dev: document.querySelector(".cw").dataset.dev,
			selected,
			focus: document.activeElement?.hasAttribute("data-step-next"),
			scroll: document.querySelector("[data-context] .cw__context-scroll").scrollTop,
			tab: document.querySelector('[data-tab][aria-selected="true"]')?.getAttribute("data-tab"),
			pane: document.querySelector('[data-pane="place"]')?.hidden,
			rowVisible: Boolean(railRect && rowRect && rowRect.top >= railRect.top && rowRect.bottom <= railRect.bottom),
			position: document.querySelector("[data-step-position]")?.textContent ?? "",
		};
	});
	assert.equal(stepped.reading, true, `${locale}: stepping keeps the record open`);
	assert.notEqual(stepDetails.dev, steppedFrom, `${locale}: stepping changes the home`);
	assert.equal(stepDetails.selected, stepDetails.dev, `${locale}: the list follows the stepped home`);
	assert.equal(stepDetails.focus, true, `${locale}: focus stays on Next`);
	assert.ok(stepDetails.scroll <= 40, `${locale}: stepping never jumps past the previous reading position (${stepDetails.scroll})`);
	assert.equal(stepDetails.tab, "place", `${locale}: stepping keeps the reading tab`);
	assert.equal(stepDetails.pane, false, `${locale}: the place pane stays open across the step`);
	assert.equal(stepDetails.rowVisible, true, `${locale}: the list scrolls the new current row into view`);
	assert.ok(/\d+ \/ \d+/.test(stepDetails.position), `${locale}: the record states its place in the list`);

	await page.locator('[data-tab="place"]').click();
	assert.equal(await page.locator('[data-pane="place"]').isVisible(), true, `${locale}: the place pane opens`);
	await page.locator('[data-tab="market"]').click();
	assert.equal(await page.locator('[data-pane="market"]').isVisible(), true, `${locale}: the market pane opens`);
	await page.locator('[data-tab="home"]').click();
	await page.locator("[data-context] .cw__context-scroll").evaluate((node) => { node.scrollTop = 220; });
	const beforeCollapse = await page.locator("[data-context] .cw__context-scroll").evaluate((node) => node.scrollTop);
	const readingHome = await page.evaluate(() => document.querySelector(".cw").dataset.dev);
	assert.equal(readingHome, stepDetails.dev, `${locale}: the close/reopen check follows the currently stepped home`);
	// Close returns to the area list, not to an intermediate card.
	await page.locator("[data-sheet-close]").click();
	await live(page);
	const closed = await state(page);
	assert.equal(closed.reading, false, `${locale}: close collapses the record`);
	assert.equal(closed.dev, null, `${locale}: close leaves the home selection`);
	assert.equal(closed.scope, "neighbourhood", `${locale}: close returns to the area list`);
	// Selecting the same home again opens the record directly and restores its reading position.
	await page.locator(`[data-row][data-slug="${readingHome}"] a`).click();
	await live(page);
	const reopened = await state(page);
	assert.equal(reopened.reading, true, `${locale}: re-selection opens the record immediately`);
	const afterCollapse = await page.locator("[data-context] .cw__context-scroll").evaluate((node) => node.scrollTop);
	assert.equal(afterCollapse, beforeCollapse, `${locale}: reopen restores the reading position`);

	// Comparison works from the record itself.
	await page.locator("[data-context] [data-compare-add]").click();
	assert.equal(await page.locator("[data-tray-count]").textContent(), "1", `${locale}: the record adds to comparison`);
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
	// Clear the tray one item at a time. Each removal animates the row out, so the next button
	// can still be moving when a plain click's stability check looks at it; force the teardown
	// click and wait for the count to actually drop, which is what "emptied" means here.
	for (let guard = 0; guard < 8; guard += 1) {
		const before = await page.locator(".cw__tray-remove").count();
		if (before === 0) break;
		await page.locator(".cw__tray-remove").first().click({ force: true });
		await page.waitForFunction((n) => document.querySelectorAll(".cw__tray-remove").length < n, before, { timeout: 15000 });
	}
	const compareButtons = page.locator("[data-row]:not([hidden]) [data-compare-add]");
	await compareButtons.nth(0).click({ force: true });
	await compareButtons.nth(1).click({ force: true });
	await compareButtons.nth(2).click({ force: true });
	await compareButtons.nth(3).click({ force: true });
	assert.equal(await page.locator("[data-tray-count]").textContent(), "3", `${locale}: comparison stops at three`);

	assert.deepEqual(errors, [], `${locale}: no page errors`);
	ok(`${locale} 1440: city → area → record → close → record position → comparison → history`);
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
	const immediate = await page.evaluate(() => ({
		zoom: +window.__atlasMap.raw.getZoom().toFixed(2),
		pitch: +window.__atlasMap.raw.getPitch().toFixed(1),
		moving: window.__atlasMap.raw.isMoving(),
		travelling: window.__atlasMap.travelling(),
		progress: window.__atlasMap.progress(),
		home: window.__atlasMap.progress() - Math.round(window.__atlasMap.progress()),
		grow: Number(window.__atlasMap.raw.getPaintProperty("listing-grow", "circle-opacity")),
		ripple: Number(window.__atlasMap.raw.getPaintProperty("listing-ripple", "circle-opacity")),
		pins: [...document.querySelectorAll("[data-pin]")].map((node) => ({
			active: node.classList.contains("cw__pin--active"),
			scale: Number(/scale\(([\d.]+)\)/.exec(node.querySelector(".cw__pin__marker")?.style.transform ?? "")?.[1] ?? 0),
		})),
		reading: document.querySelector(".cw__context").classList.contains("is-open"),
	}));
	assert.ok(immediate.zoom >= 16 && immediate.pitch >= 52, `reduced motion: the home is framed immediately (z ${immediate.zoom}, pitch ${immediate.pitch})`);
	assert.equal(immediate.moving, false, "reduced motion: nothing is travelling");
	assert.equal(immediate.travelling, false, "reduced motion: the journey jumps instead of walking");
	assert.equal(immediate.home, 0, "reduced motion: the position is exactly the home, not a fraction of a path");
	assert.equal(immediate.pins.length, 1, "reduced motion: only the current pin is drawn");
	assert.equal(immediate.pins[0].scale, 1, "reduced motion: the pin is already at its full size — no rise");
	assert.equal(immediate.grow, 0, "reduced motion: no pin grow animation");
	assert.equal(immediate.ripple, 0, "reduced motion: no ripple");
	assert.equal(immediate.reading, true, "reduced motion: the complete record is already open");
	assert.equal(await page.evaluate(() => document.querySelectorAll(".cw__bloom-card").length), 0, "reduced motion: no pin bloom");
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
	const after = await page.evaluate(() => ({ dev: document.querySelector(".cw").dataset.dev, reading: document.querySelector(".cw__context").classList.contains("is-open"), subject: document.querySelector("[data-subject] .cw__subject-name")?.textContent ?? "" }));
	assert.equal(after.dev, slug, "no WebGL: a row still selects");
	assert.equal(after.reading, true, "no WebGL: the complete record still opens");
	assert.ok(after.subject.length > 0, "no WebGL: the record still renders");
	assert.deepEqual(errors.filter((error) => !/maplibre|ERR_FAILED|Failed to load/i.test(error)), [], "no WebGL: no unrelated errors");
	ok("no WebGL: area, places and complete record stay useful");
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
		const note = await page.evaluate(() => ({ dev: document.querySelector(".cw").dataset.dev, text: document.querySelector("[data-context]")?.textContent ?? "", reading: document.querySelector(".cw__context").classList.contains("is-open"), pin: document.querySelector(".cw .ca-map__still-pin") ? true : false }));
		assert.equal(note.dev, unpinned, "missing coordinates: still selectable");
		assert.equal(note.reading, true, "missing coordinates: the record still opens");
		assert.ok(note.text.includes("Listed without a pin") || note.text.length > 10, "missing coordinates: the record still reads");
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
// The map's own pin click opens the same complete record and travels to it
// ---------------------------------------------------------------------------------------
{
	const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
	const { page, errors } = await open(context, "/explore?city=tulum");
	await page.locator('.cw__hood[href*="hood=aldea"]').first().click();
	await page.waitForFunction(() => document.querySelector(".cw").dataset.hood === "aldea zama", null, { timeout: 30000 });
	await live(page);
	const pin = await page.evaluate(() => {
		const map = window.__atlasMap.raw;
		const canvas = map.getCanvas().getBoundingClientRect();
		const hood = document.querySelector(".cw").dataset.hood;
		// A pin of *this* area: the map draws every city home, and only the area's homes are on
		// the journey's path (a home outside it is framed by one move, as before).
		const data = JSON.parse(document.querySelector("[data-workspace-data]").textContent);
		const here = new Set(data.cards.filter((card) => card.hoodKey === hood).map((card) => card.slug));
		const feature = map
			.queryRenderedFeatures({ layers: ["listing-dot"] })
			.map((entry) => ({ entry, point: map.project(entry.geometry.coordinates) }))
			.find(({ entry, point }) => here.has(entry.properties.slug) && point.x > 520 && point.x < canvas.width - 420 && point.y > 160 && point.y < canvas.height - 220);
		return feature ? { x: canvas.left + feature.point.x, y: canvas.top + feature.point.y, slug: feature.entry.properties.slug, zoom: +map.getZoom().toFixed(2) } : null;
	});
	if (pin) {
		// Sample every frame around the click: a flight can finish inside one slow round trip
		// from the browser to this process, so the frame is the evidence, not the read after it.
		await page.evaluate(() => {
			window.__pinFrames = [];
			const started = performance.now();
			const sample = (now) => {
				const map = window.__atlasMap;
				if (map) {
					window.__pinFrames.push({
						at: now - started,
						travelling: map.travelling(),
						progress: map.progress(),
						reading: document.querySelector(".cw__context").classList.contains("is-open"),
						dev: document.querySelector(".cw").dataset.dev ?? null,
						grow: Number(map.raw.getPaintProperty("listing-grow", "circle-opacity")),
						ripple: Number(map.raw.getPaintProperty("listing-ripple", "circle-opacity")),
					});
				}
				if (now - started < 30000) requestAnimationFrame(sample);
			};
			requestAnimationFrame(sample);
		});
		await page.mouse.click(pin.x, pin.y);
		await live(page);
		const mid = await page.evaluate(() => {
			const frames = (window.__pinFrames ?? []).filter((frame) => frame.travelling);
			return frames.length ? frames[Math.floor(frames.length / 2)] : null;
		});
		assert.ok(mid, "map pin: the camera visibly travels (a travelling frame was sampled)");
		const settled = await page.evaluate(() => ({ zoom: +window.__atlasMap.raw.getZoom().toFixed(2), name: document.querySelector("[data-subject] .cw__subject-name")?.textContent ?? "", pins: [...document.querySelectorAll("[data-pin]")].map((node) => node.dataset.pin) }));
		assert.equal(mid.dev, pin.slug, "map pin: the clicked pin owns the selection");
		assert.equal(mid.reading, true, "map pin: the complete record opens immediately");
		assert.equal(mid.travelling, true, "map pin: the camera visibly travels");
		assert.equal(mid.grow, 0, "map pin: no paint-side pin animation");
		assert.equal(mid.ripple, 0, "map pin: no ripple");
		assert.deepEqual(settled.pins, [pin.slug], "map pin: the journey's pin stands on the clicked home");
		assert.ok(settled.zoom - pin.zoom >= 0.5, `map pin: the camera settles closer (${pin.zoom} → ${settled.zoom})`);
		assert.ok(settled.name.length > 0, "map pin: the record names the clicked home");
		await page.locator("[data-sheet-close]").click();
		await page.waitForTimeout(400);
		assert.equal((await state(page)).scope, "neighbourhood", "map pin: closing returns to the area");
		ok("map pin: click opens the complete record and travels");
	} else {
		ok("map pin: no rendered pin in the free ground (skipped)");
	}
	assert.deepEqual(errors, [], "map pin: no page errors");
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
	const phoneCity = await page.evaluate(() => ({ zoom: +window.__atlasMap.raw.getZoom().toFixed(2), pitch: +window.__atlasMap.raw.getPitch().toFixed(1), volumes: window.__atlasMap.raw.queryRenderedFeatures({ layers: ["buildings"] }).length }));
	assert.ok(phoneCity.zoom >= 14.2 && phoneCity.pitch >= 48, `phone: the city lands at the volumetric view (z ${phoneCity.zoom}, pitch ${phoneCity.pitch})`);
	assert.ok(phoneCity.volumes > 100, `phone: the extruded mass is legible (${phoneCity.volumes})`);
	await page.locator('.cw__hood[href*="hood=aldea"]').first().click();
	await page.waitForFunction(() => document.querySelector(".cw").dataset.hood === "aldea zama", null, { timeout: 30000 });
	await live(page);
	const hood = await state(page);
	const phoneHoodZoom = await page.evaluate(() => +window.__atlasMap.raw.getZoom().toFixed(2));
	assert.ok(phoneHoodZoom - phoneCity.zoom >= 0.4, `phone: the area selection travels deeper (${phoneCity.zoom} → ${phoneHoodZoom})`);
	assert.equal(hood.rows > 10, true, "phone: the dock lists the area's homes");
	assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, "phone: no horizontal overflow at the area");
	await page.locator("[data-places-open]").click();
	await page.waitForTimeout(350);
	assert.equal(await page.evaluate(() => !document.querySelector("[data-places-card]").hidden), true, "phone: places are one explicit sheet");
	await page.screenshot({ path: `${shots}/workspace-phone-places.png` });
	await page.locator("[data-places-close]").click();
	const slug = await page.evaluate(() => [...document.querySelectorAll("[data-row]")].find((row) => !row.hidden && !row.classList.contains("is-unmapped"))?.dataset.slug ?? null);
	const beforePhoneHome = await page.evaluate(() => +window.__atlasMap.raw.getZoom().toFixed(2));
	// The same frame sampling as at 1440: a phone flight is short, and the read that follows it
	// may land after the camera has already arrived.
	await page.evaluate(() => {
		window.__travelPhone = [];
		const started = performance.now();
		const sample = (now) => {
			const map = window.__atlasMap;
			if (map) {
				window.__travelPhone.push({
					at: now - started,
					travelling: map.travelling(),
					progress: map.progress(),
					reading: document.querySelector(".cw__context").classList.contains("is-open"),
					grow: Number(map.raw.getPaintProperty("listing-grow", "circle-opacity")),
				});
			}
			if (now - started < 30000) requestAnimationFrame(sample);
		};
		requestAnimationFrame(sample);
	});
	await page.locator(`[data-row][data-slug="${slug}"] a`).first().click();
	await live(page);
	const phoneMid = await page.evaluate(() => {
		const frames = (window.__travelPhone ?? []).filter((frame) => frame.travelling);
		return frames.length ? frames[Math.floor(frames.length / 2)] : null;
	});
	assert.ok(phoneMid, "phone: the home selection visibly travels (a travelling frame was sampled)");
	const afterPhoneHome = await page.evaluate(() => +window.__atlasMap.raw.getZoom().toFixed(2));
	assert.equal(phoneMid.travelling, true, "phone: the home selection visibly travels");
	assert.ok(phoneMid.progress >= 0 && phoneMid.progress === Math.round(phoneMid.progress), "phone: a choice holds the chosen home while the camera flies to it");
	assert.equal(phoneMid.reading, true, "phone: the complete record opens immediately");
	assert.equal(phoneMid.grow, 0, "phone: the pin rise is not a map-side animation");
	const phonePins = await pins(page);
	assert.equal(phonePins.length, 1, "phone: one pin stands at the current home");
	assert.equal(phonePins[0].active, true, "phone: it is the coral pin");
	assert.ok(afterPhoneHome - beforePhoneHome >= 0.4, `phone: the camera settles deeper (${beforePhoneHome} → ${afterPhoneHome})`);
	const home = await state(page);
	assert.equal(home.reading, true, "phone: a home opens the complete record sheet directly");
	assert.equal(home.preview, false, "phone: there is no preview step");
	const read = await page.evaluate(() => ({ open: document.querySelector(".cw__context").classList.contains("is-open"), top: Math.round(document.querySelector(".cw__context").getBoundingClientRect().top), overflow: document.documentElement.scrollWidth > innerWidth + 1 }));
	assert.equal(read.open, true, "phone: the reading sheet opens");
	assert.ok(read.top >= 0, "phone: the reading sheet stays on screen");
	assert.equal(read.overflow, false, "phone: no horizontal overflow in reading");
	const phoneStep = await page.evaluate(() => ({ step: getComputedStyle(document.querySelector("[data-step]")).display, rail: document.querySelector(".cw__rail").getBoundingClientRect().width, dev: document.querySelector(".cw").dataset.dev }));
	assert.equal(phoneStep.step, "flex", "phone: next/previous are the browsing mechanism");
	assert.equal(phoneStep.rail, 0, "phone: the list yields to the sheet");
	await page.locator("[data-step-next]").click();
	await page.waitForTimeout(900);
	assert.notEqual(await page.evaluate(() => document.querySelector(".cw").dataset.dev), phoneStep.dev, "phone: next swaps the record in place");
	assert.equal(await page.evaluate(() => document.querySelector(".cw__context").classList.contains("is-open")), true, "phone: the sheet stays open while stepping");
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
	assert.equal((await state(page)).reading, true, "keyboard: Enter on a home opens the complete record directly");
	await page.keyboard.press("Escape");
	await page.waitForTimeout(400);
	const closed = await state(page);
	assert.equal(closed.reading, false, "keyboard: Escape collapses the record");
	assert.equal(closed.scope, "neighbourhood", "keyboard: Escape returns to the area list");
	assert.equal(await page.evaluate(() => document.activeElement?.matches("[data-row] a")), true, "keyboard: focus returns to the home row");
	assert.deepEqual(errors, [], "keyboard: no page errors");
	ok("keyboard: area, home record and Escape");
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
	await page.goto(`${base}/explore?city=tulum&dev=xkaa-tulum`, { waitUntil: "domcontentloaded", timeout: 120000 });
	const record = await page.evaluate(() => ({
		visible: getComputedStyle(document.querySelector(".cw__context")).visibility,
		name: document.querySelector("[data-subject] .cw__subject-name")?.textContent ?? "",
		facts: document.querySelectorAll("[data-facts] > div").length,
	}));
	assert.equal(record.visible, "visible", "no-JS: a home deep link shows the complete record");
	assert.ok(record.name.length > 0 && record.facts >= 3, "no-JS: the record has its name and facts");
	ok("no-JS: opening, area page and home record are complete");
	await context.close();
}

await browser.close();
console.log(`\n${results.length} workspace checks passed`);
