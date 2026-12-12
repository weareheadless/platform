#!/usr/bin/env node
/**
 * Warm night: the current night (`before`) and the warm night (`after`) at the owner's area
 * camera and at the clock's z16.3 pose, for 19:00, 21:00, 23:00 and a full-moon 23:00.
 *
 *   xvfb-run -a node scripts/capture-warm-night.mjs [base] before|after
 *
 * The before run writes the land/sea masks; the after run measures on the same pixels. UI is on
 * for the area camera and hidden for the crop.
 */
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const base = (process.argv[2] ?? "http://127.0.0.1:4348").replace(/\/$/, "");
const tag = process.argv[3] === "after" ? "after" : "before";
const out = "/home/admin/hp-atlas-living-light/docs/evidence/atlas-first-light/warm-night";
const HIDE = ".cw__rail,.cw__context,.cw__poi-card,.cw__places-card,.cw__bloom,.ca-map__hud,.ca-inst,.cw__trail,.cw__stage-note,.cw__stage-height,.cw__stage-tool,.cw__stage-bar,.cw__note,.maplibregl-ctrl-scale";
const center = [-87.4619, 20.1986];
const cases = [
	{ key: "19-00", time: "19:00", date: "2026-12-12" },
	{ key: "21-00", time: "21:00", date: "2026-12-12" },
	{ key: "23-00", time: "23:00", date: "2026-12-12" },
	{ key: "full-moon-23-00", time: "23:00", date: "2026-12-24" },
];
const poses = ["area", "z16.3"];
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
	return { L, a, b: bb, C: Math.hypot(a, bb), H: (Math.atan2(bb, a) * 180) / Math.PI };
};
const hueMean = (rows) => {
	let sx = 0, sy = 0, n = 0;
	for (const row of rows) {
		if (row.C < 4) continue;
		const r = (row.H * Math.PI) / 180;
		sx += Math.cos(r); sy += Math.sin(r); n += 1;
	}
	if (!n) return null;
	const h = (Math.atan2(sy, sx) * 180) / Math.PI;
	return h < 0 ? h + 360 : h;
};
const pct = (sorted, q) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * q)))];

function metrics(path, mask) {
	const raw = readRgb(path);
	const width = 1440;
	const height = Math.floor(raw.length / (3 * width));
	const land = [], water = [];
	for (const [x, y] of mask.land) {
		if (y >= height) continue;
		const i = (y * width + x) * 3;
		land.push(lab(raw[i], raw[i + 1], raw[i + 2]));
	}
	for (const [x, y] of mask.water) {
		if (y >= height) continue;
		const i = (y * width + x) * 3;
		water.push(lab(raw[i], raw[i + 1], raw[i + 2]));
	}
	const stats = (rows) => {
		if (!rows.length) return null;
		const l = rows.map((r) => r.L).sort((a, b) => a - b);
		const c = rows.map((r) => r.C);
		const warm = rows.filter((r) => r.H >= 0 && r.H <= 80);
		const glow = rows.filter((r) => r.H >= 20 && r.H <= 75 && r.C >= 15 && r.L >= 50);
		return {
			n: rows.length,
			lumaMean: +(rows.reduce((s, r) => s + r.L, 0) / rows.length).toFixed(2),
			lumaP50: +pct(l, 0.5).toFixed(2),
			lumaP95: +pct(l, 0.95).toFixed(2),
			chromaMean: +(c.reduce((s, v) => s + v, 0) / rows.length).toFixed(2),
			hueMean: hueMean(rows) === null ? null : +hueMean(rows).toFixed(1),
			warmShare: +((warm.length / rows.length) * 100).toFixed(1),
			glowShare: +((glow.length / rows.length) * 100).toFixed(1),
			under20: +((rows.filter((r) => r.L < 20).length / rows.length) * 100).toFixed(1),
			under30: +((rows.filter((r) => r.L < 30).length / rows.length) * 100).toFixed(1),
		};
	};
	return { land: stats(land), water: stats(water) };
}

