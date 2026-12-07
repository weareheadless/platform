/**
 * Round 10 captures: the instrument surface and the six readout highlights.
 *
 *   cd /home/admin/shot && node /home/admin/hp-atlas/scripts/capture-round10.mjs <base> [outDir]
 *
 * Never opens an image; the reviewer does. Writes the camera, the active readout and the
 * frame counter next to each shot in shots/round10/report.json.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire("/home/admin/shot/");
const { chromium } = require("playwright");

const base = process.argv[2] ?? "http://127.0.0.1:4341";
const out = process.argv[3] ?? "/home/admin/hp-atlas/shots/round10";
mkdirSync(out, { recursive: true });

const browser = await chromium.launch({ args: ["--disable-gpu", "--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--no-sandbox"] });
const report = [];

async function shot(name, path, { width = 1440, height = 900, readout = null, full = false, reduced = false, wait = 1400 } = {}) {
	const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, reducedMotion: reduced ? "reduce" : "no-preference" });
	const tab = await context.newPage();
	await tab.goto(`${base}${path}`, { waitUntil: "load", timeout: 120000 });
	await tab.waitForFunction(() => document.querySelector("[data-map]")?.classList.contains("is-live"), null, { timeout: 30000 }).catch(() => {});
	await tab.evaluate(async () => {
		await document.fonts.ready;
		for (const face of document.fonts) await face.load().catch(() => {});
	}).catch(() => {});
	if (readout) {
		await tab.evaluate((id) => document.querySelector(`[data-readout="${id}"]`)?.click(), readout);
	}
	await tab.waitForTimeout(wait);
	await tab.evaluate(() => window.scrollTo(0, 0));
	await tab.waitForTimeout(200);
	const state = await tab.evaluate(() => ({
		hash: location.hash,
		readout: window.__atlasReadout?.active ?? null,
		tour: window.__atlasTour ?? null,
		camera: window.__atlasMap?.camera?.() ?? null,
		frames: window.__atlasFrames ?? null,
		sky: document.querySelector("[data-sun-state]")?.textContent ?? null,
	}));
	const file = `${out}/${name}.png`;
	await tab.screenshot({ path: file, type: "png", fullPage: full, timeout: 120000 });
	report.push({ name, file, ...state });
	console.log(file, JSON.stringify(state));
	await context.close();
}

await shot("home-noon-desktop", "/?t=2026-12-07T12:30");
await shot("home-golden-desktop", "/?t=2026-12-07T17:30");
await shot("home-night-desktop", "/?t=2026-12-07T21:00");
await shot("home-night-phone", "/?t=2026-12-07T21:00", { width: 390, height: 844 });
for (const id of ["waves", "sea", "sun", "beach", "median", "fx"]) {
	await shot(`readout-${id}`, "/?t=2026-12-07T12:30", { readout: id });
}
await shot("listing-desktop", "/listings/kolmena?t=2026-12-07T12:30", { full: true });
await shot("overview-zoom9", "/?t=2026-12-07T12:30&zoom=9", { wait: 2200 });
await shot("home-reduced-motion", "/?t=2026-12-07T12:30", { reduced: true });

writeFileSync(`${out}/report.json`, JSON.stringify(report, null, 1));
await browser.close();
console.log(`${report.length} captures in ${out}`);
