#!/usr/bin/env node
/**
 * The finish-line instrument of the living-miniature plan (docs/art-direction/PLAN.md, V).
 *
 *   node scripts/compare-art-reference.mjs [baseUrl] [--query miniature=off] [--out dir] [--poses 01,02,03,04] [--skip-motion]
 *
 * Re-runs itself under `xvfb-run -a` when there is no DISPLAY. Headed chromium, swiftshader,
 * 1440x900, DSF 1, DOM UI hidden; the frame is the `.ca-map` element (1440x833 below the bar).
 *
 * Per pose it shoots the app, then the app's own masks as per-layer solo renders: every layer
 * outside the group hidden (custom layers' render() stubbed), the background and sky painted
 * black, then white; a pixel the group covers is the same in both. Groups: ground (earth +
 * water + land cover + sea pass), sea (water + sea pass), buildings (extrusions, roofs, roof
 * mesh, flat footprints), roads (every line on the roads source-layer), primary roads (major).
 * Then `compare-art-reference.py` scales each reference to the capture size, applies the same
 * masks to both, and writes report.json, one sheet per pose (app | reference) and the
 * per-metric PASS/FAIL. V.9 (render rate at rest: visible, hidden, reduced motion, low
 * battery) is measured here; V.8 (reveal) and V.11 (cost) are NOT-YET (features absent).
 */
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "..");

if (!process.env.DISPLAY && !process.env.COMPARE_ART_NO_XVFB) {
	const r = spawnSync("xvfb-run", ["-a", "-s", "-screen 0 1600x1000x24", process.execPath, fileURLToPath(import.meta.url), ...process.argv.slice(2)], { stdio: "inherit", env: { ...process.env, COMPARE_ART_NO_XVFB: "1" } });
	process.exit(r.status ?? 1);
}

const args = process.argv.slice(2);
const flag = (name, def) => {
	const i = args.indexOf(name);
	if (i < 0) return def;
	const v = args[i + 1];
	args.splice(i, 2);
	return v;
};
const bool = (name) => {
	const i = args.indexOf(name);
	if (i < 0) return false;
	args.splice(i, 1);
	return true;
};
const query = flag("--query", "miniature=off");
const out = path.resolve(flag("--out", path.join(repo, "docs/evidence/art-reference/r0")));
const skipMotion = bool("--skip-motion");
// --poses 01,02,03,04 (default all). 04 shares the 01 session (same pose, its masks).
const only = new Set(flag("--poses", "01,02,03,04").split(",").map((x) => x.trim().padStart(2, "0")));
const base = (args[0] ?? "http://127.0.0.1:4348").replace(/\/$/, "");
const work = path.join(out, ".work");
mkdirSync(path.join(out, "masks"), { recursive: true });
mkdirSync(work, { recursive: true });

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");

const HIDE = ".cw__rail,.cw__context,.cw__poi-card,.cw__places-card,.cw__bloom,.ca-map__hud,.ca-inst,.cw__trail,.cw__stage-note,.cw__stage-height,.cw__stage-tool,.cw__stage-bar,.cw__note,.maplibregl-ctrl-scale,.maplibregl-ctrl-attrib,.cw__sheet,.cw__card,.cw__detail,.cw__home,.cw__panel";
const CLOSE = { center: [-87.4619, 20.1986], zoom: 16.3, pitch: 70, bearing: 100.68 };
const COAST = { center: [-87.443, 20.185], zoom: 13.2, pitch: 60, bearing: 100 };
const REF = (f) => path.join(repo, "docs/art-direction/concepts", f);
const DATE = "2026-12-12";

