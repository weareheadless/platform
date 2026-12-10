#!/usr/bin/env node
/**
 * Capture the Atlas looks at the same three cameras, 1440 x 1000, headed Chromium under Xvfb
 * with software WebGL. One cold context per camera, so the network number is cold.
 *
 *   xvfb-run -a node scripts/atlas-looks-capture.mjs --tag control --out docs/evidence/atlas-looks
 *   xvfb-run -a node scripts/atlas-looks-capture.mjs --look c --tag c --out docs/evidence/atlas-looks
 *
 * The city camera is the app's own landing camera (whatever the look frames); `--city-camera`
 * overrides it for a like-for-like pixel comparison. Area and home are the workspace constants
 * (z15.2/54 and z16.4/56), reached through the app's own links.
 *
 * Also measures the roof pixels the way the roof instruction asks: the brightest 12% of the
 * map area (the reading card and the nav are excluded), median RGB and the chroma spread.
 */
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire as cr } from "node:module";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const sharp = cr("/home/admin/headless-platform/")("sharp");

const args = Object.fromEntries(
	process.argv.slice(2).reduce((pairs, value, index, list) => {
		if (value.startsWith("--")) pairs.push([value.slice(2), list[index + 1]?.startsWith("--") ? "1" : list[index + 1] ?? "1"]);
		return pairs;
	}, []),
);
const base = (args.base ?? "http://localhost:4336").replace(/\/$/, "");
const look = args.look ?? "";
const tag = args.tag ?? (look || "control");
const out = args.out ?? "/home/admin/hp-atlas-living/docs/evidence/atlas-looks";
const rawDir = args.raw ?? `/home/admin/.cache/opencode-tmp/atlas-looks/raw-${tag}`;
mkdirSync(out, { recursive: true });
mkdirSync(rawDir, { recursive: true });
const query = look ? `&look=${look}` : "";
const cityCamera = args["city-camera"] ?? "";

