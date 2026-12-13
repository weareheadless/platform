#!/usr/bin/env node
/**
 * V.8 — the listing reveal, measured.
 *
 *   xvfb-run -a node scripts/verify-reveal.mjs [baseUrl] [--out dir]
 *
 * Headed Chromium, SwiftShader, `--disable-gpu-watchdog` (a lost context on this box is a capture
 * fault, not the app; see docs/evidence/atlas-sea/README.md). The page is 1440×900; a phone run
 * is 390×844.
 *
 * What is asserted, in order:
 *   1. scroll — three homes of the spatial walk; each settle reveals exactly one card, one
 *      lantern and one lit hero, the card inside the map's safe area and the viewport; the
 *      reveal's own latency is reported per listing (`state.shownAt - state.settledAt`).
 *   2. click — a click on another home's beacon runs the same arc and the same reveal, with no
 *      document load and no path change.
 *   3. deep link — a URL naming a home arrives revealed.
 *   4. leaving — Escape folds the card; 0 cards, 0 lanterns, 0 lit heroes, the beacons remain.
 *   5. phone — the card is inside the reading sheet and the lantern stays in the map.
 *   6. console — 0 script errors (media 404s are listed, not counted: the fixture has one).
 *   7. cost — the one added layer and its draws at rest, the card photograph's bytes, the
 *      procedural beacon layer (no image, no asset, no fetch), and 0 new tile requests.
 *
 * `?reveal=off` is checked to add no layer, no lantern, no card. Stills land in
 * docs/evidence/atlas-reveal/, including the reference pose 04 with the reveal off (the frame the
 * compare script shoots).
 *
 * NOTE ON THIS BOX. SwiftShader at the close pose paints a frame every ~3.5 s (measured, and
 * recorded here as `frameMs`). The reveal's own latency is the DOM/stylesheet path
 * (`shownAt - settledAt`); the moment the pixels appear is the renderer's next frame, which no
 * code can make shorter. Both numbers are printed per listing and both are in verify.json.
 */
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "..");
const args = process.argv.slice(2);
const outArg = args.indexOf("--out");
const out = path.resolve(outArg >= 0 ? args[outArg + 1] : path.join(repo, "docs/evidence/atlas-reveal"));
const base = (args[0] && !args[0].startsWith("--") ? args[0] : "http://127.0.0.1:4348").replace(/\/$/, "");
mkdirSync(path.join(out, "json"), { recursive: true });

const DATE = "2026-12-12";
const TIME = "12:30";
const AREA = "/explore?city=tulum&hood=aldea%20zama&t=12:30&date=2026-12-12";
const CLOSE = { center: [-87.4619, 20.1986], zoom: 16.3, pitch: 70, bearing: 100.68 };
const HIDE = ".cw__rail,.cw__context,.cw__poi-card,.cw__places-card,.cw__bloom,.ca-map__hud,.ca-inst,.cw__trail,.cw__stage-note,.cw__stage-height,.cw__stage-tool,.cw__stage-bar,.cw__note,.maplibregl-ctrl-scale,.maplibregl-ctrl-attrib,.cw__sheet,.cw__card,.cw__detail,.cw__home,.cw__panel,.cw__reveal";

const browser = await chromium.launch({
	headless: false,
	args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--disable-gpu-watchdog"],
});
const report = {
	base, when: new Date().toISOString(), viewport: { desktop: [1440, 900], phone: [390, 844] },
	checks: [], scroll: [], click: null, deepLink: null, leaving: null, phone: null,
	errors: [], mediaFailures: [], cost: {}, stills: [], notes: [],
};
const pass = (label, detail = "") => {
	report.checks.push({ label, detail, ok: true });
	console.log(`ok   ${label}${detail ? ` — ${detail}` : ""}`);
};
const fail = (label, detail) => {
	report.checks.push({ label, detail, ok: false });
	throw new Error(`${label}: ${detail}`);
};

