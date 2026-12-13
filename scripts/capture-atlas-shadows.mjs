#!/usr/bin/env node
/**
 * R2: the town's cast shadows, measured at the brief's poses.
 *
 *   xvfb-run -a node scripts/capture-atlas-shadows.mjs [baseUrl] [outDir]
 *
 * Headed chromium under xvfb with swiftshader and `--disable-gpu-watchdog`: a headless
 * full-viewport WebGL screenshot comes back blank on this box, and a lens frame can outrun
 * Chrome's GPU watchdog. The UI is hidden; the frame is the `.ca-map` element.
 *
 * `?miniature=off` on every page: the lens blurs the frame edge and a cast shadow has to be
 * judged sharp. Shadows are independent of the lens and must draw in that mode.
 *
 * One page, re-navigated, not one browser per pose: this box runs several sessions and a second
 * chromium context is what pushes the machine into swap.
 *
 * What it writes:
 *   close-09-00.jpg, close-12-30.jpg, close-16-30.jpg  the same camera, three clock hours
 *   close-12-30-shadows-off.jpg                       the paired `?shadows=off` frame
 *   area-14-5-12-30.jpg                               the z14.5 area pose (the fetch budget)
 *   report.json                                       stats, draws/triangles, bytes, idle rate
 *
 * Every row carries the pose read back from the map, the shadow layer's own stats, the GL
 * context-lost counter and any GL/console error seen on that page.
 */
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "..");
const base = (process.argv[2] ?? "http://127.0.0.1:4348").replace(/\/$/, "");
const out = process.argv[3] ?? path.join(repo, "docs/evidence/atlas-shadows");
const HIDE = ".cw__rail,.cw__context,.cw__poi-card,.cw__places-card,.cw__bloom,.ca-map__hud,.ca-inst,.cw__trail,.cw__stage-note,.cw__stage-height,.cw__stage-tool,.cw__stage-bar,.cw__note,.maplibregl-ctrl-scale,.maplibregl-ctrl-attrib";
const CLOSE = { center: [-87.4619, 20.1986], zoom: 16.3, pitch: 70, bearing: 100.68 };
const AREA = { center: [-87.4619, 20.1986], zoom: 14.5, pitch: 60, bearing: 100 };
const DATE = "2026-12-12";
mkdirSync(out, { recursive: true });

const started = Date.now();
const log = (...args) => console.error(`[shadows ${Math.round((Date.now() - started) / 1000)}s]`, ...args);
const manifest = { base, date: DATE, when: new Date().toISOString(), poses: [], budgets: {}, errors: [] };

const browser = await chromium.launch({
	headless: false,
	args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--disable-gpu-watchdog", "--renderer-process-limit=1"],
});
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });

/** Count every GL draw and its triangles, so "draws added" is measured and not assumed. */
await context.addInitScript(() => {
	globalThis.__gl = { draws: 0, tris: 0 };
	const count = (mode, n) => {
		if (mode === 4) globalThis.__gl.tris += n / 3;
		else if (mode === 5 || mode === 6) globalThis.__gl.tris += Math.max(0, n - 2);
	};
	for (const proto of [globalThis.WebGL2RenderingContext?.prototype, globalThis.WebGLRenderingContext?.prototype]) {
		if (!proto) continue;
		for (const call of ["drawElements", "drawArrays", "drawElementsInstanced", "drawArraysInstanced"]) {
			const original = proto[call];
			if (typeof original !== "function") continue;
			proto[call] = function patched(...args) {
				globalThis.__gl.draws += 1;
				const instanced = call.endsWith("Instanced");
				if (call.startsWith("drawElements")) count(args[0], args[1] * (instanced ? args[4] : 1));
				else count(args[0], args[2] * (instanced ? args[3] : 1));
				return original.apply(this, args);
			};
		}
	}
	window.__atlasContextLost = 0;
	document.addEventListener("webglcontextlost", () => { window.__atlasContextLost += 1; }, true);
	window.__glErrors = [];
	const getError = WebGL2RenderingContext?.prototype?.getError;
	if (getError) {
		// MapLibre checks getError every frame; record any non-zero code and clear it.
		for (const proto of [WebGL2RenderingContext?.prototype, WebGLRenderingContext?.prototype]) {
			if (!proto || !proto.getError) continue;
			const original = proto.getError;
			proto.getError = function patched() {
				const code = original.call(this);
				if (code) window.__glErrors.push(code);
				return code;
			};
		}
	}
});

