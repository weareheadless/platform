#!/usr/bin/env node
/**
 * R4+R5 evidence: paired stills and the label census at the two day poses.
 *
 *   xvfb-run -a node capture-palette.mjs <baseUrl> <outDir> <before|after>
 *
 * One browser, one page, re-navigated per pose (this box runs several sessions; a second
 * chromium context pushes it into swap). Headed chromium, swiftshader, the same launch args as
 * the shadow and miniature captures. `?miniature=off` on both poses: the lens is judged
 * elsewhere, the palette and the labels are judged here, sharp.
 *
 * Writes, per pose:
 *   <tag>-<pose>.jpg        the page at 1440x900 (the brief's still)
 *   <tag>-<pose>-map.jpg    the `.ca-map` element, 1440x833, the frame the reference shares
 * and `<tag>-labels.json`: per-layer rendered label counts (MAP's own collision result, not a
 * style guess), POI dot counts, the clock state, and the idle render rate at 01.
 */
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");

const base = (process.argv[2] ?? "http://127.0.0.1:4348").replace(/\/$/, "");
const out = process.argv[3] ?? "/home/admin/hp-atlas-living-light/docs/evidence/atlas-palette";
const tag = process.argv[4] ?? "before";
const HIDE = ".cw__rail,.cw__context,.cw__poi-card,.cw__places-card,.cw__bloom,.ca-map__hud,.ca-inst,.cw__trail,.cw__stage-note,.cw__stage-height,.cw__stage-tool,.cw__stage-bar,.cw__note,.maplibregl-ctrl-scale,.maplibregl-ctrl-attrib,.cw__sheet,.cw__card,.cw__detail,.cw__home,.cw__panel";
const CLOSE = { center: [-87.4619, 20.1986], zoom: 16.3, pitch: 70, bearing: 100.68 };
const COAST = { center: [-87.443, 20.185], zoom: 13.2, pitch: 60, bearing: 100 };
const DATE = "2026-12-12";
// Above z14 the road layers are the `--merged` copies (the style splits the road group at z14),
// so a census that asks only "road-names" reads 0 at the close pose while names are on screen.
const LABEL_LAYERS = ["places", "hood-name", "road-names", "road-names--merged", "poi-label", "poi-index", "poi-index-text", "poi-selected-label", "listing-price", "listing-name"];
const DOT_LAYERS = ["pois", "poi-index", "poi-selected", "listing-dot", "street-trees"];
const GROUND_SET = ["bg", "earth", "landcover-coarse", "landcover", "atlas-sea", "water"];
const GREEN_SET = [...GROUND_SET, "vegetation-dark", "vegetation-mid", "vegetation-park", "canopy-grain"];

mkdirSync(out, { recursive: true });
const started = Date.now();
const log = (...a) => console.error(`[palette ${Math.round((Date.now() - started) / 1000)}s]`, ...a);
const report = { base, when: new Date().toISOString(), tag, poses: [], errors: [] };

const browser = await chromium.launch({
	headless: false,
	args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--disable-gpu-watchdog", "--renderer-process-limit=1"],
});
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const page = await context.newPage();
page.setDefaultTimeout(400000);
page.on("pageerror", (e) => report.errors.push(`pageerror: ${String(e).slice(0, 200)}`));
page.on("console", (m) => { if (m.type() === "error") report.errors.push(`console: ${m.text().slice(0, 200)}`); });

const samePose = (a, p) =>
	Math.abs(a.zoom - p.zoom) < 0.01 && Math.abs(a.pitch - p.pitch) < 0.05 &&
	Math.abs(a.bearing - p.bearing) < 0.05 &&
	Math.abs(a.center[0] - p.center[0]) < 1e-5 && Math.abs(a.center[1] - p.center[1]) < 1e-5;
const camera = () => page.evaluate(() => {
	const c = window.__atlasMap.camera();
	return { center: [+c.center.lng.toFixed(5), +c.center.lat.toFixed(5)], zoom: +c.zoom.toFixed(3), pitch: +c.pitch.toFixed(2), bearing: +c.bearing.toFixed(2) };
});

async function settle(ms = 5000) {
	await page.waitForFunction(() => window.__atlasMap.raw.loaded() && !window.__atlasMap.raw.isMoving(), null, { timeout: 120000 }).catch(() => {});
	await page.waitForFunction(() => {
		const s = window.__atlasMap.shadows?.stats?.();
		return !s || s.pending === 0;
	}, null, { timeout: 180000 }).catch(() => {});
	await page.waitForTimeout(ms);
}

