#!/usr/bin/env node
/**
 * The clock: one settled frame per real Tulum time, at the first-light hero pose.
 *
 *   xvfb-run -a node scripts/capture-clock.mjs [base] [date]
 *
 * The 12-frame strip is the same pose at 06:00, 07:10, 08:00, 10:00, 12:30, 14:00, 16:00,
 * 17:20, 18:10, 19:00, 21:00, 23:00. The eight delivered stills are a subset. A second set
 * at 23:00 on the full-moon night (2026-12-24) is the best-case moon frame.
 *
 * Draw calls and triangles are counted at the WebGL context over one settled repaint. Idle is
 * the same counter over 2 s with nothing touching the map. The clock is read at load and on
 * focus/visibility return, never on a timer, so idle should be exactly zero.
 */
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolveMoment, celestialLight } from "../front/src/designs/atlas/lib/sun.mjs";
import { clockPalette, shadeStrength } from "../front/src/designs/atlas/lib/clock.mjs";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const base = (process.argv[2] ?? "http://127.0.0.1:4348").replace(/\/$/, "");
const date = process.argv[3] ?? "2026-12-11";
const out = "/home/admin/hp-atlas-living-light/docs/evidence/atlas-first-light/clock";
mkdirSync(out, { recursive: true });

const TIMES = ["06:00", "07:10", "08:00", "10:00", "12:30", "14:00", "16:00", "17:20", "18:10", "19:00", "21:00", "23:00"];
const HIDE = ".cw__rail,.cw__context,.cw__poi-card,.cw__places-card,.cw__bloom,.ca-map__hud,.ca-inst,.cw__trail,.cw__stage-note,.cw__stage-height,.cw__stage-tool,.cw__stage-bar,.cw__note,.maplibregl-ctrl-scale";
const file = (t) => `${out}/${t.replace(":", "-")}.jpg`;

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
		for (const name of ["drawElements", "drawArrays", "drawElementsInstanced", "drawArraysInstanced"]) {
			const original = proto[name];
			if (typeof original !== "function") continue;
			proto[name] = function patched(...args) {
				globalThis.__gl.draws += 1;
				const instanced = name.endsWith("Instanced");
				if (name.startsWith("drawElements")) count(args[0], args[1] * (instanced ? args[4] : 1));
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

const metrics = { base, date, when: new Date().toISOString(), frames: [], idle: {}, bloom: {}, errors: [] };

async function open(time, day = date, enhance = "ss,grain") {
	await page.goto(`${base}/explore?city=tulum&hood=aldea%20zama&look=model&enhance=${enhance}&t=${time}&date=${day}`, {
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

async function shot(time, name = time.replace(":", "-"), day = date, enhance = "ss,grain") {
	errors = [];
	await open(time, day, enhance);
	const clock = await page.evaluate(() => window.__atlasClock);
	const pose = await page.evaluate(() => {
		const m = window.__atlasMap.raw;
		return { zoom: +m.getZoom().toFixed(3), pitch: +m.getPitch().toFixed(2), bearing: +m.getBearing().toFixed(2), center: [m.getCenter().lng, m.getCenter().lat].map((v) => +v.toFixed(5)) };
	});
	const c = await cost();
	const sea = await page.evaluate(() => window.__atlasMap.sea?.stats?.() ?? null);
	const mesh = await page.evaluate(() => window.__atlasMap.roofmesh?.stats?.() ?? null);
	await page.locator(".ca-map").first().screenshot({ path: `${out}/${name}.jpg`, type: "jpeg", quality: 93 });
	const frame = { time, date: day, name, pose, clock, cost: c, sea, mesh, errors: [...new Set(errors)].slice(0, 8) };
	// Write after every frame: a later page.goto timeout must not throw away the earlier
	// evidence. The final write at the end replaces this with the complete set.
	metrics.frames = metrics.frames.filter((f) => f.name !== name);
	metrics.frames.push(frame);
	writeFileSync(`${out}/metrics.json`, `${JSON.stringify(metrics, null, 2)}\n`);
	console.log(name, JSON.stringify({ state: clock?.state, source: clock?.source, draws: c.drawsPerFrame, tris: c.trianglesPerFrame }));
	return frame;
}

for (const time of TIMES) await shot(time);

// The full-moon night, same pose and clock, extra still.
await shot("23:00", "23-00-full", "2026-12-24");

// The table is pure solar math and does not need the browser: write it before the bloom
// attempt, so a browser failure there cannot cost the evidence the README quotes.

// The sun/moon table and the palette sampled at each elevation. This is the evidence the
// README quotes; the page's own clock should agree with it to two decimals.
const table = [];
const palette = {};
for (const time of [...TIMES, "23:00-full"]) {
	const day = time === "23:00-full" ? "2026-12-24" : date;
	const clock = time === "23:00-full" ? "23:00" : time;
	const moment = resolveMoment(`?t=${clock}&date=${day}`);
	const c = celestialLight(moment.utc);
	const p = clockPalette(c.sun.elevation);
	table.push({
		date: day,
		time: clock,
		label: moment.label,
		sun: { azimuth: +c.sun.azimuth.toFixed(2), elevation: +c.sun.elevation.toFixed(2) },
		moon: { azimuth: +c.moon.azimuth.toFixed(2), elevation: +c.moon.elevation.toFixed(2), fraction: +c.moon.fraction.toFixed(4) },
		source: c.source,
		state: p.name,
		emissive: p.emissive,
		shade: +(p.shadeBase * shadeStrength(c.sun.elevation, c.sun.azimuth)).toFixed(3),
	});
	palette[`${day} ${clock}`] = {
		state: p.name,
		sky: p.sky,
		light: p.light,
		walls: p.walls,
		flat: p.flat,
		emissive: p.emissive,
		emissiveColor: p.emissiveColor,
		openings: p.openings,
		sea: p.sea,
		road: p.road,
		labels: p.labels,
	};
}
writeFileSync(`${out}/sun.json`, `${JSON.stringify(table, null, 2)}\n`);
writeFileSync(`${out}/palette.json`, `${JSON.stringify(palette, null, 2)}\n`);

// Bloom at the near-new night: one page with the flag, counted on and off. The delivered
// 23:00 still stays bloom-off unless the on/off pair shows a real gain rather than a veil.
errors = [];
await open("23:00", date, "ss,grain,bloom");
await page.evaluate(() => window.__atlasMap.enhance.set({ bloom: true }));
await page.waitForTimeout(1400);
const bloomOn = await cost();
await page.locator(".ca-map").first().screenshot({ path: `${out}/23-00-bloom-on.jpg`, type: "jpeg", quality: 93 });
await page.evaluate(() => window.__atlasMap.enhance.set({ bloom: false }));
await page.waitForTimeout(1400);
const bloomOff = await cost();
await page.locator(".ca-map").first().screenshot({ path: `${out}/23-00-bloom-off.jpg`, type: "jpeg", quality: 93 });
metrics.bloom = { on: bloomOn, off: bloomOff, enabled: await page.evaluate(() => window.__atlasMap.enhance.get().bloom) };

// Idle after the last settle, with the clock's listeners installed.
const idleBefore = await page.evaluate(() => ({ ...globalThis.__gl }));
await page.waitForTimeout(2000);
const idleAfter = await page.evaluate(() => ({ ...globalThis.__gl }));
metrics.idle = { draws: idleAfter.draws - idleBefore.draws, triangles: Math.round(idleAfter.tris - idleBefore.tris) };

metrics.errors = [...new Set(errors)].slice(0, 10);
writeFileSync(`${out}/metrics.json`, `${JSON.stringify(metrics, null, 2)}\n`);

console.log(JSON.stringify({ idle: metrics.idle, bloom: metrics.bloom, errors: metrics.errors }, null, 1));
await browser.close();
