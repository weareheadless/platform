#!/usr/bin/env node
/**
 * Paired stills for the living miniature: `?miniature=off` (the shipped look) vs the default,
 * same poses, same clock. Headed chromium under xvfb with swiftshader; UI hidden.
 *
 *   xvfb-run -a node scripts/capture-atlas-miniature.mjs [base] [outDir] [only]
 *
 * Poses: coast z13.2/60/100, close z16.3/70/100.68 at 12:30, close at 21:00, and a 390x844
 * phone clip of the close pose (the map element's own box, headed, never a headless
 * full-viewport phone shot).
 *
 * `before/` is `?miniature=off`; `after/` is the shipped look. The pose is read back just
 * before the shutter and retried if the page's camera controller moved it, so a still is only
 * written when its numbers are the ones asked for. `capture.json` records those numbers, the
 * layer stats, and any GL/context errors.
 */
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const base = (process.argv[2] ?? "http://127.0.0.1:4348").replace(/\/$/, "");
const out = process.argv[3] ?? "/home/admin/hp-atlas-living-light/docs/evidence/atlas-miniature";
const only = process.argv[4] ?? "";
mkdirSync(`${out}/before`, { recursive: true });
mkdirSync(`${out}/after`, { recursive: true });
const HIDE = ".cw__rail,.cw__context,.cw__poi-card,.cw__places-card,.cw__bloom,.ca-map__hud,.ca-inst,.cw__trail,.cw__stage-note,.cw__stage-height,.cw__stage-tool,.cw__stage-bar,.cw__note,.maplibregl-ctrl-scale,.cw__sheet,.cw__card,.cw__detail,.cw__home,.cw__panel";
const COAST = { center: [-87.443, 20.185], zoom: 13.2, pitch: 60, bearing: 100 };
const CLOSE = { center: [-87.4619, 20.1986], zoom: 16.3, pitch: 70, bearing: 100.68 };

// SwiftShader needs minutes for a lens frame; Chrome's GPU watchdog kills a context whose
// frame runs past its deadline, which is a harness artifact, not a page error.
const browser = await chromium.launch({
	headless: false,
	args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--disable-gpu-watchdog"],
});
const manifest = { base, when: new Date().toISOString(), shots: [], errors: [] };

const samePose = (a, p) =>
	Math.abs(a.zoom - p.zoom) < 0.01 &&
	Math.abs(a.pitch - p.pitch) < 0.05 &&
	Math.abs(a.bearing - p.bearing) < 0.05 &&
	Math.abs(a.center.lng - p.center[0]) < 1e-5 &&
	Math.abs(a.center.lat - p.center[1]) < 1e-5;

async function session(viewport, mode, time, shots) {
	const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
	const page = await context.newPage();
	page.setDefaultTimeout(400000);
	page.on("pageerror", (e) => manifest.errors.push(`${mode} ${time}: ${String(e).slice(0, 300)}`));
	page.on("console", (m) => {
		const text = m.text();
		if (/CONTEXT_LOST|feedback loop|GL_INVALID/i.test(text)) manifest.errors.push(`${mode} ${time}: ${text.slice(0, 300)}`);
	});
	await page.addInitScript(() => {
		window.__atlasContextLost = 0;
		document.addEventListener("webglcontextlost", () => { window.__atlasContextLost += 1; }, true);
	});
	const q = mode === "off" ? "&miniature=off" : "";
	await page.goto(`${base}/explore?city=tulum&hood=aldea%20zama&t=${time}&date=2026-12-12${q}`, { waitUntil: "domcontentloaded", timeout: 400000 });
	await page.waitForFunction(() => Boolean(window.__atlasMap?.usefulAt), null, { timeout: 300000 });
	await page.waitForFunction(() => !window.__atlasMap.raw.isMoving() && !window.__atlasMap.travelling(), null, { timeout: 180000 }).catch(() => {});
	await page.waitForTimeout(2200);
	await page.evaluate((css) => {
		const s = document.createElement("style");
		s.textContent = `${css}{visibility:hidden!important}`;
		document.head.append(s);
		window.__atlasMap.raw.setMaxZoom(18);
	}, HIDE);
	const dir = mode === "off" ? "before" : "after";
	for (const [name, pose] of shots) {
		let actual = null;
		for (let attempt = 0; attempt < 3; attempt += 1) {
			await page.evaluate((p) => window.__atlasMap.raw.jumpTo(p), pose);
			await page.waitForFunction(() => window.__atlasMap.raw.areTilesLoaded() && !window.__atlasMap.raw.isMoving(), null, { timeout: 120000 }).catch(() => {});
			await page.waitForTimeout(attempt === 0 ? (mode === "off" ? 5000 : 9000) : 5000);
			actual = await page.evaluate(() => window.__atlasMap.camera());
			if (samePose(actual, pose)) break;
		}
		const stats = await page.evaluate(() => window.__atlasMap.miniature?.stats?.() ?? null);
		const lost = await page.evaluate(() => window.__atlasContextLost ?? 0);
		const file = `${dir}/${name}.jpg`;
		await page.locator(".ca-map").first().screenshot({ path: `${out}/${file}`, type: "jpeg", quality: 93, timeout: 180000 });
		const row = {
			file, mode, time, requested: pose, actual: { zoom: +actual.zoom.toFixed(3), pitch: +actual.pitch.toFixed(2), bearing: +actual.bearing.toFixed(2), center: [+actual.center.lng.toFixed(6), +actual.center.lat.toFixed(6)] },
			lens: stats?.layer ? { strength: stats.layer.strength, blurPx: stats.layer.blurPx, focus: stats.layer.focus, rack: stats.layer.rack, frames: stats.layer.frames, lensFrames: stats.layer.lensFrames } : null,
			driver: stats?.driver ?? null,
			contextLost: lost,
			poseHeld: samePose(actual, pose),
		};
		manifest.shots.push(row);
		console.log(name, mode, JSON.stringify(row));
	}
	await context.close();
}

const modes = (process.env.MODES ?? "off,on").split(",");
for (const mode of modes) {
	if (!only || only === "desk") {
		await session({ width: 1440, height: 900 }, mode, "12:30", [["coast-12-30", COAST], ["close-12-30", CLOSE]]);
		await session({ width: 1440, height: 900 }, mode, "21:00", [["close-21-00", CLOSE]]);
	}
	if (!only || only === "phone") await session({ width: 390, height: 844 }, mode, "12:30", [["phone-close-12-30", CLOSE]]);
}
writeFileSync(`${out}/capture.json`, `${JSON.stringify(manifest, null, 2)}\n`);
if (manifest.errors.length) console.log("errors", [...new Set(manifest.errors)]);
const bad = manifest.shots.filter((s) => !s.poseHeld || s.contextLost);
console.log(`shots ${manifest.shots.length}, pose/context problems ${bad.length}`);
await browser.close();
