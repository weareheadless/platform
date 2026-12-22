/**
 * World-first front door — local proof of the new contract.
 *
 * Contract under test (owner authority, docs/ATLAS_V4.md "World-first front door"):
 *  - `/` and `/explore?city=<modelled>` mount the 3D world without a press and play the
 *    bounded opening; the still plate stays the LCP.
 *  - The home town picker offers the four lead towns; modelled ones enter in place, the rest
 *    hand off to their catalogue at /explore?city=<slug> and say "catalogue only".
 *  - Dashboard -> listing -> detail works from the same surface, desktop and 390px sheet.
 *  - Guards keep the still: save-data and no WebGL never auto-mount; reduced motion mounts
 *    but the renderer drops the opening.
 *
 * Software Chromium/SwiftShader only: timings are not device timings.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const base = (process.argv.find((arg) => /^https?:\/\//.test(arg)) ?? "http://127.0.0.1:4349").replace(/\/$/, "");
const outArg = process.argv.find((arg) => arg.startsWith("--out="));
const outDir = outArg ? outArg.slice(6) : "/home/admin/.cache/opencode-tmp/atlas-shots/w4";
mkdirSync(outDir, { recursive: true });
// Listing-level proof (pin <-> panel sync, detail view, gallery) and its stills. `--media-base` is a
// local front whose projection carries cover/gallery for a few Tulum listings (the W4 test-media
// fixture); without it the gallery checks that need real photos are skipped, never faked.
const listingOutArg = process.argv.find((arg) => arg.startsWith("--out-listing="));
const listingDir = listingOutArg ? listingOutArg.slice(14) : "/home/admin/.cache/opencode-tmp/atlas-shots/w4-listing";
mkdirSync(listingDir, { recursive: true });
const mediaArg = process.argv.find((arg) => arg.startsWith("--media-base="));
const mediaBase = mediaArg ? mediaArg.slice(13).replace(/\/$/, "") : null;

const results = [];
const check = (ok, label, detail = "") => results.push({ ok, label, detail });
const evidence = {};

const browser = await chromium.launch({
	args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader"],
});

const readState = (page) =>
	page.evaluate(() => {
		const ce = document.querySelector("[data-explore]");
		const mount = document.querySelector("[data-world-mount]");
		const fallback = document.querySelector("[data-world-fallback]");
		const activate = document.querySelector("[data-world-activate]");
		const subject = document.querySelector("[data-explore-subject]");
		const body = document.querySelector("[data-explore-subject-body]");
		const style = fallback ? getComputedStyle(fallback) : null;
		return {
			path: location.pathname + location.search,
			lang: document.documentElement.lang,
			h1: [...document.querySelectorAll("h1")].map((node) => node.textContent.trim()),
			ce: ce?.className ?? null,
			opening: ce?.dataset.opening ?? null,
			autoWorld: ce?.dataset.autoWorld ?? null,
			worldStatus: mount?.dataset.worldStatus ?? null,
			canvas: Boolean(mount?.querySelector("canvas")),
			mountChildren: mount ? mount.children.length : 0,
			activateVisible: activate ? Boolean(activate.offsetParent) : null,
			activateDisabled: activate ? activate.disabled : null,
			fallbackVisible: fallback ? (style?.display !== "none" && style?.visibility !== "hidden" && Number(style?.opacity ?? 1) > 0.5) : null,
			fallbackText: fallback?.textContent?.replace(/\s+/g, " ").trim().slice(0, 220) ?? null,
			city: ce?.dataset.city ?? null,
			depth: ce?.dataset.depth ?? null,
			selected: ce?.dataset.selected ?? null,
			picker: [...document.querySelectorAll("[data-townpick] .ca-townpick__item")].map((node) => ({
				text: node.textContent.replace(/\s+/g, " ").trim(),
				tag: node.tagName,
				href: node.getAttribute("href"),
				pick: node.getAttribute("data-home-town-pick"),
			})),
			title: body?.querySelector("[data-explore-title]")?.textContent?.trim() ?? null,
			rows: document.querySelectorAll("[data-explore-row]").length,
			compareRows: document.querySelectorAll("[data-explore-compare-rows] .ce__row").length,
			// Level 3 moved the facts and the full-details link into the side panel's detail view.
			facts: [...document.querySelectorAll("[data-listing-detail] [data-detail-facts] > div")].map((node) => node.textContent.replace(/\s+/g, " ").trim()).slice(0, 8),
			detailLink: document.querySelector("[data-listing-detail] [data-detail-link]")?.getAttribute("href") ?? null,
			overflow: document.documentElement.scrollWidth - window.innerWidth,
			subjectHeight: subject ? Math.round(subject.getBoundingClientRect().height) : null,
			still: document.querySelector(".ce__still img")?.currentSrc ?? null,
		};
	});

// Layout contract (owner feedback 2026-12-19): the world fills the stage and the UI sits on its
// edges. Measures the share of the stage that no panel covers, and where the old overlays went.
const readLayout = (page) =>
	page.evaluate(() => {
		const rect = (selector) => {
			const node = document.querySelector(selector);
			if (!node || !node.offsetParent) return null;
			const box = node.getBoundingClientRect();
			return { x: box.x, y: box.y, w: box.width, h: box.height, r: box.right, b: box.bottom };
		};
		const stage = rect(".ce__stage");
		const left = rect(".ce__subject");
		const side = rect(".ce__side");
		const compare = document.querySelector("[data-explore-compare]");
		const geo = document.querySelector("[data-explore-geo]");
		const sideNode = document.querySelector("[data-explore-side]");
		const covered = (left ? left.w : 0) + (side ? side.w : 0);
		const controls = rect(".aw4-root #controls");
		const tools = rect(".aw4-root #mapTools");
		const controlsNode = document.querySelector(".aw4-root #controls");
		const overlaps = (a, b) => Boolean(a && b && a.x < b.r && a.r > b.x && a.y < b.b && a.b > b.y);
		return {
			stageW: stage?.w ?? 0,
			leftW: left?.w ?? 0,
			sideW: side?.w ?? 0,
			worldShare: stage ? (stage.w - covered) / stage.w : 0,
			compareInSide: Boolean(compare && sideNode?.contains(compare)),
			geoInSide: Boolean(geo && sideNode?.contains(geo)),
			controlsOverlapPanel: overlaps(controls, left) || overlaps(controls, side) || overlaps(tools, left) || overlaps(tools, side),
			controlsHidden: Boolean(controlsNode && getComputedStyle(controlsNode).display === "none"),
			toolsVisible: Boolean(tools),
			controlsVisible: Boolean(controls && tools),
			bottomBand: Boolean(geo && geo.getBoundingClientRect().width > stage?.w * 0.9 && getComputedStyle(geo).position !== "static"),
		};
	});

const shot = async (page, name) => {
	const file = `${outDir}/${name}.jpg`;
	await page.screenshot({ path: file, type: "jpeg", quality: 88, timeout: 180000 });
	return file;
};

const openHome = async (context) => {
	const page = await context.newPage();
	// Record every opening state the client publishes, so a fast software run cannot pass or
	// fail on when the probe happens to look. `data-opening` is written on the .ce root.
	await page.addInitScript(() => {
		window.__openingLog = [];
		new MutationObserver((records) => {
			for (const record of records) {
				if (record.attributeName !== "data-opening") continue;
				const value = record.target.getAttribute("data-opening");
				if (!value) continue;
				window.__openingLog.push({ value, at: Math.round(performance.now()) });
			}
		}).observe(document, { subtree: true, attributes: true, attributeFilter: ["data-opening"] });
	});
	const errors = [];
	page.on("pageerror", (error) => errors.push(String(error)));
	page.on("console", (message) => {
		if (message.type() === "error") errors.push(message.text());
	});
	return { page, errors };
};

// ---------------------------------------------------------------- desktop EN
{
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "en-US" });
	const { page, errors } = await openHome(context);
	const started = Date.now();
	await page.goto(base + "/", { waitUntil: "domcontentloaded" });
	const liveAt = Date.now() - started;
	// Take the opening still as soon as the world goes live and the shot is running, not on a
	// fixed sleep: software rendering decides how long the bounded opening lasts.
	await page.waitForFunction(() => window.__openingLog?.some((row) => row.value === "running") || document.querySelector(".ce")?.dataset.opening === "done", null, { timeout: 180000 }).catch(() => {});
	const openingShot = await shot(page, "desktop-01-home-opening");
	const opening = await readState(page);
	await page.waitForFunction(() => ["done", "held", "interrupted"].includes(document.querySelector(".ce")?.dataset.opening ?? ""), null, { timeout: 180000 }).catch(() => {});
	const settled = await readState(page);
	const openingLog = await page.evaluate(() => window.__openingLog ?? []);
	const openingOrder = openingLog.map((row) => row.value);
	check(opening.canvas && opening.ce.includes("is-world-live"), "desktop home mounts the world without a press", `${opening.ce} live@${liveAt}ms`);
	check(openingOrder.includes("starting") && openingOrder.includes("running") && openingOrder.includes("done"), "desktop home plays the bounded opening on first visit", openingLog.map((row) => `${row.value}@${row.at}ms`).join(" → "));
	const dashboardShot = await shot(page, "desktop-02-dashboard");
	check(settled.opening === "done" || settled.opening === "held", "desktop opening settles", String(settled.opening));
	const layout = await readLayout(page);
	evidence.layout = layout;
	check(layout.worldShare >= 0.5, "desktop 1440: at least 50% of the stage is unobstructed world (approved 320 rail + 380 panel)", `share=${(layout.worldShare * 100).toFixed(1)}% left=${layout.leftW}px side=${layout.sideW}px`);
	check(layout.leftW === 320, "desktop: the left rail is 320px (Browse + Compare design)", `${layout.leftW}px`);
	check(layout.sideW >= 340 && layout.sideW <= 420, "desktop: the right panel is 340-420px", `${layout.sideW}px`);
	check(layout.compareInSide && layout.geoInSide && !layout.bottomBand, "desktop: asking-price comparison and coverage live in the side panel, no middle window or bottom band", JSON.stringify({ compare: layout.compareInSide, geo: layout.geoInSide, band: layout.bottomBand }));
	check(layout.controlsHidden && layout.toolsVisible && !layout.controlsOverlapPanel, "desktop: world chrome is stripped for listings while compass and Move stay visible and clear of both panels", JSON.stringify({ controlsHidden: layout.controlsHidden, toolsVisible: layout.toolsVisible, overlap: layout.controlsOverlapPanel }));
	check(opening.h1.length === 1 && opening.h1[0] === "Tulum", "desktop home has one h1, the modelled town", JSON.stringify(opening.h1));
	check(opening.picker.length === 4 && opening.picker[0].pick === "tulum" && opening.picker.slice(1).every((item) => item.tag === "A"), "picker: Tulum enters in place, other lead towns are catalogue links", JSON.stringify(opening.picker.map((item) => item.text)));
	check(opening.rows > 0 && opening.compareRows > 0, "dashboard renders listings and the asking-price comparison", `rows=${opening.rows} compare=${opening.compareRows}`);

	await page.click('[data-home-town-pick="tulum"]');
	await page.waitForTimeout(5000);
	const afterPick = await readState(page);
	const pickShot = await shot(page, "desktop-03-tulum");
	check(afterPick.selected === "" && afterPick.city === "tulum" && afterPick.ce.includes("is-world-live"), "choosing Tulum keeps the city scope live in place", `${afterPick.ce} selected=${afterPick.selected}`);

	await page.click("[data-explore-side-toggle]");
	await page.waitForTimeout(400);
	const collapsed = await readLayout(page);
	check(collapsed.sideW === 0 && collapsed.worldShare >= 0.75, "desktop: the right panel collapses and gives the world the width", `side=${collapsed.sideW}px share=${(collapsed.worldShare * 100).toFixed(1)}%`);
	await page.click("[data-explore-side-toggle]");
	await page.waitForTimeout(400);

	const row = await page.$("[data-explore-row] a[data-select-slug]");
	let listingShot = null;
	if (row) {
		await row.click();
		await page.waitForTimeout(4000);
		listingShot = await shot(page, "desktop-04-listing");
	}
	const detail = await readState(page);
	check(Boolean(detail.selected) && detail.facts.length > 0 && Boolean(detail.detailLink), "a listing opens in the panel with facts and a detail link", `selected=${detail.selected} facts=${detail.facts.length} href=${detail.detailLink}`);

	let detailShot = null;
	let detailPage = null;
	if (detail.detailLink) {
		await page.goto(base + detail.detailLink, { waitUntil: "domcontentloaded" });
		await page.waitForTimeout(2500);
		detailPage = await shot(page, "desktop-05-detail-page");
		const pageState = await page.evaluate(() => ({
			path: location.pathname,
			h1: [...document.querySelectorAll("h1")].map((node) => node.textContent.trim()),
			worldNodes: document.querySelectorAll("[data-world-mount] canvas, .aw4-root").length,
			returnHref: document.querySelector("[data-explore-return]")?.getAttribute("href") ?? null,
		}));
		evidence.detailPage = pageState;
		check(pageState.h1.length === 1 && pageState.worldNodes === 0, "detail page keeps one h1 and no world payload", JSON.stringify(pageState));
	}

	evidence.desktop = { openingShot, dashboardShot, pickShot, listingShot, detailPage, opening, settled, afterPick, detail, errors };
	check(errors.length === 0, "desktop home has no page errors", errors.slice(0, 3).join(" | "));
	await context.close();
}

// ------------------------------------------------------------------ 390px EN
{
	const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: "en-US" });
	const { page, errors } = await openHome(context);
	await page.goto(base + "/", { waitUntil: "domcontentloaded" });
	await page.waitForFunction(() => document.querySelector(".ce")?.classList.contains("is-world-live"), null, { timeout: 120000 }).catch(() => {});
	await page.waitForFunction(() => ["done", "held"].includes(document.querySelector(".ce")?.dataset.opening ?? ""), null, { timeout: 180000 }).catch(() => {});
	const home = await readState(page);
	const homeInitialSnap = await page.evaluate(() => document.querySelector(".ce")?.dataset.snap ?? null);
	const phoneOpening = await shot(page, "phone-01-home-opening");
	check(home.canvas && home.overflow <= 1, "390px home mounts the world with no horizontal overflow", `overflow=${home.overflow}`);
	check(homeInitialSnap === "peek", "390px home opens on the world-first peek sheet", `snap=${homeInitialSnap}`);
	// New narrow Home contract: the half sheet carries only the summary + place picker, so open
	// it one step before picking a lead town (controls and world remain above).
	await page.click("[data-explore-sheet-toggle]");
	await page.waitForTimeout(300);
	const homeHalf = await readState(page);
	check(homeHalf.subjectHeight !== null && homeHalf.subjectHeight > 240, "390px half sheet shows the place picker and summary", `subject=${homeHalf.subjectHeight}px`);

	await page.click('[data-home-town-pick="tulum"]');
	await page.waitForTimeout(4000);
	const pickPhone = await shot(page, "phone-02-tulum");

	// Home half carries only the picker; the ranked rail appears at full, so open it before listing.
	const afterPickSnap = await page.evaluate(() => document.querySelector(".ce")?.dataset.snap ?? null);
	if (afterPickSnap === "half") {
		await page.click("[data-explore-sheet-toggle]");
		await page.waitForTimeout(300);
	}
	const row = await page.$("[data-rail-row] [data-rail-select]");
	if (row) {
		await row.scrollIntoViewIfNeeded();
		await row.click();
		await page.waitForTimeout(4000);
	} else {
		const toggle = await page.$("[data-explore-sheet-toggle]");
		if (toggle) await toggle.click();
	}
	const listing = await readState(page);
	const phoneListing = await shot(page, "phone-03-listing");
	check(Boolean(listing.selected) && listing.facts.length > 0, "390px: a listing opens in the sheet with facts", `selected=${listing.selected}`);
	check(listing.overflow <= 1, "390px listing state has no horizontal overflow", `overflow=${listing.overflow}`);

	let phoneDetail = null;
	if (listing.detailLink) {
		await page.goto(base + listing.detailLink, { waitUntil: "domcontentloaded" });
		await page.waitForTimeout(2000);
		phoneDetail = await shot(page, "phone-04-detail-page");
	}

	evidence.phone = { phoneOpening, pickPhone, phoneListing, phoneDetail, home, homeInitialSnap, homeHalf, listing, errors };
	check(errors.length === 0, "390px home has no page errors", errors.slice(0, 3).join(" | "));
	await context.close();
}

// ---------------------------------------------------------------------- ES
{
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "es-MX" });
	const { page, errors } = await openHome(context);
	await page.goto(base + "/es/", { waitUntil: "domcontentloaded" });
	await page.waitForFunction(() => document.querySelector(".ce")?.classList.contains("is-world-live"), null, { timeout: 120000 }).catch(() => {});
	await page.waitForTimeout(2500);
	const esHome = await readState(page);
	const esShot = await shot(page, "es-01-home");
	check(esHome.lang === "es" && esHome.h1.length === 1, "ES home: one h1 and html lang=es", JSON.stringify({ lang: esHome.lang, h1: esHome.h1 }));
	check(esHome.picker.length === 4 && /Empieza por un lugar/.test(await page.textContent(".ca-townpick__label")), "ES picker localized", JSON.stringify(esHome.picker.map((item) => item.text)));
	check(esHome.picker.slice(1).every((item) => /^\/(es\/)?explore\?city=/.test(item.href ?? "")), "ES catalogue links stay in /es/explore", JSON.stringify(esHome.picker.map((item) => item.href)));
	evidence.es = { esShot, esHome, errors };
	await context.close();
}

// ------------------------------------------------------- catalogue-only town
{
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "en-US" });
	const { page } = await openHome(context);
	await page.goto(base + "/explore?city=playa-del-carmen", { waitUntil: "domcontentloaded" });
	await page.waitForTimeout(7000);
	const state = await readState(page);
	const file = await shot(page, "desktop-06-catalogue-only");
	check(!state.canvas && state.fallbackVisible === true, "catalogue-only town never mounts the world, keeps the honest still", `canvas=${state.canvas} fallback=${state.fallbackVisible}`);
	check(/catalogue only/i.test(state.fallbackText ?? ""), "catalogue-only copy names the coverage honestly", state.fallbackText ?? "");
	check(state.compareRows > 0 && state.rows > 0, "catalogue-only town still ships listings and the comparison", `rows=${state.rows} compare=${state.compareRows}`);
	evidence.catalogueOnly = { file, state };
	await context.close();
}

// --------------------------------------------------- explore auto-mount + guards
{
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "en-US" });
	const { page } = await openHome(context);
	await page.goto(base + "/explore?city=tulum", { waitUntil: "domcontentloaded" });
	await page.waitForFunction(() => document.querySelector(".ce")?.classList.contains("is-world-live"), null, { timeout: 120000 }).catch(() => {});
	const state = await readState(page);
	check(state.canvas && state.ce.includes("is-world-live"), "/explore?city=tulum mounts the world without a click", String(state.ce));
	evidence.explore = state;
	await context.close();
}

{
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "en-US", reducedMotion: "reduce" });
	const { page } = await openHome(context);
	await page.goto(base + "/", { waitUntil: "domcontentloaded" });
	await page.waitForFunction(() => document.querySelector(".ce")?.classList.contains("is-world-live"), null, { timeout: 120000 }).catch(() => {});
	await page.waitForTimeout(3000);
	const state = await readState(page);
	check(state.canvas && state.ce.includes("is-world-live"), "reduced motion still mounts the world", String(state.ce));
	check(state.opening !== "running", "reduced motion never plays the opening", String(state.opening));
	evidence.reducedMotion = state;
	await context.close();
}

{
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "en-US" });
	const { page } = await openHome(context);
	await page.addInitScript(() => {
		Object.defineProperty(navigator, "connection", { configurable: true, value: { saveData: true, effectiveType: "4g" } });
	});
	await page.goto(base + "/", { waitUntil: "domcontentloaded" });
	await page.waitForTimeout(7000);
	const state = await readState(page);
	check(!state.canvas && state.activateVisible === true, "save-data keeps the still and the explicit control", `canvas=${state.canvas} activate=${state.activateVisible}`);
	evidence.saveData = state;
	await context.close();
}

{
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "en-US" });
	const { page } = await openHome(context);
	await page.addInitScript(() => {
		const original = HTMLCanvasElement.prototype.getContext;
		HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
			if (typeof type === "string" && type.includes("webgl")) return null;
			return original.call(this, type, ...rest);
		};
	});
	await page.goto(base + "/", { waitUntil: "domcontentloaded" });
	await page.waitForTimeout(7000);
	const state = await readState(page);
	check(!state.canvas && state.fallbackVisible === true, "no WebGL keeps the still plate and the SSR catalogue", `canvas=${state.canvas} fallback=${state.fallbackVisible}`);
	check(/not available in this browser/i.test(await page.textContent("[data-world-note]").catch(() => "") ?? ""), "no-WebGL note drops the automatic-open promise", await page.textContent("[data-world-note]").catch(() => "n/a"));
	evidence.noWebGL = state;
	await context.close();
}


// =================================================================== listing level: shared helpers
const SYNC_BASE = mediaBase ?? base;
const lshot = async (page, name) => {
	const file = `${listingDir}/${name}.jpg`;
	await page.screenshot({ path: file, type: "jpeg", quality: 86, timeout: 180000 });
	return file;
};
// A magnified crop of the junction where the line meets the card border (real pixels, enlarged 8x
// with nearest-neighbour scaling, so the stroke and the CSS border can be compared pixel for pixel).
const junctionCrop = async (page, name) => {
	// Coordinates are read from the live DOM at the moment of the shot (a smooth scroll or a moving
	// camera would make an earlier reading point somewhere else).
	await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
	await page.waitForTimeout(400);
	const L = await page.evaluate(() => {
		const ce = document.querySelector(".ce");
		const g = ce.querySelector("g[data-leader-id]");
		const pts = (g?.getAttribute("data-leader-points") || "").split(" ").filter(Boolean).map((t) => t.split(",").map(Number));
		if (pts.length < 2) return null;
		const r = ce.getBoundingClientRect();
		const [x, y] = pts[pts.length - 1];
		return { x2: r.left + x, y2: r.top + y };
	});
	if (!L) return null;
	const clip = { x: Math.max(0, Math.round(L.x2) - 40), y: Math.max(0, Math.round(L.y2) - 28), width: 80, height: 56 };
	const png = await page.screenshot({ clip, type: "png", timeout: 120000 });
	const zoom = await page.context().newPage();
	await zoom.setViewportSize({ width: 640, height: 448 });
	await zoom.setContent(`<body style="margin:0;background:#000"><img style="width:640px;height:448px;image-rendering:pixelated;display:block" src="data:image/png;base64,${png.toString("base64")}"></body>`);
	const file = `${listingDir}/${name}.jpg`;
	await zoom.screenshot({ path: file, type: "jpeg", quality: 92 });
	await zoom.close();
	return file;
};
// The selected listing's lead photo, measured the way a visitor meets it: no scrolling, decoded,
// uncovered, in its real ratio. Returns everything the assertions need.
const heroProbe = (page) =>
	page.evaluate(async () => {
		const img = document.querySelector("[data-listing-detail] [data-detail-hero] img");
		if (!img) return { found: false };
		let decoded = false;
		try { await img.decode(); decoded = true; } catch { decoded = img.complete && img.naturalWidth > 0; }
		const r = img.getBoundingClientRect();
		const cx = r.left + r.width / 2;
		const cy = r.top + r.height / 2;
		const hit = document.elementFromPoint(cx, cy);
		const strip = document.querySelector("[data-listing-detail] [data-detail-strip]");
		const sr = strip ? strip.getBoundingClientRect() : null;
		const all = [...document.querySelectorAll("[data-listing-detail] [data-detail-gallery] img")];
		return {
			found: true,
			scrollY: Math.round(scrollY),
			rect: { top: Math.round(r.top), left: Math.round(r.left), right: Math.round(r.right), bottom: Math.round(r.bottom), w: Math.round(r.width), h: Math.round(r.height) },
			viewport: { w: innerWidth, h: innerHeight },
			inside: r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight && r.right <= innerWidth && r.width > 0 && r.height > 0,
			stripInside: sr ? sr.bottom <= innerHeight && sr.top >= 0 : null,
			naturalWidth: img.naturalWidth,
			naturalHeight: img.naturalHeight,
			decoded,
			covered: hit !== img,
			hit: hit ? `${hit.tagName}.${String(hit.className).slice(0, 30)}` : null,
			src: img.currentSrc || img.src,
			objectFit: getComputedStyle(img).objectFit,
			attrRatio: Number(img.getAttribute("width")) / Number(img.getAttribute("height")),
			naturalRatio: img.naturalWidth / img.naturalHeight,
			boxRatio: r.width / r.height,
			capped: r.height >= Math.min(innerHeight * 0.44, 340) - 1 || r.height >= 229,
			eager: all.length > 0 && all.every((node) => node.loading === "eager"),
			priority: img.getAttribute("fetchpriority"),
			count: all.length,
		};
	});
const checkHero = (label, h) => {
	check(h.found && h.scrollY === 0 && h.inside, `${label}: the lead photo is fully inside the viewport with no scrolling`, JSON.stringify({ rect: h.rect, viewport: h.viewport, scrollY: h.scrollY }));
	check(h.found && h.naturalWidth > 0 && h.decoded, `${label}: the lead photo loaded and decoded (naturalWidth ${h.naturalWidth})`, JSON.stringify({ nw: h.naturalWidth, decoded: h.decoded }));
	check(h.found && !h.covered, `${label}: nothing covers the lead photo (elementFromPoint at its centre is the image)`, String(h.hit));
	check(h.found && h.objectFit === "contain" && Math.abs(h.attrRatio - h.naturalRatio) < 0.02 && (Math.abs(h.boxRatio - h.naturalRatio) < 0.03 || h.capped), `${label}: the photo keeps its real aspect ratio (never stretched)`, JSON.stringify({ fit: h.objectFit, attr: h.attrRatio, natural: h.naturalRatio, box: h.boxRatio, capped: h.capped }));
	check(h.found && h.eager && h.priority === "high", `${label}: the listing's photos load eagerly, lead photo with high fetch priority`, JSON.stringify({ eager: h.eager, priority: h.priority }));
};
const newPage = async (viewport, options = {}) => {
	const context = await browser.newContext({ viewport, locale: options.locale ?? "en-US", reducedMotion: options.reducedMotion ?? "no-preference", deviceScaleFactor: 1 });
	const page = await context.newPage();
	const errors = [];
	page.on("pageerror", (error) => errors.push(String(error)));
	page.on("console", (message) => {
		if (message.type() === "error" && !/Failed to load resource/.test(message.text())) errors.push(message.text());
	});
	return { context, page, errors };
};
const waitLive = async (page) => {
	await page.waitForFunction(() => document.querySelector(".ce")?.classList.contains("is-world-live"), null, { timeout: 180000 });
	await page.waitForFunction(() => ["done", "held", "interrupted", "started"].includes(document.querySelector(".ce")?.dataset.opening ?? ""), null, { timeout: 180000 }).catch(() => {});
};
// Wait until the camera stops moving (software rendering decides how long a flight takes).
const settle = async (page, quietMs = 900, maxMs = 90000) => {
	const started = Date.now();
	let last = "";
	let since = Date.now();
	while (Date.now() - started < maxMs) {
		const now = await page.evaluate(() => {
			const cam = document.querySelector(".ce")?.__atlasWorld?.getCamera?.();
			return cam ? JSON.stringify(cam.pose, (k, v) => (typeof v === "number" ? Math.round(v * 10) / 10 : v)) : "";
		});
		if (now !== last) {
			last = now;
			since = Date.now();
		} else if (Date.now() - since >= quietMs) return true;
		await page.waitForTimeout(250);
	}
	return false;
};
// Everything the pin/leader contract needs, read in one synchronous evaluate so a frame cannot
// land between the reads. The expected position is computed here from the payload's lat/lng and
// the manifest's coordinate frame, then projected through the live camera by the world.
const readPinRaw = (page, slug) =>
	page.evaluate((slug) => {
		const ce = document.querySelector(".ce");
		const world = ce.__atlasWorld;
		const payload = JSON.parse(ce.querySelector("[data-explore-payload]").textContent);
		const home = payload.homes[slug];
		const frame = world.coordinateFrame();
		// The frame's z axis is SOUTH (sectors.json coordinateFrame.axes), so northing is negative z.
		const anchor = home && home.lat !== null && frame ? [(home.lng - frame.originLonLat[0]) * frame.mPerDeg.m_lon, -(home.lat - frame.originLonLat[1]) * frame.mPerDeg.m_lat] : null;
		const q = anchor ? world.projectGround(anchor[0], anchor[1], 0.5) : null;
		const canvas = ce.querySelector("canvas#c") ?? ce.querySelector("canvas");
		const cr = canvas.getBoundingClientRect();
		const pinEl = ce.querySelector("#areaPin");
		const m = /translate3d\(([-\d.]+)px,\s*([-\d.]+)px/.exec(pinEl.style.transform || "");
		const rect = (el) => (el ? el.getBoundingClientRect() : null);
		const rail = rect(ce.querySelector(".ce__subject"));
		const sideEl = ce.querySelector("[data-explore-side]");
		const side = sideEl && getComputedStyle(sideEl).display !== "none" ? rect(sideEl) : null;
		const desktop = matchMedia("(min-width: 1024px)").matches;
		const band = { left: desktop && rail ? rail.right : cr.left, right: desktop && side ? side.left : cr.right, top: cr.top, bottom: cr.bottom };
		const line = ce.querySelector("g[data-leader-id]");
		const svg = ce.querySelector(".ce__leader");
		const ceRect = ce.getBoundingClientRect();
		const edge = ce.querySelector("[data-pin-edge]");
		const title = ce.querySelector("[data-listing-detail] .ld__title");
		const toggle = ce.querySelector("[data-explore-sheet-toggle]");
		return {
			expected: q ? { x: cr.left + q.x, y: cr.top + q.y, behind: q.behind } : null,
			pin: { opacity: Number(pinEl.style.opacity || 0), x: m ? cr.left + Number(m[1]) : null, y: m ? cr.top + Number(m[2]) : null, compact: pinEl.classList.contains("is-compact") },
			leaderState: svg ? svg.getAttribute("data-leader") : "none",
			line: line && svg && svg.getAttribute("data-leader") === "on" ? (() => { const raw = (line.getAttribute("data-leader-points") || "").split(" ").filter(Boolean).map((t) => t.split(",").map(Number)); const pts = raw.map(([x, y]) => ({ x: ceRect.left + x, y: ceRect.top + y })); return pts.length >= 2 ? { points: pts, raw: raw.map(([x, y]) => ({ x, y })), x1: pts[0].x, y1: pts[0].y, x2: pts[pts.length - 1].x, y2: pts[pts.length - 1].y, shape: line.getAttribute("data-leader-shape"), stroke: getComputedStyle(line.querySelector("polyline")).strokeWidth, strokeColor: getComputedStyle(line.querySelector("polyline")).stroke, glow: getComputedStyle(line).filter, extras: line.querySelectorAll("circle, rect").length } : null; })() : null,
			cardEdge: (() => {
				const head = ce.querySelector("[data-listing-detail] .ld__head");
				const subject = ce.querySelector(".ce__ui");
				const lit = (el) => { if (!el) return null; const c = getComputedStyle(el, "::before"); return { content: c.content, width: c.width, height: c.height, color: c.backgroundColor }; };
				const sideRect = sideEl ? sideEl.getBoundingClientRect() : null;
				const phoneHead = !desktop ? ce.querySelector(".ce__phone-head")?.getBoundingClientRect() : null;
				const subjectBox = subject ? (({ top, left }) => ({ top, left }))(subject.getBoundingClientRect()) : null;
				if (subjectBox && phoneHead) subjectBox.top = phoneHead.top;
				return { head: lit(head), headRect: head ? (({ top, bottom, left }) => ({ top, bottom, left }))(head.getBoundingClientRect()) : null, subject: lit(subject), subjectRect: subjectBox, leaderX: parseFloat(ce.style.getPropertyValue("--leader-x")), panelLeft: sideRect ? sideRect.left : null, border: sideEl ? getComputedStyle(sideEl).borderLeftWidth + " " + getComputedStyle(sideEl).borderLeftColor : null, ring: ce.querySelector("#areaPin .ring") ? ce.querySelector("#areaPin .ring").getBoundingClientRect().width / 2 : null, unit: parseFloat(getComputedStyle(ce).getPropertyValue("--ce-unit")) || 8 };
			})(),
			edge: edge && !edge.hidden ? { x: Number(edge.getAttribute("data-edge-x")), y: Number(edge.getAttribute("data-edge-y")), text: edge.textContent.trim() } : null,
			titleRect: title ? (({ left, top, width, height }) => ({ left, top, width, height }))(title.getBoundingClientRect()) : null,
			toggleRect: toggle && !toggle.hidden ? (({ left, top, right, width }) => ({ left, top, right, width }))(toggle.getBoundingClientRect()) : null,
			band,
			desktop,
			viewportW: innerWidth,
			viewportH: innerHeight,
			activeView: world.getState().activeView,
			status: ce.querySelector("#levelStatus")?.textContent ?? null,
			label: ce.querySelector("#areaK")?.textContent ?? null,
			selected: ce.dataset.selected,
			sideOpen: ce.dataset.side !== "closed",
		};
	}, slug);
// Rendered pixels of one small rectangle (a 1px row or column), decoded on a canvas. Both sample
// points of a check come from one screenshot, so a camera step cannot land between them.
const sampleRect = async (page, { x, y, width, height }) => {
	const png = await page.screenshot({ clip: { x, y, width, height }, type: "png", timeout: 60000 });
	const probe = await page.context().newPage();
	await probe.setContent(`<canvas id="c" width="${width}" height="${height}"></canvas>`);
	const data = await probe.evaluate(async (b64) => {
		const img = new Image();
		img.src = `data:image/png;base64,${b64}`;
		await img.decode();
		const c = document.getElementById("c");
		const g = c.getContext("2d");
		g.drawImage(img, 0, 0);
		return [...g.getImageData(0, 0, c.width, c.height).data];
	}, png.toString("base64"));
	await probe.close();
	return data;
};
const pixels = {
	at: (data, width, x, y) => {
		if (!data || x < 0 || y < 0) return null;
		const i = (y * width + x) * 4;
		return i + 2 < data.length ? [data[i], data[i + 1], data[i + 2]] : null;
	},
	warm: (rgb) => Boolean(rgb) && Math.abs(rgb[0] - 242) <= 14 && Math.abs(rgb[1] - 163) <= 14 && Math.abs(rgb[2] - 119) <= 14,
	// The contiguous warm run through (x, y) along the row, as offsets inside the sampled rect.
	run: (data, width, height, x, y) => {
		if (!pixels.warm(pixels.at(data, width, x, y))) return null;
		let l = x;
		let r = x;
		while (l > 0 && pixels.warm(pixels.at(data, width, l - 1, y))) l--;
		while (r < width - 1 && pixels.warm(pixels.at(data, width, r + 1, y))) r++;
		return [l, r];
	},
};
const readPin = async (page, slug) => {
	// The border pixel is read from a screenshot, which lags a moving camera. Sample until the
	// pixels agree with the geometry read from the DOM and that geometry held across the shot: a
	// frame in which the line stepped aside proves nothing.
	let r = null;
	for (let attempt = 0; attempt < 8; attempt++) {
		r = await readPinRaw(page, slug);
		if (r.line && !r.desktop && r.cardEdge.subjectRect) {
			const top = Math.round(r.cardEdge.subjectRect.top);
			const x = Math.round(r.line.x2);
			if (top < 0 || top >= r.viewportH) {
				// The sheet's top edge is scrolled out of view: bring the page back to the top and read again.
				await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
				await page.waitForTimeout(500);
				continue;
			}
			const left = Math.max(0, x - 48);
			const width = Math.min(r.viewportW - left, 96);
			const row = await sampleRect(page, { x: left, y: top, width, height: 1 });
			const inIdx = x - 8 - left;
			// 24px clear of the line's landing point, on whichever side the viewport allows.
			const aboveX = x - 24 >= left ? x - 24 : x + 24;
			const run = pixels.run(row, width, 1, inIdx, 0);
			const litX = r.cardEdge.subjectRect.left + r.cardEdge.leaderX;
			const drawn = run && Math.abs((run[0] + run[1] + 1) / 2 + left - litX) <= 1;
			r.litPixels = {
				x,
				aboveX,
				attempts: attempt + 1,
				inHead: pixels.at(row, width, inIdx, 0),
				above: aboveX >= left && aboveX < left + width ? pixels.at(row, width, aboveX - left, 0) : null,
				run: run ? [run[0] + left, run[1] + left] : null,
			};
			const after = await readPinRaw(page, slug);
			if (!(after.leaderState === "on" && Math.round(after.line?.x2 ?? -1) === x && Math.round(after.cardEdge.subjectRect?.top ?? -1) === top)) continue;
			if (drawn) return r;
			await page.waitForTimeout(250);
			continue;
		}
		if (!(r.line && r.desktop && r.cardEdge.headRect)) return r;
		const x = Math.round(r.cardEdge.panelLeft);
		const top = Math.round(r.cardEdge.headRect.top);
		const bottom = top + 5;
		const from = Math.max(0, top - 14);
		const col = await sampleRect(page, { x, y: from, width: 1, height: Math.max(1, bottom - from) });
		r.litPixels = { x, inHead: pixels.at(col, 1, 0, top + 4 - from), above: pixels.at(col, 1, 0, top - 14 - from) };
		const after = await readPinRaw(page, slug);
		if (after.leaderState === "on" && Math.round(after.cardEdge.headRect?.top ?? -1) === top && Math.round(after.cardEdge.panelLeft ?? -1) === x) return r;
	}
	return r;
};
const inBand = (r) => r.expected && !r.expected.behind && r.expected.x >= r.band.left + 10 && r.expected.x <= r.band.right - 10 && r.expected.y >= r.band.top + 10 && r.expected.y <= r.band.bottom - 10;
// One step of the anchoring contract: the pin sits on the projection of its lat/lng (<=2px), stays
// visible (as the pin or, off-screen, as the edge indicator), and the leader runs pin -> header.
const checkPinStep = (label, r) => {
	if (!r.expected) {
		check(false, `${label}: selected listing has coordinates and the world can project them`, "no projection");
		return;
	}
	if (inBand(r)) {
		const dx = Math.abs((r.pin.x ?? 1e9) - r.expected.x);
		const dy = Math.abs((r.pin.y ?? 1e9) - r.expected.y);
		check(r.pin.opacity === 1 && dx <= 2 && dy <= 2, `${label}: pin sits on its lat/lng projection (<=2px) and is visible`, `pin=(${r.pin.x?.toFixed(1)},${r.pin.y?.toFixed(1)}) expected=(${r.expected.x.toFixed(1)},${r.expected.y.toFixed(1)}) d=(${dx.toFixed(2)},${dy.toFixed(2)})`);
		const panelWanted = r.desktop ? r.sideOpen : true;
		if (!panelWanted) {
			check(r.leaderState === "off", `${label}: leader line hides cleanly when the panel is collapsed`, r.leaderState);
		} else {
			const L = r.line;
			check(r.leaderState === "on" && Boolean(L), `${label}: leader line is drawn while the panel is open`, `state=${r.leaderState}`);
			if (L) {
				const orth = L.points.every((pt, i, all) => i === 0 || Math.abs(pt.x - all[i - 1].x) <= 0.5 || Math.abs(pt.y - all[i - 1].y) <= 0.5);
				check(orth && L.points.length >= 2, `${label}: every segment is strictly horizontal or vertical (<=0.5px), no diagonals`, JSON.stringify(L.points.map((pt) => [Math.round(pt.x * 10) / 10, Math.round(pt.y * 10) / 10])));
				check(L.raw.every((pt) => Math.abs(pt.x * 2 - Math.round(pt.x * 2)) < 1e-6 && Math.abs(pt.y * 2 - Math.round(pt.y * 2)) < 1e-6), `${label}: every coordinate sits on a whole or half pixel`, JSON.stringify(L.raw.slice(0, 5)));
				const rim = Math.max(Math.abs(L.x1 - r.expected.x), Math.abs(L.y1 - r.expected.y));
				check(Math.abs(rim - (r.cardEdge.ring ?? 14)) <= 1.5 && (Math.abs(L.x1 - r.expected.x) <= 1 || Math.abs(L.y1 - r.expected.y) <= 1), `${label}: line starts on the rim of the pin's ring and tracks the pin`, `start=(${L.x1.toFixed(1)},${L.y1.toFixed(1)}) pin=(${r.expected.x.toFixed(1)},${r.expected.y.toFixed(1)}) ring=${r.cardEdge.ring}`);
				check(L.stroke === "1px" && L.extras === 0 && (L.glow === "none" || L.glow === ""), `${label}: hairline stroke, no glow, no joint dots or terminal shape`, `stroke=${L.stroke} extras=${L.extras} glow=${L.glow}`);
				const warm = "rgb(242, 163, 119)";
				if (r.desktop) {
					const edgeX = Math.round(r.cardEdge.panelLeft) + 0.5;
					const near = (rgb) => rgb && Math.abs(rgb[0] - 242) <= 14 && Math.abs(rgb[1] - 163) <= 14 && Math.abs(rgb[2] - 119) <= 14;
					check(Math.abs(L.x2 - edgeX) <= 1 && L.y2 >= r.cardEdge.headRect.top && L.y2 <= r.cardEdge.headRect.bottom, `${label}: line ends on the panel border, inside the selected card's header`, `end=(${L.x2},${L.y2}) edgeX=${edgeX} head=${JSON.stringify(r.cardEdge.headRect)}`);
					check(near(r.litPixels?.inHead) && !near(r.litPixels?.above) && /^1px/.test(r.cardEdge.border ?? ""), `${label}: the card's selected edge is lit in the same 1px stroke and colour while the line shows (rendered border pixel)`, JSON.stringify({ litPixels: r.litPixels, border: r.cardEdge.border }));
				} else {
					const sj = r.cardEdge.subject;
					const litX = r.cardEdge.subjectRect.left + r.cardEdge.leaderX;
					check(Math.abs(L.y2 - (r.cardEdge.subjectRect.top + 0.5)) <= 1 && Math.abs(L.x2 - litX) <= 1, `${label}: line drops into the sheet's top edge`, `end=(${L.x2},${L.y2}) sheetTop=${r.cardEdge.subjectRect.top} litX=${litX}`);
					const nearW = (rgb) => rgb && Math.abs(rgb[0] - 242) <= 14 && Math.abs(rgb[1] - 163) <= 14 && Math.abs(rgb[2] - 119) <= 14;
					// The strip is 4 units wide and centred where the line lands; the pixel run proves it
					// is the strip, not a wide band, and that it is dark 24px clear of the landing point.
					const u = r.cardEdge.unit;
					const run = r.litPixels?.run;
					const strip = Boolean(run) && run[1] - run[0] + 1 === 4 * u && Math.abs((run[0] + run[1] + 1) / 2 - litX) <= 1;
					check(Boolean(sj) && sj.content !== "none" && sj.height === "1px" && sj.color === warm && nearW(r.litPixels?.inHead) && !nearW(r.litPixels?.above) && strip, `${label}: the sheet's top border lights up in the same ${4 * u}px stroke where the line arrives, and is dark 24px away (one rendered frame)`, JSON.stringify({ sj, litPixels: r.litPixels, litX }));
				}
			}
		}
	} else {
		check(Boolean(r.edge) && r.leaderState === "edge", `${label}: ground point is off-screen, so the edge indicator shows and the line steps aside`, JSON.stringify({ state: r.leaderState, edge: r.edge, expected: r.expected }));
	}
};

// =============================================== stage fills the viewport: measured, 6 sizes
for (const [width, height] of [[1440, 900], [1280, 800], [1239, 800], [1180, 820], [1024, 768], [390, 844]]) {
	const { context, page } = await newPage({ width, height });
	// Layout only: keep the still plate and skip the world so six sizes stay cheap.
	await page.addInitScript(() => {
		Object.defineProperty(navigator, "connection", { configurable: true, value: { saveData: true, effectiveType: "4g" } });
	});
	for (const dev of [false, true]) {
		await page.goto(`${base}/${dev ? "?dev=xacte" : ""}`, { waitUntil: "domcontentloaded" });
		await page.waitForSelector(".ce__side", { state: "attached" });
		await page.waitForTimeout(700);
		const m = await page.evaluate(() => {
			const box = (selector) => {
				const node = document.querySelector(selector);
				if (!node || !node.offsetParent) return null;
				const r = node.getBoundingClientRect();
				return { top: r.top, bottom: r.bottom, h: r.height };
			};
			const ce = box(".ce");
			const header = box("header");
			const side = box(".ce__side");
			const rail = box(".ce__subject");
			const sideNode = document.querySelector(".ce__side");
			return {
				inner: innerHeight,
				ce,
				headBottom: header ? header.bottom : 0,
				side,
				rail,
				scrollY: Math.round(scrollY),
				overflow: document.documentElement.scrollWidth - innerWidth,
				sideScrolls: sideNode ? sideNode.scrollHeight > sideNode.clientHeight : null,
			};
		});
		const gap = Math.round((m.inner - m.ce.bottom) * 10) / 10;
		const tag = `${width}×${height}${dev ? " listing selected" : ""}`;
		const desktop = width >= 1024;
		check(m.scrollY === 0 && gap <= 0, `stage fills the viewport, no dead band under it @ ${tag}`, `ce.bottom=${m.ce.bottom.toFixed(1)} innerHeight=${m.inner} gap=${gap}px (<=0 required)`);
		check(Math.abs(m.ce.top - m.headBottom) <= 1, `stage starts exactly under the header @ ${tag}`, `ce.top=${m.ce.top.toFixed(1)} header.bottom=${m.headBottom.toFixed(1)}`);
		check(m.overflow <= 0, `no horizontal overflow @ ${tag}`, `overflow=${m.overflow}`);
		if (desktop) {
			check(Boolean(m.side) && Boolean(m.rail) && Math.abs(m.side.bottom - m.ce.bottom) <= 0.5 && Math.abs(m.rail.bottom - m.ce.bottom) <= 0.5, `rail and side panel run to the bottom edge @ ${tag}`, `side.bottom=${m.side?.bottom} rail.bottom=${m.rail?.bottom} ce.bottom=${m.ce.bottom}`);
			if (dev) check(m.sideScrolls === true, `detail scrolls inside the side panel instead of growing the page @ ${tag}`, `sideScrolls=${m.sideScrolls}`);
		}
	}
	await context.close();
}

// ============================================== 1024-1239: world live, panels, controls, collapse
for (const [width, height] of [[1024, 768], [1180, 820]]) {
	const { context, page, errors } = await newPage({ width, height });
	await page.goto(`${SYNC_BASE}/`, { waitUntil: "domcontentloaded" });
	await waitLive(page);
	await page.waitForTimeout(2500);
	const layout = await readLayout(page);
	const still = await lshot(page, `range-${width}x${height}-home`);
	check(layout.controlsHidden && layout.toolsVisible && !layout.controlsOverlapPanel, `${width}×${height}: world chrome is stripped for listings while compass and Move stay visible and clear of both panels`, JSON.stringify({ controlsHidden: layout.controlsHidden, toolsVisible: layout.toolsVisible, overlap: layout.controlsOverlapPanel, share: `${(layout.worldShare * 100).toFixed(1)}%`, left: layout.leftW, side: layout.sideW }));
	check(layout.worldShare >= 0.35, `${width}×${height}: world keeps at least 35% of the stage with both panels open`, `${(layout.worldShare * 100).toFixed(1)}%`);
	await page.click("[data-explore-side-toggle]");
	await page.waitForTimeout(400);
	const closed = await readLayout(page);
	check(closed.sideW === 0 && closed.worldShare >= 0.65, `${width}×${height}: collapsing the right panel hands its width to the world`, `${(closed.worldShare * 100).toFixed(1)}%`);
	evidence[`range${width}`] = { layout, closed, still, errors };
	check(errors.length === 0, `${width}×${height}: no page errors`, errors.slice(0, 2).join(" | "));
	await context.close();
}

// ==================================================== listing level, desktop: sync, anchor, detail
let desktopListing = null;
{
	const { context, page, errors } = await newPage({ width: 1440, height: 900 });
	await page.goto(`${SYNC_BASE}/`, { waitUntil: "domcontentloaded" });
	await waitLive(page);
	await page.waitForFunction(() => ["done", "held", "interrupted"].includes(document.querySelector(".ce")?.dataset.opening ?? ""), null, { timeout: 180000 }).catch(() => {});
	await settle(page);

	// 1) panel -> world: the row selects, the world flies to its pin, and both name the same listing.
	const rows = await page.$$eval("[data-rail-row]", (nodes) => nodes.map((node) => node.dataset.slug));
	const preferred = mediaBase ? "uxul" : (rows.includes("xacte") ? "xacte" : rows[0]);
	if (mediaBase) await page.goto(`${SYNC_BASE}/?city=tulum&neighbourhood=&sort=newest`, { waitUntil: "domcontentloaded" }).catch(() => {});
	await waitLive(page);
	await settle(page);
	const pick = (await page.$(`[data-rail-row][data-slug="${preferred}"] [data-rail-select]`)) ?? (await page.$("[data-rail-row] [data-rail-select]"));
	const slug = await pick.getAttribute("data-rail-select");
	await pick.click();
	await settle(page);
	let r = await readPin(page, slug);
	const detailInfo = await page.evaluate(() => {
		const detail = document.querySelector("[data-listing-detail]");
		const text = (selector) => detail?.querySelector(selector)?.textContent?.replace(/\s+/g, " ").trim() ?? null;
		return {
			slug: detail?.dataset.detailSlug ?? null,
			title: text(".ld__title"),
			listHidden: document.querySelector("[data-explore-browser]")?.hidden ?? null,
			back: Boolean(detail?.querySelector("[data-detail-back]")),
			full: detail?.querySelector("[data-detail-link]")?.getAttribute("href") ?? null,
			price: text("[data-detail-price]"),
			blocks: [...(detail?.querySelectorAll("[data-detail-price-panel], [data-detail-facts-block], [data-detail-summary], [data-detail-brief], [data-detail-verdict], [data-detail-amenities], [data-detail-history], [data-detail-gallery]") ?? [])].map((node) => Object.keys(node.dataset).find((key) => key.startsWith("detail"))),
			facts: [...(detail?.querySelectorAll("[data-fact]") ?? [])].map((node) => node.dataset.fact),
			gallery: Number(detail?.querySelector("[data-detail-gallery]")?.dataset.photoCount ?? -1),
			galleryEmptyText: text(".ld__gallery--empty .ld__empty-title"),
			world: document.querySelector(".ce").__atlasWorld.getState().selection?.slug ?? null,
			label: document.querySelector("#areaK")?.textContent ?? null,
			go: document.querySelector("#areaGo")?.textContent ?? null,
			price: document.querySelector("#areaP")?.textContent ?? null,
			homeTitle: JSON.parse(document.querySelector("[data-explore-payload]").textContent).homes[location.search.match(/dev=([^&]+)/)?.[1] ?? ""]?.title ?? null,
		};
	});
	check(detailInfo.slug === slug && detailInfo.world === slug && r.selected === slug, "panel -> world: the selected listing is the same one in the panel and in the world", `panel=${detailInfo.slug} world=${detailInfo.world} root=${r.selected}`);
	check(detailInfo.label === detailInfo.title && /View data/.test(detailInfo.go ?? ""), "pin popup names the selected listing and carries a View data link", `popup="${detailInfo.label}" title="${detailInfo.title}" go="${detailInfo.go}" price="${detailInfo.price}"`);
	check(r.status !== null && r.status.includes(detailInfo.title) && !/Muwan/.test(r.status), "level status names the selected listing (root cause: frozen Muwan copy)", String(r.status));
	check(detailInfo.listHidden === true && detailInfo.back && detailInfo.full === `/listings/${slug}`, "detail view replaces the listings list and has a back control and the full-details link", JSON.stringify({ hidden: detailInfo.listHidden, back: detailInfo.back, full: detailInfo.full }));
	check(["price-panel", "facts-block", "gallery"].every((k) => detailInfo.blocks.map((b) => String(b).replace(/^detail/, "").toLowerCase()).some((b) => b.includes(k.replace("-", "")))) && detailInfo.facts.includes("types") && detailInfo.facts.includes("delivery"), "detail shows price block, facts (type, delivery, …) and a gallery block", JSON.stringify({ blocks: detailInfo.blocks, facts: detailInfo.facts }));
	if (!mediaBase) check(detailInfo.gallery === 0 && /No photos published yet/.test(detailInfo.galleryEmptyText ?? ""), "a listing without media shows the honest no-photos state, no stand-in image", JSON.stringify({ count: detailInfo.gallery, text: detailInfo.galleryEmptyText }));
	checkPinStep("listing level (from panel)", r);
	check(r.pin.compact === false && r.activeView === "listing", "at listing level the pin shows its full popup", `view=${r.activeView}`);
	desktopListing = { slug, detailInfo };
	const stillPanel = await lshot(page, "desktop-01-listing-from-panel");
	await junctionCrop(page, "desktop-08-junction-zoom");

	// 2) pin -> panel: the popup's link opens the detail in the panel even when the panel is collapsed.
	await page.click("[data-explore-side-toggle]");
	await page.waitForTimeout(300);
	await page.click("#areaGo");
	await page.waitForTimeout(500);
	const opened = await page.evaluate(() => ({ side: document.querySelector(".ce").dataset.side, active: document.activeElement?.className ?? "", sel: document.querySelector(".ce").dataset.selected, url: location.pathname }));
	check(opened.side !== "closed" && opened.sel === slug && /ld__title/.test(opened.active) && /explore|^\/$/.test(opened.url), "the popup's View data link opens the listing in the panel (panel reopens, focus on its title, no page jump)", JSON.stringify(opened));

	// 3) anchoring through zoom, rotate, views and the aerial tour.
	const sectors = await page.evaluate(async () => {
		const world = document.querySelector(".ce").__atlasWorld;
		const base = world.getState().assetBase;
		const frame = world.coordinateFrame();
		const manifest = await (await fetch(`${base}sectors.json`)).json();
		return { frame, file: manifest.coordinateFrame ?? null };
	});
	check(Boolean(sectors.frame) && JSON.stringify(sectors.frame.originLonLat) === JSON.stringify(sectors.file?.originLonLat) && sectors.frame.mPerDeg.m_lon === sectors.file?.mPerDeg?.m_lon, "world origin and metres-per-degree come from the shipped manifest (lat/lng -> metres mapping)", JSON.stringify(sectors.frame));
	const step = async (label, fn, still = null) => {
		await fn();
		await settle(page);
		const reading = await readPin(page, slug);
		checkPinStep(label, reading);
		if (still) await lshot(page, still);
		return reading;
	};
	await step("Listing -> rotate (E x6)", async () => {
		await page.focus("canvas#c");
		for (let i = 0; i < 6; i++) await page.keyboard.press("e");
	});
	await step("Listing -> zoom out (wheel)", async () => {
		const box = await page.locator("canvas#c").boundingBox();
		await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
		for (let i = 0; i < 4; i++) await page.mouse.wheel(0, 500);
	});
	await step("Neighbourhood view", async () => {
		await page.evaluate(() => document.querySelector("#view-neighbourhood")?.click());
	}, "desktop-03-neighbourhood-zoom");
	const cityRead = await step("City view (3600 m)", async () => {
		await page.evaluate(() => document.querySelector("#view-city")?.click());
	}, "desktop-04-city-zoom");
	check(cityRead.pin.compact === true, "wider views keep the pin as ring + halo + name (compact), never a rooftop claim", `compact=${cityRead.pin.compact}`);
	await step("City -> rotate (Q x8)", async () => {
		await page.focus("canvas#c");
		for (let i = 0; i < 8; i++) await page.keyboard.press("q");
	});
	// aerial tour: sample the pin while the camera is moving
	await page.evaluate(() => document.querySelector("#btn-fly")?.click());
	for (let i = 1; i <= 3; i++) {
		await page.waitForTimeout(1500);
		checkPinStep(`aerial tour sample ${i}`, await readPin(page, slug));
	}
	await page.evaluate(() => document.querySelector("#btn-fly")?.click());
	await settle(page);

	// 4) off-screen: pan the camera away -> the edge indicator replaces the line; it re-frames the pin.
	await page.evaluate(() => {
		const world = document.querySelector(".ce").__atlasWorld;
		const cam = world.getCamera();
		world.restoreCamera({ ...cam, pose: { ...cam.pose, x: cam.pose.x + 2600, z: cam.pose.z + 2600 }, activeView: null, free: true });
	});
	await settle(page);
	const away = await readPin(page, slug);
	checkPinStep("camera panned away", away);
	const stillEdge = await lshot(page, "desktop-05-edge-indicator");
	await page.click("[data-pin-edge]");
	await settle(page);
	const back = await readPin(page, slug);
	check(inBand(back), "the edge indicator re-frames the listing: pin back in the open world", JSON.stringify(back.expected));
	checkPinStep("after re-frame", back);

	// 5) collapsed panel: no target -> the line hides cleanly (pin stays)
	await page.click("[data-explore-side-toggle]");
	await page.waitForTimeout(500);
	await settle(page);
	const collapsed = await readPin(page, slug);
	check(collapsed.leaderState === "off" || collapsed.leaderState === "edge", "collapsed panel: the leader line hides cleanly", collapsed.leaderState);
	// Re-open through the button's own click path in one page task; Playwright's scroll-into-view
	// wait can stall under software GL while the wider canvas renders a frame.
	await page.evaluate(() => document.querySelector("[data-explore-side-toggle]")?.click());
	await page.waitForTimeout(400);

	// 6) back control returns to the list
	await page.click("[data-detail-back]");
	await page.waitForTimeout(500);
	const afterBack = await page.evaluate(() => ({ list: !document.querySelector("[data-explore-browser]").hidden, detail: document.querySelector("[data-explore-detail]").hidden, selected: document.querySelector(".ce").dataset.selected, leader: document.querySelector(".ce__leader")?.getAttribute("data-leader") ?? "none" }));
	check(afterBack.list && afterBack.detail && afterBack.selected === "" && afterBack.leader === "off", "back control: list returns, detail closes, selection and leader clear", JSON.stringify(afterBack));

	// 7) world -> panel: click a resting pin
	await page.evaluate(() => document.querySelector("#view-city")?.click());
	await settle(page);
	const pinClick = await page.evaluate(() => {
		const ce = document.querySelector(".ce");
		const stage = ce.querySelector("canvas#c").getBoundingClientRect();
		const rail = ce.querySelector(".ce__subject").getBoundingClientRect();
		const side = ce.querySelector("[data-explore-side]").getBoundingClientRect();
		const hits = [...ce.querySelectorAll("#openingPins.is-rest .aw4-pin")].filter((el) => el.style.visibility === "visible" && Number(el.style.opacity) > 0.5);
		const usable = hits.map((el) => ({ el, r: el.querySelector(".aw4-pin-hit").getBoundingClientRect() })).filter(({ r }) => r.left > rail.right + 20 && r.right < side.left - 20 && r.top > stage.top + 20 && r.bottom < stage.bottom - 90);
		const target = usable[Math.floor(usable.length / 2)];
		return target ? { slug: target.el.dataset.slug, title: target.el.title, x: target.r.left + target.r.width / 2, y: target.r.top + target.r.height / 2, count: hits.length } : { count: hits.length };
	});
	check(Boolean(pinClick.slug) && pinClick.count > 5, "resting pins for the unselected listings are visible in the world", `visible pins=${pinClick.count}`);
	let fromPin = null;
	if (pinClick.slug) {
		await page.mouse.click(pinClick.x, pinClick.y);
		await settle(page);
		fromPin = await readPin(page, pinClick.slug);
		const panelTitle = await page.evaluate(() => document.querySelector("[data-listing-detail] .ld__title")?.textContent.trim() ?? null);
		check(fromPin.selected === pinClick.slug && panelTitle === pinClick.title && fromPin.label === pinClick.title, "world -> panel: clicking a pin selects that listing in the panel (same name in pin popup and panel)", `pin="${pinClick.title}" panel="${panelTitle}" popup="${fromPin.label}"`);
		checkPinStep("listing level (from pin)", fromPin);
		await lshot(page, "desktop-02-listing-from-pin");
	}
	evidence.listingDesktop = { slug, detailInfo, pinClick, fromPin, stillPanel, stillEdge };
	check(errors.length === 0, "listing-level desktop run has no page errors", errors.slice(0, 3).join(" | "));
	await context.close();
}


// ============ listing photos are on screen straight away: every test-media listing, both viewports
if (mediaBase) {
	const fixtureHost = new URL("http://127.0.0.1:4392").host;
	for (const [width, height, tag] of [[1440, 900, "desktop 1440x900"], [390, 844, "390px"]]) {
		const { context, page, errors } = await newPage({ width, height });
		await page.addInitScript(() => {
			Object.defineProperty(navigator, "connection", { configurable: true, value: { saveData: true, effectiveType: "4g" } });
		});
		for (const slug of ["ensamble", "sands-tulum", "hygge", "amira-district", "tson", "uxul"]) {
			await page.goto(`${mediaBase}/?dev=${slug}`, { waitUntil: "load" });
			// Narrow Home opens on the world-first peek sheet; lift it to half so the detail
			// panel (and its hero photo) is on screen, as the old half-sheet landing did.
			if (width < 760) {
				const toggle = await page.$("[data-explore-sheet-toggle]");
				if (toggle) {
					await toggle.click();
					await page.waitForTimeout(300);
				}
			}
			await page.waitForSelector("[data-listing-detail] [data-detail-hero] img", { timeout: 60000 });
			await page.waitForFunction(() => { const i = document.querySelector("[data-listing-detail] [data-detail-hero] img"); return i && i.complete && i.naturalWidth > 0; }, null, { timeout: 60000 });
			const hero = await heroProbe(page);
			checkHero(`${tag} ${slug}`, hero);
			check(hero.found && new URL(hero.src).host === fixtureHost && hero.count === 6, `${tag} ${slug}: photos are the staging media fixture URLs (6 photos)`, `${hero.src} count=${hero.count}`);
			if (hero.count > 1) check(width >= 1024 ? hero.stripInside === true : true, `${tag} ${slug}: the strip sits above the fold under the lead photo (desktop)`, JSON.stringify({ strip: hero.stripInside }));
			if (slug === "uxul" || slug === "ensamble") await lshot(page, `${width >= 1024 ? "desktop" : "phone"}-photos-above-fold-${slug}`);
		}
		await page.goto(`${base}/?dev=xacte`, { waitUntil: "load" });
		if (width < 760) {
			const toggle = await page.$("[data-explore-sheet-toggle]");
			if (toggle) {
				await toggle.click();
				await page.waitForTimeout(300);
			}
		}
		await page.waitForSelector("[data-listing-detail] [data-detail-gallery]");
		const none = await page.evaluate(() => { const g = document.querySelector("[data-listing-detail] [data-detail-gallery]"); const r = g.getBoundingClientRect(); return { imgs: g.querySelectorAll("img, picture, svg").length, text: g.querySelector(".ld__empty-title")?.textContent.trim() ?? null, top: Math.round(r.top), bottom: Math.round(r.bottom), vh: innerHeight, count: g.dataset.photoCount }; });
		check(none.imgs === 0 && none.count === "0" && /No photos published yet/.test(none.text ?? ""), `${tag}: a listing without media shows an honest no-photos state (no image of any kind)`, JSON.stringify(none));
		check(errors.length === 0, `${tag}: photo runs have no page errors`, errors.slice(0, 2).join(" | "));
		await context.close();
	}
}

// ===== /listings/<slug>: a portrait photo keeps its ratio (letterboxed in the frame), never cropped
if (mediaBase) {
	const { context, page, errors } = await newPage({ width: 390, height: 844 });
	await page.addInitScript(() => {
		Object.defineProperty(navigator, "connection", { configurable: true, value: { saveData: true, effectiveType: "4g" } });
	});
	await page.goto(`${mediaBase}/listings/uxul`, { waitUntil: "load" });
	await page.waitForSelector(".ca-listing-gallery__item img");
	await page.waitForFunction(() => [...document.querySelectorAll(".ca-listing-gallery__item img")].every((i) => i.complete), null, { timeout: 60000 });
	const shots = await page.evaluate(() =>
		[...document.querySelectorAll(".ca-listing-gallery__item")].map((figure) => {
			const img = figure.querySelector("img");
			const f = figure.getBoundingClientRect();
			const r = img.getBoundingClientRect();
			// With object-fit: contain the visible photo is the image fitted into its box.
			const scale = Math.min(r.width / img.naturalWidth, r.height / img.naturalHeight);
			const shown = { w: img.naturalWidth * scale, h: img.naturalHeight * scale };
			return { fit: getComputedStyle(img).objectFit, natural: img.naturalWidth / img.naturalHeight, attr: Number(img.getAttribute("width")) / Number(img.getAttribute("height")), shownRatio: shown.w / shown.h, inside: r.left >= f.left - 0.5 && r.right <= f.right + 0.5 && r.top >= f.top - 0.5 && r.bottom <= f.bottom + 0.5, portrait: img.naturalHeight > img.naturalWidth, frame: { w: Math.round(f.width), h: Math.round(f.height) } };
		}),
	);
	const portraits = shots.filter((s) => s.portrait);
	check(shots.length >= 4 && portraits.length >= 1, "listing page: the gallery has portrait and landscape photos (fixture)", JSON.stringify(shots.map((s) => s.natural.toFixed(2))));
	check(shots.every((s) => s.fit === "contain" && Math.abs(s.shownRatio - s.natural) < 0.01 && s.inside), "listing page: every gallery photo is shown whole at its native ratio (contain, inside its frame, never cropped)", JSON.stringify(shots.map((s) => [s.fit, s.natural.toFixed(2), s.shownRatio.toFixed(2)])));
	check(portraits.every((s) => Math.abs(s.attr - s.natural) < 0.02), "listing page: the portrait's width/height attributes carry its native ratio (no forced 1200x750)", JSON.stringify(portraits.map((s) => [s.attr.toFixed(3), s.natural.toFixed(3)])));
	await page.evaluate(() => { const strip = document.querySelector("[data-gallery-strip]"); strip.scrollIntoView({ block: "center" }); });
	await page.waitForTimeout(500);
	await lshot(page, "listing-page-portrait-letterbox");
	check(errors.length === 0, "listing page portrait run has no page errors", errors.slice(0, 2).join(" | "));
	await context.close();
}

// =========================================== gallery: real photos, many ratios, lightbox, swipe
if (mediaBase) {
	const { context, page, errors } = await newPage({ width: 1440, height: 900 });
	await page.goto(`${mediaBase}/?dev=uxul`, { waitUntil: "domcontentloaded" });
	await waitLive(page);
	await settle(page);
	const gallery = await page.evaluate(async () => {
		const g = document.querySelector("[data-detail-gallery]");
		const imgs = [...g.querySelectorAll("img")];
		await Promise.all(imgs.map((img) => (img.complete ? null : new Promise((resolve) => { img.addEventListener("load", resolve, { once: true }); img.addEventListener("error", resolve, { once: true }); }))));
		const thumbs = [...g.querySelectorAll(".ld__thumb")].map((node) => Math.round(node.getBoundingClientRect().width));
		return {
			count: Number(g.dataset.photoCount),
			hero: Boolean(g.querySelector("[data-detail-hero] img")),
			loaded: imgs.filter((img) => img.naturalWidth > 0).length,
			total: imgs.length,
			lazy: imgs.filter((img) => img.loading === "lazy").length,
			thumbWidths: thumbs,
			ratios: [...g.querySelectorAll(".ld__thumb")].map((node) => node.style.getPropertyValue("--ld-ratio")),
			alts: imgs.filter((img) => img.alt).length,
		};
	});
	check(gallery.count === 6 && gallery.hero && gallery.loaded === gallery.total, "gallery renders the real cover + gallery photos (6) and they load", JSON.stringify(gallery));
	check(gallery.lazy === 0 && gallery.alts === gallery.total, "the selected listing's gallery images load eagerly (none lazy) and carry alt text", `lazy=${gallery.lazy} alts=${gallery.alts}/${gallery.total}`);
	check(new Set(gallery.ratios).size >= 3 && Math.max(...gallery.thumbWidths) > Math.min(...gallery.thumbWidths) + 30, "mixed aspect ratios keep their own shape in the strip (portrait narrower than landscape)", JSON.stringify({ ratios: gallery.ratios, widths: gallery.thumbWidths }));
	checkHero("desktop live world uxul", await heroProbe(page));
	const stillGallery = await lshot(page, "desktop-07-gallery-detail");
	await page.click("[data-detail-hero] [data-lightbox-open]");
	await page.waitForSelector(".ld-lb");
	await page.waitForTimeout(500);
	const lb1 = await page.evaluate(() => ({ count: document.querySelector(".ld-lb__count").textContent, src: document.querySelector(".ld-lb__img").src, modal: document.querySelector(".ld-lb").getAttribute("aria-modal") }));
	await page.keyboard.press("ArrowRight");
	await page.waitForTimeout(300);
	const lb2 = await page.evaluate(() => ({ count: document.querySelector(".ld-lb__count").textContent, src: document.querySelector(".ld-lb__img").src }));
	const stillLightbox = await lshot(page, "desktop-06-lightbox");
	// swipe: drag left on the stage steps forward, drag right steps back
	const box = await page.locator(".ld-lb__stage").boundingBox();
	await page.mouse.move(box.x + box.width * 0.7, box.y + box.height / 2);
	await page.mouse.down();
	await page.mouse.move(box.x + box.width * 0.3, box.y + box.height / 2, { steps: 6 });
	await page.mouse.up();
	await page.waitForTimeout(300);
	const lb3 = await page.evaluate(() => document.querySelector(".ld-lb__count")?.textContent ?? "closed");
	await page.keyboard.press("Escape");
	await page.waitForTimeout(300);
	const closed = await page.evaluate(() => ({ open: Boolean(document.querySelector(".ld-lb")), focus: document.activeElement?.className ?? "" }));
	check(lb1.count === "1 / 6" && lb2.count === "2 / 6" && lb1.src !== lb2.src && lb1.modal === "true", "lightbox opens on the cover, arrow keys step through photos", JSON.stringify({ lb1, lb2 }));
	check(lb3 === "3 / 6", "lightbox swipe steps one photo", lb3);
	check(!closed.open && /ld__photo-btn/.test(closed.focus), "Escape closes the lightbox and returns focus to the photo", JSON.stringify(closed));
	// a one-photo listing is not required here; the empty state is covered above for xacte
	evidence.gallery = { gallery, stillGallery, stillLightbox };
	check(errors.length === 0, "gallery run has no page errors", errors.slice(0, 3).join(" | "));
	await context.close();
}

// ======================================================= listing level, phone (390 px): sheet + pin
{
	const { context, page, errors } = await newPage({ width: 390, height: 844 });
	await page.goto(`${SYNC_BASE}/`, { waitUntil: "domcontentloaded" });
	await waitLive(page);
	await page.waitForFunction(() => ["done", "held", "interrupted"].includes(document.querySelector(".ce")?.dataset.opening ?? ""), null, { timeout: 180000 }).catch(() => {});
	await settle(page);
	// Narrow Home opens on the world-first peek sheet; lift to full to reach the ranked rail.
	for (let i = 0; i < 2; i += 1) {
		const snap = await page.evaluate(() => document.querySelector(".ce")?.dataset.snap ?? null);
		if (snap === "full") break;
		await page.click("[data-explore-sheet-toggle]");
		await page.waitForTimeout(350);
	}
	const pick = (await page.$(`[data-rail-row][data-slug="${mediaBase ? "uxul" : "xacte"}"] [data-rail-select]`)) ?? (await page.$("[data-rail-row] [data-rail-select]"));
	const slug = await pick.getAttribute("data-rail-select");
	await pick.scrollIntoViewIfNeeded();
	await pick.click();
	await page.waitForTimeout(1500);
	await page.evaluate(() => window.scrollTo(0, 0));
	await settle(page);
	let r = await readPin(page, slug);
	const sheet = await page.evaluate(() => ({
		detail: Boolean(document.querySelector("[data-listing-detail]")),
		hiddenList: document.querySelector("[data-explore-browser]").hidden,
		overflow: document.documentElement.scrollWidth - innerWidth,
		label: document.querySelector("#areaK")?.textContent,
		title: document.querySelector("[data-listing-detail] .ld__title")?.textContent.trim(),
	}));
	check(sheet.detail && sheet.hiddenList && sheet.label === sheet.title && sheet.overflow <= 0, "390px: the detail view sits in the sheet and names the same listing as the pin", JSON.stringify(sheet));
	checkPinStep("390px listing level", r);
	await lshot(page, "phone-01-listing-from-panel");
	await junctionCrop(page, "phone-07-junction-zoom");
	await page.evaluate(() => document.querySelector("#view-neighbourhood")?.click());
	await settle(page);
	checkPinStep("390px Neighbourhood view", await readPin(page, slug));
	await lshot(page, "phone-02b-neighbourhood-zoom");
	await page.evaluate(() => document.querySelector("#view-city")?.click());
	await settle(page);
	r = await readPin(page, slug);
	checkPinStep("390px City view", r);
	await lshot(page, "phone-03-city-zoom");
	await page.evaluate(() => {
		const world = document.querySelector(".ce").__atlasWorld;
		const cam = world.getCamera();
		world.restoreCamera({ ...cam, pose: { ...cam.pose, x: cam.pose.x + 2600, z: cam.pose.z + 2600 }, activeView: null, free: true });
	});
	await settle(page);
	r = await readPin(page, slug);
	checkPinStep("390px camera panned away", r);
	await lshot(page, "phone-04-edge-indicator");
	await page.click("[data-pin-edge]");
	await settle(page);
	await page.evaluate(() => document.querySelector("#view-city")?.click());
	await settle(page);
	// pin -> sheet on the phone: click a resting pin
	await page.click("[data-detail-back]").catch(async () => {
		await page.evaluate(() => document.querySelector("[data-detail-back]")?.click());
	});
	await page.waitForTimeout(500);
	const pinTap = await page.evaluate(() => {
		// Back scrolls the restored row into view; measure from the top, in the same tick as the click target.
		window.scrollTo({ top: 0, behavior: "instant" });
		const ce = document.querySelector(".ce");
		const stage = ce.querySelector("canvas#c").getBoundingClientRect();
		const head = ce.querySelector(".ce__phone-head")?.getBoundingClientRect();
		const bottomLimit = head ? Math.min(stage.bottom - 80, head.top - 8) : stage.bottom - 80;
		const hits = [...ce.querySelectorAll("#openingPins.is-rest .aw4-pin")].filter((el) => el.style.visibility === "visible" && Number(el.style.opacity) > 0.5);
		const usable = hits.map((el) => ({ el, r: el.querySelector(".aw4-pin-hit").getBoundingClientRect() })).filter(({ r }) => r.left > 20 && r.right < innerWidth - 20 && r.top > stage.top + 20 && r.bottom < bottomLimit);
		const target = usable[Math.floor(usable.length / 2)];
		return target ? { slug: target.el.dataset.slug, title: target.el.title, x: target.r.left + target.r.width / 2, y: target.r.top + target.r.height / 2 } : null;
	});
	if (pinTap) {
		await page.mouse.click(pinTap.x, pinTap.y);
		await settle(page);
		await page.waitForTimeout(800);
		await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
		const tapped = await readPin(page, pinTap.slug);
		const t = await page.evaluate(() => document.querySelector("[data-listing-detail] .ld__title")?.textContent.trim() ?? null);
		check(tapped.selected === pinTap.slug && t === pinTap.title, "390px world -> sheet: tapping a pin selects that listing in the sheet", `pin="${pinTap.title}" sheet="${t}"`);
		checkPinStep("390px listing level (from pin)", tapped);
		await lshot(page, "phone-02-listing-from-pin");
	} else {
		check(false, "390px: a resting pin is tappable in the world", "no visible pin");
	}
	if (mediaBase) {
		await page.goto(`${mediaBase}/?dev=uxul`, { waitUntil: "domcontentloaded" });
		await waitLive(page);
		await settle(page);
		// Narrow Home lands on peek; lift to half so the detail hero photo is inside the viewport.
		if (await page.evaluate(() => document.querySelector(".ce")?.dataset.snap === "peek")) {
			const toggle = await page.$("[data-explore-sheet-toggle]");
			if (toggle) {
				await toggle.click();
				await page.waitForTimeout(300);
			}
		}
		await page.waitForTimeout(800);
		checkHero("390px live world uxul", await heroProbe(page));
		await lshot(page, "phone-05-gallery-sheet");
		await page.evaluate(() => document.querySelector("[data-lightbox-open]").click());
		await page.waitForSelector(".ld-lb");
		await page.waitForTimeout(400);
		const lbBox = await page.evaluate(() => { const r = document.querySelector(".ld-lb__img").getBoundingClientRect(); return { w: r.width, h: r.height, vw: innerWidth }; });
		check(lbBox.w <= lbBox.vw && lbBox.w > 100, "390px: the lightbox photo fits the screen", JSON.stringify(lbBox));
		await lshot(page, "phone-06-lightbox");
	}
	check(errors.length === 0, "390px listing-level run has no page errors", errors.slice(0, 3).join(" | "));
	await context.close();
}

// ----- router harness: three synthetic lines (the future compare mode), drawn from the router itself
{
	const file = `${listingDir}/leader-router-harness.html`;
	const { spawnSync } = await import("node:child_process");
	const run = spawnSync("node", ["scripts/test-atlas-leader-router.mjs", `--svg=${file}`], { cwd: new URL("..", import.meta.url).pathname, encoding: "utf8" });
	check(run.status === 0, "leader router unit test (3+ synthetic pins and cards, no crossings or overlaps)", (run.stdout || "").split("\n").filter((l) => l.startsWith("FAIL")).join(" | "));
	const { context, page } = await newPage({ width: 1160, height: 480 });
	await page.goto(`file://${file}`);
	await lshot(page, "leader-router-3-lines");
	await context.close();
}

// ----- listing-level evidence
// (written with the rest of the report below)

await browser.close();

const passed = results.filter((row) => row.ok).length;
for (const row of results) console.log(`${row.ok ? "ok  " : "FAIL"} ${row.label}${row.detail ? ` (${row.detail})` : ""}`);
console.log(`\nWorld-first home: ${passed}/${results.length} passed, ${results.length - passed} failed`);
writeFileSync(`${outDir}/report.json`, JSON.stringify({ base, passed, total: results.length, results, evidence }, null, 2));
if (passed !== results.length) process.exitCode = 1;
