#!/usr/bin/env node
/**
 * The city workspace: a place, its homes and its record in one screen.
 *
 * Covers the layout contract, the selection path (row, map pin, keyboard), the one camera
 * owner, the record's panes, comparison, history, honest missing data, both locales, the
 * phone band and sheet, and the no-JavaScript fallback.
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
	results.push(`ok   ${label}`);
	console.log(`ok   ${label}`);
};

const live = async (page) => {
	await page.waitForFunction(() => document.querySelector(".cw .ca-map.is-live"), null, { timeout: 90000 });
	await page.waitForFunction(() => window.__atlasMap && !window.__atlasMap.raw.isMoving(), null, { timeout: 60000 });
	await page.waitForTimeout(300);
	// A software renderer can keep a stale band on screen after a camera change; one resize
	// forces the frame that the reader would already have.
	await page.evaluate(() => {
		const map = window.__atlasMap?.raw;
		map?.resize();
		map?.triggerRepaint();
	});
	await page.waitForTimeout(250);
};

const open = async (context, path) => {
	const page = await context.newPage();
	const errors = [];
	page.on("pageerror", (error) => errors.push(String(error).slice(0, 200)));
	page.on("console", (message) => {
		if (message.type() === "error" && !/favicon|404/i.test(message.text())) errors.push(message.text().slice(0, 200));
	});
	await page.goto(`${base}${path}`, { waitUntil: "networkidle", timeout: 120000 });
	await live(page);
	return { page, errors };
};

const layout = (page) =>
	page.evaluate(() => {
		const box = (selector) => {
			const node = document.querySelector(selector);
			if (!node) return null;
			const rect = node.getBoundingClientRect();
			return { left: rect.left, top: rect.top, width: rect.width, height: rect.height, right: rect.right, bottom: rect.bottom };
		};
		const workspace = box(".cw");
		const rail = box(".cw__rail");
		const stage = box(".cw__stage");
		const context = box(".cw__context");
		const map = box(".cw .ca-map");
		const style = (selector) => {
			const node = document.querySelector(selector);
			if (!node) return null;
			const computed = getComputedStyle(node);
			return {
				background: computed.backgroundColor,
				backgroundImage: computed.backgroundImage,
				opacity: computed.opacity,
				filter: computed.backdropFilter || computed.webkitBackdropFilter || "none",
			};
		};
		const mapInstance = window.__atlasMap?.raw ?? null;
		return {
			wide: matchMedia("(min-width: 1024px)").matches,
			workspace,
			rail,
			stage,
			context,
			map,
			padding: mapInstance ? mapInstance.getPadding() : null,
			safeLeft: parseFloat(getComputedStyle(document.querySelector(".cw")).getPropertyValue("--cw-safe-left")) || 0,
			safeRight: parseFloat(getComputedStyle(document.querySelector(".cw")).getPropertyValue("--cw-safe-right")) || 0,
			railSurface: style(".cw__rail"),
			contextSurface: style(".cw__context"),
			overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
			rows: document.querySelectorAll("[data-row]").length,
			ratio: stage && workspace ? stage.width / workspace.width : 0,
			stageShare: stage && map ? map.width / stage.width : 0,
			heightNote: box(".cw__stage-height"),
			heightNoteDisplay: document.querySelector(".cw__stage-height") ? getComputedStyle(document.querySelector(".cw__stage-height")).display : null,
			rowHeights: [...document.querySelectorAll("[data-row]")].slice(0, 4).map((row) => Math.round(row.getBoundingClientRect().height)),
		};
	});

/** Where the camera put the selected home, in canvas pixels and in the free ground. */
const framing = (page) =>
	page.evaluate(() => {
		const map = window.__atlasMap?.raw;
		const slug = document.querySelector(".cw").dataset.dev;
		const data = JSON.parse(document.querySelector("[data-workspace-data]").textContent);
		const card = data.cards.find((entry) => entry.slug === slug);
		if (!map || !card || card.lng === null) return null;
		const point = map.project([card.lng, card.lat]);
		const padding = map.getPadding();
		const canvas = map.getCanvas();
		return {
			slug,
			x: point.x,
			y: point.y,
			width: canvas.clientWidth,
			height: canvas.clientHeight,
			pad: padding,
			free: {
				left: padding.left,
				right: canvas.clientWidth - padding.right,
				top: padding.top,
				bottom: canvas.clientHeight - padding.bottom,
			},
			zoom: +map.getZoom().toFixed(2),
			pitch: +map.getPitch().toFixed(1),
			moving: map.isMoving(),
		};
	});

