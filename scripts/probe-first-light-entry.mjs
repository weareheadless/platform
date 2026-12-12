#!/usr/bin/env node
/**
 * The region entry film, sampled on the page: the claim is that choosing Tulum from the
 * regional opening flies one film from the coast's 9.1 to the town's 16.28 at rest, and that
 * `__atlasMap.descending` is true for the length of it. This records the zoom trace, not a plan.
 *
 *   xvfb-run -a node scripts/probe-first-light-entry.mjs [base]
 */
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const base = (process.argv[2] ?? "http://127.0.0.1:4348").replace(/\/$/, "");
const out = "/home/admin/hp-atlas-living-light/docs/evidence/atlas-first-light";
mkdirSync(out, { recursive: true });

const browser = await chromium.launch({ headless: false, args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader"] });
const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
const errors = [];
page.on("pageerror", (error) => errors.push(String(error).slice(0, 240)));
await page.goto(`${base}/explore`, { waitUntil: "domcontentloaded", timeout: 180000 });
const link = page.locator('a[href="/explore?city=tulum"]').first();
await link.waitFor({ state: "visible", timeout: 120000 });
const film = page.evaluate(
	() =>
		new Promise((resolve) => {
			const samples = [];
			const started = performance.now();
			const tick = () => {
				const app = window.__atlasMap;
				if (app) {
					const map = app.raw;
					samples.push({
						ms: Math.round(performance.now() - started),
						zoom: +map.getZoom().toFixed(3),
						pitch: +map.getPitch().toFixed(2),
						bearing: +map.getBearing().toFixed(2),
						descending: app.descending === true,
						travelling: app.travelling?.() === true,
					});
				}
				if (performance.now() - started < 30000) requestAnimationFrame(tick);
				else resolve(samples);
			};
			requestAnimationFrame(tick);
		}),
);
await link.click();
await page.waitForFunction(() => window.__atlasMap?.descending === true, null, { timeout: 45000 }).catch(() => {});
await page.waitForTimeout(1800);
const canvas = page.locator(".ca-map canvas").first();
await canvas.screenshot({ path: `${out}/entry-film-mid.jpg`, type: "jpeg", quality: 92 }).catch(() => {});
const samples = await film;
await page.waitForTimeout(1500);
const settled = await page.evaluate(() => {
	const app = window.__atlasMap;
	return app ? { zoom: +app.raw.getZoom().toFixed(3), pitch: +app.raw.getPitch().toFixed(2), descending: app.descending === true, travelling: app.travelling?.() === true } : null;
});
const descending = samples.filter((s) => s.descending);
const maxZoom = samples.reduce((best, s) => (s.zoom > best ? s.zoom : best), 0);
const report = {
	when: new Date().toISOString(),
	descendingSamples: descending.length,
	zoomFrom: descending.length ? descending[0].zoom : null,
	zoomTo: descending.length ? descending[descending.length - 1].zoom : null,
	maxZoom,
	first: samples[0] ?? null,
	settled,
	samples: samples.filter((s, i) => i % 4 === 0 || (i > 0 && samples[i - 1].descending !== s.descending)),
	errors,
};
writeFileSync(`${out}/entry-film.json`, `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify({ descendingSamples: report.descendingSamples, zoomFrom: report.zoomFrom, zoomTo: report.zoomTo, settled, errors }, null, 1));
await browser.close();
