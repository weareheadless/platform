#!/usr/bin/env node
/**
 * The miniature's own frame delta, isolated on one settled page: the same camera, the same
 * tiles, the lens switched through its own grade, driver paused. Short by design: SwiftShader
 * runs a close frame in seconds and a long forced sequence can trip the browser.
 *
 *   xvfb-run -a node scripts/measure-atlas-miniature-lens.mjs [base] [outDir]
 *
 * Also reports the visible rest rate and a separate reduced-motion context (the driver must be
 * paused there, not merely slow).
 */
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const base = (process.argv[2] ?? "http://127.0.0.1:4348").replace(/\/$/, "");
const out = (process.argv[3] ?? "/home/admin/hp-atlas-living-light/docs/evidence/atlas-miniature").replace(/\/$/, "");
mkdirSync(out, { recursive: true });
const CLOSE = { center: [-87.4619, 20.1986], zoom: 16.3, pitch: 70, bearing: 100.68 };
const HIDE = ".cw__rail,.cw__context,.cw__poi-card,.cw__places-card,.cw__bloom,.ca-map__hud,.ca-inst,.cw__trail,.cw__stage-note,.cw__stage-height,.cw__stage-tool,.cw__stage-bar,.cw__note,.maplibregl-ctrl-scale,.cw__sheet,.cw__card,.cw__detail,.cw__home,.cw__panel";
const browser = await chromium.launch({ headless: false, args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--disable-gpu-watchdog"] });

async function open(reducedMotion = "no-preference") {
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, reducedMotion });
	const page = await context.newPage();
	page.setDefaultTimeout(400000);
	await page.goto(`${base}/explore?city=tulum&hood=aldea%20zama&t=12:30&date=2026-12-12`, { waitUntil: "domcontentloaded", timeout: 400000 });
	await page.waitForFunction(() => Boolean(window.__atlasMap?.raw), null, { timeout: 300000 });
	await page.evaluate(({ css, pose }) => {
		const s = document.createElement("style");
		s.textContent = `${css}{visibility:hidden!important}`;
		document.head.append(s);
		window.__atlasMap.raw.setMaxZoom(18);
		window.__atlasMap.raw.jumpTo(pose);
	}, { css: HIDE, pose: CLOSE });
	await page.waitForFunction(() => window.__atlasMap.raw.areTilesLoaded() && !window.__atlasMap.raw.isMoving(), null, { timeout: 300000 }).catch(() => {});
	await page.waitForTimeout(4000);
	return { context, page };
}

const hide = (page) =>
	page.evaluate(() => {
		Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
		Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
		document.dispatchEvent(new Event("visibilitychange"));
	});

const report = { base, when: new Date().toISOString(), pose: CLOSE };
const { context, page } = await open();
report.visible = await page.evaluate(async () => {
	const a = window.__atlasRenders ?? 0;
	await new Promise((r) => setTimeout(r, 8000));
	return { rendersPerSecond: +(((window.__atlasRenders ?? 0) - a) / 8).toFixed(2), driver: window.__atlasMap.miniature?.stats?.()?.driver ?? null };
});
await hide(page);
await page.waitForTimeout(800);
report.paired = await page.evaluate(async () => {
	const map = window.__atlasMap.raw;
	const gl = map.painter.context.gl;
	const px = new Uint8Array(4);
	const one = () => { map.redraw(); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); };
	const layer = map.style?._layers?.["atlas-miniature"]?.implementation;
	one();
	const on = [];
	const off = [];
	for (let i = 0; i < 3; i++) {
		layer.setGrade({ lens: 1 });
		await new Promise((r) => setTimeout(r, 800));
		const t1 = performance.now();
		one();
		on.push(performance.now() - t1);
		layer.setGrade({ lens: 0 });
		const t2 = performance.now();
		one();
		off.push(performance.now() - t2);
	}
	layer.setGrade({ lens: 1 });
	const median = (v) => { const s = [...v].sort((a, b) => a - b); return +s[Math.floor(s.length / 2)].toFixed(1); };
	return { lensOnMs: median(on), lensOffMs: median(off), lensDeltaMs: +(median(on) - median(off)).toFixed(1), stats: window.__atlasMap.miniature?.stats?.() ?? null };
});
await page.evaluate(() => {
	delete document.hidden;
	delete document.visibilityState;
	document.dispatchEvent(new Event("visibilitychange"));
});
await page.waitForTimeout(500);
report.hidden = await page.evaluate(async () => {
	Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
	Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
	document.dispatchEvent(new Event("visibilitychange"));
	const a = window.__atlasRenders ?? 0;
	await new Promise((r) => setTimeout(r, 4000));
	return { rendersPerSecond: +(((window.__atlasRenders ?? 0) - a) / 4).toFixed(2), driver: window.__atlasMap.miniature?.stats?.()?.driver ?? null };
});
await context.close();

const reduced = await open("reduce");
report.reduced = await reduced.page.evaluate(async () => {
	const a = window.__atlasRenders ?? 0;
	await new Promise((r) => setTimeout(r, 5000));
	return { rendersPerSecond: +(((window.__atlasRenders ?? 0) - a) / 5).toFixed(2), driver: window.__atlasMap.miniature?.stats?.()?.driver ?? null };
});
await reduced.context.close();
writeFileSync(`${out}/lens-cost.json`, `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report, null, 2));
await browser.close();
