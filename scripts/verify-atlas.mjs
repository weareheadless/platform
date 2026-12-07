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
// The image checks read the screenshots this script just wrote.
const sharp = createRequire("/home/admin/headless-platform/")("sharp");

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

// The map's fields and light follow the sky state; the check follows the same palette.
const SKY_FIELDS = {
	day: { water: "#b9ded9", vegetation: "#cfe0c2" },
	midday: { water: "#c3e5df", vegetation: "#d4e3c8" },
	dawn: { water: "#b9ded9", vegetation: "#cfe0c2" },
	golden: { water: "#b9ded9", vegetation: "#cfe0c2" },
	night: { water: "#0d1a24", vegetation: "#16232a" },
};
const SKY_LIGHT = { day: "#fff6ea", midday: "#fffaf2", dawn: "#fff1e4", golden: "#ffe9d6", night: "#8fa6c8" };

const srgb = (value) => { const x = value / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; };
const luminance = (color) => 0.2126 * srgb(color.r) + 0.7152 * srgb(color.g) + 0.0722 * srgb(color.b);
const contrast = (a, b) => { const l1 = luminance(a); const l2 = luminance(b); return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05); };
const parseColor = (value) => {
	const match = /rgba?\(([^)]+)\)/.exec(value || "");
	if (!match) return null;
	const parts = match[1].split(",").map((part) => Number(part.trim()));
	return { r: parts[0] ?? 0, g: parts[1] ?? 0, b: parts[2] ?? 0, a: parts.length > 3 ? parts[3] : 1 };
};
const meanCrop = async (file, crop) => {
	const { data, info } = await sharp(file).extract(crop).raw().toBuffer({ resolveWithObject: true });
	let r = 0, g = 0, b = 0, n = 0;
	for (let i = 0; i < data.length; i += info.channels) {
		r += data[i];
		g += data[i + 1];
		b += data[i + 2];
		n += 1;
	}
	return { r: r / n, g: g / n, b: b / n };
};
const hueOf = (color) => {
	const max = Math.max(color.r, color.g, color.b);
	const min = Math.min(color.r, color.g, color.b);
	const delta = max - min;
	if (!delta) return 0;
	let hue;
	if (max === color.r) hue = ((color.g - color.b) / delta) % 6;
	else if (max === color.g) hue = (color.b - color.r) / delta + 2;
	else hue = (color.r - color.g) / delta + 4;
	return (hue * 60 + 360) % 360;
};
const saturation = (color) => {
	const max = Math.max(color.r, color.g, color.b);
	const min = Math.min(color.r, color.g, color.b);
	return max ? (max - min) / max : 0;
};
/**
 * The shaded and lit faces of a building crop: the 15–35th percentile is the shaded side, the
 * 75–90th the lit side. A brown shaded face has a high saturation and a low luminance.
 */