async function open({ width = 1440, height = 900, url = AREA, init = null }) {
	const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
	// Chrome's resource-timing buffer defaults to 250 entries and the atlas page reaches that
	// before the reveal; without this the card's photograph is simply not in the log.
	await context.addInitScript(() => {
		try { performance.setResourceTimingBufferSize(8000); } catch {}
	});
	if (init) await context.addInitScript(init);
	const page = await context.newPage();
	page.setDefaultTimeout(400000);
	const errors = [];
	page.on("pageerror", (error) => errors.push(`pageerror: ${String(error).slice(0, 300)}`));
	page.on("console", (message) => {
		if (message.type() === "error" && !/Failed to load resource/i.test(message.text())) errors.push(`console: ${message.text().slice(0, 300)}`);
	});
	page.on("response", (response) => {
		if (response.status() >= 400) report.mediaFailures.push(`${response.status()} ${response.url().slice(0, 200)}`);
	});
	await page.goto(`${base}${url}`, { waitUntil: "domcontentloaded", timeout: 400000 });
	await page.waitForFunction(() => Boolean(window.__atlasMap?.usefulAt), null, { timeout: 360000 });
	await page.evaluate(() => {
		window.__glLost = 0;
		window.__atlasMap.raw.getCanvas().addEventListener("webglcontextlost", () => { window.__glLost += 1; });
	});
	await page.waitForFunction(() => !window.__atlasMap.raw.isMoving() && !window.__atlasMap.travelling?.() && window.__atlasMap.descending !== true, null, { timeout: 300000 }).catch(() => {});
	await page.waitForTimeout(2500);
	errors.forEach((line) => report.errors.push(line));
	return { context, page, errors };
}

const settled = (page) =>
	page.waitForFunction(() => {
		const map = window.__atlasMap;
		return map && map.descending !== true && !map.raw.isMoving() && !map.travelling?.() && document.querySelector("[data-workspace]")?.dataset.journey === "rest";
	}, null, { timeout: 240000 });

const revealed = (page, slug = null) =>
	page.waitForFunction((want) => {
		const s = window.__atlasMap?.reveal?.state?.();
		return Boolean(s && s.open && (!want || s.slug === want));
	}, slug, { timeout: 240000 });

/** The unfold has finished (transitionend, or its own fallback): the card is fully there. */
const opened = (page, slug = null) =>
	page.waitForFunction((want) => {
		const s = window.__atlasMap?.reveal?.state?.();
		return Boolean(s && s.open && s.openedAt > 0 && (!want || s.slug === want));
	}, slug, { timeout: 240000 });

const state = (page) =>
	page.evaluate(() => {
		const r = window.__atlasMap.reveal;
		const s = r?.state?.() ?? null;
		const m = window.__atlasMap.raw;
		const canvas = m.getCanvas();
		const box = canvas.getBoundingClientRect();
		const pad = m.getPadding();
		const rect = (node) => {
			if (!node) return null;
			const b = node.getBoundingClientRect();
			return { x: +b.x.toFixed(1), y: +b.y.toFixed(1), w: +b.width.toFixed(1), h: +b.height.toFixed(1) };
		};
		const card = document.querySelector(".cw__reveal-card");
		const bulb = document.querySelector(".cw__lantern__bulb");
		const sheet = document.querySelector(".cw__context");
		const cardBox = card ? card.getBoundingClientRect() : null;
		const sheetBox = sheet ? sheet.getBoundingClientRect() : null;
		const cardRel = cardBox ? { left: cardBox.left - box.left, top: cardBox.top - box.top, right: cardBox.right - box.left, bottom: cardBox.bottom - box.top } : null;
		const sheetRel = sheetBox ? { left: sheetBox.left - box.left, top: sheetBox.top - box.top, right: sheetBox.right - box.left, bottom: sheetBox.bottom - box.top } : null;
		return {
			slug: s?.slug ?? null,
			open: s?.open ?? false,
			cards: s?.cards ?? 0,
			lanterns: s?.lanterns ?? 0,
			rise: s?.rise ?? 0,
			settledAt: s?.settledAt ?? 0,
			requestedAt: s?.requestedAt ?? 0,
			shownAt: s?.shownAt ?? 0,
			openedAt: s?.openedAt ?? 0,
			ms: s?.ms ?? null,
			heroes: r?.heroes?.() ?? 0,
			lit: r?.lit?.() ?? 0,
			beacons: r?.beacons?.() ?? 0,
			layers: r?.layers?.() ?? [],
			cardDom: !!card,
			lanternDom: !!document.querySelector(".cw__lantern"),
			cardRect: rect(card),
			bulbRect: rect(bulb),
			cardRel,
			sheetRel,
			pad: { left: pad.left, right: pad.right, top: pad.top, bottom: pad.bottom },
			canvas: { w: box.width, h: box.height },
			cardOpacity: card ? getComputedStyle(card).opacity : null,
			cardPhoto: card?.querySelector("img")?.currentSrc ?? null,
			cardsInSheet: Boolean(card && sheet && sheet.contains(card)),
			station: document.querySelector("[data-workspace]")?.dataset.reveal ?? null,
			scope: document.querySelector("[data-workspace]")?.dataset.scope ?? null,
			dev: document.querySelector("[data-workspace]")?.dataset.dev ?? null,
			url: location.href,
			pathname: location.pathname,
			navigations: performance.getEntriesByType("navigation").length,
			lost: window.__glLost ?? 0,
		};
	});

