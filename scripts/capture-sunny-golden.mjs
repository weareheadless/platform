#!/usr/bin/env node
/**
 * The golden stills: 07:10, 17:20 and 18:10 at the clock pose, against noon. The clock may warm
 * the day toward these hours; it may not cool it or make it read as night.
 *
 *   xvfb-run -a node scripts/capture-sunny-golden.mjs [base] [date]
 */
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const base = (process.argv[2] ?? "http://127.0.0.1:4348").replace(/\/$/, "");
const date = (process.argv[3] ?? "2026-12-12").replace(/\//g, "-");
const out = "/home/admin/hp-atlas-living-light/docs/evidence/atlas-first-light/sunny-day";
const HIDE = ".cw__rail,.cw__context,.cw__poi-card,.cw__places-card,.cw__bloom,.ca-map__hud,.ca-inst,.cw__trail,.cw__stage-note,.cw__stage-height,.cw__stage-tool,.cw__stage-bar,.cw__note,.maplibregl-ctrl-scale";
mkdirSync(out, { recursive: true });

const readRgb = (path) => execFileSync("convert", [path, "-depth", "8", "rgb:-"], { maxBuffer: 96 * 1024 * 1024 });
const linear = (v) => {
	const c = v / 255;
	return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const lab = (r, g, b) => {
	const R = linear(r), G = linear(g), B = linear(b);
	let x = (R * 0.4124 + G * 0.3576 + B * 0.1805) / 0.95047;
	let y = R * 0.2126 + G * 0.7152 + B * 0.0722;
	let z = (R * 0.0193 + G * 0.1192 + B * 0.9505) / 1.08883;
	const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
	x = f(x); y = f(y); z = f(z);
	const L = 116 * y - 16;
	const a = 500 * (x - y);
	const bb = 200 * (y - z);
	return { L, C: Math.hypot(a, bb), H: ((Math.atan2(bb, a) * 180) / Math.PI + 360) % 360 };
};
function frame(path) {
	const raw = readRgb(path);
	const width = 1440;
	const height = Math.floor(raw.length / (3 * width));
	const rows = [];
	for (let y = 0; y < height; y += 3) {
		for (let x = 0; x < width; x += 3) {
			const i = (y * width + x) * 3;
			rows.push(lab(raw[i], raw[i + 1], raw[i + 2]));
		}
	}
	let sx = 0, sy = 0, n = 0;
	for (const row of rows) {
		if (row.C < 4) continue;
		const r = (row.H * Math.PI) / 180;
		sx += Math.cos(r); sy += Math.sin(r); n += 1;
	}
	const hue = n ? +(((Math.atan2(sy, sx) * 180) / Math.PI + 360) % 360).toFixed(1) : null;
	return {
		n: rows.length,
		lumaMean: +(rows.reduce((s, r) => s + r.L, 0) / rows.length).toFixed(2),
		chromaMean: +(rows.reduce((s, r) => s + r.C, 0) / rows.length).toFixed(2),
		hueMean: hue,
		under20: +((rows.filter((r) => r.L < 20).length / rows.length) * 100).toFixed(1),
	};
}

const browser = await chromium.launch({ headless: false, args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader"] });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const page = await context.newPage();
page.setDefaultTimeout(180000);
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 240)));
page.on("console", (m) => { if (m.type() === "error") errors.push(`console ${m.text().slice(0, 200)}`); });

const times = ["07:10", "17:20", "18:10"];
const frames = [];
for (const time of times) {
	const url = `${base}/explore?city=tulum&hood=aldea%20zama&t=${time}&date=${date}`;
	await page.goto(url, { waitUntil: "domcontentloaded", timeout: 180000 });
	await page.waitForFunction(() => Boolean(window.__atlasMap?.usefulAt), null, { timeout: 180000 });
	await page.waitForFunction(() => !window.__atlasMap.raw.isMoving(), null, { timeout: 120000 }).catch(() => {});
	await page.waitForTimeout(1800);
	await page.evaluate((css) => {
		const style = document.createElement("style");
		style.textContent = `${css}{visibility:hidden!important}`;
		document.head.append(style);
		const m = window.__atlasMap.raw;
		m.setMaxZoom(18);
		m.jumpTo({ center: [-87.4619, 20.1986], zoom: 16.3, pitch: 70, bearing: 100.68 });
	}, HIDE);
	await page.waitForTimeout(3200);
	const file = `golden-${time.replace(":", "-")}.jpg`;
	await page.locator(".ca-map").first().screenshot({ path: `${out}/${file}`, type: "jpeg", quality: 93, timeout: 120000 });
	const clock = await page.evaluate(() => window.__atlasClock);
	frames.push({ time, file, clock, frame: frame(`${out}/${file}`) });
	console.log(time, JSON.stringify(frames.at(-1).frame));
	writeFileSync(`${out}/golden.json`, `${JSON.stringify({ base, date, when: new Date().toISOString(), frames, errors: [...new Set(errors)].slice(0, 8) }, null, 2)}\n`);
}
const noonPath = `${out}/z16.3-12-30-after.jpg`;
const noon = frame(noonPath);
const result = { base, date, when: new Date().toISOString(), noon: { file: "z16.3-12-30-after.jpg", ...noon }, frames, errors: [...new Set(errors)].slice(0, 8) };
for (const row of result.frames) {
	row.hueShift = row.frame.hueMean === null || noon.hueMean === null ? null : +(row.frame.hueMean - noon.hueMean).toFixed(1);
	row.lumaVsNoon = +(row.frame.lumaMean - noon.lumaMean).toFixed(2);
}
writeFileSync(`${out}/golden.json`, `${JSON.stringify(result, null, 2)}\n`);
console.log(JSON.stringify({ noon, golden: result.frames.map((f) => ({ time: f.time, ...f.frame, hueShift: f.hueShift, lumaVsNoon: f.lumaVsNoon })), errors: result.errors }, null, 1));
await browser.close();
