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
					if (last) window.__lcp = { time: Math.round(last.startTime), size: last.size, url: last.url, element: last.element ? last.element.tagName + (last.element.currentSrc ? ` ${last.element.currentSrc.slice(0, 120)}` : "") : null, inWidget: Boolean(last.element?.closest?.("[data-tour-widget]")), text: last.element?.textContent?.slice(0, 90) ?? null };
				}).observe({ type: "largest-contentful-paint", buffered: true });
			});

			const response = await tab.goto(`${base}${path}`, { waitUntil: "load", timeout: 120000 });
			const status = response?.status() ?? 0;
			await tab.waitForTimeout(3200);

			// The first viewport, before any scrolling: where the title, price, kicker and
			// headline actually sit.
			const firstView = await tab.evaluate(() => {
				const rect = (element) => {
					if (!element) return null;
					const box = element.getBoundingClientRect();
					return { top: Math.round(box.top), bottom: Math.round(box.bottom), left: Math.round(box.left), right: Math.round(box.right), height: Math.round(box.height), width: Math.round(box.width) };
				};
				const source = document.querySelector(".ca-detail-source");
				const header = document.querySelector(".ca-head");
				return {
					h1: rect(document.querySelector("h1")),
					price: rect(document.querySelector("[data-detail-price]")),
					media: rect(document.querySelector(".ca-hero__media")),
					header: rect(header),
					eyebrow: rect(document.querySelector(".ca-hero__copy .ca-eyebrow") ?? document.querySelector(".ca-page-head .ca-eyebrow") ?? document.querySelector(".ca-eyebrow")),
					source: source ? { scrollWidth: source.scrollWidth, clientWidth: source.clientWidth } : null,
					heroAspect: document.querySelector("[data-hero]")?.dataset.heroAspect ?? null,
					map: rect(document.querySelector("[data-map]")),
					heroMedia: rect(document.querySelector(".ca-hero__media")),
					hudTitle: rect(document.querySelector(".ca-home__title")),
					title: document.title,
					wordmark: document.querySelector(".ca-wordmark")?.textContent?.replace(/\s+/g, " ").trim() ?? null,
					clientWidth: document.documentElement.clientWidth,
					innerWidth: window.innerWidth,
					headerRight: Math.round(header?.getBoundingClientRect().right ?? 0),
				};
			});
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
					}, null, { timeout: 30000 })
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
				const atlasMap = window.__atlasMap
					? {
							mode: window.__atlasMap.mode,
							fxFresh: window.__atlasMap.fxFresh,
							patterns: window.__atlasMap.patterns,
							fillPatterns: window.__atlasMap.fillPatterns,
							fields: window.__atlasMap.fields,
							masked: window.__atlasMap.masked,
							layers: window.__atlasMap.layers,
							camera: window.__atlasMap.camera(),
						}
					: null;
				const atlasBeams = window.__atlasBeams ?? null;
				const atlasTour = window.__atlasTour ?? null;
				const tourWidgetEl = document.querySelector("[data-tour-widget]");
				const mapMount = document.querySelector("[data-map-mount]");
				const maskImage = mapMount ? getComputedStyle(mapMount).maskImage : "none";
				const townEl = document.querySelector("[data-town-median]");
				const histEl = document.querySelector("[data-hist-total]");
				const perAreaLabels = [...document.querySelectorAll(".ca-fact .ca-mono, .ca-table th")].map((element) => element.textContent.trim()).filter((text) => /Price per|Precio por/.test(text));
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
					atlasMap,
					atlasBeams,
					atlasTour,
					tourWidgetSlug: tourWidgetEl?.dataset.tourSlug ?? null,
					tourPriceCurrency: document.querySelector("[data-tour-price-currency]")?.getAttribute("data-tour-price-currency") ?? null,
					tourPriceText: document.querySelector('[data-tour-field="price"]')?.textContent?.trim() ?? null,
					tourBeachSource: document.querySelector('[data-tour-row="beach"]')?.getAttribute("data-poi-source") ?? null,
					tourCenoteSource: document.querySelector('[data-tour-row="cenote"]')?.getAttribute("data-poi-source") ?? null,
					poiSource: document.querySelector("[data-poi-around]")?.getAttribute("data-poi-source") ?? null,
					legendChips: document.querySelectorAll(".ca-map__key").length,
					legendLine: document.querySelector(".ca-map__legend-line")?.textContent?.trim() ?? null,
					homeMask: /linear-gradient/.test(maskImage),
					textRaw: body.innerText,
					contrastFailures: (() => {
						const parse = (value) => {
							const match = /rgba?\(([^)]+)\)/.exec(value || "");
							if (!match) return null;
							const parts = match[1].split(",").map((part) => Number(part.trim()));
							return { r: parts[0] ?? 0, g: parts[1] ?? 0, b: parts[2] ?? 0, a: parts.length > 3 ? parts[3] : 1 };
						};
						const over = (fg, bg) => ({ r: fg.r * fg.a + bg.r * (1 - fg.a), g: fg.g * fg.a + bg.g * (1 - fg.a), b: fg.b * fg.a + bg.b * (1 - fg.a), a: 1 });
						const lum = (c) => {
							const f = (v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; };
							return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
						};
						const ratio = (a, b) => { const l1 = lum(a); const l2 = lum(b); return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05); };
						const failures = [];
						const elements = document.querySelectorAll("[data-map] h1, [data-map] p, [data-map] span, [data-map] a, [data-map] button, [data-map] strong, .ca-head--over a, .ca-head--over span, .ca-head--over summary");
						for (const element of elements) {
							const direct = [...element.childNodes].some((node) => node.nodeType === 3 && node.textContent.trim());
							if (!direct) continue;
							const box = element.getBoundingClientRect();
							if (box.width < 2 || box.height < 2) continue;
							const style = getComputedStyle(element);
							if (style.visibility === "hidden" || style.display === "none" || Number(style.opacity) === 0) continue;
							const fg = parse(style.color);
							if (!fg) continue;
							let node = element;
							let bg = null;
							while (node) {
								const candidate = parse(getComputedStyle(node).backgroundColor);
								if (candidate && candidate.a >= 0.99) { bg = candidate; break; }
								node = node.parentElement;
							}
							if (!bg) {
								if (element.closest(".ca-head--over")) bg = { r: 246, g: 241, b: 231, a: 1 };
								else { failures.push({ text: element.textContent.trim().slice(0, 28), reason: "no solid background" }); continue; }
							}
							const value = ratio(over(fg, bg), bg);
							const size = parseFloat(style.fontSize);
							const bold = Number(style.fontWeight) >= 700;
							const min = size >= 24 || (size >= 18.66 && bold) ? 3 : 4.5;
							if (value < min) failures.push({ text: element.textContent.trim().slice(0, 28), ratio: Math.round(value * 100) / 100, min, color: style.color });
						}
						return failures;
					})(),
					sourcePrices: [...document.querySelectorAll("[data-price-currency]")].map((element) => ({
						currency: element.getAttribute("data-price-currency"),
						converted: element.getAttribute("data-price-converted"),
						text: element.textContent.trim(),
					})),
					tourRowOverlap: [...document.querySelectorAll(".ca-tour__row:not(.is-empty)")].some((row) => {
						const label = row.children[0];
						const value = row.children[1];
						return Boolean(label && value && label.getBoundingClientRect().right > value.getBoundingClientRect().left + 1);
					}),
					town: townEl
						? { median: townEl.dataset.townMedian, priced: townEl.dataset.townPriced, missing: townEl.dataset.townMissing, units: townEl.dataset.units }
						: null,
					hist: histEl
						? { total: histEl.dataset.histTotal, bins: histEl.dataset.histBins, median: histEl.dataset.histMedian, p5: histEl.dataset.histP5, p95: histEl.dataset.histP95, under: histEl.dataset.histUnder, over: histEl.dataset.histOver }
						: null,
					mixGaps: [...document.querySelectorAll(".ca-mix__row")]
						.map((row) => {
							const label = row.querySelector(".ca-mix__label");
							const count = row.querySelector(".ca-mix__n");
							return label && count ? Math.round(count.getBoundingClientRect().left - label.getBoundingClientRect().right) : null;
						})
						.filter((gap) => gap !== null),
					perAreaLabels,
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

			// --- the review's items, each one a check ---
			const brandOk = firstView.title.includes("Costa Atlas") && firstView.wordmark === "Costa Atlas";
			const gutterOk = firstView.clientWidth === firstView.innerWidth && firstView.headerRight === firstView.innerWidth;
			const heroOk =
				page.name !== "home" ||
				Boolean(
					firstView.map &&
						firstView.map.top <= 1 &&
						firstView.map.height >= viewport.height - 2 &&
						firstView.h1 &&
						firstView.header &&
						firstView.h1.top >= firstView.header.bottom - 1 &&
						!firstView.heroMedia,
				);
			const listingOk =
				!page.name.startsWith("listing-") ||
				Boolean(
					firstView.h1 &&
						firstView.h1.top >= 0 &&
						firstView.h1.top < viewport.height &&
						firstView.price &&
						firstView.price.top < viewport.height &&
						(!firstView.source || firstView.source.scrollWidth <= firstView.source.clientWidth + 1) &&
						(!firstView.heroAspect || Number(firstView.heroAspect) < 1.9),
				);
			const heightsOk =
				!page.map ||
				Boolean(
					metrics.atlasMap &&
						metrics.atlasMap.layers.includes("heights-3d") &&
						(viewport.name === "phone" || metrics.atlasMap.layers.includes("heights-line")),
				);
			const fieldsOk =
				!page.map ||
				Boolean(
					metrics.atlasMap?.fields?.water === "#b9ded9" &&
						metrics.atlasMap?.fields?.vegetation === "#cfe0c2" &&
						Number(metrics.atlasMap?.fields?.extrusion) === 1 &&
						Boolean(metrics.atlasMap?.fields?.light),
				);
			const minZoom = page.name === "home" ? 13.5 : page.name.startsWith("listing-") ? 14.5 : page.name.startsWith("town") ? 13 : 8;
			const unpricedListing = Boolean(page.states?.some((state) => state === "expired" || state === "unknown"));
			const mapOk =
				!page.map ||
				Boolean(
					metrics.atlasMap &&
						metrics.atlasMap.patterns &&
						metrics.atlasMap.masked &&
						metrics.atlasMap.fillPatterns.earth === "dots-land" &&
						metrics.atlasMap.fillPatterns.water === "dots-sea" &&
						metrics.atlasMap.camera.pitch >= 50 &&
						metrics.atlasMap.camera.zoom >= minZoom &&
						metrics.atlasBeams &&
						(page.name === "listings"
							? metrics.atlasBeams.aggregated
							: unpricedListing
								? metrics.atlasBeams.hollow > 0
								: metrics.atlasBeams.count > 0 && metrics.atlasBeams.coral > 0) &&
						(page.name !== "home" || (metrics.atlasTour?.length > 0 && metrics.atlasTour.slug === metrics.tourWidgetSlug && metrics.atlasBeams.active === metrics.atlasTour.slug)),
				);
			const mixOk = !metrics.mixGaps.length || Math.min(...metrics.mixGaps) >= 8;
			const noHist = !metrics.hist || Number(metrics.hist.total) === 0;
			const histOk =
				!metrics.town ||
				Boolean(
					noHist
						? metrics.town.median === "" && (metrics.text.includes("needs a current rate") || metrics.text.includes("necesita un tipo de cambio"))
						: Number(metrics.hist.bins) + Number(metrics.hist.under) + Number(metrics.hist.over) === Number(metrics.hist.total) &&
								Number(metrics.hist.p5) < Number(metrics.town.median) &&
								Number(metrics.town.median) < Number(metrics.hist.p95),
				);
			const townOk =
				!metrics.town ||
				Boolean(
					(noHist || String(metrics.town.priced) === String(metrics.hist.total)) &&
						(noHist || String(metrics.town.median) === String(metrics.hist.median)) &&
						(locale === "en"
							? metrics.town.units === "usd" && metrics.perAreaLabels.some((label) => label.includes("ft²"))
							: metrics.town.units === "mxn" && metrics.perAreaLabels.some((label) => label.includes("m²"))) &&
						metrics.text.includes(locale === "en" ? "price unknown" : "precio desconocido") &&
						!metrics.text.includes("withheld") &&
						!metrics.text.includes("retenidos"),
				);
			// A converted price must be in the locale's currency: en USD, es MXN.
			const langOk = metrics.lang === locale && metrics.design === "atlas" && (status === 404 || metrics.alternates === 2);
			const currencyOk = metrics.currencies.converted === 0 || (locale === "en" ? metrics.currencies.USD > 0 && metrics.currencies.MXN === 0 && metrics.currencies.other === 0 : metrics.currencies.MXN > 0 && metrics.currencies.USD === 0 && metrics.currencies.other === 0);
			const targetCurrency = locale === "en" ? "USD" : "MXN";
			const sourceCurrencyOk =
				metrics.sourcePrices.every((price) => !price.currency || price.converted === "1" || price.currency === targetCurrency || price.text.startsWith(`${price.currency} `)) &&
				(metrics.tourPriceCurrency === null || metrics.tourPriceCurrency === targetCurrency || (metrics.tourPriceText ?? "").startsWith(`${metrics.tourPriceCurrency} `));
			const spanishMonth = /\b(ene|feb|abr|jun|jul|ago|sep|set|oct|nov|dic)[\s./-]*\d{4}\b/;
			const englishMonth = /\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[\s./-]*\d{4}\b/;
			const spanishDelivery = /\b(Terminado|En construcción|Preventa|Entrega inmediata|Inmediata|Estado desconocido)\b/;
			const englishDelivery = /\b(Ready|Under construction|Presale|Ready now|Immediate|Status unknown)\b/;
			const localeDataOk = locale === "en" ? !spanishMonth.test(metrics.textRaw) && !spanishDelivery.test(metrics.textRaw) : !englishMonth.test(metrics.textRaw) && !englishDelivery.test(metrics.textRaw);
			const legendOk = !page.map || (metrics.legendChips === 0 && Boolean(metrics.legendLine));
			const maskOk = page.name !== "home" || metrics.homeMask;
			const poiOk = page.name.startsWith("listing-") ? metrics.poiSource === "listing" : page.name === "home" ? metrics.tourBeachSource === "listing" : true;
			const rowOk = !metrics.tourRowOverlap;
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

			const statusOk = status === (page.status ?? 200);
			const statesOk = !page.states || page.states.every((state) => (metrics.priceStates[state] ?? 0) > 0);
			const liveOk = !page.map || Boolean(metrics.map?.live);
			const slug = `${page.name}-${locale}-${viewport.name}`;
			await tab.screenshot({ path: `${out}/${slug}-fold.jpg`, type: "jpeg", quality: 82, timeout: 90000 });
			await tab.screenshot({ path: `${out}/${slug}.jpg`, type: "jpeg", quality: 76, fullPage: true, timeout: 90000 });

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
				sourceCurrencyOk,
				localeDataOk,
				legendOk,
				maskOk,
				poiOk,
				rowOk,
				contrastOk: metrics.contrastFailures.length === 0,
				contrastFailures: metrics.contrastFailures,
				langOk,
				stateTextOk,
				brandOk,
				gutterOk,
				heroOk,
				listingOk,
				heightsOk,
				fieldsOk,
				liveOk,
				mapOk,
				mixOk,
				histOk,
				townOk,
				atlasMap: metrics.atlasMap,
				atlasBeams: metrics.atlasBeams,
				atlasTour: metrics.atlasTour,
				town: metrics.town,
				hist: metrics.hist,
				firstView,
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
			console.log(
				`${slug.padEnd(34)} ${flag(statusOk)} ${status}  h1:${flag(metrics.h1Count === 1)}${metrics.h1Count}  overflow:${flag(!metrics.overflowX)}  forbidden:${flag(forbidden.length === 0)}${forbidden.length ? `(${forbidden.join(",")})` : ""}  cls:${metrics.cls}  live:${flag(liveOk)}  map:${flag(mapOk)}  heights:${flag(heightsOk && fieldsOk)}  states:${flag(statesOk && stateTextOk)}  fx:${flag(currencyOk && sourceCurrencyOk)}  data:${flag(localeDataOk)}  legend:${flag(legendOk)}  mask:${flag(maskOk)}  poi:${flag(poiOk)}  row:${flag(rowOk)}  contrast:${flag(metrics.contrastFailures.length === 0)}  lang:${flag(langOk)}  brand:${flag(brandOk)}  gutter:${flag(gutterOk)}  hero:${flag(heroOk)}  listing:${flag(listingOk)}  town:${flag(townOk)}  spacing:${flag(mixOk && histOk)}  err:${relevantErrors.length}  html:${Math.round(metrics.htmlBytes / 1024)}k js:${Math.round(js / 1024)}k css:${Math.round(css / 1024)}k img:${Math.round(images / 1024)}k map:${Math.round(mapBytes / 1024)}k`,
			);
			await context.close();
		}
	}
}

