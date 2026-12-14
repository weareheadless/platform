#!/usr/bin/env node
/**
 * R6b stills: the two day poses (look), the foam line, the night sea, the z13.0 entry and a
 * six-second recording of the glitter and the cloud drift.
 *
 *   xvfb-run -a node docs/evidence/atlas-sea/capture-sea.mjs [base] [outDir] [--tag before]
 *
 * One browser at a time; the page is the same `/explore` the finish-line instrument shoots, with
 * the same UI hidden and the same `.ca-map` frame (1440x833 below the bar).
 */
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import path from "node:path";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");

const base = (process.argv[2] ?? "http://127.0.0.1:4348").replace(/\/$/, "");
const out = path.resolve(process.argv[3] ?? path.join(path.dirname(new URL(import.meta.url).pathname)));
const tag = process.argv.includes("--tag") ? process.argv[process.argv.indexOf("--tag") + 1] : "";
mkdirSync(out, { recursive: true });
mkdirSync(path.join(out, ".video"), { recursive: true });

const CLOSE = { center: [-87.4619, 20.1986], zoom: 16.3, pitch: 70, bearing: 100.68 };
const COAST = { center: [-87.443, 20.185], zoom: 13.2, pitch: 60, bearing: 100 };
const ENTRY = { center: [-87.443, 20.185], zoom: 13.0, pitch: 60, bearing: 100 };
const HIDE = ".cw__rail,.cw__context,.cw__poi-card,.cw__places-card,.cw__bloom,.ca-map__hud,.ca-inst,.cw__trail,.cw__stage-note,.cw__stage-height,.cw__stage-tool,.cw__stage-bar,.cw__note,.maplibregl-ctrl-scale,.maplibregl-ctrl-attrib,.cw__sheet,.cw__card,.cw__detail,.cw__home,.cw__panel";

const browser = await chromium.launch({ headless: false, args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--disable-gpu-watchdog"] });
const errors = [];

async function open({ time = "12:30", query = "", video = false } = {}) {
	const context = await browser.newContext({
		viewport: { width: 1440, height: 900 },
		deviceScaleFactor: 1,
		...(video ? { recordVideo: { dir: path.join(out, ".video"), size: { width: 1440, height: 900 } } } : {}),
	});
	const page = await context.newPage();
	page.setDefaultTimeout(400000);
	page.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
	page.on("console", (m) => { if (m.type() === "error") errors.push(m.text().slice(0, 200)); });
	await page.goto(`${base}/explore?city=tulum&hood=aldea%20zama&t=${time}&date=2026-12-12&miniature=on&reveal=off${query}`, { waitUntil: "domcontentloaded", timeout: 400000 });
	// Timer polling: this box can report the window hidden mid-capture, which pauses RAF inside
	// the page, so a RAF-polled predicate never runs even with the map live underneath it.
	await page.waitForFunction(() => Boolean(window.__atlasMap?.usefulAt), null, { timeout: 300000, polling: 250 });
	await page.evaluate((css) => {
		const s = document.createElement("style");
		s.textContent = `${css}{visibility:hidden!important}`;
		document.head.append(s);
		window.__atlasMap.raw.setMaxZoom(18);
	}, HIDE);
	return { context, page };
}

const settle = async (page, ms = 4000) => {
	await page.waitForFunction(() => window.__atlasMap.raw.loaded() && !window.__atlasMap.raw.isMoving() && !window.__atlasMap.travelling(), null, { timeout: 180000, polling: 250 }).catch(() => {});
	await page.waitForTimeout(ms);
};
const shot = (page, file, clip) => page.locator(".ca-map").first().screenshot({ path: file, type: "png", timeout: 180000, ...(clip ? { clip } : {}) });

const suffix = tag ? `-${tag}` : "";
const report = { base, tag: tag || "after", when: new Date().toISOString(), stills: {}, errors };

// The day look: both poses, the frame the owner judges.
{
	const { context, page } = await open();
	for (const [name, pose] of [["01-close-look", CLOSE], ["02-coast-look", COAST]]) {
		await page.evaluate((p) => window.__atlasMap.raw.jumpTo(p), pose);
		await settle(page);
		const file = path.join(out, `${name}${suffix}.png`);
		await shot(page, file);
		report.stills[name] = file;
	}
	// The foam line and the shelf, at the beach: a 2x crop around the surf at the coast pose.
	await page.evaluate((p) => window.__atlasMap.raw.jumpTo(p), COAST);
	await settle(page);
	const box = await page.locator(".ca-map").first().boundingBox();
	const foam = path.join(out, `02-foam${suffix}.png`);
	await page.screenshot({
		path: foam,
		type: "png",
		clip: { x: box.x + 620, y: box.y + 330, width: 560, height: 220 },
		timeout: 180000,
	});
	report.stills.foam = foam;
	// The z13.0 entry: the frame just above the sea pass's new z12.6 floor.
	await page.evaluate((p) => window.__atlasMap.raw.jumpTo(p), ENTRY);
	await settle(page);
	const entry = path.join(out, `z13-entry${suffix}.png`);
	await shot(page, entry);
	report.stills.entry = entry;
	await context.close();
}

// Night: the sea must stay its night colour at the coast pose.
{
	const { context, page } = await open({ time: "21:00" });
	await page.evaluate((p) => window.__atlasMap.raw.jumpTo(p), COAST);
	await settle(page);
	const night = path.join(out, `02-night${suffix}.png`);
	await shot(page, night);
	report.stills.night = night;
	report.night = await page.evaluate(() => window.__atlasMap.sea.stats());
	await context.close();
}

// Six seconds of the coast pose with the miniature on: glitter + cloud drift.
{
	const { context, page } = await open({ video: true });
	await page.evaluate((p) => window.__atlasMap.raw.jumpTo(p), COAST);
	await settle(page);
	await page.waitForTimeout(6000);
	const video = page.video();
	await context.close();
	const saved = path.join(out, `02-glitter-cloud${suffix}.webm`);
	await video.saveAs(saved);
	report.stills.recording = saved;
}

report.errors = errors.slice(0, 12);
console.log(JSON.stringify(report, null, 1));
await browser.close();
