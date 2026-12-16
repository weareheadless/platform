#!/usr/bin/env node
/**
 * P07d shared Three.js B lifecycle + Stop D capture harness (headed Chromium under Xvfb,
 * one browser at a time, SwiftShader software WebGL2).
 *
 *   xvfb-run -a -s "-screen 0 1600x1000x24" node scripts/capture-atlas-world-p07d.mjs \
 *     --base http://127.0.0.1:4348 \
 *     --ssr-control http://127.0.0.1:4350 \
 *     --ssr-control-prefix /home/admin/p07d-base-1851c34 \
 *     --only controls,lifecycle,journey,visual
 *
 * Sections write into docs/evidence/atlas-world-focus/P07d/capture.json (merged by --only).
 * Large raw 1x journey clip frames and side-by-side films live under /home/admin/atlas-p07d-films
 * (outside git) and are referenced with hashes in capture/run/comparison JSON.
 */
import { createRequire } from "node:module";
import { execSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const sharp = createRequire("/home/admin/headless-platform/")("sharp");

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const P07D = path.join(ROOT, "docs", "evidence", "atlas-world-focus", "P07d");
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
const OUT = path.resolve(ROOT, flags.out ?? path.relative(ROOT, P07D));
if (!(OUT === P07D || OUT.startsWith(P07D + path.sep))) {
	console.error(`REFUSED output ${OUT}: must be inside ${P07D}`);
	process.exit(2);
}
const FILMS = path.resolve(flags.films ?? "/home/admin/atlas-p07d-films");
if (!FILMS.startsWith("/home/admin/")) {
	console.error(`REFUSED films dir ${FILMS}: must be under /home/admin`);
	process.exit(2);
}
const only = typeof flags.only === "string" ? new Set(flags.only.split(",").map((x) => x.trim()).filter(Boolean)) : null;
const want = (name) => !only || only.has(name);
const variantFilter = typeof flags.variant === "string" ? flags.variant : "both";
if (!["A", "B", "both"].includes(variantFilter)) { console.error("unknown --variant (A|B|both)"); process.exit(2); }
const fixtureArg = typeof flags.fixture === "string" ? flags.fixture : null;
const capturePath = path.join(OUT, "capture.json");
for (const sub of ["logs", "frames/journey", "frames/comparison", "frames/lifecycle", "frames/visual", "frames/close", "frames/lod", "frames/coast", "frames/night", "frames/reverse", "frames/contact", "motion", "checks"]) {
	mkdirSync(path.join(OUT, sub), { recursive: true });
}
mkdirSync(path.join(FILMS, "clips"), { recursive: true });
mkdirSync(path.join(FILMS, "journey"), { recursive: true });
const logFile = path.join(OUT, "logs", "capture-p07d.log");
const log = (...args) => {
	const line = `[${new Date().toISOString()}] ` + args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ");
	appendFileSync(logFile, line + "\n");
	console.log(line);
};
const rel = (p) => path.relative(OUT, p).split(path.sep).join("/");
const relFilm = (p) => path.relative(FILMS, p).split(path.sep).join("/");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha256Text = (t) => createHash("sha256").update(t).digest("hex");
const sha256File = (p) => createHash("sha256").update(readFileSync(p)).digest("hex");
const round = (n, d = 3) => Math.round(Number(n) * 10 ** d) / 10 ** d;

const DAY = "t=12:30&date=2026-12-12";
const NIGHT = "t=21:00&date=2026-12-12";
const DATE = "2026-12-12";
const TIMEZONE = "America/Cancun";
const HOME_ROUTE = "/explore?focus=unfolded&city=tulum&hood=aldea%20zama&dev=muwan";
const REGION_ROUTE = "/explore?focus=unfolded";
const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
// Frozen P06a fixture local ENU -> lon/lat constants (diagnostic projection only, from P06 docs).
const ORIGIN = [-87.4632, 20.1925];
const MPD_LON = 104473.04329359377;
const MPD_LAT = 110574;
const ll = (e, n) => [ORIGIN[0] + e / MPD_LON, ORIGIN[1] + n / MPD_LAT];
const SEAM_BOXES = [
	{ id: "15/8422/14506#350", short: "350", minE: 85.86176612680828, minN: 95.98012281541918, maxE: 97.91116457547446, maxN: 116.85632815461294, h: 12.6 },
	{ id: "15/8422/14506#349", short: "349", minE: 74.93324851321402, minN: 92.3615886653627, maxE: 87.26286455766201, maxN: 113.51613087720872, h: 12.6 },
	{ id: "15/8423/14506#356", short: "356", minE: 142.46590871663238, minN: 162.50559879771902, maxE: 165.16361762911714, maxN: 176.144713721998, h: 16.8 },
];
const SEAM_CENTER = [-87.461987, 20.19377];
const SEA_POSE = { center: [-87.405, 20.195], zoom: 16.2, pitch: 82, bearing: 175 };
const CROWN_POSE = { center: [-87.4626, 20.1929], zoom: 17.2, pitch: 35, bearing: 0 };
const LOD_POSES = {
	massing: { center: SEAM_CENTER, zoom: 13.6, pitch: 35, bearing: 20 },
	material: { center: SEAM_CENTER, zoom: 16.4, pitch: 35, bearing: 20 },
	relief: { center: SEAM_CENTER, zoom: 19.2, pitch: 35, bearing: 20 },
};
const CLOSE_POSES = {
	buildingA_bearing1: { center: ll(88.5, 104.5), zoom: 20.35, pitch: 44, bearing: 290, building: "350" },
	buildingA_bearing2: { center: ll(88.5, 104.5), zoom: 20.35, pitch: 44, bearing: 332, building: "350" },
	buildingB_bearing1: { center: ll(835, 841), zoom: 20.0, pitch: 38, bearing: 200, building: "9" },
	buildingB_bearing2: { center: ll(835, 841), zoom: 20.0, pitch: 38, bearing: 245, building: "9" },
	// Diagnostic gable from the frozen P06 gable fixture (24 recessed openings/jambs) labelled
	// separately from the two real buildings above; proves jamb reveal/occlusion at two bearings.
	gable_bearing1: { center: ll(240, 120), zoom: 20.3, pitch: 45, bearing: 290, building: "synthetic:gable-20deg" },
	gable_bearing2: { center: ll(240, 120), zoom: 20.3, pitch: 45, bearing: 332, building: "synthetic:gable-20deg" },
	crown_bearing1: { center: ll(194.6, 154.2), zoom: 19.8, pitch: 38, bearing: 200, crown: true },
	crown_bearing2: { center: ll(194.6, 154.2), zoom: 19.8, pitch: 38, bearing: 255, crown: true },
};
const KNOWN_CONTEXT_RACE = /Cannot read properties of null \(reading 'projection'\)/;

function gitInfo() {
	try {
		const head = execSync("git rev-parse HEAD", { cwd: ROOT }).toString().trim();
		const branch = execSync("git rev-parse --abbrev-ref HEAD", { cwd: ROOT }).toString().trim();
		const porcelain = execSync("git status --porcelain", { cwd: ROOT }).toString();
		const dirtyPaths = porcelain.split("\n").filter(Boolean);
		return { branch, head, commit: head, dirty: dirtyPaths.length > 0, dirtyPaths: dirtyPaths.slice(0, 200) };
	} catch (e) { return { error: String(e).slice(0, 200) }; }
}
function mapAssetManifest() {
	const p = path.join(ROOT, "front/src/designs/atlas/map-assets.json");
	const m = JSON.parse(readFileSync(p, "utf8"));
	return { mapAssetSet: m.hash, manifestSha256: sha256File(p) };
}
function fixtureHash() {
	const dir = path.join(ROOT, "docs/evidence/atlas-world-focus/P06/geometry/fixtures");
	const names = ["seam-block-real.json", "courtyard.json", "multipart.json", "gable.json"];
	try {
		const h = createHash("sha256");
		for (const name of names) h.update(`${name}:${sha256File(path.join(dir, name))}\n`);
		return h.digest("hex");
	} catch { return null; }
}
function classifyUrl(url) {
	const u = url.replace(base, "");
	const strip = u.split("?")[0];
	const kind = [];
	if (/\/(three\.module\.min|three\.core\.min)\.js$/.test(strip) || /\/vendor\/three-0\.180\.0\//.test(strip)) kind.push("three");
	if (/\/world-shared\/(adapter|geometry|projection|context|enhancements)\.ts$/.test(strip) || /\/_front\/adapter\.[A-Za-z0-9_-]+\.js$/.test(strip)) kind.push("adapterModule");
	if (/\/world\/native\.ts$/.test(strip) || /\/_front\/native\.[A-Za-z0-9_-]+\.js$/.test(strip)) kind.push("nativeModule");
	if (/\/atlas-world-preview\/block\.json$/.test(strip)) kind.push("fixture");
	if (/\/atlas-world\/bebe1761b8cd\/(facade-modular|roofscape-modular|canopy-cutout)/.test(strip)) kind.push("kitTexture");
	if (/\/atlas-map\/[0-9a-f]+\/trees\.(bin|index\.json)$/.test(strip)) kind.push("treesArchive");
	if (/\/atlas-map\/[0-9a-f]+\//.test(strip)) kind.push("mapAsset");
	if (/\.(woff2?|ttf)$/.test(strip)) kind.push("font");
	if (/\.(js|mjs|ts)$/.test(strip)) kind.push("module");
	return kind;
}
function attachObservers(page) {
	const requests = [], responses = [], consoleErrors = [], pageErrors = [];
	page.on("request", (req) => {
		const url = req.url();
		requests.push({ url: url.replace(base, ""), kind: classifyUrl(url), resourceType: req.resourceType() });
	});
	page.on("response", (r) => {
		const url = r.url();
		const kinds = classifyUrl(url);
		const asset = kinds.some((k) => ["fixture", "kitTexture", "treesArchive", "mapAsset"].includes(k));
		const h = (() => { try { return r.headers(); } catch { return {}; } })();
		let len = Number(h["content-length"] || 0) || null;
		if (r.status() >= 400 || asset) responses.push({ status: r.status(), url: url.replace(base, ""), resourceType: r.request().resourceType(), kinds, contentLength: len });
	});
	page.on("console", (msg) => {
		if (msg.type() !== "error") return;
		const loc = msg.location?.() ?? {};
		if (/Failed to load resource.*404/.test(msg.text()) && /\/favicon\.ico$/.test(loc.url ?? "")) return;
		consoleErrors.push({ text: msg.text().slice(0, 300), url: (loc.url ?? "").replace(base, "") });
	});
	page.on("pageerror", (e) => pageErrors.push({ message: e.message, stack: String(e.stack ?? "").slice(0, 900) }));
	return { requests, responses, consoleErrors, pageErrors };
}
function summarizeNetwork(requests, responses) {
	const pick = (kind) => requests.filter((r) => r.kind.includes(kind));
	const assetKinds = ["fixture", "kitTexture", "treesArchive", "mapAsset"];
	const assetResponses = responses.filter((r) => (r.kinds ?? []).some((k) => assetKinds.includes(k)));
	const badResponses = responses.filter((r) => r.status >= 400);
	const three = pick("three");
	const adapter = pick("adapterModule");
	const native = pick("nativeModule");
	return {
		totalRequests: requests.length,
		threeRequests: three.length, threeUrls: three.map((r) => r.url),
		adapterRequests: adapter.length, adapterUrls: adapter.map((r) => r.url),
		nativeModuleRequests: native.length,
		fixtureRequests: pick("fixture").length,
		kitTextureRequests: pick("kitTexture").length,
		treesArchiveRequests: pick("treesArchive").length,
		assetRequests: assetKinds.reduce((s, k) => s + pick(k).length, 0),
		assetResponses: assetResponses.map((r) => ({ status: r.status, url: r.url, kinds: r.kinds ?? [], contentLength: r.contentLength ?? null })),
		badResponses,
		allAssetResponsesOk: assetResponses.length > 0 && assetResponses.every((r) => r.status === 200 || r.status === 206) && badResponses.length === 0,
	};
}
async function waitFor(page, fn, arg = null, timeout = 240000, interval = 350) {
	const end = Date.now() + timeout;
	while (Date.now() < end) {
		try { if (await page.evaluate(fn, arg)) return true; } catch {}
		await sleep(interval);
	}
	return false;
}
async function waitSharedReady(page, label, timeout = 240000) {
	const ok = await waitFor(page, () => {
		const st = window.__atlasMap?.world?.shared?.stats?.();
		return Boolean(st && !st.failed && st.ready && st.frames >= 1);
	}, null, timeout, 400);
	if (!ok) {
		const st = await page.evaluate(() => window.__atlasMap?.world?.shared?.stats?.() ?? null).catch(() => null);
		throw new Error(`${label}: shared layer not ready: ${JSON.stringify(st)?.slice(0, 600)}`);
	}
}
async function waitNativeAReady(page, label, timeout = 240000) {
	const ok = await waitFor(page, () => {
		const st = window.__atlasMap?.world?.stats?.();
		return Boolean(st && st.mode === "both" && st.architecture?.ready === true && st.foliage?.ready === true);
	}, null, timeout, 400);
	if (!ok) {
		const st = await page.evaluate(() => window.__atlasMap?.world?.stats?.() ?? null).catch(() => null);
		throw new Error(`${label}: native A world not ready: ${JSON.stringify(st)?.slice(0, 600)}`);
	}
}
async function waitVariantReady(page, variant, label, timeout = 240000) {
	if (variant === "B") await waitSharedReady(page, label, timeout);
	else await waitNativeAReady(page, label, timeout);
}
async function waitSharedFrame(page) {
	const before = await page.evaluate(() => window.__atlasMap?.world?.shared?.stats?.()?.frames ?? 0);
	await page.evaluate(() => { try { window.__atlasMap?.raw?.triggerRepaint?.(); } catch {} });
	const ok = await waitFor(page, (b) => (window.__atlasMap?.world?.shared?.stats?.()?.frames ?? 0) > b, before, 30000, 120);
	await sleep(140);
	return ok;
}
async function waitDescentSettled(page, timeout = 120000) {
	return waitFor(page, () => {
		const w = window.__atlasMap;
		const map = w?.raw;
		const ws = document.querySelector("[data-workspace]");
		return Boolean(map) && w?.descending !== true && !map.isMoving?.() && (!ws || ws.dataset.journey !== "moving");
	}, null, timeout, 200);
}
async function waitVariantFrame(page, variant) {
	if (variant === "B") return waitSharedFrame(page);
	await page.evaluate(() => { try { window.__atlasMap?.raw?.triggerRepaint?.(); } catch {} });
	await sleep(260);
	return true;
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
		for (const sel of [".ca-head", ".cf__sheet", ".cw__rail", ".cw__context", ".cw__subject", ".cw__sheet-close", ".cw__reveal-card", ".cw__lantern", ".cw__pins", ".cw__pins *", ".ca-map__hud--info", ".ca-map__hud--br", ".cw__stage-tools", ".maplibregl-ctrl-scale", ".cf__homes"]) {
			for (const el of document.querySelectorAll(sel)) {
				if (!el.contains(map) && !map.contains(el)) el.style.visibility = "hidden";
			}
		}
	});
	await sleep(180);
}
async function shotPage(page, file, quality = 86) {
	mkdirSync(path.dirname(file), { recursive: true });
	await page.screenshot({ path: file, type: "jpeg", quality, timeout: 120000 });
	const st = statSync(file);
	return { file: rel(file), abs: file, bytes: st.size, sha256: sha256File(file) };
}
async function shotMap(page, file, quality = 88) {
	mkdirSync(path.dirname(file), { recursive: true });
	const box = await page.locator(".ca-map").first().boundingBox();
	if (!box || box.width < 10 || box.height < 10) throw new Error("map bounding box unavailable");
	const clip = { x: Math.max(0, box.x), y: Math.max(0, box.y), width: Math.min(box.width, 6000), height: Math.min(box.height, 6000) };
	await page.screenshot({ path: file, type: "jpeg", quality, clip, timeout: 120000 });
	const st = statSync(file);
	return { file: rel(file), abs: file, bytes: st.size, sha256: sha256File(file), clip };
}
async function jump(page, pose) {
	await page.evaluate((p) => {
		const m = window.__atlasMap?.raw;
		m?.setMaxZoom?.(22);
		m?.setPadding?.({ top: 0, bottom: 0, left: 0, right: 0 });
		m?.jumpTo?.(p);
		m?.triggerRepaint?.();
	}, pose);
	await sleep(320);
}
async function perfSnapshot(page) {
	return page.evaluate(() => {
		const entries = performance.getEntriesByType("resource").map((e) => ({
			name: e.name.replace(location.origin, ""), initiatorType: e.initiatorType,
			startTime: Math.round(e.startTime * 100) / 100, responseEnd: Math.round(e.responseEnd * 100) / 100,
			duration: Math.round(e.duration * 100) / 100,
			transferSize: e.transferSize ?? null, encodedBodySize: e.encodedBodySize ?? null, decodedBodySize: e.decodedBodySize ?? null,
		}));
		const marks = performance.getEntriesByType("mark").map((e) => ({ name: e.name, startTime: Math.round(e.startTime * 100) / 100 }));
		const nav = performance.getEntriesByType("navigation")[0];
		const api = window.__atlasMap;
		let glRenderer = null, glVersion = null;
		try {
			const c = api?.raw?.getCanvas?.();
			const gl = c?.getContext?.("webgl2") || c?.getContext?.("webgl");
			const ext = gl?.getExtension?.("WEBGL_debug_renderer_info");
			glRenderer = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : null;
			glVersion = gl?.getParameter?.(gl.VERSION) ?? null;
		} catch {}
		return {
			entries, marks, glRenderer, glVersion,
			navigation: nav ? { domContentLoaded: Math.round(nav.domContentLoadedEventEnd), loadEventEnd: Math.round(nav.loadEventEnd), transferSize: nav.transferSize ?? null, decodedBodySize: nav.decodedBodySize ?? null } : null,
			api: { liveAt: api?.liveAt ?? null, usefulAt: api?.usefulAt ?? null, handoverAt: api?.handoverAt ?? null },
		};
	});
}
function summarizeResources(perf) {
	const entries = perf?.entries ?? [];
	const sum = (arr, key) => arr.reduce((s, e) => s + (Number(e[key]) || 0), 0);
	const isAtlas = (n) => /\/atlas-(world|map|materials|world-preview)|\/world-shared\/|three|facade-modular|roofscape-modular|canopy-cutout|trees\.(bin|index)|block\.json/.test(n);
	const atlas = entries.filter((e) => isAtlas(e.name));
	const modules = entries.filter((e) => /\.(ts|mjs|js)(\?|$)/.test(e.name) && !isAtlas(e.name));
	const fonts = entries.filter((e) => /\.(woff2?|ttf)(\?|$)/.test(e.name));
	const mapAssets = entries.filter((e) => /\/atlas-map\//.test(e.name));
	const kit = entries.filter((e) => /facade-modular|roofscape-modular|canopy-cutout/.test(e.name));
	const fixture = entries.filter((e) => /block\.json/.test(e.name));
	const engine = entries.filter((e) => /three|world-shared/.test(e.name));
	return {
		totalTransferBytes: sum(entries, "transferSize") + (Number(perf?.navigation?.transferSize) || 0),
		totalEncodedBodyBytes: sum(entries, "encodedBodySize"),
		resourceCount: entries.length,
		atlasTransferBytes: sum(atlas, "transferSize"),
		mapAssetTransferBytes: sum(mapAssets, "transferSize"),
		kitTransferBytes: sum(kit, "transferSize"),
		fixtureTransferBytes: sum(fixture, "transferSize"),
		lazyEngineTransferBytes: sum(engine, "transferSize") + sum(entries.filter((e) => /\/world\/native\.ts/.test(e.name)), "transferSize"),
		moduleTransferBytes: sum(modules, "transferSize"),
		fontTransferBytes: sum(fonts, "transferSize"),
		largest: [...entries].sort((a, b) => (b.transferSize || 0) - (a.transferSize || 0)).slice(0, 12).map((e) => ({ name: e.name, bytes: e.transferSize, initiator: e.initiatorType })),
		entries,
	};
}
async function measureFramePacing(page, durationMs = 1600) {
	return page.evaluate(async (ms) => {
		const times = [];
		const map = window.__atlasMap?.raw;
		let renders = 0;
		const onRender = () => { renders += 1; };
		map?.on?.("render", onRender);
		const t0 = performance.now();
		let last = t0;
		await new Promise((resolve) => {
			const tick = (now) => {
				if (now - t0 >= ms) { resolve(); return; }
				times.push(now - last);
				last = now;
				requestAnimationFrame(tick);
			};
			requestAnimationFrame(tick);
		});
		map?.off?.("render", onRender);
		const sorted = [...times].sort((a, b) => a - b);
		const q = (p) => sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] : null;
		const st = window.__atlasMap?.world?.shared?.stats?.() ?? null;
		return {
			durationMs: ms, rafCount: times.length,
			medianMs: q(0.5), p95Ms: q(0.95), maxMs: sorted[sorted.length - 1] ?? null,
			meanMs: times.length ? times.reduce((a, b) => a + b, 0) / times.length : null,
			fps: times.length ? times.length / (ms / 1000) : 0,
			mapRenderEvents: renders,
			adapterRenderTiming: st?.renderTiming ?? null,
			frames: st?.frames ?? null,
		};
	}, durationMs);
}
function summarizeShared(stats) {
	if (!stats) return null;
	return {
		ready: stats.ready, failed: stats.failed, error: stats.error, phase: stats.phase, frames: stats.frames,
		draws: stats.draws, triangles: stats.triangles, vertices: stats.vertices, glError: stats.glError,
		dayVisible: stats.dayVisible, opacity: stats.opacity, diagnosticMode: stats.diagnosticMode,
		renderTiming: stats.renderTiming, glState: stats.glState, framebuffer: stats.framebuffer,
		projection: stats.projection, camera: stats.camera, renderer: stats.renderer, library: stats.library,
		geometry: stats.geometry, foliage: stats.foliage, textures: stats.textures,
		enhancements: stats.enhancements, enhancementTiming: stats.enhancementTiming,
		ownership: stats.ownership, coarseTreesDisabled: stats.coarseTreesDisabled,
		probesVisible: stats.probesVisible, sentinel: stats.sentinel,
		timeline: stats.timeline, forbiddenCalls: stats.forbiddenCalls, disposed: stats.disposed,
		context: stats.context, kit: stats.kit, probeDefinitions: stats.probeDefinitions,
	};
}
function summarizeWorld(stats) {
	if (!stats) return null;
	return {
		mode: stats.mode, tier: stats.tier, ownership: stats.ownership, coarseTreesDisabled: stats.coarseTreesDisabled,
		fallbackEvents: stats.fallbackEvents, context: stats.context, orderRestored: stats.orderRestored,
		layerOrder: stats.layerOrder, originalOrder: stats.originalOrder, selection: stats.selection,
		sharedLifecycle: stats.sharedLifecycle,
		architecture: stats.architecture ? { ready: stats.architecture.ready, failed: stats.architecture.failed, error: stats.architecture.error, draws: stats.architecture.draws, triangles: stats.architecture.triangles, vertices: stats.architecture.vertices, tier: stats.architecture.lod?.activeTier, singleOpaqueOwner: stats.architecture.lod?.singleOpaqueOwner, glError: stats.architecture.glError, memory: stats.architecture.memory ?? null } : null,
		foliage: stats.foliage ? { ready: stats.foliage.ready, failed: stats.foliage.failed, error: stats.foliage.error, owner: stats.foliage.owner, draws: stats.foliage.draws, glError: stats.foliage.glError } : null,
	};
}
function layerStateSnapshot(page) {
	return page.evaluate(() => {
		const map = window.__atlasMap?.raw;
		if (!map) return null;
		const labelIds = ["places", "hood-name", "listing-name", "listing-cluster", "listing-cluster-count", "listing-dot", "road-names", "poi-label", "listing-price"];
		const labels = {};
		for (const id of labelIds) {
			const l = map.getLayer(id);
			let vis = null;
			try { vis = map.getLayoutProperty(id, "visibility") ?? null; } catch {}
			labels[id] = l ? { exists: true, type: l.type, visibility: vis } : { exists: false };
		}
		const order = (map.style && (map.style._order || map.style.order)) || map.getStyle?.().layers?.map((l) => l.id) || [];
		const custom = order.filter((id) => /^(atlas-|roofmesh)/.test(id));
		let listingsFeatures = null;
		try { listingsFeatures = map.getSource("listings")?._data?.features?.length ?? map.getSource("listings")?._data?.length ?? null; } catch {}
		return {
			order, custom, labelCount: Object.values(labels).filter((x) => x.exists).length, labelStateCount: Object.values(labels).filter((x) => x.exists).sort((a, b) => 0).length, labels,
			listingsFeatures, canvasCount: document.querySelectorAll(".ca-map canvas").length,
		};
	});
}
function revealSnapshot(page) {
	return page.evaluate(() => {
		const w = window.__atlasMap;
		const root = document.querySelector("[data-workspace]");
		const st = root?.__atlasWorkspaceApi?.state?.() ?? null;
		const rv = w?.reveal ?? null;
		let revealState = null, beacons = null, heroes = null, layers = null;
		try { revealState = rv?.state?.() ?? null; } catch {}
		try { beacons = rv?.beacons?.() ?? null; } catch {}
		try { heroes = rv?.heroes?.() ?? null; } catch {}
		try { layers = rv?.layers?.() ?? null; } catch {}
		const card = document.querySelector(".cw__reveal-card");
		const lantern = document.querySelector(".cw__lantern");
		return {
			open: Boolean(revealState?.open), slug: revealState?.slug ?? null, revealState,
			beacons, heroes, layers, datasetReveal: root?.dataset?.reveal ?? null,
			home: st?.home ?? null, scope: st?.scope ?? null,
			card: card ? { slug: card.dataset.revealCard ?? null, text: (card.textContent ?? "").trim().slice(0, 80) } : null,
			lantern: lantern ? { slug: lantern.dataset.revealSlug ?? null } : null,
			subjectName: document.querySelector(".cw__subject-name")?.textContent?.trim() ?? null,
			subjectPrice: document.querySelector(".cw__subject-price")?.textContent?.trim().replace(/\s+/g, " ") ?? null,
			readingOpen: document.querySelector(".cw__context")?.classList?.contains("is-open") ?? null,
		};
	});
}
async function pickingSnapshot(page) {
	return page.evaluate(() => {
		const map = window.__atlasMap?.raw;
		const w = window.__atlasMap;
		try {
			const f = map.queryRenderedFeatures(undefined, { layers: ["listing-dot"] });
			const sel = f.find((x) => x.properties?.slug === "muwan") ?? f[0];
			if (!sel) return { ok: false, count: f.length };
			const p = map.project(sel.geometry.coordinates);
			const hit = map.queryRenderedFeatures([[p.x - 2, p.y - 2], [p.x + 2, p.y + 2]], { layers: ["listing-dot"] });
			return { ok: true, count: f.length, slug: sel.properties?.slug ?? null, hit: hit.length, hitSlug: hit[0]?.properties?.slug ?? null };
		} catch (e) { return { ok: false, error: String(e?.message ?? e) }; }
	});
}
async function fullWorldSnapshot(page, variant) {
	const baseSnap = await page.evaluate((v) => {
		const w = window.__atlasMap;
		const s = w?.world?.shared?.stats?.() ?? null;
		const ws = w?.world?.stats?.() ?? null;
		const r = w?.raw;
		const order = (r?.style && (r.style._order || r.style.order)) || r?.getStyle?.().layers?.map((l) => l.id) || [];
		const layerIx = order.indexOf("atlas-world-shared");
		const flatIx = order.indexOf("buildings-flat");
		const filterFor = (id) => { try { return JSON.stringify(r?.getFilter?.(id) ?? null); } catch { return null; } };
		return {
			variant: v,
			shared: s ? {
				ready: s.ready, failed: s.failed, error: s.error, phase: s.phase, frames: s.frames, draws: s.draws, triangles: s.triangles,
				glError: s.glError, glState: s.glState, framebuffer: s.framebuffer, projection: s.projection, camera: s.camera,
				renderer: s.renderer, geometry: s.geometry, foliage: s.foliage, textures: s.textures,
				enhancements: s.enhancements, ownership: s.ownership, coarseTreesDisabled: s.coarseTreesDisabled,
				forbiddenCalls: s.forbiddenCalls, disposed: s.disposed, context: s.context, timeline: s.timeline,
				renderTiming: s.renderTiming, diagnosticMode: s.diagnosticMode,
				debug: s.debug ? { renderInfo: s.debug.renderInfo, sceneChildren: s.debug.sceneChildren, visibleMeshes: s.debug.visibleMeshes, materialsPresent: s.debug.materialsPresent } : null,
			} : null,
			world: ws ? {
				on: true, mode: ws.mode, tier: ws.tier, ownership: ws.ownership, coarseTreesDisabled: ws.coarseTreesDisabled,
				fallbackEvents: ws.fallbackEvents, context: ws.context, orderRestored: ws.orderRestored,
				layerOrder: ws.layerOrder, originalOrder: ws.originalOrder, selection: ws.selection, sharedLifecycle: ws.sharedLifecycle,
				architecture: ws.architecture ? { ready: ws.architecture.ready, failed: ws.architecture.failed, draws: ws.architecture.draws, tier: ws.architecture.lod?.activeTier, glError: ws.architecture.glError } : null,
				foliage: ws.foliage ? { ready: ws.foliage.ready, failed: ws.foliage.failed, owner: ws.foliage.owner, draws: ws.foliage.draws, glError: ws.foliage.glError } : null,
			} : { on: false },
			order, customLayers: order.filter((id) => /^(atlas-|roofmesh)/.test(id)), layerIx, flatIx,
			filterBuildingsWall: filterFor("buildings-wall"), filterBuildingsFlat: filterFor("buildings-flat"),
			hasSharedLayer: Boolean(r?.getLayer?.("atlas-world-shared")), hasBeacon: Boolean(r?.getLayer?.("atlas-beacon")),
			hasTrees: Boolean(r?.getLayer?.("atlas-trees")), hasSea: Boolean(r?.getLayer?.("atlas-sea")), hasMiniature: Boolean(r?.getLayer?.("atlas-miniature")),
			hasShadows: Boolean(r?.getLayer?.("atlas-shadows")), hasRoofmesh: Boolean(r?.getLayer?.("roofmesh")),
			apiLifecycle: w?.world?.shared?.lifecycle?.() ?? null,
			ambient: w?.miniature?.stats?.()?.driver ?? null,
		};
	}, variant);
	baseSnap.layers = await layerStateSnapshot(page);
	baseSnap.reveal = await revealSnapshot(page);
	baseSnap.picking = await pickingSnapshot(page);
	return baseSnap;
}
async function collectMeta(page) {
	return page.evaluate(() => {
		const map = window.__atlasMap?.raw;
		const root = document.querySelector("[data-workspace]");
		const params = new URLSearchParams(location.search);
		let renderer = null, version = null;
		try {
			const gl = map?.getCanvas?.().getContext?.("webgl2") || map?.getCanvas?.().getContext?.("webgl");
			const ext = gl?.getExtension("WEBGL_debug_renderer_info");
			renderer = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : null;
			version = gl?.getParameter?.(gl.VERSION) ?? null;
		} catch {}
		return {
			viewport: { width: innerWidth, height: innerHeight }, dpr: devicePixelRatio,
			locale: document.documentElement.lang || navigator.language,
			timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
			clock: { t: params.get("t"), date: params.get("date"), source: window.__atlasMap?.clock?.() ?? null },
			switches: { focus: params.get("focus"), world: params.get("world"), enhance: params.get("enhance"), look: window.__atlasMap?.look ?? null },
			device: {
				userAgent: navigator.userAgent, platform: navigator.platform, hardwareConcurrency: navigator.hardwareConcurrency,
				deviceMemory: navigator.deviceMemory ?? null, maxTouchPoints: navigator.maxTouchPoints,
				glRenderer: renderer, glVersion: version, headedChromiumUnderXvfb: true,
			},
			map: map ? { zoom: map.getZoom(), pitch: map.getPitch(), bearing: map.getBearing(), maxZoom: map.getMaxZoom(), pitchMax: map.getMaxPitch(), center: [map.getCenter().lng, map.getCenter().lat] } : null,
			rootDataset: root ? { scope: root.dataset.scope ?? null, focusDepth: root.dataset.focusDepth ?? null, focusClear: root.dataset.focusClear ?? null, focusTarget: root.dataset.focusTarget ?? null, reveal: root.dataset.reveal ?? null, journey: root.dataset.journey ?? null } : null,
		};
	});
}
function normalizeControlHtml(html, controlBase) {
	if (!ssrControlPrefix) return html;
	const cb = new URL(controlBase);
	const bb = new URL(base);
	let outHtml = html;
	const pairs = [
		[ssrControlPrefix.replace(/\/$/, ""), ROOT.replace(/\/$/, "")],
		[`http://${cb.host}`, `http://${bb.host}`], [cb.host, bb.host],
		[`${cb.hostname}%3A${cb.port}`, `${bb.hostname}%3A${bb.port}`], [`${cb.hostname}:${cb.port}`, `${bb.hostname}:${bb.port}`],
		[encodeURIComponent(`http://${cb.host}`), encodeURIComponent(`http://${bb.host}`)],
		[`${ssrControlPrefix}/`, `${ROOT}/`],
	];
	for (const [from, to] of pairs) outHtml = outHtml.split(from).join(to);
	return outHtml;
}
async function fetchRoute(targetBase, route) {
	try {
		const res = await fetch(`${targetBase}${route}`, { signal: AbortSignal.timeout(180000) });
		const buf = Buffer.from(await res.arrayBuffer());
		return { status: res.status, bytes: buf.length, sha256: sha256Text(buf), text: buf.toString("utf8") };
	} catch (e) { return { status: 0, bytes: 0, sha256: null, error: String(e?.message ?? e).slice(0, 200) }; }
}
async function checkDefaultSsr() {
	const refPath = path.join(ROOT, "docs/evidence/atlas-world-focus/P05/controls/default-ssr-check.json");
	const ref = JSON.parse(readFileSync(refPath, "utf8"));
	const rows = [];
	for (const r of ref.routes) {
		const cur = await fetchRoute(base, r.route);
		const row = { route: r.route, status: cur.status, sha256: cur.sha256, bytes: cur.bytes, controlStatus: null, controlSha256: null, controlNormalizedSha256: null, identical: false };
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
		normalizationNote: "Working-tree dev SSR compared byte-for-byte against committed 1851c34 control dev server after replacing only dev-injected origin/port and worktree path strings.",
		rows, allIdentical: rows.length === 4 && rows.every((r) => r.identical),
	};
}

// ============================================================================ controls + SSR
async function captureControls(browser) {
	const rec = { schema: "atlas-world-focus/P07d/controls/1", ssr: null, defaultRoute: null, nativeARoute: null, failures: [] };
	try {
		rec.ssr = await checkDefaultSsr();
		if (!rec.ssr.allIdentical) rec.failures.push({ what: "ssr", error: "default SSR documents not identical to 1851c34 control" });
		log("ssr", JSON.stringify({ allIdentical: rec.ssr.allIdentical, rows: rec.ssr.rows.map((r) => ({ route: r.route, identical: r.identical, status: r.status, controlStatus: r.controlStatus })) }));
	} catch (e) { rec.failures.push({ what: "ssr", error: String(e?.stack ?? e).slice(0, 1200) }); }
	const runRoute = async (name, worldQuery) => {
		const ctx = await browser.newContext({ viewport: DESKTOP, deviceScaleFactor: 1, timezoneId: TIMEZONE, reducedMotion: "reduce" });
		const page = await ctx.newPage();
		const obs = attachObservers(page);
		const url = `${base}${HOME_ROUTE}&${DAY}${worldQuery ? `&${worldQuery}` : ""}`;
		const r = { id: name, url: url.replace(base, ""), network: null, state: null, errors: obs.pageErrors, consoleErrors: obs.consoleErrors, responses: obs.responses };
		try {
			await page.goto(url, { waitUntil: "domcontentloaded", timeout: 200000 });
			const live = await waitFor(page, () => document.querySelector("[data-map]")?.dataset.atlasLive === "1", null, 240000, 350);
			const useful = await waitFor(page, () => Boolean(window.__atlasMap?.usefulAt), null, 180000, 300);
			await waitFor(page, () => !window.__atlasMap?.raw?.isMoving?.(), null, 60000, 250).catch(() => {});
			await sleep(800);
			r.live = live; r.useful = useful;
			r.state = await page.evaluate(() => {
				const w = window.__atlasMap;
				const ws = w?.world?.stats?.() ?? null;
				return {
					worldOn: Boolean(ws && ws.mode), worldMode: ws?.mode ?? null,
					sharedStats: Boolean(w?.world?.shared?.stats?.()),
					layers: w?.layers ?? null,
					atmosphere: w?.atmosphere ? { on: w.atmosphere.on, mode: w.atmosphere.mode } : null,
					customLayers: ((w?.raw?.style?._order || []).filter((id) => /^(atlas-|roofmesh)/.test(id))),
					ambient: w?.miniature?.stats?.()?.driver ?? null,
				};
			});
			r.network = summarizeNetwork(obs.requests, obs.responses);
			r.errors = obs.pageErrors; r.consoleErrors = obs.consoleErrors; r.responses = obs.responses;
			log("control route", name, JSON.stringify({ live, useful, worldOn: r.state.worldOn, three: r.network.threeRequests, adapter: r.network.adapterRequests, native: r.network.nativeModuleRequests }));
		} catch (e) { r.error = String(e?.stack ?? e).slice(0, 1400); }
		finally { await ctx.close().catch(() => {}); }
		return r;
	};
	rec.defaultRoute = await runRoute("default-desktop-day", "");
	if (rec.defaultRoute.error) rec.failures.push({ what: "defaultRoute", error: rec.defaultRoute.error });
	if (rec.defaultRoute.state?.worldOn) rec.failures.push({ what: "defaultRoute", error: "default route enabled world preview" });
	if (rec.defaultRoute.network?.threeRequests || rec.defaultRoute.network?.adapterRequests) rec.failures.push({ what: "defaultRoute", error: "default route requested Three.js or adapter" });
	if (rec.defaultRoute.errors?.length || rec.defaultRoute.consoleErrors?.length) rec.failures.push({ what: "defaultRoute", error: "page/console errors on default control" });
	rec.nativeARoute = await runRoute("native-a-desktop-day", "world=both&enhance=none");
	if (rec.nativeARoute.error) rec.failures.push({ what: "nativeARoute", error: rec.nativeARoute.error });
	if (rec.nativeARoute.network?.threeRequests || rec.nativeARoute.network?.adapterRequests) rec.failures.push({ what: "nativeARoute", error: "native A route requested Three.js or adapter" });
	if (rec.nativeARoute.errors?.length || rec.nativeARoute.consoleErrors?.length) rec.failures.push({ what: "nativeARoute", error: "page/console errors on native A control" });
	return rec;
}

// ============================================================================ lifecycle
async function lifecycleCheck(page, variant = "B") {
	const snap = await fullWorldSnapshot(page, variant);
	return snap;
}
function lifecycleCoreAssertions(core) {
	const checks = [];
	const add = (id, ok, detail) => checks.push({ id, ok: Boolean(ok), detail: ok ? null : detail });
	const base = core.baseline;
	add("baseline-shared-ready", base?.shared?.ready === true && base?.shared?.failed === false && base?.world?.ownership?.masked === true && base?.world?.coarseTreesDisabled === true, { shared: base?.shared?.phase, ownership: base?.world?.ownership?.masked, coarse: base?.world?.coarseTreesDisabled });
	add("baseline-ownership-4-keys", base?.world?.ownership?.keys?.keys?.length === 4 && base?.world?.ownership?.layers?.length === 4, base?.world?.ownership);
	add("baseline-order-shared-before-flat", base?.layerIx >= 0 && base?.flatIx >= 0 && base?.layerIx < base?.flatIx, { layerIx: base?.layerIx, flatIx: base?.flatIx });
	add("baseline-reveal-r7", base?.reveal?.open === true && base?.reveal?.slug === "muwan" && base?.reveal?.beacons >= 1 && base?.reveal?.card?.slug === "muwan" && base?.reveal?.lantern?.slug === "muwan", base?.reveal);
	add("baseline-picking", base?.picking?.ok === true && base?.picking?.slug === "muwan" && base?.picking?.hit >= 1, base?.picking);

	const rem = core.remove;
	add("remove-returns-and-disposes-once", rem?.api?.ok === true && rem?.api?.record?.disposedOnce === true && rem?.api?.record?.after?.phase === "disposed", rem?.api?.record ?? rem?.api);
	add("remove-disposal-counts", (rem?.api?.record?.after?.disposed?.total ?? 0) >= 20 && rem?.api?.record?.after?.disposed?.doubleDispose === 0 && rem?.api?.record?.after?.context?.onRemoveCount === 1, rem?.api?.record?.after?.disposed);
	add("remove-no-forbidden-or-force-context-loss", rem?.api?.record?.after?.forbiddenCalls?.forceContextLoss === 0 && rem?.api?.record?.after?.forbiddenCalls?.newContext === 0 && rem?.api?.record?.after?.forbiddenCalls?.setAnimationLoop === 0 && rem?.api?.record?.after?.forbiddenCalls?.setSize === 0 && rem?.api?.record?.after?.forbiddenCalls?.setPixelRatio === 0, rem?.api?.record?.after?.forbiddenCalls);
	add("remove-restores-native-filter-ownership-coarse", rem?.after?.hasSharedLayer === false && rem?.after?.world?.ownership?.masked === false && rem?.after?.world?.coarseTreesDisabled === false && !/"get","height"/.test(rem?.after?.filterBuildingsWall ?? ""), { has: rem?.after?.hasSharedLayer, own: rem?.after?.world?.ownership, coarse: rem?.after?.world?.coarseTreesDisabled, filter: rem?.after?.filterBuildingsWall?.slice(0, 80) });
	add("remove-no-leaked-draws-or-frames", rem?.noLeak?.framesStayed === true && rem?.noLeak?.disposedPhase === "disposed" && rem?.noLeak?.disposedFrames === rem?.noLeak?.framesBefore, rem?.noLeak);
	add("remove-no-double-remove", rem?.api?.record?.after?.context?.onRemoveCount === 1 && rem?.api?.record?.after?.disposed?.doubleDispose === 0, rem?.api?.record?.after?.context);

	const rein = core.reinsert;
	add("reinsert-api-ok", rein?.api?.ok === true && rein?.after?.hasSharedLayer === true, rein?.api);
	add("reinsert-new-instance-disposes-old-once", rein?.after?.apiLifecycle?.adds === 2 && rein?.after?.apiLifecycle?.removes === 1 && rein?.after?.apiLifecycle?.reinserts === 1 && rein?.after?.apiLifecycle?.history?.[0]?.disposedOnce === true, rein?.after?.apiLifecycle);
	add("reinsert-shared-ready-and-gl-proof", rein?.after?.shared?.ready === true && rein?.after?.shared?.glError === 0 && rein?.after?.shared?.glState?.passed === true && rein?.after?.shared?.glState?.totalMismatches === 0 && rein?.after?.shared?.framebuffer?.failbacks === 0, rein?.after?.shared?.glState);
	add("reinsert-ownership-coarse-order-filter", rein?.after?.world?.ownership?.masked === true && rein?.after?.world?.coarseTreesDisabled === true && rein?.after?.layerIx >= 0 && rein?.after?.layerIx < rein?.after?.flatIx && JSON.stringify(rein?.after?.order) === JSON.stringify(base?.order), { orderEqual: JSON.stringify(rein?.after?.order) === JSON.stringify(base?.order), layerIx: rein?.after?.layerIx, flatIx: rein?.after?.flatIx, own: rein?.after?.world?.ownership?.masked, coarse: rein?.after?.world?.coarseTreesDisabled });
	add("reinsert-selection-reveal-r7-labels-picking-restored", rein?.after?.reveal?.open === true && rein?.after?.reveal?.slug === "muwan" && rein?.after?.reveal?.card?.slug === "muwan" && rein?.after?.reveal?.lantern?.slug === "muwan" && rein?.after?.picking?.ok === true && rein?.after?.picking?.slug === "muwan" && JSON.stringify(rein?.after?.layers?.labels) === JSON.stringify(base?.layers?.labels), { reveal: rein?.after?.reveal, picking: rein?.after?.picking, labelsEqual: JSON.stringify(rein?.after?.layers?.labels) === JSON.stringify(base?.layers?.labels) });
	add("reinsert-sentinel-passes", rein?.sentinel?.ok === true && rein?.sentinel?.match?.match === true && rein?.sentinel?.match?.maxDelta === 0, rein?.sentinel);
	add("reinsert-frame-restored-byte-identical", rein?.after?.frame?.sha256 && base?.frameSha256 && rein?.after?.frame?.sha256 === base?.frameSha256, { baseline: base?.frameSha256, reinsert: rein?.after?.frame?.sha256 });

	const st = core.styleReload;
	add("style-reload-recovered-shared", st?.after?.world?.sharedLifecycle?.styleRecoveries >= 1 && st?.after?.hasSharedLayer === true && st?.after?.shared?.ready === true, st?.after?.world?.sharedLifecycle);
	add("style-reload-stale-disposed-once", st?.staleRecord?.disposedOnce === true && st?.staleRecord?.after?.disposed?.doubleDispose === 0 && st?.staleRecord?.after?.context?.onRemoveCount === 1, st?.staleRecord);
	add("style-reload-ownership-coarse-order-filter", st?.after?.world?.ownership?.masked === true && st?.after?.world?.coarseTreesDisabled === true && st?.after?.layerIx >= 0 && st?.after?.layerIx < st?.after?.flatIx && JSON.stringify(st?.after?.order) === JSON.stringify(base?.order), { orderEqual: JSON.stringify(st?.after?.order) === JSON.stringify(base?.order), orderDiff: st?.after?.order?.filter((x, i) => x !== base?.order?.[i]).slice(0, 8), layerIx: st?.after?.layerIx, flatIx: st?.after?.flatIx, own: st?.after?.world?.ownership?.masked, coarse: st?.after?.world?.coarseTreesDisabled });
	add("style-reload-selection-reveal-labels-picking-restored", st?.after?.reveal?.open === true && st?.after?.reveal?.slug === "muwan" && st?.after?.reveal?.card?.slug === "muwan" && st?.after?.reveal?.lantern?.slug === "muwan" && st?.after?.picking?.ok === true && st?.after?.picking?.slug === "muwan" && JSON.stringify(st?.after?.layers?.labels) === JSON.stringify(base?.layers?.labels), { reveal: st?.after?.reveal, picking: st?.after?.picking, labelsEqual: JSON.stringify(st?.after?.layers?.labels) === JSON.stringify(base?.layers?.labels) });
	add("style-reload-sentinel-passes", st?.sentinel?.ok === true && st?.sentinel?.match?.match === true && st?.sentinel?.match?.maxDelta === 0, st?.sentinel);
	add("style-reload-gl-boundary-proof", st?.after?.shared?.glState?.passed === true && st?.after?.shared?.glState?.totalMismatches === 0 && st?.after?.shared?.framebuffer?.failbacks === 0 && st?.after?.shared?.glError === 0, st?.after?.shared?.glState);
	add("style-reload-frame-restored-byte-identical", st?.after?.frame?.sha256 && base?.frameSha256 && st?.after?.frame?.sha256 === base?.frameSha256, { baseline: base?.frameSha256, style: st?.after?.frame?.sha256 });
	for (const [i, dec] of (core.decodeLoss ?? []).entries()) {
		const p = `decode-loss-${dec.kind}`;
		add(`${p}-observed-loading`, dec.loading === true && dec.preLossPhase === "loading-data", { loading: dec.loading, phase: dec.preLossPhase });
		add(`${p}-loss-disposed-once-no-forbidden`, dec.lost?.shared?.context?.onRemoveCount === 1 && dec.lost?.shared?.disposed?.doubleDispose === 0 && dec.lost?.shared?.forbiddenCalls?.forceContextLoss === 0 && dec.lost?.shared?.forbiddenCalls?.newContext === 0, dec.lost?.shared);
		add(`${p}-loss-releases-ownership-coarse`, dec.lost?.world?.ownership?.masked === false && dec.lost?.world?.coarseTreesDisabled === false && dec.lost?.hasSharedLayer === false, { own: dec.lost?.world?.ownership?.masked, coarse: dec.lost?.world?.coarseTreesDisabled, has: dec.lost?.hasSharedLayer });
		add(`${p}-restored-ready-gl-sentinel`, dec.restored?.ready === true && dec.restored?.glState?.passed === true && dec.restored?.glState?.totalMismatches === 0 && dec.restored?.framebuffer?.failbacks === 0 && dec.restored?.sentinel?.ok === true && dec.restored?.sentinel?.match?.match === true, { ready: dec.restored?.ready, gl: dec.restored?.glState, sentinel: dec.restored?.sentinel });
		add(`${p}-restored-ownership-r7-picking-labels-order`, dec.after?.world?.ownership?.masked === true && dec.after?.world?.coarseTreesDisabled === true && dec.after?.reveal?.open === true && dec.after?.reveal?.slug === "muwan" && dec.after?.reveal?.card?.slug === "muwan" && dec.after?.picking?.ok === true && dec.after?.picking?.slug === "muwan" && JSON.stringify(dec.after?.order) === JSON.stringify(base?.order) && JSON.stringify(dec.after?.layers?.labels) === JSON.stringify(base?.layers?.labels), { own: dec.after?.world?.ownership?.masked, reveal: dec.after?.reveal, picking: dec.after?.picking, orderEqual: JSON.stringify(dec.after?.order) === JSON.stringify(base?.order), labelsEqual: JSON.stringify(dec.after?.layers?.labels) === JSON.stringify(base?.layers?.labels) });
		add(`${p}-retired-old-instance-once`, dec.after?.apiLifecycle?.removes === 1 && dec.after?.apiLifecycle?.history?.[0]?.disposedOnce === true && dec.after?.apiLifecycle?.history?.[0]?.reason === "style-reload", dec.after?.apiLifecycle);
		add(`${p}-new-instance-ready`, dec.after?.shared?.ready === true && dec.after?.shared?.failed === false && dec.after?.shared?.forbiddenCalls?.forceContextLoss === 0, dec.after?.shared);
	}
	const loops = core.loops?.contexts ?? [];
	const flatLoops = loops.flatMap((c) => (c.loops ?? []).map((l) => ({ ...l, context: c.id, device: c.device, clock: c.clock, reduced: c.reduced })));
	add("ten-journey-loops-count", flatLoops.length === 10 && flatLoops.every((l) => l.ok === true), flatLoops.map((l) => ({ id: l.index, ok: l.ok, context: l.context, error: l.error ?? null })));
	const hasDesktop = flatLoops.some((l) => l.device === "desktop"), hasPhone = flatLoops.some((l) => l.device === "phone");
	const hasDay = flatLoops.some((l) => l.clock === "day"), hasNight = flatLoops.some((l) => l.clock === "night");
	const hasReduced = flatLoops.some((l) => l.reduced === true), hasNormal = flatLoops.some((l) => l.reduced === false);
	add("journey-loops-distributed-desktop-phone-day-night-reduced-normal", hasDesktop && hasPhone && hasDay && hasNight && hasReduced && hasNormal, { hasDesktop, hasPhone, hasDay, hasNight, hasReduced, hasNormal });
	add("journey-loops-zero-unexpected-errors", flatLoops.every((l) => (l.unexpectedPageErrors ?? 0) === 0 && (l.consoleErrors ?? 0) === 0), flatLoops.filter((l) => (l.unexpectedPageErrors ?? 0) || (l.consoleErrors ?? 0)).map((l) => ({ id: l.index, context: l.context, errs: l.unexpectedPageErrors, console: l.consoleErrors })));
	add("journey-loops-zero-leaks-invariants", flatLoops.every((l) => l.invariants?.ok === true), flatLoops.map((l) => ({ id: l.index, context: l.context, invariants: l.invariants })));
	add("journey-normal-motion-ambient-advances", flatLoops.filter((l) => l.reduced === false).every((l) => l.normalMotion?.ambientTimeAdvanced === true && l.normalMotion?.framesAdvanced === true), flatLoops.filter((l) => l.reduced === false).map((l) => ({ context: l.context, normal: l.normalMotion })));
	add("journey-reduced-motion-ambient-paused-zero-repaints", flatLoops.filter((l) => l.reduced === true).every((l) => l.reducedMotion?.paused === "reduced-motion" && l.reducedMotion?.running === false && l.reducedMotion?.ticks === 0 && l.reducedMotion?.settledRenderEvents === 0), flatLoops.filter((l) => l.reduced === true).map((l) => ({ context: l.context, rm: l.reducedMotion })));
	add("lifecycle-zero-unexpected-page-errors", (core.unexpectedPageErrors ?? []).length === 0, core.unexpectedPageErrors);
	return checks;
}
async function captureLifecycle(browser) {
	const rec = { schema: "atlas-world-focus/P07d/lifecycle/1", id: "desktop-day-reduced", baseline: null, remove: null, reinsert: null, styleReload: null, decodeLoss: [], loops: null, errors: [], consoleErrors: [], unexpectedPageErrors: [], knownMapLibreContextRaceErrors: [], checks: [], failures: [] };
	const ctx = await browser.newContext({ viewport: DESKTOP, deviceScaleFactor: 1, timezoneId: TIMEZONE, reducedMotion: "reduce" });
	const page = await ctx.newPage();
	const obs = attachObservers(page);
	try {
		const url = `${base}${HOME_ROUTE}&${DAY}&world=shared&enhance=none`;
		log("lifecycle start", url.replace(base, ""));
		await page.goto(url, { waitUntil: "domcontentloaded", timeout: 220000 });
		await waitSharedReady(page, "lifecycle-baseline");
		await waitFor(page, () => Boolean(window.__atlasMap?.usefulAt), null, 90000, 250);
		await waitFor(page, () => !window.__atlasMap?.raw?.isMoving?.(), null, 45000, 200).catch(() => {});
		await sleep(900);
		await hideOverlays(page);
		await waitSharedFrame(page);
		const baseline = await lifecycleCheck(page, "B");
		baseline.frame = await shotMap(page, path.join(OUT, "frames/lifecycle/baseline.jpg"), 92);
		baseline.frameSha256 = baseline.frame.sha256;
		rec.baseline = baseline;
		rec.expectedOrder = baseline.order;
		log("lifecycle baseline", JSON.stringify({ frames: baseline.shared?.frames, draws: baseline.shared?.draws, tris: baseline.shared?.triangles, disposed: baseline.shared?.disposed, own: baseline.world?.ownership?.masked, custom: baseline.customLayers, labels: baseline.layers?.labels }));

		// 1) remove / reinsert
		const apiRemove = await page.evaluate(() => window.__atlasMap.world.shared.remove());
		await sleep(700);
		const afterRemove = await fullWorldSnapshot(page, "B");
		const framesBefore = apiRemove?.record?.after?.frames ?? 0;
		const drawsBefore = apiRemove?.record?.after?.draws ?? 0;
		await page.evaluate(() => { try { window.__atlasMap.raw.triggerRepaint(); } catch {} });
		await sleep(1200);
		const removeNoLeak = await page.evaluate(([fb, db, phase]) => {
			const m = window.__atlasMap?.raw;
			const st = window.__atlasMap?.world?.shared?.stats?.();
			let mapHasLayer = false;
			try { mapHasLayer = Boolean(m?.getLayer?.("atlas-world-shared")); } catch {}
			return { framesBefore: fb, disposedFrames: st?.frames ?? fb, disposedDraws: st?.draws ?? db, currentStats: st ? { phase: st.phase, frames: st.frames } : null, stayed: (st?.frames ?? fb) === fb && (st?.draws ?? db) === db, disposedPhase: st?.phase ?? phase ?? null, mapHasLayer };
		}, [framesBefore, drawsBefore, apiRemove?.record?.after?.phase ?? null]);
		removeNoLeak.framesStayed = removeNoLeak.stayed && removeNoLeak.mapHasLayer === false && removeNoLeak.disposedPhase === "disposed";
		rec.remove = { api: apiRemove, after: afterRemove, noLeak: removeNoLeak };
		log("lifecycle remove", JSON.stringify({ ok: apiRemove?.ok, disposed: apiRemove?.record?.after?.disposed, noLeak: removeNoLeak }));

		const apiReinsert = await page.evaluate(async () => window.__atlasMap.world.shared.reinsert());
		const readyRein = await waitFor(page, () => {
			const w = window.__atlasMap;
			const st = w?.world?.shared?.stats?.();
			const ws = w?.world?.stats?.();
			return Boolean(st && st.ready && !st.failed && st.frames >= 2 && ws?.ownership?.masked === true && ws?.coarseTreesDisabled === true);
		}, null, 180000, 300);
		if (!readyRein) throw new Error("reinsert did not become ready with ownership/coarse restored");
		await sleep(500);
		await waitSharedFrame(page);
		await hideOverlays(page);
		const afterRein = await fullWorldSnapshot(page, "B");
		afterRein.frame = await shotMap(page, path.join(OUT, "frames/lifecycle/after-reinsert.jpg"), 92);
		const sentinelRein = await page.evaluate(async () => { try { return await window.__atlasMap.world.shared.sentinelCheck(15000); } catch (e) { return { ok: false, error: String(e?.message ?? e) }; } });
		rec.reinsert = { api: apiReinsert, after: afterRein, sentinel: sentinelRein, ready: readyRein };
		log("lifecycle reinsert", JSON.stringify({ ready: readyRein, adds: afterRein.apiLifecycle?.adds, removes: afterRein.apiLifecycle?.removes, sentinel: sentinelRein?.ok, frameSame: afterRein.frame.sha256 === baseline.frameSha256 }));

		// 2) full style reload (MapLibre drops custom layers without onRemove; wiring must retire stale once and recover)
		const styleCall = await page.evaluate(() => {
			const r = window.__atlasMap.raw;
			try { r.setStyle(r.getStyle(), { diff: false }); return { ok: true }; } catch (e) { return { ok: false, error: String(e?.message ?? e) }; }
		});
		await sleep(500);
		const readyStyle = await waitFor(page, () => {
			const w = window.__atlasMap;
			const st = w?.world?.shared?.stats?.();
			const ws = w?.world?.stats?.();
			return Boolean(ws?.sharedLifecycle?.styleRecoveries >= 1 && st && st.ready && !st.failed && st.frames >= 2 && ws?.ownership?.masked === true && ws?.coarseTreesDisabled === true);
		}, null, 200000, 300);
		if (!readyStyle) throw new Error("style reload recovery did not become ready with ownership/coarse restored");
		await sleep(700);
		await waitSharedFrame(page);
		await hideOverlays(page);
		const afterStyle = await fullWorldSnapshot(page, "B");
		afterStyle.frame = await shotMap(page, path.join(OUT, "frames/lifecycle/after-style-reload.jpg"), 92);
		const sentinelStyle = await page.evaluate(async () => { try { return await window.__atlasMap.world.shared.sentinelCheck(15000); } catch (e) { return { ok: false, error: String(e?.message ?? e) }; } });
		const histStyle = afterStyle.apiLifecycle?.history ?? [];
		const staleRecord = histStyle.find((h) => h.reason === "style-reload") ?? null;
		rec.styleReload = { call: styleCall, ready: readyStyle, after: afterStyle, sentinel: sentinelStyle, staleRecord };
		log("lifecycle style reload", JSON.stringify({ ready: readyStyle, adds: afterStyle.apiLifecycle?.adds, removes: afterStyle.apiLifecycle?.removes, styleRecoveries: afterStyle.world?.sharedLifecycle?.styleRecoveries, staleDisposedOnce: staleRecord?.disposedOnce, frameSame: afterStyle.frame.sha256 === baseline.frameSha256, orderEqual: JSON.stringify(afterStyle.order) === JSON.stringify(baseline.order) }));
	} catch (e) {
		rec.error = String(e?.stack ?? e).slice(0, 1800);
		rec.failures.push({ what: "core", error: rec.error });
		log("LIFECYCLE_CORE_ERROR", rec.error.slice(0, 1200));
	} finally {
		await ctx.close().catch(() => {});
	}

	// 3) context loss during fixture decode and during texture decode
	const runDecodeLoss = async (kind) => {
		const c = await browser.newContext({ viewport: DESKTOP, deviceScaleFactor: 1, timezoneId: TIMEZONE, reducedMotion: "reduce" });
		const p = await c.newPage();
		const o = attachObservers(p);
		const item = { kind, loading: false, preLossPhase: null, lost: null, restored: null, after: null, errors: [], consoleErrors: [], routeSeen: false, routeRequests: 0, recovery: false };
		try {
			let held = 0;
			const delayMs = 9000;
			if (kind === "fixture") {
				await p.route("**/atlas-world-preview/block.json", async (route) => {
					item.routeSeen = true; item.routeRequests += 1;
					if (held === 0) { held += 1; await sleep(delayMs); }
					await route.continue().catch(() => {});
				});
			} else {
				await p.route("**/facade-modular-albedo-1024-mip0.webp", async (route) => {
					item.routeSeen = true; item.routeRequests += 1;
					if (held === 0) { held += 1; await sleep(delayMs); }
					await route.continue().catch(() => {});
				});
			}
			const url = `${base}${HOME_ROUTE}&${DAY}&world=shared&enhance=none`;
			await p.goto(url, { waitUntil: "domcontentloaded", timeout: 220000 });
			item.loading = await waitFor(p, () => {
				const w = window.__atlasMap;
				const st = w?.world?.shared?.stats?.();
				return Boolean(st && st.phase === "loading-data" && w?.world?.shared?.hasLayer?.());
			}, null, 180000, 100);
			item.preLossPhase = await p.evaluate(() => window.__atlasMap?.world?.shared?.stats?.()?.phase ?? null);
			item.preLossTimeline = await p.evaluate(() => window.__atlasMap?.world?.shared?.stats?.()?.timeline ?? null);
			// Lose the GL context while fixture or texture request/decode is in progress.
			item.lose = await p.evaluate(() => {
				const r = window.__atlasMap?.raw;
				const c = r?.getCanvas?.();
				const gl = c?.getContext?.("webgl2") || c?.getContext?.("webgl");
				if (!gl) return { ok: false, error: "no gl" };
				const ext = gl.getExtension("WEBGL_lose_context");
				if (!ext) return { ok: false, error: "no WEBGL_lose_context" };
				window.__p07dExt = ext;
				try { ext.loseContext(); return { ok: true }; } catch (e) { return { ok: false, error: String(e) }; }
			});
			await sleep(1200);
			item.lost = await p.evaluate((variant) => {
				const w = window.__atlasMap;
				let s = null, ws = null, hasSharedLayer = false;
				try { s = w?.world?.shared?.stats?.() ?? null; } catch {}
				try { ws = w?.world?.stats?.() ?? null; } catch {}
				try { hasSharedLayer = Boolean(w?.world?.shared?.hasLayer?.()); } catch { hasSharedLayer = false; }
				return {
					hasSharedLayer,
					shared: s ? { ready: s.ready, failed: s.failed, error: s.error, phase: s.phase, context: s.context, disposed: s.disposed, forbiddenCalls: s.forbiddenCalls, frames: s.frames, draws: s.draws, glState: s.glState } : null,
					world: ws ? { ownership: ws.ownership, coarseTreesDisabled: ws.coarseTreesDisabled, context: ws.context, fallbackEvents: ws.fallbackEvents, sharedLifecycle: ws.sharedLifecycle } : null,
					apiLifecycle: w?.world?.shared?.lifecycle?.() ?? null,
				};
			}, "B");
			item.restoreCall = await p.evaluate(() => { try { window.__p07dExt.restoreContext(); return { ok: true }; } catch (e) { return { ok: false, error: String(e) }; } });
			const ready = await waitFor(p, () => {
				const w = window.__atlasMap;
				const st = w?.world?.shared?.stats?.();
				const ws = w?.world?.stats?.();
				return Boolean(st && st.ready && !st.failed && st.frames >= 2 && ws?.ownership?.masked === true && ws?.coarseTreesDisabled === true && (ws?.sharedLifecycle?.styleRecoveries >= 1 || st.context?.restoreCount >= 1));
			}, null, 220000, 300);
			item.recovery = ready;
			if (!ready) {
				item.restored = await p.evaluate(() => ({ ready: false, phase: window.__atlasMap?.world?.shared?.stats?.()?.phase ?? null, error: window.__atlasMap?.world?.shared?.stats?.()?.error ?? null }));
			} else {
				await sleep(700);
				await waitSharedFrame(p);
				await hideOverlays(p);
				const after = await fullWorldSnapshot(p, "B");
				after.frame = await shotMap(p, path.join(OUT, "frames/lifecycle", `after-decode-loss-${kind}.jpg`), 90);
				const sentinel = await p.evaluate(async () => { try { return await window.__atlasMap.world.shared.sentinelCheck(15000); } catch (e) { return { ok: false, error: String(e?.message ?? e) }; } });
				item.after = after;
				item.restored = { ready: after.shared?.ready === true, failed: after.shared?.failed === false, shared: after.shared, glState: after.shared?.glState, framebuffer: after.shared?.framebuffer, sentinel, context: after.shared?.context, forbiddenCalls: after.shared?.forbiddenCalls };
			}
			item.errors = o.pageErrors; item.consoleErrors = o.consoleErrors;
			item.knownMapLibreContextRaceErrors = o.pageErrors.filter((e) => KNOWN_CONTEXT_RACE.test(e.message));
			item.unexpectedPageErrors = o.pageErrors.filter((e) => !KNOWN_CONTEXT_RACE.test(e.message));
			log("lifecycle decode loss", kind, JSON.stringify({ loading: item.loading, phase: item.preLossPhase, lostOnRemove: item.lost?.shared?.context?.onRemoveCount, disposed: item.lost?.shared?.disposed, ready, sentinel: item.restored?.sentinel?.ok, errors: item.unexpectedPageErrors?.length, knownRace: item.knownMapLibreContextRaceErrors?.length }));
		} catch (e) { item.error = String(e?.stack ?? e).slice(0, 1500); log("LIFECYCLE_DECODE_ERROR", kind, item.error.slice(0, 800)); }
		finally { await c.close().catch(() => {}); }
		return item;
	};
	rec.decodeLoss.push(await runDecodeLoss("fixture"));
	rec.decodeLoss.push(await runDecodeLoss("texture"));

	// 4) ten journey loops distributed across desktop/phone day/night reduced + one normal motion.
	const runLoopContext = async (spec) => {
		const c = { id: spec.id, device: spec.device, clock: spec.clock, reduced: spec.reduced, viewport: spec.viewport, dpr: spec.dpr, loops: [], errors: [], consoleErrors: [], unexpectedPageErrors: [], knownMapLibreContextRaceErrors: [] };
		const context = await browser.newContext({
			viewport: spec.viewport, deviceScaleFactor: spec.dpr, isMobile: spec.device === "phone", hasTouch: spec.device === "phone",
			timezoneId: TIMEZONE, ...(spec.reduced ? { reducedMotion: "reduce" } : {}),
		});
		const page = await context.newPage();
		const obs = attachObservers(page);
		const invSnap = () => page.evaluate(() => {
			const w = window.__atlasMap;
			const map = w?.raw;
			const s = w?.world?.shared?.stats?.();
			const ws = w?.world?.stats?.();
			const order = (map?.style && (map.style._order || map.style.order)) || map?.getStyle?.().layers?.map((l) => l.id) || [];
			const filter = (() => { try { return JSON.stringify(map?.getFilter?.("buildings-wall") ?? null); } catch { return null; } })();
			const feature = (() => {
				try {
					const f = map.queryRenderedFeatures(undefined, { layers: ["listing-dot"] });
					const sel = f.find((x) => x.properties?.slug === "muwan");
					if (!sel) return { n: f.length, hit: false };
					const p = map.project(sel.geometry.coordinates);
					const h = map.queryRenderedFeatures([[p.x - 2, p.y - 2], [p.x + 2, p.y + 2]], { layers: ["listing-dot"] });
					return { n: f.length, hit: h.length > 0, slug: sel.properties?.slug ?? null };
				} catch { return null; }
			})();
			const root = document.querySelector("[data-workspace]");
			const st = root?.__atlasWorkspaceApi?.state?.();
			return {
				hasLayer: Boolean(map?.getLayer?.("atlas-world-shared")),
				sharedLayersInOrder: order.filter((id) => id === "atlas-world-shared").length,
				customCount: order.filter((id) => /^(atlas-|roofmesh)/.test(id)).length,
				ampersandCount: (order.join("|").match(/atlas-world-shared/g) || []).length,
				shared: s ? { ready: s.ready, failed: s.failed, phase: s.phase, glError: s.glError, glState: s.glState, framebuffer: s.framebuffer, forbiddenCalls: s.forbiddenCalls, disposed: s.disposed, context: s.context, frames: s.frames, draws: s.draws, triangles: s.triangles, dayVisible: s.dayVisible, opacity: s.opacity } : null,
				world: ws ? { ownership: ws.ownership, coarseTreesDisabled: ws.coarseTreesDisabled, selection: ws.selection, fallbackEvents: ws.fallbackEvents, sharedLifecycle: ws.sharedLifecycle } : null,
				apiLifecycle: w?.world?.shared?.lifecycle?.() ?? null,
				filterMasked: typeof filter === "string" && /"get","height"/.test(filter),
				reveal: {
					open: Boolean(st?.home), home: st?.home ?? null,
					datasetReveal: root?.dataset?.reveal ?? null,
					cards: document.querySelectorAll(".cw__reveal-card").length,
					lanterns: document.querySelectorAll(".cw__lantern").length,
					readingOpen: document.querySelector(".cw__context")?.classList?.contains("is-open") ?? null,
				},
				picking: feature,
				canvasCount: document.querySelectorAll(".ca-map canvas").length,
				travelling: Boolean(w?.travelling?.()),
				descending: w?.descending === true,
				zoom: map?.getZoom?.() ?? null,
				hasSea: Boolean(map?.getLayer?.("atlas-sea")),
				ambient: w?.miniature?.stats?.()?.driver ?? null,
			};
		});
		try {
			const url = `${base}${REGION_ROUTE}&${spec.clockParam}&world=shared&enhance=none`;
			await page.goto(url, { waitUntil: "domcontentloaded", timeout: 220000 });
			await waitFor(page, () => Boolean(document.querySelector("[data-focus-panel]")), null, 120000, 250);
			await sleep(400);
			const click = async (sel) => {
				const r = await page.evaluate((s) => {
					const el = document.querySelector(s);
					if (!el) return { found: false, selector: s };
					el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, detail: 1 }));
					return { found: true, selector: s };
				}, sel);
				if (!r.found) throw new Error(`click not found: ${sel}`);
				return r;
			};
			const waitHome = async (slug) => waitFor(page, (s) => {
				const root = document.querySelector("[data-workspace]");
				const st = root?.__atlasWorkspaceApi?.state?.();
				return document.querySelector("[data-focus-panel]")?.dataset.focusDepth === "home" && st?.home === s && !window.__atlasMap?.raw?.isMoving?.();
			}, slug, 90000, 250);
			for (let i = 0; i < spec.loops; i += 1) {
				const t0 = Date.now();
				const loop = { index: i, ok: false };
				try {
					if (i === 0) {
						await click('[data-focus-entry][data-focus-entry="city:tulum"]');
						await waitFor(page, () => Boolean(document.querySelector("[data-workspace]")) && document.querySelector("[data-map]")?.dataset.atlasLive === "1", null, 180000, 300);
						await waitFor(page, () => document.querySelector("[data-focus-panel]")?.dataset.focusDepth === "city", null, 90000, 250);
						await waitFor(page, () => Boolean(window.__atlasMap?.usefulAt), null, 90000, 250).catch(() => {});
						await waitDescentSettled(page, 120000);
						await click('[data-focus-panel] .cf__entry-link[data-entry-name="Aldea Zama"]');
						await waitFor(page, () => document.querySelector("[data-focus-panel]")?.dataset.focusDepth === "neighbourhood", null, 90000, 250);
						await waitDescentSettled(page, 90000);
						await click('[data-focus-panel] .cf__home-link[href*="dev=muwan"]');
					} else {
						// previous loop left Muwan selected and dashboard open; go Baktun then reverse to Muwan.
						await click('[data-focus-panel] .cf__home-link[href*="dev=muwan"]').catch(() => {});
					}
					if (!await waitHome("muwan")) throw new Error("muwan home did not settle");
					await waitDescentSettled(page, 90000);
					await waitVariantReady(page, "B", `loop-${spec.id}-${i}`, 120000);
					await sleep(220);
					// reverse to Baktun, back to Muwan, close dashboard, reopen.
					await click('[data-focus-panel] .cf__home-link[href*="dev=baktun"]');
					if (!await waitHome("baktun")) throw new Error("baktun did not settle");
					await waitDescentSettled(page, 60000);
					await sleep(180);
					await click('[data-focus-panel] .cf__home-link[href*="dev=muwan"]');
					if (!await waitHome("muwan")) throw new Error("reverse muwan did not settle");
					await waitDescentSettled(page, 60000);
					await sleep(180);
					await click("[data-sheet-close]");
					await waitFor(page, () => {
						const root = document.querySelector("[data-workspace]");
						const st = root?.__atlasWorkspaceApi?.state?.();
						return !document.querySelector(".cw__context")?.classList?.contains("is-open") && (st?.home === null || st?.scope !== "home");
					}, null, 45000, 200);
					await sleep(180);
					await click('[data-focus-panel] .cf__home-link[href*="dev=muwan"]');
					if (!await waitHome("muwan")) throw new Error("reopen muwan did not settle");
					await waitDescentSettled(page, 60000);
					await sleep(260);
					await waitSharedFrame(page);
					const inv = await invSnap();
					loop.invariants = {
						ok: inv.hasLayer === true && inv.sharedLayersInOrder === 1 && inv.shared?.ready === true && inv.shared?.failed === false && inv.shared?.glError === 0 && inv.shared?.glState?.passed === true && inv.shared?.glState?.totalMismatches === 0 && inv.shared?.framebuffer?.failbacks === 0 && inv.shared?.forbiddenCalls?.forceContextLoss === 0 && inv.world?.ownership?.keys?.reliable === true && inv.world?.coarseTreesDisabled === true && (spec.clock === "night" ? inv.world?.ownership?.masked === false && inv.filterMasked === false && inv.shared?.dayVisible === false && inv.shared?.opacity <= 0.001 : inv.world?.ownership?.masked === true && inv.filterMasked === true) && inv.reveal?.home === "muwan" && inv.reveal?.readingOpen === true && inv.reveal?.cards === 1 && inv.reveal?.lanterns === 1 && inv.picking?.hit === true && inv.picking?.slug === "muwan" && inv.canvasCount <= 2 && inv.apiLifecycle?.adds === 1 && inv.apiLifecycle?.removes === 0,
						snapshot: inv,
					};
					if (inv.ambient) {
						if (spec.reduced) {
							await page.evaluate(() => {
								window.__p07dLoop = { renders: 0 };
								window.__p07dLoop.onRender = () => { window.__p07dLoop.renders += 1; };
								window.__atlasMap.raw.on("render", window.__p07dLoop.onRender);
							});
							await sleep(900);
							const rm = await page.evaluate(() => {
								const d = window.__atlasMap.miniature?.stats?.()?.driver ?? null;
								window.__atlasMap.raw.off("render", window.__p07dLoop.onRender);
								return { ...d, settledRenderEvents: window.__p07dLoop.renders };
							});
							loop.reducedMotion = rm;
						} else {
							const a0 = await page.evaluate(() => ({ driver: window.__atlasMap.miniature?.stats?.()?.driver ?? null, frames: window.__atlasMap.world.shared.stats().frames, travelling: Boolean(window.__atlasMap?.travelling?.()), descending: window.__atlasMap?.descending === true, zoom: window.__atlasMap?.raw?.getZoom?.() ?? null, sea: Boolean(window.__atlasMap?.raw?.getLayer?.("atlas-sea")), idle: window.__atlasMap?.raw?.isStyleLoaded?.() }));
							await sleep(1400);
							const a1 = await page.evaluate(() => ({ driver: window.__atlasMap.miniature?.stats?.()?.driver ?? null, frames: window.__atlasMap.world.shared.stats().frames }));
							loop.normalMotion = {
								ambient0: a0.driver, ambient1: a1.driver, debug0: { travelling: a0.travelling, descending: a0.descending, zoom: a0.zoom, hasSea: a0.sea }, frames0: a0.frames, frames1: a1.frames,
								ambientTimeAdvanced: Boolean(a0.driver && a1.driver && a1.driver.time > a0.driver.time + 0.05),
								framesAdvanced: a1.frames > a0.frames,
							};
						}
					}
					// Pick single remaining loop final snapshot for the reduced context.
					loop.ok = Boolean(loop.invariants?.ok && (spec.reduced ? loop.reducedMotion?.settledRenderEvents === 0 && loop.reducedMotion?.ticks === 0 : loop.normalMotion?.ambientTimeAdvanced && loop.normalMotion?.framesAdvanced));
					loop.ms = Date.now() - t0;
					log("journey loop", spec.id, i + 1, JSON.stringify({ ok: loop.ok, ms: loop.ms, draws: inv.shared?.draws, tris: inv.shared?.triangles, frames: inv.shared?.frames, rm: loop.reducedMotion?.paused ?? null, nm: loop.normalMotion?.ambientTimeAdvanced ?? null }));
				} catch (e) {
					loop.error = String(e?.message ?? e).slice(0, 800);
					loop.ok = false;
					log("JOURNEY_LOOP_ERROR", spec.id, i + 1, loop.error);
				}
				c.loops.push(loop);
			}
			c.errors = obs.pageErrors; c.consoleErrors = obs.consoleErrors;
			c.knownMapLibreContextRaceErrors = c.errors.filter((e) => KNOWN_CONTEXT_RACE.test(e.message));
			c.unexpectedPageErrors = c.errors.filter((e) => !KNOWN_CONTEXT_RACE.test(e.message));
			for (const l of c.loops) {
				l.unexpectedPageErrors = c.unexpectedPageErrors.length;
				l.consoleErrors = c.consoleErrors.length;
			}
			log("journey context done", spec.id, JSON.stringify({ loops: c.loops.length, ok: c.loops.every((l) => l.ok), errors: c.unexpectedPageErrors.length, console: c.consoleErrors.length }));
		} catch (e) {
			c.error = String(e?.stack ?? e).slice(0, 1500);
			log("JOURNEY_CONTEXT_ERROR", spec.id, c.error.slice(0, 1000));
		} finally { await context.close().catch(() => {}); }
		return c;
	};
	const loopSpecs = [
		{ id: "desktop-day-reduced", device: "desktop", clock: "day", clockParam: DAY, viewport: DESKTOP, dpr: 1, reduced: true, loops: 3 },
		{ id: "phone-day-reduced", device: "phone", clock: "day", clockParam: DAY, viewport: PHONE, dpr: 2, reduced: true, loops: 2 },
		{ id: "desktop-night-reduced", device: "desktop", clock: "night", clockParam: NIGHT, viewport: DESKTOP, dpr: 1, reduced: true, loops: 2 },
		{ id: "phone-night-reduced", device: "phone", clock: "night", clockParam: NIGHT, viewport: PHONE, dpr: 2, reduced: true, loops: 2 },
		{ id: "desktop-day-normal", device: "desktop", clock: "day", clockParam: DAY, viewport: DESKTOP, dpr: 1, reduced: false, loops: 1 },
	];
	rec.loops = { contexts: [] };
	for (const spec of loopSpecs) {
		if (rec.error && spec.id === "desktop-day-reduced") continue;
		rec.loops.contexts.push(await runLoopContext(spec));
	}
	// collect errors from main lifecycle page too
	const allPageErrors = [...obs.pageErrors];
	rec.errors = allPageErrors; rec.consoleErrors = obs.consoleErrors;
	rec.knownMapLibreContextRaceErrors = allPageErrors.filter((e) => KNOWN_CONTEXT_RACE.test(e.message));
	rec.unexpectedPageErrors = allPageErrors.filter((e) => !KNOWN_CONTEXT_RACE.test(e.message));
	const decodeUnexpected = rec.decodeLoss.flatMap((d) => d.unexpectedPageErrors ?? []);
	rec.unexpectedPageErrors.push(...decodeUnexpected.map((e) => ({ ...e, where: "decodeLoss" })));
	const loopUnexpected = rec.loops.contexts.flatMap((c) => c.unexpectedPageErrors ?? []);
	rec.unexpectedPageErrors.push(...loopUnexpected.map((e) => ({ ...e, where: c.id })));
	rec.checks = lifecycleCoreAssertions(rec);
	rec.failures.push(...rec.checks.filter((c) => !c.ok).map((c) => ({ what: c.id, error: c.detail })));
	if (rec.error) rec.failures.push({ what: "error", error: rec.error });
	writeFileSync(path.join(OUT, "checks", "lifecycle.json"), JSON.stringify({ schema: "atlas-world-focus/P07d/lifecycle-checks/1", generatedUtc: new Date().toISOString(), checks: rec.checks, failures: rec.failures }, null, 2) + "\n");
	log("lifecycle finished", JSON.stringify({ checks: rec.checks.length, passed: rec.checks.filter((c) => c.ok).length, failures: rec.failures.length, failuresDetail: rec.failures.slice(0, 8) }));
	return rec;
}

