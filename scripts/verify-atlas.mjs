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
	// A content page is a still: no map JavaScript, no tiles. Only /map carries the live map.
	{ name: "home", path: "/", plate: true },
	{ name: "listings", path: "/listings", plate: true },
	{ name: "listing-fresh", path: "/listings/kolmena", states: ["fresh"], plate: true },
	{ name: "listing-stale", path: "/listings/xkaa-tulum", states: ["stale"], plate: true },
	{ name: "listing-expired", path: "/listings/yuum-lum", states: ["expired"], plate: true },
	{ name: "listing-unknown", path: "/listings/vibbe", states: ["unknown"], plate: true },
	{ name: "towns", path: "/towns" },
	{ name: "town", path: "/towns/playa-del-carmen", plate: true },
	{ name: "town-small", path: "/towns/tulum", plate: true },
	{ name: "pulse", path: "/pulse" },
	{ name: "method", path: "/method" },
	{ name: "not-found", path: "/nope", status: 404 },
	{ name: "map", path: "/map", map: true },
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
// Every assertion this run evaluated, by name, so the summary is a count and not a feeling.
const tally = { total: 0, failed: 0, failures: [] };
const record = (where, key, ok) => {
	tally.total += 1;
	if (!ok) {
		tally.failed += 1;
		tally.failures.push(`${where} ${key}`);
	}
};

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
					const scrollBefore = window.__lastScroll ?? window.scrollY;
					const scrolled = Math.round(window.scrollY - scrollBefore);
					for (const entry of list.getEntries()) {
						// A shift whose only source is the document root is the viewport moving (a
						// scroll or scroll anchoring), not content reflowing: CLS does not count it.
						const rootOnly = entry.sources?.length > 0 && entry.sources.every((source) => {
							const node = source.node;
							if (!node || node === document.body || node === document.documentElement) return true;
							// A source that moved by exactly the scroll delta is the viewport moving.
							const dy = source.currentRect && source.previousRect ? Math.round(source.currentRect.y - source.previousRect.y) : 0;
							return dy !== 0 && dy === scrolled;
						});
						if (!entry.hadRecentInput && !rootOnly) {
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
					window.__lastScroll = window.scrollY;
				}).observe({ type: "layout-shift", buffered: true });
				window.__lcp = null;
				new PerformanceObserver((list) => {
					const entries = list.getEntries();
					const last = entries[entries.length - 1];
					if (last) window.__lcp = { time: Math.round(last.startTime), size: last.size, url: last.url, element: last.element ? last.element.tagName + (last.element.currentSrc ? ` ${last.element.currentSrc.slice(0, 120)}` : "") : null, inWidget: Boolean(last.element?.closest?.("[data-tour-widget]")), inFirstPhoto: Boolean(last.element?.closest?.(".ca-listing-gallery__item") && last.element.closest(".ca-listing-gallery__item") === document.querySelector(".ca-listing-gallery__item")),
					inPlate: Boolean(last.element?.closest?.(".ca-plate")), text: last.element?.textContent?.slice(0, 90) ?? null };
				}).observe({ type: "largest-contentful-paint", buffered: true });
				// The worst main-thread task the page produced: a content page must not spend
				// its first seconds parsing a map bundle.
				window.__long = [];
				new PerformanceObserver((list) => {
					for (const entry of list.getEntries()) window.__long.push({ start: Math.round(entry.startTime), duration: Math.round(entry.duration) });
				}).observe({ type: "longtask", buffered: true });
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
					homeHero: rect(document.querySelector(".ca-home-hero")),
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
					descriptionParagraphs: document.querySelectorAll("[data-description] .ca-prose").length,
					descriptionDeclared: Number(document.querySelector("[data-description]")?.dataset.paragraphs ?? 0),
					descriptionText: document.querySelector("[data-description]")?.textContent ?? "",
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
					start: Math.round(entry.startTime),
				}));
				const nav = performance.getEntriesByType("navigation")[0];
				const fcp = Math.round(performance.getEntriesByName("first-contentful-paint")[0]?.startTime ?? 0);
				// The still and its pins: the page's own evidence that it is a plate, not a map.
				const pinEls = [...document.querySelectorAll("[data-pin]")];
				const pins = {
					count: pinEls.length,
					plate: Boolean(document.querySelector("[data-plate]")),
					plateSrc: document.querySelector("[data-plate] img")?.currentSrc ?? null,
					inside: pinEls.every((element) => {
						const x = Number(element.getAttribute("data-pin-x"));
						const y = Number(element.getAttribute("data-pin-y"));
						return Number.isFinite(x) && Number.isFinite(y) && x >= -1 && x <= 101 && y >= -1 && y <= 101;
					}),
				};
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
					fcp,
					long: window.__long ?? [],
					pins,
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
			// The home hero is a still (Plate) with the copy over it: it starts at the top of the
			// page and the h1 is inside the first viewport, below the header.
			const heroOk =
				page.name !== "home" ||
				Boolean(
					firstView.homeHero &&
						firstView.header &&
						firstView.homeHero.top <= firstView.header.bottom + 1 &&
						firstView.homeHero.height >= (viewport.width <= 860 ? 220 : 380) &&
						firstView.h1 &&
						firstView.h1.top >= 0 &&
						firstView.h1.top < viewport.height - 40 &&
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
			const maskOk = page.name !== "home" || !page.map || metrics.homeMask;
			// A listing page's readout comes from that listing's own POI record. The home tour's
			// first stop is whichever development the catalogue orders first, and a translated
			// record can carry no per-listing POI block at all (es/maia does not), in which case
			// the design falls back to the town layer — also a catalogue source, with the same
			// name and distance. Either recorded source is accepted; an empty one is not.
			const poiOk = page.name.startsWith("listing-") ? metrics.poiSource === "listing" || metrics.poiSource === "layer" : true;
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
				!page.map ||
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
				(firstView.gallery.items >= 1 &&
					(firstView.gallery.items < 3 || firstView.gallery.scrollWidth > firstView.gallery.clientWidth) &&
					firstView.gallery.widths.every((width) => width >= 280) &&
					firstView.gallery.scan &&
					!firstView.gallery.alts.some((alt) => /panoram|360|equirect/i.test(alt)) &&
					galleryDupes.length === 0);
			const descriptionOk =
				!listingPage ||
				(firstView.description
					? firstView.descriptionParagraphs >= 2 &&
						firstView.descriptionParagraphs === firstView.descriptionDeclared &&
						!/<[a-z/][^>]*>/i.test(firstView.descriptionText) &&
						!/alpha paragraph|lorem ipsum|beta bold/i.test(firstView.descriptionText)
					: true);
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
				(firstView.around.rows >= (metrics.poiSource === "layer" ? 2 : 5) &&
					firstView.around.distances.length === firstView.around.rows &&
					firstView.around.distances.every((distance) => /\d/.test(distance)) &&
					Boolean(firstView.around.attribution));
			const brochureOk = !listingPage || (firstView.brochure && !firstView.documentLink);
			const skipRestOk = !metrics.skip || (metrics.skip.width <= 1 && /inset/.test(metrics.skip.clip));
			const lcpOk =
				!listingPage ||
				Boolean(
					metrics.lcp &&
						(metrics.lcp.inFirstPhoto || metrics.lcp.inPlate || (!/^IMG/.test(metrics.lcp.element ?? "") && !/ca-map/.test(metrics.lcp.element ?? ""))) &&
						(!metrics.atlasMap?.liveAt || metrics.lcp.time < metrics.atlasMap.liveAt),
				);
			const clsOk = metrics.cls <= 0.001;

			// The architecture, asserted: a content page is a plate and its pins, and it never
			// touches the map bundle or the shared map asset set. /map is the one exception,
			// and it may only start that work after the page has painted.
			const mapRequests = metrics.resources.filter((r) => /maplibre|atlas-map|\/map-client/i.test(r.name));
			const noMapOk = page.map ? true : mapRequests.length === 0;
			const mapAfterPaintOk =
				!page.map ||
				(metrics.fcp > 0 && mapRequests.length > 0 && mapRequests.every((r) => r.start >= metrics.fcp) && metrics.resources.filter((r) => /maplibre/i.test(r.name)).length > 0);
			const plateRequests = metrics.resources.filter((r) => r.name.includes("/atlas-plates/") && r.transfer > 0);
			const plateOk =
				!page.plate ||
				(plateRequests.length > 0 &&
					Boolean(metrics.pins.plate) &&
					/\/atlas-plates\/[a-f0-9]+\/plates\//.test(metrics.pins.plateSrc ?? "") &&
					metrics.pins.count >= 1 &&
					metrics.pins.inside &&
					!metrics.brokenImages.some((src) => src.includes("/atlas-plates/")));
			const worstLong = metrics.long.reduce((worst, task) => (task.duration > worst.duration ? task : worst), { start: 0, duration: 0 });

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
				statusOk,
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
				noMapOk,
				mapAfterPaintOk,
				plateOk,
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
				fcp: metrics.fcp,
				long: metrics.long,
				worstLong,
				pins: metrics.pins,
				docHeight: metrics.docHeight,
				bytes: { html: metrics.htmlBytes, js, css, images, map: mapBytes, requests: files },
				shots: [`${out}/${slug}-fold.jpg`, `${out}/${slug}.jpg`],
			};
			report.runs.push(result);
			// One entry per assertion: the booleans on the run, plus the four checks the run
			// line prints that are not stored as booleans.
			for (const [key, ok] of Object.entries(result)) {
				if (typeof ok === "boolean" && key !== "overflowX") record(slug, key, ok);
			}
			record(slug, "h1", metrics.h1Count === 1);
			record(slug, "overflow", !metrics.overflowX);
			record(slug, "forbidden", forbidden.length === 0);
			record(slug, "errors", relevantErrors.length === 0);

			const flag = (ok) => (ok ? "ok" : "FAIL");
			console.log(
				`${slug.padEnd(34)} ${flag(statusOk)} ${status}  h1:${flag(metrics.h1Count === 1)}${metrics.h1Count}  overflow:${flag(!metrics.overflowX)}  forbidden:${flag(forbidden.length === 0)}${forbidden.length ? `(${forbidden.join(",")})` : ""}  cls:${metrics.cls}  live:${flag(liveOk)}  map:${flag(mapOk)}  heights:${flag(heightsOk && fieldsOk)}  states:${flag(statesOk && stateTextOk)}  fx:${flag(currencyOk && sourceCurrencyOk)}  data:${flag(localeDataOk)}  legend:${flag(legendOk)}  mask:${flag(maskOk)}  poi:${flag(poiOk)}  row:${flag(rowOk)}  contrast:${flag(metrics.contrastFailures.length === 0)}  lang:${flag(langOk)}  brand:${flag(brandOk)}  gutter:${flag(gutterOk)}  hero:${flag(heroOk)}  listing:${flag(listingOk)}  town:${flag(townOk)}  spacing:${flag(mixOk && histOk)}  units:${flag(tourAreaOk && listingAreaOk && townAreaOk)}  plate:${flag(plateOk)}${page.plate ? `(${metrics.pins.count})` : ""}  nomap:${flag(noMapOk)}${page.map ? `  mapafterpaint:${flag(mapAfterPaintOk)}` : ""}  long:${worstLong.duration}ms${listingPage ? ` area:${flag(priceAreaOk)} kf:${flag(keyFiguresOk && sizeNoteOk && bedsNoteOk)} readout:${flag(readoutOk)} sun:${flag(sunHudOk)} sea:${flag(seaHudOk && seaAttributionOk)} gallery:${flag(galleryOk)} desc:${flag(descriptionOk)} notice:${flag(internalNoticeOk)} around:${flag(aroundOk)} src:${flag(sourceFormatOk)} skip:${flag(skipRestOk && skipFocusOk)} capture:${flag(captureOk)} lcp:${flag(lcpOk)} cls0:${flag(clsOk)}` : ""}  err:${relevantErrors.length}  html:${Math.round(metrics.htmlBytes / 1024)}k js:${Math.round(js / 1024)}k css:${Math.round(css / 1024)}k img:${Math.round(images / 1024)}k map:${Math.round(mapBytes / 1024)}k`,
			);
			await context.close();
		}
	}
}

