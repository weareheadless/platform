#!/usr/bin/env node
/**
 * Boot diagnostic for the compare instrument's `usefulAt` wait. Run only after the instrument
 * has exited and no other Chromium is alive:
 *   xvfb-run -a node docs/evidence/atlas-sea/compare-r6c/diagnose-atlas-live.mjs
 */
import { createRequire } from "node:module";
import { writeFileSync } from "node:fs";
import path from "node:path";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const out = path.resolve("docs/evidence/atlas-sea/compare-r6c/atlas-live-diagnostic.json");
const url = "http://127.0.0.1:4348/explore?city=tulum&hood=aldea%20zama&t=12:30&date=2026-12-12&miniature=on&reveal=off";
const browser = await chromium.launch({ headless: false, args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--disable-gpu-watchdog"] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const errors = [];
page.on("pageerror", (error) => errors.push({ type: "pageerror", text: String(error).slice(0, 500) }));
page.on("console", (message) => { if (message.type() === "error") errors.push({ type: "console", text: message.text().slice(0, 500) }); });
page.on("requestfailed", (request) => errors.push({ type: "requestfailed", url: request.url(), error: request.failure()?.errorText }));

const startedAt = new Date().toISOString();
let waitError = null;
try {
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 90000 });
  await page.waitForFunction(() => document.querySelector("[data-map]")?.dataset.atlasLive === "1", null, { timeout: 90000 });
} catch (error) {
  waitError = String(error);
}
const state = await page.evaluate(() => {
  const mapEl = document.querySelector("[data-map]");
  return {
    url: location.href,
    readyState: document.readyState,
    atlasLive: mapEl?.dataset.atlasLive ?? null,
    mapDataset: mapEl ? { ...mapEl.dataset } : null,
    atlasMapKeys: window.__atlasMap ? Object.keys(window.__atlasMap) : null,
    performanceMarks: performance.getEntriesByType("mark").map(({ name, startTime, duration }) => ({ name, startTime, duration })),
    navigation: performance.getEntriesByType("navigation").map(({ domContentLoadedEventEnd, loadEventEnd, responseEnd, transferSize }) => ({ domContentLoadedEventEnd, loadEventEnd, responseEnd, transferSize })),
  };
}).catch((error) => ({ evaluateError: String(error) }));
const result = { startedAt, finishedAt: new Date().toISOString(), wait: "data-map.dataset.atlasLive === '1' (90 s)", waitError, ...state, consoleErrors: errors };
writeFileSync(out, `${JSON.stringify(result, null, 2)}\n`);
console.log(JSON.stringify(result, null, 2));
await browser.close();
