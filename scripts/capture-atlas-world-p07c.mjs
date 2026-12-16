#!/usr/bin/env node
/**
 * P07c shared Three.js B enhancement capture harness (headed Chromium under Xvfb, one
 * browser at a time, SwiftShader software WebGL2, reduced-motion frozen for visual pairs).
 *
 *   xvfb-run -a node scripts/capture-atlas-world-p07c.mjs \
 *     --base http://127.0.0.1:4348 \
 *     --ssr-control http://127.0.0.1:4350 \
 *     --ssr-control-prefix /home/admin/.cache/opencode-tmp/opencode/p07c-head/
 *
 * Output is restricted to docs/evidence/atlas-world-focus/P07c. Writes capture.json; run
 * scripts/analyze-atlas-world-p07c.mjs afterwards for metrics, checks, contact sheet and run.json.
 */
import { createRequire } from "node:module";
import { execSync } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const sharp = createRequire("/home/admin/headless-platform/")("sharp");

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "docs", "evidence", "atlas-world-focus", "P07c");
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
for (const sub of ["logs", "frames/integrated", "frames/seam", "frames/diagnostics", "frames/ablations", "frames/contact", "checks"]) {
	mkdirSync(path.join(OUT, sub), { recursive: true });
}
const rel = (p) => path.relative(OUT, p).split(path.sep).join("/");
const logFile = path.join(OUT, "logs", "capture-p07c.log");
writeFileSync(logFile, "");
const log = (...args) => {
	const line = args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ");
	appendFileSync(logFile, line + "\n");
	console.log(line);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha256Text = (t) => createHash("sha256").update(t).digest("hex");
const sha256File = (p) => createHash("sha256").update(readFileSync(p)).digest("hex");
const round = (n, d = 3) => Math.round(Number(n) * 10 ** d) / 10 ** d;

const DAY = "t=12:30&date=2026-12-12";
const NIGHT = "t=21:00&date=2026-12-12";
const DATE = "2026-12-12";
const TIMEZONE = "America/Cancun";
const HOME_ROUTE = "/explore?focus=unfolded&city=tulum&hood=aldea%20zama&dev=muwan";
const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
// Fitted seam-block poses (all three real P06a seam features #349, #350, #356 inside the map box).
const SEAM_POSE_DESKTOP = { center: [-87.46198545728575, 20.193742903561542], zoom: 19.077241923515945, pitch: 42, bearing: 200 };
const SEAM_POSE_PHONE = { center: [-87.46199606037074, 20.193716479586683], zoom: 18.379770317734256, pitch: 42, bearing: 200 };
const WIDE_POSE_DESKTOP = { center: [-87.4626, 20.1929], zoom: 17.2, pitch: 35, bearing: 0 };
// Fixture projection constants used only to place labelled diagnostic poses on frozen P06 fixture points.
const ORIGIN = [-87.4632, 20.1925];
const MPD_LON = 104473.04329359377;
const MPD_LAT = 110574;
const ll = (e, n) => [ORIGIN[0] + e / MPD_LON, ORIGIN[1] + n / MPD_LAT];
const SEAM_BOXES = [
	{ id: "349", minE: 74.93324851321402, minN: 92.3615886653627, maxE: 87.26286455766201, maxN: 113.51613087720872, h: 12.6 },
	{ id: "350", minE: 85.86176612680828, minN: 95.98012281541918, maxE: 97.91116457547446, maxN: 116.85632815461294, h: 12.6 },
	{ id: "356", minE: 142.46590871663238, minN: 162.50559879771902, maxE: 165.16361762911714, maxN: 176.144713721998, h: 16.8 },
];
const DIAG_POSES = {
	wallGable: { center: ll(240, 120), zoom: 20.3, pitch: 45, bearing: 290 },
	roofTanks: { center: ll(835, 841), zoom: 20.0, pitch: 38, bearing: 200 },
	roofShade: { center: ll(92.74, 102.86), zoom: 20.0, pitch: 40, bearing: 200 },
	lightPair: { center: ll(88, 105), zoom: 19.9, pitch: 42, bearing: 200 },
	crown: { center: ll(194.6, 154.2), zoom: 19.8, pitch: 38, bearing: 200 },
};

function gitInfo() {
	try {
		const head = execSync("git rev-parse HEAD", { cwd: ROOT }).toString().trim();
		const branch = execSync("git rev-parse --abbrev-ref HEAD", { cwd: ROOT }).toString().trim();
		const porcelain = execSync("git status --porcelain", { cwd: ROOT }).toString();
		const dirtyPaths = porcelain.split("\n").filter(Boolean);
		return { branch, head, commit: head, dirty: dirtyPaths.length > 0, dirtyPaths: dirtyPaths.slice(0, 160) };
	} catch (e) { return { error: String(e).slice(0, 200) }; }
}
function mapAssetManifest() {
	const p = path.join(ROOT, "front/src/designs/atlas/map-assets.json");
	const m = JSON.parse(readFileSync(p, "utf8"));
	return { mapAssetSet: m.hash, manifestSha256: sha256File(p) };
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
		const asset = kinds.some((k) => k === "fixture" || k === "kitTexture" || k === "treesArchive");
		if (r.status() >= 400 || asset) responses.push({ status: r.status(), url: url.replace(base, ""), resourceType: r.request().resourceType(), kinds });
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
	const assetKinds = ["fixture", "kitTexture", "treesArchive"];
	const assetRequests = requests.filter((r) => assetKinds.some((k) => r.kind.includes(k)));
	const assetResponses = responses.filter((r) => (r.kinds ?? []).some((k) => assetKinds.includes(k)));
	const badResponses = responses.filter((r) => r.status >= 400);
	const three = pick("three");
	const adapter = pick("adapterModule");
	const native = pick("nativeModule");
	return {
		totalRequests: requests.length,
		threeRequests: three.length,
		threeUrls: three.map((r) => r.url),
		adapterRequests: adapter.length,
		adapterUrls: adapter.map((r) => r.url),
		nativeModuleRequests: native.length,
		fixtureRequests: pick("fixture").length,
		kitTextureRequests: pick("kitTexture").length,
		treesArchiveRequests: pick("treesArchive").length,
		assetRequests: assetRequests.length,
		assetResponses: assetResponses.map((r) => ({ status: r.status, url: r.url, kinds: r.kinds ?? [] })),
		badResponses,
		allAssetResponsesOk: (() => {
			const preview = assetResponses.filter((r) => (r.kinds ?? []).some((k) => k === "fixture" || k === "kitTexture"));
			const tree = assetResponses.filter((r) => (r.kinds ?? []).includes("treesArchive"));
			return preview.length > 0 && preview.every((r) => r.status === 200) && tree.length > 0 && tree.every((r) => r.status === 200 || r.status === 206) && badResponses.length === 0;
		})(),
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
	// Under reduced motion the ambient driver is paused, so force the settled preview frame.
	const before = await page.evaluate(() => window.__atlasMap?.world?.shared?.stats?.()?.frames ?? 0);
	await page.evaluate(() => { try { window.__atlasMap?.raw?.triggerRepaint?.(); } catch {} });
	await waitFor(page, (b) => (window.__atlasMap?.world?.shared?.stats?.()?.frames ?? 0) > b, before, 15000, 120);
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
async function waitSharedFrame(page) {
	const before = await page.evaluate(() => window.__atlasMap?.world?.shared?.stats?.()?.frames ?? 0);
	await page.evaluate(() => { try { window.__atlasMap?.raw?.triggerRepaint?.(); } catch {} });
	const ok = await waitFor(page, (b) => (window.__atlasMap?.world?.shared?.stats?.()?.frames ?? 0) > b, before, 30000, 120);
	await sleep(160);
	return ok;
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
	await sleep(200);
}
async function shotPage(page, file, quality = 86) {
	await page.screenshot({ path: file, type: "jpeg", quality, timeout: 120000 });
	const st = statSync(file);
	return { file: rel(file), bytes: st.size, sha256: sha256File(file) };
}
async function shotMap(page, file, quality = 88) {
	const box = await page.locator(".ca-map").first().boundingBox();
	if (!box || box.width < 10 || box.height < 10) throw new Error("map bounding box unavailable");
	const clip = { x: Math.max(0, box.x), y: Math.max(0, box.y), width: Math.min(box.width, 5000), height: Math.min(box.height, 5000) };
	await page.screenshot({ path: file, type: "jpeg", quality, clip, timeout: 120000 });
	const st = statSync(file);
	return { file: rel(file), bytes: st.size, sha256: sha256File(file), clip };
}
async function jump(page, pose) {
	await page.evaluate((p) => {
		const m = window.__atlasMap?.raw;
		m?.setMaxZoom?.(22);
		m?.setPadding?.({ top: 0, bottom: 0, left: 0, right: 0 });
		m?.jumpTo?.(p);
		m?.triggerRepaint?.();
	}, pose);
	await sleep(450);
}
async function perfSnapshot(page) {
	return page.evaluate(() => {
		const entries = performance.getEntriesByType("resource").map((e) => ({
			name: e.name.replace(location.origin, ""), initiatorType: e.initiatorType,
			startTime: Math.round(e.startTime * 100) / 100, responseEnd: Math.round(e.responseEnd * 100) / 100,
			duration: Math.round(e.duration * 100) / 100, transferSize: e.transferSize ?? null,
		}));
		const marks = performance.getEntriesByType("mark").map((e) => ({ name: e.name, startTime: Math.round(e.startTime * 100) / 100 }));
		const api = window.__atlasMap;
		return { entries, marks, api: { liveAt: api?.liveAt ?? null, usefulAt: api?.usefulAt ?? null, handoverAt: api?.handoverAt ?? null } };
	});
}
function summarizeShared(stats) {
	if (!stats) return null;
	return {
		ready: stats.ready, failed: stats.failed, error: stats.error, phase: stats.phase, frames: stats.frames,
		draws: stats.draws, triangles: stats.triangles, vertices: stats.vertices, glError: stats.glError,
		dayVisible: stats.dayVisible, opacity: stats.opacity,
		renderTiming: stats.renderTiming, glState: stats.glState, framebuffer: stats.framebuffer,
		projection: stats.projection, camera: stats.camera, renderer: stats.renderer, library: stats.library,
		geometry: stats.geometry, foliage: stats.foliage, textures: stats.textures,
		enhancements: stats.enhancements, enhancementTiming: stats.enhancementTiming,
		ownership: stats.ownership, coarseTreesDisabled: stats.coarseTreesDisabled,
		probesVisible: stats.probesVisible, sentinel: stats.sentinel,
		timeline: stats.timeline, forbiddenCalls: stats.forbiddenCalls, disposed: stats.disposed,
		context: stats.context, kit: stats.kit, probeDefinitions: stats.probeDefinitions,
		debug: stats.debug ? { renderInfo: stats.debug.renderInfo, sceneChildren: stats.debug.sceneChildren, visibleMeshes: stats.debug.visibleMeshes, materialsPresent: stats.debug.materialsPresent, dayVisible: stats.debug.dayVisible, opacity: stats.debug.opacity, camera: stats.debug.camera } : null,
	};
}
function summarizeWorld(stats) {
	if (!stats) return null;
	return {
		mode: stats.mode, tier: stats.tier, ownership: stats.ownership, coarseTreesDisabled: stats.coarseTreesDisabled,
		fallbackEvents: stats.fallbackEvents, context: stats.context, orderRestored: stats.orderRestored,
		layerOrder: stats.layerOrder, originalOrder: stats.originalOrder, selection: stats.selection,
		architecture: stats.architecture ? { ready: stats.architecture.ready, failed: stats.architecture.failed, draws: stats.architecture.draws, tier: stats.architecture.lod?.activeTier, glError: stats.architecture.glError } : null,
		foliage: stats.foliage ? { ready: stats.foliage.ready, failed: stats.foliage.failed, owner: stats.foliage.owner, draws: stats.foliage.draws, glError: stats.foliage.glError } : null,
	};
}
async function measureSeamBBox(page) {
	return page.evaluate((boxes) => {
		const sh = window.__atlasMap?.world?.shared;
		const map = window.__atlasMap?.raw;
		if (!sh?.projectLocal || !map) return null;
		const pts = [];
		for (const f of boxes) for (const e of [f.minE, f.maxE]) for (const n of [f.minN, f.maxN]) for (const z of [0, f.h]) pts.push(sh.projectLocal([e, n, z]));
		const xs = pts.map((q) => q.css[0]), ys = pts.map((q) => q.css[1]);
		const box = map.getContainer().getBoundingClientRect();
		const bbox = { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys), width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) };
		// Per-feature projected boxes ensure each seam feature is framed, not just the union.
		const perFeature = boxes.map((f) => {
			const q = [];
			for (const e of [f.minE, f.maxE]) for (const n of [f.minN, f.maxN]) for (const z of [0, f.h]) q.push(sh.projectLocal([e, n, z]).css);
			const xx = q.map((p) => p[0]), yy = q.map((p) => p[1]);
			return { id: f.id, minX: Math.min(...xx), maxX: Math.max(...xx), minY: Math.min(...yy), maxY: Math.max(...yy), width: Math.max(...xx) - Math.min(...xx), height: Math.max(...yy) - Math.min(...yy) };
		});
		return { mapBox: { width: box.width, height: box.height }, bbox, perFeature };
	}, SEAM_BOXES);
}
function framingOk(framing, phone, night) {
	if (!framing?.bbox || !framing.mapBox) return null;
	const m = framing.bbox, box = framing.mapBox;
	const inside = m.minX >= 8 && m.minY >= 8 && m.maxX <= box.width - 8 && m.maxY <= box.height - 8;
	const coverage = m.width / box.width;
	const perOk = framing.perFeature.every((f) => f.minX >= 0 && f.maxX <= box.width && f.minY >= 0 && f.maxY <= box.height && f.width >= (phone ? 30 : 50));
	return { inside, coverage: round(coverage, 4), heightCoverage: round(m.height / box.height, 4), mapBox: framing.mapBox, perFeature: framing.perFeature, phoneLegibleFraming: phone ? inside && perFeatureOkFloor(framing) : undefined, ok: inside && perOk };
}
function perFeatureOkFloor(framing) {
	return framing.perFeature.every((f) => f.width >= 24 && f.height >= 24);
}

async function captureCell(browser, cap) {
	const ctx = await browser.newContext({
		viewport: cap.viewport, deviceScaleFactor: cap.dpr, isMobile: cap.isPhone, hasTouch: cap.isPhone,
		timezoneId: TIMEZONE, reducedMotion: "reduce",
	});
	const page = await ctx.newPage();
	const obs = attachObservers(page);
	const id = cap.id;
	const clockParam = cap.clockName === "day" ? DAY : NIGHT;
	const clock = { name: cap.clockName, t: cap.clockName === "day" ? "12:30" : "21:00", date: DATE, timezone: TIMEZONE };
	const url = `${base}${HOME_ROUTE}&${clockParam}&world=shared&enhance=none`;
	const rec = {
		id, viewportName: cap.viewportName, viewport: cap.viewport, dpr: cap.dpr, isPhone: cap.isPhone,
		clock, url: url.replace(base, ""), files: {}, framing: null, statsB: null, statsBParity: null,
		sentinel: null, errors: obs.pageErrors, consoleErrors: obs.consoleErrors, responses: obs.responses,
		networkB: null, perfB: null,
	};
	try {
		log("cell B start", id);
		await page.goto(url, { waitUntil: "domcontentloaded", timeout: 180000 });
		await waitSharedReady(page, id);
		await waitFor(page, () => Boolean(window.__atlasMap?.usefulAt), null, 60000, 200);
		await sleep(1000);
		rec.files.dashboard = await shotPage(page, path.join(OUT, "frames/integrated", `${id}-dashboard.jpg`), 86);
		rec.poses = {
			home: await page.evaluate(() => {
				const w = window.__atlasMap; const map = w?.raw;
				return { center: map?.getCenter?.(), zoom: map?.getZoom?.(), pitch: map?.getPitch?.(), bearing: map?.getBearing?.() };
			}),
		};
		rec.perfB = await perfSnapshot(page);
		await hideOverlays(page);
		const seamPose = cap.isPhone ? SEAM_POSE_PHONE : SEAM_POSE_DESKTOP;
		await jump(page, seamPose);
		await waitSharedFrame(page);
		rec.files.bEnhanced = await shotMap(page, path.join(OUT, "frames/seam", `${id}-b-enhanced.jpg`), 88);
		rec.framing = await measureSeamBBox(page);
		rec.poses.seam = seamPose;
		rec.poses.seamActual = await page.evaluate(() => {
			const map = window.__atlasMap?.raw;
			return { center: map?.getCenter?.(), zoom: map?.getZoom?.(), pitch: map?.getPitch?.(), bearing: map?.getBearing?.() };
		});
		// All enhancements off on the same live page == parity state (also verified by ?worldEnh=none in diagnostics).
		const off = await page.evaluate(() => window.__atlasMap.world.shared.setEnhancements({ recesses: false, roofscape: false, foliage: false, materials: false, lighting: false }));
		await waitSharedFrame(page);
		rec.files.bParity = await shotMap(page, path.join(OUT, "frames/seam", `${id}-b-parity.jpg`), 88);
		rec.statsBParity = await page.evaluate(() => {
			const w = window.__atlasMap; const s = w?.world?.shared?.stats?.(); const ws = w?.world?.stats?.();
			return {
				enhancements: s?.enhancements ? { enabled: s.enhancements.enabled, list: s.enhancements.list, built: s.enhancements.built } : null,
				geometry: s?.geometry, foliage: s?.foliage ? { mode: s.foliage.mode, trees: s.foliage.trees, triangles: s.foliage.triangles, bytes: s.foliage.bytes, broadleaf: s.foliage.broadleaf, palm: s.foliage.palm, contactDiscs: s.foliage.contactDiscs } : null,
				draws: s?.draws, triangles: s?.triangles, dayVisible: s?.dayVisible, opacity: s?.opacity,
				ownership: ws?.ownership, coarseTreesDisabled: ws?.coarseTreesDisabled, debug: s?.debug ? { visibleMeshes: s.debug.visibleMeshes } : null,
			};
		});
		rec.parityToggle = { ok: off?.ok === true, list: off?.list ?? null };
		if (cap.classify) {
			// Cause split on the same parity frame: foliage-only and architecture-only.
			await page.evaluate(() => { window.__atlasMap.world.shared.setPartVisible("architecture", false); window.__atlasMap.raw.triggerRepaint(); });
			await waitSharedFrame(page);
			rec.files.bParityFoliage = await shotMap(page, path.join(OUT, "frames/seam", `${id}-b-parity-foliage.jpg`), 88);
			await page.evaluate(() => { window.__atlasMap.world.shared.setPartVisible("architecture", true); window.__atlasMap.world.shared.setPartVisible("foliage", false); window.__atlasMap.raw.triggerRepaint(); });
			await waitSharedFrame(page);
			rec.files.bParityArchitecture = await shotMap(page, path.join(OUT, "frames/seam", `${id}-b-parity-architecture.jpg`), 88);
			await page.evaluate(() => { window.__atlasMap.world.shared.setPartVisible("foliage", true); window.__atlasMap.raw.triggerRepaint(); });
			await waitSharedFrame(page);
		}
		// Restore full B enhancements for final stats/sentinel.
		await page.evaluate(() => window.__atlasMap.world.shared.setEnhancements({ recesses: true, roofscape: true, foliage: true, materials: true, lighting: true }));
		await waitSharedFrame(page);
		rec.sentinel = await page.evaluate(async () => {
			try { return await window.__atlasMap.world.shared.sentinelCheck(15000); } catch (e) { return { ok: false, error: String(e?.message ?? e) }; }
		});
		await waitSharedFrame(page);
		rec.statsB = await page.evaluate(() => {
			const w = window.__atlasMap; const s = w?.world?.shared?.stats?.(); const ws = w?.world?.stats?.();
			const maskedLayers = ws?.ownership?.layers ?? [];
			const m = w?.raw;
			let renderedMaskedMatches = 0;
			let maskedLayerFeatureCount = 0;
			try {
				const keys = ws?.ownership?.keys?.keys ?? [];
				const feats = m?.queryRenderedFeatures?.(undefined, { layers: maskedLayers }) ?? [];
				maskedLayerFeatureCount = feats.length;
				for (const f of feats) {
					const p = f.properties ?? {};
					if (keys.some((k) => p.height === k.height && p.source === k.source && p.tone === k.tone && p.roof === k.roof && p.wall === k.wall)) renderedMaskedMatches += 1;
				}
			} catch { renderedMaskedMatches = -1; }
			const environments = ws?.ownership?.layers ?? [];
			return {
				shared: s ? {
					ready: s.ready, failed: s.failed, error: s.error, phase: s.phase, frames: s.frames, draws: s.draws, triangles: s.triangles, vertices: s.vertices,
					glError: s.glError, dayVisible: s.dayVisible, opacity: s.opacity, renderTiming: s.renderTiming,
					glState: s.glState, framebuffer: s.framebuffer, projection: s.projection, camera: s.camera, renderer: s.renderer, library: s.library,
					geometry: s.geometry, foliage: s.foliage, textures: s.textures, enhancements: s.enhancements, enhancementTiming: s.enhancementTiming,
					ownership: s.ownership, coarseTreesDisabled: s.coarseTreesDisabled, forbiddenCalls: s.forbiddenCalls,
					timeline: s.timeline, disposed: s.disposed, context: s.context, kit: s.kit, probeDefinitions: s.probeDefinitions,
					debug: s.debug ? { renderInfo: s.debug.renderInfo, sceneChildren: s.debug.sceneChildren, visibleMeshes: s.debug.visibleMeshes, materialsPresent: s.debug.materialsPresent, dayVisible: s.debug.dayVisible, opacity: s.debug.opacity } : null,
				} : null,
				world: ws ? {
					mode: ws.mode, tier: ws.tier, ownership: ws.ownership, coarseTreesDisabled: ws.coarseTreesDisabled,
					fallbackEvents: ws.fallbackEvents, context: ws.context, orderRestored: ws.orderRestored,
					layerOrder: ws.layerOrder, originalOrder: ws.originalOrder,
				} : null,
				maskedNativeQuery: { layers: maskedLayers, matchingMaskedFeatures: renderedMaskedMatches, maskedLayerFeatureCount },
				treesStats: w?.trees?.stats?.() ?? null,
				ambient: w?.miniature?.stats?.()?.driver ?? null,
			};
		});
		rec.networkB = summarizeNetwork(obs.requests, obs.responses);
		rec.perfB = await perfSnapshot(page);
		rec.errors = obs.pageErrors;
		rec.consoleErrors = obs.consoleErrors;
		rec.responses = obs.responses;
		log("cell B done", id, JSON.stringify({
			three: rec.networkB.threeRequests, adapter: rec.networkB.adapterRequests,
			frames: rec.statsB?.shared?.frames, draws: rec.statsB?.shared?.draws, triangles: rec.statsB?.shared?.triangles,
			dayVisible: rec.statsB?.shared?.dayVisible, sentinel: rec.sentinel?.ok,
			enh: rec.statsB?.shared?.enhancements?.list, framing: rec.framing?.bbox,
		}));
	} catch (e) {
		rec.error = String(e?.stack ?? e).slice(0, 1800);
		log("CELL_B_ERROR", id, rec.error.slice(0, 1000));
	} finally {
		await ctx.close().catch(() => {});
	}
	return rec;
}

async function captureNativeACell(browser, cap, mode = "both", suffix = "a-native") {
	const ctx = await browser.newContext({
		viewport: cap.viewport, deviceScaleFactor: cap.dpr, isMobile: cap.isPhone, hasTouch: cap.isPhone,
		timezoneId: TIMEZONE, reducedMotion: "reduce",
	});
	const page = await ctx.newPage();
	const obs = attachObservers(page);
	const id = cap.id;
	const clockParam = cap.clockName === "day" ? DAY : NIGHT;
	const url = `${base}${HOME_ROUTE}&${clockParam}&world=${mode}&enhance=none`;
	const rec = { id, mode, url: url.replace(base, ""), file: null, state: null, network: null, errors: obs.pageErrors, consoleErrors: obs.consoleErrors, responses: obs.responses };
	try {
		log("cell A start", id, mode);
		await page.goto(url, { waitUntil: "domcontentloaded", timeout: 180000 });
		if (mode === "both") await waitNativeAReady(page, `${id}-A`);
		else await waitFor(page, (m) => {
			const st = window.__atlasMap?.world?.stats?.();
			return Boolean(st && st.mode === m && ((m === "architecture" && st.architecture?.ready === true) || (m === "foliage" && st.foliage?.ready === true)));
		}, mode, 240000, 400);
		await waitFor(page, () => Boolean(window.__atlasMap?.usefulAt), null, 60000, 200);
		await sleep(900);
		await hideOverlays(page);
		const seamPose = cap.isPhone ? SEAM_POSE_PHONE : SEAM_POSE_DESKTOP;
		await jump(page, seamPose);
		await page.evaluate(() => { try { window.__atlasMap.raw.triggerRepaint(); } catch {} });
		await sleep(1400);
		await page.evaluate(() => { try { window.__atlasMap.raw.triggerRepaint(); } catch {} });
		await sleep(700);
		rec.file = await shotMap(page, path.join(OUT, "frames/seam", `${id}-${suffix}.jpg`), 88);
		rec.state = await page.evaluate(() => {
			const w = window.__atlasMap; const s = w?.world?.stats?.(); const map = w?.raw;
			return {
				world: s ? {
					mode: s.mode, tier: s.tier, ownership: s.ownership, coarseTreesDisabled: s.coarseTreesDisabled,
					fallbackEvents: s.fallbackEvents, context: s.context, orderRestored: s.orderRestored,
					layerOrder: s.layerOrder, originalOrder: s.originalOrder,
					architecture: s.architecture ? { ready: s.architecture.ready, failed: s.architecture.failed, draws: s.architecture.draws, tier: s.architecture.lod?.activeTier, glError: s.architecture.glError } : null,
					foliage: s.foliage ? { ready: s.foliage.ready, failed: s.foliage.failed, owner: s.foliage.owner, draws: s.foliage.draws, glError: s.foliage.glError } : null,
				} : null,
				sharedAvailable: Boolean(w?.world?.shared),
				camera: w?.camera?.() ?? null,
				pose: { center: map?.getCenter?.(), zoom: map?.getZoom?.(), pitch: map?.getPitch?.(), bearing: map?.getBearing?.() },
			};
		});
		rec.network = summarizeNetwork(obs.requests, obs.responses);
		rec.errors = obs.pageErrors;
		rec.consoleErrors = obs.consoleErrors;
		rec.responses = obs.responses;
		log("cell A done", id, mode, JSON.stringify({ arch: rec.state?.world?.architecture?.ready, fol: rec.state?.world?.foliage?.ready, three: rec.network?.threeRequests, adapter: rec.network?.adapterRequests, native: rec.network?.nativeModuleRequests }));
	} catch (e) {
		rec.error = String(e?.stack ?? e).slice(0, 1800);
		log("CELL_A_ERROR", id, mode, rec.error.slice(0, 1000));
	} finally {
		await ctx.close().catch(() => {});
	}
	return rec;
}

async function captureAuxClass(browser, cap) {
	// Same page can produce both A architecture-only and A foliage-only frames (labelled cause split).
	const ctx = await browser.newContext({ viewport: cap.viewport, deviceScaleFactor: cap.dpr, timezoneId: TIMEZONE, reducedMotion: "reduce" });
	const results = [];
	for (const mode of ["architecture", "foliage"]) {
		const page = await ctx.newPage();
		const obs = attachObservers(page);
		const clockParam = DAY;
		const url = `${base}${HOME_ROUTE}&${clockParam}&world=${mode}&enhance=none`;
		const rec = { id: `${cap.id}-${mode}`, mode, url: url.replace(base, ""), file: null, state: null, network: null, errors: obs.pageErrors, consoleErrors: obs.consoleErrors };
		try {
			await page.goto(url, { waitUntil: "domcontentloaded", timeout: 180000 });
			await waitFor(page, (m) => {
				const st = window.__atlasMap?.world?.stats?.();
				return Boolean(st && st.mode === m && ((m === "architecture" && st.architecture?.ready === true) || (m === "foliage" && st.foliage?.ready === true)));
			}, mode, 240000, 400);
			await waitFor(page, () => Boolean(window.__atlasMap?.usefulAt), null, 60000, 200);
			await sleep(800);
			await hideOverlays(page);
			await jump(page, SEAM_POSE_DESKTOP);
			await page.evaluate(() => { try { window.__atlasMap.raw.triggerRepaint(); } catch {} });
			await sleep(1200);
			await page.evaluate(() => { try { window.__atlasMap.raw.triggerRepaint(); } catch {} });
			await sleep(500);
			rec.file = await shotMap(page, path.join(OUT, "frames/seam", `${cap.id}-a-${mode}.jpg`), 88);
			rec.state = await page.evaluate(() => {
				const w = window.__atlasMap; const s = w?.world?.stats?.();
				return {
					mode: s?.mode,
					architecture: s?.architecture ? { ready: s.architecture.ready, failed: s.architecture.failed, draws: s.architecture.draws } : null,
					foliage: s?.foliage ? { ready: s.foliage.ready, failed: s.foliage.failed, owner: s.foliage.owner, draws: s.foliage.draws } : null,
					ownership: s?.ownership, coarseTreesDisabled: s?.coarseTreesDisabled,
				};
			});
			rec.network = summarizeNetwork(obs.requests, obs.responses);
		} catch (e) {
			rec.error = String(e?.stack ?? e).slice(0, 1500);
		} finally {
			await page.close().catch(() => {});
		}
		results.push(rec);
	}
	await ctx.close().catch(() => {});
	return results;
}

async function measureRenderPace(page, frames = 3) {
	const start = await page.evaluate(() => {
		const rt = window.__atlasMap.world.shared.stats().renderTiming;
		return { calls: rt.calls, totalMs: rt.totalMs };
	});
	for (let i = 0; i < frames; i += 1) await waitSharedFrame(page);
	const end = await page.evaluate(() => {
		const rt = window.__atlasMap.world.shared.stats().renderTiming;
		return { calls: rt.calls, totalMs: rt.totalMs };
	});
	const calls = Math.max(1, end.calls - start.calls);
	return { frames, calls: end.calls - start.calls, totalMs: round(end.totalMs - start.totalMs, 3), avgMs: round((end.totalMs - start.totalMs) / calls, 3) };
}
async function captureAblations(browser) {
	const ctx = await browser.newContext({ viewport: { width: 1000, height: 700 }, deviceScaleFactor: 2, timezoneId: TIMEZONE, reducedMotion: "reduce" });
	const page = await ctx.newPage();
	const obs = attachObservers(page);
	const url = `${base}${HOME_ROUTE}&${DAY}&world=shared&enhance=none`;
	const rec = {
		id: "ablations-desktop-dpr2", viewport: { width: 1000, height: 700 }, dpr: 2, url: url.replace(base, ""),
		enhancements: null, pairs: [], network: null, errors: obs.pageErrors, consoleErrors: obs.consoleErrors, responses: obs.responses,
	};
	try {
		log("ablations start");
		await page.goto(url, { waitUntil: "domcontentloaded", timeout: 180000 });
		await waitSharedReady(page, "ablations");
		await waitFor(page, () => Boolean(window.__atlasMap?.usefulAt), null, 60000, 200);
		await sleep(900);
		await hideOverlays(page);
		rec.enhancements = await page.evaluate(() => window.__atlasMap.world.shared.getEnhancements());
		const pairs = [
			{ name: "recesses-wall", id: "recesses", pose: DIAG_POSES.wallGable },
			{ name: "roofscape-tanks", id: "roofscape", pose: DIAG_POSES.roofTanks },
			{ name: "roofscape-shade", id: "roofscape", pose: DIAG_POSES.roofShade },
			{ name: "foliage-crown", id: "foliage", pose: DIAG_POSES.crown },
			{ name: "materials-wall", id: "materials", pose: DIAG_POSES.wallGable },
			{ name: "lighting-pair", id: "lighting", pose: DIAG_POSES.lightPair },
		];
		for (const pair of pairs) {
			await page.evaluate(() => window.__atlasMap.world.shared.setEnhancements({ recesses: true, roofscape: true, foliage: true, materials: true, lighting: true }));
			await jump(page, pair.pose);
			await waitSharedFrame(page);
			const onPace = await measureRenderPace(page, 3);
			const onFile = await shotMap(page, path.join(OUT, "frames/ablations", `${pair.name}-on.jpg`), 92);
			const onStats = await page.evaluate(() => {
				const s = window.__atlasMap.world.shared.stats();
				return { enabled: s.enhancements.enabled, list: s.enhancements.list, draws: s.draws, triangles: s.triangles, renderTiming: s.renderTiming };
			});
			const offReturn = await page.evaluate((id) => window.__atlasMap.world.shared.setEnhancement(id, false), pair.id);
			await waitSharedFrame(page);
			const offPace = await measureRenderPace(page, 3);
			const offFile = await shotMap(page, path.join(OUT, "frames/ablations", `${pair.name}-off.jpg`), 92);
			const offStats = await page.evaluate(() => {
				const s = window.__atlasMap.world.shared.stats();
				return { enabled: s.enhancements.enabled, list: s.enhancements.list, draws: s.draws, triangles: s.triangles, renderTiming: s.renderTiming };
			});
			await page.evaluate(() => window.__atlasMap.world.shared.setEnhancements({ recesses: true, roofscape: true, foliage: true, materials: true, lighting: true }));
			await waitSharedFrame(page);
			const item = {
				name: pair.name, id: pair.id, pose: pair.pose,
				on: { ...onFile, pace: onPace, stats: onStats },
				off: { ...offFile, pace: offPace, stats: offStats },
				toggle: { ok: offReturn?.ok === true, list: offReturn?.list ?? null },
			};
			rec.pairs.push(item);
			log("ablation pair", pair.name, JSON.stringify({ toggle: item.toggle, onPace: onPace.avgMs, offPace: offPace.avgMs, drawsOn: onStats.draws, drawsOff: offStats.draws }));
		}
		rec.network = summarizeNetwork(obs.requests, obs.responses);
		rec.enhancementsFinal = await page.evaluate(() => window.__atlasMap.world.shared.getEnhancements());
		log("ablations done", JSON.stringify({ pairs: rec.pairs.length, errors: rec.errors.length, console: rec.consoleErrors.length }));
	} catch (e) {
		rec.error = String(e?.stack ?? e).slice(0, 1800);
		log("ABLATIONS_ERROR", rec.error.slice(0, 1000));
	} finally {
		await ctx.close().catch(() => {});
	}
	return rec;
}

async function captureDiagnostics(browser) {
	const ctx = await browser.newContext({ viewport: { width: 800, height: 520 }, deviceScaleFactor: 2, timezoneId: TIMEZONE, reducedMotion: "reduce" });
	const page = await ctx.newPage();
	const obs = attachObservers(page);
	const url = `${base}${HOME_ROUTE}&${DAY}&world=shared&enhance=none&worldEnh=none`;
	const rec = {
		id: "desktop-dpr2-diagnostics", viewport: { width: 800, height: 520 }, dpr: 2, url: url.replace(base, ""),
		parityQuery: null, probes: [], files: {}, before: null, lost: null, restored: null, afterRestore: null, teardown: null,
		reducedFreeze: null, ambient: null,
		errors: obs.pageErrors, consoleErrors: obs.consoleErrors, responses: obs.responses,
	};
	try {
		log("diagnostics start");
		await page.goto(url, { waitUntil: "domcontentloaded", timeout: 180000 });
		await waitSharedReady(page, "desktop-dpr2");
		await waitFor(page, () => Boolean(window.__atlasMap?.usefulAt), null, 60000, 200);
		await sleep(900);
		await hideOverlays(page);
		rec.parityQuery = await page.evaluate(() => {
			const s = window.__atlasMap.world.shared.stats();
			return { enabled: s.enhancements.enabled, list: s.enhancements.list, geometry: s.geometry ? { triangles: s.geometry.triangles, trimTriangles: s.geometry.trimTriangles } : null, foliage: s.foliage ? { mode: s.foliage.mode, trees: s.foliage.trees } : null };
		});
		// Turn all enhancements on for the rest of diagnostics.
		await page.evaluate(() => window.__atlasMap.world.shared.setEnhancements({ recesses: true, roofscape: true, foliage: true, materials: true, lighting: true }));
		await waitSharedFrame(page);
		// Reduced-motion freeze proof at a fixed pose (ambient driver paused, two frames identical).
		await jump(page, DIAG_POSES.crown);
		await waitSharedFrame(page);
		const f1 = await page.screenshot({ type: "png", clip: await page.locator(".ca-map").first().boundingBox(), timeout: 120000 });
		await page.evaluate(() => window.__atlasMap.raw.triggerRepaint());
		await sleep(550);
		const f2 = await page.screenshot({ type: "png", clip: await page.locator(".ca-map").first().boundingBox(), timeout: 120000 });
		rec.reducedFreeze = {
			frameHashes: [sha256Text(f1), sha256Text(f2)],
			identical: sha256Text(f1) === sha256Text(f2),
			ambient: await page.evaluate(() => window.__atlasMap.miniature?.stats?.()?.driver ?? null),
		};
		writeFileSync(path.join(OUT, "frames/diagnostics/reduced-freeze.jpg"), await sharp(f1).jpeg({ quality: 88 }).toBuffer());
		// Probes across poses / bearings / pitch / resize.
		for (const ex of [
			{ id: "desktop-dpr2-wide", pose: { center: WIDE_POSE_DESKTOP.center, zoom: 16.8, pitch: 35, bearing: 0 } },
			{ id: "desktop-dpr2-b75", pose: { center: WIDE_POSE_DESKTOP.center, zoom: 16.6, pitch: 45, bearing: 75 } },
			{ id: "desktop-dpr2-b300", pose: { center: WIDE_POSE_DESKTOP.center, zoom: 16.4, pitch: 20, bearing: 300 } },
		]) {
			await jump(page, ex.pose);
			await waitSharedFrame(page);
			rec.probes.push({ id: ex.id, ...(await page.evaluate(() => window.__atlasMap?.world?.shared?.measureProbes?.())) });
		}
		await jump(page, { center: WIDE_POSE_DESKTOP.center, zoom: 16.8, pitch: 35, bearing: 0 });
		await page.evaluate(() => window.__atlasMap?.world?.shared?.setProbes?.(true));
		await waitSharedFrame(page);
		rec.files.probes = await shotMap(page, path.join(OUT, "frames/diagnostics", "desktop-dpr2-probes.jpg"), 86);
		await page.evaluate(() => window.__atlasMap?.world?.shared?.setProbes?.(false));
		await waitSharedFrame(page);
		await page.setViewportSize({ width: 700, height: 460 });
		await sleep(800);
		await jump(page, { center: WIDE_POSE_DESKTOP.center, zoom: 16.5, pitch: 40, bearing: 30 });
		await waitSharedFrame(page);
		rec.probes.push({ id: "desktop-dpr2-resize", ...(await page.evaluate(() => window.__atlasMap?.world?.shared?.measureProbes?.())) });
		rec.before = await page.evaluate(() => {
			const w = window.__atlasMap; const s = w?.world?.shared?.stats?.();
			return {
				shared: { ready: s?.ready, frames: s?.frames, draws: s?.draws, triangles: s?.triangles, glError: s?.glError, glState: s?.glState, framebuffer: s?.framebuffer, renderer: s?.renderer, timeline: s?.timeline },
				world: { ownership: w?.world?.stats?.().ownership, coarseTreesDisabled: w?.world?.stats?.().coarseTreesDisabled, context: w?.world?.stats?.().context, fallbackEvents: w?.world?.stats?.().fallbackEvents },
				filterWallMasked: (() => { try { return JSON.stringify(w?.raw?.getFilter?.("buildings-wall") ?? null); } catch { return null; } })(),
			};
		});
		// Context loss / restore proof.
		await page.evaluate(() => {
			const c = window.__atlasMap.raw.getCanvas();
			const gl = c.getContext("webgl2");
			window.__p07cgl = gl;
			window.__p07cext = gl.getExtension("WEBGL_lose_context");
			try { window.__p07cext.loseContext(); } catch (e) { window.__p07closeErr = String(e); }
		});
		await sleep(1400);
		rec.lost = await page.evaluate(() => {
			const w = window.__atlasMap; const s = w?.world?.shared?.stats?.();
			return {
				shared: { ready: s?.ready, contextLost: s?.contextLost, context: s?.context },
				world: { ownership: w?.world?.stats?.().ownership, coarseTreesDisabled: w?.world?.stats?.().coarseTreesDisabled, context: w?.world?.stats?.().context, fallbackEvents: w?.world?.stats?.().fallbackEvents },
			};
		});
		await page.evaluate(() => { try { window.__p07cext.restoreContext(); } catch (e) { window.__p07crestoreErr = String(e); } });
		const restoredOk = await waitFor(page, () => {
			const w = window.__atlasMap; const s = w?.world?.shared?.stats?.();
			return Boolean(s && s.ready === true && s.failed === false && s.context?.restoreCount >= 1 && s.frames > 0 && w?.world?.stats?.().ownership?.masked === true);
		}, null, 60000, 400);
		await sleep(700);
		rec.restored = { ok: restoredOk };
		rec.files.restored = await shotMap(page, path.join(OUT, "frames/diagnostics", "desktop-dpr2-after-restore.jpg"), 86);
		await jump(page, { center: WIDE_POSE_DESKTOP.center, zoom: 16.8, pitch: 35, bearing: 0 });
		await waitSharedFrame(page);
		rec.afterRestore = await page.evaluate(() => {
			const w = window.__atlasMap; const s = w?.world?.shared?.stats?.(); const p = w?.world?.shared?.measureProbes?.();
			return {
				shared: { ready: s?.ready, failed: s?.failed, error: s?.error, frames: s?.frames, draws: s?.draws, triangles: s?.triangles, glError: s?.glError, glState: s?.glState, framebuffer: s?.framebuffer, context: s?.context, disposed: s?.disposed, enhancements: s?.enhancements?.enabled },
				probes: p ? { pass: p.pass, maxVisibleErrorPx: p.maxVisibleErrorPx, maxErrorPx: p.maxErrorPx, visibleCount: p.visibleCount, dpr: p.dpr, canvas: p.canvas } : null,
				world: { ownership: w?.world?.stats?.().ownership, coarseTreesDisabled: w?.world?.stats?.().coarseTreesDisabled, fallbackEvents: w?.world?.stats?.().fallbackEvents },
			};
		});
		// Teardown / disposal proof.
		rec.teardown = await page.evaluate(async () => {
			const m = window.__atlasMap.raw; const w = window.__atlasMap;
			const before = { hasLayer: Boolean(m.getLayer("atlas-world-shared")) };
			m.removeLayer("atlas-world-shared");
			m.triggerRepaint();
			await new Promise((r) => setTimeout(r, 900));
			const s = w?.world?.shared?.stats?.(); const ws = w?.world?.stats?.();
			const filterAfter = (() => { try { return JSON.stringify(m.getFilter("buildings-wall") ?? null); } catch { return null; } })();
			return {
				before,
				hasLayerAfter: Boolean(m.getLayer("atlas-world-shared")),
				filterAfter,
				filterHasOwnershipKeys: typeof filterAfter === "string" && /"get","height"|"get","roof"|"get","wall"/.test(filterAfter),
				stats: { phase: s?.phase, ready: s?.ready, onRemoveCount: s?.onRemoveCount, disposed: s?.disposed, context: s?.context },
				world: { ownership: ws?.ownership, coarseTreesDisabled: ws?.coarseTreesDisabled, fallbackEvents: ws?.fallbackEvents },
			};
		});
		rec.network = summarizeNetwork(obs.requests, obs.responses);
		rec.errors = obs.pageErrors; rec.consoleErrors = obs.consoleErrors; rec.responses = obs.responses;
		const knownContextRace = (m) => /Cannot read properties of null \(reading 'projection'\)/.test(m);
		rec.knownMapLibreContextRaceErrors = rec.errors.filter((e) => knownContextRace(e.message));
		rec.unexpectedPageErrors = rec.errors.filter((e) => !knownContextRace(e.message));
		log("diagnostics done", JSON.stringify({
			parity: rec.parityQuery, freeze: rec.reducedFreeze?.identical,
			probes: rec.probes.map((p) => ({ id: p.id, pass: p.pass, maxVisible: p.maxVisibleErrorPx, visible: p.visibleCount, dpr: p.dpr })),
			restoredOk, afterRestore: rec.afterRestore?.shared, teardown: rec.teardown,
			errors: rec.errors.length, known: rec.knownMapLibreContextRaceErrors.length, unexpected: rec.unexpectedPageErrors.length,
		}));
	} catch (e) {
		rec.error = String(e?.stack ?? e).slice(0, 1800);
		log("DIAG_ERROR", rec.error.slice(0, 1000));
	} finally {
		await ctx.close().catch(() => {});
	}
	return rec;
}

async function captureMotionCheck(browser) {
	const ctx = await browser.newContext({ viewport: { width: 800, height: 520 }, deviceScaleFactor: 1, timezoneId: TIMEZONE });
	const page = await ctx.newPage();
	const obs = attachObservers(page);
	const url = `${base}${HOME_ROUTE}&${DAY}&world=shared&enhance=none`;
	const rec = { id: "motion-normal", url: url.replace(base, ""), file: null, along: null, hashes: [], errors: obs.pageErrors, consoleErrors: obs.consoleErrors };
	try {
		log("motion check start");
		await page.goto(url, { waitUntil: "domcontentloaded", timeout: 180000 });
		await waitSharedReady(page, "motion-normal");
		await waitFor(page, () => Boolean(window.__atlasMap?.usefulAt), null, 60000, 200);
		await sleep(700);
		await hideOverlays(page);
		await jump(page, DIAG_POSES.crown);
		await waitSharedFrame(page);
		const a0 = await page.evaluate(() => window.__atlasMap.miniature?.stats?.()?.driver ?? null);
		const box = await page.locator(".ca-map").first().boundingBox();
		const f1 = await page.screenshot({ type: "png", clip: box, timeout: 120000 });
		await sleep(950);
		const a1 = await page.evaluate(() => window.__atlasMap.miniature?.stats?.()?.driver ?? null);
		const f2 = await page.screenshot({ type: "png", clip: box, timeout: 120000 });
		rec.ambient0 = a0; rec.ambient1 = a1;
		rec.hashes = [sha256Text(f1), sha256Text(f2)];
		rec.framesDiffer = rec.hashes[0] !== rec.hashes[1];
		rec.timeAdvanced = a0 && a1 ? a1.time > a0.time : null;
		rec.paused = a1?.paused ?? null;
		await sharp(f2).jpeg({ quality: 88 }).toFile(path.join(OUT, "frames/diagnostics", "motion-normal.jpg"));
		rec.file = "frames/diagnostics/motion-normal.jpg";
		rec.network = summarizeNetwork(obs.requests, obs.responses);
		log("motion check done", JSON.stringify({ paused: rec.paused, time0: a0?.time, time1: a1?.time, framesDiffer: rec.framesDiffer }));
	} catch (e) {
		rec.error = String(e?.stack ?? e).slice(0, 1500);
		log("MOTION_ERROR", rec.error.slice(0, 900));
	} finally {
		await ctx.close().catch(() => {});
	}
	return rec;
}

async function captureFailureFallback(browser) {
	const ctx = await browser.newContext({ viewport: DESKTOP, deviceScaleFactor: 1, timezoneId: TIMEZONE, reducedMotion: "reduce" });
	const page = await ctx.newPage();
	const obs = attachObservers(page);
	const url = `${base}${HOME_ROUTE}&${DAY}&world=shared&enhance=none`;
	const rec = { id: "failure-fallback", url: url.replace(base, ""), file: null, state: null, network: null, errors: obs.pageErrors, consoleErrors: obs.consoleErrors, expected: null };
	try {
		log("failure fallback start");
		await page.route("**/atlas-world-preview/block.json", (route) => route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "injected failure" }) }));
		await page.goto(url, { waitUntil: "domcontentloaded", timeout: 180000 });
		await waitFor(page, () => {
			const w = window.__atlasMap; const st = w?.world?.stats?.();
			return Boolean(st && (st.fallbackEvents?.length ?? 0) > 0 && !w?.raw?.getLayer?.("atlas-world-shared"));
		}, null, 240000, 400);
		await sleep(1200);
		rec.state = await page.evaluate(() => {
			const w = window.__atlasMap; const ws = w?.world?.stats?.(); const s = w?.world?.shared?.stats?.();
			return {
				hasLayer: Boolean(w?.raw?.getLayer?.("atlas-world-shared")),
				world: ws ? { ownership: ws.ownership, coarseTreesDisabled: ws.coarseTreesDisabled, fallbackEvents: ws.fallbackEvents, context: ws.context, layerOrder: ws.layerOrder, orderRestored: ws.orderRestored } : null,
				shared: s ? { ready: s.ready, failed: s.failed, error: s.error, fallback: s.fallback } : null,
			};
		});
		rec.file = await shotPage(page, path.join(OUT, "frames/diagnostics", "failure-fallback.jpg"), 86);
		rec.network = summarizeNetwork(obs.requests, obs.responses);
		rec.errors = obs.pageErrors; rec.consoleErrors = obs.consoleErrors;
		rec.expected = { failedFixtureResponse: obs.responses.filter((r) => /block\.json/.test(r.url) && r.status === 500).length };
		log("failure fallback done", JSON.stringify({ hasLayer: rec.state?.hasLayer, fallbackEvents: rec.state?.world?.fallbackEvents?.length, ownershipMasked: rec.state?.world?.ownership?.masked, errors: rec.errors.length, console: rec.consoleErrors.length }));
	} catch (e) {
		rec.error = String(e?.stack ?? e).slice(0, 1500);
		log("FAILURE_ERROR", rec.error.slice(0, 900));
	} finally {
		await ctx.close().catch(() => {});
	}
	return rec;
}

