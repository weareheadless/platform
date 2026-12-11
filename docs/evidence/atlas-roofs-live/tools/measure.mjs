#!/usr/bin/env node
/**
 * The roof-detail archive, measured in the real app on the dev server.
 *
 *   xvfb-run -a node measure.mjs [base] [outDir]
 *
 * Sections:
 *   A  three cold opening shots (/explore -> Tulum) with the detail drawn and three with every
 *      `roofs.pmtiles` request aborted: CDP bytes per asset, the film's own performance marks,
 *      and the handover budget;
 *   B  desktop poses, detail on vs `__atlasMap.roofDetail.setVisible(false)` at the same camera:
 *      painted draw calls and triangles per frame (median of 5), plus stills;
 *   C  a wall close-up chosen from a rendered window feature, at deviceScaleFactor 2;
 *   D  phone 390 wide, partial-height clip (a full-height headless phone shot drops the canvas);
 *   E  idle: __atlasRenders over 4 s with the detail drawn;
 *   F  the wire bytes each pose's own tiles cost, and how many opening features are on screen.
 */
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");

const base = (process.argv[2] ?? "http://127.0.0.1:4341").replace(/\/$/, "");
const out = process.argv[3] ?? "/home/admin/atlas-live-check/roofs-app";
mkdirSync(`${out}/stills`, { recursive: true });
const TULUM = [-87.4636, 20.2116];
const PLAYA = [-87.0733, 20.6296];
const HIDE = ".cw__rail,.cw__context,.cw__poi-card,.cw__places-card,.cw__bloom,.ca-map__hud,.ca-inst{visibility:hidden!important}";

const report = { base, when: new Date().toISOString(), cold: {}, poses: [], closeUp: {}, phone: [], idle: {}, wire: [] };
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

/** Two painted frames after the mesh has stopped fetching. */
const settle = async (page, ms = 2500) => {
	const deadline = Date.now() + ms;
	let last = -1, stable = 0;
	while (Date.now() < deadline) {
		const s = await page.evaluate(() => window.__atlasMap?.roofmesh?.stats?.() ?? null);
		const key = s ? s.bytes + s.drawn + s.failures : -2;
		stable = key === last ? stable + 1 : 0;
		last = key;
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

/** What the style actually renders at this camera: the detail must be there, not only in tiles. */
const rendered = (page) =>
	page.evaluate(() => {
		const map = window.__atlasMap.raw;
		const count = (id) => {
			if (!map.getLayer(id)) return null;
			try { return map.queryRenderedFeatures({ layers: [id] }).length; } catch { return null; }
		};
		return {
			rim: count("roof-rim"),
			step: count("roof-step"),
			ridge: count("roof-ridge"),
			gear: count("roof-gear"),
			openings: count("roof-openings"),
			visible: window.__atlasMap.roofDetail.visible(),
			layers: window.__atlasMap.roofDetail.layers,
		};
	});

const pose = async (page, center, zoom, pitch, name, { screenshot = true, clip = null, bearing = 0 } = {}) => {
	await page.evaluate(({ center, zoom, pitch, bearing }) => window.__atlasMap.raw.jumpTo({ center, zoom, pitch, bearing }), { center, zoom, pitch, bearing });
	await waitTiles(page);
	await settle(page);
	await page.waitForTimeout(300);
	const shown = await rendered(page);
	const mesh = await page.evaluate(() => window.__atlasMap.roofmesh?.stats?.() ?? null);
	const on = await medianFrame(page);
	if (screenshot) await page.screenshot({ path: `${out}/stills/${name}-on.png`, clip: clip ?? undefined });
	await page.evaluate(() => window.__atlasMap.roofDetail.setVisible(false));
	await page.waitForTimeout(250);
	const off = await medianFrame(page);
	if (screenshot) await page.screenshot({ path: `${out}/stills/${name}-off.png`, clip: clip ?? undefined });
	await page.evaluate(() => window.__atlasMap.roofDetail.setVisible(true));
	await page.waitForTimeout(250);
	const restored = await medianFrame(page, 3);
	const row = {
		name, zoom, pitch, bearing, rendered: shown, mesh,
		on: { calls: on.calls, tris: Math.round(on.tris), samples: on.samples },
		off: { calls: off.calls, tris: Math.round(off.tris), samples: off.samples },
		added: { calls: on.calls - off.calls, tris: Math.round(on.tris - off.tris) },
		restored: { calls: restored.calls, tris: Math.round(restored.tris) },
	};
	log(`${name}: on ${row.on.calls}/${row.on.tris}  off ${row.off.calls}/${row.off.tris}  added ${row.added.calls}/${row.added.tris}  rendered ${JSON.stringify(shown)}`);
	return row;
};

const browser = await launch();

// ---------------------------------------------------------------------------- A: cold shot
const coldShot = async (label, blockDetail) => {
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
	await context.addInitScript(glInstrument);
	if (blockDetail) await context.route("**/roofs.pmtiles*", (route) => route.abort("failed"));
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
	await settle(page, 4000);
	const marks = await page.evaluate(() => {
		const first = {};
		for (const e of performance.getEntriesByType("mark")) if (first[e.name] === undefined) first[e.name] = Math.round(e.startTime);
		return first;
	});
	const shown = await rendered(page);
	const classOf = (url) => {
		if (url.includes("roofs.pmtiles")) return "roofs.pmtiles";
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
		marks,
	};
	await context.close();
	return { label, detailBlocked: blockDetail, totalBytes: total, byClass, rendered: shown, timing, errors };
};

for (const label of ["with detail", "without detail", "with detail", "without detail", "with detail", "without detail"]) {
	const detailBlocked = label === "without detail";
	const shot = await coldShot(label, detailBlocked);
	(report.cold[detailBlocked ? "without" : "with"] ??= []).push(shot);
	log(`${label}: total ${shot.totalBytes}  roofs ${JSON.stringify(shot.byClass["roofs.pmtiles"] ?? null)}  handover ${shot.timing.intentToHandover}  settled ${shot.timing.intentToSettled}`);
}

// ---------------------------------------------------------------------------- B: desktop poses
const desktop = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
await desktop.addInitScript(glInstrument);
const page = await desktop.newPage();
const consoleErrors = [];
page.on("pageerror", (e) => consoleErrors.push(String(e)));
page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text()); });
await page.goto(`${base}/explore?city=tulum`, { waitUntil: "domcontentloaded", timeout: 240000 });
await waitLive(page);
await page.addStyleTag({ content: HIDE });
await page.waitForTimeout(400);
log("layers:", await page.evaluate(() => window.__atlasMap.layers.filter((id) => id.startsWith("roof")).join(",")));

