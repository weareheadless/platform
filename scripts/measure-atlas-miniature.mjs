#!/usr/bin/env node
/**
 * Cost of the living miniature at the close pose (z16.3 / 70 / 100.68, 12:30), paired with
 * `?miniature=off`, plus the ambient driver's renders per second at rest.
 *
 *   xvfb-run -a node scripts/measure-atlas-miniature.mjs [base] [outDir]
 *
 * Per mode, on one settled camera:
 *   - lens strength and the blur radius actually applied, read from the layer's own stats
 *   - draws/frame and triangles/frame: one forced `map.redraw()` with the GL draw calls counted
 *   - frame time: median of 30 synchronous `map.redraw()` + a 1 px readPixels (forces the GPU
 *     to finish). swiftshader on a shared box: read the delta, not the absolute value.
 *   - renders/s at rest over 5 s: visible; hidden (document.hidden forced true + the
 *     visibilitychange event); reduced motion (emulated on the same page, then restored).
 *   - the coast pose (z13.2) at rest: no water pass there, so the driver should be idle.
 *   - GL errors and context losses, counted from inside the page.
 */
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const base = (process.argv[2] ?? "http://127.0.0.1:4348").replace(/\/$/, "");
const out = process.argv[3] ?? "/home/admin/hp-atlas-living-light/docs/evidence/atlas-miniature";
mkdirSync(out, { recursive: true });
const t0 = Date.now();
const log = (...args) => console.log(`[${Math.round((Date.now() - t0) / 1000)}s]`, ...args);
const HIDE = ".cw__rail,.cw__context,.cw__poi-card,.cw__places-card,.cw__bloom,.ca-map__hud,.ca-inst,.cw__trail,.cw__stage-note,.cw__stage-height,.cw__stage-tool,.cw__stage-bar,.cw__note,.maplibregl-ctrl-scale";
const CLOSE = { center: [-87.4619, 20.1986], zoom: 16.3, pitch: 70, bearing: 100.68 };
const COAST = { center: [-87.443, 20.185], zoom: 13.2, pitch: 60, bearing: 100 };

// SwiftShader needs hundreds of milliseconds per lens frame at 2x; Chrome's GPU watchdog
// kills a context whose frames run past its deadline. That is a harness artifact, not a page
// error. With the flag the run produces zero GL errors and zero context losses.
const browser = await chromium.launch({
	headless: false,
	args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--disable-gpu-watchdog"],
});

const COUNT = () => {
	globalThis.__gl = { draws: 0, tris: 0 };
	window.__atlasContextLost = 0;
	document.addEventListener("webglcontextlost", () => { window.__atlasContextLost += 1; }, true);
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
};

async function open(mode) {
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
	await context.addInitScript(COUNT);
	const page = await context.newPage();
	const errors = [];
	page.on("console", (m) => { if (/GL_INVALID|feedback loop|CONTEXT_LOST/i.test(m.text())) errors.push(m.text().slice(0, 200)); });
	page.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
	page.setDefaultTimeout(400000);
	const q = mode === "off" ? "&miniature=off" : "";
	await page.goto(`${base}/explore?city=tulum&hood=aldea%20zama&t=12:30&date=2026-12-12${q}`, { waitUntil: "domcontentloaded", timeout: 400000 });
	await page.waitForFunction(() => Boolean(window.__atlasMap?.raw), null, { timeout: 300000 });
	log(mode, "map object");
	await page.evaluate(({ css, pose }) => {
		const s = document.createElement("style");
		s.textContent = `${css}{visibility:hidden!important}`;
		document.head.append(s);
		window.__atlasMap.raw.setMaxZoom(18);
		window.__atlasMap.raw.jumpTo(pose);
	}, { css: HIDE, pose: CLOSE });
	await page.waitForFunction(() => window.__atlasMap.raw.areTilesLoaded() && !window.__atlasMap.raw.isMoving(), null, { timeout: 300000 }).catch(() => {});
	await page.waitForTimeout(4000);
	log(mode, "settled", JSON.stringify(await page.evaluate(() => window.__atlasMap.camera())));
	return { context, page, errors };
}

const rendersPerSecond = (page, ms = 5000) =>
	page.evaluate(async (ms) => {
		const a = window.__atlasRenders ?? 0;
		await new Promise((r) => setTimeout(r, ms));
		return +(((window.__atlasRenders ?? 0) - a) / (ms / 1000)).toFixed(2);
	}, ms);

