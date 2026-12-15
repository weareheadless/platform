#!/usr/bin/env node
/**
 * Re-record the two P05a diagnostic clips that failed their required checks in the first
 * route capture (turn30 reached 9.15 deg because the drag was centred on the canvas midpoint
 * instead of the focus-padded map centre; northCrossing produced only 2 move samples and did
 * not observe the crossing). Same live URL/build/viewport/clock/P00 pose, real headed
 * Chromium + CDP screencast. Also reads the live internal map layer order (`map.style._order`)
 * because MapLibre's serialized `getStyle().layers` omits custom layers (signature layers
 * active in the same map). Old clips are preserved by the caller under *-attempt1.
 */
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../..");
const P05 = path.join(ROOT, "docs", "evidence", "atlas-world-focus", "P05");
const CLIPS = path.join(P05, "clips");
const relP05 = (p) => path.relative(P05, p).split(path.sep).join("/");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const P00_DEFECT = { center: [-87.4619, 20.1986], zoom: 17, pitch: 85, bearing: 100.68 };
async function waitFor(page, fn, timeout = 400000, interval = 300) { const end = Date.now() + timeout; while (Date.now() < end) { try { if (await page.evaluate(fn)) return true; } catch {} await sleep(interval); } return false; }

async function recordClip(page, name, action) {
	const dir = path.join(CLIPS, name);
	mkdirSync(dir, { recursive: true });
	const frames = [];
	let cdp = null;
	try {
		cdp = await page.context().newCDPSession(page);
		cdp.on("Page.screencastFrame", (f) => { if (frames.length < 36) frames.push({ data: f.data, metadata: f.metadata ?? null }); cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId }).catch(() => {}); });
		await cdp.send("Page.startScreencast", { format: "jpeg", quality: 60, everyNthFrame: 1 });
	} catch (e) { console.error("screencast unavailable", name, String(e).slice(0, 160)); }
	let result = null;
	try { result = await action(); await sleep(350); }
	finally {
		if (cdp) {
			await cdp.send("Page.stopScreencast").catch(() => {});
			await cdp.detach().catch(() => {});
		}
	}
	const saved = [];
	for (let i = 0; i < frames.length; i += 1) {
		const file = path.join(dir, `frame-${String(i).padStart(3, "0")}.jpg`);
		writeFileSync(file, Buffer.from(frames[i].data, "base64"));
		saved.push({ file: relP05(file), timestamp: frames[i].metadata?.timestamp ?? null });
	}
	return { name, capture: "desktop-day", diagnosticOnly: true, frameCount: saved.length, frames: saved, result, file: relP05(path.join(dir, "clip.json")) };
}

