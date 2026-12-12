#!/usr/bin/env node
/**
 * The shipped default look on every surface, at the real clock and at a forced 23:00.
 *
 *   xvfb-run -a node scripts/capture-surfaces.mjs [base]
 *
 * Five live-map surfaces: home background, regional map, city map, area workspace and the
 * map's listing detail. Desktop 1440x900 and phone 390x844, no query params except the clock
 * door for the night pair. The default is the model look; `?look=landscape` is the A/B door.
 */
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const base = (process.argv[2] ?? "http://127.0.0.1:4348").replace(/\/$/, "");
const out = "/home/admin/hp-atlas-living-light/docs/evidence/atlas-first-light/ship/surfaces";
const date = "2026-12-12";
mkdirSync(out, { recursive: true });

const surfaces = [
	{ key: "home", url: "/", activate: "scroll" },
	{ key: "region", url: "/map", activate: "click" },
	{ key: "city", url: "/map?city=tulum", activate: "click" },
	{ key: "area", url: "/explore?city=tulum&hood=aldea%20zama", activate: "workspace" },
	{ key: "detail", url: "/map?city=tulum&dev=yuum-lum", activate: "click" },
];
const clocks = [
	{ key: "now", suffix: "" },
	{ key: "night", suffix: `t=23:00&date=${date}` },
];
const viewports = [
	{ key: "desktop", width: 1440, height: 900, mobile: false },
	{ key: "phone", width: 390, height: 844, mobile: true },
];

const browser = await chromium.launch({ headless: false, args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader"] });
const metrics = { base, when: new Date().toISOString(), date, frames: [], errors: [] };

for (const viewport of viewports) {
	const context = await browser.newContext({
		viewport: { width: viewport.width, height: viewport.height },
		deviceScaleFactor: 1,
		isMobile: viewport.mobile,
		hasTouch: viewport.mobile,
	});
	const page = await context.newPage();
	let errors = [];
	page.on("pageerror", (e) => errors.push(String(e).slice(0, 240)));
	page.on("console", (m) => { if (m.type() === "error") errors.push(`console ${m.text().slice(0, 200)}`); });

	for (const clock of clocks) {
		for (const surface of surfaces) {
			errors = [];
			const url = `${base}${surface.url}${surface.url.includes("?") ? "&" : "?"}${clock.suffix}`;
			await page.goto(url, { waitUntil: "domcontentloaded", timeout: 180000 });
			await page.waitForTimeout(1100);
			if (surface.activate === "scroll") {
				await page.mouse.wheel(0, 900);
			} else if (surface.activate === "click") {
				const button = page.locator("[data-map-activate]").first();
				if (await button.count()) await button.click({ timeout: 30000 }).catch(() => {});
			}
			await page.waitForFunction(() => Boolean(window.__atlasMap), null, { timeout: 120000 }).catch(() => {});
			await page.waitForFunction(() => {
				const a = window.__atlasMap;
				return Boolean(a) && !a.raw.isMoving();
			}, null, { timeout: 120000 }).catch(() => {});
			await page.waitForTimeout(2400);
			if (surface.activate === "scroll") {
				await page.evaluate(() => window.scrollTo(0, 0));
				await page.waitForTimeout(1800);
			}
			const state = await page.evaluate(() => {
				const a = window.__atlasMap;
				if (!a) return { map: false };
				const m = a.raw;
				const paint = (id, prop) => { try { return m.getPaintProperty(id, prop); } catch { return null; } };
				return {
					map: true,
					look: a.look,
					clock: window.__atlasClock ?? null,
					zoom: +m.getZoom().toFixed(2),
					center: [m.getCenter().lng, m.getCenter().lat].map((v) => +v.toFixed(4)),
					earthPattern: paint("earth", "fill-pattern"),
					waterPattern: paint("water", "fill-pattern"),
					places: paint("places", "text-color"),
					shade: (() => { try { return m.getLayer("first-light-shade") ? { visibility: m.getLayoutProperty("first-light-shade", "visibility"), opacity: paint("first-light-shade", "raster-opacity") } : null; } catch { return null; } })(),
				};
			});
			const file = `${surface.key}-${clock.key}-${viewport.key}.jpg`;
			await page.screenshot({ path: `${out}/${file}`, type: "jpeg", quality: 92 });
			const frame = { surface: surface.key, clock: clock.key, viewport: viewport.key, file, url, ...state, errors: [...new Set(errors)].slice(0, 6) };
			metrics.frames.push(frame);
			console.log(file, JSON.stringify({ look: state.look, state: state.clock?.state, label: state.clock?.label, zoom: state.zoom, shade: state.shade, errors: frame.errors }));
			writeFileSync(`${out}/metrics.json`, `${JSON.stringify(metrics, null, 2)}\n`);
		}
	}
	await context.close();
}
metrics.errors = [...new Set(metrics.frames.flatMap((f) => f.errors))].slice(0, 10);
writeFileSync(`${out}/metrics.json`, `${JSON.stringify(metrics, null, 2)}\n`);
console.log(JSON.stringify({ frames: metrics.frames.length, errors: metrics.errors }, null, 1));
await browser.close();
