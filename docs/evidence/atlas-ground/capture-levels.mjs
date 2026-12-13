#!/usr/bin/env node
/**
 * R6b: the ground's two raster levels and their handover.
 *
 *   xvfb-run -a node docs/evidence/atlas-ground/capture-levels.mjs <baseUrl> <outDir> [tag]
 *
 * One browser, one page, the coast camera at z9 / 12.0 / 12.6 / 13.2, colour pass
 * (`?miniature=off`) — the z9 registry entry, the two frames around the crossfade, and the
 * judged pose. Per pose it reports the ground's `landcover.pmtiles` range requests and bytes, so
 * the cost of drawing the z13 level at 13.2 is a number and not a guess. Writes
 * `levels-<tag>-z<zoom>.jpg` (the `.ca-map` element, 1440x833) and `levels-<tag>.json`.
 */
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");

const base = (process.argv[2] ?? "http://127.0.0.1:4348").replace(/\/$/, "");
const out = process.argv[3] ?? "/home/admin/hp-atlas-living-light/docs/evidence/atlas-ground";
const tag = process.argv[4] ?? "after";
const HIDE = ".cw__rail,.cw__context,.cw__poi-card,.cw__places-card,.cw__bloom,.ca-map__hud,.ca-inst,.cw__trail,.cw__stage-note,.cw__stage-height,.cw__stage-tool,.cw__stage-bar,.cw__note,.maplibregl-ctrl-scale,.maplibregl-ctrl-attrib,.cw__sheet,.cw__card,.cw__detail,.cw__home,.cw__panel";
const CENTER = [-87.443, 20.185];
const ZOOMS = [9, 12.0, 12.6, 13.2];
const DATE = "2026-12-12";

mkdirSync(out, { recursive: true });
const started = Date.now();
const log = (...a) => console.error(`[levels ${Math.round((Date.now() - started) / 1000)}s]`, ...a);
const report = { base, tag, when: new Date().toISOString(), query: "miniature=off", poses: [], errors: [] };

const browser = await chromium.launch({
	headless: false,
	args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--disable-gpu-watchdog", "--renderer-process-limit=1"],
});
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const page = await context.newPage();
page.setDefaultTimeout(400000);
page.on("pageerror", (e) => report.errors.push(`pageerror: ${String(e).slice(0, 200)}`));
page.on("console", (m) => { if (m.type() === "error") report.errors.push(`console: ${m.text().slice(0, 200)}`); });

// Ground tile traffic: one range request per PMTiles read; the dev server sends content-length.
let traffic = { requests: 0, bytes: 0 };
page.on("response", (r) => {
	if (!/landcover\.pmtiles/.test(r.url())) return;
	traffic.requests += 1;
	const len = Number(r.headers()["content-length"] ?? 0);
	if (Number.isFinite(len)) traffic.bytes += len;
});

async function settle(ms = 6000) {
	await page.waitForFunction(() => window.__atlasMap.raw.loaded() && !window.__atlasMap.raw.isMoving(), null, { timeout: 120000 }).catch(() => {});
	await page.waitForTimeout(ms);
}

log("goto");
await page.goto(`${base}/explore?city=tulum&hood=aldea%20zama&t=12:30&date=${DATE}&miniature=off`, { waitUntil: "domcontentloaded", timeout: 400000 });
log("waiting usefulAt");
await page.waitForFunction(() => Boolean(window.__atlasMap?.usefulAt), null, { timeout: 480000 });
await page.waitForFunction(() => !window.__atlasMap.raw.isMoving() && !window.__atlasMap.travelling(), null, { timeout: 180000 }).catch(() => {});
await page.waitForTimeout(2200);
await page.evaluate((css) => {
	const s = document.createElement("style");
	s.textContent = `${css}{visibility:hidden!important}`;
	document.head.append(s);
	window.__atlasMap.raw.setMaxZoom(18);
}, HIDE);

for (const zoom of ZOOMS) {
	// Each pose is measured cold for its own level: the browser cache is emptied per pose so the
	// byte count is what the frame actually asks for, not what a previous pose already holds.
	const cdp = await context.newCDPSession(page);
	await cdp.send("Network.clearBrowserCache").catch(() => {});
	await cdp.detach().catch(() => {});
	traffic = { requests: 0, bytes: 0 };
	await page.evaluate((pp) => window.__atlasMap.raw.jumpTo(pp), { center: CENTER, zoom, pitch: 60, bearing: 100 });
	await settle(zoom === 9 ? 7000 : 9000);
	const cam = await page.evaluate(() => {
		const c = window.__atlasMap.camera();
		return { center: [+c.center.lng.toFixed(5), +c.center.lat.toFixed(5)], zoom: +c.zoom.toFixed(3), pitch: +c.pitch.toFixed(2), bearing: +c.bearing.toFixed(2) };
	});
	const layers = await page.evaluate(() => {
		const m = window.__atlasMap.raw;
		const op = (id) => { try { return m.getPaintProperty(id, "raster-opacity"); } catch { return null; } };
		return { coarse: { maxzoom: m.getLayer("landcover-coarse")?.maxzoom, opacity: op("landcover-coarse") }, detail: { minzoom: m.getLayer("landcover")?.minzoom, opacity: op("landcover") } };
	});
	const file = path.join(out, `levels-${tag}-z${String(zoom).replace(".", "-")}.jpg`);
	await page.locator(".ca-map").first().screenshot({ path: file, type: "jpeg", quality: 94, timeout: 180000 });
	report.poses.push({ zoom, camera: cam, ground: traffic, layers, file });
	writeFileSync(path.join(out, `levels-${tag}.json`), `${JSON.stringify(report, null, 1)}\n`);
	log(`z${zoom}`, JSON.stringify({ ground: traffic, layers }));
}
await browser.close();
log("done", JSON.stringify(report.errors.slice(0, 4)));
