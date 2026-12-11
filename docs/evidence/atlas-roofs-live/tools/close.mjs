#!/usr/bin/env node
/**
 * The wall close-up. Two frames, both at deviceScaleFactor 2:
 *
 *   z17    the app's own max zoom (map-client's `maxZoom: 17`): what the owner can actually reach
 *   z19    a diagnostic frame with `setMaxZoom` raised in the page for the shot only, so the
 *          window/door geometry this archive draws is visible at more than four pixels
 *
 *   xvfb-run -a node close.mjs [base] [outDir]
 *
 * The camera is chosen from a rendered `roof-openings` feature at z16.5, never hand-picked.
 */
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const base = (process.argv[2] ?? "http://127.0.0.1:4341").replace(/\/$/, "");
const out = process.argv[3] ?? "/home/admin/atlas-live-check/roofs-app";
mkdirSync(`${out}/stills`, { recursive: true });
const HIDE = ".cw__rail,.cw__context,.cw__poi-card,.cw__places-card,.cw__bloom,.ca-map__hud,.ca-inst{visibility:hidden!important}";
const report = { base, when: new Date().toISOString(), frames: [] };

const launch = () => chromium.launch({ headless: false, args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--disable-dev-shm-usage"] });
const waitLive = (page) => page.waitForFunction(() => {
	const a = window.__atlasMap;
	return Boolean(a) && a.descending !== true && !a.travelling?.() && !a.raw.isMoving();
}, null, { timeout: 180000 });
const waitTiles = (page) => page.evaluate(() => new Promise((resolve) => {
	const map = window.__atlasMap.raw;
	let done = false;
	const finish = () => { if (!done) { done = true; resolve(); } };
	if (!map.isMoving() && map.areTilesLoaded()) return finish();
	map.once("idle", finish);
	setTimeout(finish, 30000);
}));
const rendered = (page) => page.evaluate(() => {
	const map = window.__atlasMap.raw;
	const count = (id) => { try { return map.getLayer(id) ? map.queryRenderedFeatures({ layers: [id] }).length : null; } catch (e) { return `err ${e}`; } };
	return { zoom: +map.getZoom().toFixed(2), pitch: +map.getPitch().toFixed(1),
		rim: count("roof-rim"), step: count("roof-step"), ridge: count("roof-ridge"),
		gear: count("roof-gear"), openings: count("roof-openings") };
});

const browser = await launch();
const ctx = await browser.newContext({ viewport: { width: 900, height: 560 }, deviceScaleFactor: 2 });
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
await page.goto(`${base}/explore?city=tulum`, { waitUntil: "domcontentloaded", timeout: 240000 });
await waitLive(page);
await page.addStyleTag({ content: HIDE });
await page.waitForTimeout(400);

// Pick the camera from what the style draws, then turn the corner three times so the windows
// on three different walls are in front of the lens.
const targets = [];
for (const bearing of [35, 125, 215]) {
	await page.evaluate((bearing) => window.__atlasMap.raw.jumpTo({ center: [-87.4636, 20.2116], zoom: 16.5, pitch: 55, bearing }), bearing);
	await waitTiles(page);
	await page.waitForTimeout(600);
	const t = await page.evaluate(() => {
		const map = window.__atlasMap.raw;
		const features = map.queryRenderedFeatures({ layers: ["roof-openings"] });
		let best = null;
		for (const f of features) {
			const rings = f.geometry.type === "Polygon" ? [f.geometry.coordinates] : f.geometry.coordinates;
			for (const ring of rings) {
				const pts = ring[0];
				const p = pts[0];
				const screen = map.project(p);
				const centre = Math.abs(screen.x - map.getCanvas().clientWidth / 2) + Math.abs(screen.y - map.getCanvas().clientHeight / 2);
				if (!best || centre < best.centre) best = { centre, lngLat: [p[0], p[1]], kind: f.properties.kind };
			}
		}
		return best;
	});
	if (t) targets.push(t);
	console.log("target", JSON.stringify(t));
}
report.targets = targets;

const frames = [
	["close-z16.3-tulum", 16.3, 58, 0],
	["close-z17", 17, 58, 0],
	["close-z19-diagnostic", 19, 45, 0],
];
for (const [name, zoom, pitch, _b] of frames) {
	if (!targets.length) break;
	const target = targets[0];
	await page.evaluate(({ c, zoom }) => {
		window.__atlasMap.raw.setMaxZoom(zoom > 17 ? 20 : 17);
		window.__atlasMap.raw.jumpTo({ center: c, zoom, pitch: 58, bearing: 35 });
	}, { c: target.lngLat, zoom });
	await waitTiles(page);
	await page.waitForTimeout(1500);
	const shown = await rendered(page);
	await page.screenshot({ path: `${out}/stills/${name}-on.png` });
	await page.evaluate(() => window.__atlasMap.roofDetail.setVisible(false));
	await page.waitForTimeout(600);
	await page.screenshot({ path: `${out}/stills/${name}-off.png` });
	await page.evaluate(() => window.__atlasMap.roofDetail.setVisible(true));
	report.frames.push({ name, zoom, requested: zoom, shown, target });
	console.log(name, JSON.stringify(shown));
}
report.errors = [...new Set(errors)].slice(0, 20);
writeFileSync(`${out}/close.json`, `${JSON.stringify(report, null, 2)}\n`);
await browser.close();
