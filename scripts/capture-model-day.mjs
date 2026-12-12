#!/usr/bin/env node
/**
 * The model day: the model material under the real high sun, against the landscape day.
 *
 *   xvfb-run -a node scripts/capture-model-day.mjs [base] [date]
 *
 * Two times at the first-light hero pose, `?look=model` (the shipped model day), 1440x900 with 2x SS and
 * grain. The landscape and previous model-night stills for the same times sit beside them as
 * `*-landscape.jpg` and `*-night.jpg`, so each time is an A/B rather than two sessions of UI
 * chance.
 *
 * Draw calls and triangles are counted at the WebGL context over one settled repaint, the same
 * method as `capture-clock.mjs`.
 */
import { createRequire } from "node:module";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { resolveMoment, celestialLight } from "../front/src/designs/atlas/lib/sun.mjs";
import { clockPalette, shadeStrength } from "../front/src/designs/atlas/lib/clock.mjs";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const base = (process.argv[2] ?? "http://127.0.0.1:4348").replace(/\/$/, "");
const date = process.argv[3] ?? "2026-12-11";
const out = "/home/admin/hp-atlas-living-light/docs/evidence/atlas-first-light/clock/model-day";
const TIMES = ["12:30", "16:00"];
const HIDE = ".cw__rail,.cw__context,.cw__poi-card,.cw__places-card,.cw__bloom,.ca-map__hud,.ca-inst,.cw__trail,.cw__stage-note,.cw__stage-height,.cw__stage-tool,.cw__stage-bar,.cw__note,.maplibregl-ctrl-scale";
const name = (time) => time.replace(":", "-");
mkdirSync(out, { recursive: true });

const browser = await chromium.launch({ headless: false, args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader"] });
const context = await browser.newContext({ viewport: { width: 1440, height: 967 }, deviceScaleFactor: 1 });
await context.addInitScript(() => {
	globalThis.__gl = { draws: 0, tris: 0 };
	const count = (mode, n) => {
		if (mode === 4) globalThis.__gl.tris += n / 3;
		else if (mode === 5 || mode === 6) globalThis.__gl.tris += Math.max(0, n - 2);
	};
	for (const proto of [globalThis.WebGL2RenderingContext?.prototype, globalThis.WebGLRenderingContext?.prototype]) {
		if (!proto) continue;
		for (const call of ["drawElements", "drawArrays", "drawElementsInstanced", "drawArraysInstanced"]) {
			const original = proto[call];
			if (typeof original !== "function") continue;
			proto[call] = function patched(...args) {
				globalThis.__gl.draws += 1;
				const instanced = call.endsWith("Instanced");
				if (call.startsWith("drawElements")) count(args[0], args[1] * (instanced ? args[4] : 1));
				else count(args[0], args[2] * (instanced ? args[3] : 1));
				return original.apply(this, args);
			};
		}
	}
});
const page = await context.newPage();
let errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 240)));
page.on("console", (m) => { if (m.type() === "error") errors.push(`console ${m.text().slice(0, 200)}`); });

const metrics = { base, date, when: new Date().toISOString(), look: "model", day: "day", frames: [], errors: [] };

async function open(time) {
	await page.goto(`${base}/explore?city=tulum&hood=aldea%20zama&look=model&enhance=ss,grain&t=${time}&date=${date}`, {
		waitUntil: "domcontentloaded",
		timeout: 180000,
	});
	await page.waitForFunction(() => {
		const a = window.__atlasMap;
		return Boolean(a) && a.descending !== true && !a.travelling?.() && !a.raw.isMoving();
	}, null, { timeout: 180000 });
	await page.waitForTimeout(2600);
	await page.evaluate((css) => {
		const style = document.createElement("style");
		style.textContent = `${css}{visibility:hidden!important}`;
		document.head.append(style);
	}, HIDE);
	await page.evaluate(() => window.__atlasMap.raw.setMaxZoom(18));
	await page.evaluate(() => {
		const m = window.__atlasMap.raw;
		m.jumpTo({ center: m.getCenter(), zoom: 16.3, pitch: 70, bearing: 100.68 });
	});
	await page.waitForFunction(() => !window.__atlasMap.travelling(), null, { timeout: 60000 }).catch(() => {});
	await page.waitForTimeout(2800);
	await page.mouse.move(4, 4);
}

