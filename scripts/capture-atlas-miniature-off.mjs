#!/usr/bin/env node
/**
 * `?miniature=off` identity: capture the same three poses, PNG, from two builds. The pair is
 * compared with `scripts/pixel-diff.mjs`; the report is written next to the captures.
 *
 *   xvfb-run -a node scripts/capture-atlas-miniature-off.mjs <baseUrl> <outDir>
 *
 * The second build is expected to be the commit before the miniature (217c284); the first is
 * the worktree with `?miniature=off`. A difference of 0 means the door is still the old frame.
 */
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const base = (process.argv[2] ?? "http://127.0.0.1:4348").replace(/\/$/, "");
const out = process.argv[3] ?? "/home/admin/.cache/opencode-tmp/opencode/off-identity";
mkdirSync(out, { recursive: true });
const HIDE = ".cw__rail,.cw__context,.cw__poi-card,.cw__places-card,.cw__bloom,.ca-map__hud,.ca-inst,.cw__trail,.cw__stage-note,.cw__stage-height,.cw__stage-tool,.cw__stage-bar,.cw__note,.maplibregl-ctrl-scale,.cw__sheet,.cw__card,.cw__detail,.cw__home,.cw__panel";
const COAST = { center: [-87.443, 20.185], zoom: 13.2, pitch: 60, bearing: 100 };
const CLOSE = { center: [-87.4619, 20.1986], zoom: 16.3, pitch: 70, bearing: 100.68 };
const browser = await chromium.launch({ headless: false, args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--disable-gpu-watchdog"] });

async function session(time, shots) {
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
	const page = await context.newPage();
	page.setDefaultTimeout(400000);
	await page.goto(`${base}/explore?city=tulum&hood=aldea%20zama&t=${time}&date=2026-12-12&miniature=off`, { waitUntil: "domcontentloaded", timeout: 400000 });
	await page.waitForFunction(() => Boolean(window.__atlasMap?.raw), null, { timeout: 300000 });
	await page.evaluate((css) => {
		const s = document.createElement("style");
		s.textContent = `${css}{visibility:hidden!important}`;
		document.head.append(s);
		window.__atlasMap.raw.setMaxZoom(18);
	}, HIDE);
	for (const [name, pose] of shots) {
		await page.evaluate((p) => window.__atlasMap.raw.jumpTo(p), pose);
		await page.waitForFunction(() => window.__atlasMap.raw.areTilesLoaded() && !window.__atlasMap.raw.isMoving(), null, { timeout: 240000 }).catch(() => {});
		await page.waitForTimeout(6500);
		const actual = await page.evaluate(() => window.__atlasMap.camera());
		await page.locator(".ca-map").first().screenshot({ path: `${out}/${name}.png`, type: "png", timeout: 180000 });
		console.log(name, JSON.stringify({ zoom: +actual.zoom.toFixed(3), pitch: +actual.pitch.toFixed(2), bearing: +actual.bearing.toFixed(2) }));
	}
	await context.close();
}
await session("12:30", [["coast", COAST], ["close", CLOSE]]);
await session("21:00", [["night", CLOSE]]);
await browser.close();