const page = await context.newPage();
page.setDefaultTimeout(400000);
page.on("pageerror", (error) => manifest.errors.push(String(error).slice(0, 240)));
page.on("console", (message) => {
	const text = message.text();
	if (/CONTEXT_LOST|INVALID_|feedback loop|atlas\] .* failed/i.test(text)) manifest.errors.push(text.slice(0, 240));
});

const URL_FOR = (time, shadows = true) => `${base}/explore?city=tulum&hood=aldea%20zama&t=${time}&date=${DATE}&miniature=off${shadows ? "" : "&shadows=off"}`;

const samePose = (a, p) =>
	Math.abs(a.zoom - p.zoom) < 0.01 &&
	Math.abs(a.pitch - p.pitch) < 0.05 &&
	Math.abs(a.bearing - p.bearing) < 0.05 &&
	Math.abs(a.center.lng - p.center[0]) < 1e-5 &&
	Math.abs(a.center.lat - p.center[1]) < 1e-5;

const camera = () =>
	page.evaluate(() => {
		const c = window.__atlasMap.camera();
		return { center: [+c.center.lng.toFixed(5), +c.center.lat.toFixed(5)], zoom: +c.zoom.toFixed(3), pitch: +c.pitch.toFixed(2), bearing: +c.bearing.toFixed(2) };
	});

async function settle(ms = 4000) {
	await page.waitForFunction(() => window.__atlasMap.raw.loaded() && !window.__atlasMap.raw.isMoving(), null, { timeout: 120000 }).catch(() => {});
	await page.waitForFunction(() => {
		const s = window.__atlasMap.shadows?.stats?.();
		return !s || s.pending === 0;
	}, null, { timeout: 180000 }).catch(() => {});
	await page.waitForTimeout(ms);
}

async function load(time, { shadows = true } = {}) {
	log(`${time}${shadows ? "" : " shadows=off"}: goto`);
	await page.goto(URL_FOR(time, shadows), { waitUntil: "domcontentloaded", timeout: 400000 });
	log(`${time}: waiting for usefulAt`);
	await page.waitForFunction(() => Boolean(window.__atlasMap?.usefulAt), null, { timeout: 480000 });
	await page.waitForFunction(() => !window.__atlasMap.raw.isMoving() && !window.__atlasMap.travelling(), null, { timeout: 180000 }).catch(() => {});
	await page.waitForTimeout(1800);
	await page.evaluate((css) => {
		const s = document.createElement("style");
		s.textContent = `${css}{visibility:hidden!important}`;
		document.head.append(s);
		window.__atlasMap.raw.setMaxZoom(18);
	}, HIDE);
	log(`${time}: ready`);
}

async function pose(p) {
	for (let attempt = 0; attempt < 3; attempt++) {
		await page.evaluate((pp) => window.__atlasMap.raw.jumpTo(pp), p);
		await settle(attempt === 0 ? 6000 : 3000);
		const actual = await camera();
		if (samePose(actual, p)) return actual;
	}
	return camera();
}

const shot = (file) => page.locator(".ca-map").first().screenshot({ path: file, type: "jpeg", quality: 94, timeout: 180000 });

/** The one-repaint delta of GL draws and triangles for the shadow layer, on one camera and one
 *  set of tiles: visible minus hidden. */
async function drawCost() {
	await page.waitForFunction(() => !window.__atlasMap.raw.isMoving(), null, { timeout: 60000 }).catch(() => {});
	// A repaint has to be the *only* render in the window, or the delta counts somebody else's
	// frame: wait for the map to be honestly idle first.
	for (let attempt = 0; attempt < 12; attempt++) {
		const before = await page.evaluate(() => window.__atlasMap.renders());
		await page.waitForTimeout(1000);
		const after = await page.evaluate(() => window.__atlasMap.renders());
		if (after === before) break;
	}
	await page.waitForTimeout(800);
	const repaint = async () => {
		const before = await page.evaluate(() => ({ ...globalThis.__gl, renders: window.__atlasMap.renders() }));
		await page.evaluate(() => window.__atlasMap.raw.triggerRepaint());
		await page.waitForTimeout(1200);
		const after = await page.evaluate(() => ({ ...globalThis.__gl, renders: window.__atlasMap.renders() }));
		return { draws: after.draws - before.draws, triangles: Math.round(after.tris - before.tris), renders: after.renders - before.renders };
	};
	const withShadows = await repaint();
	await page.evaluate(() => window.__atlasMap.shadows.setVisible(false));
	await page.waitForTimeout(600);
	const without = await repaint();
	await page.evaluate(() => window.__atlasMap.shadows.setVisible(true));
	await page.waitForTimeout(600);
	return { withShadows, withoutShadows: without, addedDraws: withShadows.draws - without.draws, addedTriangles: withShadows.triangles - without.triangles };
}

