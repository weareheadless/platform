#!/usr/bin/env node
/**
 * P04 evidence captures — genuine headed Chromium under Xvfb/SwiftShader against the local
 * production-equivalent preview. One browser at a time. No fabricated frames: every JPEG is a
 * live page screenshot at the recorded clock/depth/URL; timestamps and state come from the page.
 *
 *   xvfb-run -a node docs/evidence/atlas-world-focus/P04/scripts/capture-p04.mjs BASE OUT
 */
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync, appendFileSync } from "node:fs";
import path from "node:path";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const base = (process.argv[2] ?? "http://127.0.0.1:4361").replace(/\/$/, "");
const out = process.argv[3] ?? "docs/evidence/atlas-world-focus/P04";
const framesDir = path.join(out, "frames");
mkdirSync(framesDir, { recursive: true });
const logFile = path.join(out, "logs", "capture.log");
const DAY = "t=12:30&date=2026-12-12";
const NIGHT = "t=21:00&date=2026-12-12";
const desktop = { width: 1440, height: 900 };
const phone = { width: 390, height: 844 };

const log = (...args) => {
	const line = args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ");
	appendFileSync(logFile, line + "\n");
	console.log(line);
};

const browser = await chromium.launch({
	headless: false,
	args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--disable-gpu-watchdog"],
});
const manifest = {
	schema: "atlas-world-focus/P04/capture/1",
	generatedUtc: new Date().toISOString(),
	base,
	browser: browser.version(),
	headedChromiumUnderXvfb: true,
	dayClock: { t: "12:30", date: "2026-12-12", timezone: "America/Cancun" },
	nightClock: { t: "21:00", date: "2026-12-12", timezone: "America/Cancun" },
	frames: [],
	journeys: {},
	interruptions: [],
	clips: [],
	failures: [],
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(page, fn, arg, timeout = 400000, interval = 300) {
	const end = Date.now() + timeout;
	while (Date.now() < end) {
		try {
			if (await page.evaluate(fn, arg)) return true;
		} catch {}
		await sleep(interval);
	}
	return false;
}

async function snapshot(page, label) {
	return page.evaluate((label) => {
		const root = document.querySelector("[data-workspace]") || document.querySelector("[data-atlas-entry]");
		const panel = document.querySelector("[data-workspace] [data-focus-panel]") ?? document.querySelector("[data-focus-panel]");
		const map = document.querySelector("[data-map]");
		const raw = window.__atlasMap?.raw;
		const state = root?.__atlasWorkspaceApi?.state?.() ?? null;
		const card = state?.cards?.find((c) => c.slug === state.home);
		const hood = state?.hoods?.find((h) => h.key === state.hood);
		const point = card && card.lng !== null ? [card.lng, card.lat] : hood?.centroid ?? state?.center ?? null;
		const projected = point && raw ? raw.project(point) : null;
		const mapRect = map?.getBoundingClientRect();
		const clear = (root?.dataset.focusClear ?? "").split(",").map(Number);
		const target = (root?.dataset.focusTarget ?? "").split(",").map(Number);
		const pad = raw?.getPadding?.() ?? null;
		const rectOf = (el) => {
			if (!el) return null;
			const s = getComputedStyle(el);
			const r = el.getBoundingClientRect();
			if (s.display === "none" || s.visibility === "hidden" || Number(s.opacity) === 0 || r.width <= 0 || r.height <= 0) return null;
			return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, w: Math.round(r.width), h: Math.round(r.height) };
		};
		const marker = projected && mapRect ? { left: mapRect.left + projected.x - 122, top: mapRect.top + projected.y - 132, right: mapRect.left + projected.x + 122, bottom: mapRect.top + projected.y + 12 } : null;
		const phoneLayout = matchMedia("(max-width: 1023px)").matches;
				const occluderSelectors = phoneLayout ? [".cf__sheet", ".cw__stage-tools", ".ca-map__hud--br", ".ca-map__hud--info", ".maplibregl-ctrl-scale", ".ca-head"] : [".cf__subject", ".cf__compare", ".cf__geo", ".cf__crumb", ".cf__credit", ".cw__stage-tools", ".ca-map__hud--br", ".ca-map__hud--info", ".maplibregl-ctrl-scale", ".ca-head"];
		const occluders = occluderSelectors.map((selector) => ({ selector, rect: rectOf(document.querySelector(selector)) })).filter((o) => o.rect);
		const overlaps = marker ? occluders.filter(({ rect }) => marker.left < rect.right - 1 && marker.right > rect.left + 1 && marker.top < rect.bottom - 1 && marker.bottom > rect.top + 1).map((o) => o.selector) : ["no-marker"];
		const clearViewport = clear.length === 4 && mapRect ? { left: mapRect.left + clear[0], top: mapRect.top + clear[1], right: mapRect.left + clear[2], bottom: mapRect.top + clear[3] } : null;
		const markerInClear = Boolean(marker && clearViewport && marker.left >= clearViewport.left - 1 && marker.top >= clearViewport.top - 1 && marker.right <= clearViewport.right + 1 && marker.bottom <= clearViewport.bottom + 1);
		const canvas = map?.querySelector("canvas");
		const rootRect = root?.getBoundingClientRect();
		const img = panel?.querySelector(".cf__photo--home img");
		const figure = panel?.querySelector(".cf__photo--home");
		return {
			label,
			at: Math.round(performance.now()),
			url: location.pathname + location.search,
			clock: { t: new URL(location.href).searchParams.get("t"), date: new URL(location.href).searchParams.get("date") },
			depth: panel?.dataset.focusDepth ?? null,
			scope: state?.scope ?? null,
			hood: state?.hood ?? null,
			home: state?.home ?? null,
			title: panel?.querySelector(".cf__title")?.textContent?.trim() ?? null,
			price: panel?.querySelector(".cf__price")?.textContent?.trim().replace(/\s+/g, " ") ?? null,
			axis: panel?.querySelector(".cf__axis-ends span:last-child")?.textContent?.trim() ?? null,
			axisRescaled: panel?.dataset.axisRescaled ?? null,
			journey: root?.dataset.journey ?? null,
			frameOk: panel?.dataset.frameOk ?? null,
			fallback: panel?.dataset.frameFallback ?? null,
			mapLive: map?.dataset.atlasLive ?? null,
			mapRect: mapRect ? { x: Math.round(mapRect.left), y: Math.round(mapRect.top), w: Math.round(mapRect.width), h: Math.round(mapRect.height) } : null,
			rootRect: rootRect ? { w: Math.round(rootRect.width), h: Math.round(rootRect.height) } : null,
			canvas: canvas ? { w: canvas.clientWidth, h: canvas.clientHeight } : null,
			pad,
			clear: root?.dataset.focusClear ?? null,
			target: root?.dataset.focusTarget ?? null,
			projected: projected ? { x: Math.round(projected.x), y: Math.round(projected.y) } : null,
			markerInClear,
			markerOverlaps: overlaps,
			occluders,
			sheet: rectOf(panel?.querySelector(".cf__sheet")),
			subject: rectOf(panel?.querySelector(".cf__subject")),
			photo: img ? { complete: img.complete, naturalWidth: img.naturalWidth, widthAttr: img.getAttribute("width"), heightAttr: img.getAttribute("height"), figure: (() => { const r = figure?.getBoundingClientRect(); return r && r.width > 0 && r.height > 0 ? { left: r.left, top: r.top, right: r.right, bottom: r.bottom, w: r.width, h: r.height } : null; })() } : null,
			overflowX: document.documentElement.scrollWidth > innerWidth + 1,
			recenterVisible: root?.querySelector("[data-recenter]")?.hidden === false,
		};
	}, label);
}

