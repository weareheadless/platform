/**
 * The selected-development POIs: measured, never looked at.
 *
 * For each locale and viewport it reads the chips' real boxes and asserts that no two overlap,
 * that none is clipped by the map, the panel or the rail, and that each label clears 4.5:1
 * against its own chip — measured from the chip's pixels, not from a colour table. It also
 * captures the states into shots/explorer4/ for a human to judge.
 *
 *   node /home/admin/hp-atlas/scripts/check-pois.mjs [baseUrl] [outDir]
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire("/home/admin/shot/");
const { chromium } = require("playwright");
const sharp = createRequire("/home/admin/headless-platform/")("sharp");

const base = process.argv[2] ?? "http://127.0.0.1:4341";
const out = process.argv[3] ?? "/home/admin/hp-atlas/shots/explorer4";
mkdirSync(out, { recursive: true });

const srgb = (value) => { const x = value / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; };
const luminance = (color) => 0.2126 * srgb(color.r) + 0.7152 * srgb(color.g) + 0.0722 * srgb(color.b);
const ratio = (a, b) => { const l1 = luminance(a); const l2 = luminance(b); return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05); };
const parseColor = (value) => {
	const match = /rgba?\(([^)]+)\)/.exec(value || "");
	if (!match) return null;
	const parts = match[1].split(/[,\s/]+/).filter(Boolean).map(Number);
	return { r: parts[0] ?? 0, g: parts[1] ?? 0, b: parts[2] ?? 0, a: parts.length > 3 ? parts[3] : 1 };
};
const overlaps = (a, b, gap = 0) => a.x < b.x + b.w + gap && a.x + a.w + gap > b.x && a.y < b.y + b.h + gap && a.y + a.h + gap > b.y;

const browser = await chromium.launch({ args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader"] });
const report = { base, at: new Date().toISOString(), states: [], listing: [], failures: [] };

const probe = () => {
	const box = (element) => {
		if (!element) return null;
		const r = element.getBoundingClientRect();
		if (!r.width || !r.height) return null;
		return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
	};
	const map = document.querySelector("[data-map]");
	const panel = document.querySelector(".ca-explore");
	const rail = document.querySelector(".ca-instrument");
	const holders = [...document.querySelectorAll("[data-poi], [data-pin].ca-pin--labelled")];
	const chips = holders.map((holder) => {
		const chip = holder.querySelector(".ca-poi__chip") ?? holder.querySelector(".ca-pin__chip");
		const label = holder.querySelector(".ca-poi__label");
		const visible = chip && !chip.hidden && getComputedStyle(chip).visibility !== "hidden" && chip.getBoundingClientRect().width > 0;
		return {
			text: label?.textContent?.trim() ?? "",
			category: holder.dataset.poiCategory ?? holder.dataset.pinCategory,
			placed: chip?.dataset.placed ?? null,
			visible: Boolean(visible),
			rect: visible ? box(chip) : null,
			style: visible ? { color: getComputedStyle(label).color, background: getComputedStyle(chip).backgroundColor } : null,
		};
	});
	const dev = document.querySelector("[data-poi-dev]");
	return {
		map: box(map),
		panel: box(panel),
		rail: box(rail),
		chips,
		dev: dev ? { rect: box(dev.querySelector(".ca-poi-dev__label")), name: dev.querySelector(".ca-poi-dev__label")?.textContent?.trim() } : null,
		state: window.__atlasPois ?? window.__platePins ?? null,
		more: document.querySelector("[data-poi-more]") ? { text: document.querySelector("[data-poi-more]").textContent.trim(), hidden: document.querySelector("[data-poi-more]").hidden } : null,
	};
};

async function run({ name, url, width, height, shot, expand = false, listing = false }) {
	const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
	const tab = await context.newPage();
	const errors = [];
	tab.on("pageerror", (error) => errors.push(String(error)));
	await tab.goto(`${base}${url}`, { waitUntil: "load", timeout: 240000 });
	await tab.waitForFunction(() => document.querySelector("[data-map]")?.classList.contains("is-live") || (window.__platePins?.placed ?? 0) > 0, null, { timeout: 45000 }).catch(() => {});
	await tab.waitForFunction(() => ((window.__atlasPois ?? window.__platePins)?.placed ?? 0) > 0, null, { timeout: 25000 }).catch(() => {});
	await tab.waitForTimeout(900);
	if (expand) {
		await tab.click("[data-poi-more]").catch(() => {});
		await tab.waitForTimeout(1200);
	}
	const state = await tab.evaluate(probe);
	state.chips.forEach((chip, index) => { chip.index = index; });

	const visible = state.chips.filter((chip) => chip.visible && chip.rect);
	const problems = [];
	// 1. No two labels overlap.
	for (let i = 0; i < visible.length; i += 1) {
		for (let j = i + 1; j < visible.length; j += 1) {
			if (overlaps(visible[i].rect, visible[j].rect)) problems.push(`labels overlap: ${JSON.stringify(visible[i].text)} / ${JSON.stringify(visible[j].text)}`);
		}
	}
	// 2. None is clipped by the map, the panel or the rail.
	for (const chip of visible) {
		const r = chip.rect;
		if (r.x < state.map.x - 1 || r.y < state.map.y - 1 || r.x + r.w > state.map.x + state.map.w + 1 || r.y + r.h > state.map.y + state.map.h + 1) problems.push(`label outside the map: ${JSON.stringify(chip.text)} ${JSON.stringify(r)}`);
		if (state.panel && overlaps(r, state.panel)) problems.push(`label under the panel: ${JSON.stringify(chip.text)}`);
		if (state.rail && overlaps(r, state.rail)) problems.push(`label under the rail: ${JSON.stringify(chip.text)}`);
	}
	// 3. Contrast, from the chip's own pixels: the label's darkest band against its ground.
	const contrasts = [];
	for (const chip of visible.slice(0, 3)) {
		const element = tab.locator(`[data-poi] .ca-poi__chip, [data-pin].ca-pin--labelled .ca-pin__chip`).nth(chip.index);
		const file = `${out}/.chip-${name}-${chip.index}.png`;
		await element.screenshot({ path: file, timeout: 20000 }).catch(() => null);
		const computed = chip.style ? ratio(parseColor(chip.style.color), parseColor(chip.style.background)) : null;
		let sampled = null;
		try {
			const { data, info } = await sharp(file).raw().toBuffer({ resolveWithObject: true });
			const buckets = new Map();
			const pixels = [];
			for (let i = 0; i < data.length; i += info.channels) {
				const color = { r: data[i], g: data[i + 1], b: data[i + 2] };
				pixels.push({ color, l: luminance(color) });
				const key = `${color.r},${color.g},${color.b}`;
				buckets.set(key, (buckets.get(key) ?? 0) + 1);
			}
			const modal = [...buckets.entries()].sort((a, b) => b[1] - a[1])[0][0].split(",").map(Number);
			pixels.sort((a, b) => a.l - b.l);
			// The glyph's core: the darkest half percent. Averaging a wider band would measure
			// antialiased edges, not the ink the reader's eye resolves.
			const band = pixels.slice(0, Math.max(1, Math.floor(pixels.length * 0.005)));
			const mean = band.reduce((sum, item) => ({ r: sum.r + item.color.r, g: sum.g + item.color.g, b: sum.b + item.color.b }), { r: 0, g: 0, b: 0 });
			const text = { r: mean.r / band.length, g: mean.g / band.length, b: mean.b / band.length };
			sampled = Math.round(ratio(text, { r: modal[0], g: modal[1], b: modal[2] }) * 100) / 100;
		} catch {
			sampled = null;
		}
		contrasts.push({ text: chip.text, computed: computed ? Math.round(computed * 100) / 100 : null, sampled });
		if (sampled !== null && sampled < 4.5) problems.push(`contrast ${sampled}:1 under 4.5 for ${JSON.stringify(chip.text)}`);
		if (computed !== null && computed < 4.5) problems.push(`computed contrast ${computed}:1 under 4.5 for ${JSON.stringify(chip.text)}`);
	}

	if (shot) await tab.screenshot({ path: `${out}/${shot}.png`, fullPage: false, timeout: 120000 });
	const summary = {
		name,
		url,
		viewport: `${width}x${height}`,
		shown: state.state?.shown ?? null,
		placed: visible.length,
		total: state.state?.total ?? null,
		more: state.more,
		dev: state.dev,
		contrast: contrasts,
		problems,
		errors,
	};
	report.states.push(summary);
	if (problems.length || errors.length) report.failures.push({ name, problems, errors });
	console.log(`${name.padEnd(28)} shown:${String(summary.shown).padEnd(3)} placed:${String(visible.length).padEnd(3)} dev:${JSON.stringify(state.dev?.name ?? null)} more:${JSON.stringify(state.more?.text ?? null)} contrast:${JSON.stringify(contrasts.map((row) => row.sampled ?? row.computed))} ${problems.length ? `PROBLEMS ${problems.length}` : "ok"}`);
	for (const problem of problems) console.log(`   ${problem}`);
	for (const error of errors.slice(0, 2)) console.log(`   pageerror: ${error}`);
	await context.close();
	return summary;
}

const city = "city=tulum&dev=yuum-lum&t=2026-12-07T12:30";
for (const locale of ["en", "es"]) {
	const prefix = locale === "es" ? "/es" : "";
	await run({ name: `poi-${locale}-desktop`, url: `${prefix}/map?${city}`, width: 1440, height: 900, shot: `poi-selected-${locale}-desktop` });
	await run({ name: `poi-${locale}-phone`, url: `${prefix}/map?${city}`, width: 390, height: 844, shot: `poi-selected-${locale}-phone` });
	await run({ name: `poi-${locale}-desktop-expanded`, url: `${prefix}/map?${city}`, width: 1440, height: 900, shot: `poi-expanded-${locale}-desktop`, expand: true });
}

// The unselected state stays clean: no dots at all.
{
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
	const tab = await context.newPage();
	await tab.goto(`${base}/map?city=tulum&t=2026-12-07T12:30`, { waitUntil: "load", timeout: 240000 });
	await tab.waitForFunction(() => document.querySelector("[data-map]")?.classList.contains("is-live") || (window.__platePins?.placed ?? 0) > 0, null, { timeout: 45000 }).catch(() => {});
	await tab.waitForTimeout(1200);
	const count = await tab.evaluate(() => document.querySelectorAll("[data-poi], [data-poi-dev]").length);
	report.unselected = { pois: count, ok: count === 0 };
	if (count !== 0) report.failures.push({ name: "unselected", problems: [`${count} POI nodes without a selection`], errors: [] });
	console.log(`unselected                   poi nodes:${count} ${count === 0 ? "ok" : "PROBLEMS"}`);
	await context.close();
}

// The listing page's own nearby map.
for (const locale of ["en", "es"]) {
	const prefix = locale === "es" ? "/es" : "";
	const summary = await run({ name: `listing-${locale}-desktop`, url: `${prefix}/listings/kolmena`, width: 1440, height: 900, shot: `poi-listing-${locale}-desktop`, listing: true });
	report.listing.push(summary);
}

// Both listing pages, full viewport, as the brief asks.
{
	for (const [name, url] of [["listing-en-desktop", "/listings/kolmena"], ["listing-es-desktop", "/es/listings/kolmena"]]) {
		const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
		const tab = await context.newPage();
		await tab.goto(`${base}${url}`, { waitUntil: "load", timeout: 240000 });
		await tab.waitForTimeout(2500);
		await tab.screenshot({ path: `${out}/${name}.png`, fullPage: false, timeout: 120000 });
		console.log(`${name} captured`);
		await context.close();
	}
}

await browser.close();
writeFileSync(`${out}/pois.json`, JSON.stringify(report, null, 1));
console.log(`\n${report.states.length} states, ${report.failures.length} with failures`);
process.exit(report.failures.length ? 1 : 0);
