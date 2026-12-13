#!/usr/bin/env node
/**
 * Re-shoot the night still only (the night sparkle changed after the first capture set).
 *
 *   xvfb-run -a node docs/evidence/atlas-sea/night-shot.mjs [base] [outDir]
 *
 * Same page, UI hiding, clock (21:00) and `.ca-map` frame as `capture-sea.mjs`, so the still is
 * interchangeable with the ones in that run.
 */
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");

const base = (process.argv[2] ?? "http://127.0.0.1:4348").replace(/\/$/, "");
const out = path.resolve(process.argv[3] ?? path.dirname(new URL(import.meta.url).pathname));
mkdirSync(out, { recursive: true });

const COAST = { center: [-87.443, 20.185], zoom: 13.2, pitch: 60, bearing: 100 };
const HIDE = ".cw__rail,.cw__context,.cw__poi-card,.cw__places-card,.cw__bloom,.ca-map__hud,.ca-inst,.cw__trail,.cw__stage-note,.cw__stage-height,.cw__stage-tool,.cw__stage-bar,.cw__note,.maplibregl-ctrl-scale,.maplibregl-ctrl-attrib,.cw__sheet,.cw__card,.cw__detail,.cw__home,.cw__panel";
const errors = [];

const browser = await chromium.launch({ headless: false, args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--disable-gpu-watchdog"] });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const page = await context.newPage();
page.setDefaultTimeout(400000);
page.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text().slice(0, 200)); });
await page.goto(`${base}/explore?city=tulum&hood=aldea%20zama&t=21:00&date=2026-12-12`, { waitUntil: "domcontentloaded", timeout: 400000 });
await page.waitForFunction(() => Boolean(window.__atlasMap?.usefulAt), null, { timeout: 300000 });
await page.evaluate((css) => {
	const s = document.createElement("style");
	s.textContent = `${css}{visibility:hidden!important}`;
	document.head.append(s);
	window.__atlasMap.raw.setMaxZoom(18);
}, HIDE);
await page.evaluate((p) => window.__atlasMap.raw.jumpTo(p), COAST);
await page.waitForFunction(() => window.__atlasMap.raw.loaded() && !window.__atlasMap.raw.isMoving() && !window.__atlasMap.travelling(), null, { timeout: 180000 }).catch(() => {});
await page.waitForTimeout(4000);
const stats = await page.evaluate(() => ({ sea: window.__atlasMap.sea.stats(), mini: window.__atlasMap.miniature?.stats?.() ?? null, clock: window.__atlasMap.clock?.() ?? null }));
const file = path.join(out, "02-night.png");
await page.locator(".ca-map").first().screenshot({ path: file, type: "png", timeout: 180000 });
writeFileSync(path.join(out, "02-night.json"), `${JSON.stringify({ file, stats, errors }, null, 2)}\n`);
console.log(JSON.stringify({ file, sea: stats.sea, errors }));
await browser.close();
