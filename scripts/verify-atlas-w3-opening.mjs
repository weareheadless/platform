#!/usr/bin/env node
/**
 * W3 real-time opening / interruption / redirect / reduced-motion / hidden-tab /
 * stall proof in Chromium (headless + SwiftShader software diagnostic).
 *
 * Each recording context starts before navigation, records the complete real-time
 * visit (navigation → engagement → world boot → opening → rest) as WebM, and samples
 * the live camera/opening state on animation frames without awaiting screenshots in
 * the loop. Evidence is written under docs/evidence/atlas-website-readiness/w3/opening/.
 */
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync, existsSync, statSync } from "node:fs";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const base = (process.argv.find((arg) => /^https?:\/\//.test(arg)) ?? "http://127.0.0.1:4348").replace(/\/$/, "");
const evidenceRoot = (process.env.ATLAS_EVIDENCE_ROOT ?? new URL("../docs/evidence/atlas-website-readiness/w3/", import.meta.url).pathname).replace(/\/$/, "");
const outDir = `${evidenceRoot}/opening/`;
const videoDir = `${outDir}recordings/`;
const shotDir = `${outDir}screenshots/`;
mkdirSync(videoDir, { recursive: true });
mkdirSync(shotDir, { recursive: true });
const results = [];
const evidence = {};
const ok = (label, detail = "") => { results.push({ label, pass: true, detail }); console.log(`ok   ${label}${detail ? ` (${detail})` : ""}`); };
const fail = (label, detail = "") => { results.push({ label, pass: false, detail }); console.log(`FAIL ${label}${detail ? ` — ${detail}` : ""}`); };
const check = (cond, label, detail = "") => (cond ? ok(label, detail) : fail(label, detail));
async function shot(page, name) {
	try { await page.screenshot({ path: `${shotDir}${name}.png`, timeout: 120000 }); } catch { /* best effort still */ }
}
const browser = await chromium.launch({ args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader"] });
const failuresBefore = () => results.filter((r) => !r.pass).length;

const START_PATH = "/explore?town=tulum&sort=name";
const READY = () => { const w = document.querySelector(".ce")?.__atlasWorld; const st = w?.getState?.(); return Boolean(w) && (st?.status === "ready" || st?.status === "complete"); };
const ACTIVE = () => { const op = document.querySelector(".ce")?.__atlasWorld?.getOpening?.(); return Boolean(op) && op.active === true; };
const DONE = () => { const w = document.querySelector(".ce")?.__atlasWorld; const op = w?.getOpening?.(); const st = w?.getState?.(); return Boolean(w) && (!op || op.active === false) && (st?.status === "ready" || st?.status === "complete"); };

async function startTelemetry(page) {
	await page.evaluate(() => {
		if (window.__w3Tel?.timer) clearInterval(window.__w3Tel.timer);
		const tel = (window.__w3Tel = { samples: [], startedAt: performance.now() });
		const tick = () => {
			const ce = document.querySelector(".ce");
			const w = ce?.__atlasWorld;
			const cam = w?.getCamera?.();
			const op = w?.getOpening?.();
			const st = w?.getState?.();
			tel.samples.push({
				t: Math.round(performance.now() - tel.startedAt),
				pose: cam?.pose ? { x: cam.pose.x, y: cam.pose.y, z: cam.pose.z, headingDeg: cam.pose.headingDeg, pitchDeg: cam.pose.pitchDeg } : null,
				op: op ? { active: !!op.active, phase: op.phase ?? null, elapsedS: op.elapsedS ?? null, progress: op.progress ?? null, durationS: op.durationS ?? null, waiting: !!op.waitingForScenery, held: !!op.held, heldReason: op.heldReason ?? null, interruptedBy: op.interruptedBy ?? null, pinsVisible: !!op.pinsVisible, pinProgress: op.pinProgress ?? 0, redirects: op.redirects ?? 0, paused: !!op.paused, preRoll: !!op.preRoll, preRollReason: op.preRollReason ?? null, holdCapS: op.holdCapS ?? null } : null,
				status: st?.status ?? null,
			});
		};
		tel.timer = setInterval(tick, 50);
		tick();
		// The 50 ms interval is throttled hard under software GL (a 16 s shot can yield six
		// samples) and the pins only rise while the camera is inside the low-altitude band, so a
		// sampled run can miss the rise entirely. The pin layer's own `show` class is toggled on
		// every rendered frame from the opening's pinProgress, and a MutationObserver delivers
		// each toggle, so record the product state at the moment the layer was shown or hidden.
		const pinLayer = (tel.pinLayer = []);
		const onPinRecords = (records) => {
			for (const r of records) {
				if (r.type !== "attributes" || !r.target || r.target.id !== "openingPins") continue;
				const world = document.querySelector(".ce")?.__atlasWorld;
				const opening = world?.getOpening?.() ?? null;
				pinLayer.push({
					t: Math.round(performance.now() - tel.startedAt),
					show: r.target.classList.contains("show"),
					active: !!opening?.active,
					pinProgress: opening?.pinProgress ?? 0,
					pinsVisible: !!opening?.pinsVisible,
					elapsedS: opening?.elapsedS ?? null,
				});
			}
		};
		const obs = new MutationObserver(onPinRecords);
		obs.observe(document.documentElement, { attributes: true, attributeFilter: ["class"], subtree: true });
		tel.pinFlush = () => onPinRecords(obs.takeRecords());
		tel.obs = obs;
	});
}
async function readTelemetry(page, extra = {}) {
	return page.evaluate((extraObj) => {
		const tel = window.__w3Tel;
		if (tel?.timer) { clearInterval(tel.timer); tel.timer = 0; }
		try { tel?.pinFlush?.(); } catch { /* ignore */ }
		try { tel?.obs?.disconnect(); } catch { /* ignore */ }
		const ce = document.querySelector(".ce");
		const w = ce?.__atlasWorld;
		const pins = document.getElementById("openingPins");
		let payload = null;
		try { payload = JSON.parse(document.querySelector("[data-explore-payload]")?.textContent ?? "null"); } catch { /* ignore */ }
		const realPins = payload?.worldListings ? payload.worldListings.filter((l) => !l.outsideWorld && typeof l.lat === "number" && Number.isFinite(l.lat) && typeof l.lng === "number" && Number.isFinite(l.lng)).length : null;
		return {
			samples: tel?.samples ?? [],
			events: (ce?.__atlasExploreLog ?? []).map((e) => e.type),
			eventLog: (ce?.__atlasExploreLog ?? []).map((e) => ({ type: e.type, phase: e.phase ?? null, reason: e.reason ?? null, toView: e.toView ?? null, durationS: e.durationS ?? null })),
			pageLog: ce?.__atlasExploreLog ?? [],
			finalOpening: w?.getOpening?.() ?? null,
			finalState: w?.getState?.() ?? null,
			url: `${location.pathname}${location.search}`,
			selected: ce?.dataset.selected ?? null,
			rows: document.querySelectorAll("[data-explore-row]").length,
			pinsDom: pins ? pins.children.length : 0,
			pinsReal: realPins,
			pinLayer: tel?.pinLayer ?? [],
			extras: extraObj,
		};
	}, extra);
}
function analyze(tel, opts = {}) {
	const samples = tel.samples.filter((s) => s.pose);
	const active = samples.filter((s) => s.op?.active);
	// Pre-roll is the intentional broader-view hold while scenery loads before the shot starts
	// (it can last up to the runtime's hold cap under software GL). Measure the shot itself from
	// the samples after pre-roll; the end state and early/late click timings use elapsedS.
	const travel = active.filter((s) => s.op.preRoll !== true);
	const first = travel[0] ?? null;
	const last = travel[travel.length - 1] ?? null;
	const phases = [...new Set(active.map((s) => s.op.phase).filter(Boolean))];
	let maxStep = 0;
	let sumStep = 0;
	let stepCount = 0;
	let maxStationaryMs = 0;
	let stationaryStart = null;
	let maxSpeed = 0;
	let maxElapsedFreezeMs = 0;
	let freezeStart = null;
	let elapsedRegressions = 0;
	for (let i = 1; i < travel.length; i += 1) {
		const a = travel[i - 1], b = travel[i];
		const dt = Math.max(1, b.t - a.t);
		const d = Math.hypot(b.pose.x - a.pose.x, b.pose.y - a.pose.y, b.pose.z - a.pose.z);
		if (d > maxStep) maxStep = d;
		if (d / (dt / 1000) > maxSpeed) maxSpeed = d / (dt / 1000);
		sumStep += d;
		stepCount += 1;
		if (d < 0.02) {
			if (stationaryStart === null) stationaryStart = a.t;
			maxStationaryMs = Math.max(maxStationaryMs, b.t - stationaryStart);
		} else stationaryStart = null;
		const ea = a.op.elapsedS ?? 0, eb = b.op.elapsedS ?? 0;
		if (eb < ea - 0.001) elapsedRegressions += 1;
		if (Math.abs(eb - ea) < 0.001) {
			if (freezeStart === null) freezeStart = a.t;
			maxElapsedFreezeMs = Math.max(maxElapsedFreezeMs, b.t - freezeStart);
		} else freezeStart = null;
	}
	const endT = last ? last.t : null;
	const after = endT !== null ? samples.filter((s) => s.t > endT + 350) : [];
	const driftAfterEnd = last && after.length ? Math.max(...after.map((s) => Math.hypot(s.pose.x - last.pose.x, s.pose.y - last.pose.y, s.pose.z - last.pose.z))) : null;
	// elapsedS is the runtime's own shot clock (monotonic through a redirect); the wall sampler
	// span on software GL includes pre-roll and frame-block time.
	const activeDurationS = first && last ? Math.max(0, (last.op.elapsedS ?? 0) - (first.op.elapsedS ?? 0)) : 0;
	const openingDurationS = activeDurationS;
	const pinsBySampler = active.some((s) => s.op.pinsVisible || s.op.pinProgress > 0);
	// The observer sees the layer's own `show` toggle, which is computed from the same
	// pinProgress on every rendered frame, so a throttled sampler gap cannot hide the rise.
	const pinLayer = tel.pinLayer ?? [];
	const pinLayerSeen = pinLayer.some((r) => r.show && r.active && r.pinProgress > 0);
	const pinsSeen = pinsBySampler || pinLayerSeen;
	const phasesHas = (p) => phases.includes(p);
	return {
		sampleCount: samples.length,
		activeSamples: travel.length,
		activeDurationS: Math.round(activeDurationS * 100) / 100,
		maxStep,
		avgStep: stepCount ? sumStep / stepCount : 0,
		maxStationaryMs: Math.round(maxStationaryMs),
		maxSpeed: Math.round(maxSpeed),
		maxElapsedFreezeMs: Math.round(maxElapsedFreezeMs),
		elapsedRegressions,
		phases,
		phasesHas,
		driftAfterEnd,
		afterSamples: after.length,
		pinsSeen,
		pinsBySampler,
		pinLayerSeen,
		pinLayerRecords: pinLayer.length,
		pinLayerShown: pinLayer.filter((r) => r.show).length,
		sawPausedDuringHidden: active.some((s) => s.op.paused === true),
		sawWaiting: active.some((s) => s.op.waiting),
		waitingSamples: active.filter((s) => s.op.waiting).length,
		sawHeld: active.some((s) => s.op.held),
		maxRedirects: Math.max(0, ...active.map((s) => s.op.redirects ?? 0), tel.finalOpening?.redirects ?? 0),
		firstActiveT: first?.t ?? null,
		lastActiveT: last?.t ?? null,
	};
}
function eventPhases(tel) {
	return [...new Set((tel.eventLog ?? []).filter((e) => e.type === "opening-phase" && e.phase).map((e) => e.phase))];
}
function describeEvents(tel) {
	return (tel.eventLog ?? []).filter((e) => String(e.type).startsWith("opening") || e.type === "viewchange").map((e) => `${e.type}${e.phase ? `:${e.phase}` : ""}${e.reason ? `:${e.reason}` : ""}`);
}
async function newRecordedContext(name, viewport, extra = {}) {
	const context = await browser.newContext({ viewport, recordVideo: { dir: videoDir, size: viewport }, ...extra });
	// HEAD auto-mounts the world for a normal visitor; this lane drives the press-to-engage path,
	// so keep the idle auto-mount from starting. Save-data is not used here because the runtime
	// honestly treats it as a low-power/reduced-motion visit, which skips the opening this lane
	// measures. The explicit button still mounts the world normally.
	await context.addInitScript(() => {
		try {
			Object.defineProperty(window, "requestIdleCallback", { configurable: true, value: () => 0 });
			Object.defineProperty(window, "cancelIdleCallback", { configurable: true, value: () => {} });
		} catch { /* ignore */ }
	});
	const page = await context.newPage();
	page.__videoName = name;
	return { context, page };
}
async function finishContext(context, page, name) {
	const video = page.video();
	await context.close();
	let file = `${videoDir}${name}.webm`;
	try {
		if (video) {
			await video.saveAs(file);
			const savedPath = await video.path().catch(() => null);
			if (savedPath && existsSync(savedPath) && savedPath !== file) {
				// keep the named copy; Playwright may place the original under a temp path
			}
		}
	} catch (error) {
		console.log(`WARN video save ${name}: ${error?.message ?? error}`);
	}
	const exists = existsSync(file);
	const bytes = exists ? statSync(file).size : 0;
	evidence.recordings = evidence.recordings ?? {};
	evidence.recordings[name] = { file: `recordings/${name}.webm`, bytes };
	return { file: exists ? `recordings/${name}.webm` : null, bytes };
}

// --- 1. Desktop full real-time shot ---------------------------------------------------------
{
	const { context, page } = await newRecordedContext("desktop-opening-full", { width: 1280, height: 800 });
	const errors = [];
	page.on("pageerror", (e) => errors.push(String(e)));
	await page.goto(base + START_PATH, { waitUntil: "networkidle", timeout: 120000 });
	// Content usable immediately before engaging the world.
	const pre = await page.evaluate(() => ({ rows: document.querySelectorAll("[data-explore-row]").length, title: document.querySelector("h1")?.textContent, worldNodes: document.querySelectorAll(".aw4-root, canvas").length }));
	check(pre.rows === 12 && pre.title === "Tulum" && pre.worldNodes === 0, "desktop: SSR catalogue usable before world engagement (no world nodes)", JSON.stringify(pre));
	await startTelemetry(page);
	await page.click("[data-world-activate]");
	await page.waitForFunction(ACTIVE, null, { timeout: 60000, polling: 50 });
	await page.waitForFunction(DONE, null, { timeout: 120000, polling: 50 });
	await page.waitForTimeout(1400);
	const settledA = await page.evaluate(() => document.querySelector(".ce").__atlasWorld.getCamera()?.pose);
	await page.waitForTimeout(1600);
	const settledB = await page.evaluate(() => document.querySelector(".ce").__atlasWorld.getCamera()?.pose);
	const settleDrift = settledA && settledB ? Math.hypot(settledB.x - settledA.x, settledB.y - settledA.y, settledB.z - settledA.z, settledB.headingDeg - settledA.headingDeg, settledB.pitchDeg - settledA.pitchDeg) : null;
	const tel = await readTelemetry(page);
	const video = await finishContext(context, page, "desktop-opening-full");
	const a = analyze(tel);
	const ep = eventPhases(tel);
	const pins = await Promise.resolve({ dom: tel.pinsDom, real: tel.pinsReal });
	check(Boolean(video.file) && video.bytes > 50000, "desktop: complete real-time WebM recorded from navigation", JSON.stringify(video));
	const desktopFinish = ep.includes("finish") || (tel.finalOpening?.active === false && tel.finalOpening?.phase === "end");
	const desktopPlanned = tel.finalOpening?.durationS ?? 0;
	check(tel.events.includes("opening-start") && tel.events.includes("opening-end") && ["descent", "hold"].every((ph) => ep.includes(ph)) && desktopFinish, "desktop: opening-start → descent/hold/finish → opening-end observed (finish phase or finite end; 60 fps phase contract in test-atlas-world-v4-opening)", JSON.stringify({ eventPhases: ep, finish: desktopFinish, events: describeEvents(tel) }));
	check(desktopPlanned >= 11 && desktopPlanned <= 13 && a.activeSamples > 0 && a.activeDurationS > 0 && a.activeDurationS <= desktopPlanned + 2, "desktop: one continuous opening is bounded (~12 s) and finite", `${a.activeDurationS}s sampled active over ${a.activeSamples} frames; planned=${desktopPlanned}s`);
	check(a.maxElapsedFreezeMs < 2500 && a.elapsedRegressions === 0, "desktop: opening clock advances with no interior pause (software frame sampling)", JSON.stringify({ maxElapsedFreezeMs: a.maxElapsedFreezeMs, elapsedRegressions: a.elapsedRegressions, activeSamples: a.activeSamples }));
	check(settleDrift !== null && settleDrift < 0.01 && tel.finalOpening?.active === false, "desktop: finite end, camera stays at rest with no idle loop", JSON.stringify({ settleDrift, restA: settledA, restB: settledB }));
	check(tel.pinsDom === tel.pinsReal && tel.pinsDom > 0 && a.pinsSeen, "desktop: real-coordinate opening pins only (count matches in-extent coordinate-bearing listings), rise during shot", JSON.stringify({ ...pins, pinsBySampler: a.pinsBySampler, pinLayerSeen: a.pinLayerSeen, pinLayerShown: a.pinLayerShown, pinLayerRecords: a.pinLayerRecords }));
	check(errors.length === 0, "desktop full shot raises no page errors", errors.slice(0, 2).join("; "));
	await shot(page, "desktop-opening-end");
	evidence.desktopFull = { ...a, eventPhases: ep, events: tel.events, eventLog: tel.eventLog, settleDrift, pins, video, url: tel.url, selected: tel.selected };
	await context.close();
}

// --- 2. Phone 390 px full real-time shot ----------------------------------------------------
{
	const { context, page } = await newRecordedContext("phone-390-opening-full", { width: 390, height: 844 }, { hasTouch: true });
	const errors = [];
	page.on("pageerror", (e) => errors.push(String(e)));
	await page.goto(base + START_PATH, { waitUntil: "networkidle", timeout: 120000 });
	await startTelemetry(page);
	await page.click("[data-world-activate]");
	await page.waitForFunction(ACTIVE, null, { timeout: 60000, polling: 50 });
	await page.waitForFunction(DONE, null, { timeout: 120000, polling: 50 });
	await page.waitForTimeout(1400);
	const settledA = await page.evaluate(() => document.querySelector(".ce").__atlasWorld.getCamera()?.pose);
	await page.waitForTimeout(1600);
	const settledB = await page.evaluate(() => document.querySelector(".ce").__atlasWorld.getCamera()?.pose);
	const settleDrift = settledA && settledB ? Math.hypot(settledB.x - settledA.x, settledB.y - settledA.y, settledB.z - settledA.z, settledB.headingDeg - settledA.headingDeg, settledB.pitchDeg - settledA.pitchDeg) : null;
	const tel = await readTelemetry(page);
	const video = await finishContext(context, page, "phone-390-opening-full");
	const a = analyze(tel);
	const ep = eventPhases(tel);
	check(Boolean(video.file) && video.bytes > 40000, "390px: complete real-time WebM recorded from navigation", JSON.stringify(video));
	const phoneFinish = ep.includes("finish") || (tel.finalOpening?.active === false && tel.finalOpening?.phase === "end");
	const phonePlanned = tel.finalOpening?.durationS ?? 0;
	check(tel.events.includes("opening-start") && tel.events.includes("opening-end") && ["descent", "hold"].every((ph) => ep.includes(ph)) && phoneFinish, "390px: opening-start → descent/hold/finish → opening-end observed (finish phase or finite end; 60 fps phase contract in test-atlas-world-v4-opening)", JSON.stringify({ eventPhases: ep, finish: phoneFinish, events: describeEvents(tel) }));
	check(phonePlanned >= 11 && phonePlanned <= 13 && a.activeSamples > 0 && a.activeDurationS > 0 && a.activeDurationS <= phonePlanned + 2, "390px: one continuous opening is bounded (~12 s) and finite", `${a.activeDurationS}s sampled active over ${a.activeSamples} frames; planned=${phonePlanned}s`);
	check(a.maxElapsedFreezeMs < 2500 && a.elapsedRegressions === 0, "390px: opening clock advances with no interior pause (software frame sampling)", JSON.stringify({ maxElapsedFreezeMs: a.maxElapsedFreezeMs, elapsedRegressions: a.elapsedRegressions, activeSamples: a.activeSamples }));
	check(settleDrift !== null && settleDrift < 0.01 && tel.finalOpening?.active === false, "390px: finite end, camera stays at rest with no idle loop", JSON.stringify({ settleDrift, restA: settledA, restB: settledB }));
	check(tel.pinsDom === tel.pinsReal && tel.pinsDom > 0, "390px: opening pins match real-coordinate listings only", JSON.stringify({ dom: tel.pinsDom, real: tel.pinsReal }));
	check(errors.length === 0, "390px full shot raises no page errors", errors.slice(0, 2).join("; "));
	await shot(page, "phone-opening-end");
	evidence.phoneFull = { ...a, eventPhases: ep, events: tel.events, eventLog: tel.eventLog, settleDrift, pins: { dom: tel.pinsDom, real: tel.pinsReal }, video, url: tel.url };
	await context.close();
}

// --- 3. Warm revisit still plays the full opening (390 px, short clip + telemetry) -----------
{
	const { context, page } = await newRecordedContext("phone-390-warm-opening", { width: 390, height: 844 }, { hasTouch: true });
	const errors = [];
	page.on("pageerror", (e) => errors.push(String(e)));
	await page.goto(base + START_PATH, { waitUntil: "networkidle", timeout: 120000 });
	await page.click("[data-world-activate]");
	await page.waitForFunction(ACTIVE, null, { timeout: 60000, polling: 50 });
	await page.evaluate(() => document.querySelector(".ce").__atlasWorld.skipOpening());
	await page.waitForTimeout(300);
	// Leave and revisit the same URL in the same tab (warm cache/session, no return record).
	await page.goto(base + "/explore", { waitUntil: "networkidle", timeout: 120000 });
	await startTelemetry(page);
	await page.goto(base + START_PATH, { waitUntil: "networkidle", timeout: 120000 });
	await page.click("[data-world-activate]");
	await page.waitForFunction(ACTIVE, null, { timeout: 60000, polling: 50 });
	// Let the pre-roll hold release and the shot clock advance (software GL makes pre-roll up to its cap).
	await page.waitForFunction(() => { const op = document.querySelector(".ce")?.__atlasWorld?.getOpening?.(); return Boolean(op) && (op.active === false || (op.preRoll === false && (op.elapsedS ?? 0) > 0.5)); }, null, { timeout: 120000, polling: 100 }).catch(() => {});
	await page.waitForTimeout(300);
	const during = await readTelemetry(page);
	const duringAnalyze = analyze(during);
	const activeState = await page.evaluate(() => ({ opening: document.querySelector(".ce").__atlasWorld.getOpening(), camera: document.querySelector(".ce").__atlasWorld.getCamera()?.pose, selected: document.querySelector(".ce").dataset.selected, events: (document.querySelector(".ce").__atlasExploreLog ?? []).map((e) => e.type) }));
	await shot(page, "phone-warm-opening-running");
	await page.evaluate(() => document.querySelector(".ce").__atlasWorld.skipOpening());
	await page.waitForTimeout(200);
	const video = await finishContext(context, page, "phone-390-warm-opening");
	const warm = activeState.opening;
	const warmPlayed = during.events.includes("opening-start") && warm && warm.durationS >= 11 && (warm.active === true ? warm.elapsedS > 0.5 : warm.phase === "end" && warm.elapsedS >= warm.durationS);
	check(warmPlayed, "warm revisit starts the bounded opening (no restore from stored session pose)", JSON.stringify({ elapsed: warm?.elapsedS, duration: warm?.durationS, phase: warm?.phase, active: warm?.active, startEvent: during.events.includes("opening-start") }));
	check(Boolean(video.file) && video.bytes > 20000, "warm revisit clip recorded", JSON.stringify(video));
	check(errors.length === 0, "warm revisit raises no page errors", errors.slice(0, 2).join("; "));
	evidence.warm = { opening: activeState.opening, events: during.events, phases: duringAnalyze.phases, cameraMoved: duringAnalyze.maxStep > 1, video };
	await context.close();
}

// --- 4. Interruption: gesture during opening stops at current pose (desktop + 390) ----------
for (const [label, viewport, point] of [["desktop", { width: 1280, height: 800 }, { x: 520, y: 455 }], ["phone-390", { width: 390, height: 844 }, { x: 210, y: 160 }]]) {
	const name = `${label}-opening-interrupt`;
	const { context, page } = await newRecordedContext(name, viewport, label === "phone-390" ? { hasTouch: true } : {});
	const errors = [];
	page.on("pageerror", (e) => errors.push(String(e)));
	await page.goto(base + START_PATH, { waitUntil: "networkidle", timeout: 120000 });
	await startTelemetry(page);
	await page.click("[data-world-activate]");
	await page.waitForFunction(ACTIVE, null, { timeout: 60000, polling: 50 });
	await page.waitForTimeout(250);
	// Pick a visible exposed canvas point and run the drag in one page task. Separate CDP mouse
	// round-trips can take seconds under software GL and let the 12 s shot finish before input.
	const gesture = await page.evaluate((preferred) => {
		const ce = document.querySelector(".ce");
		const w = ce.__atlasWorld;
		const canvas = ce.querySelector("canvas");
		if (!canvas) return { error: "no-canvas" };
		const candidates = [preferred, { x: Math.round(innerWidth / 2), y: Math.round(innerHeight / 2) }, { x: Math.round(innerWidth / 2), y: 130 }, { x: 180, y: 150 }];
		let hitPoint = { x: Math.round(innerWidth / 2), y: 150 };
		for (const c of candidates) { const el = document.elementFromPoint(c.x, c.y); if (el && el.tagName === "CANVAS") { hitPoint = c; break; } }
		const before = { pose: w.getCamera()?.pose, opening: w.getOpening?.() ?? null };
		const x = hitPoint.x, y = hitPoint.y;
		const opts = { pointerId: 7, pointerType: "mouse", isPrimary: true, button: 0, buttons: 1, bubbles: true, cancelable: true, clientX: x, clientY: y };
		canvas.dispatchEvent(new PointerEvent("pointerdown", opts));
		// Keep the pointer held: once the drag input has moved the camera and interrupted the
		// opening, the pose must stay there without jump or auto-continuation. Releasing the
		// pointer would start the map's own drag inertia, a separate R4 behaviour.
		canvas.dispatchEvent(new PointerEvent("pointermove", { ...opts, button: -1, clientX: x + 55, clientY: y + 18 }));
		return {
			hitPoint, before,
			after: { pose: w.getCamera()?.pose, opening: w.getOpening?.() ?? null, events: (ce.__atlasExploreLog ?? []).map((e) => e.type), live: ce.classList.contains("is-world-live") },
		};
	}, point);
	const hitPoint = gesture.hitPoint;
	const before = gesture.before;
	const after = gesture.after;
	await page.waitForTimeout(900);
	await page.waitForTimeout(700);
	const settled = await page.evaluate(() => ({ pose: document.querySelector(".ce").__atlasWorld.getCamera()?.pose, opening: document.querySelector(".ce").__atlasWorld.getOpening?.() ?? null }));
	const tel = await readTelemetry(page);
	const video = await finishContext(context, page, name);
	const interrupted = after.opening && after.opening.active === false && (after.opening.interruptedBy || before.opening?.active === true) && after.live;
	const poseAtInterrupt = after.pose;
	const poseStayed = settled.pose && Math.hypot(settled.pose.x - poseAtInterrupt.x, settled.pose.z - poseAtInterrupt.z) < 50;
	const gestureMoved = Math.hypot(after.pose.x - before.pose.x, after.pose.z - before.pose.z) > 0.5 || Math.abs(after.pose.headingDeg - before.pose.headingDeg) > 0.2 || Math.abs(after.pose.pitchDeg - before.pose.pitchDeg) > 0.2;
	check(interrupted && after.events.includes("opening-interrupted"), `${label}: canvas gesture interrupts the opening (opening-interrupted, active false, live)`, JSON.stringify({ before: before.opening?.phase, after: after.opening, live: after.live }));
	check(gestureMoved && poseStayed, `${label}: interrupted pose settles where the gesture left it (no jump to rest/continuation)`, JSON.stringify({ before: before.pose, after: after.pose, settled: settled.pose }));
	check(Boolean(video.file) && video.bytes > 20000, `${label}: interruption clip recorded`, JSON.stringify(video));
	check(errors.length === 0, `${label}: interruption raises no page errors`, errors.slice(0, 2).join("; "));
	evidence[`interrupt_${label}`] = { hitPoint, before, after, settled: { pose: settled.pose, opening: settled.opening }, events: after.events, analysis: analyze(tel), video };
	await context.close();
}

// --- 5. Early and late destination changes (single redirect, continuous shot) ---------------
for (const [label, viewport, targetElapsedS, name, hasTouch] of [
	["desktop-early", { width: 1280, height: 800 }, 1.4, "desktop-opening-early-redirect", false],
	["desktop-late", { width: 1280, height: 800 }, 9.4, "desktop-opening-late-redirect", false],
	["phone-390-early", { width: 390, height: 844 }, 1.6, "phone-390-opening-early-redirect", true],
	["phone-390-late", { width: 390, height: 844 }, 9.6, "phone-390-opening-late-redirect", true],
]) {
	const { context, page } = await newRecordedContext(name, viewport, hasTouch ? { hasTouch: true } : {});
	const errors = [];
	page.on("pageerror", (e) => errors.push(String(e)));
	await page.goto(base + START_PATH, { waitUntil: "networkidle", timeout: 120000 });
	await startTelemetry(page);
	await page.click("[data-world-activate]");
	await page.waitForFunction(ACTIVE, null, { timeout: 60000, polling: 50 });
	// Wait for the target elapsed time and click in the same page task. Against a
	// remote origin rendered with software GL the CDP round-trip can take seconds,
	// which used to push the click past the intended opening phase and measured the
	// runner instead of the shot (desktop-early clicked at 3.7s for a 1.4s target;
	// desktop-late found the opening already at its 15.6s end for a 9.4s target).
	const gesture = await page.evaluate(async (target) => {
		const ce = document.querySelector(".ce");
		const w = ce.__atlasWorld;
		const payload = JSON.parse(document.querySelector("[data-explore-payload]").textContent);
		const rows = [...document.querySelectorAll("[data-select-slug]")].map((el) => el.dataset.selectSlug);
		const pick = rows.find((s) => { const h = payload.homes[s]; return h && typeof h.lat === "number" && Number.isFinite(h.lat) && typeof h.lng === "number" && Number.isFinite(h.lng); }) ?? null;
		let waitState = "ok";
		await new Promise((resolve) => {
			const timer = window.setTimeout(() => { waitState = "timeout"; resolve(); }, 60000);
			const tick = () => {
				const op = w.getOpening?.();
				if (op && op.active === true && (op.elapsedS ?? 0) >= target) { window.clearTimeout(timer); resolve(); return; }
				if (!op || op.active === false) { waitState = "inactive"; window.clearTimeout(timer); resolve(); return; }
				requestAnimationFrame(tick);
			};
			tick();
		});
		const before = { opening: w.getOpening?.() ?? null, pose: w.getCamera()?.pose, events: (ce.__atlasExploreLog ?? []).map((e) => e.type), waitState };
		const link = document.querySelector(`[data-select-slug="${pick}"]`);
		if (link) link.click();
		return { slug: pick, before };
	}, targetElapsedS);
	const slug = gesture.slug;
	const beforeClick = gesture.before;
	await page.waitForFunction((s) => location.search.includes(`dev=${s}`), slug, { timeout: 20000, polling: 50 });
	await page.waitForTimeout(500);
	const afterClick = await page.evaluate(() => { const w = document.querySelector(".ce").__atlasWorld; return { opening: w.getOpening?.() ?? null, pose: w.getCamera()?.pose, selected: document.querySelector(".ce").dataset.selected, events: (document.querySelector(".ce").__atlasExploreLog ?? []).map((e) => e.type) }; });
	await page.waitForFunction(DONE, null, { timeout: 120000, polling: 50 });
	await page.waitForTimeout(1200);
	const tel = await readTelemetry(page);
	const video = await finishContext(context, page, name);
	const a = analyze(tel);
	// Continuity across the redirect instant: max step across active samples should not spike like a teleport.
	const redirectSeen = afterClick.events.includes("opening-redirect") || (afterClick.opening?.redirects ?? 0) > 0;
	const stayedActive = afterClick.opening === null || afterClick.opening.active === true || (tel.finalOpening?.active === false && !afterClick.events.includes("opening-interrupted"));
	check((beforeClick.opening?.active === true) && redirectSeen, `${label}: selection during opening issues opening-redirect (not a skip/interrupt)`, JSON.stringify({ before: beforeClick.opening?.phase, after: afterClick.opening, events: afterClick.events.filter((t) => t.startsWith("opening")) }));
	const redirectEvents = (tel.eventLog ?? []).filter((e) => e.type === "opening-redirect");
	const interrupted = (tel.eventLog ?? []).some((e) => e.type === "opening-interrupted") || Boolean(tel.finalOpening?.interruptedBy);
	check(stayedActive && tel.finalOpening?.active === false && tel.events.includes("opening-end") && redirectEvents.length === 1 && !interrupted, `${label}: redirected opening continues and ends on its own with one redirect and no interruption`, JSON.stringify({ afterActive: afterClick.opening?.active, final: tel.finalOpening?.active, end: tel.events.includes("opening-end"), redirects: redirectEvents, interrupted, events: describeEvents(tel) }));
	// The shot's own clock, not the sampler's span: 50ms sampling is throttled hard under software GL,
	// so a 12s shot can yield only a handful of samples and miss the final seconds entirely.
	// `elapsedS` is monotonic and keeps its absolute clock through a redirect (`durationS = elapsed
	// + path.durationS`), so the end state is authoritative for the shot window. The sampler is only
	// checked for regressions and used as a fallback if the end state is absent.
	const preRedirectS = redirectSeen ? (beforeClick.opening?.elapsedS ?? 0) : 0;
	const segmentElapsed = (tel.samples ?? []).filter((s) => s.op?.active).map((s) => s.op.elapsedS ?? 0);
	const lastElapsedS = Math.max(0, ...segmentElapsed);
	const shotDurationS = tel.finalOpening?.durationS ?? beforeClick.opening?.durationS ?? 0;
	const finalElapsedS = typeof tel.finalOpening?.elapsedS === "number" ? tel.finalOpening.elapsedS : null;
	const travelS = Math.round((finalElapsedS ?? Math.max(preRedirectS, lastElapsedS)) * 100) / 100;
	const clockRanToEnd = finalElapsedS !== null && shotDurationS > 0 && Math.abs(finalElapsedS - shotDurationS) <= 0.25;
	const flewAfterBend = !redirectSeen || (finalElapsedS !== null && finalElapsedS - preRedirectS >= 1.5);
	check(travelS > 4 && travelS <= shotDurationS + 0.25 && clockRanToEnd && flewAfterBend && a.elapsedRegressions <= 1, `${label}: single continuous shot window before/through redirect (window reaches the shot's own end; clock reset only by redirect path)`, JSON.stringify({ travelS, shotDurationS, finalElapsedS, clockRanToEnd, flewAfterBend, preRedirectS, lastSampledElapsedS: lastElapsedS, activeSamples: a.activeSamples, sampleSpanS: a.activeDurationS, elapsedRegressions: a.elapsedRegressions, maxElapsedFreezeMs: a.maxElapsedFreezeMs }));
	check(afterClick.selected === slug && tel.url.includes(`dev=${slug}`), `${label}: redirect lands on the chosen listing in page state/URL`, JSON.stringify({ selected: afterClick.selected, url: tel.url }));
	check(Boolean(video.file) && video.bytes > 25000, `${label}: redirect clip recorded`, JSON.stringify(video));
	check(errors.length === 0, `${label}: redirect raises no page errors`, errors.slice(0, 2).join("; "));
	evidence[`redirect_${label}`] = { slug, beforeClick: beforeClick.opening, afterClick: { opening: afterClick.opening, selected: afterClick.selected, events: afterClick.events.filter((t) => t.startsWith("opening")) }, eventPhases: eventPhases(tel), eventLog: tel.eventLog, analysis: a, video, url: tel.url };
	await context.close();
}

// --- 6. Reduced motion: settled composition, no travel/sway --------------------------------
{
	const name = "phone-390-reduced-motion";
	const { context, page } = await newRecordedContext(name, { width: 390, height: 844 }, { hasTouch: true, reducedMotion: "reduce" });
	const errors = [];
	page.on("pageerror", (e) => errors.push(String(e)));
	await page.goto(base + START_PATH, { waitUntil: "networkidle", timeout: 120000 });
	await startTelemetry(page);
	await page.click("[data-world-activate]");
	await page.waitForFunction(ACTIVE, null, { timeout: 60000, polling: 50 }).catch(() => {});
	// R3 reduced-motion contract (test-atlas-world-v4-opening): the world enters the pre-roll still
	// hold on frame 0 while the scenery attaches, then snaps to the settled rest pose with
	// opening-end reason reduced-motion (or snaps at the hold cap). No descent travel occurs.
	await page.waitForFunction(DONE, null, { timeout: 180000, polling: 100 });
	// Ensure enough settled telemetry samples (software GL throttles the 50 ms sampler).
	await page.waitForFunction(() => {
		const poses = (window.__w3Tel?.samples ?? []).filter((s) => s.pose && (!s.op || !s.op.active));
		return poses.length >= 3 && poses[poses.length - 1].t - poses[0].t > 800;
	}, null, { timeout: 30000, polling: 100 }).catch(() => {});
	await page.waitForTimeout(200);
	const rm = await page.evaluate(() => {
		const w = document.querySelector(".ce").__atlasWorld;
		const st = w.getState();
		return { opening: w.getOpening?.() ?? st.opening ?? null, events: (document.querySelector(".ce").__atlasExploreLog ?? []).map((e) => e.type), pose: w.getCamera()?.pose, live: document.querySelector(".ce").classList.contains("is-world-live"), match: matchMedia("(prefers-reduced-motion: reduce)").matches };
	});
	const tel = await readTelemetry(page);
	const samples = tel.samples.filter((s) => s.pose);
	const settledSamples = samples.filter((s) => !s.op || !s.op.active);
	const activeSamples = samples.filter((s) => s.op?.active);
	const nonPreRollActive = activeSamples.filter((s) => s.op.preRoll !== true);
	const preRollPose = activeSamples.filter((s) => s.op.preRoll === true);
	const preRollSpread = preRollPose.length > 1 ? preRollPose.reduce((acc, s) => Math.max(acc, Math.hypot(s.pose.x - preRollPose[0].pose.x, s.pose.y - preRollPose[0].pose.y, s.pose.z - preRollPose[0].pose.z), Math.abs(s.pose.headingDeg - preRollPose[0].pose.headingDeg), Math.abs(s.pose.pitchDeg - preRollPose[0].pose.pitchDeg)), 0) : 0;
	const minT = settledSamples.length ? settledSamples[0].t : 0;
	const maxT = settledSamples.length ? settledSamples[settledSamples.length - 1].t : 0;
	const spread = settledSamples.length > 1 ? settledSamples.reduce((acc, s) => Math.max(acc, Math.hypot(s.pose.x - settledSamples[0].pose.x, s.pose.y - settledSamples[0].pose.y, s.pose.z - settledSamples[0].pose.z), Math.abs(s.pose.headingDeg - settledSamples[0].pose.headingDeg), Math.abs(s.pose.pitchDeg - settledSamples[0].pose.pitchDeg)), 0) : 0;
	const endEvent = (tel.eventLog ?? []).find((e) => e.type === "opening-end");
	const video = await finishContext(context, page, name);
	check(rm.match && rm.live && rm.opening && rm.opening.active === false && rm.opening.phase === "end" && rm.opening.reducedMotion === true, "reduced motion: pre-roll still hold ends with a reduced-motion snap at the settled pose (no active opening)", JSON.stringify({ active: rm.opening?.active, phase: rm.opening?.phase, preRoll: rm.opening?.preRoll, reducedMotion: rm.opening?.reducedMotion }));
	check(Boolean(endEvent) && endEvent.reason === "reduced-motion" && nonPreRollActive.length === 0 && preRollSpread < 0.01, "reduced motion: no descent travel observed (active samples are only a still pre-roll hold, opening-end reason reduced-motion)", JSON.stringify({ endReason: endEvent?.reason, activeSamples: activeSamples.length, preRollSamples: preRollPose.length, nonPreRollActive: nonPreRollActive.length, preRollSpread }));
	check(settledSamples.length >= 3 && maxT - minT > 800 && spread < 0.01, "reduced motion: settled rest camera stays still over >0.8s (no automatic travel/sway)", JSON.stringify({ samples: settledSamples.length, spanMs: maxT - minT, spread }));
	check(Boolean(video.file) && video.bytes > 15000, "reduced-motion clip recorded", JSON.stringify(video));
	check(errors.length === 0, "reduced motion raises no page errors", errors.slice(0, 2).join("; "));
	evidence.reducedMotion = { opening: rm.opening, endReason: endEvent?.reason, events: rm.events, pose: rm.pose, preRollSamples: preRollPose.length, nonPreRollActive: nonPreRollActive.length, preRollSpread, spread, spanMs: maxT - minT, samples: settledSamples.length, video };
	await context.close();
}

// --- 7. Hidden tab: pauses opening, zero WebGL draw calls while hidden, resumes same pose ----
{
	const name = "desktop-hidden-tab";
	const { context, page } = await newRecordedContext(name, { width: 1280, height: 800 });
	await context.addInitScript(() => {
		window.__w3Hidden = false;
		window.__w3Draws = 0;
		window.__w3DrawsHidden = 0;
		for (const prop of ["hidden", "webkitHidden", "visibilityState"]) {
			try {
				Object.defineProperty(document, prop, { configurable: true, get() { return prop === "visibilityState" ? (window.__w3Hidden ? "hidden" : "visible") : window.__w3Hidden; } });
			} catch { /* ignore */ }
		}
		for (const Ctor of [window.WebGL2RenderingContext, window.WebGLRenderingContext]) {
			if (!Ctor) continue;
			for (const fn of ["drawElements", "drawArrays", "drawElementsInstanced", "drawArraysInstanced"]) {
				if (!Ctor.prototype?.[fn]) continue;
				const original = Ctor.prototype[fn];
				Ctor.prototype[fn] = function (...args) {
					window.__w3Draws += 1;
					if (window.__w3Hidden) window.__w3DrawsHidden += 1;
					return original.apply(this, args);
				};
			}
		}
	});
	const errors = [];
	page.on("pageerror", (e) => errors.push(String(e)));
	await page.goto(base + START_PATH, { waitUntil: "networkidle", timeout: 120000 });
	await page.click("[data-world-activate]");
	await page.waitForFunction(ACTIVE, null, { timeout: 60000, polling: 50 });
	// Hide after the pre-roll hold releases into actual travel, so the clock being paused is
	// the shot clock (elapsedS > 0), not the still pre-roll (whose clock stays at 0 by design).
	await page.waitForFunction(() => { const op = document.querySelector(".ce")?.__atlasWorld?.getOpening?.(); return Boolean(op) && op.active === true && op.preRoll === false && (op.elapsedS ?? 0) > 0.2; }, null, { timeout: 120000, polling: 50 });
	await page.waitForTimeout(300);
	// Capture the pre-hide state and hide the tab in the same page task: under software GL a
	// separate evaluate round-trip can be delayed for seconds, letting the 12s shot finish before
	// the visibility event lands.
	const before = await page.evaluate(() => {
		const w = document.querySelector(".ce").__atlasWorld;
		const snap = { hidden: document.hidden, opening: w.getOpening?.(), pose: w.getCamera()?.pose, draws: window.__w3Draws, drawsHidden: window.__w3DrawsHidden, tab: document.querySelector(".ce").dataset.tabHidden };
		window.__w3Hidden = true;
		document.dispatchEvent(new Event("visibilitychange"));
		return snap;
	});
	await page.waitForTimeout(250);
	const hidden1 = await page.evaluate(() => { const w = document.querySelector(".ce").__atlasWorld; return { hidden: document.hidden, vis: document.visibilityState, opening: w.getOpening?.(), pose: w.getCamera()?.pose, draws: window.__w3Draws, drawsHidden: window.__w3DrawsHidden, tab: document.querySelector(".ce").dataset.tabHidden }; });
	await page.waitForTimeout(1300);
	const hidden2 = await page.evaluate(() => { const w = document.querySelector(".ce").__atlasWorld; return { hidden: document.hidden, opening: w.getOpening?.(), pose: w.getCamera()?.pose, draws: window.__w3Draws, drawsHidden: window.__w3DrawsHidden }; });
	await page.evaluate((baseDraws) => { window.__w3HiddenBaseDraws = baseDraws; window.__w3Hidden = false; document.dispatchEvent(new Event("visibilitychange")); }, hidden2.draws);
	const hiddenElapsedForWait = hidden2.opening?.elapsedS ?? 0;
	await page.waitForFunction((started) => {
		const w = document.querySelector(".ce")?.__atlasWorld;
		const op = w?.getOpening?.();
		const advanced = !op || op.active === false || op.paused === false && (op.elapsedS ?? 0) > started + 0.15;
		return advanced && (window.__w3Draws || 0) > (window.__w3HiddenBaseDraws || 0);
	}, hiddenElapsedForWait, { timeout: 60000, polling: 50 }).catch(() => {});
	await page.waitForTimeout(250);
	const resumed = await page.evaluate(() => { const w = document.querySelector(".ce").__atlasWorld; return { hidden: document.hidden, vis: document.visibilityState, opening: w.getOpening?.(), pose: w.getCamera()?.pose, draws: window.__w3Draws, drawsHidden: window.__w3DrawsHidden, tab: document.querySelector(".ce").dataset.tabHidden }; });
	await page.evaluate(() => document.querySelector(".ce").__atlasWorld.skipOpening());
	const video = await finishContext(context, page, name);
	check(before.hidden === false && before.opening?.active === true && hidden1.hidden === true && hidden1.vis === "hidden" && hidden1.tab === "true", "hidden tab: page visibility state driven and detected while opening", JSON.stringify({ before: { hidden: before.hidden, active: before.opening?.active }, hidden: { hidden: hidden1.hidden, vis: hidden1.vis, tab: hidden1.tab } }));
	const pausedDelta = Math.abs((hidden2.opening?.elapsedS ?? 0) - (hidden1.opening?.elapsedS ?? 0));
	check(hidden1.opening?.paused === true && hidden2.opening?.paused === true && pausedDelta < 0.05, "hidden tab: opening clock pauses while hidden (no elapsed travel)", JSON.stringify({ elapsed1: hidden1.opening?.elapsedS, elapsed2: hidden2.opening?.elapsedS, paused: hidden2.opening?.paused }));
	check(hidden2.drawsHidden === 0 && hidden2.draws === hidden1.draws, "hidden tab: zero WebGL draw calls while hidden", JSON.stringify({ hidden1: { draws: hidden1.draws, drawsHidden: hidden1.drawsHidden }, hidden2: { draws: hidden2.draws, drawsHidden: hidden2.drawsHidden } }));
	const poseHeldHidden = hidden2.pose && hidden1.pose && Math.hypot(hidden2.pose.x - hidden1.pose.x, hidden2.pose.y - hidden1.pose.y, hidden2.pose.z - hidden1.pose.z, hidden2.pose.headingDeg - hidden1.pose.headingDeg, hidden2.pose.pitchDeg - hidden1.pose.pitchDeg) < 0.01;
	check(poseHeldHidden, "hidden tab: pose held during hidden interval", JSON.stringify({ hidden1: hidden1.pose, hidden2: hidden2.pose }));
	// The resumed read lands after a 900 ms visible wait, but a slow frame or a slow evaluate
	// round trip under software GL can land it later (even at the shot's capped end while the
	// final frame is pending). The honest invariants are that the clock resumed from where it
	// paused (never from zero), advanced after unpausing, stayed capped at durationS, and
	// rendering continued. "Not fast-forwarded while hidden" is proven by the paused-clock
	// check above.
	const hiddenElapsedS = hidden2.opening?.elapsedS ?? 0;
	const resumedElapsedS = resumed.opening?.elapsedS ?? 0;
	const resumedAdvanceS = Math.round((resumedElapsedS - hiddenElapsedS) * 1000) / 1000;
	const shotDurationS = resumed.opening?.durationS ?? hidden2.opening?.durationS ?? 12;
	const resumedFromPaused = resumedElapsedS >= hiddenElapsedS - 0.05 && resumedElapsedS > hiddenElapsedS + 0.15 && resumedElapsedS <= shotDurationS + 0.05;
	const resumedLiveOrDone = resumed.opening?.active === true || resumed.opening?.phase === "end";
	check(resumed.hidden === false && resumedFromPaused && resumedLiveOrDone && resumed.opening?.paused === false && resumed.draws > hidden2.draws, "visible again: opening resumes from paused time (no replay) and rendering continues", JSON.stringify({ elapsedHidden: hiddenElapsedS, elapsedResumed: resumedElapsedS, resumedAdvanceS, resumedFromPaused, drawBefore: hidden2.draws, drawsAfter: resumed.draws, active: resumed.opening?.active }));
	check(Boolean(video.file) && video.bytes > 20000, "hidden-tab clip recorded", JSON.stringify(video));
	check(errors.length === 0, "hidden tab raises no page errors", errors.slice(0, 2).join("; "));
	evidence.hiddenTab = { before: { opening: before.opening, pose: before.pose, draws: before.draws }, hidden1: { opening: hidden1.opening, draws: hidden1.draws, drawsHidden: hidden1.drawsHidden }, hidden2: { opening: hidden2.opening, pose: hidden2.pose, draws: hidden2.draws, drawsHidden: hidden2.drawsHidden }, resumed: { opening: resumed.opening, pose: resumed.pose, draws: resumed.draws }, video };
	await context.close();
}

// --- 8. Network stall at the scenery gate: hold broader view, resume, never missing ground ---
{
	const name = "desktop-stall-hold";
	const { context, page } = await newRecordedContext(name, { width: 1280, height: 800 });
	const errors = [];
	page.on("pageerror", (e) => errors.push(String(e)));
	let tileCount = 0;
	// Slow the opening stream: the first 12 sector requests arrive 8.5 s late. Under R3 the
	// pre-roll hold caps at 15 s (opening-hold-timeout, reason timeout) and its cap releases the
	// descent to a finite finish; on a fast enough device the shot instead reaches the 6 s
	// scenery gate and waits there while priority scenery is still loading.
	await page.route(/\/tiles\/sector_[0-9]+_[0-9]+\.bin\.gz$/, async (route) => {
		tileCount += 1;
		if (tileCount <= 12) await new Promise((resolve) => setTimeout(resolve, 8500));
		await route.continue();
	});
	await page.goto(base + START_PATH, { waitUntil: "domcontentloaded", timeout: 120000 });
	await startTelemetry(page);
	await page.click("[data-world-activate]");
	await page.waitForFunction(ACTIVE, null, { timeout: 60000, polling: 50 });
	await page.waitForFunction(() => { const w = document.querySelector(".ce")?.__atlasWorld; const op = w?.getOpening?.(); return Boolean(op) && (op.waitingForScenery === true || op.active === false); }, null, { timeout: 120000, polling: 100 }).catch(() => {});
	const waiting = await page.evaluate(() => { const w = document.querySelector(".ce").__atlasWorld; return { opening: w.getOpening?.(), pose: w.getCamera()?.pose, status: w.getState().status, live: document.querySelector(".ce").classList.contains("is-world-live") }; });
	await page.waitForTimeout(600);
	const waiting2 = await page.evaluate(() => { const w = document.querySelector(".ce").__atlasWorld; return { opening: w.getOpening?.(), pose: w.getCamera()?.pose, status: w.getState().status }; });
	await shot(page, "desktop-stall-gate-hold");
	await page.waitForFunction(DONE, null, { timeout: 180000, polling: 100 });
	await page.waitForTimeout(900);
	const finalPose = await page.evaluate(() => document.querySelector(".ce").__atlasWorld.getCamera()?.pose);
	const tel = await readTelemetry(page, { tileCount });
	const video = await finishContext(context, page, name);
	const a = analyze(tel);
	const gateWait = waiting.opening?.waitingForScenery === true;
	const elapsedPausedAtGate = waiting.opening?.elapsedS != null && waiting2.opening?.elapsedS != null && Math.abs(waiting2.opening.elapsedS - waiting.opening.elapsedS) < 0.1;
	const poseHeld = Boolean(waiting2.pose && waiting.pose && Math.hypot(waiting2.pose.x - waiting.pose.x, waiting2.pose.y - waiting.pose.y, waiting2.pose.z - waiting.pose.z, waiting2.pose.headingDeg - waiting.pose.headingDeg, waiting2.pose.pitchDeg - waiting.pose.pitchDeg) < 0.01);
	const heldEvent = (tel.eventLog ?? []).find((e) => e.type === "opening-held");
	const endedNormally = tel.events.includes("opening-end") && (eventPhases(tel).includes("finish") || tel.finalOpening?.phase === "end") && tel.finalOpening?.active === false;
	const heldCoherently = Boolean(heldEvent) && tel.finalOpening?.held === true && tel.finalOpening?.active === false && waiting2.pose && finalPose && Math.hypot(finalPose.x - waiting2.pose.x, finalPose.y - waiting2.pose.y, finalPose.z - waiting2.pose.z) < 0.01;
	// R3 contract: the pre-roll hold caps at 15 s and releases the descent to a finite finish with
	// whatever is ready (opening-hold-timeout, opening-descent-start reason timeout), logging the
	// cap in the event stream; the gate-wait branch still applies whenever pre-roll finished ready.
	const holdTimeoutEvent = (tel.eventLog ?? []).find((e) => e.type === "opening-hold-timeout");
	const descentStart = (tel.eventLog ?? []).find((e) => e.type === "opening-descent-start");
	const capReleased = Boolean(holdTimeoutEvent) && endedNormally && Boolean(descentStart) && (tel.events.includes("opening-motion-summary"));
	const sawGate = gateWait || a.sawWaiting || capReleased;
	check(waiting.live && waiting.opening && sawGate, "network stall: opening reaches the scenery gate, or the R3 pre-roll cap releases it to a finite finish", JSON.stringify({ live: waiting.live, status: waiting.status, waiting: waiting.opening?.waitingForScenery, phase: waiting.opening?.phase, preRollReason: tel.finalOpening?.preRollReason, holdTimeout: Boolean(holdTimeoutEvent), sawWaiting: a.sawWaiting, capReleased }));
	check(gateWait ? (elapsedPausedAtGate && waiting2.opening?.active === true && poseHeld) : capReleased, "network stall: gate pose held while scenery loads, or hold cap released into a finite finish (no hang, no replay)", JSON.stringify({ gateWait, e1: waiting.opening?.elapsedS, e2: waiting2.opening?.elapsedS, active: waiting2.opening?.active, pose1: waiting.pose, pose2: waiting2.pose, holdTimeout: Boolean(holdTimeoutEvent), preRollReason: tel.finalOpening?.preRollReason, endedNormally }));
	check((endedNormally || heldCoherently) && (tel.finalState?.status === "ready" || tel.finalState?.status === "complete"), "network stall: after loading, shot either resumes to a finite finish rest or holds the same coherent gate view (never flies into missing scenery)", JSON.stringify({ eventPhases: eventPhases(tel), endedNormally, heldCoherently, heldEvent, finalOpening: tel.finalOpening, status: tel.finalState?.status, poseDelta: waiting2.pose && finalPose ? Math.hypot(finalPose.x - waiting2.pose.x, finalPose.y - waiting2.pose.y, finalPose.z - waiting2.pose.z) : null }));
	check(a.elapsedRegressions === 0 && errors.length === 0, "network stall: no clock jump, replay or page error during hold/resume", JSON.stringify({ elapsedRegressions: a.elapsedRegressions, errors: errors.slice(0, 2) }));
	check(Boolean(video.file) && video.bytes > 25000, "stall clip recorded", JSON.stringify(video));
	evidence.stallHold = { waiting: { opening: waiting.opening, pose: waiting.pose, status: waiting.status, live: waiting.live }, waiting2: { opening: waiting2.opening, pose: waiting2.pose, status: waiting2.status }, final: { opening: tel.finalOpening, pose: finalPose, status: tel.finalState?.status }, eventLog: tel.eventLog, eventPhases: eventPhases(tel), analysis: a, tileCount, video };
	await context.close();
}

// --- 9. Stall/failure at the gate: coherent held view + Retry, no replay of reveal -----------
{
	const name = "desktop-stall-failure-retry";
	const { context, page } = await newRecordedContext(name, { width: 1280, height: 800 });
	const errors = [];
	page.on("pageerror", (e) => errors.push(String(e)));
	let blockTiles = true;
	const blocked = [];
	await page.route(/\/tiles\/sector_[0-9]+_[0-9]+\.bin\.gz$/, (route) => {
		if (blockTiles) { blocked.push(route.request().url()); return route.abort("failed"); }
		return route.continue();
	});
	await page.goto(base + START_PATH, { waitUntil: "networkidle", timeout: 120000 });
	await page.click("[data-world-activate]");
	await page.waitForFunction(() => { const op = document.querySelector(".ce")?.__atlasWorld?.getOpening?.(); const st = document.querySelector(".ce")?.__atlasWorld?.getState?.(); return Boolean(op && (op.held === true || op.active === false)) && Boolean(st); }, null, { timeout: 120000, polling: 100 }).catch(() => {});
	await page.waitForTimeout(900);
	const held = await page.evaluate(() => {
		const ce = document.querySelector(".ce");
		const w = ce.__atlasWorld;
		const st = w.getState();
		return { opening: w.getOpening?.() ?? null, status: st.status, live: ce.classList.contains("is-world-live"), degraded: ce.dataset.worldDegraded, failed: st.capabilities?.failedSectors ?? [], loaded: st.capabilities?.loadedSectors ?? 0, rows: document.querySelectorAll("[data-explore-row]").length, selected: ce.dataset.selected, retry: (() => { const b = document.querySelector(".aw4-root #btn-retry"); if (!b) return null; const r = b.getBoundingClientRect(); return { visible: r.width > 0 && r.height > 0 && !b.hidden && !b.disabled, left: Math.round(r.left), top: Math.round(r.top) }; })(), retryHit: (() => { const b = document.querySelector(".aw4-root #btn-retry"); if (!b) return false; const r = b.getBoundingClientRect(); const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return top === b || b.contains(top); })(), loadText: document.querySelector(".aw4-root #loadStatusMsg")?.textContent ?? "", pose: w.getCamera()?.pose ?? null };
	});
	await shot(page, "desktop-stall-failure-held");
	blockTiles = false;
	const canRetry = held.retry?.visible && held.retryHit;
	if (canRetry) {
		await Promise.all([
			page.waitForFunction(() => { const w = document.querySelector(".ce")?.__atlasWorld; const st = w?.getState?.(); return Boolean(w) && (st?.capabilities?.loadedSectors ?? 0) > 0; }, null, { timeout: 120000, polling: 50 }).catch(() => {}),
			page.click(".aw4-root #btn-retry", { timeout: 10000 }),
		]);
		// A retry re-fetches the whole world over the public origin (30,445,506 bytes
		// of tiles); a fixed 2.5s wait only measures how much of it arrived, not
		// whether coverage recovers. Wait for the retry to settle instead.
		await page.waitForFunction(() => {
			const st = document.querySelector(".ce")?.__atlasWorld?.getState?.();
			return Boolean(st) && (st.capabilities?.loadedSectors ?? 0) >= 56 && (st.capabilities?.failedSectors?.length ?? 0) === 0;
		}, null, { timeout: 120000, polling: 250 }).catch(() => {});
		await page.waitForTimeout(500);
	}
	const after = await page.evaluate(() => { const ce = document.querySelector(".ce"); const w = ce.__atlasWorld; const st = w.getState(); return { opening: w.getOpening?.() ?? null, status: st.status, live: ce.classList.contains("is-world-live"), failed: st.capabilities?.failedSectors ?? [], loaded: st.capabilities?.loadedSectors ?? 0, rows: document.querySelectorAll("[data-explore-row]").length, selected: ce.dataset.selected, events: (ce.__atlasExploreLog ?? []).map((e) => e.type) }; });
	const video = await finishContext(context, page, name);
	check(held.opening && ((held.opening.held === true) || (held.opening.active === false && (held.failed.length > 0 || held.degraded === "true"))), "stall/failure: opening holds or stops at the coherent broader view (never flies into missing ground)", JSON.stringify({ opening: held.opening && { active: held.opening.active, held: held.opening.held, heldReason: held.opening.heldReason, phase: held.opening.phase, elapsedS: held.opening.elapsedS }, failed: held.failed.length, degraded: held.degraded }));
	check(held.rows === 12 && held.selected === "" || held.rows === 12, "stall/failure: catalogue remains usable while held", `rows=${held.rows}`);
	check(held.retry && held.retryHit && /sector|failed|fallo/i.test(held.loadText), "stall/failure: visible, unobscured Retry notice", JSON.stringify({ retry: held.retry, hit: held.retryHit, text: held.loadText }));
	if (canRetry) check(after.loaded > held.loaded && after.status === "complete" && after.failed.length === 0 && after.rows === 12, "stall/failure: Retry recovers coverage", JSON.stringify({ before: held.loaded, after: after.loaded, status: after.status, failed: after.failed }));
	if (canRetry) check(after.opening === null || after.opening.active === false, "stall/failure: Retry does not replay the opening/reveal", JSON.stringify(after.opening));
	check(errors.length === 0, "stall/failure raises no page errors", errors.slice(0, 2).join("; "));
	check(Boolean(video.file) && video.bytes > 15000, "stall/failure clip recorded", JSON.stringify(video));
	evidence.stallFailure = { held: { opening: held.opening, status: held.status, failed: held.failed, loaded: held.loaded, retry: held.retry, retryHit: held.retryHit, loadText: held.loadText }, after, blockedRequests: blocked.length, video };
	await context.close();
}

const failed = results.filter((r) => !r.pass);
const report = { at: new Date().toISOString(), base, total: results.length, passed: results.length - failed.length, failed: failed.length, evidence, results };
writeFileSync(`${outDir}report.json`, JSON.stringify(report, null, 2));
writeFileSync(`${outDir}report.log`, results.map((r) => `${r.pass ? "ok  " : "FAIL"} ${r.label}${r.detail ? ` (${r.detail})` : ""}`).join("\n") + `\n\nW3 opening: ${report.passed}/${report.total} passed, ${report.failed} failed\n`);
await browser.close();
console.log(`\nW3 opening: ${report.passed}/${report.total} passed, ${report.failed} failed`);
process.exit(failed.length || failuresBefore() ? 1 : 0);
