#!/usr/bin/env node
/**
 * The settle-time pin bloom: what the thumbnails actually cost.
 *
 *   xvfb-run -a node scripts/measure-atlas-bloom.mjs [baseUrl] [runs]
 *
 * It opens a neighbourhood page, waits for the map to settle and the bloom cards, then reads
 * the browser's resource timeline for the 168 × 126 `_image` thumbnails. The card build time
 * and any map repaints during the bloom are reported separately from the thumbnail requests.
 */
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const base = (process.argv[2] ?? "http://localhost:4341").replace(/\/$/, "");
const runs = Number(process.argv[3] ?? 3);
const out = "/home/admin/hp-atlas-living/docs/evidence/atlas-living";
mkdirSync(out, { recursive: true });

const browser = await chromium.launch({ headless: false, args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader"] });
const results = [];
for (let index = 0; index < runs; index += 1) {
	const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
	const page = await context.newPage();
	const requests = [];
	page.on("request", (request) => requests.push(request.url()));
	await page.goto(`${base}/explore?city=tulum&hood=aldea%20zama`, { waitUntil: "domcontentloaded", timeout: 120000 });
	await page.waitForFunction(() => document.querySelector(".cw .ca-map.is-live"), null, { timeout: 120000 });
	await page.waitForFunction(() => document.querySelectorAll(".cw__bloom-card").length > 0, null, { timeout: 30000 }).catch(() => {});
	await page.waitForTimeout(1200);
	const data = await page.evaluate(() => {
		const payload = JSON.parse(document.querySelector("[data-map-data]").textContent);
		const api = window.__atlasMap;
		const photos = Object.values(payload.photos ?? {});
		const entries = performance.getEntriesByType("resource").filter((entry) => entry.name.includes("w=168") || photos.some((photo) => entry.name.endsWith(photo)));
		const rendersBefore = window.__atlasRenders ?? 0;
		return {
			cards: document.querySelectorAll(".cw__bloom-card").length,
			bloom: api.bloom ?? null,
			photoEntries: entries.map((entry) => ({ name: entry.name, transfer: entry.transferSize || 0, duration: Math.round(entry.duration) })),
			rendersBefore,
			photosInPayload: photos.length,
		};
	});
	const rendersAfter = await page.evaluate(() => window.__atlasRenders ?? 0);
	const thumbRequests = requests.filter((url) => url.includes("w=168") && url.includes("h=126"));
	results.push({
		cards: data.cards,
		bloom: data.bloom,
		thumbRequests: thumbRequests.length,
		thumbBytes: data.photoEntries.reduce((sum, entry) => sum + entry.transfer, 0),
		thumbEntryCount: data.photoEntries.length,
		thumbTransfer: data.photoEntries,
		mapRendersDuringBloom: rendersAfter - data.rendersBefore,
		photosInPayload: data.photosInPayload,
	});
	await context.close();
}
await browser.close();
const summary = {
	base,
	runs,
	results,
	medianThumbRequests: [...results].map((row) => row.thumbRequests).sort((a, b) => a - b)[Math.floor(results.length / 2)],
	medianThumbBytes: [...results].map((row) => row.thumbBytes).sort((a, b) => a - b)[Math.floor(results.length / 2)],
	medianCards: [...results].map((row) => row.cards).sort((a, b) => a - b)[Math.floor(results.length / 2)],
	medianBuildMs: [...results].map((row) => row.bloom?.buildMs ?? 0).sort((a, b) => a - b)[Math.floor(results.length / 2)],
};
writeFileSync(`${out}/bloom-cost.json`, JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary, null, 2));