const launch = () => chromium.launch({ headless: false, args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader"] });

const settle = async (page) => {
	await page.waitForFunction(() => document.querySelector(".cw .ca-map.is-live"), null, { timeout: 180000 });
	await page.waitForFunction(() => window.__atlasMap && !window.__atlasMap.raw.isMoving(), null, { timeout: 90000 });
	await page.waitForTimeout(1400);
	await page.evaluate(async () => {
		const map = window.__atlasMap.raw;
		map.resize();
		map.triggerRepaint();
		await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
	});
	await page.waitForTimeout(300);
};

const camera = (page) =>
	page.evaluate(() => {
		const map = window.__atlasMap.raw;
		return {
			zoom: +map.getZoom().toFixed(3),
			pitch: +map.getPitch().toFixed(2),
			bearing: +map.getBearing().toFixed(2),
			center: map.getCenter().toArray().map((v) => +v.toFixed(6)),
			canvas: { w: map.getCanvas().clientWidth, h: map.getCanvas().clientHeight },
		};
	});

const network = (page) =>
	page.evaluate(() => {
		const entries = performance.getEntriesByType("resource");
		const map = entries.filter((entry) => entry.name.includes("/atlas-map/"));
		const sum = (list) => list.reduce((total, entry) => total + (entry.transferSize || 0), 0);
		return { mapRequests: map.length, mapBytes: sum(map), requests: entries.length, bytes: sum(entries) };
	});

const roofs = async (file) => {
	const image = sharp(file);
	const meta = await image.metadata();
	// Left of the record sheet and right of the reading rail; the clean shot has no overlays,
	// so this is map all the way down.
	const { data, info } = await sharp(file).extract({ left: 400, top: 67, width: 630, height: meta.height - 67 }).raw().toBuffer({ resolveWithObject: true });
	const pixels = info.width * info.height;
	const lum = new Float32Array(pixels);
	for (let i = 0; i < pixels; i += 1) {
		const o = i * info.channels;
		lum[i] = 0.2126 * data[o] + 0.7152 * data[o + 1] + 0.0722 * data[o + 2];
	}
	const sorted = Float32Array.from(lum).sort();
	const cut = sorted[Math.floor(pixels * 0.88)];
	const rows = [];
	for (let i = 0; i < pixels; i += 1) if (lum[i] >= cut) rows.push(i);
	const med = (channel) => {
		const values = rows.map((i) => data[i * info.channels + channel]).sort((a, b) => a - b);
		return values[Math.floor(values.length / 2)];
	};
	const r = med(0);
	const g = med(1);
	const b = med(2);
	const mean = rows.reduce((total, i) => total + lum[i], 0) / rows.length;
	return {
		sample: rows.length,
		median: [r, g, b],
		spread: Math.max(r, g, b) - Math.min(r, g, b),
		meanLuminance: +mean.toFixed(1),
	};
};

const shot = async (name, path, options = {}) => {
	// A fresh browser per shot: a shared browser keeps an HTTP cache across contexts, and the
	// network number must be cold.
	const browser = await launch();
	const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1, reducedMotion: "no-preference" });
	const page = await context.newPage();
	const errors = [];
	page.on("pageerror", (error) => errors.push(String(error).slice(0, 300)));
	page.on("console", (message) => {
		if (message.type() === "error" && !message.text().includes("404")) errors.push(message.text().slice(0, 300));
	});
	await page.goto(`${base}${path}${query}`, { waitUntil: "networkidle", timeout: 180000 });
	await settle(page);
	if (options.home) {
		await page.locator(`[data-row][data-slug="${options.home}"] a`).click();
		await page.waitForFunction(() => !window.__atlasMap.raw.isMoving(), null, { timeout: 30000 });
		await page.waitForTimeout(1200);
	}
	if (options.camera) {
		await page.evaluate((camera) => {
			const map = window.__atlasMap.raw;
			map.jumpTo(camera);
		}, options.camera);
		await page.waitForFunction(() => !window.__atlasMap.raw.isMoving(), null, { timeout: 30000 });
		await page.waitForTimeout(1800);
	}
	const jpg = `${rawDir}/${name}.jpg`;
	await page.screenshot({ path: jpg, type: "jpeg", quality: 90 });
	await sharp(jpg).toFile(`${out}/${name}.jpg`);
	// The same frame with the UI overlays hidden: the diff and the roof sample measure map
	// pixels only, never the card, the sheet or a floating listing card.
	await page.addStyleTag({ content: ".cw__rail,.cw__context,.cw__poi-card,.cw__places-card,.cw__bloom,.ca-map__hud,.ca-inst{visibility:hidden!important}" });
	await page.waitForTimeout(500);
	const png = `${rawDir}/${name}-map.png`;
	await page.screenshot({ path: png, type: "png" });
	const state = { name, path, camera: await camera(page), network: await network(page), roofs: await roofs(png), errors };
	writeFileSync(`${rawDir}/${name}.json`, JSON.stringify(state, null, 1));
	console.log(name.padEnd(16), JSON.stringify(state.camera), `map ${state.network.mapRequests} req / ${Math.round(state.network.mapBytes / 1024)} KB`, `roofs ${state.roofs.median} spread ${state.roofs.spread} L ${state.roofs.meanLuminance}`, errors.length ? errors : "");
	await context.close();
	await browser.close();
	return state;
};

const states = [];
states.push(await shot(`city-${tag}`, "/explore?city=tulum"));
states.push(await shot(`area-${tag}`, "/explore?city=tulum&hood=aldea%20zama"));
states.push(await shot(`home-${tag}`, "/explore?city=tulum&hood=aldea%20zama", { home: "the-curve" }));
if (cityCamera) {
	const [lng, lat, zoom, pitch, bearing] = cityCamera.split(",").map(Number);
	states.push(await shot(`city-${tag}-bcam`, "/explore?city=tulum", { camera: { center: [lng, lat], zoom, pitch, bearing } }));
}
writeFileSync(`${rawDir}/captures.json`, JSON.stringify(states, null, 1));
