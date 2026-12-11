#!/usr/bin/env node
/**
 * Final calibration of the two strength numbers, at one pose, with a settled frame.
 * Reports mean shift, block percentiles, roof L* and the grain modulation, and writes a 1:1
 * crop pair for each candidate so the number and the eye can disagree in public.
 */
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const sharp = createRequire("/home/admin/headless-platform/")("sharp");
const base = (process.argv[2] ?? "http://127.0.0.1:4347").replace(/\/$/, "");
const out = "/home/admin/atlas-live-check/enhance/tune";
mkdirSync(out, { recursive: true });
const FLAGS = ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--disable-dev-shm-usage", "--disable-background-timer-throttling", "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows", "--disable-features=CalculateNativeWinOcclusion"];
const browser = await chromium.launch({ headless: false, args: FLAGS });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const page = await context.newPage();
await page.goto(`${base}/explore?city=tulum&enhance=none`, { waitUntil: "domcontentloaded", timeout: 240000 });
await page.waitForFunction(() => window.__atlasMap?.enhance, null, { timeout: 420000 });
await page.addStyleTag({ content: ".cw__rail,.cw__context,.cw__stage-top,.cw__stage-tools,.ca-map__hud,.ca-inst{visibility:hidden!important}" });
await page.evaluate(() => window.__atlasMap.raw.jumpTo({ center: [-87.4636, 20.2116], zoom: 16.3, pitch: 60, bearing: 0 }));
await page.waitForTimeout(2000);

const stable = async (tries = 6) => {
	let previous = null;
	for (let i = 0; i < tries; i += 1) {
		const before = await page.evaluate(() => window.__atlasRenders ?? 0);
		await page.waitForTimeout(2500);
		const after = await page.evaluate(() => window.__atlasRenders ?? 0);
		const shot = await page.screenshot();
		if (before === after && previous && previous.equals(shot)) return shot;
		previous = shot;
	}
	return previous;
};
await stable();

const MAP_TOP = 70;
const stats = async (buf) => {
	const { data, info } = await sharp(buf).raw().toBuffer({ resolveWithObject: true });
	const { width, height, channels } = info;
	const lum = new Float32Array(width * height);
	for (let i = 0, p = 0; i < data.length; i += channels, p++) lum[p] = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
	let sum = 0, near = 0, clipped = 0, n = 0;
	for (let y = MAP_TOP; y < height; y++) for (let x = 0; x < width; x++) {
		const l = lum[y * width + x]; sum += l; n++;
		if (l >= 250) near++;
		if (l >= 254.5) clipped++;
	}
	const blocks = [];
	for (let by = MAP_TOP; by + 4 <= height; by += 4) for (let bx = 0; bx + 4 <= width; bx += 4) {
		let s = 0;
		for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) s += lum[(by + j) * width + bx + i];
		blocks.push(s / 16 / 255);
	}
	blocks.sort((a, b) => a - b);
	const q = (p) => +blocks[Math.min(blocks.length - 1, Math.floor(blocks.length * p))].toFixed(3);
	let patchMin = Infinity, patchMean = 0, patches = 0;
	for (let y = MAP_TOP; y + 40 <= height; y += 20) for (let x = 0; x + 40 <= width; x += 20) {
		let s = 0, s2 = 0;
		for (let j = 0; j < 40; j++) for (let i = 0; i < 40; i++) { const v = lum[(y + j) * width + x + i]; s += v; s2 += v * v; }
		const m = s / 1600;
		const sd = Math.sqrt(Math.max(0, s2 / 1600 - m * m));
		patchMin = Math.min(patchMin, sd); patchMean += sd; patches++;
	}
	const LAB = (r, g, b) => {
		const f = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
		const y = 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
		return y * 903.3 <= 8 ? y * 903.3 : 116 * Math.cbrt(y) - 16;
	};
	const ls = [];
	for (let i = 0, p = 0; i < data.length; i += channels, p++) {
		const r = data[i], g = data[i + 1], b = data[i + 2];
		if (Math.max(r, g, b) - Math.min(r, g, b) > 12 || lum[p] < 210) continue;
		ls.push(LAB(r, g, b));
	}
	ls.sort((a, b) => a - b);
	return {
		mean: +(sum / n).toFixed(2), nearWhite: +((near / n) * 100).toFixed(2), clipped: +((clipped / n) * 100).toFixed(3),
		p99: q(0.99), max: q(0.999),
		patchMin: +patchMin.toFixed(2), patchMean: +(patchMean / patches).toFixed(2),
		roofL99: ls.length ? +ls[Math.floor(ls.length * 0.99)].toFixed(1) : null,
	};
};

const CROP = { left: 600, top: 480, width: 480, height: 300 };
const results = [];
const run = async (name, cfg) => {
	if (cfg) await page.evaluate((c) => window.__atlasEnhance.set(c), cfg);
	await page.waitForTimeout(1200);
	const buf = await stable(3);
	const s = await stats(buf);
	const file = `${out}/final-${name}.png`;
	await sharp(buf).toFile(file);
	const crop = await sharp(buf).extract(CROP).toBuffer();
	await sharp(crop).toFile(`${out}/final-${name}-crop.png`);
	console.log(name.padEnd(18), JSON.stringify(s));
	results.push({ name, ...s, crop: `${out}/final-${name}-crop.png` });
};

await run("none", { ss: false, bloom: false, grain: false });
await run("bloom-a", { grain: false, bloom: true, bloomThreshold: 0.78, bloomStrength: 0.1, bloomDownscale: 4 });
await run("bloom-b", { bloom: true, bloomThreshold: 0.78, bloomStrength: 0.18, bloomDownscale: 8 });
await run("bloom-c", { bloom: true, bloomThreshold: 0.74, bloomStrength: 0.08, bloomDownscale: 6 });
// 1:1 compare sheet: none | grain | bloom(0.4) | bloom(0.65), cropped
const files = ["none", "bloom-a", "bloom-b", "bloom-c"].map((n) => `${out}/final-${n}-crop.png`);
const { width, height } = CROP;
const gap = 6;
const parts = [];
for (const [i, f] of files.entries()) parts.push({ input: await sharp(f).toBuffer(), left: i * (width + gap), top: 24 });
await sharp({ create: { width: files.length * (width + gap), height: height + 24, channels: 3, background: "#f4f1ea" } })
	.composite([
		{ input: Buffer.from(`<svg width="${files.length * (width + gap)}" height="24" xmlns="http://www.w3.org/2000/svg"><rect width="100%" height="100%" fill="#f4f1ea"/><text x="6" y="16" font-family="DejaVu Sans Mono" font-size="11" fill="#1c1c1a">1:1 crops - none | t.78 s.10 d4 | t.78 s.18 d8 | t.74 s.08 d6</text></svg>`), left: 0, top: 0 },
		...parts,
	])
	.png()
	.toFile(`${out}/final-compare.png`);
console.log("wrote", `${out}/final-compare.png`);
await browser.close();