// `--disable-gpu-watchdog` is part of the instrument, not a local workaround: on this shared box
// SwiftShader's tree draw at the close pose can exceed the watchdog's patience, the context is
// lost and restored, and a restored MapLibre style carries no custom layer — the sea, the lens
// and the canopy are then simply absent from every capture while the script reports success.
// The flag keeps the context; the counter below still fails the step if one is lost anyway.
const browser = await chromium.launch({ headless: false, args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--disable-gpu-watchdog"] });
const consoleErrors = [];

async function open({ time, reducedMotion = "no-preference", battery = null }) {
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, reducedMotion });
	if (battery) {
		await context.addInitScript((level) => {
			const b = { level, charging: false, chargingTime: Infinity, dischargingTime: 3600, addEventListener() {}, removeEventListener() {} };
			Object.defineProperty(navigator, "getBattery", { value: () => Promise.resolve(b), configurable: true });
		}, battery);
	}
	const page = await context.newPage();
	page.setDefaultTimeout(400000);
	page.on("pageerror", (e) => consoleErrors.push(`${time} pageerror: ${String(e).slice(0, 200)}`));
	page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(`${time} console: ${m.text().slice(0, 200)}`); });
	const q = query ? `&${query}` : "";
	await page.goto(`${base}/explore?city=tulum&hood=aldea%20zama&t=${time}&date=${DATE}${q}`, { waitUntil: "domcontentloaded", timeout: 400000 });
	// Poll on a timer, not on requestAnimationFrame: on this box the browser window can be
	// reported hidden while a capture runs, which pauses RAF inside the page — the map still
	// hands over on its own frames but a RAF-polled predicate never runs and the step times out
	// with the map live underneath it (observed 14 Dec: atlasLive "1", the wait timed out).
	await page.waitForFunction(() => Boolean(window.__atlasMap?.usefulAt), null, { timeout: 300000, polling: 250 });
	await page.evaluate(() => {
		const w = window;
		if (w.__glLost !== undefined) return;
		w.__glLost = 0;
		w.__atlasMap.raw.getCanvas().addEventListener("webglcontextlost", () => { w.__glLost += 1; }, false);
	});
	await page.waitForFunction(() => !window.__atlasMap.raw.isMoving() && !window.__atlasMap.travelling(), null, { timeout: 120000 }).catch(() => {});
	// A lost context is the instrument's one silent failure mode; every capture checks this.
	await page.evaluate(() => {
		window.__glLost = 0;
		window.__atlasMap.raw.getCanvas().addEventListener("webglcontextlost", () => { window.__glLost += 1; }, false);
	});
	await page.waitForTimeout(2200);
	await page.evaluate((css) => {
		const s = document.createElement("style");
		s.textContent = `${css}{visibility:hidden!important}`;
		document.head.append(s);
		window.__atlasMap.raw.setMaxZoom(18);
	}, HIDE);
	return { context, page };
}

async function settle(page, ms = 3000) {
	await page.waitForFunction(() => window.__atlasMap.raw.loaded() && !window.__atlasMap.raw.isMoving(), null, { timeout: 90000 }).catch(() => {});
	await page.waitForTimeout(ms);
}

async function pose(page, p) {
	await page.evaluate((pp) => window.__atlasMap.raw.jumpTo(pp), p);
	await settle(page);
	return page.evaluate(() => {
		const c = window.__atlasMap.camera();
		return { center: [+c.center.lng.toFixed(5), +c.center.lat.toFixed(5)], zoom: +c.zoom.toFixed(3), pitch: +c.pitch.toFixed(2), bearing: +c.bearing.toFixed(2) };
	});
}

const shot = async (page, file) => {
	// A frame captured after a context loss is not the app: the custom layers are gone and the
	// score silently describes a map nobody ships. Fail the step so it retries instead.
	const lost = await page.evaluate(() => window.__glLost || 0).catch(() => 0);
	if (lost) throw new Error(`WebGL context lost ${lost}x before ${path.basename(file)}`);
	await page.locator(".ca-map").first().screenshot({ path: file, type: "png", timeout: 120000 });
};

