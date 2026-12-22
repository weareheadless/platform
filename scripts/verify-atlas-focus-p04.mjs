#!/usr/bin/env node
/**
 * P04 production-preview verification for the Unfolded focus experiment.
 *
 *   node scripts/verify-atlas-focus-p04.mjs [BASE] [OUT]
 *
 * Covers default-route isolation, SSR/no-JS readability and flag retention, then one headed
 * Chromium journey (Xvfb/SwiftShader) through region -> city -> neighbourhood -> home with
 * measured clear-frame frames, history, stale/late-photo cancellation, interruption/reverse,
 * manual gesture/recenter, axis rescale, gesture arbitration, reduced motion, phone layout,
 * focus/ARIA, padding discipline and idle-render checks.
 */
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const base = (process.argv[2] ?? "http://127.0.0.1:4361").replace(/\/$/, "");
const outDir = process.argv[3] ?? "docs/evidence/atlas-world-focus/P04/verify";
const staticOnly = process.env.P04_STATIC_ONLY === "1";
mkdirSync(outDir, { recursive: true });

const DAY = "t=12:30&date=2026-12-12";
const NIGHT = "t=21:00&date=2026-12-12";
const routes = {
	defaultRegion: "/explore",
	defaultCity: `/explore?city=tulum&${DAY}`,
	defaultHood: `/explore?city=tulum&hood=aldea%20zama&${DAY}`,
	defaultHome: `/explore?city=tulum&hood=aldea%20zama&dev=muwan&${DAY}`,
	focusRegion: `/explore?focus=unfolded&${DAY}`,
	focusCity: `/explore?focus=unfolded&city=tulum&${DAY}`,
	focusHood: `/explore?focus=unfolded&city=tulum&hood=aldea%20zama&${DAY}`,
	focusHome: `/explore?focus=unfolded&city=tulum&hood=aldea%20zama&dev=muwan&${DAY}`,
	focusHomeEs: `/es/explore?focus=unfolded&city=tulum&hood=aldea%20zama&dev=muwan&${DAY}`,
	focusHomeMxn: `/explore?focus=unfolded&city=tulum&hood=aldea%20zama&dev=muwan&units=mxn&${DAY}`,
	focusCityMxn: `/explore?focus=unfolded&city=tulum&units=mxn&${DAY}`,
};

const results = [];
const log = (...args) => console.log(new Date().toISOString().slice(11, 19), ...args);
const record = (id, expected, observed, pass, evidence = true) => {
	results.push({ id, expected, observed, status: pass ? "PASS" : "FAIL", evidence });
	log(pass ? "PASS" : "FAIL", id, pass ? "" : JSON.stringify(observed).slice(0, 500));
	return pass;
};
const sha = (buffer) => createHash("sha256").update(buffer).digest("hex");

const htmlOf = async (url) => {
	const response = await fetch(url, { redirect: "manual" });
	return { status: response.status, html: await response.text(), headers: response.headers };
};

/* =========================================================================================
 * 1. HTTP / SSR / static isolation (no browser)
 * =======================================================================================*/
for (const [key, route] of Object.entries(routes)) {
	const { status, html } = await htmlOf(`${base}${route}`);
	if (key.startsWith("default")) {
		const markers = ["data-focus-panel", "data-focus-unfolded", "cf__sheet", "focus=unfolded", "FocusBoot", "focus-view"].filter((m) => html.includes(m));
		record(`http.${key}`, "200; no focus markup, CSS, flag or focus client script reference", { status, markers, bytes: html.length }, status === 200 && markers.length === 0, route);
	} else {
		const hasPanel = html.includes("data-focus-panel");
		const hasCss = html.includes("cf__sheet");
		const hasFlagLinks = html.includes("focus=unfolded");
		const canonicalHasFlag = /<link[^>]+rel="canonical"[^>]*focus=unfolded/.test(html);
		record(`http.${key}`, "200; SSR focus panel, focus CSS, flag links and no canonical flag", { status, hasPanel, hasCss, hasFlagLinks, canonicalHasFlag, bytes: html.length }, status === 200 && hasPanel && hasCss && hasFlagLinks && !canonicalHasFlag, route);
	}
}

// Language/currency links exist and keep the flag on focus routes; links inside panel do.
{
	const { html } = await htmlOf(`${base}${routes.focusHome}`);
	const markerIndex = html.indexOf("data-focus-panel");
	const openStart = markerIndex < 0 ? -1 : html.lastIndexOf("<", markerIndex);
	let depth = 0;
	let openEnd = -1;
	const panel = (() => {
		if (openStart < 0) return "";
		let end = html.length;
		const tag = /<\/?(section)\b[^>]*>/gi;
		tag.lastIndex = openStart;
		let match;
		while ((match = tag.exec(html))) {
			const closing = match[0].startsWith("</");
			if (closing) depth -= 1;
			else {
				depth += 1;
				if (openEnd < 0) openEnd = tag.lastIndex;
			}
			if (depth === 0 && openEnd > 0) { end = tag.lastIndex; break; }
		}
		return html.slice(openStart, end);
	})();
	const exploreLinks = [...panel.matchAll(/href="([^"]*\/explore[^"]*)"/g)].map((m) => m[1].replaceAll("&amp;", "&"));
	const bad = exploreLinks.filter((href) => !href.includes("focus=unfolded"));
	record("http.flag-retained-panel-links", "every /explore link in the SSR focus panel retains focus=unfolded", { count: exploreLinks.length, bad: bad.slice(0, 5) }, exploreLinks.length > 0 && bad.length === 0, routes.focusHome);
	const langOk = /hreflang="es"[^>]*href="[^"]*focus=unfolded/.test(html) || /href="[^"]*focus=unfolded[^"]*"[^>]*hreflang="es"/.test(html);
	const mxn = await htmlOf(`${base}${routes.focusHomeMxn}`);
	const es = await htmlOf(`${base}${routes.focusHomeEs}`);
	const mxnOk = mxn.html.includes("MXN") && mxn.html.includes("focus=unfolded");
	const esOk = es.html.includes('lang="es"') && es.html.includes("focus=unfolded");
	record("http.flag-retained-language-currency", "ES and MXN focus routes render in locale/currency while the flag survives language/currency links", { langOk, mxnOk, esOk }, langOk && mxnOk && esOk, routes.focusHome);
}

// Dev SSR default routes byte-identical to the P03 captured baseline (if the dev server is up).
{
	const devBase = process.env.P04_DEV_BASE ?? "http://127.0.0.1:4348";
	const controlDir = "docs/evidence/atlas-world-focus/P03/control";
	const baselines = [
		["/explore", "before-explore.html"],
		["/explore?city=tulum", "before-explore_city_tulum.html"],
		["/explore?city=tulum&hood=aldea+zama", "before-explore_city_tulum_hood_aldea_zama.html"],
		["/explore?city=tulum&hood=aldea+zama&dev=muwan", "before-explore_city_tulum_hood_aldea_zama_dev_muwan.html"],
	];
	const rows = [];
	for (const [route, file] of baselines) {
		try {
			const current = Buffer.from((await htmlOf(`${devBase}${route}`)).html);
			const before = readFileSync(path.join(controlDir, file));
			rows.push({ route, file, identical: current.equals(before), bytes: current.length, beforeSha256: sha(before), afterSha256: sha(current) });
		} catch (error) {
			rows.push({ route, file, identical: false, error: String(error).slice(0, 120) });
		}
	}
	record("http.default-ssr-byte-identical", "all four default dev-SSR documents stay byte-identical when focus flag is absent", rows, rows.length === 4 && rows.every((row) => row.identical));
}

// Built client isolation: default HTML never references the lazy focus modules; focus HTML does.
{
	const defaultHome = await htmlOf(`${base}${routes.defaultHome}`);
	const focusHome = await htmlOf(`${base}${routes.focusHome}`);
	const focusScripts = [...focusHome.html.matchAll(/src="([^"]+)"/g)].map((m) => m[1]).filter((src) => /FocusBoot|focus-view/.test(src));
	const defaultFocusScripts = [...defaultHome.html.matchAll(/src="([^"]+)"/g)].map((m) => m[1]).filter((src) => /FocusBoot|focus-view/.test(src));
	record("http.built-client-isolation", "default HTML references no FocusBoot/focus-view script; focus HTML loads FocusBoot/focus-view only under the flag", { defaultFocusScripts, focusScripts }, defaultFocusScripts.length === 0 && focusScripts.length > 0, routes.defaultHome);
}

/* =========================================================================================
 * 2. Browser checks
 * =======================================================================================*/
