#!/usr/bin/env node
/**
 * Before/after captures for the Atlas art pass. Same states, same camera, same selected home.
 *
 *   node scripts/immersive-art-capture.mjs before|after
 *
 * Writes docs/evidence/immersive-art-pass/<label>-*.jpg and <label>.json with the measured
 * camera per capture. The map is made idle and resized before each shot; the canvas rectangle
 * is asserted equal to its mount.
 */
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const label = process.argv[2] ?? "before";
const base = (process.argv[3] ?? "http://localhost:4336").replace(/\/$/, "");
const dir = "/home/admin/hp-atlas-living/docs/evidence/immersive-art-pass";
mkdirSync(dir, { recursive: true });

const browser = await chromium.launch({ args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader"] });

const settle = async (page) => {
	await page.waitForFunction(() => document.querySelector(".cw .ca-map.is-live"), null, { timeout: 120000 });
	await page.waitForFunction(() => window.__atlasMap && !window.__atlasMap.raw.isMoving(), null, { timeout: 60000 });
	await page.waitForTimeout(900);
	await page.evaluate(async () => {
		const map = window.__atlasMap.raw;
		map.resize();
		map.triggerRepaint();
		await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
	});
	await page.waitForTimeout(250);
	const rects = await page.evaluate(() => {
		const canvas = window.__atlasMap.raw.getCanvas();
		const mount = document.querySelector("[data-map-mount]");
		const c = canvas.getBoundingClientRect();
		const m = mount.getBoundingClientRect();
		return { canvas: { w: c.width, h: c.height }, mount: { w: m.width, h: m.height } };
	});
	if (Math.abs(rects.canvas.w - rects.mount.w) > 1 || Math.abs(rects.canvas.h - rects.mount.h) > 1) {
		throw new Error(`canvas ${rects.canvas.w}x${rects.canvas.h} != mount ${rects.mount.w}x${rects.mount.h}`);
	}
};

const camera = (page) =>
	page.evaluate(() => {
		const map = window.__atlasMap.raw;
		return {
			zoom: +map.getZoom().toFixed(3),
			pitch: +map.getPitch().toFixed(2),
			bearing: map.getBearing(),
			center: map.getCenter().toArray().map((value) => +value.toFixed(6)),
			canvas: { w: map.getCanvas().clientWidth, h: map.getCanvas().clientHeight },
		};
	});

const run = async (name, viewport, path, options = {}) => {
	const context = await browser.newContext({ viewport, isMobile: Boolean(options.mobile), hasTouch: Boolean(options.mobile), deviceScaleFactor: options.mobile ? 2 : 1 });
	const page = await context.newPage();
	const errors = [];
	page.on("pageerror", (error) => errors.push(String(error).slice(0, 300)));
	await page.goto(`${base}${path}`, { waitUntil: "networkidle", timeout: 120000 });
	await settle(page);
	if (options.home) {
		await page.locator(`[data-row][data-slug="${options.home}"] a`).click();
		await page.waitForFunction(() => !window.__atlasMap.raw.isMoving(), null, { timeout: 30000 });
		await page.waitForTimeout(500);
	}
	const shot = `${dir}/${label}-${name}.jpg`;
	await page.screenshot({ path: shot, type: "jpeg", quality: 90, ...(options.clip ? { clip: options.clip } : {}) });
	const state = { name, viewport, path, home: options.home ?? null, camera: await camera(page), shot, errors };
	await context.close();
	return state;
};

const results = [];
results.push(await run("1440-area", { width: 1440, height: 1000 }, "/explore?city=tulum&hood=aldea%20zama"));
results.push(await run("1440-home", { width: 1440, height: 1000 }, "/explore?city=tulum&hood=aldea%20zama", { home: "the-curve" }));
results.push(await run("1024-area", { width: 1024, height: 1000 }, "/explore?city=tulum&hood=aldea%20zama"));
results.push(await run("390-area", { width: 390, height: 844 }, "/explore?city=tulum&hood=aldea%20zama", { mobile: true, clip: { x: 0, y: 0, width: 390, height: 430 } }));
results.push(await run("1440-city", { width: 1440, height: 1000 }, "/explore?city=tulum"));

writeFileSync(`${dir}/${label}.json`, `${JSON.stringify({ label, at: new Date().toISOString(), results }, null, 2)}\n`);
for (const result of results) console.log(result.name, JSON.stringify(result.camera));
await browser.close();