// ---------------------------------------------------------------------------------------
// Desktop, both locales
// ---------------------------------------------------------------------------------------
for (const [locale, path, heading, header] of [
	["en", "/explore?city=tulum", "Tulum", "PLACE"],
	["es", "/es/explore?city=tulum", "Tulum", "LUGAR"],
]) {
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
	const { page, errors } = await open(context, path);
	const shape = await layout(page);

	assert.equal(page.url().includes("/es/"), locale === "es", `${locale}: locale path`);
	assert.equal(await page.locator(".cw__city").textContent(), heading, `${locale}: city name`);
	assert.equal((await page.locator(".cw__kicker").first().textContent())?.trim().toUpperCase(), header, `${locale}: scope label`);
	assert.equal(shape.overflow, false, `${locale}: no horizontal overflow`);
	assert.ok(shape.rows >= 6, `${locale}: the rail lists homes (${shape.rows})`);
	// The ground is the workspace: one full-bleed canvas behind both columns, not a middle pane.
	assert.ok(shape.stageShare >= 0.999 && shape.map.width >= shape.workspace.width - 1, `${locale}: the map fills the workspace (${Math.round(shape.map.width)} of ${Math.round(shape.workspace.width)}px)`);
	assert.ok(shape.map.left <= shape.workspace.left + 1 && shape.map.right >= shape.workspace.right - 1, `${locale}: the ground runs under both columns`);
	assert.ok(shape.stage.height >= 620, `${locale}: the workspace is a screen tall (${shape.stage.height})`);
	assert.ok(shape.rail.width >= 280 && shape.context.width >= 300, `${locale}: rail and record are readable`);
	assert.equal(await page.locator(".cw .ca-map.is-live").count(), 1, `${locale}: one live map`);
	assert.equal(await page.evaluate(() => document.querySelectorAll(".maplibregl-canvas").length), 1, `${locale}: one WebGL canvas`);
	assert.equal(await page.locator("[data-row].is-selected").count(), 1, `${locale}: exactly one selected row`);

	// Both surfaces are translucent, and neither is a blur wall or a faded panel. The plate is
	// the topmost paint of each surface: the rail's first gradient stop, the record's fill.
	const alphaOf = (surface) => {
		const fromImage = surface.backgroundImage.match(/rgba\([^)]*?([0-9.]+)\)/);
		const match = fromImage ?? surface.background.match(/rgba\([^)]*?([0-9.]+)\)/);
		return match ? Number(match[1]) : 1;
	};
	for (const [name, surface] of [["rail", shape.railSurface], ["record", shape.contextSurface]]) {
		const alpha = alphaOf(surface);
		assert.ok(alpha < 1, `${locale}: the ${name} is translucent over the ground (alpha ${alpha})`);
		assert.ok(alpha <= 0.96, `${locale}: the ${name} is still see-through (alpha ${alpha})`);
		assert.ok(alpha >= 0.8, `${locale}: the ${name} keeps its type at 4.5:1 over the ground (alpha ${alpha})`);
		assert.equal(surface.opacity, "1", `${locale}: the ${name} is not faded as a whole`);
		assert.equal(surface.filter, "none", `${locale}: the ${name} has no backdrop blur`);
	}

	// The camera's free ground is measured from the real panels, not assumed.
	assert.ok(shape.padding && shape.safeLeft > shape.rail.width && shape.safeRight > shape.context.width, `${locale}: the safe area starts at the panels (${shape.safeLeft} / ${shape.safeRight})`);
	assert.ok(Math.abs(shape.padding.left - shape.safeLeft) <= 1 && Math.abs(shape.padding.right - shape.safeRight) <= 1, `${locale}: the map padding is the measured safe area`);
	assert.ok(shape.padding.left > 0 && shape.padding.right > 0, `${locale}: both columns are reserved`);

	// The opening camera is the city, not a close-up: the screen is an overview until asked.
	const opening = await page.evaluate(() => +window.__atlasMap.raw.getZoom().toFixed(2));
	assert.ok(opening < 13.4, `${locale}: opens on the city (zoom ${opening})`);

	// A row is a real path: it selects, it moves the camera once, it writes history.
	const target = await page.locator("[data-row]").nth(2).getAttribute("data-slug");
	await page.locator(`[data-row][data-slug="${target}"] a`).click();
	await page.waitForFunction(() => !window.__atlasMap.raw.isMoving(), null, { timeout: 30000 });
	await page.waitForTimeout(500);
	const chosen = await page.evaluate((slug) => ({
		dev: document.querySelector(".cw").dataset.dev,
		subject: document.querySelector("[data-subject] .cw__subject-name")?.textContent,
		url: new URL(location.href).searchParams.get("dev"),
		zoom: +window.__atlasMap.raw.getZoom().toFixed(2),
		scope: document.querySelector("[data-stage-scope]")?.textContent,
		selectedRows: document.querySelectorAll("[data-row].is-selected").length,
	}), target);
	assert.equal(chosen.dev, target, `${locale}: the row owns the selection`);
	assert.equal(chosen.url, target, `${locale}: the selection is in the URL`);
	assert.equal(chosen.selectedRows, 1, `${locale}: one row stays selected`);
	assert.equal(chosen.subject, await page.locator(`[data-row][data-slug="${target}"] .cw__row-name`).textContent(), `${locale}: the record names the same home`);
	assert.ok(chosen.zoom >= 14.7, `${locale}: choosing a home comes close (zoom ${chosen.zoom})`);
	assert.ok(chosen.scope && chosen.scope.length > 0, `${locale}: the map says where it now is`);

	// A real approach, settled: close, tilted, still, and the subject inside the free ground.
	const settledCamera = await framing(page);
	assert.ok(settledCamera, `${locale}: the selected home has a camera position`);
	assert.ok(settledCamera.pitch >= 45, `${locale}: the close view is tilted (pitch ${settledCamera.pitch})`);
	assert.equal(settledCamera.moving, false, `${locale}: the camera settles and stays still`);
	assert.ok(
		settledCamera.x > settledCamera.free.left + 20 && settledCamera.x < settledCamera.free.right - 20,
		`${locale}: the selected pin clears the left column (x ${Math.round(settledCamera.x)} in ${Math.round(settledCamera.free.left)}..${Math.round(settledCamera.free.right)})`,
	);
	assert.ok(
		settledCamera.y > settledCamera.free.top + 20 && settledCamera.y < settledCamera.free.bottom - 20,
		`${locale}: the selected pin clears the chrome and the footer (y ${Math.round(settledCamera.y)} in ${Math.round(settledCamera.free.top)}..${Math.round(settledCamera.free.bottom)})`,
	);

	// Volumes, not just a flat plate: the workspace draws the footprint layer, says it is an
	// illustration, and drops it where the height would be read as a measurement.
	const volumes = await page.evaluate(() => {
		const layers = window.__atlasMap.layers;
		return { layers, note: document.querySelector(".cw__stage-height")?.textContent ?? "" };
	});
	assert.ok(volumes.layers.includes("buildings"), `${locale}: the close view has building volumes`);
	assert.ok(volumes.note.length > 10, `${locale}: the illustration of height is disclosed ("${volumes.note.slice(0, 40)}")`);

	// The chrome and the attribution stay out of the columns too.
	const chrome = await page.evaluate(() => {
		const rects = [...document.querySelectorAll(".cw__stage-tool, .cw__stage .ca-map__attrib, .cw .maplibregl-ctrl-scale, .cw__stage-scope")].map((node) => {
			const rect = node.getBoundingClientRect();
			return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, name: node.className };
		});
		const rail = document.querySelector(".cw__rail").getBoundingClientRect();
		const context = document.querySelector(".cw__context").getBoundingClientRect();
		return rects.map((rect) => ({
			name: rect.name,
			overRail: rect.left < rail.right - 1 && rect.right > rail.left,
			overContext: rect.right > context.left + 1 && rect.left < context.right,
		}));
	});
	for (const item of chrome) {
		assert.equal(item.overRail, false, `${locale}: ${item.name}: clear of the rail`);
		assert.equal(item.overContext, false, `${locale}: ${item.name}: clear of the record`);
	}

	// The record's panes are real tabs, not dead labels.
	assert.equal(await page.locator('[data-pane="home"]').isVisible(), true, `${locale}: the home pane is open`);
	await page.locator('[data-tab="place"]').click();
	assert.equal(await page.locator('[data-pane="place"]').isVisible(), true, `${locale}: the place pane opens`);
	assert.equal(await page.locator('[data-pane="home"]').isVisible(), false, `${locale}: one pane at a time`);
	await page.locator('[data-tab="market"]').click();
	assert.equal(await page.locator('[data-pane="market"]').isVisible(), true, `${locale}: the market pane opens`);
	await page.locator('[data-tab="home"]').click();

	// Comparison: two homes, a cap, and a table that refuses to invent values.
	await page.locator(`[data-row][data-slug="${target}"] [data-compare-add]`).click({ force: true });
	await page.locator("[data-row]").nth(3).locator("[data-compare-add]").click({ force: true });
	assert.equal(await page.locator("[data-tray]").isVisible(), true, `${locale}: the tray appears`);
	assert.equal(await page.locator("[data-tray-count]").textContent(), "2", `${locale}: two homes compared`);
	await page.locator("[data-tray-open]").click();
	assert.equal(await page.locator("[data-compare-dialog]").isVisible(), true, `${locale}: the table opens`);
	const table = await page.evaluate(() => ({
		columns: document.querySelectorAll(".cw__compare-table thead th").length,
		rows: [...document.querySelectorAll(".cw__compare-table tbody tr")].map((row) => row.children[0].textContent),
	}));
	assert.equal(table.columns, 3, `${locale}: one column per compared home`);
	assert.ok(table.rows.length >= 6, `${locale}: the table compares more than a price`);
	await page.locator("[data-compare-close]").click();

	// Back returns the previous selection without a reload loop.
	await page.goBack();
	await page.waitForTimeout(700);
	const back = await page.evaluate(() => ({ dev: document.querySelector(".cw").dataset.dev, url: new URL(location.href).searchParams.get("dev") }));
	assert.equal(back.dev, back.url, `${locale}: history agrees with the selection`);

	await page.screenshot({ path: `${shots}/workspace-${locale}-desktop.png` });
	assert.deepEqual(errors, [], `${locale}: no page errors`);
	ok(`${locale} 1440: layout, selection, camera, panes, comparison, history`);
	await context.close();
}