// ============================================================================ matched A/B journey (1x normal motion)
async function captureJourneyVariant(browser, cap, variant) {
	const context = await browser.newContext({
		viewport: cap.viewport, deviceScaleFactor: cap.dpr, isMobile: cap.isPhone, hasTouch: cap.isPhone,
		timezoneId: TIMEZONE, locale: "en-US",
	});
	const page = await context.newPage();
	page.setDefaultTimeout(300000);
	const obs = attachObservers(page);
	const clockParam = cap.clock === "day" ? DAY : NIGHT;
	const worldQuery = variant === "B" ? "world=shared" : "world=both";
	const rec = {
		id: `${cap.id}-${variant}`, cell: cap.id, variant, viewportName: cap.viewportName, viewport: cap.viewport, dpr: cap.dpr,
		isPhone: cap.isPhone, clock: { name: cap.clock, t: cap.clock === "day" ? "12:30" : "21:00", date: DATE, timezone: TIMEZONE },
		url: null, stages: {}, stageOrder: ["region", "city", "hood", "home-open", "dashboard-closed", "baktun-open", "reverse-muwan", "coast-out"],
		frames: {}, marks: {}, network: null, perf: null, resources: null, budget: null, meta: null,
		errors: obs.pageErrors, consoleErrors: obs.consoleErrors, responses: obs.responses, clip: null,
	};
	const dir = path.join(OUT, "frames/journey", cap.id);
	const clipDir = path.join(FILMS, "clips", "journey", `${cap.id}-${variant}`);
	mkdirSync(clipDir, { recursive: true });
	// Clear stale raw frames from a previous capture of this cell/variant so clip.json stays canonical.
	for (const f of readdirSync(clipDir)) if (/^frame-\d+\.jpg$/.test(f)) { try { rmSync(path.join(clipDir, f)); } catch {} }
	const clipFrames = [];
	let cdp = null;
	const MAX_CLIP_FRAMES = 1200;
	const t0Epoch = Date.now();
	const mark = (name) => { rec.marks[name] = { atMs: Date.now() - t0Epoch, epochMs: Date.now() }; };
	const stageShot = async (name) => {
		const f = await shotPage(page, path.join(dir, `${variant}-${name}.jpg`), cap.dpr > 1 ? 82 : 86);
		rec.frames[name] = { ...f, label: `${cap.id} ${name} ${variant}`, variant, cell: cap.id, stage: name };
		mark(`shot:${name}`);
		return f;
	};
	const click = async (selector) => {
		const r = await page.evaluate((sel) => {
			const el = document.querySelector(sel);
			if (!el) return { found: false, selector: sel };
			el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, detail: 1 }));
			return { found: true, selector: sel, tag: el.tagName, href: el.getAttribute("href") };
		}, selector);
		if (!r.found) throw new Error(`click selector missing: ${selector}`);
		rec.marks[`click:${selector}`] = { atMs: Date.now() - t0Epoch, epochMs: Date.now(), selector };
		return r;
	};
	const clearCheck = () => page.evaluate(() => {
		const map = window.__atlasMap?.raw;
		const root = document.querySelector("[data-workspace]");
		const st = root?.__atlasWorkspaceApi?.state?.() ?? null;
		const rawClear = root?.dataset?.focusClear ?? "";
		const nums = rawClear.split(",").map(Number);
		const clear = nums.length === 4 && nums.every(Number.isFinite) ? { left: nums[0], top: nums[1], right: nums[2], bottom: nums[3] } : null;
		const cards = st?.cards ?? [];
		const beacons = cards.filter((c) => c.lng !== null && c.lat !== null).map((c) => {
			const p = map?.project?.([c.lng, c.lat]);
			return p ? { slug: c.slug, x: p.x, y: p.y, selected: c.slug === st?.home, bounds: { left: p.x - 16, top: p.y - 28, right: p.x + 16, bottom: p.y + 12 } } : null;
		}).filter(Boolean);
		const sel = beacons.find((b) => b.selected) ?? null;
		const inside = (b, r) => Boolean(b && r && b.bounds.left >= r.left && b.bounds.top >= r.top && b.bounds.right <= r.right && b.bounds.bottom <= r.bottom);
		const panel = document.querySelector("[data-focus-panel]");
		const card = cards.find((c) => c.slug === st?.home) ?? null;
		return {
			focusClearRaw: rawClear, clear, targetRaw: root?.dataset?.focusTarget ?? null,
			selectedHome: st?.home ?? null, revision: st?.revision ?? null,
			selectedBeacon: sel, selectedBeaconInside: inside(sel, clear),
			allBeaconsInsideClear: beacons.every((b) => inside(b, clear)),
			beacons: beacons.map((b) => ({ slug: b.slug, selected: b.selected, x: +b.x.toFixed(1), y: +b.y.toFixed(1) })),
			subjectName: document.querySelector(".cw__subject-name")?.textContent?.trim() ?? null,
			subjectPrice: document.querySelector(".cw__subject-price")?.textContent?.trim().replace(/\s+/g, " ") ?? null,
			subjectWhere: document.querySelector(".cw__subject-where")?.textContent?.trim() ?? null,
			card: card ? { slug: card.slug, name: card.name, price: card.price ?? null, lng: card.lng, lat: card.lat } : null,
			reveal: (() => { try { return window.__atlasMap?.reveal?.state?.() ?? null; } catch { return null; } })(),
			revealCard: document.querySelector(".cw__reveal-card")?.dataset?.revealCard ?? null,
			lantern: document.querySelector(".cw__lantern")?.dataset?.revealSlug ?? null,
			readingOpen: document.querySelector(".cw__context")?.classList?.contains("is-open") ?? null,
			focusDepth: panel?.dataset?.focusDepth ?? null, scope: st?.scope ?? null,
			priceText: panel?.querySelector(".cf__price")?.textContent?.trim().replace(/\s+/g, " ") ?? null,
		};
	});
	try {
		const startUrl = `${base}${REGION_ROUTE}&${clockParam}&${worldQuery}&enhance=none`;
		rec.url = startUrl.replace(base, "");
		log("journey variant start", rec.id);
		await page.goto(startUrl, { waitUntil: "domcontentloaded", timeout: 240000 });
		await waitFor(page, () => Boolean(document.querySelector("[data-focus-panel]")) , null, 120000, 250);
		await sleep(550);
		mark("stage:region:start");
		rec.stages.region = { state: await page.evaluate(() => ({ url: location.pathname + location.search, depth: document.querySelector("[data-focus-panel]")?.dataset?.focusDepth ?? null, usefulAt: window.__atlasMap?.usefulAt ?? null, world: window.__atlasMap?.world?.stats?.()?.mode ?? null })) };
		await stageShot("region");
		mark("stage:region:end");
		// Start continuous CDP screencast for the live 1x journey.
		try {
			cdp = await context.newCDPSession(page);
			cdp.on("Page.screencastFrame", (frame) => {
				if (clipFrames.length < MAX_CLIP_FRAMES) clipFrames.push({ data: frame.data, timestamp: frame.metadata?.timestamp ?? null, atMs: Date.now() - t0Epoch, epochMs: Date.now() });
				cdp.send("Page.screencastFrameAck", { sessionId: frame.sessionId }).catch(() => {});
			});
			await cdp.send("Page.startScreencast", { format: "jpeg", quality: 58, everyNthFrame: cap.isPhone ? 2 : 1 });
			rec.marks.screencastStart = { atMs: Date.now() - t0Epoch, epochMs: Date.now() };
		} catch (e) { rec.clipError = String(e).slice(0, 200); }

		// region -> city
		mark("stage:city:start");
		await click('[data-focus-entry][data-focus-entry="city:tulum"]');
		await waitFor(page, () => Boolean(document.querySelector("[data-workspace]")) && document.querySelector("[data-map]")?.dataset.atlasLive === "1", null, 180000, 300);
		await waitFor(page, () => document.querySelector("[data-focus-panel]")?.dataset.focusDepth === "city", null, 45000, 200).catch(() => {});
		await waitFor(page, () => Boolean(window.__atlasMap?.usefulAt), null, 90000, 250).catch(() => {});
		await waitDescentSettled(page, 120000);
		await sleep(300);
		rec.stages.city = { state: await page.evaluate(() => ({ depth: document.querySelector("[data-focus-panel]")?.dataset.focusDepth ?? null, url: location.pathname + location.search, world: window.__atlasMap?.world?.stats?.()?.mode ?? null })) };
		await stageShot("city");
		mark("stage:city:end");

		// city -> hood
		mark("stage:hood:start");
		await click('[data-focus-panel] .cf__entry-link[data-entry-name="Aldea Zama"]');
		await waitFor(page, () => document.querySelector("[data-focus-panel]")?.dataset.focusDepth === "neighbourhood", null, 45000, 200).catch(() => {});
		await waitDescentSettled(page, 90000);
		await sleep(280);
		rec.stages.hood = { state: await page.evaluate(() => ({ depth: document.querySelector("[data-focus-panel]")?.dataset.focusDepth ?? null, url: location.pathname + location.search, sharedReady: window.__atlasMap?.world?.shared?.stats?.()?.ready ?? null })) };
		await stageShot("hood");
		mark("stage:hood:end");

		// hood -> home muwan (dashboard open)
		mark("stage:home-open:start");
		await click('[data-focus-panel] .cf__home-link[href*="dev=muwan"]');
		await waitFor(page, () => {
			const st = document.querySelector("[data-workspace]")?.__atlasWorkspaceApi?.state?.();
			return document.querySelector("[data-focus-panel]")?.dataset.focusDepth === "home" && st?.home === "muwan";
		}, null, 60000, 200);
		await waitDescentSettled(page, 90000);
		await waitVariantReady(page, variant, `${rec.id}-home-open`, 180000);
		await sleep(550);
		await waitVariantFrame(page, variant);
		rec.stages["home-open"] = { state: await page.evaluate(() => ({ depth: document.querySelector("[data-focus-panel]")?.dataset.focusDepth ?? null, url: location.pathname + location.search, sharedReady: window.__atlasMap?.world?.shared?.stats?.()?.ready ?? null })), clearCheck: await clearCheck() };
		rec.meta = await collectMeta(page);
		rec.perf = await perfSnapshot(page);
		rec.resources = summarizeResources(rec.perf);
		const statsAtHome = await page.evaluate(() => {
			const w = window.__atlasMap;
			const s = w?.world?.shared?.stats?.() ?? null;
			const ws = w?.world?.stats?.() ?? null;
			return {
				shared: s ? {
					ready: s.ready, failed: s.failed, phase: s.phase, frames: s.frames, draws: s.draws, triangles: s.triangles,
					textures: s.textures ? { totalBytes: s.textures.totalBytes, totalDecodedBytes: s.textures.totalDecodedBytes } : null,
					geometry: s.geometry ? { bytes: s.geometry.bytes, vertices: s.geometry.vertices, triangles: s.geometry.triangles, trimTriangles: s.geometry.trimTriangles } : null,
					foliage: s.foliage ? { mode: s.foliage.mode, trees: s.foliage.trees, bytes: s.foliage.bytes, triangles: s.foliage.triangles, broadleaf: s.foliage.broadleaf, palm: s.foliage.palm } : null,
					ownership: s.ownership, coarseTreesDisabled: s.coarseTreesDisabled, glError: s.glError, glState: s.glState, framebuffer: s.framebuffer,
					renderTiming: s.renderTiming, forbiddenCalls: s.forbiddenCalls, disposed: s.disposed, context: s.context,
				} : null,
				world: ws ? {
					mode: ws.mode, tier: ws.tier, ownership: ws.ownership, coarseTreesDisabled: ws.coarseTreesDisabled,
					architecture: ws.architecture ? { ready: ws.architecture.ready, draws: ws.architecture.draws, tier: ws.architecture.lod?.activeTier, memory: ws.architecture.memory ?? null } : null,
					foliage: ws.foliage ? { ready: ws.foliage.ready, draws: ws.foliage.draws, owner: ws.foliage.owner } : null,
				} : null,
				ambient: w?.miniature?.stats?.()?.driver ?? null,
			};
		});
		rec.budget = { statsAtHome, framePacing: await measureFramePacing(page, cap.dpr > 1 ? 1400 : 1800), textures: statsAtHome.shared?.textures ?? null, geometry: statsAtHome.shared?.geometry ?? null, foliage: statsAtHome.shared?.foliage ?? null };
		await stageShot("home-open");
		mark("stage:home-open:end");

		// dashboard close
		mark("stage:dashboard-closed:start");
		await click("[data-sheet-close]");
		await waitFor(page, () => {
			const st = document.querySelector("[data-workspace]")?.__atlasWorkspaceApi?.state?.();
			return !document.querySelector(".cw__context")?.classList?.contains("is-open") && (st?.home === null || st?.scope !== "home");
		}, null, 60000, 200);
		await waitDescentSettled(page, 60000);
		await sleep(350);
		rec.stages["dashboard-closed"] = { state: await page.evaluate(() => {
			const st = document.querySelector("[data-workspace]")?.__atlasWorkspaceApi?.state?.();
			return { depth: document.querySelector("[data-focus-panel]")?.dataset.focusDepth ?? null, home: st?.home ?? null, scope: st?.scope ?? null, readingOpen: document.querySelector(".cw__context")?.classList?.contains("is-open") ?? null, url: location.pathname + location.search };
		}) };
		await stageShot("dashboard-closed");
		mark("stage:dashboard-closed:end");

		// select baktun
		mark("stage:baktun-open:start");
		await click('[data-focus-panel] .cf__home-link[href*="dev=baktun"]');
		await waitFor(page, () => {
			const st = document.querySelector("[data-workspace]")?.__atlasWorkspaceApi?.state?.();
			return document.querySelector("[data-focus-panel]")?.dataset.focusDepth === "home" && st?.home === "baktun";
		}, null, 60000, 200);
		await waitDescentSettled(page, 60000);
		await waitVariantFrame(page, variant);
		await sleep(300);
		rec.stages["baktun-open"] = { state: await clearCheck() };
		await stageShot("baktun-open");
		mark("stage:baktun-open:end");

		// reverse to muwan
		mark("stage:reverse-muwan:start");
		await click('[data-focus-panel] .cf__home-link[href*="dev=muwan"]');
		await waitFor(page, () => {
			const st = document.querySelector("[data-workspace]")?.__atlasWorkspaceApi?.state?.();
			return document.querySelector("[data-focus-panel]")?.dataset.focusDepth === "home" && st?.home === "muwan";
		}, null, 60000, 200);
		await waitDescentSettled(page, 60000);
		await waitVariantFrame(page, variant);
		await sleep(320);
		rec.stages["reverse-muwan"] = { state: await clearCheck() };
		await stageShot("reverse-muwan");
		mark("stage:reverse-muwan:end");

		// out to coast via region crumb (live navigation)
		mark("stage:coast-out:start");
		const crumb = await page.evaluate(() => {
			const links = [...document.querySelectorAll("[data-focus-panel] a.cf__crumb-link")];
			const el = links.find((a) => { const u = new URL(a.href, location.origin); return u.pathname === "/explore" && !u.searchParams.get("city"); });
			if (!el) return null;
			el.setAttribute("data-p07d-region-crumb", "1");
			return "[data-p07d-region-crumb]";
		});
		if (!crumb) throw new Error("region crumb not found");
		await click(crumb);
		await waitFor(page, () => Boolean(document.querySelector("[data-focus-panel]")) && document.querySelector("[data-focus-panel]")?.dataset.focusDepth === "region", null, 120000, 300);
		await sleep(550);
		rec.stages["coast-out"] = { state: await page.evaluate(() => ({ depth: document.querySelector("[data-focus-panel]")?.dataset.focusDepth ?? null, url: location.pathname + location.search })) };
		await stageShot("coast-out");
		mark("stage:coast-out:end");
		mark("journeyEnd");
		rec.network = summarizeNetwork(obs.requests, obs.responses);
		rec.errors = obs.pageErrors; rec.consoleErrors = obs.consoleErrors; rec.responses = obs.responses;
		log("journey variant done", rec.id, JSON.stringify({ stages: Object.keys(rec.frames).length, resourcesBytes: rec.resources?.totalTransferBytes, sharedDraws: statsAtHome.shared?.draws, frameMedian: rec.budget?.framePacing?.medianMs, errors: rec.errors.length }));
	} catch (e) {
		rec.error = String(e?.stack ?? e).slice(0, 1800);
		log("JOURNEY_VARIANT_ERROR", rec.id, rec.error.slice(0, 1000));
		rec.errors = obs.pageErrors; rec.consoleErrors = obs.consoleErrors; rec.responses = obs.responses;
	} finally {
		if (cdp) { try { await cdp.send("Page.stopScreencast"); } catch {} try { await cdp.detach(); } catch {} }
		await context.close().catch(() => {});
	}
	// Save raw 1x screencast frames outside git with hashes in clip.json.
	const savedFrames = [];
	for (let i = 0; i < clipFrames.length; i += 1) {
		const f = path.join(clipDir, `frame-${String(i).padStart(4, "0")}.jpg`);
		writeFileSync(f, Buffer.from(clipFrames[i].data, "base64"));
		savedFrames.push({ file: f, relFilm: relFilm(f), sha256: sha256File(f), bytes: statSync(f).size, timestamp: clipFrames[i].timestamp, atMs: clipFrames[i].atMs });
	}
	const clipRecord = {
		schema: "atlas-world-focus/P07d/journey-clip/1", cell: cap.id, variant, clock: rec.clock,
		viewport: cap.viewport, dpr: cap.dpr, url: rec.url, stageOrder: rec.stageOrder, marks: rec.marks,
		frameCount: savedFrames.length, frames: savedFrames, rawDir: clipDir, t0Epoch, errors: rec.error ? [rec.error] : [],
	};
	const clipJson = path.join(clipDir, "clip.json");
	writeFileSync(clipJson, JSON.stringify(clipRecord, null, 2) + "\n");
	rec.clip = { file: relFilm(clipJson), rawDir: clipDir, frameCount: savedFrames.length, frames: savedFrames.length, sha256: sha256File(clipJson) };
	// Keep capture.json lean: do not embed every frame hash inside capture (clip.json has them).
	rec.clip.frames = undefined;
	return rec;
}
async function captureJourney(browser) {
	const cells = [
		{ id: "desktop-day", viewportName: "desktop-1440x900-dpr1", viewport: DESKTOP, dpr: 1, isPhone: false, clock: "day" },
		{ id: "phone-day", viewportName: "phone-390x844-dpr2", viewport: PHONE, dpr: 2, isPhone: true, clock: "day" },
		{ id: "desktop-night", viewportName: "desktop-1440x900-dpr1", viewport: DESKTOP, dpr: 1, isPhone: false, clock: "night" },
		{ id: "phone-night", viewportName: "phone-390x844-dpr2", viewport: PHONE, dpr: 2, isPhone: true, clock: "night" },
	];
	const variants = variantFilter === "both" ? ["A", "B"] : [variantFilter];
	const rec = { schema: "atlas-world-focus/P07d/journey/1", order: [], runs: [], failures: [] };
	for (let ci = 0; ci < cells.length; ci += 1) {
		const cap = cells[ci];
		const order = ci % 2 === 0 ? [...variants] : [...variants].reverse();
		for (const variant of order) {
			rec.order.push(`${cap.id}:${variant}`);
			const run = await captureJourneyVariant(browser, cap, variant);
			rec.runs.push(run);
			if (run.error) rec.failures.push({ run: `${cap.id}-${variant}`, error: run.error });
			if (run.errors?.length) rec.failures.push({ run: `${cap.id}-${variant}`, error: `page errors: ${run.errors.slice(0, 2).map((e) => e.message).join(" | ")}` });
			if (run.consoleErrors?.length) rec.failures.push({ run: `${cap.id}-${variant}`, error: `console errors: ${run.consoleErrors.slice(0, 2).map((e) => e.text).join(" | ")}` });
		}
	}
	log("journey finished", JSON.stringify({ runs: rec.runs.length, failures: rec.failures.length, failuresDetail: rec.failures.slice(0, 6) }));
	return rec;
}

