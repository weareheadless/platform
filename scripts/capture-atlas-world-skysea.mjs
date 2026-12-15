#!/usr/bin/env node
/**
 * P06c sky/sea preview capture harness (real headed Chromium under Xvfb, one browser at a time).
 *
 *   xvfb-run -a node scripts/capture-atlas-world-skysea.mjs --base http://127.0.0.1:4348
 *
 * Captures:
 *  - opt-in `?atmosphere=on` clean map stills (DOM overlays hidden, no instrumentation overlays)
 *    for desktop/phone × day/night × water-only/sky-only/combined at the live focused home pose
 *    and at a coast/sea diagnostic pose that shows both water and sky;
 *  - north, away-from-sun and pitch-85 stills for every capture cell, plus real CDP screencast
 *    clips of the north -> away-sun -> pitch-85 sweep for water-only, sky-only and combined;
 *  - default-off shipped-route controls (full page, map with UI, clean map) at day/night plus
 *    the P00 defect pose with `?atmosphere=on` to verify the P05 black-horizon fix survives.
 *
 * Network requests under /atlas-world/ or /atlas-materials/ are recorded; the P06c runtime
 * placeholders are null until 06b, so preview requests zero runtime sheets and uses fallback.
 * Output is restricted to docs/evidence/atlas-world-focus/P06c; any required failure exits 1.
 */