const browser = await chromium.launch({ headless: false, args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader"] });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const page = await context.newPage();
page.setDefaultTimeout(180000);
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 240)));
page.on("console", (m) => { if (m.type() === "error") errors.push(`console ${m.text().slice(0, 200)}`); });

const maskFile = `${out}/masks.json`;
const masks = tag === "after" && existsSync(maskFile) ? JSON.parse(readFileSync(maskFile, "utf8")) : {};
const results = { base, tag, when: new Date().toISOString(), center, cases, poses, frames: [], errors: [] };

async function load(item) {
	const url = `${base}/explore?city=tulum&hood=aldea%20zama&t=${item.time}&date=${item.date}`;
	await page.goto(url, { waitUntil: "domcontentloaded", timeout: 180000 });
	await page.waitForFunction(() => Boolean(window.__atlasMap?.usefulAt), null, { timeout: 180000 });
	await page.waitForFunction(() => !window.__atlasMap.raw.isMoving(), null, { timeout: 120000 }).catch(() => {});
	await page.waitForTimeout(1800);
}

async function pose(name) {
	await page.evaluate(({ name, center }) => {
		const m = window.__atlasMap.raw;
		m.setMaxZoom(18);
		if (name === "area") m.jumpTo({ center, zoom: 15.35, pitch: 54, bearing: 0 });
		else m.jumpTo({ center, zoom: 16.3, pitch: 70, bearing: 100.68 });
	}, { name, center });
	await page.waitForTimeout(3200);
}

async function buildMask(name) {
	return page.evaluate((name) => {
		const m = window.__atlasMap.raw;
		const land = [], water = [];
		const rect = m.getCanvas().getBoundingClientRect();
		const ui = name === "area";
		const x0 = ui ? 420 : 0, x1 = ui ? 1050 : Math.round(rect.width);
		const y0 = ui ? 100 : 0, y1 = ui ? 880 : Math.round(rect.height);
		for (let y = y0; y < y1; y += 8) {
			for (let x = x0; x < x1; x += 8) {
				const fs = m.queryRenderedFeatures([x, y]);
				const top = fs[0]?.layer?.id ?? "";
				if (!top) continue;
				if (top === "water") water.push([x, y]);
				else if (top !== "bg" && top !== "sky") land.push([x, y]);
			}
		}
		return { land, water, bounds: [x0, y0, x1, y1] };
	}, name);
}

async function capture(item, name) {
	const file = `${name}-${item.key}-${tag}.jpg`;
	const path = `${out}/${file}`;
	if (name === "area") {
		await page.screenshot({ path, type: "jpeg", quality: 92, timeout: 120000 });
	} else {
		await page.evaluate((css) => {
			const style = document.createElement("style");
			style.textContent = `${css}{visibility:hidden!important}`;
			document.head.append(style);
		}, HIDE);
		await page.waitForTimeout(300);
		await page.locator(".ca-map").first().screenshot({ path, type: "jpeg", quality: 93, timeout: 120000 });
	}
	return path;
}

for (const item of cases) {
	masks[item.key] = masks[item.key] || {};
	await load(item);
	for (const name of poses) {
		await pose(name);
		if (tag === "before") {
			masks[item.key][name] = await buildMask(name);
			writeFileSync(maskFile, `${JSON.stringify(masks, null, 2)}\n`);
		}
		const mask = masks[item.key]?.[name];
		if (!mask) throw new Error(`no mask for ${item.key} ${name}; run before first`);
		const path = await capture(item, name);
		const m = { case: item.key, pose: name, tag, file: path.split("/").pop(), metrics: metrics(path, mask), mask: { land: mask.land.length, water: mask.water.length } };
		results.frames.push(m);
		console.log(item.key, name, JSON.stringify(m.metrics));
		writeFileSync(`${out}/metrics-${tag}.json`, `${JSON.stringify(results, null, 2)}\n`);
	}
}

results.errors = [...new Set(errors)].slice(0, 10);
writeFileSync(`${out}/metrics-${tag}.json`, `${JSON.stringify(results, null, 2)}\n`);
console.log(JSON.stringify({ frames: results.frames.length, errors: results.errors }, null, 1));
await browser.close();
