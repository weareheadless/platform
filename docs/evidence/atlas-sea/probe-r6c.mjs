#!/usr/bin/env node
/**
 * R6c iteration: the instrument's own two day frames, shot by hand.
 *
 *   xvfb-run -a node docs/evidence/atlas-sea/probe-r6c.mjs [base] [outDir]
 *
 * Why this exists: the full instrument opens a fresh page per pose and waits for the handover,
 * and on this box that boot costs 4-14 minutes per attempt (load 30-55). This script boots once,
 * jumps to the two poses and writes the frames the instrument would have shot; the instrument's
 * own scorer (`compare-art-reference.py`) then reads them through a manifest that points at
 * these files and at the masks the instrument already produced for the same cameras. The masks
 * and the reference registration are therefore identical to the scored run, so the numbers are
 * comparable to it; only the app frame is new. The official evidence is still the instrument's
 * own run.
 */
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import path from "node:path";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");

const base = (process.argv[2] ?? "http://127.0.0.1:4348").replace(/\/$/, "");
const out = path.resolve(process.argv[3] ?? "docs/evidence/atlas-sea/compare-r6c2");
mkdirSync(out, { recursive: true });

const CLOSE = { center: [-87.4619, 20.1986], zoom: 16.3, pitch: 70, bearing: 100.68 };
const COAST = { center: [-87.443, 20.185], zoom: 13.2, pitch: 60, bearing: 100 };
const HIDE = ".cw__rail,.cw__context,.cw__poi-card,.cw__places-card,.cw__bloom,.ca-map__hud,.ca-inst,.cw__trail,.cw__stage-note,.cw__stage-height,.cw__stage-tool,.cw__stage-bar,.cw__note,.maplibregl-ctrl-scale,.maplibregl-ctrl-attrib,.cw__sheet,.cw__card,.cw__detail,.cw__home,.cw__panel";

const errors = [];
const browser = await chromium.launch({ headless: false, args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--disable-gpu-watchdog"] });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const page = await context.newPage();
page.setDefaultTimeout(400000);
page.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text().slice(0, 200)); });

const started = Date.now();
await page.goto(`${base}/explore?city=tulum&hood=aldea%20zama&t=12:30&date=2026-12-12&miniature=on&reveal=off`, { waitUntil: "domcontentloaded", timeout: 400000 });
await page.waitForFunction(() => Boolean(window.__atlasMap?.usefulAt), null, { timeout: 600000, polling: 250 });
await page.evaluate((css) => {
	const s = document.createElement("style");
	s.textContent = `${css}{visibility:hidden!important}`;
	document.head.append(s);
	window.__atlasMap.raw.setMaxZoom(18);
}, HIDE);

const frame = page.locator(".ca-map").first();
for (const [name, pose] of [["01", CLOSE], ["02", COAST]]) {
	await page.evaluate((p) => window.__atlasMap.raw.jumpTo(p), pose);
	await page.waitForFunction(() => window.__atlasMap.raw.loaded() && !window.__atlasMap.raw.isMoving() && !window.__atlasMap.travelling(), null, { timeout: 240000, polling: 250 }).catch(() => {});
	await page.waitForTimeout(4000);
	await frame.screenshot({ path: path.join(out, `${name}-app.png`), type: "png", timeout: 240000 });
}

const stats = await page.evaluate(() => {
	const m = window.__atlasMap;
	return { renders: m.renders?.(), sea: m.sea?.stats?.(), zoom: m.raw.getZoom(), glLost: window.__glLost ?? 0 };
});
console.log(JSON.stringify({ base, out, seconds: Math.round((Date.now() - started) / 1000), stats, errors: errors.slice(0, 8) }, null, 1));
await context.close();
await browser.close();