// The home tour: it advances, pauses on interaction, resumes, keeps CLS at 0, and the LCP
// is the first stop's widget (never MapLibre).
{
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
	const tab = await context.newPage();
	const errors = [];
	tab.on("pageerror", (error) => errors.push(error.message));
	await tab.addInitScript(() => {
		window.__cls = 0;
		new PerformanceObserver((list) => {
			for (const entry of list.getEntries()) if (!entry.hadRecentInput) window.__cls += entry.value;
		}).observe({ type: "layout-shift", buffered: true });
		window.__lcp = null;
		new PerformanceObserver((list) => {
			const entries = list.getEntries();
			const last = entries[entries.length - 1];
			if (last) window.__lcp = { time: Math.round(last.startTime), size: last.size, element: last.element ? last.element.tagName + (last.element.currentSrc ? ` ${last.element.currentSrc.slice(0, 90)}` : "") : null, inWidget: Boolean(last.element?.closest?.("[data-tour-widget]")), text: last.element?.textContent?.slice(0, 90) ?? null };
		}).observe({ type: "largest-contentful-paint", buffered: true });
	});
	await tab.goto(`${base}/`, { waitUntil: "load", timeout: 120000 });
	await tab.waitForFunction(() => window.__atlasTour && document.querySelector("[data-tour-widget]"), null, { timeout: 20000 }).catch(() => {});
	const read = () =>
		tab.evaluate(() => ({
			index: window.__atlasTour?.index ?? -1,
			slug: window.__atlasTour?.slug ?? null,
			playing: window.__atlasTour?.playing ?? null,
			length: window.__atlasTour?.length ?? 0,
			name: document.querySelector('[data-tour-field="name"]')?.textContent ?? null,
			counter: document.querySelector("[data-tour-counter]")?.textContent ?? null,
			widgetSlug: document.querySelector("[data-tour-widget]")?.dataset.tourSlug ?? null,
		}));
	const first = await read();
	await tab.waitForTimeout(9000);
	const second = await read();
	const advanced = second.index !== first.index && second.name !== first.name;
	const box = await tab.locator("[data-map]").boundingBox();
	if (box) {
		await tab.mouse.move(box.x + box.width / 2, box.y + box.height * 0.35);
		await tab.mouse.down();
		await tab.mouse.move(box.x + box.width / 2 + 60, box.y + box.height * 0.4, { steps: 6 });
		await tab.mouse.up();
	}
	await tab.waitForTimeout(2000);
	const paused = await read();
	const pausedOk = paused.index === second.index && paused.playing === false;
	await tab.waitForTimeout(17000);
	const resumed = await read();
	const resumedOk = resumed.playing === true;
	const cls = await tab.evaluate(() => Math.round((window.__cls ?? 0) * 10000) / 10000);
	const lcp = await tab.evaluate(() => window.__lcp);
	const lcpOk = Boolean(lcp?.inWidget);
	const widgetMatches = second.widgetSlug === second.slug;
	report.tour = { first, second, paused, resumed, advanced, pausedOk, resumedOk, widgetMatches, cls, lcp, lcpOk, errors };
	console.log(
		`tour: advance ${advanced ? "ok" : "FAIL"}, pause ${pausedOk ? "ok" : "FAIL"}, resume ${resumedOk ? "ok" : "FAIL"}, widget ${widgetMatches ? "ok" : "FAIL"}, lcp ${lcpOk ? "ok" : "FAIL"} (${lcp?.element ?? "none"} ${lcp?.time ?? "?"} ms), cls ${cls}`,
	);
	await context.close();
}