async function capture(page, name, meta = {}) {
	const file = path.join(framesDir, name);
	await page.screenshot({ path: file, type: "jpeg", quality: 86, timeout: 300000 });
	const state = await snapshot(page, name);
	const entry = { file: path.relative(out, file), name, ...meta, capturedUtc: new Date().toISOString(), state };
	manifest.frames.push(entry);
	log("frame", name, JSON.stringify({ depth: entry.state.depth, title: entry.state.title, url: entry.state.url, clock: entry.state.clock, mapLive: entry.state.mapLive, markerInClear: entry.state.markerInClear, overlaps: entry.state.markerOverlaps, pad: entry.state.pad, clear: entry.state.clear, target: entry.state.target, projected: entry.state.projected, overflowX: entry.state.overflowX }));
	return entry;
}

async function clickInPage(page, selector) {
	return page.evaluate((sel) => {
		const el = document.querySelector(sel);
		if (!el) return { found: false };
		const ev = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, detail: 1 });
		const t0 = performance.now();
		el.dispatchEvent(ev);
		return { found: true, prevented: ev.defaultPrevented, dt: performance.now() - t0, pending: el.classList.contains("is-pending"), href: el.getAttribute("href") };
	}, selector);
}

async function runClip(page, name, meta, action) {
	const dir = path.join(out, "recordings");
	mkdirSync(dir, { recursive: true });
	let cdp = null;
	const frames = [];
	let started = false;
	try {
		cdp = await page.context().newCDPSession(page);
		cdp.on("Page.screencastFrame", (frame) => {
			frames.push({ data: frame.data, metadata: frame.metadata ?? null });
			cdp.send("Page.screencastFrameAck", { sessionId: frame.sessionId }).catch(() => {});
		});
		await cdp.send("Page.startScreencast", { format: "jpeg", quality: 72, everyNthFrame: 1 });
		started = true;
	} catch {}
	let result;
	try {
		result = await action();
		await sleep(280);
	} finally {
		if (started && cdp) await cdp.send("Page.stopScreencast").catch(() => {});
		if (cdp) await cdp.detach().catch(() => {});
	}
	const clipFrames = [];
	for (let i = 0; i < frames.length; i += 1) {
		const file = path.join(dir, `${name}-${String(i).padStart(3, "0")}.jpg`);
		writeFileSync(file, Buffer.from(frames[i].data, "base64"));
		clipFrames.push({ file: path.relative(out, file), timestamp: frames[i].metadata?.timestamp ?? null });
	}
	manifest.clips.push({ name, ...meta, frameCount: clipFrames.length, frames: clipFrames });
	log("clip", name, "frames=" + clipFrames.length);
	return result;
}

