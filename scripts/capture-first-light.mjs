#!/usr/bin/env node
/**
 * First light: the landscape and the model-material variant, from the same camera.
 *
 *   xvfb-run -a node scripts/capture-first-light.mjs [base] [tag]
 *
 * `tag` names the run (`before`, `after`, `model`) and the folder under
 * `docs/evidence/atlas-first-light/`. The poses are the ones the brief names:
 *
 *   home       at rest on a home, the walk's own 70 deg
 *   midleg     halfway between two homes, the band's 78 deg
 *   z16.3      a jump at 16.3, 70 deg, the walk's heading
 *   z17.5      the same at 17.5, where a roof plane must still read
 *   sea        the mid-leg heading turned east-south-east: sea and sky
 *
 * Draw calls and triangles are counted at the WebGL context, the renderer's own
 * accounting, over a settled frame. Idle renders are the same counter over 2 s
 * with nothing touching the map.
 */
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const base = (process.argv[2] ?? "http://127.0.0.1:4348").replace(/\/$/, "");
const tag = process.argv[3] ?? "before";
const model = tag === "model" || tag === "model2";
const out = `/home/admin/hp-atlas-living-light/docs/evidence/atlas-first-light/${model ? tag : tag}`;
mkdirSync(out, { recursive: true });

const HIDE = ".cw__rail,.cw__context,.cw__poi-card,.cw__places-card,.cw__bloom,.ca-map__hud,.ca-inst,.cw__trail,.cw__stage-note,.cw__stage-height,.cw__stage-tool,.cw__stage-bar,.cw__note,.maplibregl-ctrl-scale";
const errors = [];

