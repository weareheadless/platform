#!/usr/bin/env node
/**
 * Idle, properly: 15 s after any state change, then __atlasRenders over 4 s, twice per state.
 * The map must render nothing at rest — that is the property the grain and the bloom are not
 * allowed to break.
 *
 *   xvfb-run -a node idle.mjs [base] [outFile]
 */
import { createRequire } from "node:module";
import { writeFileSync } from "node:fs";
const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const base = (process.argv[2] ?? "http://127.0.0.1:4347").replace(/\/$/, "");
const outFile = process.argv[3] ?? "/home/admin/atlas-live-check/enhance/idle.json";
const FLAGS = ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--disable-dev-shm-usage", "--disable-background-timer-throttling", "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows", "--disable-features=CalculateNativeWinOcclusion"];
const browser = await chromium.launch({ headless: false, args: FLAGS });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const page = await context.newPage();
await page.goto(`${base}/explore?city=tulum&enhance=none`, { waitUntil: "domcontentloaded", timeout: 300000 });
await page.waitForFunction(() => window.__atlasMap?.enhance, null, { timeout: 420000 });
await page.evaluate(() => window.__atlasMap.raw.jumpTo({ center: [-87.4636, 20.2116], zoom: 16.3, pitch: 60, bearing: 0 }));
await page.waitForTimeout(20000);

const rows = [];
for (const [name, state] of [["none", {}], ["ss", { ss: true }], ["bloom", { bloom: true }], ["grain", { grain: true }], ["all", { ss: true, bloom: true, grain: true }]]) {
	await page.evaluate((s) => window.__atlasEnhance.set(s), state);
	await page.waitForTimeout(15000);
	const samples = [];
	for (let i = 0; i < 2; i += 1) {
		const before = await page.evaluate(() => window.__atlasRenders ?? 0);
		await page.waitForTimeout(4000);
		const after = await page.evaluate(() => window.__atlasRenders ?? 0);
		samples.push(after - before);
	}
	rows.push({ state: name, renders: samples, ratio: await page.evaluate(() => window.__atlasMap.raw.getPixelRatio()) });
	console.log(name, JSON.stringify(samples), "ratio", rows.at(-1).ratio);
}
writeFileSync(outFile, `${JSON.stringify({ when: new Date().toISOString(), pose: "z16.3 tulum desktop", rows }, null, 1)}\n`);
await browser.close();