async function waitDepth(page, depth, scope, home, timeout = 400000) {
	return waitFor(page, ({ depth, scope, home }) => {
		const panel = document.querySelector("[data-focus-panel]");
		const state = document.querySelector("[data-workspace]")?.__atlasWorkspaceApi?.state?.();
		if (!panel || panel.dataset.focusDepth !== depth) return false;
		if (scope && state?.scope !== scope) return false;
		if (home !== undefined && state?.home !== home) return false;
		return Boolean(panel.querySelector(".cf__title"));
	}, { depth, scope, home }, timeout, 200);
}

async function settle(page, timeout = 60000) {
	await waitFor(page, () => {
		const root = document.querySelector("[data-workspace]");
		return root?.dataset.journey !== "moving" && !(window.__atlasMap?.raw?.isMoving?.());
	}, null, timeout, 150);
	await sleep(250);
}

function attachPoseLog(page) {
	return page.evaluate(() => {
		window.__p4poses = [];
		const map = document.querySelector("[data-map]");
		map?.addEventListener("atlas:workspace-pose", (event) => {
			const d = event.detail ?? {};
			window.__p4poses.push({ at: Math.round(performance.now()), travelling: Boolean(d.travelling), final: Boolean(d.final), center: Array.isArray(d.center) ? [Number(d.center[0]), Number(d.center[1])] : null, zoom: Number.isFinite(Number(d.zoom)) ? Number(d.zoom) : null, pitch: Number.isFinite(Number(d.pitch)) ? Number(d.pitch) : null, bearing: Number.isFinite(Number(d.bearing)) ? Number(d.bearing) : null, progress: d.progress ?? null });
			if (window.__p4poses.length > 4000) window.__p4poses.splice(0, 2000);
		});
	});
}

