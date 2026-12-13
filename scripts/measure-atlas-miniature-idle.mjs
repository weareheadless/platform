#!/usr/bin/env node
/**
 * Idle proof for the ambient driver: on a page that has had time to finish every tile and
 * label, hidden and reduced-motion windows must contain zero map renders, and the driver's
 * request counter must be frozen.
 *
 *   xvfb-run -a node scripts/measure-atlas-miniature-idle.mjs [base] [outDir]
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
	// Let the fade, labels and the last tile finish before the window.
	await page.waitForTimeout(25000);
	return { context, page };
}

const rate = (page, ms) =>
	page.evaluate(async (ms) => {
		const a = window.__atlasRenders ?? 0;
		await new Promise((r) => setTimeout(r, ms));
		return +(((window.__atlasRenders ?? 0) - a) / (ms / 1000)).toFixed(2);
	}, ms);

const report = { base, when: new Date().toISOString(), pose: CLOSE };
const live = await open();
report.visible = await rate(live.page, 8000);
await live.page.evaluate(() => {
	Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
	Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
	document.dispatchEvent(new Event("visibilitychange"));
});
await live.page.waitForTimeout(10000);
report.hidden = await rate(live.page, 10000);
report.hiddenDriver = await live.page.evaluate(() => window.__atlasMap.miniature?.stats?.()?.driver ?? null);
await live.context.close();

const reduced = await open("reduce");
report.reduced = await rate(reduced.page, 10000);
report.reducedDriver = await reduced.page.evaluate(() => window.__atlasMap.miniature?.stats?.()?.driver ?? null);
await reduced.context.close();
writeFileSync(`${out}/idle.json`, `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report, null, 2));
await browser.close();