// One solo render pass: only `group` layers draw; background + sky painted `color`.
async function soloPrepare(page, group, color) {
	await page.evaluate(
		({ group, color }) => {
			const m = window.__atlasMap.raw;
			const st = m.style;
			const want = new Set(group);
			const saved = window.__artSolo ?? { vis: {}, render: {}, bg: null, sky: null };
			if (!window.__artSolo) {
				for (const id of st._order) {
					const l = m.getLayer(id);
					if (l.type === "custom") saved.render[id] = { render: l.implementation.render, prerender: l.implementation.prerender };
					else saved.vis[id] = m.getLayoutProperty(id, "visibility") ?? "visible";
				}
				saved.bg = { color: m.getPaintProperty("bg", "background-color"), opacity: m.getPaintProperty("bg", "background-opacity"), pattern: m.getPaintProperty("bg", "background-pattern") };
				saved.sky = m.getSky?.() ?? null;
				window.__artSolo = saved;
			}
			for (const id of st._order) {
				const l = m.getLayer(id);
				if (id === "bg") continue;
				if (l.type === "custom") {
					const orig = saved.render[id];
					l.implementation.render = want.has(id) ? orig.render : () => {};
					if (orig.prerender) l.implementation.prerender = want.has(id) ? orig.prerender : () => {};
				} else {
					m.setLayoutProperty(id, "visibility", want.has(id) && saved.vis[id] !== "none" ? "visible" : "none");
				}
			}
			if (saved.bg.pattern) m.setPaintProperty("bg", "background-pattern", undefined);
			m.setPaintProperty("bg", "background-color", color);
			m.setPaintProperty("bg", "background-opacity", 1);
			try {
				m.setSky?.({ "sky-color": color, "horizon-color": color, "fog-color": color, "sky-horizon-blend": 0, "horizon-fog-blend": 0, "atmosphere-blend": 0 });
			} catch {}
			m.triggerRepaint();
		},
		{ group, color },
	);
	await page.evaluate(() => new Promise((res) => { const m = window.__atlasMap.raw; let done = false; const fin = () => { if (!done) { done = true; res(); } }; m.once("idle", fin); setTimeout(fin, 10000); m.triggerRepaint(); }));
	await page.waitForTimeout(500);
}

async function soloRestore(page) {
	await page.evaluate(() => {
		const m = window.__atlasMap.raw;
		const s = window.__artSolo;
		if (!s) return;
		for (const [id, v] of Object.entries(s.vis)) if (m.getLayer(id)) m.setLayoutProperty(id, "visibility", v);
		for (const [id, f] of Object.entries(s.render)) {
			const l = m.getLayer(id);
			if (!l) continue;
			l.implementation.render = f.render;
			if (f.prerender) l.implementation.prerender = f.prerender;
		}
		m.setPaintProperty("bg", "background-color", s.bg.color);
		m.setPaintProperty("bg", "background-opacity", s.bg.opacity ?? 1);
		if (s.bg.pattern) m.setPaintProperty("bg", "background-pattern", s.bg.pattern);
		if (s.sky) try { m.setSky(s.sky); } catch {}
		window.__artSolo = null;
		m.triggerRepaint();
	});
	await settle(page, 1500);
}

async function groups(page) {
	return page.evaluate(() => {
		const m = window.__atlasMap.raw;
		const L = m.style._order.map((id) => m.getLayer(id));
		const ids = (f) => L.filter(f).map((l) => l.id);
		const roads = ids((l) => l.type === "line" && l.sourceLayer === "roads");
		return {
			ground: ids((l) => ["earth", "water", "landcover-coarse", "landcover", "atlas-sea"].includes(l.id)),
			sea: ids((l) => ["water", "atlas-sea"].includes(l.id)),
			buildings: ids((l) => /^(buildings(?!-edge)|roof-|roofmesh)/.test(l.id)),
			roads,
			primary: roads.filter((id) => /major/.test(id)),
			custom: ids((l) => l.type === "custom"),
		};
	});
}

async function masks(page, name) {
	const g = await groups(page);
	const pairs = {};
	for (const key of ["ground", "sea", "buildings", "roads", "primary"]) {
		const k = path.join(work, `${name}-${key}-k.png`);
		const w = path.join(work, `${name}-${key}-w.png`);
		await soloPrepare(page, g[key], "#000000");
		await shot(page, k);
		await soloPrepare(page, g[key], "#ffffff");
		await shot(page, w);
		pairs[key] = [k, w];
	}
	await soloRestore(page);
	return { pairs, groups: g };
}

async function renderRate(page, seconds) {
	const r0 = await page.evaluate(() => window.__atlasMap.renders());
	await page.waitForTimeout(seconds * 1000);
	const r1 = await page.evaluate(() => window.__atlasMap.renders());
	return +((r1 - r0) / seconds).toFixed(2);
}

const command = `node scripts/compare-art-reference.mjs ${process.argv.slice(2).join(" ")}`.trim();
const manifest = { out, base, query, command, generated: new Date().toISOString(), poses: [], functional: { motion: {}, retries: [] }, motionPairs: {} };
const t0 = Date.now();
const log = (...a) => console.error(`[compare-art ${Math.round((Date.now() - t0) / 1000)}s]`, ...a);
const camera = (page) => page.evaluate(() => {
	const c = window.__atlasMap.camera();
	return { center: [+c.center.lng.toFixed(5), +c.center.lat.toFixed(5)], zoom: +c.zoom.toFixed(3), pitch: +c.pitch.toFixed(2), bearing: +c.bearing.toFixed(2) };
});