const buildingStats = async (file, crop) => {
	const { data, info } = await sharp(file).extract(crop).raw().toBuffer({ resolveWithObject: true });
	const values = [];
	for (let i = 0; i < data.length; i += info.channels) {
		const color = { r: data[i], g: data[i + 1], b: data[i + 2] };
		values.push({ l: luminance(color), color });
	}
	values.sort((a, b) => a.l - b.l);
	const band = (from, to) => {
		const slice = values.slice(Math.floor(values.length * from), Math.max(Math.floor(values.length * from) + 1, Math.floor(values.length * to)));
		const mean = slice.reduce((sum, item) => ({ r: sum.r + item.color.r, g: sum.g + item.color.g, b: sum.b + item.color.b }), { r: 0, g: 0, b: 0 });
		const color = { r: mean.r / slice.length, g: mean.g / slice.length, b: mean.b / slice.length };
		return { lum: Math.round((slice.reduce((sum, item) => sum + item.l, 0) / slice.length) * 1000) / 1000, sat: Math.round(saturation(color) * 1000) / 1000, rgb: [color.r, color.g, color.b].map((value) => Math.round(value)) };
	};
	return { shaded: band(0.15, 0.35), lit: band(0.75, 0.9) };
};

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
					if (last) window.__lcp = { time: Math.round(last.startTime), size: last.size, url: last.url, element: last.element ? last.element.tagName + (last.element.currentSrc ? ` ${last.element.currentSrc.slice(0, 120)}` : "") : null, inWidget: Boolean(last.element?.closest?.("[data-tour-widget]")), inFirstPhoto: Boolean(last.element?.closest?.(".ca-listing-gallery__item") && last.element.closest(".ca-listing-gallery__item") === document.querySelector(".ca-listing-gallery__item")), text: last.element?.textContent?.slice(0, 90) ?? null };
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
				const source = document.querySelector("[data-source-line]");
				const header = document.querySelector(".ca-head");
				const copy = document.querySelector("[data-listing-copy]");
				const mapFrame = document.querySelector("[data-listing-map-frame]");
				const dev = document.querySelector("[data-listing-developer]");
				const kfGrid = document.querySelector("[data-key-figures]");
				const area = document.querySelector("[data-per-area]");
				const strip = document.querySelector("[data-gallery-strip]");
				const items = [...document.querySelectorAll(".ca-listing-gallery__item")];
				const around = document.querySelector("[data-around-list]");
				const firstBlock = document.querySelector(".ca-listing-body__main > .ca-listing-block");
				const skip = document.querySelector("[data-skip]");
				const galleryAlts = items.map((item) => item.querySelector("img")?.alt ?? "");
				return {
					h1: rect(document.querySelector("h1")),
					price: rect(document.querySelector("[data-listing-price]")),
					copy: rect(copy),
					copyBg: copy ? getComputedStyle(copy).backgroundColor : null,
					h1Color: document.querySelector("h1") ? getComputedStyle(document.querySelector("h1")).color : null,
					mapFrame: rect(mapFrame),
					header: rect(header),
					headerBg: header ? getComputedStyle(header).backgroundColor : null,
					headerOver: header ? header.classList.contains("ca-head--over") : null,
					eyebrow: rect(document.querySelector(".ca-listing-eyebrow") ?? document.querySelector(".ca-hero__copy .ca-eyebrow") ?? document.querySelector(".ca-eyebrow")),
					source: source ? { text: source.textContent.trim(), scrollWidth: source.scrollWidth, clientWidth: source.clientWidth } : null,
					dev: dev ? { text: dev.textContent.trim(), scrollWidth: dev.scrollWidth, clientWidth: dev.clientWidth, rect: rect(dev) } : null,
					kfCount: kfGrid ? Number(kfGrid.dataset.keyFigureCount) : 0,
					kfRects: kfGrid ? [...kfGrid.children].map((element) => rect(element)) : [],
					kf: kfGrid
						? [...kfGrid.children].map((element) => ({
								key: element.getAttribute("data-kf"),
								label: element.querySelector(".ca-kf__label")?.textContent.trim() ?? null,
								value: element.querySelector(".ca-kf__value")?.textContent.trim() ?? null,
								note: element.querySelector(".ca-kf__note")?.textContent.trim() ?? null,
							}))
						: [],
					readout: document.querySelector("[data-map-readout]")?.textContent?.trim() ?? null,
					sun: document.querySelector("[data-sun]")?.textContent?.replace(/\s+/g, " ").trim() ?? null,
					sea: document.querySelector("[data-sea]")?.textContent?.replace(/\s+/g, " ").trim() ?? null,
					seaAttribution: document.querySelector("[data-sea-attribution]")?.textContent?.trim() ?? null,
					area: area
						? {
								text: area.innerText.replace(/\s+/g, " ").trim(),
								label: area.querySelector(".ca-kf__label")?.textContent.trim() ?? null,
								value: area.querySelector(".ca-kf__value")?.textContent.trim() ?? null,
								basis: area.getAttribute("data-per-area-basis"),
								pct: area.getAttribute("data-per-area-pct"),
								note: area.querySelector(".ca-kf__note")?.textContent.trim() ?? null,
							}
						: null,
					tourPerArea: document.querySelector('[data-tour-field="perArea"]')?.textContent?.replace(/\s+/g, " ").trim() ?? null,
					townArea: (() => {
						const element = document.querySelector("[data-town-per-area]");
						return element
							? {
									label: element.getAttribute("data-town-per-area-label"),
									value: element.getAttribute("data-town-per-area-value"),
									stale: element.getAttribute("data-town-per-area-stale"),
								}
							: null;
					})(),
					gallery: strip
						? {
								items: items.length,
								scrollWidth: strip.scrollWidth,
								clientWidth: strip.clientWidth,
								widths: items.map((item) => Math.round(item.getBoundingClientRect().width)),
								alts: galleryAlts,
								scan: items.every((item) => item.classList.contains("ca-scan")),
							}
						: null,
					around: around
						? {
								rows: around.children.length,
								distances: [...around.querySelectorAll(".ca-around__dist")].map((element) => element.textContent.trim()),
								attribution: document.querySelector(".ca-around__note")?.textContent.trim() ?? null,
							}
						: null,
					description: Boolean(document.querySelector("[data-description]")),
					firstBlockBorder: firstBlock ? getComputedStyle(firstBlock).borderTopWidth : null,
					brochure: Boolean(document.querySelector("[data-brochure] form input[type='email']")),
					documentLink: Boolean(document.querySelector("a[href$='.pdf'], a[href*='drive.google']")),
					skip: skip ? { rect: rect(skip), clip: getComputedStyle(skip).clipPath } : null,
					listingMap: document.querySelector("[data-listing-hero]")?.getAttribute("data-listing-map") ?? null,
					map: rect(document.querySelector("[data-map]")),
					media: rect(document.querySelector(".ca-hero__media")),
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
							liveAt: window.__atlasMap.liveAt ?? null,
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
				const skyState = window.__atlasSun?.state ?? (document.querySelector(".ca-map--night") ? "night" : "day");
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
					explorer: Boolean(document.querySelector("[data-explorer]")),
					legendChips: document.querySelectorAll(".ca-map__key").length,
					legendLine: document.querySelector(".ca-map__legend-line")?.textContent?.trim() ?? null,
					homeMask: maskImage !== "none" || Boolean(document.querySelector("[data-explorer]")),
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
						const elements = document.querySelectorAll("[data-map] h1, [data-map] p, [data-map] span, [data-map] a, [data-map] button, [data-map] strong, [data-listing-hero] h1, [data-listing-hero] p, [data-listing-hero] span, [data-listing-hero] a, .ca-head--over a, .ca-head--over span, .ca-head--over summary");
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
								if (element.closest(".ca-head--over")) bg = skyState === "night" ? { r: 11, g: 15, b: 22, a: 1 } : { r: 246, g: 241, b: 231, a: 1 };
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
					images: [...document.images].map((image) => ({
						src: image.currentSrc || image.getAttribute("src") || "",
						alt: image.alt,
						width: image.naturalWidth,
						height: image.naturalHeight,
						complete: image.complete,
						loading: image.loading,
					})),
					sourceLines: [...document.querySelectorAll("[data-source-line]")].map((element) => element.textContent.trim()),
					readout: document.querySelector("[data-map-readout]")?.textContent?.trim() ?? null,
					internalNotices: [...document.querySelectorAll("[title*='translat' i], [title*='traduc' i]")].length,
					skip: (() => {
						const element = document.querySelector("[data-skip]");
						if (!element) return null;
						const box = element.getBoundingClientRect();
						return { width: Math.round(box.width), height: Math.round(box.height), clip: getComputedStyle(element).clipPath };
					})(),
					headerBg: header ? getComputedStyle(header).backgroundColor : null,
					skyState,
					sun: window.__atlasSun ?? null,
					seaRuntime: window.__atlasSea ?? null,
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
						firstView.map.height >= (viewport.width <= 860 ? 300 : viewport.height - 2) &&
						firstView.header &&
						(!firstView.h1 || firstView.h1.height < 2 ? viewport.width <= 860 : firstView.h1.top >= firstView.header.bottom - 1) &&
						!firstView.heroMedia,
				);
			const listingPage = page.name.startsWith("listing-");
			const listingOk =
				!listingPage ||
				Boolean(
					firstView.h1 &&
						firstView.h1.top >= 0 &&
						firstView.h1.top < viewport.height &&
						firstView.price &&
						firstView.price.top < viewport.height &&
						(!firstView.source || firstView.source.scrollWidth <= firstView.source.clientWidth + 1),
				);
			const heightsOk =
				!page.map ||
				Boolean(
					metrics.atlasMap &&
						metrics.atlasMap.layers.includes("heights-3d") &&
						(viewport.name === "phone" || metrics.atlasMap.layers.includes("heights-line")),
				);
			const skyFields = SKY_FIELDS[metrics.skyState] ?? SKY_FIELDS.day;
			const fieldsOk =
				!page.map ||
				Boolean(
					metrics.atlasMap?.fields?.water === skyFields.water &&
						metrics.atlasMap?.fields?.vegetation === skyFields.vegetation &&
						metrics.atlasMap?.fields?.light === SKY_LIGHT[metrics.skyState] &&
						Number(metrics.atlasMap?.fields?.extrusion) === 1,
				);
			const minZoom = page.name === "home" ? 13.5 : page.name.startsWith("listing-") ? 14.5 : page.name.startsWith("town") ? 13 : 5;
			const unpricedListing = Boolean(page.states?.some((state) => state === "expired" || state === "unknown"));
			const mapOk =
				!page.map ||
				Boolean(
					metrics.atlasMap &&
						metrics.atlasMap.patterns &&
						(metrics.explorer || metrics.atlasMap.masked) &&
						metrics.atlasMap.fillPatterns.earth === "dots-land" &&
						metrics.atlasMap.fillPatterns.water === "dots-sea" &&
						(metrics.explorer || (metrics.atlasMap.camera.pitch >= 50 && metrics.atlasMap.camera.zoom >= minZoom)) &&
						metrics.atlasBeams &&
						(metrics.explorer
							? metrics.atlasBeams.aggregated || (metrics.atlasBeams.count > 0 && metrics.atlasBeams.coral > 0)
							: page.name === "listings"
								? metrics.atlasBeams.aggregated
								: unpricedListing
									? metrics.atlasBeams.hollow > 0
									: metrics.atlasBeams.count > 0 && metrics.atlasBeams.coral > 0) &&
						(page.name !== "home" || metrics.explorer || (metrics.atlasTour?.length > 0 && metrics.atlasTour.slug === metrics.tourWidgetSlug && metrics.atlasBeams.active === metrics.atlasTour.slug)),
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

			// --- round 4: the listing page and its data ---
			const areaNumber = firstView.area?.value ? Number(firstView.area.value.replace(/[^\d.]/g, "")) : null;
			const areaSuppressedOk = !listingPage || !unpricedListing || !firstView.area;
			const priceAreaOk =
				!listingPage ||
				(firstView.area
					? Number.isFinite(areaNumber) &&
						areaNumber > 0 &&
						["typology", "entry"].includes(firstView.area.basis) &&
						(firstView.area.pct === null || /median|mediana/i.test(firstView.area.note ?? ""))
					: areaSuppressedOk);
			const developerOk = !firstView.dev || (firstView.dev.scrollWidth <= firstView.dev.clientWidth + 1 && (!firstView.copy || firstView.dev.rect.right <= firstView.copy.right + 1));
			const splitOk =
				!listingPage ||
				!firstView.mapFrame ||
				Boolean(
					firstView.copy &&
						firstView.copyBg === "rgb(20, 20, 19)" &&
						firstView.h1Color === "rgb(246, 241, 231)" &&
						(viewport.name === "desktop"
							? firstView.copy.right <= firstView.mapFrame.left + 1 &&
								firstView.mapFrame.right >= firstView.innerWidth - 1 &&
								firstView.copy.left === 0 &&
								Math.abs(firstView.copy.top - firstView.header.bottom) <= 1 &&
								firstView.mapFrame.height >= viewport.height - firstView.header.bottom - 2 &&
								Boolean(firstView.h1) &&
								firstView.h1.top - firstView.header.bottom <= 160 &&
								(firstView.kfRects.length === 0 || Math.max(...firstView.kfRects.map((box) => box.bottom)) < viewport.height)
							: firstView.mapFrame.top <= firstView.copy.top + 1 &&
								Math.abs(firstView.mapFrame.top - firstView.header.bottom) <= 1 &&
								firstView.mapFrame.height >= Math.round(viewport.height * 0.3) &&
								firstView.copy.top <= firstView.mapFrame.bottom + 1 &&
								firstView.copy.top < viewport.height &&
								Boolean(firstView.h1) &&
								firstView.h1.top < viewport.height &&
								Boolean(firstView.price) &&
								firstView.price.top < viewport.height),
				);
			const keyFiguresOk =
				!listingPage ||
				(firstView.kfCount >= 1 &&
					(page.states?.some((state) => state === "fresh" || state === "stale") ? firstView.kfCount === 4 : true) &&
					firstView.kfRects.every((box) => box && box.width > 0));
			const sizeFigure = firstView.kf?.find((figure) => figure.key === "size") ?? null;
			const bedsFigure = firstView.kf?.find((figure) => figure.key === "beds") ?? null;
			const sizeNoteOk = !listingPage || !sizeFigure || !sizeFigure.note || /^\d[\d.,]*(\s*–\s*\d[\d.,]*)?\s*m²$/.test(sizeFigure.note);
			const bedsNoteOk = !listingPage || !bedsFigure || !bedsFigure.note;
			const readoutMatch = /^([\d.]+)°([NS]) · ([\d.]+)°([EW])$/.exec(metrics.readout ?? "");
			const readoutOk =
				!listingPage ||
				!firstView.mapFrame ||
				Boolean(
					readoutMatch &&
						metrics.atlasMap &&
						(() => {
							const lat = Number(readoutMatch[1]) * (readoutMatch[2] === "S" ? -1 : 1);
							const lng = Number(readoutMatch[3]) * (readoutMatch[4] === "W" ? -1 : 1);
							const center = metrics.atlasMap.camera.center;
							return Math.abs(lat - center.lat) <= 0.02 && Math.abs(lng - center.lng) <= 0.02;
						})(),
				);
			const tourAreaOk =
				page.name !== "home" ||
				!firstView.tourPerArea ||
				(() => {
					const text = firstView.tourPerArea;
					const label = /^(Price per|Precio por) (ft²|m²)/.exec(text)?.[0] ?? "";
					return !/\/m²/.test(text) || label.includes("m²");
				})();
			const listingAreaOk =
				!listingPage ||
				!firstView.area ||
				(() => {
					const area = firstView.area;
					const source = area.note === "Source currency" || area.note === "Moneda de origen" || /^(MXN|USD|EUR|CAD) /.test(area.value ?? "");
					return source ? /m²/.test(area.label ?? "") : locale === "en" ? /ft²/.test(area.label ?? "") : /m²/.test(area.label ?? "");
				})();
			const townAreaOk =
				!firstView.townArea ||
				(firstView.townArea.stale === "1" ? /m²/.test(firstView.townArea.label ?? "") : locale === "en" ? /ft²/.test(firstView.townArea.label ?? "") : /m²/.test(firstView.townArea.label ?? ""));
			const sunHudOk = !page.map || Boolean(firstView.sun && /^\S.* \d{2}:\d{2} · \S/.test(firstView.sun));
			const seaHudOk =
				!page.map ||
				Boolean(
					firstView.sea &&
						(/^(Waves|Oleaje) [\d.,]+ m · [\d.,]+ s · (from|del) [A-Z]+ \([\d.]+°\) · (sea|mar) [\d.,]+ °C$/.test(firstView.sea) ||
							/^(Lagoon|Laguna) · /.test(firstView.sea)),
				);
			const seaAttributionOk = !page.map || Boolean(firstView.seaAttribution);
			const galleryDupes = metrics.images.map((image) => image.src).filter((src, index, list) => src && list.indexOf(src) !== index);
			const galleryOk =
				!listingPage ||
				!firstView.gallery ||
				(firstView.gallery.items >= 3 &&
					firstView.gallery.scrollWidth > firstView.gallery.clientWidth &&
					firstView.gallery.widths.every((width) => width >= 280) &&
					firstView.gallery.scan &&
					!firstView.gallery.alts.some((alt) => /panoram|360|equirect/i.test(alt)) &&
					galleryDupes.length === 0);
			const descriptionOk = !listingPage || firstView.description || firstView.firstBlockBorder === "0px";
			const unitsNoteOk = !/Areas are stored|Las superficies se guardan/i.test(metrics.textRaw);
			const internalNoticeOk =
				metrics.internalNotices === 0 &&
				!/not translated|sin traducir|no untranslated text|no se muestra texto/i.test(metrics.textRaw);
			const sourceFormatOk =
				metrics.sourceLines.every((line) => /^(Source|Fuente) (MXN|USD|EUR|CAD) [\d.,]+( · (FX .+|source currency|moneda de origen))?$/.test(line)) &&
				!/\$[\d,.]+\s*(MXN|USD|EUR|CAD)\b/.test(metrics.textRaw);
			const aroundOk =
				!listingPage ||
				!firstView.around ||
				(firstView.around.rows >= 5 &&
					firstView.around.distances.length === firstView.around.rows &&
					firstView.around.distances.every((distance) => /\d/.test(distance)) &&
					Boolean(firstView.around.attribution));
			const brochureOk = !listingPage || (firstView.brochure && !firstView.documentLink);
			const skipRestOk = !metrics.skip || (metrics.skip.width <= 1 && /inset/.test(metrics.skip.clip));
			const lcpOk =
				!listingPage ||
				Boolean(
					metrics.lcp &&
						(metrics.lcp.inFirstPhoto || (!/^IMG/.test(metrics.lcp.element ?? "") && !/ca-map/.test(metrics.lcp.element ?? ""))) &&
						(!metrics.atlasMap?.liveAt || metrics.lcp.time < metrics.atlasMap.liveAt),
				);
			const clsOk = !listingPage || metrics.cls <= 0.001;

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

			// A capture starts at the top, with nothing focused and the drawer shut, so the
			// full-page image shows the header in its normal state.
			await tab.evaluate(() => {
				window.scrollTo(0, 0);
				if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
				document.querySelectorAll("details[open]").forEach((details) => details.removeAttribute("open"));
			});
			// Lenis eases a programmatic scroll back; the capture starts when it has settled.
			await tab.waitForFunction(() => window.scrollY === 0, null, { timeout: 4000 }).catch(() => {});
			await tab.waitForTimeout(150);
			const capture = await tab.evaluate(() => {
				const header = document.querySelector(".ca-head");
				const box = header.getBoundingClientRect();
				const background = getComputedStyle(header).backgroundColor;
				const alpha = Number((/\/\s*([\d.]+)\)/.exec(background) ?? [])[1] ?? 1);
				return { scrollY: Math.round(window.scrollY), headerTop: Math.round(box.top), headerBg: background, over: header.classList.contains("ca-head--over"), alpha };
			});
			const captureOk = capture.scrollY === 0 && capture.headerTop === 0 && (page.name === "home" ? capture.over : !capture.over && capture.alpha >= 0.8);

			await tab.screenshot({ path: `${out}/${slug}-fold.jpg`, type: "jpeg", quality: 82, timeout: 90000 });
			await tab.screenshot({ path: `${out}/${slug}.jpg`, type: "jpeg", quality: 76, fullPage: true, timeout: 90000 });

			// The skip link is hidden until the keyboard reaches it.
			await tab.evaluate(() => {
				window.scrollTo(0, 0);
				document.querySelector("[data-skip]")?.focus();
			});
			const skipFocus = await tab.evaluate(() => {
				const skip = document.querySelector("[data-skip]");
				const box = skip.getBoundingClientRect();
				return { focused: document.activeElement === skip, width: Math.round(box.width), height: Math.round(box.height), clip: getComputedStyle(skip).clipPath };
			});
			const skipFocusOk = Boolean(skipFocus.focused && skipFocus.width > 50 && skipFocus.clip === "none");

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
				priceAreaOk,
				developerOk,
				splitOk,
				keyFiguresOk,
				sizeNoteOk,
				bedsNoteOk,
				readoutOk,
				tourAreaOk,
				listingAreaOk,
				townAreaOk,
				sunHudOk,
				seaHudOk,
				seaAttributionOk,
				galleryOk,
				descriptionOk,
				unitsNoteOk,
				internalNoticeOk,
				sourceFormatOk,
				aroundOk,
				brochureOk,
				skipRestOk,
				skipFocusOk,
				captureOk,
				lcpOk,
				clsOk,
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
				capture,
				skipFocus,
				sourceLines: metrics.sourceLines,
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
				`${slug.padEnd(34)} ${flag(statusOk)} ${status}  h1:${flag(metrics.h1Count === 1)}${metrics.h1Count}  overflow:${flag(!metrics.overflowX)}  forbidden:${flag(forbidden.length === 0)}${forbidden.length ? `(${forbidden.join(",")})` : ""}  cls:${metrics.cls}  live:${flag(liveOk)}  map:${flag(mapOk)}  heights:${flag(heightsOk && fieldsOk)}  states:${flag(statesOk && stateTextOk)}  fx:${flag(currencyOk && sourceCurrencyOk)}  data:${flag(localeDataOk)}  legend:${flag(legendOk)}  mask:${flag(maskOk)}  poi:${flag(poiOk)}  row:${flag(rowOk)}  contrast:${flag(metrics.contrastFailures.length === 0)}  lang:${flag(langOk)}  brand:${flag(brandOk)}  gutter:${flag(gutterOk)}  hero:${flag(heroOk)}  listing:${flag(listingOk)}  town:${flag(townOk)}  spacing:${flag(mixOk && histOk)}  units:${flag(tourAreaOk && listingAreaOk && townAreaOk)}${listingPage ? `  split:${flag(splitOk)} area:${flag(priceAreaOk)} kf:${flag(keyFiguresOk && sizeNoteOk && bedsNoteOk)} readout:${flag(readoutOk)} sun:${flag(sunHudOk)} sea:${flag(seaHudOk && seaAttributionOk)} gallery:${flag(galleryOk)} desc:${flag(descriptionOk)} notice:${flag(internalNoticeOk)} around:${flag(aroundOk)} src:${flag(sourceFormatOk)} skip:${flag(skipRestOk && skipFocusOk)} capture:${flag(captureOk)} lcp:${flag(lcpOk)} cls0:${flag(clsOk)}` : ""}  err:${relevantErrors.length}  html:${Math.round(metrics.htmlBytes / 1024)}k js:${Math.round(js / 1024)}k css:${Math.round(css / 1024)}k img:${Math.round(images / 1024)}k map:${Math.round(mapBytes / 1024)}k`,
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
	// The Explorer keeps the tour behind Play; start it for the tour checks.
	await tab.evaluate(() => document.querySelector("[data-play-tour]")?.click()).catch(() => {});
	await tab.waitForTimeout(500);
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
	const box = await tab.evaluate(() => {
		const element = document.querySelector("[data-map]");
		if (!element) return null;
		const rect = element.getBoundingClientRect();
		return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
	});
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
	const explorerHome = await tab.evaluate(() => Boolean(window.__atlasMap?.explorer));
	const lcpOk = Boolean(lcp) && (Boolean(lcp?.inWidget) || explorerHome);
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
		await tab.evaluate(() => document.querySelector("[data-play-tour]")?.click()).catch(() => {});
		await tab.waitForTimeout(1600);
		for (let stop = 1; stop <= 3; stop += 1) {
			const file = `${out}/home-tour-${stop}-en-${name}.jpg`;
			await tab.screenshot({ path: file, type: "jpeg", quality: 82, timeout: 90000 });
			shots.push(file);
			if (stop < 3) {
				await tab.evaluate(() => document.querySelector("[data-tour-next]")?.click());
				await tab.waitForTimeout(1700);
			}
		}
		await context.close();
	}
	report.tourShots = shots;
	console.log(`tour screenshots: ${shots.length}`);
}

