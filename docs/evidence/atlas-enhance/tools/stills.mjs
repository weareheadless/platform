#!/usr/bin/env node
/**
 * The stills, re-shot with a long settle. Kept separate from measure.mjs because the first run's
 * label set was still filling in when its baseline went up: on this box the glyph ranges can
 * take a minute, and a pair whose labels differ is not a pair.
 *
 *   xvfb-run -a node stills.mjs [base] [outDir]
 *
 * 60 s of quiet at every pose before the five states, then the baseline again to prove the pose
 * did not move. Crops are taken with the symbol layers hidden, so crispness and glow are judged
 * on geometry and not on which street names happened to be placed.
 */
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";
const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const sharp = createRequire("/home/admin/headless-platform/")("sharp");

const base = (process.argv[2] ?? "http://127.0.0.1:4347").replace(/\/$/, "");
const out = process.argv[3] ?? "/home/admin/atlas-live-check/enhance";
mkdirSync(`${out}/stills`, { recursive: true });
mkdirSync(`${out}/crops`, { recursive: true });
const TULUM = [-87.4636, 20.2116];
const HIDE = ".cw__rail,.cw__context,.cw__poi-card,.cw__places-card,.cw__bloom,.cw__stage-top,.cw__stage-tools,.ca-map__hud,.ca-inst{visibility:hidden!important}";
const STATES = [
	["none", { ss: false, bloom: false, grain: false }],
	["ss", { ss: true, bloom: false, grain: false }],
	["bloom", { ss: false, bloom: true, grain: false }],
	["grain", { ss: false, bloom: false, grain: true }],
	["all", { ss: true, bloom: true, grain: true }],
];
const FLAGS = ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--disable-dev-shm-usage", "--disable-background-timer-throttling", "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows", "--disable-features=CalculateNativeWinOcclusion"];
const browser = await chromium.launch({ headless: false, args: FLAGS });
const report = { base, when: new Date().toISOString(), settle: 60000, notes: [], labels: [] };

const inflight = new Set();
const setState = async (page, state) => {
	await page.evaluate((s) => window.__atlasEnhance.set(s), state);
	await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
	await page.waitForTimeout(600);
};

