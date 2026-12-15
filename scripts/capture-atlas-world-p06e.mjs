#!/usr/bin/env node
/**
 * P06e Stop C capture harness (headed Chromium under Xvfb, one browser at a time).
 *
 *   xvfb-run -a node scripts/capture-atlas-world-p06e.mjs \
 *     --base http://127.0.0.1:4348 \
 *     --ssr-control http://127.0.0.1:4349 \
 *     --ssr-control-prefix /home/admin/.cache/opencode-tmp/opencode/p06e-head/
 *
 * Capture order: integrated films FIRST (desktop+phone, day+night; dashboard + clean home;
 * real CDP screencast approach/reverse/wind/sea clips), then ablation frames (off, architecture,
 * foliage, both, atmosphere-only, combined), LOD tier transitions, failure/fallback frames and
 * two WebGL context loss/restore proof cycles, then default-off controls and SSR comparison.
 * Output is restricted to docs/evidence/atlas-world-focus/P06e.
 */
import { createRequire } from "node:module";
import { execSync } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const P06E = path.join(ROOT, "docs", "evidence", "atlas-world-focus", "P06e");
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
const ssrControl = typeof flags["ssr-control"] === "string" ? flags["ssr-control"].replace(/\/$/, "") : null;
const ssrControlPrefix = typeof flags["ssr-control-prefix"] === "string" ? flags["ssr-control-prefix"] : null;
const cellFilter = typeof flags.cell === "string" ? new Set(flags.cell.split(",")) : null;
const modeFilter = typeof flags.mode === "string" ? new Set(flags.mode.split(",")) : null;
const out = path.resolve(ROOT, flags.out ?? path.relative(ROOT, P06E));
if (!(out === P06E || out.startsWith(P06E + path.sep))) {
	console.error(`REFUSED output ${out}: must be inside ${P06E}`);
	process.exit(2);
}
if (out === P06E && flags.out) {
	console.error("REFUSED: explicit --out must be a subdirectory of P06e");
	process.exit(2);
}
for (const sub of ["logs", "frames/integrated", "frames/ablation", "frames/lod", "frames/failure", "frames/context", "clips", "controls", "checks"]) mkdirSync(path.join(out, sub), { recursive: true });
const relP06e = (p) => path.relative(P06E, p).split(path.sep).join("/");
const logFile = path.join(out, "logs", "capture-p06e.log");
if (!flags["append-log"]) try { writeFileSync(logFile, ""); } catch {}
const log = (...args) => {
	const line = args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ");
	appendFileSync(logFile, line + "\n");
	console.log(line);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha256Text = (t) => createHash("sha256").update(t).digest("hex");
const sha256File = (p) => createHash("sha256").update(readFileSync(p)).digest("hex");

const DAY = "t=12:30&date=2026-12-12";
const NIGHT = "t=21:00&date=2026-12-12";
const DATE = "2026-12-12";
const TIMEZONE = "America/Cancun";
const desktop = { width: 1440, height: 900 };
const phone = { width: 390, height: 844 };
const HOME_ROUTE = "/explore?focus=unfolded&city=tulum&hood=aldea%20zama&dev=muwan";
const SEAM_CENTER = [-87.461987, 20.19377];
const SEAM_APPROACH = { center: SEAM_CENTER, zoom: 15.0, pitch: 30, bearing: 20 };
const SEAM_REVERSE = { center: SEAM_CENTER, zoom: 17.0, pitch: 42, bearing: 20 };
const SEAM_CLOSE_POSE = { center: [-87.462145, 20.193631], zoom: 19.2, pitch: 48, bearing: 200 };
const SEA_POSE = { center: [-87.405, 20.195], zoom: 16.2, pitch: 82, bearing: 175 };
const LOD_MASSING_POSE = { center: SEAM_CENTER, zoom: 13.6, pitch: 35, bearing: 20 };
const LOD_MATERIAL_POSE = { center: SEAM_CENTER, zoom: 16.4, pitch: 35, bearing: 20 };
const LOD_RELIEF_POSE = { center: SEAM_CENTER, zoom: 19.2, pitch: 35, bearing: 20 };
const ABLATION_MODES = [
	{ id: "off", world: null, atmosphere: false },
	{ id: "architecture", world: "architecture", atmosphere: false },
	{ id: "foliage", world: "foliage", atmosphere: false },
	{ id: "both", world: "both", atmosphere: false },
	{ id: "atmosphere-only", world: null, atmosphere: true },
	{ id: "combined", world: "both", atmosphere: true },
];

function gitInfo() {
	try {
		const head = execSync("git rev-parse HEAD", { cwd: ROOT }).toString().trim();
		const branch = execSync("git rev-parse --abbrev-ref HEAD", { cwd: ROOT }).toString().trim();
		const porcelain = execSync("git status --porcelain", { cwd: ROOT }).toString();
		const dirtyPaths = porcelain.split("\n").filter(Boolean);
		return { branch, head, commit: head, dirty: dirtyPaths.length > 0, dirtyPaths: dirtyPaths.slice(0, 140) };
	} catch (e) {
		return { branch: null, head: null, commit: null, dirty: null, error: String(e).slice(0, 200) };
	}
}
function mapAssetManifest() {
	const p = path.join(ROOT, "front/src/designs/atlas/map-assets.json");
	const m = JSON.parse(readFileSync(p, "utf8"));
	return { mapAssetSet: m.hash, manifestSha256: sha256File(p) };
}
async function waitFor(page, fn, arg, timeout = 300000, interval = 300) {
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
async function shotPage(page, file, quality = 84) {
	await page.screenshot({ path: file, type: "jpeg", quality, timeout: 120000 });
	const st = statSync(file);
	return { file: relP06e(file), bytes: st.size, sha256: sha256File(file) };
}
async function shotMap(page, file, quality = 84) {
	const box = await page.locator(".ca-map").first().boundingBox();
	if (!box || box.width < 10 || box.height < 10) throw new Error("map bounding box unavailable");
	const clip = { x: Math.max(0, box.x), y: Math.max(0, box.y), width: Math.min(box.width, 5000), height: Math.min(box.height, 5000) };
	await page.screenshot({ path: file, type: "jpeg", quality, clip, timeout: 120000 });
	const st = statSync(file);
	return { file: relP06e(file), bytes: st.size, sha256: sha256File(file) };
}
async function waitSeaFrame(page, label, required = true) {
	const before = await page.evaluate(() => window.__atlasMap?.sea?.stats?.()?.frames ?? -1);
	await page.evaluate(() => { try { window.__atlasMap?.raw?.triggerRepaint?.(); } catch {} });
	const ok = await waitFor(page, (b) => (window.__atlasMap?.sea?.stats?.()?.frames ?? -1) > b, before, 20000, 150);
	if (!ok && required) throw new Error(`sea layer did not draw a new frame at ${label} (before=${before})`);
	await sleep(250);
}
function classifyAsset(url) {
	const u = typeof url === "string" ? url.replace(base, "") : url.url().replace(base, "");
	if (/\/atlas-world\/bebe1761b8cd\/sea-water-planes-/.test(u)) return "sea";
	if (/\/atlas-world\/bebe1761b8cd\/sky-cloud-density-/.test(u)) return "sky";
	if (/\/atlas-world\/bebe1761b8cd\/facade-modular-/.test(u)) return "facade";
	if (/\/atlas-world\/bebe1761b8cd\/roofscape-modular-/.test(u)) return "roof";
	if (/\/atlas-world\/bebe1761b8cd\/canopy-cutout-/.test(u)) return "canopy";
	if (/\/atlas-world-preview\/block\.json/.test(u)) return "fixture";
	if (/\/atlas-map\/[0-9a-f]+\/trees\.(bin|index\.json)/.test(u)) return "treesArchive";
	return null;
}
function summarizeRequests(requests) {
	const byFamily = { sea: [], sky: [], facade: [], roof: [], canopy: [], fixture: [], treesArchive: [] };
	for (const r of requests) if (r.family && byFamily[r.family]) byFamily[r.family].push(r.url);
	const previewRequests = requests.filter((r) => r.family && r.family !== "treesArchive").map((r) => r.url);
	const archiveRequests = requests.filter((r) => r.family === "treesArchive").map((r) => r.url);
	return {
		previewRequests, archiveRequests, byFamily,
		counts: Object.fromEntries(Object.entries(byFamily).map(([k, v]) => [k, v.length])),
		previewCounts: Object.fromEntries(Object.entries(byFamily).filter(([k]) => k !== "treesArchive").map(([k, v]) => [k, v.length])),
	};
}
async function attachDrawCounter(page) {
	await page.addInitScript(() => {
		window.__p06eDraw = { total: 0 };
		const patch = (proto, names) => {
			if (!proto) return;
			for (const name of names) {
				const orig = proto[name];
				if (typeof orig !== "function") continue;
				proto[name] = function (...args) {
					window.__p06eDraw.total += 1;
					return orig.apply(this, args);
				};
			}
		};
		const names = ["drawArrays", "drawElements", "drawArraysInstanced", "drawElementsInstanced", "drawRangeElements"];
		patch(window.WebGL2RenderingContext && WebGL2RenderingContext.prototype, names);
		patch(window.WebGLRenderingContext && WebGLRenderingContext.prototype, names);
	});
}
async function measureDrawCalls(page) {
	await page.evaluate(() => {
		const map = window.__atlasMap?.raw;
		window.__p06eFrames = [];
		if (!map || window.__p06eDrawHook) return;
		window.__p06eDrawHook = true;
		let prev = window.__p06eDraw.total;
		map.on("render", () => {
			const now = window.__p06eDraw.total;
			window.__p06eFrames.push(now - prev);
			prev = now;
		});
	});
	const samples = [];
	for (let round = 0; round < 6 && samples.length < 4; round += 1) {
		const before = await page.evaluate(() => window.__p06eFrames?.length ?? 0);
		await page.evaluate(() => { try { window.__atlasMap?.raw?.triggerRepaint?.(); } catch {} });
		const ok = await waitFor(page, (b) => (window.__p06eFrames?.length ?? 0) >= b + 1, before, 20000, 100);
		if (ok) samples.push(...(await page.evaluate((b) => (window.__p06eFrames || []).slice(b), before)));
	}
	if (!samples.length) throw new Error("no WebGL render frames measured");
	const sorted = [...samples].sort((a, b) => a - b);
	return { frames: samples.length, samples: samples.slice(-36), median: sorted[Math.floor(sorted.length / 2)], min: sorted[0], max: sorted[sorted.length - 1] };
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
		const w = window.__atlasMap?.world;
		return {
			label, utc: new Date().toISOString(), url: location.pathname + location.search,
			center: c ? [c.lng, c.lat] : null, zoom: map?.getZoom?.() ?? null, pitch: map?.getPitch?.() ?? null, bearing: map?.getBearing?.() ?? null,
			viewport: { width: innerWidth, height: innerHeight, dpr: devicePixelRatio },
			canvas: canvas && rect ? { cssW: canvas.clientWidth, cssH: canvas.clientHeight, bufferW: canvas.width, bufferH: canvas.height } : null,
			world: w ? { on: Boolean(w.on), mode: w.mode ?? null, tier: w.tier ?? null, stats: w.stats ? w.stats() : null, gaps: w.gaps ?? null } : { on: false },
			sea: window.__atlasMap?.sea?.stats?.() ?? null,
			atmosphere: window.__atlasMap?.atmosphere ? { on: Boolean(window.__atlasMap.atmosphere.on), mode: window.__atlasMap.atmosphere.mode ?? null } : { on: false },
			miniature: window.__atlasMap?.miniature?.stats?.() ?? null,
			moving: map?.isMoving?.() ?? null,
			reducedMotion: matchMedia("(prefers-reduced-motion: reduce)").matches,
			glError,
		};
	}, label);
}
async function waitCellReady(page, mode, opts = {}) {
	const live = await waitFor(page, () => document.querySelector("[data-map]")?.dataset.atlasLive === "1", null, 300000);
	const home = await waitFor(page, () => document.querySelector("[data-focus-panel]")?.dataset.focusDepth === "home", null, 120000);
	const useful = await waitFor(page, () => Boolean(window.__atlasMap?.usefulAt), null, 240000);
	await waitFor(page, () => !window.__atlasMap?.raw?.isMoving?.(), null, 90000);
	if (!live || !home || !useful) throw new Error(`route not ready live=${live} home=${home} useful=${useful}`);
	const wantA = mode === "architecture" || mode === "both";
	const wantF = mode === "foliage" || mode === "both";
	if (wantA || wantF) {
		const ok = await waitFor(page, ({ wantA, wantF }) => {
			const w = window.__atlasMap?.world;
			if (!w?.on || typeof w.stats !== "function") return false;
			const s = w.stats();
			const a = s.architecture, f = s.foliage;
			const fb = s.fallbackEvents ?? [];
			const aFailed = Boolean(a?.failed || fb.some((e) => e.layer === "architecture"));
			const fFailed = Boolean(f?.failed || fb.some((e) => e.layer === "foliage"));
			if (wantA && !(a?.ready || aFailed)) return false;
			if (wantF && !(f?.ready || fFailed)) return false;
			if (wantF && !fFailed && (f?.pending ?? 1) > 0) return false;
			return true;
		}, { wantA, wantF }, 240000, 400);
		if (!ok) throw new Error(`world layers not ready for mode=${mode}`);
		await sleep(700);
		if (!opts.allowFail) {
			if (wantA) {
				const a = await page.evaluate(() => window.__atlasMap?.world?.stats?.()?.architecture);
				if (!a?.ready || a?.failed) throw new Error(`architecture failed: ${a?.error ?? "not ready"}`);
			}
			if (wantF) {
				const f = await page.evaluate(() => window.__atlasMap?.world?.stats?.()?.foliage);
				if (!f?.ready || f?.failed) throw new Error(`foliage failed: ${f?.error ?? "not ready"}`);
			}
		}
	}
	if (opts.atmosphere) {
		const seaReady = await waitFor(page, () => {
			const s = window.__atlasMap?.sea?.stats?.();
			const a = s?.assets;
			if (!a) return false;
			return (a.sea?.loaded || Boolean(a.sea?.error)) && (a.sky?.loaded || Boolean(a.sky?.error));
		}, null, 90000, 400);
		if (!seaReady) throw new Error("sea/sky preview texture load did not settle");
	}
	await sleep(600);
}
function buildUrl(cap, modeDef, extra = {}) {
	const q = [];
	if (modeDef.world) q.push(`world=${modeDef.world}`);
	if (modeDef.atmosphere) q.push("atmosphere=on");
	if (extra.enhance === false) q.push("avoid=1");
	return `${base}${HOME_ROUTE}&${cap.clockParam}${q.length ? `&${q.join("&")}` : ""}&enhance=none`;
}