const insideViewport = (r, viewport) => r.x >= 0 && r.y >= 0 && r.x + r.w <= viewport[0] && r.y + r.h <= viewport[1];
const insideSafe = (s) =>
	s.cardRel.left >= s.pad.left - 1 && s.cardRel.right <= s.canvas.w - s.pad.right + 1 && s.cardRel.top >= s.pad.top - 1 && s.cardRel.bottom <= s.canvas.h - s.pad.bottom + 1;

const write = (name) => path.join(out, name);
const json = (name, data) => writeFileSync(path.join(out, "json", name), `${JSON.stringify(data, null, 1)}\n`);

// ---------------------------------------------------------------------------------------
// 1. Scroll: three homes, each settles and reveals
// ---------------------------------------------------------------------------------------
{
	const { context, page } = await open({});
	for (let step = 0; step < 3; step += 1) {
		await page.evaluate(() => {
			const stage = document.querySelector("[data-stage]");
			stage.dispatchEvent(new WheelEvent("wheel", { deltaY: 1600, bubbles: true, cancelable: true }));
		});
		await page.waitForFunction(() => document.querySelector("[data-workspace]")?.dataset.journey === "moving", null, { timeout: 60000 }).catch(() => {});
		await settled(page);
		await revealed(page);
		await opened(page);
		await page.waitForTimeout(200);
		const s = await state(page);
		const frame = await page.evaluate(async () => {
			// One paint interval, so the reveal's DOM latency and the machine's are not confused.
			const gaps = [];
			let last = performance.now();
			for (let i = 0; i < 3; i += 1) {
				await new Promise((resolve) => requestAnimationFrame(resolve));
				const now = performance.now();
				gaps.push(Math.round(now - last));
				last = now;
			}
			gaps.sort((a, b) => a - b);
			return gaps[1];
		});
		const row = {
			slug: s.slug,
			settleToDomMs: Math.round(s.shownAt - s.settledAt),
			unfoldEndMs: s.openedAt ? Math.round(s.openedAt - s.settledAt) : null,
			frameMs: frame,
			cards: s.cards,
			lanterns: s.lanterns,
			lit: s.lit,
			heroes: s.heroes,
			beacons: s.beacons,
			cardInsideSafe: insideSafe(s),
			cardInsideViewport: insideViewport(s.cardRect, [1440, 900]),
			cardOpacity: s.cardOpacity,
			photo: s.cardPhoto ? path.basename(new URL(s.cardPhoto).pathname) : null,
			url: s.pathname,
			navigations: s.navigations,
			release: s.station === s.slug,
			lost: s.lost,
		};
		report.scroll.push(row);
		if (row.cards !== 1 || row.lanterns !== 1 || row.lit !== 1) fail(`scroll ${step}: one hero, one lantern, one card`, JSON.stringify(row));
		if (!row.cardInsideSafe) fail(`scroll ${step}: card inside the map's safe area`, JSON.stringify({ card: s.cardRel, pad: s.pad, canvas: s.canvas }));
		if (!row.cardInsideViewport) fail(`scroll ${step}: card inside the viewport`, JSON.stringify(s.cardRect));
		if (!row.release) fail(`scroll ${step}: the reveal is in force`, String(s.station));
		if (row.lost) fail(`scroll ${step}: WebGL context`, String(row.lost));
		pass(`scroll ${step + 1}: ${row.slug}`, `settle→DOM ${row.settleToDomMs} ms, unfold end ${row.unfoldEndMs} ms, frame ${row.frameMs} ms, beacons ${row.beacons}`);
		if (step === 0) {
			await page.screenshot({ path: write("desktop-reveal.png") });
			await page.locator(".ca-map").first().screenshot({ path: write("desktop-reveal-map.png") });
			report.stills.push("desktop-reveal.png", "desktop-reveal-map.png");
		}
	}
	if (report.scroll.some((row) => row.settleToDomMs > 700)) fail("V.8: card in the DOM ≤ 700 ms after the settle", JSON.stringify(report.scroll.map((row) => row.settleToDomMs)));
	pass("V.8 latency", `${report.scroll.map((row) => `${row.slug} ${row.settleToDomMs} ms`).join(", ")} (DOM); the paint interval is the box's, see frameMs`);

	// -------------------------------------------------------------------------------------
	// 2. Click a beacon: the same reveal, no navigation, no document load
	// -------------------------------------------------------------------------------------
	const before = await page.evaluate(() => ({ url: location.href, navs: performance.getEntriesByType("navigation").length }));
	const target = await page.evaluate(() => {
		const m = window.__atlasMap.raw;
		const canvas = m.getCanvas();
		const pad = m.getPadding();
		const current = document.querySelector("[data-workspace]")?.dataset.dev;
		const cardEl = document.querySelector(".cw__reveal-card");
		const canvasBox = canvas.getBoundingClientRect();
		const cardBox = cardEl ? cardEl.getBoundingClientRect() : null;
		const underCard = (x, y) => Boolean(cardBox && x >= cardBox.left - canvasBox.left - 24 && x <= cardBox.right - canvasBox.left + 24 && y >= cardBox.top - canvasBox.top - 24 && y <= cardBox.bottom - canvasBox.top + 24);
		// What the click will actually land on: the canvas (the map) and nothing over it. A card,
		// a tool or a label that takes the pointer is not a beacon click.
		const reachesMap = (x, y) => {
			const hit = document.elementFromPoint(canvasBox.left + x, canvasBox.top + y);
			return Boolean(hit && (hit === canvas || hit.closest?.(".ca-map")));
		};
		// The beacons are a custom layer, so they are not in `queryRenderedFeatures`: ask the
		// reveal for the points it draws, then project them. A beacon is clicked on its stem,
		// ~8 px above the roof, so the click is the beacon's and not the listing dot's.
		const homes = (window.__atlasMap.reveal?.points?.() ?? []).map((home) => ({ slug: home.slug, point: m.project([home.lng, home.lat]) }));
		const seen = new Set();
		let best = null;
		for (const home of homes) {
			const slug = String(home.slug ?? "");
			if (!slug || slug === current || seen.has(slug)) continue;
			seen.add(slug);
			// A second home on the same building would put two stems on one pixel; a click cannot
			// say which. Leave those pairs to the dot underneath and test a clear one.
			if (homes.some((other) => other !== home && Math.hypot(other.point.x - home.point.x, other.point.y - home.point.y) < 24)) continue;
			const p = home.point;
			const click = { x: Math.round(p.x), y: Math.round(p.y - 8) };
			const inside = click.x > pad.left + 40 && click.x < canvas.clientWidth - pad.right - 40 && click.y > pad.top + 40 && click.y < canvas.clientHeight - pad.bottom - 40;
			if (!inside || underCard(click.x, click.y) || !reachesMap(click.x, click.y)) continue;
			if (m.queryRenderedFeatures([click.x, click.y], { layers: ["listing-dot"] }).length) continue;
			const d = Math.hypot(p.x - canvas.clientWidth / 2, p.y - canvas.clientHeight / 2);
			if (!best || d < best.d) best = { slug, x: click.x, y: click.y, roofY: Math.round(p.y), d: Math.round(d) };
		}
		return best;
	});
	if (!target) fail("click: a beacon to click", "no second rendered home in the free ground");
	const box = await page.locator(".ca-map").first().boundingBox();
	await page.mouse.click(box.x + target.x, box.y + target.y);
	// The click is the existing arc: a selection first, then a flight. If the selection does not
	// happen, the test failed at the click, not at the reveal.
	await page.waitForFunction((slug) => document.querySelector("[data-workspace]")?.dataset.dev === slug, target.slug, { timeout: 60000 }).catch(async () => {
		const diag = await page.evaluate(() => ({ dev: document.querySelector("[data-workspace]")?.dataset.dev, hit: (() => { const c = window.__atlasMap.raw.getCanvas().getBoundingClientRect(); const el = document.elementFromPoint(c.left + 10, c.top + 10); return el?.className ?? null; })() }));
		fail("click: the beacon selected its home", `${target.slug} not selected (dev ${diag.dev})`);
	});
	await page.waitForFunction(() => document.querySelector("[data-workspace]")?.dataset.journey !== "moving", null, { timeout: 60000 }).catch(() => {});
	await settled(page);
	await revealed(page, target.slug);
	await opened(page, target.slug);
	await page.waitForTimeout(200);
	const after = await state(page);
	const clickRow = {
		slug: target.slug,
		cards: after.cards,
		lanterns: after.lanterns,
		lit: after.lit,
		urlBefore: before.url,
		urlAfter: after.url,
		pathBefore: new URL(before.url).pathname,
		pathAfter: after.pathname,
		navigationsBefore: before.navs,
		navigationsAfter: after.navigations,
		cardInsideSafe: insideSafe(after),
	};
	report.click = clickRow;
	json("click.json", clickRow);
	if (clickRow.cards !== 1 || clickRow.lanterns !== 1 || clickRow.lit !== 1) fail("click: the same state", JSON.stringify(clickRow));
	if (clickRow.pathBefore !== clickRow.pathAfter) fail("click: no navigation", `${clickRow.pathBefore} → ${clickRow.pathAfter}`);
	if (clickRow.navigationsAfter !== 1) fail("click: no document load", String(clickRow.navigationsAfter));
	pass("click on a beacon", `${target.slug} · path ${clickRow.pathAfter} · query ${new URL(clickRow.urlAfter).search ? "gains dev=" + target.slug : "unchanged"}`);
	await page.screenshot({ path: write("click-reveal.png") });
	report.stills.push("click-reveal.png");

	// -------------------------------------------------------------------------------------
	// 3. Leaving: Escape folds to the beacons
	// -------------------------------------------------------------------------------------
	await page.keyboard.press("Escape");
	await page.waitForFunction(() => !window.__atlasMap.reveal.state().open, null, { timeout: 60000 });
	await page.waitForTimeout(500);
	const folded = await state(page);
	report.leaving = { cards: folded.cards, lanterns: folded.lanterns, lit: folded.lit, heroes: folded.heroes, beacons: folded.beacons, cardDom: folded.cardDom, lanternDom: folded.lanternDom, station: folded.station, dev: folded.dev };
	json("fold.json", report.leaving);
	if (folded.cards !== 0 || folded.lanterns !== 0 || folded.lit !== 0 || folded.cardDom || folded.lanternDom) fail("leaving: 0 cards, 0 lanterns, 0 lit heroes", JSON.stringify(report.leaving));
	if (!folded.beacons) fail("leaving: the beacons remain", "0 rendered beacons");
	pass("leaving (Escape)", `0 cards, 0 lanterns, 0 lit heroes; ${folded.beacons} beacons on the map; selection kept (${folded.dev})`);
	await page.screenshot({ path: write("fold-back.png") });
	report.stills.push("fold-back.png");
	await context.close();
}

