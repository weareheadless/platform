#!/usr/bin/env node
/**
 * The walk's tilt band, measured on the page.
 *
 *   xvfb-run -a node scripts/capture-atlas-walk-tilt.mjs [base] [outDir]
 *
 * The band is 68-78 deg desktop / 64-74 phone (see `WALK_HOME_LIFT` in journey.ts). This
 * captures the three moments the owner judges and the numbers that say what it costs:
 *
 *   still-walk-midleg-{desktop,phone}.jpg   halfway between two homes
 *   still-preclose-desktop.jpg              the last twelfth of a leg, tipping onto a home
 *   still-flight-midarc-desktop.jpg         the page's own click flight, at its highest pitch
 *   still-home-desktop.jpg                  at rest on a home, where the roofs must still read
 *   filmstrip.jpg                           ten compositor frames of one 3000 px walk
 *   metrics.json                            pitch band, horizon row, draw calls, idle renders
 *
 * The horizon is read in pixels, not from a formula: the first row of each of six columns that
 * stops being the style's flat background. The geometric line is `0.5 - 1.5 / tan(pitch)` as a
 * fraction of the canvas, and the difference between the two is the gap to the last tile drawn.
 */
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const base = (process.argv[2] ?? "http://127.0.0.1:4341").replace(/\/$/, "");
const out = (process.argv[3] ?? "/home/admin/atlas-live-check/walk-tilt").replace(/\/$/, "");
mkdirSync(out, { recursive: true });

const MID_LEG = 1.5;
const PRE_CLOSE = 2.88;
const FILM_PX = 3000;
const FILM_PX_PER_S = 700;
const HIDE = ".cw__rail,.cw__context,.cw__poi-card,.cw__places-card,.cw__bloom,.ca-map__hud,.ca-inst,.cw__trail";