// --- the Spanish chrome: a known English chrome string must not survive on /es ---
const CHROME_EN = ["Listings", "Towns", "Pulse", "Method", "Map", "Index", "Data", "What is measured", "Freshness", "Currency", "Sources", "How this works", "What is around", "Riviera Maya, measured.", "Every listing, measured.", "Facts keep their source currency and date.", "Straight-line distances", "No routing, no ratings", "Nearby places"];
const chrome = { pages: [], failures: [] };
{
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
	const tab = await context.newPage();
	for (const path of ["/es", "/es/listings", "/es/listings/kolmena", "/es/towns", "/es/towns/tulum", "/es/pulse", "/es/method", "/es/map"]) {
		await tab.goto(`${base}${path}`, { waitUntil: "load", timeout: 120000 });
		await tab.waitForTimeout(500);
		const found = await tab.evaluate((labels) => {
			const text = document.body.innerText;
			return labels.filter((label) => {
				const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
				return new RegExp(`(^|[^\\p{L}])${escaped}([^\\p{L}]|$)`, "u").test(text);
			});
		}, CHROME_EN);
		chrome.pages.push({ path, found });
		if (found.length) chrome.failures.push({ path, found });
	}
	await context.close();
}
const chromeOk = chrome.failures.length === 0;
for (const page of chrome.pages) record(`chrome ${page.path}`, "noEnglishChrome", page.found.length === 0);
console.log(`chrome: ${chrome.pages.length} Spanish pages · ${chromeOk ? "no English chrome" : `FAIL ${JSON.stringify(chrome.failures)}`}`);