async function load() {
	log("goto");
	await page.goto(`${base}/explore?city=tulum&hood=aldea%20zama&t=12:30&date=${DATE}&miniature=off`, { waitUntil: "domcontentloaded", timeout: 400000 });
	log("waiting usefulAt");
	await page.waitForFunction(() => Boolean(window.__atlasMap?.usefulAt), null, { timeout: 480000 });
	await page.waitForFunction(() => !window.__atlasMap.raw.isMoving() && !window.__atlasMap.travelling(), null, { timeout: 180000 }).catch(() => {});
	await page.waitForTimeout(2200);
	await page.evaluate((css) => {
		const s = document.createElement("style");
		s.textContent = `${css}{visibility:hidden!important}`;
		document.head.append(s);
		window.__atlasMap.raw.setMaxZoom(18);
	}, HIDE);
	log("ready");
}

async function pose(p) {
	for (let i = 0; i < 3; i++) {
		await page.evaluate((pp) => window.__atlasMap.raw.jumpTo(pp), p);
		await settle(i === 0 ? 6000 : 3000);
		const got = await camera();
		if (samePose(got, p)) return got;
	}
	return camera();
}

const census = () => page.evaluate(({ labels, dots }) => {
	const m = window.__atlasMap.raw;
	const count = (id) => (m.getLayer(id) ? m.queryRenderedFeatures({ layers: [id] }).length : null);
	const visible = (id) => (m.getLayer(id) ? m.getLayoutProperty(id, "visibility") !== "none" : false);
	const labelLayers = {};
	for (const id of labels) labelLayers[id] = { visible: visible(id), rendered: count(id) };
	const dotLayers = {};
	for (const id of dots) dotLayers[id] = { visible: visible(id), rendered: count(id) };
	return {
		labelLayers,
		labelCount: Object.values(labelLayers).reduce((n, v) => n + (v.visible && v.rendered ? v.rendered : 0), 0),
		dotLayers,
		clock: window.__atlasClock ?? null,
		style: m.getStyle().layers.length,
	};
}, { labels: LABEL_LAYERS, dots: DOT_LAYERS });

async function solo(keep, file) {
	await page.evaluate((ids) => {
		const m = window.__atlasMap.raw;
		window.__paletteSaved = window.__paletteSaved ?? Object.fromEntries(m.getStyle().layers.map((l) => [l.id, m.getLayoutProperty(l.id, "visibility") ?? "visible"]));
		const keep = new Set(ids);
		for (const l of m.getStyle().layers) {
			if (l.type === "custom") continue;
			m.setLayoutProperty(l.id, "visibility", keep.has(l.id) && window.__paletteSaved[l.id] !== "none" ? "visible" : "none");
		}
		m.triggerRepaint();
	}, keep);
	await page.waitForTimeout(2500);
	await page.locator(".ca-map").first().screenshot({ path: file, type: "png", timeout: 180000 });
	await page.evaluate(() => {
		const m = window.__atlasMap.raw;
		for (const [id, v] of Object.entries(window.__paletteSaved ?? {})) if (m.getLayer(id)) m.setLayoutProperty(id, "visibility", v);
		m.triggerRepaint();
	});
	await page.waitForTimeout(1500);
}

const shotMap = (file) => page.locator(".ca-map").first().screenshot({ path: file, type: "jpeg", quality: 94, timeout: 180000 });

async function idleRenders(seconds = 4) {
	await page.waitForTimeout(1500);
	const a = await page.evaluate(() => window.__atlasMap.renders());
	await page.waitForTimeout(seconds * 1000);
	const b = await page.evaluate(() => window.__atlasMap.renders());
	return +((b - a) / seconds).toFixed(2);
}

await load();
for (const [name, p] of [["01-close", CLOSE], ["02-coast", COAST]]) {
	const got = await pose(p);
	const info = await census();
	const entry = { pose: name, camera: got, poseHeld: samePose(got, p), ...info, idle: name === "01-close" ? await idleRenders() : null };
	await shotMap(path.join(out, `${tag}-${name}-map.jpg`));
	await page.screenshot({ path: path.join(out, `${tag}-${name}.jpg`), type: "jpeg", quality: 94, timeout: 180000 });
	if (name === "02-coast" && tag === "before") {
		await solo(GROUND_SET, path.join(out, "before-02-ground.png"));
		await solo(GREEN_SET, path.join(out, "before-02-ground-vegetation.png"));
	}
	report.poses.push(entry);
	writeFileSync(path.join(out, `${tag}-labels.json`), `${JSON.stringify(report, null, 1)}\n`);
	log(name, JSON.stringify({ held: entry.poseHeld, labels: entry.labelCount, labelLayers: entry.labelLayers, dots: entry.dotLayers, idle: entry.idle }));
}
await browser.close();
log("done", JSON.stringify(report.errors.slice(0, 4)));
