#!/usr/bin/env node
/**
 * R6b cost: the sea pass at the coast pose, and the frame budget around it.
 *
 *   xvfb-run -a node docs/evidence/atlas-sea/measure-sea-cost.mjs [base] [outDir] [--tag after]
 *
 * SwiftShader on this box is a shared CPU rasteriser, so the per-repaint time is the pass's own
 * cost here, not a GPU's. The pass is a settled-frame look: with `?miniature=off` nothing repaints
 * at rest, so the timer forces one repaint at a time and waits for the map's own `render` event.
 *
 * Reports: colours copied and draws per forced repaint (pass on), per-repaint ms (pass on vs off,
 * alternating), cold load bytes of a fresh context, and renders at rest with the miniature off
 * (must be 0) and on (~30/s).
 */
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");

const base = (process.argv[2] ?? "http://127.0.0.1:4348").replace(/\/$/, "");
const out = path.resolve(process.argv[3] ?? path.dirname(new URL(import.meta.url).pathname));
mkdirSync(out, { recursive: true });
const tag = process.argv.includes("--tag") ? process.argv[process.argv.indexOf("--tag") + 1] : "after";
const COAST = { center: [-87.443, 20.185], zoom: 13.2, pitch: 60, bearing: 100 };
const HIDE = ".cw__rail,.cw__context,.cw__poi-card,.cw__places-card,.cw__bloom,.ca-map__hud,.ca-inst,.cw__trail,.cw__stage-note,.cw__stage-height,.cw__stage-tool,.cw__stage-bar,.cw__note,.maplibregl-ctrl-scale,.maplibregl-ctrl-attrib,.cw__sheet,.cw__card,.cw__detail,.cw__home,.cw__panel";
const errors = [];

const browser = await chromium.launch({ headless: false, args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--disable-gpu-watchdog"] });

async function open(query) {
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
	const page = await context.newPage();
	page.setDefaultTimeout(400000);
	page.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
	page.on("console", (m) => { if (m.type() === "error") errors.push(m.text().slice(0, 200)); });
	await page.goto(`${base}/explore?city=tulum&hood=aldea%20zama&t=12:30&date=2026-12-12${query}`, { waitUntil: "domcontentloaded", timeout: 400000 });
	await page.waitForFunction(() => Boolean(window.__atlasMap?.usefulAt), null, { timeout: 300000, polling: 250 });
	const bytes = await page.evaluate(() => {
		const res = performance.getEntriesByType("resource");
		let transfer = 0;
		for (const r of res) transfer += r.transferSize || 0;
		const m = window.__atlasMap;
		return { transferBytes: transfer, resources: res.length, layers: m.raw.getStyle().layers.length, sources: Object.keys(m.raw.getStyle().sources).length };
	});
	await page.evaluate(({ css, pose }) => {
		const s = document.createElement("style");
		s.textContent = `${css}{visibility:hidden!important}`;
		document.head.append(s);
		window.__atlasMap.raw.setMaxZoom(18);
		window.__atlasMap.raw.jumpTo(pose);
	}, { css: HIDE, pose: COAST });
	await page.waitForFunction(() => window.__atlasMap.raw.loaded() && !window.__atlasMap.raw.isMoving() && !window.__atlasMap.travelling(), null, { timeout: 180000, polling: 250 }).catch(() => {});
	await page.waitForTimeout(4000);
	return { context, page, bytes };
}

const report = { base, tag, when: new Date().toISOString(), pose: COAST, errors };

// Renders at rest (must be 0 with the miniature off) and the pass's draws on forced repaints.
{
	const { context, page, bytes } = await open("&miniature=off");
	const sea = () => page.evaluate(() => window.__atlasMap.sea.stats());
	const renders = () => page.evaluate(() => window.__atlasMap.renders());
	const idle0 = { renders: await renders(), sea: await sea() };
	await page.waitForTimeout(3000);
	const idle1 = { renders: await renders(), sea: await sea() };
	report.idleRenders = { delta: idle1.renders - idle0.renders, before: idle0.renders, after: idle1.renders, seaFramesDelta: idle1.sea.frames - idle0.sea.frames };

	const force = async (on, n) => {
		await page.evaluate((v) => window.__atlasMap.sea.setEnabled(v), on);
		return page.evaluate(async (count) => {
			const map = window.__atlasMap.raw;
			const times = [];
			const before = window.__atlasMap.sea.stats();
			for (let i = 0; i < count; i++) {
				const t0 = performance.now();
				await new Promise((res) => {
					map.once("render", res);
					map.triggerRepaint();
				});
				times.push(performance.now() - t0);
			}
			const after = window.__atlasMap.sea.stats();
			times.sort((a, b) => a - b);
			return { n: count, medianMs: +times[Math.floor(times.length / 2)].toFixed(1), minMs: +times[0].toFixed(1), copies: after.copies - before.copies, draws: after.draws - before.draws, frames: after.frames - before.frames };
		}, n);
	};
	// Alternate so the machine's drift lands evenly on both conditions.
	const on = [];
	const off = [];
	for (let round = 0; round < 3; round++) {
		on.push(await force(true, 5));
		off.push(await force(false, 5));
	}
	await page.evaluate(() => window.__atlasMap.sea.setEnabled(null));
	report.passOn = on;
	report.passOff = off;
	report.coldBytes = bytes;
	await context.close();
}

// The ambient driver at rest: ~30 renders a second with the miniature on.
{
	const { context, page, bytes } = await open("");
	const renders = () => page.evaluate(() => window.__atlasMap.renders());
	const a = await renders();
	await page.waitForTimeout(3000);
	const b = await renders();
	report.live = { seconds: 3, renders: b - a, perSecond: +((b - a) / 3).toFixed(1), sea: await page.evaluate(() => window.__atlasMap.sea.stats()), miniature: await page.evaluate(() => window.__atlasMap.miniature?.stats?.() ?? null), coldBytes: bytes };
	await context.close();
}

report.summary = {
	oneCopyOneDrawPerRepaint: report.passOn.every((r) => r.copies === r.n && r.draws === r.n),
	noCopiesWhenOff: report.passOff.every((r) => r.copies === 0 && r.draws === 0),
	medianOnMs: +report.passOn.map((r) => r.medianMs).sort((x, y) => x - y)[1].toFixed(1),
	medianOffMs: +report.passOff.map((r) => r.medianMs).sort((x, y) => x - y)[1].toFixed(1),
};

writeFileSync(path.join(out, `sea-cost-${tag}.json`), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report.summary, null, 1));
await browser.close();