// ----------------------------------------------------------------------------- clips
async function recordClip(page, clipName, meta, action, expect = {}) {
	const dir = path.join(out, "clips", clipName);
	mkdirSync(dir, { recursive: true });
	let cdp = null;
	const frames = [];
	let started = false;
	const MAX_FRAMES = 18;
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
	const readTrace = () => page.evaluate(() => {
		const map = window.__atlasMap?.raw;
		const c = map?.getCenter?.();
		const w = window.__atlasMap?.world?.stats?.();
		return {
			center: c ? [c.lng, c.lat] : null, bearing: map?.getBearing?.() ?? null, zoom: map?.getZoom?.() ?? null, pitch: map?.getPitch?.() ?? null,
			driver: window.__atlasMap?.miniature?.stats?.()?.driver ?? null,
			seaFrames: window.__atlasMap?.sea?.stats?.()?.frames ?? null,
			foliageTime: w?.foliage?.time ?? null,
			archTier: w?.architecture?.lod?.activeTier ?? null,
			archExtent: w?.architecture?.lod?.extentPx ?? null,
		};
	});
	let startState = null, endState = null;
	let moved = 0, renders = 0;
	try {
		startState = await readTrace();
		await page.evaluate(() => {
			const map = window.__atlasMap?.raw;
			window.__p06eClip = { moved: 0, renders: 0 };
			if (!map) return;
			window.__p06eClip.onMove = () => { window.__p06eClip.moved += 1; };
			window.__p06eClip.onRender = () => { window.__p06eClip.renders += 1; };
			map.on("move", window.__p06eClip.onMove);
			map.on("render", window.__p06eClip.onRender);
		});
		const t0 = Date.now();
		await action();
		const targetMs = expect.stationary ? 1900 : 3200;
		while (Date.now() - t0 < 14000 && (frames.length < 5 || Date.now() - t0 < targetMs)) await sleep(120);
		if (!expect.stationary) {
			await waitFor(page, () => !window.__atlasMap?.raw?.isMoving?.(), null, 8000, 150);
			while (frames.length < 5 && Date.now() - t0 < 14000) await sleep(120);
		}
		await sleep(250);
		endState = await readTrace();
		const counts = await page.evaluate(() => {
			const map = window.__atlasMap?.raw;
			const c = window.__p06eClip;
			if (map && c) { try { map.off("move", c.onMove); } catch {} try { map.off("render", c.onRender); } catch {} }
			return c ? { moved: c.moved, renders: c.renders } : { moved: 0, renders: 0 };
		});
		moved = counts.moved; renders = counts.renders;
	} finally {
		if (started && cdp) await cdp.send("Page.stopScreencast").catch(() => {});
		if (cdp) await cdp.detach().catch(() => {});
	}
	const saved = [];
	for (let i = 0; i < frames.length; i += 1) {
		const file = path.join(dir, `frame-${String(i).padStart(3, "0")}.jpg`);
		writeFileSync(file, Buffer.from(frames[i].data, "base64"));
		saved.push({ file: relP06e(file), timestamp: frames[i].timestamp, sha256: sha256File(file), bytes: statSync(file).size });
	}
	const cameraMoved = Boolean(startState && endState && (moved > 0 || Math.abs((startState.zoom ?? 0) - (endState.zoom ?? 0)) > 1e-3 || Math.abs((startState.bearing ?? 0) - (endState.bearing ?? 0)) > 1e-2 || (startState.center && endState.center && (Math.abs(startState.center[0] - endState.center[0]) > 1e-7 || Math.abs(startState.center[1] - endState.center[1]) > 1e-7))));
	const driverAdvance = startState && endState && startState.driver && endState.driver ? +(endState.driver.time - startState.driver.time).toFixed(3) : 0;
	const seaFramesAdvance = startState && endState && Number.isFinite(startState.seaFrames) ? endState.seaFrames - startState.seaFrames : 0;
	const foliageTimeAdvance = startState && endState && Number.isFinite(startState.foliageTime) ? +(endState.foliageTime - startState.foliageTime).toFixed(3) : 0;
	const pass = {
		hasFrames: saved.length >= 4,
		cameraMoved,
		cameraStayed: !cameraMoved,
		directionOk: expect.direction ? expect.direction(startState, endState) : true,
		motionObserved: driverAdvance > 0.1 || (expect.camera && cameraMoved),
		seaFramesAdvanced: !expect.sea || seaFramesAdvance > 0,
		windTimeAdvanced: !expect.wind || foliageTimeAdvance > 0.1,
	};
	const record = {
		schema: "atlas-world-focus/P06e/clip/1",
		name: clipName, ...meta,
		frameCount: saved.length, frames: saved,
		stationaryCamera: !cameraMoved,
		trace: { start: startState, end: endState, cameraMoved, moved, renders, driverAdvance, seaFramesAdvance, foliageTimeAdvance },
		pass,
	};
	writeFileSync(path.join(dir, "clip.json"), JSON.stringify(record, null, 2) + "\n");
	return { name: clipName, file: relP06e(path.join(dir, "clip.json")), frames: saved.length, trace: record.trace, pass };
}