// ============================================================================ §6 visual checks (reduced motion, matched poses)
async function loadVariantPage(browser, { viewport = DESKTOP, dpr = 1, isPhone = false, reduced = true, clock = "day", variant = "B", atmosphere = false }) {
	const context = await browser.newContext({
		viewport, deviceScaleFactor: dpr, isMobile: isPhone, hasTouch: isPhone,
		timezoneId: TIMEZONE, locale: "en-US", ...(reduced ? { reducedMotion: "reduce" } : {}),
	});
	const page = await context.newPage();
	page.setDefaultTimeout(300000);
	const obs = attachObservers(page);
	const clockParam = clock === "day" ? DAY : NIGHT;
	const worldQuery = variant === "B" ? "world=shared" : "world=both";
	const url = `${base}${HOME_ROUTE}&${clockParam}&${worldQuery}&enhance=none${atmosphere ? "&atmosphere=on" : ""}`;
	return { context, page, obs, url };
}
async function captureCoast(browser) {
	const rec = { schema: "atlas-world-focus/P07d/coast/1", frozen: {}, moving: {}, failures: [] };
	const bearings = [155, 175, 195];
	try {
		for (const variant of ["A", "B"]) {
			// Frozen reduced-motion turn at fixed pose.
			const sess = await loadVariantPage(browser, { variant, atmosphere: true });
			try {
				await sess.page.goto(sess.url, { waitUntil: "domcontentloaded", timeout: 220000 });
				await waitVariantReady(sess.page, variant, `coast-frozen-${variant}`);
				await waitFor(sess.page, () => Boolean(window.__atlasMap?.usefulAt), null, 90000, 250);
				await waitFor(sess.page, () => !window.__atlasMap?.raw?.isMoving?.(), null, 45000, 200).catch(() => {});
				await sleep(600);
				await hideOverlays(sess.page);
				await sess.page.evaluate(() => { try { window.__atlasMap.raw.setMaxZoom?.(22); } catch {} });
				const frames = {};
				for (const bearing of bearings) {
					await jump(sess.page, { ...SEA_POSE, bearing });
					await waitVariantFrame(sess.page, variant);
					await sleep(350);
					const f = await shotMap(sess.page, path.join(OUT, "frames/coast", `${variant}-frozen-bearing-${bearing}.jpg`), 90);
					frames[bearing] = { ...f, bearing };
				}
				const pose = await sess.page.evaluate(() => { const m = window.__atlasMap.raw; const c = m.getCenter(); return { center: [c.lng, c.lat], zoom: m.getZoom(), pitch: m.getPitch(), bearing: m.getBearing() }; });
				const stats = await sess.page.evaluate(() => {
					const w = window.__atlasMap;
					const s = w?.world?.shared?.stats?.() ?? null;
					const ws = w?.world?.stats?.() ?? null;
					return { sea: w?.sea?.stats?.() ?? null, atmosphere: w?.atmosphere ? { on: w.atmosphere.on, mode: w.atmosphere.mode } : null, shared: s ? { ready: s.ready, frames: s.frames, draws: s.draws, glError: s.glError, dayVisible: s.dayVisible } : null, world: ws ? { mode: ws.mode, ownership: ws.ownership, architecture: ws.architecture ? { ready: ws.architecture.ready } : null, foliage: ws.foliage ? { ready: ws.foliage.ready } : null } : null };
				});
				rec.frozen[variant] = { variant, url: sess.url.replace(base, ""), pose, frames, stats, errors: sess.obs.pageErrors, consoleErrors: sess.obs.consoleErrors, responses: sess.obs.responses };
				log("coast frozen done", variant, JSON.stringify({ pose, sea: stats.sea?.frames, errors: sess.obs.pageErrors.length }));
			} catch (e) { rec.failures.push({ what: `frozen-${variant}`, error: String(e?.stack ?? e).slice(0, 1200) }); log("COAST_FROZEN_ERROR", variant, String(e).slice(0, 700)); }
			finally { await sess.context.close().catch(() => {}); }
			// Moving normal-motion phase at the fixed 175 bearing.
			const mov = await loadVariantPage(browser, { variant, reduced: false, atmosphere: true });
			try {
				await mov.page.goto(mov.url, { waitUntil: "domcontentloaded", timeout: 220000 });
				await waitVariantReady(mov.page, variant, `coast-moving-${variant}`);
				await waitFor(mov.page, () => Boolean(window.__atlasMap?.usefulAt), null, 90000, 250);
				await waitFor(mov.page, () => !window.__atlasMap?.raw?.isMoving?.(), null, 45000, 200).catch(() => {});
				await sleep(500);
				await hideOverlays(mov.page);
				await mov.page.evaluate(() => { try { window.__atlasMap.raw.setMaxZoom?.(22); } catch {} });
				await jump(mov.page, SEA_POSE);
				await waitVariantFrame(mov.page, variant);
				await sleep(350);
				const pose0 = await mov.page.evaluate(() => {
					const w = window.__atlasMap; const m = w.raw; const c = m.getCenter();
					return { pose: { center: [c.lng, c.lat], zoom: m.getZoom(), pitch: m.getPitch(), bearing: m.getBearing() }, seaFrames: w?.sea?.stats?.()?.frames ?? null, driverTime: w?.miniature?.stats?.()?.driver?.time ?? null, sharedFrames: w?.world?.shared?.stats?.()?.frames ?? null };
				});
				const f0 = await shotMap(mov.page, path.join(OUT, "frames/coast", `${variant}-moving-t0.jpg`), 90);
				await sleep(950);
				await waitVariantFrame(mov.page, variant);
				const pose1 = await mov.page.evaluate(() => {
					const w = window.__atlasMap; const m = w.raw; const c = m.getCenter();
					return { pose: { center: [c.lng, c.lat], zoom: m.getZoom(), pitch: m.getPitch(), bearing: m.getBearing() }, seaFrames: w?.sea?.stats?.()?.frames ?? null, driverTime: w?.miniature?.stats?.()?.driver?.time ?? null, sharedFrames: w?.world?.shared?.stats?.()?.frames ?? null };
				});
				const f1 = await shotMap(mov.page, path.join(OUT, "frames/coast", `${variant}-moving-t1.jpg`), 90);
				rec.moving[variant] = { variant, url: mov.url.replace(base, ""), pose0, pose1, f0, f1, framesDiffer: f0.sha256 !== f1.sha256, errors: mov.obs.pageErrors, consoleErrors: mov.obs.consoleErrors };
				log("coast moving done", variant, JSON.stringify({ framesDiffer: rec.moving[variant].framesDiffer, sea0: pose0.seaFrames, sea1: pose1.seaFrames, driverDelta: pose1.driverTime !== null && pose0.driverTime !== null ? round(pose1.driverTime - pose0.driverTime, 3) : null }));
			} catch (e) { rec.failures.push({ what: `moving-${variant}`, error: String(e?.stack ?? e).slice(0, 1200) }); log("COAST_MOVING_ERROR", variant, String(e).slice(0, 700)); }
			finally { await mov.context.close().catch(() => {}); }
		}
	} catch (e) { rec.failures.push({ what: "coast", error: String(e?.stack ?? e).slice(0, 1400) }); }
	return rec;
}

