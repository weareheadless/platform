#!/usr/bin/env node
/**
 * The clock's continuity: the material step per degree, and the rendered luma through the old
 * 8-degree cut.
 *
 *   xvfb-run -a node scripts/measure-clock-continuity.mjs [base] [date]
 *
 * The material sweep samples `clockPalette` at 1-degree steps from 4 to 22 for the shipped
 * model and the `?day=landscape` A/B, and records the largest per-channel change of any field
 * between consecutive steps. `at`, `name`, `elevation`, `night` and `windows` are keyframe
 * bookkeeping, not material.
 *
 * The rendered sweep loads the real map at the times whose solar elevation is closest to
 * 5..11 degrees (three steps either side of the old cut, plus 8) and records the mean luma of
 * the map frame. The light-ramp table renders 16..28 degrees and samples a shade wall, a lit
 * wall and a roof at the same three pixels used in the evidence.
 */
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolveMoment } from "../front/src/designs/atlas/lib/sun.mjs";
import { clockPalette } from "../front/src/designs/atlas/lib/clock.mjs";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const base = (process.argv[2] ?? "http://127.0.0.1:4348").replace(/\/$/, "");
const date = process.argv[3] ?? "2026-12-11";
const out = "/home/admin/hp-atlas-living-light/docs/evidence/atlas-first-light/clock/ship";
const tmp = "/tmp/clock-continuity";
const HIDE = ".cw__rail,.cw__context,.cw__poi-card,.cw__places-card,.cw__bloom,.ca-map__hud,.ca-inst,.cw__trail,.cw__stage-note,.cw__stage-height,.cw__stage-tool,.cw__stage-bar,.cw__note,.maplibregl-ctrl-scale";
mkdirSync(out, { recursive: true });
mkdirSync(tmp, { recursive: true });

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const flatten = (value, path = "", result = {}) => {
	if (typeof value === "number") result[path] = value;
	else if (typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value)) {
		const n = parseInt(value.slice(1), 16);
		result[`${path}.r`] = ((n >> 16) & 255) / 255;
		result[`${path}.g`] = ((n >> 8) & 255) / 255;
		result[`${path}.b`] = (n & 255) / 255;
	} else if (Array.isArray(value)) value.forEach((v, i) => flatten(v, `${path}[${i}]`, result));
	else if (value && typeof value === "object") for (const [k, v] of Object.entries(value)) flatten(v, path ? `${path}.${k}` : k, result);
	return result;
};
const material = (elevation, day) => {
	const palette = clockPalette(elevation, { day });
	const { at, name, elevation: _elevation, night, windows, ...rest } = palette;
	return flatten(rest);
};
const materialSweep = (day) => {
	const rows = [];
	let biggest = { from: 4, delta: 0, field: "" };
	for (let elevation = 4; elevation <= 22; elevation += 1) {
		const a = material(elevation, day);
		const b = material(elevation + 1, day);
		let delta = 0;
		let field = "";
		for (const key of Object.keys(a)) {
			const d = Math.abs((b[key] ?? 0) - (a[key] ?? 0));
			if (d > delta) {
				delta = d;
				field = key;
			}
		}
		rows.push({ from: elevation, to: elevation + 1, delta: +delta.toFixed(5), field });
		if (delta > biggest.delta) biggest = { from: elevation, delta: +delta.toFixed(5), field };
	}
	return { rows, biggest };
};

const timeFor = (target, fromMinutes, toMinutes) => {
	let best = null;
	for (let minutes = fromMinutes; minutes <= toMinutes; minutes += 1) {
		const hh = String(Math.floor(minutes / 60)).padStart(2, "0");
		const mm = String(minutes % 60).padStart(2, "0");
		const moment = resolveMoment(`?t=${hh}:${mm}&date=${date}`);
		const elevation = moment.sun.elevation;
		const distance = Math.abs(elevation - target);
		if (!best || distance < best.distance) best = { time: `${hh}:${mm}`, elevation: +elevation.toFixed(2), distance };
	}
	return best;
};

const browser = await chromium.launch({ headless: false, args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader"] });
const context = await browser.newContext({ viewport: { width: 1440, height: 967 }, deviceScaleFactor: 1 });
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 240)));
page.on("console", (m) => { if (m.type() === "error") errors.push(`console ${m.text().slice(0, 200)}`); });

const luma = (path) => Number(execFileSync("convert", [path, "-colorspace", "Gray", "-format", "%[fx:mean]", "info:"]).toString());
const pixel = (path, x, y) => {
	const text = execFileSync("convert", [path, "-format", `%[pixel:p{${x},${y}}]`, "info:"]).toString();
	const m = /srgb\((\d+),(\d+),(\d+)\)/.exec(text);
	if (!m) return null;
	const rgb = [Number(m[1]), Number(m[2]), Number(m[3])];
	return { rgb, luma: +(0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]).toFixed(1) };
};
const pixelMean = (path, x, y) => +Number(execFileSync("convert", [
	path, "-crop", `5x5+${x - 2}+${y - 2}`, "+repage", "-colorspace", "Gray", "-format", "%[fx:mean*255]", "info:",
]).toString()).toFixed(1);

