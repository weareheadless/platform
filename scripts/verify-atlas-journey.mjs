#!/usr/bin/env node
/** Focused homepage journey acceptance. Run against the Atlas dev harness or test site. */
import { createRequire } from "node:module";
import assert from "node:assert/strict";
const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const base = process.argv[2] ?? "http://localhost:4335";
const browser = await chromium.launch({ args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader"] });
try {
	for (const phone of [false, true]) {
		for (const locale of ["en", "es"]) {
			const page = await browser.newPage({ viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 } });
			const errors = [];
			page.on("pageerror", (error) => errors.push(String(error)));
			const mapRequests = [];
			page.on("request", (request) => { if (/atlas-map\//.test(request.url())) mapRequests.push(request.url()); });
			const response = await page.goto(`${base}${locale === "es" ? "/es/" : "/"}`, { waitUntil: "networkidle", timeout: 120000 });
			assert.equal(response.status(), 200);
			assert.equal(mapRequests.length, 0, "no tiles or engine before scroll");
			await page.evaluate(() => scrollTo(0, 100));
			await page.waitForFunction(() => document.querySelector("[data-map].is-live"), null, { timeout: 60000 });
			const cameras = [];
			for (const index of [1, 2, 3, 1]) {
				await page.evaluate((i) => {
					const stop = document.querySelectorAll("[data-journey-stop]")[i];
					scrollTo(0, stop.getBoundingClientRect().top + scrollY);
				}, index);
				await page.waitForTimeout(1000);
				cameras.push(await page.evaluate(() => window.__atlasMap.camera()));
			}
			assert.notEqual(cameras[0].center.lng, cameras[1].center.lng, "scroll changes location");
			assert.notEqual(cameras[1].bearing, cameras[2].bearing, "scroll changes orientation");
			assert.ok(Math.abs(cameras[0].center.lng - cameras[3].center.lng) < 0.001, "reverse restores camera");
			assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
			await page.locator("[data-journey-explore]").click();
			assert.equal(await page.evaluate(() => document.querySelector("[data-map-journey]").classList.contains("is-exploring")), true);
			const held = await page.evaluate(() => window.__atlasMap.camera());
			await page.evaluate(() => scrollBy(0, 300));
			await page.waitForTimeout(1000);
			assert.deepEqual(await page.evaluate(() => window.__atlasMap.camera()), held, "free explore owns camera");
			await page.locator("[data-journey-explore]").click();
			assert.notEqual((await page.evaluate(() => window.__atlasMap.camera())).center.lng, held.center.lng, "resume follows current scroll");
			assert.deepEqual(errors, []);
			console.log(`${locale} ${phone ? "phone" : "desktop"}: camera, reverse, explore/resume, overflow, errors OK`);
			await page.close();
		}
	}
	for (const mode of ["reduced", "no-js", "save-data"]) {
		const page = await browser.newPage({ javaScriptEnabled: mode !== "no-js", reducedMotion: mode === "reduced" ? "reduce" : "no-preference" });
		if (mode === "save-data") await page.addInitScript(() => Object.defineProperty(navigator, "connection", { value: { saveData: true } }));
		await page.goto(base, { waitUntil: "networkidle", timeout: 120000 });
		await page.evaluate(() => scrollTo(0, 1400));
		await page.waitForTimeout(500);
		assert.equal(await page.locator("[data-map].is-live").count(), 0);
		assert.equal(await page.locator("h1").count(), 1);
		assert.equal(await page.locator("[data-journey-stop]").count(), 4);
		console.log(`${mode}: still, content and destination links OK`);
		await page.close();
	}
} finally {
	await browser.close();
}
