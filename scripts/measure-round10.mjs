/**
 * Round 10 budgets: LCP, CLS, long tasks, idle frames and flight FPS.
 *
 *   cd /home/admin/shot && node /home/admin/hp-atlas/scripts/measure-round10.mjs <base> [outJson]
 *
 * Phone = 390×844 with 4× CPU throttling and SwiftShader, as the brief requires. FPS is
 * counted during the tour's own flight (the auto-advance), not a synthetic animation.
 */
import { createRequire } from "node:module";
import { writeFileSync } from "node:fs";

const require = createRequire("/home/admin/shot/");
const { chromium } = require("playwright");

const base = process.argv[2] ?? "http://127.0.0.1:4341";
const outFile = process.argv[3] ?? "";
const sun = "2026-12-07T12:30";

const browser = await chromium.launch({ args: ["--disable-gpu", "--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--no-sandbox"] });
const rows = [];

async function pageFor(width, height, throttle) {
	const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
	const page = await context.newPage();
	if (throttle) {
		const session = await context.newCDPSession(page);
		await session.send("Emulation.setCPUThrottlingRate", { rate: throttle });
	}
	await page.addInitScript(() => {
		window.__long = [];
		new PerformanceObserver((list) => {
			for (const entry of list.getEntries()) window.__long.push(Math.round(entry.duration));
		}).observe({ type: "longtask", buffered: true });
	});
	return { context, page };
}

async function open(page, path) {
	await page.goto(`${base}${path}?t=${sun}`, { waitUntil: "load", timeout: 120000 });
	await page.waitForFunction(() => document.querySelector("[data-map]")?.classList.contains("is-live"), null, { timeout: 30000 }).catch(() => {});
	await page.waitForTimeout(1200);
}

for (const [name, width, height, throttle] of [["desktop", 1440, 900, 0], ["phone", 390, 844, 4]]) {
	const { context, page } = await pageFor(width, height, throttle);
	await open(page, "/");
	const metrics = await page.evaluate(async () => {
		const nav = performance.getEntriesByType("navigation")[0];
		const resources = performance.getEntriesByType("resource").map((entry) => ({ name: entry.name, transfer: entry.transferSize ?? 0 }));
		const lcp = await new Promise((resolve) => {
			const seen = [];
			const observer = new PerformanceObserver((list) => seen.push(...list.getEntries()));
			observer.observe({ type: "largest-contentful-paint", buffered: true });
			setTimeout(() => {
				observer.disconnect();
				const last = seen.at(-1);
				resolve(last ? { time: Math.round(last.startTime), element: last.element?.tagName ?? "" } : null);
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
			js: resources.filter((entry) => /\.js(\?|$)/.test(entry.name)).reduce((sum, entry) => sum + entry.transfer, 0),
			css: resources.filter((entry) => /\.css(\?|$)/.test(entry.name)).reduce((sum, entry) => sum + entry.transfer, 0),
			map: resources.filter((entry) => entry.name.includes("/atlas-map/")).reduce((sum, entry) => sum + entry.transfer, 0),
			lcp,
			cls,
			long: window.__long.slice(),
		};
	});

	// Idle: pause the tour, let the arrival ease finish, then count frames over 5 s.
	await page.keyboard.press("Space");
	await page.waitForTimeout(3000);
	const idleStart = await page.evaluate(() => window.__atlasFrames ?? 0);
	await page.waitForTimeout(5000);
	const idleEnd = await page.evaluate(() => window.__atlasFrames ?? 0);

	// FPS during the tour's own flight: wait for the auto-advance (playing) and count frames.
	await page.keyboard.press("Space");
	const before = await page.evaluate(() => window.__atlasTour?.index ?? -1);
	await page.waitForFunction((index) => (window.__atlasTour?.index ?? index) !== index, before, { timeout: 9000 }).catch(() => {});
	const fps = await page.evaluate(async () => {
		let frames = 0;
		const began = performance.now();
		await new Promise((resolve) => {
			const tick = () => {
				frames += 1;
				if (performance.now() - began < 2200) requestAnimationFrame(tick);
				else resolve(null);
			};
			requestAnimationFrame(tick);
		});
		return Math.round((frames / (performance.now() - began)) * 1000);
	});
	rows.push({ viewport: name, ...metrics, idleFrames: idleEnd - idleStart, flightFps: fps, js: Math.round(metrics.js), css: Math.round(metrics.css), map: Math.round(metrics.map) });
	await context.close();
}

// The town map's floor, measured on the same phone profile.
{
	const { context, page } = await pageFor(390, 844, 4);
	await open(page, "/towns/playa-del-carmen");
	const fps = await page.evaluate(async () => {
		let frames = 0;
		const began = performance.now();
		await new Promise((resolve) => {
			const tick = () => {
				frames += 1;
				if (performance.now() - began < 2000) requestAnimationFrame(tick);
				else resolve(null);
			};
			requestAnimationFrame(tick);
		});
		return Math.round((frames / (performance.now() - began)) * 1000);
	});
	rows.push({ viewport: "town-phone", flightFps: fps });
	await context.close();
}

await browser.close();
for (const row of rows) console.log(JSON.stringify(row));
if (outFile) writeFileSync(outFile, JSON.stringify(rows, null, 1));
