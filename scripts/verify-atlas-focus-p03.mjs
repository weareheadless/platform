#!/usr/bin/env node
/**
 * P03 production-preview verification for the Unfolded SSR scale and phone sheet.
 *
 *   xvfb-run -a node scripts/verify-atlas-focus-p03.mjs BASE_URL OUT_DIR
 *
 * BASE_URL is normally the production build behind scripts/atlas-dev/preview-proxy.mjs.
 * No writes to the app, catalogue or deployment; only local verification artifacts.
 */
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const base = (process.argv[2] ?? "http://127.0.0.1:4361").replace(/\/$/, "");
const out = process.argv[3] ?? "docs/evidence/atlas-world-focus/P03/verify";
mkdirSync(out, { recursive: true });

const results = [];
const record = (id, expected, observed, pass, evidence = null) => {
	results.push({ id, expected, observed, status: pass ? "PASS" : "FAIL", evidence });
	if (!pass) console.error("FAIL", id, "observed:", JSON.stringify(observed).slice(0, 500));
	else console.log("pass", id);
};

const routes = {
	region: "/explore?focus=unfolded",
	city: "/explore?focus=unfolded&city=tulum",
	hood: "/explore?focus=unfolded&city=tulum&hood=aldea%20zama",
	home: "/explore?focus=unfolded&city=tulum&hood=aldea%20zama&dev=muwan",
	homeEs: "/es/explore?focus=unfolded&city=tulum&hood=aldea%20zama&dev=muwan",
	rangeEs: "/es/explore?focus=unfolded&city=tulum&hood=aldea%20zama&dev=itza-selva-2",
	rangeEn: "/explore?focus=unfolded&city=tulum&hood=aldea%20zama&dev=itza-selva-2",
	homeMxn: "/explore?focus=unfolded&city=tulum&hood=aldea%20zama&dev=muwan&units=mxn",
	homeNight: "/explore?focus=unfolded&city=tulum&hood=aldea%20zama&dev=muwan&t=21:00&date=2026-12-12",
	defaultHome: "/explore?city=tulum&hood=aldea%20zama&dev=muwan",
	defaultRegion: "/explore",
};

const fetchText = async (route) => {
	const response = await fetch(`${base}${route}`, { headers: { accept: "text/html" } });
	return { status: response.status, headers: Object.fromEntries(response.headers), html: await response.text() };
};

