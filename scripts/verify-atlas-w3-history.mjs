#!/usr/bin/env node
/**
 * W3 Explore history, detail-return, camera-restore, locale links and mounted
 * no-send enquiry browser proof (Chromium headless + SwiftShader diagnostic).
 * Writes report/screenshots under docs/evidence/atlas-website-readiness/w3/history/.
 */
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const base = (process.argv.find((arg) => /^https?:\/\//.test(arg)) ?? "http://127.0.0.1:4348").replace(/\/$/, "");
const evidenceRoot = (process.env.ATLAS_EVIDENCE_ROOT ?? new URL("../docs/evidence/atlas-website-readiness/w3/", import.meta.url).pathname).replace(/\/$/, "");
const outDir = `${evidenceRoot}/history/`;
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
const WORLD_RE = /atlas-world-v4|runtime\.mjs|world-v4\/index|three(?:\.module)?\.js/i;

// --- 1. Selection, history, reload, invalid dev, keyboard (desktop) --------------------------
{
	const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
	const page = await context.newPage();
	const worldRequests = [];
	const formRequests = [];
	const errors = [];
	page.on("request", (req) => {
		if (WORLD_RE.test(req.url())) worldRequests.push(req.url());
		if (/\/api\/forms\//.test(req.url())) formRequests.push(req.url());
	});
	page.on("pageerror", (error) => errors.push(String(error)));
	const startPath = "/explore?town=tulum&sort=name";
	await page.goto(base + startPath, { waitUntil: "networkidle", timeout: 120000 });
	const initial = await page.evaluate(() => {
		const st = history.state;
		return {
			url: `${location.pathname}${location.search}`,
			state: st?.atlasExplore ?? null,
			rows: [...document.querySelectorAll("[data-select-slug]")].slice(0, 3).map((el) => el.dataset.selectSlug),
			h1: document.querySelector("h1")?.textContent,
			selected: document.querySelector(".ce")?.dataset.selected,
			worldNodes: document.querySelectorAll(".aw4-root, [data-atlas-world-v4], canvas").length,
		};
	});
	check(initial.url === startPath && initial.h1 === "Tulum" && initial.selected === "" && initial.rows.length >= 2, "initial Explore SSR view + rows", JSON.stringify({ h1: initial.h1, rows: initial.rows }));
	check(initial.state && initial.state.key === startPath && initial.state.slug === null, "initial history.state carries atlasExplore key/slug", JSON.stringify(initial.state));
	check(worldRequests.length === 0 && initial.worldNodes === 0, "no world runtime/Three requested before engagement");
	const [slugA, slugB] = initial.rows;

	await page.click(`[data-select-slug="${slugA}"]`);
	await page.waitForFunction((s) => location.search.includes(`dev=${s}`), slugA, { timeout: 20000 });
	const selA = await page.evaluate(() => ({ url: location.search, title: document.querySelector("[data-explore-title]")?.textContent, selected: document.querySelector(".ce")?.dataset.selected, stateSlug: history.state?.atlasExplore?.slug, summary: document.querySelector("[data-sheet-summary]")?.textContent, hasDev: history.state?.atlasExplore?.key === `${location.pathname}${location.search}` }));
	check(selA.url.includes(`dev=${slugA}`) && selA.selected === slugA && selA.stateSlug === slugA && selA.hasDev && selA.title !== "Tulum", "row click pushes history and selects listing A", JSON.stringify(selA));

	await page.click(`[data-select-slug="${slugB}"]`);
	await page.waitForFunction((s) => location.search.includes(`dev=${s}`), slugB, { timeout: 20000 });
	const selB = await page.evaluate(() => ({ url: location.search, title: document.querySelector("[data-explore-title]")?.textContent, selected: document.querySelector(".ce")?.dataset.selected, summary: document.querySelector("[data-sheet-summary]")?.textContent, stateSlug: history.state?.atlasExplore?.slug }));
	check(selB.selected === slugB && selB.stateSlug === slugB && selB.title !== selA.title, "second selection updates URL/state without reload", JSON.stringify(selB));
	check((await page.evaluate(() => performance.getEntriesByType("navigation").length)) === 1, "in-place selections did not navigate the document");
	await shot(page, "desktop-selected-B");

	await page.goBack();
	await page.waitForFunction(() => document.querySelector(".ce")?.dataset.selected !== "" && location.search.includes("dev="), null, { timeout: 20000 });
	const backA = await page.evaluate(() => ({ url: location.search, title: document.querySelector("[data-explore-title]")?.textContent, selected: document.querySelector(".ce")?.dataset.selected, filters: { town: document.querySelector('select[name="town"]')?.value, sort: document.querySelector('select[name="sort"]')?.value } }));
	check(backA.selected === slugA && backA.title === selA.title && backA.filters.town === "tulum" && backA.filters.sort === "name", "Back restores selection A and keeps filters", JSON.stringify(backA));
	await page.goBack();
	await page.waitForFunction(() => !location.search.includes("dev="), null, { timeout: 20000 });
	const backNone = await page.evaluate(() => ({ url: location.search, title: document.querySelector("[data-explore-title]")?.textContent, selected: document.querySelector(".ce")?.dataset.selected, summary: document.querySelector("[data-sheet-summary]")?.textContent }));
	check(backNone.selected === "" && backNone.title === "Tulum" && !backNone.url.includes("dev="), "Back again restores unselected scope", JSON.stringify(backNone));
	await page.goForward();
	await page.goForward();
	await page.waitForFunction((s) => location.search.includes(`dev=${s}`) && document.querySelector(".ce")?.dataset.selected === s, slugB, { timeout: 20000 });
	const fwd = await page.evaluate(() => ({ selected: document.querySelector(".ce")?.dataset.selected, title: document.querySelector("[data-explore-title]")?.textContent, url: location.search }));
	check(fwd.selected === slugB && fwd.title === selB.title && fwd.url.includes(`dev=${slugB}`), "Forward twice restores selection B", JSON.stringify(fwd));

	await page.reload({ waitUntil: "networkidle" });
	const reloaded = await page.evaluate(() => ({ selected: document.querySelector(".ce")?.dataset.selected, title: document.querySelector("[data-explore-title]")?.textContent, url: location.search, stateSlug: history.state?.atlasExplore?.slug, rows: document.querySelectorAll("[data-explore-row]").length }));
	check(reloaded.selected === slugB && reloaded.title === selB.title && reloaded.url.includes(`dev=${slugB}`) && reloaded.rows === 12 && reloaded.stateSlug === slugB, "reload/share URL keeps selected listing and SSR view", JSON.stringify(reloaded));

	// Invalid selection value is dropped and reported, not guessed.
	await page.goto(`${base}/explore?town=tulum&sort=name&dev=not-a-real-listing`, { waitUntil: "networkidle", timeout: 120000 });
	const invalid = await page.evaluate(() => ({ selected: document.querySelector(".ce")?.dataset.selected, title: document.querySelector("[data-explore-title]")?.textContent, dropped: document.querySelector(".ce__dropped")?.textContent ?? "", rows: document.querySelectorAll("[data-explore-row]").length, summary: document.querySelector("[data-sheet-summary]")?.textContent }));
	check(invalid.selected === "" && invalid.title === "Tulum" && /not-a-real-listing/.test(invalid.dropped) && invalid.rows === 12, "invalid dev is dropped and reported honestly", JSON.stringify(invalid));

	// Keyboard Enter on a row link selects it.
	await page.goto(base + startPath, { waitUntil: "networkidle", timeout: 120000 });
	await page.focus(`[data-select-slug="${slugA}"]`);
	await page.keyboard.press("Enter");
	await page.waitForFunction((s) => location.search.includes(`dev=${s}`), slugA, { timeout: 20000 });
	const kb = await page.evaluate(() => ({ selected: document.querySelector(".ce")?.dataset.selected, url: location.search }));
	check(kb.selected === slugA && kb.url.includes(`dev=${slugA}`), "keyboard Enter on a row link selects in place", JSON.stringify(kb));
	check(errors.length === 0 && formRequests.length === 0, "no page errors or form requests during history checks", errors.slice(0, 2).join("; "));
	await context.close();
}

// --- 2. Locale link generation (site locales: default en unprefixed, es /es) -----------------
{
	const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
	const page = await context.newPage();
	await page.goto(base + "/explore?town=tulum&sort=name&dev=muwan", { waitUntil: "networkidle", timeout: 120000 });
	const en = await page.evaluate(() => ({
		detail: document.querySelector("[data-detail-link]")?.getAttribute("href"),
		allListingHrefs: [...document.querySelectorAll('a[href*="/listings/"]')].map((a) => a.getAttribute("href")),
		langSwitch: [...document.querySelectorAll(".ca-lang, .ca-drawer__tools a[hreflang]")].map((a) => a.getAttribute("href")),
		crumbs: [...document.querySelectorAll(".ce__crumbs a")].map((a) => a.getAttribute("href")),
		canonical: document.querySelector('link[rel="canonical"]')?.getAttribute("href") ?? null,
		alternates: [...document.querySelectorAll('link[rel="alternate"]')].map((l) => ({ hreflang: l.getAttribute("hreflang"), href: l.getAttribute("href") })),
	}));
	check(en.detail === "/listings/muwan" && en.allListingHrefs.every((href) => href && !href.startsWith("/es/")), "EN Explore detail/listing links are unprefixed default-locale paths", JSON.stringify({ detail: en.detail, sample: en.allListingHrefs.slice(0, 2) }));
	check(en.langSwitch.some((href) => href && href.startsWith("/es/explore?") && href.includes("town=tulum") && href.includes("sort=name") && href.includes("dev=muwan")), "EN→ES language switch preserves full query string", JSON.stringify(en.langSwitch));

	await page.goto(base + "/es/explore?town=tulum&sort=name&dev=muwan", { waitUntil: "networkidle", timeout: 120000 });
	const es = await page.evaluate(() => ({
		lang: document.documentElement.lang,
		detail: document.querySelector("[data-detail-link]")?.getAttribute("href"),
		allListingHrefs: [...document.querySelectorAll('a[href*="/listings/"]')].map((a) => a.getAttribute("href")),
		langSwitch: [...document.querySelectorAll(".ca-lang, .ca-drawer__tools a[hreflang]")].map((a) => a.getAttribute("href")),
		crumbs: [...document.querySelectorAll(".ce__crumbs a")].map((a) => a.getAttribute("href")),
		h1: document.querySelector("h1")?.textContent,
	}));
	check(es.lang === "es" && es.detail === "/es/listings/muwan" && es.allListingHrefs.every((href) => href && href.startsWith("/es/")), "ES Explore detail/listing links are under /es", JSON.stringify({ lang: es.lang, detail: es.detail, sample: es.allListingHrefs.slice(0, 2) }));
	check(es.langSwitch.some((href) => href && href.startsWith("/explore?") && href.includes("town=tulum") && href.includes("dev=muwan")), "ES→EN language switch preserves full query string", JSON.stringify(es.langSwitch));
	check(es.crumbs.every((href) => !href || href.startsWith("/es") || href === "/es" || href.startsWith("/es/")), "ES breadcrumb links stay in /es", JSON.stringify(es.crumbs));

	// Regional entry and honest unknown city.
	await page.goto(base + "/explore", { waitUntil: "networkidle", timeout: 120000 });
	const entryEn = await page.evaluate(() => [...document.querySelectorAll(".atlas-entry__city")].map((a) => a.getAttribute("href")).slice(0, 2));
	await page.goto(base + "/es/explore", { waitUntil: "networkidle", timeout: 120000 });
	const entryEs = await page.evaluate(() => [...document.querySelectorAll(".atlas-entry__city")].map((a) => a.getAttribute("href")).slice(0, 2));
	check(entryEn.length > 0 && entryEn.every((href) => href && href.startsWith("/explore?city=")) && entryEs.every((href) => href && href.startsWith("/es/explore?city=")), "Explore entry city links follow site locale paths", JSON.stringify({ en: entryEn, es: entryEs }));
	await page.goto(base + "/explore?city=not-a-real-place", { waitUntil: "networkidle", timeout: 120000 });
	const unknown = await page.evaluate(() => ({ text: document.body.textContent ?? "", rows: document.querySelectorAll("[data-explore-row]").length, h1: document.querySelector("h1")?.textContent }));
	check(/not published/i.test(unknown.text) && unknown.rows === 0, "unknown city query stays an honest not-published message without fake rows", `rows=${unknown.rows}`);
	evidence.localeLinks = { en, es, entryEn, entryEs };
	await context.close();
}

// --- 3. Detail return, camera restore, mounted no-send enquiry, warm revisit opening ---------
{
	const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
	const page = await context.newPage();
	const worldRequests = [];
	const formRequests = [];
	const postRequests = [];
	const infraRequests = [];
	const errors = [];
	page.on("request", (req) => {
		if (WORLD_RE.test(req.url())) worldRequests.push(req.url());
		if (/\/api\/forms\//.test(req.url())) formRequests.push(req.url());
		// Cloudflare injects a first-party RUM beacon at the edge (POST /cdn-cgi/rum);
		// it is infrastructure telemetry, not a form/lead submission, so it is
		// recorded separately and never counted against the no-send form.
		if (req.method() !== "GET" && /\/cdn-cgi\//.test(req.url())) infraRequests.push(`${req.method()} ${req.url()}`);
		else if (req.method() !== "GET") postRequests.push(`${req.method()} ${req.url()}`);
	});
	page.on("pageerror", (error) => errors.push(String(error)));
	const startPath = "/explore?town=tulum&sort=name&dev=muwan";
	await page.goto(base + startPath, { waitUntil: "networkidle", timeout: 120000 });
	const beforeWorld = worldRequests.length;
	await page.click("[data-world-activate]");
	await page.waitForFunction(() => document.querySelector(".ce")?.classList.contains("is-world-live"), null, { timeout: 90000 });
	await page.evaluate(() => { try { document.querySelector(".ce").__atlasWorld.skipOpening(); } catch {} });
	await page.waitForFunction(() => { const st = document.querySelector(".ce")?.__atlasWorld?.getState?.(); return st && (st.status === "ready" || st.status === "complete"); }, null, { timeout: 90000 });
	const custom = { pose: { x: 140, y: 72, z: 310, headingDeg: 37.5, pitchDeg: 28 }, restView: "listing", activeView: "listing", free: true };
	await page.evaluate((camera) => document.querySelector(".ce").__atlasWorld.restoreCamera(camera), custom);
	await page.waitForTimeout(500);
	const before = await page.evaluate(() => document.querySelector(".ce").__atlasWorld.getCamera());
	check(beforeWorld === 0 && worldRequests.length > 0, "world not requested before engagement, requested after activation");
	const detailHref = await page.getAttribute("[data-detail-link]", "href");
	check(detailHref === "/listings/muwan", "selected subject exposes real detail link", detailHref ?? "");
	await page.click("[data-detail-link]", { noWaitAfter: true, timeout: 120000 });
	await page.waitForURL("**/listings/muwan", { timeout: 180000 });
	await page.waitForLoadState("networkidle");
	await page.waitForTimeout(400);
	const detail = await page.evaluate(() => ({
		h1: document.querySelector("h1")?.textContent,
		lang: document.documentElement.lang,
		back: document.querySelector("[data-explore-return]")?.getAttribute("href"),
		worldNodes: document.querySelectorAll(".aw4-root, [data-atlas-world-v4], canvas").length,
		worldResources: performance.getEntriesByType("resource").map((e) => e.name).filter((n) => /atlas-world-v4|runtime\.mjs|world-v4|three/i.test(n)),
		enquiry: (() => {
			const root = document.querySelector("[data-enquiry]");
			const form = root?.querySelector("[data-enquiry-form]");
			const input = root?.querySelector('input[name="email"]');
			const button = root?.querySelector("[data-enquiry-submit]");
			const status = root?.querySelector("[data-enquiry-status]");
			return {
				exists: Boolean(root),
				mode: root?.getAttribute("data-enquiry-mode") ?? null,
				configured: root?.getAttribute("data-enquiry-configured") ?? null,
				endpoint: root?.getAttribute("data-enquiry-endpoint") ?? null,
				brochureHook: root?.hasAttribute("data-brochure") ?? false,
				wired: form?.getAttribute("data-enquiry-wired") ?? null,
				note: root?.querySelector(".ca-enquiry__note")?.textContent ?? "",
				title: root?.querySelector(".ca-enquiry__title")?.textContent ?? "",
				inputId: input?.id ?? null,
				labelFor: root?.querySelector("label.ca-enquiry__label")?.getAttribute("for") ?? null,
				buttonText: button?.textContent ?? null,
				statusRole: status?.getAttribute("role") ?? null,
				statusLive: status?.getAttribute("aria-live") ?? null,
				oldBrochureMarkup: document.querySelectorAll(".ca-brochure").length,
				stylesheetCount: (document.documentElement.innerHTML.match(/ca-enquiry__title/g) ?? []).length,
			};
		})(),
	}));
	check(detail.h1 === "Muwan" && detail.worldNodes === 0 && detail.worldResources.length === 0, "detail is real SSR with no world mount/resources", `h1=${detail.h1} resources=${detail.worldResources.length}`);
	check(detail.back && detail.back.includes("town=tulum") && detail.back.includes("sort=name") && detail.back.includes("dev=muwan"), "detail back link preserves filters + selection", detail.back ?? "");
	check(detail.enquiry.exists && detail.enquiry.mode === "no-send" && detail.enquiry.configured === "false" && detail.enquiry.endpoint === null && detail.enquiry.brochureHook, "listing mounts EnquiryForm in default no-send mode with no endpoint", JSON.stringify(detail.enquiry));
	check(detail.enquiry.wired === "no-send" && detail.enquiry.inputId && detail.enquiry.labelFor === detail.enquiry.inputId && detail.enquiry.statusRole === "status" && detail.enquiry.statusLive === "polite" && /not connected|could not|Email/i.test(detail.enquiry.note), "enquiry wired no-send, label tied to input, polite status", JSON.stringify({ wired: detail.enquiry.wired, inputId: detail.enquiry.inputId, labelFor: detail.enquiry.labelFor, note: detail.enquiry.note }));
	check(detail.enquiry.oldBrochureMarkup === 0, "old .ca-brochure markup removed from listing page", `remaining=${detail.enquiry.oldBrochureMarkup}`);
	await shot(page, "detail-enquiry-no-send");
	const formBefore = formRequests.length;
	await page.fill('[data-enquiry] input[name="email"]', "w3-test-visitor@example.test");
	await page.click("[data-enquiry-submit]");
	await page.waitForTimeout(500);
	const afterSubmit = await page.evaluate(() => ({
		value: document.querySelector('[data-enquiry] input[name="email"]')?.value ?? null,
		status: document.querySelector("[data-enquiry-status]")?.textContent ?? "",
		state: document.querySelector("[data-enquiry-status]")?.getAttribute("data-state") ?? null,
		buttonDisabled: document.querySelector("[data-enquiry-submit]")?.disabled ?? null,
		url: location.pathname,
	}));
	check(formRequests.length === formBefore && postRequests.length === 0, "no-send enquiry press makes zero requests (no real lead/spend)", `form=${formRequests.length} nonGet=${postRequests.length} infra=${infraRequests.length}${infraRequests.length ? ` [${infraRequests.join(", ")}]` : ""}`);
	check(afterSubmit.value === "w3-test-visitor@example.test" && /not connected/i.test(afterSubmit.status) && afterSubmit.state === "no-send" && afterSubmit.buttonDisabled === false && afterSubmit.url === "/listings/muwan", "no-send enquiry shows honest note, keeps input and page", JSON.stringify(afterSubmit));

	// Return restores filters/selection and the saved camera (and skips the opening).
	await page.click("[data-explore-return]", { noWaitAfter: true, timeout: 120000 });
	await page.waitForURL("**/explore?**", { timeout: 180000 });
	await page.waitForLoadState("networkidle");
	const returned = await page.evaluate(() => ({
		url: `${location.pathname}${location.search}`,
		selected: document.querySelector(".ce")?.dataset.selected,
		title: document.querySelector("h1")?.textContent,
		rows: document.querySelectorAll("[data-explore-row]").length,
		sheet: document.querySelector(".ce")?.dataset.sheet,
		summary: document.querySelector("[data-sheet-summary]")?.textContent,
	}));
	check(returned.url === startPath && returned.selected === "muwan" && returned.title === "Muwan" && returned.rows === 12 && returned.sheet === "open", "detail return restores Explore query/selection/rows", JSON.stringify(returned));
	await page.click("[data-world-activate]");
	await page.waitForFunction(() => document.querySelector(".ce")?.classList.contains("is-world-live"), null, { timeout: 90000 });
	await page.waitForFunction(() => { const st = document.querySelector(".ce")?.__atlasWorld?.getState?.(); return st && (st.status === "ready" || st.status === "complete"); }, null, { timeout: 90000 });
	await page.waitForTimeout(500);
	const after = await page.evaluate(() => {
		const w = document.querySelector(".ce").__atlasWorld;
		return { camera: w.getCamera(), selection: w.getState().selection, opening: w.getOpening?.() ?? null };
	});
	const camClose = after.camera && Math.abs(after.camera.pose.x - before.pose.x) < 0.5 && Math.abs(after.camera.pose.y - before.pose.y) < 0.5 && Math.abs(after.camera.pose.z - before.pose.z) < 0.5 && Math.abs(after.camera.pose.headingDeg - before.pose.headingDeg) < 0.5 && Math.abs(after.camera.pose.pitchDeg - before.pose.pitchDeg) < 0.5;
	check(camClose, "returned world restores saved camera pose", `${JSON.stringify(before.pose)} vs ${JSON.stringify(after.camera?.pose)}`);
	check(after.selection?.slug === "muwan", "returned world keeps selected listing", after.selection?.slug ?? "");
	check(!after.opening || after.opening.active === false, "returned world skips the opening shot", JSON.stringify(after.opening));

	// Warm revisit (same session/tab, same URL, no detail return record) must play the opening.
	await page.goto(base + "/explore", { waitUntil: "networkidle", timeout: 120000 });
	await page.goto(base + startPath, { waitUntil: "networkidle", timeout: 120000 });
	await page.click("[data-world-activate]");
	await page.waitForFunction(() => document.querySelector(".ce")?.classList.contains("is-world-live"), null, { timeout: 90000 });
	await page.waitForFunction(() => { const op = document.querySelector(".ce")?.__atlasWorld?.getOpening?.(); return Boolean(op); }, null, { timeout: 30000 }).catch(() => {});
	await page.waitForTimeout(400);
	const warm = await page.evaluate(() => {
		const w = document.querySelector(".ce").__atlasWorld;
		const st = w.getState();
		return { opening: w.getOpening?.() ?? st.opening ?? null, log: document.querySelector(".ce").__atlasExploreLog ?? [], events: (document.querySelector(".ce").__atlasExploreLog ?? []).map((e) => e.type), camera: w.getCamera()?.pose ?? null };
	});
	check(warm.opening && warm.opening.active === true && Number(warm.opening.elapsedS) > 0 && warm.opening.durationS > 5, "warm revisit plays the bounded opening (restore not passed from session pose)", JSON.stringify(warm.opening));
	check(warm.events.includes("opening-start") && warm.events.includes("first-paint"), "page receives opening-start/first-paint events", JSON.stringify(warm.events.slice(-12)));
	await page.evaluate(() => { try { document.querySelector(".ce").__atlasWorld.skipOpening(); } catch {} });
	await page.waitForTimeout(250);
	const skipped = await page.evaluate(() => ({ opening: document.querySelector(".ce").__atlasWorld.getOpening?.() ?? null }));
	check(!skipped.opening || skipped.opening.active === false, "skipOpening settles the opening", JSON.stringify(skipped.opening));
	check(errors.length === 0 && formRequests.length === 0 && postRequests.length === 0, "no page errors, form posts or non-GET requests in detail/return/warm flow", `${errors.slice(0, 2).join("; ")}${infraRequests.length ? ` (edge RUM beacons excluded: ${infraRequests.length})` : ""}`);
	evidence.detailEnquiry = detail.enquiry;
	evidence.afterSubmit = afterSubmit;
	evidence.warmOpening = warm.opening;
	await context.close();
}

// --- 4. Phone sheet persistence + selection reveal ------------------------------------------
{
	const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
	const page = await context.newPage();
	await page.goto(base + "/explore?town=tulum&sort=name", { waitUntil: "networkidle", timeout: 120000 });
	await page.click("[data-explore-sheet-toggle]");
	const collapsed = await page.evaluate(() => ({ sheet: document.querySelector(".ce").dataset.sheet, stored: sessionStorage.getItem("atlas:explore:sheet"), expanded: document.querySelector("[data-explore-sheet-toggle]").getAttribute("aria-expanded"), overflow: document.documentElement.scrollWidth - innerWidth }));
	check(collapsed.sheet === "closed" && collapsed.stored === "true" && collapsed.expanded === "false" && collapsed.overflow <= 1, "phone sheet collapses and persists in session storage", JSON.stringify(collapsed));
	await page.reload({ waitUntil: "networkidle" });
	const reloaded = await page.evaluate(() => ({ sheet: document.querySelector(".ce").dataset.sheet, expanded: document.querySelector("[data-explore-sheet-toggle]").getAttribute("aria-expanded"), bodyHidden: document.querySelector("[data-explore-sheet-body]").hidden, stageH: Math.round(document.querySelector(".ce__stage").getBoundingClientRect().height) }));
	check(reloaded.sheet === "closed" && reloaded.expanded === "false" && reloaded.bodyHidden === true, "collapsed sheet state survives reload", JSON.stringify(reloaded));
	// A world-originated selection arrives while collapsed; the page expands the sheet + summary.
	const slug = await page.evaluate(() => [...document.querySelectorAll("[data-select-slug]")].map((el) => el.dataset.selectSlug).find(Boolean));
	await page.evaluate((s) => document.querySelector(`[data-select-slug="${s}"]`)?.click(), slug);
	await page.waitForFunction(() => location.search.includes("dev="), null, { timeout: 20000 });
	await page.waitForTimeout(250);
	const revealed = await page.evaluate(() => ({
		sheet: document.querySelector(".ce").dataset.sheet,
		expanded: document.querySelector("[data-explore-sheet-toggle]").getAttribute("aria-expanded"),
		bodyHidden: document.querySelector("[data-explore-sheet-body]").hidden,
		summary: document.querySelector("[data-sheet-summary]")?.textContent,
		selected: document.querySelector(".ce")?.dataset.selected,
		overflow: document.documentElement.scrollWidth - innerWidth,
		stageH: Math.round(document.querySelector(".ce__stage").getBoundingClientRect().height),
	}));
	check(revealed.sheet === "open" && revealed.expanded === "true" && revealed.bodyHidden === false && revealed.selected === slug && (revealed.summary || "").includes("·") && revealed.overflow <= 1 && revealed.stageH === reloaded.stageH, "phone selection while collapsed expands the sheet, updates summary, keeps stage size/overflow", JSON.stringify(revealed));
	await context.close();
}

const failed = results.filter((r) => !r.pass);
const report = { at: new Date().toISOString(), base, total: results.length, passed: results.length - failed.length, failed: failed.length, evidence, results };
writeFileSync(`${outDir}report.json`, JSON.stringify(report, null, 2));
writeFileSync(`${outDir}report.log`, results.map((r) => `${r.pass ? "ok  " : "FAIL"} ${r.label}${r.detail ? ` (${r.detail})` : ""}`).join("\n") + `\n\nW3 history: ${report.passed}/${report.total} passed, ${report.failed} failed\n`);
await browser.close();
console.log(`\nW3 history: ${report.passed}/${report.total} passed, ${report.failed} failed`);
process.exit(failed.length || failuresBefore() ? 1 : 0);
