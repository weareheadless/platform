#!/usr/bin/env node
/**
 * Phone sheet close control verification (Chromium headless + SwiftShader software WebGL).
 *
 * Proves the visible phone close button at 390 and 430 px (EN/ES): 44x44, localized
 * aria-label, keyboard focusable, visible/opaque in the sheet header, and that tapping it
 * runs the exact same close path as Escape. Also verifies the selected listing pin stays on
 * its runtime GPS projection after closing Compare, that the desktop layout is untouched,
 * and that reduced motion removes sheet travel.
 *
 *   node scripts/verify-atlas-phone-close.mjs [baseUrl] [--out=dir]
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const base = (process.argv.find((arg) => /^https?:\/\//.test(arg)) ?? "http://127.0.0.1:4393").replace(/\/$/, "");
const outArg = process.argv.find((arg) => arg.startsWith("--out="));
const outDir = outArg ? outArg.slice(6) : new URL("../docs/evidence/atlas-website-readiness/w4/phone-close/", import.meta.url).pathname;
const shotDir = join(outDir, "screenshots");
mkdirSync(shotDir, { recursive: true });

const results = [];
const evidence = {};
const check = (ok, label, detail = "") => {
	results.push({ ok: Boolean(ok), label, detail: String(detail) });
	if (!ok) console.log(`FAIL ${label}${detail ? ` (${detail})` : ""}`);
};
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
		await page.waitForTimeout(100);
	}
	return false;
};
const openPhone = async ({ width = 390, height = 844, locale = "en", path, reducedMotion = "reduce" }) => {
	const ctx = await browser.newContext({ viewport: { width, height }, locale: locale === "es" ? "es-MX" : "en-US", reducedMotion, isMobile: true, hasTouch: true });
	const page = await ctx.newPage();
	const errors = [];
	page.on("pageerror", (error) => errors.push(String(error)));
	await page.goto(base + path, { waitUntil: "domcontentloaded", timeout: 60000 });
	await waitWorld(page);
	await settleCamera(page);
	return { ctx, page, errors };
};
const snapshot = (page) => page.evaluate(() => {
	const ce = document.querySelector("[data-explore]");
	const world = ce?.__atlasWorld;
	const cam = world?.getCamera?.();
	const round = (v) => (typeof v === "number" ? Math.round(v * 1000) / 1000 : v);
	const pose = cam?.pose ? Object.fromEntries(Object.entries(cam.pose).map(([k, v]) => [k, round(v)])) : null;
	return {
		url: location.pathname + location.search,
		selected: ce.dataset.selected ?? "",
		phoneTab: ce.dataset.phoneTab ?? "",
		sheet: ce.dataset.sheet ?? "",
		compare: ce.dataset.compare ?? "",
		compareCount: ce.dataset.compareCount ?? "",
		side: ce.dataset.side ?? "",
		worldSelection: world?.getState?.().selection?.slug ?? null,
		camera: pose,
		picks: [...document.querySelectorAll("[data-chip]")].map((el) => el.dataset.chip),
		sheetHidden: document.querySelector("[data-explore-sheet-body]")?.hidden ?? null,
		expanded: document.querySelector("[data-explore-sheet-toggle]")?.getAttribute("aria-expanded") ?? null,
	};
});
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
		ok: true,
		behind: pt.behind,
		opacity: getComputedStyle(area).opacity,
		visibility: getComputedStyle(area).visibility,
		actual,
		expected,
		errorPx: Math.hypot(actual.x - expected.x, actual.y - expected.y),
	};
}, slug);

// ------------------------------------------------------------------ 1. visible close on 390 / 430 EN / ES
const screenshotCases = [
	[390, 844, "en"], [390, 844, "es"], [430, 932, "en"], [430, 932, "es"],
];
evidence.closeButton = {};
for (const [width, height, lang] of screenshotCases) {
	const path = `${lang === "es" ? "/es" : ""}/explore?city=tulum&dev=hygge&compare=hygge,mayan-view`;
	const { ctx, page, errors } = await openPhone({ width, height, locale: lang, path });
	const info = await page.evaluate(() => {
		const btn = document.querySelector("[data-explore-phone-close]");
		const rect = btn?.getBoundingClientRect();
		const cs = btn ? getComputedStyle(btn) : null;
		const hit = rect ? document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2) : null;
		const head = document.querySelector(".ce__phone-head")?.getBoundingClientRect();
		const tabs = [...document.querySelectorAll("button[data-phone-tab]")].map((el) => {
			const r = el.getBoundingClientRect();
			return { name: el.dataset.phoneTab, left: Math.round(r.left), right: Math.round(r.right), width: Math.round(r.width), height: Math.round(r.height) };
		});
		return {
			tag: btn?.tagName ?? null,
			type: btn?.getAttribute("type"),
			label: btn?.getAttribute("aria-label"),
			tabIndex: btn?.tabIndex ?? null,
			rect: rect ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height, right: rect.right, bottom: rect.bottom } : null,
			display: cs?.display,
			visibility: cs?.visibility,
			opacity: cs?.opacity,
			background: cs?.backgroundColor,
			color: cs?.color,
			hitSelf: Boolean(btn && hit && (hit === btn || btn.contains(hit))),
			inViewport: Boolean(rect && rect.left >= 0 && rect.top >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight),
			headBottom: head ? Math.round(head.bottom) : null,
			tabs,
			overflow: document.documentElement.scrollWidth - innerWidth,
			tab: document.querySelector("[data-explore]")?.dataset.phoneTab,
			closeDisplayed: Boolean(btn && rect && rect.width > 0 && cs?.display !== "none"),
		};
	});
	const label = lang === "es" ? "Cerrar" : "Close";
	const rightGap = info.rect ? Math.round(width - info.rect.right) : null;
	check(info.tag === "BUTTON" && info.type === "button" && info.label === label, `phone ${width} ${lang}: close is a button with localized aria-label "${label}"`, JSON.stringify({ label: info.label, type: info.type }));
	check(info.closeDisplayed && info.visibility === "visible" && Number(info.opacity) === 1 && info.rect.width >= 44 && info.rect.height >= 44 && Math.round(info.rect.width) === 44 && Math.round(info.rect.height) === 44, `phone ${width} ${lang}: close is visible with a 44x44 tap target`, JSON.stringify({ rect: info.rect, visibility: info.visibility, opacity: info.opacity }));
	check(info.hitSelf && info.inViewport, `phone ${width} ${lang}: close is reachable/unobscured inside the viewport`, JSON.stringify({ hitSelf: info.hitSelf, rect: info.rect }));
	check(info.tab === "detail" && info.overflow <= 0, `phone ${width} ${lang}: listing sheet is open with no horizontal overflow`, JSON.stringify({ tab: info.tab, overflow: info.overflow }));
	check(info.tabs.every((t) => t.right <= (info.rect?.x ?? width) - 4), `phone ${width} ${lang}: close does not cover the Browse/Detail/Compare tabs`, JSON.stringify({ tabs: info.tabs, closeLeft: info.rect?.x }));
	// reduced motion: sheet/header/close carry no travel.
	const motion = await page.evaluate(() => {
		const dur = (sel) => { const el = document.querySelector(sel); return el ? getComputedStyle(el).transitionDuration : null; };
		return { match: matchMedia("(prefers-reduced-motion: reduce)").matches, head: dur(".ce__phone-head"), body: dur(".ce__sheet-body"), close: dur("[data-explore-phone-close]"), closeTransform: getComputedStyle(document.querySelector("[data-explore-phone-close]")).transform };
	});
	const zeroish = (v) => /^(0s|0\.0*1ms|0\.0000*1s)/.test(String(v).trim()) || parseFloat(v) <= 0.0001;
	check(motion.match && zeroish(motion.head) && zeroish(motion.body) && zeroish(motion.close), `phone ${width} ${lang}: reduced motion disables sheet/close transitions`, JSON.stringify(motion));
	await page.screenshot({ path: join(shotDir, `phone-${width}-${lang}-sheet-open.png`), type: "png", timeout: 120000, animations: "disabled" });
	evidence.closeButton[`${width}-${lang}`] = { info, motion, rightGap };
	check(errors.length === 0, `phone ${width} ${lang}: no page errors`, JSON.stringify(errors.slice(0, 3)));
	await ctx.close();
}

// ------------------------------------------------------------------ 2. tap close === Escape (detail, compare, browse)
const expectClose = (lang) => (lang === "es" ? "Cerrar" : "Close");
const runDetailClose = async ({ action, width = 390, lang = "en" }) => {
	const path = `${lang === "es" ? "/es" : ""}/explore?city=tulum&dev=hygge&compare=hygge,mayan-view`;
	const { ctx, page, errors } = await openPhone({ width, height: width === 430 ? 932 : 844, locale: lang, path });
	const before = await snapshot(page);
	if (action === "tap") await page.locator("[data-explore-phone-close]").tap();
	else await page.keyboard.press("Escape");
	await page.waitForTimeout(500);
	await settleCamera(page);
	const after = await snapshot(page);
	const label = await page.locator("[data-explore-phone-close]").getAttribute("aria-label");
	await ctx.close();
	return { before, after, label, errors };
};
{
	const esc = await runDetailClose({ action: "esc" });
	const tap = await runDetailClose({ action: "tap" });
	evidence.detailClose = { esc, tap };
	check(tap.label === expectClose("en") && tap.errors.length === 0 && esc.errors.length === 0, "detail close: tap path raises no page errors and keeps the EN label", JSON.stringify({ label: tap.label, errors: tap.errors }));
	check(JSON.stringify(tap.after) === JSON.stringify(esc.after), "tapping Close in the detail sheet returns to the exact same world state as Escape", JSON.stringify({ esc: esc.after, tap: tap.after }));
	check(tap.after.selected === "" && tap.after.phoneTab === "browse" && tap.after.worldSelection === null && tap.after.url === "/explore?city=tulum&compare=hygge,mayan-view", "detail Close clears the selection and returns to Browse with the same URL as Escape", JSON.stringify(tap.after));
}

const runCompareClose = async ({ action }) => {
	const path = "/explore?city=tulum&dev=hygge&compare=mayan-view,404-tulum";
	const { ctx, page, errors } = await openPhone({ width: 390, height: 844, locale: "en", path });
	const initial = await snapshot(page);
	await page.evaluate(() => document.querySelector('button[data-phone-tab="compare"]').click());
	await page.waitForTimeout(700);
	await settleCamera(page);
	const compare = await snapshot(page);
	if (action === "tap") await page.locator("[data-explore-phone-close]").tap();
	else await page.keyboard.press("Escape");
	await page.waitForTimeout(700);
	await settleCamera(page);
	const after = await snapshot(page);
	const pin = await selectedPinProjection(page, "hygge");
	await ctx.close();
	return { initial, compare, after, pin, errors };
};
{
	const esc = await runCompareClose({ action: "esc" });
	const tap = await runCompareClose({ action: "tap" });
	evidence.compareClose = { esc, tap };
	check(tap.errors.length === 0 && esc.errors.length === 0, "compare close: both paths raise no page errors", JSON.stringify([...tap.errors, ...esc.errors]));
	check(JSON.stringify(tap.after) === JSON.stringify(esc.after), "tapping Close on the Compare sheet returns to the exact same world state as Escape", JSON.stringify({ esc: esc.after, tap: tap.after }));
	check(tap.after.phoneTab === "detail" && tap.after.selected === "hygge" && tap.after.worldSelection === "hygge" && JSON.stringify(tap.after.camera) === JSON.stringify(tap.initial.camera), "compare Close restores Detail, selection and the pre-compare camera exactly", JSON.stringify({ initial: tap.initial.camera, after: tap.after.camera }));
	check(tap.pin.ok && !tap.pin.behind && Number(tap.pin.opacity) > 0.9 && tap.pin.errorPx <= 1.5, "the selected listing pin stays on its runtime GPS projection after closing Compare (<=1.5px)", JSON.stringify(tap.pin));
	check(esc.pin.ok && esc.pin.errorPx <= 1.5, "Escape leaves the selected pin on the same GPS projection", JSON.stringify(esc.pin));
}

const runBrowseClose = async ({ action }) => {
	const { ctx, page, errors } = await openPhone({ width: 390, height: 844, locale: "es", path: "/es/explore?city=tulum" });
	const before = await snapshot(page);
	if (action === "tap") await page.locator("[data-explore-phone-close]").tap();
	else await page.keyboard.press("Escape");
	await page.waitForTimeout(400);
	const after = await snapshot(page);
	const closeVisible = await page.evaluate(() => {
		const btn = document.querySelector("[data-explore-phone-close]");
		const r = btn?.getBoundingClientRect();
		return Boolean(r && r.width > 0 && getComputedStyle(btn).display !== "none");
	});
	await ctx.close();
	return { before, after, closeVisible, errors };
};
{
	const esc = await runBrowseClose({ action: "esc" });
	const tap = await runBrowseClose({ action: "tap" });
	evidence.browseClose = { esc, tap };
	check(tap.errors.length === 0 && esc.errors.length === 0, "browse close: both paths raise no page errors", JSON.stringify([...tap.errors, ...esc.errors]));
	check(JSON.stringify(tap.after) === JSON.stringify(esc.after), "tapping Close on the Browse sheet returns the same state as Escape", JSON.stringify({ esc: esc.after, tap: tap.after }));
	check(tap.after.sheet === "closed" && tap.after.sheetHidden === true && tap.after.expanded === "false" && tap.after.overflow === undefined, "browse Close collapses the sheet and reveals the 3D world", JSON.stringify(tap.after));
	check(tap.closeVisible === false, "close control hides once the sheet is collapsed (world is already unobstructed)", String(tap.closeVisible));
}

// ------------------------------------------------------------------ 3. keyboard + ES label
{
	const { ctx, page, errors } = await openPhone({ width: 430, height: 932, locale: "es", path: "/es/explore?city=tulum&dev=hygge&compare=hygge,mayan-view" });
	const label = await page.locator("[data-explore-phone-close]").getAttribute("aria-label");
	await page.locator("[data-explore-phone-close]").focus();
	const focused = await page.evaluate(() => document.activeElement?.matches("[data-explore-phone-close]") ?? false);
	const outline = await page.evaluate(() => {
		const el = document.querySelector("[data-explore-phone-close]");
		const cs = getComputedStyle(el);
		return { style: cs.outlineStyle, width: cs.outlineWidth };
	});
	await page.keyboard.press("Enter");
	await page.waitForTimeout(500);
	await settleCamera(page);
	const after = await snapshot(page);
	check(label === "Cerrar" && focused, "ES close control is keyboard focusable with aria-label Cerrar", JSON.stringify({ label, focused }));
	check(after.selected === "" && after.phoneTab === "browse", "Enter on the focused close control activates the same close path", JSON.stringify(after));
	evidence.keyboard = { label, focused, outline, after, errors };
	check(errors.length === 0, "keyboard close raises no page errors", JSON.stringify(errors));
	await ctx.close();
}

// ------------------------------------------------------------------ 4. desktop layout unchanged
{
	const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "en-US", reducedMotion: "reduce" });
	const page = await ctx.newPage();
	await page.goto(`${base}/explore?city=tulum&dev=hygge&compare=hygge,mayan-view`, { waitUntil: "domcontentloaded", timeout: 60000 });
	await waitWorld(page);
	const desktop = await page.evaluate(() => {
		const close = document.querySelector("[data-explore-phone-close]");
		const r = close?.getBoundingClientRect();
		const sideToggle = document.querySelector("[data-explore-side-toggle]");
		const sr = sideToggle?.getBoundingClientRect();
		return {
			closeDisplay: close ? getComputedStyle(close).display : null,
			closeRect: r ? { width: r.width, height: r.height } : null,
			sideToggle: sideToggle ? { hidden: sideToggle.hidden, display: getComputedStyle(sideToggle).display, width: sr.width, height: sr.height } : null,
			tab: document.querySelector("[data-explore]")?.dataset.phoneTab,
			selected: document.querySelector("[data-explore]")?.dataset.selected,
			overflow: document.documentElement.scrollWidth - innerWidth,
		};
	});
	check(desktop.closeDisplay === "none" && desktop.closeRect?.width === 0 && desktop.overflow <= 0 && desktop.selected === "hygge", "desktop layout is unchanged (phone close hidden, no overflow, selection kept)", JSON.stringify(desktop));
	check(desktop.sideToggle && !desktop.sideToggle.hidden && desktop.sideToggle.display !== "none" && desktop.sideToggle.width > 0, "desktop keeps its existing panel control", JSON.stringify(desktop.sideToggle));
	evidence.desktop = desktop;
	await ctx.close();
}

await browser.close();
const failed = results.filter((r) => !r.ok);
const report = { at: new Date().toISOString(), base, total: results.length, passed: results.length - failed.length, failed: failed.length, evidence, results };
writeFileSync(join(outDir, "report.json"), JSON.stringify(report, null, 2));
console.log(`Phone close: ${report.passed}/${report.total} passed, ${report.failed} failed`);
process.exit(failed.length ? 1 : 0);
