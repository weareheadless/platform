import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire("/home/admin/shot/");
const { chromium } = require("playwright");
const base = process.argv[2] ?? "http://localhost:4340";
const out = new URL("../docs/evidence/atlas-arrival/", import.meta.url).pathname;
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({
	headless: false,
	args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader"],
});

const camera = async (page) =>
	page.evaluate(() => {
		const map = window.__atlasMap?.raw;
		if (!map) return { map: false };
		const center = map.getCenter();
		return {
			map: true,
			ms: Math.round(performance.now()),
			zoom: +map.getZoom().toFixed(2),
			pitch: +map.getPitch().toFixed(1),
			bearing: +map.getBearing().toFixed(1),
			center: [+center.lng.toFixed(5), +center.lat.toFixed(5)],
			volumes: map.queryRenderedFeatures({ layers: ["buildings"] }).length,
			descending: Boolean(window.__atlasMap.descending),
		};
	});

// The actual discovery entry carries the still and selection intent; a deep city URL bypasses
// the opening film and cannot be used for arrival evidence.
const film = async (name, action = null) => {
	const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
	const page = await context.newPage();
	const errors = [];
	page.on("pageerror", (error) => errors.push(String(error)));
	await page.goto(`${base}/explore`, { waitUntil: "domcontentloaded", timeout: 180000 });
	await page.locator('[data-entry-city][data-city-name="Tulum"]').click();
	// The dev server can be recompiling the module this page needs; a fresh request retries
	// rather than reporting a film that never started.
	await page.waitForFunction(() => performance.getEntriesByType("mark").some((m) => m.name === "atlas:descent-start"), null, { timeout: 180000 });
	const start = Date.now();
	const frames = [];
	// The action is scheduled on the film's own clock, not between screenshots: a screenshot
	// takes seconds on a loaded box, so "the next frame after 4.7 s" can be the landing already.
	const act = action
		? (async () => {
			await page.waitForFunction(
				(at) => {
					const mark = performance.getEntriesByName("atlas:descent-start")[0];
					return Boolean(mark) && performance.now() - mark.startTime >= at;
				},
				action.at,
				{ timeout: 90000 },
			);
			if (action.kind === "hood") {
				await page.locator('.cw__hood[href*="hood=aldea"]').first().click();
				await page.waitForFunction(() => document.querySelector(".cw")?.dataset.hood === "aldea zama", null, { timeout: 30000 });
			} else if (action.kind === "wheel") {
				await page.mouse.move(700, 500);
				await page.mouse.wheel(0, 240);
			}
		})()
		: Promise.resolve();
	for (let i = 0; i < 40; i += 1) {
		await page.waitForTimeout(300);
		const elapsed = Date.now() - start;
		const state = await camera(page);
		const file = `${name}-${String(i).padStart(2, "0")}.png`;
		await page.screenshot({ path: `${out}/${file}` });
		frames.push({ frame: i, elapsed: Date.now() - start, file, ...state, hood: await page.locator(".cw").getAttribute("data-hood") });
		if (state.map && !state.descending && elapsed > 10500) break;
	}
	await act;
	const summary = {
		name,
		frames,
		errors,
		settled: await camera(page),
		settleMark: await page.evaluate(() => performance.getEntriesByName("atlas:city-settled").at(-1)?.startTime ?? null),
		marks: await page.evaluate(() => Object.fromEntries(performance.getEntriesByType("mark").map((mark) => [mark.name, Math.round(mark.startTime)]))),
	};
	writeFileSync(`${out}/${name}.json`, JSON.stringify(summary, null, 2));
	await context.close();
	return summary;
};

const noChoice = await film("no-choice");
const hood = await film("hood-midflight", { kind: "hood", at: 3600 });
const wheel = await film("wheel-midflight", { kind: "wheel", at: 3600 });
const reducedContext = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: "reduce" });
const reduced = await reducedContext.newPage();
await reduced.goto(`${base}/explore`, { waitUntil: "domcontentloaded", timeout: 120000 });
await reduced.locator('[data-entry-city][data-city-name="Tulum"]').click();
await reduced.waitForFunction(() => window.__atlasMap?.raw && !window.__atlasMap.descending, null, { timeout: 120000 });
await reduced.screenshot({ path: `${out}/reduced-motion.png` });
const reducedState = await camera(reduced);
writeFileSync(`${out}/reduced-motion.json`, JSON.stringify(reducedState, null, 2));
await reducedContext.close();
await browser.close();
console.log(JSON.stringify({ noChoice: noChoice.settled, hood: hood.settled, wheel: wheel.settled, reduced: reducedState }, null, 2));
