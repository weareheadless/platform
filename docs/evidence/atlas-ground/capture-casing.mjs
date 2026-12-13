#!/usr/bin/env node
/**
 * R6b: the road casing by day and by night, at the close pose.
 *
 *   xvfb-run -a node docs/evidence/atlas-ground/capture-casing.mjs <baseUrl> <outDir> [tag]
 *
 * The casing opacity used to be a product containing a zoom ramp, which the style validator
 * rejects — so no casing opacity had ever applied and a road kept its casing above z14 by day.
 * Two page loads at the same camera, one at 12:30 and one at 21:00 (`?miniature=off`), into
 * `casing-<tag>-day.jpg` and `casing-<tag>-night.jpg`; the page's console errors are recorded so
 * that a rejected paint cannot pass silently.
 */
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");

const base = (process.argv[2] ?? "http://127.0.0.1:4348").replace(/\/$/, "");
const out = (process.argv[3] ?? "/home/admin/hp-atlas-living-light/docs/evidence/atlas-ground");
const tag = (process.argv[4] ?? "after");
const HIDE = ".cw__rail,.cw__context,.cw__poi-card,.cw__places-card,.cw__bloom,.ca-map__hud,.ca-inst,.cw__trail,.cw__stage-note,.cw__stage-height,.cw__stage-tool,.cw__stage-bar,.cw__note,.maplibregl-ctrl-scale,.maplibregl-ctrl-attrib,.cw__sheet,.cw__card,.cw__detail,.cw__home,.cw__panel";
const CLOSE = { center: [-87.4619, 20.1986], zoom: 16.3, pitch: 70, bearing: 100.68 };
const DATE = "2026-12-12";
// Above z14 the road group is drawn from the `--merged` copies, so those are the layers whose
// casing a close-pose still shows; both are read here.
const CASING = ["road-casing-service", "road-casing-minor", "road-casing-major", "road-casing-path", "road-walk-edge"].flatMap((id) => [id, `${id}--merged`]);

mkdirSync(out, { recursive: true });
const started = Date.now();
const log = (...a) => console.error(`[casing ${Math.round((Date.now() - started) / 1000)}s]`, ...a);
const report = { base, tag, when: new Date().toISOString(), query: "miniature=off", poses: [], mapErrors: [] };

const browser = await chromium.launch({
	headless: false,
	args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--disable-gpu-watchdog", "--renderer-process-limit=1"],
});
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const page = await context.newPage();
page.setDefaultTimeout(400000);
page.on("console", (m) => {
	const text = m.text();
	if (/map error/.test(text)) report.mapErrors.push(text.slice(0, 200));
});

async function pose(time, file) {
	await page.goto(`${base}/explore?city=tulum&hood=aldea%20zama&t=${time}&date=${DATE}&miniature=off`, { waitUntil: "domcontentloaded", timeout: 400000 });
	await page.waitForFunction(() => Boolean(window.__atlasMap?.usefulAt), null, { timeout: 480000 });
	await page.waitForFunction(() => !window.__atlasMap.raw.isMoving() && !window.__atlasMap.travelling(), null, { timeout: 180000 }).catch(() => {});
	await page.waitForTimeout(2200);
	await page.evaluate((css) => {
		const s = document.createElement("style");
		s.textContent = `${css}{visibility:hidden!important}`;
		document.head.append(s);
		window.__atlasMap.raw.setMaxZoom(18);
	}, HIDE);
	for (let i = 0; i < 3; i++) {
		await page.evaluate((p) => window.__atlasMap.raw.jumpTo(p), CLOSE);
		await page.waitForFunction(() => window.__atlasMap.raw.loaded() && !window.__atlasMap.raw.isMoving(), null, { timeout: 120000 }).catch(() => {});
		await page.waitForTimeout(i === 0 ? 7000 : 3500);
		const c = await page.evaluate(() => {
			const cam = window.__atlasMap.camera();
			return { center: [+cam.center.lng.toFixed(5), +cam.center.lat.toFixed(5)], zoom: +cam.zoom.toFixed(3), pitch: +cam.pitch.toFixed(2), bearing: +cam.bearing.toFixed(2) };
		});
		if (Math.abs(c.zoom - CLOSE.zoom) < 0.01 && Math.abs(c.bearing - CLOSE.bearing) < 0.05 && Math.abs(c.center[0] - CLOSE.center[0]) < 1e-5) break;
	}
	const casing = await page.evaluate((ids) => Object.fromEntries(ids.map((id) => {
		const m = window.__atlasMap.raw;
		return [id, m.getLayer(id) ? m.getPaintProperty(id, "line-opacity") : null];
	})), CASING);
	const clock = await page.evaluate(() => window.__atlasClock ?? null);
	await page.locator(".ca-map").first().screenshot({ path: file, type: "jpeg", quality: 94, timeout: 180000 });
	report.poses.push({ time, casing, clock: clock && { windows: clock.windows, name: clock.name }, file });
	writeFileSync(path.join(out, `casing-${tag}.json`), `${JSON.stringify(report, null, 1)}\n`);
	log(time, JSON.stringify({ windows: clock?.windows }));
}

await pose("12:30", path.join(out, `casing-${tag}-day.jpg`));
await pose("21:00", path.join(out, `casing-${tag}-night.jpg`));
await browser.close();
log("done", JSON.stringify(report.mapErrors.length));