async function idleRenders(seconds = 4) {
	await page.waitForTimeout(1500);
	const before = await page.evaluate(() => window.__atlasMap.renders());
	await page.waitForTimeout(seconds * 1000);
	const after = await page.evaluate(() => window.__atlasMap.renders());
	return +((after - before) / seconds).toFixed(2);
}

const shadowRequests = () =>
	page.evaluate(() =>
		performance
			.getEntriesByType("resource")
			.filter((entry) => entry.name.includes("/atlas-map/") && /shadows\./.test(entry.name))
			.reduce((acc, entry) => ({ requests: acc.requests + 1, transfer: acc.transfer + (entry.transferSize || 0), encoded: acc.encoded + (entry.encodedBodySize || 0) }), { requests: 0, transfer: 0, encoded: 0 }),
	);

const row = async (name, file, extras = {}) => {
	const data = await page.evaluate(() => ({
		stats: window.__atlasMap.shadows?.stats?.() ?? null,
		enabled: window.__atlasMap.shadows?.enabled ?? null,
		clock: window.__atlasClock ? { sun: window.__atlasClock.sun, source: window.__atlasClock.source, state: window.__atlasClock.state, label: window.__atlasClock.label } : null,
		contextLost: window.__atlasContextLost ?? 0,
		glErrors: (window.__glErrors ?? []).length,
		inStyle: window.__atlasMap.raw.getStyle().layers.some((layer) => layer.id === "atlas-shadows"),
		renders: window.__atlasMap.renders(),
	}));
	const entry = { name, file, camera: await camera(), shadowsRequests: await shadowRequests(), ...data, ...extras };
	manifest.poses.push(entry);
	writeFileSync(path.join(out, "report.json"), `${JSON.stringify(manifest, null, 1)}\n`);
	if (file) await shot(path.join(out, file));
	log(name, JSON.stringify({ tiles: entry.stats?.tiles, records: entry.stats?.records, triangles: entry.stats?.triangles, draws: entry.stats?.draws, requestedBytes: entry.stats?.requestedBytes, lost: entry.contextLost, glErrors: entry.glErrors }));
	return entry;
};

/* ---- the three clock hours at the close pose ------------------------------------------- */
for (const [time, name] of [["09:00", "close-09-00.jpg"], ["12:30", "close-12-30.jpg"], ["16:30", "close-16-30.jpg"]]) {
	try {
		await load(time);
		const actual = await pose(CLOSE);
		await row(`close-${time}`, name, { poseHeld: samePose(actual, CLOSE) });
		if (time === "12:30") manifest.budgets.close = { draws: await drawCost(), idle: await idleRenders() };
	} catch (error) {
		manifest.errors.push(`${time}: ${String(error).split("\n")[0].slice(0, 200)}`);
		log(`${time}: failed`, String(error).split("\n")[0]);
	}
}

/* ---- the area pose: the 400 KB fetch budget ------------------------------------------- */
try {
	await load("12:30");
	await pose(CLOSE);
	const area = await pose(AREA);
	await row("area-14.5", "area-14-5-12-30.jpg", { poseHeld: samePose(area, AREA) });
	manifest.budgets.area = { draws: await drawCost(), idle: await idleRenders() };
} catch (error) {
	manifest.errors.push(`area: ${String(error).split("\n")[0].slice(0, 200)}`);
	log("area failed", String(error).split("\n")[0]);
}

/* ---- the paired ?shadows=off frame: no layer, no index, no range ---------------------- */
try {
	await load("12:30", { shadows: false });
	await pose(CLOSE);
	await row("close-12:30 shadows=off", "close-12-30-shadows-off.jpg", {});
} catch (error) {
	manifest.errors.push(`shadows=off: ${String(error).split("\n")[0].slice(0, 200)}`);
	log("shadows=off failed", String(error).split("\n")[0]);
}

manifest.errors = [...new Set(manifest.errors)].slice(0, 20);
writeFileSync(path.join(out, "report.json"), `${JSON.stringify(manifest, null, 1)}\n`);
log(JSON.stringify({ poses: manifest.poses.length, errors: manifest.errors.length }));
await browser.close();
