#!/usr/bin/env node
/**
 * P03 production-preview captures. Headed Chromium under Xvfb (SwiftShader), one browser at a
 * time. The base URL is the built preview behind scripts/atlas-dev/preview-proxy.mjs.
 *
 * To keep SwiftShader map initialisation affordable, each route is loaded once at the desktop
 * viewport (1440x900, DPR 1), then the same live page is resized to the phone viewport
 * (390x844, DPR 1) for its phone capture and scrolled-sheet view. CSS layout is width-driven;
 * the verify suite separately exercises isMobile/DPR2 contexts for all depths.
 *
 *   xvfb-run -a node docs/evidence/atlas-world-focus/P03/scripts/capture-focus.mjs BASE OUT [mode]
 */
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const base = (process.argv[2] ?? "http://127.0.0.1:4361").replace(/\/$/, "");
const out = process.argv[3] ?? "docs/evidence/atlas-world-focus/P03/shots";
const mode = process.argv[4] ?? "all";
mkdirSync(out, { recursive: true });

// Explicit scene clocks: every "day" route pins midday (12:30 America/Cancun) on the
// same date instead of inheriting the capture machine's wall clock; homeNight pins 21:00.
const DAY_CLOCK = "t=12:30&date=2026-12-12";
const NIGHT_CLOCK = "t=21:00&date=2026-12-12";
const routes = {
	region: `/explore?focus=unfolded&${DAY_CLOCK}`,
	city: `/explore?focus=unfolded&city=tulum&${DAY_CLOCK}`,
	hood: `/explore?focus=unfolded&city=tulum&hood=aldea%20zama&${DAY_CLOCK}`,
	home: `/explore?focus=unfolded&city=tulum&hood=aldea%20zama&dev=muwan&${DAY_CLOCK}`,
	homeEs: `/es/explore?focus=unfolded&city=tulum&hood=aldea%20zama&dev=muwan&${DAY_CLOCK}`,
	homeMxn: `/explore?focus=unfolded&city=tulum&hood=aldea%20zama&dev=muwan&units=mxn&${DAY_CLOCK}`,
	homeNight: `/explore?focus=unfolded&city=tulum&hood=aldea%20zama&dev=muwan&${NIGHT_CLOCK}`,
	homeNoFlag: `/explore?city=tulum&hood=aldea%20zama&dev=muwan&${DAY_CLOCK}`,
};

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

const metricsOf = (page, viewportName) =>
	page.evaluate((name) => {
		const panel = document.querySelector("[data-focus-panel]");
		const visible = (el) => {
			if (!el) return false;
			const style = getComputedStyle(el);
			const rect = el.getBoundingClientRect();
			return style.display !== "none" && style.visibility !== "hidden" && rect.width > 0 && rect.height > 0;
		};
		const headings = [...document.querySelectorAll("h1")].filter(visible).map((h) => h.textContent?.trim() ?? "");
		const params = new URLSearchParams(location.search);
		const rail = document.querySelector(".cw__rail");
		const context = document.querySelector(".cw__context");
		const map = document.querySelector("[data-workspace] [data-map]");
		return {
			viewport: name,
			url: location.href,
			clock: { t: params.get("t"), date: params.get("date") },
			title: document.title,
			panelDepth: panel?.getAttribute("data-focus-depth") ?? null,
			headings,
			railVisible: visible(rail),
			contextVisible: visible(context),
			focusStyles: [...document.querySelectorAll("style")].some((s) => s.textContent?.includes("cf__sheet")),
			focusCssBytes: [...document.querySelectorAll("style")].filter((s) => s.textContent?.includes("cf__sheet")).reduce((n, s) => n + (s.textContent?.length ?? 0), 0),
			overflowX: document.documentElement.scrollWidth > innerWidth + 1,
			scrollWidth: document.documentElement.scrollWidth,
			innerWidth,
			sheet: panel ? (() => { const r = panel.querySelector(".cf__sheet")?.getBoundingClientRect(); return r ? { top: Math.round(r.top), height: Math.round(r.height), width: Math.round(r.width) } : null; })() : null,
			panelRect: panel ? (() => { const r = panel.getBoundingClientRect(); return { top: Math.round(r.top), left: Math.round(r.left), width: Math.round(r.width), height: Math.round(r.height) }; })() : null,
			focusText: panel?.innerText?.replace(/\s+/g, " ").slice(0, 500) ?? null,
			links: panel ? panel.querySelectorAll("a").length : 0,
			buttons: panel ? panel.querySelectorAll("button").length : 0,
			workspace: Boolean(document.querySelector("[data-workspace]")),
			mapPresent: Boolean(map),
			mapLive: map?.dataset.atlasLive ?? null,
			mapReady: map?.dataset.atlasReady ?? null,
			mapDegraded: map?.dataset.atlasDegraded ?? null,
			mapCanvas: Boolean(map?.querySelector("canvas")),
			overviewVisible: visible(document.querySelector("[data-workspace] [data-overview]")),
			overviewText: document.querySelector("[data-workspace] [data-overview]")?.textContent?.trim() ?? null,
			attributionVisible: visible(document.querySelector("[data-workspace] .ca-map__attrib")),
			attributionText: document.querySelector("[data-workspace] .ca-map__attrib")?.textContent?.replace(/\s+/g, " ").trim().slice(0, 140) ?? null,
			placesCardVisible: visible(document.querySelector("[data-workspace] .cw__places-card")),
			noscriptVisible: Boolean(document.querySelector(".ca-map__noscript")) && visible(document.querySelector(".ca-map__noscript")),
			workspacePayloadFocus: Boolean(JSON.parse(document.querySelector("[data-workspace-data]")?.textContent ?? "{}").focus),
			panelLinksWithFocusFlag: panel ? [...panel.querySelectorAll('a[href*="/explore"]')].filter((a) => !(a.getAttribute("href") ?? "").includes("focus=unfolded")).length : null,
			hasConnectorSvg: Boolean(panel?.querySelector("svg line, line")),
		};
	}, viewportName);