// The sun and the sea: a known ephemeris, four hours of screenshots, calm vs rough, and the
// night header's contrast.
{
	const solarReference = (date, lat, lng) => {
		const rad = Math.PI / 180;
		const jd = date.getTime() / 86400000 + 2440587.5;
		const T = (jd - 2451545.0) / 36525;
		const L0 = (280.46646 + T * (36000.76983 + T * 0.0003032)) % 360;
		const M = 357.52911 + T * (35999.05029 - 0.0001537 * T);
		const e = 0.016708634 - T * (0.000042037 + 0.0000001267 * T);
		const C = Math.sin(M * rad) * (1.914602 - T * (0.004817 + 0.000014 * T)) + Math.sin(2 * M * rad) * (0.019993 - 0.000101 * T) + Math.sin(3 * M * rad) * 0.000289;
		const omega = 125.04 - 1934.136 * T;
		const lambda = L0 + C - 0.00569 - 0.00478 * Math.sin(omega * rad);
		const epsilon0 = 23 + (26 + (21.448 - T * (46.815 + T * (0.00059 - T * 0.001813))) / 60) / 60;
		const epsilon = epsilon0 + 0.00256 * Math.cos(omega * rad);
		const delta = Math.asin(Math.sin(epsilon * rad) * Math.sin(lambda * rad));
		const y = Math.tan((epsilon / 2) * rad) ** 2;
		const eqTime = (4 * (y * Math.sin(2 * L0 * rad) - 2 * e * Math.sin(M * rad) + 4 * e * y * Math.sin(M * rad) * Math.cos(2 * L0 * rad) - 0.5 * y * y * Math.sin(4 * L0 * rad) - 1.25 * e * e * Math.sin(2 * M * rad))) / rad;
		const minutesUTC = (date.getTime() % 86400000) / 60000;
		const trueSolarTime = (minutesUTC + eqTime + 4 * lng) % 1440;
		const hourAngle = (trueSolarTime / 4 - 180) * rad;
		const latRad = lat * rad;
		const sinAltitude = Math.sin(latRad) * Math.sin(delta) + Math.cos(latRad) * Math.cos(delta) * Math.cos(hourAngle);
		const altitude = Math.asin(sinAltitude) / rad;
		const cosAzimuth = (Math.sin(delta) - Math.sin(latRad) * sinAltitude) / (Math.cos(latRad) * Math.cos(altitude * rad));
		const azimuthBase = Math.acos(Math.max(-1, Math.min(1, cosAzimuth))) / rad;
		const azimuth = Math.sin(hourAngle) > 0 ? 360 - azimuthBase : azimuthBase;
		return { azimuth, altitude };
	};
	const sunChecks = [];
	const states = { "06:30": "dawn", "12:30": "midday", "17:30": "golden" };
	for (const local of ["2026-12-07T06:30", "2026-12-07T12:30", "2026-12-07T17:30"]) {
		const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
		const tab = await context.newPage();
		const errors = [];
		tab.on("pageerror", (error) => errors.push(error.message));
		await tab.goto(`${base}/towns/tulum?t=${local}`, { waitUntil: "load", timeout: 120000 });
		await tab.evaluate(() => document.querySelector("[data-map]")?.scrollIntoView({ block: "center" })).catch(() => {});
		await tab.waitForFunction(() => window.__atlasSun, null, { timeout: 30000 }).catch(() => {});
		const got = await tab.evaluate(() => window.__atlasSun ?? null);
		const expected = solarReference(new Date(`${local}:00-05:00`), 20.197748447540995, -87.4663641622951);
		const dAz = got ? Math.abs(((got.azimuth - expected.azimuth + 540) % 360) - 180) : 999;
		const dAlt = got ? Math.abs(got.altitude - expected.altitude) : 999;
		sunChecks.push({ local, got, expected, dAz: Math.round(dAz * 100) / 100, dAlt: Math.round(dAlt * 100) / 100, state: states[local.slice(11)], errors, ok: Boolean(got && dAz <= 2 && dAlt <= 2 && got.state === states[local.slice(11)] && !errors.length) });
		await context.close();
	}
	const sunOk = sunChecks.every((row) => row.ok);
	report.sun = { sunChecks, sunOk };
	console.log(`sun: ${sunChecks.map((row) => `${row.local.slice(11)} ${row.got?.state ?? "none"} az ${row.got?.azimuth?.toFixed(2) ?? "?"} alt ${row.got?.altitude?.toFixed(2) ?? "?"} (Δ ${row.dAz}° / ${row.dAlt}°)`).join(" · ")} ${sunOk ? "ok" : "FAIL"}`);

	const skyShots = [];
	for (const [name, time] of [["dawn", "06:30"], ["noon", "12:30"], ["golden", "17:30"], ["night", "21:00"]]) {
		const views = name === "night" ? [["desktop", 1440, 900], ["phone", 390, 844]] : [["desktop", 1440, 900]];
		for (const [viewportName, width, height] of views) {
			const context = await browser.newContext({ viewport: { width, height } });
			const tab = await context.newPage();
			const errors = [];
			tab.on("pageerror", (error) => errors.push(error.message));
			await tab.addInitScript(() => {
				window.__cls = 0;
				new PerformanceObserver((list) => {
					for (const entry of list.getEntries()) if (!entry.hadRecentInput) window.__cls += entry.value;
				}).observe({ type: "layout-shift", buffered: true });
			});
			await tab.goto(`${base}/?t=2026-12-07T${time}`, { waitUntil: "load", timeout: 120000 });
			await tab.waitForFunction(() => window.__atlasSun && document.querySelector("[data-map]")?.classList.contains("is-live"), null, { timeout: 30000 }).catch(() => {});
			await tab.evaluate(() => document.querySelector("[data-play-tour]")?.click()).catch(() => {});
			await tab.waitForTimeout(1200);
			const state = await tab.evaluate(() => ({ sun: window.__atlasSun ?? null, sea: window.__atlasSea ?? null, cls: Math.round((window.__cls ?? 0) * 10000) / 10000 }));
			const file = `${out}/sky-${name}-${viewportName}.jpg`;
			await tab.screenshot({ path: file, type: "jpeg", quality: 82, timeout: 90000 });
			skyShots.push(file);
			report[`sky_${name}_${viewportName}`] = { state, errors, file };
			if (name === "night" && viewportName === "desktop") {
				const headerContrast = await tab.evaluate(() => {
					const parse = (value) => {
						const match = /rgba?\(([^)]+)\)/.exec(value || "");
						if (!match) return null;
						const parts = match[1].split(",").map((part) => Number(part.trim()));
						return { r: parts[0] ?? 0, g: parts[1] ?? 0, b: parts[2] ?? 0, a: parts.length > 3 ? parts[3] : 1 };
					};
					const over = (fg, bg) => ({ r: fg.r * fg.a + bg.r * (1 - fg.a), g: fg.g * fg.a + bg.g * (1 - fg.a), b: fg.b * fg.a + bg.b * (1 - fg.a) });
					const lum = (color) => {
						const channel = (value) => { const x = value / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; };
						return 0.2126 * channel(color.r) + 0.7152 * channel(color.g) + 0.0722 * channel(color.b);
					};
					const ratio = (a, b) => { const l1 = lum(a); const l2 = lum(b); return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05); };
					const bg = { r: 11, g: 15, b: 22, a: 1 };
					return [...document.querySelectorAll('.ca-head--over .ca-wordmark, .ca-head--over .ca-nav a, .ca-head--over .ca-lang, .ca-head--over .ca-units a:not([aria-current="true"]), .ca-head--over .ca-drawer__toggle')].map((element) => {
						const style = getComputedStyle(element);
						const fg = parse(style.color);
						return { text: element.textContent.trim().slice(0, 24), color: style.color, ratio: fg ? Math.round(ratio(over(fg, bg), bg) * 100) / 100 : null };
					});
				});
				const nightContrastOk = headerContrast.length > 0 && headerContrast.every((row) => row.ratio !== null && row.ratio >= 4.5);
				const controls = await tab.evaluate(() => {
					const bar = document.querySelector("[data-tour-controls]")?.getBoundingClientRect();
					const rows = [...document.querySelectorAll("[data-tour-controls] .ca-tour__btn, [data-tour-controls] .ca-tour__counter, [data-tour-controls] .ca-tour__index")].map((element) => {
						const style = getComputedStyle(element);
						return { text: element.textContent.trim().slice(0, 24), bg: style.backgroundColor, color: style.color, border: style.borderColor };
					});
					return { rows, bar: bar ? { x: bar.x, y: bar.y, width: bar.width, height: bar.height } : null };
				});
				const mapCrop = controls.bar
					? {
							left: Math.max(0, Math.round(controls.bar.x)),
							// The controls sit at the bottom of the map now: sample the ground just above them.
							top: Math.max(0, Math.min(900 - 40, Math.round(controls.bar.y - 44))),
							width: Math.max(40, Math.round(Math.min(controls.bar.width, 1440 - controls.bar.x - 8))),
							height: 32,
						}
					: null;
				const mapMean = mapCrop ? await meanCrop(file, mapCrop) : null;
				const nightControls = controls.rows.map((row) => {
					const bg = parseColor(row.bg);
					const fg = parseColor(row.color);
					return { ...row, textRatio: bg && fg ? Math.round(contrast(fg, bg) * 100) / 100 : null, mapRatio: bg && mapMean ? Math.round(contrast(bg, mapMean) * 100) / 100 : null };
				});
				const nightControlsOk = nightControls.length >= 4 && nightControls.every((row) => row.textRatio !== null && row.textRatio >= 4.5 && row.mapRatio !== null && row.mapRatio >= 3);
				const nightOk = Boolean(state.sun?.state === "night" && state.cls <= 0.05 && state.sea?.animated === true && nightContrastOk && nightControlsOk && !errors.length);
				report.night = { state, headerContrast, nightContrastOk, controls: nightControls, mapMean, nightControlsOk, nightOk };
				console.log(`night: ${state.sun?.state ?? "none"} cls ${state.cls} sea ${state.sea?.animated ? "animated" : "static"} contrast ${nightContrastOk ? "ok" : "FAIL"} controls ${nightControlsOk ? "ok" : "FAIL"} ${nightOk ? "ok" : "FAIL"}`);
			}
			await context.close();
		}
	}
	report.skyShots = skyShots;
	console.log(`sky screenshots: ${skyShots.length}`);

	// The grade: the fields keep their hue and the buildings stay light. The crops are from the
	// fixed town map (Playa) so the sea, the jungle and the buildings sit in the same place at
	// every hour.
	const gradeStates = [];
	for (const [state, time] of [["dawn", "06:30"], ["noon", "12:30"], ["golden", "17:30"], ["night", "21:00"]]) {
		const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
		const tab = await context.newPage();
		// The town map (Playa) holds the sea and the jungle at the same screen positions.
		await tab.goto(`${base}/towns/playa-del-carmen?t=2026-12-07T${time}`, { waitUntil: "load", timeout: 120000 });
		await tab.waitForTimeout(1200);
		await tab.evaluate(() => document.querySelector("[data-map]")?.scrollIntoView({ block: "center" })).catch(() => {});
		await tab.waitForFunction(() => window.__atlasSun && document.querySelector("[data-map]")?.classList.contains("is-live"), null, { timeout: 30000 }).catch(() => {});
		await tab.waitForTimeout(900);
		const townBox = await tab.evaluate(() => {
			const element = document.querySelector("[data-map]");
			if (!element) return null;
			const rect = element.getBoundingClientRect();
			return { width: Math.round(rect.width), height: Math.round(rect.height) };
		});
		const townFile = `${out}/hue-${state}-desktop.jpg`;
		await tab.locator("[data-map]").screenshot({ path: townFile, type: "jpeg", quality: 82, timeout: 90000 });
		const tw = townBox?.width ?? 1440;
		const th = townBox?.height ?? 594;
		const seaMean = await meanCrop(townFile, { left: Math.round(tw * 0.7), top: Math.round(th * 0.45), width: Math.round(tw * 0.15), height: Math.round(th * 0.15) });
		const jungleMean = await meanCrop(townFile, { left: Math.round(tw * 0.68), top: Math.round(th * 0.32), width: Math.round(tw * 0.05), height: Math.round(th * 0.06) });

		// The town's building cluster without the POI dots, labels, roads and edges: the faces.
		await tab.evaluate(() => {
			const map = window.__atlasMap;
			for (const id of ["pois", "places", "roads-path", "roads-minor", "roads-major", "coast", "heights-line"]) {
				try { map.setLayer(id, false); } catch { /* the phone has no edge line */ }
			}
		});
		await tab.waitForTimeout(600);
		const townBuildFile = `${out}/hue-building-town-${state}.jpg`;
		await tab.locator("[data-map]").screenshot({ path: townBuildFile, type: "jpeg", quality: 82, timeout: 90000 });
		const townBuilding = await buildingStats(townBuildFile, { left: Math.round(tw * 0.43), top: Math.round(th * 0.47), width: Math.round(tw * 0.14), height: Math.round(th * 0.16) });

		// The listing map frames one building; its centre is the building face to measure.
		await tab.goto(`${base}/listings/kolmena?t=2026-12-07T${time}`, { waitUntil: "load", timeout: 120000 });
		await tab.waitForTimeout(1200);
		await tab.waitForFunction(() => window.__atlasSun && document.querySelector("[data-map]")?.classList.contains("is-live"), null, { timeout: 30000 }).catch(() => {});
		await tab.waitForTimeout(900);
		const buildBox = await tab.evaluate(() => {
			const element = document.querySelector("[data-map]");
			if (!element) return null;
			const rect = element.getBoundingClientRect();
			return { width: Math.round(rect.width), height: Math.round(rect.height) };
		});
		const buildFile = `${out}/hue-building-${state}.jpg`;
		await tab.locator("[data-map]").screenshot({ path: buildFile, type: "jpeg", quality: 82, timeout: 90000 });
		const bw = buildBox?.width ?? 677;
		const bh = buildBox?.height ?? 833;
		const listingBuilding = await buildingStats(buildFile, { left: Math.round(bw * 0.44), top: Math.round(bh * 0.44), width: Math.round(bw * 0.12), height: Math.round(bh * 0.14) });

		// The home tour view's building cluster, from the home capture already written.
		const homeFile = `${out}/sky-${state}-desktop.jpg`;
		const homeBuilding = await buildingStats(homeFile, { left: Math.round(1440 * 0.4), top: Math.round(900 * 0.38), width: Math.round(1440 * 0.26), height: Math.round(900 * 0.28) });

		const seaHue = Math.round(hueOf(seaMean) * 10) / 10;
		const jungleHue = Math.round(hueOf(jungleMean) * 10) / 10;
		const seaOk = seaHue >= 155 && seaHue <= 215;
		const jungleOk = state === "night" ? jungleHue >= 150 && jungleHue <= 225 : jungleHue >= 55 && jungleHue <= 140;
		const faceOk = (faces) => faces.shaded.lum >= 0.55 && faces.shaded.sat <= 0.22 && faces.lit.lum >= 0.6 && faces.lit.lum > faces.shaded.lum;
		const buildingOk = state === "night" || (faceOk(townBuilding) && faceOk(listingBuilding));
		gradeStates.push({ state, seaHue, jungleHue, homeBuilding, townBuilding, listingBuilding, seaOk, jungleOk, buildingOk, files: [homeFile, townFile, townBuildFile, buildFile] });
		await context.close();
	}
	const gradeOk = gradeStates.length === 4 && gradeStates.every((row) => row.seaOk && row.jungleOk && row.buildingOk);
	report.grade = { states: gradeStates, gradeOk };
	console.log(
		`grade: ${gradeStates
			.map((row) => `${row.state} sea ${row.seaHue}° jungle ${row.jungleHue}° wall home ${row.homeBuilding.shaded.lum}/${row.homeBuilding.shaded.sat} town ${row.townBuilding.shaded.lum}/${row.townBuilding.shaded.sat} listing ${row.listingBuilding.shaded.lum}/${row.listingBuilding.shaded.sat}`)
			.join(" · ")} ${gradeOk ? "ok" : "FAIL"}`,
	);

	const seaShots = [];
	for (const mode of ["calm", "rough"]) {
		const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
		const tab = await context.newPage();
		await tab.goto(`${base}/?t=2026-12-07T12:30${mode === "rough" ? "&sea=rough" : ""}`, { waitUntil: "load", timeout: 120000 });
		await tab.waitForFunction(() => window.__atlasSun && document.querySelector("[data-map]")?.classList.contains("is-live"), null, { timeout: 30000 }).catch(() => {});
		await tab.waitForTimeout(1200);
		const info = await tab.evaluate(() => ({
			sea: document.querySelector("[data-sea]")?.textContent?.replace(/\s+/g, " ").trim() ?? null,
			attribution: document.querySelector("[data-sea-attribution]")?.textContent?.trim() ?? null,
			runtime: window.__atlasSea ?? null,
		}));
		const box = await tab.evaluate(() => {
			const element = document.querySelector("[data-map]");
			if (!element) return null;
			const rect = element.getBoundingClientRect();
			return { x: Math.round(rect.x + rect.width * 0.55), y: Math.round(rect.y + rect.height * 0.32), width: Math.round(rect.width * 0.4), height: Math.round(rect.height * 0.38) };
		});
		const file = `${out}/sea-${mode}-desktop.jpg`;
		if (box) await tab.screenshot({ path: file, clip: box, type: "jpeg", quality: 82 });
		seaShots.push({ mode, info, file });
		await context.close();
	}
	// Today's Tulum reading, as the live marine row has it, captured from the town map.
	{
		const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
		const tab = await context.newPage();
		await tab.goto(`${base}/towns/tulum?t=2026-12-07T12:30`, { waitUntil: "load", timeout: 120000 });
		await tab.waitForTimeout(1200);
		await tab.evaluate(() => document.querySelector("[data-map]")?.scrollIntoView({ block: "center" })).catch(() => {});
		await tab.waitForFunction(() => window.__atlasSun && document.querySelector("[data-map]")?.classList.contains("is-live"), null, { timeout: 30000 }).catch(() => {});
		await tab.waitForTimeout(1000);
		const info = await tab.evaluate(() => ({
			sea: document.querySelector("[data-sea]")?.textContent?.replace(/\s+/g, " ").trim() ?? null,
			attribution: document.querySelector("[data-sea-attribution]")?.textContent?.trim() ?? null,
			runtime: window.__atlasSea ?? null,
		}));
		const box = await tab.evaluate(() => {
			const element = document.querySelector("[data-map]");
			if (!element) return null;
			const rect = element.getBoundingClientRect();
			const x = Math.max(0, Math.min(window.innerWidth - 240, Math.round(rect.x + 10)));
			const y = Math.max(0, Math.min(window.innerHeight - 180, Math.round(rect.y + 10)));
			const width = Math.max(220, Math.min(560, Math.round(rect.width - 20), window.innerWidth - x - 10));
			const height = Math.max(140, Math.min(230, window.innerHeight - y - 10));
			return { x, y, width, height };
		});
		const file = `${out}/sea-tulum-desktop.jpg`;
		if (box) await tab.screenshot({ path: file, clip: box, type: "jpeg", quality: 82 });
		seaShots.push({ mode: "tulum", info, file });
		await context.close();
	}
	// The Bacalar lagoon: calm, no wave line, the sea pattern still.
	{
		const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
		const tab = await context.newPage();
		await tab.goto(`${base}/towns/bacalar?t=2026-12-07T12:30`, { waitUntil: "load", timeout: 120000 });
		await tab.waitForTimeout(1200);
		await tab.evaluate(() => document.querySelector("[data-map]")?.scrollIntoView({ block: "center" })).catch(() => {});
		await tab.waitForFunction(() => window.__atlasSun && document.querySelector("[data-map]")?.classList.contains("is-live"), null, { timeout: 30000 }).catch(() => {});
		await tab.waitForTimeout(1000);
		const info = await tab.evaluate(() => ({
			sea: document.querySelector("[data-sea]")?.textContent?.replace(/\s+/g, " ").trim() ?? null,
			attribution: document.querySelector("[data-sea-attribution]")?.textContent?.trim() ?? null,
			runtime: window.__atlasSea ?? null,
		}));
		const box = await tab.evaluate(() => {
			const element = document.querySelector("[data-map]");
			if (!element) return null;
			const rect = element.getBoundingClientRect();
			const x = Math.max(0, Math.min(window.innerWidth - 240, Math.round(rect.x + 10)));
			const y = Math.max(0, Math.min(window.innerHeight - 180, Math.round(rect.y + 10)));
			const width = Math.max(220, Math.min(560, Math.round(rect.width - 20), window.innerWidth - x - 10));
			const height = Math.max(140, Math.min(230, window.innerHeight - y - 10));
			return { x, y, width, height };
		});
		const file = `${out}/sea-bacalar-desktop.jpg`;
		if (box) await tab.screenshot({ path: file, clip: box, type: "jpeg", quality: 82 });
		seaShots.push({ mode: "bacalar", info, file });
		await context.close();
	}
	const calm = seaShots.find((row) => row.mode === "calm");
	const rough = seaShots.find((row) => row.mode === "rough");
	const tulum = seaShots.find((row) => row.mode === "tulum");
	const bacalar = seaShots.find((row) => row.mode === "bacalar");
	const seaOk = Boolean(
		calm &&
			rough &&
			tulum &&
			bacalar &&
			calm.info.runtime &&
			rough.info.runtime &&
			rough.info.runtime.waveHeight > calm.info.runtime.waveHeight &&
			calm.info.sea !== rough.info.sea &&
			tulum.info.sea &&
			/^(Waves|Oleaje) [\d.,]+ m · [\d.,]+ s · (from|del) [A-Z]+ \([\d.]+°\) · (sea|mar) [\d.,]+ °C$/.test(tulum.info.sea) &&
			bacalar.info.runtime?.sourceKind === "lagoon" &&
			bacalar.info.runtime?.animated === false &&
			/^(Lagoon|Laguna) · /.test(bacalar.info.sea ?? ""),
	);
	report.sea = { seaShots, seaOk, tulum: tulum?.info ?? null, bacalar: bacalar?.info ?? null };
	console.log(`sea: ${seaShots.map((row) => `${row.mode} ${row.info.runtime?.waveHeight ?? "?"} m (${row.info.sea ?? "no line"})`).join(" · ")} ${seaOk ? "ok" : "FAIL"}`);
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
			sea: window.__atlasSea ?? null,
		};
	});
	const staticFrame = Boolean(
		first &&
			after.camera &&
			Math.abs(first.center.lng - after.camera.center.lng) < 0.00001 &&
			Math.abs(first.center.lat - after.camera.center.lat) < 0.00001 &&
			after.scanAnimation === "none" &&
			!after.birds &&
			after.sea?.animated === false &&
			after.sea?.updates === 0 &&
			!errors.length,
	);
	report.reducedMotion = { staticFrame, first, after, errors };
	console.log(`reduced motion static frame: ${staticFrame ? "ok" : "FAIL"} (scan ${after.scanAnimation}, birds ${after.birds}, sea ${after.sea?.animated ? "animated" : "static"})`);
	await context.close();
}

