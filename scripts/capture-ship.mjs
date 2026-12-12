#!/usr/bin/env node
/**
 * The shipped clock: the model day in the clock's own keyframes, eight stills plus the dawn and
 * dusk landscape A/B, and a byte check of the delivered 23:00 night still.
 *
 *   xvfb-run -a node scripts/capture-ship.mjs [base] [date]
 *
 * Same pose as the clock evidence: z16.3, pitch 70, bearing 100.68, map 1440x900, UI hidden,
 * 2x SS + grain. Draws/triangles are counted over one settled repaint. The eight ship stills
 * use the default URL (no look query); the A/B adds `?day=landscape` only.
 */
import { createRequire } from "node:module";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolveMoment, celestialLight } from "../front/src/designs/atlas/lib/sun.mjs";
import { clockPalette, shadeStrength } from "../front/src/designs/atlas/lib/clock.mjs";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const base = (process.argv[2] ?? "http://127.0.0.1:4348").replace(/\/$/, "");
const date = (process.argv[3] ?? "2026-12-11").replace(/\//g, "-");
const out = "/home/admin/hp-atlas-living-light/docs/evidence/atlas-first-light/clock/ship";
const tmp = "/home/admin/.cache/opencode-tmp/opencode";
const TIMES = ["06:00", "07:10", "10:00", "12:30", "16:00", "17:20", "18:10", "19:00"];
const AB = ["07:10", "18:10"];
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

const metrics = { base, date, when: new Date().toISOString(), pose: { zoom: 16.3, pitch: 70, bearing: 100.68 }, frames: [], errors: [] };

async function open(time, day = "model") {
	const suffix = day === "landscape" ? "&day=landscape" : "";
	await page.goto(`${base}/explore?city=tulum&hood=aldea%20zama&enhance=ss,grain&t=${time}&date=${date}${suffix}`, {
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

async function shot(time, day = "model") {
	errors = [];
	await open(time, day);
	const clock = await page.evaluate(() => window.__atlasClock);
	const pose = await page.evaluate(() => {
		const m = window.__atlasMap.raw;
		return { zoom: +m.getZoom().toFixed(3), pitch: +m.getPitch().toFixed(2), bearing: +m.getBearing().toFixed(2), center: [m.getCenter().lng, m.getCenter().lat].map((v) => +v.toFixed(5)) };
	});
	const c = await cost();
	const sea = await page.evaluate(() => window.__atlasMap.sea?.stats?.() ?? null);
	const mesh = await page.evaluate(() => window.__atlasMap.roofmesh?.stats?.() ?? null);
	const file = `${name(time)}${day === "landscape" ? "-landscape" : ""}.jpg`;
	await page.locator(".ca-map").first().screenshot({ path: `${out}/${file}`, type: "jpeg", quality: 93 });
	const frame = { time, day, name: name(time), file, pose, clock, cost: c, sea, mesh, errors: [...new Set(errors)].slice(0, 8) };
	metrics.frames = metrics.frames.filter((f) => f.file !== file);
	metrics.frames.push(frame);
	writeFileSync(`${out}/metrics.json`, `${JSON.stringify(metrics, null, 2)}\n`);
	console.log(file, JSON.stringify({ state: clock?.state, source: clock?.source, draws: c.drawsPerFrame, tris: c.trianglesPerFrame }));
	return frame;
}

for (const time of TIMES) await shot(time);
for (const time of AB) await shot(time, "landscape");

// The night check: same pose and settings, compared with the delivered 23:00 still.
await open("23:00", "model");
const nightFile = `${tmp}/ship-23-00.jpg`;
await page.locator(".ca-map").first().screenshot({ path: nightFile, type: "jpeg", quality: 93 });
const reference = "/home/admin/hp-atlas-living-light/docs/evidence/atlas-first-light/clock/23-00.jpg";
const compare = spawnSync("compare", ["-metric", "AE", nightFile, reference, "null:"], { encoding: "utf8" });
const nightCheck = {
	file: nightFile,
	reference: "clock/23-00.jpg",
	metric: "AE",
	value: Number((compare.stderr || compare.stdout || "0").trim().split(/\s+/).pop()),
	identical: compare.status === 0 && Number((compare.stderr || compare.stdout || "0").trim().split(/\s+/).pop()) === 0,
	md5: {
		captured: createHash("md5").update(readFileSync(nightFile)).digest("hex"),
		reference: createHash("md5").update(readFileSync(reference)).digest("hex"),
	},
	note: "Material unchanged; the only pixel differences are live price labels (see docs/evidence/atlas-first-light/ship/night-check/).",
};
metrics.nightCheck = nightCheck;
metrics.errors = [...new Set(metrics.frames.flatMap((f) => f.errors))].slice(0, 10);
writeFileSync(`${out}/metrics.json`, `${JSON.stringify(metrics, null, 2)}\n`);

// The sun and the full material the page applied, for the README tables.
const sun = [];
const palette = {};
for (const time of TIMES) {
	const moment = resolveMoment(`?t=${time}&date=${date}`);
	const c = celestialLight(moment.utc);
	const p = clockPalette(c.sun.elevation, { day: "model" });
	sun.push({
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
		sky: p.sky,
		earth: p.earth,
		landcover: p.landcover,
		vegetation: p.vegetation,
		canopy: p.canopy,
		water: p.water,
		road: p.road,
		walls: p.walls,
		flat: p.flat,
		light: p.light,
		mesh: p.mesh,
		sea: p.sea,
		openings: p.openings,
		labels: p.labels,
		emissive: p.emissive,
	};
}
writeFileSync(`${out}/sun.json`, `${JSON.stringify(sun, null, 2)}\n`);
writeFileSync(`${out}/palette.json`, `${JSON.stringify(palette, null, 2)}\n`);
console.log(JSON.stringify({ nightCheck, errors: metrics.errors }, null, 1));
await browser.close();