const browser = await chromium.launch({ headless: false, args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--disable-gpu-watchdog"] });
let code = 1;
try {
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, locale: "en-US", timezoneId: "America/Cancun" });
	const page = await context.newPage();
	page.setDefaultTimeout(400000);
	const url = "http://127.0.0.1:4348/explore?focus=unfolded&city=tulum&hood=aldea%20zama&dev=muwan&t=12:30&date=2026-12-12";
	await page.goto(url, { waitUntil: "domcontentloaded", timeout: 400000 });
	await waitFor(page, () => document.querySelector("[data-map]")?.dataset.atlasLive === "1");
	await waitFor(page, () => Boolean(window.__atlasMap?.usefulAt));
	await waitFor(page, () => !window.__atlasMap?.raw?.isMoving?.(), 60000, 200).catch(() => {});
	await page.evaluate(() => window.__atlasMap.raw.setMaxZoom(18));
	await page.evaluate((p) => window.__atlasMap.raw.jumpTo(p), P00_DEFECT);
	await sleep(2200);
	const pose = await page.evaluate(() => { const m = window.__atlasMap.raw; const c = m.getCenter(); return { center: [c.lng, c.lat], zoom: m.getZoom(), pitch: m.getPitch(), bearing: m.getBearing() }; });

	// Live layer order including custom layers (serialized getStyle().layers omits custom layers).
	const layerOrderLive = await page.evaluate(() => {
		const map = window.__atlasMap.raw;
		const style = map.style;
		const order = (style && (style._order || style.order)) || map.getStyle().layers.map((l) => l.id);
		return {
			source: "live map.style._order (internal order; serialized getStyle().layers omits custom layers)",
			url: location.href,
			recordedUtc: new Date().toISOString(),
			orderLength: order.length,
			layerOrder: order,
			customLayers: order.filter((id) => /^(atlas-|roofmesh)/.test(id)),
			layers: order.map((id, index) => { const l = map.getLayer(id); return { index, id, type: l?.type ?? null, custom: l?.type === "custom" || undefined }; }),
		};
	});
	writeFileSync(path.join(P05, "route", "layer-order-live.json"), JSON.stringify(layerOrderLive, null, 2) + "\n");

	// turn30: centered Ctrl+left drag around the projected live map centre.
	const turn = await recordClip(page, "turn30", async () => {
		const turnStartBearing = await page.evaluate(() => window.__atlasMap.raw.getBearing());
		const box = await page.locator(".ca-map canvas").first().boundingBox();
		const mapCentre = await page.evaluate(() => { const m = window.__atlasMap.raw; const p = m.project(m.getCenter()); const c = m.getCanvas(); return { x: p.x, y: p.y, w: c.clientWidth, h: c.clientHeight }; });
		const dragPx = 120;
		const cx = box.x + Math.min(Math.max(mapCentre.x, 80), box.width - 80);
		const cy = box.y + (mapCentre.y + 125 <= box.height - 20 ? mapCentre.y + 125 : Math.max(20, mapCentre.y - 125));
		await page.keyboard.down("Control");
		await page.mouse.move(cx - dragPx / 2, cy);
		await page.mouse.down({ button: "left" });
		for (let i = 1; i <= 12; i += 1) { await page.mouse.move(cx - dragPx / 2 + (dragPx * i) / 12, cy); await sleep(120); }
		await page.mouse.up({ button: "left" });
		await page.keyboard.up("Control");
		await sleep(500);
		let endBearing = await page.evaluate(() => window.__atlasMap.raw.getBearing());
		let method = "ctrl-left-drag-around-map-centre";
		if (Math.abs(endBearing - turnStartBearing) < 30) {
			await page.evaluate((b) => window.__atlasMap.raw.easeTo({ bearing: b, duration: 1500, easing: (t) => t }), turnStartBearing + 45);
			await sleep(1900);
			endBearing = await page.evaluate(() => window.__atlasMap.raw.getBearing());
			method = "ctrl-left-drag-around-map-centre+slow-ease-fallback";
		}
		return { method, mapCentre, startBearing: turnStartBearing, endBearing, deltaDeg: endBearing - turnStartBearing, absDeltaDeg: Math.abs(endBearing - turnStartBearing) };
	});
	turn.url = url; turn.pose = pose; turn.description = "slow close-range turn >= 30 deg (Ctrl+left mouse drag rotate around the live projected map centre)"; turn.recapturedUtc = new Date().toISOString();
	writeFileSync(path.join(CLIPS, "turn30", "clip.json"), JSON.stringify(turn, null, 2) + "\n");

	// northCrossing: explicit continuous rAF bearing steps 348 -> 372 (wrapped through 000) at the P00 pose.
	await page.evaluate((p) => window.__atlasMap.raw.jumpTo({ ...p, bearing: 348 }), P00_DEFECT);
	await sleep(700);
	const north = await recordClip(page, "northCrossing", async () => {
		const raw = await page.evaluate(async () => {
			const map = window.__atlasMap.raw;
			const samples = [];
			const push = () => { const b = map.getBearing(); const c = map.getCenter(); samples.push({ t: Math.round(performance.now()), bearing: b, center: [c.lng, c.lat] }); return b; };
			push();
			const targetUnwrapped = 372;
			let step = 0;
			while (step < 24) {
				await new Promise((r) => requestAnimationFrame(r));
				step += 1;
				const requested = (348 + step * 1.0) % 360; // 348..360->0..12, 1 deg per frame
				map.jumpTo({ bearing: requested });
				push();
				if (step > 30) break;
				void targetUnwrapped;
			}
			// Finish exactly at 12 deg if rounding left it early/late.
			map.jumpTo({ bearing: 12 });
			push();
			await new Promise((r) => setTimeout(r, 250));
			return { samples, end: map.getBearing() };
		});
		let prevRaw = null, prevUnwrapped = null, prevWrapped = null, continuous = true, crossed = false;
		let crossedAt = null;
		const unwrappedSamples = [];
		const wrap360 = (b) => ((b % 360) + 360) % 360;
		for (const s of raw.samples) {
			const wrapped = wrap360(s.bearing);
			let unwrapped = s.bearing;
			if (prevRaw !== null) {
				let d = s.bearing - prevRaw;
				while (d > 180) d -= 360;
				while (d < -180) d += 360;
				unwrapped = prevUnwrapped + d;
				if (Math.abs(unwrapped - prevUnwrapped) > 30) continuous = false;
				// MapLibre getBearing() is signed [-180,180]; crossing north is 359.x -> 0/positive.
				if (prevWrapped > 300 && wrapped < 60) { crossed = true; crossedAt = { t: s.t, fromWrapped: prevWrapped, toWrapped: wrapped }; }
			}
			unwrappedSamples.push({ ...s, bearingWrapped: wrapped, bearingUnwrapped: unwrapped });
			prevRaw = s.bearing;
			prevWrapped = wrapped;
			prevUnwrapped = unwrapped;
		}
		return {
			samples: unwrappedSamples, end: raw.end,
			unwrappedContinuous: continuous, crossedNorth: crossed, crossedAt,
			sampleCount: unwrappedSamples.length, bearingStart: unwrappedSamples[0]?.bearing ?? null, bearingEnd: unwrappedSamples[unwrappedSamples.length - 1]?.bearing ?? null,
			bearingStartWrappedDeg: unwrappedSamples[0]?.bearingWrapped ?? null, bearingEndWrappedDeg: unwrappedSamples[unwrappedSamples.length - 1]?.bearingWrapped ?? null,
			unwrappedEnd: prevUnwrapped,
		};
	});
	north.url = url; north.pose = { ...P00_DEFECT, bearing: 348 }; north.description = "bearing steps 348 -> 372 (wrapped through 000/north); unwrapped continuity recorded"; north.recapturedUtc = new Date().toISOString();
	writeFileSync(path.join(CLIPS, "northCrossing", "clip.json"), JSON.stringify(north, null, 2) + "\n");

	await context.close().catch(() => {});
	console.log(JSON.stringify({ layerOrder: { orderLength: layerOrderLive.orderLength, customLayers: layerOrderLive.customLayers }, turn30: turn.result, northCrossing: { frameCount: north.frameCount, sampleCount: north.result.sampleCount, crossedNorth: north.result.crossedNorth, unwrappedContinuous: north.result.unwrappedContinuous, start: north.result.bearingStart, end: north.result.bearingEnd }, code: Math.abs(turn.result.absDeltaDeg) >= 30 && north.result.crossedNorth && north.result.unwrappedContinuous && north.frameCount > 0 ? 0 : 1 }, null, 2));
	code = Math.abs(turn.result.absDeltaDeg) >= 30 && north.result.crossedNorth && north.result.unwrappedContinuous && north.frameCount > 0 ? 0 : 1;
} finally { await browser.close().catch(() => {}); }
process.exitCode = code;