async function captureDefaultControl(browser) {
	const ctx = await browser.newContext({ viewport: DESKTOP, deviceScaleFactor: 1, timezoneId: TIMEZONE, reducedMotion: "reduce" });
	const page = await ctx.newPage();
	const obs = attachObservers(page);
	const url = `${base}${HOME_ROUTE}&${DAY}`;
	const rec = { id: "default-desktop-day", url: url.replace(base, ""), network: null, errors: obs.pageErrors, consoleErrors: obs.consoleErrors, responses: obs.responses };
	try {
		log("default control start");
		await page.goto(url, { waitUntil: "domcontentloaded", timeout: 180000 });
		const live = await waitFor(page, () => document.querySelector("[data-map]")?.dataset.atlasLive === "1", null, 240000, 400);
		const useful = await waitFor(page, () => Boolean(window.__atlasMap?.usefulAt), null, 120000, 300);
		await waitFor(page, () => !window.__atlasMap?.raw?.isMoving?.(), null, 60000, 250);
		await sleep(1000);
		rec.live = live; rec.useful = useful;
		rec.state = await page.evaluate(() => {
			const w = window.__atlasMap;
			return {
				world: w?.world?.stats?.() ?? null, worldOn: w?.world?.stats?.().mode !== undefined,
				atmosphere: w?.atmosphere ? { on: w.atmosphere.on, mode: w.atmosphere.mode } : null,
				camera: w?.camera?.(), layers: w?.layers ?? null,
			};
		});
		rec.network = summarizeNetwork(obs.requests, obs.responses);
		rec.errors = obs.pageErrors; rec.consoleErrors = obs.consoleErrors; rec.responses = obs.responses;
		log("default control done", JSON.stringify({ live, useful, worldOn: rec.state.worldOn, three: rec.network.threeRequests, adapter: rec.network.adapterRequests, native: rec.network.nativeModuleRequests, errors: rec.errors.length }));
	} catch (e) {
		rec.error = String(e?.stack ?? e).slice(0, 1500);
		log("DEFAULT_ERROR", rec.error.slice(0, 900));
	} finally {
		await ctx.close().catch(() => {});
	}
	return rec;
}