const browser = await chromium.launch({ headless: false, args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader"] });
// The landscape stills are the map element (1440x833 under the site header). The model2
// delivery is a 1440x900 still of the same element, so its viewport is 67 px taller.
const context = await browser.newContext({ viewport: { width: 1440, height: tag === "model2" ? 967 : 900 }, deviceScaleFactor: 1 });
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
page.on("pageerror", (e) => errors.push(String(e).slice(0, 240)));
page.on("console", (m) => { if (m.type() === "error") errors.push(`console ${m.text().slice(0, 200)}`); });

const enhanceParam = tag === "model2" ? "ss,grain" : "ss,grain,bloom";
await page.goto(`${base}/explore?city=tulum&hood=aldea%20zama${model ? `&look=model&enhance=${enhanceParam}` : ""}`, { waitUntil: "domcontentloaded", timeout: 180000 });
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
// The map's own ceiling is 17 for the walk; the brief's z17.5 still is a roof-plane check.
await page.evaluate(() => window.__atlasMap.raw.setMaxZoom(18));

const settle = async (ms = 2200) => {
	await page.waitForFunction(() => !window.__atlasMap.travelling(), null, { timeout: 60000 }).catch(() => {});
	await page.waitForTimeout(ms);
};
const walk = (px, rate = 700) =>
	page.evaluate(({ px, rate }) => new Promise((resolve) => {
		const stage = document.querySelector("[data-stage]");
		let fed = 0, last = performance.now();
		const tick = (now) => {
			const dt = Math.min(0.2, Math.max(0, (now - last) / 1000));
			last = now;
			const step = Math.min(rate * dt, px - fed);
			fed += step;
			stage.dispatchEvent(new WheelEvent("wheel", { deltaY: step, deltaMode: 0, bubbles: true, cancelable: true }));
			if (fed < px) requestAnimationFrame(tick); else resolve();
		};
		requestAnimationFrame(tick);
	}), { px, rate });
const pose = () => page.evaluate(() => {
	const map = window.__atlasMap.raw;
	return {
		zoom: +map.getZoom().toFixed(3), pitch: +map.getPitch().toFixed(2), bearing: +map.getBearing().toFixed(2),
		center: [map.getCenter().lng, map.getCenter().lat].map((v) => +v.toFixed(5)),
		progress: +window.__atlasMap.progress().toFixed(3),
	};
});
const shot = async (name, extra = {}) => {
	await settle(extra.settle ?? 2400);
	if (extra.jump) await page.evaluate((j) => {
		const m = window.__atlasMap.raw;
		m.jumpTo({ center: m.getCenter(), zoom: j.zoom, pitch: j.pitch, bearing: j.bearing ?? m.getBearing() });
	}, extra.jump);
	if (extra.jump) await settle(extra.settle ?? 2400);
	const p = await pose();
	await page.locator(".ca-map").first().screenshot({ path: `${out}/${name}.jpg`, type: "jpeg", quality: 93 });
	metrics.shots[name] = p;
	console.log(name, JSON.stringify(p));
};

const metrics = { base, tag, when: new Date().toISOString(), shots: {}, cost: {}, idle: {}, errors: [] };

// The page's own landing pose, then a walk onto the first home.
console.log("landing", JSON.stringify(await pose()));
await walk(1600);
await settle(2600);
await shot("home", { settle: 2400 });

// Halfway between homes: the band's 78.
await walk(800);
await shot("midleg", { settle: 2600 });

// The poses the brief names, at the walk's own heading.
const heading = (await pose()).bearing;
await shot("z16.3", { jump: { zoom: 16.3, pitch: 70, bearing: heading } });
await shot("z17.5", { jump: { zoom: 17.5, pitch: 70, bearing: heading } });

// Turn the sea into the frame from the mid-leg camera.
await shot("sea", { jump: { zoom: 16.0, pitch: 78, bearing: 100 } });

// Draw calls and triangles for one settled repaint at z16.3.
await page.evaluate((b) => {
	const m = window.__atlasMap.raw;
	m.jumpTo({ center: m.getCenter(), zoom: 16.3, pitch: 70, bearing: b });
}, heading);
await settle(2600);
const costAt = async (label) => {
	const before = await page.evaluate(() => ({ ...globalThis.__gl, renders: window.__atlasRenders ?? 0 }));
	await page.evaluate(() => window.__atlasMap.raw.triggerRepaint());
	await page.waitForTimeout(1000);
	const after = await page.evaluate(() => ({ ...globalThis.__gl, renders: window.__atlasRenders ?? 0 }));
	const frames = Math.max(1, after.renders - before.renders);
	const draws = after.draws - before.draws;
	const triangles = Math.round(after.tris - before.tris);
	metrics.cost[label] = { draws, triangles, frames, drawsPerFrame: Math.round(draws / frames), trianglesPerFrame: Math.round(triangles / frames) };
};
await costAt("z16.3");
metrics.cost.z16_3Mesh = await page.evaluate(() => window.__atlasMap.roofmesh?.stats() ?? null);
metrics.cost.enhance = await page.evaluate(() => window.__atlasMap.enhance?.get() ?? null);
metrics.cost.light = await page.evaluate(() => window.__atlasMap.raw.getLight?.() ?? null);
metrics.cost.sea = await page.evaluate(() => window.__atlasMap.sea?.stats?.() ?? null);
if (tag === "model") {
	// The bloom is the model's one optional pass. Count the same settled repaint with it off
	// and on, and keep a pair of stills so the glow can be judged rather than trusted.
	await page.evaluate(() => window.__atlasMap.enhance.set({ bloom: false }));
	await page.waitForTimeout(1200);
	await page.evaluate(() => window.__atlasMap.raw.triggerRepaint());
	await costAt("z16.3BloomOff");
	await page.locator(".ca-map").first().screenshot({ path: `${out}/z16.3-bloom-off.jpg`, type: "jpeg", quality: 93 });
	await page.evaluate(() => window.__atlasMap.enhance.set({ bloom: true }));
	await page.waitForTimeout(1200);
	await page.evaluate(() => window.__atlasMap.raw.triggerRepaint());
	await costAt("z16.3BloomOn");
	await page.locator(".ca-map").first().screenshot({ path: `${out}/z16.3-bloom-on.jpg`, type: "jpeg", quality: 93 });
	metrics.cost.bloom = await page.evaluate(() => window.__atlasMap.enhance.get().bloom);
}

// Idle: nothing touches the map for two seconds.
const idleBefore = await page.evaluate(() => ({ ...globalThis.__gl }));
await page.waitForTimeout(2000);
const idleAfter = await page.evaluate(() => ({ ...globalThis.__gl }));
metrics.idle = { draws: idleAfter.draws - idleBefore.draws, triangles: Math.round(idleAfter.tris - idleBefore.tris) };

metrics.errors = [...new Set(errors)].slice(0, 10);
writeFileSync(`${out}/metrics.json`, `${JSON.stringify(metrics, null, 2)}\n`);
console.log(JSON.stringify({ cost: metrics.cost, idle: metrics.idle, errors: metrics.errors }, null, 1));
await browser.close();