const stripTags = (value) => value.replace(/<script[\s\S]*?<\/script>/g, " ").replace(/<style[\s\S]*?<\/style>/g, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const panelSlice = (html) => {
	const start = html.indexOf('data-focus-panel');
	if (start < 0) return "";
	const rail = html.indexOf('<aside class="cw__rail"', start);
	if (rail >= 0) return html.slice(start, rail);
	const credit = html.indexOf('<p class="cf__credit"', start);
	if (credit >= 0) return html.slice(start, credit);
	return html.slice(start, start + 30000);
};
const workspacePayload = (html) => {
	const match = html.match(/<script type="application\/json" data-workspace-data[^>]*>([\s\S]*?)<\/script>/);
	if (!match) return null;
	return JSON.parse(match[1]);
};

const routeExpectations = {
	region: {
		depth: "region",
		must: ["The coast", "The coast", "USD 176,601", "170 of 286 listings priced", "Excludes 13 No price published · 103 Price withdrawn", "Price lists through 4 Dec 2026", "FX snapshot 14 Dec 2026 11:15 UTC", "1 USD = 19.8474 MXN", "not a market index", "no trends", "City entry points", "Tulum", "USD 167,551"],
		mustNot: ["units", "discount", "appreciation", "trend up"],
	},
	city: {
		depth: "city",
		must: ["Tulum", "USD 167,551", "66 of 145 listings priced", "Excludes 7 No price published · 72 Price withdrawn", "Price lists through 25 Nov 2026", "Neighbourhoods", "Aldea Zama", "USD 230,607", "10/22 priced", "Holistika", "not a market index", "no trends"],
		mustNot: ["units", "discount", "appreciation"],
	},
	hood: {
		depth: "neighbourhood",
		must: ["Aldea Zama", "USD 230,607", "10 of 22 listings priced", "Excludes 12 Price withdrawn", "Price lists through 19 Nov 2026", "First listing · ordered", "Urbano", "Ordered listings", "22", "Approximate area", "Location precision unknown", "no verified rooftop point", "not a market index"],
		mustNot: ["units", "discount", "appreciation", "selected"],
	},
	home: {
		depth: "home",
		must: ["Muwan", "USD 145,485", "1 listing · starting ask", "-36.9%", "below neighbourhood median", "10/22 priced", "n = 10 (22 total)", "Median of 10 priced listings among 22 published listings", "Price list 17 Sept 2026 · MXN 2,887,500", "Approximate area: Aldea Zama", "Location precision unknown", "no verified rooftop point", "Ordered listings", "not a market index", "one-observation flag not applicable", "Type Condo", "1–2", "312 ft²", "Ready now"],
		mustNot: ["From USD 145,485", "units", "discount", "appreciation"],
	},
	homeEs: {
		depth: "home",
		must: ["Muwan", "Precio solicitado", "por debajo de la mediana de la colonia", "Precisión de ubicación desconocida", "sin techo verificado", "Lista de precios 17 sep 2026 · MXN 2,887,500", "no es un índice de mercado", "sin tendencias", "no aplica alerta de una sola observación"],
		mustNot: ["Discount", "descuento", "apreciación"],
	},
	rangeEs: {
		depth: "home",
		must: ["Itza Selva 2", "Desde MXN 5,259,561", "por encima de la mediana de la colonia", "Precio solicitado", "Lista de precios 14 abr 2026 · USD 265,000–395,000", "no es un índice de mercado"],
		mustNot: ["From"],
	},
	rangeEn: {
		depth: "home",
		must: ["Itza Selva 2", "From USD 265,000", "above neighbourhood median", "Price list 14 Apr 2026 · USD 265,000–395,000", "not a market index"],
		mustNot: ["Desde"],
	},
	homeMxn: {
		depth: "home",
		must: ["Muwan", "MXN · published starting asks", "MXN 2,887,500", "MXN 9,923,700", "-36.9%", "below neighbourhood median"],
		mustNot: ["USD · published starting asks", "units"],
	},
	homeNight: {
		depth: "home",
		must: ["Muwan", "USD 145,485", "-36.9%"],
		mustNot: [],
	},
};

const http = await (async () => {
	for (const [key, route] of Object.entries(routes)) {
		const { status, headers, html } = await fetchText(route);
		record(`http.status.${key}`, "200 HTML", `${status} ${headers["content-type"]}`, status === 200 && /text\/html/.test(headers["content-type"] ?? ""), route);
		if (key.startsWith("default")) continue;
		const expect = routeExpectations[key];
		const panel = panelSlice(html);
		const text = stripTags(panel);
		const missing = expect.must.filter((needle) => !text.includes(needle));
		record(`http.ssr-text.${key}`, expect.must, { missing }, missing.length === 0, route);
		const forbidden = expect.mustNot.filter((needle) => text.includes(needle));
		record(`http.forbidden-text.${key}`, expect.mustNot, { forbidden }, forbidden.length === 0, route);
		record(`http.focus-panel.${key}`, `data-focus-depth="${expect.depth}" + scoped CSS`, { hasPanel: panel.includes("data-focus-panel"), depth: panel.match(/data-focus-depth="([^"]+)"/)?.[1], focusCss: html.includes("html[data-design=\"atlas\"] .cf__sheet") }, panel.includes("data-focus-panel") && panel.includes(`data-focus-depth="${expect.depth}"`) && html.includes('html[data-design="atlas"] .cf__sheet'), route);
		const payload = workspacePayload(html);
		if (key === "region") {
			record(`http.payload-focus.${key}`, "region route has no workspace payload; compact extension is omitted where not needed", { hasWorkspacePayload: Boolean(payload), regionPanel: html.includes('data-focus-depth="region"') }, payload === null && html.includes('data-focus-depth="region"'), route);
		} else {
			const units = key === "homeEs" || key === "homeMxn" || key === "rangeEs" ? "MXN" : "USD";
			const locale = key.endsWith("Es") ? "es" : "en";
			const expectedPopulationKey = locale === "es" && units === "MXN" ? "focus-v1-c489563f-286" : locale === "en" && units === "MXN" ? "focus-v1-05b38a68-286" : "focus-v1-6f8b1175-286";
			record(`http.payload-focus.${key}`, "workspace payload carries compact focus object only on flag route, with the locale/unit population key", { keys: payload ? Object.keys(payload).filter((k) => k === "focus") : null, focusKeys: payload?.focus ? Object.keys(payload.focus).sort() : null, populationKey: payload?.focus?.populationKey ?? null, currency: payload?.focus?.currency ?? null }, Boolean(payload?.focus) && payload.focus.metric === "published-starting-ask" && payload.focus.populationKey === expectedPopulationKey && payload.focus.currency === units, route);
		}
		const canonical = html.match(/<link rel="canonical" href="([^"]+)"/i)?.[1] ?? "";
		record(`http.canonical.${key}`, "canonical never contains focus experiment query", canonical, !canonical.includes("focus=") && !canonical.includes("unfolded"), route);
		const panelExploreHrefs = [...panel.matchAll(/href="([^"]*\/explore[^"]*)"/g)].map((m) => m[1].replaceAll("&amp;", "&"));
		record(`http.flag-retained-links.${key}`, "every /explore link inside the focus panel carries focus=unfolded", { count: panelExploreHrefs.length, sample: panelExploreHrefs.slice(0, 4) }, panelExploreHrefs.length > 0 && panelExploreHrefs.every((href) => href.includes("focus=unfolded")), route);
		const langHref = html.match(/<a class="ca-lang" href="([^"]+)"/)?.[1]?.replaceAll("&amp;", "&") ?? "";
		record(`http.flag-retained-language.${key}`, "language switch keeps the whitelisted experiment query on same page", langHref, langHref.includes("focus=unfolded"), route);
		const unitsHrefs = [...html.matchAll(/class="ca-units"[\s\S]*?<\/div>/g)][0]?.[0] ?? "";
		record(`http.flag-retained-currency.${key}`, "currency switch keeps the whitelisted experiment query", unitsHrefs.match(/href="([^"]+)"/)?.[1] ?? "", unitsHrefs.includes("focus=unfolded"), route);
	}
	// Default route must be untouched: no focus markup/CSS/payload/query.
	const before = (await import("node:fs")).readFileSync(path.resolve("docs/evidence/atlas-world-focus/P03/control/before-explore_city_tulum_hood_aldea_zama_dev_muwan.html"), "utf8");
	const beforeKeys = Object.keys(workspacePayload(before));
	for (const key of ["defaultHome", "defaultRegion"]) {
		const route = routes[key];
		const { status, html } = await fetchText(route);
		const payload = workspacePayload(html);
		const keys = payload ? Object.keys(payload) : [];
		const focusMarkers = ["data-focus-panel", "data-focus-unfolded", "cf__sheet", "focus=unfolded", "focus-unfolded", "focusExperiment"].filter((marker) => html.includes(marker));
		record(`http.default-route.${key}`, "200, no focus markup/CSS/payload, original workspace payload keys", { status, focusMarkers, keys: key === "defaultHome" ? keys : undefined, keysMatchBaseline: key === "defaultHome" ? JSON.stringify(keys) === JSON.stringify(beforeKeys) : "region has no workspace payload", regionEntry: key === "defaultRegion" ? html.includes('class="atlas-entry"') : undefined }, status === 200 && focusMarkers.length === 0 && (key !== "defaultHome" || JSON.stringify(keys) === JSON.stringify(beforeKeys)) && (key !== "defaultRegion" || html.includes('class="atlas-entry"')), route);
	}
})();