// Three tour stops, desktop and phone, as screenshots.
{
	const shots = [];
	for (const [name, width, height] of [["desktop", 1440, 900], ["phone", 390, 844]]) {
		const context = await browser.newContext({ viewport: { width, height } });
		const tab = await context.newPage();
		await tab.goto(`${base}/`, { waitUntil: "load", timeout: 120000 });
		await tab.waitForFunction(() => window.__atlasTour && document.querySelector("[data-tour-widget]"), null, { timeout: 20000 }).catch(() => {});
		await tab.waitForTimeout(1600);
		for (let stop = 1; stop <= 3; stop += 1) {
			const file = `${out}/home-tour-${stop}-en-${name}.jpg`;
			await tab.screenshot({ path: file, type: "jpeg", quality: 82, timeout: 90000 });
			shots.push(file);
			if (stop < 3) {
				await tab.click("[data-tour-next]");
				await tab.waitForTimeout(1700);
			}
		}
		await context.close();
	}
	report.tourShots = shots;
	console.log(`tour screenshots: ${shots.length}`);
}

// Reduced motion: the map must be a static frame (no drift, no scan, no birds).
{
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
	const tab = await context.newPage();
	const errors = [];
	tab.on("pageerror", (error) => errors.push(error.message));
	await tab.goto(`${base}/`, { waitUntil: "load", timeout: 120000 });
	await tab.waitForTimeout(800);
	await tab.evaluate(() => document.querySelector("[data-map]")?.scrollIntoView({ block: "center" }));
	await tab.waitForFunction(() => document.querySelector("[data-map]")?.classList.contains("is-live"), null, { timeout: 15000 }).catch(() => {});
	const first = await tab.evaluate(() => window.__atlasMap?.camera());
	await tab.waitForTimeout(11000);
	const after = await tab.evaluate(() => {
		const scan = document.querySelector(".ca-map__scan");
		return {
			camera: window.__atlasMap?.camera(),
			scanAnimation: scan ? getComputedStyle(scan, "::after").animationName : null,
			birds: Boolean(document.querySelector(".ca-map__birds")),
		};
	});
	const staticFrame = Boolean(
		first &&
			after.camera &&
			Math.abs(first.center.lng - after.camera.center.lng) < 0.00001 &&
			Math.abs(first.center.lat - after.camera.center.lat) < 0.00001 &&
			after.scanAnimation === "none" &&
			!after.birds &&
			!errors.length,
	);
	report.reducedMotion = { staticFrame, first, after, errors };
	console.log(`reduced motion static frame: ${staticFrame ? "ok" : "FAIL"} (scan ${after.scanAnimation}, birds ${after.birds})`);
	await context.close();
}