async function markerSnapshot(page, boxes, crowns) {
	return page.evaluate(({ boxes, crowns }) => {
		const w = window.__atlasMap;
		const map = w?.raw;
		const sh = w?.world?.shared;
		if (!map) return null;
		const box = map.getContainer().getBoundingClientRect();
		const mapCanvas = map.getCanvas();
		const projectLonLat = (lng, lat) => { const p = map.project([lng, lat]); return { x: p.x, y: p.y, inside: p.x >= 0 && p.y >= 0 && p.x <= mapCanvas.clientWidth && p.y <= mapCanvas.clientHeight }; };
		const outBoxes = boxes.map((b) => {
			const pts = [];
			for (const e of [b.minE, b.maxE]) for (const n of [b.minN, b.maxN]) for (const z of [0, b.h]) {
				const q = sh?.projectLocal?.([e, n, z]);
				if (q?.css) pts.push(q.css);
				else pts.push((() => { const ll = [(-87.4632) + e / 104473.04329359377, 20.1925 + n / 110574]; const p = map.project(ll); return [p.x, p.y]; })());
			}
			const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
			const bbox = { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
			return { id: b.id, short: b.short, bbox, center: projectLonLat((-87.4632) + ((b.minE + b.maxE) / 2) / 104473.04329359377, 20.1925 + ((b.minN + b.maxN) / 2) / 110574), inside: bbox.maxX >= 0 && bbox.minX <= mapCanvas.clientWidth && bbox.maxY >= 0 && bbox.minY <= mapCanvas.clientHeight };
		});
		const outCrowns = crowns.map((c) => ({ ...c, screen: projectLonLat(c.lng, c.lat) }));
		const s = w?.world?.shared?.stats?.() ?? null;
		const ws = w?.world?.stats?.() ?? null;
		return {
			canvas: { w: mapCanvas.clientWidth, h: mapCanvas.clientHeight, bw: mapCanvas.width, bh: mapCanvas.height },
			mapBox: { w: box.width, h: box.height },
			boxes: outBoxes, crowns: outCrowns,
			state: {
				shared: s ? { ready: s.ready, draws: s.draws, triangles: s.triangles, glError: s.glError, ownership: s.ownership, diagnosticMode: s.diagnosticMode } : null,
				world: ws ? {
					mode: ws.mode, ownership: ws.ownership, coarseTreesDisabled: ws.coarseTreesDisabled,
					architecture: ws.architecture ? { ready: ws.architecture.ready, draws: ws.architecture.draws, triangles: ws.architecture.triangles, tier: ws.architecture.lod?.activeTier, desiredTier: ws.architecture.lod?.desiredTier, extentPx: ws.architecture.lod?.extentPx, singleOpaqueOwner: ws.architecture.lod?.singleOpaqueOwner, transitions: ws.architecture.lod?.transitions?.length ?? null, owners: ws.architecture.lod?.owners ?? null } : null,
					foliage: ws.foliage ? { ready: ws.foliage.ready, owner: ws.foliage.owner, draws: ws.foliage.draws } : null,
				} : null,
			},
			pose: { center: [map.getCenter().lng, map.getCenter().lat], zoom: map.getZoom(), pitch: map.getPitch(), bearing: map.getBearing() },
		};
	}, { boxes, crowns });
}
async function captureLod(browser) {
	const rec = { schema: "atlas-world-focus/P07d/lod/1", variants: {}, failures: [] };
	const zooms = [13.6, 14.4, 15.2, 16.4, 17.4, 18.4, 19.2];
	let crowns = null;
	let bSession = null;
	try {
		// B first so crownSample world coordinates come from the real B fixture/archive.
		const sess = await loadVariantPage(browser, { variant: "B", reduced: true });
		bSession = sess;
		await sess.page.goto(sess.url, { waitUntil: "domcontentloaded", timeout: 220000 });
		await waitSharedReady(sess.page, "lod-B");
		await waitFor(sess.page, () => Boolean(window.__atlasMap?.usefulAt), null, 90000, 250);
		await waitFor(sess.page, () => !window.__atlasMap?.raw?.isMoving?.(), null, 45000, 200).catch(() => {});
		await sleep(500);
		await hideOverlays(sess.page);
		crowns = await sess.page.evaluate(() => {
			const s = window.__atlasMap?.world?.shared?.stats?.();
			const samples = s?.foliage?.crownSamples ?? [];
			const pick = [];
			for (let i = 0; i < samples.length && pick.length < 3; i += Math.max(1, Math.floor(samples.length / 3))) pick.push(samples[i]);
			if (pick.length < 3) for (const c of samples) { if (pick.length >= 3) break; if (!pick.includes(c)) pick.push(c); }
			return pick.slice(0, 3).map((c, i) => ({ id: `crown-${i + 1}`, e: c.e, n: c.n, heightM: c.heightM, lng: -87.4632 + c.e / 104473.04329359377, lat: 20.1925 + c.n / 110574 }));
		});
		if (!crowns || crowns.length < 3) throw new Error(`expected 3 crown samples, got ${JSON.stringify(crowns)}`);
		const runVariant = async (variant, existing) => {
			const own = !existing;
			const s = existing ?? await loadVariantPage(browser, { variant, reduced: true });
			const out = { variant, url: s.url.replace(base, ""), trace: [], frames: {}, rapidReverse: null, errors: s.obs.pageErrors, consoleErrors: s.obs.consoleErrors };
			try {
				if (own) {
					await s.page.goto(s.url, { waitUntil: "domcontentloaded", timeout: 220000 });
					await waitVariantReady(s.page, variant, `lod-${variant}`);
					await waitFor(s.page, () => Boolean(window.__atlasMap?.usefulAt), null, 90000, 250);
					await waitFor(s.page, () => !window.__atlasMap?.raw?.isMoving?.(), null, 45000, 200).catch(() => {});
					await sleep(500);
					await hideOverlays(s.page);
				}
				await s.page.evaluate(() => { try { window.__atlasMap.raw.setMaxZoom?.(22); } catch {} });
				const sequence = [
					...zooms.map((z) => ({ dir: "fwd", zoom: z })),
					...[...zooms].reverse().map((z) => ({ dir: "rev", zoom: z })),
				];
				for (const step of sequence) {
					const pose = { center: SEAM_CENTER, zoom: step.zoom, pitch: 35, bearing: 20 };
					await jump(s.page, pose);
					await waitVariantFrame(s.page, variant);
					await sleep(220);
					const tag = `${step.dir}-${String(step.zoom).replace(".", "_")}`;
					const snap = await markerSnapshot(s.page, SEAM_BOXES, crowns);
					const file = await shotMap(s.page, path.join(OUT, "frames/lod", `${variant}-${tag}.jpg`), 86);
					out.frames[tag] = file;
					out.trace.push({ step: tag, dir: step.dir, zoom: step.zoom, pose: snap?.pose, markers: snap, frame: file });
				}
				// Rapid reverse / interruption at fixed pose: relief -> massing -> relief (no one-frame flash / single owner).
				await jump(s.page, LOD_POSES.relief); await waitVariantFrame(s.page, variant); await sleep(200);
				const pre = await markerSnapshot(s.page, SEAM_BOXES, crowns);
				await jump(s.page, LOD_POSES.massing);
				await sleep(60);
				const mid = await markerSnapshot(s.page, SEAM_BOXES, crowns);
				const midFrame = await shotMap(s.page, path.join(OUT, "frames/lod", `${variant}-rapid-mid.jpg`), 86);
				await jump(s.page, LOD_POSES.relief);
				await waitVariantFrame(s.page, variant);
				await sleep(260);
				const post = await markerSnapshot(s.page, SEAM_BOXES, crowns);
				const postFrame = await shotMap(s.page, path.join(OUT, "frames/lod", `${variant}-rapid-post.jpg`), 86);
				out.rapidReverse = { pre, mid, post, midFrame, postFrame };
				log("lod variant done", variant, JSON.stringify({ steps: out.trace.length, errors: out.errors.length, rapidOwner: mid?.state?.world?.architecture?.singleOpaqueOwner ?? null }));
			} catch (e) { out.error = String(e?.stack ?? e).slice(0, 1500); log("LOD_VARIANT_ERROR", variant, out.error.slice(0, 700)); }
			finally { if (own) await s.context.close().catch(() => {}); }
			return out;
		};
		rec.variants.B = await runVariant("B", bSession);
		bSession = null;
		rec.variants.A = await runVariant("A", null);
		rec.crowns = crowns;
		rec.buildings = SEAM_BOXES;
	} catch (e) { rec.failures.push({ what: "lod", error: String(e?.stack ?? e).slice(0, 1500) }); log("LOD_ERROR", rec.failures[0].error.slice(0, 800)); if (bSession) await bSession.context.close().catch(() => {}); }
	return rec;
}

async function captureClose(browser) {
	const rec = { schema: "atlas-world-focus/P07d/close/1", variant: "B", poses: {}, failures: [] };
	const sess = await loadVariantPage(browser, { variant: "B", reduced: true });
	try {
		await sess.page.goto(sess.url, { waitUntil: "domcontentloaded", timeout: 220000 });
		await waitSharedReady(sess.page, "close-B");
		await waitFor(sess.page, () => Boolean(window.__atlasMap?.usefulAt), null, 90000, 250);
		await waitFor(sess.page, () => !window.__atlasMap?.raw?.isMoving?.(), null, 45000, 200).catch(() => {});
		await sleep(500);
		await hideOverlays(sess.page);
		await sess.page.evaluate(() => { try { window.__atlasMap.raw.setMaxZoom?.(22); } catch {} });
		await sess.page.evaluate(() => window.__atlasMap.world.shared.setEnhancements({ recesses: true, roofscape: true, foliage: true, materials: true, lighting: true }));
		await waitSharedFrame(sess.page);
		const baseStats = await sess.page.evaluate(() => {
			const s = window.__atlasMap.world.shared.stats();
			return { enhancements: s.enhancements, geometry: s.geometry, foliage: s.foliage, textures: s.textures ? { totalBytes: s.textures.totalBytes, totalDecodedBytes: s.textures.totalDecodedBytes } : null, diagnosticMode: s.diagnosticMode };
		});
		rec.baselineStats = baseStats;
		for (const [name, pose] of Object.entries(CLOSE_POSES)) {
			const item = { name, pose, frames: {}, geometryProof: null, anchors: null, marker: null, stats: null };
			try {
				await jump(sess.page, pose);
				await waitSharedFrame(sess.page);
				await sleep(280);
				// Lit reference + clay/albedo diagnostic modes.
				for (const mode of ["lit", "clay", "albedo"]) {
					await sess.page.evaluate((m) => window.__atlasMap.world.shared.setDiagnosticMode(m), mode);
					await waitSharedFrame(sess.page);
					await sleep(160);
					item.frames[mode] = await shotMap(sess.page, path.join(OUT, "frames/close", `${name}-${mode}.jpg`), 92);
				}
				// Geometry proof in clay: recesses+roofscape on vs off (same camera, same mode).
				await sess.page.evaluate(() => { window.__atlasMap.world.shared.setDiagnosticMode("clay"); window.__atlasMap.world.shared.setEnhancements({ recesses: true, roofscape: true }); });
				await waitSharedFrame(sess.page);
				item.frames.clayGeoOn = await shotMap(sess.page, path.join(OUT, "frames/close", `${name}-clay-geo-on.jpg`), 92);
				await sess.page.evaluate(() => { window.__atlasMap.world.shared.setEnhancements({ recesses: false, roofscape: false }); });
				await waitSharedFrame(sess.page);
				item.frames.clayGeoOff = await shotMap(sess.page, path.join(OUT, "frames/close", `${name}-clay-geo-off.jpg`), 92);
				await sess.page.evaluate(() => { window.__atlasMap.world.shared.setEnhancements({ recesses: true, roofscape: true, foliage: true, materials: true, lighting: true }); window.__atlasMap.world.shared.setDiagnosticMode("lit"); });
				await waitSharedFrame(sess.page);
				// Project anchor boxes for analyzer crops.
				item.marker = await sess.page.evaluate(({ name, pose }) => {
					const w = window.__atlasMap; const sh = w?.world?.shared; const map = w?.raw;
					const box = map.getContainer().getBoundingClientRect();
					const canvas = map.getCanvas();
					const out = { mapBox: { w: box.width, h: box.height }, canvas: { w: canvas.clientWidth, h: canvas.clientHeight } };
					if (pose.building) {
						const b = [
							{ id: "350", minE: 85.86176612680828, minN: 95.98012281541918, maxE: 97.91116457547446, maxN: 116.85632815461294, h: 12.6 },
							{ id: "9", minE: 816.1112678536466, minN: 797.9769863442799, maxE: 881.682436223126, maxN: 867.5643337885363, h: 18.9 },
							{ id: "synthetic:gable-20deg", minE: 233.00000186388982, minN: 115.99999886887073, maxE: 246.99999560959034, maxN: 123.99999459685813, h: 7.5 },
						].find((x) => x.id === pose.building);
						const pts = [];
						for (const e of [b.minE, b.maxE]) for (const n of [b.minN, b.maxN]) for (const z of [0, b.h]) { const q = sh?.projectLocal?.([e, n, z]); if (q?.css) pts.push(q.css); }
						const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
						const bbox = { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
						out.building = { id: b.id, bbox, crop: { x: Math.max(0, Math.round(bbox.minX - 30)), y: Math.max(0, Math.round(bbox.minY - 30)), w: Math.min(Math.round(bbox.maxX - bbox.minX + 60), Math.round(box.width)), h: Math.min(Math.round(bbox.maxY - bbox.minY + 60), Math.round(box.height)) } };
					}
					if (pose.crown) {
						const s = sh?.stats?.();
						out.foliage = { mode: s?.foliage?.mode, trees: s?.foliage?.trees, broadleaf: s?.foliage?.broadleaf, palm: s?.foliage?.palm, crownSamples: s?.foliage?.crownSamples?.slice(0, 4) ?? [] };
						out.crop = { x: Math.round(box.width * 0.25), y: Math.round(box.height * 0.18), w: Math.round(box.width * 0.5), h: Math.round(box.height * 0.64) };
					}
					return out;
				}, { name, pose });
				item.stats = await sess.page.evaluate(() => {
					const s = window.__atlasMap.world.shared.stats();
					return { diagnosticMode: s.diagnosticMode, geometry: s.geometry, foliage: s.foliage, enhancements: s.enhancements, draws: s.draws, triangles: s.triangles, glError: s.glError };
				});
				rec.poses[name] = item;
				log("close pose done", name, JSON.stringify({ building: item.marker?.building?.id ?? null, crop: item.marker?.building?.crop ?? item.marker?.crop ?? null }));
			} catch (e) { item.error = String(e?.stack ?? e).slice(0, 1400); rec.failures.push({ what: name, error: item.error }); log("CLOSE_POSE_ERROR", name, item.error.slice(0, 700)); }
		}
		rec.errors = sess.obs.pageErrors; rec.consoleErrors = sess.obs.consoleErrors;
	} catch (e) { rec.failures.push({ what: "close", error: String(e?.stack ?? e).slice(0, 1500) }); log("CLOSE_ERROR", rec.failures[0].error.slice(0, 800)); }
	finally { await sess.context.close().catch(() => {}); }
	return rec;
}

async function captureReverse(browser) {
	const rec = { schema: "atlas-world-focus/P07d/reverse/1", variant: "B", before: null, afterInterruption: null, afterRebuild: null, fingerprintBefore: null, fingerprintAfterInterruption: null, fingerprintAfterRebuild: null, frames: {}, failures: [] };
	const sess = await loadVariantPage(browser, { variant: "B", reduced: true });
	const fingerprint = (page) => page.evaluate(() => {
		const w = window.__atlasMap;
		const s = w?.world?.shared?.stats?.() ?? null;
		const ws = w?.world?.stats?.() ?? null;
		const root = document.querySelector("[data-workspace]");
		const st = root?.__atlasWorkspaceApi?.state?.() ?? null;
		const map = w?.raw;
		const c = map?.getCenter?.();
		const order = (map?.style && (map.style._order || map.style.order)) || [];
		return {
			pose: c ? { center: [+c.lng.toFixed(7), +c.lat.toFixed(7)], zoom: +map.getZoom().toFixed(5), pitch: +map.getPitch().toFixed(3), bearing: +map.getBearing().toFixed(3) } : null,
			padding: map?.getPadding?.() ?? null,
			parts: s?.geometry ? { batches: s.geometry.batches?.map((b) => ({ material: b.material, vertices: b.vertices, triangles: b.triangles, bytes: b.bytes })), trimTriangles: s.geometry.trimTriangles, meshTriangles: s.geometry.meshTriangles, propInstances: s.geometry.basePropInstances } : null,
			foliage: s?.foliage ? { mode: s.foliage.mode, trees: s.foliage.trees, broadleaf: s.foliage.broadleaf, palm: s.foliage.palm, understory: s.foliage.understory, crownSamples: s.foliage.crownSamples, triangles: s.foliage.triangles } : null,
			fixture: s?.fixture ?? null,
			ownership: ws?.ownership?.keys?.keys?.map((k) => k.canonicalId) ?? null,
			selection: st?.home ?? null, reveal: (() => { try { return w?.reveal?.state?.() ?? null; } catch { return null; } })(),
			card: document.querySelector(".cw__reveal-card")?.dataset?.revealCard ?? null,
			lantern: document.querySelector(".cw__lantern")?.dataset?.revealSlug ?? null,
			layerOrder: order, draws: s?.draws ?? null, triangles: s?.triangles ?? null, diagnosticMode: s?.diagnosticMode ?? null,
		};
	});
	try {
		await sess.page.goto(sess.url, { waitUntil: "domcontentloaded", timeout: 220000 });
		await waitSharedReady(sess.page, "reverse-B");
		await waitFor(sess.page, () => Boolean(window.__atlasMap?.usefulAt), null, 90000, 250);
		await waitFor(sess.page, () => !window.__atlasMap?.raw?.isMoving?.(), null, 45000, 200).catch(() => {});
		await waitFor(sess.page, () => {
			const rv = window.__atlasMap?.reveal?.state?.();
			return Boolean(rv && rv.open && rv.slug === "muwan" && document.querySelector(".cw__reveal-card") && document.querySelector(".cw__lantern"));
		}, null, 60000, 200);
		await sleep(650);
		await waitSharedFrame(sess.page);
		await hideOverlays(sess.page);
		await waitSharedFrame(sess.page);
		await sleep(300);
		rec.before = await fingerprint(sess.page);
		await hideOverlays(sess.page);
		rec.frames.before = await shotMap(sess.page, path.join(OUT, "frames/reverse/before.jpg"), 92);
		rec.fingerprintBefore = rec.before;
		// Interruption: select Baktun then reverse to Muwan through the real live navigation
		// (camera away and back with the workspace's own padding/frame, never a zero-padding jump).
		const click = async (sel) => { const ok = await sess.page.evaluate((s) => { const el = document.querySelector(s); if (!el) return false; el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, detail: 1 })); return true; }, sel); if (!ok) throw new Error(`missing ${sel}`); };
		await click('[data-focus-panel] .cf__home-link[href*="dev=baktun"]');
		await waitFor(sess.page, () => {
			const ws = document.querySelector("[data-workspace]")?.__atlasWorkspaceApi?.state?.();
			const rv = window.__atlasMap?.reveal?.state?.();
			return ws?.home === "baktun" && rv?.open === true && rv?.slug === "baktun" && !window.__atlasMap?.raw?.isMoving?.();
		}, null, 60000, 200);
		await sleep(300);
		await click('[data-focus-panel] .cf__home-link[href*="dev=muwan"]');
		await waitFor(sess.page, () => {
			const ws = document.querySelector("[data-workspace]")?.__atlasWorkspaceApi?.state?.();
			const rv = window.__atlasMap?.reveal?.state?.();
			return ws?.home === "muwan" && rv?.open === true && rv?.slug === "muwan" && document.querySelector(".cw__reveal-card")?.dataset?.revealCard === "muwan" && !window.__atlasMap?.raw?.isMoving?.();
		}, null, 60000, 200);
		await sleep(350);
		await waitSharedFrame(sess.page);
		await hideOverlays(sess.page);
		await waitSharedFrame(sess.page);
		await sleep(300);
		rec.afterInterruption = await fingerprint(sess.page);
		await hideOverlays(sess.page);
		rec.frames.afterInterruption = await shotMap(sess.page, path.join(OUT, "frames/reverse/after-interruption.jpg"), 92);
		rec.fingerprintAfterInterruption = rec.afterInterruption;
		// Rebuild interruption: remove and reinsert adapter at the same pose/selection/padding.
		const rem = await sess.page.evaluate(() => window.__atlasMap.world.shared.remove());
		await sleep(500);
		const rein = await sess.page.evaluate(async () => window.__atlasMap.world.shared.reinsert());
		await waitFor(sess.page, () => {
			const st = window.__atlasMap?.world?.shared?.stats?.(); const ws = window.__atlasMap?.world?.stats?.();
			const rv = window.__atlasMap?.reveal?.state?.();
			return Boolean(st && st.ready && st.frames >= 2 && ws?.ownership?.masked === true && rv?.open === true && rv?.slug === "muwan" && document.querySelector(".cw__reveal-card")?.dataset?.revealCard === "muwan");
		}, null, 120000, 300);
		await sleep(300);
		await waitSharedFrame(sess.page);
		await hideOverlays(sess.page);
		await waitSharedFrame(sess.page);
		await sleep(300);
		rec.afterRebuild = await fingerprint(sess.page);
		await hideOverlays(sess.page);
		rec.frames.afterRebuild = await shotMap(sess.page, path.join(OUT, "frames/reverse/after-rebuild.jpg"), 92);
		rec.fingerprintAfterRebuild = rec.afterRebuild;
		rec.rebuild = { remove: { ok: rem?.ok, disposed: rem?.record?.after?.disposed, disposedOnce: rem?.record?.disposedOnce }, reinsert: { ok: rein?.ok, layerId: rein?.layerId } };
		rec.errors = sess.obs.pageErrors; rec.consoleErrors = sess.obs.consoleErrors;
		log("reverse done", JSON.stringify({ beforePose: rec.before.pose, afterPose: rec.afterInterruption.pose, rebuildPose: rec.afterRebuild.pose, paddingSame: JSON.stringify(rec.before.padding) === JSON.stringify(rec.afterInterruption.padding), partsSame: JSON.stringify(rec.before.parts) === JSON.stringify(rec.afterRebuild.parts), crownsSame: JSON.stringify(rec.before.foliage) === JSON.stringify(rec.afterRebuild.foliage), revealSame: JSON.stringify(rec.before.reveal) === JSON.stringify(rec.afterInterruption.reveal), frameSame: rec.frames.before.sha256 === rec.frames.afterInterruption.sha256 }));
	} catch (e) { rec.failures.push({ what: "reverse", error: String(e?.stack ?? e).slice(0, 1500) }); log("REVERSE_ERROR", rec.failures[0].error.slice(0, 800)); }
	finally { await sess.context.close().catch(() => {}); }
	return rec;
}

