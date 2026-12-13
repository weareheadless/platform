#!/usr/bin/env node
/**
 * R6: the high-altitude ground — the z9 region entry and two descent frames (z10.5, z11.5).
 *
 *   xvfb-run -a node docs/evidence/atlas-ground/capture-altitudes.mjs <baseUrl> <outDir> [tag]
 *
 * The ground is recoloured in the archive itself, so the change is visible at every zoom, not
 * only at the two judged poses. These three frames are one camera (the coast pose's centre,
 * pitch and bearing) at z9, 10.5 and 11.5, colour pass (`?miniature=off`), so the only thing
 * that differs between them is the raster's own level of detail. They exist to show the region
 * entry and the descent did not turn muddy or patchy now that the vector wash sits on a dark
 * olive ground. Writes `<tag>-z<zoom>-entry.jpg` at 1440x833 (the `.ca-map` element).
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
const PITCH = 60;
const BEARING = 100;
const ZOOMS = [9, 10.5, 11.5];
const DATE = "2026-12-12";

mkdirSync(out, { recursive: true });
const started = Date.now();
const log = (...a) => console.error(`[altitudes ${Math.round((Date.now() - started) / 1000)}s]`, ...a);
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

async function settle(ms = 5000) {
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
	const p = { center: CENTER, zoom, pitch: PITCH, bearing: BEARING };
	await page.evaluate((pp) => window.__atlasMap.raw.jumpTo(pp), p);
	await settle(6000);
	const got = await page.evaluate(() => {
		const c = window.__atlasMap.camera();
		return { center: [+c.center.lng.toFixed(5), +c.center.lat.toFixed(5)], zoom: +c.zoom.toFixed(3), pitch: +c.pitch.toFixed(2), bearing: +c.bearing.toFixed(2) };
	});
	const file = path.join(out, `${tag}-z${String(zoom).replace(".", "-")}-entry.jpg`);
	await page.locator(".ca-map").first().screenshot({ path: file, type: "jpeg", quality: 94, timeout: 180000 });
	report.poses.push({ zoom, camera: got, file });
	writeFileSync(path.join(out, `${tag}-altitudes.json`), `${JSON.stringify(report, null, 1)}\n`);
	log(`z${zoom}`, JSON.stringify(got));
}
// At rest: the map must draw nothing when the camera is still (`__atlasMap.renders()` over 4 s
// at the coast pose, colour pass). The palette round measured this at 01; this is the same
// check at the pose the ground change is judged on.
const coast = { center: CENTER, zoom: 13.2, pitch: PITCH, bearing: BEARING };
await page.evaluate((pp) => window.__atlasMap.raw.jumpTo(pp), coast);
await settle(6000);
await page.waitForTimeout(1500);
const r0 = await page.evaluate(() => window.__atlasMap.renders());
await page.waitForTimeout(4000);
const r1 = await page.evaluate(() => window.__atlasMap.renders());
report.idle = { pose: "13.2", seconds: 4, rendersPerSecond: +((r1 - r0) / 4).toFixed(2) };
writeFileSync(path.join(out, `${tag}-altitudes.json`), `${JSON.stringify(report, null, 1)}\n`);
log("idle", JSON.stringify(report.idle));

await browser.close();
log("done", JSON.stringify(report.errors.slice(0, 4)));
