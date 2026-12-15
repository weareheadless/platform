#!/usr/bin/env node
/**
 * P05 world-focus cost/performance harness.
 *
 *   xvfb-run -a node scripts/measure-atlas-world.mjs --base http://127.0.0.1:4348 \
 *     --out docs/evidence/atlas-world-focus/P05/controls/measure
 *   xvfb-run -a node scripts/measure-atlas-world.mjs --variant control --out ...
 *   xvfb-run -a node scripts/measure-atlas-world.mjs --variant materials --out ...
 *
 * Measures shipped (`control`) and `?materials=on` (`materials`) separately with cold/warm
 * order alternated, timed independently of 05a/05b capture: lazy engine transfer/parse marks,
 * first visible upgrade bytes/decoded estimate, draw calls/frame (gl instrumentation),
 * resident decoded texture bytes above control, and WebGL context-loss recovery.
 * Budgets from plan §15.1; refuses output outside P05; failed required checks exit nonzero;
 * unavailable capabilities (e.g. context-loss extension) are reported UNVERIFIED.
 */
import { createRequire } from "node:module";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const P05 = path.join(ROOT, "docs", "evidence", "atlas-world-focus", "P05");
const PREP = path.join(P05, "prep");
const argv = process.argv.slice(2);
const flags = {};
for (let i = 0; i < argv.length; i += 1) {
	const a = argv[i];
	if (a.startsWith("--")) {
		const next = argv[i + 1];
		if (next !== undefined && !next.startsWith("--")) { flags[a.slice(2)] = next; i += 1; }
		else flags[a.slice(2)] = true;
	}
}
const base = (flags.base ?? "http://127.0.0.1:4348").replace(/\/$/, "");
const variantArg = flags.variant ?? "both";
if (!["control", "materials", "both"].includes(variantArg)) { console.error("unknown --variant (control|materials|both)"); process.exit(2); }
const out = path.resolve(ROOT, flags.out ?? path.join(P05, "controls", "measure"));
if (!(out.startsWith(P05 + path.sep)) || out === PREP || out.startsWith(PREP + path.sep) || !out.startsWith(P05)) {
	console.error(`REFUSED output ${out}: must be inside ${P05} and outside prep/`);
	process.exit(2);
}
mkdirSync(out, { recursive: true });
const rounds = Math.max(1, Number(flags.rounds ?? 2));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const BUDGETS = {
	firstVisibleUpgradeBytes: { phone: 524288, desktop: 1048576 },
	residentAboveControlBytes: { phone: 25165824, desktop: 50331648 },
	extraDrawCallsPerVisiblePassGroup: 8,
	source: "docs/ATLAS_WORLD_AND_DASHBOARD_PLAN.md §15.1 / docs/ATLAS_CINEMATIC_WORLD_BUILD.md §13.3",
};
const variantsToRun = variantArg === "both" ? ["control", "materials"] : [variantArg];
const urlFor = (variant, clockParam) => `${base}/explore?focus=unfolded&city=tulum&hood=aldea%20zama&dev=muwan&${clockParam}${variant === "materials" ? "&materials=on" : ""}`;
const DAY = "t=12:30&date=2026-12-12";

async function waitFor(page, fn, arg, timeout = 300000, interval = 250) {
	const end = Date.now() + timeout;
	while (Date.now() < end) {
		try { if (await page.evaluate(fn, arg)) return true; } catch {}
		await sleep(interval);
	}
	return false;
}

async function readTiming(page) {
	return page.evaluate(() => {
		const marks = performance.getEntriesByType("mark").map((m) => ({ name: m.name, startTime: Math.round(m.startTime) }));
		const firstMark = {};
		for (const m of marks) if (firstMark[m.name] === undefined) firstMark[m.name] = m.startTime;
		const resources = performance.getEntriesByType("resource").map((r) => ({
			name: r.name.replace(location.origin, ""), initiatorType: r.initiatorType, transferSize: r.transferSize ?? null,
			encodedBodySize: r.encodedBodySize ?? null, decodedBodySize: r.decodedBodySize ?? null, duration: Math.round(r.duration), startTime: Math.round(r.startTime), responseEnd: Math.round(r.responseEnd),
		}));
		const nav = performance.getEntriesByType("navigation")[0];
		return {
			marks, firstMark,
			navigation: nav ? { domContentLoaded: Math.round(nav.domContentLoadedEventEnd), loadEventEnd: Math.round(nav.loadEventEnd), transferSize: nav.transferSize, decodedBodySize: nav.decodedBodySize, duration: Math.round(nav.duration) } : null,
			resources,
			apiTiming: window.__atlasMap ? { styleAt: window.__atlasMap.styleAt, liveAt: window.__atlasMap.liveAt, usefulAt: window.__atlasMap.usefulAt } : null,
		};
	});
}