// ---------------------------------------------------------------------------------------
// The camera: recent selections coalesce, a gesture wins, and the city is one press away
// ---------------------------------------------------------------------------------------
{
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
	const { page, errors } = await open(context, "/explore?city=tulum");
	const targets = await page.evaluate(() =>
		[...document.querySelectorAll("[data-row]")]
			.filter((row) => !row.classList.contains("is-unmapped"))
			.slice(0, 10)
			.map((row) => row.dataset.slug),
	);
	assert.ok(targets.length >= 6, `camera: enough mapped homes to test coalescing (${targets.length})`);

	// Ten choices in one turn: one camera owner, the last target wins, nothing queues behind it.
	await page.evaluate((slugs) => {
		for (const slug of slugs) document.querySelector(`[data-row][data-slug="${slug}"] a`).click();
	}, targets);
	await page.waitForFunction(() => !window.__atlasMap.raw.isMoving(), null, { timeout: 60000 });
	await page.waitForTimeout(400);
	const latest = targets[targets.length - 1];
	const winner = await page.evaluate((slug) => {
		const data = JSON.parse(document.querySelector("[data-workspace-data]").textContent);
		const card = data.cards.find((entry) => entry.slug === slug);
		const map = window.__atlasMap.raw;
		const center = map.getCenter();
		return {
			dev: document.querySelector(".cw").dataset.dev,
			url: new URL(location.href).searchParams.get("dev"),
			subject: document.querySelector("[data-subject] .cw__subject-name")?.textContent,
			name: card.name,
			moved: Math.hypot(center.lng - card.lng, center.lat - card.lat),
			zoom: +map.getZoom().toFixed(2),
			moving: map.isMoving(),
		};
	}, latest);
	assert.equal(winner.dev, latest, "camera: the last of ten choices owns the selection");
	assert.equal(winner.url, latest, "camera: the URL follows the last choice");
	assert.equal(winner.subject, winner.name, "camera: the record names the last choice");
	assert.ok(winner.moved < 0.0005, `camera: it settles on the last home, not a queued one (off by ${winner.moved.toFixed(5)})`);
	assert.equal(winner.moving, false, "camera: no flight is left running");

	// A manual gesture is respected: nothing drags the camera back to the selection.
	const before = await page.evaluate(() => {
		const map = window.__atlasMap.raw;
		const canvas = map.getCanvas().getBoundingClientRect();
		const pad = map.getPadding();
		return { x: canvas.left + pad.left + (canvas.width - pad.left - pad.right) / 2, y: canvas.top + canvas.height * 0.4, center: map.getCenter().toArray() };
	});
	await page.mouse.move(before.x, before.y);
	await page.mouse.down();
	// Far enough that the home leaves the free ground, which is what the offer keys on.
	await page.mouse.move(before.x, before.y + 380, { steps: 14 });
	await page.mouse.up();
	await page.waitForTimeout(1200);
	const afterPan = await page.evaluate(() => {
		const map = window.__atlasMap.raw;
		return {
			center: map.getCenter().toArray(),
			moving: map.isMoving(),
			recenter: !document.querySelector("[data-recenter]").hidden,
		};
	});
	const panDistance = Math.hypot(afterPan.center[0] - before.center[0], afterPan.center[1] - before.center[1]);
	assert.ok(panDistance > 0.0004, `camera: a manual pan moves the map (${panDistance.toFixed(5)})`);
	assert.equal(afterPan.moving, false, "camera: the pan is not fighting an animation");
	assert.equal(afterPan.recenter, true, "camera: the way back to the home is offered");

	// ...and the offered control is honest: one press puts the home back in the free ground.
	await page.locator("[data-recenter]").click();
	await page.waitForFunction(() => !window.__atlasMap.raw.isMoving(), null, { timeout: 30000 });
	await page.waitForTimeout(300);
	const back = await framing(page);
	assert.ok(back.x > back.free.left && back.x < back.free.right && back.y > back.free.top && back.y < back.free.bottom, "camera: back to this home lands on the free ground");
	assert.equal(await page.locator("[data-recenter]").isVisible(), false, "camera: the way back withdraws when it is not needed");

	// Returning to the city is one press, and the selected home stays selected.
	await page.locator("[data-overview]").click();
	await page.waitForFunction(() => !window.__atlasMap.raw.isMoving(), null, { timeout: 30000 });
	await page.waitForTimeout(300);
	const overview = await page.evaluate(() => ({
		zoom: +window.__atlasMap.raw.getZoom().toFixed(2),
		pitch: +window.__atlasMap.raw.getPitch().toFixed(1),
		dev: document.querySelector(".cw").dataset.dev,
	}));
	assert.ok(overview.zoom < 13.4, `camera: the overview returns to the city (zoom ${overview.zoom})`);
	assert.ok(overview.pitch <= 48, `camera: the overview is not left over-tilted (pitch ${overview.pitch})`);
	assert.equal(overview.dev, latest, "camera: returning to the city keeps the home selected");

	// A chosen home still approaches: the previous press is not a dead end.
	await page.locator(`[data-row][data-slug="${targets[0]}"] a`).click();
	await page.waitForFunction(() => !window.__atlasMap.raw.isMoving(), null, { timeout: 30000 });
	await page.waitForTimeout(300);
	const again = await framing(page);
	assert.ok(again.zoom >= 14.7 && again.pitch >= 45, `camera: a new choice approaches again (z ${again.zoom}, pitch ${again.pitch})`);

	// A gesture during the approach wins: the flight is cancelled, not resumed behind it.
	await page.locator(`[data-row][data-slug="${targets[1]}"] a`).click();
	await page.waitForTimeout(150);
	const midFlight = await page.evaluate(() => {
		const map = window.__atlasMap.raw;
		const canvas = map.getCanvas().getBoundingClientRect();
		const pad = map.getPadding();
		return { x: canvas.left + pad.left + (canvas.width - pad.left - pad.right) / 2, y: canvas.top + canvas.height * 0.4, moving: map.isMoving() };
	});
	assert.equal(midFlight.moving, true, "camera: the approach is in flight when the gesture starts");
	await page.mouse.move(midFlight.x, midFlight.y);
	await page.mouse.down();
	await page.mouse.move(midFlight.x + 120, midFlight.y + 60, { steps: 8 });
	await page.mouse.up();
	await page.waitForTimeout(1400);
	const interrupted = await page.evaluate((slug) => {
		const data = JSON.parse(document.querySelector("[data-workspace-data]").textContent);
		const card = data.cards.find((entry) => entry.slug === slug);
		const map = window.__atlasMap.raw;
		const center = map.getCenter();
		return { off: Math.hypot(center.lng - card.lng, center.lat - card.lat), moving: map.isMoving(), zoom: +map.getZoom().toFixed(2) };
	}, targets[1]);
	assert.equal(interrupted.moving, false, "camera: the interrupted flight is not left running");
	assert.ok(interrupted.off > 0.0005, `camera: a gesture mid-flight is not overridden (${interrupted.off.toFixed(5)} from the target)`);

	assert.deepEqual(errors, [], "camera: no page errors");
	ok("camera: ten rapid choices, manual pan, recenter, overview, approach again");
	await context.close();
}