async function captureNightReduced(browser) {
	const rec = { schema: "atlas-world-focus/P07d/night-reduced/1", runs: {}, failures: [] };
	const specs = [
		{ id: "desktop-night-B-reduced", variant: "B", clock: "night", viewport: DESKTOP, dpr: 1, isPhone: false },
		{ id: "phone-night-B-reduced", variant: "B", clock: "night", viewport: PHONE, dpr: 2, isPhone: true },
		{ id: "desktop-night-A-reduced", variant: "A", clock: "night", viewport: DESKTOP, dpr: 1, isPhone: false },
	];
	for (const spec of specs) {
		const sess = await loadVariantPage(browser, { variant: spec.variant, clock: spec.clock, viewport: spec.viewport, dpr: spec.dpr, isPhone: spec.isPhone, reduced: true });
		const run = { ...spec, url: sess.url.replace(base, ""), ambient: null, repaintTest: null, reveal: null, stats: null, frames: {}, errors: [], consoleErrors: [], unexpectedPageErrors: [] };
		try {
			await sess.page.goto(sess.url, { waitUntil: "domcontentloaded", timeout: 220000 });
			await waitVariantReady(sess.page, spec.variant, spec.id);
			await waitFor(sess.page, () => Boolean(window.__atlasMap?.usefulAt), null, 90000, 250);
			await waitFor(sess.page, () => !window.__atlasMap?.raw?.isMoving?.(), null, 45000, 200).catch(() => {});
			// Wait for reveal settle under reduced motion.
			await sleep(1200);
			await waitVariantFrame(sess.page, spec.variant);
			run.ambient = await sess.page.evaluate(() => {
				const d = window.__atlasMap?.miniature?.stats?.()?.driver ?? null;
				return d ? { running: d.running, paused: d.paused, ticks: d.ticks, time: d.time } : null;
			});
			run.repaintTest = await sess.page.evaluate(async () => {
				const map = window.__atlasMap?.raw;
				if (!map) return { error: "no map" };
				const framesNow = () => window.__atlasMap?.world?.shared?.stats?.()?.frames ?? null;
				const before = framesNow();
				let renders = 0;
				const onRender = () => { renders += 1; };
				map.on("render", onRender);
				await new Promise((r) => setTimeout(r, 2200));
				// Settled interval ends BEFORE the explicit repaint below: zero ambient renders and
				// stable shared-layer frame counter prove no ambient repaint is scheduled.
				const settledRenders = renders;
				const framesSettled = framesNow();
				map.triggerRepaint();
				await new Promise((r) => setTimeout(r, 500));
				map.off("render", onRender);
				const after = framesNow();
				return {
					settledRenders, framesBefore: before, framesSettled, framesAfter: after,
					framesStable: before === framesSettled,
					rendersAfterExplicitRepaint: renders,
					repaintWorks: renders > settledRenders,
					explicitRepaintFrameIncremented: before !== null && framesSettled !== null && after !== null ? after >= framesSettled : null,
				};
			});
			run.reveal = await revealSnapshot(sess.page);
			run.stats = await sess.page.evaluate(() => {
				const w = window.__atlasMap;
				const s = w?.world?.shared?.stats?.() ?? null;
				const ws = w?.world?.stats?.() ?? null;
				return {
					shared: s ? { ready: s.ready, failed: s.failed, frames: s.frames, draws: s.draws, triangles: s.triangles, dayVisible: s.dayVisible, opacity: s.opacity, ownership: s.ownership, glError: s.glError, glState: s.glState, framebuffer: s.framebuffer, forbiddenCalls: s.forbiddenCalls } : null,
					world: ws ? { mode: ws.mode, ownership: ws.ownership, coarseTreesDisabled: ws.coarseTreesDisabled, architecture: ws.architecture ? { ready: ws.architecture.ready } : null, foliage: ws.foliage ? { ready: ws.foliage.ready } : null } : null,
				};
			});
			run.frames.dashboard = await shotPage(sess.page, path.join(OUT, "frames/night", `${spec.id}-dashboard.jpg`), 86);
			await hideOverlays(sess.page);
			await waitVariantFrame(sess.page, spec.variant);
			run.frames.clean = await shotMap(sess.page, path.join(OUT, "frames/night", `${spec.id}-clean.jpg`), 90);
			run.errors = sess.obs.pageErrors; run.consoleErrors = sess.obs.consoleErrors;
			run.unexpectedPageErrors = run.errors.filter((e) => !KNOWN_CONTEXT_RACE.test(e.message));
			rec.runs[spec.id] = run;
			log("night reduced done", spec.id, JSON.stringify({ ambient: run.ambient?.paused, settledRenders: run.repaintTest?.settledRenders, framesStable: run.repaintTest?.framesStable, dayVisible: run.stats?.shared?.dayVisible ?? null, revealOpen: run.reveal?.open, revealSlug: run.reveal?.slug, errors: run.unexpectedPageErrors.length }));
		} catch (e) { run.error = String(e?.stack ?? e).slice(0, 1500); rec.failures.push({ what: spec.id, error: run.error }); log("NIGHT_REDUCED_ERROR", spec.id, run.error.slice(0, 800)); }
		finally { await sess.context.close().catch(() => {}); }
	}
	return rec;
}