// ---------------------------------------------------------------------------------------
// 4. Deep link: a URL naming a home arrives revealed
// ---------------------------------------------------------------------------------------
{
	const { context, page } = await open({ url: `${AREA}&dev=the-curve` });
	await revealed(page, "the-curve");
	await opened(page, "the-curve");
	await page.waitForTimeout(200);
	const s = await state(page);
	report.deepLink = { slug: s.slug, cards: s.cards, lanterns: s.lanterns, lit: s.lit, cardInsideSafe: insideSafe(s), station: s.station, url: s.pathname };
	json("deep-link.json", report.deepLink);
	if (s.cards !== 1 || s.lanterns !== 1 || s.lit !== 1) fail("deep link: arrives revealed", JSON.stringify(report.deepLink));
	if (!insideSafe(s)) fail("deep link: card inside the safe area", JSON.stringify({ card: s.cardRel, pad: s.pad }));
	pass("deep link", `${s.slug} arrives revealed, card inside the safe area`);
	await page.screenshot({ path: write("deep-link.png") });
	report.stills.push("deep-link.png");
	await context.close();
}

// ---------------------------------------------------------------------------------------
// 5. Phone: the card docks to the sheet, the lantern stays in the map
// ---------------------------------------------------------------------------------------
{
	const { context, page } = await open({ width: 390, height: 844, url: `${AREA}&dev=the-curve` });
	await revealed(page, "the-curve");
	await opened(page, "the-curve");
	await page.waitForTimeout(200);
	const s = await state(page);
	const sheet = s.sheetRel;
	const lanternInMap = s.bulbRect && sheet ? s.bulbRect.y + s.bulbRect.h <= sheet.top + 1 : false;
	const cardInSheet = Boolean(s.cardsInSheet && sheet && s.cardRel && s.cardRel.top >= sheet.top - 1 && s.cardRel.bottom <= sheet.bottom + 1);
	report.phone = { slug: s.slug, cards: s.cards, lanterns: s.lanterns, lit: s.lit, cardInSheet, cardsInSheetDom: s.cardsInSheet, lanternInMap: Boolean(lanternInMap), bulbRect: s.bulbRect, sheet: sheet, cardRect: s.cardRel };
	json("phone.json", report.phone);
	if (s.cards !== 1 || s.lanterns !== 1 || s.lit !== 1) fail("phone: one card, one lantern, one hero", JSON.stringify(report.phone));
	if (!s.cardsInSheet) fail("phone: the card is inside the reading sheet", JSON.stringify(s.cardRel));
	if (!lanternInMap) fail("phone: the lantern stays in the map", JSON.stringify(report.phone));
	pass("phone", `card docked in the sheet, lantern at y ${s.bulbRect.y} above the sheet at ${sheet.top}`);
	await page.screenshot({ path: write("phone-reveal.png") });
	report.stills.push("phone-reveal.png");
	await context.close();
}