try {
	/* ------------------------------------------------------------------------------------
	 * DESKTOP DAY JOURNEY (region -> city -> neighbourhood -> home -> reverse), then
	 * manual drag, recenter, interruption frames, then NIGHT reload at desktop + phone.
	 * ---------------------------------------------------------------------------------- */
	const desktopContext = await browser.newContext({ viewport: desktop, deviceScaleFactor: 1, locale: "en-US", timezoneId: "America/Cancun" });
	const dpage = await desktopContext.newPage();
	dpage.setDefaultTimeout(400000);
	const desktopErrors = [];
	dpage.on("pageerror", (error) => desktopErrors.push(String(error).slice(0, 300)));
	dpage.on("console", (message) => { if (message.type() === "error" && !/Failed to load resource.*404/.test(message.text())) desktopErrors.push(message.text().slice(0, 300)); });

	await dpage.goto(`${base}/explore?focus=unfolded&${DAY}`, { waitUntil: "domcontentloaded", timeout: 400000 });
	await dpage.waitForTimeout(400);
	await capture(dpage, "region-desktop-day.jpg", { journey: "desktop-day", phase: "region", viewport: "desktop", scene: "day" });
	const regionClick = await clickInPage(dpage, "[data-focus-entry]");
	await waitFor(dpage, () => Boolean(document.querySelector("[data-workspace]")), null, 300000, 250);
	await attachPoseLog(dpage);
	await waitFor(dpage, () => document.querySelector("[data-map]")?.dataset.atlasLive === "1", null, 400000, 500);
	await waitFor(dpage, () => !document.querySelector("[data-atlas-entry]"), null, 6000, 120);
	await capture(dpage, "city-descent-desktop-day.jpg", { journey: "desktop-day", phase: "city-opening", viewport: "desktop", scene: "day", regionClick });
	await waitFor(dpage, () => performance.getEntriesByName("atlas:arrival-settled").length > 0, null, 120000, 400);
	await settle(dpage, 30000);
	await capture(dpage, "city-desktop-day.jpg", { journey: "desktop-day", phase: "city", viewport: "desktop", scene: "day" });

	const hoodStep = await runClip(dpage, "city-to-hood-desktop-day", { viewport: "desktop", scene: "day", phase: "city-to-hood" }, async () => {
		const hoodClick = await clickInPage(dpage, '[data-focus-panel] .cf__entry-link[data-entry-name="Aldea Zama"]');
		await waitDepth(dpage, "neighbourhood", "neighbourhood", null);
		await sleep(120);
		await capture(dpage, "hood-transition-desktop-day.jpg", { journey: "desktop-day", phase: "hood-transition", viewport: "desktop", scene: "day", hoodClick });
		await settle(dpage, 20000);
		await capture(dpage, "hood-desktop-day.jpg", { journey: "desktop-day", phase: "hood", viewport: "desktop", scene: "day" });
		return { hoodClick };
	});
	const hoodClick = hoodStep.hoodClick;

	const homeStep = await runClip(dpage, "hood-to-home-desktop-day", { viewport: "desktop", scene: "day", phase: "hood-to-home" }, async () => {
		const homeClick = await clickInPage(dpage, '[data-focus-panel] .cf__home-link[href*="dev=the-curve"]');
		await waitDepth(dpage, "home", "home", "the-curve");
		await sleep(120);
		await capture(dpage, "home-transition-desktop-day.jpg", { journey: "desktop-day", phase: "home-transition", viewport: "desktop", scene: "day", homeClick });
		await settle(dpage, 20000);
		await capture(dpage, "home-desktop-day.jpg", { journey: "desktop-day", phase: "home", viewport: "desktop", scene: "day" });
		return { homeClick };
	});
	const homeClick = homeStep.homeClick;

	// Reverse (Escape mid-flight after another home choice) with a real compositor frame clip.
	const reverseClick = await runClip(dpage, "reverse-desktop-day", { viewport: "desktop", scene: "day", phase: "reverse" }, async () => {
		const clicked = await clickInPage(dpage, '[data-focus-panel] .cf__home-link[href*="dev=santos"]');
		await waitDepth(dpage, "home", "home", "santos");
		await sleep(240);
		await dpage.evaluate(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
		await capture(dpage, "reverse-mid-desktop-day.jpg", { journey: "desktop-day", phase: "reverse", viewport: "desktop", scene: "day", reverseClick: clicked });
		await waitDepth(dpage, "neighbourhood", "neighbourhood", null);
		await settle(dpage, 20000);
		await capture(dpage, "reverse-settled-desktop-day.jpg", { journey: "desktop-day", phase: "reverse-settled", viewport: "desktop", scene: "day" });
		return clicked;
	});
	manifest.journeys.desktopDay = { viewport: desktop, scene: "day", clock: DAY, regionClick, hoodClick, homeClick, reverseClick, errors: [...desktopErrors], poses: await dpage.evaluate(() => window.__p4poses.slice(-400)) };

	// Manual drag + recenter with a real compositor frame clip.
	await runClip(dpage, "manual-drag-recenter-desktop-day", { viewport: "desktop", scene: "day", phase: "manual-drag-recenter" }, async () => {
		const mapBox = await dpage.locator("[data-map]").boundingBox();
		await dpage.mouse.move(mapBox.x + mapBox.width * 0.78, mapBox.y + mapBox.height * 0.45);
		await dpage.mouse.down();
		await dpage.mouse.move(mapBox.x + mapBox.width * 0.56, mapBox.y + mapBox.height * 0.3, { steps: 5 });
		await dpage.mouse.up();
		await waitFor(dpage, () => {
			const root = document.querySelector("[data-workspace]");
			return root?.__atlasWorkspaceApi?.state?.()?.camera === "manual" && root?.querySelector("[data-recenter]")?.hidden === false;
		}, null, 5000, 100);
		await sleep(300);
		await capture(dpage, "manual-drag-desktop-day.jpg", { journey: "desktop-day", phase: "manual-drag", viewport: "desktop", scene: "day" });
		await clickInPage(dpage, '[data-recenter]');
		await settle(dpage, 20000);
		await capture(dpage, "recentered-desktop-day.jpg", { journey: "desktop-day", phase: "recentered", viewport: "desktop", scene: "day" });
		return { recenterClicked: true };
	});

	// Interruption frames at ~10/50/90%: warm target fragments so the second click splices into a
	// live flight, schedule from a MutationObserver with one fresh timer, and record a real clip.
	await dpage.evaluate(() => {
		const root = document.querySelector("[data-workspace]");
		window.__p4settled = 0;
		root.addEventListener("atlas:workspace-settled", () => { window.__p4settled += 1; });
	});
	for (const slug of ["santos", "muwan"]) {
		await clickInPage(dpage, `[data-focus-panel] .cf__home-link[href*="dev=${slug}"]`);
		await waitDepth(dpage, "home", "home", slug);
		await settle(dpage, 20000);
		await dpage.evaluate(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
		await waitDepth(dpage, "neighbourhood", "neighbourhood", null);
		await settle(dpage, 20000);
	}
	const pairs = [["the-curve", "santos"], ["mareah", "muwan"], ["the-curve", "santos"]];
	for (const [index, targetFraction] of [0.1, 0.5, 0.9].entries()) {
		await dpage.evaluate(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
		await waitDepth(dpage, "neighbourhood", "neighbourhood", null);
		await settle(dpage, 20000);
		const [from, to] = pairs[index];
		await runClip(dpage, `interrupt-${Math.round(targetFraction * 100)}-desktop-day`, { viewport: "desktop", scene: "day", phase: `interrupt-${Math.round(targetFraction * 100)}` }, async () => {
			const clickResult = await dpage.evaluate(async ({ from, to, targetFraction }) => {
				const root = document.querySelector("[data-workspace]");
				const state = () => root.__atlasWorkspaceApi?.state?.();
				const click = (slug) => {
					const el = document.querySelector(`[data-focus-panel] .cf__home-link[href*="dev=${slug}"]`);
					if (!el) return false;
					el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, detail: 1 }));
					return true;
				};
				const waitMoving = new Promise((resolve) => {
					let guard = false;
					const done = (value) => { if (guard) return; guard = true; observer.disconnect(); clearTimeout(fallback); resolve(value); };
					const check = () => { if (state()?.home === from && root.dataset.journey === "moving") done(true); };
					const observer = new MutationObserver(check);
					observer.observe(root, { attributes: true, attributeFilter: ["data-journey"] });
					const fallback = setTimeout(() => done(false), 20000);
					check();
				});
				const clickedFirst = click(from);
				const committed = await waitMoving;
				const tStart = performance.now();
				const settledAtStart = window.__p4settled;
				await new Promise((resolve) => setTimeout(resolve, Math.max(0, targetFraction * 850 - 25)));
				const elapsedMs = performance.now() - tStart;
				const settledBeforeSecond = window.__p4settled;
				const journeyAtSecond = root.dataset.journey;
				const clickedSecond = click(to);
				return { from, to, targetFraction, clickedFirst, clickedSecond, committed, elapsedMs, fraction: elapsedMs / 850, settledAtStart, settledBeforeSecond, journeyAtSecond };
			}, { from, to, targetFraction });
			await sleep(120);
			const frame = await capture(dpage, `interrupt-${Math.round(targetFraction * 100)}-desktop-day.jpg`, { journey: "desktop-day", phase: `interrupt-${Math.round(targetFraction * 100)}`, viewport: "desktop", scene: "day", clickResult });
			await waitDepth(dpage, "home", "home", to);
			await settle(dpage, 20000);
			const final = await snapshot(dpage, `interrupt-${Math.round(targetFraction * 100)}-final`);
			manifest.interruptions.push({ ...clickResult, frame: frame.file, final: { home: final.home, url: final.url, markerInClear: final.markerInClear, overlaps: final.markerOverlaps, projected: final.projected, target: final.target } });
			log("interruption", JSON.stringify(manifest.interruptions.at(-1)));
			return clickResult;
		});
	}

	// Night frames: reload at desktop direct home night clock, then resize phone.
	await dpage.goto(`${base}/explore?focus=unfolded&city=tulum&hood=aldea%20zama&dev=muwan&${NIGHT}`, { waitUntil: "domcontentloaded", timeout: 400000 });
	await waitFor(dpage, () => document.querySelector("[data-map]")?.dataset.atlasLive === "1", null, 400000, 500);
	await settle(dpage, 40000);
	await capture(dpage, "home-desktop-night.jpg", { journey: "night", phase: "home", viewport: "desktop", scene: "night" });
	// In-place night city/hood frames (same night map/style; panel fragments keep t=21:00&date).
	await clickInPage(dpage, '[data-focus-panel] .cf__crumb-link[href*="city=tulum"]');
	await waitDepth(dpage, "city", "city", null, 30000);
	await settle(dpage, 20000);
	await capture(dpage, "city-desktop-night.jpg", { journey: "night", phase: "city", viewport: "desktop", scene: "night" });
	await clickInPage(dpage, '[data-focus-panel] .cf__entry-link[data-entry-name="Aldea Zama"]');
	await waitDepth(dpage, "neighbourhood", "neighbourhood", null, 30000);
	await settle(dpage, 20000);
	await capture(dpage, "hood-desktop-night.jpg", { journey: "night", phase: "hood", viewport: "desktop", scene: "night" });
	await clickInPage(dpage, '[data-focus-panel] .cf__home-link[href*="dev=the-curve"]');
	await waitDepth(dpage, "home", "home", "the-curve", 30000);
	await settle(dpage, 20000);
	await dpage.setViewportSize(phone);
	await sleep(900);
	await settle(dpage, 20000);
	await capture(dpage, "home-phone-night.jpg", { journey: "night", phase: "home", viewport: "phone", scene: "night" });
	await clickInPage(dpage, '[data-focus-panel] .cf__crumb-link[href*="city=tulum"]');
	await waitDepth(dpage, "city", "city", null, 30000);
	await settle(dpage, 20000);
	await capture(dpage, "city-phone-night.jpg", { journey: "night", phase: "city", viewport: "phone", scene: "night" });
	await clickInPage(dpage, '[data-focus-panel] .cf__entry-link[data-entry-name="Aldea Zama"]');
	await waitDepth(dpage, "neighbourhood", "neighbourhood", null, 30000);
	await settle(dpage, 20000);
	await capture(dpage, "hood-phone-night.jpg", { journey: "night", phase: "hood", viewport: "phone", scene: "night" });
	await desktopContext.close();

	/* ------------------------------------------------------------------------------------
	 * PHONE DAY JOURNEY (390x844, isMobile/hasTouch): region -> city -> hood -> home -> reverse.
	 * ---------------------------------------------------------------------------------- */
	const phoneContext = await browser.newContext({ viewport: phone, deviceScaleFactor: 1, isMobile: true, hasTouch: true, locale: "en-US", timezoneId: "America/Cancun" });
	const ppage = await phoneContext.newPage();
	ppage.setDefaultTimeout(400000);
	const phoneErrors = [];
	ppage.on("pageerror", (error) => phoneErrors.push(String(error).slice(0, 300)));
	ppage.on("console", (message) => { if (message.type() === "error" && !/Failed to load resource.*404/.test(message.text())) phoneErrors.push(message.text().slice(0, 300)); });
	await ppage.goto(`${base}/explore?focus=unfolded&${DAY}`, { waitUntil: "domcontentloaded", timeout: 400000 });
	await ppage.waitForTimeout(400);
	await capture(ppage, "region-phone-day.jpg", { journey: "phone-day", phase: "region", viewport: "phone", scene: "day" });
	const pRegionClick = await clickInPage(ppage, "[data-focus-entry]");
	await waitFor(ppage, () => Boolean(document.querySelector("[data-workspace]")), null, 300000, 250);
	await attachPoseLog(ppage);
	await waitFor(ppage, () => document.querySelector("[data-map]")?.dataset.atlasLive === "1", null, 400000, 500);
	await waitFor(ppage, () => !document.querySelector("[data-atlas-entry]"), null, 6000, 120);
	await capture(ppage, "city-descent-phone-day.jpg", { journey: "phone-day", phase: "city-opening", viewport: "phone", scene: "day", regionClick: pRegionClick });
	await waitFor(ppage, () => performance.getEntriesByName("atlas:arrival-settled").length > 0, null, 120000, 400);
	await settle(ppage, 30000);
	await capture(ppage, "city-phone-day.jpg", { journey: "phone-day", phase: "city", viewport: "phone", scene: "day" });
	const pHoodClick = await clickInPage(ppage, '[data-focus-panel] .cf__entry-link[data-entry-name="Aldea Zama"]');
	await waitDepth(ppage, "neighbourhood", "neighbourhood", null);
	await settle(ppage, 20000);
	await capture(ppage, "hood-phone-day.jpg", { journey: "phone-day", phase: "hood", viewport: "phone", scene: "day", hoodClick: pHoodClick });
	const pHomeClick = await clickInPage(ppage, '[data-focus-panel] .cf__home-link[href*="dev=the-curve"]');
	await waitDepth(ppage, "home", "home", "the-curve");
	await sleep(120);
	await capture(ppage, "home-transition-phone-day.jpg", { journey: "phone-day", phase: "home-transition", viewport: "phone", scene: "day", homeClick: pHomeClick });
	await settle(ppage, 20000);
	await capture(ppage, "home-phone-day.jpg", { journey: "phone-day", phase: "home", viewport: "phone", scene: "day" });
	await ppage.evaluate(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
	await waitDepth(ppage, "neighbourhood", "neighbourhood", null);
	await settle(ppage, 20000);
	await capture(ppage, "reverse-phone-day.jpg", { journey: "phone-day", phase: "reverse-settled", viewport: "phone", scene: "day" });
	manifest.journeys.phoneDay = { viewport: phone, scene: "day", clock: DAY, regionClick: pRegionClick, hoodClick: pHoodClick, homeClick: pHomeClick, errors: [...phoneErrors], poses: await ppage.evaluate(() => window.__p4poses.slice(-400)) };
	await phoneContext.close();
} catch (error) {
	manifest.failures.push(String(error?.stack ?? error).slice(0, 1500));
	log("CAPTURE_ERROR", String(error).slice(0, 800));
} finally {
	await browser.close().catch(() => {});
}

writeFileSync(path.join(out, "frames", "capture.json"), JSON.stringify(manifest, null, 2));
log("capture done", JSON.stringify({ frames: manifest.frames.length, clips: manifest.clips.length, interruptionFrames: manifest.interruptions.length, failures: manifest.failures.length, errors: { desktop: manifest.journeys.desktopDay?.errors?.length ?? null, phone: manifest.journeys.phoneDay?.errors?.length ?? null } }));
process.exitCode = manifest.failures.length ? 1 : 0;
