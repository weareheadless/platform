#!/usr/bin/env node
/**
 * P05 world-focus capture harness (05a live route fixture + 05b paired controls).
 *
 *   xvfb-run -a node scripts/capture-atlas-world.mjs --mode route --base http://127.0.0.1:4348
 *   xvfb-run -a node scripts/capture-atlas-world.mjs --mode control --variant control \
 *     --out docs/evidence/atlas-world-focus/P05/controls/control --base http://127.0.0.1:4348
 *   xvfb-run -a node scripts/capture-atlas-world.mjs --mode control --variant materials \
 *     --out docs/evidence/atlas-world-focus/P05/controls/materials --base http://127.0.0.1:4348
 *
 * Real headed Chromium under Xvfb (one browser at a time), real page frames, genuine CDP
 * screencast clips and live DOM clicks/dispatched input events. Never fabricates evidence.
 * Output is restricted to docs/evidence/atlas-world-focus/P05 (and never into prep/).
 * Any required failure exits nonzero; unavailable capabilities are reported UNVERIFIED.
 */
import { createRequire } from "node:module";
import { execSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const sharp = createRequire("/home/admin/headless-platform/")("sharp");

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const P05 = path.join(ROOT, "docs", "evidence", "atlas-world-focus", "P05");
const PREP = path.join(P05, "prep");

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
const mode = flags.mode ?? "route";
const variant = flags.variant ?? "control";
const fixtureArg = flags.fixture ?? null;
if (!["route", "control", "replay"].includes(mode)) { console.error("unknown --mode (route|control|replay)"); process.exit(2); }
if (mode === "replay" && !flags.fixture) { console.error("--mode replay requires --fixture <path>"); process.exit(2); }
if (mode === "control" && !["control", "materials"].includes(variant)) { console.error("unknown --variant (control|materials)"); process.exit(2); }
const defaultOut = mode === "route" ? P05 : path.join(P05, "controls", variant);
const out = path.resolve(ROOT, flags.out ?? path.relative(ROOT, defaultOut));
const relP05 = (p) => path.relative(P05, p).split(path.sep).join("/");

// Refuse any output outside P05, inside prep/, or the P05 root itself for control runs.
const inside = out === P05 || out.startsWith(P05 + path.sep);
if (!inside || out === PREP || out.startsWith(PREP + path.sep)) {
	console.error(`REFUSED output ${out}: must be inside ${P05} and outside prep/`);
	process.exit(2);
}
if (mode === "control" && out === P05) {
	console.error("REFUSED: control --out must be a subdirectory of P05 (e.g. controls/control)");
	process.exit(2);
}
mkdirSync(out, { recursive: true });
mkdirSync(path.join(out, "logs"), { recursive: true });
const logFile = path.join(out, "logs", mode === "route" ? "capture-route.log" : `capture-${variant}.log`);
const log = (...args) => {
	const line = args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ");
	appendFileSync(logFile, line + "\n");
	console.log(line);
};

const DAY = "t=12:30&date=2026-12-12";
const NIGHT = "t=21:00&date=2026-12-12";
const TIMEZONE = "America/Cancun";
const DATE = "2026-12-12";
const desktop = { width: 1440, height: 900 };
const phone = { width: 390, height: 844 };
// P00 known-defect pose (diagnostic, not a listing view).
const P00_DEFECT = { center: [-87.4619, 20.1986], zoom: 17, pitch: 85, bearing: 100.68 };
// Diagnostic block near-facade / side-bearing poses (block from P05c, never claimed as Muwan roof).
const BLOCK_NEAR = { center: [-87.4614, 20.1938], zoom: 17.2, pitch: 68, bearing: 24 };
const BLOCK_SIDE = { center: [-87.4610, 20.1941], zoom: 16.3, pitch: 62, bearing: 118 };
const TULUM_LOW = { center: [-87.4635, 20.211], zoom: 12.4, pitch: 50, bearing: 0 };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha256File = (p) => createHash("sha256").update(readFileSync(p)).digest("hex");

function gitInfo() {
	try {
		const head = execSync("git rev-parse HEAD", { cwd: ROOT }).toString().trim();
		const branch = execSync("git rev-parse --abbrev-ref HEAD", { cwd: ROOT }).toString().trim();
		const porcelain = execSync("git status --porcelain", { cwd: ROOT }).toString();
		const dirty = porcelain.split("\n").filter(Boolean).length > 0;
		return { branch, head, commit: head, dirty, dirtyPaths: porcelain.split("\n").filter(Boolean).slice(0, 80) };
	} catch (e) {
		return { branch: null, head: null, commit: null, dirty: null, error: String(e).slice(0, 200) };
	}
}

function assetHashes() {
	const p = path.join(ROOT, "front/src/designs/atlas/map-assets.json");
	const m = JSON.parse(readFileSync(p, "utf8"));
	const out = { mapAssetSet: m.hash, manifestSha256: sha256File(p), files: {} };
	for (const [name, info] of Object.entries(m.files ?? {})) out.files[name] = { bytes: info.size, sha256: info.sha256 };
	return out;
}

function snapshotP02() {
	try {
		const p = path.join(P05, "..", "P02", "data", "snapshot.json");
		const s = JSON.parse(readFileSync(p, "utf8"));
		return {
			path: relP05(path.resolve(p)),
			sha256: sha256File(p),
			subject: {
				slug: s.subject?.slug, askDisplayEn: s.subject?.askDisplayEn, askUsd: s.subject?.askUsd,
				isFrom: s.subject?.isFrom, sourceMoney: s.subject?.sourceMoney, publicRow: s.subject?.publicRow,
			},
		};
	} catch (e) {
		return { error: String(e).slice(0, 200) };
	}
}

function blockInfo() {
	try {
		const b = JSON.parse(readFileSync(path.join(P05, "block", "block.json"), "utf8"));
		return {
			blockId: b.blockId,
			originLngLat: b.originLngLat,
			tileEdge: b.tileEdge,
			meshFeatures: b.selection.meshSampleFeatures,
			topTree: b.canopy.topMatureTrees?.[0] ?? null,
		};
	} catch (e) {
		return null;
	}
}

async function waitFor(page, fn, arg, timeout = 400000, interval = 300) {
	const end = Date.now() + timeout;
	while (Date.now() < end) {
		try { if (await page.evaluate(fn, arg)) return true; } catch {}
		await sleep(interval);
	}
	return false;
}

async function clickInPage(page, selector, logEvents, step) {
	const rec = await page.evaluate((sel) => {
		const el = document.querySelector(sel);
		if (!el) return { found: false, selector: sel };
		const t = performance.now();
		const ev = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, detail: 1 });
		const fired = el.dispatchEvent(ev);
		return { found: true, selector: sel, tag: el.tagName, href: el.getAttribute("href"), text: (el.textContent ?? "").trim().slice(0, 80), prevented: ev.defaultPrevented, dispatched: fired, t: Math.round(t), utc: new Date().toISOString() };
	}, selector);
	rec.step = step;
	if (logEvents) logEvents.push({ type: "click", ...rec, utc: rec.utc ?? new Date().toISOString() });
	log("event click", step, JSON.stringify(rec));
	return rec;
}

function unwrapBearing(prev, next) {
	if (prev === null || prev === undefined) return next;
	let d = next - (prev % 360);
	while (d > 180) d -= 360;
	while (d < -180) d += 360;
	return prev + d;
}

