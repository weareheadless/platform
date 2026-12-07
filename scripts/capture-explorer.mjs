/** Explorer captures (never opened by the agent). */
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
const require = createRequire("/home/admin/shot/");
const { chromium } = require("playwright");
const base = process.argv[2] ?? "http://127.0.0.1:4341";
const out = process.argv[3] ?? "/home/admin/hp-atlas/shots/explorer";
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader"] });
const report = [];
async function shot(name, path, { width = 1440, height = 900, js = true, wait = 1600, click = null } = {}) {
	const context = await browser.newContext({ viewport: { width, height }, javaScriptEnabled: js });
	const tab = await context.newPage();
	await tab.goto(`${base}${path}`, { waitUntil: "load", timeout: 120000 });
	if (js) await tab.waitForFunction(() => document.querySelector("[data-map]")?.classList.contains("is-live"), null, { timeout: 30000 }).catch(() => {});
	await tab.waitForTimeout(wait);
	if (click) {
		await tab.click(click).catch(() => {});
		await tab.waitForLoadState("load").catch(() => {});
		await tab.waitForTimeout(wait);
	}
	const state = js ? await tab.evaluate(() => ({
		url: location.pathname + location.search,
		city: document.querySelector("[data-explorer]")?.dataset.city,
		dev: document.querySelector("[data-explorer]")?.dataset.dev,
		cards: document.querySelectorAll(".ca-card").length,
		selected: Boolean(document.querySelector(".ca-card.is-selected")),
		pois: document.querySelectorAll(".ca-pois li").length,
		camera: window.__atlasMap?.camera?.() ?? null,
		h1: document.querySelector("h1")?.textContent?.trim() ?? null,
	})) : {};
	await tab.screenshot({ path: `${out}/${name}.png`, fullPage: false, timeout: 120000 });
	report.push({ name, ...state });
	console.log(`${out}/${name}.png`, JSON.stringify(state));
	await context.close();
}
await shot("coast-desktop", "/?t=2026-12-07T12:30");
await shot("city-desktop", "/?city=tulum&t=2026-12-07T12:30");
await shot("selected-desktop", "/?city=tulum&t=2026-12-07T12:30", { click: ".ca-card__link" });
await shot("phone-sheet", "/?city=tulum&t=2026-12-07T12:30", { width: 390, height: 844 });
await shot("phone-selected", "/?city=tulum&t=2026-12-07T12:30", { width: 390, height: 844, click: ".ca-card__link" });
await shot("es-desktop", "/es?city=tulum&t=2026-12-07T12:30");
await shot("night-desktop", "/?city=tulum&t=2026-12-07T21:00");
await shot("nojs-city", "/?city=tulum", { js: false, wait: 800 });
await shot("tour-desktop", "/?t=2026-12-07T12:30", { click: "[data-play-tour]", wait: 1200 });
writeFileSync(`${out}/report.json`, JSON.stringify(report, null, 1));
await browser.close();
console.log(`${report.length} captures in ${out}`);
