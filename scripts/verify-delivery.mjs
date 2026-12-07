/**
 * Delivery, measured: what each page actually loads.
 *
 * The requirement is a page type, not a screenshot: a content page must ship no map JavaScript
 * and no map tiles, and its JavaScript must stay inside the budget; /map may carry the map
 * bundle, but only after first paint.
 *
 *   node scripts/verify-delivery.mjs [baseUrl]
 *
 * Prints, per page: bytes by type, JavaScript gzipped, long tasks, the LCP element, and any
 * map request. Exits non-zero if a content page loads a map, or a budget is exceeded.
 */
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";

const require = createRequire("/home/admin/shot/");
const { chromium } = require("playwright");

const base = process.argv[2] ?? "http://127.0.0.1:4341";
const out = "/home/admin/hp-atlas/shots/delivery";
mkdirSync(out, { recursive: true });

const JS_BUDGET_KB = 60;
const MAP_PATTERN = /\/atlas-map\/|maplibre|map-client|poi-overlay/i;

const contentPages = [
	{ name: "home", path: "/" },
	{ name: "city", path: "/towns/tulum" },
	{ name: "listing", path: "/listings/kolmena" },
	{ name: "index", path: "/listings" },
];

const browser = await chromium.launch({ args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader"] });
const report = { base, at: new Date().toISOString(), pages: [], map: null, failures: [] };

async function measure({ name, path, width = 1440, height = 900, mobile = false, wait = 2600 }) {
	const context = await browser.newContext({
		viewport: { width, height },
		deviceScaleFactor: 1,
		isMobile: mobile,
		hasTouch: mobile,
	});
	const tab = await context.newPage();
	const requests = [];
	const errors = [];
	tab.on("pageerror", (error) => errors.push(String(error)));
	tab.on("request", (request) => {
		requests.push({ url: request.url(), type: request.resourceType(), at: Date.now() });
	});
	tab.on("requestfinished", async (request) => {
		const entry = requests.find((row) => row.url === request.url() && !row.done);
		if (!entry) return;
		entry.done = true;
		try {
			const sizes = await request.sizes();
			entry.bytes = sizes.responseBodySize;
		} catch {
			entry.bytes = 0;
		}
	});
	await tab.addInitScript(() => {
		window.__long = [];
		new PerformanceObserver((list) => {
			for (const entry of list.getEntries()) window.__long.push({ start: Math.round(entry.startTime), duration: Math.round(entry.duration) });
		}).observe({ type: "longtask", buffered: true });
		window.__lcp = null;
		new PerformanceObserver((list) => {
			const last = list.getEntries().at(-1);
			if (last) window.__lcp = { time: Math.round(last.startTime), element: last.element ? `${last.element.tagName}.${String(last.element.className || "").slice(0, 40)}` : null, url: last.url ?? null };
		}).observe({ type: "largest-contentful-paint", buffered: true });
	});
	await tab.goto(`${base}${path}`, { waitUntil: "load", timeout: 180000 });
	await tab.waitForTimeout(wait);
	const timing = await tab.evaluate(() => {
		const nav = performance.getEntriesByType("navigation")[0];
		return {
			fcp: Math.round(performance.getEntriesByName("first-contentful-paint")[0]?.startTime ?? 0),
			load: Math.round(nav?.loadEventEnd ?? 0),
			long: window.__long ?? [],
			lcp: window.__lcp,
		};
	});
	const byType = {};
	let total = 0;
	let jsBytes = 0;
	const mapRequests = [];
	for (const request of requests) {
		if (!request.done) continue;
		const bytes = request.bytes ?? 0;
		const kind = request.type === "document" ? "html" : request.type;
		byType[kind] = (byType[kind] ?? 0) + bytes;
		total += bytes;
		if (request.type === "script") jsBytes += bytes;
		if (MAP_PATTERN.test(request.url)) mapRequests.push({ url: request.url.replace(base, ""), type: request.type, at: request.at });
	}
	const row = { name, path, viewport: `${width}x${height}`, totalBytes: total, byType, jsBytes, fcp: timing.fcp, lcp: timing.lcp, longTasks: timing.long.length, longMs: timing.long.reduce((sum, task) => sum + task.duration, 0), mapRequests, errors };
	report.pages.push(row);
	await context.close();
	return row;
}

const fmt = (bytes) => `${Math.round(bytes / 1024)} KB`;
for (const page of contentPages) {
	const row = await measure(page);
	const js = row.jsBytes / 1024;
	const ok = row.mapRequests.length === 0 && js <= JS_BUDGET_KB && !row.errors.length;
	if (!ok) report.failures.push({ page: page.name, mapRequests: row.mapRequests, jsKB: Math.round(js), errors: row.errors });
	console.log(
		`${page.name.padEnd(8)} ${fmt(row.totalBytes).padStart(7)} total · js ${js.toFixed(1)} KB (budget ${JS_BUDGET_KB}) · ` +
			Object.entries(row.byType).map(([kind, bytes]) => `${kind} ${fmt(bytes)}`).join(" · ") +
			` · long ${row.longTasks}/${row.longMs}ms · LCP ${row.lcp?.time ?? "?"}ms ${row.lcp?.element ?? ""} · map requests ${row.mapRequests.length} ${ok ? "ok" : "FAIL"}`,
	);
}
// A phone run for the heaviest content page: the same rules at 390 px.
{
	const row = await measure({ name: "listing-phone", path: "/listings/kolmena", width: 390, height: 844, mobile: true });
	const js = row.jsBytes / 1024;
	const ok = row.mapRequests.length === 0 && js <= JS_BUDGET_KB && !row.errors.length;
	if (!ok) report.failures.push({ page: "listing-phone", mapRequests: row.mapRequests, jsKB: Math.round(js), errors: row.errors });
	console.log(`${"listing-phone".padEnd(8)} ${fmt(row.totalBytes).padStart(7)} total · js ${js.toFixed(1)} KB · long ${row.longTasks}/${row.longMs}ms · LCP ${row.lcp?.time ?? "?"}ms · map requests ${row.mapRequests.length} ${ok ? "ok" : "FAIL"}`);
}

// /map: the map bundle must arrive after first paint, and the camera must go to the coordinate.
{
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
	const tab = await context.newPage();
	const requests = [];
	tab.on("request", (request) => requests.push({ url: request.url().replace(base, ""), type: request.resourceType(), at: Date.now() }));
	const started = Date.now();
	await tab.addInitScript(() => {
		window.__lcp = null;
		new PerformanceObserver((list) => {
			const last = list.getEntries().at(-1);
			if (last) window.__lcp = { time: Math.round(last.startTime), element: last.element ? `${last.element.tagName}.${String(last.element.className || "").slice(0, 40)}` : null };
		}).observe({ type: "largest-contentful-paint", buffered: true });
	});
	await tab.goto(`${base}/map?lat=20.21&lon=-87.46&zoom=15&pitch=60`, { waitUntil: "load", timeout: 180000 });
	const loadAt = Date.now();
	await tab.waitForFunction(() => document.querySelector("[data-map]")?.classList.contains("is-live"), null, { timeout: 60000 }).catch(() => {});
	await tab.waitForTimeout(2500);
	const state = await tab.evaluate(() => ({
		camera: window.__atlasMap?.camera?.() ?? null,
		live: document.querySelector("[data-map]")?.classList.contains("is-live") ?? false,
		lcp: window.__lcp ?? null,
		fcp: Math.round(performance.getEntriesByName("first-contentful-paint")[0]?.startTime ?? 0),
		load: Math.round(performance.getEntriesByType("navigation")[0]?.loadEventEnd ?? 0),
	}));
	const mapBundle = requests.filter((request) => /maplibre/i.test(request.url));
	const bundleAfterPaint = mapBundle.length > 0 && mapBundle.every((request) => request.at - started > (state.fcp || 0));
	const target = { lng: -87.46, lat: 20.21 };
	const camera = state.camera;
	const moved = Boolean(camera && Math.abs(camera.center.lng - target.lng) < 0.002 && Math.abs(camera.center.lat - target.lat) < 0.002 && Math.abs(camera.zoom - 15) < 0.6);
	report.map = { live: state.live, camera, mapBundle: mapBundle.map((request) => request.url), bundleAfterPaint, fcp: state.fcp, load: state.load, lcp: state.lcp, moved, movedAtMs: Date.now() - started };
	if (!state.live || !bundleAfterPaint || !moved) report.failures.push({ page: "map", live: state.live, bundleAfterPaint, moved, camera });
	console.log(`map      live ${state.live} · maplibre ${mapBundle.length} request(s) after FCP (${state.fcp}ms) ${bundleAfterPaint ? "ok" : "FAIL"} · camera ${camera ? `${camera.center.lng.toFixed(4)},${camera.center.lat.toFixed(4)} z${camera.zoom.toFixed(2)}` : "none"} ${moved ? "ok" : "FAIL"}`);
	await tab.screenshot({ path: `${out}/map-desktop.png`, timeout: 120000 });
	await context.close();
}

await browser.close();
writeFileSync(`${out}/delivery.json`, JSON.stringify(report, null, 1));
console.log(`\n${report.pages.length} content pages + /map · ${report.failures.length ? `${report.failures.length} FAIL` : "all within budget"}`);
if (report.failures.length) console.log(JSON.stringify(report.failures, null, 1));
process.exit(report.failures.length ? 1 : 0);