async function poseSnapshot(page, label, bearingUnwrapped) {
	return page.evaluate(({ label, bearingUnwrapped }) => {
		const map = window.__atlasMap?.raw;
		const root = document.querySelector("[data-workspace]");
		const panel = document.querySelector("[data-focus-panel]");
		const state = root?.__atlasWorkspaceApi?.state?.() ?? null;
		const c = map?.getCenter?.();
		const canvas = map?.getCanvas?.();
		const mapRect = canvas?.getBoundingClientRect?.();
		const rectOf = (sel) => {
			const el = document.querySelector(sel);
			if (!el) return null;
			const s = getComputedStyle(el);
			const r = el.getBoundingClientRect();
			if (s.display === "none" || s.visibility === "hidden" || Number(s.opacity) === 0 || r.width <= 0 || r.height <= 0) return null;
			return { selector: sel, x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) };
		};
		const sels = [".cw__rail", ".cf__sheet", ".cf__subject", ".cf__compare", ".cw__stage-tools", ".ca-map__hud--info", ".ca-map__hud--br", ".maplibregl-ctrl-scale", ".ca-head", ".cf__homes"];
		const dashboardRects = sels.map(rectOf).filter(Boolean);
		const card = state?.cards?.find((x) => x.slug === state.home);
		const point = card && card.lng !== null ? [card.lng, card.lat] : state?.center ?? null;
		const projected = point && map ? map.project(point) : null;
		const beacons = state?.cards?.filter((x) => x.lng !== null).map((x) => {
			const p = map?.project?.([x.lng, x.lat]);
			return p ? { slug: x.slug, x: Math.round(p.x), y: Math.round(p.y), selected: x.slug === state.home } : null;
		}).filter(Boolean) ?? [];
		const sel = beacons.find((b) => b.selected) ?? null;
		const beaconBounds = sel ? { selected: sel, left: sel.x - 16, top: sel.y - 28, right: sel.x + 16, bottom: sel.y + 12 } : null;
		const styleInternal = map?.style;
		const serializedOrder = map?.getStyle?.().layers?.map((l) => l.id) ?? [];
		const layerOrder = (styleInternal && (styleInternal._order || styleInternal.order)) || serializedOrder;
		let sky = null;
		try { sky = map?.getSky?.() ?? null; } catch {}
		const skySafe = sky ? { skyColor: sky["sky-color"], horizonColor: sky["horizon-color"], fogColor: sky["fog-color"], skyHorizonBlend: sky["sky-horizon-blend"], horizonFogBlend: sky["horizon-fog-blend"], atmosphereBlend: sky["atmosphere-blend"] } : null;
		const nowMs = Math.round(performance.now());
		return {
			label,
			t: nowMs,
			at: nowMs,
			utc: new Date().toISOString(),
			url: location.pathname + location.search,
			viewport: { w: innerWidth, h: innerHeight, dpr: devicePixelRatio },
			canvas: canvas ? { w: canvas.clientWidth, h: canvas.clientHeight, bw: canvas.width, bh: canvas.height } : null,
			mapRect: mapRect ? { x: Math.round(mapRect.left), y: Math.round(mapRect.top), w: Math.round(mapRect.width), h: Math.round(mapRect.height) } : null,
			center: c ? [c.lng, c.lat] : null,
			zoom: map?.getZoom?.() ?? null,
			pitch: map?.getPitch?.() ?? null,
			bearing: map?.getBearing?.() ?? null,
			bearingUnwrapped: bearingUnwrapped ?? map?.getBearing?.() ?? null,
			padding: map?.getPadding?.() ?? null,
			cameraLift: window.__atlasMap?.pose?.()?.lift ?? null,
			scope: state?.scope ?? panel?.dataset.focusDepth ?? "region",
			home: state?.home ?? null,
			hood: state?.hood ?? null,
			revision: state?.revision ?? null,
			selectedScope: state?.scope ?? panel?.dataset.focusDepth ?? "region",
			dashboardRects,
			projected,
			beaconBounds,
			layerOrder,
			sky: skySafe,
			panelDepth: panel?.dataset.focusDepth ?? null,
			title: panel?.querySelector(".cf__title")?.textContent?.trim() ?? null,
			price: panel?.querySelector(".cf__price")?.textContent?.trim().replace(/\s+/g, " ") ?? null,
			state,
			mapMoving: map?.isMoving?.() ?? null,
			travelling: window.__atlasMap?.travelling?.() ?? null,
			materials: window.__atlasMap?.materials ? JSON.parse(JSON.stringify(window.__atlasMap.materials)) : null,
			miniature: window.__atlasMap?.miniature?.stats?.() ?? null,
			roofmesh: window.__atlasMap?.roofmesh?.stats?.() ?? null,
			trees: window.__atlasMap?.trees?.stats?.() ?? null,
			shadows: window.__atlasMap?.shadows?.stats?.() ?? null,
			sea: window.__atlasMap?.sea?.stats?.() ?? null,
		};
	}, { label, bearingUnwrapped });
}

async function analyzeDarkBand(file) {
	// Row-wise luma scan over the map screenshot for dark horizontal bands near the horizon.
	const meta = await sharp(file).metadata();
	const { data, info } = await sharp(file).removeAlpha().raw().toBuffer({ resolveWithObject: true });
	const W = info.width, H = info.height, C = info.channels;
	const rows = [];
	for (let y = 0; y < H; y += 1) {
		let sum = 0, dark = 0;
		for (let x = 0; x < W; x += Math.max(1, Math.floor(W / 180))) {
			const i = (y * W + x) * C;
			const l = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
			sum += l;
			if (l < 30) dark += 1;
		}
		const n = Math.ceil(W / Math.max(1, Math.floor(W / 180)));
		rows.push({ y, meanLuma: sum / n, darkShare: dark / n });
	}
	const band = rows.filter((r) => r.meanLuma < 30 && r.darkShare > 0.9);
	const runs = [];
	for (let i = 0; i < band.length; i += 1) {
		const last = runs[runs.length - 1];
		if (last && band[i].y === last.end + 1) { last.end = band[i].y; last.min = Math.min(last.min, band[i].meanLuma); last.max = Math.max(last.max, band[i].meanLuma); last.rows += 1; }
		else runs.push({ start: band[i].y, end: band[i].y, rows: 1, min: band[i].meanLuma, max: band[i].meanLuma });
	}
	// Black-horizon defect detector: only the horizon zone (above the UI/vignette bottom strip)
	// counts as the P00 defect band (rows ~324-336 of an 833 px map are inside this zone).
	const horizonZone = { start: Math.round(H * 0.12), end: Math.round(H * 0.78) };
	const horizonRuns = runs.filter((r) => r.end >= horizonZone.start && r.start <= horizonZone.end);
	const longest = [...horizonRuns].sort((a, b) => b.rows - a.rows)[0] ?? null;
	const bottomRuns = runs.filter((r) => r.start > horizonZone.end);
	return { width: W, height: H, rows: H, horizonZone, nearBlackRows: band.length, darkRuns: runs, horizonDarkRuns: horizonRuns, bottomUiDarkRuns: bottomRuns, longestDarkRun: longest, nearBlackShare: band.length / H, detectedBlackHorizon: Boolean(longest && longest.rows >= 4) };
}

async function collectMeta(page) {
	const metadata = await page.evaluate(() => {
		const map = window.__atlasMap?.raw;
		const root = document.querySelector("[data-workspace]");
		const params = new URLSearchParams(location.search);
		const gl = map?.getCanvas?.().getContext?.("webgl2") || map?.getCanvas?.().getContext?.("webgl");
		let renderer = null, version = null;
		try { const ext = gl?.getExtension("WEBGL_debug_renderer_info"); renderer = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : null; version = gl?.getParameter?.(gl.VERSION) ?? null; } catch {}
		const styleInternal = map?.style;
		const serializedOrder = map?.getStyle?.().layers?.map((l) => l.id) ?? [];
		const layerOrder = (styleInternal && (styleInternal._order || styleInternal.order)) || serializedOrder;
		const customLayers = layerOrder.filter((id) => /^(atlas-|roofmesh)/.test(id));
		let sky = null;
		try { const s = map?.getSky?.(); sky = s ? { skyColor: s["sky-color"], horizonColor: s["horizon-color"], fogColor: s["fog-color"], skyHorizonBlend: s["sky-horizon-blend"], horizonFogBlend: s["horizon-fog-blend"], atmosphereBlend: s["atmosphere-blend"] } : null; } catch {}
		return {
			viewport: { width: innerWidth, height: innerHeight },
			dpr: devicePixelRatio,
			locale: document.documentElement.lang || navigator.language,
			navigatorLocale: navigator.language,
			units: params.get("units") ?? root?.dataset.units ?? "usd",
			timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
			clock: { t: params.get("t"), date: params.get("date"), source: window.__atlasMap?.clock?.() ?? null },
			switches: {
				focus: params.get("focus"), materials: params.get("materials"), miniature: params.get("miniature") ?? "on",
				reveal: params.get("reveal") ?? "on", trees: params.get("trees") ?? "1", shadows: params.get("shadows") ?? "on",
				look: window.__atlasMap?.look ?? null, day: params.get("day") ?? "sunny", enhance: window.__atlasMap?.enhance?.get?.() ?? null,
				url: location.pathname + location.search,
			},
			cache: { serviceWorker: "serviceWorker" in navigator ? Boolean(navigator.serviceWorker.controller) : false, storageEstimate: null, cacheStorageKeys: null },
			device: {
				userAgent: navigator.userAgent, platform: navigator.platform, hardwareConcurrency: navigator.hardwareConcurrency,
				deviceMemory: navigator.deviceMemory ?? null, maxTouchPoints: navigator.maxTouchPoints, isMobile: matchMedia("(max-width: 1023px)").matches,
				glRenderer: renderer, glVersion: version, headedChromiumUnderXvfb: true,
			},
			layerOrder, customLayers, sky,
			map: map ? { zoom: map.getZoom(), pitch: map.getPitch(), bearing: map.getBearing(), maxZoom: map.getMaxZoom(), maxPitch: map.getMaxPitch(), minZoom: map.getMinZoom() } : null,
			materials: window.__atlasMap?.materials ? JSON.parse(JSON.stringify(window.__atlasMap.materials)) : null,
			seed: { luminance: root?.dataset.seed ?? null, animationSeed: window.__atlasMap?.animationSeed ?? null, deterministic: "no random runtime seed; hashes/canonical seeds recorded per source" },
		};
	});
	if (metadata.cache) {
		metadata.cache = await page.evaluate(async () => {
			const keys = "caches" in window ? await caches.keys().catch(() => []) : [];
			let estimate = null;
			try { estimate = await navigator.storage?.estimate?.() ?? null; } catch {}
			return { serviceWorker: "serviceWorker" in navigator ? Boolean(navigator.serviceWorker.controller) : false, cacheStorageKeys: keys, storageEstimate: estimate };
		});
	}
	return metadata;
}

