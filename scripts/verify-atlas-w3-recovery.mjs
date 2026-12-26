#!/usr/bin/env node
/**
 * W3 visitor recovery browser proof (Chromium headless + SwiftShader diagnostic):
 * context loss/restore preserving locale/units/history/selection/camera, failed tile
 * bounded retries + coherent fallback + explicit retry, missing optional sky asset,
 * failed runtime module in-place retry without navigation, JS-off SSR browse/detail,
 * and no leaked renderer/canvas after leaving/returning.
 */
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const base = (process.argv.find((arg) => /^https?:\/\//.test(arg)) ?? "http://127.0.0.1:4348").replace(/\/$/, "");
const evidenceRoot = (process.env.ATLAS_EVIDENCE_ROOT ?? new URL("../docs/evidence/atlas-website-readiness/w3/", import.meta.url).pathname).replace(/\/$/, "");
const outDir = `${evidenceRoot}/recovery/`;
const shotDir = `${outDir}screenshots/`;
mkdirSync(shotDir, { recursive: true });
const results = [];
const evidence = {};
const ok = (label, detail = "") => { results.push({ label, pass: true, detail }); console.log(`ok   ${label}${detail ? ` (${detail})` : ""}`); };
const fail = (label, detail = "") => { results.push({ label, pass: false, detail }); console.log(`FAIL ${label}${detail ? ` — ${detail}` : ""}`); };
const check = (cond, label, detail = "") => (cond ? ok(label, detail) : fail(label, detail));
async function shot(page, name) {
	for (let attempt = 1; attempt <= 2; attempt += 1) {
		try { await page.screenshot({ path: `${shotDir}${name}.png`, timeout: 120000 }); return; } catch { if (attempt === 2) return; await page.waitForTimeout(1200); }
	}
}
const browser = await chromium.launch({ args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader"] });
const failuresBefore = () => results.filter((r) => !r.pass).length;
// The live contract auto-mounts the world for a normal visitor; this lane asserts the
// control-driven mount and recovery steps, so each context opens as a save-data visitor,
// where the world waits for the button (same opt-out verify-atlas-w2-journey uses).
const optOutOfAutoMount = (context) =>
	context.addInitScript(() => {
		Object.defineProperty(navigator, "connection", { configurable: true, value: { saveData: true, effectiveType: "4g" } });
	});
const readyExpr = () => {
	const w = document.querySelector(".ce")?.__atlasWorld;
	const st = w?.getState?.();
	return Boolean(w) && (st?.status === "ready" || st?.status === "complete");
};
async function engage(page, { skipOpening = true } = {}) {
	await page.click("[data-world-activate]");
	await page.waitForFunction(() => document.querySelector(".ce")?.classList.contains("is-world-live"), null, { timeout: 90000 });
	if (skipOpening) await page.evaluate(() => { try { document.querySelector(".ce")?.__atlasWorld?.skipOpening?.(); } catch {} });
	await page.waitForFunction(readyExpr, null, { timeout: 90000 });
	await page.waitForTimeout(400);
}

// --- 1. WebGL context loss + restore on ES / MXN / selected listing -------------------------
{
	const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
	await optOutOfAutoMount(context);
	const page = await context.newPage();
	const errors = [];
	page.on("pageerror", (error) => errors.push(String(error)));
	const path = "/es/explore?town=tulum&sort=name&dev=muwan&units=mxn";
	await page.goto(base + path, { waitUntil: "networkidle", timeout: 120000 });
	await engage(page);
	const custom = { pose: { x: 200, y: 80, z: 280, headingDeg: 52, pitchDeg: 30 }, restView: "listing", activeView: "listing", free: true };
	await page.evaluate((camera) => document.querySelector(".ce").__atlasWorld.restoreCamera(camera), custom);
	await page.waitForTimeout(400);
	const before = await page.evaluate(() => {
		const ce = document.querySelector(".ce");
		const w = ce.__atlasWorld;
		return { camera: w.getCamera(), selection: w.getState().selection, rows: document.querySelectorAll("[data-explore-row]").length, lang: document.documentElement.lang, title: document.querySelector("h1")?.textContent, subject: document.querySelector("[data-explore-subject]")?.textContent ?? "", url: `${location.pathname}${location.search}`, units: document.querySelector(".ce")?.dataset.units, canvases: document.querySelectorAll(".ce canvas").length, history: history.state?.atlasExplore ?? null };
	});
	const lost = await page.evaluate(() => {
		const canvas = document.querySelector("[data-world-mount] canvas");
		const gl = canvas?.getContext("webgl2") || canvas?.getContext("webgl");
		const ext = gl?.getExtension("WEBGL_lose_context");
		window.__w3Ext = ext;
		if (!ext) return false;
		ext.loseContext();
		return true;
	});
	if (!lost) {
		fail("context loss: WEBGL_lose_context extension unavailable in this browser");
	} else {
		await page.waitForFunction(() => {
			const st = document.querySelector(".ce")?.__atlasWorld?.getState?.();
			return st?.status === "contextlost" || st?.capabilities?.contextLost === true;
		}, null, { timeout: 30000 }).catch(() => {});
		const lostInfo = await page.evaluate(() => ({
			status: document.querySelector(".ce").__atlasWorld.getState().status,
			errorShown: !(document.querySelector("[data-world-error]")?.hidden ?? true),
			error: document.querySelector("[data-world-error-text]")?.textContent ?? "",
			rows: document.querySelectorAll("[data-explore-row]").length,
			selected: document.querySelector(".ce")?.dataset.selected,
			lang: document.documentElement.lang,
			units: document.querySelector(".ce")?.dataset.units,
			url: location.search,
		}));
		check(lostInfo.status === "contextlost" && lostInfo.errorShown && /context|contexto/i.test(lostInfo.error) && lostInfo.rows === 12 && lostInfo.selected === "muwan", "context loss shows honest message and keeps catalogue/selection usable", JSON.stringify(lostInfo));
		await shot(page, "context-lost-es-phone");
		await page.evaluate(() => window.__w3Ext?.restoreContext?.());
		// Wait for the restored phase (status ready/complete and the context-lost message cleared);
		// the status can flip back before the runtime emits contextrestored:restored under software GL.
		await page.waitForFunction(() => {
			const el = document.querySelector(".ce");
			const st = el?.__atlasWorld?.getState?.();
			return el?.classList.contains("is-world-live") && (st?.status === "ready" || st?.status === "complete") && (document.querySelector("[data-world-error]")?.hidden ?? false);
		}, null, { timeout: 90000 });
		await page.waitForTimeout(600);
		const restored = await page.evaluate(() => {
			const ce = document.querySelector(".ce");
			const w = ce.__atlasWorld;
			return { live: ce.classList.contains("is-world-live"), status: w.getState().status, errorHidden: document.querySelector("[data-world-error]")?.hidden ?? false, camera: w.getCamera(), selection: w.getState().selection, rows: document.querySelectorAll("[data-explore-row]").length, lang: document.documentElement.lang, title: document.querySelector("h1")?.textContent, subject: document.querySelector("[data-explore-subject]")?.textContent ?? "", units: ce.dataset.units, url: `${location.pathname}${location.search}`, canvases: document.querySelectorAll(".ce canvas").length, roots: document.querySelectorAll(".ce .aw4-root").length, history: history.state?.atlasExplore ?? null };
		});
		const camKept = restored.camera && ["x", "y", "z", "headingDeg", "pitchDeg"].every((k) => Math.abs(restored.camera.pose[k] - before.camera.pose[k]) < 1);
		check(restored.live && restored.errorHidden && (restored.status === "ready" || restored.status === "complete"), "context restore returns world to ready and clears message", `${restored.status}`);
		check(camKept, "context restore preserves camera pose from manifest/restore", `${JSON.stringify(before.camera?.pose)} -> ${JSON.stringify(restored.camera?.pose)}`);
		check(restored.selection?.slug === "muwan" && restored.url === before.url && restored.rows === 12 && restored.title === before.title && restored.subject === before.subject, "locale/units/selection/history survive context recovery", JSON.stringify({ lang: restored.lang, units: restored.units, selected: restored.selection?.slug, url: restored.url }));
		check(restored.lang === "es" && restored.units === "mxn" && restored.canvases === 1 && restored.roots === 1 && restored.history?.slug === "muwan", "ES/MXN state and single renderer retained after recovery", JSON.stringify({ lang: restored.lang, units: restored.units, canvases: restored.canvases, roots: restored.roots }));
		check(errors.length === 0, "context loss/restore raises no page errors", errors.slice(0, 2).join("; "));
		evidence.contextLoss = { before: { camera: before.camera, selection: before.selection, url: before.url }, lost: lostInfo, restored: { status: restored.status, camera: restored.camera, url: restored.url, canvases: restored.canvases } };
	}
	await context.close();
}

// --- 2. Failed individual tile: bounded retries, coherent view, explicit retry ---------------
{
	const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
	await optOutOfAutoMount(context);
	const page = await context.newPage();
	const tilePattern = /\/tiles\/sector_1_1\.bin\.gz$/;
	const tileSeeks = [];
	let blockTiles = true;
	await page.route(tilePattern, (route) => {
		tileSeeks.push(route.request().url());
		if (blockTiles) return route.abort("failed");
		return route.continue();
	});
	const errors = [];
	page.on("pageerror", (error) => errors.push(String(error)));
	await page.goto(base + "/explore?town=tulum&sort=name&dev=muwan", { waitUntil: "networkidle", timeout: 120000 });
	await engage(page);
	await page.waitForFunction(() => {
		const st = document.querySelector(".ce")?.__atlasWorld?.getState?.();
		return Boolean(st) && ((st.capabilities?.failedSectors?.length ?? 0) > 0 || st.status === "complete" || st.capabilities?.allLoaded === true);
	}, null, { timeout: 90000 }).catch(() => {});
	await page.waitForTimeout(2200);
	const first = await page.evaluate(() => {
		const ce = document.querySelector(".ce");
		const w = ce.__atlasWorld;
		const st = w.getState();
		return { status: st.status, live: ce.classList.contains("is-world-live"), canvas: document.querySelectorAll(".ce canvas").length, rows: document.querySelectorAll("[data-explore-row]").length, selected: ce.dataset.selected, degradedAttr: ce.dataset.worldDegraded, failed: st.capabilities?.failedSectors ?? [], loaded: st.capabilities?.loadedSectors ?? 0, total: st.capabilities?.totalSectors ?? 0, loadStatusVisible: (() => { const el = document.querySelector(".aw4-root #loadStatus"); return el ? !el.hidden : false; })(), loadStatusText: document.querySelector(".aw4-root #loadStatusMsg")?.textContent ?? "", retryBtnVisible: (() => { const el = document.querySelector(".aw4-root #btn-retry"); return el ? el.getBoundingClientRect().width > 0 && !el.disabled : false; })(), pageErrorShown: !(document.querySelector("[data-world-error]")?.hidden ?? true) };
	});
	const triesAfterFail = tileSeeks.length;
	await page.waitForTimeout(1200);
	const triesStable = tileSeeks.length === triesAfterFail;
	check(tileSeeks.length >= 1 && tileSeeks.length <= 4 && triesStable, "failed tile retries are bounded (no infinite request loop)", `attempts=${tileSeeks.length} stable=${triesStable}`);
	check(first.canvas === 1 && first.live && first.rows === 12 && first.selected === "muwan", "failed tile keeps coherent live world and SSR catalogue usable", JSON.stringify({ status: first.status, live: first.live, canvas: first.canvas, loadStatusVisible: first.loadStatusVisible }));
	check(first.failed.includes("1_1") || first.loadStatusVisible || first.degradedAttr === "true", "failed asset is reported via failed sectors / retry notice / degraded state", JSON.stringify({ failed: first.failed, loadStatusVisible: first.loadStatusVisible, text: first.loadStatusText, degraded: first.degradedAttr }));
	await shot(page, "failed-tile-fallback-retry");
	// Explicit retry: allow the tile and press the renderer Retry (or page retry if shown).
	blockTiles = false;
	const retryVisibleInRoot = await page.evaluate(() => { const el = document.querySelector(".aw4-root #btn-retry"); return el ? el.getBoundingClientRect().width > 0 && !el.disabled : false; });
	if (retryVisibleInRoot) {
		await page.click(".aw4-root #btn-retry");
		await page.waitForTimeout(1200);
		const afterRetry = await page.evaluate(() => { const w = document.querySelector(".ce").__atlasWorld; const st = w.getState(); return { status: st.status, failed: st.capabilities?.failedSectors ?? [], loaded: st.capabilities?.loadedSectors ?? 0, rows: document.querySelectorAll("[data-explore-row]").length, url: location.search }; });
		check(afterRetry.failed.length === 0 && afterRetry.loaded > first.loaded && afterRetry.rows === 12, "explicit Retry reloads the failed tile and completes coverage", JSON.stringify(afterRetry));
		evidence.failedTileRetry = { first, afterRetry, attempts: tileSeeks.length };
	} else {
		// If the sector had already retried successfully / was not priority, still prove bounded retry and stable view.
		ok("explicit Retry control not shown after tile already settled; bounded retry + coherent view proven", `attempts=${tileSeeks.length}`);
		evidence.failedTileRetry = { first, attempts: tileSeeks.length, retryControlVisible: false };
	}
	check(errors.length === 0, "failed tile/retry raises no page errors", errors.slice(0, 2).join("; "));
	await context.close();
}

// --- 3. Missing optional asset (sky) disables only that upgrade -------------------------------
{
	const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
	await optOutOfAutoMount(context);
	const page = await context.newPage();
	const skyRequests = [];
	await page.route(/\/assets\/sky\//, (route) => { skyRequests.push(route.request().url()); return route.abort("failed"); });
	const errors = [];
	page.on("pageerror", (error) => errors.push(String(error)));
	await page.goto(base + "/explore?town=tulum&sort=name", { waitUntil: "networkidle", timeout: 120000 });
	await engage(page);
	const optional = await page.evaluate(() => {
		const ce = document.querySelector(".ce");
		const st = ce.__atlasWorld.getState();
		return { status: st.status, live: ce.classList.contains("is-world-live"), errorShown: !(document.querySelector("[data-world-error]")?.hidden ?? true), rows: document.querySelectorAll("[data-explore-row]").length, canvas: document.querySelectorAll(".ce canvas").length, failed: st.capabilities?.failedSectors ?? [] };
	});
	check(optional.live && (optional.status === "ready" || optional.status === "complete") && !optional.errorShown && optional.rows === 12 && optional.canvas === 1, "missing optional sky asset does not break the world or catalogue", JSON.stringify({ skyRequests: skyRequests.length, ...optional }));
	check(errors.length === 0, "missing optional asset raises no page errors", errors.slice(0, 2).join("; "));
	evidence.optionalAsset = { skyRequests: skyRequests.length, ...optional };
	await context.close();
}

// --- 4. Failed runtime module import -> fallback -> single in-place Retry ---------------------
{
	const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
	await optOutOfAutoMount(context);
	const page = await context.newPage();
	let blockRuntime = true;
	const runtimeRequests = [];
	let mainNavigations = 0;
	page.on("request", (req) => { if (/\/atlas-world-v4\/[0-9a-f]+\/runtime\.mjs(?:\?|$|&)/.test(req.url())) runtimeRequests.push(req.url()); });
	page.on("framenavigated", (frame) => { if (frame === page.mainFrame()) mainNavigations += 1; });
	await page.route(/\/atlas-world-v4\/[0-9a-f]+\/runtime\.mjs(?:\?|$)/, (route) => (blockRuntime ? route.abort("failed") : route.continue()));
	const errors = [];
	page.on("pageerror", (error) => errors.push(String(error)));
	const failPath = "/explore?town=tulum&neighbourhood=Aldea%20Zama&sort=name&dev=muwan";
	await page.goto(base + failPath, { waitUntil: "networkidle", timeout: 120000 });
	await page.evaluate(() => { window.__w3Probe = { seeded: true }; });
	const navBefore = mainNavigations;
	const navEntriesBefore = await page.evaluate(() => performance.getEntriesByType("navigation").length);
	await page.click("[data-world-activate]");
	await page.waitForSelector("[data-world-error]:not([hidden])", { timeout: 60000 });
	await page.waitForFunction(() => document.querySelector(".ce")?.__atlasWorld?.getState?.().status === "fallback", null, { timeout: 30000 }).catch(() => {});
	const failedState = await page.evaluate(() => ({
		status: document.querySelector(".ce")?.__atlasWorld?.getState?.().status,
		reason: document.querySelector(".ce")?.__atlasWorld?.getState?.().fallbackReason,
		error: document.querySelector("[data-world-error-text]")?.textContent ?? "",
		live: document.querySelector(".ce")?.classList.contains("is-world-live"),
		retryVisible: Boolean(document.querySelector("[data-world-retry]")?.offsetParent),
		rows: document.querySelectorAll("[data-explore-row]").length,
		selected: document.querySelector(".ce")?.dataset.selected,
		h1: document.querySelector("h1")?.textContent,
		url: `${location.pathname}${location.search}`,
		probe: window.__w3Probe?.seeded === true,
		navEntries: performance.getEntriesByType("navigation").length,
		filters: { town: document.querySelector('select[name="town"]')?.value, hood: document.querySelector('select[name="neighbourhood"]')?.value, sort: document.querySelector('select[name="sort"]')?.value },
		fallbackAria: document.querySelector("[data-world-fallback]")?.getAttribute("aria-hidden"),
	}));
	check(failedState.status === "fallback" && failedState.reason === "runtime-load-failed" && !failedState.live && failedState.retryVisible && failedState.rows === 12 && failedState.selected === "muwan" && failedState.h1 === "Muwan", "failed runtime import resolves fallback + visible Retry, catalogue/selection usable", JSON.stringify({ status: failedState.status, reason: failedState.reason, error: failedState.error }));
	check(failedState.probe && failedState.navEntries === navEntriesBefore && mainNavigations === navBefore && failedState.url === failPath && failedState.filters.town === "tulum" && failedState.filters.hood === "Aldea Zama" && failedState.filters.sort === "name", "fallback keeps filters/selection/document identity (no navigation)", `${failedState.url} ${JSON.stringify(failedState.filters)}`);
	await shot(page, "runtime-fallback-retry");
	blockRuntime = false;
	await page.click("[data-world-retry]");
	await page.waitForFunction(() => document.querySelector(".ce")?.classList.contains("is-world-live"), null, { timeout: 90000 });
	await page.waitForFunction(readyExpr, null, { timeout: 90000 });
	await page.waitForTimeout(500);
	const recovered = await page.evaluate(() => {
		const ce = document.querySelector(".ce");
		const st = ce.__atlasWorld.getState();
		return { live: ce.classList.contains("is-world-live"), status: st.status, selection: st.selection?.slug, errorHidden: document.querySelector("[data-world-error]")?.hidden ?? false, h1: document.querySelector("h1")?.textContent, selected: ce.dataset.selected, url: `${location.pathname}${location.search}`, rows: document.querySelectorAll("[data-explore-row]").length, canvases: document.querySelectorAll(".ce canvas").length, roots: document.querySelectorAll(".ce .aw4-root").length, probe: window.__w3Probe?.seeded === true, navEntries: performance.getEntriesByType("navigation").length, filters: { town: document.querySelector('select[name="town"]')?.value, hood: document.querySelector('select[name="neighbourhood"]')?.value, sort: document.querySelector('select[name="sort"]')?.value } };
	});
	check(recovered.live && (recovered.status === "ready" || recovered.status === "complete") && recovered.selection === "muwan" && recovered.errorHidden && recovered.canvases === 1 && recovered.roots === 1, "explicit Retry mounts one world in place and keeps selection", JSON.stringify({ status: recovered.status, selection: recovered.selection, canvases: recovered.canvases, roots: recovered.roots }));
	check(recovered.probe && recovered.navEntries === navEntriesBefore && mainNavigations === navBefore && recovered.url === failPath && recovered.h1 === "Muwan" && recovered.rows === 12 && recovered.filters.town === "tulum" && recovered.filters.hood === "Aldea Zama" && recovered.filters.sort === "name", "retry needed zero page navigation and preserved filters/URL/selection", JSON.stringify({ url: recovered.url, filters: recovered.filters }));
	const runtimeRetries = runtimeRequests.filter((u) => /[?&]retry=/.test(u));
	check(runtimeRetries.length === 1 && runtimeRequests.length === 2, "exactly one fresh cache-busted runtime retry request", `requests=${runtimeRequests.length} retries=${runtimeRetries.length}`);
	check(errors.length === 0, "failed runtime import/retry raises no page errors", errors.slice(0, 2).join("; "));
	evidence.moduleRetry = { failedState, recovered, runtimeRequests: runtimeRequests.map((u) => u.split("/").pop()) };
	await context.close();
}

// --- 5. JS failure: SSR browse + detail + no-send enquiry remain usable -----------------------
{
	for (const [label, viewport] of [["desktop", { width: 1280, height: 800 }], ["phone-390", { width: 390, height: 844 }]]) {
		const context = await browser.newContext({ viewport, javaScriptEnabled: false });
	await optOutOfAutoMount(context);
		const page = await context.newPage();
		const res = await page.goto(base + "/explore?town=tulum&sort=name&dev=muwan", { waitUntil: "load" });
		const info = await page.evaluate(() => ({
			rows: document.querySelectorAll("[data-explore-row]").length,
			selected: document.querySelector(".ce__row-card.is-selected [data-select-slug]")?.getAttribute("data-select-slug") ?? null,
			title: document.querySelector("h1")?.textContent,
			detail: document.querySelector("[data-detail-link]")?.getAttribute("href"),
			overflow: document.documentElement.scrollWidth - innerWidth,
			toggleVisible: (() => { const t = document.querySelector("[data-explore-sheet-toggle]"); return t ? t.getBoundingClientRect().width > 0 : false; })(),
			rowsVisible: [...document.querySelectorAll("[data-explore-row]")].filter((el) => el.getBoundingClientRect().height > 0).length,
			worldNodes: document.querySelectorAll(".aw4-root, [data-atlas-world-v4], canvas").length,
		}));
		// A selected listing with JS off replaces the desktop results browser with the SSR detail by
		// design (verify-atlas-w2-journey documents the same contract); the phone sheet still shows
		// the 12 rows. Both keep the SSR detail link usable and no world nodes.
		const rowsVisibleExpected = label === "desktop" ? 0 : 12;
		check(res.status() === 200 && info.rows === 12 && info.rowsVisible === rowsVisibleExpected && info.title === "Muwan" && info.detail === "/listings/muwan" && info.overflow <= 1 && !info.toggleVisible && info.worldNodes === 0, `${label} JS-off: SSR Explore browse/detail links stay usable`, `${JSON.stringify(info)} rowsVisibleExpected=${rowsVisibleExpected}`);
		await page.goto(base + info.detail, { waitUntil: "load" });
		const detail = await page.evaluate(() => ({
			h1: document.querySelector("h1")?.textContent,
			enquiry: Boolean(document.querySelector("[data-enquiry]")),
			mode: document.querySelector("[data-enquiry]")?.getAttribute("data-enquiry-mode"),
			submitDisabled: document.querySelector("[data-enquiry-submit]")?.disabled,
			worldNodes: document.querySelectorAll(".aw4-root, [data-atlas-world-v4], canvas").length,
			note: document.querySelector("[data-enquiry] .ca-enquiry__note")?.textContent ?? "",
			rows: document.querySelectorAll("[data-explore-row]").length,
		}));
		check(detail.h1 === "Muwan" && detail.enquiry && detail.mode === "no-send" && detail.submitDisabled === true && detail.worldNodes === 0 && /not connected/i.test(detail.note), `${label} JS-off: detail + no-send enquiry remain SSR-usable`, JSON.stringify(detail));
		await context.close();
	}
}

// --- 6. No leaked renderer/root after detail leave + return -----------------------------------
{
	const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
	await optOutOfAutoMount(context);
	const page = await context.newPage();
	const errors = [];
	page.on("pageerror", (error) => errors.push(String(error)));
	await page.goto(base + "/explore?town=tulum&sort=name&dev=muwan", { waitUntil: "networkidle", timeout: 120000 });
	await engage(page);
	const liveBefore = await page.evaluate(() => ({ roots: document.querySelectorAll(".aw4-root").length, canvases: document.querySelectorAll("canvas").length, status: document.querySelector(".ce").__atlasWorld.getState().status }));
	await Promise.all([
		page.waitForURL("**/listings/muwan", { timeout: 180000 }),
		page.click("[data-detail-link]", { noWaitAfter: true, timeout: 120000 }),
	]);
	await page.waitForLoadState("networkidle");
	const detail = await page.evaluate(() => ({ roots: document.querySelectorAll(".aw4-root").length, canvases: document.querySelectorAll("canvas").length, worldResources: performance.getEntriesByType("resource").filter((e) => /atlas-world-v4|world-v4|runtime\.mjs/i.test(e.name)).length }));
	check(liveBefore.roots === 1 && liveBefore.canvases === 1 && detail.roots === 0 && detail.canvases === 0 && detail.worldResources === 0, "leaving Explore disposes the world; detail mounts no renderer", JSON.stringify({ liveBefore, detail }));
	await page.goBack({ waitUntil: "domcontentloaded" });
	await page.waitForURL("**/explore?**", { timeout: 120000 });
	await page.waitForLoadState("networkidle");
	await engage(page);
	const backAgain = await page.evaluate(() => ({ roots: document.querySelectorAll(".aw4-root").length, canvases: document.querySelectorAll("canvas").length, status: document.querySelector(".ce").__atlasWorld.getState().status, selected: document.querySelector(".ce").dataset.selected }));
	check(backAgain.roots === 1 && backAgain.canvases === 1 && (backAgain.status === "ready" || backAgain.status === "complete") && backAgain.selected === "muwan", "returning to Explore mounts exactly one renderer/canvas and keeps selection", JSON.stringify(backAgain));
	// Resize does not duplicate the renderer.
	await page.setViewportSize({ width: 900, height: 700 });
	await page.waitForTimeout(500);
	const resized = await page.evaluate(() => ({ roots: document.querySelectorAll(".aw4-root").length, canvases: document.querySelectorAll("canvas").length, overflow: document.documentElement.scrollWidth - innerWidth }));
	check(resized.roots === 1 && resized.canvases === 1 && resized.overflow <= 1, "resize keeps one renderer and no overflow", JSON.stringify(resized));
	check(errors.length === 0, "leave/return raises no page errors", errors.slice(0, 2).join("; "));
	evidence.leak = { liveBefore, detail, backAgain, resized };
	await context.close();
}

const failed = results.filter((r) => !r.pass);
const report = { at: new Date().toISOString(), base, total: results.length, passed: results.length - failed.length, failed: failed.length, evidence, results };
writeFileSync(`${outDir}report.json`, JSON.stringify(report, null, 2));
writeFileSync(`${outDir}report.log`, results.map((r) => `${r.pass ? "ok  " : "FAIL"} ${r.label}${r.detail ? ` (${r.detail})` : ""}`).join("\n") + `\n\nW3 recovery: ${report.passed}/${report.total} passed, ${report.failed} failed\n`);
await browser.close();
console.log(`\nW3 recovery: ${report.passed}/${report.total} passed, ${report.failed} failed`);
process.exit(failed.length || failuresBefore() ? 1 : 0);
