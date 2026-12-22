#!/usr/bin/env node
/**
 * Narrow-phone world-first sheet verification (Chromium headless + SwiftShader software WebGL).
 *
 * Proves the <=760px phone layout: a slim 44px site header over a full-height 3D world, a
 * bottom browsing sheet with peek / half / full snap states over the world (never stacked
 * under it and never scrolling the page), handle tap/drag and keyboard snapping, pin ->
 * half Detail -> Close -> peek with the pre-detail camera restored, and the pin anchored on
 * its runtime GPS projection. Covers 375x667, 320x568, 390x844 portrait and 667x375 landscape
 * in EN and ES, with screenshots for peek, half listing open, full list and after close.
 *
 *   node scripts/verify-atlas-phone-world-sheet.mjs [baseUrl] [--out=dir]
 *   PHONE_WS_ONLY=375x667 (optional debug filter)
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const base = (process.argv.find((arg) => /^https?:\/\//.test(arg)) ?? "http://127.0.0.1:4393").replace(/\/$/, "");
const outArg = process.argv.find((arg) => arg.startsWith("--out="));
const outDir = outArg ? outArg.slice(6) : new URL("../docs/evidence/atlas-website-readiness/w4/phone-world-sheet/", import.meta.url).pathname;
const shotDir = join(outDir, "screenshots");
mkdirSync(shotDir, { recursive: true });

const results = [];
const evidence = { viewports: {}, home: {} };
const check = (ok, label, detail = "") => {
	const pass = Boolean(ok);
	results.push({ pass, label, detail: String(detail) });
	if (!pass) console.log(`FAIL ${label}${detail ? ` — ${detail}` : ""}`);
};

const VIEWPORTS = [
	{ name: "375x667", width: 375, height: 667 },
	{ name: "320x568", width: 320, height: 568 },
	{ name: "390x844", width: 390, height: 844 },
	{ name: "667x375", width: 667, height: 375 },
];
const LOCALES = ["en", "es"];
const only = process.env.PHONE_WS_ONLY || "";

const browser = await chromium.launch({ args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader"] });

const waitWorld = async (page) => {
	await page.waitForFunction(() => document.querySelector("[data-explore]")?.classList.contains("is-world-live"), null, { timeout: 120000 });
	await page.waitForFunction(() => {
		const st = document.querySelector("[data-explore]")?.__atlasWorld?.getState?.();
		return st && (st.status === "ready" || st.status === "complete");
	}, null, { timeout: 120000 }).catch(() => {});
	await page.evaluate(() => { try { document.querySelector("[data-explore]")?.__atlasWorld?.skipOpening?.(); } catch { /* renderer owns opening */ } });
	await page.waitForTimeout(900);
};
const settleCamera = async (page, quietMs = 350, maxMs = 8000) => {
	const started = Date.now();
	let last = "";
	let since = Date.now();
	while (Date.now() - started < maxMs) {
		const now = await page.evaluate(() => {
			const cam = document.querySelector("[data-explore]")?.__atlasWorld?.getCamera?.();
			return cam ? JSON.stringify(cam.pose, (k, v) => (typeof v === "number" ? Math.round(v * 1000) / 1000 : v)) : "";
		});
		if (now !== last) { last = now; since = Date.now(); }
		else if (Date.now() - since >= quietMs) return true;
		await page.waitForTimeout(80);
	}
	return false;
};

const readState = (page) => page.evaluate(() => {
	const ce = document.querySelector(".ce");
	const header = document.querySelector(".ca-head")?.getBoundingClientRect();
	const stage = document.querySelector(".ce__stage")?.getBoundingClientRect();
	const canvas = (document.querySelector(".ce__world canvas") ?? document.querySelector(".ce canvas"))?.getBoundingClientRect();
	const head = document.querySelector(".ce__phone-head")?.getBoundingClientRect();
	const body = document.querySelector(".ce__sheet-body")?.getBoundingClientRect();
	const box = (sel) => {
		const el = document.querySelector(sel);
		if (!el) return null;
		const cs = getComputedStyle(el);
		const r = el.getBoundingClientRect();
		return {
			x: r.left, y: r.top, w: r.width, h: r.height, right: r.right, bottom: r.bottom,
			display: cs.display, visibility: cs.visibility, opacity: Number(cs.opacity),
			visible: r.width > 0 && r.height > 0 && cs.display !== "none" && cs.visibility !== "hidden",
		};
	};
	const close = box("[data-explore-phone-close]");
	const tabs = box(".p-tabs");
	const rows = document.querySelector(".rail .rows");
	const side = document.querySelector(".ce__sheet-body > .ce__side");
	const world = ce?.__atlasWorld;
	const cam = world?.getCamera?.();
	const round = (v) => (typeof v === "number" ? Math.round(v * 1000) / 1000 : v);
	return {
		path: location.pathname + location.search,
		lang: document.documentElement.lang,
		innerW: innerWidth, innerH: innerHeight,
		scrollH: document.documentElement.scrollHeight,
		scrollW: document.documentElement.scrollWidth,
		bodyScrollH: document.body.scrollHeight,
		overflowX: document.documentElement.scrollWidth - innerWidth,
		scrollX: window.scrollX, scrollY: window.scrollY,
		ready: ce?.classList.contains("is-sheet-ready") ?? false,
		worldLive: ce?.classList.contains("is-world-live") ?? false,
		snap: ce?.dataset.snap ?? null,
		sheet: ce?.dataset.sheet ?? null,
		tab: ce?.dataset.phoneTab ?? null,
		chrome: ce?.dataset.phoneChrome ?? null,
		selected: ce?.dataset.selected ?? null,
		worldSelection: world?.getState?.().selection?.slug ?? null,
		camera: cam?.pose ? Object.fromEntries(Object.entries(cam.pose).map(([k, v]) => [k, round(v)])) : null,
		header: header ? { top: header.top, bottom: header.bottom, height: header.height, width: header.width } : null,
		stage: stage ? { top: stage.top, bottom: stage.bottom, height: stage.height, width: stage.width } : null,
		canvas: canvas ? { left: canvas.left, top: canvas.top, right: canvas.right, bottom: canvas.bottom, width: canvas.width, height: canvas.height, coverage: (canvas.width * canvas.height) / (innerWidth * innerHeight) } : null,
		head: head ? { x: head.left, y: head.top, w: head.width, h: head.height, bottom: head.bottom, right: head.right } : null,
		body: body ? { x: body.left, y: body.top, w: body.width, h: body.height, bottom: body.bottom, right: body.right } : null,
		headTopRel: head && stage ? head.top - stage.top : null,
		bodyVisible: Boolean(body && body.width > 0 && body.height > 0 && getComputedStyle(document.querySelector(".ce__sheet-body")).display !== "none"),
		bodyHidden: document.querySelector("[data-explore-sheet-body]")?.hidden ?? null,
		summary: document.querySelector("[data-sheet-summary]")?.textContent?.replace(/\s+/g, " ").trim() ?? null,
		summaryBox: box("[data-sheet-summary]"),
		close, tabs,
		toggle: box("[data-explore-sheet-toggle]"),
		closeLabel: document.querySelector("[data-explore-phone-close]")?.getAttribute("aria-label") ?? null,
		toggleExpanded: document.querySelector("[data-explore-sheet-toggle]")?.getAttribute("aria-expanded") ?? null,
		controls: box("#controls"),
		mapTools: box("#mapTools"),
		compass: box("#compass"),
		btnNav: box("#btn-nav"),
		navPad: box("#navPad"),
		controlsDisplay: document.querySelector("#controls") ? getComputedStyle(document.querySelector("#controls")).display : null,
		mapToolsDisplay: document.querySelector("#mapTools") ? getComputedStyle(document.querySelector("#mapTools")).display : null,
		navPadHidden: document.querySelector("#navPad")?.hidden ?? null,
		rowsScroll: rows ? { scrollHeight: rows.scrollHeight, clientHeight: rows.clientHeight, overflowY: getComputedStyle(rows).overflowY, scrollTop: rows.scrollTop } : null,
		sideScroll: side ? { scrollHeight: side.scrollHeight, clientHeight: side.clientHeight, overflowY: getComputedStyle(side).overflowY, scrollTop: side.scrollTop } : null,
		detailTitle: document.querySelector("[data-listing-detail] .ld__title")?.textContent?.trim() ?? null,
		detailHasPhoto: Boolean(document.querySelector("[data-listing-detail] [data-detail-hero] img")),
		areaCardDisplay: document.querySelector("#areaPin .area-card") ? getComputedStyle(document.querySelector("#areaPin .area-card")).display : null,
		pinRing: (() => {
			const ring = document.querySelector("#areaPin .ring");
			if (!ring) return null;
			const r = ring.getBoundingClientRect();
			const cs = getComputedStyle(ring);
			return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height, visible: r.width > 0 && r.height > 0 && cs.display !== "none" && cs.visibility !== "hidden" };
		})(),
		leader: document.querySelector(".ce__leader")?.getAttribute("data-leader") ?? "none",
		liveTabs: [...document.querySelectorAll("button[data-phone-tab]")].map((b) => {
			const r = b.getBoundingClientRect();
			return { name: b.dataset.phoneTab, on: b.classList.contains("on"), x: r.left, y: r.top, w: r.width, h: r.height, right: r.right, bottom: r.bottom, text: b.textContent.replace(/\s+/g, " ").trim() };
		}),
		sheetHeadStyle: head ? { z: getComputedStyle(document.querySelector(".ce__phone-head")).zIndex } : null,
	};
});

