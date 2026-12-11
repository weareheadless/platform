#!/usr/bin/env node
/**
 * The roof mesh, measured in the real app on the real dev server, not in the spike viewer.
 *
 *   xvfb-run -a node measure.mjs [base] [outDir]
 *
 * Sections:
 *   A  one cold opening shot (/explore -> Tulum), with the mesh and with its bytes aborted;
 *      CDP byte accounting per asset + the film's own performance marks.
 *   B  fixed poses at z13 / 14 / 15 / 16.3 (Tulum) and z16.3 (Playa), mesh on vs off:
 *      draw calls and triangles per painted frame, plus the renderer's own stats().
 *   C  the z17.5 still for a gable comparison with the spike's round three.
 *   D  phone 390: z13 and z16.3, partial-height clip (the full-viewport headless phone shot
 *      drops the WebGL canvas).
 *   E  idle: __atlasRenders over 4 s at rest with the mesh on.
 */
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");

const base = (process.argv[2] ?? "http://127.0.0.1:4341").replace(/\/$/, "");
const out = process.argv[3] ?? "/home/admin/atlas-live-check/roofmesh-app";
mkdirSync(`${out}/stills`, { recursive: true });
const TULUM = [-87.4636, 20.2116];
const PLAYA = [-87.0733, 20.6296];
const HIDE = ".cw__rail,.cw__context,.cw__poi-card,.cw__places-card,.cw__bloom,.ca-map__hud,.ca-inst{visibility:hidden!important}";

const report = { base, when: new Date().toISOString(), cold: {}, poses: [], phone: [], idle: {} };
const log = (...a) => console.log(...a);

const launch = () =>
	chromium.launch({
		headless: false,
		args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--disable-dev-shm-usage"],
	});

/** Count real GL work per painted frame. */
const glInstrument = () => {
	window.__gl = { calls: 0, tris: 0 };
	const bump = (mode, count) => {
		window.__gl.calls++;
		if (mode === 4 || mode === 5 || mode === 6) window.__gl.tris += count / 3;
	};
	for (const proto of [window.WebGLRenderingContext, window.WebGL2RenderingContext]) {
		if (!proto) continue;
		for (const name of ["drawElements", "drawArrays", "drawElementsInstanced", "drawArraysInstanced"]) {
			const original = proto.prototype[name];
			if (!original) continue;
			proto.prototype[name] = function (...rest) {
				if (name.startsWith("drawArrays")) bump(rest[0], rest[2] ?? 0);
				else bump(rest[0], rest[1] ?? 0);
				return original.apply(this, rest);
			};
		}
	}
};

const waitLive = (page) =>
	page.waitForFunction(
		() => {
			const a = window.__atlasMap;
			return Boolean(a) && a.descending !== true && !a.travelling?.() && !a.raw.isMoving();
		},
		null,
		{ timeout: 180000 },
	);

const waitTiles = (page) =>
	page.evaluate(
		() =>
			new Promise((resolve) => {
				const map = window.__atlasMap.raw;
				let done = false;
				const finish = () => { if (!done) { done = true; resolve(); } };
				if (!map.isMoving() && map.areTilesLoaded()) return finish();
				map.once("idle", finish);
				setTimeout(finish, 30000);
			}),
	);

/** Wait until the layer stops fetching, then two painted frames. */
const waitMesh = async (page, ms = 2500) => {
	const deadline = Date.now() + ms;
	let last = -1, stable = 0;
	while (Date.now() < deadline) {
		const s = await page.evaluate(() => window.__atlasMap?.roofmesh?.stats?.() ?? null);
		const bytes = s ? s.bytes + s.fetched + s.failures : -2;
		stable = bytes === last ? stable + 1 : 0;
		last = bytes;
		if (stable >= 3) break;
		await page.waitForTimeout(250);
	}
	await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
};

const frame = (page) =>
	page.evaluate(
		() =>
			new Promise((resolve) => {
				const map = window.__atlasMap.raw;
				window.__gl.calls = 0;
				window.__gl.tris = 0;
				let done = false;
				const finish = () => { if (done) return; done = true; resolve({ ...window.__gl }); };
				map.once("render", finish);
				map.triggerRepaint();
				setTimeout(finish, 8000);
			}),
	);

const medianFrame = async (page, runs = 5) => {
	const rows = [];
	for (let i = 0; i < runs; i++) rows.push(await frame(page));
	const med = (k) => {
		const v = rows.map((r) => r[k]).sort((a, b) => a - b);
		return v[Math.floor(v.length / 2)];
	};
	return { calls: med("calls"), tris: med("tris"), samples: rows.map((r) => [r.calls, Math.round(r.tris)]) };
};