for (const [label, viewport, dpr, clip] of [
	["desktop", { width: 1440, height: 900 }, 1, null],
	["phone", { width: 390, height: 844 }, 2, { x: 0, y: 0, width: 390, height: 700 }],
]) {
	const context = await browser.newContext({ viewport, deviceScaleFactor: dpr, isMobile: false });
	const page = await context.newPage();
	page.on("request", (r) => {
		if (/\/(glyphs|sprites?)\//.test(r.url())) inflight.add(r);
	});
	const done = (r) => inflight.delete(r);
	page.on("requestfinished", done);
	page.on("requestfailed", done);
	await page.goto(`${base}/explore?city=tulum&enhance=none`, { waitUntil: "domcontentloaded", timeout: 300000 });
	await page.waitForFunction(() => window.__atlasMap?.enhance, null, { timeout: 420000 });
	await page.addStyleTag({ content: HIDE });
	await page.waitForFunction(() => !window.__atlasMap.raw.isMoving(), null, { timeout: 300000 });
	for (const [zoomName, zoom, pitch] of [
		["z15", 15, 52],
		["z16.3", 16.3, 60],
		["z17.5", 17.5, 55],
	]) {
		await page.evaluate(({ zoom, pitch }) => window.__atlasMap.raw.jumpTo({ center: [-87.4636, 20.2116], zoom, pitch, bearing: 0 }), { zoom, pitch });
		await page.waitForFunction(() => window.__atlasMap.raw.areTilesLoaded(), null, { timeout: 180000 }).catch(() => {});
		// 60 s, and a glyph request resetting the clock while it runs.
		let waited = 0;
		let last = inflight.size;
		while (waited < 60000) {
			await page.waitForTimeout(5000);
			waited += 5000;
			if (inflight.size !== last) {
				last = inflight.size;
				waited = 0;
			}
		}
		for (const [stateName, state] of STATES) {
			await setState(page, state);
			await page.screenshot({ path: `${out}/stills/${label}-${zoomName}-${stateName}.png`, clip: clip ?? undefined });
		}
		const count = await page.evaluate(() => {
			const m = window.__atlasMap.raw;
			return { roadNames: m.queryRenderedFeatures({ layers: ["road-names"] }).length, places: m.queryRenderedFeatures({ layers: ["places"] }).length };
		});
		report.labels.push({ viewport: label, pose: zoomName, ...count });
		await setState(page, { ss: false, bloom: false, grain: false });
		await page.screenshot({ path: `${out}/stills/${label}-${zoomName}-none-again.png`, clip: clip ?? undefined });
		const raw = async (file) => (await sharp(file).raw().toBuffer({ resolveWithObject: true })).data;
		const a = await raw(`${out}/stills/${label}-${zoomName}-none.png`);
		const b = await raw(`${out}/stills/${label}-${zoomName}-none-again.png`);
		report.notes.push(`${label} ${zoomName}: baseline reproduces after the run: ${a.length === b.length && Buffer.compare(a, b) === 0}`);
		console.log(`${label} ${zoomName} done`);
	}

	// Crops for the crop sheet, with the symbols out of the way: the pair is about crispness and
	// glow on geometry, and label density is a separate, stated effect of the ratio.
	if (label === "desktop") {
		const symbolLayers = await page.evaluate(() =>
			window.__atlasMap.raw
				.getStyle()
				.layers.filter((l) => l.type === "symbol")
				.map((l) => l.id),
		);
		await page.evaluate((ids) => {
			const m = window.__atlasMap.raw;
			for (const id of ids) m.setLayoutProperty(id, "visibility", "none");
		}, symbolLayers);
		await page.evaluate(() => window.__atlasMap.raw.jumpTo({ center: [-87.4636, 20.2116], zoom: 16.3, pitch: 60, bearing: 0 }));
		await page.waitForTimeout(8000);
		for (const [stateName, state] of STATES) {
			await setState(page, state);
			await page.screenshot({ path: `${out}/stills/crop-source-${stateName}.png` });
		}
		await page.evaluate((ids) => {
			const m = window.__atlasMap.raw;
			for (const id of ids) m.setLayoutProperty(id, "visibility", "visible");
		}, symbolLayers);
	}
	await context.close();
}

// 1:1 crop pairs from the symbol-free source frames.
const CROPS = [
	["roofs", { left: 180, top: 610, width: 480, height: 260 }],
	["edge", { left: 900, top: 300, width: 480, height: 260 }],
];
const pair = async (regionName, region, lever) => {
	const left = await sharp(`${out}/stills/crop-source-none.png`).extract(region).toBuffer();
	const right = await sharp(`${out}/stills/crop-source-${lever}.png`).extract(region).toBuffer();
	const { width, height } = region;
	const gap = 8;
	const head = 34;
	await sharp({ create: { width: width * 2 + gap, height: head + height, channels: 3, background: "#f4f1ea" } })
		.composite([
			{
				input: Buffer.from(`<svg width="${width * 2 + gap}" height="${head}" xmlns="http://www.w3.org/2000/svg"><rect width="100%" height="100%" fill="#f4f1ea"/><text x="6" y="14" font-family="DejaVu Sans Mono" font-size="11" fill="#1c1c1a">left: none</text><text x="${width + gap + 6}" y="14" font-family="DejaVu Sans Mono" font-size="11" fill="#1c1c1a">right: ${lever}</text><text x="6" y="28" font-family="DejaVu Sans Mono" font-size="9" fill="#6b6b64">1:1 crop, ${width}x${height}, desktop z16.3, symbols hidden so the difference is geometry</text></svg>`),
				left: 0,
				top: 0,
			},
			{ input: left, left: 0, top: head },
			{ input: right, left: width + gap, top: head },
		])
		.png()
		.toFile(`${out}/crops/${regionName}-${lever}.png`);
	console.log(`crop ${regionName}-${lever}`);
};
for (const [name, region] of CROPS) for (const lever of ["ss", "bloom", "grain", "all"]) await pair(name, region, lever);

writeFileSync(`${out}/stills.json`, `${JSON.stringify(report, null, 1)}\n`);
await browser.close();