const desktopPoses = [
	["z15.8-tulum", TULUM, 15.8, 52],
	["z16.3-tulum", TULUM, 16.3, 60],
	["z17.5-tulum", TULUM, 17.5, 55],
	["z16.3-playa", PLAYA, 16.3, 60],
	["z17.5-playa", PLAYA, 17.5, 55],
];
for (const [name, center, zoom, pitch] of desktopPoses) {
	report.poses.push(await pose(page, center, zoom, pitch, name));
	writeFileSync(`${out}/measure.json`, `${JSON.stringify(report, null, 2)}\n`);
}

// ---------------------------------------------------------------------------- C: wall close-up
// Chosen from what the style actually renders: the biggest window feature on screen at z16.5,
// then the camera flies to it. A hand-picked coordinate could show a wall without openings.
await page.evaluate(() => window.__atlasMap.raw.jumpTo({ center: [-87.4636, 20.2116], zoom: 16.5, pitch: 60, bearing: 0 }));
await waitTiles(page);
await settle(page);
const target = await page.evaluate(() => {
	const map = window.__atlasMap.raw;
	const features = map.queryRenderedFeatures({ layers: ["roof-openings"] });
	if (!features.length) return null;
	let best = null;
	for (const f of features) {
		const rings = f.geometry.type === "Polygon" ? [f.geometry.coordinates] : f.geometry.coordinates;
		for (const ring of rings) {
			const pts = ring[0];
			let area = 0;
			for (let i = 0; i < pts.length; i++) {
				const a = pts[i], b = pts[(i + 1) % pts.length];
				area += (a[0] * b[1] - b[0] * a[1]);
			}
			area = Math.abs(area / 2);
			if (!best || area > best.area) {
				const p = pts[0];
				const screen = map.project(p);
				best = { area, lngLat: [p[0], p[1]], kind: f.properties.kind, screen: [Math.round(screen.x), Math.round(screen.y)] };
			}
		}
	}
	return best;
});
report.closeUp.target = target;
log("close-up target:", JSON.stringify(target));
if (target) {
	// A second context at deviceScaleFactor 2: the still is the 2x frame the owner reads.
	const retina = await browser.newContext({ viewport: { width: 900, height: 640 }, deviceScaleFactor: 2 });
	await retina.addInitScript(glInstrument);
	const hi = await retina.newPage();
	hi.on("pageerror", (e) => consoleErrors.push(String(e)));
	await hi.goto(`${base}/explore?city=tulum`, { waitUntil: "domcontentloaded", timeout: 240000 });
	await waitLive(hi);
	await hi.addStyleTag({ content: HIDE });
	await hi.waitForTimeout(400);
	for (const [name, zoom, pitch, bearing] of [
		["close-z18.2", 18.2, 62, 35],
		["close-z17.4", 17.4, 58, 35],
	]) {
		await hi.evaluate(({ c, zoom, pitch, bearing }) => window.__atlasMap.raw.jumpTo({ center: c, zoom, pitch, bearing }),
			{ c: target.lngLat, zoom, pitch, bearing });
		await waitTiles(hi);
		await settle(hi);
		await hi.waitForTimeout(400);
		await hi.screenshot({ path: `${out}/stills/${name}-on.png` });
		await hi.evaluate(() => window.__atlasMap.roofDetail.setVisible(false));
		await hi.waitForTimeout(300);
		await hi.screenshot({ path: `${out}/stills/${name}-off.png` });
		await hi.evaluate(() => window.__atlasMap.roofDetail.setVisible(true));
		const shown = await rendered(hi);
		report.closeUp[name] = { zoom, pitch, bearing, center: target.lngLat, rendered: shown };
		log(`${name}: rendered ${JSON.stringify(shown)}`);
	}
	await retina.close();
}