// ---------------------------------------------------------------------------------------
// 6. Pose 04 with the reveal off: the frame the compare script shoots
// ---------------------------------------------------------------------------------------
{
	const { context, page } = await open({ url: `${AREA}&reveal=off` });
	await page.evaluate((css) => {
		const style = document.createElement("style");
		style.textContent = `${css}{visibility:hidden!important}`;
		document.head.append(style);
	}, HIDE);
	await page.evaluate((pose) => window.__atlasMap.raw.jumpTo(pose), CLOSE);
	await page.waitForFunction(() => window.__atlasMap.raw.loaded() && !window.__atlasMap.raw.isMoving(), null, { timeout: 240000 }).catch(() => {});
	await page.waitForTimeout(3000);
	const picked = await page.evaluate(() => {
		const m = window.__atlasMap.raw;
		const c = m.getCanvas();
		const tx = 0.49 * c.clientWidth;
		const ty = 0.63 * c.clientHeight;
		let best = null;
		for (const feature of m.queryRenderedFeatures(undefined, { layers: ["listing-dot", "listing-halo"].filter((id) => m.getLayer(id)) })) {
			if (!feature.properties?.slug) continue;
			const p = m.project(feature.geometry.coordinates);
			const d = Math.hypot(p.x - tx, p.y - ty);
			if (!best || d < best.d) best = { slug: String(feature.properties.slug), id: feature.id, d: Math.round(d) };
		}
		if (best && best.id !== undefined) m.setFeatureState({ source: "listings", id: best.id }, { selected: true });
		return best;
	});
	await page.waitForTimeout(2500);
	const noReveal = await page.evaluate(() => ({
		on: window.__atlasMap.reveal.on,
		layers: window.__atlasMap.reveal.layers?.() ?? [],
		beaconLayer: Boolean(window.__atlasMap.raw.getLayer("atlas-beacon")),
		card: Boolean(document.querySelector(".cw__reveal-card")),
		lantern: Boolean(document.querySelector(".cw__lantern")),
	}));
	if (noReveal.on !== false || noReveal.layers.length || noReveal.beaconLayer || noReveal.card || noReveal.lantern) fail("?reveal=off: no beacons, no lantern, no card", JSON.stringify(noReveal));
	pass("?reveal=off", "no beacon layer, no lantern, no card");
	await page.locator(".ca-map").first().screenshot({ path: write("04-card-hidden.png") });
	report.stills.push("04-card-hidden.png");
	json("pose-04.json", { pose: CLOSE, picked, noReveal });
	await context.close();
}

