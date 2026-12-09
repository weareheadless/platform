#!/usr/bin/env node
/**
 * Phase 1 measurements on the dev server: camera settle time, map frames during a transition,
 * and an idle map that stops rendering. Software WebGL on a shared machine: frame numbers are
 * a floor for real hardware, never a device claim.
 *
 *   node scripts/immersive-measure.mjs [baseUrl] [outFile]
 */
import { createRequire } from "node:module";
import { writeFileSync } from "node:fs";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const base = (process.argv[2] ?? "http://localhost:4336").replace(/\/$/, "");
const out = process.argv[3] ?? "/home/admin/hp-atlas-living/docs/evidence/immersive-phase1/measurements.json";

const browser = await chromium.launch({ args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader"] });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
const page = await context.newPage();
await page.goto(`${base}/explore?city=tulum`, { waitUntil: "networkidle", timeout: 120000 });
await page.waitForFunction(() => document.querySelector(".cw .ca-map.is-live"), null, { timeout: 120000 });
await page.waitForFunction(() => window.__atlasMap && !window.__atlasMap.raw.isMoving(), null, { timeout: 60000 });
await page.waitForTimeout(500);

const runs = [];
const slugs = await page.evaluate(() => {
	const data = JSON.parse(document.querySelector("[data-workspace-data]").textContent);
	const visible = new Set([...document.querySelectorAll("[data-row]")].filter((row) => !row.hidden).map((row) => row.dataset.slug));
	return data.cards.filter((card) => visible.has(card.slug) && card.lng !== null).slice(0, 3).map((card) => card.slug);
});

for (const slug of slugs) {
	// Start a rAF sampler, a map-render counter, and an in-page timeline of the click, the
	// controller's camera command and the camera's own moveend. The Playwright click and wait
	// are measured separately: under software rendering they include the test harness.
	await page.evaluate((slug) => {
		const map = window.__atlasMap.raw;
		window.__probe = { clickAt: 0, selectAt: 0, easeAt: 0, moveAt: 0, duration: 0 };
		const link = document.querySelector(`[data-row][data-slug="${slug}"] a`);
		link.addEventListener("click", () => { window.__probe.clickAt = performance.now(); }, { capture: true, once: true });
		const mapEl = document.querySelector("[data-map]");
		mapEl.addEventListener("atlas:workspace-select", () => { window.__probe.selectAt = performance.now(); }, { capture: true, once: true });
		if (!map.__probeEase) map.__probeEase = map.easeTo.bind(map);
		map.easeTo = (options) => {
			window.__probe.easeAt = performance.now();
			window.__probe.duration = options.duration;
			return map.__probeEase(options);
		};
		map.once("moveend", () => { window.__probe.moveAt = performance.now(); });
	}, slug);
	await page.evaluate(() => {
		window.__frames = [];
		window.__sampling = true;
		let last = performance.now();
		const tick = (now) => {
			window.__frames.push(now - last);
			last = now;
			if (window.__sampling) requestAnimationFrame(tick);
		};
		requestAnimationFrame(tick);
		window.__renderStart = window.__atlasMap.renders();
	});
	const started = Date.now();
	await page.locator(`[data-row][data-slug="${slug}"] a`).click();
	await page.waitForFunction(() => !window.__atlasMap.raw.isMoving(), null, { timeout: 30000 });
	const settled = Date.now() - started;
	await page.waitForTimeout(250);
	const sample = await page.evaluate(() => {
		window.__sampling = false;
		const probe = window.__probe;
		const frames = window.__frames.filter((value) => Number.isFinite(value) && value > 0);
		const sorted = [...frames].sort((a, b) => a - b);
		const at = (p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.round((sorted.length - 1) * p))] : null);
		return {
			frames: frames.length,
			p50: at(0.5),
			p95: at(0.95),
			max: sorted.at(-1) ?? null,
			renders: window.__atlasMap.renders() - window.__renderStart,
			controllerMs: probe.easeAt - probe.clickAt,
			cameraMs: probe.moveAt - probe.easeAt,
			clickToMoveMs: probe.moveAt - probe.clickAt,
			duration: probe.duration,
		};
	});
	runs.push({ slug, playwrightSettleMs: settled, ...sample });
}

// Idle: the map stops painting once the camera has settled.
const idleStart = await page.evaluate(() => window.__atlasMap.renders());
await page.waitForTimeout(2000);
const idleEnd = await page.evaluate(() => window.__atlasMap.renders());
const marks = await page.evaluate(() => ({
	styleAt: window.__atlasMap.styleAt,
	liveAt: window.__atlasMap.liveAt,
	usefulAt: window.__atlasMap.usefulAt,
	canvases: document.querySelectorAll(".maplibregl-canvas").length,
	mapInstances: window.__atlasMap ? 1 : 0,
}));

const report = {
	environment: {
		viewport: "1440x1000",
		webgl: "software (SwiftShader)",
		browser: browser.version(),
		server: base,
		note: "Dev server, software rendering. Frame intervals are a floor, not a device claim.",
		measuredAt: new Date().toISOString(),
	},
	runs,
	idle: { rendersStart: idleStart, rendersEnd: idleEnd, seconds: 2 },
	marks,
};
writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report, null, 2));
await browser.close();