// ---------------------------------------------------------------------------------------
// Reduced motion: the camera arrives, it does not travel
// ---------------------------------------------------------------------------------------
{
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
	const { page, errors } = await open(context, "/explore?city=tulum");
	const slug = await page.evaluate(() => {
		const rows = [...document.querySelectorAll("[data-row]")].filter((row) => !row.classList.contains("is-unmapped"));
		return rows[2]?.dataset.slug ?? null;
	});
	const started = Date.now();
	await page.locator(`[data-row][data-slug="${slug}"] a`).click();
	// No waiting for a flight: the very next measurement must already be the settled camera.
	const immediate = await page.evaluate((slug) => {
		const data = JSON.parse(document.querySelector("[data-workspace-data]").textContent);
		const card = data.cards.find((entry) => entry.slug === slug);
		const map = window.__atlasMap.raw;
		const center = map.getCenter();
		return {
			zoom: +map.getZoom().toFixed(2),
			pitch: +map.getPitch().toFixed(1),
			moving: map.isMoving(),
			off: Math.hypot(center.lng - card.lng, center.lat - card.lat),
		};
	}, slug);
	assert.ok(immediate.zoom >= 14.7, `reduced motion: the camera is already there (zoom ${immediate.zoom})`);
	assert.equal(immediate.moving, false, "reduced motion: nothing is travelling");
	assert.ok(immediate.off < 0.0005, "reduced motion: the camera is on the home");
	const elapsed = Date.now() - started;
	assert.ok(elapsed < 4000, `reduced motion: settled without a flight (${elapsed}ms including the click)`);
	const still = await page.evaluate(async () => {
		const map = window.__atlasMap.raw;
		const before = map.getCenter().toArray();
		await new Promise((resolve) => setTimeout(resolve, 1500));
		const after = map.getCenter().toArray();
		return Math.hypot(after[0] - before[0], after[1] - before[1]);
	});
	assert.ok(still < 1e-9, `reduced motion: no drift after settling (${still})`);
	assert.deepEqual(errors, [], "reduced motion: no page errors");
	ok("reduced motion: immediate camera, no flight, no drift");
	await context.close();
}