const poseDelta = (a, b) => {
	if (!a || !b) return { world: Infinity, angle: Infinity };
	return {
		world: Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z),
		angle: Math.max(Math.abs(((a.headingDeg - b.headingDeg + 540) % 360) - 180), Math.abs(a.pitchDeg - b.pitchDeg)),
	};
};

const selectedPinProjection = (page, slug) => page.evaluate((slug) => {
	const ce = document.querySelector("[data-explore]");
	const world = ce.__atlasWorld;
	const payload = JSON.parse(ce.querySelector("[data-explore-payload]").textContent);
	const home = payload.homes[slug] ?? payload.compareHomes?.[slug];
	if (!home || home.lat === null || home.lng === null) return { ok: false, reason: "no coordinates" };
	const frame = world.coordinateFrame();
	const x = (home.lng - frame.originLonLat[0]) * frame.mPerDeg.m_lon;
	const z = -(home.lat - frame.originLonLat[1]) * frame.mPerDeg.m_lat;
	const pt = world.projectGround(x, z, 0.5);
	const canvas = ce.querySelector("canvas#c") ?? ce.querySelector("canvas");
	const cr = canvas.getBoundingClientRect();
	const area = document.querySelector("#areaPin");
	const ring = area?.querySelector(".ring")?.getBoundingClientRect() ?? null;
	if (!pt || !ring || ring.width <= 2) return { ok: false, pt, ring: ring ? { w: ring.width, h: ring.height } : null };
	const actual = { x: ring.left + ring.width / 2, y: ring.top + ring.height / 2 };
	const expected = { x: cr.left + pt.x, y: cr.top + pt.y };
	return {
		ok: true, behind: pt.behind,
		opacity: getComputedStyle(area).opacity,
		visibility: getComputedStyle(area).visibility,
		actual, expected,
		errorPx: Math.hypot(actual.x - expected.x, actual.y - expected.y),
	};
}, slug);

const shot = async (page, name) => {
	const file = join(shotDir, name);
	await page.screenshot({ path: file, type: "png", timeout: 120000, animations: "disabled" });
	return file;
};