// ---- browser checks ----------------------------------------------------------------------
const browser = await chromium.launch({
	headless: false,
	args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--disable-gpu-watchdog"],
});
const failedRequests = [];
const newContext = async ({ js = true, width = 1440, height = 900, dpr = 1, mobile = false, locale = "en-US", routeDelay = 0 } = {}) => {
	const context = await browser.newContext({
		viewport: { width, height },
		deviceScaleFactor: dpr,
		isMobile: mobile,
		hasTouch: mobile,
		locale,
		timezoneId: "America/Cancun",
		javaScriptEnabled: js,
	});
	if (routeDelay > 0) {
		await context.route("**/_image**", async (route) => {
			await new Promise((resolve) => setTimeout(resolve, routeDelay));
			await route.continue();
		});
	}
	const page = await context.newPage();
	page.setDefaultTimeout(400000);
	page.on("requestfailed", (request) => failedRequests.push({ url: request.url(), failure: request.failure()?.errorText }));
	page.on("response", (response) => { if (response.status() >= 400) failedRequests.push({ url: response.url(), status: response.status() }); });
	return { context, page };
};

const visible = (el) => Boolean(el) && getComputedStyle(el).display !== "none" && getComputedStyle(el).visibility !== "hidden" && el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height > 0;

try {
	// SSR without JavaScript: all four depths, EN/ES, desktop/phone, headings and overflow.
	for (const [key, route] of Object.entries(routes)) {
		if (key.startsWith("default")) continue;
		for (const viewport of [{ name: "desktop", width: 1440, height: 900, dpr: 1, mobile: false }, { name: "phone", width: 390, height: 844, dpr: 2, mobile: true }]) {
			const { context, page } = await newContext({ js: false, ...viewport, locale: key.endsWith("Es") ? "es-MX" : "en-US" });
			await page.goto(`${base}${route}`, { waitUntil: "domcontentloaded" });
			const observed = await page.evaluate(() => {
				const panel = document.querySelector("[data-focus-panel]");
				const text = panel?.innerText?.replace(/\s+/g, " ").trim() ?? "";
				const h1s = [...document.querySelectorAll("h1")].filter((el) => {
					const style = getComputedStyle(el);
					const rect = el.getBoundingClientRect();
					return style.display !== "none" && style.visibility !== "hidden" && rect.width > 0 && rect.height > 0;
				});
				const roleList = panel ? panel.querySelectorAll("[role=list], ol, ul").length : 0;
				const mapNoscript = document.querySelector(".ca-map__noscript");
				const mapNoscriptVisible = Boolean(mapNoscript) && getComputedStyle(mapNoscript).display !== "none" && mapNoscript.getBoundingClientRect().width > 0;
				const links = panel ? [...panel.querySelectorAll("a")].map((a) => ({ href: a.getAttribute("href") ?? "", text: a.textContent?.trim().slice(0, 80) ?? "" })) : [];
				return {
					mapNoscriptVisible,
					depth: panel?.getAttribute("data-focus-depth") ?? null,
					text: text.slice(0, 2600),
					h1Count: h1s.length,
					h1: h1s[0]?.textContent?.trim() ?? "",
					roleList,
					linkCount: links.length,
					badLinks: links.filter((link) => link.href.includes("/explore") && !link.href.includes("focus=unfolded")).slice(0, 5),
					overflowX: document.documentElement.scrollWidth > innerWidth + 1,
					scrollWidth: document.documentElement.scrollWidth,
					innerWidth,
				};
			});
			const expect = routeExpectations[key];
			const haystack = observed.text.toLowerCase();
			const missing = expect.must.filter((needle) => !haystack.includes(needle.toLowerCase()));
			record(`browser.nojs.${key}.${viewport.name}`, "SSR readable without JS; one visible H1; lists/links; exact labels; no overflow; map noscript fallback hidden", { depth: observed.depth, h1Count: observed.h1Count, h1: observed.h1, missing, badLinks: observed.badLinks, overflowX: observed.overflowX, scrollWidth: observed.scrollWidth, innerWidth: observed.innerWidth, linkCount: observed.linkCount, roleList: observed.roleList, mapNoscriptVisible: observed.mapNoscriptVisible }, observed.depth === expect.depth && observed.h1Count === 1 && missing.length === 0 && observed.badLinks.length === 0 && !observed.overflowX && observed.roleList > 0 && observed.linkCount > 0 && !observed.mapNoscriptVisible, route);
			await context.close();
		}
	}

	// No-JS direct URL traversal and back/forward with the flag retained across every link.
	{
		const { context, page } = await newContext({ js: false, width: 1440, height: 900 });
		await page.goto(`${base}${routes.region}`, { waitUntil: "domcontentloaded" });
		const depths = [];
		const snapshot = async () => page.evaluate(() => ({ depth: document.querySelector("[data-focus-panel]")?.getAttribute("data-focus-depth"), url: location.pathname + location.search }));
		depths.push(await snapshot());
		await page.locator('[data-focus-panel] a.cf__entry-link', { hasText: "Tulum" }).first().click();
		await page.waitForLoadState("domcontentloaded");
		depths.push(await snapshot());
		await page.locator('[data-focus-panel] a.cf__entry-link', { hasText: "Aldea Zama" }).first().click();
		await page.waitForLoadState("domcontentloaded");
		depths.push(await snapshot());
		const muwan = page.locator('[data-focus-panel] a[href*="dev=muwan"]').first();
		await muwan.scrollIntoViewIfNeeded();
		await muwan.click();
		await page.waitForLoadState("domcontentloaded");
		depths.push(await snapshot());
		await page.goBack({ waitUntil: "domcontentloaded" });
		depths.push(await snapshot());
		await page.goBack({ waitUntil: "domcontentloaded" });
		depths.push(await snapshot());
		await page.goBack({ waitUntil: "domcontentloaded" });
		depths.push(await snapshot());
		const expectedDepths = ["region", "city", "neighbourhood", "home", "neighbourhood", "city", "region"];
		record("browser.direct-urls-and-history", "region->city->neighbourhood->home and 3 back steps keep depth and focus=unfolded", depths, depths.map((entry) => entry.depth).join(">") === expectedDepths.join(">") && depths.every((entry) => entry.url.includes("focus=unfolded")), routes.region);
		await context.close();
	}

	// Keyboard and ARIA on home desktop.
	{
		const { context, page } = await newContext({ js: true, width: 1440, height: 900 });
		await page.goto(`${base}${routes.home}`, { waitUntil: "domcontentloaded" });
		await page.waitForSelector("[data-focus-panel]", { timeout: 120000 });
		const focusOrder = [];
		for (let index = 0; index < 28 && focusOrder.length < 8; index += 1) {
			await page.keyboard.press("Tab");
			const item = await page.evaluate(() => {
				const active = document.activeElement;
				if (!active || !active.closest("[data-focus-panel]")) return null;
				const style = getComputedStyle(active);
				return {
					tag: active.tagName,
					text: active.textContent?.trim().replace(/\s+/g, " ").slice(0, 60),
					href: active.getAttribute("href") ?? null,
					outlineWidth: style.outlineWidth,
					outlineStyle: style.outlineStyle,
					rect: { w: Math.round(active.getBoundingClientRect().width), h: Math.round(active.getBoundingClientRect().height) },
				};
			});
			if (item) focusOrder.push(item);
		}
		const aria = await page.evaluate(() => {
			const panel = document.querySelector("[data-focus-panel]");
			return {
				currentCrumb: panel?.querySelector('[aria-current="location"]')?.textContent?.trim() ?? null,
				currentHome: panel?.querySelector('.cf__home-link[aria-current="true"]')?.textContent?.trim().replace(/\s+/g, " ") ?? null,
				lists: panel?.querySelectorAll("ol, ul, [role=list]").length ?? 0,
				headings: [...panel.querySelectorAll("h1,h2")].map((h) => `${h.tagName}:${h.textContent?.trim()}`),
			};
		});
		const pass = focusOrder.length >= 4 && focusOrder.every((entry) => entry.outlineStyle !== "none" && parseFloat(entry.outlineWidth) > 0) && aria.currentCrumb === "Muwan" && (aria.currentHome ?? "").includes("Muwan") && aria.lists > 0;
		record("browser.keyboard-and-aria", "Tab reaches focus-panel links with visible outline; aria-current and semantic lists present", { focusOrder, aria }, pass, routes.home);
		const retained = await page.evaluate(() => {
			const shown = (el) => Boolean(el) && getComputedStyle(el).display !== "none" && getComputedStyle(el).visibility !== "hidden" && el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height > 0;
			const map = document.querySelector("[data-workspace] [data-map]");
			const overview = document.querySelector("[data-workspace] [data-overview]");
			const attrib = document.querySelector("[data-workspace] .ca-map__attrib");
			const rail = document.querySelector(".cw__rail");
			const context = document.querySelector(".cw__context");
			return {
				workspace: Boolean(document.querySelector("[data-workspace][data-focus-unfolded]")),
				mapPresent: Boolean(map),
				mapVisible: shown(map),
				mapCanvas: Boolean(map?.querySelector("canvas")),
				mapReady: map?.dataset.atlasReady ?? null,
				mapLive: map?.dataset.atlasLive ?? null,
				overviewVisible: shown(overview),
				overviewText: overview?.textContent?.trim() ?? null,
				attributionVisible: shown(attrib),
				attributionText: attrib?.textContent?.replace(/\s+/g, " ").trim().slice(0, 120) ?? null,
				railHidden: Boolean(rail) && getComputedStyle(rail).display === "none",
				contextHidden: Boolean(context) && getComputedStyle(context).display === "none",
				workspacePayloadPresent: Boolean(document.querySelector("[data-workspace-data]")),
			};
		});
		record("browser.existing-map-and-controls", "focus route keeps existing workspace map, overview control, attribution and compact payload; old dock hidden by focus CSS", { ...retained, workspacePayload: retained.workspacePayloadPresent }, retained.workspace && retained.mapPresent && retained.mapVisible && retained.mapCanvas && retained.overviewVisible && retained.overviewText === "City overview" && retained.attributionVisible && retained.railHidden && retained.contextHidden && retained.workspacePayloadPresent, routes.home);
		const overlayDisplays = await page.evaluate(() => {
			const names = [".cw__places-card", ".cw__poi-card", ".cw__hood-preview", ".cw__tray", ".cw__bloom", "[data-places-open]"];
			const result = {};
			for (const name of names) {
				const el = document.querySelector(name);
				if (!el) { result[name] = "absent"; continue; }
				el.hidden = false;
				result[name] = getComputedStyle(el).display;
			}
			return result;
		});
		record("browser.focus-hides-old-overlays", "focus CSS hides old workspace cards, bloom labels, places button and tray even if workspace JS removes their hidden attribute", overlayDisplays, Object.values(overlayDisplays).every((value) => value === "none" || value === "absent"), routes.home);
		await context.close();
	}

	// Phone touch targets (44px) and overflow stress cases.
	{
		const cases = [
			{ id: "phone-390-home", route: routes.home, width: 390, height: 844, mobile: true, locale: "en-US", textZoom: false },
			{ id: "phone-390-hood", route: routes.hood, width: 390, height: 844, mobile: true, locale: "en-US", textZoom: false },
			{ id: "phone-390-city", route: routes.city, width: 390, height: 844, mobile: true, locale: "en-US", textZoom: false },
			{ id: "phone-320-home", route: routes.home, width: 320, height: 568, mobile: true, locale: "en-US", textZoom: false },
			{ id: "phone-320-range-es", route: routes.rangeEs, width: 320, height: 568, mobile: true, locale: "es-MX", textZoom: false },
			{ id: "phone-390-200pct-home", route: routes.home, width: 390, height: 844, mobile: true, locale: "en-US", textZoom: true },
			{ id: "phone-390-200pct-range-es", route: routes.rangeEs, width: 390, height: 844, mobile: true, locale: "es-MX", textZoom: true },
		];
		for (const testCase of cases) {
			// Playwright cannot inject a style tag into a JavaScript-disabled document; the
			// SSR/no-JS matrix is covered above, while these two cases measure CSS at 200%.
			const { context, page } = await newContext({ js: Boolean(testCase.textZoom), width: testCase.width, height: testCase.height, dpr: 2, mobile: testCase.mobile, locale: testCase.locale });
			await page.goto(`${base}${testCase.route}`, { waitUntil: "domcontentloaded" });
			if (testCase.textZoom) await page.addStyleTag({ content: "html { font-size: 200% !important; }" });
			const observed = await page.evaluate(() => {
				const panel = document.querySelector("[data-focus-panel]");
				const sheet = panel?.querySelector(".cf__sheet");
				const targets = panel
					? [...panel.querySelectorAll("a, button, summary")].filter((el) => {
							const style = getComputedStyle(el);
							const rect = el.getBoundingClientRect();
							return style.display !== "none" && style.visibility !== "hidden" && rect.width > 2 && rect.height > 2 && !el.classList.contains("cf__skip");
						}).map((el) => ({ text: el.textContent?.trim().replace(/\s+/g, " ").slice(0, 40), h: Math.round(el.getBoundingClientRect().height * 10) / 10, w: Math.round(el.getBoundingClientRect().width * 10) / 10 }))
					: [];
				return {
					overflowX: document.documentElement.scrollWidth > innerWidth + 1,
					scrollWidth: document.documentElement.scrollWidth,
					innerWidth,
					panelOverflowX: panel ? panel.scrollWidth > panel.clientWidth + 1 : null,
					sheetOverflowX: sheet ? sheet.scrollWidth > sheet.clientWidth + 1 : null,
					sheetWidths: sheet ? { scrollWidth: sheet.scrollWidth, clientWidth: sheet.clientWidth } : null,
					sheet: sheet ? (() => { const r = sheet.getBoundingClientRect(); return { top: Math.round(r.top), height: Math.round(r.height), scrollHeight: sheet.scrollHeight, clientHeight: sheet.clientHeight }; })() : null,
					tooSmall: targets.filter((target) => target.h < 43.5),
					targetCount: targets.length,
					h1: [...panel.querySelectorAll("h1")].filter((h) => getComputedStyle(h).display !== "none").length,
				};
			});
			record(`browser.stress.${testCase.id}`, "no horizontal overflow (document/panel/sheet); 44px touch targets; readable content", { overflowX: observed.overflowX, panelOverflowX: observed.panelOverflowX, sheetOverflowX: observed.sheetOverflowX, sheetWidths: observed.sheetWidths, sheet: observed.sheet, tooSmall: observed.tooSmall.slice(0, 6), targetCount: observed.targetCount }, !observed.overflowX && !observed.panelOverflowX && !observed.sheetOverflowX && observed.tooSmall.length === 0 && observed.targetCount > 0, testCase.route);
			if (testCase.textZoom || testCase.width === 320) {
				await page.screenshot({ path: path.join(out, `${testCase.id}.jpg`), type: "jpeg", quality: 88, timeout: 120000 });
			}
			await context.close();
		}
	}

	// Photo delay: reserved dimensions stay stable, price never pairs with the previous photo.
	{
		const { context, page } = await newContext({ js: false, width: 1440, height: 900, routeDelay: 2600 });
		await page.goto(`${base}${routes.home}`, { waitUntil: "domcontentloaded" });
		const before = await page.evaluate(() => {
			const panel = document.querySelector("[data-focus-panel]");
			const photo = panel?.querySelector(".cf__photo--home")?.getBoundingClientRect();
			const img = panel?.querySelector(".cf__photo--home img");
			return { title: panel?.querySelector("h1")?.textContent?.trim(), price: panel?.querySelector(".cf__price")?.textContent?.trim().replace(/\s+/g, " "), photo: photo ? { w: Math.round(photo.width), h: Math.round(photo.height), top: Math.round(photo.top) } : null, imgComplete: img?.complete ?? false, imgSrc: img?.getAttribute("src") ?? null };
		});
		await page.waitForTimeout(3600);
		const after = await page.evaluate(() => {
			const panel = document.querySelector("[data-focus-panel]");
			const photo = panel?.querySelector(".cf__photo--home")?.getBoundingClientRect();
			const img = panel?.querySelector(".cf__photo--home img");
			return { title: panel?.querySelector("h1")?.textContent?.trim(), price: panel?.querySelector(".cf__price")?.textContent?.trim().replace(/\s+/g, " "), photo: photo ? { w: Math.round(photo.width), h: Math.round(photo.height), top: Math.round(photo.top) } : null, imgComplete: img?.complete ?? false, naturalWidth: img?.naturalWidth ?? 0, imgSrc: img?.getAttribute("src") ?? null };
		});
		const stable = before.photo && after.photo && before.photo.w === after.photo.w && before.photo.h === after.photo.h && before.photo.top === after.photo.top;
		record("browser.photo-delay.reserved-and-stable", "Muwan photo box reserved and unchanged before/after a 2.6 s delayed image", { before, after, stable }, before.title === "Muwan" && before.price?.includes("USD 145,485") && after.title === "Muwan" && stable && after.imgComplete && after.naturalWidth > 0, routes.home);
		// Fresh navigation to another home while images are delayed: new price, new reserved photo, no previous photo in DOM.
		await page.goto(`${base}${routes.rangeEn}`, { waitUntil: "domcontentloaded" });
		const nextBefore = await page.evaluate(() => {
			const panel = document.querySelector("[data-focus-panel]");
			const photo = panel?.querySelector(".cf__photo--home")?.getBoundingClientRect();
			return { title: panel?.querySelector("h1")?.textContent?.trim(), text: panel?.innerText?.replace(/\s+/g, " ").slice(0, 500), photo: photo ? { w: Math.round(photo.width), h: Math.round(photo.height) } : null, imgCount: panel?.querySelectorAll(".cf__photo--home img").length ?? 0 };
		});
		await page.waitForTimeout(3600);
		const nextAfter = await page.evaluate(() => {
			const panel = document.querySelector("[data-focus-panel]");
			const img = panel?.querySelector(".cf__photo--home img");
			return { title: panel?.querySelector("h1")?.textContent?.trim(), price: panel?.querySelector(".cf__price")?.textContent?.trim().replace(/\s+/g, " "), imgComplete: img?.complete ?? false, naturalWidth: img?.naturalWidth ?? 0, imgCount: panel?.querySelectorAll(".cf__photo--home img").length ?? 0 };
		});
		record("browser.photo-delay.next-home", "direct URL to another home shows its own price/placeholder; no previous photo under new price", { nextBefore: { title: nextBefore.title, photo: nextBefore.photo, imgCount: nextBefore.imgCount }, nextAfter }, nextBefore.title === "Itza Selva 2" && /desde|from/i.test(nextBefore.text) && !nextBefore.text.includes("Muwan USD 145,485") && nextBefore.photo && nextBefore.photo.w > 0 && nextAfter.title === "Itza Selva 2" && /From USD 265,000/.test(nextAfter.price ?? "") && nextAfter.imgCount <= 1, routes.rangeEn);
		await context.close();
	}

	// Default route in a browser: old workspace visible, no focus layer, no focus requests.
	{
		const { context, page } = await newContext({ js: true, width: 1440, height: 900 });
		const requests = [];
		page.on("request", (request) => requests.push(request.url()));
		await page.goto(`${base}${routes.defaultHome}`, { waitUntil: "domcontentloaded" });
		await page.waitForTimeout(1500);
		const observed = await page.evaluate(() => {
			const styleText = [...document.querySelectorAll("style")].map((s) => s.textContent ?? "").join("\n");
			const rail = document.querySelector(".cw__rail");
			const context = document.querySelector(".cw__context");
			return {
				hasFocusPanel: Boolean(document.querySelector("[data-focus-panel]")),
				hasFocusAttr: Boolean(document.querySelector("[data-focus-unfolded]")),
				hasFocusCss: styleText.includes(".cf__sheet") || styleText.includes("focus-unfolded"),
				railVisible: Boolean(rail) && getComputedStyle(rail).display !== "none" && rail.getBoundingClientRect().width > 0,
				contextVisible: Boolean(context) && getComputedStyle(context).display !== "none" && context.getBoundingClientRect().width > 0,
				payloadHasFocus: Boolean(JSON.parse(document.querySelector("[data-workspace-data]")?.textContent ?? "{}").focus),
				h1: [...document.querySelectorAll("h1")].filter((h) => getComputedStyle(h).display !== "none" && h.getBoundingClientRect().width > 0).map((h) => h.textContent?.trim()),
				url: location.pathname + location.search,
			};
		});
		record("browser.default-route", "default route keeps existing workspace, no focus markup/CSS/payload/requests", { ...observed, focusRequests: requests.filter((url) => /focus|cf__/i.test(url)) }, !observed.hasFocusPanel && !observed.hasFocusAttr && !observed.hasFocusCss && observed.railVisible && observed.contextVisible && !observed.payloadHasFocus && observed.h1.includes("Tulum") && requests.every((url) => !/focus|cf__/i.test(url)), routes.defaultHome);
		await context.close();
	}
} finally {
	await browser.close();
}

const browserVersion = browser.version();
const failed = results.filter((result) => result.status !== "PASS");
const payload = {
	schema: "atlas-world-focus/P03/verify/1",
	generatedUtc: new Date().toISOString(),
	base,
	browserVersion,
	results,
	failedRequests: failedRequests.slice(0, 50),
	summary: { total: results.length, passed: results.length - failed.length, failed: failed.length },
};
writeFileSync(path.join(out, "verify.json"), `${JSON.stringify(payload, null, 2)}\n`);
console.log(`verify-atlas-focus-p03: ${payload.summary.passed}/${payload.summary.total} passed, ${payload.summary.failed} failed`);
process.exitCode = failed.length ? 1 : 0;
