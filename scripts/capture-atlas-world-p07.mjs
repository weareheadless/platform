#!/usr/bin/env node
/**
 * P07a/P07b shared Three.js preview capture harness (headed Chromium under Xvfb, one browser
 * at a time, SwiftShader software WebGL2).
 *
 *   xvfb-run -a node scripts/capture-atlas-world-p07.mjs \
 *     --base http://127.0.0.1:4348 \
 *     --ssr-control http://127.0.0.1:4349 \
 *     --ssr-control-prefix /home/admin/.cache/opencode-tmp/opencode/p07-head/
 *
 * Output is restricted to docs/evidence/atlas-world-focus/P07. Captures the 4 B preview cells
 * (desktop/phone x day/night) at integrated dashboard and clean seam-close poses first, then a
 * diagnostic desktop-DPR2 run (probes/DPR2, B on/off diff, context loss/restore, teardown),
 * then default-off and native-A network isolation controls, then 4-route SSR comparison
 * against the committed-HEAD control server.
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
const P07 = path.join(ROOT, "docs", "evidence", "atlas-world-focus", "P07");
const P05 = path.join(ROOT, "docs", "evidence", "atlas-world-focus", "P05");
const LIB = path.join(ROOT, "front/src/designs/atlas/lib");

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
const out = P07;
for (const sub of ["logs", "frames/integrated", "frames/diagnostics", "checks"]) mkdirSync(path.join(out, sub), { recursive: true });
const relP07 = (p) => path.relative(P07, p).split(path.sep).join("/");
const logFile = path.join(out, "logs", "capture-p07.log");
writeFileSync(logFile, "");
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
const HOME_ROUTE = "/explore?focus=unfolded&city=tulum&hood=aldea%20zama&dev=muwan";
const SEAM_CLOSE_POSE = { center: [-87.462145, 20.193631], zoom: 19.2, pitch: 48, bearing: 200 };
const WIDE_POSE_DESKTOP = { center: [-87.4626, 20.1929], zoom: 17.2, pitch: 35, bearing: 0 };
const WIDE_POSE_PHONE = { center: [-87.4625, 20.1932], zoom: 16.5, pitch: 40, bearing: 0 };
const desktop = { width: 1440, height: 900 };
const phone = { width: 390, height: 844 };

function gitInfo() {
	try {
		const head = execSync("git rev-parse HEAD", { cwd: ROOT }).toString().trim();
		const branch = execSync("git rev-parse --abbrev-ref HEAD", { cwd: ROOT }).toString().trim();
		const porcelain = execSync("git status --porcelain", { cwd: ROOT }).toString();
		const dirtyPaths = porcelain.split("\n").filter(Boolean);
		return { branch, head, commit: head, dirty: dirtyPaths.length > 0, dirtyPaths: dirtyPaths.slice(0, 160) };
	} catch (e) {
		return { branch: null, head: null, commit: null, dirty: null, error: String(e).slice(0, 200) };
	}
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
	if (/\/world-shared\/(adapter|geometry|projection|context)\.ts$/.test(strip) || /\/_front\/adapter\.[A-Za-z0-9_-]+\.js$/.test(strip)) kind.push("adapterModule");
	if (/\/world\/native\.ts$/.test(strip) || /\/_front\/native\.[A-Za-z0-9_-]+\.js$/.test(strip)) kind.push("nativeModule");
	if (/\/atlas-world-preview\/block\.json$/.test(strip)) kind.push("fixture");
	if (/\/atlas-world\/bebe1761b8cd\/(facade-modular|roofscape-modular|canopy-cutout)/.test(strip)) kind.push("kitTexture");
	if (/\/atlas-map\/[0-9a-f]+\/trees\.(bin|index\.json)$/.test(strip)) kind.push("treesArchive");
	return kind;
}

async function waitFor(page, fn, arg, timeout = 240000, interval = 400) {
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
	await sleep(300);
}
async function shotPage(page, file, quality = 86) {
	await page.screenshot({ path: file, type: "jpeg", quality, timeout: 120000 });
	const st = statSync(file);
	return { file: relP07(file), bytes: st.size, sha256: sha256File(file) };
}
async function shotMap(page, file, quality = 86) {
	const box = await page.locator(".ca-map").first().boundingBox();
	if (!box || box.width < 10 || box.height < 10) throw new Error("map bounding box unavailable");
	const clip = { x: Math.max(0, box.x), y: Math.max(0, box.y), width: Math.min(box.width, 5000), height: Math.min(box.height, 5000) };
	await page.screenshot({ path: file, type: "jpeg", quality, clip, timeout: 120000 });
	const st = statSync(file);
	return { file: relP07(file), bytes: st.size, sha256: sha256File(file), clip };
}
async function jump(page, pose) {
	await page.evaluate((p) => {
		const m = window.__atlasMap?.raw;
		m?.setMaxZoom?.(22);
		m?.jumpTo?.(p);
	}, pose);
	await sleep(1100);
}
async function waitSharedFrame(page) {
	const before = await page.evaluate(() => window.__atlasMap?.world?.shared?.stats?.()?.frames ?? 0);
	await page.evaluate(() => { try { window.__atlasMap?.raw?.triggerRepaint?.(); } catch {} });
	const ok = await waitFor(page, (b) => (window.__atlasMap?.world?.shared?.stats?.()?.frames ?? 0) > b, before, 20000, 150);
	await sleep(250);
	return ok;
}
async function waitSharedReady(page, label, timeout = 240000) {
	const ok = await waitFor(page, () => {
		const st = window.__atlasMap?.world?.shared?.stats?.();
		return Boolean(st && !st.failed && st.ready && st.frames > 1);
	}, null, timeout, 500);
	if (!ok) {
		const st = await page.evaluate(() => window.__atlasMap?.world?.shared?.stats?.() ?? null).catch(() => null);
		throw new Error(`${label}: shared layer not ready: ${JSON.stringify(st)?.slice(0, 500)}`);
	}
}
async function attachObservers(page) {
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
		if (/Failed to load resource.*404/.test(msg.text()) && /\/favicon\.ico$/.test(loc.url ?? "")) return; // known dev favicon 404, never a page/preview asset
		consoleErrors.push({ text: msg.text().slice(0, 300), url: (loc.url ?? "").replace(base, "") });
	});
	page.on("pageerror", (e) => pageErrors.push({ message: e.message, stack: String(e.stack ?? "").slice(0, 900) }));
	return { requests, responses, consoleErrors, pageErrors };
}
function summarizeNetwork(requests, responses) {
	const pick = (kind) => requests.filter((r) => r.kind.includes(kind));
	const three = pick("three");
	const adapter = pick("adapterModule");
	const native = pick("nativeModule");
	const assetKinds = ["fixture", "kitTexture", "treesArchive"];
	const assetRequests = requests.filter((r) => assetKinds.some((k) => r.kind.includes(k)));
	const assetResponses = responses.filter((r) => (r.kinds ?? classifyUrl(base + r.url)).some((k) => assetKinds.includes(k)));
	const badResponses = responses.filter((r) => r.status >= 400);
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
		allAssetResponses200: (() => {
			const previewResp = assetResponses.filter((r) => (r.kinds ?? []).some((k) => k === "fixture" || k === "kitTexture"));
			const previewReq = assetRequests.filter((r) => r.kind.includes("fixture") || r.kind.includes("kitTexture"));
			const treeResp = assetResponses.filter((r) => (r.kinds ?? []).includes("treesArchive"));
			return previewResp.length === previewReq.length && previewResp.length > 0 && previewResp.every((r) => r.status === 200) &&
				treeResp.length > 0 && treeResp.every((r) => r.status === 200 || r.status === 206) && badResponses.length === 0;
		})(),
		assetStatusNote: "preview fixture/kit responses 200; treesArchive range fetches 200/206 (some native archive ranges may be superseded/cancelled by map motion); zero 4xx/5xx",
		threeUrlsPresent: three.map((r) => r.url).filter((u) => /three\.module\.min\.js/.test(u)).length,
		threeCoreUrlsPresent: three.map((r) => r.url).filter((u) => /three\.core\.min\.js/.test(u)).length,
	};
}
async function perfSnapshot(page) {
	return page.evaluate(() => {
		const entries = performance.getEntriesByType("resource").map((e) => ({
			name: e.name.replace(location.origin, ""),
			initiatorType: e.initiatorType,
			startTime: Math.round(e.startTime * 100) / 100,
			responseEnd: Math.round(e.responseEnd * 100) / 100,
			duration: Math.round(e.duration * 100) / 100,
			transferSize: e.transferSize ?? null,
			encodedBodySize: e.encodedBodySize ?? null,
			decodedBodySize: e.decodedBodySize ?? null,
		}));
		const marks = performance.getEntriesByType("mark").map((e) => ({ name: e.name, startTime: Math.round(e.startTime * 100) / 100 }));
		const api = window.__atlasMap;
		return {
			entries, marks,
			api: { liveAt: api?.liveAt ?? null, usefulAt: api?.usefulAt ?? null, handoverAt: api?.handoverAt ?? null },
		};
	});
}
async function captureCell(browser, cap) {
	const ctx = await browser.newContext({
		viewport: cap.viewport,
		deviceScaleFactor: cap.dpr,
		isMobile: cap.isMobile,
		hasTouch: cap.hasTouch,
		timezoneId: TIMEZONE,
	});
	const page = await ctx.newPage();
	const obs = await attachObservers(page);
	const id = cap.id;
	const clockParam = cap.clockName === "day" ? DAY : NIGHT;
	const clock = { name: cap.clockName, t: cap.clockName === "day" ? "12:30" : "21:00", date: DATE, timezone: TIMEZONE };
	const url = `${base}${HOME_ROUTE}&${clockParam}&world=shared&enhance=none`;
	const result = {
		id, viewportName: cap.viewportName, viewport: cap.viewport, dpr: cap.dpr, isMobile: cap.isMobile,
		clock, url: url.replace(base, ""), files: {}, probes: [], poses: {},
		network: null, perf: null, stats: null, sentinel: null, errors: obs.pageErrors,
		consoleErrors: obs.consoleErrors, responses: obs.responses,
	};
	try {
		log("cell start", id);
		await page.goto(url, { waitUntil: "domcontentloaded", timeout: 180000 });
		await waitSharedReady(page, id);
		await waitFor(page, () => Boolean(window.__atlasMap?.usefulAt), null, 60000, 200);
		await sleep(1200);
		// Integrated dashboard frame (overlays present, home pose).
		result.files.dashboard = await shotPage(page, path.join(out, "frames/integrated", `${id}-dashboard.jpg`), 86);
		result.poses.home = await page.evaluate(() => {
			const w = window.__atlasMap;
			return {
				mode: w?.world?.stats?.().mode,
				worldOn: w?.world?.stats?.().mode !== undefined,
				coarseTreesDisabled: w?.world?.stats?.().coarseTreesDisabled,
				ownership: w?.world?.stats?.().ownership,
				layerOrder: w?.world?.stats?.().layerOrder,
				originalOrder: w?.world?.stats?.().originalOrder,
				fallbackEvents: w?.world?.stats?.().fallbackEvents,
				context: w?.world?.stats?.().context,
				camera: w?.camera?.(),
				shared: w?.world?.shared?.stats?.(),
			};
		});
		result.perf = await perfSnapshot(page);
		result.network = summarizeNetwork(obs.requests, obs.responses);
		// Hide overlays and measure probes across poses / resize.
		await hideOverlays(page);
		const widePose = cap.isPhone ? WIDE_POSE_PHONE : WIDE_POSE_DESKTOP;
		await jump(page, widePose);
		result.probes.push({ id: `${cap.id}-wide`, ...(await page.evaluate(() => window.__atlasMap?.world?.shared?.measureProbes?.())) });
		if (cap.id === "desktop-day" || cap.id === "phone-day") {
			// Additional bearing/pitch/resize probe checks on the day cell (same page, no reload).
			{
				const extraPoses = [
					{ id: `${cap.id}-b60-p50`, pose: { center: widePose.center, zoom: widePose.zoom - 0.2, pitch: 50, bearing: 60 } },
					{ id: `${cap.id}-b300-p20`, pose: { center: widePose.center, zoom: widePose.zoom - 0.2, pitch: 20, bearing: 300 } },
				];
				for (const ex of extraPoses) {
					await jump(page, ex.pose);
					result.probes.push({ id: ex.id, ...(await page.evaluate(() => window.__atlasMap?.world?.shared?.measureProbes?.())) });
				}
				const beforeSize = cap.isPhone ? { width: 360, height: 740 } : { width: 1100, height: 700 };
				await page.setViewportSize(beforeSize);
				await sleep(1200);
				await jump(page, { center: widePose.center, zoom: widePose.zoom - 0.2, pitch: 40, bearing: 30 });
				result.probes.push({ id: `${cap.id}-resize`, ...(await page.evaluate(() => window.__atlasMap?.world?.shared?.measureProbes?.())) });
				await page.setViewportSize(cap.viewport);
				await sleep(900);
			}
		}
		// Clean seam-close frame, probes hidden.
		await page.evaluate(() => window.__atlasMap?.world?.shared?.setProbes?.(false));
		await jump(page, SEAM_CLOSE_POSE);
		await waitSharedFrame(page);
		result.files.seam = await shotMap(page, path.join(out, "frames/integrated", `${id}-seam.jpg`), 86);
		result.poses.seam = await page.evaluate(() => {
			const w = window.__atlasMap;
			return {
				camera: w?.camera?.(),
				dayVisible: w?.world?.shared?.stats?.()?.dayVisible,
				opacity: w?.world?.shared?.stats?.()?.opacity,
				ownership: w?.world?.stats?.().ownership,
				coarseTreesDisabled: w?.world?.stats?.().coarseTreesDisabled,
				layerOrder: w?.world?.stats?.().layerOrder,
				shared: w?.world?.shared?.stats?.(),
			};
		});
		// B hidden diagnostic frame at same pose for on/off visibility diff.
		await page.evaluate(() => {
			const m = window.__atlasMap?.raw;
			m?.setLayoutProperty?.("atlas-world-shared", "visibility", "none");
			m?.triggerRepaint?.();
		});
		await sleep(900);
		result.files.seamBOff = await shotMap(page, path.join(out, "frames/diagnostics", `${id}-seam-b-off.jpg`), 86);
		await page.evaluate(() => {
			const m = window.__atlasMap?.raw;
			m?.setLayoutProperty?.("atlas-world-shared", "visibility", "visible");
			m?.triggerRepaint?.();
		});
		await sleep(900);
		// Labelled sentinel before/after + GL state restore proof.
		result.sentinel = await page.evaluate(async () => {
			try { return await window.__atlasMap.world.shared.sentinelCheck(15000); } catch (e) { return { ok: false, error: String(e?.message ?? e) }; }
		});
		await waitSharedFrame(page);
		result.stats = await page.evaluate(() => {
			const w = window.__atlasMap;
			const s = w?.world?.shared?.stats?.();
			const ws = w?.world?.stats?.();
			const maskedLayers = ws?.ownership?.layers ?? [];
			const m = w?.raw;
			let renderedMaskedMatches = 0;
			try {
				const keys = ws?.ownership?.keys?.keys ?? [];
				const feats = m?.queryRenderedFeatures?.(undefined, { layers: maskedLayers }) ?? [];
				for (const f of feats) {
					const p = f.properties ?? {};
					if (keys.some((k) => p.height === k.height && p.source === k.source && p.tone === k.tone && p.roof === k.roof && p.wall === k.wall)) renderedMaskedMatches += 1;
				}
			} catch (e) { renderedMaskedMatches = -1; }
			return {
				shared: s,
				world: {
					mode: ws?.mode, tier: ws?.tier, ownership: ws?.ownership, coarseTreesDisabled: ws?.coarseTreesDisabled,
					fallbackEvents: ws?.fallbackEvents, context: ws?.context, orderRestored: ws?.orderRestored,
					layerOrder: ws?.layerOrder, originalOrder: ws?.originalOrder,
				},
				maskedNativeQuery: { layers: maskedLayers, matchingMaskedFeatures: renderedMaskedMatches },
				mapProjection: (() => { try { return m?.getProjection?.()?.type ?? null; } catch { return null; } })(),
				treesStats: w?.trees?.stats?.() ?? null,
			};
		});
		result.files.probesDiagnostic = null;
		if (cap.id === "desktop-day") {
			await jump(page, widePose);
			await page.evaluate(() => window.__atlasMap?.world?.shared?.setProbes?.(true));
			await waitSharedFrame(page);
			result.files.probesDiagnostic = await shotMap(page, path.join(out, "frames/diagnostics", "desktop-day-probes.jpg"), 86);
			await page.evaluate(() => window.__atlasMap?.world?.shared?.setProbes?.(false));
			await waitSharedFrame(page);
		}
		result.errors = obs.pageErrors;
		result.consoleErrors = obs.consoleErrors;
		result.responses = obs.responses;
		result.network = summarizeNetwork(obs.requests, obs.responses);
		result.perf = await perfSnapshot(page);
		log("cell done", id, JSON.stringify({
			three: result.network.threeRequests, adapter: result.network.adapterRequests,
			sharedReady: result.stats?.shared?.ready, frames: result.stats?.shared?.frames,
			draws: result.stats?.shared?.draws, triangles: result.stats?.shared?.triangles,
			dayVisible: result.stats?.shared?.dayVisible, masked: result.stats?.world?.ownership?.masked,
			coarse: result.stats?.world?.coarseTreesDisabled, sentinel: result.sentinel?.ok,
			maskedNativeMatches: result.stats?.maskedNativeQuery?.matchingMaskedFeatures,
			errors: result.errors.length, consoleErrors: result.consoleErrors.length,
		}));
	} catch (e) {
		result.error = String(e?.stack ?? e).slice(0, 1600);
		log("CELL_ERROR", id, result.error.slice(0, 900));
	} finally {
		await ctx.close().catch(() => {});
	}
	return result;
}

async function captureDefaultControl(browser) {
	const ctx = await browser.newContext({ viewport: desktop, deviceScaleFactor: 1, timezoneId: TIMEZONE });
	const page = await ctx.newPage();
	const obs = await attachObservers(page);
	const url = `${base}${HOME_ROUTE}&${DAY}`;
	const rec = { id: "default-desktop-day", url: url.replace(base, ""), network: null, errors: obs.pageErrors, consoleErrors: obs.consoleErrors, responses: obs.responses };
	try {
		log("default control start");
		await page.goto(url, { waitUntil: "domcontentloaded", timeout: 180000 });
		const live = await waitFor(page, () => document.querySelector("[data-map]")?.dataset.atlasLive === "1", null, 240000, 500);
		const useful = await waitFor(page, () => Boolean(window.__atlasMap?.usefulAt), null, 120000, 300);
		await waitFor(page, () => !window.__atlasMap?.raw?.isMoving?.(), null, 60000, 300);
		await sleep(1200);
		rec.live = live; rec.useful = useful;
		rec.state = await page.evaluate(() => {
			const w = window.__atlasMap;
			return {
				world: w?.world?.stats?.() ?? null,
				worldOn: w?.world?.stats?.().mode !== undefined,
				atmosphere: w?.atmosphere ? { on: w.atmosphere.on, mode: w.atmosphere.mode, preview: w.atmosphere.stats?.()?.preview ?? null } : null,
				sea: w?.sea?.stats?.() ?? null,
				camera: w?.camera?.(),
				layers: w?.layers ?? null,
			};
		});
		rec.network = summarizeNetwork(obs.requests, obs.responses);
		rec.errors = obs.pageErrors;
		rec.consoleErrors = obs.consoleErrors;
		rec.responses = obs.responses;
		log("default control done", JSON.stringify({
			live, useful, worldOn: rec.state.worldOn, atmosphereOn: rec.state.atmosphere?.on,
			three: rec.network.threeRequests, adapter: rec.network.adapterRequests, native: rec.network.nativeModuleRequests,
			errors: rec.errors.length, consoleErrors: rec.consoleErrors.length,
		}));
	} catch (e) {
		rec.error = String(e?.stack ?? e).slice(0, 1200);
		log("DEFAULT_ERROR", rec.error.slice(0, 700));
	} finally {
		await ctx.close().catch(() => {});
	}
	return rec;
}

async function captureNativeA(browser) {
	const ctx = await browser.newContext({ viewport: desktop, deviceScaleFactor: 1, timezoneId: TIMEZONE });
	const page = await ctx.newPage();
	const obs = await attachObservers(page);
	const url = `${base}${HOME_ROUTE}&${DAY}&world=both&enhance=none`;
	const rec = { id: "native-a-desktop-day", url: url.replace(base, ""), network: null, errors: obs.pageErrors, consoleErrors: obs.consoleErrors, responses: obs.responses };
	try {
		log("native A control start");
		await page.goto(url, { waitUntil: "domcontentloaded", timeout: 180000 });
		const ok = await waitFor(page, () => {
			const st = window.__atlasMap?.world?.stats?.();
			return Boolean(st && st.mode === "both" && st.architecture?.ready === true && st.foliage?.ready === true);
		}, null, 240000, 500);
		if (!ok) throw new Error("native A world=both not ready");
		await sleep(1200);
		await jump(page, SEAM_CLOSE_POSE);
		await sleep(1200);
		rec.state = await page.evaluate(() => {
			const w = window.__atlasMap;
			const s = w?.world?.stats?.();
			return {
				world: {
					mode: s?.mode, tier: s?.tier,
					architecture: s?.architecture ? { ready: s.architecture.ready, failed: s.architecture.failed, draws: s.architecture.draws, tier: s.architecture.lod?.activeTier, glError: s.architecture.glError } : null,
					foliage: s?.foliage ? { ready: s.foliage.ready, failed: s.foliage.failed, owner: s.foliage.owner, draws: s.foliage.draws, glError: s.foliage.glError } : null,
					ownership: s?.ownership, coarseTreesDisabled: s?.coarseTreesDisabled, fallbackEvents: s?.fallbackEvents,
					layerOrder: s?.layerOrder,
				},
				sharedAvailable: Boolean(w?.world?.shared),
				layers: w?.layers ?? null,
			};
		});
		rec.network = summarizeNetwork(obs.requests, obs.responses);
		rec.errors = obs.pageErrors;
		rec.consoleErrors = obs.consoleErrors;
		rec.responses = obs.responses;
		log("native A done", JSON.stringify({
			mode: rec.state.world.mode, archReady: rec.state.world.architecture?.ready,
			folReady: rec.state.world.foliage?.ready, three: rec.network.threeRequests,
			adapter: rec.network.adapterRequests, native: rec.network.nativeModuleRequests,
			errors: rec.errors.length,
		}));
	} catch (e) {
		rec.error = String(e?.stack ?? e).slice(0, 1200);
		log("NATIVE_A_ERROR", rec.error.slice(0, 700));
	} finally {
		await ctx.close().catch(() => {});
	}
	return rec;
}

async function captureDiagnostics(browser) {
	const ctx = await browser.newContext({ viewport: { width: 800, height: 520 }, deviceScaleFactor: 2, timezoneId: TIMEZONE });
	const page = await ctx.newPage();
	const obs = await attachObservers(page);
	const url = `${base}${HOME_ROUTE}&${DAY}&world=shared&enhance=none`;
	const rec = {
		id: "desktop-dpr2-diagnostics", viewport: { width: 800, height: 520 }, dpr: 2, url: url.replace(base, ""),
		probes: [], files: {}, before: null, lost: null, restored: null, afterRestore: null, teardown: null,
		errors: obs.pageErrors, consoleErrors: obs.consoleErrors, responses: obs.responses,
	};
	try {
		log("diagnostics start");
		await page.goto(url, { waitUntil: "domcontentloaded", timeout: 180000 });
		await waitSharedReady(page, "desktop-dpr2");
		await hideOverlays(page);
		for (const ex of [
			{ id: "desktop-dpr2-wide", pose: { center: WIDE_POSE_DESKTOP.center, zoom: 16.8, pitch: 35, bearing: 0 } },
			{ id: "desktop-dpr2-b75", pose: { center: WIDE_POSE_DESKTOP.center, zoom: 16.6, pitch: 45, bearing: 75 } },
		]) {
			await jump(page, ex.pose);
			rec.probes.push({ id: ex.id, ...(await page.evaluate(() => window.__atlasMap?.world?.shared?.measureProbes?.())) });
		}
		await jump(page, { center: WIDE_POSE_DESKTOP.center, zoom: 16.8, pitch: 35, bearing: 0 });
		await page.evaluate(() => window.__atlasMap?.world?.shared?.setProbes?.(true));
		await waitSharedFrame(page);
		rec.files.probes = await shotMap(page, path.join(out, "frames/diagnostics", "desktop-dpr2-probes.jpg"), 86);
		await page.evaluate(() => window.__atlasMap?.world?.shared?.setProbes?.(false));
		await waitSharedFrame(page);
		await page.setViewportSize({ width: 700, height: 460 });
		await sleep(900);
		await jump(page, { center: WIDE_POSE_DESKTOP.center, zoom: 16.5, pitch: 40, bearing: 30 });
		rec.probes.push({ id: "desktop-dpr2-resize", ...(await page.evaluate(() => window.__atlasMap?.world?.shared?.measureProbes?.())) });
		rec.before = await page.evaluate(() => {
			const w = window.__atlasMap;
			const s = w?.world?.shared?.stats?.();
			return {
				shared: { ready: s?.ready, frames: s?.frames, draws: s?.draws, triangles: s?.triangles, glError: s?.glError, glState: s?.glState, framebuffer: s?.framebuffer, renderer: s?.renderer, layout: s?.layout, timeline: s?.timeline },
				world: { ownership: w?.world?.stats?.().ownership, coarseTreesDisabled: w?.world?.stats?.().coarseTreesDisabled, context: w?.world?.stats?.().context, fallbackEvents: w?.world?.stats?.().fallbackEvents },
				filterWallMasked: (() => { try { return JSON.stringify(w?.raw?.getFilter?.("buildings-wall") ?? null); } catch { return null; } })(),
			};
		});
		// Context loss / restore proof.
		await page.evaluate(() => {
			const c = window.__atlasMap.raw.getCanvas();
			const gl = c.getContext("webgl2");
			window.__p07gl = gl;
			window.__p07ext = gl.getExtension("WEBGL_lose_context");
			try { window.__p07ext.loseContext(); } catch (e) { window.__p07loseErr = String(e); }
		});
		await sleep(1500);
		rec.lost = await page.evaluate(() => {
			const w = window.__atlasMap;
			const s = w?.world?.shared?.stats?.();
			return {
				shared: { ready: s?.ready, contextLost: s?.contextLost, context: s?.context },
				world: { ownership: w?.world?.stats?.().ownership, coarseTreesDisabled: w?.world?.stats?.().coarseTreesDisabled, context: w?.world?.stats?.().context, fallbackEvents: w?.world?.stats?.().fallbackEvents },
			};
		});
		await page.evaluate(() => { try { window.__p07ext.restoreContext(); } catch (e) { window.__p07restoreErr = String(e); } });
		const restoredOk = await waitFor(page, () => {
			const w = window.__atlasMap;
			const s = w?.world?.shared?.stats?.();
			return Boolean(s && s.ready === true && s.failed === false && s.context?.restoreCount >= 1 && s.frames > 0 && w?.world?.stats?.().ownership?.masked === true);
		}, null, 60000, 400);
		await sleep(800);
		rec.restored = { ok: restoredOk };
		rec.files.restored = await shotMap(page, path.join(out, "frames/diagnostics", "desktop-dpr2-after-restore.jpg"), 86);
		await jump(page, SEAM_CLOSE_POSE);
		await waitSharedFrame(page);
		rec.afterRestore = await page.evaluate(() => {
			const w = window.__atlasMap;
			const s = w?.world?.shared?.stats?.();
			const p = w?.world?.shared?.measureProbes?.();
			return {
				shared: { ready: s?.ready, failed: s?.failed, error: s?.error, frames: s?.frames, draws: s?.draws, triangles: s?.triangles, glError: s?.glError, glState: s?.glState, framebuffer: s?.framebuffer, context: s?.context, disposed: s?.disposed },
				probes: p ? { pass: p.pass, maxVisibleErrorPx: p.maxVisibleErrorPx, maxErrorPx: p.maxErrorPx, visibleCount: p.visibleCount, dpr: p.dpr, canvas: p.canvas } : null,
				world: { ownership: w?.world?.stats?.().ownership, coarseTreesDisabled: w?.world?.stats?.().coarseTreesDisabled, fallbackEvents: w?.world?.stats?.().fallbackEvents },
			};
		});
		// Teardown / disposal proof.
		rec.teardown = await page.evaluate(async () => {
			const m = window.__atlasMap.raw;
			const w = window.__atlasMap;
			const before = { hasLayer: Boolean(m.getLayer("atlas-world-shared")) };
			m.removeLayer("atlas-world-shared");
			m.triggerRepaint();
			await new Promise((r) => setTimeout(r, 900));
			const s = w?.world?.shared?.stats?.();
			const ws = w?.world?.stats?.();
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
		rec.errors = obs.pageErrors;
		rec.consoleErrors = obs.consoleErrors;
		rec.responses = obs.responses;
		const knownContextRace = (m) => /Cannot read properties of null \(reading 'projection'\)/.test(m);
		rec.knownMapLibreContextRaceErrors = rec.errors.filter((e) => knownContextRace(e.message));
		rec.unexpectedPageErrors = rec.errors.filter((e) => !knownContextRace(e.message));
		log("diagnostics done", JSON.stringify({
			probes: rec.probes.map((p) => ({ id: p.id, pass: p.pass, maxVisible: p.maxVisibleErrorPx, visible: p.visibleCount, dpr: p.dpr, canvas: p.canvas })),
			restoredOk, afterRestoreShared: rec.afterRestore?.shared, teardown: rec.teardown,
			errors: rec.errors.length, knownContextRace: rec.knownMapLibreContextRaceErrors.length, unexpected: rec.unexpectedPageErrors.length,
		}));
	} catch (e) {
		rec.error = String(e?.stack ?? e).slice(0, 1600);
		log("DIAG_ERROR", rec.error.slice(0, 900));
	} finally {
		await ctx.close().catch(() => {});
	}
	return rec;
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
			controlStatus: null, controlSha256: null, controlNormalizedSha256: null,
			identical: false,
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
		normalizationNote: "Working-tree dev SSR compared byte-for-byte against committed-HEAD control dev server on the same live content after replacing only dev-injected origin/port and worktree path strings.",
		rows,
		allIdentical: rows.length === 4 && rows.every((r) => r.identical),
	};
}

async function main() {
	const build = { ...gitInfo(), browser: null };
	const cells = [
		{ id: "desktop-day", viewportName: "desktop-1440x900-dpr1", viewport: desktop, dpr: 1, isMobile: false, hasTouch: false, clockName: "day" },
		{ id: "phone-day", viewportName: "phone-390x844-dpr2", viewport: phone, dpr: 2, isMobile: true, hasTouch: true, clockName: "day" },
		{ id: "desktop-night", viewportName: "desktop-1440x900-dpr1", viewport: desktop, dpr: 1, isMobile: false, hasTouch: false, clockName: "night" },
		{ id: "phone-night", viewportName: "phone-390x844-dpr2", viewport: phone, dpr: 2, isMobile: true, hasTouch: true, clockName: "night" },
	];
	const manifest = {
		schema: "atlas-world-focus/P07/capture/1",
		generatedUtc: new Date().toISOString(), base, build, mapAssetManifest: mapAssetManifest(),
		order: ["shared-cells", "diagnostics", "controls", "ssr"],
		poses: { homeRoute: HOME_ROUTE, seamClosePose: SEAM_CLOSE_POSE, widePoseDesktop: WIDE_POSE_DESKTOP, widePosePhone: WIDE_POSE_PHONE, seamCloseNote: "Harness-only diagnostic close-up calling map.setMaxZoom(22); committed style caps zoom at 17." },
		cells: [], diagnostics: null, defaultControl: null, nativeAControl: null, ssr: null, failures: [],
		unverified: [
			"All browser captures are headed Chromium + SwiftShader software WebGL2 stills, not hardware GPU/mobile-device FPS or driver VRAM; visual quality is not owner/art sign-off.",
			"The seam-close pose is a harness-only diagnostic calling map.setMaxZoom(22) (committed style caps zoom at 17).",
			"Active non-default framebuffer fail-back is verified by pure policy/unit checks and source contract; the live MapLibre pass always renders the custom layer to the default framebuffer, so the fail-back branch is not triggered live.",
			"Only the P07a/P07b preview B lane (default-off ?world=shared|three) is evidenced here; no matched comparison/Stop D claim, no P07c/P07d, no commit/deploy/R2 spend.",
		],
	};
	const browser = await chromium.launch({ headless: false, args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--disable-gpu-watchdog"] });
	try {
		manifest.build.browser = browser.version();
		log("start", JSON.stringify({ base, browser: browser.version(), out: relP07(out), head: build.head }));
		if (!flags["skip-ssr"]) {
			manifest.ssr = await checkDefaultSsr();
			log("ssr", JSON.stringify({ allIdentical: manifest.ssr.allIdentical, rows: manifest.ssr.rows.map((r) => ({ route: r.route, identical: r.identical, status: r.status, controlStatus: r.controlStatus, sha256: r.sha256 })) }));
			if (!manifest.ssr.allIdentical) manifest.failures.push({ ssr: true, error: "default SSR documents not identical to committed-HEAD control" });
		} else manifest.ssr = { skipped: true };
		if (!flags["skip-cells"]) {
			for (const cap of cells) {
				const cell = await captureCell(browser, cap);
				manifest.cells.push(cell);
				if (cell.error) manifest.failures.push({ cell: cell.id, error: cell.error });
				if (cell.errors?.length) manifest.failures.push({ cell: cell.id, error: `page errors: ${cell.errors.slice(0, 2).map((e) => e.message).join(" | ")}` });
				if (cell.consoleErrors?.length) manifest.failures.push({ cell: cell.id, error: `console errors: ${cell.consoleErrors.slice(0, 2).map((e) => e.text).join(" | ")}` });
				if (cell.network && cell.network.badResponses?.length) manifest.failures.push({ cell: cell.id, error: `HTTP errors: ${cell.network.badResponses.length}` });
			}
		}
		if (!flags["skip-diagnostics"]) {
			manifest.diagnostics = await captureDiagnostics(browser);
			if (manifest.diagnostics.error) manifest.failures.push({ diagnostics: true, error: manifest.diagnostics.error });
			if (manifest.diagnostics.unexpectedPageErrors?.length) manifest.failures.push({ diagnostics: true, error: `unexpected page errors: ${manifest.diagnostics.unexpectedPageErrors.length}` });
		}
		if (!flags["skip-controls"]) {
			manifest.defaultControl = await captureDefaultControl(browser);
			if (manifest.defaultControl.error) manifest.failures.push({ control: "default", error: manifest.defaultControl.error });
			if (manifest.defaultControl.errors?.length) manifest.failures.push({ control: "default", error: `page errors: ${manifest.defaultControl.errors.length}` });
			if (manifest.defaultControl.consoleErrors?.length) manifest.failures.push({ control: "default", error: `console errors: ${manifest.defaultControl.consoleErrors.length}` });
			if (manifest.defaultControl.state?.worldOn) manifest.failures.push({ control: "default", error: "default route exposed world/three preview" });
			if (manifest.defaultControl.network?.threeRequests || manifest.defaultControl.network?.adapterRequests) manifest.failures.push({ control: "default", error: "default route requested three/adapter" });
			manifest.nativeAControl = await captureNativeA(browser);
			if (manifest.nativeAControl.error) manifest.failures.push({ control: "nativeA", error: manifest.nativeAControl.error });
			if (manifest.nativeAControl.errors?.length) manifest.failures.push({ control: "nativeA", error: `page errors: ${manifest.nativeAControl.errors.length}` });
			if (manifest.nativeAControl.consoleErrors?.length) manifest.failures.push({ control: "nativeA", error: `console errors: ${manifest.nativeAControl.consoleErrors.length}` });
			if (manifest.nativeAControl.network?.threeRequests || manifest.nativeAControl.network?.adapterRequests) manifest.failures.push({ control: "nativeA", error: "native A route requested three/adapter" });
		}
	} catch (e) {
		manifest.failures.push({ harness: true, error: String(e?.stack ?? e).slice(0, 1600) });
		log("HARNESS_ERROR", String(e?.stack ?? e).slice(0, 900));
	} finally {
		await browser.close().catch(() => {});
	}
	manifest.generatedUtc = new Date().toISOString();
	writeFileSync(path.join(out, "capture.json"), JSON.stringify(manifest, null, 2) + "\n");
	log("finished", JSON.stringify({ cells: manifest.cells.length, failures: manifest.failures.length, failuresDetail: manifest.failures.slice(0, 6) }));
	return manifest.failures.length ? 1 : 0;
}

const code = await main().catch((e) => { console.error(String(e?.stack ?? e)); return 1; });
process.exit(code);
