#!/usr/bin/env node
/**
 * The other pages that carry a map: does the switch boot them, and does the dot style still
 * paint? Not part of the lever evidence — a guard that the coast work did not break the rest.
 *
 *   xvfb-run -a node smoke-pages.mjs [base]
 */
import { createRequire } from "node:module";
const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const base = (process.argv[2] ?? "http://127.0.0.1:4347").replace(/\/$/, "");
const FLAGS = ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--disable-dev-shm-usage"];
const browser = await chromium.launch({ headless: false, args: FLAGS });

for (const path of ["/", "/listings", "/map"]) {
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
	const page = await context.newPage();
	const errors = [];
	page.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
	await page.goto(`${base}${path}`, { waitUntil: "domcontentloaded", timeout: 300000 });
	await page.waitForTimeout(6000);
	const state = await page.evaluate(() => {
		const fig = document.querySelector("[data-map]");
		const api = window.__atlasMap;
		return {
			figure: Boolean(fig),
			enhance: fig?.dataset.enhance ?? null,
			grainLayer: Boolean(document.querySelector(".ca-map__grain")),
			map: Boolean(api),
			ratio: api ? api.raw.getPixelRatio() : null,
			renders: window.__atlasRenders ?? null,
			live: fig?.classList.contains("is-live") ?? null,
		};
	});
	console.log(path, JSON.stringify(state), errors.length ? JSON.stringify(errors) : "no page errors");
	await context.close();
}
await browser.close();
