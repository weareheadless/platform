#!/usr/bin/env node
/**
 * The opening flight, paired: same build, `?miniature=off` vs on, cache cleared and a fresh
 * context per run. It reports the two budgets the plan holds:
 *
 *   intent -> handover (the cold opening, <= 3500 ms p75)
 *   descent start -> city settled (the approach, <= 1760 ms p75)
 *
 *   xvfb-run -a node scripts/measure-atlas-miniature-flight.mjs [base] [outDir] [runs]
 *
 * The whole miniature layer is skipped while the camera flies or walks, so the flight frames
 * should be the `?miniature=off` frames; this measures it rather than assuming it.
 */
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const base = (process.argv[2] ?? "http://127.0.0.1:4348").replace(/\/$/, "");
const out = process.argv[3] ?? "/home/admin/hp-atlas-living-light/docs/evidence/atlas-miniature";
const runs = Number(process.argv[4] ?? 3);
mkdirSync(out, { recursive: true });

const browser = await chromium.launch({
	headless: false,
	args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--disable-gpu-watchdog"],
});

const marks = (page) =>
	page.evaluate(() => {
		const first = {};
		for (const entry of performance.getEntriesByType("mark")) if (first[entry.name] === undefined) first[entry.name] = Math.round(entry.startTime);
		return first;
	});

async function run(mode) {
	const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
	const page = await context.newPage();
	page.setDefaultTimeout(400000);
	const cdp = await context.newCDPSession(page);
	await cdp.send("Network.enable");
	await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
	const errors = [];
	page.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
	const attempt = async () => {
		await page.goto(`${base}/explore`, { waitUntil: "domcontentloaded", timeout: 400000 });
		await page.waitForSelector('[data-entry-city][data-city-name="Tulum"]', { timeout: 180000 });
		// Give the entry controller a moment to attach; a click before that follows the link as
		// a document load and loses the intent mark.
		await page.waitForTimeout(1800);
		if (mode === "off") {
			await page.evaluate(() => {
				const link = document.querySelector('[data-entry-city][data-city-name="Tulum"]');
				const url = new URL(link.href, location.href);
				url.searchParams.set("miniature", "off");
				link.href = url.toString();
			});
		}
		await page.locator('[data-entry-city][data-city-name="Tulum"]').click();
		const settled = await page
			.waitForFunction(() => performance.getEntriesByType("mark").some((e) => e.name === "atlas:city-settled"), null, { timeout: 300000 })
			.then(() => true)
			.catch(() => false);
		return { settled, first: await marks(page) };
	};
	let settled = false;
	let first = {};
	for (let i = 0; i < 3; i += 1) {
		({ settled, first } = await attempt());
		if (first["atlas:city-intent"] !== undefined) break;
	}
	const layer = await page.evaluate(() => window.__atlasMap?.miniature?.stats?.()?.layer ?? null);
	await context.close();
	const at = (name) => first[name];
	return {
		mode,
		settled,
		intentToHandover: at("atlas:city-intent") !== undefined && at("atlas:handover") !== undefined ? at("atlas:handover") - at("atlas:city-intent") : null,
		approach: at("atlas:descent-start") !== undefined && at("atlas:city-settled") !== undefined ? at("atlas:city-settled") - at("atlas:descent-start") : null,
		intentToSettled: at("atlas:city-intent") !== undefined && at("atlas:city-settled") !== undefined ? at("atlas:city-settled") - at("atlas:city-intent") : null,
		lensAtSettle: layer ? { strength: layer.strength, lensFrames: layer.lensFrames, gradeFrames: layer.gradeFrames } : null,
		errors,
	};
}

// One discarded pass warms the dev server's module graph and the OS page cache; without it
// the first measured run pays a cold-start cost that has nothing to do with the miniature.
await run("off");
const rows = [];
for (let i = 0; i < runs; i += 1) {
	// Alternate the order so a server/cache drift affects both modes equally.
	const order = i % 2 ? ["on", "off"] : ["off", "on"];
	for (const mode of order) {
		const row = await run(mode);
		rows.push(row);
		console.log(i, mode, JSON.stringify({ settled: row.settled, intentToHandover: row.intentToHandover, approach: row.approach }));
	}
}
const percentile = (values, p) => {
	const v = values.filter((x) => typeof x === "number").sort((a, b) => a - b);
	return v.length ? v[Math.min(v.length - 1, Math.max(0, Math.round((v.length - 1) * p)))] : null;
};
const summary = {};
for (const mode of ["off", "on"]) {
	const mine = rows.filter((r) => r.mode === mode);
	summary[mode] = {
		n: mine.length,
		settled: mine.filter((r) => r.settled).length,
		intentToHandover: { p50: percentile(mine.map((r) => r.intentToHandover), 0.5), p75: percentile(mine.map((r) => r.intentToHandover), 0.75) },
		approach: { p50: percentile(mine.map((r) => r.approach), 0.5), p75: percentile(mine.map((r) => r.approach), 0.75) },
		intentToSettled: { p50: percentile(mine.map((r) => r.intentToSettled), 0.5), p75: percentile(mine.map((r) => r.intentToSettled), 0.75) },
		errors: [...new Set(mine.flatMap((r) => r.errors))],
	};
}
const report = {
	base,
	when: new Date().toISOString(),
	budgets: { intentToHandover: 3500, approach: 1760 },
	summary,
	delta: {
		intentToHandoverP75: summary.on.intentToHandover.p75 !== null && summary.off.intentToHandover.p75 !== null ? summary.on.intentToHandover.p75 - summary.off.intentToHandover.p75 : null,
		approachP75: summary.on.approach.p75 !== null && summary.off.approach.p75 !== null ? summary.on.approach.p75 - summary.off.approach.p75 : null,
		intentToSettledP75: summary.on.intentToSettled.p75 !== null && summary.off.intentToSettled.p75 !== null ? summary.on.intentToSettled.p75 - summary.off.intentToSettled.p75 : null,
	},
	rows,
};
writeFileSync(`${out}/flight.json`, `${JSON.stringify(report, null, 2)}\n`);
console.log("summary", JSON.stringify(report.summary));
console.log("delta", JSON.stringify(report.delta));
await browser.close();