if (!staticOnly) {
	const browser = await chromium.launch({ headless: false, args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--disable-gpu-watchdog"] });
	const browserVersion = browser.version();
	const pageErrors = [];
	const failedRequests = [];

	try {
		log("STAGE", "no-js checks");
		/* ---------- 2a. No-JS readability + links + history (fast: scripts disabled) ---------- */
		{
			const context = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 1440, height: 900 }, locale: "en-US", timezoneId: "America/Cancun" });
			const page = await context.newPage();
			for (const key of ["focusRegion", "focusCity", "focusHood", "focusHome"]) {
				for (const viewport of [{ name: "desktop", width: 1440, height: 900 }, { name: "phone", width: 390, height: 844 }]) {
					await page.setViewportSize({ width: viewport.width, height: viewport.height });
					await page.goto(`${base}${routes[key]}`, { waitUntil: "domcontentloaded" });
					const observed = await page.evaluate(() => {
						const panel = document.querySelector("[data-focus-panel]");
						const h1s = [...document.querySelectorAll("h1")].filter((h) => {
							const r = h.getBoundingClientRect();
							const s = getComputedStyle(h);
							return s.display !== "none" && s.visibility !== "hidden" && r.width > 0 && r.height > 0;
						});
						const links = panel ? [...panel.querySelectorAll("a")].map((a) => a.getAttribute("href") ?? "") : [];
						const mapNoscript = document.querySelector(".ca-map__noscript");
						return {
							depth: panel?.getAttribute("data-focus-depth"),
							h1Count: h1s.length,
							h1: h1s[0]?.textContent?.trim() ?? "",
							text: panel?.innerText?.replace(/\s+/g, " ").trim().slice(0, 260) ?? "",
							linkCount: links.length,
							badLinks: links.filter((href) => href.includes("/explore") && !href.includes("focus=unfolded")).length,
							overflowX: document.documentElement.scrollWidth > innerWidth + 1,
							panelOverflowX: panel ? panel.scrollWidth > panel.clientWidth + 1 : false,
							mapNoscriptVisible: Boolean(mapNoscript) && getComputedStyle(mapNoscript).display !== "none" && mapNoscript.getBoundingClientRect().width > 0,
						};
					});
					const expectedDepth = key.replace("focus", "").toLowerCase() === "hood" ? "neighbourhood" : key.replace("focus", "").toLowerCase();
					const pass = observed.depth === expectedDepth && observed.h1Count === 1 && observed.linkCount > 0 && observed.badLinks === 0 && !observed.overflowX && !observed.panelOverflowX && !observed.mapNoscriptVisible && observed.text.length > 80;
					record(`nojs.${key}.${viewport.name}`, "readable SSR focus panel, one visible H1, valid links, no horizontal overflow, no map noscript bleed", observed, pass, routes[key]);
				}
			}
			// Traversal + back/forward without JS.
			await page.setViewportSize({ width: 1440, height: 900 });
			await page.goto(`${base}${routes.focusRegion}`, { waitUntil: "domcontentloaded" });
			const depths = [];
			const snapDepth = async () => page.evaluate(() => ({ depth: document.querySelector("[data-focus-panel]")?.getAttribute("data-focus-depth"), url: location.pathname + location.search }));
			depths.push(await snapDepth());
			await page.locator('[data-focus-panel] a.cf__entry-link', { hasText: "Tulum" }).first().click();
			await page.waitForLoadState("domcontentloaded");
			depths.push(await snapDepth());
			await page.locator('[data-focus-panel] a.cf__entry-link', { hasText: "Aldea Zama" }).first().click();
			await page.waitForLoadState("domcontentloaded");
			depths.push(await snapDepth());
			await page.locator('[data-focus-panel] a[href*="dev=muwan"]').first().click();
			await page.waitForLoadState("domcontentloaded");
			depths.push(await snapDepth());
			for (let i = 0; i < 3; i += 1) {
				await page.goBack({ waitUntil: "domcontentloaded" });
				depths.push(await snapDepth());
			}
			const order = depths.map((entry) => entry.depth).join(">");
			record("nojs.history-traversal", "region>city>neighbourhood>home>neighbourhood>city>region keeps the flag without JS", { order, urls: depths.map((entry) => entry.url), paths: depths.map((entry) => entry.depth) }, order === "region>city>neighbourhood>home>neighbourhood>city>region" && depths.every((entry) => entry.url.includes("focus=unfolded")), routes.focusRegion);
			await context.close();
		}

		log("STAGE", "default route browser check");
		/* ---------- 2b. Default route unchanged in a browser (heavy map assets blocked) ---------- */
		{
			const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "en-US", timezoneId: "America/Cancun" });
			await context.route("**/*.pmtiles", (route) => route.abort());
			const page = await context.newPage();
			page.setDefaultTimeout(120000);
			const requests = [];
			page.on("request", (request) => requests.push(request.url()));
			await page.goto(`${base}${routes.defaultHome}`, { waitUntil: "domcontentloaded" });
			await page.waitForTimeout(2500);
			const observed = await page.evaluate(() => {
				const root = document.querySelector("[data-workspace]");
				const rail = document.querySelector(".cw__rail");
				const contextEl = document.querySelector(".cw__context");
				const style = root ? getComputedStyle(root) : null;
				const visible = (el) => Boolean(el) && getComputedStyle(el).display !== "none" && getComputedStyle(el).visibility !== "hidden" && el.getBoundingClientRect().width > 0;
				return {
					hasWorkspace: Boolean(root),
					hasFocusPanel: Boolean(document.querySelector("[data-focus-panel]")),
					hasFocusAttr: Boolean(root?.hasAttribute("data-focus-unfolded") || root?.hasAttribute("data-focus-experiment")),
					hasHooks: Boolean(root && "__atlasViewHooks" in root && root.__atlasViewHooks),
					hasFocusCss: [...document.querySelectorAll("style")].some((s) => s.textContent?.includes("cf__sheet")),
					hasFocusPayload: root ? Boolean(root.querySelector("[data-workspace-data]")?.textContent?.includes('"focus"')) : false,
					railVisible: visible(rail),
					contextVisible: visible(contextEl),
					h1: document.querySelector("h1")?.textContent?.trim() ?? "",
					styleDisplay: style?.display ?? null,
				};
			});
			const focusRequests = requests.filter((url) => /focus-view|FocusBoot|focus=unfolded/.test(url));
			record("browser.default-route", "default route keeps workspace/rail/context, has no focus markup/CSS/hooks and requests no focus module", { ...observed, focusRequests }, observed.hasWorkspace && !observed.hasFocusPanel && !observed.hasFocusAttr && !observed.hasHooks && !observed.hasFocusCss && !observed.hasFocusPayload && observed.railVisible && observed.contextVisible && observed.h1.includes("Tulum") && focusRequests.length === 0, routes.defaultHome);
			await context.close();
		}

		log("STAGE", "desktop journey start");
		/* ---------- 2c. Desktop focus journey from the regional opening ---------- */
		const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, locale: "en-US", timezoneId: "America/Cancun" });
		const page = await context.newPage();
		page.setDefaultTimeout(120000);
		page.on("pageerror", (error) => pageErrors.push(String(error).slice(0, 500)));
		page.on("console", (message) => { if (message.type() === "error" && !/Failed to load resource.*404/.test(message.text())) pageErrors.push(message.text().slice(0, 400)); });
		page.on("requestfailed", (request) => failedRequests.push({ url: request.url(), failure: request.failure()?.errorText }));

		const waitFor = async (fn, arg, timeout = 120000, interval = 200) => {
			const end = Date.now() + timeout;
			while (Date.now() < end) {
				try {
					if (await page.evaluate(fn, arg)) return true;
				} catch {}
				await page.waitForTimeout(interval);
			}
			log("WAIT_TIMEOUT", timeout, String(fn).replace(/\s+/g, " ").slice(0, 140));
			return false;
		};
		const snapshot = () =>
			page.evaluate(() => {
				const root = document.querySelector("[data-workspace]");
				const panel = document.querySelector("[data-focus-panel]");
				const map = document.querySelector("[data-map]");
				const raw = window.__atlasMap?.raw;
				const state = root?.__atlasWorkspaceApi?.state?.() ?? null;
				const card = state?.cards?.find((c) => c.slug === state.home);
				const hood = state?.hoods?.find((h) => h.key === state.hood);
				const focusPoint = card && card.lng !== null ? [card.lng, card.lat] : hood?.centroid ?? state?.center ?? null;
				const projected = focusPoint && raw ? raw.project(focusPoint) : null;
				const mapRect = map?.getBoundingClientRect();
				const clear = (root?.dataset.focusClear ?? "").split(",").map(Number);
				const target = (root?.dataset.focusTarget ?? "").split(",").map(Number);
				const pad = raw?.getPadding?.() ?? null;
				const rectOf = (el) => {
					if (!el) return null;
					const s = getComputedStyle(el);
					const r = el.getBoundingClientRect();
					if (s.display === "none" || s.visibility === "hidden" || Number(s.opacity) === 0 || r.width <= 0 || r.height <= 0) return null;
					return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, w: r.width, h: r.height };
				};
				const marker = projected && mapRect ? { left: mapRect.left + projected.x - 122, top: mapRect.top + projected.y - 132, right: mapRect.left + projected.x + 122, bottom: mapRect.top + projected.y + 12 } : null;
				const phoneLayout = matchMedia("(max-width: 1023px)").matches;
				const occluderSelectors = phoneLayout ? [".cf__sheet", ".cw__stage-tools", ".ca-map__hud--br", ".ca-map__hud--info", ".maplibregl-ctrl-scale", ".ca-head"] : [".cf__subject", ".cf__compare", ".cf__geo", ".cf__crumb", ".cf__credit", ".cw__stage-tools", ".ca-map__hud--br", ".ca-map__hud--info", ".maplibregl-ctrl-scale", ".ca-head"];
				const occluders = occluderSelectors.map((selector) => ({ selector, rect: rectOf(document.querySelector(selector)) })).filter((o) => o.rect);
				const overlaps = marker ? occluders.filter(({ rect }) => marker.left < rect.right - 1 && marker.right > rect.left + 1 && marker.top < rect.bottom - 1 && marker.bottom > rect.top + 1).map((o) => o.selector) : ["no-marker"];
				const clearViewport = clear.length === 4 && mapRect ? { left: mapRect.left + clear[0], top: mapRect.top + clear[1], right: mapRect.left + clear[2], bottom: mapRect.top + clear[3] } : null;
				const markerInClear = Boolean(marker && clearViewport && marker.left >= clearViewport.left - 1 && marker.top >= clearViewport.top - 1 && marker.right <= clearViewport.right + 1 && marker.bottom <= clearViewport.bottom + 1);
				const paddedCenter = mapRect && pad ? { x: (pad.left + (mapRect.width - pad.right)) / 2, y: (pad.top + (mapRect.height - pad.bottom)) / 2 } : null;
				const canvas = map?.querySelector("canvas");
				const rootRect = root?.getBoundingClientRect();
				const img = panel?.querySelector(".cf__photo--home img");
				const figure = panel?.querySelector(".cf__photo--home");
				return {
					url: location.pathname + location.search,
					historyLength: history.length,
					depth: panel?.dataset.focusDepth ?? null,
					scope: state?.scope ?? null,
					hood: state?.hood ?? null,
					home: state?.home ?? null,
					revision: state?.revision ?? null,
					camera: state?.camera ?? null,
					title: panel?.querySelector(".cf__title")?.textContent?.trim() ?? null,
					price: panel?.querySelector(".cf__price")?.textContent?.trim().replace(/\s+/g, " ") ?? null,
					axis: panel?.querySelector(".cf__axis-ends span:last-child")?.textContent?.trim() ?? null,
					axisRescaled: panel?.dataset.axisRescaled ?? null,
					journey: root?.dataset.journey ?? null,
					frameOk: panel?.dataset.frameOk ?? null,
					fallback: panel?.dataset.frameFallback ?? null,
					ghosts: document.querySelectorAll(".cf--outgoing").length,
					panelCount: document.querySelectorAll("[data-focus-panel]").length,
					mapSame: Boolean(raw && window.__p4raw === raw),
					mapRect: mapRect ? { x: mapRect.left, y: mapRect.top, w: mapRect.width, h: mapRect.height } : null,
					rootRect: rootRect ? { w: rootRect.width, h: rootRect.height } : null,
					canvasSize: canvas ? { w: canvas.clientWidth, h: canvas.clientHeight } : null,
					mapLive: map?.dataset.atlasLive ?? null,
					mapReady: map?.dataset.atlasReady ?? null,
					moving: raw?.isMoving?.() ?? null,
					pad,
					clear: root?.dataset.focusClear ?? null,
					target: root?.dataset.focusTarget ?? null,
					projected: projected ? { x: projected.x, y: projected.y } : null,
					paddedCenter,
					markerInClear,
					markerOverlaps: overlaps,
					occluders,
					panelRect: rectOf(panel),
					subjectRect: rectOf(panel?.querySelector(".cf__subject")),
					sheetRect: rectOf(panel?.querySelector(".cf__sheet")),
					photo: img ? { complete: img.complete, naturalWidth: img.naturalWidth, src: img.currentSrc || img.src, widthAttr: img.getAttribute("width"), heightAttr: img.getAttribute("height"), figure: (() => { const r = figure?.getBoundingClientRect(); return r && r.width > 0 && r.height > 0 ? { left: r.left, top: r.top, right: r.right, bottom: r.bottom, w: r.width, h: r.height } : null; })() } : null,
					overflowX: document.documentElement.scrollWidth > innerWidth + 1,
					liveText: panel?.querySelector("[data-focus-live]")?.textContent?.trim() ?? document.querySelector("[data-focus-live]")?.textContent?.trim() ?? "",
					bodyFocus: document.activeElement?.tagName + "." + (document.activeElement?.className ?? ""),
					recenterVisible: root?.querySelector("[data-recenter]")?.hidden === false,
				};
			});

		// Region opening: still entry; click Tulum in place.
		await page.goto(`${base}${routes.focusRegion}`, { waitUntil: "domcontentloaded" });
		const regionEntry = await page.evaluate(() => {
			const root = document.querySelector("[data-atlas-entry]");
			const link = root?.querySelector("[data-focus-entry]");
			const still = root?.querySelector(".atlas-entry__still");
			return { hasRegion: Boolean(root), linkHref: link?.getAttribute("href") ?? null, stillComplete: still?.complete ?? false, mapPresent: Boolean(document.querySelector("[data-map]")) };
		});
		record("browser.region-entry", "focus regional opening is the static still (no map) with a city focus link", regionEntry, regionEntry.hasRegion && Boolean(regionEntry.linkHref) && regionEntry.linkHref.includes("focus=unfolded") && !regionEntry.mapPresent, routes.focusRegion);

		await page.evaluate(() => {
			window.__p4 = { clicks: [], panelMutations: [], ghostSeen: false, rescalingSeen: false, approachSeen: false, reducedClasses: [], journeySeen: [] };
			const log = (entry) => window.__p4.panelMutations.push({ at: Math.round(performance.now()), ...entry });
			const observer = new MutationObserver((mutations) => {
				for (const m of mutations) {
					if (m.type === "attributes" && m.target instanceof Element) {
						if (m.target.matches?.(".cf")) {
							if (m.target.classList.contains("cf--outgoing")) window.__p4.ghostSeen = true;
							if (m.target.classList.contains("is-approach")) window.__p4.approachSeen = true;
							if (m.target.classList.contains("is-rescaling")) window.__p4.rescalingSeen = true;
							if (m.target.classList.contains("is-entering-deeper") && matchMedia("(prefers-reduced-motion: reduce)").matches) window.__p4.reducedClasses.push("is-entering-deeper");
						}
					}
					if (m.type === "childList") {
						for (const node of m.addedNodes) {
							if (node instanceof HTMLElement && node.classList.contains("cf--outgoing")) window.__p4.ghostSeen = true;
							if (node instanceof HTMLElement && node.matches?.(".cf, .cf *")) {
								if (node.classList?.contains("cf--outgoing")) window.__p4.ghostSeen = true;
								if (node.classList?.contains("is-rescaling")) window.__p4.rescalingSeen = true;
								if (node.classList?.contains("is-entering-deeper") && matchMedia("(prefers-reduced-motion: reduce)").matches) window.__p4.reducedClasses.push("is-entering-deeper");
								const regionRow = node.querySelector?.('[data-focus-row][data-focus-key="region"] .cf__row-rule');
								if (regionRow) log({ type: "panel-added", source: "mutation", x: regionRow.style.getPropertyValue("--cf-x") });
							}
						}
						for (const node of m.removedNodes) {
							if (node instanceof HTMLElement && node.classList?.contains("cf--outgoing")) window.__p4.ghostSeen = true;
						}
					}
				}
			});
			const attachObserver = () => {
				const root = document.querySelector("[data-workspace]");
				if (root) observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] });
			};
			window.__p4.observer = observer;
			window.__p4.attachObserver = attachObserver;
			const root = document.querySelector("[data-atlas-entry]");
			root?.addEventListener("click", (event) => {
				window.__p4.clicks.push({ kind: "region", at: performance.now(), prevented: event.defaultPrevented, approaching: root.classList.contains("is-approaching"), href: event.target?.closest?.("a")?.getAttribute("href") });
			}, true);
		});
		log("STAGE", 'region entry loaded');
		const regionClick = await page.evaluate(() => {
			const link = document.querySelector("[data-focus-entry]");
			const ev = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, detail: 1 });
			const t0 = performance.now();
			link.dispatchEvent(ev);
			return { prevented: ev.defaultPrevented, dt: performance.now() - t0, approaching: document.querySelector("[data-atlas-entry]")?.classList.contains("is-approaching"), href: link.getAttribute("href") };
		});
		record("browser.region-feedback", "region city choice gives synchronous in-place feedback (<=100ms) and preserves clock/flag", { ...regionClick, clicks: await page.evaluate(() => window.__p4.clicks) }, regionClick.prevented && regionClick.dt <= 100 && regionClick.approaching === true && Boolean(regionClick.href?.includes("focus=unfolded")), routes.focusRegion);

		await waitFor(() => Boolean(document.querySelector("[data-workspace]")), null, 300000, 250);
		await page.evaluate(() => {
			window.__p4.attachObserver();
			window.__p4.marks = () => performance.getEntriesByType("mark").map((m) => m.name);
		});
		log("STAGE", 'waiting map live');
		const mapLive = await waitFor(() => document.querySelector("[data-map]")?.dataset.atlasLive === "1", null, 400000, 500);
		await waitFor(() => !document.querySelector("[data-atlas-entry]"), null, 6000, 120);
		await page.evaluate(() => { window.__p4raw = window.__atlasMap?.raw; });
		record("browser.region-city-map", "in-place region -> city adopts the workspace, preserves URL clock/flag, starts the opening descent and reveals the live map", await page.evaluate(() => ({
			url: location.pathname + location.search,
			mapLive: document.querySelector("[data-map]")?.dataset.atlasLive,
			stillPresent: Boolean(document.querySelector("[data-atlas-entry]")),
			stillLive: document.querySelector("[data-atlas-entry]")?.classList.contains("is-live") ?? null,
			approachSeen: window.__p4?.approachSeen,
			marks: performance.getEntriesByType("mark").map((m) => m.name).filter((n) => /descent|arrival|approach|city-intent|city-feedback/.test(n)),
		})), mapLive, routes.focusCity);

		// Wait for the opening arrival to settle (22.8 s full shot, unchanged) before city->area.
		await waitFor(() => performance.getEntriesByName("atlas:arrival-settled").length > 0 || Boolean(document.querySelector("[data-map]")?.dataset.atlasLive === "1" && !window.__atlasMap?.descending), null, 120000, 400);
		await waitFor(() => !window.__atlasMap?.raw?.isMoving?.(), null, 30000, 200);
		const city = await snapshot();
		record("browser.city-clear-frame", "city depth: solved clear frame contains the projected lantern box and does not intersect any visible UI surface; padding matches solved target", city, city.depth === "city" && city.title === "Tulum" && city.url.includes("city=tulum") && city.url.includes("focus=unfolded") && city.url.includes("t=12%3A30") && city.url.includes("date=2026-12-12") && city.mapLive === "1" && city.frameOk === "1" && city.markerInClear && city.markerOverlaps.length === 0 && Math.abs((city.projected?.x ?? -999) - Number(city.target?.split(",")[0])) <= 3 && Math.abs((city.projected?.y ?? -999) - Number(city.target?.split(",")[1])) <= 3 && Math.abs(city.paddedCenter.x - Number(city.target.split(",")[0])) <= 2 && Math.abs(city.paddedCenter.y - Number(city.target.split(",")[1])) <= 2 && Number.isInteger(city.pad.top) && Number.isInteger(city.pad.left), routes.focusCity);

		// Instrument padding writes and idle rAF after the opening settles.
		await page.evaluate(() => {
			const raw = window.__atlasMap.raw;
			window.__p4.padWrites = [];
			const original = raw.setPadding.bind(raw);
			raw.setPadding = (p) => {
				window.__p4.padWrites.push({ ...p, at: Math.round(performance.now()) });
				return original(p);
			};
			window.__p4.paddingEvents = 0;
			document.querySelector("[data-map]")?.addEventListener("atlas:workspace-padding", () => { window.__p4.paddingEvents += 1; });
			window.__p4.rafCount = 0;
			const originalRaf = window.requestAnimationFrame.bind(window);
			window.__p4.originalRaf = originalRaf;
			window.requestAnimationFrame = (cb) => originalRaf((t) => { window.__p4.rafCount += 1; return cb(t); });
		});
		await page.waitForTimeout(900);
		const idleBefore = await page.evaluate(() => ({ raf: window.__p4.rafCount, padWrites: window.__p4.padWrites.length }));
		await page.waitForTimeout(900);
		const idleAfter = await page.evaluate(() => ({ raf: window.__p4.rafCount, padWrites: window.__p4.padWrites.length }));
		record("browser.no-idle-renders", "after settlement there is no focus rAF loop and no repeated padding write while idle", { idleBefore, idleAfter }, idleAfter.raf - idleBefore.raf <= 4 && idleAfter.padWrites === idleBefore.padWrites && idleAfter.padWrites <= 1, routes.focusCity);

		const clickLink = async (selector) =>
			page.evaluate((sel) => {
				const a = document.querySelector(sel);
				if (!a) return { found: false };
				const ev = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, detail: 1 });
				const t0 = performance.now();
				a.dispatchEvent(ev);
				return { found: true, prevented: ev.defaultPrevented, dt: performance.now() - t0, pendingNow: a.classList.contains("is-pending"), href: a.getAttribute("href"), marked: performance.getEntriesByName("atlas:focus-pending").length > 0 };
			}, selector);

		// City -> neighbourhood.
		log("STAGE", 'city -> hood');
		const hoodClick = await clickLink('[data-focus-panel] .cf__entry-link[data-entry-name="Aldea Zama"]');
		const hoodSync = await page.evaluate(() => ({
			pendingVisible: Boolean(document.querySelector(".is-pending")),
			marked: performance.getEntriesByName("atlas:focus-pending").length > 0,
		}));
		record("browser.selection-feedback", "hood click applies pending highlight synchronously (<=100ms) before the fragment commit", { ...hoodClick, ...hoodSync }, hoodClick.found && hoodClick.prevented && hoodClick.dt <= 100 && hoodClick.pendingNow && hoodSync.pendingVisible && hoodSync.marked, routes.focusCity);
		await waitFor(() => {
			const panel = document.querySelector("[data-focus-panel]");
			const state = document.querySelector("[data-workspace]")?.__atlasWorkspaceApi?.state?.();
			return panel?.dataset.focusDepth === "neighbourhood" && state?.scope === "neighbourhood" && state?.hood === "aldea zama" && panel?.querySelector(".cf__title")?.textContent?.trim() === "Aldea Zama";
		}, null, 30000, 150);
		await waitFor(() => !window.__atlasMap?.raw?.isMoving?.() && document.querySelector("[data-workspace]")?.dataset.journey !== "moving", null, 15000, 150);
		await page.waitForTimeout(250);
		const hood = await snapshot();
		const hoodExtra = await page.evaluate(() => ({
			ghostSeen: window.__p4.ghostSeen,
			rescalingSeen: window.__p4.rescalingSeen,
			initialRegionX: window.__p4.panelMutations.filter((m) => m.type === "panel-added").map((m) => m.x),
			axisRuleSeen: document.querySelector('[data-focus-panel] [data-focus-row][data-focus-key="region"] .cf__row-rule')?.getAttribute("style") ?? null,
			reducedMotion: matchMedia("(prefers-reduced-motion: reduce)").matches,
		}));
		record("browser.city-to-hood", "city -> neighbourhood stays in place, keeps the live map and URL clock/flag, rescales the axis (0-200k -> 0-500k) and frames the area", { hood, hoodExtra }, hood.depth === "neighbourhood" && hood.title === "Aldea Zama" && hood.axis === "USD 500,000" && hood.axisRescaled === "1" && hood.mapSame && hood.mapLive === "1" && hood.url.includes("hood=aldea+zama") && hood.url.includes("focus=unfolded") && hood.url.includes("date=2026-12-12") && hood.historyLength === city.historyLength + 1 && hood.frameOk === "1" && hoodExtra.ghostSeen && hoodExtra.initialRegionX.some((x) => x && parseFloat(x) > 50) && hood.paddedCenter && Math.abs(hood.paddedCenter.x - Number(hood.target.split(",")[0])) <= 2, routes.focusCity);

		// Neighbourhood -> home (The Curve, mapped).
		log("STAGE", 'hood -> home');
		const homeClick = await clickLink('[data-focus-panel] .cf__home-link[href*="dev=the-curve"]');
		record("browser.home-selection-feedback", "home click applies pending highlight synchronously", homeClick, homeClick.found && homeClick.prevented && homeClick.dt <= 100 && homeClick.pendingNow, routes.focusHood);
		await waitFor(() => {
			const panel = document.querySelector("[data-focus-panel]");
			const state = document.querySelector("[data-workspace]")?.__atlasWorkspaceApi?.state?.();
			return panel?.dataset.focusDepth === "home" && state?.scope === "home" && state?.home === "the-curve" && panel?.querySelector(".cf__title")?.textContent?.trim() === "The Curve";
		}, null, 30000, 150);
		await waitFor(() => document.querySelector("[data-workspace]")?.dataset.journey !== "moving", null, 15000, 150);
		await waitFor(() => !window.__atlasMap?.raw?.isMoving?.(), null, 15000, 150);
		await waitFor(() => document.querySelector("[data-focus-live]")?.textContent?.includes("The Curve"), null, 5000, 100);
		await page.waitForTimeout(150);
		const home = await snapshot();
		const homeExtra = await page.evaluate(() => ({
			liveRole: document.querySelector("[data-focus-live]")?.getAttribute("role"),
			liveAria: document.querySelector("[data-focus-live]")?.getAttribute("aria-live"),
			revealPresent: Boolean(document.querySelector("[data-workspace] .cw__reveal")),
			revealVisible: (() => { const el = document.querySelector("[data-workspace] .cw__reveal"); if (!el) return false; const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return s.display !== "none" && s.visibility !== "hidden" && r.width > 0 && r.height > 0; })(),
			ghostSeen: window.__p4.ghostSeen,
			rescalingSeen: window.__p4.rescalingSeen,
			approachSeen: window.__p4.approachSeen,
			marks: performance.getEntriesByType("mark").map((m) => m.name).filter((n) => /focus-(pending|panel-applied|approach|selection-intent)/.test(n)),
		}));
		record("browser.hood-to-home", "home selection opens The Curve in place: photo present, lantern target solved inside clear frame, area framing preserved, URL push and polite settled announcement", { home, homeExtra }, home.depth === "home" && home.title === "The Curve" && home.price?.includes("USD 102,038") && home.mapSame && home.url.includes("dev=the-curve") && home.url.includes("focus=unfolded") && home.historyLength === hood.historyLength + 1 && home.markerInClear && home.markerOverlaps.length === 0 && Math.abs(home.projected.x - Number(home.target.split(",")[0])) <= 3 && Math.abs(home.projected.y - Number(home.target.split(",")[1])) <= 3 && home.frameOk === "1" && home.photo?.complete && home.photo.naturalWidth > 0 && home.photo.widthAttr && home.photo.heightAttr && home.photo.figure?.w > 0 && home.liveText.includes("The Curve") && homeExtra.liveRole === "status" && homeExtra.liveAria === "polite" && homeExtra.revealPresent, routes.focusHood);

		log("STAGE", 'escape poi/home');
		// Escape topmost POI first: select a valid place, Escape closes the place and keeps the home reading.
		const poiBefore = await page.evaluate(async () => {
			const map = document.querySelector("[data-map]");
			const root = document.querySelector("[data-workspace]");
			const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
			for (let attempt = 0; attempt < 40; attempt += 1) {
				map.dispatchEvent(new CustomEvent("atlas:poi-select", { detail: { id: "0" } }));
				await sleep(100);
				if (root.__atlasWorkspaceApi?.state?.()?.poi === "0") break;
			}
			return { poi: root.__atlasWorkspaceApi?.state?.()?.poi ?? null, url: location.pathname + location.search, home: root.__atlasWorkspaceApi?.state?.()?.home ?? null };
		});
		await page.keyboard.press("Escape");
		await waitFor(() => {
			const state = document.querySelector("[data-workspace]")?.__atlasWorkspaceApi?.state?.();
			return state?.poi === null && state?.home === "the-curve" && document.querySelector("[data-focus-panel]")?.dataset.focusDepth === "home";
		}, null, 8000, 100);
				const poiAfter = await snapshot();
		const poiAfterValue = await page.evaluate(() => document.querySelector("[data-workspace]")?.__atlasWorkspaceApi?.state?.()?.poi ?? null);
		record("browser.escape-poi-topmost", "Escape with a POI and a home open closes the POI first, leaving the home reading and URL intact", { before: poiBefore, after: { poi: poiAfterValue, home: poiAfter.home, depth: poiAfter.depth, url: poiAfter.url } }, poiBefore.poi === "0" && poiAfterValue === null && poiAfter.home === "the-curve" && poiAfter.depth === "home" && poiAfter.url === poiBefore.url, routes.focusHome);

		// Escape restores focus to the initiating/nearest home link and returns to the hood.
		await page.keyboard.press("Escape");
		await waitFor(() => {
			const panel = document.querySelector("[data-focus-panel]");
			const state = document.querySelector("[data-workspace]")?.__atlasWorkspaceApi?.state?.();
			return panel?.dataset.focusDepth === "neighbourhood" && state?.scope === "neighbourhood" && state?.home === null;
		}, null, 15000, 100);
		await waitFor(() => {
			const panel = document.querySelector("[data-focus-panel]");
			return panel?.querySelector(".cf__title")?.textContent?.trim() === "Aldea Zama" && document.activeElement?.getAttribute?.("href")?.includes("dev=the-curve");
		}, null, 15000, 100);
		await waitFor(() => !window.__atlasMap?.raw?.isMoving?.(), null, 15000, 150);
		await page.waitForTimeout(200);
		const esc = await snapshot();
		const escFocus = await page.evaluate(() => ({ tag: document.activeElement?.tagName, cls: document.activeElement?.className ?? "", href: document.activeElement?.getAttribute?.("href") }));
		record("browser.escape-focus-restore", "Escape closes the home topmost, returns to the neighbourhood URL and restores focus to the initiating home link", { esc, escFocus }, esc.depth === "neighbourhood" && esc.home === null && !esc.url.includes("dev=") && esc.url.includes("focus=unfolded") && esc.historyLength === home.historyLength + 1 && esc.mapSame && escFocus.tag === "A" && escFocus.cls.includes("cf__home-link") && escFocus.href?.includes("dev=the-curve"), routes.focusHood);

		// Back/forward through the in-place history.
		await page.goBack({ timeout: 120000 });
		await waitFor(() => {
			const state = document.querySelector("[data-workspace]")?.__atlasWorkspaceApi?.state?.();
			const panel = document.querySelector("[data-focus-panel]");
			return state?.home === "the-curve" && panel?.dataset.focusDepth === "home" && panel?.querySelector(".cf__title")?.textContent?.trim() === "The Curve";
		}, null, 20000, 150);
		await waitFor(() => document.querySelector("[data-workspace]")?.dataset.journey !== "moving" && !window.__atlasMap?.raw?.isMoving?.(), null, 15000, 150);
		await page.waitForTimeout(200);
		const backHome = await snapshot();
		await page.goForward({ timeout: 120000 });
		await waitFor(() => {
			const state = document.querySelector("[data-workspace]")?.__atlasWorkspaceApi?.state?.();
			const panel = document.querySelector("[data-focus-panel]");
			return state?.scope === "neighbourhood" && state?.home === null && panel?.dataset.focusDepth === "neighbourhood" && panel?.querySelector(".cf__title")?.textContent?.trim() === "Aldea Zama";
		}, null, 20000, 150);
		await waitFor(() => !window.__atlasMap?.raw?.isMoving?.(), null, 15000, 150);
		await page.waitForTimeout(200);
		const forwardHood = await snapshot();
		record("browser.history-back-forward", "Back reopens the home (same revision data, same map) and Forward returns to the neighbourhood", { backHome: { scope: backHome.scope, home: backHome.home, url: backHome.url, mapSame: backHome.mapSame, markerInClear: backHome.markerInClear }, forwardHood: { scope: forwardHood.scope, home: forwardHood.home, url: forwardHood.url, mapSame: forwardHood.mapSame } }, backHome.home === "the-curve" && backHome.url.includes("dev=the-curve") && backHome.mapSame && forwardHood.scope === "neighbourhood" && forwardHood.home === null && !forwardHood.url.includes("dev=") && forwardHood.mapSame, routes.focusHood);

		log("STAGE", 'gesture');
		// Gesture arbitration on the hood: sheet/controls do not scroll the journey; map canvas does (replace URL).
		await page.evaluate(() => {
			const dispatchWheel = (el, dy) => el?.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: dy, deltaMode: 0 }));
			const root = document.querySelector("[data-workspace]");
			const state = () => root.__atlasWorkspaceApi.state();
			const raw = window.__atlasMap.raw;
			window.__gesture = { history: history.length, blocked: [] };
			const snapshotCamera = () => ({ center: raw.getCenter().toArray(), zoom: raw.getZoom(), pitch: raw.getPitch(), bearing: raw.getBearing() });
			for (const selector of [".cf__sheet", ".cw__stage-tools", ".ca-map__hud--br"]) {
				dispatchWheel(document.querySelector(selector), 240);
				window.__gesture.blocked.push({ selector, home: state().home, url: location.search, history: history.length, camera: snapshotCamera() });
			}
			window.__gesture.beforeMap = { home: state().home, url: location.search, history: history.length, camera: snapshotCamera() };
			const canvas = document.querySelector("[data-map]")?.querySelector("canvas");
			dispatchWheel(canvas, 300);
			window.__gesture.afterMap = { home: state().home, url: location.search, history: history.length, journey: root.dataset.journey, camera: snapshotCamera() };
		});
		await waitFor(() => {
			const root = document.querySelector("[data-workspace]");
			return root?.dataset.journey !== "moving" && window.__atlasMap?.raw && !window.__atlasMap.raw.isMoving();
		}, null, 20000, 150);
		const gesture = await page.evaluate(() => {
			const root = document.querySelector("[data-workspace]");
			const state = root.__atlasWorkspaceApi.state();
			const raw = window.__atlasMap.raw;
			const after = { home: state.home, url: location.search, history: history.length, journey: root.dataset.journey, camera: { center: raw.getCenter().toArray(), zoom: raw.getZoom(), pitch: raw.getPitch(), bearing: raw.getBearing() } };
			const before = window.__gesture.beforeMap.camera;
			const moved = Math.hypot(after.camera.center[0] - before.center[0], after.camera.center[1] - before.center[1]) > 1e-6 || Math.abs(after.camera.zoom - before.zoom) > 1e-6 || Math.abs(after.camera.pitch - before.pitch) > 1e-6 || Math.abs(after.camera.bearing - before.bearing) > 1e-6;
			return { ...window.__gesture, afterMapFinal: after, cameraMoved: moved, selectionChanged: after.home !== window.__gesture.beforeMap.home };
		});
		record("browser.gesture-arbitration", "wheel on sheet/controls does not change selection or camera; wheel in the map journey area drives the journey with replaceState (no history push)", gesture, gesture.blocked.every((b) => b.home === gesture.beforeMap.home && b.url === gesture.beforeMap.url && b.history === gesture.history && JSON.stringify(b.camera) === JSON.stringify(gesture.beforeMap.camera)) && gesture.beforeMap.history === gesture.history && gesture.afterMap.journey === "moving" && gesture.afterMapFinal.history === gesture.history && gesture.afterMapFinal.url.includes("focus=unfolded") && (gesture.cameraMoved || gesture.selectionChanged) && (gesture.selectionChanged ? gesture.afterMapFinal.url.includes("dev=") : true), routes.focusHood);

		// Return to the hood for the stale response / delayed photo tests.
		await page.keyboard.press("Escape");
		await waitFor(() => document.querySelector("[data-workspace]")?.__atlasWorkspaceApi?.state?.()?.scope === "neighbourhood" && document.querySelector("[data-workspace]")?.dataset.journey !== "moving", null, 15000, 150);
		await page.waitForTimeout(200);

		log("STAGE", 'stale response');
		// Stale response: delay the fragment for Muwan; immediately choose Mareah; Muwan never commits.
		let delayedSeen = 0;
		await page.route(/dev=muwan/, async (route) => {
			delayedSeen += 1;
			await new Promise((resolve) => setTimeout(resolve, 1400));
			try {
				await Promise.race([route.continue(), new Promise((resolve) => setTimeout(resolve, 1000))]);
			} catch {}
		});
		const staleBefore = await snapshot();
		await clickLink('[data-focus-panel] .cf__home-link[href*="dev=muwan"]');
		await page.waitForTimeout(120);
		await clickLink('[data-focus-panel] .cf__home-link[href*="dev=mareah"]');
		await waitFor(() => {
			const state = document.querySelector("[data-workspace]")?.__atlasWorkspaceApi?.state?.();
			const panel = document.querySelector("[data-focus-panel]");
			return state?.home === "mareah" && panel?.querySelector(".cf__title")?.textContent?.trim() === "Mareah";
		}, null, 30000, 120);
		await page.waitForTimeout(1600);
		const stale = await page.evaluate(() => {
			const state = document.querySelector("[data-workspace]")?.__atlasWorkspaceApi?.state?.();
			const panel = document.querySelector("[data-focus-panel]");
			return { home: state?.home, title: panel?.querySelector(".cf__title")?.textContent?.trim(), price: panel?.querySelector(".cf__price")?.textContent?.trim().replace(/\s+/g, " "), panelCount: document.querySelectorAll("[data-focus-panel]").length, titleHasMuwan: panel?.innerText?.includes("Muwan") ?? false, historyLength: history.length, revision: state?.revision };
		});
		record("browser.stale-response", "a delayed fragment for an earlier choice is dropped and never commits over the newer choice (one history push, one revision)", { delayedSeen, before: { historyLength: staleBefore.historyLength, revision: staleBefore.revision }, ...stale }, delayedSeen > 0 && stale.home === "mareah" && stale.title === "Mareah" && !stale.titleHasMuwan && stale.panelCount === 1 && stale.historyLength === staleBefore.historyLength + 1 && stale.revision === staleBefore.revision + 1, routes.focusHood);
		await Promise.race([page.unroute(/dev=muwan/).catch(() => {}), page.waitForTimeout(3000)]);

		log("STAGE", 'delayed photo');
		// Delayed photo: hold the image request until the panel has committed, so the reserved box
		// is observed before decode; the panel price/title stays tied to its own home.
		let photoDelayed = 0;
		let releasePhoto;
		const photoGate = new Promise((resolve) => { releasePhoto = resolve; });
		await page.route("**/_image**", async (route) => {
			photoDelayed += 1;
			await photoGate;
			try {
				await Promise.race([route.continue(), new Promise((resolve) => setTimeout(resolve, 1000))]);
			} catch {}
		});
		await page.keyboard.press("Escape");
		await waitFor(() => document.querySelector("[data-workspace]")?.__atlasWorkspaceApi?.state?.()?.scope === "neighbourhood" && document.querySelector("[data-workspace]")?.dataset.journey !== "moving", null, 15000, 150);
		await page.waitForTimeout(200);
		await clickLink('[data-focus-panel] .cf__home-link[href*="dev=santos"]');
		await waitFor(() => {
			const state = document.querySelector("[data-workspace]")?.__atlasWorkspaceApi?.state?.();
			const panel = document.querySelector("[data-focus-panel]");
			return state?.home === "santos" && panel?.querySelector(".cf__title")?.textContent?.trim() === "Santos";
		}, null, 30000, 100);
		const photoBefore = await snapshot();
		releasePhoto();
		await waitFor(() => {
			const img = document.querySelector("[data-focus-panel] .cf__photo--home img");
			return Boolean(img && img.complete && img.naturalWidth > 0);
		}, null, 20000, 150);
		const photoAfter = await snapshot();
		const photoBoxStable = photoBefore.photo?.figure && photoAfter.photo?.figure && Math.abs(photoBefore.photo.figure.w - photoAfter.photo.figure.w) <= 1 && Math.abs(photoBefore.photo.figure.h - photoAfter.photo.figure.h) <= 1;
		record("browser.late-photo", "delayed photo keeps the reserved box stable; the panel price/title stays tied to its own home and no old photo appears under it", { photoDelayed, before: { title: photoBefore.title, price: photoBefore.price, photo: photoBefore.photo }, after: { title: photoAfter.title, price: photoAfter.price, photo: photoAfter.photo }, photoBoxStable }, photoDelayed > 0 && photoBefore.title === "Santos" && photoAfter.title === "Santos" && photoBefore.price === photoAfter.price && photoBefore.photo?.complete === false && photoAfter.photo?.complete === true && photoAfter.photo.naturalWidth > 0 && photoBoxStable && !photoBefore.photo.src.includes("muwan"), routes.focusHood);
		await Promise.race([page.unroute("**/_image**").catch(() => {}), page.waitForTimeout(3000)]);

		// Manual drag cancels follow without history/scope change; explicit recenter returns the lantern.
		await waitFor(() => document.querySelector("[data-workspace]")?.dataset.journey !== "moving" && !window.__atlasMap?.raw?.isMoving?.(), null, 15000, 150);
		const beforeDrag = await snapshot();
		const box = await page.locator("[data-map]").boundingBox();
		await page.mouse.move(box.x + box.width * 0.78, box.y + box.height * 0.45);
		await page.mouse.down();
		await page.mouse.move(box.x + box.width * 0.58, box.y + box.height * 0.3, { steps: 5 });
		await page.mouse.up();
		await waitFor(() => {
			const root = document.querySelector("[data-workspace]");
			return root?.__atlasWorkspaceApi?.state?.()?.camera === "manual" && root?.querySelector("[data-recenter]")?.hidden === false;
		}, null, 5000, 100);
		await page.waitForTimeout(300);
		const dragged = await snapshot();
		const dragState = await page.evaluate(() => ({ camera: document.querySelector("[data-workspace]")?.__atlasWorkspaceApi?.state?.()?.camera, historyLength: history.length, markerInside: null }));
		const dragOk = dragged.camera === "manual" && dragged.recenterVisible && dragged.historyLength === beforeDrag.historyLength && dragged.scope === beforeDrag.scope && dragged.url === beforeDrag.url && !dragged.markerInClear;
		await page.evaluate(() => document.querySelector("[data-recenter]")?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, detail: 1 })));
		await waitFor(() => document.querySelector("[data-workspace]")?.dataset.journey !== "moving" && !window.__atlasMap?.raw?.isMoving?.(), null, 15000, 150);
		await page.waitForTimeout(300);
		const recentered = await snapshot();
		record("browser.manual-drag-recenter", "map drag enters manual mode (no URL/scope/history change), moves the marker out of the free frame, shows explicit recenter; recenter flies back and clears the control", { before: { scope: beforeDrag.scope, url: beforeDrag.url, history: beforeDrag.historyLength, camera: beforeDrag.camera }, dragged: { camera: dragged.camera, recenterVisible: dragged.recenterVisible, history: dragged.historyLength, url: dragged.url, markerInClear: dragged.markerInClear, proj: dragged.projected }, dragState, recentered: { camera: recentered.camera, recenterVisible: recentered.recenterVisible, url: recentered.url, history: recentered.historyLength, markerInClear: recentered.markerInClear, proj: recentered.projected, target: recentered.target } }, dragOk && recentered.camera === "following" && !recentered.recenterVisible && recentered.markerInClear && recentered.url === beforeDrag.url && recentered.historyLength === beforeDrag.historyLength && Math.abs(recentered.projected.x - Number(recentered.target.split(",")[0])) <= 3 && Math.abs(recentered.projected.y - Number(recentered.target.split(",")[1])) <= 3, routes.focusHood);

		log("STAGE", 'resize replan');
		// Resize during a home flight: the measured frame changes; replan once from the live pose.
		await page.evaluate(() => {
			const root = document.querySelector("[data-workspace]");
			window.__p4.reframes = 0;
			window.__p4.commandListener = (event) => { if (event.detail?.action === "reframe") window.__p4.reframes += 1; };
			root.addEventListener("atlas:workspace-command", window.__p4.commandListener);
		});
		await clickLink('[data-focus-panel] .cf__home-link[href*="dev=muwan"]');
		await waitFor(() => {
			const state = document.querySelector("[data-workspace]")?.__atlasWorkspaceApi?.state?.();
			return state?.home === "muwan" && document.querySelector("[data-workspace]")?.dataset.journey === "moving";
		}, null, 20000, 80);
		await page.setViewportSize({ width: 1320, height: 860 });
		await waitFor(() => document.querySelector("[data-workspace]")?.dataset.journey !== "moving" && !window.__atlasMap?.raw?.isMoving?.(), null, 25000, 150);
		await page.waitForTimeout(300);
		const resized = await snapshot();
		const resizeInfo = await page.evaluate(() => ({ reframes: window.__p4.reframes, width: innerWidth, height: innerHeight, journey: document.querySelector("[data-workspace]")?.dataset.journey, clear: document.querySelector("[data-workspace]")?.dataset.focusClear, target: document.querySelector("[data-workspace]")?.dataset.focusTarget, pad: window.__atlasMap?.raw?.getPadding?.() }));
		await page.setViewportSize({ width: 1440, height: 900 });
		await waitFor(() => !window.__atlasMap?.raw?.isMoving?.(), null, 20000, 150);
		await page.waitForTimeout(300);
		const restored = await snapshot();
		const resizeRestored = await page.evaluate(() => ({ width: innerWidth, height: innerHeight, pad: window.__atlasMap?.raw?.getPadding?.(), clear: document.querySelector("[data-workspace]")?.dataset.focusClear, target: document.querySelector("[data-workspace]")?.dataset.focusTarget, project: (() => { const root = document.querySelector("[data-workspace]"); const state = root.__atlasWorkspaceApi?.state?.(); const card = state?.cards?.find((c) => c.slug === state.home); const raw = window.__atlasMap?.raw; return card && raw && card.lng !== null ? raw.project([card.lng, card.lat]) : null; })() }));
		record("browser.resize-replan-once", "a viewport resize during a home flight replans once from the live pose and the lantern ends inside the newly measured clear frame", { resizeInfo, resized: { home: resized.home, title: resized.title, markerInClear: resized.markerInClear, overlaps: resized.markerOverlaps, projected: resized.projected, target: resized.target, pad: resized.pad, mapRect: resized.mapRect }, restored: { home: restored.home, title: restored.title, markerInClear: restored.markerInClear, overlaps: restored.markerOverlaps, projected: restored.projected, target: restored.target, pad: restored.pad, mapRect: restored.mapRect }, resizeRestored }, resizeInfo.reframes === 1 && resized.home === "muwan" && resized.title === "Muwan" && resized.markerInClear && resized.markerOverlaps.length === 0 && Math.abs(resized.projected.x - Number(resized.target.split(",")[0])) <= 4 && Math.abs(resized.projected.y - Number(resized.target.split(",")[1])) <= 4 && restored.home === "muwan" && restored.title === "Muwan" && restored.markerInClear && restored.markerOverlaps.length === 0 && Math.abs(restored.projected.x - Number(restored.target.split(",")[0])) <= 4 && Math.abs(restored.projected.y - Number(restored.target.split(",")[1])) <= 4, routes.focusHood);
		await page.keyboard.press("Escape");
		await waitFor(() => document.querySelector("[data-workspace]")?.__atlasWorkspaceApi?.state?.()?.scope === "neighbourhood" && document.querySelector("[data-focus-panel]")?.querySelector(".cf__title")?.textContent?.trim() === "Aldea Zama" && document.querySelector("[data-workspace]")?.dataset.journey !== "moving", null, 15000, 150);
		await page.waitForTimeout(150);

		log("STAGE", 'interruptions');
		// Interruptions at ~10 / 50 / 90%: warm fragment cache for targets so a click commits
		// synchronously enough to splice into a live 850 ms flight; schedule the redirect from a
		// MutationObserver on journey=moving with one non-nested timer.
		await page.evaluate(() => {
			const root = document.querySelector("[data-workspace]");
			if (window.__p4.settledHandler) root.removeEventListener("atlas:workspace-settled", window.__p4.settledHandler);
			window.__p4.settled = 0;
			window.__p4.settledHandler = () => { window.__p4.settled += 1; };
			root.addEventListener("atlas:workspace-settled", window.__p4.settledHandler);
		});
		for (const slug of ["santos", "muwan"]) {
			await clickLink(`[data-focus-panel] .cf__home-link[href*="dev=${slug}"]`);
			await waitFor((slug) => {
				const root = document.querySelector("[data-workspace]");
				const state = root?.__atlasWorkspaceApi?.state?.();
				const panel = document.querySelector("[data-focus-panel]");
				return state?.home === slug && panel?.dataset.focusDepth === "home" && root?.dataset.journey !== "moving" && !window.__atlasMap?.raw?.isMoving?.();
			}, slug, 20000, 150);
			await page.keyboard.press("Escape");
			await waitFor(() => {
				const root = document.querySelector("[data-workspace]");
				return root?.__atlasWorkspaceApi?.state?.()?.scope === "neighbourhood" && root.__atlasWorkspaceApi.state().home === null && document.querySelector("[data-focus-panel]")?.querySelector(".cf__title")?.textContent?.trim() === "Aldea Zama" && root.dataset.journey !== "moving" && !window.__atlasMap?.raw?.isMoving?.();
			}, null, 20000, 150);
			await page.waitForTimeout(100);
		}
		const interruptions = [];
		const pairs = [["the-curve", "santos"], ["mareah", "muwan"], ["the-curve", "santos"]];
		for (const [index, targetFraction] of [0.1, 0.5, 0.9].entries()) {
			await page.keyboard.press("Escape");
			await waitFor(() => document.querySelector("[data-workspace]")?.__atlasWorkspaceApi?.state?.()?.scope === "neighbourhood" && document.querySelector("[data-workspace]")?.__atlasWorkspaceApi?.state?.()?.home === null && document.querySelector("[data-focus-panel]")?.querySelector(".cf__title")?.textContent?.trim() === "Aldea Zama" && document.querySelector("[data-workspace]")?.dataset.journey !== "moving", null, 15000, 150);
			await page.waitForTimeout(120);
			const [from, to] = pairs[index];
			const res = await page.evaluate(async ({ from, to, targetFraction }) => {
				const root = document.querySelector("[data-workspace]");
				const state = () => root.__atlasWorkspaceApi?.state?.();
				const click = (slug) => {
					const el = document.querySelector(`[data-focus-panel] .cf__home-link[href*="dev=${slug}"]`);
					if (!el) return false;
					el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, detail: 1 }));
					return true;
				};
				const waitMoving = new Promise((resolve) => {
					let settledGuard = false;
					const done = (value) => { if (settledGuard) return; settledGuard = true; observer.disconnect(); clearTimeout(fallback); resolve(value); };
					const check = () => { if (state()?.home === from && root.dataset.journey === "moving") done(true); };
					const observer = new MutationObserver(check);
					observer.observe(root, { attributes: true, attributeFilter: ["data-journey"] });
					const fallback = setTimeout(() => done(false), 20000);
					check();
				});
				const tClick = performance.now();
				const clickedFirst = click(from);
				const committed = await waitMoving;
				const tStart = performance.now();
				const settledAtStart = window.__p4.settled;
				await new Promise((resolve) => setTimeout(resolve, Math.max(0, targetFraction * 850 - 25)));
				const tSecond = performance.now();
				const settledBeforeSecond = window.__p4.settled;
				const journeyAtSecond = root.dataset.journey;
				const livePose = (() => { const raw = window.__atlasMap?.raw; return raw ? { center: raw.getCenter().toArray(), zoom: raw.getZoom() } : null; })();
				const clickedSecond = click(to);
				return { clickedFirst, clickedSecond, committed, from, to, targetFraction, commitDelayMs: tClick ? tStart - tClick : null, elapsedMs: tSecond - tStart, fraction: (tSecond - tStart) / 850, settledAtStart, settledBeforeSecond, journeyAtSecond, livePose };
			}, { from, to, targetFraction });
			await waitFor(({ to }) => {
				const root = document.querySelector("[data-workspace]");
				const state = root?.__atlasWorkspaceApi?.state?.();
				const panel = document.querySelector("[data-focus-panel]");
				return state?.home === to && panel?.dataset.focusDepth === "home" && panel?.querySelector(".cf__title")?.textContent?.trim() === ({ "the-curve": "The Curve", mareah: "Mareah", santos: "Santos", muwan: "Muwan" })[to] && root?.dataset.journey !== "moving";
			}, { to }, 30000, 150);
			await waitFor(() => !window.__atlasMap?.raw?.isMoving?.(), null, 20000, 150);
			await page.waitForTimeout(200);
			const after = await snapshot();
			interruptions.push({ ...res, final: { home: after.home, title: after.title, url: after.url, markerInClear: after.markerInClear, overlaps: after.markerOverlaps, proj: after.projected, target: after.target } });
		}
		const interruptionFinalOk = interruptions.every((entry) => entry.clickedFirst && entry.clickedSecond && entry.committed && entry.final.home === entry.to && entry.final.url.includes(`dev=${entry.to}`) && entry.final.markerInClear && entry.final.overlaps.length === 0 && Math.abs(entry.final.proj.x - Number(entry.final.target.split(",")[0])) <= 4 && Math.abs(entry.final.proj.y - Number(entry.final.target.split(",")[1])) <= 4 && entry.elapsedMs > 0 && entry.settledBeforeSecond === entry.settledAtStart && entry.journeyAtSecond === "moving");
		record("browser.interruption-10-50-90", "redirecting while the 850 ms home flight is live at ~10/50/90% wall targets lands on the newest home with the lantern solved in the clear frame (no stale commit, no NaN); actual wall fraction is recorded", { interruptions }, interruptionFinalOk && interruptions.length === 3, routes.focusHood);

		// Quick reverse: choose a home, reverse to the neighbourhood mid-flight.
		await page.keyboard.press("Escape");
		await waitFor(() => document.querySelector("[data-workspace]")?.__atlasWorkspaceApi?.state?.()?.scope === "neighbourhood" && document.querySelector("[data-focus-panel]")?.querySelector(".cf__title")?.textContent?.trim() === "Aldea Zama" && document.querySelector("[data-workspace]")?.dataset.journey !== "moving", null, 15000, 150);
		await page.waitForTimeout(150);
		const reverse = await page.evaluate(async () => {
			const link = document.querySelector('[data-focus-panel] .cf__home-link[href*="dev=the-curve"]');
			const root = document.querySelector("[data-workspace]");
			const state = () => root.__atlasWorkspaceApi?.state?.();
			link.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, detail: 1 }));
			const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
			const waitStart = performance.now();
			while (performance.now() - waitStart < 30000) {
				if (state()?.home === "the-curve" && root.dataset.journey === "moving") break;
				await sleep(5);
			}
			const tStart = performance.now();
			const settledAtStart = window.__p4.settled;
			await sleep(380);
			const tReverse = performance.now();
			const settledBeforeReverse = window.__p4.settled;
			document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
			return { elapsedMs: tReverse - tStart, fraction: (tReverse - tStart) / 850, settledAtStart, settledBeforeReverse };
		});
		await waitFor(() => {
			const state = document.querySelector("[data-workspace]")?.__atlasWorkspaceApi?.state?.();
			const panel = document.querySelector("[data-focus-panel]");
			return state?.scope === "neighbourhood" && state?.home === null && panel?.dataset.focusDepth === "neighbourhood" && panel?.querySelector(".cf__title")?.textContent?.trim() === "Aldea Zama" && document.querySelector("[data-workspace]")?.dataset.journey !== "moving";
		}, null, 20000, 150);
		await waitFor(() => !window.__atlasMap?.raw?.isMoving?.(), null, 15000, 150);
		await page.waitForTimeout(200);
		const reverseFinal = await snapshot();
		record("browser.reverse", "quick reverse (home -> Escape mid-flight) returns to the neighbourhood without snapping/stale commit", { reverse, final: { scope: reverseFinal.scope, home: reverseFinal.home, url: reverseFinal.url, depth: reverseFinal.depth, mapSame: reverseFinal.mapSame, markerInClear: reverseFinal.markerInClear, target: reverseFinal.target, paddedCenter: reverseFinal.paddedCenter } }, reverseFinal.scope === "neighbourhood" && reverseFinal.home === null && reverseFinal.depth === "neighbourhood" && !reverseFinal.url.includes("dev=") && reverseFinal.mapSame && reverseFinal.url.includes("focus=unfolded") && reverse.settledBeforeReverse === reverse.settledAtStart && reverse.elapsedMs > 0, routes.focusHood);

		log("STAGE", 'phone layout');
		// Phone 390x844 layout and clear-frame solve (resize the live page to keep one map).
		await page.setViewportSize({ width: 390, height: 844 });
		await page.waitForTimeout(900);
		await waitFor(() => !window.__atlasMap?.raw?.isMoving?.(), null, 10000, 150);
		// Select a home at phone width.
		await clickLink('[data-focus-panel] .cf__home-link[href*="dev=the-curve"]');
		await waitFor(() => document.querySelector("[data-workspace]")?.__atlasWorkspaceApi?.state?.()?.home === "the-curve" && document.querySelector("[data-workspace]")?.dataset.journey !== "moving", null, 25000, 150);
		await waitFor(() => !window.__atlasMap?.raw?.isMoving?.(), null, 15000, 150);
		await page.waitForTimeout(400);
		const phone = await snapshot();
		const phoneTargets = await page.evaluate(() => {
			const panel = document.querySelector("[data-focus-panel]");
			const links = [...(panel?.querySelectorAll("a,button,summary") ?? [])].filter((el) => {
				if (el.matches(".cf__skip, .cf__sr")) return false;
				const s = getComputedStyle(el);
				const r = el.getBoundingClientRect();
				return s.display !== "none" && s.visibility !== "hidden" && s.clipPath === "none" && r.width > 0 && r.height > 0;
			});
			const small = links.map((el) => { const r = el.getBoundingClientRect(); return { text: el.textContent?.trim().slice(0, 30), w: Math.round(r.width), h: Math.round(r.height) }; }).filter((r) => r.h < 43.5 || r.w < 43.5);
			const subject = panel?.querySelector(".cf__subject");
			const sheet = panel?.querySelector(".cf__sheet");
			return { linkCount: links.length, small: small.slice(0, 8), subjectOverflowX: subject ? subject.scrollWidth > subject.clientWidth + 1 : false, sheetOverflowX: sheet ? sheet.scrollWidth > sheet.clientWidth + 1 : false };
		});
		record("browser.phone-clear-frame", "phone 390x844: solved clear frame is above the sheet, contains the full lantern box, target/padding match, no overflow and 44px touch targets", { phone: { width: phone.mapRect?.w, mapH: phone.mapRect?.h, depth: phone.depth, title: phone.title, clear: phone.clear, target: phone.target, projected: phone.projected, sheet: phone.sheetRect, subject: phone.subjectRect, markerInClear: phone.markerInClear, overlaps: phone.markerOverlaps, overflowX: phone.overflowX, paddedCenter: phone.paddedCenter, photo: phone.photo }, targets: phoneTargets }, phone.depth === "home" && phone.markerInClear && phone.markerOverlaps.length === 0 && phone.frameOk === "1" && phone.overflowX === false && !phoneTargets.subjectOverflowX && !phoneTargets.sheetOverflowX && phoneTargets.small.length === 0 && phone.paddedCenter && Math.abs(phone.paddedCenter.x - Number(phone.target.split(",")[0])) <= 2 && Math.abs(phone.paddedCenter.y - Number(phone.target.split(",")[1])) <= 2 && Math.abs(phone.projected.x - Number(phone.target.split(",")[0])) <= 3 && Math.abs(phone.projected.y - Number(phone.target.split(",")[1])) <= 3, routes.focusHood);

		log("STAGE", 'touch');
		// Touch arbitration: a finger on controls does not drive the journey; a vertical swipe on the map does.
		const touchGesture = await page.evaluate(async () => {
			const root = document.querySelector("[data-workspace]");
			const map = document.querySelector("[data-map]");
			const canvas = map?.querySelector("canvas");
			const state = () => root.__atlasWorkspaceApi?.state?.();
			if (typeof Touch !== "function" || !canvas) return { supported: false };
			const makeTouch = (target, x, y) => new Touch({ identifier: 1, target, clientX: x, clientY: y, screenX: x, screenY: y, pageX: x, pageY: y, radiusX: 2, radiusY: 2, force: 1 });
			const fire = (target, type, touch) => target.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true, composed: true, touches: type === "touchend" ? [] : [touch], targetTouches: type === "touchend" ? [] : [touch], changedTouches: [touch] }));
			const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
			const raw = window.__atlasMap?.raw;
			const camera = () => raw ? { center: raw.getCenter().toArray(), zoom: raw.getZoom() } : null;
			const before = { home: state().home, url: location.search, history: history.length, camera: camera() };
			const control = root.querySelector(".cw__stage-tools .cw__stage-tool") ?? root.querySelector(".cw__stage-tools");
			const c0 = makeTouch(control, 10, 10);
			fire(control, "touchstart", c0);
			const c1 = makeTouch(control, 10, -130);
			fire(control, "touchmove", c1);
			fire(control, "touchend", c0);
			await sleep(250);
			const afterBlocked = { home: state().home, url: location.search, history: history.length, journey: root.dataset.journey, camera: camera() };
			const rect = canvas.getBoundingClientRect();
			const x = rect.left + rect.width * 0.55;
			const y = rect.top + rect.height * 0.68;
			const t0 = makeTouch(canvas, x, y);
			fire(canvas, "touchstart", t0);
			for (let step = 1; step <= 5; step += 1) {
				fire(canvas, "touchmove", makeTouch(canvas, x, y - step * 120));
			}
			fire(canvas, "touchend", makeTouch(canvas, x, y - 600));
			return { supported: true, before, afterBlocked, afterSwipeImmediate: { journey: root.dataset.journey, history: history.length } };
		});
		if (touchGesture.supported) {
			await waitFor(({ before }) => {
				const root = document.querySelector("[data-workspace]");
				const state = root?.__atlasWorkspaceApi?.state?.();
				const raw = window.__atlasMap?.raw;
				if (!raw || root?.dataset.journey === "moving" || raw.isMoving()) return false;
				const center = raw.getCenter().toArray();
				const moved = Math.hypot(center[0] - before.camera.center[0], center[1] - before.camera.center[1]) > 1e-6 || Math.abs(raw.getZoom() - before.camera.zoom) > 1e-6;
				return (state?.home !== before.home) || moved;
			}, { before: touchGesture.before }, 20000, 150);
			const afterTouch = await page.evaluate(() => {
				const root = document.querySelector("[data-workspace]");
				const state = root.__atlasWorkspaceApi.state();
				const raw = window.__atlasMap.raw;
				return { home: state.home, url: location.search, history: history.length, journey: root.dataset.journey, camera: raw ? { center: raw.getCenter().toArray(), zoom: raw.getZoom() } : null };
			});
			const touchMoved = afterTouch.camera && (Math.hypot(afterTouch.camera.center[0] - touchGesture.before.camera.center[0], afterTouch.camera.center[1] - touchGesture.before.camera.center[1]) > 1e-6 || Math.abs(afterTouch.camera.zoom - touchGesture.before.camera.zoom) > 1e-6);
			const touchSelection = afterTouch.home !== touchGesture.before.home;
			record("browser.touch-arbitration", "touch on controls does not drive the journey; a vertical swipe on the map drives it with replaceState", { ...touchGesture, afterSwipe: afterTouch, touchMoved, touchSelection }, JSON.stringify(touchGesture.afterBlocked.camera) === JSON.stringify(touchGesture.before.camera) && touchGesture.afterBlocked.home === touchGesture.before.home && touchGesture.afterBlocked.history === touchGesture.before.history && touchGesture.afterSwipeImmediate.journey === "moving" && touchGesture.afterSwipeImmediate.history === touchGesture.before.history && afterTouch.history === touchGesture.before.history && afterTouch.url.includes("focus=unfolded") && (touchMoved || touchSelection) && (touchSelection ? afterTouch.url.includes("dev=") : true), routes.focusHood);
		} else {
			record("browser.touch-arbitration", "touch on controls does not drive the journey; a vertical swipe on the map drives it with replaceState", { supported: false }, false, routes.focusHood);
		}

		// No viable frame: collapse optional content once; if still impossible, show the explicit area-view return control.
		await page.setViewportSize({ width: 390, height: 320 });
		await waitFor(() => document.querySelector("[data-focus-panel]")?.dataset.frameFallback === "area" && Boolean(document.querySelector("[data-focus-return-map]")), null, 8000, 120);
		const fallbackState = await page.evaluate(() => {
			const panel = document.querySelector("[data-focus-panel]");
			const button = document.querySelector("[data-focus-return-map]");
			return { frameOk: panel?.dataset.frameOk, fallback: panel?.dataset.frameFallback, collapsed: panel?.dataset.frameCollapsed, button: Boolean(button), buttonText: button?.textContent?.trim() ?? null, mapHeight: document.querySelector("[data-map]")?.getBoundingClientRect().height };
		});
		await page.setViewportSize({ width: 390, height: 844 });
		await waitFor(() => !window.__atlasMap?.raw?.isMoving?.(), null, 15000, 150);
		await page.waitForTimeout(500);
		const afterFallback = await page.evaluate(() => {
			const panel = document.querySelector("[data-focus-panel]");
			return { frameOk: panel?.dataset.frameOk, fallback: panel?.dataset.frameFallback ?? null, collapsed: panel?.dataset.frameCollapsed ?? null, button: Boolean(document.querySelector("[data-focus-return-map]")), clear: document.querySelector("[data-workspace]")?.dataset.focusClear, target: document.querySelector("[data-workspace]")?.dataset.focusTarget };
		});
		record("browser.area-fallback", "when no frame can hold the lantern optional content collapses once and an explicit return-map control appears; restoring the viewport clears the fallback control", { fallbackState, afterFallback }, fallbackState.fallback === "area" && fallbackState.button === true && Boolean(fallbackState.buttonText) && fallbackState.collapsed === "1" && afterFallback.fallback === null && afterFallback.button === false && afterFallback.frameOk === "1", routes.focusHood);

		log("STAGE", 'reduced motion');
		// Reduced-motion transition (emulated on the live page): instant, no animation classes or CSS animation.
		await page.emulateMedia({ reducedMotion: "reduce" });
		await page.waitForTimeout(150);
		const reducedClick = await clickLink('[data-focus-panel] .cf__crumb-link[href*="hood="]');
		await waitFor(() => {
			const state = document.querySelector("[data-workspace]")?.__atlasWorkspaceApi?.state?.();
			const panel = document.querySelector("[data-focus-panel]");
			return state?.scope === "neighbourhood" && state?.home === null && panel?.dataset.focusDepth === "neighbourhood";
		}, null, 15000, 80);
		const reducedHood = await page.evaluate(() => {
			const panel = document.querySelector("[data-focus-panel]");
			const rule = panel?.querySelector(".cf__row-rule");
			const root = document.querySelector("[data-workspace]");
			const styles = {};
			for (const selector of [".cf__sheet", ".cf__compare", ".cf__photo--home", ".cf__subject", ".cf__row-rule", ".cf__home-link"]) {
				const el = panel?.querySelector(selector);
				if (!el) { styles[selector] = null; continue; }
				const s = getComputedStyle(el);
				styles[selector] = { transitionDuration: s.transitionDuration, animationDuration: s.animationDuration, animationName: s.animationName };
			}
			return {
				depth: panel?.dataset.focusDepth,
				enteringClass: Boolean(panel?.classList.contains("is-entering-deeper") || panel?.classList.contains("is-folding") || panel?.classList.contains("is-rescaling")),
				animationName: rule ? getComputedStyle(rule).animationName : null,
				transitionDuration: rule ? getComputedStyle(rule).transitionDuration : null,
				styles,
				allInstant: Object.values(styles).every((s) => s === null || (parseFloat(s.transitionDuration) === 0 && parseFloat(s.animationDuration) === 0 && s.animationName === "none")),
				journey: root?.dataset.journey,
				moving: window.__atlasMap?.raw?.isMoving?.(),
				motionMatches: matchMedia("(prefers-reduced-motion: reduce)").matches,
			};
		});
		record("browser.reduced-motion", "reduced motion applies the selection/camera immediately with animations, transitions, photo/scrim effects all at 0s", { reducedClick, reducedHood }, reducedClick.found && reducedClick.prevented && reducedHood.depth === "neighbourhood" && reducedHood.motionMatches && !reducedHood.enteringClass && reducedHood.animationName === "none" && reducedHood.allInstant && reducedHood.moving === false, routes.focusHood);

		// Hidden tab: a visibility change while settled does not drift selection, history or spawn a loop.
		const hiddenTab = await page.evaluate(async () => {
			const root = document.querySelector("[data-workspace]");
			const snap = () => ({
				home: root.__atlasWorkspaceApi?.state?.()?.home ?? null,
				scope: root.__atlasWorkspaceApi?.state?.()?.scope ?? null,
				depth: document.querySelector("[data-focus-panel]")?.dataset.focusDepth ?? null,
				url: location.pathname + location.search,
				history: history.length,
				raf: window.__p4?.rafCount ?? null,
			});
			const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
			const before = snap();
			Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
			Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
			document.dispatchEvent(new Event("visibilitychange"));
			await pause(450);
			const hidden = snap();
			Object.defineProperty(document, "hidden", { configurable: true, get: () => false });
			Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
			document.dispatchEvent(new Event("visibilitychange"));
			await pause(300);
			const after = snap();
			return { before, hidden, after };
		});
		record("browser.hidden-tab", "a hidden tab does not change selection/URL/history or run a focus loop; visibility restore keeps the view intact", hiddenTab, hiddenTab.before.scope === hiddenTab.hidden.scope && hiddenTab.before.home === hiddenTab.hidden.home && hiddenTab.before.url === hiddenTab.hidden.url && hiddenTab.before.history === hiddenTab.hidden.history && hiddenTab.before.depth === hiddenTab.hidden.depth && hiddenTab.before.url === hiddenTab.after.url && hiddenTab.before.history === hiddenTab.after.history && hiddenTab.before.depth === hiddenTab.after.depth && (hiddenTab.hidden.raf === null || hiddenTab.hidden.raf - hiddenTab.before.raf <= 2), routes.focusHood);

		// Axis companion: no stale/duplicate history replacement on passive scroll is covered above; check R7/R9 preservation markers.
		const envPreserved = await page.evaluate(() => ({
			sceneClock: new URL(location.href).searchParams.get("t"),
			sceneDate: new URL(location.href).searchParams.get("date"),
			revealHost: Boolean(document.querySelector("[data-workspace] .cw__reveal")),
			nightFlag: document.documentElement.dataset,
		}));
		record("browser.environment-preserved", "in-place transitions keep the explicit scene clock/date and the R7 reveal host", envPreserved, envPreserved.sceneClock === "12:30" && envPreserved.sceneDate === "2026-12-12" && envPreserved.revealHost, routes.focusHood);

		record("browser.no-page-errors", "no uncaught page errors during the journey", { pageErrors: pageErrors.slice(0, 10) }, pageErrors.length === 0, routes.focusHome);

		await context.close();
	} catch (error) {
		log("THROWN", String(error?.stack ?? error).slice(0, 1500));
		record("browser.runner", "verification script completes without throwing", { error: String(error?.stack ?? error).slice(0, 1200) }, false);
	} finally {
		await Promise.race([browser.close().catch(() => {}), new Promise((resolve) => setTimeout(resolve, 10000))]);
		try { browser.process()?.kill("SIGKILL"); } catch {}
	}

	const passed = results.filter((r) => r.status === "PASS").length;
	const failed = results.length - passed;
	const payload = {
		schema: "atlas-world-focus/P04/verify/1",
		generatedUtc: new Date().toISOString(),
		base,
		browser: browserVersion,
		headedChromiumUnderXvfb: true,
		passed,
		failed,
		total: results.length,
		failedRequests: failedRequests.slice(0, 10),
		results,
	};
	writeFileSync(path.join(outDir, "verify.json"), JSON.stringify(payload, null, 2));
	console.log(JSON.stringify({ total: payload.total, passed, failed, failedIds: results.filter((r) => r.status === "FAIL").map((r) => r.id) }, null, 2));
	process.exit(failed ? 1 : 0);
} else {
	const passed = results.filter((r) => r.status === "PASS").length;
	const failed = results.length - passed;
	writeFileSync(path.join(outDir, "verify-static.json"), JSON.stringify({ schema: "atlas-world-focus/P04/verify-static/1", generatedUtc: new Date().toISOString(), base, total: results.length, passed, failed, results }, null, 2));
	console.log(JSON.stringify({ total: results.length, passed, failed, failedIds: results.filter((r) => r.status === "FAIL").map((r) => r.id) }, null, 2));
	process.exitCode = failed ? 1 : 0;
}