const pose = async (page, center, zoom, pitch, name, { screenshot = true, clip = null } = {}) => {
	await page.evaluate(({ center, zoom, pitch }) => window.__atlasMap.raw.jumpTo({ center, zoom, pitch, bearing: 0 }), { center, zoom, pitch });
	await waitTiles(page);
	await waitMesh(page);
	await page.waitForTimeout(300);
	const stats = await page.evaluate(() => window.__atlasMap.roofmesh?.stats?.() ?? null);
	const visible = await page.evaluate(() => {
		const l = window.__atlasMap.raw.getLayer("roofmesh");
		return Boolean(l);
	});
	const on = await medianFrame(page);
	if (screenshot) await page.screenshot({ path: `${out}/stills/${name}-on.png`, clip: clip ?? undefined });
	await page.evaluate(() => window.__atlasMap.roofmesh?.setVisible(false));
	await page.waitForTimeout(200);
	const off = await medianFrame(page);
	if (screenshot) await page.screenshot({ path: `${out}/stills/${name}-off.png`, clip: clip ?? undefined });
	await page.evaluate(() => window.__atlasMap.roofmesh?.setVisible(true));
	await page.waitForTimeout(200);
	const restored = await medianFrame(page, 3);
	return {
		name, zoom, pitch, layerPresent: visible, stats,
		on: { calls: on.calls, tris: Math.round(on.tris), samples: on.samples },
		off: { calls: off.calls, tris: Math.round(off.tris), samples: off.samples },
		added: { calls: on.calls - off.calls, tris: Math.round(on.tris - off.tris) },
		restored: { calls: restored.calls, tris: Math.round(restored.tris) },
	};
};

const browser = await launch();

// ---------------------------------------------------------------------------- A: cold shot
const coldShot = async (label, blockMesh) => {
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
	await context.addInitScript(glInstrument);
	if (blockMesh) await context.route("**/roofmesh.bin", (route) => route.abort("failed"));
	const page = await context.newPage();
	const cdp = await context.newCDPSession(page);
	await cdp.send("Network.enable");
	const urls = new Map();
	const bytes = new Map();
	const requests = new Map();
	cdp.on("Network.requestWillBeSent", (e) => urls.set(e.requestId, e.request.url));
	cdp.on("Network.loadingFinished", (e) => {
		const url = urls.get(e.requestId) ?? "";
		bytes.set(url, (bytes.get(url) ?? 0) + e.encodedDataLength);
		requests.set(url, (requests.get(url) ?? 0) + 1);
	});
	const errors = [];
	page.on("pageerror", (e) => errors.push(String(e)));
	await page.goto(`${base}/explore`, { waitUntil: "domcontentloaded", timeout: 240000 });
	await page.waitForSelector("[data-entry-city]", { timeout: 120000 });
	await page.locator("[data-entry-city][data-city-name='Tulum']").first().click();
	await page
		.waitForFunction(() => performance.getEntriesByType("mark").some((e) => e.name === "atlas:city-settled"), null, { timeout: 240000 })
		.catch(() => {});
	await waitLive(page);
	await waitTiles(page);
	await waitMesh(page, 4000);
	const marks = await page.evaluate(() => {
		const first = {};
		for (const e of performance.getEntriesByType("mark")) if (first[e.name] === undefined) first[e.name] = Math.round(e.startTime);
		return first;
	});
	const stats = await page.evaluate(() => window.__atlasMap.roofmesh?.stats?.() ?? null);
	const classOf = (url) => {
		if (url.includes("roofmesh.bin")) return "roofmesh.bin";
		if (url.includes("heights.pmtiles")) return "heights.pmtiles";
		if (url.includes("basemap.pmtiles")) return "basemap.pmtiles";
		if (url.includes("roads.pmtiles")) return "roads.pmtiles";
		if (url.includes("landcover.pmtiles")) return "landcover.pmtiles";
		if (url.includes("baked-light")) return "baked-light.pmtiles";
		if (url.includes(".js") || url.includes(".mjs")) return "js";
		if (url.includes(".css")) return "css";
		if (url.includes("/_image")) return "images";
		if (url.includes("glyph") || url.includes(".pbf")) return "glyphs";
		if (url.includes("sprite")) return "sprites";
		if (url.endsWith("/explore") || url.endsWith("/explore/")) return "html";
		return "other";
	};
	const byClass = {};
	for (const [url, size] of bytes) {
		const c = classOf(url);
		byClass[c] = byClass[c] ?? { bytes: 0, requests: 0 };
		byClass[c].bytes += size;
		byClass[c].requests += requests.get(url) ?? 0;
	}
	const total = [...bytes.values()].reduce((a, b) => a + b, 0);
	const mark = (name) => marks[name] ?? null;
	const timing = {
		intentToHandover: mark("atlas:city-intent") !== null && mark("atlas:handover") !== null ? mark("atlas:handover") - mark("atlas:city-intent") : null,
		intentToSettled: mark("atlas:city-intent") !== null && mark("atlas:city-settled") !== null ? mark("atlas:city-settled") - mark("atlas:city-intent") : null,
		descent: mark("atlas:descent-start") !== null && mark("atlas:city-settled") !== null ? mark("atlas:city-settled") - mark("atlas:descent-start") : null,
		marks,
	};
	await context.close();
	return { label, meshBlocked: blockMesh, totalBytes: total, byClass, stats, timing, errors };
};