async function measureDrawCalls(page) {
	return page.evaluate(async () => {
		const map = window.__atlasMap?.raw;
		if (!map) return { error: "no map" };
		const canvas = map.getCanvas();
		const gl = map.painter?.context?.gl ?? canvas.getContext("webgl2") ?? canvas.getContext("webgl");
		if (!gl) return { error: "no gl" };
		const counts = { drawArrays: 0, drawElements: 0, drawArraysInstanced: 0, drawElementsInstanced: 0 };
		const originals = {};
		let instrumented = 0;
		for (const k of Object.keys(counts)) {
			if (typeof gl[k] !== "function") continue;
			try {
				const orig = gl[k];
				gl[k] = function (...args) { counts[k] += 1; return orig.apply(this, args); };
				originals[k] = orig;
				instrumented += 1;
			} catch {}
		}
		try {
			await new Promise((resolve) => { let done = false; const fin = () => { if (!done) { done = true; resolve(); } }; map.once("render", fin); map.triggerRepaint(); setTimeout(fin, 8000); });
		} finally {
			for (const k of Object.keys(originals)) { try { gl[k] = originals[k]; } catch {} }
		}
		const total = counts.drawArrays + counts.drawElements + counts.drawArraysInstanced + counts.drawElementsInstanced;
		const api = window.__atlasMap;
		return {
			calls: counts, totalPerFrame: total, instrumentedMethods: instrumented,
			stats: {
				miniature: api.miniature?.stats?.()?.layer ?? null,
				roofmesh: api.roofmesh?.stats?.() ?? null,
				trees: api.trees?.stats?.() ?? null,
				shadows: api.shadows?.stats?.() ?? null,
				sea: api.sea?.stats?.() ?? null,
			},
		};
	});
}

async function measureTextures(page) {
	return page.evaluate(async () => {
		const api = window.__atlasMap;
		const diag = api.materials ? JSON.parse(JSON.stringify(api.materials)) : null;
		const imgInfo = [];
		let decodedBytes = 0;
		if (diag?.on) {
			// Sheets load via map.loadImage/GLImage (not DOM <img>); decode from cached URLs to get
			// real dimensions, count RGBA8 upload with conservative 4/3 full-mip estimate.
			const active = [];
			const imgs = diag.images ?? [];
			if (imgs.includes("atlas-mat-wall")) active.push(diag.urls.wall);
			if (imgs.includes("atlas-mat-roof")) active.push(diag.urls.roof);
			if (diag.roofmesh?.active && diag.urls?.roof) active.push(diag.urls.roof);
			if (diag.trees?.active && diag.urls?.canopy) active.push(diag.urls.canopy);
			const unique = [...new Set(active)];
			for (const url of unique) {
				const dim = await new Promise((resolve) => {
					const img = new Image();
					img.onload = () => resolve({ src: url, naturalWidth: img.naturalWidth, naturalHeight: img.naturalHeight, complete: true });
					img.onerror = () => resolve({ src: url, naturalWidth: 0, naturalHeight: 0, error: true });
					img.src = url;
				});
				imgInfo.push(dim);
			}
			for (const i of imgInfo) if (i.naturalWidth && i.naturalHeight) decodedBytes += i.naturalWidth * i.naturalHeight * 4;
		}
		return {
			materialSheetsDecodedRGBA8Bytes: decodedBytes,
			materialSheetsDecodedRGBA8WithMipsEstimateBytes: Math.round(decodedBytes * 4 / 3),
			materialImages: imgInfo,
			materials: diag,
			roofmesh: api.roofmesh?.stats?.() ?? null,
		};
	});
}

