#!/usr/bin/env node
/**
 * Still frames of one listing pin in the 3D world, for before/after comparison of the
 * lat/lng -> world-anchor conversion.
 *
 *   PLAYWRIGHT_REQUIRE_FROM=/home/admin/shot/ node scripts/capture-atlas-pin-placement.mjs \
 *     http://127.0.0.1:4402 <label> <outDir> [slug]
 *
 * The world package is whatever the server currently ships, so run this once against the
 * old package and once against the new one, with the same label/slug, and compare.
 * SwiftShader is the software fallback: frames are real renders of the real page.
 */
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");

const base = (process.argv[2] ?? "http://127.0.0.1:4348").replace(/\/$/, "");
const label = process.argv[3] ?? "unlabelled";
const outDir = `${(process.argv[4] ?? "/home/admin/.cache/opencode-tmp/atlas-pin-placement").replace(/\/$/, "")}/${label}/`;
const slug = process.argv[5] ?? "sagrad-ha";
// The results browser pages by 12, so a listing deep in the alphabetical list needs its page.
const listPath = process.argv[6] ?? "/explore?town=tulum&sort=name&page=10";
mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch({ args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader"] });
const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
// A save-data visitor keeps the press-to-engage path, so the world mounts exactly once,
// when asked, and no idle auto-mount races the camera moves below.
await context.addInitScript(() => {
	Object.defineProperty(navigator, "connection", { configurable: true, value: { saveData: true, effectiveType: "4g" } });
});
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));

const frames = [];
const shot = async (name, note) => {
	await page.screenshot({ path: `${outDir}${name}.png`, timeout: 120000 });
	frames.push({ name, note, file: `${label}/${name}.png` });
	console.log(`shot ${label}/${name} ${note}`);
};

// The camera pose rounds to 0.1 in the readout; require it to hold across two reads
// half a second apart, then take the shot, so the still matches the pose it claims.
const settle = async () => {
	let previous = "";
	for (let i = 0; i < 40; i++) {
		await page.waitForTimeout(500);
		const state = await page.evaluate(() => {
			const world = document.querySelector(".ce")?.__atlasWorld;
			const cam = world?.getCamera?.();
			return cam ? JSON.stringify(cam.pose, (k, v) => (typeof v === "number" ? Math.round(v * 10) / 10 : v)) : "";
		});
		if (state && state === previous) return state;
		previous = state;
	}
	return previous;
};

await page.goto(`${base}${listPath}`, { waitUntil: "networkidle", timeout: 120000 });
await page.click("[data-world-activate]");
await page.waitForFunction(() => {
	const ce = document.querySelector(".ce");
	const st = ce?.__atlasWorld?.getState?.();
	return Boolean(st) && (st.status === "ready" || st.status === "degraded") && ce.classList.contains("is-world-live");
}, null, { timeout: 180000 });
await settle();

// Select the listing from the results panel; the pin then anchors to its real coordinate.
await page.evaluate((wanted) => {
	const link = document.querySelector(`[data-explore-row] a[data-select-slug="${wanted}"]`);
	link?.closest("[data-explore-row]")?.scrollIntoView({ block: "center" });
	link?.click();
}, slug);
await page.waitForFunction((wanted) => document.querySelector(".ce")?.dataset.selected === wanted, slug, { timeout: 60000 }).catch(async (error) => {
	const available = await page.evaluate(() => [...document.querySelectorAll("[data-explore-row]")].map((n) => n.getAttribute("data-slug")));
	throw new Error(`selection of ${slug} failed: ${error.message}; rows=${JSON.stringify(available.slice(0, 20))} count=${available.length}`);
});
await settle();

const packageId = await page.evaluate(() => {
	const st = document.querySelector(".ce").__atlasWorld.getState();
	return st.assetBase || null;
});
const frame = await page.evaluate(() => document.querySelector(".ce").__atlasWorld.coordinateFrame());

// City view: the whole town and the coast, where a swapped northing moves the pin into the sea.
await page.click("#view-city");
await settle();
await shot("city", "city view, selected listing pin");

// Neighbourhood view: the pin at street scale, where the error should be a rooftop at most.
await page.click("#view-neighbourhood");
await settle();
await shot("neighbourhood", "neighbourhood view, selected listing pin");

const state = await page.evaluate(() => {
	const ce = document.querySelector(".ce");
	const world = ce.__atlasWorld;
	const cam = world.getCamera();
	const pin = document.querySelector("#areaPin")?.getBoundingClientRect();
	const ring = document.querySelector("#areaPin .ring")?.getBoundingClientRect();
	return {
		selected: ce.dataset.selected,
		pose: cam?.pose,
		activeView: cam?.activeView,
		pin: pin && { left: Math.round(pin.left), top: Math.round(pin.top), width: Math.round(pin.width) },
		ring: ring && { left: Math.round(ring.left), top: Math.round(ring.top), width: Math.round(ring.width) },
	};
});
console.log(JSON.stringify({ label, slug, packageId, frame, frames, state, errors: errors.slice(0, 5) }, null, 2));
await context.close();
await browser.close();
