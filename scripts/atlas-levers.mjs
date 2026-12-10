#!/usr/bin/env node
/**
 * Which lever moved the landing pixels? Hold the camera at look C's city landing, take the C
 * frame, then remove one lever at a time and diff. The number is the share of map pixels whose
 * largest channel delta is over 12 when that lever is off — its footprint in the frame, not a
 * claim that the levers add up.
 *
 *   xvfb-run -a node scripts/atlas-levers.mjs
 */
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const sharp = createRequire("/home/admin/headless-platform/")("sharp");
const out = "/home/admin/.cache/opencode-tmp/atlas-looks/levers";
mkdirSync(out, { recursive: true });
const base = "http://localhost:4336";

const WALL = "#c9a878";
const oldRoof = ["#eae4d4", "#e2dacd", "#efe9d9", "#c1b8b3", "#dbd2c5", "#d2c8bf", "#faf4e4", "#b3a7ad"];
const roofAt = (hex) => ["interpolate", ["linear"], ["coalesce", ["get", "height"], 6], 0, hex, 80, WALL];
const oldExpr = ["match", ["get", "tone"], 0, roofAt(oldRoof[0]), 1, roofAt(oldRoof[1]), 2, roofAt(oldRoof[2]), 3, roofAt(oldRoof[3]), 4, roofAt(oldRoof[4]), 5, roofAt(oldRoof[5]), 6, roofAt(oldRoof[6]), 7, roofAt(oldRoof[7]), roofAt(oldRoof[0])];

const diff = async (a, b) => {
	const A = await sharp(a).raw().toBuffer({ resolveWithObject: true });
	const B = await sharp(b).raw().toBuffer({ resolveWithObject: true });
	const { width, height, channels } = A.info;
	let n = 0, over12 = 0, over32 = 0, sum = 0;
	for (let y = 67; y < height; y += 1) for (let x = 0; x < width; x += 1) {
		const i = y * width + x, o = i * channels;
		const d = Math.max(Math.abs(A.data[o] - B.data[o]), Math.abs(A.data[o + 1] - B.data[o + 1]), Math.abs(A.data[o + 2] - B.data[o + 2]));
		sum += d; if (d > 12) over12 += 1; if (d > 32) over32 += 1; n += 1;
	}
	return { mean: +(sum / n).toFixed(2), over12: +((over12 / n) * 100).toFixed(2), over32: +((over32 / n) * 100).toFixed(2) };
};

const browser = await chromium.launch({ headless: false, args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader"] });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1 });
await page.goto(`${base}/explore?city=tulum`, { waitUntil: "networkidle", timeout: 180000 });
await page.waitForFunction(() => document.querySelector(".cw .ca-map.is-live"), null, { timeout: 180000 });
await page.waitForFunction(() => window.__atlasMap && !window.__atlasMap.raw.isMoving(), null, { timeout: 60000 });
await page.waitForTimeout(1500);
await page.addStyleTag({ content: ".cw__rail,.cw__context,.cw__poi-card,.cw__places-card,.cw__bloom,.ca-map__hud,.ca-inst{visibility:hidden!important}" });
await page.waitForTimeout(400);
const shoot = async (name) => { await page.waitForTimeout(1200); const f = `${out}/${name}.png`; await page.screenshot({ path: f, type: "png" }); return f; };
const basePng = await shoot("base");

const levers = [
	["haze", () => { document.querySelector(".ca-map__fog").style.display = "none"; }, () => { document.querySelector(".ca-map__fog").style.display = ""; }],
	["sea", () => { const m = window.__atlasMap.raw; m.setPaintProperty("water", "fill-color", "#8ecbd0"); m.setPaintProperty("shallow", "line-color", "#d3ece7"); m.triggerRepaint(); }, () => { const m = window.__atlasMap.raw; m.setPaintProperty("water", "fill-color", "#2fb7c2"); m.setPaintProperty("shallow", "line-color", "#9fe4dc"); m.triggerRepaint(); }],
	// The roof cap and the wall prism are two extrusions; the lever moves both, and the flat
	// fill with them, so a capture shows the whole palette swapped for the old one.
	["roofs", () => { const m = window.__atlasMap.raw; window.__newExpr = m.getPaintProperty("buildings", "fill-extrusion-color"); window.__newWall = m.getPaintProperty("buildings-wall", "fill-extrusion-color"); window.__newFlat = m.getPaintProperty("buildings-flat", "fill-color"); m.setPaintProperty("buildings", "fill-extrusion-color", window.__oldExpr); m.setPaintProperty("buildings-wall", "fill-extrusion-color", window.__oldExpr); m.setPaintProperty("buildings-flat", "fill-color", window.__oldExpr); m.triggerRepaint(); }, () => { const m = window.__atlasMap.raw; m.setPaintProperty("buildings", "fill-extrusion-color", window.__newExpr); m.setPaintProperty("buildings-wall", "fill-extrusion-color", window.__newWall); m.setPaintProperty("buildings-flat", "fill-color", window.__newFlat); m.triggerRepaint(); }],
	["grain", () => { const m = window.__atlasMap.raw; m.setPaintProperty("canopy-grain", "raster-opacity", 0); m.triggerRepaint(); }, () => { const m = window.__atlasMap.raw; m.setPaintProperty("canopy-grain", "raster-opacity", 0.8); m.triggerRepaint(); }],
	["sun", () => { const m = window.__atlasMap.raw; m.setLight({ anchor: "viewport", color: "#fff6ea", intensity: 0.56, position: [1.3, 140, 30] }); m.triggerRepaint(); }, () => { const m = window.__atlasMap.raw; m.setLight({ anchor: "viewport", color: "#fff6ea", intensity: 0.56, position: [1.3, 140, 55] }); m.triggerRepaint(); }],
];
const rows = [];
await page.evaluate((expr) => { window.__oldExpr = expr; }, oldExpr);
for (const [name, off, on] of levers) {
	await page.evaluate(({ fn }) => eval(`(${fn})()`), { fn: off.toString() });
	const png = await shoot(name);
	const d = await diff(basePng, png);
	await page.evaluate(({ fn }) => eval(`(${fn})()`), { fn: on.toString() });
	await page.waitForTimeout(800);
	rows.push({ lever: name, ...d });
	console.log(name.padEnd(6), JSON.stringify(d));
}
await browser.close();
console.log(JSON.stringify(rows, null, 1));
