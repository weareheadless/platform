#!/usr/bin/env node
/**
 * Render the regional entry still from the project's own map assets.
 *
 * This is the one entry artifact the living atlas adds: a 1600 × 900 still of the published
 * coast at the camera the live map starts from. It is made from the same licensed data the map
 * draws — Protomaps/OpenStreetMap basemap, ESA WorldCover land cover — and the same coast style,
 * so the handover to the live map is a matched view rather than a palette change. It is not a
 * town plate and does not touch the plate set.
 *
 *   WH_DEV_SITE=... WH_DEV_TOKEN=... node front/scripts/atlas-region/overview.mjs [baseUrl]
 *
 * Requires the local preview (`front/scripts/atlas-dev`) and `/home/admin/shot`'s Playwright.
 * Output: `front/src/designs/atlas/fixtures/region-overview-{1600,960}.webp`.
 */
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");

const base = (process.argv[2] ?? "http://localhost:4336").replace(/\/$/, "");
const out = resolve(new URL("../../src/designs/atlas/fixtures", import.meta.url).pathname);
// Kept in step with REGION_VIEW in `lib/region.ts`.
const VIEW = { center: [-87.54, 20.52], zoom: 9.1, pitch: 0, bearing: 0 };

const browser = await chromium.launch({
	headless: false,
	args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader"],
});
const context = await browser.newContext({ viewport: { width: 1600, height: 967 }, deviceScaleFactor: 2 });
const page = await context.newPage();
await page.goto(`${base}/explore?city=tulum`, { waitUntil: "networkidle", timeout: 180000 });
await page.waitForFunction(() => document.querySelector(".cw .ca-map.is-live"), null, { timeout: 180000 });
await page.evaluate(async (view) => {
	const map = window.__atlasMap.raw;
	map.jumpTo({ ...view, bearing: 0 });
	await new Promise((resolve) => map.once("idle", resolve));
	for (const selector of [
		".cw__rail", ".cw__stage-top", ".cw__stage-tools", ".cw__tray", ".cw__poi-card",
		".cw__home-preview", ".cw__places-card", ".ca-map__hud", ".ca-map__fog", ".ca-inst",
		".cw__map-delay", ".maplibregl-ctrl",
	]) {
		document.querySelectorAll(selector).forEach((node) => { node.style.display = "none"; });
	}
}, VIEW);
await page.waitForTimeout(1600);
const dir = mkdtempSync(join(tmpdir(), "atlas-region-"));
const png = join(dir, "overview@2x.png");
await page.screenshot({ path: png, clip: { x: 0, y: 67, width: 1600, height: 900 } });
await browser.close();

// Pillow is available on this box; it downscales with Lanczos and writes WebP.
const script = `
from PIL import Image
src = Image.open(${JSON.stringify(png)}).convert("RGB")
for width in (1600, 960):
    height = round(width * 900 / 1600)
    src.resize((width, height), Image.LANCZOS).save(f"${out}/region-overview-{width}.webp", quality=80, method=6)
print("wrote", ${JSON.stringify(out)})
`;
writeFileSync(join(dir, "convert.py"), script);
execFileSync("python3", [join(dir, "convert.py")], { stdio: "inherit" });