async function captureStationary(browser) {
	const rec = { schema: "atlas-world-focus/P07d/stationary/1", variants: {}, failures: [] };
	for (const variant of ["A", "B"]) {
		const sess = await loadVariantPage(browser, { variant, reduced: false });
		const run = { variant, url: sess.url.replace(base, ""), pose0: null, pose1: null, cameraStayed: false, frames: {}, clip: null, errors: [], consoleErrors: [] };
		let cdp = null;
		const rawFrames = [];
		try {
			await sess.page.goto(sess.url, { waitUntil: "domcontentloaded", timeout: 220000 });
			await waitVariantReady(sess.page, variant, `stationary-${variant}`);
			await waitFor(sess.page, () => Boolean(window.__atlasMap?.usefulAt), null, 90000, 250);
			await waitFor(sess.page, () => !window.__atlasMap?.raw?.isMoving?.(), null, 45000, 200).catch(() => {});
			await sleep(500);
			await hideOverlays(sess.page);
			await waitVariantFrame(sess.page, variant);
			const readPose = () => sess.page.evaluate(() => { const m = window.__atlasMap.raw; const c = m.getCenter(); return { center: [+c.lng.toFixed(7), +c.lat.toFixed(7)], zoom: +m.getZoom().toFixed(5), pitch: +m.getPitch().toFixed(3), bearing: +m.getBearing().toFixed(3) }; });
			run.pose0 = await readPose();
			const clipDir = path.join(FILMS, "clips", "stationary", variant);
			mkdirSync(clipDir, { recursive: true });
			try {
				cdp = await sess.context.newCDPSession(sess.page);
				cdp.on("Page.screencastFrame", (frame) => {
					if (rawFrames.length < 90) rawFrames.push({ data: frame.data, timestamp: frame.metadata?.timestamp ?? null });
					cdp.send("Page.screencastFrameAck", { sessionId: frame.sessionId }).catch(() => {});
				});
				await cdp.send("Page.startScreencast", { format: "jpeg", quality: 58, everyNthFrame: 1 });
			} catch {}
			run.frames.t0 = await shotMap(sess.page, path.join(OUT, "frames/visual", `stationary-${variant}-t0.jpg`), 90);
			await sleep(1200);
			await waitVariantFrame(sess.page, variant);
			run.frames.t1 = await shotMap(sess.page, path.join(OUT, "frames/visual", `stationary-${variant}-t1.jpg`), 90);
			run.pose1 = await readPose();
			run.cameraStayed = JSON.stringify(run.pose0) === JSON.stringify(run.pose1);
			if (cdp) { try { await cdp.send("Page.stopScreencast"); } catch {} try { await cdp.detach(); } catch {} cdp = null; }
			const saved = [];
			for (let i = 0; i < rawFrames.length; i += 1) {
				const f = path.join(clipDir, `frame-${String(i).padStart(4, "0")}.jpg`);
				writeFileSync(f, Buffer.from(rawFrames[i].data, "base64"));
				saved.push({ file: relFilm(f), sha256: sha256File(f), bytes: statSync(f).size, timestamp: rawFrames[i].timestamp });
			}
			const clipJson = path.join(clipDir, "clip.json");
			writeFileSync(clipJson, JSON.stringify({ schema: "atlas-world-focus/P07d/stationary-clip/1", variant, url: run.url, pose0: run.pose0, pose1: run.pose1, cameraStayed: run.cameraStayed, frames: saved }, null, 2) + "\n");
			run.clip = { file: relFilm(clipJson), rawDir: clipDir, frameCount: saved.length };
			run.errors = sess.obs.pageErrors; run.consoleErrors = sess.obs.consoleErrors;
			log("stationary done", variant, JSON.stringify({ cameraStayed: run.cameraStayed, clipFrames: saved.length, framesDiffer: run.frames.t0.sha256 !== run.frames.t1.sha256 }));
		} catch (e) { run.error = String(e?.stack ?? e).slice(0, 1400); rec.failures.push({ what: `stationary-${variant}`, error: run.error }); log("STATIONARY_ERROR", variant, run.error.slice(0, 700)); }
		finally { if (cdp) { try { await cdp.send("Page.stopScreencast"); } catch {} try { await cdp.detach(); } catch {} } await sess.context.close().catch(() => {}); }
		rec.variants[variant] = run;
	}
	return rec;
}