for (const vp of VIEWPORTS) {
	if (only && only !== vp.name) continue;
	for (const locale of LOCALES) {
		const tag = `${vp.name} ${locale}`;
		const ctx = await browser.newContext({
			viewport: { width: vp.width, height: vp.height },
			locale: locale === "es" ? "es-MX" : "en-US",
			reducedMotion: "reduce",
			isMobile: true, hasTouch: true, deviceScaleFactor: 2,
		});
		const page = await ctx.newPage();
		page.setDefaultTimeout(120000);
		const errors = [];
		page.on("pageerror", (error) => errors.push(String(error)));
		const url = `${base}${locale === "es" ? "/es" : ""}/explore?city=tulum`;
		await page.goto(url, { waitUntil: "domcontentloaded", timeout: 120000 });
		await waitWorld(page);
		await settleCamera(page);
		const rec = { initial: null, dragUpMid: null, fullAfterDrag: null, peekAfterDrag: null, cycle: [], keyboard: {}, detail: null, afterClose: null, pin: null, home: null };

		const common = (s, stateLabel) => {
			check(s.ready && s.worldLive, `${tag} ${stateLabel}: sheet controller ready and live world mounted`, JSON.stringify({ ready: s.ready, live: s.worldLive }));
			check(s.scrollH === s.innerH, `${tag} ${stateLabel}: document scrollHeight equals viewport height (${s.innerH})`, `scrollH=${s.scrollH} innerH=${s.innerH}`);
			check(s.bodyScrollH <= s.innerH + 1, `${tag} ${stateLabel}: no body scroll under the world`, `bodyScrollH=${s.bodyScrollH} innerH=${s.innerH}`);
			check(s.overflowX <= 0, `${tag} ${stateLabel}: no horizontal overflow`, `overflowX=${s.overflowX} scrollW=${s.scrollW}`);
			check(s.header && Math.abs(s.header.top) <= 0.5 && s.header.height >= 40 && s.header.height <= 48, `${tag} ${stateLabel}: slim site header at top`, JSON.stringify(s.header));
			check(s.stage && s.canvas && s.canvas.top <= s.header.bottom + 1 && s.canvas.bottom >= s.innerH - 1 && s.canvas.left <= 1 && s.canvas.right >= s.innerW - 1, `${tag} ${stateLabel}: world canvas fills the viewport below the header`, JSON.stringify({ header: s.header?.bottom, stage: s.stage, canvas: s.canvas }));
		};

		// 1) Initial half sheet on the world, tabs and summary visible.
		const initial = await readState(page);
		rec.initial = initial;
		common(initial, "initial half");
		check(initial.snap === "half" && initial.sheet === "open" && initial.tab === "browse" && initial.chrome === "full", `${tag} initial: half sheet open on Browse with full world chrome`, JSON.stringify({ snap: initial.snap, sheet: initial.sheet, tab: initial.tab, chrome: initial.chrome }));
		check(initial.head && initial.stage && Math.abs(initial.headTopRel - initial.stage.height * 0.5) <= 1 && initial.head.h >= 70 && initial.body.y >= initial.head.bottom - 1 && Math.abs(initial.body.bottom - initial.innerH) <= 1, `${tag} half sheet: head at 50% of the stage, body runs to the bottom`, JSON.stringify({ head: initial.head, body: initial.body, stage: initial.stage }));
		check(initial.summary === (locale === "es" ? "145 casas · Tulum" : "145 homes · Tulum") && initial.summaryBox && initial.summaryBox.h <= 22 && initial.summaryBox.visible, `${tag} half sheet: one-line ${locale === "es" ? "ES" : "EN"} summary`, JSON.stringify({ summary: initial.summary, box: initial.summaryBox }));
		check(initial.close && initial.close.visible && initial.close.w >= 44 && initial.close.h >= 44 && initial.closeLabel === (locale === "es" ? "Cerrar" : "Close") && initial.toggleExpanded === "true", `${tag} half sheet: 44x44 localized close button`, JSON.stringify({ close: initial.close, label: initial.closeLabel }));
		check(initial.liveTabs.length === 3 && initial.liveTabs.every((t) => t.w > 30 && t.h >= 30 && t.x >= 0 && t.right <= initial.innerW) && initial.liveTabs.find((t) => t.name === "browse")?.on, `${tag} half sheet: Browse/Detail/Compare tabs fit and Browse is active`, JSON.stringify(initial.liveTabs));
		check(initial.rowsScroll && initial.rowsScroll.scrollHeight > initial.rowsScroll.clientHeight + 40 && /auto|scroll/.test(initial.rowsScroll.overflowY), `${tag} half sheet: listing rows scroll inside the sheet`, JSON.stringify(initial.rowsScroll));
		check(initial.controls && initial.controls.visible && initial.mapTools && initial.mapTools.visible && initial.compass.visible && initial.btnNav.visible, `${tag} half browse: world controls, compass and Move are visible`, JSON.stringify({ controls: initial.controls, mapTools: initial.mapTools }));
		const overlap = (a, b) => a && b && a.x < b.right && a.right > b.x && a.y < b.bottom && a.bottom > b.y;
		check(initial.controls && initial.mapTools && initial.controls.bottom <= initial.head.y - 2 && initial.mapTools.bottom <= initial.head.y - 2 && !overlap(initial.controls, initial.mapTools) && initial.controls.x >= 0 && initial.mapTools.right <= initial.innerW + 0.5, `${tag} half browse: controls and map tools stay clear of the sheet and of each other`, JSON.stringify({ controls: initial.controls, mapTools: initial.mapTools, headTop: initial.head?.y }));
		const tabBeforeDrag = initial.rowsScroll.scrollTop;
		await page.evaluate(() => { const rows = document.querySelector(".rail .rows"); if (rows) rows.scrollTop = 140; });
		const scrolled = await page.evaluate(() => document.querySelector(".rail .rows")?.scrollTop ?? 0);
		check(scrolled > tabBeforeDrag + 80, `${tag} half sheet: list scroll stays inside the sheet without moving the page`, `scrollTop=${scrolled} pageScrollY=${await page.evaluate(() => scrollY)}`);
		await page.evaluate(() => { const rows = document.querySelector(".rail .rows"); if (rows) rows.scrollTop = 0; });
		await shot(page, `${vp.name}-${locale}-01-half-browse.png`);

		// 2) Drag the handle up from half to full. The live drag override tracks the pointer.
		const toggleHalf = await page.locator("[data-explore-sheet-toggle]").boundingBox();
		const dragX = Math.round(toggleHalf.x + Math.min(140, toggleHalf.width * 0.5));
		const dragHalfY = Math.round(toggleHalf.y + Math.min(20, toggleHalf.height / 2));
		await page.mouse.move(dragX, dragHalfY);
		await page.mouse.down();
		await page.mouse.move(dragX, 8, { steps: 10 });
		rec.dragUpMid = await page.evaluate(() => {
			const ce = document.querySelector("[data-explore]");
			return { dragging: ce.dataset.sheetDragging ?? null, top: ce.style.getPropertyValue("--p-top"), headY: Math.round(document.querySelector(".ce__phone-head").getBoundingClientRect().top) };
		});
		await page.mouse.up();
		await page.waitForTimeout(380);
		const fullAfterDrag = await readState(page);
		rec.fullAfterDrag = fullAfterDrag;
		common(fullAfterDrag, "full list");
		check(rec.dragUpMid.dragging === "true" && rec.dragUpMid.top !== "" && rec.dragUpMid.headY < initial.head.y - 10, `${tag} drag: handle drag tracks the pointer live with --p-top and data-sheet-dragging`, JSON.stringify(rec.dragUpMid));
		check(fullAfterDrag.snap === "full" && fullAfterDrag.sheet === "open" && fullAfterDrag.head && Math.abs(fullAfterDrag.head.y - fullAfterDrag.stage.top) <= 1 && Math.abs(fullAfterDrag.body.bottom - fullAfterDrag.innerH) <= 1, `${tag} drag up: half snaps to the full sheet under the header`, JSON.stringify({ snap: fullAfterDrag.snap, head: fullAfterDrag.head, stage: fullAfterDrag.stage, body: fullAfterDrag.body }));
		check(fullAfterDrag.controlsDisplay === "none" && fullAfterDrag.mapToolsDisplay === "none" && (fullAfterDrag.navPadHidden === true || fullAfterDrag.navPad?.display === "none"), `${tag} full sheet: every world control is hidden under the sheet`, JSON.stringify({ controls: fullAfterDrag.controlsDisplay, mapTools: fullAfterDrag.mapToolsDisplay, navPadHidden: fullAfterDrag.navPadHidden, navPadDisplay: fullAfterDrag.navPad?.display }));
		check(fullAfterDrag.rowsScroll && fullAfterDrag.rowsScroll.scrollHeight > fullAfterDrag.rowsScroll.clientHeight + 40, `${tag} full sheet: list scrolls inside the full sheet`, JSON.stringify(fullAfterDrag.rowsScroll));
		await shot(page, `${vp.name}-${locale}-05-full-list.png`);

		// Drag down from full to peek.
		const toggleFull = await page.locator("[data-explore-sheet-toggle]").boundingBox();
		await page.mouse.move(Math.round(toggleFull.x + Math.min(140, toggleFull.width * 0.5)), Math.round(toggleFull.y + Math.min(20, toggleFull.height / 2)));
		await page.mouse.down();
		await page.mouse.move(8 + vp.width - 40, vp.height - 6, { steps: 14 });
		await page.mouse.up();
		await page.waitForTimeout(400);
		const peek = await readState(page);
		rec.peekAfterDrag = peek;
		common(peek, "peek");
		check(peek.snap === "peek" && peek.sheet === "closed" && peek.tab === "browse" && peek.bodyHidden === true && peek.bodyVisible === false, `${tag} drag down: full snaps to peek with the sheet body hidden`, JSON.stringify({ snap: peek.snap, sheet: peek.sheet, hidden: peek.bodyHidden, visible: peek.bodyVisible }));
		check(peek.head && Math.abs(peek.head.bottom - peek.innerH) <= 1 && peek.head.h <= 96 && peek.head.h >= 60, `${tag} peek: handle + summary + tabs strip is <= 96px at the bottom`, JSON.stringify({ head: peek.head }));
		check(peek.canvas && peek.canvas.coverage >= 0.85, `${tag} peek: world canvas covers >= 85% of the viewport (${peek.canvas ? (peek.canvas.coverage * 100).toFixed(1) : "?"}%)`, JSON.stringify(peek.canvas));
		check(peek.summary === (locale === "es" ? "145 casas · Tulum" : "145 homes · Tulum") && peek.close?.visible === false, `${tag} peek: one summary line, close control hidden`, JSON.stringify({ summary: peek.summary, close: peek.close }));
		check(peek.controlsDisplay === "none" && peek.compass?.visible && peek.btnNav?.visible && peek.mapTools && peek.mapTools.bottom <= peek.head.y - 2, `${tag} peek: crowded secondary chrome hidden, compass and Move stay above the sheet`, JSON.stringify({ controls: peek.controlsDisplay, mapTools: peek.mapTools, head: peek.head }));
		// Opening navPad at peek still stays clear of the sheet.
		await page.locator("#btn-nav").tap();
		await page.waitForTimeout(200);
		const navPeek = await page.evaluate(() => {
			const r = (s) => { const e = document.querySelector(s); if (!e) return null; const b = e.getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height, right: b.right, bottom: b.bottom }; };
			return { navPad: r("#navPad"), head: r(".ce__phone-head"), hidden: document.querySelector("#navPad")?.hidden, overflow: document.documentElement.scrollWidth - innerWidth };
		});
		check(navPeek.hidden === false && navPeek.navPad && navPeek.navPad.bottom <= navPeek.head.y - 2 && navPeek.navPad.x >= 0 && navPeek.navPad.right <= vp.width && navPeek.overflow <= 0, `${tag} peek navPad: movement pad floats above the sheet and inside the viewport`, JSON.stringify(navPeek));
		await page.locator("#navPadClose").tap();
		await page.waitForTimeout(120);
		await shot(page, `${vp.name}-${locale}-02-peek.png`);

		// 3) Tap the handle through peek -> half -> full -> peek.
		await page.waitForTimeout(200);
		const cycleExpected = ["half", "full", "peek"];
		for (const expected of cycleExpected) {
			await page.locator("[data-explore-sheet-toggle]").tap();
			await page.waitForTimeout(160);
			const s = await readState(page);
			rec.cycle.push({ expected, snap: s.snap, sheet: s.sheet, headTopRel: s.headTopRel });
			check(s.snap === expected && s.sheet === (expected === "peek" ? "closed" : "open"), `${tag} tap cycle: handle tap snaps to ${expected}`, JSON.stringify({ snap: s.snap, sheet: s.sheet, headTopRel: s.headTopRel }));
		}

		// 4) Keyboard support on the handle: arrows + Home + Enter/Space cycle.
		await page.locator("[data-explore-sheet-toggle]").focus();
		await page.keyboard.press("ArrowUp");
		await page.waitForTimeout(120);
		let k = await readState(page);
		check(k.snap === "half" && k.tab === "browse", `${tag} keyboard: ArrowUp snaps peek -> half`, `snap=${k.snap}`);
		await page.keyboard.press("ArrowUp");
		await page.waitForTimeout(120);
		k = await readState(page);
		check(k.snap === "full", `${tag} keyboard: ArrowUp snaps half -> full`, `snap=${k.snap}`);
		await page.keyboard.press("ArrowDown");
		await page.waitForTimeout(120);
		k = await readState(page);
		check(k.snap === "half", `${tag} keyboard: ArrowDown snaps full -> half`, `snap=${k.snap}`);
		await page.keyboard.press("Home");
		await page.waitForTimeout(120);
		k = await readState(page);
		check(k.snap === "peek" && k.sheet === "closed", `${tag} keyboard: Home snaps to peek`, `snap=${k.snap}`);
		await page.keyboard.press("Enter");
		await page.waitForTimeout(120);
		k = await readState(page);
		check(k.snap === "half" && k.sheet === "open", `${tag} keyboard: Enter on the handle snaps peek -> half`, `snap=${k.snap}`);
		await page.keyboard.press("Space");
		await page.waitForTimeout(120);
		k = await readState(page);
		check(k.snap === "full", `${tag} keyboard: Space on the handle snaps half -> full`, `snap=${k.snap}`);
		await page.keyboard.press("Space");
		await page.waitForTimeout(120);
		k = await readState(page);
		check(k.snap === "peek" && k.sheet === "closed", `${tag} keyboard: Space on the handle snaps full -> peek`, `snap=${k.snap}`);
		rec.keyboard = { finalSnap: k.snap, finalSheet: k.sheet };
		await page.waitForTimeout(250);

		// 5) Pin -> half Detail -> Close -> peek with camera restored.
		await settleCamera(page);
		const beforePin = await readState(page);
		const target = await page.evaluate(() => {
			const ce = document.querySelector(".ce");
			const head = document.querySelector(".ce__phone-head")?.getBoundingClientRect();
			const limit = (head?.top ?? innerHeight) - 8;
			const obstacles = [...document.querySelectorAll("#controls, #mapTools, #navPad, .ce__phone-head, .ca-head")]
				.filter((e) => getComputedStyle(e).display !== "none")
				.map((e) => e.getBoundingClientRect());
			const pins = [...document.querySelectorAll("#openingPins .aw4-pin[data-slug]")]
				.filter((e) => e.style.visibility === "visible" && parseFloat(e.style.opacity || "0") > 0.5);
			for (const e of pins) {
				const hit = e.querySelector(".aw4-pin-hit")?.getBoundingClientRect();
				if (!hit) continue;
				const x = hit.left + hit.width / 2, y = hit.top + hit.height / 2;
				if (y < 56 || y > limit || x < 16 || x > innerWidth - 16) continue;
				if (obstacles.some((c) => x >= c.left - 4 && x <= c.right + 4 && y >= c.top - 4 && y <= c.bottom + 4)) continue;
				const el = document.elementFromPoint(x, y);
				if (el === e || el?.closest?.(".aw4-pin") === e) return { slug: e.dataset.slug, title: e.getAttribute("title") || e.textContent.trim(), x, y };
			}
			return null;
		});
		check(Boolean(target), `${tag} pin: a visible world pin is tappable above the peek sheet`, JSON.stringify(target));
		if (target) {
			await page.mouse.click(target.x, target.y);
			await page.waitForTimeout(650);
			await settleCamera(page);
			const detail = await readState(page);
			rec.detail = detail;
			const proj = await selectedPinProjection(page, target.slug);
			const titleOf = await page.evaluate((slug) => {
				const payload = JSON.parse(document.querySelector("[data-explore-payload]").textContent);
				return payload.homes[slug]?.title ?? slug;
			}, target.slug);
			check(detail.snap === "half" && detail.sheet === "open" && detail.tab === "detail" && detail.selected === target.slug && detail.worldSelection === target.slug, `${tag} pin tap: opens Detail at the half sheet and selects ${target.slug}`, JSON.stringify({ snap: detail.snap, tab: detail.tab, selected: detail.selected, worldSelection: detail.worldSelection }));
			check(detail.detailTitle && detail.detailTitle === titleOf, `${tag} half Detail: the sheet names the tapped listing (${titleOf})`, `title=${detail.detailTitle}`);
			check(detail.head && detail.stage && Math.abs(detail.headTopRel - detail.stage.height * 0.5) <= 1 && detail.body && Math.abs(detail.body.bottom - detail.innerH) <= 1, `${tag} half Detail: sheet stays at half height with world visible above`, JSON.stringify({ head: detail.head, body: detail.body, stage: detail.stage }));
			check(detail.controlsDisplay === "none" && detail.compass?.visible && detail.btnNav?.visible && detail.mapTools && detail.head && detail.mapTools.bottom <= detail.head.y - 2, `${tag} half Detail: compact chrome hides secondary controls, compass and Move stay above the sheet`, JSON.stringify({ controls: detail.controlsDisplay, mapTools: detail.mapTools, head: detail.head }));
			check(proj.ok && !proj.behind && Number(proj.opacity) > 0.9 && proj.errorPx <= 1.5 && detail.pinRing && detail.pinRing.visible && detail.pinRing.y < detail.head.y - 20, `${tag} half Detail: selected pin is anchored on its runtime GPS projection above the sheet (<=1.5px)`, JSON.stringify({ proj, ring: detail.pinRing, sheetTop: detail.head?.y }));
			check(detail.leader === "on" && detail.areaCardDisplay === "none", `${tag} half Detail: leader stays on and the redundant world popup card steps aside`, JSON.stringify({ leader: detail.leader, card: detail.areaCardDisplay }));
			check(detail.sideScroll && detail.sideScroll.scrollHeight > detail.sideScroll.clientHeight + 20 && /auto|scroll/.test(detail.sideScroll.overflowY), `${tag} half Detail: detail content scrolls inside the sheet`, JSON.stringify(detail.sideScroll));
			check(detail.scrollH === detail.innerH && detail.overflowX <= 0, `${tag} half Detail: no page scroll and no horizontal overflow`, JSON.stringify({ scrollH: detail.scrollH, innerH: detail.innerH, overflowX: detail.overflowX }));
			await shot(page, `${vp.name}-${locale}-03-half-detail.png`);

			await page.locator("[data-explore-phone-close]").tap();
			await page.waitForTimeout(500);
			await settleCamera(page);
			const afterClose = await readState(page);
			rec.afterClose = afterClose;
			const delta = poseDelta(afterClose.camera, beforePin.camera);
			rec.cameraDelta = delta;
			common(afterClose, "after close");
			check(afterClose.snap === "peek" && afterClose.sheet === "closed" && afterClose.tab === "browse" && afterClose.selected === "" && afterClose.bodyHidden === true && afterClose.bodyVisible === false, `${tag} close: 44x44 Close returns Detail to peek Browse with no stacked page`, JSON.stringify({ snap: afterClose.snap, sheet: afterClose.sheet, tab: afterClose.tab, selected: afterClose.selected }));
			check(afterClose.head && Math.abs(afterClose.head.bottom - afterClose.innerH) <= 1 && afterClose.head.h <= 96, `${tag} close: sheet collapses to the peek strip`, JSON.stringify(afterClose.head));
			check(afterClose.canvas && afterClose.canvas.coverage >= 0.85, `${tag} close: world canvas covers >= 85% of the viewport (${afterClose.canvas ? (afterClose.canvas.coverage * 100).toFixed(1) : "?"}%)`, JSON.stringify(afterClose.canvas));
			check(delta.world <= 0.05 && delta.angle <= 0.2, `${tag} close: camera restored to the pre-detail pose`, JSON.stringify({ before: beforePin.camera, after: afterClose.camera, delta }));
			await shot(page, `${vp.name}-${locale}-04-after-close.png`);
			rec.pin = { target, proj, titleOf, cameraDelta: delta };
		}

		// 6) Compare at half height: compact chrome (secondary controls hidden, compass/Move kept),
		// all four numbered pins in the world strip above the sheet, CTA inside the sheet/viewport.
		if (rec.afterClose) {
			await page.locator("[data-explore-sheet-toggle]").tap();
			await page.waitForTimeout(180);
			await page.evaluate(() => {
				for (const slug of ["hygge", "mayan-view", "404-tulum", "sands-tulum"]) {
					document.querySelector(`[data-compare-toggle="${slug}"]`)?.click();
				}
			});
			await page.waitForTimeout(220);
			await page.locator('button[data-phone-tab="compare"]').tap();
			await page.waitForTimeout(700);
			await settleCamera(page);
			const cmp = await page.evaluate(() => {
				const ce = document.querySelector(".ce");
				const box = (el) => { if (!el) return null; const b = el.getBoundingClientRect(); const cs = getComputedStyle(el); return { x: b.left, y: b.top, w: b.width, h: b.height, right: b.right, bottom: b.bottom, visible: b.width > 0 && b.height > 0 && cs.display !== "none" && cs.visibility !== "hidden" }; };
				const header = document.querySelector(".ca-head").getBoundingClientRect();
				const head = document.querySelector(".ce__phone-head").getBoundingClientRect();
				const body = document.querySelector(".ce__sheet-body").getBoundingClientRect();
				const pins = [...document.querySelectorAll("#openingPins .aw4-pin.is-pick[data-slug]")].map((el) => {
					const r = el.querySelector(".aw4-pin-num").getBoundingClientRect();
					return { slug: el.dataset.slug, x: r.left, y: r.top, right: r.right, bottom: r.bottom, w: r.width, h: r.height, inside: r.top >= header.bottom && r.bottom <= head.top };
				});
				const visibleControls = [...document.querySelectorAll("#mapTools button")].filter((el) => { const b = el.getBoundingClientRect(); const cs = getComputedStyle(el); return b.width > 0 && b.height > 0 && cs.display !== "none" && cs.visibility !== "hidden"; }).map((el) => ({ id: el.id, ...box(el) }));
				const overlaps = [];
				for (const pin of pins) for (const c of visibleControls) if (pin.x < c.right && pin.right > c.x && pin.y < c.bottom && pin.bottom > c.y) overlaps.push(`${pin.slug}:${c.id}`);
				const cta = box(document.querySelector(".p-cta"));
				const cmpScroll = document.querySelector(".p-cmp");
				return {
					snap: ce.dataset.snap, sheet: ce.dataset.sheet, tab: ce.dataset.phoneTab,
					scrollH: document.documentElement.scrollHeight, innerH: innerHeight,
					overflowX: document.documentElement.scrollWidth - innerWidth,
					controlsDisplay: getComputedStyle(document.querySelector("#controls")).display,
					mapTools: box(document.querySelector("#mapTools")),
					compass: box(document.querySelector("#compass")), btnNav: box(document.querySelector("#btn-nav")),
					head: box(document.querySelector(".ce__phone-head")), body: box(document.querySelector(".ce__sheet-body")),
					pins, overlaps, cta, count: pins.length,
					cmp: cmpScroll ? { h: cmpScroll.clientHeight, sh: cmpScroll.scrollHeight, oy: getComputedStyle(cmpScroll).overflowY } : null,
				};
			});
			rec.compare = cmp;
			check(cmp.snap === "half" && cmp.sheet === "open" && cmp.tab === "compare" && cmp.count === 4 && cmp.scrollH === cmp.innerH && cmp.overflowX <= 0, `${tag} compare: half sheet with 4 picks, no page scroll or overflow`, JSON.stringify({ snap: cmp.snap, tab: cmp.tab, count: cmp.count, scrollH: cmp.scrollH, innerH: cmp.innerH, overflowX: cmp.overflowX }));
			check(cmp.controlsDisplay === "none" && cmp.compass?.visible && cmp.btnNav?.visible && cmp.mapTools?.visible && cmp.head && cmp.mapTools.bottom <= cmp.head.y - 2, `${tag} compare: compact chrome hides secondary controls and keeps compass/Move above the sheet`, JSON.stringify({ controls: cmp.controlsDisplay, mapTools: cmp.mapTools, head: cmp.head }));
			check(cmp.pins.every((p) => p.inside) && cmp.overlaps.length === 0, `${tag} compare: all four numbered pins sit in the world strip above the sheet without hitting map tools`, JSON.stringify({ pins: cmp.pins, overlaps: cmp.overlaps }));
			check(cmp.cta && cmp.cta.visible && cmp.cta.bottom <= cmp.innerH + 1 && cmp.body && cmp.cta.y >= cmp.body.y - 1 && cmp.body.bottom <= cmp.innerH + 1, `${tag} compare: Ask CTA stays inside the half sheet and viewport (not clipped)`, JSON.stringify({ cta: cmp.cta, body: cmp.body, innerH: cmp.innerH }));
			check(cmp.cmp && cmp.cmp.sh > cmp.cmp.h && /auto|scroll/.test(cmp.cmp.oy), `${tag} compare: values scroll inside the half sheet`, JSON.stringify(cmp.cmp));
			await shot(page, `${vp.name}-${locale}-07-compare.png`);
		}

		// 7) Home `/` opens on the world at peek: world starts under the slim header, controls
		// are one compact chip row + icon buttons, and the half sheet shows only the picker.
		// Start with a fresh sheet preference so the landing page opens on its default snap.
		await page.evaluate(() => { try { sessionStorage.removeItem("atlas:explore:sheet"); } catch { /* storage optional */ } });
		const homeUrl = `${base}${locale === "es" ? "/es" : ""}/`;
		const homeSummary = locale === "es" ? "145 casas · Tulum" : "145 homes · Tulum";
		const homeCloseLabel = locale === "es" ? "Cerrar" : "Close";
		const levelLabels = locale === "es" ? ["Ciudad", "Barrio", "Anuncio"] : ["City", "Neighbourhood", "Listing"];
		const flyLabel = locale === "es" ? "Recorrido aéreo" : "Aerial tour";
		const resetLabel = locale === "es" ? "Reiniciar vista" : "Reset view";
		const readHome = (label) => page.evaluate((label) => {
			const ce = document.querySelector(".ce");
			const q = (selector) => document.querySelector(selector);
			const box = (selector) => {
				const el = typeof selector === "string" ? q(selector) : selector;
				if (!el) return null;
				const r = el.getBoundingClientRect();
				const cs = getComputedStyle(el);
				return {
					x: r.left, y: r.top, top: r.top, left: r.left, w: r.width, h: r.height, right: r.right, bottom: r.bottom,
					display: cs.display, visibility: cs.visibility, opacity: Number(cs.opacity),
					fontSize: cs.fontSize, gap: cs.gap, borderRadius: cs.borderRadius,
					visible: r.width > 0 && r.height > 0 && cs.display !== "none" && cs.visibility !== "hidden" && Number(cs.opacity) > 0.01,
					scrollH: el.scrollHeight, clientH: el.clientHeight, scrollW: el.scrollWidth, clientW: el.clientWidth,
					overflowY: cs.overflowY,
				};
			};
			const header = box(".ca-head");
			const stage = box(".ce__stage");
			const canvas = box(".ce__world canvas");
			const head = box(".ce__phone-head");
			const body = box(".ce__sheet-body");
			const subject = box(".ce__subject");
			const picker = box(".ca-townpick");
			const rail = box(".rail");
			const subjectBody = box(".ce__subject-body");
			const close = box("[data-explore-phone-close]");
			const tabsBox = box(".p-tabs");
			const controls = box("#controls");
			const viewRow = box("#viewRow");
			const actionRow = box("#actionRow");
			const mapTools = box("#mapTools");
			const compass = box("#compass");
			const btnNav = box("#btn-nav");
			const viewBtns = [...document.querySelectorAll("#viewRow [data-view]")].map((el) => ({
				view: el.dataset.view, text: el.textContent.trim(), ...box(el),
			}));
			const fly = q("#btn-fly");
			const reset = q("#btn-reset");
			const action = (el) => el ? {
				...box(el), aria: el.getAttribute("aria-label"), title: el.getAttribute("title"), text: el.textContent.trim(),
			} : null;
			const items = [...document.querySelectorAll(".ca-townpick__item")];
			const itemInfo = items.map((el) => {
				const nameEl = el.querySelector(".ca-townpick__name");
				const metaEl = el.querySelector(".ca-townpick__meta");
				return {
					slug: el.dataset.homeTownPick ?? el.getAttribute("href") ?? "",
					name: nameEl?.textContent?.trim() ?? "",
					...box(el), nameBox: box(nameEl), metaBox: box(metaEl),
				};
			});
			const singleColumn = items.length >= 4 && items.every((el) => {
				const r = el.getBoundingClientRect();
				const first = items[0].getBoundingClientRect();
				return Math.abs(r.left - first.left) <= 1 && Math.abs(r.right - first.right) <= 1 && r.width > 120;
			});
			const itemsInsideSubject = Boolean(subject) && items.every((el) => {
				const r = el.getBoundingClientRect();
				return r.left >= subject.x - 1 && r.right <= subject.right + 1;
			});
			const rowsUnclipped = items.every((el) => {
				const r = el.getBoundingClientRect();
				const nameEl = el.querySelector(".ca-townpick__name");
				const metaEl = el.querySelector(".ca-townpick__meta");
				const inside = (child, parent) => {
					if (!child) return false;
					const c = child.getBoundingClientRect();
					return c.left >= parent.left - 1 && c.right <= parent.right + 1 && c.top >= parent.top - 1 && c.bottom <= parent.bottom + 1;
				};
				const noClip = (node) => !node || (node.scrollHeight <= node.clientHeight + 2 && node.scrollWidth <= node.clientWidth + 2);
				return el.scrollHeight <= el.clientHeight + 2 && el.scrollWidth <= el.clientWidth + 2 &&
					inside(nameEl, r) && inside(metaEl, r) && noClip(nameEl) && noClip(metaEl);
			});
			const scroller = q(".ce__subject");
			const reachable = [];
			if (scroller && items.length) {
				const prev = scroller.scrollTop;
				const sc0 = scroller.getBoundingClientRect();
				for (const el of items) {
					const r0 = el.getBoundingClientRect();
					scroller.scrollTop = Math.max(0, scroller.scrollTop + (r0.top - sc0.top) - 2);
					const sr = scroller.getBoundingClientRect();
					const r = el.getBoundingClientRect();
					reachable.push(r.top >= sr.top - 1 && r.bottom <= sr.bottom + 1 && r.left >= sr.left - 1 && r.right <= sr.right + 1);
				}
				scroller.scrollTop = prev;
			}
			const rowCount = document.querySelectorAll("[data-rail-row]").length;
			const railSelects = document.querySelectorAll(".rail .ctl select").length;
			const railSum = box(".rail .sum");
			const railCtl = box(".rail .ctl");
			const railHead = box(".rail .listhead");
			const railRows = box(".rail .rows");
			const railInScroller = scroller && rail ? Boolean(subject && rail.bottom <= subject.y + scroller.scrollHeight + 2) : false;
			const hiddenSiblings = [...(document.querySelector("main.ca-main")?.children ?? [])].filter((el) => !el.matches(".ca-home-world") && getComputedStyle(el).display !== "none").map((el) => `${el.tagName}.${String(el.className).slice(0, 40)}`);
			const homeWorld = q("main.ca-main > .ca-home-world");
			const headerBottom = header ? header.bottom : 0;
			const sheetTop = head ? head.y : headerBottom;
			return {
				label,
				innerW: innerWidth, innerH: innerHeight,
				scrollH: document.documentElement.scrollHeight,
				bodyScrollH: document.body.scrollHeight,
				overflowX: document.documentElement.scrollWidth - innerWidth,
				scrollY: window.scrollY,
				ready: ce?.classList.contains("is-sheet-ready") ?? false,
				worldLive: ce?.classList.contains("is-world-live") ?? false,
				path: location.pathname + location.search,
				lang: document.documentElement.lang,
				surface: ce?.dataset.surface ?? null,
				snap: ce?.dataset.snap ?? null,
				sheet: ce?.dataset.sheet ?? null,
				tab: ce?.dataset.phoneTab ?? null,
				summary: q("[data-sheet-summary]")?.textContent?.replace(/\s+/g, " ").trim() ?? null,
				header, stage, canvas, head, body, subject, picker, rail, subjectBody, close, tabsBox, controls, viewRow, actionRow, mapTools, compass, btnNav,
				canvasTopDiff: canvas && header ? canvas.top - header.bottom : null,
				worldUncovered: (sheetTop - headerBottom) / innerHeight,
				headTopRel: head && stage ? head.y - stage.y : null,
				closeLabel: q("[data-explore-phone-close]")?.getAttribute("aria-label") ?? null,
				homeWorldHeight: homeWorld?.getBoundingClientRect().height ?? null,
				hiddenSiblings,
				viewBtns, fly: action(fly), reset: action(reset),
				items: itemInfo,
				singleColumn,
				itemsInsideSubject,
				rowsUnclipped,
				reachable,
				railSelects,
				railSum, railCtl, railHead, railRows, railInScroller,
				rowCount,
				bodyHidden: q("[data-explore-sheet-body]")?.hidden ?? null,
				bodyVisible: Boolean(body && body.visible),
				subjectScrollable: Boolean(subject && subject.scrollH > subject.clientH + 1),
			};
		}, label);
		await page.goto(homeUrl, { waitUntil: "domcontentloaded", timeout: 120000 });
		await waitWorld(page);
		await settleCamera(page);
		const homePeek = await readHome("peek");
		rec.home = { peek: homePeek };
		evidence.home[`${vp.name} ${locale}`] = rec.home;
		check(homePeek.ready && homePeek.worldLive && homePeek.surface === "home" && homePeek.snap === "peek" && homePeek.sheet === "closed" && homePeek.tab === "browse" && homePeek.bodyHidden === true && homePeek.bodyVisible === false, `${tag} Home initial: world-first peek sheet on Browse with body hidden`, JSON.stringify({ snap: homePeek.snap, sheet: homePeek.sheet, tab: homePeek.tab, surface: homePeek.surface, hidden: homePeek.bodyHidden }));
		check(homePeek.scrollH === homePeek.innerH && homePeek.bodyScrollH <= homePeek.innerH + 1 && homePeek.overflowX <= 0 && homePeek.scrollY === 0, `${tag} Home: page never scrolls and has no horizontal overflow`, JSON.stringify({ scrollH: homePeek.scrollH, bodyScrollH: homePeek.bodyScrollH, innerH: homePeek.innerH, overflowX: homePeek.overflowX }));
		check(homePeek.header && homePeek.header.h >= 40 && homePeek.header.h <= 48 && homePeek.header.top <= 0.5 && Math.abs(homePeek.canvasTopDiff) <= 2 && homePeek.stage && Math.abs(homePeek.stage.y - homePeek.header.bottom) <= 2, `${tag} Home: world canvas starts at the header bottom (<=2px)`, JSON.stringify({ header: homePeek.header, stage: homePeek.stage, canvas: homePeek.canvas, diff: homePeek.canvasTopDiff }));
		check(homePeek.worldUncovered >= 0.55, `${tag} Home initial: world leaves >=55% of the viewport uncovered at ${homePeek.snap}`, `uncovered=${(homePeek.worldUncovered * 100).toFixed(1)}%`);
		check(homePeek.summary === homeSummary && homePeek.head && Math.abs(homePeek.head.bottom - homePeek.innerH) <= 1 && homePeek.head.h <= 96, `${tag} Home peek: one-line localized summary in the bottom strip`, JSON.stringify({ summary: homePeek.summary, head: homePeek.head }));
		check(homePeek.hiddenSiblings.length === 0 && homePeek.homeWorldHeight !== null && homePeek.homeWorldHeight >= homePeek.innerH - homePeek.header.h - 1, `${tag} Home: stacked page sections are hidden under the world-first layout`, JSON.stringify({ hiddenSiblings: homePeek.hiddenSiblings, homeWorldHeight: homePeek.homeWorldHeight }));
		const viewTexts = homePeek.viewBtns.map((b) => b.text);
		const viewRowAligned = homePeek.viewBtns.length === 3 && homePeek.viewBtns.every((b) => b.visible && b.x >= 0 && b.right <= homePeek.innerW + 0.5 && b.h >= 28 && b.w > 20 && Math.abs(b.y - homePeek.viewBtns[0].y) <= 1);
		check(homePeek.controls?.visible && homePeek.mapTools?.visible && homePeek.compass?.visible && homePeek.btnNav?.visible && homePeek.controls.bottom <= homePeek.head.y - 2 && !overlap(homePeek.controls, homePeek.mapTools) && homePeek.viewRow && homePeek.viewRow.right <= homePeek.mapTools.x - 2, `${tag} Home peek: level chips sit top-left beside compass/Move without overlap`, JSON.stringify({ controls: homePeek.controls, viewRow: homePeek.viewRow, mapTools: homePeek.mapTools }));
		check(viewRowAligned && viewTexts.join("|") === levelLabels.join("|") && Math.abs(homePeek.viewRow.y - homePeek.mapTools.y) <= 6, `${tag} Home peek: three localized level chips in one compact row (${levelLabels.join("/")})`, JSON.stringify({ texts: viewTexts, row: homePeek.viewRow, buttons: homePeek.viewBtns, toolsY: homePeek.mapTools?.y }));
		if (vp.width <= 360) {
			check(homePeek.viewRow && homePeek.viewRow.gap === "0px" && homePeek.viewBtns.every((b) => parseFloat(b.borderRadius) === 0), `${tag} Home peek: 320px levels form one segmented control`, JSON.stringify({ gap: homePeek.viewRow?.gap, radii: homePeek.viewBtns.map((b) => b.borderRadius) }));
		}
		check(homePeek.fly?.visible && homePeek.reset?.visible && homePeek.fly.w <= 40 && homePeek.fly.h <= 40 && homePeek.reset.w <= 40 && homePeek.reset.h <= 40 && Math.abs(homePeek.fly.y - homePeek.reset.y) <= 1 && homePeek.fly.aria === flyLabel && homePeek.fly.title === flyLabel && homePeek.reset.aria === resetLabel && homePeek.reset.title === resetLabel, `${tag} Home peek: Aerial tour and Reset are compact icon buttons with EN/ES aria-labels`, JSON.stringify({ fly: homePeek.fly, reset: homePeek.reset }));
		await shot(page, `${vp.name}-${locale}-06-home-peek.png`);

		// Tap peek -> half: only the "Start with a place" picker; whole rows reachable by scroll.
		await page.locator("[data-explore-sheet-toggle]").tap();
		await page.waitForTimeout(250);
		const homeHalf = await readHome("half");
		rec.home.half = homeHalf;
		check(homeHalf.snap === "half" && homeHalf.sheet === "open" && homeHalf.tab === "browse" && homeHalf.head && homeHalf.stage && Math.abs(homeHalf.headTopRel - homeHalf.stage.h * 0.5) <= 1 && homeHalf.body && Math.abs(homeHalf.body.bottom - homeHalf.innerH) <= 1, `${tag} Home half: sheet opens at 50% of the stage with body to the bottom`, JSON.stringify({ snap: homeHalf.snap, head: homeHalf.head, body: homeHalf.body, stage: homeHalf.stage }));
		check(homeHalf.scrollH === homeHalf.innerH && homeHalf.overflowX <= 0 && homeHalf.summary === homeSummary && homeHalf.close?.visible && homeHalf.close.w >= 44 && homeHalf.close.h >= 44 && homeHalf.closeLabel === homeCloseLabel && homeHalf.tabsBox?.visible, `${tag} Home half: localized summary, 44x44 close and tabs fit without page scroll`, JSON.stringify({ summary: homeHalf.summary, close: homeHalf.close, closeLabel: homeHalf.closeLabel, tabs: homeHalf.tabsBox }));
		check(!homeHalf.rail?.visible && homeHalf.rail?.display === "none" && homeHalf.subjectBody?.display === "none" && homeHalf.subject?.visible && /auto|scroll/.test(homeHalf.subject.overflowY) && homeHalf.picker?.visible && homeHalf.picker.y >= homeHalf.body.y - 1 && homeHalf.picker.x >= homeHalf.body.x - 1 && homeHalf.picker.right <= homeHalf.body.right + 1, `${tag} Home half: only the place picker shows; stats, filters and ranked list wait for full`, JSON.stringify({ rail: homeHalf.rail, subjectBody: homeHalf.subjectBody, subject: homeHalf.subject, picker: homeHalf.picker, body: homeHalf.body }));
		check(homeHalf.items.length >= 4 && homeHalf.items.every((i) => i.name && (i.metaBox?.visible ?? true)) && homeHalf.singleColumn && homeHalf.itemsInsideSubject && homeHalf.rowsUnclipped && homeHalf.reachable.length === homeHalf.items.length && homeHalf.reachable.every(Boolean), `${tag} Home half: every place row is a whole single-column row, unclipped and reachable by scrolling inside the sheet`, JSON.stringify({ items: homeHalf.items, singleColumn: homeHalf.singleColumn, inside: homeHalf.itemsInsideSubject, unclipped: homeHalf.rowsUnclipped, reachable: homeHalf.reachable, scroll: { sh: homeHalf.subject?.scrollH, ch: homeHalf.subject?.clientH } }));
		await shot(page, `${vp.name}-${locale}-06-home-half.png`);

		// Tap half -> full: stats, filters and the ranked list render in the full sheet.
		await page.locator("[data-explore-sheet-toggle]").tap();
		await page.waitForTimeout(250);
		const homeFull = await readHome("full");
		rec.home.full = homeFull;
		check(homeFull.snap === "full" && homeFull.sheet === "open" && homeFull.head && homeFull.stage && Math.abs(homeFull.head.y - homeFull.stage.y) <= 1 && homeFull.body && Math.abs(homeFull.body.bottom - homeFull.innerH) <= 1 && homeFull.scrollH === homeFull.innerH && homeFull.overflowX <= 0, `${tag} Home full: sheet fills the stage and the page stays fixed`, JSON.stringify({ snap: homeFull.snap, head: homeFull.head, body: homeFull.body, scrollH: homeFull.scrollH }));
		const railParts = [homeFull.railSum, homeFull.railCtl, homeFull.railHead, homeFull.railRows];
		check(homeFull.rail?.visible && railParts.every((part) => part?.visible) && homeFull.railSelects >= 2 && homeFull.rowCount > 0 && homeFull.picker?.visible && homeFull.railInScroller && homeFull.subject?.visible && /auto|scroll/.test(homeFull.subject.overflowY), `${tag} Home full: stats, filters and the ranked listing list appear inside the full sheet`, JSON.stringify({ rail: homeFull.rail, sum: homeFull.railSum, ctl: homeFull.railCtl, listhead: homeFull.railHead, rows: homeFull.railRows, selects: homeFull.railSelects, rowCount: homeFull.rowCount, picker: homeFull.picker }));
		await shot(page, `${vp.name}-${locale}-06-home-full.png`);
		rec.home = { peek: rec.home.peek, half: rec.home.half, full: rec.home.full };
		evidence.home[`${vp.name} ${locale}`] = rec.home;

		check(errors.length === 0, `${tag}: no page errors`, errors.slice(0, 3).join(" | "));
		evidence.viewports[`${vp.name} ${locale}`] = rec;
		await ctx.close();
	}
}

const failed = results.filter((r) => !r.pass);
const report = { at: new Date().toISOString(), base, total: results.length, passed: results.length - failed.length, failed: failed.length, evidence, results };
writeFileSync(join(outDir, "report.json"), JSON.stringify(report, null, 2));
console.log(`Phone world sheet: ${results.length - failed.length}/${results.length} passed, ${failed.length} failed`);
for (const f of failed) console.log(`FAIL ${f.label}${f.detail ? ` — ${f.detail}` : ""}`);
await browser.close();
process.exit(failed.length ? 1 : 0);