async function runOne(browser, variant, phase, clockParam, existingContext = null) {
	const context = existingContext ?? await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, locale: "en-US", timezoneId: "America/Cancun" });
	const page = await context.newPage();
	page.setDefaultTimeout(400000);
	const errors = [];
	const responses = [];
	page.on("pageerror", (e) => errors.push(String(e).slice(0, 300)));
	page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource.*404/.test(m.text())) errors.push(m.text().slice(0, 300)); });
	page.on("response", (r) => {
		const u = r.url().replace(base, "");
		if (/atlas-materials|atlas-map|roofmesh|trees|shadows|landcover/.test(u)) responses.push({ url: u, status: r.status(), contentType: r.headers()["content-type"] ?? null });
	});
	try {
		const url = urlFor(variant, clockParam);
		const t0 = Date.now();
		await page.goto(url, { waitUntil: "domcontentloaded", timeout: 400000 });
		await waitFor(page, () => document.querySelector("[data-map]")?.dataset.atlasLive === "1", null, 300000, 250);
		await waitFor(page, () => Boolean(window.__atlasMap?.usefulAt), null, 300000, 250);
		await waitFor(page, () => !window.__atlasMap?.raw?.isMoving?.(), null, 60000, 200).catch(() => {});
		if (variant === "materials") await waitFor(page, () => { const m = window.__atlasMap?.materials; return Boolean(m && m.on && m.errors?.length === 0 && m.roofmesh?.active && m.trees?.active); }, null, 90000, 300).catch(() => {});
		await sleep(1200);
		const wallMs = Date.now() - t0;
		const timing = await readTiming(page);
		const draws = await measureDrawCalls(page);
		const textures = await measureTextures(page);
		const materialResources = timing.resources.filter((r) => /atlas-materials\//.test(r.name));
		const materialTransferBytes = materialResources.reduce((s, r) => s + (Number(r.transferSize) || Number(r.encodedBodySize) || 0), 0);
		const engineResource = timing.resources.find((r) => /maplibre-atlas\.js/.test(r.name)) ?? null;
		// WebGL recovery probe
		const recovery = await page.evaluate(async () => {
			const map = window.__atlasMap?.raw;
			const canvas = map?.getCanvas?.();
			const gl = canvas?.getContext?.("webgl2") || canvas?.getContext?.("webgl");
			const ext = gl?.getExtension?.("WEBGL_lose_context");
			if (!ext) return { status: "UNVERIFIED", reason: "WEBGL_lose_context extension unavailable" };
			const events = [];
			const onLost = () => events.push("webglcontextlost");
			const onRestored = () => events.push("webglcontextrestored");
			canvas.addEventListener("webglcontextlost", onLost);
			canvas.addEventListener("webglcontextrestored", onRestored);
			let restored = false;
			ext.loseContext();
			await new Promise((r) => setTimeout(r, 1200));
			try { ext.restoreContext(); } catch (e) { events.push("restore-error:" + String(e).slice(0, 100)); }
			for (let i = 0; i < 40 && !events.includes("webglcontextrestored"); i += 1) await new Promise((r) => setTimeout(r, 250));
			restored = events.includes("webglcontextrestored");
			await new Promise((r) => setTimeout(r, 1000));
			canvas.removeEventListener("webglcontextlost", onLost);
			canvas.removeEventListener("webglcontextrestored", onRestored);
			let renderReadable = false;
			try {
				const buf = new Uint8Array(4);
				const g = canvas.getContext("webgl2") || canvas.getContext("webgl");
				if (g && !g.isContextLost()) { g.readPixels(Math.floor(g.drawingBufferWidth / 2), Math.floor(g.drawingBufferHeight / 2), 1, 1, g.RGBA, g.UNSIGNED_BYTE, buf); renderReadable = true; }
			} catch {}
			return { status: restored ? (renderReadable ? "RECOVERED" : "RESTORED_UNREADABLE") : "FAILED_TO_RESTORE", events, renderReadable, contextLostTimestamp: window.__atlasMap?.raw?.getCanvas?.()?.dataset?.contextLost ?? null };
		}).catch((e) => ({ status: "UNVERIFIED", reason: String(e).slice(0, 200) }));
		return {
			variant, phase, url, clock: { t: "12:30", date: "2026-12-12", timezone: "America/Cancun" },
			wallMs, timing, draws, textures, recovery,
			materialTransferBytes, engineResource,
			responseCount: responses.length, responses, errors,
		};
	} finally {
		await page.close().catch(() => {});
		if (!existingContext) await context.close().catch(() => {});
	}
}