async function captureVisual(browser) {
	const rec = { schema: "atlas-world-focus/P07d/visual/1", order: ["coast", "stationary", "lod", "close", "reverse", "night"], coast: null, stationary: null, lod: null, close: null, reverse: null, nightReduced: null, failures: [] };
	rec.coast = await captureCoast(browser);
	if (rec.coast.failures?.length) rec.failures.push(...rec.coast.failures.map((f) => ({ ...f, section: "coast" })));
	log("visual coast complete");
	rec.stationary = await captureStationary(browser);
	if (rec.stationary.failures?.length) rec.failures.push(...rec.stationary.failures.map((f) => ({ ...f, section: "stationary" })));
	log("visual stationary complete");
	rec.lod = await captureLod(browser);
	if (rec.lod.failures?.length) rec.failures.push(...rec.lod.failures.map((f) => ({ ...f, section: "lod" })));
	log("visual lod complete");
	rec.close = await captureClose(browser);
	if (rec.close.failures?.length) rec.failures.push(...rec.close.failures.map((f) => ({ ...f, section: "close" })));
	log("visual close complete");
	rec.reverse = await captureReverse(browser);
	if (rec.reverse.failures?.length) rec.failures.push(...rec.reverse.failures.map((f) => ({ ...f, section: "reverse" })));
	log("visual reverse complete");
	rec.nightReduced = await captureNightReduced(browser);
	if (rec.nightReduced.failures?.length) rec.failures.push(...rec.nightReduced.failures.map((f) => ({ ...f, section: "nightReduced" })));
	log("visual night complete");
	return rec;
}

