#!/usr/bin/env node
/**
 * The city still arrives with a flight when the region's controller is cold.
 *
 *   xvfb-run -a node scripts/verify-atlas-entry.mjs [baseUrl]
 *
 * A deploy clears the browser's cache, so the reader can click a city on the server-rendered
 * region before its fragment controller has run. The link is a real link: the city page then
 * loads as a document, not as a swapped fragment. It must still open with the descent rather
 * than the plain ease to the destination - the referrer names the region.
 *
 * The test deliberately holds the region's scripts back so the click cannot be intercepted
 * (sessionStorage stays empty, which proves the race was real), then asserts the descent runs.
 * A direct visit has no such referrer and must still open at its destination.
 */
import { createRequire } from "node:module";
import assert from "node:assert/strict";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const base = (process.argv[2] ?? "http://localhost:4336").replace(/\/$/, "");
const browser = await chromium.launch({ args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader"] });
const results = [];
const ok = (label) => {
	results.push(label);
	console.log(`ok   ${label}`);
};
const sample = (page) =>
	page.evaluate(() => {
		const map = window.__atlasMap;
		if (!map?.raw) return null;
		return {
			zoom: +map.raw.getZoom().toFixed(3),
			pitch: +map.raw.getPitch().toFixed(2),
			descending: map.descending === true,
		};
	});

// --- the cold click: a document load from the region, not a fragment swap -------------------
{
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
	let pass = false;
	await context.route("**/*", async (route) => {
		// Only the region's own controllers are held back; the city page loads normally once
		// the document has navigated.
		if (!pass && route.request().resourceType() === "script") return route.abort();
		return route.continue();
	});
	const page = await context.newPage();
	page.on("framenavigated", (frame) => {
		if (frame === page.mainFrame() && /[?&]city=/.test(frame.url())) pass = true;
	});
	await page.goto(`${base}/explore`, { waitUntil: "commit", timeout: 180000 });
	await page.waitForSelector("[data-entry-city][href*='city=tulum']", { timeout: 60000 });
	await page.evaluate(() => document.querySelector("[data-entry-city][href*='city=tulum']").click());
	await page.waitForFunction(() => Boolean(window.__atlasMap), null, { timeout: 180000 });
	const entered = await page.evaluate(() => ({
		referrer: document.referrer,
		stored: sessionStorage.getItem("atlas:descent"),
		url: location.href,
	}));
	assert.ok(/\/explore$/.test(new URL(entered.referrer).pathname), `entry: the click was a document load from the region (${entered.referrer})`);
	assert.equal(entered.stored, null, "entry: the fragment controller never ran, so this is the cold path");

	const frames = [];
	for (let index = 0; index < 340; index += 1) {
		const at = Date.now();
		const pose = await sample(page).catch(() => null);
		if (pose) frames.push({ at, ...pose });
		await page.waitForTimeout(100);
	}
	assert.ok(frames.length > 30, `entry: the map reported poses (${frames.length})`);
	assert.ok(frames.some((frame) => frame.zoom <= 9.25), `entry: it starts at the region's own view (lowest ${Math.min(...frames.map((frame) => frame.zoom)).toFixed(2)})`);
	assert.ok(frames.some((frame) => frame.descending), "entry: the descent is running");
	assert.ok(Math.max(...frames.map((frame) => frame.zoom)) >= 15.9, `entry: it reaches the city (highest ${Math.max(...frames.map((frame) => frame.zoom)).toFixed(2)})`);
	assert.ok(Math.max(...frames.map((frame) => frame.pitch)) >= 55, "entry: it tips onto the roofs");
	ok(`entry: a cold click on the region still flies in (${Math.min(...frames.map((frame) => frame.zoom)).toFixed(2)} -> ${Math.max(...frames.map((frame) => frame.zoom)).toFixed(2)}, pitch ${Math.max(...frames.map((frame) => frame.pitch)).toFixed(0)})`);
	await context.close();
}

// --- a direct visit: still the destination, no descent --------------------------------------
{
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
	const page = await context.newPage();
	await page.goto(`${base}/explore?city=tulum`, { waitUntil: "domcontentloaded", timeout: 180000 });
	await page.waitForFunction(() => Boolean(window.__atlasMap), null, { timeout: 180000 });
	const entered = await page.evaluate(() => ({ referrer: document.referrer, stored: sessionStorage.getItem("atlas:descent") }));
	assert.equal(entered.referrer, "", "direct: a typed or shared URL has no referrer");
	const frames = [];
	for (let index = 0; index < 90; index += 1) {
		const pose = await sample(page).catch(() => null);
		if (pose) frames.push(pose);
		await page.waitForTimeout(100);
	}
	assert.ok(frames.every((frame) => frame.zoom >= 12), `direct: it opens at the city, not the region (lowest ${Math.min(...frames.map((frame) => frame.zoom)).toFixed(2)})`);
	assert.ok(frames.every((frame) => !frame.descending), "direct: no descent on a deep link");
	ok(`direct: a shared city URL still opens at its destination (${frames.at(-1).zoom.toFixed(2)} / ${frames.at(-1).pitch.toFixed(0)})`);
	await context.close();
}

console.log(`\n${results.length} entry checks passed`);
await browser.close();
