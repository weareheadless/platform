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
			facts: [...document.querySelectorAll("[data-subject-facts] li")].map((node) => node.textContent.replace(/\s+/g, " ").trim()).slice(0, 8),
			detailLink: document.querySelector("[data-explore-subject-body] [data-detail-link]")?.getAttribute("href") ?? null,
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
		const overlaps = (a, b) => Boolean(a && b && a.x < b.r && a.r > b.x && a.y < b.b && a.b > b.y);
		return {
			stageW: stage?.w ?? 0,
			leftW: left?.w ?? 0,
			sideW: side?.w ?? 0,
			worldShare: stage ? (stage.w - covered) / stage.w : 0,
			compareInSide: Boolean(compare && sideNode?.contains(compare)),
			geoInSide: Boolean(geo && sideNode?.contains(geo)),
			controlsOverlapPanel: overlaps(controls, left) || overlaps(controls, side) || overlaps(tools, left) || overlaps(tools, side),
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
	check(layout.worldShare >= 0.55, "desktop 1440: at least 55% of the stage is unobstructed world", `share=${(layout.worldShare * 100).toFixed(1)}% left=${layout.leftW}px side=${layout.sideW}px`);
	check(layout.leftW > 0 && layout.leftW <= 280, "desktop: the left rail is compact (<=280px)", `${layout.leftW}px`);
	check(layout.sideW >= 340 && layout.sideW <= 420, "desktop: the right panel is 340-420px", `${layout.sideW}px`);
	check(layout.compareInSide && layout.geoInSide && !layout.bottomBand, "desktop: asking-price comparison and coverage live in the side panel, no middle window or bottom band", JSON.stringify({ compare: layout.compareInSide, geo: layout.geoInSide, band: layout.bottomBand }));
	check(layout.controlsVisible && !layout.controlsOverlapPanel, "desktop: world controls and compass are visible and clear of both panels", JSON.stringify({ visible: layout.controlsVisible, overlap: layout.controlsOverlapPanel }));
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
	check(collapsed.sideW === 0 && collapsed.worldShare >= 0.8, "desktop: the right panel collapses and gives the world the width", `side=${collapsed.sideW}px share=${(collapsed.worldShare * 100).toFixed(1)}%`);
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
	const phoneOpening = await shot(page, "phone-01-home-opening");
	check(home.canvas && home.overflow <= 1, "390px home mounts the world with no horizontal overflow", `overflow=${home.overflow}`);
	check(home.subjectHeight !== null && home.subjectHeight > 240, "390px sheet shows the picker and city panel in the first sheet", `subject=${home.subjectHeight}px`);

	await page.click('[data-home-town-pick="tulum"]');
	await page.waitForTimeout(4000);
	const pickPhone = await shot(page, "phone-02-tulum");

	const row = await page.$("[data-explore-row] a[data-select-slug]");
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

	evidence.phone = { phoneOpening, pickPhone, phoneListing, phoneDetail, home, listing, errors };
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

await browser.close();

const passed = results.filter((row) => row.ok).length;
for (const row of results) console.log(`${row.ok ? "ok  " : "FAIL"} ${row.label}${row.detail ? ` (${row.detail})` : ""}`);
console.log(`\nWorld-first home: ${passed}/${results.length} passed, ${results.length - passed} failed`);
writeFileSync(`${outDir}/report.json`, JSON.stringify({ base, passed, total: results.length, results, evidence }, null, 2));
if (passed !== results.length) process.exitCode = 1;
