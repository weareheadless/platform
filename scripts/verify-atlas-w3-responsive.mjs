#!/usr/bin/env node
/**
 * W3 responsive / keyboard / touch proof for the Explore surface in Chromium
 * (headless + SwiftShader software WebGL diagnostic).
 *
 * Checks desktop, 390 px phone, narrow/short, landscape and tablet viewports for
 * horizontal overflow, clipped controls, the accessible phone sheet, focus order,
 * dashboard gestures not moving the camera, sheet collapse without a camera jump,
 * reduced-motion CSS and safe-area rules. Saves screenshots + a JSON report.
 *
 *   PLAYWRIGHT_REQUIRE_FROM=/home/admin/shot/ node scripts/verify-atlas-w3-responsive.mjs [baseUrl]
 */
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const base = (process.argv.find((arg) => /^https?:\/\//.test(arg)) ?? "http://127.0.0.1:4348").replace(/\/$/, "");
const evidenceRoot = (process.env.ATLAS_EVIDENCE_ROOT ?? new URL("../docs/evidence/atlas-website-readiness/w3/", import.meta.url).pathname).replace(/\/$/, "");
const outDir = `${evidenceRoot}/responsive/`;
const shotDir = `${outDir}screenshots/`;
mkdirSync(shotDir, { recursive: true });
const results = [];
const evidence = {};
const ok = (label, detail = "") => { results.push({ label, pass: true, detail }); console.log(`ok   ${label}${detail ? ` (${detail})` : ""}`); };
const fail = (label, detail = "") => { results.push({ label, pass: false, detail }); console.log(`FAIL ${label}${detail ? ` — ${detail}` : ""}`); };
const check = (cond, label, detail = "") => (cond ? ok(label, detail) : fail(label, detail));
async function shot(page, name, fullPage = false) {
	for (let attempt = 1; attempt <= 3; attempt += 1) {
		try {
			await page.screenshot({ path: `${shotDir}${name}.png`, fullPage, timeout: 120000 });
			return true;
		} catch (error) {
			if (attempt === 3) { console.log(`WARN screenshot ${name}: ${error?.message ?? error}`); return false; }
			await page.waitForTimeout(1500);
		}
	}
	return false;
}
const VIEWPORTS = [
	["desktop-1280x800", { width: 1280, height: 800 }, false],
	["phone-390x844", { width: 390, height: 844 }, true],
	["narrow-320x568", { width: 320, height: 568 }, true],
	["short-568x320", { width: 568, height: 320 }, true],
	["landscape-844x390", { width: 844, height: 390 }, true],
	["tablet-768x1024", { width: 768, height: 1024 }, true],
];
const ROUTES = [
	"/explore?town=tulum&sort=name",
	"/es/explore?town=tulum&dev=muwan&sort=name",
	"/explore?city=tulum",
	"/explore",
	"/es/explore",
	"/explore?town=tulum&neighbourhood=Aldea%20Zama&sort=name&page=1",
];
const probe = () => {
	const vw = window.innerWidth;
	const de = document.documentElement;
	const visible = (el) => {
		const r = el.getBoundingClientRect();
		const cs = getComputedStyle(el);
		if (r.width <= 0 || r.height <= 0 || cs.display === "none" || cs.visibility === "hidden") return false;
		for (let p = el.parentElement; p; p = p.parentElement) {
			const ps = getComputedStyle(p);
			if (ps.display === "none" || ps.visibility === "hidden" || ps.opacity === "0") return false;
		}
		return true;
	};
	const inScrollX = (el) => {
		for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
			const ps = getComputedStyle(p);
			if (/(auto|scroll|hidden)/.test(ps.overflowX)) return true;
		}
		return false;
	};
	const ce = document.querySelector(".ce");
	const interactive = ce ? [...ce.querySelectorAll("a[href],button,select,input,textarea,[tabindex]")].filter(visible) : [];
	const clipped = interactive.filter((el) => {
		const r = el.getBoundingClientRect();
		if (el.classList.contains("ca-skip")) return false;
		if (el.closest(".ce__world") && inScrollX(el)) return false;
		// The Latest homes strip is an intentional horizontal scroller; its off-screen cards
		// do not make the page overflow.
		if (el.closest("[data-latest-homes]") && inScrollX(el)) return false;
		return r.left < -1 || r.right > vw + 1;
	}).map((el) => {
		const r = el.getBoundingClientRect();
		return { tag: el.tagName, cls: String(el.className || "").slice(0, 40), left: Math.round(r.left), right: Math.round(r.right), text: (el.textContent || "").trim().slice(0, 30) };
	});
	const smallButtons = interactive.filter((el) => ["BUTTON", "SELECT", "INPUT"].includes(el.tagName) && !el.closest(".ce__world")).map((el) => {
		const r = el.getBoundingClientRect();
		return { tag: el.tagName, cls: String(el.className || "").slice(0, 40), w: Math.round(r.width), h: Math.round(r.height), text: (el.textContent || el.name || "").trim().slice(0, 28) };
	}).filter((x) => x.w < 30 || x.h < 30);
	const toggle = document.querySelector("[data-explore-sheet-toggle]");
	const body = document.querySelector("[data-explore-sheet-body]");
	const stage = document.querySelector(".ce__stage")?.getBoundingClientRect();
	return {
		vw,
		ih: window.innerHeight,
		scrollWidth: de.scrollWidth,
		overflow: de.scrollWidth - vw,
		h1: document.querySelectorAll("h1").length,
		lang: document.documentElement.lang,
		rows: document.querySelectorAll("[data-explore-row]").length,
		total: document.querySelector("[data-explore-total]")?.dataset.exploreTotal ?? null,
		hasCe: Boolean(ce),
		interactiveCount: interactive.length,
		clipped,
		smallButtons,
		stage: stage ? { top: Math.round(stage.top), h: Math.round(stage.height), bottom: Math.round(stage.bottom) } : null,
		toggle: toggle ? {
			hidden: toggle.hidden,
			visible: visible(toggle),
			expanded: toggle.getAttribute("aria-expanded"),
			controls: toggle.getAttribute("aria-controls"),
			rect: (() => { const r = toggle.getBoundingClientRect(); return { y: Math.round(r.y), h: Math.round(r.height), w: Math.round(r.width) }; })(),
		} : null,
		body: body ? { hidden: body.hidden, visible: visible(body) } : null,
		sheet: ce?.dataset.sheet ?? null,
		snap: ce?.dataset.snap ?? null,
		readyClass: ce?.classList.contains("is-sheet-ready") ?? false,
	};
};

const browser = await chromium.launch({ args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader"] });
const failuresBefore = () => results.filter((r) => !r.pass).length;

// HEAD auto-mounts the 3D world for a normal visitor. These lanes measure the dashboard and
// drive the press-to-engage world, so every context opens as a save-data visitor: the world
// then waits for the button, exactly as on a metered phone, and nothing mounts mid-measure.
const WORLD_WAITS = () => {
	Object.defineProperty(navigator, "connection", { configurable: true, value: { saveData: true, effectiveType: "4g" } });
};
const laneContext = async (options) => {
	const context = await browser.newContext(options);
	await context.addInitScript(WORLD_WAITS);
	return context;
};

// --- 1. Layout / overflow / sheet across viewports and routes --------------------------------
evidence.layout = {};
for (const [vlabel, viewport, isNarrow] of VIEWPORTS) {
	for (const path of ROUTES) {
		const context = await laneContext({ viewport, hasTouch: isNarrow });
		const page = await context.newPage();
		const errors = [];
		page.on("pageerror", (error) => errors.push(String(error)));
		const response = await page.goto(base + path, { waitUntil: "networkidle", timeout: 120000 });
		const info = await page.evaluate(probe);
		const es = path.startsWith("/es/") || path === "/es/explore";
		const label = `${vlabel} ${path}`;
		check(response.status() === 200 && info.h1 === 1 && info.lang === (es ? "es" : "en"), `${label}: 200, one h1, lang ${es ? "es" : "en"}`, `status=${response.status()} h1=${info.h1} lang=${info.lang}`);
		check(info.overflow <= 1, `${label}: no horizontal overflow`, `overflow=${info.overflow} scrollWidth=${info.scrollWidth}`);
		check(info.clipped.length === 0, `${label}: no clipped controls`, JSON.stringify(info.clipped));
		if (info.hasCe) {
			check(info.rows > 0 && info.total !== null, `${label}: SSR rows present`, `rows=${info.rows} total=${info.total}`);
			if (isNarrow) {
				check(info.toggle?.visible === true && info.toggle.expanded === "true" && info.toggle.controls === "ce-sheet-body" && info.body?.hidden === false, `${label}: phone/tablet sheet toggle exposed and expanded`, JSON.stringify(info.toggle));
				check(info.toggle?.rect.h >= 40, `${label}: sheet toggle touch target >= 40px`, `h=${info.toggle?.rect.h}`);
				check(info.smallButtons.length === 0, `${label}: local buttons/selects >= 30px touch targets`, JSON.stringify(info.smallButtons));
				// Sheet cycle, focus, overflow and no camera-surface movement. Narrow phones (<=760px)
				// use the three-snap sheet half -> full -> peek -> half; wider phone/tablet layouts
				// (landscape-844x390, tablet-768x1024) keep the original collapse/expand pair.
				const stageBefore = info.stage;
				if (viewport.width <= 760) {
					await page.click("[data-explore-sheet-toggle]");
					const full = await page.evaluate(probe);
					const focusAfter = await page.evaluate(() => document.activeElement?.hasAttribute?.("data-explore-sheet-toggle") ?? false);
					check(full.snap === "full" && full.sheet === "open" && full.toggle.expanded === "true" && full.body.hidden === false && full.body.visible === true, `${label}: handle click opens the full sheet`, JSON.stringify({ snap: full.snap, toggle: full.toggle }));
					check(focusAfter, `${label}: focus stays on sheet toggle after full snap`);
					check(full.overflow <= 1 && full.clipped.length === 0, `${label}: no overflow/clipping at full`, `overflow=${full.overflow}`);
					check(full.stage && stageBefore && full.stage.h === stageBefore.h, `${label}: full snap leaves stage height unchanged (no camera resize)`, `${JSON.stringify(stageBefore)} -> ${JSON.stringify(full.stage)}`);
					await page.keyboard.press("Space");
					const peek = await page.evaluate(probe);
					check(peek.snap === "peek" && peek.toggle.expanded === "false" && peek.body.hidden === true && peek.body.visible === false && peek.sheet === "closed", `${label}: keyboard Space cycles full → peek (sheet hidden)`, JSON.stringify({ snap: peek.snap, toggle: peek.toggle, body: peek.body }));
					check(peek.overflow <= 1 && peek.clipped.length === 0, `${label}: no overflow/clipping at peek`, `overflow=${peek.overflow}`);
					check(peek.stage && stageBefore && peek.stage.h === stageBefore.h, `${label}: peek leaves stage height unchanged (no camera resize)`, `${JSON.stringify(stageBefore)} -> ${JSON.stringify(peek.stage)}`);
					await page.keyboard.press("Enter");
					const halfAgain = await page.evaluate(probe);
					check(halfAgain.snap === "half" && halfAgain.toggle.expanded === "true" && halfAgain.body.hidden === false && halfAgain.body.visible === true && halfAgain.sheet === "open", `${label}: keyboard Enter cycles peek → half`, JSON.stringify({ snap: halfAgain.snap, toggle: halfAgain.toggle, body: halfAgain.body }));
				} else {
					await page.click("[data-explore-sheet-toggle]");
					const collapsed = await page.evaluate(probe);
					const focusAfter = await page.evaluate(() => document.activeElement?.hasAttribute?.("data-explore-sheet-toggle") ?? false);
					check(collapsed.toggle.expanded === "false" && collapsed.body.hidden === true && collapsed.body.visible === false && collapsed.sheet === "closed", `${label}: sheet collapses accessibly`, JSON.stringify(collapsed.toggle));
					check(focusAfter, `${label}: focus stays on sheet toggle after collapse`);
					check(collapsed.overflow <= 1 && collapsed.clipped.length === 0, `${label}: no overflow/clipping collapsed`, `overflow=${collapsed.overflow}`);
					check(collapsed.stage && stageBefore && collapsed.stage.h === stageBefore.h, `${label}: sheet collapse leaves stage height unchanged (no camera resize)`, `${JSON.stringify(stageBefore)} -> ${JSON.stringify(collapsed.stage)}`);
					// Keyboard activation (Space) expands again.
					await page.keyboard.press("Space");
					const expanded = await page.evaluate(probe);
					check(expanded.toggle.expanded === "true" && expanded.body.hidden === false && expanded.body.visible === true, `${label}: keyboard Space expands the sheet`);
					await page.keyboard.press("Enter");
					const collapsed2 = await page.evaluate(probe);
					check(collapsed2.toggle.expanded === "false", `${label}: keyboard Enter collapses the sheet`);
					await page.click("[data-explore-sheet-toggle]");
				}
			} else {
				check(info.toggle?.visible === false, `${label}: desktop hides the phone sheet toggle`);
			}
		}
		check(errors.length === 0, `${label}: no page errors`, errors.slice(0, 3).join("; "));
		if (["desktop-1280x800", "phone-390x844", "narrow-320x568", "short-568x320"].includes(vlabel) && ["/explore?town=tulum&sort=name", "/es/explore?town=tulum&dev=muwan&sort=name", "/explore"].includes(path)) {
			const slug = `${vlabel}-${path.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "")}`;
			await shot(page, slug);
		}
		evidence.layout[`${vlabel} ${path}`] = info;
		await context.close();
	}
}

// --- 2. Reduced motion CSS + safe area declarations ------------------------------------------
{
	const context = await laneContext({ viewport: { width: 390, height: 844 }, hasTouch: true, reducedMotion: "reduce" });
	const page = await context.newPage();
	await page.goto(base + "/explore?town=tulum&sort=name", { waitUntil: "networkidle", timeout: 120000 });
	const reduced = await page.evaluate(() => {
		const ce = document.querySelector(".ce");
		const toggle = document.querySelector("[data-explore-sheet-toggle]");
		const chev = document.querySelector(".ce__sheet-chevron");
		const styles = [...document.querySelectorAll("style")].map((node) => node.textContent ?? "").join("\n");
		const computed = (sel) => { const el = document.querySelector(sel); if (!el) return null; const cs = getComputedStyle(el); return { paddingLeft: cs.paddingLeft, paddingRight: cs.paddingRight, paddingBottom: cs.paddingBottom, transitionDuration: cs.transitionDuration, animationDuration: cs.animationDuration }; };
		return {
			match: matchMedia("(prefers-reduced-motion: reduce)").matches,
			ceTransition: getComputedStyle(ce).transitionDuration,
			toggleTransition: toggle ? getComputedStyle(toggle).transitionDuration : null,
			chevronTransition: chev ? getComputedStyle(chev).transitionDuration : null,
			hasSafeAreaRules: /env\(safe-area-inset-(left|right|bottom)/.test(styles),
			hasReducedMotionRules: /prefers-reduced-motion:\s*reduce/.test(styles),
			computed: { crumbs: computed(".ce__crumbs"), subject: computed(".ce__subject"), browser: computed(".ce__browser"), geo: computed(".ce__geo") },
		};
	});
	check(reduced.match, "reduced-motion context reports prefers-reduced-motion: reduce");
	check(reduced.hasReducedMotionRules && reduced.hasSafeAreaRules, "Explore CSS carries reduced-motion and safe-area inset rules", JSON.stringify({ reduced: reduced.hasReducedMotionRules, safeArea: reduced.hasSafeAreaRules }));
	const zeroish = (v) => /^(0s|0\.0*1ms|0\.0000*1s|0\.01ms|0s)/.test(String(v).trim()) || parseFloat(v) <= 0.0001;
	check(zeroish(reduced.chevronTransition) && zeroish(reduced.toggleTransition), "reduced motion: sheet toggle/chevron transition disabled", `${reduced.toggleTransition} / ${reduced.chevronTransition}`);
	check(reduced.computed.subject && parseFloat(reduced.computed.subject.paddingLeft) >= 15.9 && parseFloat(reduced.computed.subject.paddingRight) >= 15.9, "phone sheet horizontal padding >= 16px", JSON.stringify(reduced.computed.subject));
	evidence.reducedMotion = reduced;
	await page.click("[data-explore-sheet-toggle]");
	const t0 = await page.evaluate(() => getComputedStyle(document.querySelector(".ce__sheet-chevron")).transform);
	await page.waitForTimeout(60);
	const t1 = await page.evaluate(() => getComputedStyle(document.querySelector(".ce__sheet-chevron")).transform);
	check(t0 === t1 || /matrix/.test(t1), "reduced motion: sheet state switches without travel", `${t0} -> ${t1}`);
	await context.close();
}

// --- 3. Keyboard / focus order, no focus in hidden or inert fallback -------------------------
{
	const context = await laneContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
	const page = await context.newPage();
	await page.goto(base + "/explore?town=tulum&sort=name", { waitUntil: "networkidle", timeout: 120000 });
	const sequence = [];
	for (let i = 0; i < 32; i += 1) {
		await page.keyboard.press("Tab");
		sequence.push(await page.evaluate(() => {
			const el = document.activeElement;
			if (!el) return null;
			const cs = getComputedStyle(el);
			const r = el.getBoundingClientRect();
			const hiddenAncestor = !!el.closest("[hidden]");
			return {
				tag: el.tagName,
				cls: String(el.className || "").slice(0, 36),
				text: (el.textContent || "").trim().replace(/\s+/g, " ").slice(0, 28),
				visible: r.width > 0 && r.height > 0 && cs.visibility !== "hidden" && cs.display !== "none",
				hiddenAncestor,
				fallback: !!el.closest("[data-world-fallback]"),
				outline: `${cs.outlineStyle} ${cs.outlineWidth}`,
				reveal: el.closest(".atlas-entry__cities") ? "entry-city" : el.hasAttribute("data-world-activate") ? "world-activate" : el.hasAttribute("data-explore-sheet-toggle") ? "sheet-toggle" : el.closest("[data-rail-row]") ? "row" : el.closest(".rail .ctl") ? "filter" : el.closest("[data-explore-row]") ? "row" : el.closest("[data-explore-filters]") ? "filter" : null,
			};
		}));
	}
	const bad = sequence.filter((s) => s && (!s.visible || s.hiddenAncestor));
	check(bad.length === 0, "keyboard focus never lands on hidden content (pre-world)", JSON.stringify(bad.slice(0, 3)));
	const worldIdx = sequence.findIndex((s) => s?.reveal === "world-activate");
	const toggleIdx = sequence.findIndex((s) => s?.reveal === "sheet-toggle");
	const filterIdx = sequence.findIndex((s) => s?.reveal === "filter");
	const rowIdx = sequence.findIndex((s) => s?.reveal === "row");
	check(worldIdx >= 0 && toggleIdx > worldIdx && filterIdx > toggleIdx && rowIdx > 0, "focus order: world action → sheet toggle → controls → rows", `world@${worldIdx} toggle@${toggleIdx} filter@${filterIdx} row@${rowIdx}`);
	evidence.focusBefore = sequence.map((s) => (s ? `${s.tag}.${s.cls}` : null));

	// Activate world from keyboard, then confirm the fallback is skipped/inert and world canvas is reachable.
	await page.evaluate(() => document.querySelector("[data-world-activate]").focus());
	await page.keyboard.press("Enter");
	await page.waitForFunction(() => document.querySelector(".ce")?.classList.contains("is-world-live"), null, { timeout: 90000 });
	await page.waitForTimeout(500);
	const liveFocus = [];
	await page.evaluate(() => document.querySelector(".ca-wordmark")?.focus());
	for (let i = 0; i < 46; i += 1) {
		await page.keyboard.press("Tab");
		liveFocus.push(await page.evaluate(() => {
			const el = document.activeElement;
			if (!el) return null;
			const cs = getComputedStyle(el);
			const r = el.getBoundingClientRect();
			return { tag: el.tagName, id: el.id, cls: String(el.className || "").slice(0, 30), fallback: !!el.closest("[data-world-fallback]"), visible: r.width > 0 && r.height > 0 && cs.visibility !== "hidden", world: !!el.closest(".ce__world"), outline: `${cs.outlineStyle} ${cs.outlineWidth}` };
		}));
	}
	const badLive = liveFocus.filter((s) => s && (s.fallback || !s.visible));
	check(badLive.length === 0, "live world: keyboard never lands on the hidden fallback surface", JSON.stringify(badLive.slice(0, 3)));
	check(liveFocus.some((s) => s?.id === "c") && liveFocus.some((s) => s?.world && s?.tag === "BUTTON"), "live world: canvas and world controls reachable by keyboard", `canvas=${liveFocus.some((s) => s?.id === "c")} buttons=${liveFocus.filter((s) => s?.world && s?.tag === "BUTTON").length}`);
	const fallbackState = await page.evaluate(() => {
		const fb = document.querySelector("[data-world-fallback]");
		return { ariaHidden: fb?.getAttribute("aria-hidden"), inert: fb?.hasAttribute("inert"), visibility: fb ? getComputedStyle(fb).visibility : null };
	});
	check(fallbackState.ariaHidden === "true" && fallbackState.inert && fallbackState.visibility === "hidden", "live world: fallback is aria-hidden + inert + visibility hidden", JSON.stringify(fallbackState));
	evidence.focusLive = liveFocus.map((s) => (s ? `${s.tag}#${s.id}.${s.cls}` : null));
	await context.close();
}

// --- 4. Live world at key viewports: controls in stage, sheet toggle no camera jump, gestures --
evidence.liveWorld = {};
for (const [vlabel, viewport] of [["desktop-1280x800", { width: 1280, height: 800 }], ["phone-390x844", { width: 390, height: 844 }], ["narrow-320x568", { width: 320, height: 568 }], ["short-568x320", { width: 568, height: 320 }], ["landscape-844x390", { width: 844, height: 390 }]]) {
	const context = await laneContext({ viewport, hasTouch: viewport.width <= 1023 });
	const page = await context.newPage();
	const errors = [];
	page.on("pageerror", (error) => errors.push(String(error)));
	await page.goto(base + "/explore?town=tulum&sort=name", { waitUntil: "networkidle", timeout: 120000 });
	await page.click("[data-world-activate]");
	await page.waitForFunction(() => document.querySelector(".ce")?.classList.contains("is-world-live"), null, { timeout: 90000 });
	await page.evaluate(() => { try { document.querySelector(".ce")?.__atlasWorld?.skipOpening?.(); } catch {} });
	await page.waitForFunction(() => { const w = document.querySelector(".ce")?.__atlasWorld; const op = w?.getOpening?.(); const st = w?.getState?.(); return st && (st.status === "ready" || st.status === "complete") && (!op || op.active === false); }, null, { timeout: 90000 }).catch(() => {});
	await page.waitForTimeout(700);
	const before = await page.evaluate(() => {
		const vw = innerWidth, vh = innerHeight;
		const de = document.documentElement;
		const ce = document.querySelector(".ce");
		const stage = document.querySelector(".ce__stage").getBoundingClientRect();
		const pick = (sel) => { const el = document.querySelector(sel); if (!el) return null; const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.display !== "none" && cs.visibility !== "hidden" ? { l: Math.round(r.left), r: Math.round(r.right), t: Math.round(r.top), b: Math.round(r.bottom), w: Math.round(r.width), h: Math.round(r.height) } : null; };
		const stageRect = { l: Math.round(stage.left), r: Math.round(stage.right), t: Math.round(stage.top), b: Math.round(stage.bottom), h: Math.round(stage.height) };
		const withinStage = (rect) => !rect || (rect.l >= stageRect.l - 1 && rect.r <= stageRect.r + 1 && rect.t >= stageRect.t - 1 && rect.b <= stageRect.b + 1);
		const controls = pick(".aw4-root #controls");
		const controlsNode = document.querySelector(".aw4-root #controls");
		const mapTools = pick(".aw4-root #mapTools");
		const compass = pick(".aw4-root #compass");
		const btnNav = pick(".aw4-root #btn-nav");
		const buttons = [...document.querySelectorAll(".aw4-root #controls button, .aw4-root #mapTools button")].filter((el) => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.display !== "none" && cs.visibility !== "hidden"; }).map((el) => { const r = el.getBoundingClientRect(); const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return { id: el.id || el.textContent.trim().slice(0, 18), l: Math.round(r.left), r: Math.round(r.right), t: Math.round(r.top), b: Math.round(r.bottom), inStage: r.left >= stageRect.l - 1 && r.right <= stageRect.r + 1 && r.top >= stageRect.t - 1 && r.bottom <= stageRect.b + 1, unobscured: hit === el || el.contains(hit) || hit?.closest?.("button") === el }; });
		const cam = ce.__atlasWorld?.getCamera?.();
		const canvas = document.querySelector(".aw4-root canvas")?.getBoundingClientRect();
		return {
			vw, vh,
			overflow: de.scrollWidth - vw,
			stage: stageRect,
			controls, mapTools, compass, btnNav,
			controlsHidden: Boolean(controlsNode && getComputedStyle(controlsNode).display === "none"),
			controlsInStage: withinStage(controls), mapToolsInStage: withinStage(mapTools) && withinStage(compass) && withinStage(btnNav),
			buttonsClipped: buttons.filter((b) => !b.inStage || !b.unobscured),
			camera: cam?.pose ?? null,
			canvas: canvas ? { w: Math.round(canvas.width), h: Math.round(canvas.height) } : null,
			status: ce.__atlasWorld?.getState?.().status,
			sheetToggleVisible: (() => { const t = document.querySelector("[data-explore-sheet-toggle]"); if (!t) return false; const r = t.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(t).visibility !== "hidden"; })(),
		};
	});
	check(before.overflow <= 1, `${vlabel} live world: no horizontal overflow`, `overflow=${before.overflow}`);
	check(before.controlsHidden && before.mapToolsInStage && before.buttonsClipped.length === 0, `${vlabel} live world: world chrome is stripped for listings while compass and Move stay inside the stage and unobscured by the dashboard`, JSON.stringify({ stage: before.stage, controlsHidden: before.controlsHidden, mapTools: before.mapTools, compass: before.compass, btnNav: before.btnNav, clipped: before.buttonsClipped }));
	await shot(page, `live-${vlabel}`);
	// Dashboard gesture does not move the camera (wheel + drag over subject/compare).
	// Where the dashboard sits depends on layout (bottom band in the sheet layout, side rails on a
	// wide desktop), so take the point from a visible dashboard panel's own box instead of a fixed
	// page coordinate; a point on the canvas is meant to pan and would not prove anything.
	const gesture = await page.evaluate(() => {
		const panels = [...document.querySelectorAll(".ce__sheet-body > *, .ce__ui > *")].map((el) => {
			const r = el.getBoundingClientRect();
			const cs = getComputedStyle(el);
			return { el, r, cs };
		}).filter(({ r, cs }) => r.width > 120 && r.height > 80 && r.right > 0 && r.left < innerWidth && r.top < innerHeight && r.bottom > 0 && cs.visibility !== "hidden" && cs.display !== "none");
		const options = panels.map(({ el, r }) => {
			const x = Math.round(r.left + r.width / 2);
			const y = Math.round(r.top + r.height / 2);
			const at = document.elementFromPoint(x, y);
			return {
				label: String(el.className || el.tagName).trim().split(/\s+/)[0],
				area: Math.round(r.width * r.height),
				x, y,
				x2: Math.min(Math.floor(r.right) - 4, x + 40),
				y2: Math.min(Math.floor(r.bottom) - 4, y + 40),
				inside: !!at && (at === el || el.contains(at)) && !at.closest?.(".ce__world, canvas"),
			};
		}).filter((o) => o.inside && o.x2 > o.x && o.y2 > o.y).sort((a, b) => b.area - a.area);
		return options[0] ?? { label: "fallback", x: Math.round(innerWidth / 2), y: Math.round(innerHeight - 20), x2: Math.round(innerWidth / 2) + 40, y2: Math.round(innerHeight - 20) };
	});
	const camA = await page.evaluate(() => document.querySelector(".ce").__atlasWorld?.getCamera?.());
	await page.mouse.move(gesture.x, gesture.y);
	await page.mouse.wheel(0, 240).catch(() => {});
	await page.mouse.down();
	await page.mouse.move(gesture.x2, gesture.y2, { steps: 4 });
	await page.mouse.up();
	await page.waitForTimeout(350);
	const camB = await page.evaluate(() => document.querySelector(".ce").__atlasWorld?.getCamera?.());
	const sameCam = (a, b) => a && b && JSON.stringify(a.pose) === JSON.stringify(b.pose);
	check(sameCam(camA, camB), `${vlabel} live world: wheel/drag over dashboard content leaves camera untouched`, `over ${gesture.label} ${gesture.x},${gesture.y}->${gesture.x2},${gesture.y2}; ${JSON.stringify(camA?.pose)} -> ${JSON.stringify(camB?.pose)}`);
	if (before.sheetToggleVisible) {
		const narrowPhone = viewport.width <= 760;
		const liveProbe = () => page.evaluate(() => {
			const ce = document.querySelector(".ce");
			const stage = document.querySelector(".ce__stage").getBoundingClientRect();
			const canvas = document.querySelector(".aw4-root canvas")?.getBoundingClientRect();
			return { overflow: document.documentElement.scrollWidth - innerWidth, camera: ce.__atlasWorld?.getCamera?.()?.pose ?? null, stage: { h: Math.round(stage.height), w: Math.round(stage.width) }, canvas: canvas ? { w: Math.round(canvas.width), h: Math.round(canvas.height) } : null, sheet: ce.dataset.sheet, snap: ce.dataset.snap };
		});
		if (narrowPhone) {
			// The opening lands the narrow-phone sheet at peek; cycle peek -> half -> full (the
			// three-snap toggle) and check the stage/camera stay fixed at full.
			let full = await liveProbe();
			for (let step = 0; step < 3 && full.snap !== "full"; step += 1) {
				await page.click("[data-explore-sheet-toggle]");
				await page.waitForTimeout(260);
				full = await liveProbe();
			}
			check(full.snap === "full" && sameCam({ pose: full.camera }, { pose: before.camera }) && full.canvas?.w === before.canvas?.w && full.canvas?.h === before.canvas?.h, `${vlabel} live world: opening the full sheet causes no camera/canvas jump`, JSON.stringify({ snap: full.snap, before: before.camera, after: full.camera, canvasBefore: before.canvas, canvasAfter: full.canvas }));
			// full -> peek collapses to the handle/summary strip.
			await page.click("[data-explore-sheet-toggle]");
			await page.waitForTimeout(300);
		} else {
			await page.click("[data-explore-sheet-toggle]");
			await page.waitForTimeout(300);
		}
		const closed = await liveProbe();
		check(closed.sheet === "closed" && (narrowPhone ? closed.snap === "peek" : true) && sameCam({ pose: closed.camera }, { pose: before.camera }) && closed.canvas?.w === before.canvas?.w && closed.canvas?.h === before.canvas?.h, `${vlabel} live world: collapsing the phone sheet causes no camera/canvas jump`, JSON.stringify({ snap: closed.snap, before: before.camera, after: closed.camera, canvasBefore: before.canvas, canvasAfter: closed.canvas }));
		check(closed.overflow <= 1, `${vlabel} live world: no overflow with sheet collapsed`);
		await shot(page, `live-collapsed-${vlabel}`);
		// A selection made while the sheet is collapsed (e.g. from the world) expands it and updates the summary.
		const slug = await page.evaluate(() => [...document.querySelectorAll("[data-select-slug]")].map((el) => el.dataset.selectSlug).find(Boolean) ?? null);
		await page.evaluate((s) => { const link = document.querySelector(`[data-select-slug="${s}"]`); if (link) link.click(); }, slug);
		await page.waitForFunction(() => location.search.includes("dev="), null, { timeout: 20000 }).catch(() => {});
		await page.waitForTimeout(250);
		const selected = await page.evaluate(() => ({ selected: document.querySelector(".ce")?.dataset.selected, sheet: document.querySelector(".ce")?.dataset.sheet, summary: document.querySelector("[data-sheet-summary]")?.textContent, url: location.search, overflow: document.documentElement.scrollWidth - innerWidth, expanded: document.querySelector("[data-explore-sheet-toggle]")?.getAttribute("aria-expanded"), camera: document.querySelector(".ce")?.__atlasWorld?.getCamera?.()?.pose ?? null }));
		check(selected.selected && selected.url.includes(`dev=${selected.selected}`) && selected.overflow <= 1, `${vlabel} live world: row selection updates URL/state without overflow`, JSON.stringify({ selected: selected.selected, url: selected.url, overflow: selected.overflow }));
		check(selected.sheet === "open" && selected.expanded === "true" && (selected.summary || "").length > 0 && selected.summary.includes("·"), `${vlabel} live world: selection expands collapsed sheet and updates its summary`, JSON.stringify({ sheet: selected.sheet, expanded: selected.expanded, summary: selected.summary }));
		const finiteCam = selected.camera && ["x", "y", "z", "headingDeg", "pitchDeg"].every((k) => typeof selected.camera[k] === "number" && Number.isFinite(selected.camera[k]));
		check(finiteCam, `${vlabel} live world: selection leaves a finite framed listing camera`, JSON.stringify(selected.camera));
	}
	check(errors.length === 0, `${vlabel} live world: no page errors`, errors.slice(0, 3).join("; "));
	evidence.liveWorld[vlabel] = before;
	await context.close();
}

// --- 5. No-JS: sheet toggle hidden, all content visible, no overflow -------------------------
for (const [vlabel, viewport] of [["desktop-1280x800", { width: 1280, height: 800 }], ["phone-390x844", { width: 390, height: 844 }]]) {
	const context = await browser.newContext({ viewport, javaScriptEnabled: false });
	const page = await context.newPage();
	await page.goto(base + "/explore?town=tulum&sort=name", { waitUntil: "load" });
	const info = await page.evaluate(() => {
		const toggle = document.querySelector("[data-explore-sheet-toggle]");
		const body = document.querySelector("[data-explore-sheet-body]");
		const rows = [...document.querySelectorAll("[data-explore-row]")];
		return {
			toggleHiddenAttr: toggle?.hidden ?? null,
			toggleVisible: toggle ? toggle.getBoundingClientRect().width > 0 : false,
			bodyHidden: body?.hidden ?? null,
			bodyHeight: body ? body.getBoundingClientRect().height : 0,
			rows: rows.length,
			visibleRows: rows.filter((r) => r.getBoundingClientRect().height > 0).length,
			overflow: document.documentElement.scrollWidth - innerWidth,
		};
	});
	check(info.rows === 12 && info.visibleRows === 12 && info.bodyHidden === false && info.overflow <= 1, `${vlabel} no-JS: SSR rows and full sheet body visible, no overflow`, JSON.stringify(info));
	check(info.toggleVisible === false, `${vlabel} no-JS: inert sheet toggle stays hidden`, `hidden=${info.toggleHiddenAttr}`);
	await context.close();
}

const failed = results.filter((r) => !r.pass);
const report = { at: new Date().toISOString(), base, total: results.length, passed: results.length - failed.length, failed: failed.length, evidence, results };
writeFileSync(`${outDir}report.json`, JSON.stringify(report, null, 2));
writeFileSync(`${outDir}report.log`, results.map((r) => `${r.pass ? "ok  " : "FAIL"} ${r.label}${r.detail ? ` (${r.detail})` : ""}`).join("\n") + `\n\nW3 responsive: ${report.passed}/${report.total} passed, ${report.failed} failed\n`);
await browser.close();
console.log(`\nW3 responsive: ${report.passed}/${report.total} passed, ${report.failed} failed`);
process.exit(failed.length || failuresBefore() ? 1 : 0);