async function captureNativeAControl(browser) {
	const ctx = await browser.newContext({ viewport: DESKTOP, deviceScaleFactor: 1, timezoneId: TIMEZONE, reducedMotion: "reduce" });
	const page = await ctx.newPage();
	const obs = attachObservers(page);
	const url = `${base}${HOME_ROUTE}&${DAY}&world=both&enhance=none`;
	const rec = { id: "native-a-desktop-day", url: url.replace(base, ""), network: null, errors: obs.pageErrors, consoleErrors: obs.consoleErrors, responses: obs.responses };
	try {
		log("native A control start");
		await page.goto(url, { waitUntil: "domcontentloaded", timeout: 180000 });
		await waitNativeAReady(page, "native-a-control");
		await sleep(1000);
		rec.state = await page.evaluate(() => {
			const w = window.__atlasMap; const s = w?.world?.stats?.();
			return {
				world: s ? {
					mode: s.mode, tier: s.tier, ownership: s.ownership, coarseTreesDisabled: s.coarseTreesDisabled,
					fallbackEvents: s.fallbackEvents, context: s.context, layerOrder: s.layerOrder, orderRestored: s.orderRestored,
					architecture: s.architecture ? { ready: s.architecture.ready, failed: s.architecture.failed, draws: s.architecture.draws, tier: s.architecture.lod?.activeTier, glError: s.architecture.glError } : null,
					foliage: s.foliage ? { ready: s.foliage.ready, failed: s.foliage.failed, owner: s.foliage.owner, draws: s.foliage.draws, glError: s.foliage.glError } : null,
				} : null,
				sharedAvailable: Boolean(w?.world?.shared), layers: w?.layers ?? null,
			};
		});
		rec.network = summarizeNetwork(obs.requests, obs.responses);
		rec.errors = obs.pageErrors; rec.consoleErrors = obs.consoleErrors; rec.responses = obs.responses;
		log("native A control done", JSON.stringify({ mode: rec.state?.world?.mode, arch: rec.state?.world?.architecture?.ready, fol: rec.state?.world?.foliage?.ready, three: rec.network.threeRequests, adapter: rec.network.adapterRequests, native: rec.network.nativeModuleRequests }));
	} catch (e) {
		rec.error = String(e?.stack ?? e).slice(0, 1500);
		log("NATIVE_A_ERROR", rec.error.slice(0, 900));
	} finally {
		await ctx.close().catch(() => {});
	}
	return rec;
}

