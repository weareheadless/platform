#!/usr/bin/env node
/**
 * Cold start, default model vs `?look=landscape`, on a cache-cleared context.
 *
 *   xvfb-run -a node scripts/measure-cold.mjs [base]
 *
 * The coast workspace is the surface that owns the sea pass, the roof mesh and the prototype
 * shade. `prefers-reduced-motion` skips the arrival film so the two looks open at the same
 * camera. Three runs per case, interleaved; the report carries the median.
 */
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const base = (process.argv[2] ?? "http://127.0.0.1:4348").replace(/\/$/, "");
const out = "/home/admin/hp-atlas-living-light/docs/evidence/atlas-first-light/ship/cold";
mkdirSync(out, { recursive: true });

const cases = [
	{ key: "noon-model", time: "12:30", look: "model" },
	{ key: "noon-landscape", time: "12:30", look: "landscape" },
	{ key: "golden-model", time: "08:00", look: "model" },
	{ key: "golden-landscape", time: "08:00", look: "landscape" },
];
const date = "2026-12-11";
const route = (c) => `/explore?city=tulum&hood=aldea%20zama&t=${c.time}&date=${date}${c.look === "landscape" ? "&look=landscape" : ""}`;
const browser = await chromium.launch({ headless: false, args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader"] });
const rows = [];

for (let pass = 0; pass < 3; pass += 1) {
	for (const c of cases) {
		const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
		const page = await context.newPage();
		const cdp = await context.newCDPSession(page);
		await cdp.send("Network.enable");
		await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
		const errors = [];
		page.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
		await page.goto(`${base}${route(c)}`, { waitUntil: "domcontentloaded", timeout: 180000 });
		await page.waitForFunction(() => Boolean(window.__atlasMap?.usefulAt), null, { timeout: 180000 });
		await page.waitForTimeout(1200);
		const info = await page.evaluate(() => {
			const a = window.__atlasMap;
			const m = a.raw;
			const resources = performance.getEntriesByType("resource").map((e) => ({
				name: e.name.replace(location.origin, ""),
				encoded: e.encodedBodySize,
				transfer: e.transferSize,
				initiator: e.initiatorType,
			}));
			const sum = (rows, key) => rows.reduce((s, r) => s + (r[key] || 0), 0);
			const first = resources.filter((r) => r.name.startsWith("/atlas-first-light/baked-light.pmtiles"));
			const shipped = resources.filter((r) => r.name.includes("/atlas-map/") && r.name.includes("baked-light.pmtiles"));
			const map = resources.filter((r) => r.name.includes("pmtiles") || r.name.startsWith("/atlas-map/") || r.name.startsWith("/atlas-first-light/"));
			return {
				look: a.look,
				state: window.__atlasClock?.state,
				label: window.__atlasClock?.label,
				styleAt: a.styleAt,
				usefulAt: a.usefulAt,
				layer: (() => { try { return m.getLayer("first-light-shade") ? { visibility: m.getLayoutProperty("first-light-shade", "visibility"), opacity: m.getPaintProperty("first-light-shade", "raster-opacity") } : null; } catch { return null; } })(),
				first: { n: first.length, encoded: sum(first, "encoded"), transfer: sum(first, "transfer") },
				shipped: { n: shipped.length, encoded: sum(shipped, "encoded") },
				map: { n: map.length, encoded: sum(map, "encoded") },
				total: { n: resources.length, encoded: sum(resources, "encoded"), transfer: sum(resources, "transfer") },
			};
		});
		rows.push({ pass, case: c.key, ...info, errors: errors.slice(0, 4) });
		console.log(pass, c.key, JSON.stringify({ usefulAt: info.usefulAt, first: info.first, totalEncoded: info.total.encoded, mapEncoded: info.map.encoded }));
		await context.close();
	}
}

const median = (values) => {
	const sorted = [...values].sort((a, b) => a - b);
	return sorted[Math.floor(sorted.length / 2)];
};
const summary = {};
for (const c of cases) {
	const set = rows.filter((r) => r.case === c.key);
	summary[c.key] = {
		runs: set.length,
		usefulAt: median(set.map((r) => r.usefulAt)),
		styleAt: median(set.map((r) => r.styleAt)),
		totalEncoded: median(set.map((r) => r.total.encoded)),
		mapEncoded: median(set.map((r) => r.map.encoded)),
		firstEncoded: median(set.map((r) => r.first.encoded)),
		firstRequests: median(set.map((r) => r.first.n)),
		layer: set.map((r) => r.layer),
	};
}
const delta = (a, b) => ({
	usefulMs: summary[a].usefulAt - summary[b].usefulAt,
	totalBytes: summary[a].totalEncoded - summary[b].totalEncoded,
	mapBytes: summary[a].mapEncoded - summary[b].mapEncoded,
	firstBytes: summary[a].firstEncoded - summary[b].firstEncoded,
});
const payload = {
	base,
	date,
	method: {
		cache: "new browser context per run, CDP Network.setCacheDisabled",
		motion: "prefers-reduced-motion: reduce, so both looks open at the destination camera",
		start: "performance.now() at __atlasMap.usefulAt (handover), not Playwright wall time",
		bytes: "PerformanceResourceTiming encodedBodySize; total is every resource, map is pmtiles and /atlas-map/ + /atlas-first-light/",
		runs: 3,
	},
	summary,
	deltas: {
		noon: delta("noon-model", "noon-landscape"),
		golden: delta("golden-model", "golden-landscape"),
	},
	rows,
};
writeFileSync(`${out}/cold.json`, `${JSON.stringify(payload, null, 2)}\n`);
console.log(JSON.stringify({ summary, deltas: payload.deltas }, null, 1));
await browser.close();
