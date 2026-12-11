#!/usr/bin/env node
/**
 * Fail soft: the mesh URL 404s (the bad-hash case). The map must still draw, the failure must
 * be visible in the console, and the opening shot must complete.
 *
 *   xvfb-run -a node failsoft.mjs [base]
 */
import { createRequire } from "node:module";
import { writeFileSync } from "node:fs";
const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const sharp = createRequire("/home/admin/headless-platform/")("sharp");
const base = (process.argv[2] ?? "http://127.0.0.1:4341").replace(/\/$/, "");
const out = "/home/admin/atlas-live-check/roofmesh-app";
const browser = await chromium.launch({ headless: false, args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--disable-dev-shm-usage"] });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const mode = process.argv[3] ?? "index"; // index: every request 404s | tiles: header+index OK, tiles 404
const seen = { count: 0 };
await context.route("**/roofmesh.bin", (route) => {
	seen.count += 1;
	const allow = mode === "tiles" && seen.count <= 2;
	return allow ? route.continue() : route.fulfill({ status: 404, contentType: "text/plain", body: "not found: bad set hash" });
});
const page = await context.newPage();
const consoleLines = [];
page.on("console", (m) => { if (m.type() !== "debug") consoleLines.push(`${m.type()}: ${m.text()}`); });
page.on("pageerror", (e) => consoleLines.push(`pageerror: ${e}`));
await page.goto(`${base}/explore?city=tulum`, { waitUntil: "domcontentloaded", timeout: 240000 });
await page.waitForFunction(
	() => { const a = window.__atlasMap; return Boolean(a) && a.descending !== true && !a.travelling?.() && !a.raw.isMoving(); },
	null,
	{ timeout: 180000 },
);
await page.evaluate(() => window.__atlasMap.raw.jumpTo({ center: [-87.4636, 20.2116], zoom: 16.3, pitch: 60, bearing: 0 }));
await page.waitForTimeout(6000);
const result = await page.evaluate(() => ({
	map: Boolean(window.__atlasMap?.raw),
	styleLoaded: window.__atlasMap.raw.isStyleLoaded(),
	sources: Object.keys(window.__atlasMap.raw.getStyle().sources ?? {}),
	stats: window.__atlasMap.roofmesh?.stats?.() ?? null,
	renders: window.__atlasRenders ?? 0,
	features: window.__atlasMap.raw.queryRenderedFeatures([[0, 0], [1440, 900]]).length,
}));
await page.screenshot({ path: `${out}/stills/failsoft-${mode}-z16.3.png` });
const stats = await sharp(`${out}/stills/failsoft-${mode}-z16.3.png`).stats();
const mean = stats.channels.slice(0, 3).map((c) => +c.mean.toFixed(1));
const spread = stats.channels.slice(0, 3).map((c) => +c.stdev.toFixed(1));
const meshWarnings = consoleLines.filter((l) => /roofmesh/i.test(l));
const report = { base, mode, result, mean, spread, meshWarnings, consoleErrors: consoleLines.filter((l) => /error|pageerror/i.test(l)).slice(0, 10) };
writeFileSync(`${out}/failsoft-${mode}.json`, `${JSON.stringify(report, null, 1)}\n`);
console.log(JSON.stringify(report, null, 1));
await browser.close();
