/**
 * Before/after captures for the CSS-weight change: the home, a town and a listing, en and es,
 * 1440 and 390, reduced motion (a static map, so the only difference can be the CSS), at a
 * fixed sun time so the HUD does not change between runs.
 *
 *   cd /home/admin/shot && node /home/admin/hp-atlas/scripts/visual-capture.mjs <base> <outDir>
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire("/home/admin/shot/");
const { chromium } = require("playwright");

const base = process.argv[2] ?? "http://127.0.0.1:4341";
const out = process.argv[3] ?? "/home/admin/hp-atlas/shots/before";
mkdirSync(out, { recursive: true });

const pages = [
	["home", "/"],
	["town", "/towns/playa-del-carmen"],
	["listing", "/listings/kolmena"],
];
const viewports = [
	["desktop", 1440, 900],
	["phone", 390, 844],
];
const sun = "2026-12-07T12:30";

const browser = await chromium.launch({ args: ["--disable-gpu", "--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--no-sandbox"] });
const files = [];
/** The live map canvas is not pixel-stable run to run; its rect is recorded so the diff can skip it. */
const mapRegions = {};
for (const [name, path] of pages) {
	for (const locale of ["en", "es"]) {
		for (const [viewport, width, height] of viewports) {
			const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, reducedMotion: "reduce" });
			const tab = await context.newPage();
			const localized = locale === "es" ? (path === "/" ? "/es" : `/es${path}`) : path;
			await tab.goto(`${base}${localized}?t=${sun}`, { waitUntil: "load", timeout: 120000 });
			// The fonts are `font-display: optional`, so a cold first paint can keep the fallback
			// metrics for the whole page. One reload with the fonts cached makes both runs use
			// the same faces; the map assets are warm too, so the only variable is the CSS.
			await tab.reload({ waitUntil: "load", timeout: 120000 });
			await tab.waitForFunction(() => document.querySelector("[data-map]")?.classList.contains("is-live"), null, { timeout: 30000 }).catch(() => {});
			await tab.evaluate(async () => {
				await document.fonts.ready;
				for (const face of document.fonts) await face.load().catch(() => {});
				await document.fonts.ready;
			}).catch(() => {});
			// Walk the page so lazy images and the map's late work are all in, then return to the
			// top: a full-page shot must not race a lazy load.
			await tab.evaluate(async () => {
				const step = Math.round(window.innerHeight * 0.8);
				for (let y = 0; y < document.documentElement.scrollHeight; y += step) {
					window.scrollTo(0, y);
					await new Promise((resolve) => setTimeout(resolve, 70));
				}
				window.scrollTo(0, document.documentElement.scrollHeight);
				await new Promise((resolve) => setTimeout(resolve, 350));
				await Promise.all([...document.images].map((image) => (image.complete ? null : new Promise((resolve) => { image.onload = resolve; image.onerror = resolve; }))));
			}).catch(() => {});
			await tab.waitForTimeout(1200);
			await tab.evaluate(() => window.scrollTo(0, 0));
			await tab.waitForTimeout(250);
			const file = `${out}/${name}-${locale}-${viewport}.png`;
			mapRegions[`${name}-${locale}-${viewport}.png`] = await tab.evaluate(() =>
				[...document.querySelectorAll(".ca-map, .ca-map__mount, [data-map]")].map((element) => {
					const rect = element.getBoundingClientRect();
					return { x: Math.round(rect.left), y: Math.round(rect.top + window.scrollY), w: Math.round(rect.width), h: Math.round(rect.height) };
				}),
			);
			await tab.screenshot({ path: file, type: "png", fullPage: true, timeout: 120000 });
			files.push(file);
			console.log(file);
			await context.close();
		}
	}
}
await browser.close();
writeFileSync(`${out}/map-regions.json`, JSON.stringify(mapRegions, null, 1));
console.log(`${files.length} captures in ${out}`);