const render = async (time, day) => {
	const url = `${base}/explore?city=tulum&hood=aldea%20zama&look=model&enhance=ss,grain&t=${time}&date=${date}${day === "landscape" ? "&day=landscape" : ""}`;
	await page.goto(url, { waitUntil: "domcontentloaded", timeout: 180000 });
	await page.waitForFunction(() => {
		const a = window.__atlasMap;
		return Boolean(a) && a.descending !== true && !a.travelling?.() && !a.raw.isMoving();
	}, null, { timeout: 180000 });
	await page.waitForTimeout(2600);
	await page.evaluate((css) => {
		const style = document.createElement("style");
		style.textContent = `${css}{visibility:hidden!important}`;
		document.head.append(style);
		const m = window.__atlasMap.raw;
		m.setMaxZoom(18);
		m.jumpTo({ center: m.getCenter(), zoom: 16.3, pitch: 70, bearing: 100.68 });
	}, HIDE);
	await page.waitForFunction(() => !window.__atlasMap.travelling(), null, { timeout: 60000 }).catch(() => {});
	await page.waitForTimeout(2800);
	await page.mouse.move(4, 4);
	await page.waitForTimeout(400);
	const path = `${tmp}/${day}-${time.replace(":", "")}.jpg`;
	await page.locator(".ca-map").first().screenshot({ path, type: "jpeg", quality: 93 });
	const clock = await page.evaluate(() => window.__atlasClock);
	return {
		day,
		time,
		clock,
		frameLuma: +luma(path).toFixed(5),
		path,
		shadeWall: pixel(path, 1010, 460),
		litWall: pixel(path, 1090, 450),
		roof: pixel(path, 1050, 460),
	};
};

const materialModel = materialSweep("model");
const materialLandscape = materialSweep("landscape");

const cutElevations = [5, 6, 7, 8, 9, 10, 11];
const cutTimes = cutElevations.map((e) => ({ target: e, ...timeFor(e, 5 * 60, 12 * 60) }));
const cut = { model: [], landscape: [] };
for (const item of cutTimes) {
	cut.model.push({ target: item.target, ...(await render(item.time, "model")) });
	cut.landscape.push({ target: item.target, ...(await render(item.time, "landscape")) });
}

const rampElevations = [16, 18, 20, 22, 24, 26, 28];
const rampTimes = rampElevations.map((e) => ({ target: e, ...timeFor(e, 12 * 60, 18 * 60) }));
const ramp = [];
for (const item of rampTimes) {
	const frame = await render(item.time, "model");
	const palette = clockPalette(frame.clock.sun.elevation, { day: "model" });
	ramp.push({
		target: item.target,
		elevation: frame.clock.sun.elevation,
		time: item.time,
		light: palette.light,
		walls: palette.walls,
		shadeWall: frame.shadeWall,
		litWall: frame.litWall,
		roof: frame.roof,
		shadeWall5: pixelMean(frame.path, 1010, 460),
		litWall5: pixelMean(frame.path, 1090, 450),
		roof5: pixelMean(frame.path, 1050, 460),
		frameLuma: frame.frameLuma,
	});
}

const stepDeltas = (frames) => frames.slice(1).map((f, i) => ({
	from: frames[i].target,
	to: f.target,
	lumaDelta: +(f.frameLuma - frames[i].frameLuma).toFixed(5),
}));
const biggestLumaStep = (frames) => stepDeltas(frames).reduce((best, row) => Math.abs(row.lumaDelta) > Math.abs(best.lumaDelta) ? row : best, { lumaDelta: 0 });
const payload = {
	date,
	pose: { zoom: 16.3, pitch: 70, bearing: 100.68, map: [1440, 900] },
	method: {
		material: "max per-channel absolute delta of any palette field between consecutive 1-degree steps; excludes at/name/elevation/night/windows",
		render: "real map, same pose, mean luma of the 1440x900 map frame; times chosen for the closest solar elevation at minute resolution",
		rampSample: "5x5 mean at the shade-wall pixel (1010,460), lit wall (1090,450) and roof (1050,460); the single-pixel values are kept for audit",
	},
	material: {
		model: materialModel,
		landscape: materialLandscape,
	},
	cut: {
		model: cut.model,
		landscape: cut.landscape,
		modelSteps: stepDeltas(cut.model),
		landscapeSteps: stepDeltas(cut.landscape),
		modelBiggestStep: biggestLumaStep(cut.model),
		landscapeBiggestStep: biggestLumaStep(cut.landscape),
	},
	ramp,
	rampMonotone: ramp.every((row, i) => i === 0 || row.shadeWall5 >= ramp[i - 1].shadeWall5),
	errors: [...new Set(errors)].slice(0, 10),
};
writeFileSync(`${out}/continuity.json`, `${JSON.stringify(payload, null, 2)}\n`);
console.log(JSON.stringify({
	modelBiggest: materialModel.biggest,
	landscapeBiggest: materialLandscape.biggest,
	cutModel: cut.model.map((f) => [f.target, f.clock.sun.elevation, f.frameLuma]),
	cutLandscape: cut.landscape.map((f) => [f.target, f.clock.sun.elevation, f.frameLuma]),
	modelBiggestLumaStep: payload.cut.modelBiggestStep,
	landscapeBiggestLumaStep: payload.cut.landscapeBiggestStep,
	ramp: ramp.map((r) => [r.elevation, r.light.intensity, r.shadeWall.luma, r.litWall.luma, r.roof.luma]),
	rampMonotone: payload.rampMonotone,
	errors: payload.errors,
}, null, 1));
await browser.close();