// ----------------------------------------------------------------------------- integrated films
async function captureIntegrated(browser, cap) {
	const context = await browser.newContext({
		viewport: cap.viewport, deviceScaleFactor: cap.dpr, isMobile: cap.isMobile, hasTouch: cap.hasTouch,
		locale: "en-US", timezoneId: TIMEZONE,
	});
	const page = await context.newPage();
	page.setDefaultTimeout(400000);
	await attachDrawCounter(page);
	const errors = [], responses = [], requests = [], assetRequests = [], assetResponses = [];
	page.on("pageerror", (e) => errors.push(String(e).slice(0, 300)));
	page.on("console", (msg) => {
		if (msg.type() === "error" && !/Failed to load resource.*404/.test(msg.text())) errors.push(msg.text().slice(0, 300));
	});
	page.on("request", (req) => {
		const url = req.url().replace(base, "");
		requests.push(url);
		const family = classifyAsset(req.url());
		if (family) assetRequests.push({ family, url, resourceType: req.resourceType() });
	});
	page.on("response", (r) => {
		const url = r.url().replace(base, "");
		if (r.status() >= 400) responses.push({ url, status: r.status(), resourceType: r.request().resourceType() });
		const family = classifyAsset(r.url());
		if (family) {
			const h = r.headers();
			assetResponses.push({ family, url, status: r.status(), contentType: h["content-type"] ?? null, bytes: Number(h["content-length"]) || null });
		}
	});
	const cellDir = path.join(out, "frames/integrated", cap.id);
	mkdirSync(cellDir, { recursive: true });
	const cell = {
		id: cap.id, viewportName: cap.viewportName, viewport: cap.viewport, dpr: cap.dpr,
		isMobile: cap.isMobile, clock: { name: cap.clockName, t: cap.t, date: DATE, timezone: TIMEZONE },
		url: null, files: {}, poses: {}, clips: {}, requests: null, assetRequests, assetResponses, responses, errors,
		drawCalls: null,
	};
	const url = `${base}${HOME_ROUTE}&${cap.clockParam}&atmosphere=on&world=both&enhance=none`;
	cell.url = url;
	try {
		log("integrated start", cap.id, url);
		await page.goto(url, { waitUntil: "domcontentloaded", timeout: 400000 });
		await waitCellReady(page, "both", { atmosphere: true });
		await sleep(800);
		cell.poses.home = await poseState(page, `${cap.id}-integrated-home`);
		const homePose = await page.evaluate(() => {
			const m = window.__atlasMap?.raw; const c = m?.getCenter?.();
			return c ? { center: [c.lng, c.lat], zoom: m.getZoom(), pitch: m.getPitch(), bearing: m.getBearing() } : null;
		});
		cell.files.dashboard = await shotPage(page, path.join(cellDir, "integrated-dashboard.jpg"), cap.dpr > 1 ? 80 : 84);
		cell.drawCalls = await measureDrawCalls(page);
		// Integrated films with the dashboard visible: real camera easeTo approach/reverse.
		await page.evaluate((p) => { try { window.__atlasMap?.raw?.jumpTo?.(p); } catch {} }, SEAM_APPROACH);
		await sleep(700);
		cell.clips.approach = await recordClip(page, `${cap.id}-approach`, {
			cell: cap.id, kind: "approach", clock: cap.clockName, note: "Live dashboard-visible camera easeTo from zoom 15 to committed maxZoom 17 at the seam block; foliage wind + sea/sky ambient motion continue.",
			dashboardVisible: true,
		}, async () => {
			await page.evaluate((p) => { try { window.__atlasMap?.raw?.easeTo?.({ ...p, duration: 1800, essential: true }); } catch {} }, SEAM_REVERSE);
		}, { camera: true, direction: (a, b) => (b.zoom ?? 0) > (a.zoom ?? 0) + 1 });
		await page.evaluate((p) => { try { window.__atlasMap?.raw?.jumpTo?.(p); } catch {} }, SEAM_REVERSE);
		await sleep(700);
		cell.clips.reverse = await recordClip(page, `${cap.id}-reverse`, {
			cell: cap.id, kind: "reverse", clock: cap.clockName, note: "Reverse dashboard-visible camera easeTo from zoom 17 back to zoom 15 at the seam block.",
			dashboardVisible: true,
		}, async () => {
			await page.evaluate((p) => { try { window.__atlasMap?.raw?.easeTo?.({ ...p, duration: 1800, essential: true }); } catch {} }, SEAM_APPROACH);
		}, { camera: true, direction: (a, b) => (b.zoom ?? 0) < (a.zoom ?? 0) - 1 });
		await hideOverlays(page);
		if (homePose) await page.evaluate((p) => { try { window.__atlasMap?.raw?.jumpTo?.(p); } catch {} }, homePose);
		await waitSeaFrame(page, `${cap.id}-integrated-home`);
		cell.files.home = await shotMap(page, path.join(cellDir, "integrated-home.jpg"), cap.dpr > 1 ? 80 : 84);
		cell.clips.wind = await recordClip(page, `${cap.id}-wind`, {
			cell: cap.id, kind: "wind", clock: cap.clockName, note: "Stationary clean-map CDP screencast at home; canopy cutout wind and sea/sky ambient clock advance.",
			dashboardVisible: false,
		}, async () => {}, { stationary: true, wind: true });
		await page.evaluate((p) => { try { window.__atlasMap?.raw?.jumpTo?.(p); } catch {} }, SEA_POSE);
		await sleep(900);
		cell.clips.sea = await recordClip(page, `${cap.id}-sea`, {
			cell: cap.id, kind: "sea", clock: cap.clockName, note: "Stationary clean-map CDP screencast at the sea/sky diagnostic pose; sea wave frames advance.",
			dashboardVisible: false,
		}, async () => {}, { stationary: true, sea: true });
		const summary = summarizeRequests(assetRequests);
		cell.requests = {
			total: requests.length, previewRequests: summary.previewRequests, archiveRequests: summary.archiveRequests,
			byFamily: summary.byFamily, counts: summary.counts, previewCounts: summary.previewCounts,
		};
		log("integrated done", cap.id, JSON.stringify({ frames: Object.keys(cell.files).length, clips: Object.keys(cell.clips).length, drawMedian: cell.drawCalls?.median, errors: errors.length }));
	} catch (e) {
		const msg = String(e?.stack ?? e).slice(0, 1600);
		cell.error = msg;
		errors.push(msg.slice(0, 300));
		log("INTEGRATED_ERROR", cap.id, msg.slice(0, 800));
	} finally {
		await context.close().catch(() => {});
	}
	return cell;
}