// --- no JavaScript: the pages are server-rendered, so a crawler that runs no script still
// gets the content, the plate and its pins (and /map gets its data, not a live canvas) ---
const noJs = { pages: [], failures: [] };
{
	const pages = [
		{ path: "/", plate: true },
		{ path: "/listings", plate: true },
		{ path: "/listings/kolmena", plate: true, prose: true },
		{ path: "/towns/tulum", plate: true },
		{ path: "/pulse" },
		{ path: "/method" },
		{ path: "/map", map: true },
	];
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, javaScriptEnabled: false });
	const tab = await context.newPage();
	for (const page of pages) {
		const response = await tab.goto(`${base}${page.path}`, { waitUntil: "load", timeout: 120000 });
		const state = await tab.evaluate(() => ({
			h1Count: document.querySelectorAll("h1").length,
			h1: document.querySelector("h1")?.textContent?.trim() ?? null,
			text: document.body.innerText.trim().length,
			plate: Boolean(document.querySelector("[data-plate] img")),
			pins: document.querySelectorAll("[data-pin]").length,
			prose: document.querySelectorAll("[data-description] .ca-prose").length,
			mapFigure: Boolean(document.querySelector("[data-map]")),
			mapLive: Boolean(document.querySelector("[data-map].is-live, .maplibregl-canvas")),
		}));
		const ok =
			response?.status() === 200 &&
			state.h1Count === 1 &&
			Boolean(state.h1) &&
			state.text > 400 &&
			(!page.plate || (state.plate && state.pins > 0)) &&
			(!page.prose || state.prose >= 2) &&
			(!page.map || (state.mapFigure && !state.mapLive));
		noJs.pages.push({ ...page, status: response?.status() ?? 0, state, ok });
		record(`nojs ${page.path}`, "serverContent", ok);
		if (!ok) noJs.failures.push({ path: page.path, status: response?.status() ?? 0, state });
	}
	await context.close();
}
const noJsOk = noJs.failures.length === 0;
console.log(`no-js: ${noJs.pages.length} pages · ${noJsOk ? "full content" : `FAIL ${JSON.stringify(noJs.failures)}`}`);