const hide = (page) =>
	page.evaluate(() => {
		Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
		Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
		document.dispatchEvent(new Event("visibilitychange"));
	});

async function cost(page) {
	return page.evaluate(() => {
		const map = window.__atlasMap.raw;
		const gl = map.painter.context.gl;
		const px = new Uint8Array(4);
		const one = () => { map.redraw(); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); };
		one();
		const d0 = { ...globalThis.__gl };
		one();
		const draws = globalThis.__gl.draws - d0.draws;
		const tris = Math.round(globalThis.__gl.tris - d0.tris);
		const times = [];
		for (let i = 0; i < 30; i++) {
			const t = performance.now();
			one();
			times.push(performance.now() - t);
		}
		times.sort((x, y) => x - y);
		return { draws, triangles: tris, frameMsMedian: +times[15].toFixed(2), frameMsP25: +times[7].toFixed(2), frameMsP75: +times[22].toFixed(2) };
	});
}

const result = { base, when: new Date().toISOString(), pose: CLOSE, time: "12:30", modes: {} };
for (const mode of ["off", "on"]) {
	const { context, page, errors } = await open(mode);
	const r = {};
	r.lens = await page.evaluate(() => window.__atlasMap.miniature?.stats?.()?.layer ?? null);
	r.restVisible = await rendersPerSecond(page);
	log(mode, "rest visible", r.restVisible);
	r.driverVisible = await page.evaluate(() => window.__atlasMap.miniature?.stats?.()?.driver ?? null);
	// Isolate the cost sample from the driver's own repaints.
	await hide(page);
	await page.waitForTimeout(500);
	r.cost = await cost(page);
	log(mode, "cost", JSON.stringify(r.cost));
	await page.evaluate(() => {
		delete document.hidden;
		delete document.visibilityState;
		document.dispatchEvent(new Event("visibilitychange"));
	});
	await page.waitForTimeout(700);
	r.restResumed = await rendersPerSecond(page, 3000);
	await hide(page);
	await page.waitForTimeout(500);
	r.restHidden = await rendersPerSecond(page);
	r.driverHidden = await page.evaluate(() => window.__atlasMap.miniature?.stats?.()?.driver ?? null);
	log(mode, "hidden", r.restHidden);
	await page.evaluate(() => {
		delete document.hidden;
		delete document.visibilityState;
		document.dispatchEvent(new Event("visibilitychange"));
	});
	await page.waitForTimeout(700);
	// Reduced motion on the same page: the driver's matchMedia listener reacts, no new boot.
	await page.emulateMedia({ reducedMotion: "reduce" });
	await page.waitForTimeout(700);
	r.restReducedMotion = await rendersPerSecond(page);
	r.driverReduced = await page.evaluate(() => window.__atlasMap.miniature?.stats?.()?.driver ?? null);
	log(mode, "reduced", r.restReducedMotion);
	await page.emulateMedia({ reducedMotion: "no-preference" });
	await page.waitForTimeout(500);
	await page.evaluate((pose) => window.__atlasMap.raw.jumpTo(pose), COAST);
	await page.waitForFunction(() => window.__atlasMap.raw.areTilesLoaded(), null, { timeout: 180000 }).catch(() => {});
	await page.waitForTimeout(3000);
	r.restCoastPose = await rendersPerSecond(page, 4000);
	r.driverCoastPose = await page.evaluate(() => window.__atlasMap.miniature?.stats?.()?.driver ?? null);
	r.contextLost = await page.evaluate(() => window.__atlasContextLost ?? 0);
	r.errors = [...new Set(errors)];
	log(mode, "coast", r.restCoastPose, "lost", r.contextLost);
	await context.close();
	result.modes[mode] = r;
	console.log(mode, JSON.stringify(r));
}
const off = result.modes.off.cost;
const on = result.modes.on.cost;
result.delta = {
	draws: on.draws - off.draws,
	triangles: on.triangles - off.triangles,
	frameMsMedian: +(on.frameMsMedian - off.frameMsMedian).toFixed(2),
	frameMsP75: +(on.frameMsP75 - off.frameMsP75).toFixed(2),
};
console.log("delta", JSON.stringify(result.delta));
writeFileSync(`${out}/cost.json`, `${JSON.stringify(result, null, 2)}\n`);
await browser.close();
