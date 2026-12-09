#!/usr/bin/env node
/**
 * Phase 0 evidence: the real cold-load waterfall, the reveal timeline and the opening camera
 * for the Atlas workspace, measured in a browser rather than inferred from the code.
 *
 *   node scripts/immersive-baseline.mjs [baseUrl] [outDir]
 *
 * A fresh browser context (empty HTTP cache) at 1440x1000 with software WebGL. Every number
 * is written to `<outDir>/baseline.json`; the filmstrip frames are written beside it. This is
 * a lab profile on a shared machine: timings are a floor for real hardware, never a claim
 * about a device.
 */
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");

const base = (process.argv[2] ?? "http://localhost:4336").replace(/\/$/, "");
const outDir = process.argv[3] ?? "/home/admin/hp-atlas-living/docs/evidence/immersive-phase1/baseline";
mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch({ args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader"] });
const context = await browser.newContext({
	viewport: { width: 1440, height: 1000 },
	deviceScaleFactor: 1,
	reducedMotion: "no-preference",
});
const page = await context.newPage();
const consoleErrors = [];
page.on("pageerror", (error) => consoleErrors.push(String(error).slice(0, 300)));
page.on("console", (message) => {
	if (message.type() === "error") consoleErrors.push(message.text().slice(0, 300));
});

const url = `${base}/explore?city=tulum`;
const startedAt = Date.now();
await page.goto(url, { waitUntil: "domcontentloaded", timeout: 120000 });

/** What the page can say about itself at this instant. */
const probe = () =>
	page.evaluate(() => {
		const mapRoot = document.querySelector(".cw .ca-map");
		const still = document.querySelector(".cw .ca-map__still");
		const mount = document.querySelector(".cw .ca-map__mount");
		const api = window.__atlasMap;
		const map = api?.raw ?? null;
		const style = still ? getComputedStyle(still) : null;
		const mountStyle = mount ? getComputedStyle(mount) : null;
		return {
			now: Math.round(performance.now()),
			live: Boolean(mapRoot?.classList.contains("is-live")),
			stillOnly: Boolean(mapRoot?.classList.contains("is-still-only")),
			hasMap: Boolean(map),
			liveAt: api?.liveAt ?? null,
			styleLoaded: map ? map.isStyleLoaded() : null,
			basemapLoaded: map ? map.isSourceLoaded("basemap") : null,
			landcoverLoaded: map ? (map.getSource("landcover") ? map.isSourceLoaded("landcover") : null) : null,
			tilesLoaded: map ? map.areTilesLoaded() : null,
			loaded: map ? map.loaded() : null,
			zoom: map ? +map.getZoom().toFixed(2) : null,
			pitch: map ? +map.getPitch().toFixed(1) : null,
			center: map ? map.getCenter().toArray().map((n) => +n.toFixed(5)) : null,
			padding: map ? map.getPadding() : null,
			stillOpacity: style ? Number(style.opacity) : null,
			mountOpacity: mountStyle ? Number(mountStyle.opacity) : null,
			canvas: Boolean(document.querySelector(".cw .maplibregl-canvas")),
			renders: api?.renders ? api.renders() : null,
		};
	});

const timeline = [];
const frames = [];
const intervals = 22; // 0.5 s × 22 = 11 s
for (let index = 0; index < intervals; index += 1) {
	const before = Date.now();
	const state = await probe();
	const shot = join(outDir, `frame-${String(index).padStart(2, "0")}-${String(Date.now() - startedAt).padStart(5, "0")}ms.jpg`);
	await page.screenshot({ path: shot, type: "jpeg", quality: 82 });
	const after = Date.now();
	timeline.push({ ...state, at: before - startedAt, shotAt: after - startedAt });
	frames.push({ index, file: shot, at: after - startedAt });
	const elapsed = after - before;
	if (elapsed < 500) await page.waitForTimeout(500 - elapsed);
}

// The resource waterfall, from the browser's own performance timeline.
const resources = await page.evaluate(() =>
	performance.getEntriesByType("resource").map((entry) => ({
		name: entry.name,
		initiator: entry.initiatorType,
		start: Math.round(entry.startTime),
		duration: Math.round(entry.duration),
		transfer: entry.transferSize,
		encoded: entry.encodedBodySize,
		decoded: entry.decodedBodySize,
	})),
);
const navigation = await page.evaluate(() => {
	const entry = performance.getEntriesByType("navigation")[0];
	return entry
		? {
				ttfb: Math.round(entry.responseStart),
				domContentLoaded: Math.round(entry.domContentLoadedEventEnd),
				load: Math.round(entry.loadEventEnd),
				transfer: entry.transferSize,
				decoded: entry.decodedBodySize,
			}
		: null;
});

// Settled camera and the opening framing of the selected home, measured from the live map.
const settled = await page.evaluate(() => {
	const api = window.__atlasMap;
	const map = api?.raw;
	if (!map) return null;
	const data = JSON.parse(document.querySelector("[data-workspace-data]").textContent);
	const selected = data.cards.find((card) => card.slug === document.querySelector(".cw").dataset.dev) ?? null;
	const canvas = map.getCanvas();
	const padding = map.getPadding();
	const stage = document.querySelector(".cw__stage").getBoundingClientRect();
	const rail = document.querySelector(".cw__rail").getBoundingClientRect();
	const pane = document.querySelector(".cw__context").getBoundingClientRect();
	const point = selected && selected.lng !== null ? map.project([selected.lng, selected.lat]) : null;
	return {
		camera: { zoom: +map.getZoom().toFixed(2), pitch: +map.getPitch().toFixed(1), bearing: map.getBearing(), center: map.getCenter().toArray() },
		bounds: data.bounds,
		center: data.center,
		padding,
		canvas: { width: canvas.clientWidth, height: canvas.clientHeight },
		panels: { rail: Math.round(rail.width), pane: Math.round(pane.width) },
		stage: { width: Math.round(stage.width), height: Math.round(stage.height) },
		safe: { width: canvas.clientWidth - padding.left - padding.right, share: +((canvas.clientWidth - padding.left - padding.right) / canvas.clientWidth).toFixed(3) },
		selected: selected ? { slug: selected.slug, lng: selected.lng, lat: selected.lat, projected: point ? { x: Math.round(point.x), y: Math.round(point.y) } : null } : null,
		layers: api.layers,
		counts: api.counts,
		hoods: data.hoodPoints,
		zoomLimit: { max: map.getMaxZoom(), min: map.getMinZoom() },
	};
});

// When the reveal happened relative to the marks we can see.
const liveState = timeline.find((row) => row.live);
const firstMap = timeline.find((row) => row.hasMap);
const firstTiles = timeline.find((row) => row.tilesLoaded === true);
const firstStyle = timeline.find((row) => row.styleLoaded === true);
const firstBasemap = timeline.find((row) => row.basemapLoaded === true);

const mapResources = resources.filter((entry) => /\/atlas-map\//.test(entry.name));
const byType = {};
for (const entry of resources) {
	const key = entry.initiator === "img" ? "image" : entry.initiator || "other";
	byType[key] = byType[key] ?? { count: 0, transfer: 0 };
	byType[key].count += 1;
	byType[key].transfer += entry.transfer;
}

const report = {
	url,
	environment: {
		viewport: "1440x1000",
		dpr: 1,
		webgl: "software (SwiftShader)",
		browser: browser.version(),
		server: base,
		cache: "fresh context, empty HTTP cache",
		measuredAt: new Date().toISOString(),
	},
	navigation,
	totals: {
		requests: resources.length,
		transfer: resources.reduce((sum, entry) => sum + entry.transfer, 0),
		mapRequests: mapResources.length,
		mapTransfer: mapResources.reduce((sum, entry) => sum + entry.transfer, 0),
		byType,
	},
	marks: {
		firstMap: firstMap?.now ?? null,
		styleLoaded: firstStyle?.now ?? null,
		basemapLoaded: firstBasemap?.now ?? null,
		tilesLoaded: firstTiles?.now ?? null,
		live: liveState?.now ?? null,
		liveAt: liveState?.liveAt ?? null,
	},
	timeline,
	resources,
	mapResources,
	settled,
	consoleErrors,
};

writeFileSync(join(outDir, "baseline.json"), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify({ totals: report.totals, marks: report.marks, settled: report.settled?.camera, errors: consoleErrors }, null, 2));
console.log(`filmstrip: ${frames.length} frames in ${outDir}`);

await browser.close();