function normalizeControlHtml(html, controlBase) {
	if (!ssrControlPrefix) return html;
	const cb = new URL(controlBase);
	const bb = new URL(base);
	let outHtml = html;
	const pairs = [
		[`http://${cb.host}`, `http://${bb.host}`],
		[cb.host, bb.host],
		[`${cb.hostname}%3A${cb.port}`, `${bb.hostname}%3A${bb.port}`],
		[`${cb.hostname}:${cb.port}`, `${bb.hostname}:${bb.port}`],
		[encodeURIComponent(`http://${cb.host}`), encodeURIComponent(`http://${bb.host}`)],
		[ssrControlPrefix, `${ROOT}/`],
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
	const refPath = path.join(P05, "controls", "default-ssr-check.json");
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
		normalizationNote: "Working-tree dev SSR compared byte-for-byte against committed-HEAD (676068a) control dev server on the same live content after replacing only dev-injected origin/port and worktree path strings.",
		rows, allIdentical: rows.length === 4 && rows.every((r) => r.identical),
	};
}

async function main() {
	const build = { ...gitInfo(), browser: null };
	const cellsDef = [
		{ id: "desktop-day", viewportName: "desktop-1440x900-dpr1", viewport: DESKTOP, dpr: 1, isPhone: false, clockName: "day", classify: true },
		{ id: "phone-day", viewportName: "phone-390x844-dpr2", viewport: PHONE, dpr: 2, isPhone: true, clockName: "day", classify: false },
		{ id: "desktop-night", viewportName: "desktop-1440x900-dpr1", viewport: DESKTOP, dpr: 1, isPhone: false, clockName: "night", classify: false },
		{ id: "phone-night", viewportName: "phone-390x844-dpr2", viewport: PHONE, dpr: 2, isPhone: true, clockName: "night", classify: false },
	];
	const manifest = {
		schema: "atlas-world-focus/P07c/capture/1",
		generatedUtc: new Date().toISOString(), base, build, mapAssetManifest: mapAssetManifest(),
		order: ["ssr", "b-cells", "a-cells", "a-cause-split", "ablations", "diagnostics", "motion", "failure", "controls"],
		poses: {
			homeRoute: HOME_ROUTE, seamDesktop: SEAM_POSE_DESKTOP, seamPhone: SEAM_POSE_PHONE, wideDesktop: WIDE_POSE_DESKTOP,
			diagnosticPoses: DIAG_POSES,
			note: "Seam poses call map.setMaxZoom(22) beyond the committed style maxZoom 17; they are labelled harness diagnostics fitted so all three P06a seam features (#349, #350, #356) lie inside the map frame on desktop and phone.",
		},
		cells: [], nativeACells: [], aCauseSplit: [], ablations: null, diagnostics: null, motion: null, failure: null,
		defaultControl: null, nativeAControl: null, ssr: null, failures: [],
		unverified: [
			"GPU/hardware, physical phone FPS and driver VRAM budgets are UNVERIFIED: all browser measurements are headed Chromium + SwiftShader software WebGL2 on a shared Linux box; no hardware GPU or phone budget is claimed.",
			"Phone viewport 390x844 DPR2 is Chromium device emulation (MapLibre phone tier/canvas ratio); physical phone hardware remains UNVERIFIED.",
			"Seam/close diagnostic poses call map.setMaxZoom(22) beyond committed style maxZoom 17; they are labelled harness diagnostics only and do not change the default door/camera style.",
			"Frozen P06 fixtures emit roof prop kinds shade and tank only; the roofscape vent template is implemented/tested on CPU but no frozen fixture emits a vent.",
			"Only the default-off ?world=shared|three preview B lane is evidenced here; default route and native A remain unchanged. No P07d lifecycle/Stop D claim, deploy, upload, R2 spend, map-set rebuild or commit is made.",
		],
	};
	const browser = await chromium.launch({ headless: false, args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--disable-gpu-watchdog"] });
	try {
		manifest.build.browser = browser.version();
		log("start", JSON.stringify({ base, browser: browser.version(), out: rel(OUT), head: build.head }));
		if (!flags["skip-ssr"]) {
			manifest.ssr = await checkDefaultSsr();
			log("ssr", JSON.stringify({ allIdentical: manifest.ssr.allIdentical, rows: manifest.ssr.rows.map((r) => ({ route: r.route, identical: r.identical, status: r.status, controlStatus: r.controlStatus })) }));
			if (!manifest.ssr.allIdentical) manifest.failures.push({ ssr: true, error: "default SSR documents not identical to committed-HEAD control" });
		} else manifest.ssr = { skipped: true };
		if (!flags["skip-cells"]) {
			for (const cap of cellsDef) {
				const cell = await captureCell(browser, cap);
				manifest.cells.push(cell);
				if (cell.error) manifest.failures.push({ cell: cell.id, error: cell.error });
				if (cell.errors?.length) manifest.failures.push({ cell: cell.id, error: `page errors: ${cell.errors.slice(0, 2).map((e) => e.message).join(" | ")}` });
				if (cell.consoleErrors?.length) manifest.failures.push({ cell: cell.id, error: `console errors: ${cell.consoleErrors.slice(0, 2).map((e) => e.text).join(" | ")}` });
				if (cell.networkB?.badResponses?.length) manifest.failures.push({ cell: cell.id, error: `HTTP errors: ${cell.networkB.badResponses.length}` });
			}
			for (const cap of cellsDef) {
				const a = await captureNativeACell(browser, cap);
				manifest.nativeACells.push(a);
				if (a.error) manifest.failures.push({ nativeA: cap.id, error: a.error });
				if (a.errors?.length) manifest.failures.push({ nativeA: cap.id, error: `page errors: ${a.errors.length}` });
				if (a.consoleErrors?.length) manifest.failures.push({ nativeA: cap.id, error: `console errors: ${a.consoleErrors.length}` });
			}
			const capDesk = cellsDef.find((c) => c.id === "desktop-day");
			manifest.aCauseSplit = await captureAuxClass(browser, capDesk);
			for (const a of manifest.aCauseSplit) {
				if (a.error) manifest.failures.push({ aCauseSplit: a.id, error: a.error });
				if (a.errors?.length) manifest.failures.push({ aCauseSplit: a.id, error: `page errors: ${a.errors.length}` });
			}
		}
		if (!flags["skip-ablations"]) {
			manifest.ablations = await captureAblations(browser);
			if (manifest.ablations.error) manifest.failures.push({ ablations: true, error: manifest.ablations.error });
			if (manifest.ablations.errors?.length) manifest.failures.push({ ablations: true, error: `page errors: ${manifest.ablations.errors.length}` });
			if (manifest.ablations.consoleErrors?.length) manifest.failures.push({ ablations: true, error: `console errors: ${manifest.ablations.consoleErrors.length}` });
		}
		if (!flags["skip-diagnostics"]) {
			manifest.diagnostics = await captureDiagnostics(browser);
			if (manifest.diagnostics.error) manifest.failures.push({ diagnostics: true, error: manifest.diagnostics.error });
			if (manifest.diagnostics.unexpectedPageErrors?.length) manifest.failures.push({ diagnostics: true, error: `unexpected page errors: ${manifest.diagnostics.unexpectedPageErrors.length}` });
			manifest.motion = await captureMotionCheck(browser);
			if (manifest.motion.error) manifest.failures.push({ motion: true, error: manifest.motion.error });
			manifest.failure = await captureFailureFallback(browser);
			if (manifest.failure.error) manifest.failures.push({ failure: true, error: manifest.failure.error });
			if (manifest.failure.errors?.length) manifest.failures.push({ failure: true, error: `page errors: ${manifest.failure.errors.length}` });
		}
		if (!flags["skip-controls"]) {
			manifest.defaultControl = await captureDefaultControl(browser);
			if (manifest.defaultControl.error) manifest.failures.push({ control: "default", error: manifest.defaultControl.error });
			if (manifest.defaultControl.errors?.length) manifest.failures.push({ control: "default", error: `page errors: ${manifest.defaultControl.errors.length}` });
			if (manifest.defaultControl.consoleErrors?.length) manifest.failures.push({ control: "default", error: `console errors: ${manifest.defaultControl.consoleErrors.length}` });
			if (manifest.defaultControl.state?.worldOn) manifest.failures.push({ control: "default", error: "default route exposed world/three preview" });
			if (manifest.defaultControl.network?.threeRequests || manifest.defaultControl.network?.adapterRequests) manifest.failures.push({ control: "default", error: "default route requested three/adapter" });
			manifest.nativeAControl = await captureNativeAControl(browser);
			if (manifest.nativeAControl.error) manifest.failures.push({ control: "nativeA", error: manifest.nativeAControl.error });
			if (manifest.nativeAControl.errors?.length) manifest.failures.push({ control: "nativeA", error: `page errors: ${manifest.nativeAControl.errors.length}` });
			if (manifest.nativeAControl.consoleErrors?.length) manifest.failures.push({ control: "nativeA", error: `console errors: ${manifest.nativeAControl.consoleErrors.length}` });
			if (manifest.nativeAControl.network?.threeRequests || manifest.nativeAControl.network?.adapterRequests) manifest.failures.push({ control: "nativeA", error: "native A route requested three/adapter" });
		}
	} catch (e) {
		manifest.failures.push({ harness: true, error: String(e?.stack ?? e).slice(0, 1800) });
		log("HARNESS_ERROR", String(e?.stack ?? e).slice(0, 1000));
	} finally {
		await browser.close().catch(() => {});
	}
	manifest.generatedUtc = new Date().toISOString();
	writeFileSync(path.join(OUT, "capture.json"), JSON.stringify(manifest, null, 2) + "\n");
	log("finished", JSON.stringify({ cells: manifest.cells.length, nativeACells: manifest.nativeACells.length, abPairs: manifest.ablations?.pairs?.length ?? 0, failures: manifest.failures.length, failuresDetail: manifest.failures.slice(0, 8) }));
	return manifest.failures.length ? 1 : 0;
}

const code = await main().catch((e) => { console.error(String(e?.stack ?? e)); return 1; });
process.exit(code);
