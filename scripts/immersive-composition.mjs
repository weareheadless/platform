#!/usr/bin/env node
/**
 * Composition and drawer-camera measurements for the workspace at the review widths.
 *
 * "Unobscured" is the map's safe rectangle (canvas width minus the measured panel padding) over
 * the viewport width; at 900 the phone band is measured instead, because the layout is a band
 * and a sheet there. At 1024 the camera is recorded before and after opening the drawer in both
 * city and area scope, so "opening a panel is not navigation" is a measurement.
 *
 *   node scripts/immersive-composition.mjs [baseUrl] [outFile]
 */
import { createRequire } from "node:module";
import { writeFileSync } from "node:fs";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const base = (process.argv[2] ?? "http://localhost:4336").replace(/\/$/, "");
const out = process.argv[3] ?? "/home/admin/hp-atlas-living/docs/evidence/immersive-phase1/composition.json";

const browser = await chromium.launch({ args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader"] });

const measure = (page) =>
	page.evaluate(() => {
		const map = window.__atlasMap.raw;
		const padding = map.getPadding();
		const canvas = map.getCanvas();
		const context = document.querySelector(".cw__context");
		const style = getComputedStyle(context);
		const safe = canvas.clientWidth - padding.left - padding.right;
		return {
			width: innerWidth,
			height: innerHeight,
			padding,
			canvas: { width: canvas.clientWidth, height: canvas.clientHeight },
			safe,
			share: +(safe / innerWidth).toFixed(3),
			context: {
				position: style.position,
				visibility: style.visibility,
				width: Math.round(context.getBoundingClientRect().width),
			},
			drawer: getComputedStyle(document.querySelector("[data-drawer]")).display,
			stage: Math.round(document.querySelector(".cw__stage").getBoundingClientRect().height),
			overflow: document.documentElement.scrollWidth > innerWidth + 1,
		};
	});

const cameraState = (page) =>
	page.evaluate(() => {
		const map = window.__atlasMap.raw;
		const padding = map.getPadding();
		const canvas = map.getCanvas();
		const data = JSON.parse(document.querySelector("[data-workspace-data]").textContent);
		const dev = document.querySelector(".cw").dataset.dev || null;
		const card = dev ? data.cards.find((row) => row.slug === dev) : null;
		const marker = card && card.lng !== null && card.lat !== null ? map.project([card.lng, card.lat]) : null;
		return {
			zoom: +map.getZoom().toFixed(3),
			pitch: +map.getPitch().toFixed(2),
			bearing: map.getBearing(),
			center: map.getCenter().toArray().map((value) => +value.toFixed(6)),
			padding,
			safe: { left: padding.left, right: canvas.clientWidth - padding.right },
			marker: marker ? { x: +marker.x.toFixed(1), y: +marker.y.toFixed(1) } : null,
			scope: document.querySelector(".cw").dataset.scope ?? null,
			dev,
			open: document.querySelector(".cw__context").classList.contains("is-open"),
		};
	});

const settle = async (page) => {
	await page.waitForFunction(() => window.__atlasMap && !window.__atlasMap.raw.isMoving(), null, { timeout: 30000 });
	await page.waitForTimeout(500);
};

const openDrawer = async (page) => {
	await page.locator("[data-drawer]").click();
	await page.waitForTimeout(600);
	await settle(page);
};
const closeDrawer = async (page) => {
	await page.locator("[data-sheet-close]").click();
	await page.waitForTimeout(600);
	await settle(page);
};

const report = {
	environment: { server: base, webgl: "software (SwiftShader)", browser: browser.version(), measuredAt: new Date().toISOString() },
	widths: {},
};

for (const width of [1440, 1280, 1024, 900]) {
	const context = await browser.newContext({ viewport: { width, height: 1000 } });
	const page = await context.newPage();
	await page.goto(`${base}/explore?city=tulum`, { waitUntil: "networkidle", timeout: 120000 });
	await page.waitForFunction(() => document.querySelector(".cw .ca-map.is-live"), null, { timeout: 120000 });
	await settle(page);
	const closed = await measure(page);
	const entry = { closed, cityCamera: await cameraState(page) };

	if (width === 1024) {
		// City scope: open and close the drawer without changing scope.
		entry.cityDrawer = { before: await cameraState(page) };
		await openDrawer(page);
		entry.cityDrawer.open = await cameraState(page);
		entry.cityDrawer.openMeasure = await measure(page);
		await closeDrawer(page);
		entry.cityDrawer.afterClose = await cameraState(page);

		// Area scope, from the deep link the reader actually has.
		await page.goto(`${base}/explore?city=tulum&hood=aldea%20zama`, { waitUntil: "networkidle", timeout: 120000 });
		await page.waitForFunction(() => document.querySelector(".cw .ca-map.is-live"), null, { timeout: 120000 });
		await settle(page);
		entry.areaClosed = await measure(page);
		entry.areaDrawer = { before: await cameraState(page) };
		await openDrawer(page);
		entry.areaDrawer.open = await cameraState(page);
		entry.areaDrawer.openMeasure = await measure(page);
		await closeDrawer(page);
		entry.areaDrawer.afterClose = await cameraState(page);
	}
	report.widths[width] = entry;
	await context.close();
}

writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`);
for (const [width, entry] of Object.entries(report.widths)) {
	const closed = entry.closed;
	console.log(`${width}: closed ${Math.round(closed.share * 100)}% (${closed.safe}/${closed.width}), stage ${closed.stage}, context ${closed.context.position}/${closed.context.visibility}`);
	if (entry.cityDrawer) {
		const b = entry.cityDrawer.before;
		const o = entry.cityDrawer.open;
		const c = entry.cityDrawer.afterClose;
		console.log(`  city drawer: z ${b.zoom}→${o.zoom}→${c.zoom}, pitch ${b.pitch}→${o.pitch}→${c.pitch}, centre ${JSON.stringify(b.center)}→${JSON.stringify(o.center)}→${JSON.stringify(c.center)}`);
		console.log(`  city marker: ${JSON.stringify(b.marker)}→${JSON.stringify(o.marker)}→${JSON.stringify(c.marker)}, open share ${Math.round(entry.cityDrawer.openMeasure.share * 100)}%`);
		const a = entry.areaDrawer.before;
		const ao = entry.areaDrawer.open;
		const ac = entry.areaDrawer.afterClose;
		console.log(`  area drawer: z ${a.zoom}→${ao.zoom}→${ac.zoom}, pitch ${a.pitch}→${ao.pitch}→${ac.pitch}, centre ${JSON.stringify(a.center)}→${JSON.stringify(ao.center)}→${JSON.stringify(ac.center)}`);
		console.log(`  area marker: ${JSON.stringify(a.marker)}→${JSON.stringify(ao.marker)}→${JSON.stringify(ac.marker)}, open share ${Math.round(entry.areaDrawer.openMeasure.share * 100)}%`);
	}
}
await browser.close();
