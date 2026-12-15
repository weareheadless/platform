#!/usr/bin/env node
/**
 * P06d native world preview capture harness (real headed Chromium under Xvfb, one browser at a
 * time; never headless for the phone/full-viewport WebGL frames).
 *
 *   xvfb-run -a node scripts/capture-atlas-world-native.mjs \
 *     --base http://127.0.0.1:4348 \
 *     --ssr-control http://127.0.0.1:4349 \
 *     --ssr-control-prefix /home/admin/.cache/opencode-tmp/opencode/p06d-head/
 *
 * Captures:
 *  - the full ablation matrix (`off`, `architecture`, `foliage`, `both`) x desktop/phone x
 *    day/night on the live Muwan home route: a dashboard frame, a stationary CDP screencast clip
 *    with the dashboard visible (moving sea/sky and canopy wind), a clean map frame at home, a
 *    seam-block pose at the committed maxZoom 17, a clearly-labelled diagnostic seam close-up
 *    (harness calls setMaxZoom(22); not a shipped camera), and a sea/sky diagnostic pose;
 *  - default-route controls (no `world`, no `atmosphere`) on desktop and phone, day and night,
 *    proving zero preview requests and untouched default behaviour;
 *  - one `prefers-reduced-motion: reduce` freeze cell (`both`, desktop day) taking two clean
 *    frames two seconds apart with the ambient driver paused;
 *  - default SSR byte-identity of the working tree against the committed HEAD control server
 *    running the same live content (with dev-only origin/worktree path normalised), plus the
 *    historical P05 baseline hashes recorded separately;
 *  - real per-frame WebGL draw calls (instrumented before MapLibre boots), per-tier kit byte and
 *    decoded-memory stats, and response-level preview sheet request proof.
 *
 * Output is restricted to docs/evidence/atlas-world-focus/P06d; any required harness failure exits 1.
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
const P06D = path.join(ROOT, "docs", "evidence", "atlas-world-focus", "P06d");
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
const out = path.resolve(ROOT, flags.out ?? path.relative(ROOT, P06D));
if (!(out === P06D || out.startsWith(P06D + path.sep))) {
	console.error(`REFUSED output ${out}: must be inside ${P06D}`);
	process.exit(2);
}
if (out === P06D && flags.out) {
	console.error("REFUSED: explicit --out must be a subdirectory of P06d");
	process.exit(2);
}
for (const sub of ["logs", "frames", "views", "clips", "controls", "checks"]) mkdirSync(path.join(out, sub), { recursive: true });
const relP06d = (p) => path.relative(P06D, p).split(path.sep).join("/");
const logFile = path.join(out, "logs", "capture-native.log");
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
const SEAM_POSE = { center: SEAM_CENTER, zoom: 17, pitch: 42, bearing: 20 };
const SEAM_CLOSE_POSE = { center: [-87.462145, 20.193631], zoom: 19.2, pitch: 48, bearing: 200 };
const SEA_POSE = { center: [-87.405, 20.195], zoom: 16.2, pitch: 82, bearing: 175 };

function gitInfo() {
	try {
		const head = execSync("git rev-parse HEAD", { cwd: ROOT }).toString().trim();
		const branch = execSync("git rev-parse --abbrev-ref HEAD", { cwd: ROOT }).toString().trim();
		const porcelain = execSync("git status --porcelain", { cwd: ROOT }).toString();
		const dirtyPaths = porcelain.split("\n").filter(Boolean);
		return { branch, head, commit: head, dirty: dirtyPaths.length > 0, dirtyPaths: dirtyPaths.slice(0, 120) };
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

async function shotPage(page, file, quality = 86) {
	await page.screenshot({ path: file, type: "jpeg", quality, timeout: 120000 });
	const st = statSync(file);
	return { file: relP06d(file), bytes: st.size, sha256: sha256File(file) };
}

async function shotMap(page, file, quality = 86) {
	const box = await page.locator(".ca-map").first().boundingBox();
	if (!box || box.width < 10 || box.height < 10) throw new Error("map bounding box unavailable");
	const clip = { x: Math.max(0, box.x), y: Math.max(0, box.y), width: Math.min(box.width, 5000), height: Math.min(box.height, 5000) };
	await page.screenshot({ path: file, type: "jpeg", quality, clip, timeout: 120000 });
	const st = statSync(file);
	return { file: relP06d(file), bytes: st.size, sha256: sha256File(file) };
}

async function waitSeaFrame(page, label, required = true) {
	const before = await page.evaluate(() => window.__atlasMap?.sea?.stats?.()?.frames ?? -1);
	await page.evaluate(() => window.__atlasMap?.raw?.triggerRepaint?.());
	const ok = await waitFor(page, (b) => (window.__atlasMap?.sea?.stats?.()?.frames ?? -1) > b, before, 20000, 150);
	if (!ok && required) throw new Error(`sea layer did not draw a new frame at ${label} (before=${before})`);
	await sleep(280);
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
		previewRequests,
		archiveRequests,
		byFamily,
		counts: Object.fromEntries(Object.entries(byFamily).map(([k, v]) => [k, v.length])),
		previewCounts: Object.fromEntries(Object.entries(byFamily).filter(([k]) => k !== "treesArchive").map(([k, v]) => [k, v.length])),
	};
}

async function attachDrawCounter(page) {
	await page.addInitScript(() => {
		window.__p06dDraw = { total: 0 };
		const patch = (proto, names) => {
			if (!proto) return;
			for (const name of names) {
				const orig = proto[name];
				if (typeof orig !== "function") continue;
				proto[name] = function (...args) {
					window.__p06dDraw.total += 1;
					return orig.apply(this, args);
				};
			}
		};
		const names = ["drawArrays", "drawElements", "drawArraysInstanced", "drawElementsInstanced", "drawRangeElements"];
		patch(window.WebGL2RenderingContext && WebGL2RenderingContext.prototype, names);
		patch(window.WebGLRenderingContext && WebGLRenderingContext.prototype, names);
	});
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
			label,
			utc: new Date().toISOString(),
			url: location.pathname + location.search,
			center: c ? [c.lng, c.lat] : null,
			zoom: map?.getZoom?.() ?? null,
			pitch: map?.getPitch?.() ?? null,
			bearing: map?.getBearing?.() ?? null,
			viewport: { width: innerWidth, height: innerHeight, dpr: devicePixelRatio },
			canvas: canvas && rect ? { cssW: canvas.clientWidth, cssH: canvas.clientHeight, bufferW: canvas.width, bufferH: canvas.height } : null,
			world: w ? {
				on: Boolean(w.on), mode: w.mode ?? null, tier: w.tier ?? null,
				stats: w.stats ? w.stats() : null,
				gaps: w.gaps ?? null,
			} : { on: false },
			sea: window.__atlasMap?.sea?.stats?.() ?? null,
			atmosphere: window.__atlasMap?.atmosphere ? { on: Boolean(window.__atlasMap.atmosphere.on), mode: window.__atlasMap.atmosphere.mode ?? null } : { on: false },
			miniature: window.__atlasMap?.miniature?.stats?.() ?? null,
			clip: window.__p06dClip ?? null,
			moving: map?.isMoving?.() ?? null,
			reducedMotion: matchMedia("(prefers-reduced-motion: reduce)").matches,
			glError,
		};
	}, label);
}

async function waitCellReady(page, mode, reduced) {
	const live = await waitFor(page, () => document.querySelector("[data-map]")?.dataset.atlasLive === "1", null, 300000);
	const home = await waitFor(page, () => document.querySelector("[data-focus-panel]")?.dataset.focusDepth === "home", null, 120000);
	const useful = await waitFor(page, () => Boolean(window.__atlasMap?.usefulAt), null, 240000);
	await waitFor(page, () => !window.__atlasMap?.raw?.isMoving?.(), null, 60000);
	if (!live || !home || !useful) throw new Error(`route not ready live=${live} home=${home} useful=${useful}`);
	if (mode !== "off") {
		const wantA = mode === "architecture" || mode === "both";
		const wantF = mode === "foliage" || mode === "both";
		const ready = await waitFor(page, ({ wantA, wantF }) => {
			const w = window.__atlasMap?.world;
			if (!w?.on || typeof w.stats !== "function") return false;
			const s = w.stats();
			const a = s.architecture, f = s.foliage;
			if (wantA && !(a?.ready || a?.failed)) return false;
			if (wantF && !(f?.ready || f?.failed)) return false;
			if (wantA && a?.failed) return true;
			if (wantF && f?.failed) return true;
			if (wantF && (f?.pending ?? 1) > 0) return false;
			return true;
		}, { wantA, wantF }, 180000, 500);
		if (!ready) throw new Error(`world layers not ready for mode=${mode}`);
		await sleep(1000);
		if (wantA) {
			const a = await page.evaluate(() => window.__atlasMap?.world?.stats?.()?.architecture);
			if (!a?.ready || a?.failed) throw new Error(`architecture failed: ${a?.error ?? "not ready"}`);
		}
		if (wantF) {
			const f = await page.evaluate(() => window.__atlasMap?.world?.stats?.()?.foliage);
			if (!f?.ready || f?.failed) throw new Error(`foliage failed: ${f?.error ?? "not ready"}`);
		}
	}
	// Sea/sky preview assets are wired for every atmosphere=on cell; wait until both loaded or error.
	const seaReady = await waitFor(page, () => {
		const s = window.__atlasMap?.sea?.stats?.();
		if (!s) return false;
		const a = s.assets;
		if (!a) return false;
		const seaDone = a.sea?.loaded || Boolean(a.sea?.error);
		const skyDone = a.sky?.loaded || Boolean(a.sky?.error);
		return seaDone && skyDone;
	}, null, 90000, 400);
	if (!seaReady) throw new Error("sea/sky preview texture load did not settle");
	if (reduced) {
		const paused = await waitFor(page, () => window.__atlasMap?.miniature?.stats?.()?.driver?.paused === "reduced-motion", null, 15000, 300);
		if (!paused) throw new Error("ambient driver did not pause under reduced motion");
	}
	await sleep(600);
}

async function queryNativeMask(page) {
	return page.evaluate(() => {
		const map = window.__atlasMap?.raw;
		const canvas = map?.getCanvas?.();
		if (!map || !canvas) return null;
		const w = canvas.clientWidth || innerWidth;
		const h = canvas.clientHeight || innerHeight;
		const layers = ["buildings-wall", "buildings-bevel", "buildings", "buildings-flat"].filter((id) => map.getLayer(id));
		let feats = [];
		try { feats = map.queryRenderedFeatures([[0, 0], [w, h]], { layers }) || []; } catch { feats = []; }
		const keyOf = (p) => [p?.height, p?.source, p?.tone, p?.roof, p?.wall].map((v) => Number.isFinite(Number(v)) ? Number(v) : v);
		const seenKeys = window.__atlasMap?.world?.stats?.()?.ownership?.keys?.keys ?? [];
		const matchKeys = seenKeys.map((k) => keyOf(k).slice(0, 5));
		const tuples = new Map();
		let matching = 0;
		for (const f of feats) {
			const key = JSON.stringify(keyOf(f.properties));
			tuples.set(key, (tuples.get(key) ?? 0) + 1);
			const vals = keyOf(f.properties);
			if (matchKeys.some((k) => k.every((v, i) => String(v) === String(vals[i])))) matching += 1;
		}
		return {
			layers,
			features: feats.length,
			distinctTuples: tuples.size,
			matchingOwnershipFeatures: matching,
			nonMatchingFeatures: feats.length - matching,
			masked: Boolean(window.__atlasMap?.world?.stats?.()?.ownership?.masked),
			sample: [...tuples.entries()].slice(0, 8).map(([k, n]) => ({ key: JSON.parse(k), n })),
		};
	});
}

async function measureDrawCalls(page) {
	await page.evaluate(() => {
		const map = window.__atlasMap?.raw;
		window.__p06dFrames = [];
		if (!map || window.__p06dDrawHook) return;
		window.__p06dDrawHook = true;
		let prev = window.__p06dDraw.total;
		map.on("render", () => {
			const now = window.__p06dDraw.total;
			window.__p06dFrames.push(now - prev);
			prev = now;
		});
	});
	const samples = [];
	for (let round = 0; round < 6 && samples.length < 4; round += 1) {
		const before = await page.evaluate(() => window.__p06dFrames?.length ?? 0);
		await page.evaluate(() => window.__atlasMap?.raw?.triggerRepaint?.());
		const ok = await waitFor(page, (b) => (window.__p06dFrames?.length ?? 0) >= b + 1, before, 20000, 100);
		if (ok) samples.push(...(await page.evaluate((b) => (window.__p06dFrames || []).slice(b), before)));
	}
	if (!samples.length) throw new Error("no WebGL render frames measured");
	const sorted = [...samples].sort((a, b) => a - b);
	const median = sorted[Math.floor(sorted.length / 2)];
	const mean = samples.reduce((s, x) => s + x, 0) / samples.length;
	return { frames: samples.length, samples: samples.slice(-36), median, mean: +mean.toFixed(3), min: sorted[0], max: sorted[sorted.length - 1] };
}

async function recordClip(page, clipName, meta) {
	const dir = path.join(out, "clips", clipName);
	mkdirSync(dir, { recursive: true });
	let cdp = null;
	const frames = [];
	let started = false;
	const MAX_FRAMES = 48;
	try {
		cdp = await page.context().newCDPSession(page);
		cdp.on("Page.screencastFrame", (frame) => {
			if (frames.length < MAX_FRAMES) frames.push({ data: frame.data, timestamp: frame.metadata?.timestamp ?? null });
			cdp.send("Page.screencastFrameAck", { sessionId: frame.sessionId }).catch(() => {});
		});
		await cdp.send("Page.startScreencast", { format: "jpeg", quality: 62, everyNthFrame: 1 });
		started = true;
	} catch (e) {
		log("clip screencast unavailable", clipName, String(e).slice(0, 160));
	}
	let startState = null;
	let endState = null;
	try {
		startState = await page.evaluate(() => {
			const map = window.__atlasMap?.raw;
			if (!map) return null;
			const c = map.getCenter();
			const st = {
				center: [c.lng, c.lat], bearing: +map.getBearing().toFixed(4), zoom: +map.getZoom().toFixed(4),
				driver: window.__atlasMap?.miniature?.stats?.()?.driver ?? null,
				seaFrames: window.__atlasMap?.sea?.stats?.()?.frames ?? null,
				foliageTime: window.__atlasMap?.world?.stats?.()?.foliage?.time ?? null,
				moved: 0, renders: 0,
			};
			window.__p06dClip = { start: st, moved: 0, renders: 0 };
			window.__p06dClip.onMove = () => { window.__p06dClip.moved += 1; };
			window.__p06dClip.onRender = () => { window.__p06dClip.renders += 1; };
			map.on("move", window.__p06dClip.onMove);
			map.on("render", window.__p06dClip.onRender);
			return st;
		});
		const clipStart = Date.now();
		while (Date.now() - clipStart < 28000 && (frames.length < 5 || Date.now() - clipStart < 900)) await sleep(120);
		await sleep(350);
		endState = await page.evaluate(() => {
			const map = window.__atlasMap?.raw;
			const c = window.__p06dClip;
			if (!map || !c) return null;
			try { map.off("move", c.onMove); } catch {}
			try { map.off("render", c.onRender); } catch {}
			const cc = map.getCenter();
			return {
				center: [cc.lng, cc.lat], bearing: +map.getBearing().toFixed(4), zoom: +map.getZoom().toFixed(4),
				driver: window.__atlasMap?.miniature?.stats?.()?.driver ?? null,
				seaFrames: window.__atlasMap?.sea?.stats?.()?.frames ?? null,
				foliageTime: window.__atlasMap?.world?.stats?.()?.foliage?.time ?? null,
				moved: c.moved, renders: c.renders,
			};
		});
	} finally {
		if (started && cdp) await cdp.send("Page.stopScreencast").catch(() => {});
		if (cdp) await cdp.detach().catch(() => {});
	}
	const saved = [];
	for (let i = 0; i < frames.length; i += 1) {
		const file = path.join(dir, `frame-${String(i).padStart(3, "0")}.jpg`);
		writeFileSync(file, Buffer.from(frames[i].data, "base64"));
		saved.push({ file: relP06d(file), timestamp: frames[i].timestamp, sha256: sha256File(file), bytes: statSync(file).size });
	}
	const cameraMoved = Boolean(startState && endState && (startState.moved > 0 || Math.abs(startState.bearing - endState.bearing) > 1e-3));
	const driverAdvance = startState && endState && startState.driver && endState.driver ? +(endState.driver.time - startState.driver.time).toFixed(3) : 0;
	const seaFramesAdvance = startState && endState && Number.isFinite(startState.seaFrames) ? endState.seaFrames - startState.seaFrames : 0;
	const foliageTimeAdvance = startState && endState && Number.isFinite(startState.foliageTime) ? +(endState.foliageTime - startState.foliageTime).toFixed(3) : 0;
	const record = {
		schema: "atlas-world-focus/P06d/clip/1",
		name: clipName,
		...meta,
		frameCount: saved.length,
		frames: saved,
		stationaryCamera: !cameraMoved,
		trace: { start: startState, end: endState, cameraMoved, driverAdvance, seaFramesAdvance, foliageTimeAdvance },
		pass: {
			hasFrames: saved.length >= 4,
			stationaryCamera: !cameraMoved,
			motionObserved: driverAdvance > 0.15 && seaFramesAdvance > 0,
			windTimeAdvanced: foliageTimeAdvance > 0.15,
		},
	};
	writeFileSync(path.join(dir, "clip.json"), JSON.stringify(record, null, 2) + "\n");
	return { name: clipName, file: relP06d(path.join(dir, "clip.json")), frames: saved.length, trace: record.trace, pass: record.pass };
}

async function captureCell(browser, cap, mode) {
	const context = await browser.newContext({
		viewport: cap.viewport, deviceScaleFactor: cap.dpr, isMobile: cap.isMobile, hasTouch: cap.hasTouch,
		reducedMotion: cap.reduced ? "reduce" : "no-preference",
		locale: "en-US", timezoneId: TIMEZONE,
	});
	const page = await context.newPage();
	page.setDefaultTimeout(400000);
	await attachDrawCounter(page);
	const errors = [];
	const responses = [];
	const requests = [];
	const assetRequests = [];
	const assetResponses = [];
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
			assetResponses.push({
				family, url, status: r.status(),
				contentType: h["content-type"] ?? null,
				bytes: Number(h["content-length"]) || null,
			});
		}
	});
	const cellDir = cap.reduced ? `frames/${cap.id}/reduced-${mode}` : `frames/${cap.id}/${mode}`;
	mkdirSync(path.join(out, cellDir), { recursive: true });
	const cell = {
		id: cap.id, viewportName: cap.viewportName, viewport: cap.viewport, dpr: cap.dpr,
		isMobile: cap.isMobile, reducedMotion: Boolean(cap.reduced),
		clock: { name: cap.clockName, t: cap.t, date: DATE, timezone: TIMEZONE },
		mode, url: null, files: {}, poses: {}, requests: null, assetRequests, assetResponses, responses, errors,
		drawCalls: null, clip: null, freeze: null,
	};
	// Existing enhance=none harness door keeps SwiftShader software WebGL2 capture tractable;
	// default-route controls below use the shipped default route with no enhance parameter.
	const url = `${base}${HOME_ROUTE}&${cap.clockParam}&atmosphere=on${mode === "off" ? "" : `&world=${mode}`}&enhance=none`;
	cell.url = url;
	try {
		log("cell start", cap.id, mode, cap.reduced ? "reduced" : "", url);
		await page.goto(url, { waitUntil: "domcontentloaded", timeout: 400000 });
		await waitCellReady(page, mode, Boolean(cap.reduced));
		await sleep(700);
		cell.files.dashboard = await shotPage(page, path.join(out, cellDir, `${mode}-dashboard.jpg`), cap.dpr > 1 ? 82 : 86);
		if (cap.reduced) {
			// Freeze proof: two clean frames two seconds apart, same camera, paused ambient driver.
			await hideOverlays(page);
			await waitSeaFrame(page, `${cap.id}-freeze-t0`, true);
			const t0 = await poseState(page, `${cap.id}-${mode}-freeze-t0`);
			cell.poses.freezeT0 = t0;
			cell.files.freezeT0 = await shotMap(page, path.join(out, cellDir, `${mode}-freeze-t0.jpg`), 86);
			await sleep(2000);
			await waitSeaFrame(page, `${cap.id}-freeze-t1`, true);
			const t1 = await poseState(page, `${cap.id}-${mode}-freeze-t1`);
			cell.poses.freezeT1 = t1;
			cell.files.freezeT1 = await shotMap(page, path.join(out, cellDir, `${mode}-freeze-t1.jpg`), 86);
			cell.freeze = {
				framesEqual: cell.files.freezeT0.sha256 === cell.files.freezeT1.sha256,
				driverPaused: t0.miniature?.driver?.paused ?? null,
				driverTimeT0: t0.miniature?.driver?.time ?? null,
				driverTimeT1: t1.miniature?.driver?.time ?? null,
				foliageTimeT0: t0.world?.stats?.foliage?.time ?? null,
				foliageTimeT1: t1.world?.stats?.foliage?.time ?? null,
				reducedMotion: t0.reducedMotion === true && t1.reducedMotion === true,
				seaFramesT0: t0.sea?.frames ?? null,
				seaFramesT1: t1.sea?.frames ?? null,
			};
			cell.poses.home = t1;
			cell.drawCalls = await measureDrawCalls(page);
		} else {
			const clipName = `${cap.id}-${mode}`;
			cell.clip = await recordClip(page, clipName, {
				cell: cap.id, mode, clock: cap.clockName, viewport: cap.viewport, dpr: cap.dpr,
				note: "Headed Chromium CDP screencast of the live dashboard route with the camera stationary; moving sea/sky preview sheets and canopy wind draw behind the dashboard.",
			});
			await sleep(300);
			cell.drawCalls = await measureDrawCalls(page);
			cell.poses.home = await poseState(page, `${cap.id}-${mode}-home`);
			await hideOverlays(page);
			await waitSeaFrame(page, `${cap.id}-${mode}-home`);
			cell.files.home = await shotMap(page, path.join(out, cellDir, `${mode}-home.jpg`), cap.dpr > 1 ? 82 : 86);
			// Seam-block pose at the committed maxZoom 17.
			await page.evaluate((p) => window.__atlasMap?.raw?.jumpTo?.(p), SEAM_POSE);
			await sleep(1500);
			await page.evaluate(() => window.__atlasMap?.raw?.triggerRepaint?.());
			await waitSeaFrame(page, `${cap.id}-${mode}-seam`, false);
			cell.poses.seam = await poseState(page, `${cap.id}-${mode}-seam`);
			cell.files.seam = await shotMap(page, path.join(out, "views", `seam-${cap.id}-${mode}.jpg`), cap.dpr > 1 ? 82 : 86);
			// Diagnostic close-up beyond the committed style maxZoom (harness-only; clearly labelled).
			await page.evaluate((p) => { const m = window.__atlasMap?.raw; if (m?.setMaxZoom) m.setMaxZoom(22); m?.jumpTo?.(p); }, SEAM_CLOSE_POSE);
			await sleep(1500);
			await page.evaluate(() => window.__atlasMap?.raw?.triggerRepaint?.());
			await waitSeaFrame(page, `${cap.id}-${mode}-seam-close`, false);
			cell.poses.seamClose = { ...(await poseState(page, `${cap.id}-${mode}-seam-close`)), diagnosticBeyondCommittedMaxZoom: true };
			cell.files.seamClose = await shotMap(page, path.join(out, "views", `seam-close-${cap.id}-${mode}.jpg`), cap.dpr > 1 ? 82 : 86);
			cell.nativeMaskQuery = await queryNativeMask(page);
			// Diagnostic sea/sky pose: water foreground + horizon/sky with real P06b sheets sampled.
			await page.evaluate((p) => window.__atlasMap?.raw?.jumpTo?.(p), SEA_POSE);
			await sleep(1500);
			await waitSeaFrame(page, `${cap.id}-${mode}-sea`);
			cell.poses.sea = await poseState(page, `${cap.id}-${mode}-sea`);
			cell.files.sea = await shotMap(page, path.join(out, "views", `sea-${cap.id}-${mode}.jpg`), cap.dpr > 1 ? 82 : 86);
		}
		const summary = summarizeRequests(assetRequests);
		cell.requests = {
			total: requests.length,
			previewRequests: summary.previewRequests,
			archiveRequests: summary.archiveRequests,
			byFamily: summary.byFamily,
			counts: summary.counts,
			previewCounts: summary.previewCounts,
		};
		log("cell done", cap.id, mode, JSON.stringify({ files: Object.keys(cell.files).length, previewRequests: summary.previewRequests.length, drawMedian: cell.drawCalls?.median, errors: errors.length }));
	} catch (e) {
		const msg = String(e?.stack ?? e).slice(0, 1600);
		cell.error = msg;
		errors.push(msg.slice(0, 300));
		log("CELL_ERROR", cap.id, mode, msg.slice(0, 700));
	} finally {
		await context.close().catch(() => {});
	}
	return cell;
}

async function captureDefaultControl(browser, cap, clockName, clockParam) {
	const context = await browser.newContext({ viewport: cap.viewport, deviceScaleFactor: cap.dpr, isMobile: cap.isMobile, hasTouch: cap.hasTouch, locale: "en-US", timezoneId: TIMEZONE });
	const page = await context.newPage();
	page.setDefaultTimeout(400000);
	const errors = [];
	const responses = [];
	const requests = [];
	const assetRequests = [];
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
		defaultUrl: null, assetRequests, responses, errors, files, poses: {},
		existingArchiveRequests: [],
	};
	const defaultUrl = `${base}${HOME_ROUTE}&${clockParam}`;
	result.defaultUrl = defaultUrl;
	try {
		log("control start", id, defaultUrl);
		await page.goto(defaultUrl, { waitUntil: "domcontentloaded", timeout: 400000 });
		const live = await waitFor(page, () => document.querySelector("[data-map]")?.dataset.atlasLive === "1", null, 300000);
		const home = await waitFor(page, () => document.querySelector("[data-focus-panel]")?.dataset.focusDepth === "home", null, 120000);
		const useful = await waitFor(page, () => Boolean(window.__atlasMap?.usefulAt), null, 240000);
		await waitFor(page, () => !window.__atlasMap?.raw?.isMoving?.(), null, 60000);
		if (!live || !home || !useful) throw new Error(`control route not ready live=${live} home=${home} useful=${useful}`);
		await sleep(1400);
		const st = await poseState(page, `${id}-home`);
		const att = await page.evaluate(() => window.__atlasMap?.atmosphere ?? null);
		result.poses.defaultHome = { ...st, atmosphere: att };
		if (st.world?.on !== false) throw new Error(`default route exposed world preview: ${JSON.stringify(st.world)}`);
		if (!att || att.on !== false) throw new Error(`default route exposed atmosphere preview: ${JSON.stringify(att)}`);
		if (st.sea?.preview !== false || st.sea?.previewMode !== null) throw new Error(`default sea not preview:false: ${JSON.stringify(st.sea)}`);
		const previewOnly = assetRequests.filter((r) => r.family !== "treesArchive");
		if (previewOnly.length) throw new Error(`default route requested preview assets: ${JSON.stringify(previewOnly.slice(0, 3))}`);
		result.existingArchiveRequests = assetRequests.filter((r) => r.family === "treesArchive").map((r) => r.url);
		files.dashboard = await shotPage(page, path.join(out, "controls", `default-${id}-dashboard.jpg`), 86);
		await hideOverlays(page);
		files.home = await shotMap(page, path.join(out, "controls", `default-${id}-clean.jpg`), 86);
		result.requests = { total: requests.length, previewRequests: [], existingArchiveRequests: result.existingArchiveRequests };
		log("control done", id, JSON.stringify({ files: Object.keys(files).length, previewRequests: previewOnly.length, archiveRequests: result.existingArchiveRequests.length, errors: errors.length }));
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
			p05BaselineSha256: r.p03BaselineSha256,
			p05BaselineBytes: r.bytes,
			p05BaselineIdentical: cur.status === 200 && cur.sha256 === r.p03BaselineSha256 && cur.bytes === r.bytes,
			controlStatus: null, controlSha256: null, controlBytes: null, controlNormalizedSha256: null,
			identical: cur.status === 200 && cur.sha256 === r.p03BaselineSha256 && cur.bytes === r.bytes,
		};
		if (ssrControl) {
			const ctl = await fetchRoute(ssrControl, r.route);
			row.controlStatus = ctl.status;
			row.controlSha256 = ctl.sha256;
			row.controlBytes = ctl.bytes;
			if (ctl.status === 200 && cur.status === 200) {
				const norm = normalizeControlHtml(ctl.text, ssrControl);
				row.controlNormalizedSha256 = sha256Text(norm);
				row.controlNormalizedBytes = Buffer.byteLength(norm);
				row.identical = norm === cur.text;
			}
		}
		rows.push(row);
	}
	const allControlIdentical = rows.length === ref.routes.length && rows.every((r) => r.identical);
	const allP05Identical = rows.length === ref.routes.length && rows.every((r) => r.p05BaselineIdentical);
	return {
		source: path.relative(ROOT, refPath).split(path.sep).join("/"),
		controlBase: ssrControl,
		controlPrefixNormalized: ssrControlPrefix,
		normalizationNote: ssrControl
			? "Working-tree dev SSR compared byte-for-byte against committed-HEAD control dev server on the same live content after replacing only dev-injected origin/port and worktree path strings; historical P05 baseline hashes are recorded separately because the live dev fixture content changed since P05/P06c."
			: "Working-tree dev SSR compared to historical P05 baseline hashes.",
		rows,
		allIdentical: ssrControl ? allControlIdentical : allP05Identical,
		p05BaselineAllIdentical: allP05Identical,
	};
}

async function main() {
	const build = { ...gitInfo(), browser: null };
	const cellFilter = flags.cells ? String(flags.cells).split(",") : null;
	const modeFilter = flags.modes ? String(flags.modes).split(",") : null;
	const skipControls = Boolean(flags["skip-controls"]);
	const skipReduced = Boolean(flags["skip-reduced"]);
	const manifest = {
		schema: "atlas-world-focus/P06d/capture/1",
		generatedUtc: new Date().toISOString(),
		base,
		build,
		mapAssetManifest: mapAssetManifest(),
		modes: ["off", "architecture", "foliage", "both"],
		poses: { homeLiveRoute: HOME_ROUTE, seamPose: SEAM_POSE, seamClosePose: SEAM_CLOSE_POSE, seamCloseNote: "Harness-only diagnostic close-up calling map.setMaxZoom(22); the committed style caps zoom at 17.", seaPose: SEA_POSE },
		cells: [],
		controls: [],
		ssr: null,
		failures: [],
		captureFlags: {
			ablationCells: "atmosphere=on + world=<mode> + enhance=none (existing enhance harness door to keep SwiftShader software capture tractable; pixel-ratio independent draw-call and request metrics)",
			controls: "shipped default route (no world/atmosphere/enhance parameters)",
		},
		unverified: [
			"Visual review is on headed Chromium + SwiftShader software WebGL2 stills/clips, not hardware GPU/mobile-device FPS; not art sign-off for P07.",
			"Ablation preview cells use the existing &enhance=none URL door (no supersampling/grain) so SwiftShader software capture completes; the default route controls run without it and default SSR is untouched. Draw-call, request, ownership and night/restore checks are pixel-ratio independent.",
			"The map style caps committed-route zoom at 17, so the seam-block pose shows the 16.8 m seam block at that committed camera limit; the extra seam-close view is a harness-only diagnostic calling map.setMaxZoom(22) and is labelled diagnosticBeyondCommittedMaxZoom.",
			"Roof-detail layers (roof-rim/roof-step/roof-ridge/roof-gear/roof-openings) stay native at the seam features because the archive has no per-feature id and property tuples match unrelated buildings (recorded ownership gap).",
		],
	};
	const browser = await chromium.launch({ headless: false, args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--disable-gpu-watchdog"] });
	try {
		manifest.build.browser = browser.version();
		log("start", JSON.stringify({ base, out: relP06d(out), browser: browser.version() }));
		manifest.ssr = await checkDefaultSsr();
		log("ssr", JSON.stringify({ identical: manifest.ssr.allIdentical, p05BaselineAllIdentical: manifest.ssr.p05BaselineAllIdentical, rows: manifest.ssr.rows.map((r) => ({ route: r.route, identical: r.identical, p05: r.p05BaselineIdentical, sha256: r.sha256 })) }));
		if (!manifest.ssr.allIdentical) manifest.failures.push({ ssr: true, error: "default SSR documents not identical to committed-HEAD control" });
		const caps = [
			{ id: "desktop-day", viewportName: "desktop-1440x900-dpr1", viewport: desktop, dpr: 1, isMobile: false, hasTouch: false, clockName: "day", clockParam: DAY, t: "12:30" },
			{ id: "phone-day", viewportName: "phone-390x844-dpr2", viewport: phone, dpr: 2, isMobile: true, hasTouch: true, clockName: "day", clockParam: DAY, t: "12:30" },
			{ id: "desktop-night", viewportName: "desktop-1440x900-dpr1", viewport: desktop, dpr: 1, isMobile: false, hasTouch: false, clockName: "night", clockParam: NIGHT, t: "21:00" },
			{ id: "phone-night", viewportName: "phone-390x844-dpr2", viewport: phone, dpr: 2, isMobile: true, hasTouch: true, clockName: "night", clockParam: NIGHT, t: "21:00" },
		].filter((c) => !cellFilter || cellFilter.includes(c.id));
		const modes = ["off", "architecture", "foliage", "both"].filter((m) => !modeFilter || modeFilter.includes(m));
		for (const cap of caps) {
			for (const mode of modes) {
				const cell = await captureCell(browser, cap, mode);
				manifest.cells.push(cell);
				if (cell.error || cell.errors.length) manifest.failures.push({ cell: cap.id, mode, error: cell.error ?? cell.errors.slice(0, 2).join(" | ") });
				if (cell.poses?.home?.glError && cell.poses.home.glError !== 0) manifest.failures.push({ cell: cap.id, mode, error: `GL error ${cell.poses.home.glError}` });
				if (cell.poses?.home?.sea && (!cell.poses.home.sea.hasWaterTex || !cell.poses.home.sea.hasSkyTex)) manifest.failures.push({ cell: cap.id, mode, error: "sea/sky P06b texture not loaded" });
				const previewOnly = cell.assetRequests.filter((r) => r.family !== "treesArchive");
				if (mode === "off") {
					const worldFamilies = previewOnly.filter((r) => ["facade", "roof", "canopy", "fixture"].includes(r.family));
					if (worldFamilies.length) manifest.failures.push({ cell: cap.id, mode, error: `world-off cell requested world assets: ${worldFamilies.length}` });
				}
				if (!cell.assetRequests.some((r) => r.family === "sea") || !cell.assetRequests.some((r) => r.family === "sky")) {
					manifest.failures.push({ cell: cap.id, mode, error: "sea/sky sheet not requested" });
				}
				if (cell.assetResponses.some((r) => r.family !== "treesArchive" && r.status !== 200)) manifest.failures.push({ cell: cap.id, mode, error: "preview asset response not 200" });
				const needsWind = mode === "foliage" || mode === "both";
				const clipOK = cell.clip && cell.clip.pass?.hasFrames && cell.clip.pass?.stationaryCamera && cell.clip.pass?.motionObserved && (!needsWind || cell.clip.pass?.windTimeAdvanced);
				if (!clipOK) manifest.failures.push({ cell: cap.id, mode, error: `clip checks failed: ${JSON.stringify(cell.clip?.pass)}` });
			}
		}
		if (!skipReduced && (!cellFilter || cellFilter.includes("desktop-day"))) {
			const rcap = { id: "desktop-day", viewportName: "desktop-1440x900-dpr1", viewport: desktop, dpr: 1, isMobile: false, hasTouch: false, clockName: "day", clockParam: DAY, t: "12:30", reduced: true };
			const rcell = await captureCell(browser, rcap, "both");
			manifest.cells.push(rcell);
			if (rcell.error || rcell.errors.length) manifest.failures.push({ cell: "desktop-day-reduced", mode: "both", error: rcell.error ?? rcell.errors.slice(0, 2).join(" | ") });
			if (!rcell.freeze?.framesEqual || !rcell.freeze?.reducedMotion || rcell.freeze?.driverPaused !== "reduced-motion") {
				manifest.failures.push({ cell: "desktop-day-reduced", mode: "both", error: `freeze proof failed: ${JSON.stringify(rcell.freeze)}` });
			}
		}
		if (!skipControls) {
			for (const vcap of [
				{ id: "desktop", viewportName: "desktop-1440x900-dpr1", viewport: desktop, dpr: 1, isMobile: false, hasTouch: false },
				{ id: "phone", viewportName: "phone-390x844-dpr2", viewport: phone, dpr: 2, isMobile: true, hasTouch: true },
			]) {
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
	log("finished", JSON.stringify({ cells: manifest.cells.length, controls: manifest.controls.length, failures: manifest.failures.length }));
	return manifest.failures.length ? 1 : 0;
}

const code = await main().catch((e) => { console.error(String(e?.stack ?? e)); return 1; });
process.exit(code);
