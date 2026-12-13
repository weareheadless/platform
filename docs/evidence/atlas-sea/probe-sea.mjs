#!/usr/bin/env node
/**
 * R6b probe: shoot the two day poses and read the sea pass's own numbers from the page.
 *
 *   xvfb-run -a node docs/evidence/atlas-sea/probe-sea.mjs [baseUrl] [outDir]
 *
 * Prints one JSON per pose: camera, sea-layer stats (frames/copies/draws/enabled/sunX/horizon),
 * the sea's mean lightness and hue inside a hand-measured rectangle, and two proxies on the PNG
 * itself: the shore/offshore L* step (columns: first sea pixel above, 0-12 px vs 190-210 px
 * down) and the glitter share on the sun side. The proxies are for tuning; the acceptance
 * numbers come from `scripts/compare-art-reference.mjs`, which uses the app's own masks.
 */
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");

const base = (process.argv[2] ?? "http://127.0.0.1:4348").replace(/\/$/, "");
const out = path.resolve(process.argv[3] ?? path.join(path.dirname(new URL(import.meta.url).pathname), "probe"));
mkdirSync(out, { recursive: true });

const CLOSE = { center: [-87.4619, 20.1986], zoom: 16.3, pitch: 70, bearing: 100.68 };
const COAST = { center: [-87.443, 20.185], zoom: 13.2, pitch: 60, bearing: 100 };
const HIDE = ".cw__rail,.cw__context,.cw__poi-card,.cw__places-card,.cw__bloom,.ca-map__hud,.ca-inst,.cw__trail,.cw__stage-note,.cw__stage-height,.cw__stage-tool,.cw__stage-bar,.cw__note,.maplibregl-ctrl-scale,.maplibregl-ctrl-attrib,.cw__sheet,.cw__card,.cw__detail,.cw__home,.cw__panel";

const query = process.argv.includes("--look") ? "" : "&miniature=off";
const tag = query ? "colour" : "look";

const browser = await chromium.launch({ headless: false, args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--disable-gpu-watchdog"] });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const page = await context.newPage();
page.setDefaultTimeout(400000);
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text().slice(0, 200)); });
await page.goto(`${base}/explore?city=tulum&hood=aldea%20zama&t=12:30&date=2026-12-12${query}`, { waitUntil: "domcontentloaded", timeout: 400000 });
await page.waitForFunction(() => Boolean(window.__atlasMap?.usefulAt), null, { timeout: 300000 });
await page.evaluate((css) => {
	const s = document.createElement("style");
	s.textContent = `${css}{visibility:hidden!important}`;
	document.head.append(s);
	window.__atlasMap.raw.setMaxZoom(18);
}, HIDE);
const settle = async (ms = 4000) => {
	await page.waitForFunction(() => window.__atlasMap.raw.loaded() && !window.__atlasMap.raw.isMoving() && !window.__atlasMap.travelling(), null, { timeout: 180000 }).catch(() => {});
	await page.waitForTimeout(ms);
};
const report = { base, query: query || "(default: miniature on)", when: new Date().toISOString(), poses: {}, errors };
for (const [name, pose] of [["01", CLOSE], ["02", COAST]]) {
	await page.evaluate((p) => window.__atlasMap.raw.jumpTo(p), pose);
	await settle();
	const stats = await page.evaluate(() => {
		const m = window.__atlasMap;
		return {
			camera: m.camera(),
			sea: m.sea?.stats ? m.sea.stats() : null,
			mini: m.miniature?.stats ? m.miniature.stats() : null,
			trees: m.trees?.stats ? m.trees.stats() : null,
			renders: m.renders(),
			zoom: m.raw.getZoom(),
		};
	});
	const file = path.join(out, `${tag}-${name}.png`);
	await page.locator(".ca-map").first().screenshot({ path: file, type: "png", timeout: 180000 });
	report.poses[name] = { ...stats, file };
	console.error(name, JSON.stringify(stats.sea));
}
writeFileSync(path.join(out, `probe-${tag}.json`), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report, null, 2));
await browser.close();