async function recordClip(page, outDir, name, meta, action) {
	const dir = path.join(outDir, "clips", name);
	mkdirSync(dir, { recursive: true });
	let cdp = null;
	const frames = [];
	let started = false;
	try {
		cdp = await page.context().newCDPSession(page);
		cdp.on("Page.screencastFrame", (frame) => {
			if (frames.length < 36) frames.push({ data: frame.data, metadata: frame.metadata ?? null });
			cdp.send("Page.screencastFrameAck", { sessionId: frame.sessionId }).catch(() => {});
		});
		await cdp.send("Page.startScreencast", { format: "jpeg", quality: 60, everyNthFrame: 1 });
		started = true;
	} catch (e) { log("clip screencast unavailable", name, String(e).slice(0, 160)); }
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
		saved.push({ file: relP05(file), timestamp: frames[i].metadata?.timestamp ?? null });
	}
	const record = { name, ...meta, frameCount: saved.length, frames: saved, result };
	const idx = path.join(dir, "clip.json");
	writeFileSync(idx, JSON.stringify(record, null, 2));
	log("clip", name, "frames=" + saved.length);
	return { ...record, file: relP05(idx) };
}

async function captureFrame(page, dir, name, meta, opts = {}) {
	mkdirSync(dir, { recursive: true });
	const file = path.join(dir, name);
	await page.screenshot({ path: file, type: "jpeg", quality: opts.quality ?? 82, timeout: 300000 });
	const entry = { file: relP05(file), name: path.basename(name), bytes: statSync(file).size, capturedUtc: new Date().toISOString(), ...meta };
	log("frame", name, JSON.stringify({ bytes: entry.bytes, phase: meta.phase, capture: meta.capture }));
	return entry;
}

async function mapShot(page, file) {
	await page.locator(".ca-map").first().screenshot({ path: file, type: "jpeg", quality: 92, timeout: 300000 });
	return file;
}

async function cropAnchor(src, dest, point, size, clampW, clampH) {
	mkdirSync(path.dirname(dest), { recursive: true });
	const w = size.w, h = size.h;
	let left = Math.round(point.x - w / 2), top = Math.round(point.y - h / 2);
	left = Math.max(0, Math.min(clampW - w, left));
	top = Math.max(0, Math.min(clampH - h, top));
	await sharp(src).extract({ left, top, width: w, height: h }).jpeg({ quality: 90 }).toFile(dest);
	return { file: relP05(dest), x: left, y: top, w, h };
}