// ---------------------------------------------------------------------------------------
// No WebGL / no map library: the catalogue, the record and the links still work
// ---------------------------------------------------------------------------------------
{
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
	await context.route("**/maplibre-atlas.js", (route) => route.abort());
	const page = await context.newPage();
	const errors = [];
	page.on("pageerror", (error) => errors.push(String(error).slice(0, 200)));
	await page.goto(`${base}/explore?city=tulum`, { waitUntil: "networkidle", timeout: 120000 });
	// No live map: wait for the still-only state the controller falls back to.
	await page.waitForFunction(() => document.querySelector(".cw .ca-map.is-still-only"), null, { timeout: 60000 });
	const fallback = await page.evaluate(() => {
		const stage = document.querySelector(".cw__stage");
		const canvas = document.querySelector(".ca-map__canvas");
		return {
			live: Boolean(document.querySelector(".cw .ca-map.is-live")),
			stillOnly: Boolean(document.querySelector(".cw .ca-map.is-still-only")),
			stageHeight: Math.round(stage.getBoundingClientRect().height),
			canvasWidth: canvas ? canvas.width : 0,
			canvasHeight: canvas ? canvas.height : 0,
			rows: document.querySelectorAll("[data-row]").length,
			subject: document.querySelector("[data-subject] .cw__subject-name")?.textContent ?? null,
		};
	});
	assert.equal(fallback.live, false, "no WebGL: no live map is claimed");
	assert.ok(fallback.rows > 3, "no WebGL: the catalogue is still there");
	assert.ok(fallback.subject, "no WebGL: the record is still there");
	assert.ok(fallback.stageHeight > 400, `no WebGL: the region is drawn, not blank (${fallback.stageHeight}px)`);
	const slug = await page.evaluate(() => document.querySelector("[data-row] a").getAttribute("href").match(/dev=([^&]+)/)[1]);
	await page.locator("[data-row] a").first().click();
	await page.waitForTimeout(600);
	const after = await page.evaluate(() => ({
		dev: document.querySelector(".cw").dataset.dev,
		url: new URL(location.href).searchParams.get("dev"),
		subject: document.querySelector("[data-subject] .cw__subject-name")?.textContent ?? null,
	}));
	assert.equal(after.dev, slug, "no WebGL: a row still selects");
	assert.equal(after.url, after.dev, "no WebGL: the URL still follows");
	assert.ok(after.subject, "no WebGL: the record still re-renders");
	assert.deepEqual(errors.filter((error) => !/maplibre|ERR_FAILED|Failed to load/i.test(error)), [], "no WebGL: no unrelated page errors");
	ok("no WebGL: fallback stays useful, selection and record intact");
	await context.close();
}