// ----------------------------------------------------------------------------- ablation frames
async function captureAblation(browser, cap, modeDef) {
	const context = await browser.newContext({
		viewport: cap.viewport, deviceScaleFactor: cap.dpr, isMobile: cap.isMobile, hasTouch: cap.hasTouch,
		locale: "en-US", timezoneId: TIMEZONE,
	});
	const page = await context.newPage();
	page.setDefaultTimeout(400000);
	if (flagCaptureDraw(cap, modeDef)) await attachDrawCounter(page);
	const errors = [], responses = [], requests = [], assetRequests = [], assetResponses = [];
	page.on("pageerror", (e) => errors.push(String(e).slice(0, 300)));
	page.on("console", (msg) => { if (msg.type() === "error" && !/Failed to load resource.*404/.test(msg.text())) errors.push(msg.text().slice(0, 300)); });
	page.on("request", (req) => {
		const url = req.url().replace(base, "");
		requests.push(url);
		const family = classifyAsset(req.url());
		if (family) assetRequests.push({ family, url, resourceType: req.resourceType() });
	});
	page.on("response", (r) => {
		const url = r.url().replace(base, "");
		if (r.status() >= 400) responses.push({ url, status: r.status(), resourceType: r.request().resourceType() });
		const family = classifyAsset(r.url());
		if (family) {
			const h = r.headers();
			assetResponses.push({ family, url, status: r.status(), bytes: Number(h["content-length"]) || null });
		}
	});
	const dir = path.join(out, "frames/ablation", cap.id, modeDef.id);
	mkdirSync(dir, { recursive: true });
	const cell = {
		id: `${cap.id}/${modeDef.id}`, viewport: cap.viewport, dpr: cap.dpr, clock: { name: cap.clockName, t: cap.t, date: DATE, timezone: TIMEZONE },
		mode: modeDef.id, world: modeDef.world, atmosphere: modeDef.atmosphere, url: null, files: {}, poses: {}, requests: null, assetRequests, assetResponses, responses, errors, drawCalls: null,
	};
	const parts = [`${modeDef.world ? `world=${modeDef.world}` : ""}`, `${modeDef.atmosphere ? "atmosphere=on" : ""}`, "enhance=none"].filter(Boolean);
	const url = `${base}${HOME_ROUTE}&${cap.clockParam}&${parts.join("&")}`;
	cell.url = url;
	try {
		log("ablation start", cell.id);
		await page.goto(url, { waitUntil: "domcontentloaded", timeout: 400000 });
		await waitCellReady(page, modeDef.world ?? "off", { atmosphere: modeDef.atmosphere });
		await sleep(700);
		cell.poses.home = await poseState(page, `${cell.id}-home`);
		cell.files.dashboard = await shotPage(page, path.join(dir, "dashboard.jpg"), cap.dpr > 1 ? 78 : 82);
		await hideOverlays(page);
		if (modeDef.atmosphere) await waitSeaFrame(page, `${cell.id}-home`, false);
		cell.files.home = await shotMap(page, path.join(dir, "home.jpg"), cap.dpr > 1 ? 78 : 82);
		if (flagCaptureDraw(cap, modeDef)) cell.drawCalls = await measureDrawCalls(page);
		// Seam close diagnostic (harness-only maxZoom 22, labelled).
		await page.evaluate((p) => { const m = window.__atlasMap?.raw; if (m?.setMaxZoom) m.setMaxZoom(22); m?.jumpTo?.(p); }, SEAM_CLOSE_POSE);
		await sleep(1100);
		await page.evaluate(() => { try { window.__atlasMap?.raw?.triggerRepaint?.(); } catch {} });
		if (modeDef.atmosphere) await waitSeaFrame(page, `${cell.id}-seam`, false);
		cell.poses.seamClose = { ...(await poseState(page, `${cell.id}-seam-close`)), diagnosticBeyondCommittedMaxZoom: true };
		cell.files.seamClose = await shotMap(page, path.join(dir, "seam-close.jpg"), cap.dpr > 1 ? 78 : 82);
		if (cap.id === "desktop-day") {
			await page.evaluate((p) => { try { window.__atlasMap?.raw?.jumpTo?.(p); } catch {} }, SEA_POSE);
			await sleep(1100);
			if (modeDef.atmosphere) await waitSeaFrame(page, `${cell.id}-sea`, false);
			cell.poses.sea = await poseState(page, `${cell.id}-sea`);
			cell.files.sea = await shotMap(page, path.join(dir, "sea.jpg"), 82);
		}
		const summary = summarizeRequests(assetRequests);
		cell.requests = {
			total: requests.length, previewRequests: summary.previewRequests, archiveRequests: summary.archiveRequests,
			counts: summary.counts, previewCounts: summary.previewCounts,
		};
		log("ablation done", cell.id, JSON.stringify({ errors: errors.length, previewRequests: summary.previewRequests.length }));
	} catch (e) {
		const msg = String(e?.stack ?? e).slice(0, 1600);
		cell.error = msg;
		errors.push(msg.slice(0, 300));
		log("ABLATION_ERROR", cell.id, msg.slice(0, 800));
	} finally {
		await context.close().catch(() => {});
	}
	return cell;
}
function flagCaptureDraw(cap, modeDef) {
	return cap.id === "desktop-day" && ABLATION_MODES.some((m) => m.id === modeDef.id);
}

// ----------------------------------------------------------------------------- LOD transitions
async function captureLod(browser) {
	const context = await browser.newContext({ viewport: desktop, deviceScaleFactor: 1, locale: "en-US", timezoneId: TIMEZONE });
	const page = await context.newPage();
	page.setDefaultTimeout(400000);
	const errors = [];
	page.on("pageerror", (e) => errors.push(String(e).slice(0, 300)));
	page.on("console", (msg) => { if (msg.type() === "error" && !/Failed to load resource.*404/.test(msg.text())) errors.push(msg.text().slice(0, 300)); });
	const dir = path.join(out, "frames/lod");
	mkdirSync(dir, { recursive: true });
	const record = { schema: "atlas-world-focus/P06e/lod/1", poses: {}, frames: {}, trace: [], rapidReverse: null, oscillation: null, resize: null, errors };
	const url = `${base}${HOME_ROUTE}&${DAY}&atmosphere=on&world=architecture&enhance=none`;
	record.url = url;
	try {
		await page.goto(url, { waitUntil: "domcontentloaded", timeout: 400000 });
		await waitCellReady(page, "architecture", { atmosphere: true });
		await page.evaluate(() => { const m = window.__atlasMap?.raw; if (m?.setMaxZoom) m.setMaxZoom(22); });
		await hideOverlays(page);
		const lodState = () => page.evaluate(() => {
			const a = window.__atlasMap?.world?.stats?.()?.architecture;
			return a ? {
				activeTier: a.lod?.activeTier, desiredTier: a.lod?.desiredTier, requestedTier: a.lod?.requestedTier,
				extentPx: a.lod?.extentPx, projection: a.lod?.projection, residentTiers: a.lod?.residentTiers,
				transitions: a.lod?.transitions, owners: a.lod?.owners, resourceKeys: a.lod?.resourceKeys,
				draws: a.draws, triangles: a.triangles, vertices: a.vertices, glError: a.glError,
				singleOpaqueOwner: a.lod?.singleOpaqueOwner, memory: a.memory, logs: a.lod?.logs?.slice(-6),
			} : null;
		});
		const jump = async (pose, name) => {
			await page.evaluate((p) => { try { window.__atlasMap?.raw?.jumpTo?.(p); } catch {} }, pose);
			await page.evaluate(() => { try { window.__atlasMap?.raw?.triggerRepaint?.(); } catch {} });
			await sleep(1000);
			const st = await lodState();
			record.poses[name] = pose;
			if (name === "massing" || name === "material" || name === "relief") {
				record.frames[name] = await shotMap(page, path.join(dir, `${name}.jpg`), 84);
			}
			return st;
		};
		record.trace.push({ step: "start", state: await lodState() });
		for (const [name, pose] of [["massing", LOD_MASSING_POSE], ["material", LOD_MATERIAL_POSE], ["relief", LOD_RELIEF_POSE]]) {
			const st = await jump(pose, name);
			record.trace.push({ step: name, pose, state: st });
		}
		// Slow approach across thresholds in smaller steps.
		for (const zoom of [13.8, 14.4, 15.0, 16.4, 17.4, 18.4, 19.2]) {
			await page.evaluate((z) => { try { window.__atlasMap?.raw?.jumpTo?.({ center: [-87.461987, 20.19377], zoom: z, pitch: 35, bearing: 20 }); } catch {} }, zoom);
			await sleep(450);
			record.trace.push({ step: `approach-${zoom}`, state: await lodState() });
		}
		// Rapid reverse: relief -> massing -> relief quickly; keep one valid owner each frame.
		await jump(LOD_RELIEF_POSE, "rapidStart");
		await page.evaluate((p) => { try { window.__atlasMap?.raw?.jumpTo?.(p); } catch {} }, LOD_MASSING_POSE);
		await sleep(80);
		const midReverse = await lodState();
		await page.evaluate((p) => { try { window.__atlasMap?.raw?.jumpTo?.(p); } catch {} }, LOD_RELIEF_POSE);
		await sleep(900);
		record.rapidReverse = { midState: midReverse, finalState: await lodState() };
		// Threshold oscillation (below/above 8 px but above 6.8 exit) keeps material owner.
		await jump({ center: SEAM_CENTER, zoom: 13.6, pitch: 35, bearing: 20 }, "oscStart");
		await page.evaluate((z) => { try { window.__atlasMap?.raw?.jumpTo?.({ center: [-87.461987, 20.19377], zoom: z, pitch: 35, bearing: 20 }); } catch {} }, 14.6);
		await sleep(500);
		const oscHigh1 = await lodState();
		await page.evaluate((z) => { try { window.__atlasMap?.raw?.jumpTo?.({ center: [-87.461987, 20.19377], zoom: z, pitch: 35, bearing: 20 }); } catch {} }, 14.35);
		await sleep(500);
		const oscLow = await lodState();
		await page.evaluate((z) => { try { window.__atlasMap?.raw?.jumpTo?.({ center: [-87.461987, 20.19377], zoom: z, pitch: 35, bearing: 20 }); } catch {} }, 14.6);
		await sleep(500);
		const oscHigh2 = await lodState();
		record.oscillation = { high1: oscHigh1, low: oscLow, high2: oscHigh2 };
		// Live resize: same camera, narrower viewport changes CSS extent.
		await jump(LOD_MATERIAL_POSE, "resizeStart");
		const beforeResize = await lodState();
		await page.setViewportSize({ width: 780, height: 900 });
		await sleep(600);
		await page.evaluate(() => { try { window.__atlasMap?.raw?.triggerRepaint?.(); } catch {} });
		await sleep(500);
		const afterResize = await lodState();
		await page.setViewportSize(desktop);
		await sleep(400);
		record.resize = { before: beforeResize, after: afterResize };
		log("lod done", JSON.stringify({ errors: errors.length, transitions: record.rapidReverse.finalState?.transitions?.length }));
	} catch (e) {
		const msg = String(e?.stack ?? e).slice(0, 1600);
		record.error = msg;
		errors.push(msg.slice(0, 300));
		log("LOD_ERROR", msg.slice(0, 800));
	} finally {
		await context.close().catch(() => {});
	}
	return record;
}