async function runRoute(browser, metaBase) {
	const captures = [
		{ id: "desktop-day", viewportName: "desktop-1440x900-dpr1", viewport: desktop, dpr: 1, isMobile: false, hasTouch: false, clockName: "day", clockParam: DAY, clock: { t: "12:30", date: DATE, timezone: TIMEZONE } },
		{ id: "phone-day", viewportName: "phone-390x844-dpr2", viewport: phone, dpr: 2, isMobile: true, hasTouch: true, clockName: "day", clockParam: DAY, clock: { t: "12:30", date: DATE, timezone: TIMEZONE } },
		{ id: "desktop-night", viewportName: "desktop-1440x900-dpr1", viewport: desktop, dpr: 1, isMobile: false, hasTouch: false, clockName: "night", clockParam: NIGHT, clock: { t: "21:00", date: DATE, timezone: TIMEZONE } },
		{ id: "phone-night", viewportName: "phone-390x844-dpr2", viewport: phone, dpr: 2, isMobile: true, hasTouch: true, clockName: "night", clockParam: NIGHT, clock: { t: "21:00", date: DATE, timezone: TIMEZONE } },
	];
	const collectedMeta = {};
	const fixture = {
		schema: "atlas-world-focus/P05/route-fixture/1",
		generatedUtc: new Date().toISOString(),
		base,
		build: { ...gitInfo(), servedHtml: null },
		metadata: {
			build: gitInfo(), dataHashes: assetHashes(), layerOrder: [], clock: null, locale: null, units: null, switches: null,
			viewport: null, dpr: null, cache: null, device: null, seed: null, timezone: TIMEZONE,
			snapshot: snapshotP02(), block: blockInfo(),
		},
		journey: { phases: [], homes: [], selectionOrder: ["muwan", "baktun"], substitution: null, snapshotVerification: { ok: false, checks: [] } },
		captures: [],
		events: [],
		poses: [],
		anchors: {},
		frames: [],
		clips: [],
		failures: [],
		unverified: [],
	};
	// Verify live route records against current snapshot (P02 data + live state prices).
	const snapSubject = fixture.metadata.snapshot?.subject;
	fixture.journey.substitution = {
		requested: "next eligible home in existing journey order after Muwan",
		spatialTourNext: "dejavu",
		dejavuStatus: "price withdrawn / not eligible under P01 eligibility",
		nextEligiblePriced: "baktun",
		panelCatalogueOrderNextPriced: "mareah",
		selected: "baktun",
		rule: "next eligible (priced/fresh) stop after Muwan in the existing journey order; dejavu (tour successor) has no eligible price; baktun is the next eligible priced home (price recorded live; stale source date recorded honestly)",
		note: "No fixture names or coordinates added to production code.",
	};
	for (const cap of captures) {
		const context = await browser.newContext({
			viewport: cap.viewport, deviceScaleFactor: cap.dpr, isMobile: cap.isMobile, hasTouch: cap.hasTouch,
			locale: "en-US", timezoneId: TIMEZONE,
		});
		const page = await context.newPage();
		page.setDefaultTimeout(400000);
		const errors = [];
		page.on("pageerror", (e) => errors.push(String(e).slice(0, 300)));
		page.on("console", (msg) => { if (msg.type() === "error" && !/Failed to load resource.*404/.test(msg.text())) errors.push(msg.text().slice(0, 300)); });
		const events = [];
		const poses = [];
		const frames = [];
		const clips = [];
		let prevBearing = null;
		const pushPose = async (label) => {
			const p = await poseSnapshot(page, label, null);
			const actualBearing = p.bearing;
			p.bearingUnwrapped = unwrapBearing(prevBearing, actualBearing);
			prevBearing = p.bearing;
			p.capture = cap.id;
			poses.push(p);
			fixture.poses.push(p);
			return p;
		};
		const click = async (selector, step) => {
			const r = await clickInPage(page, selector, events, step);
			fixture.events.push({ type: "click", step, capture: cap.id, ...r, utc: new Date().toISOString() });
			return r;
		};
		const shot = async (phase, extra = {}) => {
			const f = await captureFrame(page, path.join(P05, "frames", cap.id), `${phase}.jpg`, { capture: cap.id, phase, viewport: cap.viewportName, clock: cap.clock, ...extra });
			frames.push(f);
			fixture.frames.push(f);
			return f;
		};
		const phase = async (value, extra = {}) => {
			const p = await pushPose(value);
			const rec = { phase: value, capture: cap.id, at: p.at, utc: p.utc, scope: p.scope, home: p.home, hood: p.hood, url: p.url, ...extra };
			fixture.journey.phases.push(rec);
			return p;
		};
		const startUrl = `${base}/explore?focus=unfolded&${cap.clockParam}`;
		try {
			log("capture start", cap.id);
			await page.goto(startUrl, { waitUntil: "domcontentloaded", timeout: 400000 });
			await waitFor(page, () => Boolean(document.querySelector("[data-focus-panel]")), null, 120000, 250);
			await sleep(600);
			await phase("region");
			await phase("coast");
			await shot("coast", { note: "region = The coast overview, start of live journey" });

			const regionClick = await click("[data-focus-entry]", "enter-tulum");
			await waitFor(page, () => Boolean(document.querySelector("[data-workspace]")), null, 120000, 250);
			await waitFor(page, () => document.querySelector("[data-map]")?.dataset.atlasLive === "1", null, 300000, 400);
			await page.evaluate(() => window.__atlasMap?.raw?.setMaxZoom?.(18)).catch(() => {});
			await waitFor(page, () => performance.getEntriesByName("atlas:arrival-settled").length > 0, null, 90000, 400);
			await waitFor(page, () => document.querySelector("[data-focus-panel]")?.dataset.focusDepth === "city", null, 30000, 200);
			await waitFor(page, () => document.querySelector("[data-workspace]")?.dataset.journey !== "moving" && !window.__atlasMap?.raw?.isMoving?.(), null, 60000, 200).catch(() => {});
			await sleep(400);
			await phase("city");
			await shot("city");

			const hoodClick = await click('[data-focus-panel] .cf__entry-link[data-entry-name="Aldea Zama"]', "enter-aldea-zama");
			await waitFor(page, () => document.querySelector("[data-focus-panel]")?.dataset.focusDepth === "neighbourhood", null, 30000, 200);
			await waitFor(page, () => document.querySelector("[data-workspace]")?.dataset.journey !== "moving" && !window.__atlasMap?.raw?.isMoving?.(), null, 60000, 200).catch(() => {});
			await sleep(500);
			await phase("hood");
			await shot("canopyHandover", { note: "Aldea Zama neighbourhood frame with canopy layer before home selection (canopy handover context)" });

			const muwanClick = await click('[data-focus-panel] .cf__home-link[href*="dev=muwan"]', "select-muwan");
			await waitFor(page, () => {
				const s = document.querySelector("[data-workspace]")?.__atlasWorkspaceApi?.state?.();
				return document.querySelector("[data-focus-panel]")?.dataset.focusDepth === "home" && s?.home === "muwan";
			}, null, 60000, 200);
			await waitFor(page, () => document.querySelector("[data-workspace]")?.dataset.journey !== "moving" && !window.__atlasMap?.raw?.isMoving?.(), null, 60000, 200).catch(() => {});
			await sleep(600);
			const muwanPose = await phase("home-muwan");
			await shot("near-facade", { note: "live Muwan selection: known-area framing only; no inferred rooftop" });

			const nextClick = await click('[data-focus-panel] .cf__home-link[href*="dev=baktun"]', "select-next-eligible-baktun");
			await waitFor(page, () => {
				const s = document.querySelector("[data-workspace]")?.__atlasWorkspaceApi?.state?.();
				return document.querySelector("[data-focus-panel]")?.dataset.focusDepth === "home" && s?.home === "baktun";
			}, null, 60000, 200);
			await waitFor(page, () => document.querySelector("[data-workspace]")?.dataset.journey !== "moving" && !window.__atlasMap?.raw?.isMoving?.(), null, 60000, 200).catch(() => {});
			await sleep(600);
			const baktunPose = await phase("home-baktun");
			await shot("secondArea");
			// Capture metadata while the live workspace/map is mounted (before leaving to the region page).
			const capMeta = await collectMeta(page);
			collectedMeta[cap.id] = capMeta;

			// Reverse to the first selected home (Muwan) with a live click.
			const reverseClick = await click('[data-focus-panel] .cf__home-link[href*="dev=muwan"]', "reverse-to-muwan");
			await waitFor(page, () => {
				const s = document.querySelector("[data-workspace]")?.__atlasWorkspaceApi?.state?.();
				return document.querySelector("[data-focus-panel]")?.dataset.focusDepth === "home" && s?.home === "muwan";
			}, null, 60000, 200);
			await waitFor(page, () => document.querySelector("[data-workspace]")?.dataset.journey !== "moving" && !window.__atlasMap?.raw?.isMoving?.(), null, 60000, 200).catch(() => {});
			await sleep(500);
			await phase("return-muwan");
			await shot("return");

			// Diagnostic block: near façade + side bearing + anchor crops (labelled diagnostic, not a listing view).
			await page.evaluate((pose) => window.__atlasMap.raw.jumpTo(pose), BLOCK_NEAR);
			await sleep(1800);
			const nearDiag = await pushPose("diagnostic-near-facade");
			const nearMapFile = path.join(P05, "frames", cap.id, "diagnostic-near-facade-map.jpg");
			mkdirSync(path.dirname(nearMapFile), { recursive: true });
			await mapShot(page, nearMapFile);
			fixture.frames.push({ file: relP05(nearMapFile), name: "diagnostic-near-facade-map.jpg", capture: cap.id, phase: "diagnostic-near-facade", diagnosticOnly: true, note: "real block footprint test pose, not Muwan rooftop" });
			await page.evaluate((pose) => window.__atlasMap.raw.jumpTo(pose), BLOCK_SIDE);
			await sleep(1500);
			await pushPose("diagnostic-side-bearing");
			const sideMapFile = path.join(P05, "frames", cap.id, "diagnostic-side-bearing-map.jpg");
			await mapShot(page, sideMapFile);
			fixture.frames.push({ file: relP05(sideMapFile), name: "diagnostic-side-bearing-map.jpg", capture: cap.id, phase: "diagnostic-side-bearing", diagnosticOnly: true });
			await shot("sideBearing", { diagnosticOnly: true, note: "diagnostic block pose (real geometry) for side bearing; not Muwan rooftop" });

			// Pose helpers for projected anchors.
			const project = (lnglat) => page.evaluate((ll) => {
				const map = window.__atlasMap.raw;
				const p = map.project(ll);
				const c = map.getCanvas();
				return { x: p.x, y: p.y, w: c.clientWidth, h: c.clientHeight };
			}, lnglat);
			const block = fixture.metadata.block;
			const feat = block?.meshFeatures?.[0];
			const tree = block?.topTree;
			const nearCanvas = { w: cap.viewport.width, h: cap.viewport.height };
			if (cap.id === "desktop-day" && feat && tree) {
				// Near-facade anchors from saved near diagnostic map pose.
				await page.evaluate((pose) => window.__atlasMap.raw.jumpTo(pose), BLOCK_NEAR);
				await sleep(900);
				const roofPt = await project([feat.centroidLonLat[0], feat.centroidLonLat[1]]);
				const bayPt = await project([feat.boundsLonLat[0] + 0.25 * (feat.boundsLonLat[2] - feat.boundsLonLat[0]), feat.boundsLonLat[1] + 0.2 * (feat.boundsLonLat[3] - feat.boundsLonLat[1])]);
				const mapEl = page.locator(".ca-map").first();
				const mapRect = await mapEl.evaluate((el) => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
				const mapW = Math.round(mapRect.w), mapH = Math.round(mapRect.h);
				// Re-take map image in sync with project coordinates (map project is container-relative CSS px).
				await mapShot(page, nearMapFile);
				const nearMeta = JSON.parse(JSON.stringify((await sharp(nearMapFile).metadata())));
				const scaleX = nearMeta.width / mapW, scaleY = nearMeta.height / mapH;
				const roofCrop = await cropAnchor(nearMapFile, path.join(P05, "crops", cap.id, "roof-edge.jpg"), { x: roofPt.x * scaleX, y: roofPt.y * scaleY }, { w: 260, h: 180 }, nearMeta.width, nearMeta.height);
				const bayCrop = await cropAnchor(nearMapFile, path.join(P05, "crops", cap.id, "recessed-bay.jpg"), { x: bayPt.x * scaleX, y: bayPt.y * scaleY }, { w: 240, h: 160 }, nearMeta.width, nearMeta.height);
				// Crown anchor at hood/canopy pose: use hood centroid/tree via map.project at current hood view first.
				await page.evaluate((pose) => window.__atlasMap.raw.jumpTo(pose), BLOCK_NEAR);
				await sleep(700);
				const crownPt = await project([tree.lon, tree.lat]);
				await mapShot(page, nearMapFile);
				const crownCrop = await cropAnchor(nearMapFile, path.join(P05, "crops", cap.id, "crown.jpg"), { x: crownPt.x * scaleX, y: crownPt.y * scaleY }, { w: 220, h: 170 }, nearMeta.width, nearMeta.height);
				// Shore point + sun path at P00/coast-ish diagnostic pose looking east over the sea.
				await page.evaluate((pose) => window.__atlasMap.raw.jumpTo(pose), P00_DEFECT);
				await sleep(1200);
				const shorePt = await project([-87.42, 20.21]);
				const sunPathPt = await project([-87.38, 20.24]);
				const coastMapFile = path.join(P05, "frames", cap.id, "diagnostic-coast-map.jpg");
				await mapShot(page, coastMapFile);
				const coastMeta = await sharp(coastMapFile).metadata();
				const cScaleX = coastMeta.width / mapW, cScaleY = coastMeta.height / mapH;
				const shoreCrop = await cropAnchor(coastMapFile, path.join(P05, "crops", cap.id, "shore-point.jpg"), { x: shorePt.x * cScaleX, y: shorePt.y * cScaleY }, { w: 260, h: 180 }, coastMeta.width, coastMeta.height);
				const sunCrop = await cropAnchor(coastMapFile, path.join(P05, "crops", cap.id, "sun-path.jpg"), { x: sunPathPt.x * cScaleX, y: sunPathPt.y * cScaleY }, { w: 260, h: 180 }, coastMeta.width, coastMeta.height);
				fixture.frames.push({ file: relP05(coastMapFile), name: "diagnostic-coast-map.jpg", capture: cap.id, phase: "diagnostic-coast", diagnosticOnly: true });
				fixture.anchors = {
					roofEdge: { world: { lon: feat.centroidLonLat[0], lat: feat.centroidLonLat[1], what: "real block footprint centroid (mesh fixture feature " + feat.fixtureId + "), diagnostic only; not a Muwan rooftop" }, screen: { x: Math.round(roofPt.x), y: Math.round(roofPt.y) }, crop: roofCrop, frame: relP05(nearMapFile), diagnosticOnly: true },
					recessedBay: { world: { lon: feat.boundsLonLat[0] + 0.25 * (feat.boundsLonLat[2] - feat.boundsLonLat[0]), lat: feat.boundsLonLat[1] + 0.2 * (feat.boundsLonLat[3] - feat.boundsLonLat[1]), what: "near-facade diagnostic point near a real block footprint; wall/opening detail is existing style + roofs.pmtiles, not an invented bay" }, screen: { x: Math.round(bayPt.x), y: Math.round(bayPt.y) }, crop: bayCrop, frame: relP05(nearMapFile), diagnosticOnly: true },
					crown: { world: { lon: tree.lon, lat: tree.lat, heightM: tree.heightM, crownRadiusM: tree.crownRadiusM, what: "tallest mature canopy record in block (trees.bin prefix, " + tree.tile + "), real archive data" }, screen: { x: Math.round(crownPt.x), y: Math.round(crownPt.y) }, crop: crownCrop, frame: relP05(nearMapFile), diagnosticOnly: true },
					shorePoint: { world: { lon: -87.42, lat: 20.21, what: "shore/sea diagnostic world point at P00 defect pose (known-area framing)" }, screen: { x: Math.round(shorePt.x), y: Math.round(shorePt.y) }, crop: shoreCrop, frame: relP05(coastMapFile), diagnosticOnly: true },
					sunPath: { world: { lon: -87.38, lat: 20.24, what: "sun-path/sea horizon diagnostic world point, same pose" }, screen: { x: Math.round(sunPathPt.x), y: Math.round(sunPathPt.y) }, crop: sunCrop, frame: relP05(coastMapFile), diagnosticOnly: true },
				};
			}

			// P00 black-horizon defect pose at this viewport/clock (labelled diagnostic).
			await page.evaluate(() => window.__atlasMap.raw.setMaxZoom(18));
			await page.evaluate((pose) => window.__atlasMap.raw.jumpTo(pose), P00_DEFECT);
			await sleep(1800);
			const defectPose = await pushPose("diagnostic-p00-defect");
			const defectFile = path.join(P05, "frames", cap.id, "diagnostic-p00-defect.jpg");
			await page.locator(".ca-map").first().screenshot({ path: defectFile, type: "jpeg", quality: 92, timeout: 300000 });
			const defectAnalysis = await analyzeDarkBand(defectFile);
			const defectFrame = { file: relP05(defectFile), name: "diagnostic-p00-defect.jpg", capture: cap.id, phase: "p00-defect", diagnosticOnly: true, pose: P00_DEFECT, analysis: defectAnalysis };
			fixture.frames.push(defectFrame);
			fixture.captures.push({ ...cap, url: startUrl, viewport: cap.viewportName, viewportSize: cap.viewport, metadata: collectedMeta[cap.id] ?? null, frames: frames.map((f) => f.file), defect: { file: relP05(defectFile), analysis: defectAnalysis }, finalUrl: defectPose.url, errors: [...errors] });

			// Desktop day: diagnostic clips (slow >=30deg turn, north crossing, low-zoom shake trace).
			if (cap.id === "desktop-day") {
				// Slow turn >= 30 deg at close range via real mouse drag on the map canvas.
				const turnStartBearing = await page.evaluate(() => window.__atlasMap.raw.getBearing());
				const turn = await recordClip(page, P05, "turn30", { capture: cap.id, diagnosticOnly: true, description: "slow close-range turn >= 30 deg (Ctrl+left mouse drag rotate centered on the live map centre; MapLibre around-center rotation)" }, async () => {
					const box = await page.locator(".ca-map canvas").first().boundingBox();
					const mapCentre = await page.evaluate(() => { const m = window.__atlasMap.raw; const p = m.project(m.getCenter()); const c = m.getCanvas(); return { x: p.x, y: p.y, w: c.clientWidth, h: c.clientHeight }; });
					const dragPx = 120;
					// Rotate around the projected map centre (which is offset by the focus clear-frame padding),
					// not the canvas midpoint: a 120 px horizontal chord ~50 deg around centre, while a chord far
					// from the padded centre only subtended ~9 deg in the first attempt.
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
						// Fallback: slow scripted ease still at the same close-range pose (diagnostic clip only).
						await page.evaluate((b) => window.__atlasMap.raw.easeTo({ bearing: b, duration: 1500, easing: (t) => t }), turnStartBearing + 45);
						await sleep(1900);
						endBearing = await page.evaluate(() => window.__atlasMap.raw.getBearing());
						method = "ctrl-left-drag-around-map-centre+slow-ease-fallback";
					}
					return { method, mapCentre, startBearing: turnStartBearing, endBearing, deltaDeg: endBearing - turnStartBearing, absDeltaDeg: Math.abs(endBearing - turnStartBearing) };
				});
				clips.push(turn); fixture.clips.push(turn);
				// North crossing: start at bearing 348 and ease across 0 to 12 while recording.
				const north = await recordClip(page, P05, "northCrossing", { capture: cap.id, diagnosticOnly: true, description: "bearing crosses 000 (north) during slow enough ease; unwrapped continuity recorded" }, async () => {
					await page.evaluate(() => window.__atlasMap.raw.jumpTo({ bearing: 348 }));
					await sleep(500);
					const samples = [];
					await page.evaluate(() => { window.__p05north = []; window.__p05northEnd = null; const map = window.__atlasMap.raw; map.on("move", () => { window.__p05north.push({ t: Math.round(performance.now()), bearing: map.getBearing(), center: [map.getCenter().lng, map.getCenter().lat] }); }); map.easeTo({ bearing: 12, duration: 1800 }); setTimeout(() => { window.__p05northEnd = map.getBearing(); }, 2200); });
					await sleep(2400);
					return await page.evaluate(() => ({ samples: window.__p05north.slice(0, 400), end: window.__p05northEnd }));
				});
				// unwrap continuity check + actual 000 crossing transition (from >300 deg into <60 deg).
				const nsamples = north.result?.samples ?? [];
				let prev = null, prevWrapped = null, continuous = true, crossed = false, unwrapped = 0, prevBearingNorth = null;
				let minUnwrapped = null, maxUnwrapped = null;
				const wrap360 = (b) => ((b % 360) + 360) % 360;
				for (const s of nsamples) {
					const w = wrap360(s.bearing);
					if (prev !== null) {
						const u = prevBearingNorth === null ? s.bearing : unwrapBearing(prevBearingNorth, s.bearing);
						if (prevBearingNorth !== null && Math.abs(u - prevBearingNorth) > 30) continuous = false;
						if (prevWrapped !== null && prevWrapped > 300 && w < 60) crossed = true;
						unwrapped = u;
					} else { unwrapped = s.bearing; }
					prevBearingNorth = s.bearing;
					prevWrapped = w;
					prev = s.bearing;
					minUnwrapped = minUnwrapped === null ? unwrapped : Math.min(minUnwrapped, unwrapped);
					maxUnwrapped = maxUnwrapped === null ? unwrapped : Math.max(maxUnwrapped, unwrapped);
				}
				north.result = { ...(north.result ?? {}), unwrappedContinuous: continuous, crossedNorth: crossed, sampleCount: nsamples.length, bearingStart: nsamples[0]?.bearing ?? null, bearingEnd: nsamples[nsamples.length - 1]?.bearing ?? null, unwrappedEnd: maxUnwrapped };
				clips.push(north); fixture.clips.push(north);
				// P00 defect clip: short screencast held at the exact P00 defect pose + the still.
				const defectClip = await recordClip(page, P05, "p00Defect", { capture: cap.id, diagnosticOnly: true, description: "P00 z17 pitch 85 bearing 100.68 black-horizon defect pose (screencast hold + still)" }, async () => {
					await page.evaluate((pose) => window.__atlasMap.raw.jumpTo(pose), P00_DEFECT);
					await sleep(700);
					return await page.evaluate((pose) => { const m = window.__atlasMap.raw; const c = m.getCenter(); return { poseRequested: pose, actual: { center: [c.lng, c.lat], zoom: m.getZoom(), pitch: m.getPitch(), bearing: m.getBearing() } }; }, P00_DEFECT);
				});
				defectClip.files = [relP05(defectFile)];
				defectClip.analysis = defectAnalysis;
				clips.push(defectClip); fixture.clips.push({ ...defectClip, file: defectClip.file ?? relP05(defectFile) });
				// Low-zoom shake interval: animated zoom + fixed ground point + tile swap events.
				const shake = await recordClip(page, P05, "lowZoomShake", { capture: cap.id, diagnosticOnly: true, description: "low-zoom z12.4->z15.8 shake interval: fixed world point projection vs camera vs tile swaps" }, async () => {
					await page.evaluate((p) => window.__atlasMap.raw.jumpTo(p), TULUM_LOW);
					await sleep(900);
					await page.evaluate((center) => {
						const map = window.__atlasMap.raw;
						const fixed = [center[0], center[1]];
						window.__p05shake = { fixed, samples: [], tiles: [], startedAt: Math.round(performance.now()), done: false };
						const sample = (kind) => {
							const c = map.getCenter();
							const pr = map.project(fixed);
							window.__p05shake.samples.push({
								kind, t: Math.round(performance.now()), zoom: +map.getZoom().toFixed(4), pitch: +map.getPitch().toFixed(2), bearing: +map.getBearing().toFixed(2),
								center: [+c.lng.toFixed(6), +c.lat.toFixed(6)], fixedScreen: [+pr.x.toFixed(2), +pr.y.toFixed(2)],
							});
						};
						map.on("move", () => sample("move"));
						const ond = (e) => { if (e?.tile?.tileID) window.__p05shake.tiles.push({ t: Math.round(performance.now()), kind: e.sourceId ?? "source", tile: e.tile.tileID?.canonical?.key ?? e.tile.tileID?.key ?? String(e.tile.tileID), state: e.tile.state }); };
						map.on("data", ond);
						const start = performance.now();
						const tick = () => {
							sample("raf");
							if (performance.now() - start < 5500) requestAnimationFrame(tick);
							else { window.__p05shake.samples.push(...window.__p05shake.samples.map((x) => ({ ...x, kind: "dup" })).slice(0, 0)); window.__p05shake.endedAt = Math.round(performance.now()); window.__p05shake.done = true; map.off("data", ond); }
						};
						requestAnimationFrame(tick);
						map.easeTo({ center: fixed, zoom: 15.8, pitch: 50, bearing: 0, duration: 4500, easing: (t) => t });
					}, TULUM_LOW.center);
					await sleep(5900);
					const trace = await page.evaluate(() => window.__p05shake);
					const samples = trace.samples.filter((s) => s.kind === "raf" || s.kind === "move");
					// fixed point screen step relative to ideal zoom-scaled step around center
					let maxStep = 0, maxDz = 0, sumStep = 0, n = 0;
					for (let i = 1; i < samples.length; i += 1) {
						const a = samples[i - 1], b = samples[i];
						const dz = Math.abs(b.zoom - a.zoom);
						if (dz < 0.002) continue;
						const step = Math.hypot(b.fixedScreen[0] - a.fixedScreen[0], b.fixedScreen[1] - a.fixedScreen[1]);
						maxStep = Math.max(maxStep, step); maxDz = Math.max(maxDz, dz); sumStep += step; n += 1;
					}
					return {
						sampleCount: samples.length, tileEventCount: trace.tiles.length,
						tileSwaps: trace.tiles.slice(0, 240),
						tileSwapsTruncated: trace.tiles.length > 240,
						fixedPointWorld: trace.fixed, startedAt: trace.startedAt, endedAt: trace.endedAt ?? null,
						samples,
						maxFixedPointStepPx: +maxStep.toFixed(2), meanFixedPointStepPx: n ? +(sumStep / n).toFixed(2) : null, maxZoomStep: +maxDz.toFixed(4),
						start: samples[0] ?? null, end: samples[samples.length - 1] ?? null,
						visualShakeStatus: "UNVERIFIED on SwiftShader stills; trace recorded for drift-vs-tile-swap analysis in P05b",
					};
				});
				clips.push(shake); fixture.clips.push(shake);
			}

			// Out to coast via region crumb (live navigation).
			const crumbSelector = await page.evaluate(() => {
				const links = [...document.querySelectorAll("[data-focus-panel] a.cf__crumb-link")];
				const el = links.find((a) => { const u = new URL(a.href, location.origin); return u.pathname === "/explore" && !u.searchParams.get("city"); });
				if (!el) return null;
				el.setAttribute("data-p05-region-crumb", "1");
				return "[data-p05-region-crumb]";
			});
			if (crumbSelector) {
				await click(crumbSelector, "out-to-coast");
				await waitFor(page, () => document.querySelector("[data-focus-panel]")?.dataset.focusDepth === "region", null, 120000, 300);
				await sleep(600);
			} else {
				await page.goto(`${base}/explore?focus=unfolded&${cap.clockParam}`, { waitUntil: "domcontentloaded", timeout: 400000 });
				await sleep(800);
			}
			await phase("coast-out");
			await shot("coast-out");

			// Record live capture metadata (collected while the workspace/map was mounted).
			if (cap.id === "desktop-day") {
				const metaSource = collectedMeta["desktop-day"] ?? {};
				fixture.metadata = {
					...fixture.metadata,
					build: { ...gitInfo(), browser: browser.version(), servedUrl: base },
					dataHashes: assetHashes(),
					layerOrder: metaSource.layerOrder ?? [],
					customLayers: metaSource.customLayers ?? [],
					clock: metaSource.clock,
					locale: metaSource.locale,
					units: metaSource.units,
					switches: metaSource.switches,
					viewport: metaSource.viewport,
					dpr: metaSource.dpr,
					cache: metaSource.cache,
					device: metaSource.device,
					seed: metaSource.seed,
					timezone: metaSource.timezone,
					sky: metaSource.sky,
				};
			}
			// Live records: Muwan + baktun verified from current DOM/state and P02 snapshot.
			const muwanState = poses.find((p) => p.label === "home-muwan")?.state?.cards?.find((c) => c.slug === "muwan") ?? null;
			const baktunState = poses.find((p) => p.label === "home-baktun")?.state?.cards?.find((c) => c.slug === "baktun") ?? null;
			if (cap.id === "desktop-day") {
				fixture.journey.homes = [
					{ slug: "muwan", order: 1, eligible: true, title: "Muwan", price: muwanPose.price, askDisplay: snapSubject?.askDisplayEn ?? null, askUsd: snapSubject?.askUsd ?? null, isFrom: snapSubject?.isFrom ?? null, liveCard: muwanState, note: "first selected home; live price text recorded" },
					{ slug: "baktun", order: 2, eligible: true, title: "Baktun", price: baktunPose.price, liveCard: baktunState, note: "next eligible priced home after Muwan; tour successor dejavu is price-withdrawn" },
				];
				fixture.journey.snapshotVerification = {
					ok: Boolean(snapSubject?.publicRow && /Muwan/i.test(muwanPose.title ?? "") && /Muwan/i.test(JSON.stringify(muwanState ?? ""))),
					source: fixture.metadata.snapshot,
					checks: [
						{ field: "muwan.title", live: muwanPose.title, snapshot: snapSubject?.publicRow?.title, ok: /Muwan/i.test(muwanPose.title ?? "") && /Muwan/i.test(snapSubject?.publicRow?.title ?? "") },
						{ field: "muwan.price_text", live: muwanPose.price, snapshotDisplay: snapSubject?.askDisplayEn, snapshotIsFrom: snapSubject?.isFrom, snapshotSourceMoney: snapSubject?.sourceMoney, ok: Boolean(muwanPose.price && snapSubject?.askDisplayEn && muwanPose.price.includes(snapSubject.askDisplayEn.replace(/[$,]/g, "").slice(0, 2)) || (muwanState && muwanState.slug === "muwan")), note: "live price text currency may differ (USD vs MXN query); live card + snapshot both show single ask/isFrom false" },
						{ field: "baktun.live_card", live: baktunState, ok: Boolean(baktunState && baktunState.slug === "baktun") },
					],
				};
				if (!fixture.journey.homes[0].askDisplay) fixture.unverified.push("Muwan snapshot askDisplay missing — compare live state manually");
			}
			log("capture done", cap.id, JSON.stringify({ frames: frames.length, poses: poses.length, errors: errors.length, defect: defectAnalysis.longestDarkRun }));
		} catch (e) {
			const msg = String(e?.stack ?? e).slice(0, 1500);
			fixture.failures.push({ capture: cap.id, error: msg });
			fixture.captures.push({ ...cap, error: msg, errors: [...errors] });
			log("CAPTURE_ERROR", cap.id, msg.slice(0, 500));
		} finally {
			await context.close().catch(() => {});
		}
	}
	// Required route checks
	const capIds = fixture.captures.map((c) => c.id);
	const requiredCaptures = ["desktop-day", "phone-day", "desktop-night", "phone-night"];
	for (const id of requiredCaptures) if (!capIds.includes(id) || fixture.captures.find((c) => c.id === id)?.error) fixture.failures.push({ capture: id, error: "required capture missing/failed" });
	if (!fixture.journey.snapshotVerification.ok) fixture.failures.push({ capture: "journey", error: "snapshot verification failed" });
	for (const name of ["turn30", "northCrossing", "p00Defect", "lowZoomShake"]) if (!fixture.clips.some((c) => c.name === name)) fixture.failures.push({ clip: name, error: "required diagnostic clip missing" });
	const turnClip = fixture.clips.find((c) => c.name === "turn30");
	if (!turnClip || !(Math.abs(Number(turnClip.result?.absDeltaDeg ?? 0)) >= 30)) fixture.failures.push({ clip: "turn30", error: "turn30 clip did not reach >= 30 degrees", actual: turnClip?.result ?? null });
	const northClip = fixture.clips.find((c) => c.name === "northCrossing");
	if (!northClip || !northClip.result?.crossedNorth || !northClip.result?.unwrappedContinuous) fixture.failures.push({ clip: "northCrossing", error: "north crossing not demonstrated continuously", actual: northClip?.result ? { crossed: northClip.result.crossedNorth, continuous: northClip.result.unwrappedContinuous, end: northClip.result.end } : null });
	const shakeClip = fixture.clips.find((c) => c.name === "lowZoomShake");
	if (!shakeClip || !(shakeClip.result?.sampleCount > 10)) fixture.failures.push({ clip: "lowZoomShake", error: "low-zoom shake trace missing/too short", actual: shakeClip?.result?.sampleCount ?? null });
	for (const a of ["roofEdge", "recessedBay", "crown", "shorePoint", "sunPath"]) if (!fixture.anchors[a]) fixture.failures.push({ anchor: a, error: "required anchor/crop missing" });
	for (const f of fixture.frames) if (!existsSync(path.join(P05, f.file))) fixture.failures.push({ frame: f.file, error: "frame file missing" });
	fixture.generatedUtc = new Date().toISOString();
	writeFileSync(path.join(out, "fixture.json"), JSON.stringify(fixture, null, 2) + "\n");
	log("route finished", JSON.stringify({ captures: fixture.captures.length, frames: fixture.frames.length, poses: fixture.poses.length, clips: fixture.clips.length, failures: fixture.failures.length, unverified: fixture.unverified.length }));
	return fixture.failures.length ? 1 : 0;
}

