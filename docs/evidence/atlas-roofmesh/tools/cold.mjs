#!/usr/bin/env node
/**
 * What one cold viewing costs, with the mesh and with its bytes aborted.
 *
 *   xvfb-run -a node cold.mjs [base] [runs]
 *
 * For each run: fresh context, /explore, click Tulum, wait for atlas:city-settled.
 * Reports the film's own marks (intent -> handover -> settled) and the bytes the browser
 * actually received (CDP encodedDataLength), split by asset.
 */
import { createRequire } from "node:module";
import { writeFileSync } from "node:fs";
const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");

const base = (process.argv[2] ?? "http://127.0.0.1:4341").replace(/\/$/, "");
const runs = Number(process.argv[3] ?? 6);
const out = "/home/admin/atlas-live-check/roofmesh-app";
const browser = await chromium.launch({
	headless: false,
	args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--disable-dev-shm-usage"],
});

const classOf = (url) => {
	if (url.includes("roofmesh.bin")) return "roofmesh.bin";
	if (url.includes("heights.pmtiles")) return "heights.pmtiles";
	if (url.includes("basemap.pmtiles")) return "basemap.pmtiles";
	if (url.includes("roads.pmtiles")) return "roads.pmtiles";
	if (url.includes("landcover.pmtiles")) return "landcover.pmtiles";
	if (url.includes("baked-light")) return "baked-light.pmtiles";
	if (/\.(js|mjs)(\?|$)/.test(url)) return "js";
	if (/\.css(\?|$)/.test(url)) return "css";
	if (url.includes("/_image")) return "images";
	if (url.includes(".pbf")) return "glyphs";
	if (url.includes("sprites")) return "sprites";
	if (url.includes("/explore")) return "html";
	return "other";
};

const run = async (blockMesh) => {
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
	if (blockMesh) await context.route("**/roofmesh.bin", (route) => route.abort("failed"));
	const page = await context.newPage();
	const cdp = await context.newCDPSession(page);
	await cdp.send("Network.enable");
	const urls = new Map();
	const bytes = new Map();
	cdp.on("Network.requestWillBeSent", (e) => urls.set(e.requestId, e.request.url));
	cdp.on("Network.loadingFinished", (e) => {
		const url = urls.get(e.requestId) ?? "";
		bytes.set(url, (bytes.get(url) ?? 0) + e.encodedDataLength);
	});
	await page.goto(`${base}/explore`, { waitUntil: "domcontentloaded", timeout: 240000 });
	await page.waitForSelector("[data-entry-city]", { timeout: 120000 });
	await page.locator("[data-entry-city][data-city-name='Tulum']").first().click();
	await page
		.waitForFunction(() => performance.getEntriesByType("mark").some((e) => e.name === "atlas:city-settled"), null, { timeout: 240000 })
		.catch(() => {});
	await page.waitForFunction(
		() => {
			const a = window.__atlasMap;
			return Boolean(a) && a.descending !== true && !a.travelling?.() && !a.raw.isMoving();
		},
		null,
		{ timeout: 120000 },
	);
	// let the mesh finish the tiles the settled view asks for
	let last = -1;
	for (let i = 0; i < 24; i++) {
		const s = await page.evaluate(() => window.__atlasMap.roofmesh?.stats?.() ?? null);
		const v = s ? s.bytes + s.fetched + s.failures : -1;
		if (v === last) break;
		last = v;
		await page.waitForTimeout(250);
	}
	const marks = await page.evaluate(() => {
		const first = {};
		for (const e of performance.getEntriesByType("mark")) if (first[e.name] === undefined) first[e.name] = Math.round(e.startTime);
		return first;
	});
	const stats = await page.evaluate(() => window.__atlasMap.roofmesh?.stats?.() ?? null);
	const byClass = {};
	for (const [url, size] of bytes) {
		const c = classOf(url);
		byClass[c] = (byClass[c] ?? 0) + size;
	}
	await context.close();
	const m = (name) => marks[name] ?? null;
	return {
		blockMesh,
		intentToHandover: m("atlas:city-intent") !== null && m("atlas:handover") !== null ? m("atlas:handover") - m("atlas:city-intent") : null,
		intentToSettled: m("atlas:city-intent") !== null && m("atlas:city-settled") !== null ? m("atlas:city-settled") - m("atlas:city-intent") : null,
		descent: m("atlas:descent-start") !== null && m("atlas:city-settled") !== null ? m("atlas:city-settled") - m("atlas:descent-start") : null,
		totalBytes: [...bytes.values()].reduce((a, b) => a + b, 0),
		roofmeshBytes: byClass["roofmesh.bin"] ?? 0,
		byClass,
		stats,
	};
};

const pct = (values, p) => {
	const s = values.filter((v) => v !== null && v !== undefined).sort((a, b) => a - b);
	return s.length ? s[Math.min(s.length - 1, Math.max(0, Math.round((s.length - 1) * p)))] : null;
};
const summarize = (rows) => ({
	n: rows.length,
	handover: { p50: pct(rows.map((r) => r.intentToHandover), 0.5), p75: pct(rows.map((r) => r.intentToHandover), 0.75), max: Math.max(...rows.map((r) => r.intentToHandover)) },
	settled: { p50: pct(rows.map((r) => r.intentToSettled), 0.5), p75: pct(rows.map((r) => r.intentToSettled), 0.75) },
	totalBytes: { p50: pct(rows.map((r) => r.totalBytes), 0.5) },
	roofmeshBytes: { p50: pct(rows.map((r) => r.roofmeshBytes), 0.5), all: rows.map((r) => r.roofmeshBytes) },
});

const withMesh = [];
const without = [];
for (let i = 0; i < runs; i++) {
	const a = await run(false);
	withMesh.push(a);
	console.log(`mesh on  #${i + 1}: handover ${a.intentToHandover} ms, settled ${a.intentToSettled} ms, total ${a.totalBytes} B, mesh ${a.roofmeshBytes} B, stats ${JSON.stringify(a.stats)}`);
	const b = await run(true);
	without.push(b);
	console.log(`mesh off #${i + 1}: handover ${b.intentToHandover} ms, settled ${b.intentToSettled} ms, total ${b.totalBytes} B`);
}
const report = { base, runs, withMesh, without, summary: { withMesh: summarize(withMesh), without: summarize(without) } };
writeFileSync(`${out}/cold.json`, `${JSON.stringify(report, null, 1)}\n`);
console.log("SUMMARY", JSON.stringify(report.summary, null, 1));
await browser.close();