// ---------- round 10: the instrument (readouts, deep link, timeline, idle) ----------
const instrument = { readoutsOk: false, deepLinkOk: false, timelineOk: false, keyboardOk: false, idleOk: false, idleFrames: -1, errors: [] };
{
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
	const tab = await context.newPage();
	tab.on("pageerror", (error) => instrument.errors.push(String(error)));
	await tab.goto(`${base}/?t=2026-12-07T12:30#maia/waves`, { waitUntil: "load", timeout: 120000 });
	await tab.waitForFunction(() => window.__atlasTour && window.__atlasReadout, null, { timeout: 30000 }).catch(() => {});
	await tab.waitForTimeout(1400);
	const state = await tab.evaluate(() => ({
		hash: location.hash,
		slug: window.__atlasTour?.slug,
		active: window.__atlasReadout?.active,
		sea: window.__atlasSea?.active,
		ticks: document.querySelectorAll(".ca-timeline__tick").length,
		marker: Boolean(document.querySelector("[data-timeline-marker]")),
		rail: document.querySelectorAll("[data-readout]").length,
		pressed: [...document.querySelectorAll("[data-readout]")].filter((button) => button.getAttribute("aria-pressed") === "true").length,
	}));
	instrument.deepLinkOk = state.hash === "#maia/waves" && state.slug === "maia" && state.active === "waves" && state.sea === true && state.pressed === 1;
	instrument.readoutsOk = state.rail === 6;
	instrument.timelineOk = state.ticks === 148 && state.marker;
	await tab.keyboard.press("3");
	await tab.waitForTimeout(300);
	const key = await tab.evaluate(() => ({ active: window.__atlasReadout?.active, hash: location.hash }));
	instrument.keyboardOk = key.active === "sun" && key.hash.endsWith("/sun");
	await tab.evaluate(() => {
		const track = document.querySelector("[data-timeline-track]");
		const rect = track.getBoundingClientRect();
		track.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, clientX: rect.left + rect.width * 0.5, pointerId: 1 }));
	});
	await tab.waitForTimeout(500);
	const scrubbed = await tab.evaluate(() => window.__atlasTour?.index ?? -1);
	instrument.timelineOk = instrument.timelineOk && Math.abs(scrubbed - 74) <= 1;
	await tab.keyboard.press("Escape");
	// The scrub above already paused the tour; pressing Space here would resume it.
	await tab.evaluate(() => { if (window.__atlasTour?.playing) document.dispatchEvent(new KeyboardEvent("keydown", { code: "Space", bubbles: true })); });
	await tab.waitForTimeout(3200);
	// Idle means the tiles are in, not that the camera stopped: wait for MapLibre's own idle.
	await tab.waitForFunction(() => window.__atlasMap?.raw?.areTilesLoaded?.() === true, null, { timeout: 20000 }).catch(() => {});
	await tab.waitForTimeout(800);
	const idle = await tab.evaluate(() => window.__atlasFrames ?? 0);
	await tab.waitForTimeout(5000);
	const idle2 = await tab.evaluate(() => window.__atlasFrames ?? 0);
	await tab.waitForTimeout(5000);
	const idle3 = await tab.evaluate(() => window.__atlasFrames ?? 0);
	// A late tile can render once after arrival; the steady-state window must be zero.
	instrument.idleFirst = idle2 - idle;
	instrument.idleFrames = idle3 - idle2;
	instrument.idleOk = instrument.idleFrames === 0 && !instrument.errors.length;
	await context.close();
}
console.log(`instrument: readouts ${instrument.readoutsOk ? "ok" : "FAIL"} · deep link ${instrument.deepLinkOk ? "ok" : "FAIL"} · timeline ${instrument.timelineOk ? "ok" : "FAIL"} · keyboard ${instrument.keyboardOk ? "ok" : "FAIL"} · idle ${instrument.idleFrames} frames (first window ${instrument.idleFirst ?? "?"}) ${instrument.idleOk ? "ok" : "FAIL"}${instrument.errors.length ? ` · errors ${instrument.errors.slice(0, 2).join(" | ")}` : ""}`);
const instrumentOk = instrument.readoutsOk && instrument.deepLinkOk && instrument.timelineOk && instrument.keyboardOk && instrument.idleOk;