// ---------------------------------------------------------------------------- E: idle
await pose(page, TULUM, 15.8, 52, "idle-z15.8", { screenshot: false });
await page.waitForTimeout(1200);
const idleBefore = await page.evaluate(() => ({ renders: window.__atlasRenders ?? 0, mesh: window.__atlasMap.roofmesh?.stats?.() ?? null }));
await page.waitForTimeout(4000);
const idleAfter = await page.evaluate(() => ({ renders: window.__atlasRenders ?? 0, mesh: window.__atlasMap.roofmesh?.stats?.() ?? null }));
report.idle = { before: idleBefore, after: idleAfter, delta: idleAfter.renders - idleBefore.renders };
log("idle:", JSON.stringify(report.idle));

// ---------------------------------------------------------------------------- F: per-pose wire
for (const [name, center, zoom, pitch] of desktopPoses) {
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
	await context.addInitScript(glInstrument);
	const p = await context.newPage();
	const cdp = await context.newCDPSession(p);
	await cdp.send("Network.enable");
	const urls = new Map();
	const bytes = new Map();
	const requests = new Map();
	cdp.on("Network.requestWillBeSent", (e) => urls.set(e.requestId, e.request.url));
	cdp.on("Network.loadingFinished", (e) => {
		const url = urls.get(e.requestId) ?? "";
		if (!url.includes("roofs.pmtiles") && !url.includes("heights.pmtiles") && !url.includes("roofmesh.bin")) return;
		bytes.set(url, (bytes.get(url) ?? 0) + e.encodedDataLength);
		requests.set(url, (requests.get(url) ?? 0) + 1);
	});
	await p.goto(`${base}/explore?city=tulum`, { waitUntil: "domcontentloaded", timeout: 240000 });
	await waitLive(p);
	const mark = async () => {
		const beforeBytes = new Map(bytes);
		const beforeReqs = new Map(requests);
		await p.evaluate(({ center, zoom, pitch }) => window.__atlasMap.raw.jumpTo({ center, zoom, pitch, bearing: 0 }), { center, zoom, pitch });
		await waitTiles(p);
		await settle(p);
		const delta = (map, before, frag) =>
			[...map].filter(([u]) => u.includes(frag)).reduce((a, [, v]) => a + v, 0)
			- [...before].filter(([u]) => u.includes(frag)).reduce((a, [, v]) => a + v, 0);
		return {
			roofsBytes: delta(bytes, beforeBytes, "roofs.pmtiles"),
			roofsRequests: delta(requests, beforeReqs, "roofs.pmtiles"),
			heightsBytes: delta(bytes, beforeBytes, "heights.pmtiles"),
		};
	};
	const row = { name, zoom, ...(await mark()) };
	report.wire.push(row);
	log(`wire ${name}: ${JSON.stringify(row)}`);
	await context.close();
}

// ---------------------------------------------------------------------------- D: phone
const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
await phone.addInitScript(glInstrument);
const small = await phone.newPage();
small.on("pageerror", (e) => consoleErrors.push(String(e)));
await small.goto(`${base}/explore?city=tulum`, { waitUntil: "domcontentloaded", timeout: 240000 });
await waitLive(small);
await small.addStyleTag({ content: HIDE });
await small.waitForTimeout(400);
const clip = { x: 0, y: 0, width: 390, height: 700 };
for (const [name, center, zoom, pitch] of [
	["phone-z15.8-tulum", TULUM, 15.8, 52],
	["phone-z16.3-tulum", TULUM, 16.3, 60],
	["phone-z16.3-playa", PLAYA, 16.3, 60],
]) {
	const row = await pose(small, center, zoom, pitch, name, { clip });
	report.phone.push(row);
}

report.consoleErrors = [...new Set(consoleErrors)].slice(0, 40);
writeFileSync(`${out}/measure.json`, `${JSON.stringify(report, null, 2)}\n`);
report.__done = true;
writeFileSync(`${out}/measure.json`, `${JSON.stringify(report, null, 2)}\n`);
log(`wrote ${out}/measure.json`);
await browser.close();
