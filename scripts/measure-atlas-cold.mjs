#!/usr/bin/env node
/**
 * Where the cold city intent goes. Measures the same intent-relative marks as
 * `verify-atlas-living.mjs`, but breaks the path into stages:
 *
 *   intent → fragment response (server + TTFB)
 *   fragment response → full body
 *   body → parsed → CSS → appended → initWorkspace
 *   intent → engine script loaded (parallel)
 *   initWorkspace → map constructor → style loaded
 *   style → first tile request → first tile data → all tiles loaded
 *   all tiles → useful geography painted → handover
 *   handover → descent start → city settled
 *
 * It also runs the same path with reduced motion (no descent) and at 800 × 600 to show how
 * much of the tail is pixel work on the software renderer. This is a lab profile and prints
 * the WebGL renderer so that claim is auditable.
 *
 *   xvfb-run -a node scripts/measure-atlas-cold.mjs [baseUrl] [coldRuns] [warmRuns]
 */
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const base = (process.argv[2] ?? "http://localhost:4341").replace(/\/$/, "");
const coldRuns = Number(process.argv[3] ?? 12);
const warmRuns = Number(process.argv[4] ?? 10);
const out = "/home/admin/hp-atlas-living/docs/evidence/atlas-living";
mkdirSync(out, { recursive: true });

const browser = await chromium.launch({
	headless: false,
	args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader"],
});

const readMarks = (page) =>
	page.evaluate(() => {
		const entries = performance.getEntriesByType("mark");
		const first = {};
		const last = {};
		for (const entry of entries) {
			if (first[entry.name] === undefined) first[entry.name] = Math.round(entry.startTime);
			last[entry.name] = Math.round(entry.startTime);
		}
		return { first, last, names: entries.map((entry) => entry.name) };
	});

const renderer = (page) =>
	page.evaluate(() => {
		try {
			const map = window.__atlasMap?.raw;
			const gl = map?.painter?.context?.gl ?? map?.getCanvas?.().getContext("webgl2") ?? map?.getCanvas?.().getContext("webgl");
			if (!gl) return null;
			const ext = gl.getExtension("WEBGL_debug_renderer_info");
			return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
		} catch {
			return null;
		}
	});

const run = async (context, reduced = false) => {
	const page = await context.newPage();
	await page.goto(`${base}/explore`, { waitUntil: "domcontentloaded", timeout: 120000 });
	await page.waitForFunction(() => document.querySelector("[data-entry-city]"), null, { timeout: 60000 });
	await page.locator('[data-entry-city][data-city-name="Tulum"]').click();
	// Reduced motion has no descent and therefore no `city-settled` mark; its useful state
	// is the handover (the camera has already jumped to the destination).
	const settled = await page
		.waitForFunction(
			(reducedMotion) => {
				const target = reducedMotion ? "atlas:handover" : "atlas:city-settled";
				return performance.getEntriesByType("mark").some((entry) => entry.name === target);
			},
			reduced,
			{ timeout: 30000 },
		)
		.then(() => true)
		.catch(() => false);
	const marks = await readMarks(page);
	const gl = await renderer(page);
	const nav = await page.evaluate(() => {
		const entry = performance.getEntriesByType("navigation")[0];
		return entry ? { responseStart: Math.round(entry.responseStart), domContentLoaded: Math.round(entry.domContentLoadedEventEnd) } : null;
	});
	const live = await page.evaluate(() => Boolean(window.__atlasMap?.raw));
	await page.close();
	return { ...marks, gl, nav, reduced, settled, live };
};

/** Run until N usable runs; a transient engine/tile failure is counted, not fatal. */
const collect = async (count, factory) => {
	const runs = [];
	let failures = 0;
	for (let index = 0; index < count + 4 && runs.length < count; index += 1) {
		const run = await factory();
		if (run.settled) runs.push(run);
		else failures += 1;
		if (typeof run.close === "function") await run.close();
	}
	return { runs, failures, attempts: runs.length + failures };
};

const delta = (a, b) => (a === undefined || b === undefined ? null : b - a);
const stage = (run, from, to) => delta(run.first[from], run.first[to]);
const percentile = (values, p) => {
	const sorted = [...values].filter((value) => value !== null && value !== undefined).sort((a, b) => a - b);
	if (!sorted.length) return null;
	return sorted[Math.min(sorted.length - 1, Math.max(0, Math.round((sorted.length - 1) * p)))];
};
const summarize = (runs, from, to) => {
	const values = runs.map((run) => stage(run, from, to));
	return { p50: percentile(values, 0.5), p75: percentile(values, 0.75), max: values.length ? Math.max(...values.filter((v) => v !== null)) : null, n: values.filter((v) => v !== null).length };
};

