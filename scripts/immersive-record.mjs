#!/usr/bin/env node
/**
 * A short recording of the Phase 1 journey for visual review: city, area hover, area commit,
 * a place from the list, "Show on map", closing the place, a home, and back to the area.
 *
 *   node scripts/immersive-record.mjs [baseUrl]
 *
 * Playwright records WebM; the file is moved into docs/evidence/immersive-phase1/.
 */
import { createRequire } from "node:module";
import { mkdirSync, renameSync } from "node:fs";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const base = (process.argv[2] ?? "http://localhost:4336").replace(/\/$/, "");
const out = "/home/admin/hp-atlas-living/docs/evidence/immersive-phase1/desktop-journey.webm";
const work = "/home/admin/.cache/opencode-tmp/opencode/immersive-video";
mkdirSync(work, { recursive: true });

const browser = await chromium.launch({ args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader"] });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, recordVideo: { dir: work, size: { width: 1440, height: 1000 } } });
const page = await context.newPage();
await page.goto(`${base}/explore?city=tulum`, { waitUntil: "networkidle", timeout: 120000 });
await page.waitForFunction(() => document.querySelector(".cw .ca-map.is-live"), null, { timeout: 120000 });
await page.waitForFunction(() => window.__atlasMap && !window.__atlasMap.raw.isMoving(), null, { timeout: 60000 });
await page.waitForTimeout(1200);

await page.locator('.cw__hood[href*="hood=aldea"]').first().hover();
await page.waitForTimeout(900);
await page.locator('.cw__hood[href*="hood=aldea"]').first().click();
await page.waitForFunction(() => !window.__atlasMap.raw.isMoving(), null, { timeout: 30000 });
await page.waitForTimeout(1600);
await page.waitForFunction(() => document.querySelectorAll("[data-place]").length > 0, null, { timeout: 30000 });

await page.locator("[data-place]").nth(1).click();
await page.waitForTimeout(1200);
await page.locator("[data-poi-show]").click();
await page.waitForTimeout(1400);
await page.locator("[data-poi-close]").click();
await page.waitForTimeout(900);

await page.locator("[data-row]:not([hidden]):not(.is-unmapped) a").first().click();
await page.waitForFunction(() => !window.__atlasMap.raw.isMoving(), null, { timeout: 30000 });
await page.waitForTimeout(1800);
await page.locator("[data-record-back]").click();
await page.waitForTimeout(1200);

const video = page.video();
await context.close();
renameSync(await video.path(), out);
console.log(`saved ${out}`);
await browser.close();