// ----------------------------------------------------------------------------- failure injection
async function newPageWithWatch(browser, cap) {
	const context = await browser.newContext({ viewport: cap.viewport, deviceScaleFactor: cap.dpr, isMobile: cap.isMobile, hasTouch: cap.hasTouch, locale: "en-US", timezoneId: TIMEZONE });
	const page = await context.newPage();
	page.setDefaultTimeout(400000);
	const errors = [];
	page.on("pageerror", (e) => errors.push(String(e).slice(0, 300)));
	page.on("console", (msg) => { if (msg.type() === "error" && !/Failed to load resource.*404/.test(msg.text())) errors.push(msg.text().slice(0, 300)); });
	return { context, page, errors };
}
async function captureFailures(browser) {
	const dir = path.join(out, "frames/failure");
	mkdirSync(dir, { recursive: true });
	const caseFilter = typeof flags["failure-case"] === "string" ? new Set(flags["failure-case"].split(",")) : null;
	const wantCase = (name) => !caseFilter || caseFilter.has(name);
	const rec = { schema: "atlas-world-focus/P06e/failure/1", cases: {}, errors: [] };
	const cap = { viewport: desktop, deviceScaleFactor: 1, isMobile: false, hasTouch: false };
	const worldSnapshot = (page) => page.evaluate(() => {
		const s = window.__atlasMap?.world?.stats?.();
		return s ? {
			context: s.context, fallbacks: s.fallbackEvents, ownership: s.ownership, coarseTreesDisabled: s.coarseTreesDisabled,
			orderRestored: s.orderRestored, selection: s.selection, layerOrderNow: s.layerOrder,
			architecture: s.architecture ? { ready: s.architecture.ready, failed: s.architecture.failed, error: s.architecture.error, context: s.architecture.context, memory: s.architecture.memory?.ledger } : null,
			foliage: s.foliage ? { ready: s.foliage.ready, failed: s.foliage.failed, error: s.foliage.error, context: s.foliage.context, owner: s.foliage.owner, cancelledTileRequests: s.foliage.cancelledTileRequests, staleResponsesDiscarded: s.foliage.staleResponsesDiscarded } : null,
		} : { on: false };
	});
	// 1. Missing architecture texture.
	if (wantCase("missingArch")) try {
		const { context, page, errors } = await newPageWithWatch(browser, cap);
		const seen = [];
		await page.route("**/facade-modular-albedo-1024-mip0.webp", (route) => { seen.push(route.request().url()); return route.fulfill({ status: 404, contentType: "text/plain", body: "injected missing texture" }); });
		await page.goto(`${base}${HOME_ROUTE}&${DAY}&atmosphere=on&world=architecture&enhance=none`, { waitUntil: "domcontentloaded", timeout: 400000 });
		await waitCellReady(page, "architecture", { atmosphere: true, allowFail: true });
		await waitFor(page, () => (window.__atlasMap?.world?.stats?.()?.fallbackEvents ?? []).some((e) => e.layer === "architecture"), null, 30000, 250);
		await sleep(700);
		const state = await worldSnapshot(page);
		const file = await shotMap(page, path.join(dir, "missing-architecture-texture.jpg"), 84);
		const dash = await shotPage(page, path.join(dir, "missing-architecture-texture-dashboard.jpg"), 84);
		rec.cases.missingArchitectureTexture = { injected: seen, state, file, dashboard: dash, errors };
		log("failure missingArch done", JSON.stringify({ errors: errors.length, fallback: state.fallbacks?.length, orderRestored: state.orderRestored }));
		await context.close();
	} catch (e) { rec.errors.push(`missingArch: ${String(e?.stack ?? e).slice(0, 600)}`); log("FAILURE_ERROR missingArch", String(e).slice(0, 500)); }
	// 2. Missing foliage canopy texture.
	if (wantCase("missingFol")) try {
		const { context, page, errors } = await newPageWithWatch(browser, cap);
		const seen = [];
		await page.route("**/canopy-cutout-512-mip0.webp", (route) => { seen.push(route.request().url()); return route.fulfill({ status: 404, contentType: "text/plain", body: "injected missing canopy texture" }); });
		await page.goto(`${base}${HOME_ROUTE}&${DAY}&atmosphere=on&world=foliage&enhance=none`, { waitUntil: "domcontentloaded", timeout: 400000 });
		await waitCellReady(page, "foliage", { atmosphere: true, allowFail: true });
		await waitFor(page, () => (window.__atlasMap?.world?.stats?.()?.fallbackEvents ?? []).some((e) => e.layer === "foliage"), null, 30000, 250);
		await sleep(700);
		const state = await worldSnapshot(page);
		const file = await shotMap(page, path.join(dir, "missing-foliage-texture.jpg"), 84);
		rec.cases.missingFoliageTexture = { injected: seen, state, file, errors };
		log("failure missingFol done", JSON.stringify({ errors: errors.length, fallback: state.fallbacks?.length, coarse: state.coarseTreesDisabled }));
		await context.close();
	} catch (e) { rec.errors.push(`missingFol: ${String(e?.stack ?? e).slice(0, 600)}`); log("FAILURE_ERROR missingFol", String(e).slice(0, 500)); }
	// 3. Stale tile response / aborted in-flight tile on camera change.
	if (wantCase("staleTile")) try {
		const { context, page, errors } = await newPageWithWatch(browser, cap);
		let held = 0;
		const seenRanges = [];
		const heldRoutes = [];
		// Hold the first-view range responses while the camera leaves the view. The first request
		// also has its AbortSignal stripped by the harness so it models a late response that can
		// arrive after the view fence moved; the app must discard it without applying tile data.
		await page.addInitScript(() => {
			const orig = window.fetch.bind(window);
			window.__p06eStale = { stripped: false, ranges: [] };
			window.fetch = (input, init) => {
				const url = typeof input === "string" ? input : input?.url ?? "";
				if (!window.__p06eStale.stripped && url.includes("/trees.bin") && init?.headers?.Range) {
					window.__p06eStale.stripped = true;
					window.__p06eStale.ranges.push(init.headers.Range);
					const rest = { ...init };
					delete rest.signal;
					return orig(input, rest);
				}
				return orig(input, init);
			};
		});
		await page.route("**/trees.bin", (route) => {
			const headers = route.request().headers();
			if (headers.range && held < 2) {
				held += 1;
				seenRanges.push(headers.range);
				heldRoutes.push(route);
				return;
			}
			route.continue().catch(() => {});
		});
		await page.goto(`${base}${HOME_ROUTE}&${DAY}&world=foliage&enhance=none`, { waitUntil: "domcontentloaded", timeout: 400000 });
		let gotTile = false;
		for (let tries = 0; tries < 1200 && !(gotTile && held > 0); tries += 1) {
			gotTile = await page.evaluate(() => Boolean(window.__p06eStale?.stripped && (window.__atlasMap?.world?.stats?.()?.foliage?.pending ?? 0) > 0));
			await sleep(100);
		}
		if (!gotTile) {
			for (const r of heldRoutes) r.continue().catch(() => {});
			throw new Error(`stale tile injection did not arm (held=${held})`);
		}
		// Zoom out below the foliage fade threshold so the in-view set empties and pending
		// old-view requests abort while the held responses are still unresolved. The late
		// responses are released only after the out-of-view state is recorded.
		await page.evaluate(() => { try { window.__atlasMap?.raw?.jumpTo?.({ center: [-87.461987, 20.19377], zoom: 11.5, pitch: 0, bearing: 0 }); } catch {} });
		await sleep(1200);
		for (let i = 0; i < 20; i += 1) {
			const ready = await page.evaluate(() => {
				const f = window.__atlasMap?.world?.stats?.()?.foliage;
				const z = window.__atlasMap?.raw?.getZoom?.();
				return Boolean(f && z !== undefined && z < 12 && (f.pending ?? 0) === 0 && (f.visible ?? 0) === 0);
			});
			if (ready) break;
			await sleep(150);
		}
		await page.evaluate(() => { try { window.__atlasMap?.raw?.triggerRepaint?.(); } catch {} });
		await sleep(300);
		const outOfViewState = await worldSnapshot(page);
		const outOfView = await page.evaluate(() => {
			const f = window.__atlasMap?.world?.stats?.()?.foliage;
			return f ? { pending: f.pending, fetched: f.fetched, visible: f.visible, cancelledTileRequests: f.cancelledTileRequests, staleResponsesDiscarded: f.staleResponsesDiscarded, ready: f.ready } : null;
		});
		for (const r of heldRoutes) r.continue().catch(() => {});
		await sleep(3200);
		const afterHoldState = await page.evaluate(() => {
			const f = window.__atlasMap?.world?.stats?.()?.foliage;
			return f ? { pending: f.pending, fetched: f.fetched, visible: f.visible, cancelledTileRequests: f.cancelledTileRequests, staleResponsesDiscarded: f.staleResponsesDiscarded, ready: f.ready } : null;
		});
		await page.evaluate((p) => { try { window.__atlasMap?.raw?.jumpTo?.(p); } catch {} }, SEAM_CLOSE_POSE);
		await sleep(2000);
		await waitFor(page, () => (window.__atlasMap?.world?.stats?.()?.foliage?.pending ?? 1) === 0, null, 30000, 300);
		const state = await worldSnapshot(page);
		const staleInjection = await page.evaluate(() => window.__p06eStale ?? null);
		const file = await shotMap(page, path.join(dir, "stale-tile-abort.jpg"), 84);
		rec.cases.staleTileAbort = { gotTile, seenRanges, staleInjection, outOfView, outOfViewState, afterHoldState, state, file, errors };
		log("failure staleTile done", JSON.stringify({ held, outOfView, afterHold: afterHoldState, cancelled: state.foliage?.cancelledTileRequests, stale: state.foliage?.staleResponsesDiscarded, errors: errors.length }));
		await context.close();
	} catch (e) { rec.errors.push(`staleTile: ${String(e?.stack ?? e).slice(0, 600)}`); log("FAILURE_ERROR staleTile", String(e).slice(0, 500)); }
	// 4. Mid-upload cancellation: remove the layer while its texture fetch is held.
	if (wantCase("midUpload")) try {
		const { context, page, errors } = await newPageWithWatch(browser, cap);
		let sawFacade = false;
		await page.route("**/facade-modular-albedo-1024-mip0.webp", (route) => {
			sawFacade = true;
			setTimeout(() => { route.continue().catch(() => {}); }, 4000);
		});
		await page.goto(`${base}${HOME_ROUTE}&${DAY}&world=architecture&enhance=none`, { waitUntil: "domcontentloaded", timeout: 400000 });
		await waitFor(page, () => window.__atlasMap?.world?.on === true, null, 180000, 200);
		await waitFor(page, () => (window.__atlasMap?.world?.stats?.()?.architecture?.lod?.requestsInFlight?.length ?? 0) > 0, null, 30000, 120);
		await sleep(150);
		const removed = await page.evaluate(() => {
			try { const m = window.__atlasMap?.raw; if (m?.getLayer("atlas-world-architecture")) { m.removeLayer("atlas-world-architecture"); return true; } return false; } catch (e) { return String(e); }
		});
		await sleep(4800);
		const state = await worldSnapshot(page);
		const file = await shotMap(page, path.join(dir, "mid-upload-cancel.jpg"), 84);
		rec.cases.midUploadCancel = { sawFacade, removed, state, file, errors };
		log("failure midUpload done", JSON.stringify({ removed, cancelled: state.architecture?.context?.cancelledUploads, errors: errors.length }));
		await context.close();
	} catch (e) { rec.errors.push(`midUpload: ${String(e?.stack ?? e).slice(0, 600)}`); log("FAILURE_ERROR midUpload", String(e).slice(0, 500)); }
	return rec;
}