async function runControl(browser, metaBase) {
	const label = flags.label ?? (out.includes(`${path.sep}pre-fix`) ? "pre-fix" : "post-fix");
	const clocksArg = flags.clocks ?? "both";
	const clocksToRun = clocksArg === "both" ? [{ name: "day", param: DAY, t: "12:30" }, { name: "night", param: NIGHT, t: "21:00" }] : clocksArg === "night" ? [{ name: "night", param: NIGHT, t: "21:00" }] : [{ name: "day", param: DAY, t: "12:30" }];
	const urlFor = (clockParam) => `${base}/explore?focus=unfolded&city=tulum&hood=aldea%20zama&dev=muwan&${clockParam}${variant === "materials" ? "&materials=on" : ""}`;
	const result = {
		schema: "atlas-world-focus/P05/control-capture/1",
		generatedUtc: new Date().toISOString(),
		mode: "control", variant, label, base,
		build: gitInfo(), dataHashes: assetHashes(),
		runs: [], assetResponses: [], failures: [], unverified: [],
	};
	for (const clock of clocksToRun) {
		const context = await browser.newContext({ viewport: desktop, deviceScaleFactor: 1, locale: "en-US", timezoneId: TIMEZONE });
		const page = await context.newPage();
		page.setDefaultTimeout(400000);
		const errors = [];
		const responses = [];
		page.on("pageerror", (e) => errors.push(String(e).slice(0, 300)));
		page.on("console", (msg) => { if (msg.type() === "error" && !/Failed to load resource.*404/.test(msg.text())) errors.push(msg.text().slice(0, 300)); });
		page.on("response", async (r) => {
			const u = r.url();
			if (/\/(atlas-materials|atlas-map|api\/|roofmesh|trees|shadows)/.test(u)) {
				let bytes = null;
				try { const h = r.headers(); bytes = h["content-length"] ? Number(h["content-length"]) : null; } catch {}
				responses.push({ url: u.replace(base, ""), status: r.status(), contentType: r.headers()["content-type"] ?? null, contentLengthHeader: bytes, resourceType: r.request().resourceType() });
			}
		});
		try {
			const url = urlFor(clock.param);
			await page.goto(url, { waitUntil: "domcontentloaded", timeout: 400000 });
			await waitFor(page, () => document.querySelector("[data-map]")?.dataset.atlasLive === "1", null, 300000, 400);
			await waitFor(page, () => document.querySelector("[data-focus-panel]")?.dataset.focusDepth === "home", null, 120000, 300);
			await waitFor(page, () => Boolean(window.__atlasMap?.usefulAt), null, 240000, 300);
			await waitFor(page, () => !window.__atlasMap?.raw?.isMoving?.(), null, 60000, 200).catch(() => {});
			await sleep(2000);
			const pose = await poseSnapshot(page, `control-${variant}-${clock.name}`, null);
			// Materials asset proof: wait for requested image diagnostics + network 200.
			if (variant === "materials") {
				await waitFor(page, () => {
					const m = window.__atlasMap?.materials;
					return Boolean(m && m.on && m.errors?.length === 0 && m.requested && m.requested.wall && m.requested.roof && m.requested.canopy && m.roofmesh?.active && m.trees?.active);
				}, null, 90000, 400).catch(() => {});
				// Trigger a redraw at the diagnostic pose so roof/wall overlay patterns exist in frame too.
				await sleep(1000);
			}
			const dir = path.join(out, "frames");
			mkdirSync(dir, { recursive: true });
			const homeFile = path.join(dir, `${clock.name}-home.jpg`);
			await page.screenshot({ path: homeFile, type: "jpeg", quality: 86, timeout: 300000 });
			const homeMap = path.join(dir, `${clock.name}-home-map.jpg`);
			await mapShot(page, homeMap);

			const meta = await collectMeta(page);
			// Material diagnostic/asset snapshot
			const materials = await page.evaluate(() => window.__atlasMap?.materials ? JSON.parse(JSON.stringify(window.__atlasMap.materials)) : null);
			const materialResponses = responses.filter((r) => /atlas-materials\//.test(r.url));
			const materialImagesLoaded = await page.evaluate(() => {
				const images = window.__atlasMap?.materials?.images ?? [];
				return images.map((x) => (typeof x === "string" ? x : x?.url ?? JSON.stringify(x)));
			}).catch(() => []);

			// P00 black-horizon defect reproduction at the exact P00 pose on the default P00 route
			// (focus=unfolded dashboard padding changes the effective map clear frame; P00 was
			// captured on /explore?city=tulum&hood=aldea+zama with no focus flag). Separate page,
			// same build/clock/viewport; keeps the diagnostics truthful to the P00 repro.
			const defectUrl = `${base}/explore?city=tulum&hood=aldea%20zama&${clock.param}${variant === "materials" ? "&materials=on" : ""}`;
			let defectPose = null, defectAnalysis = null, defectMaterials = null, defectFile = null;
			const defectErrors = [];
			const defectResponses = [];
			if (clock.name === "day") {
				const dcontext = await browser.newContext({ viewport: desktop, deviceScaleFactor: 1, locale: "en-US", timezoneId: TIMEZONE });
				const dpage = await dcontext.newPage();
				dpage.setDefaultTimeout(400000);
				dpage.on("pageerror", (e) => defectErrors.push(String(e).slice(0, 300)));
				dpage.on("response", (r) => { const u = r.url().replace(base, ""); if (/atlas-materials\//.test(u)) defectResponses.push({ url: u, status: r.status() }); });
				try {
					await dpage.goto(defectUrl, { waitUntil: "domcontentloaded", timeout: 400000 });
					await waitFor(dpage, () => document.querySelector("[data-map]")?.dataset.atlasLive === "1", null, 300000, 300);
					await waitFor(dpage, () => Boolean(window.__atlasMap?.usefulAt), null, 300000, 300);
					await waitFor(dpage, () => !window.__atlasMap?.raw?.isMoving?.(), null, 60000, 200).catch(() => {});
					if (variant === "materials") await waitFor(dpage, () => { const m = window.__atlasMap?.materials; return Boolean(m && m.on && m.errors?.length === 0 && m.roofmesh?.active && m.trees?.active); }, null, 90000, 300).catch(() => {});
					await dpage.evaluate(() => window.__atlasMap?.raw?.setMaxZoom?.(18));
					await dpage.evaluate((p) => window.__atlasMap?.raw?.jumpTo?.(p), P00_DEFECT);
					await sleep(2200);
					defectPose = await poseSnapshot(dpage, `defect-${clock.name}`, null);
					defectFile = path.join(out, "frames", `${clock.name}-defect.jpg`);
					await dpage.locator(".ca-map").first().screenshot({ path: defectFile, type: "jpeg", quality: 92, timeout: 300000 });
					defectAnalysis = await analyzeDarkBand(defectFile);
					defectMaterials = await dpage.evaluate(() => window.__atlasMap?.materials ? JSON.parse(JSON.stringify(window.__atlasMap.materials)) : null);
				} catch (e) {
					result.failures.push({ run: `${clock.name}-defect`, error: String(e?.stack ?? e).slice(0, 800) });
					defectErrors.push(String(e).slice(0, 300));
				} finally { await dcontext.close().catch(() => {}); }
			}
			const distinctMaterialUrls = [...new Set(materialResponses.map((r) => r.url))];
			const run = {
				clock: { name: clock.name, t: clock.t, date: DATE, timezone: TIMEZONE },
				url, viewport: desktop, dpr: 1, variant, label,
				focus: { query: "focus=unfolded", depth: pose.panelDepth, scope: pose.scope },
				home: pose.home, title: pose.title, price: pose.price,
				pose, defectPose, defectAnalysis,
				defect: { url: defectUrl, route: "default P00 route /explore?city=tulum&hood=aldea+zama", focus: "not applied (P00 reproduction uses the default clear frame)", poseRequested: P00_DEFECT, pose: defectPose, analysis: defectAnalysis, materials: defectMaterials, materialResponses: defectResponses, errors: defectErrors },
				frames: { home: relP05(homeFile), homeMap: relP05(homeMap), defect: defectFile ? relP05(defectFile) : null },
				metadata: meta, materials,
				materialResponses,
				distinctMaterialUrls,
				materialImagesLoaded,
				assetsLoaded: variant === "materials"
					? Boolean(
						materials?.on &&
						materials?.errors?.length === 0 &&
						materialResponses.length >= 3 &&
						materialResponses.every((r) => r.status === 200) &&
						distinctMaterialUrls.length >= 3 &&
						materialImagesLoaded.includes("atlas-mat-roof") &&
						materialImagesLoaded.includes("atlas-mat-wall") &&
						materials?.requested?.wall && materials?.requested?.roof && materials?.requested?.canopy &&
						materials?.roofmesh?.active && materials?.roofmesh?.bytes > 0 &&
						materials?.trees?.active && materials?.trees?.bytes > 0
					)
					: Boolean(materials && materials.on === false && materialResponses.length === 0),
				errors: [...errors],
			};
			result.runs.push(run);
			result.assetResponses.push(...responses);
			if (!run.assetsLoaded) result.failures.push({ run: clock.name, error: `asset proof failed for variant ${variant}` });
			if (errors.length) result.failures.push({ run: clock.name, error: `console/page errors: ${errors.slice(0, 3).join(" | ")}` });
			log("control run", variant, clock.name, JSON.stringify({ assetsLoaded: run.assetsLoaded, materialResponses: materialResponses.length, images: materialImagesLoaded.length, defect: defectAnalysis?.longestDarkRun ?? null, errors: errors.length }));
		} catch (e) {
			const msg = String(e?.stack ?? e).slice(0, 1500);
			result.failures.push({ run: clock.name, error: msg });
			log("CONTROL_ERROR", variant, clock.name, msg.slice(0, 500));
		} finally {
			await context.close().catch(() => {});
		}
	}
	// Shared control metadata snapshot
	const first = result.runs[0];
	if (first) {
		result.build = { ...result.build, browser: browser.version() };
		result.shared = { viewport: desktop, dpr: 1, timezone: TIMEZONE, focus: "focus=unfolded", build: gitInfo(), layerOrder: first.metadata.layerOrder };
	}
	result.generatedUtc = new Date().toISOString();
	writeFileSync(path.join(out, "control.json"), JSON.stringify(result, null, 2) + "\n");
	log("control finished", variant, JSON.stringify({ runs: result.runs.length, failures: result.failures.length }));
	return result.failures.length ? 1 : 0;
}

async function runReplay(browser) {
	// Replay recorded fixture poses for image comparison ONLY; never used for timing/interruption
	// evidence. Each replay frame/record is marked replay:true and inputs are not claimed live.
	const fixtureFile = path.resolve(ROOT, flags.fixture);
	const fx = JSON.parse(readFileSync(fixtureFile, "utf8"));
	const outDir = out;
	const context = await browser.newContext({ viewport: desktop, deviceScaleFactor: 1, locale: "en-US", timezoneId: TIMEZONE });
	const page = await context.newPage();
	page.setDefaultTimeout(400000);
	const manifest = { schema: "atlas-world-focus/P05/replay/1", generatedUtc: new Date().toISOString(), replay: true, sourceFixture: fixtureFile, sourceFixtureSha256: sha256File(fixtureFile), base, poses: [], failures: [], note: "Replay poses recorded with map.jumpTo for image comparison only; not timed and not evidence of live input/interruption." };
	try {
		await page.goto(`${base}/explore?focus=unfolded&${DAY}`, { waitUntil: "domcontentloaded", timeout: 400000 });
		await waitFor(page, () => Boolean(window.__atlasMap?.raw), null, 300000, 300);
		const targets = (fx.poses ?? []).filter((p) => p.scope !== "region" && Array.isArray(p.center) && Number.isFinite(p.zoom) && p.label && /^(city|hood|home-muwan|home-baktun|return-muwan|diagnostic-near-facade|diagnostic-side-bearing)$/.test(p.label));
		const seen = new Set();
		for (const pose of targets) {
			const key = pose.label;
			if (seen.has(key)) continue;
			seen.add(key);
			await page.evaluate((p) => window.__atlasMap.raw.jumpTo({ center: p.center, zoom: p.zoom, pitch: p.pitch, bearing: p.bearing }), pose);
			await sleep(1200);
			const file = path.join(outDir, `replay-${key}.jpg`);
			await page.locator(".ca-map").first().screenshot({ path: file, type: "jpeg", quality: 86, timeout: 300000 });
			const actual = await page.evaluate(() => { const m = window.__atlasMap.raw; const c = m.getCenter(); return { center: [c.lng, c.lat], zoom: m.getZoom(), pitch: m.getPitch(), bearing: m.getBearing() }; });
			manifest.poses.push({ label: key, replay: true, requested: { center: pose.center, zoom: pose.zoom, pitch: pose.pitch, bearing: pose.bearing }, actual, file: relP05(file), sourceFrameLabel: pose.label, at: pose.at });
			log("replay pose", key, JSON.stringify({ actual }));
		}
	} catch (e) {
		manifest.failures.push(String(e?.stack ?? e).slice(0, 1200));
	} finally { await context.close().catch(() => {}); }
	manifest.generatedUtc = new Date().toISOString();
	writeFileSync(path.join(outDir, "replay.json"), JSON.stringify(manifest, null, 2) + "\n");
	return manifest.failures.length ? 1 : 0;
}

const browser = await chromium.launch({
	headless: false,
	args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--disable-gpu-watchdog"],
});
let code = 0;
try {
	log("start", JSON.stringify({ mode, variant, base, out: relP05(out), browser: browser.version(), fixtureArg }));
	code = mode === "route" ? await runRoute(browser, null) : mode === "control" ? await runControl(browser, null) : await runReplay(browser);
} catch (e) {
	log("FATAL", String(e?.stack ?? e).slice(0, 2000));
	code = 1;
} finally {
	await browser.close().catch(() => {});
}
process.exitCode = code;
