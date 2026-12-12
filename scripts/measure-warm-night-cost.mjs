#!/usr/bin/env node
/**
 * Draw/triangle cost of the 23:00 night at the clock pose, for the current (`before`) and warm
 * (`after`) night. One settled repaint, same camera and tiles.
 *
 *   xvfb-run -a node scripts/measure-warm-night-cost.mjs [base] before|after
 */
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const base = (process.argv[2] ?? "http://127.0.0.1:4348").replace(/\/$/, "");
const tag = process.argv[3] === "after" ? "after" : "before";
const out = "/home/admin/hp-atlas-living-light/docs/evidence/atlas-first-light/warm-night";
const HIDE = ".cw__rail,.cw__context,.cw__poi-card,.cw__places-card,.cw__bloom,.ca-map__hud,.ca-inst,.cw__trail,.cw__stage-note,.cw__stage-height,.cw__stage-tool,.cw__stage-bar,.cw__note,.maplibregl-ctrl-scale";
mkdirSync(out, { recursive: true });

const browser = await chromium.launch({ headless: false, args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader"] });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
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
page.setDefaultTimeout(180000);
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 240)));
page.on("console", (m) => { if (m.type() === "error") errors.push(`console ${m.text().slice(0, 200)}`); });

await page.goto(`${base}/explore?city=tulum&hood=aldea%20zama&t=23:00&date=2026-12-12`, { waitUntil: "domcontentloaded", timeout: 180000 });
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

const before = await page.evaluate(() => ({ ...globalThis.__gl, renders: window.__atlasRenders ?? 0 }));
await page.evaluate(() => window.__atlasMap.raw.triggerRepaint());
await page.waitForTimeout(1000);
const after = await page.evaluate(() => ({ ...globalThis.__gl, renders: window.__atlasRenders ?? 0 }));
const frames = Math.max(1, after.renders - before.renders);
const draws = after.draws - before.draws;
const triangles = Math.round(after.tris - before.tris);
const cost = { draws, triangles, frames, drawsPerFrame: Math.round(draws / frames), trianglesPerFrame: Math.round(triangles / frames) };
const clock = await page.evaluate(() => window.__atlasClock);
const result = { base, tag, when: new Date().toISOString(), pose: { center: [-87.4619, 20.1986], zoom: 16.3, pitch: 70, bearing: 100.68 }, clock, cost, errors: [...new Set(errors)].slice(0, 8) };
writeFileSync(`${out}/cost-${tag}.json`, `${JSON.stringify(result, null, 2)}\n`);
console.log(JSON.stringify(result, null, 1));
await browser.close();