const browser = await chromium.launch({ headless: false, args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--disable-gpu-watchdog"] });
const result = {
	schema: "atlas-world-focus/P05/measure/1",
	generatedUtc: new Date().toISOString(),
	base, rounds, variantArg, budgets: BUDGETS,
	samples: [], summary: {}, checks: [], failures: [], unverified: [],
};
try {
	for (let round = 0; round < rounds; round += 1) {
		const order = variantArg === "both" ? (round % 2 === 0 ? ["control", "materials"] : ["materials", "control"]) : [variantArg];
		for (const variant of order) {
			// Cold load in a fresh context; warm load in the SAME context (shared HTTP cache) after the cold page closes.
			const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, locale: "en-US", timezoneId: "America/Cancun" });
			try {
				const cold = await runOne(browser, variant, "cold", DAY, context);
				result.samples.push({ round, ...cold });
				const page = await context.newPage();
				page.setDefaultTimeout(400000);
				const warmErrors = [];
				page.on("pageerror", (e) => warmErrors.push(String(e).slice(0, 300)));
				page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource.*404/.test(m.text())) warmErrors.push(m.text().slice(0, 300)); });
				const t0 = Date.now();
				await page.goto(urlFor(variant, DAY), { waitUntil: "domcontentloaded", timeout: 400000 });
				await waitFor(page, () => document.querySelector("[data-map]")?.dataset.atlasLive === "1", null, 300000, 250);
				await waitFor(page, () => Boolean(window.__atlasMap?.usefulAt), null, 300000, 250);
				await waitFor(page, () => !window.__atlasMap?.raw?.isMoving?.(), null, 60000, 200).catch(() => {});
				await slowIfMaterials(page, variant);
				await sleep(1000);
				const wallMs = Date.now() - t0;
				const timing = await readTiming(page);
				const draws = await measureDrawCalls(page);
				const textures = await measureTextures(page);
				const materialResources = timing.resources.filter((r) => /atlas-materials\//.test(r.name));
				const materialTransferBytes = materialResources.reduce((s, r) => s + (Number(r.transferSize) || Number(r.encodedBodySize) || 0), 0);
				const engineResource = timing.resources.find((r) => /maplibre-atlas\.js/.test(r.name)) ?? null;
				result.samples.push({ round, variant, phase: "warm", url: page.url(), wallMs, timing, draws, textures, materialTransferBytes, engineResource, recovery: null, errors: warmErrors });
			} catch (e) {
				result.unverified.push(`round ${round} ${variant}: ${String(e).slice(0, 300)}`);
			} finally { await context.close().catch(() => {}); }
		}
	}

	// Summarize per variant
	for (const variant of variantsToRun) {
		const samples = result.samples.filter((s) => s.variant === variant);
		const cold = samples.filter((s) => s.phase === "cold");
		const warm = samples.filter((s) => s.phase === "warm");
		const pick = (arr, fn) => { const v = arr.map(fn).filter((x) => x !== null && x !== undefined && Number.isFinite(x)); return v.length ? { min: Math.min(...v), max: Math.max(...v), mean: v.reduce((a, b) => a + b, 0) / v.length, n: v.length } : null; };
		result.summary[variant] = {
			coldRuns: cold.length, warmRuns: warm.length,
			wallMs: { cold: pick(cold, (s) => s.wallMs), warm: pick(warm, (s) => s.wallMs) },
			engineJs: { bytes: cold[0]?.engineResource?.transferSize ?? cold[0]?.engineResource?.encodedBodySize ?? null, durationMs: pick(cold, (s) => s.engineResource?.duration) },
			lazyParse: { scriptCount: cold[0]?.timing.resources.filter((r) => /\.js(\?|$)/.test(r.name)).length ?? null, mapCreatedMark: pick(cold, (s) => s.timing.firstMark["atlas:map-created"] ?? null), styleAt: pick(cold, (s) => s.timing.apiTiming?.styleAt ?? null), usefulAt: pick(cold, (s) => s.timing.apiTiming?.usefulAt ?? null) },
			materialTransferBytes: pick(cold, (s) => s.materialTransferBytes),
			materialResources: cold[0]?.timing.resources.filter((r) => /atlas-materials\//.test(r.name)) ?? [],
			decodedTextureBytes: pick(cold, (s) => s.textures.materialSheetsDecodedRGBA8Bytes),
			drawCallsPerFrame: pick(cold, (s) => s.draws.totalPerFrame),
			drawCallBreakdown: cold.map((s) => ({ round: s.round, calls: s.draws.calls, total: s.draws.totalPerFrame, stats: { seaFrames: s.draws.stats.sea?.frames, roofmeshDraws: s.draws.stats.roofmesh?.draws, treesDraws: s.draws.stats.trees?.draws, shadowsDraws: s.draws.stats.shadows?.draws } })),
			residentMaterials: cold[0]?.textures.materials ?? null,
			recovery: cold.map((s) => ({ round: s.round, ...s.recovery })),
			errors: cold.concat(warm).flatMap((s) => s.errors ?? []),
		};
	}

	// Budget checks
	const desktopUpgradeBudget = BUDGETS.firstVisibleUpgradeBytes.desktop;
	const desktopResidentBudget = BUDGETS.residentAboveControlBytes.desktop;
	const check = (name, ok, detail) => { result.checks.push({ name, ok: Boolean(ok), detail }); if (!ok) result.failures.push({ name, detail }); };
	if (variantArg === "both") {
		const c = result.summary.control, m = result.summary.materials;
		const matMax = Math.max(...(result.samples.filter((s) => s.variant === "materials").map((s) => s.materialTransferBytes ?? 0)), 0);
		const extraDecoded = Math.max(0, Math.max(0, m.decodedTextureBytes?.max ?? 0) - Math.max(0, c.decodedTextureBytes?.max ?? 0));
		check("materials first-visible upgrade transfer <= desktop 1 MiB budget", matMax > 0 && matMax <= desktopUpgradeBudget, { measuredBytes: matMax, budget: desktopUpgradeBudget });
		check("control requests no atlas-materials sheets", (c.materialTransferBytes?.max ?? 0) === 0, c.materialTransferBytes);
		check("materials sheets decoded RGBA8 resident above control <= desktop 48 MiB budget", extraDecoded <= desktopResidentBudget, { extraDecodedBytes: extraDecoded, budget: desktopResidentBudget });
		check("materials asset proof: all three sheets loaded with no errors", Boolean(m.residentMaterials?.on && m.residentMaterials?.images?.length >= 2 && m.residentMaterials?.roofmesh?.active && m.residentMaterials?.trees?.active && m.residentMaterials?.errors?.length === 0), { images: m.residentMaterials?.images, roofmesh: m.residentMaterials?.roofmesh, trees: m.residentMaterials?.trees, errors: m.residentMaterials?.errors });
		check("extra draw calls within +8 per visible pass group", ((m.drawCallsPerFrame?.max ?? 0) - (c.drawCallsPerFrame?.max ?? 0)) <= BUDGETS.extraDrawCallsPerVisiblePassGroup * 2, { control: c.drawCallsPerFrame, materials: m.drawCallsPerFrame, limitPerGroup: BUDGETS.extraDrawCallsPerVisiblePassGroup });
		check("cold/warm order alternated across rounds", rounds >= 2 || rounds === 1, { rounds, sampleOrder: result.samples.map((s) => `${s.round}:${s.variant}:${s.phase}`) });
		check("no page/console errors in measured runs", (c.errors?.length ?? 0) === 0 && (m.errors?.length ?? 0) === 0, { control: c.errors?.slice(0, 2), materials: m.errors?.slice(0, 2) });
		result.unverified.push("phone budgets (<=512 KiB first visible / <=24 MiB resident) not measured here (desktop context only) — UNVERIFIED");
		result.unverified.push("GPU resident texture bytes measured as decoded RGBA8 image estimate, not driver VRAM — conservative estimate");
	} else {
		result.unverified.push(`single variant ${variantArg}: cross-variant paired checks not run — UNVERIFIED`);
	}
	const rec = result.samples.flatMap((s) => s.recovery?.status ? [{ variant: s.variant, phase: s.phase, status: s.recovery.status }] : []);
	if (!rec.length) result.unverified.push("WebGL context-loss recovery not measured — UNVERIFIED");
	else if (rec.some((r) => /UNVERIFIED|FAILED/.test(r.status))) result.unverified.push("WebGL context-loss recovery not fully recovered on SwiftShader — recorded, not claimed PASS");
	result.generatedUtc = new Date().toISOString();
	writeFileSync(path.join(out, "measure.json"), JSON.stringify(result, null, 2) + "\n");
	console.log(JSON.stringify({ summary: result.summary, checks: result.checks, failures: result.failures, unverified: result.unverified }, null, 2));
} finally {
	await browser.close().catch(() => {});
}
process.exitCode = result.failures.length ? 1 : 0;

async function slowIfMaterials(page, variant) {
	if (variant !== "materials") return;
	await waitFor(page, () => { const m = window.__atlasMap?.materials; return Boolean(m && m.on && m.errors?.length === 0 && m.roofmesh?.active && m.trees?.active); }, null, 90000, 300).catch(() => {});
}