import { createRequire } from "node:module";
import { execSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const P06C = path.join(ROOT, "docs", "evidence", "atlas-world-focus", "P06c");
const P05 = path.join(ROOT, "docs", "evidence", "atlas-world-focus", "P05");

const argv = process.argv.slice(2);
const flags = {};
for (let i = 0; i < argv.length; i += 1) {
	const a = argv[i];
	if (a.startsWith("--")) {
		const key = a.slice(2);
		const next = argv[i + 1];
		if (next !== undefined && !next.startsWith("--")) { flags[key] = next; i += 1; }
		else flags[key] = true;
	}
}
const base = (flags.base ?? "http://127.0.0.1:4348").replace(/\/$/, "");
const out = path.resolve(ROOT, flags.out ?? path.relative(ROOT, P06C));
if (!(out === P06C || out.startsWith(P06C + path.sep))) {
	console.error(`REFUSED output ${out}: must be inside ${P06C}`);
	process.exit(2);
}
if (out === P06C && flags.out) {
	console.error("REFUSED: explicit --out must be a subdirectory of P06c");
	process.exit(2);
}
for (const sub of ["logs", "frames", "sweep", "clips", "controls"]) mkdirSync(path.join(out, sub), { recursive: true });
const relP06c = (p) => path.relative(P06C, p).split(path.sep).join("/");
const logFile = path.join(out, "logs", "capture-skysea.log");
const log = (...args) => {
	const line = args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ");
	appendFileSync(logFile, line + "\n");
	console.log(line);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha256File = (p) => createHash("sha256").update(readFileSync(p)).digest("hex");
const sha256Text = (t) => createHash("sha256").update(t).digest("hex");

const DAY = "t=12:30&date=2026-12-12";
const NIGHT = "t=21:00&date=2026-12-12";
const DATE = "2026-12-12";
const TIMEZONE = "America/Cancun";
const desktop = { width: 1440, height: 900 };
const phone = { width: 390, height: 844 };
const HOME_ROUTE = "/explore?focus=unfolded&city=tulum&hood=aldea%20zama&dev=muwan";
const P00_DEFECT = { center: [-87.4619, 20.1986], zoom: 17, pitch: 85, bearing: 100.68 };
const P00_ROUTE = "/explore?city=tulum&hood=aldea%20zama";
// Diagnostic sea-focused pose: clean water foreground + horizon + sky, looking toward the day sun
// (azimuth ~175°). It is a diagnostic camera (not a listing view or a shipped route pose).
const SEA_POSE = { center: [-87.405, 20.195], zoom: 16.2, pitch: 82, bearing: 175 };

function gitInfo() {
	try {
		const head = execSync("git rev-parse HEAD", { cwd: ROOT }).toString().trim();
		const branch = execSync("git rev-parse --abbrev-ref HEAD", { cwd: ROOT }).toString().trim();
		const porcelain = execSync("git status --porcelain", { cwd: ROOT }).toString();
		const dirtyPaths = porcelain.split("\n").filter(Boolean);
		return { branch, head, commit: head, dirty: dirtyPaths.length > 0, dirtyPaths: dirtyPaths.slice(0, 100) };
	} catch (e) {
		return { branch: null, head: null, commit: null, dirty: null, error: String(e).slice(0, 200) };
	}
}

function mapAssetManifest() {
	const p = path.join(ROOT, "front/src/designs/atlas/map-assets.json");
	const m = JSON.parse(readFileSync(p, "utf8"));
	return { mapAssetSet: m.hash, manifestSha256: sha256File(p) };
}

async function waitFor(page, fn, arg, timeout = 300000, interval = 350) {
	const end = Date.now() + timeout;
	while (Date.now() < end) {
		try { if (await page.evaluate(fn, arg)) return true; } catch {}
		await sleep(interval);
	}
	return false;
}

async function hideOverlays(page) {
	await page.evaluate(() => {
		const map = document.querySelector(".ca-map");
		if (!map) return;
		const keep = new Set();
		for (const c of map.querySelectorAll("canvas")) {
			let n = c;
			while (n) { keep.add(n); n = n.parentElement; }
		}
		for (const el of map.querySelectorAll("*")) {
			if (keep.has(el) || el.tagName === "CANVAS") continue;
			if ([...el.querySelectorAll("canvas")].length) continue;
			el.style.visibility = "hidden";
		}
		for (const sel of [".ca-head", ".cf__sheet", ".cw__rail", ".ca-map__hud--info", ".ca-map__hud--br", ".cw__stage-tools", ".maplibregl-ctrl-scale", ".cf__homes"]) {
			for (const el of document.querySelectorAll(sel)) {
				if (!el.contains(map) && !map.contains(el)) el.style.visibility = "hidden";
			}
		}
	});
	await sleep(250);
}

async function shot(page, file, quality = 86) {
	await page.locator(".ca-map").first().screenshot({ path: file, type: "jpeg", quality, timeout: 300000 });
	const st = statSync(file);
	return { file: relP06c(file), bytes: st.size, sha256: sha256File(file), capturedUtc: new Date().toISOString() };
}

async function waitSeaFrame(page, label, required = true) {
	const before = await page.evaluate(() => window.__atlasMap?.sea?.stats?.()?.frames ?? -1);
	await page.evaluate(() => window.__atlasMap?.raw?.triggerRepaint?.());
	const ok = await waitFor(page, (b) => (window.__atlasMap?.sea?.stats?.()?.frames ?? -1) > b, before, 15000, 120);
	if (!ok) {
		if (required) throw new Error(`sea layer did not draw a new frame at ${label} (before=${before})`);
		await sleep(800);
	}
	await sleep(280);
}

async function poseState(page, label) {
	return page.evaluate((label) => {
		const map = window.__atlasMap?.raw;
		const c = map?.getCenter?.();
		const canvas = map?.getCanvas?.();
		const rect = canvas?.getBoundingClientRect?.();
		const gl = canvas?.getContext?.("webgl2") || canvas?.getContext?.("webgl");
		let glError = null;
		try { glError = gl ? gl.getError() : null; } catch { glError = "unavailable"; }
		return {
			label,
			utc: new Date().toISOString(),
			url: location.pathname + location.search,
			center: c ? [c.lng, c.lat] : null,
			zoom: map?.getZoom?.() ?? null,
			pitch: map?.getPitch?.() ?? null,
			bearing: map?.getBearing?.() ?? null,
			viewport: { width: innerWidth, height: innerHeight, dpr: devicePixelRatio },
			canvas: canvas && rect ? { cssW: canvas.clientWidth, cssH: canvas.clientHeight, bufferW: canvas.width, bufferH: canvas.height, left: rect.left, top: rect.top, width: rect.width, height: rect.height } : null,
			atmosphere: window.__atlasMap?.atmosphere ? JSON.parse(JSON.stringify(window.__atlasMap.atmosphere)) : null,
			sea: window.__atlasMap?.sea?.stats?.() ?? null,
			moving: map?.isMoving?.() ?? null,
			travelling: window.__atlasMap?.travelling?.() ?? null,
			glError,
		};
	}, label);
}

function normalizeBearing(b) {
	let x = b % 360;
	if (x > 180) x -= 360;
	if (x < -180) x += 360;
	return x;
}

async function capturePreviewCell(browser, cap, shared) {
	const context = await browser.newContext({
		viewport: cap.viewport, deviceScaleFactor: cap.dpr, isMobile: cap.isMobile, hasTouch: cap.hasTouch,
		locale: "en-US", timezoneId: TIMEZONE,
	});
	const page = await context.newPage();
	page.setDefaultTimeout(400000);
	const errors = [];
	const responses = [];
	const assetResponses = [];
	const allRequests = [];
	page.on("pageerror", (e) => errors.push(String(e).slice(0, 300)));
	page.on("console", (msg) => {
		if (msg.type() === "error" && !/Failed to load resource.*404/.test(msg.text())) errors.push(msg.text().slice(0, 300));
	});
	page.on("request", (req) => {
		const u = req.url();
		allRequests.push(u.replace(base, ""));
		if (/\/atlas-world\/|sky-cloud-density|sea-water-planes|\/atlas-materials\//.test(u)) assetResponses.push({ url: u.replace(base, ""), resourceType: req.resourceType() });
	});
	page.on("response", (r) => {
		if (r.status() >= 400) {
			responses.push({ url: r.url().replace(base, ""), status: r.status(), resourceType: r.request().resourceType() });
		}
	});
	const frames = [];
	const sweep = [];
	const modeStats = {};
	const cell = {
		id: cap.id, viewportName: cap.viewportName, viewport: cap.viewport, dpr: cap.dpr,
		clock: { name: cap.clockName, t: cap.t, date: DATE, timezone: TIMEZONE }, url: null,
		frames, sweep, modes: modeStats, responses, assetResponses, errors, poses: {},
	};
	const url = `${base}${HOME_ROUTE}&${cap.clockParam}&atmosphere=on`;
	cell.url = url;
	try {
		log("preview start", cap.id, url);
		await page.goto(url, { waitUntil: "domcontentloaded", timeout: 400000 });
		const live = await waitFor(page, () => document.querySelector("[data-map]")?.dataset.atlasLive === "1", null, 300000);
		const home = await waitFor(page, () => document.querySelector("[data-focus-panel]")?.dataset.focusDepth === "home", null, 120000);
		const useful = await waitFor(page, () => Boolean(window.__atlasMap?.usefulAt), null, 240000);
		await waitFor(page, () => !window.__atlasMap?.raw?.isMoving?.(), null, 60000);
		if (!live || !home || !useful) throw new Error(`preview route not ready live=${live} home=${home} useful=${useful}`);
		await sleep(1200);
		await hideOverlays(page);
		// Required atmosphere wiring proof before any mode isolation.
		const init = await poseState(page, `${cap.id}-home`);
		if (!init.atmosphere?.on || init.sea?.preview !== true || init.sea?.previewMode !== "both") {
			throw new Error(`atmosphere preview not active: ${JSON.stringify({ atmosphere: init.atmosphere, preview: init.sea?.preview, mode: init.sea?.previewMode })}`);
		}
		if (init.sea?.hasWaterTex || init.sea?.hasSkyTex || init.sea?.assets?.sea?.requested || init.sea?.assets?.sky?.requested) {
			throw new Error("P06c placeholders must remain null/fallback with no runtime sheet requested");
		}
		if (!Array.isArray(init.sea?.originMerc) || !init.sea.originMerc.every(Number.isFinite)) throw new Error("originMerc missing");
		cell.poses.home = init;

		// Live focused home pose: all three modes in the same page/camera.
		for (const mode of ["both", "water", "sky"]) {
			await page.evaluate((m) => window.__atlasMap?.atmosphere?.setMode?.(m), mode);
			await waitSeaFrame(page, `${cap.id}-home-${mode}`);
			const f = await shot(page, path.join(out, "frames", cap.id, `${mode}-home.jpg`), cap.dpr > 1 ? 82 : 86);
			frames.push({ ...f, pose: "home", mode, clock: cap.clockName, capture: cap.id });
			const st = await poseState(page, `${cap.id}-home-${mode}`);
			cell.poses[`home-${mode}`] = st;
			modeStats[`home-${mode}`] = { mode, waterBit: st.sea?.waterBit, skyBit: st.sea?.skyBit, frames: st.sea?.frames, sunAzimuth: st.sea?.sunAzimuth, sunElevation: st.sea?.sunElevation, glError: st.glError };
		}

		// Diagnostic coast/sea pose shows both water foreground and sky above the horizon.
		await page.evaluate((p) => window.__atlasMap?.raw?.jumpTo?.(p), SEA_POSE);
		await sleep(1600);
		await page.evaluate(() => window.__atlasMap?.raw?.triggerRepaint?.());
		await sleep(300);
		cell.poses.coast = await poseState(page, `${cap.id}-coast`);
		for (const mode of ["both", "water", "sky"]) {
			await page.evaluate((m) => window.__atlasMap?.atmosphere?.setMode?.(m), mode);
			await waitSeaFrame(page, `${cap.id}-coast-${mode}`);
			const f = await shot(page, path.join(out, "frames", cap.id, `${mode}-coast.jpg`), cap.dpr > 1 ? 82 : 86);
			frames.push({ ...f, pose: "coast", mode, clock: cap.clockName, capture: cap.id });
			const st = await poseState(page, `${cap.id}-coast-${mode}`);
			cell.poses[`coast-${mode}`] = st;
			modeStats[`coast-${mode}`] = { mode, waterBit: st.sea?.waterBit, skyBit: st.sea?.skyBit, frames: st.sea?.frames, sunAzimuth: st.sea?.sunAzimuth, sunElevation: st.sea?.sunElevation, glError: st.glError };
		}

		// Sweep poses: north, away from the live sun, then pitch 85 at the same sea pose.
		const sunAz = Number(cell.poses.coast?.sea?.sunAzimuth ?? 0);
		const awayBearing = normalizeBearing(sunAz + 180);
		shared.awayBearing = { ...(shared.awayBearing || {}), [cap.clockName]: +awayBearing.toFixed(3) };
		const sweepPoses = [
			{ name: "north", pose: { ...SEA_POSE, bearing: 0, pitch: 72 } },
			{ name: "away-sun", pose: { ...SEA_POSE, bearing: awayBearing, pitch: 72 } },
			{ name: "pitch85", pose: { ...SEA_POSE, bearing: awayBearing, pitch: 85 } },
		];
		for (const sp of sweepPoses) {
			await page.evaluate((p) => window.__atlasMap?.raw?.jumpTo?.(p), sp.pose);
			await sleep(1400);
			await page.evaluate(() => window.__atlasMap?.raw?.triggerRepaint?.());
			await sleep(300);
			cell.poses[`sweep-${sp.name}`] = await poseState(page, `${cap.id}-sweep-${sp.name}`);
			for (const mode of ["both", "water", "sky"]) {
				await page.evaluate((m) => window.__atlasMap?.atmosphere?.setMode?.(m), mode);
				await waitSeaFrame(page, `${cap.id}-sweep-${sp.name}-${mode}`);
				const f = await shot(page, path.join(out, "sweep", `${cap.id}-${sp.name}-${mode}.jpg`), cap.dpr > 1 ? 82 : 86);
				sweep.push({ ...f, pose: sp.name, mode, clock: cap.clockName, capture: cap.id, requestedPose: sp.pose });
				modeStats[`sweep-${sp.name}-${mode}`] = { mode, waterBit: (await poseState(page, "stats")).sea?.waterBit };
			}
		}
		cell.homeMap = relP06c(path.join(out, "frames", cap.id, "both-home.jpg"));
		log("preview done", cap.id, JSON.stringify({ frames: frames.length, sweep: sweep.length, errors: errors.length, responses: responses.length, assetResponses: assetResponses.length }));
	} catch (e) {
		const msg = String(e?.stack ?? e).slice(0, 1600);
		cell.error = msg;
		errors.push(msg.slice(0, 300));
		log("PREVIEW_ERROR", cap.id, msg.slice(0, 700));
	} finally {
		await context.close().catch(() => {});
	}
	return cell;
}

async function captureControlClock(browser, clockName, clockParam) {
	const context = await browser.newContext({ viewport: desktop, deviceScaleFactor: 1, locale: "en-US", timezoneId: TIMEZONE });
	const page = await context.newPage();
	page.setDefaultTimeout(400000);
	const errors = [];
	const responses = [];
	const assetResponses = [];
	page.on("pageerror", (e) => errors.push(String(e).slice(0, 300)));
	page.on("console", (msg) => { if (msg.type() === "error" && !/Failed to load resource.*404/.test(msg.text())) errors.push(msg.text().slice(0, 300)); });
	page.on("request", (req) => { if (/\/atlas-world\/|sky-cloud-density|sea-water-planes|\/atlas-materials\//.test(req.url())) assetResponses.push({ url: req.url().replace(base, ""), resourceType: req.resourceType() }); });
	page.on("response", (r) => { if (r.status() >= 400) responses.push({ url: r.url().replace(base, ""), status: r.status(), resourceType: r.request().resourceType() }); });
	const files = {};
	const result = { clock: { name: clockName, t: clockName === "day" ? "12:30" : "21:00", date: DATE, timezone: TIMEZONE }, defaultUrl: null, previewDefectUrl: null, assetResponses, responses, errors, files, poses: {} };
	const defaultUrl = `${base}${HOME_ROUTE}&${clockParam}`;
	result.defaultUrl = defaultUrl;
	try {
		log("control start", clockName, defaultUrl);
		await page.goto(defaultUrl, { waitUntil: "domcontentloaded", timeout: 400000 });
		const live = await waitFor(page, () => document.querySelector("[data-map]")?.dataset.atlasLive === "1", null, 300000);
		const home = await waitFor(page, () => document.querySelector("[data-focus-panel]")?.dataset.focusDepth === "home", null, 120000);
		const useful = await waitFor(page, () => Boolean(window.__atlasMap?.usefulAt), null, 240000);
		await waitFor(page, () => !window.__atlasMap?.raw?.isMoving?.(), null, 60000);
		if (!live || !home || !useful) throw new Error(`control route not ready live=${live} home=${home} useful=${useful}`);
		await sleep(1800);
		const st = await poseState(page, `${clockName}-default-home`);
		if (st.atmosphere?.on !== false) throw new Error(`default route exposed atmosphere preview: ${JSON.stringify(st.atmosphere)}`);
		if (st.sea?.preview !== false || st.sea?.previewMode !== null) throw new Error(`default sea not preview:false: ${JSON.stringify(st.sea)}`);
		if (assetResponses.length) throw new Error(`default route requested preview assets: ${JSON.stringify(assetResponses.slice(0, 3))}`);
		result.poses.defaultHome = st;
		result.files.full = relP06c(path.join(out, "controls", `${clockName}-home.jpg`));
		await page.screenshot({ path: path.join(out, "controls", `${clockName}-home.jpg`), type: "jpeg", quality: 86, timeout: 300000 });
		result.files.mapWithUi = relP06c(path.join(out, "controls", `${clockName}-home-map.jpg`));
		await page.locator(".ca-map").first().screenshot({ path: path.join(out, "controls", `${clockName}-home-map.jpg`), type: "jpeg", quality: 92, timeout: 300000 });
		await hideOverlays(page);
		const clean = await shot(page, path.join(out, "controls", `${clockName}-home-clean.jpg`), 86);
		files.cleanHome = clean;
		// Default-off clean diagnostic poses for mode/land comparisons at the same cameras.
		const sunAz = Number(st.sea?.sunAzimuth ?? 0);
		const awayBearing = normalizeBearing(sunAz + 180);
		for (const [name, pose] of [
			["coast", SEA_POSE],
			["north", { ...SEA_POSE, bearing: 0, pitch: 72 }],
			["away-sun", { ...SEA_POSE, bearing: awayBearing, pitch: 72 }],
			["pitch85", { ...SEA_POSE, bearing: awayBearing, pitch: 85 }],
		]) {
			await page.evaluate((p) => window.__atlasMap?.raw?.jumpTo?.(p), pose);
			await sleep(1400);
			await page.evaluate(() => window.__atlasMap?.raw?.triggerRepaint?.());
			await sleep(300);
			const s = await shot(page, path.join(out, "controls", `${clockName}-${name}-clean.jpg`), 86);
			files[`clean-${name}`] = s;
			result.poses[`clean-${name}`] = await poseState(page, `${clockName}-clean-${name}`);
		}
		// P00 defect pose on the default P00 route with the preview flag on (P05 black-horizon fix).
		if (clockName === "day") {
			const dcontext = await browser.newContext({ viewport: desktop, deviceScaleFactor: 1, locale: "en-US", timezoneId: TIMEZONE });
			const dpage = await dcontext.newPage();
			dpage.setDefaultTimeout(400000);
			const derrors = [];
			const dassets = [];
			dpage.on("pageerror", (e) => derrors.push(String(e).slice(0, 300)));
			dpage.on("request", (req) => { if (/\/atlas-world\/|sky-cloud-density|sea-water-planes|\/atlas-materials\//.test(req.url())) dassets.push(req.url().replace(base, "")); });
			try {
				const defectUrl = `${base}${P00_ROUTE}&${clockParam}&atmosphere=on`;
				result.previewDefectUrl = defectUrl;
				await dpage.goto(defectUrl, { waitUntil: "domcontentloaded", timeout: 400000 });
				await waitFor(dpage, () => document.querySelector("[data-map]")?.dataset.atlasLive === "1", null, 300000);
				await waitFor(dpage, () => Boolean(window.__atlasMap?.usefulAt), null, 240000);
				await waitFor(dpage, () => !window.__atlasMap?.raw?.isMoving?.(), null, 60000);
				await hideOverlays(dpage);
				await dpage.evaluate((p) => window.__atlasMap?.raw?.jumpTo?.(p), P00_DEFECT);
				await sleep(1800);
				await dpage.evaluate(() => window.__atlasMap?.raw?.triggerRepaint?.());
				await sleep(400);
				const dst = await poseState(dpage, "day-p00-defect-preview");
				cellP00: {
					result.poses.defectPreview = dst;
				}
				const df = await shot(dpage, path.join(out, "controls", "day-defect-preview.jpg"), 90);
				files.defectPreview = df;
				result.defectAssets = dassets;
				result.defectErrors = derrors;
				if (!dst.atmosphere?.on || dst.sea?.preview !== true) throw new Error("P00 preview route did not activate atmosphere preview");
				if (/atlas-world|sky-cloud|sea-water-planes|atlas-materials/.test(dassets.join(" "))) throw new Error(`P00 preview requested runtime sheets: ${dassets.slice(0, 2)}`);
			} catch (e) {
				result.defectError = String(e?.stack ?? e).slice(0, 1200);
				errors.push(result.defectError.slice(0, 300));
				log("CONTROL_DEFECT_ERROR", String(e?.message ?? e).slice(0, 500));
			} finally {
				await dcontext.close().catch(() => {});
			}
		}
		log("control done", clockName, JSON.stringify({ files: Object.keys(files).length, errors: errors.length, assetResponses: assetResponses.length }));
	} catch (e) {
		result.error = String(e?.stack ?? e).slice(0, 1600);
		errors.push(result.error.slice(0, 300));
		log("CONTROL_ERROR", clockName, result.error.slice(0, 700));
	} finally {
		await context.close().catch(() => {});
	}
	return result;
}

async function recordClip(page, clipName, meta, awayBearing, action) {
	const dir = path.join(out, "clips", clipName);
	mkdirSync(dir, { recursive: true });
	let cdp = null;
	const frames = [];
	let started = false;
	const MAX_FRAMES = 30;
	try {
		cdp = await page.context().newCDPSession(page);
		cdp.on("Page.screencastFrame", (frame) => {
			if (frames.length < MAX_FRAMES) frames.push({ data: frame.data, timestamp: frame.metadata?.timestamp ?? null });
			cdp.send("Page.screencastFrameAck", { sessionId: frame.sessionId }).catch(() => {});
		});
		await cdp.send("Page.startScreencast", { format: "jpeg", quality: 60, everyNthFrame: 1 });
		started = true;
	} catch (e) {
		log("clip screencast unavailable", clipName, String(e).slice(0, 160));
	}
	let result = null;
	try {
		result = await action();
		await sleep(350);
	} finally {
		if (started && cdp) await cdp.send("Page.stopScreencast").catch(() => {});
		if (cdp) await cdp.detach().catch(() => {});
	}
	const saved = [];
	for (let i = 0; i < frames.length; i += 1) {
		const file = path.join(dir, `frame-${String(i).padStart(3, "0")}.jpg`);
		writeFileSync(file, Buffer.from(frames[i].data, "base64"));
		saved.push({ file: relP06c(file), timestamp: frames[i].timestamp, sha256: sha256File(file), bytes: statSync(file).size });
	}
	const record = {
		schema: "atlas-world-focus/P06c/clip/1",
		name: clipName,
		...meta,
		awayBearing,
		frameCount: saved.length,
		frames: saved,
		trace: result?.trace ?? [],
		traceSummary: result?.traceSummary ?? null,
		pass: {
			hasFrames: saved.length >= 5,
			passesNorth: Boolean(result?.traceSummary?.passesNorth),
			passesAwaySun: Boolean(result?.traceSummary?.passesAwaySun),
			raisesPitch85: Boolean(result?.traceSummary?.raisesPitch85),
		},
		result: result?.finalPose ?? null,
	};
	writeFileSync(path.join(dir, "clip.json"), JSON.stringify(record, null, 2) + "\n");
	log("clip", clipName, `frames=${saved.length}`, JSON.stringify(record.pass));
	return record;
}

async function captureClips(browser, shared) {
	const context = await browser.newContext({ viewport: desktop, deviceScaleFactor: 1, locale: "en-US", timezoneId: TIMEZONE });
	const page = await context.newPage();
	page.setDefaultTimeout(400000);
	const errors = [];
	const assetResponses = [];
	page.on("pageerror", (e) => errors.push(String(e).slice(0, 300)));
	page.on("console", (msg) => { if (msg.type() === "error" && !/Failed to load resource.*404/.test(msg.text())) errors.push(msg.text().slice(0, 300)); });
	page.on("request", (req) => { if (/\/atlas-world\/|sky-cloud-density|sea-water-planes|\/atlas-materials\//.test(req.url())) assetResponses.push(req.url().replace(base, "")); });
	const clips = [];
	try {
		const url = `${base}${HOME_ROUTE}&${DAY}&atmosphere=on`;
		log("clips start", url);
		await page.goto(url, { waitUntil: "domcontentloaded", timeout: 400000 });
		const live = await waitFor(page, () => document.querySelector("[data-map]")?.dataset.atlasLive === "1", null, 300000);
		const home = await waitFor(page, () => document.querySelector("[data-focus-panel]")?.dataset.focusDepth === "home", null, 120000);
		const useful = await waitFor(page, () => Boolean(window.__atlasMap?.usefulAt), null, 240000);
		await waitFor(page, () => !window.__atlasMap?.raw?.isMoving?.(), null, 60000);
		if (!live || !home || !useful) throw new Error(`clip route not ready live=${live} home=${home} useful=${useful}`);
		await sleep(1000);
		await hideOverlays(page);
		// Establish the sea pose and read the live sun azimuth for "away from sun".
		await page.evaluate((p) => window.__atlasMap?.raw?.jumpTo?.(p), { ...SEA_POSE, bearing: 140, pitch: 72 });
		await sleep(1500);
		const pre = await poseState(page, "clip-pre");
		const sunAz = Number(pre.sea?.sunAzimuth ?? 175.42);
		const away = normalizeBearing(sunAz + 180);
		shared.awayBearing = { ...(shared.awayBearing || {}), day: +away.toFixed(3) };
		for (const mode of ["water", "sky", "both"]) {
			await page.evaluate((m) => window.__atlasMap?.atmosphere?.setMode?.(m), mode);
			await page.evaluate((p) => window.__atlasMap?.raw?.jumpTo?.(p), { ...SEA_POSE, bearing: 140, pitch: 72 });
			await sleep(1200);
			await waitSeaFrame(page, `clip-${mode}-ready`);
			const rec = await recordClip(page, `sweep-${mode}`, {
				mode, clock: { name: "day", t: "12:30", date: DATE, timezone: TIMEZONE }, viewport: desktop, dpr: 1,
				url, sunAzimuthAtStart: sunAz, cameraPose: { center: SEA_POSE.center, zoom: SEA_POSE.zoom, startBearing: 140, pitchStart: 72, pitchEnd: 85 }, note: "Real CDP screencast of live map easeTo moves; DOM overlays hidden before recording so the film is clean.",
			}, away, async () => {
				await page.evaluate(() => {
					const map = window.__atlasMap?.raw;
					window.__p06cSweep = { samples: [], active: true, startUtc: new Date().toISOString() };
					const rec = () => {
						if (!window.__p06cSweep?.active) return;
						const c = map.getCenter();
						window.__p06cSweep.samples.push({ t: Math.round(performance.now()), bearing: +map.getBearing().toFixed(3), pitch: +map.getPitch().toFixed(3), zoom: +map.getZoom().toFixed(3), center: [+c.lng.toFixed(6), +c.lat.toFixed(6)] });
					};
					window.__p06cSweep.rec = rec;
					map.on("move", rec);
					rec();
				});
				await page.evaluate(() => window.__atlasMap?.raw?.easeTo?.({ bearing: 0, duration: 1400, essential: true }));
				await sleep(1650);
				await page.evaluate((b) => window.__atlasMap?.raw?.easeTo?.({ bearing: b, duration: 900, essential: true }), away);
				await sleep(1100);
				await page.evaluate(() => window.__atlasMap?.raw?.easeTo?.({ pitch: 85, duration: 1400, essential: true }));
				await sleep(1700);
				const outTrace = await page.evaluate((awayBearing) => {
					const tr = window.__p06cSweep || { samples: [] };
					tr.active = false;
					try { window.__atlasMap?.raw?.off?.("move", tr.rec); } catch {}
					const norm = (b) => { let x = b % 360; if (x > 180) x -= 360; if (x < -180) x += 360; return x; };
					const ang = (a, b) => { let d = ((b - a + 180) % 360 + 360) % 360 - 180; return Math.abs(d); };
					const samples = tr.samples || [];
					const passesNorth = samples.some((s) => Math.abs(norm(s.bearing)) <= 2.0);
					const passesAwaySun = samples.some((s) => ang(s.bearing, awayBearing) <= 2.0);
					const raisesPitch85 = samples.some((s) => s.pitch >= 84.5) && (samples[samples.length - 1]?.pitch ?? 0) >= 84.5;
					return {
						samples: samples.filter((_, i) => i % Math.max(1, Math.ceil(samples.length / 80)) === 0 || i === samples.length - 1),
						sampleCount: samples.length,
						traceSummary: { passesNorth, passesAwaySun, raisesPitch85, minAbsBearing: Math.min(...samples.map((s) => Math.abs(norm(s.bearing)))), minAwayDeltaDeg: Math.min(...samples.map((s) => ang(s.bearing, awayBearing))), maxPitch: Math.max(...samples.map((s) => s.pitch)), finalBearing: samples[samples.length - 1]?.bearing ?? null, finalPitch: samples[samples.length - 1]?.pitch ?? null },
					};
				}, away);
				const finalPose = await poseState(page, `sweep-${mode}-final`);
				return { trace: outTrace.samples, traceSummary: outTrace.traceSummary, finalPose };
			});
			clips.push({ ...rec, clipFile: relP06c(path.join(dirClip(out, `sweep-${mode}`), "clip.json")) });
		}
		log("clips done", JSON.stringify({ clips: clips.map((c) => ({ name: c.name, frames: c.frameCount, pass: c.pass })), errors: errors.length, assetResponses: assetResponses.length }));
	} catch (e) {
		const msg = String(e?.stack ?? e).slice(0, 1600);
		log("CLIPS_ERROR", msg.slice(0, 700));
		errors.push(msg.slice(0, 300));
	} finally {
		await context.close().catch(() => {});
	}
	return { clips, errors, assetResponses };
}

function dirClip(outRoot, name) { return path.join(outRoot, "clips", name); }

async function checkDefaultSsr() {
	const refPath = path.join(P05, "controls", "default-ssr-check.json");
	const ref = JSON.parse(readFileSync(refPath, "utf8"));
	const rows = [];
	for (const r of ref.routes) {
		try {
			const res = await fetch(`${base}${r.route}`, { signal: AbortSignal.timeout(180000) });
			const buf = Buffer.from(await res.arrayBuffer());
			const digest = sha256Text(buf);
			rows.push({ route: r.route, status: res.status, sha256: digest, bytes: buf.length, p03BaselineSha256: r.p03BaselineSha256, identical: res.status === 200 && digest === r.p03BaselineSha256 && buf.length === r.bytes });
		} catch (e) {
			rows.push({ route: r.route, error: String(e?.message ?? e).slice(0, 200), identical: false });
		}
	}
	return { source: relP06c ? path.relative(ROOT, refPath).split(path.sep).join("/") : refPath, rows, allIdentical: rows.length === ref.routes.length && rows.every((r) => r.identical) };
}

async function main() {
	const build = { ...gitInfo(), browser: null };
	const clipsOnly = Boolean(flags["clips-only"]);
	const manifest = clipsOnly ? JSON.parse(readFileSync(path.join(out, "capture.json"), "utf8")) : {
		schema: "atlas-world-focus/P06c/capture/1",
		generatedUtc: new Date().toISOString(),
		base,
		build,
		mapAssetManifest: mapAssetManifest(),
		modes: ["water", "sky", "both"],
		poses: { homeLiveRoute: HOME_ROUTE, seaPose: SEA_POSE, northPose: { ...SEA_POSE, bearing: 0, pitch: 72 }, pitch85Pose: { ...SEA_POSE, pitch: 85 }, p00Defect: P00_DEFECT, p00Route: P00_ROUTE },
		awayBearing: {},
		captures: [],
		controls: [],
		clips: [],
		clipErrors: [],
		clipAssetResponses: [],
		ssr: null,
		failures: [],
		unverified: [
			"P06b runtime sea/sky sheets are not wired by P06c; preview evidence uses the procedural fallback behind the documented 06b texture interface.",
			"Visual review is on SwiftShader software WebGL2 stills/clips, not hardware GPU performance or device mobile FPS; visual quality is not art sign-off.",
		],
	};
	if (clipsOnly) {
		manifest.clips = [];
		manifest.clipErrors = [];
		manifest.clipAssetResponses = [];
		manifest.failures = (manifest.failures || []).filter((f) => !(f?.clips || f?.clip));
		manifest.build = { ...(manifest.build || build), ...build, browser: null };
	}
	const browser = await chromium.launch({ headless: false, args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--disable-gpu-watchdog"] });
	try {
		manifest.build.browser = browser.version();
		log("start", JSON.stringify({ base, out: relP06c(out), browser: browser.version() }));
		if (!clipsOnly) {
		// Default route SSR isolation first (no browser dependency).
		manifest.ssr = await checkDefaultSsr();
		log("ssr", JSON.stringify({ identical: manifest.ssr.allIdentical, rows: manifest.ssr.rows.map((r) => ({ route: r.route, identical: r.identical, sha256: r.sha256 })) }));
		const caps = [
			{ id: "desktop-day", viewportName: "desktop-1440x900-dpr1", viewport: desktop, dpr: 1, isMobile: false, hasTouch: false, clockName: "day", clockParam: DAY, t: "12:30" },
			{ id: "phone-day", viewportName: "phone-390x844-dpr2", viewport: phone, dpr: 2, isMobile: true, hasTouch: true, clockName: "day", clockParam: DAY, t: "12:30" },
			{ id: "desktop-night", viewportName: "desktop-1440x900-dpr1", viewport: desktop, dpr: 1, isMobile: false, hasTouch: false, clockName: "night", clockParam: NIGHT, t: "21:00" },
			{ id: "phone-night", viewportName: "phone-390x844-dpr2", viewport: phone, dpr: 2, isMobile: true, hasTouch: true, clockName: "night", clockParam: NIGHT, t: "21:00" },
		];
		for (const cap of caps) {
			const cell = await capturePreviewCell(browser, cap, manifest);
			manifest.captures.push(cell);
			if (cell.error || cell.errors.length) manifest.failures.push({ capture: cap.id, error: cell.error ?? cell.errors.slice(0, 2).join(" | ") });
			for (const st of Object.values(cell.poses || {})) if (st?.glError && st.glError !== 0) manifest.failures.push({ capture: cap.id, error: `GL error ${st.glError}` });
			if (cell.assetResponses.length) manifest.failures.push({ capture: cap.id, error: `unexpected runtime sheet requests: ${cell.assetResponses.length}` });
		}
		for (const clock of [{ name: "day", param: DAY }, { name: "night", param: NIGHT }]) {
			const ctl = await captureControlClock(browser, clock.name, clock.param);
			manifest.controls.push(ctl);
			if (ctl.error || ctl.errors.length || ctl.defectError) manifest.failures.push({ control: clock.name, error: ctl.error ?? ctl.defectError ?? ctl.errors.slice(0, 2).join(" | ") });
			if (ctl.assetResponses?.length) manifest.failures.push({ control: clock.name, error: `default route requested preview assets: ${ctl.assetResponses.length}` });
		}
		if (!manifest.ssr?.allIdentical) manifest.failures.push({ ssr: true, error: "default SSR documents not identical to P03 baseline" });
		}
		const clipRes = await captureClips(browser, manifest);
		manifest.clips = clipRes.clips;
		manifest.clipErrors = clipRes.errors;
		manifest.clipAssetResponses = clipRes.assetResponses;
		if (clipRes.errors.length) manifest.failures.push({ clips: true, error: clipRes.errors.slice(0, 2).join(" | ") });
		if (clipRes.assetResponses.length) manifest.failures.push({ clips: true, error: "clip preview requested runtime sheets" });
		if (manifest.clips.length !== 3) manifest.failures.push({ clips: true, error: `expected 3 mode clips, got ${manifest.clips.length}` });
		for (const c of manifest.clips) {
			if (!c.pass?.hasFrames || !c.pass?.passesNorth || !c.pass?.passesAwaySun || !c.pass?.raisesPitch85) manifest.failures.push({ clip: c.name, error: JSON.stringify(c.pass) });
		}
	} catch (e) {
		manifest.failures.push({ harness: true, error: String(e?.stack ?? e).slice(0, 1500) });
		log("HARNESS_ERROR", String(e?.stack ?? e).slice(0, 800));
	} finally {
		await browser.close().catch(() => {});
	}
	manifest.generatedUtc = new Date().toISOString();
	writeFileSync(path.join(out, "capture.json"), JSON.stringify(manifest, null, 2) + "\n");
	log("finished", JSON.stringify({ captures: manifest.captures.length, controls: manifest.controls.length, clips: manifest.clips.length, failures: manifest.failures.length }));
	return manifest.failures.length ? 1 : 0;
}

const code = await main().catch((e) => { console.error(String(e?.stack ?? e)); return 1; });
process.exit(code);