// ---------------------------------------------------------------------------------------
// 7. Cost: draws at rest, layers, sources, the card photograph, map-asset requests
// ---------------------------------------------------------------------------------------
const drawInit = () => {
	window.__draws = 0;
	const wrap = (proto, name) => {
		if (!proto || !proto[name]) return;
		const original = proto[name];
		proto[name] = function (...values) {
			window.__draws += 1;
			return original.apply(this, values);
		};
	};
	for (const proto of [window.WebGLRenderingContext?.prototype, window.WebGL2RenderingContext?.prototype]) {
		for (const name of ["drawArrays", "drawElements", "drawArraysInstanced", "drawElementsInstanced"]) wrap(proto, name);
	}
};
async function drawsAtRest(page) {
	return page.evaluate(async () => {
		const m = window.__atlasMap.raw;
		const samples = [];
		for (let i = 0; i < 3; i += 1) {
			const before = window.__draws;
			await new Promise((resolve) => {
				let done = false;
				const finish = () => { if (!done) { done = true; resolve(); } };
				m.once("render", finish);
				setTimeout(finish, 12000);
				m.triggerRepaint();
			});
			samples.push(window.__draws - before);
		}
		samples.sort((a, b) => a - b);
		return samples[1];
	});
}
const walk = async (page) => {
	await page.evaluate(() => {
		const stage = document.querySelector("[data-stage]");
		stage.dispatchEvent(new WheelEvent("wheel", { deltaY: 1600, bubbles: true, cancelable: true }));
	});
	await page.waitForFunction(() => {
		const map = window.__atlasMap;
		return map && map.descending !== true && !map.raw.isMoving() && !map.travelling?.() && document.querySelector("[data-workspace]")?.dataset.journey === "rest";
	}, null, { timeout: 240000 });
};
/** Every `/atlas-map/` asset the session fetched (path and query: a pmtiles range is a request). */
const mapAssets = (page) =>
	page.evaluate(() =>
		[...new Set(performance.getEntriesByType("resource").map((entry) => entry.name).filter((name) => name.includes("/atlas-map/")))].sort(),
	);
{
	// The same walk, once with the reveal off and once on. A fresh context each time, so the
	// cache cannot hide a request the reveal would have made.
	const off = await open({ url: `${AREA}&reveal=off`, init: drawInit });
	const drawsOff = await drawsAtRest(off.page);
	const layersOff = await off.page.evaluate(() => window.__atlasMap.raw.style._order.length);
	const sourcesOff = await off.page.evaluate(() => Object.keys(window.__atlasMap.raw.getStyle().sources).length);
	await walk(off.page);
	await off.page.waitForTimeout(2600);
	const assetsOff = await mapAssets(off.page);
	await off.context.close();

	const on = await open({ url: AREA, init: drawInit });
	const drawsFolded = await drawsAtRest(on.page);
	const layersOn = await on.page.evaluate(() => window.__atlasMap.raw.style._order.length);
	const sourcesOn = await on.page.evaluate(() => Object.keys(window.__atlasMap.raw.getStyle().sources).length);
	await walk(on.page);
	await revealed(on.page);
	await opened(on.page);
	await on.page.waitForFunction(() => {
		const img = document.querySelector(".cw__reveal-card img");
		return Boolean(img && img.complete && img.naturalWidth > 0);
	}, null, { timeout: 240000 }).catch(() => {});
	await on.page.waitForTimeout(2600);
	const settledAt = await on.page.evaluate(() => window.__atlasMap.reveal.state().settledAt);
	const assets = await mapAssets(on.page);
	const afterSettle = await on.page.evaluate((stamp) => {
		const img = document.querySelector(".cw__reveal-card img");
		const photoUrl = img?.currentSrc ?? "";
		const entries = performance.getEntriesByType("resource").filter((entry) => entry.startTime >= stamp - 100);
		const isMap = (name) => name.includes("/atlas-map/");
		const photo = entries.find((entry) => entry.name === photoUrl) ?? null;
		return {
			map: entries.filter((entry) => isMap(entry.name)).length,
			photo: photo ? { url: photo.name, start: Math.round(photo.startTime), transfer: photo.transferSize, encoded: photo.encodedBodySize, decoded: photo.decodedBodySize } : null,
			photoAfterSettle: Boolean(photo && photo.startTime >= stamp - 100),
			others: entries.filter((entry) => !isMap(entry.name) && entry.name !== photoUrl).map((entry) => entry.name).slice(0, 8),
			img: img ? { src: photoUrl, natural: { w: img.naturalWidth, h: img.naturalHeight } } : null,
		};
	}, settledAt);
	// Glyph pages are label text, not map data: the settled repaint paints a home's label whose
	// page the off run fetches at its own next paint. The check is on tiles and data, so the
	// comparison excludes `/glyphs/` and the glyph page is reported on its own.
	const isData = (name) => !name.includes("/glyphs/");
	const dataOff = assetsOff.filter(isData);
	const dataAdded = assets.filter(isData).filter((name) => !dataOff.includes(name));
	const glyphsAdded = assets.filter((name) => name.includes("/glyphs/")).filter((name) => !assetsOff.includes(name));
	const photoBytes = afterSettle.photo ? (afterSettle.photo.transfer > 0 ? afterSettle.photo.transfer : afterSettle.photo.encoded) : null;
	report.cost = {
		layersBefore: layersOff,
		layersAfter: layersOn,
		layersAdded: layersOn - layersOff,
		sourcesBefore: sourcesOff,
		sourcesAfter: sourcesOn,
		sourcesAdded: sourcesOn - sourcesOff,
		drawsOff,
		drawsFolded,
		drawDeltaFolded: drawsFolded - drawsOff,
		cardPhoto: afterSettle.photo,
		cardPhotoNatural: afterSettle.img?.natural ?? null,
		cardPhotoKb: photoBytes ? +(photoBytes / 1024).toFixed(1) : null,
		mapDataAssetsOff: dataOff.length,
		mapDataAssetsOn: assets.filter(isData).length,
		mapDataAssetsAdded: dataAdded,
		glyphPagesAdded: glyphsAdded,
		mapRequestsAfterSettle: afterSettle.map,
		nonMapRequestsAfterSettle: afterSettle.others,
		beaconLayer: Boolean(await on.page.evaluate(() => window.__atlasMap.raw.getLayer("atlas-beacon"))),
	};
	json("cost.json", report.cost);
	if (report.cost.layersAdded !== 1) fail("cost: one added layer", `${layersOff} → ${layersOn}`);
	if (report.cost.sourcesAdded !== 0) fail("cost: no new source", `${sourcesOff} → ${sourcesOn}`);
	if (report.cost.drawDeltaFolded > 2) fail("cost: ≤ +2 draws at rest", `${report.cost.drawDeltaFolded} (off ${drawsOff}, on ${drawsFolded})`);
	if (!report.cost.beaconLayer) fail("cost: the beacon layer exists", "map.getLayer('atlas-beacon') is null");
	if (dataAdded.length) fail("cost: no new map data asset", dataAdded.slice(0, 4).join(", "));
	if (!afterSettle.photo) fail("cost: the card photograph was measured", JSON.stringify(afterSettle));
	if (!afterSettle.photoAfterSettle) fail("cost: the photograph is fetched by the reveal", `start ${afterSettle.photo.start} before the settle ${Math.round(settledAt)}`);
	if (!photoBytes) fail("cost: photograph bytes", JSON.stringify(afterSettle.photo));
	if (photoBytes > 120 * 1024) fail("cost: card photograph ≤ 120 KB", `${(photoBytes / 1024).toFixed(1)} KB`);
	if (afterSettle.others.length) fail("cost: the reveal fetches nothing but its photograph", afterSettle.others.join(", "));
	pass("cost", `+${report.cost.layersAdded} layer, +${report.cost.sourcesAdded} sources, draws at rest ${drawsOff} → ${drawsFolded} (+${report.cost.drawDeltaFolded}), card photo ${report.cost.cardPhotoKb} KB fetched after the settle, ${dataAdded.length} new map data asset(s) over the whole walk (${dataOff.length} with the reveal off; ${glyphsAdded.length} label glyph page)`);
	await on.context.close();
}

async function page_wait(page) {
	await page.evaluate(() => {
		const stage = document.querySelector("[data-stage]");
		stage.dispatchEvent(new WheelEvent("wheel", { deltaY: 1600, bubbles: true, cancelable: true }));
	});
	await settled(page).catch(() => {});
	await revealed(page).catch(() => {});
}

// ---------------------------------------------------------------------------------------
// 8. Errors, summary
// ---------------------------------------------------------------------------------------
report.stillFiles = [...new Set(report.stills)];
const media = [...new Set(report.mediaFailures)];
report.mediaFailures = media;
if (report.errors.length) fail("console: 0 script errors", report.errors.slice(0, 5).join(" | "));
pass("console", `0 script errors${media.length ? ` (${media.length} media 404 listed, not counted)` : ""}`);
if (media.length) report.notes.push(`Media 404s in the fixture (not the reveal): ${media.join(", ")}`);

const failed = report.checks.filter((check) => !check.ok);
report.ok = failed.length === 0;
writeFileSync(path.join(out, "verify.json"), `${JSON.stringify(report, null, 1)}\n`);
await browser.close();
console.log(`\n${report.checks.length} checks, ${failed.length} failed — ${path.join(out, "verify.json")}`);
if (failed.length) process.exitCode = 1;