// --- the selected development's places, in the Explorer: boxes, clipping, contrast ---
const poiStates = [];
{
	const srgbPoi = (value) => { const x = value / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; };
	const lumPoi = (color) => 0.2126 * srgbPoi(color.r) + 0.7152 * srgbPoi(color.g) + 0.0722 * srgbPoi(color.b);
	const ratioPoi = (a, b) => { const l1 = lumPoi(a); const l2 = lumPoi(b); return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05); };
	const parsePoi = (value) => {
		const match = /rgba?\(([^)]+)\)/.exec(value || "");
		if (!match) return null;
		const parts = match[1].split(/[,\s/]+/).filter(Boolean).map(Number);
		return { r: parts[0] ?? 0, g: parts[1] ?? 0, b: parts[2] ?? 0 };
	};
	const overlapPoi = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
	for (const locale of ["en", "es"]) {
		for (const viewport of viewports) {
			const context = await browser.newContext({ viewport: { width: viewport.width, height: viewport.height } });
			const tab = await context.newPage();
			const errors = [];
			tab.on("pageerror", (error) => errors.push(String(error)));
			await tab.goto(`${base}${locale === "es" ? "/es" : ""}/map?city=tulum&dev=yuum-lum&t=2026-12-07T12:30`, { waitUntil: "load", timeout: 120000 });
			await tab.waitForFunction(() => (window.__atlasPois?.placed ?? 0) > 0, null, { timeout: 30000 }).catch(() => {});
			await tab.waitForTimeout(900);
			const state = await tab.evaluate(() => {
				const box = (element) => {
					if (!element) return null;
					const r = element.getBoundingClientRect();
					return r.width && r.height ? { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) } : null;
				};
				const chips = [...document.querySelectorAll("[data-poi]")].map((holder) => {
					const chip = holder.querySelector(".ca-poi__chip");
					const label = holder.querySelector(".ca-poi__label");
					const visible = chip && !chip.hidden && chip.getBoundingClientRect().width > 0;
					return visible ? { text: label.textContent.trim(), rect: box(chip), color: getComputedStyle(label).color, background: getComputedStyle(chip).backgroundColor } : null;
				}).filter(Boolean);
				return {
					chips,
					map: box(document.querySelector("[data-map]")),
					panel: box(document.querySelector(".ca-explore")),
					rail: box(document.querySelector(".ca-instrument")),
					state: window.__atlasPois ?? null,
					dev: document.querySelector("[data-poi-dev] .ca-poi-dev__label")?.textContent?.trim() ?? null,
					labels: [...document.querySelectorAll("[data-poi] .ca-poi__label")].map((element) => element.textContent.trim()),
				};
			});
			const overlaps = [];
			for (let i = 0; i < state.chips.length; i += 1) for (let j = i + 1; j < state.chips.length; j += 1) if (overlapPoi(state.chips[i].rect, state.chips[j].rect)) overlaps.push([state.chips[i].text, state.chips[j].text]);
			const clipped = state.chips.filter((chip) => chip.rect.x < state.map.x || chip.rect.y < state.map.y || chip.rect.x + chip.rect.w > state.map.x + state.map.w || chip.rect.y + chip.rect.h > state.map.y + state.map.h).map((chip) => chip.text);
			const underPanel = state.panel ? state.chips.filter((chip) => overlapPoi(chip.rect, state.panel)).map((chip) => chip.text) : [];
			const underRail = state.rail ? state.chips.filter((chip) => overlapPoi(chip.rect, state.rail)).map((chip) => chip.text) : [];
			const contrasts = state.chips.map((chip) => Math.round(ratioPoi(parsePoi(chip.color), parsePoi(chip.background)) * 100) / 100);
			const minContrast = contrasts.length ? Math.min(...contrasts) : null;
			const row = {
				locale,
				viewport: `${viewport.width}x${viewport.height}`,
				shown: state.state?.shown ?? 0,
				placed: state.chips.length,
				total: state.state?.total ?? 0,
				dev: state.dev,
				labels: state.labels,
				overlaps,
				clipped,
				underPanel,
				underRail,
				minContrast,
				errors,
				ok: state.state?.shown === 6 && state.chips.length >= 5 && !overlaps.length && !clipped.length && !underPanel.length && !underRail.length && minContrast !== null && minContrast >= 4.5 && !errors.length,
			};
			poiStates.push(row);
			record(`pois ${locale}-${viewport.name}`, "chips", row.ok);
			console.log(`pois ${locale}-${viewport.name}: shown ${row.shown} placed ${row.placed} · overlaps ${overlaps.length} · clipped ${clipped.length} · panel ${underPanel.length} · rail ${underRail.length} · contrast ${minContrast}:1 ${row.ok ? "ok" : "FAIL"}`);
			await context.close();
		}
	}
}
report.chrome = chrome;
report.pois = poiStates;
report.noJs = noJs;
report.tally = tally;
const poisOk = poiStates.length === 4 && poiStates.every((row) => row.ok);

await browser.close();
writeFileSync(`${out}/report.json`, JSON.stringify(report, null, 1));const failures = report.runs.filter(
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
		!run.noMapOk ||
		!run.mapAfterPaintOk ||
		!run.plateOk ||
		!run.heightsOk ||
		!run.mapOk ||
		!run.townOk ||
		!run.mixOk ||
		!run.histOk,
);
console.log(`\n${report.runs.length} runs · ${tally.total} checks, ${tally.failed} failed${chromeOk ? "" : " · chrome FAIL"}${poisOk ? "" : " · pois FAIL"}${noJsOk ? "" : " · no-js FAIL"}`);
for (const name of tally.failures) console.log("FAIL", name);
for (const failure of failures) console.log("FAIL run", failure.page, failure.locale, failure.viewport, JSON.stringify({ status: failure.status, h1: failure.h1Count, overflow: failure.overflowX, forbidden: failure.forbidden, errors: failure.errors.slice(0, 2), map: failure.map }));
process.exit(tally.failed || failures.length ? 1 : 0);