const browser = await chromium.launch({
	headless: false,
	args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--disable-gpu-watchdog"],
});
const results = [];
const selected = mode === "all" ? Object.keys(routes) : mode.split(",");

for (const key of selected) {
	const route = routes[key];
	const locale = key.endsWith("Es") ? "es-MX" : "en-US";
	const context = await browser.newContext({
		viewport: DESKTOP,
		deviceScaleFactor: 1,
		locale,
		timezoneId: "America/Cancun",
	});
	const page = await context.newPage();
	page.setDefaultTimeout(400000);
	const pageErrors = [];
	page.on("pageerror", (error) => pageErrors.push(String(error).slice(0, 300)));
	page.on("console", (message) => { if (message.type() === "error") pageErrors.push(message.text().slice(0, 300)); });
	const url = `${base}${route}`;
	await page.goto(url, { waitUntil: "domcontentloaded", timeout: 400000 });
	await page.waitForTimeout(1800);
	// Wait for the existing map to become live (or its plausible degraded state); region has no map.
	// SwiftShader can take minutes to compile the world on this shared box, so this only caps the wait.
	await page.waitForFunction(() => {
		const map = document.querySelector("[data-map]");
		if (!map) return true;
		return map.dataset.atlasLive === "1" || map.dataset.atlasDegraded === "1";
	}, null, { timeout: 150000 }).catch(() => {});
	await page.waitForTimeout(1600);

	const desktopMetrics = await metricsOf(page, "desktop");
	const desktopFile = path.join(out, `${key}-desktop.jpg`);
	await page.screenshot({ path: desktopFile, type: "jpeg", quality: 90, timeout: 180000 });
	results.push({ key, viewport: "desktop", file: desktopFile, scrolledFile: null, metrics: desktopMetrics, pageErrors: [...pageErrors] });
	console.log("captured", key, "desktop", JSON.stringify({ depth: desktopMetrics.panelDepth, overflowX: desktopMetrics.overflowX, headings: desktopMetrics.headings, rail: desktopMetrics.railVisible, ctx: desktopMetrics.contextVisible, mapLive: desktopMetrics.mapLive, places: desktopMetrics.placesCardVisible, sheet: desktopMetrics.sheet, errors: pageErrors.length }));

	if (key !== "homeNoFlag") {
		await page.setViewportSize(PHONE);
		await page.waitForTimeout(1600);
		const phoneMetrics = await metricsOf(page, "phone");
		const phoneFile = path.join(out, `${key}-phone.jpg`);
		await page.screenshot({ path: phoneFile, type: "jpeg", quality: 90, timeout: 180000 });
		let scrolledFile = null;
		if (route.includes("focus=unfolded")) {
			const scrollInfo = await page.evaluate(() => {
				const sheet = document.querySelector(".cf__sheet");
				if (!sheet) return null;
				const max = Math.max(0, sheet.scrollHeight - sheet.clientHeight);
				sheet.scrollTop = Math.round(max * 0.55);
				return { scrollHeight: sheet.scrollHeight, clientHeight: sheet.clientHeight, max, scrollTop: sheet.scrollTop };
			});
			if (scrollInfo && scrollInfo.max > 0) {
				await page.waitForTimeout(250);
				scrolledFile = path.join(out, `${key}-phone-scrolled.jpg`);
				await page.screenshot({ path: scrolledFile, type: "jpeg", quality: 90, timeout: 180000 });
			}
			phoneMetrics.sheetScroll = scrollInfo;
		}
		results.push({ key, viewport: "phone", file: phoneFile, scrolledFile, metrics: phoneMetrics, pageErrors: [...pageErrors] });
		console.log("captured", key, "phone", JSON.stringify({ depth: phoneMetrics.panelDepth, overflowX: phoneMetrics.overflowX, headings: phoneMetrics.headings, rail: phoneMetrics.railVisible, ctx: phoneMetrics.contextVisible, mapLive: phoneMetrics.mapLive, places: phoneMetrics.placesCardVisible, sheet: phoneMetrics.sheet, scrolled: scrolledFile ? phoneMetrics.sheetScroll : null, errors: pageErrors.length }));
	}
	await context.close();
}

const payload = {
	schema: "atlas-world-focus/P03/capture/3",
	startedUtc: new Date().toISOString(),
	base,
	browserVersion: browser.version(),
	sceneClock: {
		timezone: "America/Cancun",
		day: { t: "12:30", date: "2026-12-12" },
		night: { t: "21:00", date: "2026-12-12" },
	},
	note: "Desktop 1440x900 DPR1 and phone 390x844 DPR1 from the same live page resize per route (headed Chromium under xvfb/SwiftShader); day routes pin t=12:30&date=2026-12-12, homeNight pins t=21:00&date=2026-12-12 (America/Cancun); verify suite covers isMobile/DPR2 layout separately.",
	results,
};
writeFileSync(path.join(out, "capture.json"), `${JSON.stringify(payload, null, 2)}\n`);
await browser.close();