// One step = one fresh page. A dev-server reload (HMR from another session's edits) destroys
// the page mid-step; the step is then re-run from scratch, up to three times.
async function step(name, openOpts, body) {
	for (let attempt = 1; attempt <= 3; attempt++) {
		let context;
		try {
			log(`${name}: open (attempt ${attempt})`);
			const opened = Date.now();
			const s = await open(openOpts);
			s.openSeconds = (Date.now() - opened) / 1000;
			context = s.context;
			let reloaded = false;
			s.page.on("framenavigated", (f) => { if (f === s.page.mainFrame()) reloaded = true; });
			const started = Date.now();
			const result = await body(s.page, s.context);
			if (result && typeof result === "object") result.seconds = Math.round((Date.now() - started) / 1000 + s.openSeconds);
			if (reloaded) throw new Error("page navigated during the step");
			await context.close();
			log(`${name}: done`);
			return result;
		} catch (error) {
			manifest.functional.retries.push(`${name} #${attempt}: ${String(error).split("\n")[0].slice(0, 160)}`);
			log(`${name}: failed: ${String(error).split("\n")[0]}`);
			await context?.close().catch(() => {});
			if (attempt === 3) throw error;
		}
	}
}

// ---- 01 close day: frame, masks, V.9 at rest (visible, hidden), then 04 at the same pose.
const day = !(only.has("01") || only.has("04")) ? null : await step("01+04 close day", { time: "12:30" }, async (page, context) => {
	const cam01 = await pose(page, CLOSE);
	await shot(page, path.join(work, "01-app.png"));
	const m01 = await masks(page, "01");
	await pose(page, CLOSE);
	const motion = {};
	if (!skipMotion && only.has("01")) {
		motion.visible_renders_per_s = await renderRate(page, 10);
		await shot(page, path.join(work, "motion-a.png"));
		await page.waitForTimeout(400);
		await shot(page, path.join(work, "motion-b.png"));
		// This box's headed Chromium never reports a background tab as hidden under Xvfb, so
		// the driver is measured against the visibility API it actually reads, as the R1 cost
		// harness did: override hidden/visibilityState, send the event, and restore after.
		await page.evaluate(() => {
			Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
			Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
			document.dispatchEvent(new Event("visibilitychange"));
		});
		await page.waitForTimeout(1000);
		motion.hidden_state = await page.evaluate(() => document.visibilityState);
		motion.hidden_renders_per_s = await renderRate(page, 5);
		await page.evaluate(() => {
			delete document.hidden;
			delete document.visibilityState;
			document.dispatchEvent(new Event("visibilitychange"));
		});
		await settle(page, 1500);
	}
	// 04: the listing nearest the reference's hero (screen 0.49, 0.63 at the close pose).
	// Until R7 there is no in-map reveal: the page's `atlas:select-property` opens the detail
	// view over the map and moves the camera, so the baseline marks the listing the way the map
	// itself does (feature-state `selected`, the coral dot) and keeps the pose. Once R7 lands,
	// set COMPARE_ART_SELECT=event to drive the real reveal instead.
	const selectByEvent = process.env.COMPARE_ART_SELECT === "event";
	const pick = await page.evaluate((byEvent) => {
		const m = window.__atlasMap.raw;
		const c = m.getCanvas();
		const w = c.clientWidth, h = c.clientHeight, tx = 0.49 * w, ty = 0.63 * h;
		const feats = m.queryRenderedFeatures(undefined, { layers: ["listing-dot", "listing-halo"].filter((id) => m.getLayer(id)) });
		let best = null;
		for (const f of feats) {
			if (!f.properties?.slug) continue;
			const p = m.project(f.geometry.coordinates);
			const d = Math.hypot(p.x - tx, p.y - ty);
			if (!best || d < best.d) best = { slug: String(f.properties.slug), id: f.id, d: Math.round(d), x: Math.round(p.x), y: Math.round(p.y) };
		}
		if (!best) return null;
		if (byEvent) window.dispatchEvent(new CustomEvent("atlas:select-property", { detail: { slug: best.slug } }));
		else if (best.id !== undefined) m.setFeatureState({ source: "listings", id: best.id }, { selected: true });
		best.how = byEvent ? "event" : "feature-state";
		return best;
	}, selectByEvent);
	await page.waitForTimeout(selectByEvent ? 5000 : 1500);
	await settle(page, 1000);
	const cam04 = selectByEvent ? await pose(page, CLOSE) : await camera(page);
	await shot(page, path.join(work, "04-app.png"));
	return { cam01, cam04, m01, motion, pick };
});
if (day) {
	manifest.functional.motion = day.motion;
	manifest.functional.reveal_pick = day.pick;
	manifest.functional.layer_groups = day.m01.groups;
}
if (day && !skipMotion && only.has("01")) manifest.motionPairs = { a: path.join(work, "motion-a.png"), b: path.join(work, "motion-b.png"), masks: "01" };