report.cold.withMesh = await coldShot("with mesh", false);
log("cold with mesh:", JSON.stringify({ total: report.cold.withMesh.totalBytes, roof: report.cold.withMesh.byClass["roofmesh.bin"], stats: report.cold.withMesh.stats, timing: { h: report.cold.withMesh.timing.intentToHandover, s: report.cold.withMesh.timing.intentToSettled } }));
report.cold.withoutMesh = await coldShot("without mesh", true);
log("cold without mesh:", JSON.stringify({ total: report.cold.withoutMesh.totalBytes, timing: { h: report.cold.withoutMesh.timing.intentToHandover, s: report.cold.withoutMesh.timing.intentToSettled } }));

// ---------------------------------------------------------------------------- B: desktop poses
const desktop = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
await desktop.addInitScript(glInstrument);
const page = await desktop.newPage();
const consoleErrors = [];
page.on("pageerror", (e) => consoleErrors.push(String(e)));
await page.goto(`${base}/explore?city=tulum`, { waitUntil: "domcontentloaded", timeout: 240000 });
await waitLive(page);
await page.addStyleTag({ content: HIDE });
await page.waitForTimeout(400);
log("layer:", await page.evaluate(() => ({ added: Boolean(window.__atlasMap.roofmesh), ids: window.__atlasMap.raw.getStyle().layers.map((l) => l.id).slice(0, 6) })));

const poses = [
	["z13-tulum", TULUM, 13, 50],
	["z14-tulum", TULUM, 14, 50],
	["z15-tulum", TULUM, 15, 52],
	["z16.3-tulum", TULUM, 16.3, 60],
	["z17.5-tulum", TULUM, 17.5, 55],
	["z16.3-playa", PLAYA, 16.3, 60],
];
for (const [name, center, zoom, pitch] of poses) {
	const row = await pose(page, center, zoom, pitch, name);
	report.poses.push(row);
	log(`${name}: on ${row.on.calls}/${row.on.tris} off ${row.off.calls}/${row.off.tris} added ${row.added.calls}/${row.added.tris} stats ${JSON.stringify(row.stats)}`);
}

// ---------------------------------------------------------------------------- E: idle
await pose(page, TULUM, 15.8, 52, "idle-z15.8", { screenshot: false });
await page.waitForTimeout(1200);
const idleBefore = await page.evaluate(() => ({
	renders: window.__atlasRenders ?? 0,
	stats: window.__atlasMap.roofmesh?.stats?.() ?? null,
}));
await page.waitForTimeout(4000);
const idleAfter = await page.evaluate(() => ({
	renders: window.__atlasRenders ?? 0,
	stats: window.__atlasMap.roofmesh?.stats?.() ?? null,
}));
report.idle = { seconds: 4, before: idleBefore, after: idleAfter, delta: idleAfter.renders - idleBefore.renders, fetchedDelta: (idleAfter.stats?.fetched ?? 0) - (idleBefore.stats?.fetched ?? 0) };
log("idle:", JSON.stringify(report.idle));
report.desktopErrors = consoleErrors;
await desktop.close();

// ---------------------------------------------------------------------------- D: phone
const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: false });
await phone.addInitScript(glInstrument);
const mobile = await phone.newPage();
await mobile.goto(`${base}/explore?city=tulum`, { waitUntil: "domcontentloaded", timeout: 240000 });
await waitLive(mobile);
await mobile.addStyleTag({ content: HIDE });
await mobile.waitForTimeout(400);
const clip = { x: 0, y: 0, width: 390, height: 700 };
for (const [name, center, zoom, pitch] of [["phone-z13-tulum", TULUM, 13, 50], ["phone-z16.3-tulum", TULUM, 16.3, 60]]) {
	const row = await pose(mobile, center, zoom, pitch, name, { clip });
	report.phone.push(row);
	log(`${name}: on ${row.on.calls}/${row.on.tris} off ${row.off.calls}/${row.off.tris} added ${row.added.calls}/${row.added.tris}`);
}
await phone.close();

writeFileSync(`${out}/measure.json`, `${JSON.stringify(report, null, 1)}\n`);
log(`wrote ${out}/measure.json`);
await browser.close();
