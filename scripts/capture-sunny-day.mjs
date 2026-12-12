#!/usr/bin/env node
/**
 * The sunny day: the pre-first-light Caribbean palette at the owner's area camera, at z16.3 and
 * z17.5, for 10:00, 12:30 and 16:00. `?look=landscape` is the before frame; the default is the
 * sunny clock day.
 *
 *   xvfb-run -a node scripts/capture-sunny-day.mjs [base] [date]
 *
 * Each pose is captured with the same camera in both looks. The before frame supplies the
 * ground and sea masks, so the before/after numbers are measured on the same pixels. UI is on
 * for the area camera and hidden for the two crops.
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
const times = ["10:00", "12:30", "16:00"];
const poses = ["area", "z16.3", "z17.5"];
const center = [-87.4619, 20.1986];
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

function metrics(path, mask, region) {
	const raw = readRgb(path);
	const width = 1440;
	const height = Math.floor(raw.length / (3 * width));
	const all = [];
	const map = [];
	const ground = [];
	const sea = [];
	const [x0, y0, x1, y1] = region;
	for (let y = 0; y < height; y += 2) {
		for (let x = 0; x < width; x += 2) {
			const i = (y * width + x) * 3;
			const c = lab(raw[i], raw[i + 1], raw[i + 2]);
			all.push(c);
			if (x >= x0 && x < x1 && y >= y0 && y < y1) map.push(c);
		}
	}
	for (const [x, y] of mask.ground) {
		const i = (y * width + x) * 3;
		ground.push(lab(raw[i], raw[i + 1], raw[i + 2]));
	}
	for (const [x, y] of mask.sea) {
		const i = (y * width + x) * 3;
		sea.push(lab(raw[i], raw[i + 1], raw[i + 2]));
	}
	const stats = (rows) => {
		if (!rows.length) return null;
		const l = rows.map((r) => r.L).sort((a, b) => a - b);
		const c = rows.map((r) => r.C);
		const under30 = rows.filter((r) => r.L < 30).length / rows.length;
		const under20 = rows.filter((r) => r.L < 20).length / rows.length;
		const over250 = rows.filter((r) => r.L > 95).length / rows.length;
		return {
			n: rows.length,
			lumaMean: +(rows.reduce((s, r) => s + r.L, 0) / rows.length).toFixed(2),
			lumaP50: +pct(l, 0.5).toFixed(2),
			lumaP95: +pct(l, 0.95).toFixed(2),
			chromaMean: +(c.reduce((s, v) => s + v, 0) / rows.length).toFixed(2),
			hueMean: hueMean(rows) === null ? null : +hueMean(rows).toFixed(1),
			under30: +(under30 * 100).toFixed(1),
			under20: +(under20 * 100).toFixed(1),
			over250: +(over250 * 100).toFixed(1),
		};
	};
	return { frame: stats(all), map: stats(map), ground: stats(ground), sea: stats(sea) };
}

const browser = await chromium.launch({ headless: false, args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader"] });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const page = await context.newPage();
page.setDefaultTimeout(180000);
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 240)));
page.on("console", (m) => { if (m.type() === "error") errors.push(`console ${m.text().slice(0, 200)}`); });

const masks = {};
const shots = [];
const results = { base, date, when: new Date().toISOString(), center, times, poses, frames: [], errors: [] };

async function load(time, look) {
	const suffix = look === "landscape" ? "&look=landscape" : "";
	const url = `${base}/explore?city=tulum&hood=aldea%20zama&t=${time}&date=${date}${suffix}`;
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
		else if (name === "z16.3") m.jumpTo({ center, zoom: 16.3, pitch: 70, bearing: 100.68 });
		else m.jumpTo({ center, zoom: 17.5, pitch: 70, bearing: 100.68 });
	}, { name, center });
	await page.waitForTimeout(3200);
}

async function mask(name) {
	return page.evaluate((name) => {
		const m = window.__atlasMap.raw;
		const rect = m.getCanvas().getBoundingClientRect();
		const ground = [], sea = [];
		const ui = name === "area";
		const x0 = ui ? 420 : 0, x1 = ui ? 1050 : Math.round(rect.width);
		const y0 = ui ? 100 : 0, y1 = ui ? 880 : Math.round(rect.height);
		for (let py = y0; py < y1; py += 8) {
			for (let px = x0; px < x1; px += 8) {
				const cx = ui ? px - rect.left : px;
				const cy = ui ? py - rect.top : py;
				if (cx < 0 || cy < 0 || cx >= rect.width || cy >= rect.height) continue;
				const fs = m.queryRenderedFeatures([cx, cy]);
				const top = fs[0]?.layer?.id ?? "";
				const at = ui ? [px, py] : [cx, cy];
				if (top === "water") sea.push(at);
				else if (top === "earth" || top.startsWith("vegetation") || top === "canopy-grain") ground.push(at);
			}
		}
		return { ground, sea, bounds: [x0, y0, x1, y1], rect: { top: Math.round(rect.top), left: Math.round(rect.left), width: Math.round(rect.width), height: Math.round(rect.height) } };
	}, name);
}

async function capture(time, look, name) {
	const file = `${name}-${time.replace(":", "-")}-${look}.jpg`;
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
	shots.push(file);
	return path;
}

for (const time of times) {
	masks[time] = {};
	const paths = {};
	for (const look of ["landscape", "sunny"]) {
		await load(time, look);
		const label = look === "landscape" ? "before" : "after";
		paths[label] = {};
		for (const name of poses) {
			await pose(name);
			if (look === "landscape") masks[time][name] = await mask(name);
			paths[label][name] = await capture(time, label, name);
		}
	}
	for (const name of poses) {
		const maskNow = masks[time][name];
		const m = {
			time,
			pose: name,
			before: metrics(paths.before[name], maskNow, maskNow.bounds),
			after: metrics(paths.after[name], maskNow, maskNow.bounds),
			fileBefore: paths.before[name].split("/").pop(),
			fileAfter: paths.after[name].split("/").pop(),
			mask: { ground: maskNow.ground.length, sea: maskNow.sea.length, bounds: maskNow.bounds },
		};
		results.frames.push(m);
		console.log(time, name, JSON.stringify({ before: m.before.frame, after: m.after.frame, sea: [m.before.sea, m.after.sea], mask: m.mask }));
		writeFileSync(`${out}/metrics.json`, `${JSON.stringify(results, null, 2)}\n`);
	}
}

results.errors = [...new Set(errors)].slice(0, 10);
writeFileSync(`${out}/metrics.json`, `${JSON.stringify(results, null, 2)}\n`);
console.log(JSON.stringify({ frames: results.frames.length, shots: shots.length, errors: results.errors }, null, 1));
await browser.close();