async function cost() {
	const before = await page.evaluate(() => ({ ...globalThis.__gl, renders: window.__atlasRenders ?? 0 }));
	await page.evaluate(() => window.__atlasMap.raw.triggerRepaint());
	await page.waitForTimeout(1000);
	const after = await page.evaluate(() => ({ ...globalThis.__gl, renders: window.__atlasRenders ?? 0 }));
	const frames = Math.max(1, after.renders - before.renders);
	const draws = after.draws - before.draws;
	const triangles = Math.round(after.tris - before.tris);
	return { draws, triangles, frames, drawsPerFrame: Math.round(draws / frames), trianglesPerFrame: Math.round(triangles / frames) };
}

async function shot(time) {
	errors = [];
	await open(time);
	const clock = await page.evaluate(() => window.__atlasClock);
	const pose = await page.evaluate(() => {
		const m = window.__atlasMap.raw;
		return { zoom: +m.getZoom().toFixed(3), pitch: +m.getPitch().toFixed(2), bearing: +m.getBearing().toFixed(2), center: [m.getCenter().lng, m.getCenter().lat].map((v) => +v.toFixed(5)) };
	});
	const c = await cost();
	const sea = await page.evaluate(() => window.__atlasMap.sea?.stats?.() ?? null);
	const mesh = await page.evaluate(() => window.__atlasMap.roofmesh?.stats?.() ?? null);
	const file = `${name(time)}-day.jpg`;
	await page.locator(".ca-map").first().screenshot({ path: `${out}/${file}`, type: "jpeg", quality: 93 });
	const frame = { time, date, name: name(time), pose, clock, cost: c, sea, mesh, errors: [...new Set(errors)].slice(0, 8) };
	metrics.frames = metrics.frames.filter((f) => f.name !== frame.name);
	metrics.frames.push(frame);
	writeFileSync(`${out}/metrics.json`, `${JSON.stringify(metrics, null, 2)}\n`);
	console.log(name(time), JSON.stringify({ state: clock?.state, source: clock?.source, sunX: sea?.sunX, horizon: sea?.horizon, draws: c.drawsPerFrame, tris: c.trianglesPerFrame }));
	return frame;
}

for (const time of TIMES) await shot(time);

// The landscape and model-night versions of the same pose and times, kept beside the new day
// stills. The landscape pair is copied from the delivered clock still; the night pair is the
// previous model-day test (night palette warmed), already renamed to *-night.jpg.
const ab = { landscape: {}, night: {} };
for (const time of TIMES) {
	const from = `${out}/../${name(time)}.jpg`;
	const to = `${out}/${name(time)}-landscape.jpg`;
	copyFileSync(from, to);
	ab.landscape[name(time)] = {
		source: `clock/${name(time)}.jpg`,
		bytes: readFileSync(to).length,
		md5: createHash("md5").update(readFileSync(to)).digest("hex"),
	};
	const night = `${out}/${name(time)}-night.jpg`;
	ab.night[name(time)] = {
		source: `clock/model-day/${name(time)}-night.jpg`,
		bytes: readFileSync(night).length,
		md5: createHash("md5").update(readFileSync(night)).digest("hex"),
	};
}
metrics.ab = ab;
metrics.errors = [...new Set(metrics.frames.flatMap((f) => f.errors))].slice(0, 10);
writeFileSync(`${out}/metrics.json`, `${JSON.stringify(metrics, null, 2)}\n`);

// The solar table and the model-day material the page applied, quoted by the README.
const table = [];
const palette = {};
for (const time of TIMES) {
	const moment = resolveMoment(`?t=${time}&date=${date}`);
	const c = celestialLight(moment.utc);
	const p = clockPalette(c.sun.elevation, { day: "model" });
	table.push({
		date,
		time,
		label: moment.label,
		sun: { azimuth: +c.sun.azimuth.toFixed(2), elevation: +c.sun.elevation.toFixed(2) },
		moon: { azimuth: +c.moon.azimuth.toFixed(2), elevation: +c.moon.elevation.toFixed(2), fraction: +c.moon.fraction.toFixed(4) },
		source: c.source,
		state: p.name,
		shade: +(p.shadeBase * shadeStrength(c.sun.elevation, c.sun.azimuth)).toFixed(3),
	});
	palette[time] = {
		state: p.name,
		earth: p.earth,
		landcover: p.landcover,
		vegetation: p.vegetation,
		canopy: p.canopy,
		road: p.road,
		walls: p.walls,
		flat: p.flat,
		light: p.light,
		mesh: p.mesh,
		sea: p.sea,
		labels: p.labels,
	};
}
writeFileSync(`${out}/sun.json`, `${JSON.stringify(table, null, 2)}\n`);
writeFileSync(`${out}/palette.json`, `${JSON.stringify(palette, null, 2)}\n`);
console.log(JSON.stringify({ ab, errors: metrics.errors }, null, 1));
await browser.close();