// ---- 02 coast day
const coast = !only.has("02") ? null : await step("02 coast day", { time: "12:30" }, async (page) => {
	const cam02 = await pose(page, COAST);
	await shot(page, path.join(work, "02-app.png"));
	const m02 = await masks(page, "02");
	return { cam02, m02, groups: m02.groups };
});

// ---- 03 close night (its own masks, shot at night)
const night = !only.has("03") ? null : await step("03 close night", { time: "21:00" }, async (page) => {
	const cam03 = await pose(page, CLOSE);
	await shot(page, path.join(work, "03-app.png"));
	return { cam03, m03: await masks(page, "03") };
});

const posesAll = [
	day && only.has("01") && { name: "01-close-day", app: path.join(work, "01-app.png"), ref: REF("01-close-day.png"), maskPairs: day.m01.pairs, camera: day.cam01, time: "12:30", seconds: day.seconds, applies: ["V1", "V2", "V3", "V4", "V5", "V6", "V7"] },
	// z13.2: buildings are sub-pixel footprints (no extrusions below z13.4), so no building palette.
	coast && { name: "02-coast-day", app: path.join(work, "02-app.png"), ref: REF("02-coast-day.png"), maskPairs: coast.m02.pairs, camera: coast.cam02, time: "12:30", seconds: coast.seconds, v1_masks: ["whole", "ground", "sea"], applies: ["V1", "V2", "V3", "V5", "V6", "V7", "V7full"] },
	night && { name: "03-close-night", app: path.join(work, "03-app.png"), ref: REF("03-close-night.png"), maskPairs: night.m03.pairs, camera: night.cam03, time: "21:00", seconds: night.seconds, night: true, applies: ["V1", "V10"] },
	day && only.has("04") && { name: "04-listing-reveal", app: path.join(work, "04-app.png"), ref: REF("04-listing-reveal.png"), maskPairs: day.m01.pairs, camera: day.cam04, time: "12:30", seconds: day.seconds, exclude_card: true, applies: ["V1", "V2", "V3", "V4", "V5", "V6"] },
];
manifest.poses.push(...posesAll.filter(Boolean));
if (coast && !manifest.functional.layer_groups) manifest.functional.layer_groups = coast.groups;

// ---- V.9 reduced motion and low battery: their own contexts, at rest at the close pose
if (!skipMotion && only.has("01")) {
	for (const [key, opts] of [["reduced_motion", { reducedMotion: "reduce" }], ["battery_low", { battery: 0.15 }]]) {
		manifest.functional.motion[`${key}_renders_per_s`] = await step(`V9 ${key}`, { time: "12:30", ...opts }, async (page) => {
			await pose(page, CLOSE);
			await page.waitForTimeout(2000);
			return renderRate(page, 10);
		});
	}
}

manifest.functional.console_errors = consoleErrors;
manifest.functional.capture_seconds = Math.round((Date.now() - t0) / 1000);
manifest.functional.step_seconds = { "01+04": day?.seconds ?? null, "02": coast?.seconds ?? null, "03": night?.seconds ?? null };
await browser.close();

const mf = path.join(work, "manifest.json");
writeFileSync(mf, JSON.stringify(manifest, null, 1));
log("metrics");
const py = spawnSync("python3", [path.join(here, "compare-art-reference.py"), mf], { stdio: "inherit" });
process.exit(py.status ?? 1);