await browser.close();
writeFileSync(`${out}/report.json`, JSON.stringify(report, null, 1));
const failures = report.runs.filter(
	(run) =>
		run.status !== run.expectedStatus ||
		run.h1Count !== 1 ||
		run.overflowX ||
		run.forbidden.length ||
		run.errors.length ||
		(run.map && !run.map.live) ||
		!run.liveOk ||
		!run.currencyOk ||
		!run.stateTextOk ||
		!run.langOk ||
		!run.brandOk ||
		!run.gutterOk ||
		!run.heroOk ||
		!run.listingOk ||
		!run.heightsOk ||
		!run.mapOk ||
		!run.townOk ||
		!run.mixOk ||
		!run.histOk,
);
const reducedOk = report.reducedMotion?.staticFrame !== false;
const tourOk = Boolean(
	report.tour?.advanced &&
		report.tour?.pausedOk &&
		report.tour?.resumedOk &&
		report.tour?.widgetMatches &&
		report.tour?.lcpOk &&
		report.tour?.cls === 0 &&
		!report.tour?.errors.length,
);
console.log(`\n${report.runs.length} runs, ${failures.length} with failures${reducedOk ? "" : ", reduced-motion FAIL"}${tourOk ? "" : ", tour FAIL"}`);
for (const failure of failures) console.log("FAIL", failure.page, failure.locale, failure.viewport, JSON.stringify({ status: failure.status, h1: failure.h1Count, overflow: failure.overflowX, forbidden: failure.forbidden, errors: failure.errors.slice(0, 2), map: failure.map }));
process.exit(failures.length || !reducedOk || !tourOk ? 1 : 0);