const browser = await chromium.launch({ headless: false, args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader"] });
const metrics = { base, when: new Date().toISOString(), desktop: {}, phone: {} };
const errors = [];

const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
// Every GL draw call, counted at the context: the renderer's own accounting, not a guess.
await context.addInitScript(() => {
	globalThis.__gl = { draws: 0 };
	for (const proto of [globalThis.WebGL2RenderingContext?.prototype, globalThis.WebGLRenderingContext?.prototype]) {
		if (!proto) continue;
		for (const name of ["drawElements", "drawArrays", "drawElementsInstanced", "drawArraysInstanced", "multiDrawElementsWEBGL", "multiDrawArraysWEBGL"]) {
			const original = proto[name];
			if (typeof original !== "function") continue;
			proto[name] = function patched(...args) {
				globalThis.__gl.draws += 1;
				return original.apply(this, args);
			};
		}
	}
});
const page = await context.newPage();
page.on("pageerror", (error) => errors.push(String(error).slice(0, 200)));
page.on("console", (message) => { if (message.type() === "error") errors.push(`console ${message.text().slice(0, 160)}`); });
await page.goto(`${base}/explore?city=tulum&hood=aldea%20zama`, { waitUntil: "domcontentloaded", timeout: 180000 });
await page.waitForFunction(() => {
	const app = window.__atlasMap;
	return Boolean(app) && app.descending !== true && !app.travelling?.() && !app.raw.isMoving();
}, null, { timeout: 180000 });
await page.waitForTimeout(2500);
const canvas = page.locator(".ca-map canvas").first();

/** Feed exactly `px` of wheel at `rate` px/s, the way a reader's scroll arrives. */
const walk = (px, rate = FILM_PX_PER_S) =>
	page.evaluate(
		({ px, rate }) =>
			new Promise((resolve) => {
				const stage = document.querySelector("[data-stage]");
				let fed = 0;
				let last = performance.now();
				const tick = (now) => {
					const dt = Math.min(0.2, Math.max(0, (now - last) / 1000));
					last = now;
					const step = Math.min(rate * dt, px - fed);
					fed += step;
					stage.dispatchEvent(new WheelEvent("wheel", { deltaY: step, deltaMode: 0, bubbles: true, cancelable: true }));
					if (fed < px) requestAnimationFrame(tick);
					else resolve();
				};
				requestAnimationFrame(tick);
			}),
		{ px, rate },
	);
const settle = async (ms = 1800) => {
	await page.waitForFunction(() => !window.__atlasMap.travelling(), null, { timeout: 60000 }).catch(() => {});
	await page.waitForTimeout(ms);
};
const pose = () =>
	page.evaluate(() => {
		const map = window.__atlasMap.raw;
		return {
			pitch: +map.getPitch().toFixed(2),
			zoom: +map.getZoom().toFixed(2),
			bearing: +map.getBearing().toFixed(2),
			progress: +window.__atlasMap.progress().toFixed(3),
			pad: map.getPadding(),
			canvas: { w: map.getCanvas().clientWidth, h: map.getCanvas().clientHeight },
			maxPitch: map.getMaxPitch(),
		};
	});

/** The GL draws of one repaint, and what it drew. Three repaints, median. */
const repaint = async (pitch) => {
	const counts = [];
	for (let index = 0; index < 3; index += 1) {
		await page.evaluate((p) => {
			const map = window.__atlasMap.raw;
			map.jumpTo({ center: map.getCenter(), zoom: map.getZoom(), bearing: map.getBearing(), pitch: p });
		}, pitch);
		await page.waitForTimeout(900);
		const before = await page.evaluate(() => globalThis.__gl.draws);
		await page.waitForTimeout(900);
		counts.push((await page.evaluate(() => globalThis.__gl.draws)) - before);
	}
	const features = await page.evaluate(() => {
		const map = window.__atlasMap.raw;
		const c = map.getCanvas();
		let total = 0;
		for (let x = 0.1; x < 1; x += 0.1) for (let y = 0.1; y < 1; y += 0.1) total += map.queryRenderedFeatures([c.clientWidth * x, c.clientHeight * y]).length;
		return total;
	});
	// A sample of 0 means the box drew no frame inside the window, not a free frame: only the
	// repaints that actually happened count.
	const painted = counts.filter((count) => count > 0).sort((a, b) => a - b);
	return { counts, drawsMin: painted[0] ?? 0, drawsMax: painted.at(-1) ?? 0, features };
};

/** Where the map's data stops, in pixels from the canvas top, down six columns. */
const horizonRows = (file, height) => {
	const columns = [];
	for (const fraction of [0.12, 0.3, 0.45, 0.6, 0.72, 0.86]) {
		const x = Math.round(fraction * 1440);
		const text = execFileSync(
			"convert",
			[file, "-crop", `40x${height}+${x}+0`, "+repage", "-fuzz", "3%", "-fill", "black", "+opaque", "#e7efea", "-fill", "white", "-opaque", "#e7efea", "-resize", `1x${height}!`, "-depth", "8", "txt:-"],
			{ maxBuffer: 1 << 26 },
		).toString();
		// white = the style's background, black = map data: the edge is the last background row
		// before the first column pixel that is not.
		let edge = null;
		for (const line of text.split("\n").slice(1)) {
			const match = /^0,(\d+): \((\d+)/.exec(line);
			if (!match) continue;
			if (Number(match[2]) / 255 < 0.55) break;
			edge = Number(match[1]);
		}
		columns.push(edge === null ? 0 : edge);
	}
	const median = [...columns].sort((a, b) => a - b)[3];
	return { columns, median, fraction: +(median / height).toFixed(3) };
};

const shot = async (name, options = {}) => {
	await canvas.screenshot({ path: `${out}/${name}-canvas.jpg`, type: "jpeg", quality: 90 });
	if (options.full) await page.screenshot({ path: `${out}/${name}.png`, ...options.full });
	const rows = horizonRows(`${out}/${name}-canvas.jpg`, (await pose()).canvas.h);
	metrics.desktop[name] = { ...(await pose()), horizon: rows };
	console.log(name, JSON.stringify(metrics.desktop[name]));
};

const hideChrome = () => page.evaluate((selector) => document.querySelectorAll(selector).forEach((node) => node.setAttribute("style", "visibility:hidden!important")), HIDE);
/** Put the page's own controls back: later steps click rows, and hidden rows cannot be clicked. */
const showChrome = () => page.evaluate((selector) => document.querySelectorAll(selector).forEach((node) => node.removeAttribute("style")), HIDE);

// --- the click flight, taken first: the list is freshly rendered and the row's handler is
// the one the page bound at boot, not a node a rebuild has replaced since.
let flew = false;
try {
	const slug = await page.evaluate(() => {
		// The home the record is already on re-frames instead of flying: pick another row.
		const current = document.querySelector("[data-row].is-selected")?.dataset.slug ?? document.querySelector(".cw").dataset.dev;
		const rows = [...document.querySelectorAll("[data-row][data-slug]")].filter((node) => !node.hidden && node.offsetParent !== null && node.dataset.slug !== current);
		return rows[0]?.dataset.slug ?? null;
	});
	const peak = page.evaluate(
		() =>
			new Promise((resolve) => {
				let best = 0;
				const started = performance.now();
				const tick = () => {
					const map = window.__atlasMap.raw;
					if (window.__atlasMap.travelling?.()) best = Math.max(best, map.getPitch());
					if (performance.now() - started < 9000) requestAnimationFrame(tick);
					else resolve(+best.toFixed(2));
				};
				requestAnimationFrame(tick);
			}),
	);
	// Re-selecting the area swaps the list in place, which is also what binds the row's own
	// handler: on a page loaded straight into a hood the server-rendered rows are still the
	// ones that would follow their href.
	await page.evaluate(() => document.querySelector('.cw__hood[href*="hood=aldea"]')?.click());
	await page.waitForTimeout(1600);
	await page.locator(`[data-row][data-slug="${slug}"] a`).first().click({ timeout: 15000 });
	for (let attempt = 0; attempt < 40; attempt += 1) {
		if (await page.evaluate(() => window.__atlasMap.travelling?.() === true)) {
			await canvas.screenshot({ path: `${out}/still-flight-midarc-desktop-canvas.jpg`, type: "jpeg", quality: 90 });
			flew = true;
			break;
		}
		await page.waitForTimeout(80);
	}
	metrics.desktop.flight = { slug, arcPitch: await peak, flew };
	await settle(1200);
} catch (error) {
	metrics.desktop.flight = { error: String(error).slice(0, 200) };
}

// --- at rest on a home: the landed frame, where the roofs still have to read -----------
if (!flew) await walk(1 * 1600);
await settle();
await hideChrome();
await shot("still-home-desktop", { full: {} });
await showChrome();

// --- mid-leg -------------------------------------------------------------------------
await walk(MID_LEG * 1600);
await settle();
await hideChrome();
await shot("still-walk-midleg-desktop", { full: {} });
await showChrome();
const bandPitch = (await pose()).pitch;
const atBand = await repaint(bandPitch);
const atFiftySix = await repaint(56);
metrics.desktop.cost = { bandPitch, atBand, atFiftySix };
await page.evaluate((pitch) => {
	const map = window.__atlasMap.raw;
	map.jumpTo({ center: map.getCenter(), zoom: map.getZoom(), bearing: map.getBearing(), pitch });
}, bandPitch);
await page.waitForTimeout(2200);

// --- the last twelfth of a leg ---------------------------------------------------------
await walk((PRE_CLOSE - MID_LEG) * 1600);
await settle();
await hideChrome();
await shot("still-preclose-desktop");
await showChrome();

// --- idle -----------------------------------------------------------------------------
const idleBefore = await page.evaluate(() => globalThis.__gl.draws);
await page.waitForTimeout(2000);
metrics.desktop.idleRenders = (await page.evaluate(() => globalThis.__gl.draws)) - idleBefore;

// --- phone, clipped so the canvas survives the shot -----------------------------------
const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
const phonePage = await phone.newPage();
await phonePage.goto(`${base}/explore?city=tulum&hood=aldea%20zama`, { waitUntil: "domcontentloaded", timeout: 180000 });
await phonePage.waitForFunction(() => {
	const app = window.__atlasMap;
	return Boolean(app) && app.descending !== true && !app.travelling?.() && !app.raw.isMoving();
}, null, { timeout: 180000 });
await phonePage.waitForTimeout(2000);
// A phone's walk selects a home as it goes, and the selection pushes a URL: a single long
// evaluate is destroyed by that navigation. Small steps, one per evaluate, survive it.
for (let fed = 0; fed < MID_LEG * 1600; fed += 120) {
	await phonePage
		.evaluate(() => {
			const stage = document.querySelector("[data-stage]");
			stage?.dispatchEvent(new WheelEvent("wheel", { deltaY: 120, deltaMode: 0, bubbles: true, cancelable: true }));
		})
		.catch(() => {});
	await phonePage.waitForTimeout(120);
}
await phonePage.waitForTimeout(2600);
await phonePage.screenshot({ path: `${out}/still-walk-midleg-phone.jpg`, clip: { x: 0, y: 0, width: 390, height: 820 }, type: "jpeg", quality: 90 });
metrics.phone.midleg = await phonePage.evaluate(() => {
	const map = window.__atlasMap.raw;
	return { pitch: +map.getPitch().toFixed(2), zoom: +map.getZoom().toFixed(2), canvas: { w: map.getCanvas().clientWidth, h: map.getCanvas().clientHeight }, maxPitch: map.getMaxPitch() };
});

// --- filmstrip: one continuous walk, ten compositor frames ----------------------------
const cdp = await context.newCDPSession(page);
const frames = [];
cdp.on("Page.screencastFrame", (frame) => {
	frames.push({ data: frame.data, at: Date.now() });
	cdp.send("Page.screencastFrameAck", { sessionId: frame.sessionId }).catch(() => {});
});
await hideChrome();
await cdp.send("Page.startScreencast", { format: "jpeg", quality: 80, maxWidth: 1440, maxHeight: 900, everyNthFrame: 1 });
await walk(FILM_PX);
await page.waitForTimeout(1200);
await cdp.send("Page.stopScreencast").catch(() => {});
const picks = [];
for (let index = 0; index < 10; index += 1) picks.push(frames[Math.min(frames.length - 1, Math.round((index * (frames.length - 1)) / 9))]);
for (const [index, frame] of picks.entries()) writeFileSync(`${out}/film-${index}.jpg`, Buffer.from(frame.data, "base64"));
execFileSync("convert", [...picks.map((_, index) => `${out}/film-${index}.jpg`), "-resize", "360x", "+append", `${out}/filmstrip.jpg`]);
metrics.filmstrip = { frames: frames.length, spanPx: FILM_PX };

metrics.errors = [...new Set(errors)].slice(0, 10);
writeFileSync(`${out}/metrics.json`, `${JSON.stringify(metrics, null, 2)}\n`);
console.log("idle renders", metrics.desktop.idleRenders, "| flight", JSON.stringify(metrics.desktop.flight), "| cost", JSON.stringify(metrics.desktop.cost));
console.log("errors", metrics.errors);
await browser.close();