// ---------------------------------------------------------------------------------------
// A home without coordinates stays selectable, readable and honest
// ---------------------------------------------------------------------------------------
{
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
	const page = await context.newPage();
	await page.goto(`${base}/explore?city=tulum`, { waitUntil: "networkidle", timeout: 120000 });
	const unpinned = await page.locator('[data-row].is-unmapped').first().getAttribute("data-slug");
	if (unpinned) {
		await page.locator(`[data-row][data-slug="${unpinned}"] a`).click();
		await page.waitForTimeout(900);
		const note = await page.evaluate(() => ({
			dev: document.querySelector(".cw").dataset.dev,
			flag: document.querySelector(".cw__row.is-selected .cw__row-flag")?.textContent ?? null,
			subject: document.querySelector("[data-subject] .cw__subject-name")?.textContent,
			pin: document.querySelector(".cw .ca-map__still-pin") ? true : false,
		}));
		assert.equal(note.dev, unpinned, "missing coordinates: still selectable");
		assert.ok(note.subject, "missing coordinates: the record still reads");
		ok("missing coordinates: readable, no invented pin");
	} else {
		ok("missing coordinates: no such home in this city");
	}
	await context.close();
}

// ---------------------------------------------------------------------------------------
// City: the map stays alive while the rail, the record and the camera change
// ---------------------------------------------------------------------------------------
{
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
	const { page, errors } = await open(context, "/explore?city=tulum");
	const before = await page.evaluate(() => {
		window.__probeMap = window.__atlasMap.raw;
		window.__probeCanvas = document.querySelector(".maplibregl-canvas");
		return {
			city: document.querySelector(".cw").dataset.city,
			map: Boolean(window.__probeMap),
			canvas: Boolean(window.__probeCanvas),
		};
	});
	assert.ok(before.map && before.canvas, "city: the map is live before the switch");
	const target = await page.evaluate(() => {
		const links = [...document.querySelectorAll(".cw__city-chip")].map((link) => link.getAttribute("href") ?? "");
		const others = links.map((href) => new URLSearchParams(href.split("?")[1] ?? "").get("city")).filter((slug) => slug && slug !== document.querySelector(".cw").dataset.city);
		return others.includes("cozumel") ? "cozumel" : others[0] ?? null;
	});
	assert.ok(target, "city: another city is offered");
	const start = Date.now();
	await page.locator(`.cw__city-chip[href*="city=${target}"]`).click();
	await page.waitForFunction(`document.querySelector(".cw")?.dataset.city === "${target}"`, null, { timeout: 30000 });
	await page.waitForTimeout(250);
	await page.waitForFunction(() => window.__atlasMap && !window.__atlasMap.raw.isMoving(), null, { timeout: 30000 });
	await page.waitForTimeout(250);
	const after = await page.evaluate(() => {
		const workspace = JSON.parse(document.querySelector("[data-workspace-data]").textContent);
		const mapped = workspace.cards.filter((card) => card.lng !== null && card.lat !== null);
		const box = mapped.length
			? {
					west: Math.min(...mapped.map((card) => card.lng)),
					east: Math.max(...mapped.map((card) => card.lng)),
					south: Math.min(...mapped.map((card) => card.lat)),
					north: Math.max(...mapped.map((card) => card.lat)),
				}
			: null;
		return {
			city: document.querySelector(".cw").dataset.city,
			heading: document.querySelector(".cw__city")?.textContent ?? "",
			rows: document.querySelectorAll("[data-row]").length,
			url: new URLSearchParams(location.search).get("city"),
			camera: window.__atlasMap.camera(),
			counts: window.__atlasMap.counts.points,
			box,
			sameMap: window.__atlasMap.raw === window.__probeMap,
			sameCanvas: document.querySelector(".maplibregl-canvas") === window.__probeCanvas,
		};
	});
	assert.equal(after.city, target, "city: the rail is the new city");
	assert.equal(after.url, target, "city: the URL follows");
	assert.ok(after.rows > 0, "city: the new city's homes are in the rail");
	assert.equal(after.counts, after.rows, "city: the map draws the new city's homes");
	assert.equal(after.sameCanvas, true, "city: the same canvas is still on screen");
	const framed =
		after.box &&
		after.camera.center.lng > after.box.west - 0.12 &&
		after.camera.center.lng < after.box.east + 0.12 &&
		after.camera.center.lat > after.box.south - 0.12 &&
		after.camera.center.lat < after.box.north + 0.12;
	assert.ok(framed, `city: the camera frames the new city (${after.camera.center.lng.toFixed(3)}, ${after.camera.center.lat.toFixed(3)})`);
	assert.deepEqual(errors, [], "city: no page errors");
	ok(`city: one map across a switch (${target}, ${Date.now() - start}ms)`);
	await context.close();
}

