/**
 * Atlas acceptance run: screenshots and structural checks for every page type, in both
 * locales, at 1440 and 390 px.
 *
 *   cd /home/admin/shot && node /home/admin/hp-atlas/scripts/verify-atlas.mjs [baseUrl]
 *
 * Writes JPEGs and report.json to /home/admin/hp-atlas/shots/ and prints the checks.
 * It never opens an image: the checks are DOM, layout and performance measurements.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";

// Playwright lives in the operator's /home/admin/shot install, not in this repo.
const require = createRequire("/home/admin/shot/");
const { chromium } = require("playwright");

const base = process.argv[2] ?? "http://127.0.0.1:4335";
const out = "/home/admin/hp-atlas/shots";
mkdirSync(out, { recursive: true });

const pages = [
	{ name: "home", path: "/", map: true },
	{ name: "listings", path: "/listings", map: true },
	{ name: "listing-fresh", path: "/listings/kolmena", map: true, states: ["fresh"] },
	{ name: "listing-stale", path: "/listings/xkaa-tulum", map: true, states: ["stale"] },
	{ name: "listing-expired", path: "/listings/yuum-lum", map: true, states: ["expired"] },
	{ name: "listing-unknown", path: "/listings/vibbe", map: true, states: ["unknown"] },
	{ name: "towns", path: "/towns" },
	{ name: "town", path: "/towns/playa-del-carmen", map: true },
	{ name: "town-small", path: "/towns/tulum", map: true },
	{ name: "pulse", path: "/pulse" },
	{ name: "method", path: "/method" },
	{ name: "not-found", path: "/nope", status: 404 },
];

const viewports = [
	{ name: "desktop", width: 1440, height: 900 },
	{ name: "phone", width: 390, height: 844 },
];

const FORBIDDEN = [
	{ label: "appreciation", re: /appreciat/i },
	{ label: "pdf", re: /\.pdf\b/i },
	{ label: "drive.google", re: /drive\.google/i },
	{ label: "best", re: /\bbest\b/i },
];

const browser = await chromium.launch({ args: ["--disable-gpu", "--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--no-sandbox"] });
const report = { base, at: new Date().toISOString(), runs: [] };

for (const page of pages) {
	for (const locale of ["en", "es"]) {
		const path = locale === "es" ? (page.path === "/" ? "/es" : `/es${page.path}`) : page.path;
		for (const viewport of viewports) {
			const context = await browser.newContext({
				viewport: { width: viewport.width, height: viewport.height },
				deviceScaleFactor: 1,
				reducedMotion: "no-preference",
			});
			const tab = await context.newPage();
			const errors = [];
			tab.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
			tab.on("console", (message) => {
				if (message.type() === "error") errors.push(`console: ${message.text()}`);
			});
			await tab.addInitScript(() => {
				window.__cls = 0;
				window.__shifts = [];
				new PerformanceObserver((list) => {
					for (const entry of list.getEntries()) {
						if (!entry.hadRecentInput) {
							window.__cls += entry.value;
							window.__shifts.push({
								value: Math.round(entry.value * 10000) / 10000,
								t: Math.round(entry.startTime),
								sources: (entry.sources || []).map((source) => ({
									node: source.node ? `${source.node.tagName}.${String(source.node.className || "").slice(0, 70)}` : null,
									prev: source.previousRect ? `${Math.round(source.previousRect.y)}:${Math.round(source.previousRect.height)}` : null,
									cur: source.currentRect ? `${Math.round(source.currentRect.y)}:${Math.round(source.currentRect.height)}` : null,
								})),
							});
						}
					}
				}).observe({ type: "layout-shift", buffered: true });
				window.__lcp = null;
				new PerformanceObserver((list) => {
					const entries = list.getEntries();
					const last = entries[entries.length - 1];
					if (last) window.__lcp = { time: Math.round(last.startTime), size: last.size, url: last.url, element: last.element ? last.element.tagName + (last.element.currentSrc ? ` ${last.element.currentSrc.slice(0, 120)}` : "") : null };
				}).observe({ type: "largest-contentful-paint", buffered: true });
			});

			const response = await tab.goto(`${base}${path}`, { waitUntil: "load", timeout: 60000 });
			const status = response?.status() ?? 0;
			await tab.waitForTimeout(3200);
			// Give a map near the viewport its chance to come live.
			if (page.map) {
				await tab.evaluate(() => {
					const map = document.querySelector("[data-map]");
					map?.scrollIntoView({ block: "center" });
				}).catch(() => {});
				await tab
					.waitForFunction(() => {
						const map = document.querySelector("[data-map]");
						return !map || map.classList.contains("is-live");
					}, null, { timeout: 12000 })
					.catch(() => {});
				await tab.waitForTimeout(900);
				await tab.evaluate(() => window.scrollTo(0, 0));
				await tab.waitForTimeout(400);
			}

			const metrics = await tab.evaluate(() => {
				const html = document.documentElement;
				const body = document.body;
				const h1s = [...document.querySelectorAll("h1")];
				const header = document.querySelector("header");
				const map = document.querySelector("[data-map]");
				const hero = document.querySelector(".ca-hero__media");
				const h1 = h1s[0];
				const styles = h1 ? getComputedStyle(h1) : null;
				const resources = performance.getEntriesByType("resource").map((entry) => ({
					name: entry.name,
					type: entry.initiatorType,
					transfer: entry.transferSize || 0,
					encoded: entry.encodedBodySize || 0,
				}));
				const nav = performance.getEntriesByType("navigation")[0];
				const priceStates = {};
				const currencies = { USD: 0, MXN: 0, other: 0, converted: 0 };
				for (const element of document.querySelectorAll("[data-price-state]")) {
					const state = element.getAttribute("data-price-state");
					priceStates[state] = (priceStates[state] ?? 0) + 1;
					if (element.getAttribute("data-price-converted") === "1") {
						currencies.converted += 1;
						const currency = element.getAttribute("data-price-currency");
						if (currency === "USD" || currency === "MXN") currencies[currency] += 1;
						else currencies.other += 1;
					}
				}
				const brokenImages = [...document.images].filter((image) => image.complete && image.naturalWidth === 0).map((image) => image.currentSrc.slice(0, 120));
				const text = body.innerText.toLowerCase();
				const mapState = map ? { live: map.classList.contains("is-live"), height: Math.round(map.getBoundingClientRect().height), canvas: Boolean(map.querySelector("canvas")), pois: Boolean(map.querySelector(".maplibregl-canvas")) } : null;
				return {
					title: document.title,
					lang: html.lang,
					design: html.dataset.design,
					alternates: document.querySelectorAll('link[rel="alternate"][hreflang]').length,
					overflowX: html.scrollWidth > window.innerWidth + 1,
					scrollWidth: html.scrollWidth,
					innerWidth: window.innerWidth,
					h1Count: h1s.length,
					h1Text: h1?.innerText?.slice(0, 120) ?? null,
					h1Size: styles ? Math.round(parseFloat(styles.fontSize)) : null,
					font: styles?.fontFamily ?? null,
					bodyFont: getComputedStyle(body).fontFamily,
					headerPosition: header ? getComputedStyle(header).position : null,
					heroHeight: hero ? Math.round(hero.getBoundingClientRect().height) : null,
					map: mapState,
					priceStates,
					currencies,
					brokenImages,
					text,
					cls: Math.round((window.__cls ?? 0) * 10000) / 10000,
					shifts: window.__shifts ?? [],
					lcp: window.__lcp,
					nav: nav ? { ttfb: Math.round(nav.responseStart), dom: Math.round(nav.domContentLoadedEventEnd), load: Math.round(nav.loadEventEnd) } : null,
					htmlBytes: nav ? (nav.transferSize || nav.encodedBodySize || 0) : 0,
					resources,
					docHeight: html.scrollHeight,
				};
			});

			// A 404 page logs its own document request as a console error; that is the check working.
			const relevantErrors = errors.filter((error) => !((page.status === 404) && /Failed to load resource: the server responded with a status of 404/.test(error)));
			const forbidden = FORBIDDEN.filter((rule) => rule.re.test(metrics.text)).map((rule) => rule.label);
			// A converted price must be in the locale's currency: en USD, es MXN.
			const langOk = metrics.lang === locale && metrics.design === "atlas" && (status === 404 || metrics.alternates === 2);
			const currencyOk = metrics.currencies.converted === 0 || (locale === "en" ? metrics.currencies.USD > 0 && metrics.currencies.MXN === 0 && metrics.currencies.other === 0 : metrics.currencies.MXN > 0 && metrics.currencies.USD === 0 && metrics.currencies.other === 0);
			const stateText = {
				expired: locale === "en" ? ["status unknown", "last seen"] : ["estado desconocido", "visto por última vez"],
				stale: locale === "en" ? ["price list"] : ["precio de lista"],
			};
			const stateTextOk = !page.states ? true : (page.states.includes("expired") ? stateText.expired.every((needle) => metrics.text.includes(needle)) : page.states.includes("stale") ? stateText.stale.every((needle) => metrics.text.includes(needle)) : true);
			const js = metrics.resources.filter((r) => /\.js(\?|$)/.test(r.name)).reduce((sum, r) => sum + r.transfer, 0);
			const css = metrics.resources.filter((r) => /\.css(\?|$)/.test(r.name)).reduce((sum, r) => sum + r.transfer, 0);
			const images = metrics.resources.filter((r) => r.type === "img" || /\/_image\?/.test(r.name)).reduce((sum, r) => sum + r.transfer, 0);
			const mapBytes = metrics.resources.filter((r) => r.name.includes("/atlas-map/") || r.name.includes("pmtiles")).reduce((sum, r) => sum + r.transfer, 0);
			const files = metrics.resources.length;

			const slug = `${page.name}-${locale}-${viewport.name}`;
			await tab.screenshot({ path: `${out}/${slug}-fold.jpg`, type: "jpeg", quality: 82 });
			await tab.screenshot({ path: `${out}/${slug}.jpg`, type: "jpeg", quality: 76, fullPage: true });

			const result = {
				page: page.name,
				locale,
				viewport: viewport.name,
				path,
				status,
				expectedStatus: page.status ?? 200,
				errors: relevantErrors,
				forbidden,
				overflowX: metrics.overflowX,
				h1Count: metrics.h1Count,
				h1Text: metrics.h1Text,
				h1Size: metrics.h1Size,
				font: metrics.font,
				headerPosition: metrics.headerPosition,
				heroHeight: metrics.heroHeight,
				map: metrics.map,
				priceStates: metrics.priceStates,
				currencies: metrics.currencies,
				currencyOk,
				langOk,
				stateTextOk,
				brokenImages: metrics.brokenImages,
				cls: metrics.cls,
				shifts: metrics.shifts,
				lcp: metrics.lcp,
				docHeight: metrics.docHeight,
				bytes: { html: metrics.htmlBytes, js, css, images, map: mapBytes, requests: files },
				shots: [`${out}/${slug}-fold.jpg`, `${out}/${slug}.jpg`],
			};
			report.runs.push(result);

			const flag = (ok) => (ok ? "ok" : "FAIL");
			const statusOk = status === (page.status ?? 200);
			const statesOk = !page.states || page.states.every((state) => (metrics.priceStates[state] ?? 0) > 0);
			const mapOk = !page.map || Boolean(metrics.map?.live);
			console.log(
				`${slug.padEnd(34)} ${flag(statusOk)} ${status}  h1:${flag(metrics.h1Count === 1)}${metrics.h1Count}  overflow:${flag(!metrics.overflowX)}  forbidden:${flag(forbidden.length === 0)}${forbidden.length ? `(${forbidden.join(",")})` : ""}  cls:${metrics.cls}  map:${flag(mapOk)}  states:${flag(statesOk && stateTextOk)}  fx:${flag(currencyOk)}  lang:${flag(langOk)}  err:${relevantErrors.length}  html:${Math.round(metrics.htmlBytes / 1024)}k js:${Math.round(js / 1024)}k css:${Math.round(css / 1024)}k img:${Math.round(images / 1024)}k map:${Math.round(mapBytes / 1024)}k`,
			);
			await context.close();
		}
	}
}

await browser.close();
writeFileSync(`${out}/report.json`, JSON.stringify(report, null, 1));
const failures = report.runs.filter((run) => run.status !== run.expectedStatus || run.h1Count !== 1 || run.overflowX || run.forbidden.length || run.errors.length || (run.map && !run.map.live));
console.log(`\n${report.runs.length} runs, ${failures.length} with failures`);
for (const failure of failures) console.log("FAIL", failure.page, failure.locale, failure.viewport, JSON.stringify({ status: failure.status, h1: failure.h1Count, overflow: failure.overflowX, forbidden: failure.forbidden, errors: failure.errors.slice(0, 2), map: failure.map }));
