/**
 * Page weight per page type, cold and warm.
 *
 *   cd /home/admin/shot && node /home/admin/hp-atlas/scripts/measure-page-weight.mjs <base> [outJson]
 *
 * For each page (home, town, listing) it opens a fresh browser context and loads the page
 * once (cold: empty cache), then loads it again in the same context (warm: second view, the
 * immutable map base comes from the HTTP cache). Bytes are transfer sizes from Resource
 * Timing, so they are what crossed the wire, gzip included; inline CSS is added to the CSS
 * column because it is part of the HTML but is CSS the page ships.
 *
 * LCP is the largest-contentful-paint entry; CLS is the sum of layout-shift entries with no
 * recent input. The fixed sun time keeps the HUD from changing between runs.
 */
import { createRequire } from "node:module";
import { writeFileSync } from "node:fs";

const require = createRequire("/home/admin/shot/");
const { chromium } = require("playwright");

const base = process.argv[2] ?? "http://127.0.0.1:4341";
const outFile = process.argv[3] ?? "";
const sun = "2026-12-07T12:30";
const pages = [
	["home", "/"],
	["town", "/towns/playa-del-carmen"],
	["listing", "/listings/kolmena"],
];
const viewports = [
	["desktop", 1440, 900],
	["phone", 390, 844],
];

const browser = await chromium.launch({ args: ["--disable-gpu", "--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--no-sandbox"] });

async function measure(context, path) {
	const tab = await context.newPage();
	const errors = [];
	tab.on("pageerror", (error) => errors.push(String(error)));
	await tab.goto(`${base}${path}?t=${sun}`, { waitUntil: "load", timeout: 120000 });
	await tab.waitForFunction(() => document.querySelector("[data-map]")?.classList.contains("is-live"), null, { timeout: 30000 }).catch(() => {});
	await tab.waitForTimeout(2500);
	const data = await tab.evaluate(async () => {
		const nav = performance.getEntriesByType("navigation")[0];
		const resources = performance.getEntriesByType("resource").map((entry) => ({
			name: entry.name,
			initiator: entry.initiatorType,
			transfer: entry.transferSize ?? 0,
			encoded: entry.encodedBodySize ?? 0,
			decoded: entry.decodedBodySize ?? 0,
		}));
		const inlineCss = [...document.querySelectorAll("style")].reduce((sum, node) => sum + new Blob([node.textContent ?? ""]).size, 0);
		const lcp = await new Promise((resolve) => {
			const seen = [];
			const observer = new PerformanceObserver((list) => seen.push(...list.getEntries()));
			observer.observe({ type: "largest-contentful-paint", buffered: true });
			setTimeout(() => {
				observer.disconnect();
				const last = seen.at(-1);
				resolve(last ? { time: Math.round(last.startTime), size: last.size, element: last.element?.tagName ?? "", url: last.url ?? "" } : null);
			}, 300);
		});
		const cls = await new Promise((resolve) => {
			let total = 0;
			const observer = new PerformanceObserver((list) => {
				for (const entry of list.getEntries()) if (!entry.hadRecentInput) total += entry.value;
			});
			observer.observe({ type: "layout-shift", buffered: true });
			setTimeout(() => {
				observer.disconnect();
				resolve(Math.round(total * 10000) / 10000);
			}, 300);
		});
		return {
			html: nav?.transferSize ?? 0,
			htmlEncoded: nav?.encodedBodySize ?? 0,
			inlineCss,
			resources,
			lcp,
			cls,
			live: Boolean(document.querySelector("[data-map]")?.classList.contains("is-live")),
		};
	});
	await tab.close();
	return { ...data, errors };
}

const sum = (list) => list.reduce((total, entry) => total + entry.transfer, 0);
const rows = [];
for (const [name, path] of pages) {
	for (const [viewport, width, height] of viewports) {
		const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
		const cold = await measure(context, path);
		const warm = await measure(context, path);
		await context.close();
		for (const [phase, data] of [["cold", cold], ["warm", warm]]) {
			const js = data.resources.filter((entry) => /\.js(\?|$)/.test(entry.name));
			const css = data.resources.filter((entry) => /\.css(\?|$)/.test(entry.name));
			const map = data.resources.filter((entry) => entry.name.includes("/atlas-map/") || entry.name.includes("pmtiles"));
			const img = data.resources.filter((entry) => entry.initiator === "img" || /\/_image\?/.test(entry.name));
			const fonts = data.resources.filter((entry) => /\.woff2?(\?|$)/.test(entry.name));
			rows.push({
				page: name,
				viewport,
				phase,
				html: data.html,
				css: Math.round(sum(css)) + data.inlineCss,
				inlineCss: data.inlineCss,
				externalCss: Math.round(sum(css)),
				js: Math.round(sum(js)),
				map: Math.round(sum(map)),
				img: Math.round(sum(img)),
				fonts: Math.round(sum(fonts)),
				requests: data.resources.length,
				lcp: data.lcp,
				cls: data.cls,
				live: data.live,
				errors: data.errors.length,
			});
		}
	}
}
await browser.close();

const kb = (bytes) => `${(bytes / 1024).toFixed(1)}`;
console.log("page     view     phase  html    css     js      map     img     fonts   req  LCP     CLS");
for (const row of rows) {
	console.log(
		`${row.page.padEnd(8)} ${row.viewport.padEnd(8)} ${row.phase.padEnd(6)} ${kb(row.html).padStart(6)}k ${kb(row.css).padStart(6)}k ${kb(row.js).padStart(6)}k ${kb(row.map).padStart(6)}k ${kb(row.img).padStart(6)}k ${kb(row.fonts).padStart(6)}k ${String(row.requests).padStart(3)}  ${String(row.lcp?.time ?? "-").padStart(5)}ms ${row.cls}`,
	);
}
if (outFile) writeFileSync(outFile, JSON.stringify(rows, null, 1));