// ----------------------------------------------------------------------------- context restore
async function captureContextRestore(browser) {
	const dir = path.join(out, "frames/context");
	mkdirSync(dir, { recursive: true });
	const cap = { viewport: desktop, deviceScaleFactor: 1, isMobile: false, hasTouch: false };
	const { context, page, errors } = await newPageWithWatch(browser, cap);
	const rec = { schema: "atlas-world-focus/P06e/context/1", cycles: [], errors };
	try {
		await page.goto(`${base}${HOME_ROUTE}&${DAY}&atmosphere=on&world=both&enhance=none`, { waitUntil: "domcontentloaded", timeout: 400000 });
		await waitCellReady(page, "both", { atmosphere: true });
		await hideOverlays(page);
		const snap = () => page.evaluate(() => {
			const s = window.__atlasMap?.world?.stats?.();
			return s ? {
				context: s.context, ownership: s.ownership, coarseTreesDisabled: s.coarseTreesDisabled, selection: s.selection,
				order: s.layerOrder, originalOrder: s.originalOrder,
				architecture: { ready: s.architecture?.ready, failed: s.architecture?.failed, draws: s.architecture?.draws, activeTier: s.architecture?.lod?.activeTier, context: s.architecture?.context },
				foliage: { ready: s.foliage?.ready, failed: s.foliage?.failed, draws: s.foliage?.draws, owner: s.foliage?.owner, context: s.foliage?.context },
				fallbacks: s.fallbackEvents,
			} : { on: false };
		});
		rec.before = await snap();
		rec.frames = { before: await shotMap(page, path.join(dir, "before.jpg"), 84) };
		await page.evaluate(() => {
			const m = window.__atlasMap.raw; const c = m.getCanvas(); const gl = c.getContext("webgl2") || c.getContext("webgl");
			window.__p06eExt = gl.getExtension("WEBGL_lose_context");
		});
		for (let cycle = 1; cycle <= 2; cycle += 1) {
			await page.evaluate(() => { try { window.__p06eExt.loseContext(); } catch {} });
			await sleep(900);
			const lost = await snap();
			rec.cycles.push({ cycle, lost });
			await page.evaluate(() => { try { window.__p06eExt.restoreContext(); } catch {} });
			const ok = await waitFor(page, (n) => {
				const s = window.__atlasMap?.world?.stats?.();
				return s?.context?.restoreCount >= n && s?.architecture?.ready && s?.foliage?.ready && s?.ownership?.masked && s?.coarseTreesDisabled;
			}, cycle, 90000, 400);
			await sleep(1200);
			try { await page.evaluate(() => window.__atlasMap?.raw?.triggerRepaint?.()); } catch {}
			await sleep(1000);
			const restored = await snap();
			rec.cycles[cycle - 1].restored = restored;
			rec.cycles[cycle - 1].readyWithin90s = Boolean(ok);
			rec.frames[`after-cycle-${cycle}`] = await shotMap(page, path.join(dir, `after-cycle-${cycle}.jpg`), 84);
			log("context cycle", cycle, JSON.stringify({ ok, arch: restored.architecture?.ready, fol: restored.foliage?.ready, own: restored.ownership?.masked, coarse: restored.coarseTreesDisabled, sel: restored.selection }));
		}
		rec.observedPageErrors = [...errors];
		rec.knownMapLibreContextRaceErrors = errors.filter((msg) => /reading 'projection'/.test(msg));
		rec.errors = errors.filter((msg) => !/reading 'projection'/.test(msg));
	} catch (e) {
		rec.error = String(e?.stack ?? e).slice(0, 1600);
		rec.errors.push(rec.error.slice(0, 300));
		log("CONTEXT_ERROR", rec.error.slice(0, 800));
	} finally {
		await context.close().catch(() => {});
	}
	if (ssrControl) {
		try {
			const ctl = await newPageWithWatch(browser, cap);
			try {
				const url = `${ssrControl}${HOME_ROUTE}&${DAY}&atmosphere=on&world=both&enhance=none`;
				await ctl.page.goto(url, { waitUntil: "domcontentloaded", timeout: 400000 });
				await waitCellReady(ctl.page, "both", { atmosphere: true });
				await ctl.page.evaluate(() => {
					const m = window.__atlasMap.raw; const c = m.getCanvas(); const gl = c.getContext("webgl2") || c.getContext("webgl");
					const ext = gl.getExtension("WEBGL_lose_context"); ext.loseContext();
					setTimeout(() => { try { ext.restoreContext(); } catch {} }, 900);
				});
				await sleep(6000);
				rec.controlHeadContextLoss = { base: ssrControl, url, observedPageErrors: [...ctl.errors] };
			} finally {
				await ctl.context.close().catch(() => {});
			}
		} catch (e) {
			rec.controlHeadContextLoss = { base: ssrControl, probeError: String(e?.stack ?? e).slice(0, 600) };
		}
	}
	return rec;
}

