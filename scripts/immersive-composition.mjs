#!/usr/bin/env node
/**
 * Composition measurements for the workspace at the review widths. "Unobscured" is the map's
 * safe rectangle (canvas width minus the measured panel padding) over the viewport width; at
 * 900 the phone band is measured instead, because the layout is a band and a sheet there.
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

const report = { environment: { server: base, webgl: "software (SwiftShader)", browser: browser.version(), measuredAt: new Date().toISOString() }, widths: {} };

for (const width of [1440, 1280, 1024, 900]) {
	const context = await browser.newContext({ viewport: { width, height: 1000 } });
	const page = await context.newPage();
	await page.goto(`${base}/explore?city=tulum`, { waitUntil: "networkidle", timeout: 120000 });
	await page.waitForFunction(() => document.querySelector(".cw .ca-map.is-live"), null, { timeout: 120000 });
	await page.waitForFunction(() => window.__atlasMap && !window.__atlasMap.raw.isMoving(), null, { timeout: 60000 });
	await page.waitForTimeout(500);
	const closed = await measure(page);
	const entry = { closed };

	if (width === 1024) {
		await page.locator('.cw__hood[href*="hood=aldea"]').first().click();
		await page.waitForFunction(() => document.querySelector(".cw").dataset.hood === "aldea zama", null, { timeout: 30000 });
		await page.waitForFunction(() => !window.__atlasMap.raw.isMoving(), null, { timeout: 30000 });
		await page.waitForTimeout(600);
		entry.open = await measure(page);
		await page.locator("[data-row]:not([hidden]):not(.is-unmapped) a").first().click();
		await page.waitForFunction(() => !window.__atlasMap.raw.isMoving(), null, { timeout: 30000 });
		await page.waitForTimeout(400);
		entry.home = await page.evaluate(() => {
			const map = window.__atlasMap.raw;
			const data = JSON.parse(document.querySelector("[data-workspace-data]").textContent);
			const card = data.cards.find((row) => row.slug === document.querySelector(".cw").dataset.dev);
			const point = map.project([card.lng, card.lat]);
			const padding = map.getPadding();
			const canvas = map.getCanvas();
			const drawer = document.querySelector(".cw__context").getBoundingClientRect();
			return {
				pinX: Math.round(point.x),
				free: { left: padding.left, right: canvas.clientWidth - padding.right, top: padding.top, bottom: canvas.clientHeight - padding.bottom },
				drawerLeft: Math.round(drawer.left),
				inside: point.x > padding.left + 20 && point.x < canvas.clientWidth - padding.right - 20,
				leftOfDrawer: point.x < drawer.left,
			};
		});
	}
	report.widths[width] = entry;
	await context.close();
}

writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`);
for (const [width, entry] of Object.entries(report.widths)) {
	const closed = entry.closed;
	console.log(`${width}: closed ${Math.round(closed.share * 100)}% (${closed.safe}/${closed.width}), stage ${closed.stage}, context ${closed.context.position}/${closed.context.visibility}`);
	if (entry.open) console.log(`      open ${Math.round(entry.open.share * 100)}% (${entry.open.safe}/${entry.open.width}), pin ${entry.home.pinX} < drawer ${entry.home.drawerLeft}: ${entry.home.leftOfDrawer}, inside ${entry.home.inside}`);
}
await browser.close();
