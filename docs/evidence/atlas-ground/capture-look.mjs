#!/usr/bin/env node
/**
 * R6: the V2 look pass at the two day poses — the page as it ships, miniature layer ON.
 *
 *   xvfb-run -a node docs/evidence/atlas-ground/capture-look.mjs <baseUrl> <outDir> [tag]
 *
 * The colour pass (`?miniature=off`) judges the palette against the reference geometrically; the
 * day key's `miniature` group (warm tint [1.0, 0.94, 0.86] and lift) is only on this pass, and
 * the reference is a warm noon, so a* and b* are also read here. Same instrument as the palette
 * round otherwise: one browser, one page, re-navigated per pose, the `.ca-map` element at
 * 1440x833 (page 1440x900). Writes `<tag>-<pose>-look.jpg`.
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
const CLOSE = { center: [-87.4619, 20.1986], zoom: 16.3, pitch: 70, bearing: 100.68 };
const COAST = { center: [-87.443, 20.185], zoom: 13.2, pitch: 60, bearing: 100 };
const DATE = "2026-12-12";

mkdirSync(out, { recursive: true });
const started = Date.now();
const log = (...a) => console.error(`[look ${Math.round((Date.now() - started) / 1000)}s]`, ...a);
const report = { base, tag, when: new Date().toISOString(), query: "miniature=on (default page)", poses: [], errors: [] };

const browser = await chromium.launch({
	headless: false,
	args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--disable-gpu-watchdog", "--renderer-process-limit=1"],
});
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const page = await context.newPage();
page.setDefaultTimeout(400000);
page.on("pageerror", (e) => report.errors.push(`pageerror: ${String(e).slice(0, 200)}`));
page.on("console", (m) => { if (m.type() === "error") report.errors.push(`console: ${m.text().slice(0, 200)}`); });

const samePose = (a, p) =>
	Math.abs(a.zoom - p.zoom) < 0.01 && Math.abs(a.pitch - p.pitch) < 0.05 &&
	Math.abs(a.bearing - p.bearing) < 0.05 &&
	Math.abs(a.center[0] - p.center[0]) < 1e-5 && Math.abs(a.center[1] - p.center[1]) < 1e-5;
const camera = () => page.evaluate(() => {
	const c = window.__atlasMap.camera();
	return { center: [+c.center.lng.toFixed(5), +c.center.lat.toFixed(5)], zoom: +c.zoom.toFixed(3), pitch: +c.pitch.toFixed(2), bearing: +c.bearing.toFixed(2) };
});

async function settle(ms = 5000) {
	await page.waitForFunction(() => window.__atlasMap.raw.loaded() && !window.__atlasMap.raw.isMoving(), null, { timeout: 120000 }).catch(() => {});
	await page.waitForFunction(() => {
		const s = window.__atlasMap.shadows?.stats?.();
		return !s || s.pending === 0;
	}, null, { timeout: 180000 }).catch(() => {});
	await page.waitForTimeout(ms);
}

async function idleRenders(seconds = 3) {
	await page.waitForTimeout(1500);
	const a = await page.evaluate(() => window.__atlasMap.renders());
	await page.waitForTimeout(seconds * 1000);
	const b = await page.evaluate(() => window.__atlasMap.renders());
	return +((b - a) / seconds).toFixed(2);
}

log("goto");
await page.goto(`${base}/explore?city=tulum&hood=aldea%20zama&t=12:30&date=${DATE}`, { waitUntil: "domcontentloaded", timeout: 400000 });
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
log("ready", JSON.stringify(await page.evaluate(() => ({ miniature: Boolean(window.__atlasMap?.miniature) }))));

for (const [name, p] of [["01-close", CLOSE], ["02-coast", COAST]]) {
	for (let i = 0; i < 3; i++) {
		await page.evaluate((pp) => window.__atlasMap.raw.jumpTo(pp), p);
		await settle(i === 0 ? 6000 : 3000);
		if (samePose(await camera(), p)) break;
	}
	const got = await camera();
	const idle = name === "01-close" ? await idleRenders(4) : null;
	// The page at 1440x900 (the palette round's still) and the map element at 1440x833 (the
	// frame the reference shares and the instrument measures).
	await page.screenshot({ path: path.join(out, `${tag}-${name}.jpg`), type: "jpeg", quality: 94, timeout: 180000 });
	const file = path.join(out, `${tag}-${name}-look.jpg`);
	await page.locator(".ca-map").first().screenshot({ path: file, type: "jpeg", quality: 94, timeout: 180000 });
	report.poses.push({ pose: name, camera: got, poseHeld: samePose(got, p), idle, file });
	writeFileSync(path.join(out, `${tag}-look.json`), `${JSON.stringify(report, null, 1)}\n`);
	log(name, JSON.stringify({ held: samePose(got, p), camera: got, idle }));
}
await browser.close();
log("done", JSON.stringify(report.errors.slice(0, 4)));