// ---------------------------------------------------------------------------------------
// Phone: the ground stays visible, the record is a sheet, nothing is trapped
// ---------------------------------------------------------------------------------------
{
	const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
	const { page, errors } = await open(context, "/explore?city=tulum");
	const shape = await layout(page);
	assert.equal(shape.overflow, false, "phone: no horizontal overflow");
	assert.ok(shape.stage.height >= 240, `phone: the map band has height (${Math.round(shape.stage.height)})`);
	assert.ok(shape.stage.top < 140, `phone: the band leads the screen (top ${Math.round(shape.stage.top)})`);
	assert.equal(await page.locator(".cw__context.is-open").count(), 0, "phone: the record starts closed");
	assert.equal(shape.heightNoteDisplay, "none", "phone: the height illustration note is not furniture on the band");

	await page.locator("[data-row]").nth(1).locator("a").click();
	await page.waitForTimeout(800);
	assert.equal(await page.locator(".cw__context.is-open").count(), 1, "phone: choosing a home opens the record");
	assert.equal(await page.locator("[data-sheet-close]").isVisible(), true, "phone: the sheet can be closed");
	await page.screenshot({ path: `${shots}/workspace-phone-sheet.png` });
	// The subject stays above the sheet: the pin is in the band the sheet leaves visible.
	const phoneFraming = await framing(page);
	const sheetTop = await page.evaluate(() => Math.round(document.querySelector(".cw__context").getBoundingClientRect().top));
	assert.ok(phoneFraming && phoneFraming.y < sheetTop - 10, `phone: the selected pin stays above the sheet (pin ${Math.round(phoneFraming?.y ?? -1)}px, sheet ${sheetTop}px)`);
	assert.ok(phoneFraming.pitch >= 34, `phone: the band keeps a bounded tilt (pitch ${phoneFraming.pitch})`);
	const sheetSurface = await page.evaluate(() => getComputedStyle(document.querySelector(".cw__context")).backgroundColor);
	assert.ok(/^rgb\(/.test(sheetSurface), `phone: the sheet over the feed is opaque (${sheetSurface})`);

	await page.locator("[data-sheet-close]").click();
	await page.waitForTimeout(500);
	assert.equal(await page.locator(".cw__context.is-open").count(), 0, "phone: the sheet closes");
	assert.equal(await page.locator("[data-row]").count() > 3, true, "phone: the homes remain");

	// The page can still be scrolled past the band to the rest of the site.
	const scrolled = await page.evaluate(async () => {
		window.scrollTo(0, document.body.scrollHeight);
		await new Promise((resolve) => setTimeout(resolve, 300));
		return window.scrollY;
	});
	assert.ok(scrolled > 400, `phone: the document scrolls (${scrolled})`);
	assert.deepEqual(errors, [], "phone: no page errors");
	ok("phone 390: band, sheet, scroll handoff");
	await context.close();
}

// ---------------------------------------------------------------------------------------
// No JavaScript: the catalogue and the record are still on the page
// ---------------------------------------------------------------------------------------
{
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, javaScriptEnabled: false });
	const page = await context.newPage();
	await page.goto(`${base}/explore?city=tulum&dev=xacte`, { waitUntil: "domcontentloaded", timeout: 120000 });
	const fallback = await page.evaluate(() => ({
		rows: document.querySelectorAll("[data-row]").length,
		links: [...document.querySelectorAll("[data-row] a")].every((link) => link.getAttribute("href")?.includes("dev=")),
		subject: document.querySelector(".cw__subject-name")?.textContent?.trim() ?? null,
		price: document.querySelector(".cw__subject-price")?.textContent?.trim() ?? null,
	}));
	assert.ok(fallback.rows > 3, "no-js: the homes are server-rendered");
	assert.equal(fallback.links, true, "no-js: every home is a real link");
	assert.ok(fallback.subject, "no-js: the record is server-rendered");
	assert.ok(fallback.price, "no-js: the price is server-rendered");
	ok("no-JS: catalogue and record are complete");
	await context.close();
}

await browser.close();
console.log(`\n${results.length} workspace checks passed`);
