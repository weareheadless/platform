/**
 * A throttled-phone FPS estimate for the Atlas map, on the built Worker.
 *
 *   cd /home/admin/shot && node /home/admin/hp-atlas/scripts/measure-fps.mjs http://127.0.0.1:4341
 *
 * 390×844, DPR 2, 4× CPU slowdown (CDP), 10 s of rAF deltas while the home tour moves and
 * on the static town map. This host has no GPU: Chromium rasterises with SwiftShader, so the
 * numbers are a floor, not a mid-range phone. The map bytes come from the resource timings.
 */
import { createRequire } from "node:module";
const require = createRequire("/home/admin/shot/");
const { chromium } = require("playwright");

const base = process.argv[2] ?? "http://127.0.0.1:4341";
const browser = await chromium.launch({ args: ["--disable-gpu", "--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--no-sandbox"] });

async function measure(path, label, waitFor) {
	const context = await browser.newContext({
		viewport: { width: 390, height: 844 },
		deviceScaleFactor: 2,
		isMobile: true,
		hasTouch: true,
		userAgent: "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36",
	});
	const page = await context.newPage();
	const cdp = await context.newCDPSession(page);
	await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
	await page.goto(`${base}${path}`, { waitUntil: "load", timeout: 120000 });
	await page.evaluate(() => document.querySelector("[data-map]")?.scrollIntoView({ block: "center" }));
	await page.waitForFunction(waitFor, null, { timeout: 40000 }).catch(() => {});
	await page.waitForTimeout(2500);
	await page.evaluate(() => {
		window.__frames = [];
		let last = performance.now();
		const tick = (time) => {
			window.__frames.push(time - last);
			last = time;
			if (window.__frames.length < 700) requestAnimationFrame(tick);
		};
		requestAnimationFrame(tick);
	});
	await page.waitForTimeout(10000);
	const result = await page.evaluate(() => {
		const frames = (window.__frames || []).filter((delta) => delta > 0).sort((a, b) => a - b);
		const mean = frames.reduce((sum, value) => sum + value, 0) / (frames.length || 1);
		const at = (q) => frames[Math.min(frames.length - 1, Math.floor(frames.length * q))] ?? 0;
		const resources = performance.getEntriesByType("resource");
		const mapBytes = resources.filter((entry) => entry.name.includes("/atlas-map/")).reduce((sum, entry) => sum + (entry.transferSize || 0), 0);
		return {
			frames: frames.length,
			meanMs: Math.round(mean * 10) / 10,
			fps: Math.round((1000 / mean) * 10) / 10,
			p50: Math.round((1000 / (at(0.5) || 1)) * 10) / 10,
			p95Ms: Math.round(at(0.95) * 10) / 10,
			mapBytes,
			live: document.querySelector("[data-map]")?.classList.contains("is-live") ?? false,
			heights: window.__atlasMap?.layers?.includes("heights-3d") ?? false,
		};
	});
	console.log(`${label}: ${JSON.stringify(result)}`);
	await context.close();
	return result;
}

const home = await measure("/", "home tour 390×844 4× CPU", () => window.__atlasTour && document.querySelector("[data-map]")?.classList.contains("is-live"));
const town = await measure("/towns/playa-del-carmen", "town map 390×844 4× CPU", () => document.querySelector("[data-map]")?.classList.contains("is-live"));
console.log(JSON.stringify({ home, town, note: "Chromium SwiftShader software WebGL on a shared 6-core box; a floor, not a phone." }));
await browser.close();