// ============================================================================ main / merge
async function main() {
	const previous = existsSync(capturePath) ? (() => { try { return JSON.parse(readFileSync(capturePath, "utf8")); } catch { return null; } })() : null;
	const build = { ...gitInfo(), browser: null };
	const manifest = {
		schema: "atlas-world-focus/P07d/capture/1",
		generatedUtc: new Date().toISOString(), base, ssrControl, ssrControlPrefix, filmsDir: FILMS,
		build, mapAssetManifest: mapAssetManifest(), fixtureHash: fixtureHash(), fixtureArg,
		sections: previous?.sections ?? {},
		failures: [],
		unverified: [
			"Hardware GPU and physical-phone FPS/VRAM/thermal/network budgets are UNVERIFIED: all browser measurements are headed Chromium + SwiftShader software WebGL2 on a shared Linux box; no device pass is claimed.",
			"Phone viewport 390x844 DPR2 is Chromium/Playwright device emulation (MapLibre phone tier); physical phone hardware remains UNVERIFIED.",
			"Close/LOD diagnostic poses call map.setMaxZoom(22) beyond committed style maxZoom 17; labelled harness diagnostics only, never the default camera.",
			"SwiftShader is slow: matched journey films encode at 6 fps at real 1x stage duration (no cap/time-lapse) from CDP screencast frames, aligned on max(A,B) stage duration, with static still fallback where a stage had no changed clip frame; no production compressed-HAR bandwidth claim (dev server module transfer measured).",
			"Frozen P06 fixtures emit roof props shade/tank only; vent template is implemented/tested on CPU but not emitted by frozen fixtures.",
		],
	};
	const browser = await chromium.launch({ headless: false, args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--disable-gpu-watchdog"] });
	try {
		manifest.build.browser = browser.version();
		log("P07d capture start", JSON.stringify({ base, browser: browser.version(), out: rel(OUT), films: FILMS, only: only ? [...only] : null }));
		if (want("controls")) {
			log("section controls start");
			manifest.sections.controls = await captureControls(browser);
			log("section controls done", JSON.stringify({ failures: manifest.sections.controls.failures?.length ?? null }));
		}
		if (want("lifecycle")) {
			log("section lifecycle start");
			manifest.sections.lifecycle = await captureLifecycle(browser);
			log("section lifecycle done", JSON.stringify({ checks: manifest.sections.lifecycle.checks?.length, failures: manifest.sections.lifecycle.failures?.length }));
		}
		if (want("journey")) {
			log("section journey start");
			manifest.sections.journey = await captureJourney(browser);
			log("section journey done", JSON.stringify({ runs: manifest.sections.journey.runs?.length, failures: manifest.sections.journey.failures?.length }));
		}
		const reverseOnly = Boolean(only && only.has("reverse"));
		if (want("visual")) {
			log("section visual start");
			manifest.sections.visual = await captureVisual(browser);
			log("section visual done", JSON.stringify({ failures: manifest.sections.visual.failures?.length }));
		} else if (reverseOnly) {
			log("section reverse start");
			const prevVisual = manifest.sections.visual;
			if (!prevVisual) throw new Error("visual section missing; run --only visual first");
			const rev = await captureReverse(browser);
			prevVisual.reverse = rev;
			prevVisual.failures = [
				...(prevVisual.failures ?? []).filter((f) => (f.section ?? "") !== "reverse" && f.what !== "reverse"),
				...(rev.failures ?? []).map((f) => ({ ...f, section: "reverse" })),
			];
			manifest.sections.visual = prevVisual;
			log("section reverse done", JSON.stringify({ failures: rev.failures?.length ?? 0 }));
		}
	} catch (e) {
		manifest.failures.push({ section: "harness", error: String(e?.stack ?? e).slice(0, 1800) });
		log("P07D_HARNESS_ERROR", String(e?.stack ?? e).slice(0, 1200));
	} finally {
		await browser.close().catch(() => {});
	}
	// Recompute merged failures from all retained sections.
	manifest.failures = [];
	for (const [name, sec] of Object.entries(manifest.sections)) {
		if (!sec) continue;
		if (Array.isArray(sec.failures)) manifest.failures.push(...sec.failures.map((f) => ({ ...f, section: f.section ?? name })));
		if (name === "controls") {
			for (const r of [sec.defaultRoute, sec.nativeARoute]) if (r?.error) manifest.failures.push({ section: "controls", what: r.id, error: r.error });
		}
		if (name === "lifecycle") {
			for (const c of sec.loops?.contexts ?? []) if (c.error) manifest.failures.push({ section: "lifecycle", what: c.id, error: c.error });
		}
	}
	manifest.generatedUtc = new Date().toISOString();
	writeFileSync(capturePath, JSON.stringify(manifest, null, 2) + "\n");
	log("P07d capture finished", JSON.stringify({ sections: Object.keys(manifest.sections), failures: manifest.failures.length, failuresDetail: manifest.failures.slice(0, 8) }));
	// Required section failures exit nonzero when the section was requested/run; existing retained failures also flagged.
	const requestedFailure = manifest.failures.some((f) => !only || only.has(f.section) || f.section === "harness");
	return requestedFailure ? 1 : 0;
}
const code = await main().catch((e) => { console.error(String(e?.stack ?? e)); return 1; });
process.exit(code);
