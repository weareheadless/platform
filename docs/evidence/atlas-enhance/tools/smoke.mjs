#!/usr/bin/env node
/**
 * Smoke test: open the workspace, report the switch, the layer order, the GL stats and any
 * page errors. Not evidence — the harness that proves the look is measure.mjs beside this.
 *
 *   xvfb-run -a node smoke.mjs [base] [query]
 */
import { createRequire } from "node:module";
const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");

const base = (process.argv[2] ?? "http://127.0.0.1:4347").replace(/\/$/, "");
const query = process.argv[3] ?? "enhance=all";

const browser = await chromium.launch({
	headless: false,
			args: [
			"--no-sandbox",
			"--use-gl=swiftshader",
			"--enable-unsafe-swiftshader",
			"--disable-dev-shm-usage",
			"--disable-background-timer-throttling",
			"--disable-renderer-backgrounding",
			"--disable-backgrounding-occluded-windows",
			"--disable-features=CalculateNativeWinOcclusion",
		],
});
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => {
	if (m.type() === "error" || /bloom|roofmesh|warn/i.test(m.text())) errors.push(`console: ${m.text()}`);
});
await page.goto(`${base}/explore?city=tulum&${query}`, { waitUntil: "domcontentloaded", timeout: 240000 });
await page.waitForFunction(() => window.__atlasMap && window.__atlasMap.enhance, null, { timeout: 180000 });
await page.waitForFunction(() => window.__atlasMap.raw.areTilesLoaded(), null, { timeout: 180000 }).catch(() => {});
await page.waitForTimeout(3000);

const report = await page.evaluate(() => {
	const m = window.__atlasMap.raw;
	const canvas = m.getCanvas();
	return {
		enhance: window.__atlasEnhance.get(),
		canvas: { width: canvas.width, height: canvas.height, cssWidth: canvas.clientWidth, cssHeight: canvas.clientHeight, styleWidth: canvas.style.width },
		layers: m.getStyle().layers.map((l) => `${l.id}:${l.type ?? "?"}`),
		bloomStats: window.__atlasBloomStats ?? null,
		renders: window.__atlasRenders ?? 0,
		grain: document.querySelector("[data-map]")?.dataset.enhance ?? null,
		// A label must still be in the frame and the light must still be the style's own.
		labels: m.queryRenderedFeatures({ layers: ["places"].filter((id) => m.getLayer(id)) }).length,
		pixelRatio: m.getPixelRatio(),
		transformWidth: m.transform.width,
	};
});
console.log(JSON.stringify(report, null, 1));
console.log("errors:", errors.slice(0, 12));

// Probe a pin anchor: a projected point must equal CSS pixels.
const project = await page.evaluate(() => {
	const m = window.__atlasMap.raw;
	const p = m.project([-87.4636, 20.2116]);
	return { x: p.x, y: p.y, cssWidth: m.getCanvas().clientWidth };
});
console.log("project:", project);
await browser.close();