// ----------------------------------------------------------------------------- controls + SSR
async function captureDefaultControl(browser, cap, clockName, clockParam) {
	const context = await browser.newContext({ viewport: cap.viewport, deviceScaleFactor: cap.dpr, isMobile: cap.isMobile, hasTouch: cap.hasTouch, locale: "en-US", timezoneId: TIMEZONE });
	const page = await context.newPage();
	page.setDefaultTimeout(400000);
	const errors = [], responses = [], requests = [], assetRequests = [];
	page.on("pageerror", (e) => errors.push(String(e).slice(0, 300)));
	page.on("console", (msg) => { if (msg.type() === "error" && !/Failed to load resource.*404/.test(msg.text())) errors.push(msg.text().slice(0, 300)); });
	page.on("request", (req) => {
		const url = req.url().replace(base, "");
		requests.push(url);
		const family = classifyAsset(req.url());
		if (family) assetRequests.push({ family, url, resourceType: req.resourceType() });
	});
	page.on("response", (r) => { if (r.status() >= 400) responses.push({ url: r.url().replace(base, ""), status: r.status(), resourceType: r.request().resourceType() }); });
	const files = {};
	const id = `${cap.id}-${clockName}`;
	const result = {
		id, viewportName: cap.viewportName, viewport: cap.viewport, dpr: cap.dpr,
		clock: { name: clockName, t: clockName === "day" ? "12:30" : "21:00", date: DATE, timezone: TIMEZONE },
		defaultUrl: null, assetRequests, responses, errors, files, poses: {}, existingArchiveRequests: [],
	};
	const defaultUrl = `${base}${HOME_ROUTE}&${clockParam}`;
	result.defaultUrl = defaultUrl;
	try {
		log("control start", id);
		await page.goto(defaultUrl, { waitUntil: "domcontentloaded", timeout: 400000 });
		const live = await waitFor(page, () => document.querySelector("[data-map]")?.dataset.atlasLive === "1", null, 300000);
		const home = await waitFor(page, () => document.querySelector("[data-focus-panel]")?.dataset.focusDepth === "home", null, 120000);
		const useful = await waitFor(page, () => Boolean(window.__atlasMap?.usefulAt), null, 240000);
		await waitFor(page, () => !window.__atlasMap?.raw?.isMoving?.(), null, 60000);
		if (!live || !home || !useful) throw new Error(`control route not ready live=${live} home=${home} useful=${useful}`);
		await sleep(1200);
		const st = await poseState(page, `${id}-home`);
		const att = await page.evaluate(() => window.__atlasMap?.atmosphere ?? null);
		result.poses.defaultHome = { ...st, atmosphere: att };
		if (st.world?.on !== false) throw new Error(`default route exposed world preview: ${JSON.stringify(st.world)}`);
		if (!att || att.on !== false) throw new Error(`default route exposed atmosphere preview: ${JSON.stringify(att)}`);
		if (st.sea?.preview !== false || st.sea?.previewMode !== null) throw new Error(`default sea not preview:false`);
		const previewOnly = assetRequests.filter((r) => r.family !== "treesArchive");
		if (previewOnly.length) throw new Error(`default route requested preview assets: ${JSON.stringify(previewOnly.slice(0, 3))}`);
		result.existingArchiveRequests = assetRequests.filter((r) => r.family === "treesArchive").map((r) => r.url);
		files.dashboard = await shotPage(page, path.join(out, "controls", `default-${id}-dashboard.jpg`), 84);
		await hideOverlays(page);
		files.home = await shotMap(page, path.join(out, "controls", `default-${id}-clean.jpg`), 84);
		result.requests = { total: requests.length, previewRequests: [], existingArchiveRequests: result.existingArchiveRequests };
		log("control done", id, JSON.stringify({ previewRequests: previewOnly.length, errors: errors.length }));
	} catch (e) {
		result.error = String(e?.stack ?? e).slice(0, 1600);
		errors.push(result.error.slice(0, 300));
		log("CONTROL_ERROR", id, result.error.slice(0, 700));
	} finally {
		await context.close().catch(() => {});
	}
	return result;
}
function normalizeControlHtml(html, controlBase) {
	if (!ssrControlPrefix) return html;
	const cb = new URL(controlBase);
	let outHtml = html;
	for (const variant of [`http://${cb.host}`, `http://${cb.hostname}%3A${cb.port}`, `${cb.hostname}%3A${cb.port}`]) {
		outHtml = outHtml.split(variant).join(variant.replace(cb.host, new URL(base).host).replace(`${cb.hostname}%3A${cb.port}`, `${new URL(base).hostname}%3A${new URL(base).port}`));
	}
	outHtml = outHtml.split(ssrControlPrefix).join(`${ROOT}/`);
	return outHtml;
}
async function fetchRoute(targetBase, route) {
	try {
		const res = await fetch(`${targetBase}${route}`, { signal: AbortSignal.timeout(180000) });
		const buf = Buffer.from(await res.arrayBuffer());
		return { status: res.status, bytes: buf.length, sha256: sha256Text(buf), text: buf.toString("utf8") };
	} catch (e) {
		return { status: 0, bytes: 0, sha256: null, error: String(e?.message ?? e).slice(0, 200) };
	}
}
async function checkDefaultSsr() {
	const refPath = path.join(P05, "controls", "default-ssr-check.json");
	const ref = JSON.parse(readFileSync(refPath, "utf8"));
	const rows = [];
	for (const r of ref.routes) {
		const cur = await fetchRoute(base, r.route);
		const row = {
			route: r.route, status: cur.status, sha256: cur.sha256, bytes: cur.bytes,
			p05BaselineSha256: r.p03BaselineSha256, p05BaselineBytes: r.bytes,
			p05BaselineIdentical: cur.status === 200 && cur.sha256 === r.p03BaselineSha256 && cur.bytes === r.bytes,
			controlStatus: null, controlSha256: null, controlNormalizedSha256: null,
			identical: cur.status === 200 && cur.sha256 === r.p03BaselineSha256 && cur.bytes === r.bytes,
		};
		if (ssrControl) {
			const ctl = await fetchRoute(ssrControl, r.route);
			row.controlStatus = ctl.status; row.controlSha256 = ctl.sha256;
			if (ctl.status === 200 && cur.status === 200) {
				const norm = normalizeControlHtml(ctl.text, ssrControl);
				row.controlNormalizedSha256 = sha256Text(norm);
				row.controlNormalizedBytes = Buffer.byteLength(norm);
				row.identical = norm === cur.text;
			}
		}
		rows.push(row);
	}
	return {
		source: path.relative(ROOT, refPath).split(path.sep).join("/"),
		controlBase: ssrControl, controlPrefixNormalized: ssrControlPrefix,
		normalizationNote: ssrControl
			? "Working-tree dev SSR compared byte-for-byte against committed-HEAD control dev server on the same live content after replacing only dev-injected origin/port and worktree path strings; historical P05 baseline hashes recorded separately because live dev fixture content changed since P05/P06c/P06d."
			: "Working-tree dev SSR compared to historical P05 baseline hashes.",
		rows,
		allIdentical: ssrControl ? rows.length === 4 && rows.every((r) => r.identical) : rows.length === 4 && rows.every((r) => r.p05BaselineIdentical),
		p05BaselineAllIdentical: rows.length === 4 && rows.every((r) => r.p05BaselineIdentical),
	};
}