const coldSet = await collect(coldRuns, async () => {
	const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
	return { ...(await run(context)), close: () => context.close() };
});
const cold = coldSet.runs;

const warmContext = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
const warmSet = await collect(warmRuns, async () => run(warmContext));
const warm = warmSet.runs;
await warmContext.close();

const reducedSet = await collect(5, async () => {
	const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: "reduce" });
	return { ...(await run(context, true)), close: () => context.close() };
});
const reduced = reducedSet.runs;

const smallSet = await collect(5, async () => {
	const context = await browser.newContext({ viewport: { width: 800, height: 600 } });
	return { ...(await run(context)), close: () => context.close() };
});
const small = smallSet.runs;

const stages = {
	"intent → fragment TTFB": summarize(cold, "atlas:city-intent", "atlas:fragment-response"),
	"fragment body download": summarize(cold, "atlas:fragment-response", "atlas:fragment-body"),
	"fragment parse": summarize(cold, "atlas:fragment-body", "atlas:fragment-parsed"),
	"fragment CSS injection": summarize(cold, "atlas:fragment-parsed", "atlas:fragment-styled"),
	"fragment append": summarize(cold, "atlas:fragment-styled", "atlas:fragment-appended"),
	"initWorkspace": summarize(cold, "atlas:fragment-appended", "atlas:fragment-init"),
	"intent → engine loaded": summarize(cold, "atlas:city-intent", "atlas:engine-loaded"),
	"initWorkspace → map created": summarize(cold, "atlas:fragment-init", "atlas:map-created"),
	"map created → first tile request": summarize(cold, "atlas:map-created", "atlas:tiles-requested"),
	"map created → style loaded": summarize(cold, "atlas:map-created", "atlas:style-loaded"),
	"first tile request → first data": summarize(cold, "atlas:tiles-requested", "atlas:tile-first"),
	"first data → all tiles loaded": summarize(cold, "atlas:tile-first", "atlas:tiles-loaded"),
	"all tiles → geography painted": summarize(cold, "atlas:tiles-loaded", "atlas:geography-painted"),
	"painted → handover (2 frames)": summarize(cold, "atlas:geography-painted", "atlas:handover"),
	"handover → descent start": summarize(cold, "atlas:handover", "atlas:descent-start"),
	"descent animation": summarize(cold, "atlas:descent-start", "atlas:city-settled"),
	"intent → handover": summarize(cold, "atlas:city-intent", "atlas:handover"),
	"intent → city settled": summarize(cold, "atlas:city-intent", "atlas:city-settled"),
	"warm intent → city settled": summarize(warm, "atlas:city-intent", "atlas:city-settled"),
	"warm intent → handover": summarize(warm, "atlas:city-intent", "atlas:handover"),
	"reduced intent → handover": summarize(reduced, "atlas:city-intent", "atlas:handover"),
	"800×600 intent → handover": summarize(small, "atlas:city-intent", "atlas:handover"),
	"800×600 all tiles → painted": summarize(small, "atlas:tiles-loaded", "atlas:geography-painted"),
	"800×600 descent": summarize(small, "atlas:descent-start", "atlas:city-settled"),
};

const tracked = [
	"atlas:fragment-response", "atlas:fragment-body", "atlas:fragment-parsed", "atlas:fragment-styled",
	"atlas:fragment-appended", "atlas:fragment-init", "atlas:engine-loaded", "atlas:map-created",
	"atlas:style-loaded", "atlas:tiles-requested", "atlas:tile-first", "atlas:tiles-loaded",
	"atlas:geography-painted", "atlas:handover", "atlas:descent-start", "atlas:city-settled",
];
const report = {
	base,
	profile: { viewport: [1440, 1000], coldRuns, warmRuns, reducedRuns: reduced.length, smallRuns: small.length },
	failures: { cold: coldSet.failures, warm: warmSet.failures, reduced: reducedSet.failures, small: smallSet.failures },
	renderer: cold[0]?.gl ?? null,
	stages,
	raw: { cold, warm, reduced, small },
	missingMarks: { cold: tracked.filter((name) => cold[0]?.first[name] === undefined) },
};

writeFileSync(`${out}/cost-breakdown.json`, JSON.stringify(report, null, 2));
console.log(`renderer: ${report.renderer}`);
for (const [name, value] of Object.entries(stages)) {
	console.log(`${name.padEnd(36)} p50 ${String(value.p50).padStart(5)} ms  p75 ${String(value.p75).padStart(5)} ms  max ${String(value.max).padStart(5)}  n=${value.n}`);
}
console.log(`wrote ${out}/cost-breakdown.json`);
await browser.close();