// ---------- round 10b: horizon, overlaps, readout layers, globe ----------
const round10b = { horizon: null, overlaps: [], phone: null, readouts: {}, globe: null, errors: [] };
{
	const boxesOf = async (tab) => tab.evaluate(() => {
		const sels = { title: ".ca-home__panel", inst: ".ca-instrument", chip: ".ca-chip", timeline: ".ca-timeline", card: ".ca-tour", br: ".ca-map__hud--br", tl: ".ca-map__hud--tl" };
		const out = {};
		for (const [key, sel] of Object.entries(sels)) {
			const el = document.querySelector(sel);
			if (!el) continue;
			const rect = el.getBoundingClientRect();
			const style = getComputedStyle(el);
			if (style.display === "none" || rect.width < 2 || rect.height < 2) continue;
			out[key] = { x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.width), h: Math.round(rect.height) };
		}
		return out;
	});
	const overlapsOf = (boxes) => {
		const keys = Object.keys(boxes);
		const found = [];
		for (let i = 0; i < keys.length; i += 1) for (let j = i + 1; j < keys.length; j += 1) {
			const a = boxes[keys[i]];
			const b = boxes[keys[j]];
			const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
			const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
			if (ix > 1 && iy > 1) found.push(`${keys[i]}~${keys[j]}`);
		}
		return found;
	};
	for (const [name, width, height] of [["desktop", 1440, 900], ["phone", 390, 844]]) {
		for (const [locale, path] of [["en", "/"], ["es", "/es"]]) {
			const context = await browser.newContext({ viewport: { width, height } });
			const tab = await context.newPage();
			tab.on("pageerror", (error) => round10b.errors.push(String(error)));
			await tab.goto(`${base}${path}?t=2026-12-07T12:30`, { waitUntil: "load", timeout: 120000 });
			await tab.waitForFunction(() => document.querySelector("[data-map]")?.classList.contains("is-live"), null, { timeout: 30000 }).catch(() => {});
			await tab.waitForTimeout(1400);
			const boxes = await boxesOf(tab);
			const overlaps = overlapsOf(boxes);
			if (overlaps.length) round10b.overlaps.push({ name, locale, overlaps });
			if (name === "phone") {
				const strip = await tab.evaluate(() => Math.round(document.querySelector("[data-map]")?.getBoundingClientRect().height ?? 0));
				const oneLine = await tab.evaluate(() => {
					const el = document.querySelector(".ca-instrument .ca-inst__tr");
					return el ? Math.round(el.getBoundingClientRect().height) <= 26 : false;
				});
				if (locale === "en") round10b.phone = { strip, oneLine };
				else round10b.phone = { ...(round10b.phone ?? {}), stripEs: strip, oneLineEs: oneLine };
			}
			if (name === "desktop" && locale === "en") {
				await tab.screenshot({ path: `${out}/round10b-horizon.png`, type: "png", timeout: 90000 });
				const { data, info } = await sharp(`${out}/round10b-horizon.png`).raw().toBuffer({ resolveWithObject: true });
				const rows = {};
				for (const xf of [0.45, 0.55, 0.65]) {
					const x = Math.round(info.width * xf);
					let found = null;
					for (let y = 180; y < Math.round(info.height * 0.4); y += 1) {
						const o = (y * info.width + x) * info.channels;
						const lum = 0.2126 * data[o] + 0.7152 * data[o + 1] + 0.0722 * data[o + 2];
						if (lum < 200) { found = y; break; }
					}
					rows[`x${Math.round(xf * 100)}`] = found;
				}
				const centre = rows.x55;
				const rise = centre !== null && rows.x45 !== null && rows.x65 !== null ? Math.min(rows.x45, rows.x65) - centre : -1;
				const horizonOk = centre !== null && centre >= 0.18 * info.height && centre <= 0.28 * info.height && rise >= 12;
				round10b.horizon = { rows, rise, horizonOk };
			}
			await context.close();
		}
	}

	// Each readout must change at least 3% of the map's pixels against no readout.
	{
		const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
		const tab = await context.newPage();
		tab.on("pageerror", (error) => round10b.errors.push(String(error)));
		await tab.goto(`${base}/?t=2026-12-07T12:30`, { waitUntil: "load", timeout: 120000 });
		await tab.waitForFunction(() => document.querySelector("[data-map]")?.classList.contains("is-live"), null, { timeout: 30000 }).catch(() => {});
		await tab.waitForTimeout(1200);
		await tab.keyboard.press("Space");
		await tab.waitForTimeout(3000);
		await tab.waitForFunction(() => window.__atlasMap?.raw?.areTilesLoaded?.() === true, null, { timeout: 20000 }).catch(() => {});
		await tab.waitForTimeout(800);
		const baseFile = `${out}/round10b-base.png`;
		await tab.locator("[data-map]").screenshot({ path: baseFile, timeout: 90000 });
		const baseline = await sharp(baseFile).raw().toBuffer({ resolveWithObject: true });
		for (const id of ["waves", "sea", "sun", "beach", "median", "fx"]) {
			await tab.evaluate((readout) => document.querySelector(`[data-readout="${readout}"]`)?.click(), id);
			await tab.waitForTimeout(1500);
			const file = `${out}/round10b-${id}.png`;
			await tab.locator("[data-map]").screenshot({ path: file, timeout: 90000 });
			const other = await sharp(file).raw().toBuffer({ resolveWithObject: true });
			const w = Math.min(baseline.info.width, other.info.width);
			const h = Math.min(baseline.info.height, other.info.height);
			const ch = baseline.info.channels;
			let changed = 0;
			for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) {
				const o = (y * baseline.info.width + x) * ch;
				const q = (y * other.info.width + x) * ch;
				const delta = Math.max(Math.abs(baseline.data[o] - other.data[q]), Math.abs(baseline.data[o + 1] - other.data[q + 1]), Math.abs(baseline.data[o + 2] - other.data[q + 2]));
				if (delta > 6) changed += 1;
			}
			round10b.readouts[id] = Math.round((changed / (w * h)) * 1000) / 10;
			await tab.evaluate(() => document.querySelector(".ca-rail__item[aria-pressed='true']")?.click());
			await tab.waitForTimeout(400);
		}
		await context.close();
	}

	// The overview at z9 must use the globe projection and hide the basemap place labels.
	{
		const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
		const tab = await context.newPage();
		await tab.goto(`${base}/?t=2026-12-07T12:30&zoom=9`, { waitUntil: "load", timeout: 120000 });
		await tab.waitForTimeout(3000);
		const globe = await tab.evaluate(() => ({
			className: document.querySelector(".ca-map")?.classList.contains("ca-map--globe") ?? false,
			projection: window.__atlasMap?.raw?.getProjection?.()?.type ?? null,
			places: window.__atlasMap?.raw?.getLayoutProperty?.("places", "visibility") ?? null,
		}));
		round10b.globe = { ...globe, globeOk: globe.className && globe.projection === "globe" && globe.places === "none" };
		await context.close();
	}
}
const readoutsOk = Object.values(round10b.readouts).length === 6 && Object.values(round10b.readouts).every((pct) => pct >= 3);
const round10bOk = round10b.overlaps.length === 0 && (round10b.phone?.strip ?? 0) >= 300 && round10b.phone?.oneLine === true && round10b.phone?.oneLineEs === true && readoutsOk && round10b.globe?.globeOk === true && round10b.errors.length === 0;
console.log(`round 10b: horizon ${JSON.stringify(round10b.horizon)} · overlaps ${round10b.overlaps.length} · phone ${JSON.stringify(round10b.phone)} · readouts ${JSON.stringify(round10b.readouts)} · globe ${JSON.stringify(round10b.globe)}`);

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
		!run.priceAreaOk ||
		!run.developerOk ||
		!run.splitOk ||
		!run.keyFiguresOk ||
		!run.sizeNoteOk ||
		!run.bedsNoteOk ||
		!run.readoutOk ||
		!run.tourAreaOk ||
		!run.listingAreaOk ||
		!run.townAreaOk ||
		!run.sunHudOk ||
		!run.seaHudOk ||
		!run.seaAttributionOk ||
		!run.galleryOk ||
		!run.descriptionOk ||
		!run.unitsNoteOk ||
		!run.internalNoticeOk ||
		!run.sourceFormatOk ||
		!run.aroundOk ||
		!run.brochureOk ||
		!run.skipRestOk ||
		!run.skipFocusOk ||
		!run.captureOk ||
		!run.lcpOk ||
		!run.clsOk ||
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
		report.tour?.cls <= 0.001 &&
		!report.tour?.errors.length,
);
const sunOk = report.sun?.sunOk === true;
const seaOk = report.sea?.seaOk === true;
const nightOk = report.night?.nightOk === true;
const gradeOk = report.grade?.gradeOk === true;
console.log(`\n${report.runs.length} runs, ${failures.length} with failures${reducedOk ? "" : ", reduced-motion FAIL"}${tourOk ? "" : ", tour FAIL"}${sunOk ? "" : ", sun FAIL"}${seaOk ? "" : ", sea FAIL"}${nightOk ? "" : ", night FAIL"}${gradeOk ? "" : ", grade FAIL"}${instrumentOk ? "" : ", instrument FAIL"}${round10bOk ? "" : ", round10b FAIL"}`);
for (const failure of failures) console.log("FAIL", failure.page, failure.locale, failure.viewport, JSON.stringify({ status: failure.status, h1: failure.h1Count, overflow: failure.overflowX, forbidden: failure.forbidden, errors: failure.errors.slice(0, 2), map: failure.map }));
process.exit(failures.length || !reducedOk || !tourOk || !sunOk || !seaOk || !nightOk || !gradeOk || !instrumentOk || !round10bOk ? 1 : 0);