async function main() {
	const build = { ...gitInfo(), browser: null };
	const cells = [
		{ id: "desktop-day", viewportName: "desktop-1440x900-dpr1", viewport: desktop, dpr: 1, isMobile: false, hasTouch: false, clockName: "day", clockParam: DAY, t: "12:30" },
		{ id: "phone-day", viewportName: "phone-390x844-dpr2", viewport: phone, dpr: 2, isMobile: true, hasTouch: true, clockName: "day", clockParam: DAY, t: "12:30" },
		{ id: "desktop-night", viewportName: "desktop-1440x900-dpr1", viewport: desktop, dpr: 1, isMobile: false, hasTouch: false, clockName: "night", clockParam: NIGHT, t: "21:00" },
		{ id: "phone-night", viewportName: "phone-390x844-dpr2", viewport: phone, dpr: 2, isMobile: true, hasTouch: true, clockName: "night", clockParam: NIGHT, t: "21:00" },
	];
	const manifest = {
		schema: "atlas-world-focus/P06e/capture/1",
		generatedUtc: new Date().toISOString(), base, build, mapAssetManifest: mapAssetManifest(),
		order: ["integrated-films", "ablation", "lod", "failure", "context", "controls", "ssr"],
		poses: { homeLiveRoute: HOME_ROUTE, seamApproach: SEAM_APPROACH, seamReverse: SEAM_REVERSE, seamClosePose: SEAM_CLOSE_POSE, seamCloseNote: "Harness-only diagnostic close-up calling map.setMaxZoom(22); committed style caps zoom at 17.", seaPose: SEA_POSE, lodPoses: { massing: LOD_MASSING_POSE, material: LOD_MATERIAL_POSE, relief: LOD_RELIEF_POSE } },
		integrated: [], ablation: [], lod: null, failure: null, context: null, controls: [], ssr: null, failures: [],
		unverified: [
			"All browser captures are headed Chromium + SwiftShader software WebGL2 stills/clips, not hardware GPU/mobile-device FPS or driver VRAM; visual quality is not owner/art sign-off.",
			"The seam-close and LOD relief poses are harness-only diagnostics calling map.setMaxZoom(22) (committed style caps zoom at 17) and are labelled diagnosticBeyondCommittedMaxZoom; approach/reverse clips stay within committed maxZoom 17.",
			"roofs.pmtiles detail layers stay native at seam features (no per-feature id and property tuples match unrelated buildings; recorded ownership gap).",
			"Seam fixture features have openingMode material-only (no reliable floorCount); relief tier adds the validated roof-prop mesh only (no invented recess storeys).",
			"P06b sea/sky forward transfer exceeds 512 KiB phone / 1 MiB desktop; handled by existing one-family tiering and recorded rather than hidden. Desktop architecture forward transfer is 1,077,614 B (29,038 B over 1 MiB), a recorded P06b/P06d trade-off; mobile 512 KiB is strictly enforced.",
		],
	};
	const browser = await chromium.launch({ headless: false, args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--disable-gpu-watchdog"] });
	try {
		manifest.build.browser = browser.version();
		log("start", JSON.stringify({ base, out: relP06e(out), browser: browser.version() }));
		if (!flags["skip-ssr"]) { manifest.ssr = await checkDefaultSsr(); log("ssr", JSON.stringify({ identical: manifest.ssr.allIdentical, rows: manifest.ssr.rows.map((r) => ({ route: r.route, identical: r.identical, sha256: r.sha256 })) })); }
		else { manifest.ssr = { skipped: true }; log("ssr skipped"); }
		if (!flags["skip-ssr"] && !manifest.ssr.allIdentical) manifest.failures.push({ ssr: true, error: "default SSR documents not identical to committed-HEAD control" });
		// 1) Integrated films FIRST.
		if (!flags["skip-integrated"]) {
			for (const cap of cells) {
				if (cellFilter && !cellFilter.has(cap.id)) continue;
				const cell = await captureIntegrated(browser, cap);
				manifest.integrated.push(cell);
				if (cell.error || cell.errors.length) manifest.failures.push({ integrated: cap.id, error: cell.error ?? cell.errors.slice(0, 2).join(" | ") });
				if (cell.poses?.home?.glError && cell.poses.home.glError !== 0) manifest.failures.push({ integrated: cap.id, error: `GL error ${cell.poses.home.glError}` });
				if (cell.poses?.home?.world?.stats?.architecture?.failed || cell.poses?.home?.world?.stats?.foliage?.failed) manifest.failures.push({ integrated: cap.id, error: "world layer failed in integrated film" });
				const clipFail = Object.entries(cell.clips ?? {}).filter(([, c]) => !c.pass?.hasFrames || !c.pass?.seaFramesAdvanced || !c.pass?.windTimeAdvanced || (c.name.endsWith("approach") || c.name.endsWith("reverse") ? !c.pass.cameraMoved || !c.pass.directionOk : !c.pass.cameraStayed));
				if (clipFail.length) manifest.failures.push({ integrated: cap.id, error: `clip checks failed: ${clipFail.map(([k, v]) => `${k}:${JSON.stringify(v.pass)}`).join(";")}` });
			}
		}
		// 2) Ablation frames.
		if (!flags["skip-ablation"]) {
			for (const cap of cells) {
				if (cellFilter && !cellFilter.has(cap.id)) continue;
				for (const modeDef of ABLATION_MODES) {
					if (modeFilter && !modeFilter.has(modeDef.id)) continue;
					const cell = await captureAblation(browser, cap, modeDef);
					manifest.ablation.push(cell);
					if (cell.error || cell.errors.length) manifest.failures.push({ ablation: cell.id, error: cell.error ?? cell.errors.slice(0, 2).join(" | ") });
					if (cell.poses?.home?.glError && cell.poses.home.glError !== 0) manifest.failures.push({ ablation: cell.id, error: `GL error ${cell.poses.home.glError}` });
					const preview = (cell.assetRequests ?? []).filter((r) => r.family !== "treesArchive");
					if (!modeDef.world && modeDef.id !== "atmosphere-only" && preview.length) manifest.failures.push({ ablation: cell.id, error: `off requested preview assets: ${preview.length}` });
				}
			}
		}
		// 3) LOD transitions.
		if (!flags["skip-lod"]) {
			manifest.lod = await captureLod(browser);
			if (manifest.lod.error || (manifest.lod.errors?.length ?? 0)) manifest.failures.push({ lod: true, error: manifest.lod.error ?? manifest.lod.errors.slice(0, 2).join(" | ") });
		}
		// 4) Failure injection.
		if (!flags["skip-failure"]) {
			manifest.failure = await captureFailures(browser);
			if (manifest.failure.errors?.length) manifest.failures.push({ failure: true, error: manifest.failure.errors.slice(0, 2).join(" | ") });
		}
		// 5) Context loss/restore proof.
		if (!flags["skip-context"]) {
			manifest.context = await captureContextRestore(browser);
			if (manifest.context.error || (manifest.context.errors?.length ?? 0)) manifest.failures.push({ context: true, error: manifest.context.error ?? manifest.context.errors.slice(0, 2).join(" | ") });
		}
		// 6) Default-off controls.
		if (!flags["skip-controls"]) {
			for (const vcap of [
				{ id: "desktop", viewportName: "desktop-1440x900-dpr1", viewport: desktop, dpr: 1, isMobile: false, hasTouch: false },
				{ id: "phone", viewportName: "phone-390x844-dpr2", viewport: phone, dpr: 2, isMobile: true, hasTouch: true },
			]) {
				if (cellFilter && !cellFilter.has(vcap.id)) continue;
				for (const clock of [{ name: "day", param: DAY }, { name: "night", param: NIGHT }]) {
					const ctl = await captureDefaultControl(browser, vcap, clock.name, clock.param);
					manifest.controls.push(ctl);
					if (ctl.error || ctl.errors.length) manifest.failures.push({ control: ctl.id, error: ctl.error ?? ctl.errors.slice(0, 2).join(" | ") });
					const previewOnly = ctl.assetRequests.filter((r) => r.family !== "treesArchive");
					if (previewOnly.length) manifest.failures.push({ control: ctl.id, error: `default route requested preview assets: ${previewOnly.length}` });
				}
			}
		}
	} catch (e) {
		manifest.failures.push({ harness: true, error: String(e?.stack ?? e).slice(0, 1500) });
		log("HARNESS_ERROR", String(e?.stack ?? e).slice(0, 800));
	} finally {
		await browser.close().catch(() => {});
	}
	manifest.generatedUtc = new Date().toISOString();
	writeFileSync(path.join(out, "capture.json"), JSON.stringify(manifest, null, 2) + "\n");
	log("finished", JSON.stringify({ integrated: manifest.integrated.length, ablation: manifest.ablation.length, controls: manifest.controls.length, failures: manifest.failures.length }));
	return manifest.failures.length ? 1 : 0;
}

const code = await main().catch((e) => { console.error(String(e?.stack ?? e)); return 1; });
process.exit(code);
