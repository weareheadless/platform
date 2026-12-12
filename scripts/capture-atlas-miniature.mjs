#!/usr/bin/env node
/**
 * Paired stills for the living miniature: `?miniature=off` (the shipped look) vs the default,
 * same poses, same clock. Headed chromium under xvfb with swiftshader; UI hidden.
 *
 *   xvfb-run -a node scripts/capture-atlas-miniature.mjs [base] [outDir] [only]
 *
 * Poses: coast z13.2/60/100, close z16.3/70/100.68 at 12:30, close at 21:00, and a 390x844
 * phone clip of the close pose (partial clip of the map element; headless full-viewport phone
 * screenshots drop the canvas).
 */
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const base = (process.argv[2] ?? "http://127.0.0.1:4348").replace(/\/$/, "");
const out = process.argv[3] ?? "/home/admin/hp-atlas-living-light/docs/evidence/atlas-miniature";
const only = process.argv[4] ?? "";
mkdirSync(out, { recursive: true });
const HIDE = ".cw__rail,.cw__context,.cw__poi-card,.cw__places-card,.cw__bloom,.ca-map__hud,.ca-inst,.cw__trail,.cw__stage-note,.cw__stage-height,.cw__stage-tool,.cw__stage-bar,.cw__note,.maplibregl-ctrl-scale";
const COAST = { center: [-87.443, 20.185], zoom: 13.2, pitch: 60, bearing: 100 };
const CLOSE = { center: [-87.4619, 20.1986], zoom: 16.3, pitch: 70, bearing: 100.68 };

const browser = await chromium.launch({ headless: false, args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader"] });
const errors = [];

async function session(viewport, mode, time, shots) {
	const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
	const page = await context.newPage();
	page.setDefaultTimeout(400000);
	page.on("pageerror", (e) => errors.push(`${mode} ${time}: ${String(e).slice(0, 200)}`));
	const q = mode === "off" ? "&miniature=off" : "";
	await page.goto(`${base}/explore?city=tulum&hood=aldea%20zama&t=${time}&date=2026-12-12${q}`, { waitUntil: "domcontentloaded", timeout: 400000 });
	await page.waitForFunction(() => Boolean(window.__atlasMap?.usefulAt), null, { timeout: 180000 });
	await page.waitForFunction(() => !window.__atlasMap.raw.isMoving() && !window.__atlasMap.travelling(), null, { timeout: 120000 }).catch(() => {});
	await page.waitForTimeout(2200);
	await page.evaluate((css) => {
		const s = document.createElement("style");
		s.textContent = `${css}{visibility:hidden!important}`;
		document.head.append(s);
		window.__atlasMap.raw.setMaxZoom(18);
	}, HIDE);
	for (const [name, pose] of shots) {
		await page.evaluate((p) => window.__atlasMap.raw.jumpTo(p), pose);
		await page.waitForFunction(() => window.__atlasMap.raw.loaded() && !window.__atlasMap.raw.isMoving(), null, { timeout: 60000 }).catch(() => {});
		await page.waitForTimeout(3000);
		const stats = await page.evaluate(() => window.__atlasMap.miniature?.stats?.());
		await page.locator(".ca-map").first().screenshot({ path: `${out}/${name}-${mode}.jpg`, type: "jpeg", quality: 92, timeout: 120000 });
		console.log(name, mode, JSON.stringify({ strength: stats?.layer?.strength, focus: stats?.layer?.focus, driver: stats?.driver?.paused ?? (stats?.driver?.running ? "running" : null) }));
	}
	await context.close();
}

for (const mode of ["off", "on"]) {
	if (!only || only === "desk") {
		await session({ width: 1440, height: 900 }, mode, "12:30", [["coast-12-30", COAST], ["close-12-30", CLOSE]]);
		await session({ width: 1440, height: 900 }, mode, "21:00", [["close-21-00", CLOSE]]);
	}
	if (!only || only === "phone") await session({ width: 390, height: 844 }, mode, "12:30", [["phone-close-12-30", CLOSE]]);
}
if (errors.length) console.log("errors", [...new Set(errors)]);
await browser.close();
