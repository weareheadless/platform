#!/usr/bin/env node
/**
 * The content-first contract: the page leads, the map follows.
 *
 *   node scripts/verify-atlas-background.mjs [baseUrl]
 *
 * Checks the still before engagement, travel between sections, town scoping, the
 * neighbourhood index, exact neighbourhood filtering, phone layout and every fallback.
 */
import { createRequire } from "node:module";
import assert from "node:assert/strict";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const base = (process.argv[2] ?? "http://localhost:4335").replace(/\/$/, "");
const shots = "/home/admin/.cache/opencode-tmp/opencode";

const browser = await chromium.launch({ args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader"] });

const camera = (page) => page.evaluate(() => window.__atlasMap?.camera?.() ?? null);
const context = (page) => page.evaluate(() => document.querySelector("[data-map-background]")?.dataset.context ?? null);
const scrollToSection = async (page, selector, offset = 40) => {
	const top = await page.evaluate((sel) => {
		const element = document.querySelector(sel);
		return element ? element.getBoundingClientRect().top + window.scrollY : null;
	}, selector);
	assert.ok(top !== null, `section ${selector} exists`);
	await page.evaluate((y) => window.scrollTo(0, Math.max(0, y)), top - offset);
};
// Inside a city stage the context is the city's scope or the home being read: the stage owns
// the camera there while the page still says which city it is.
const CITY = (slug) => `^(?:${slug}|scope-${slug}-.*|home-${slug}-.*)$`;
const waitForCamera = async (page) => {
	await page.waitForFunction(() => window.__atlasMap && !window.__atlasMap.raw.isMoving(), null, { timeout: 60000 });
	await page.waitForTimeout(250);
};

try {
	for (const width of [1440, 390]) {
		for (const locale of ["en", "es"]) {
			const phone = width === 390;
			const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 } });
			const errors = [];
			page.on("pageerror", (error) => errors.push(String(error)));
			page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });

			await page.goto(`${base}${locale === "es" ? "/es/" : "/"}`, { waitUntil: "networkidle", timeout: 120000 });

			// The page is a website before it is a map.
			const first = await page.evaluate(() => ({
				still: Boolean(document.querySelector("[data-map-background] .ca-map__still img")),
				live: Boolean(document.querySelector("[data-map-background] .ca-map.is-live")),
				mapRequests: performance.getEntriesByType("resource").filter((r) => /atlas-map\//.test(r.name)).length,
				contexts: document.querySelectorAll("[data-context]").length,
				cards: document.querySelectorAll("[data-property]").length,
				cities: document.querySelectorAll("[data-scope-town]").length,
				overflow: document.documentElement.scrollWidth > window.innerWidth,
			}));
			assert.equal(first.still, true, "first paint carries the still");
			assert.equal(first.live, false, "no live map before engagement");
			assert.equal(first.mapRequests, 0, "no map bytes before engagement");
			assert.ok(first.contexts >= 4, "several semantic contexts");
			assert.ok(first.cards >= 8, "comparable property cards on the page");
			assert.ok(first.cities >= 4, "four destination blocks");
			assert.equal(first.overflow, false, "no horizontal overflow at rest");

			// Cards put the comparable facts in the same order.
			const facts = await page.locator("[data-property]").first().evaluate((card) => ({
				photo: Boolean(card.querySelector("img")),
				name: Boolean(card.querySelector(".ca-card__name")),
				place: Boolean(card.querySelector(".ca-card__place")),
				price: Boolean(card.querySelector("[data-price-state]")),
				facts: card.querySelectorAll(".ca-card__facts > div").length,
			}));
			assert.equal(facts.photo, true, "card has a photograph");
			assert.equal(facts.name, true);
			assert.equal(facts.place, true);
			assert.equal(facts.price, true);
			assert.ok(facts.facts >= 2, "card shows at least two comparable facts");

			// Engagement starts the map, and the coast context is applied.
			await page.evaluate(() => window.scrollTo(0, 120));
			await page.waitForFunction(() => document.querySelector("[data-map-background] .ca-map.is-live"), null, { timeout: 60000 });
			await waitForCamera(page);
			assert.equal(await context(page), "coast", "coast context on arrival");

			// Selecting a city travels the camera, and only that city's dots remain.
			await scrollToSection(page, "#place-tulum", 30);
			await page.waitForFunction((pattern) => new RegExp(pattern).test(document.querySelector("[data-map-background]")?.dataset.context ?? ""), CITY("tulum"), { timeout: 20000 });
			await waitForCamera(page);
			const tulum = await camera(page);
			const scoped = await page.evaluate(async () => {
				const data = await window.__atlasMap.raw.getSource("listings").getData();
				return { towns: [...new Set(data.features.map((feature) => feature.properties.town))], n: data.features.length };
			});
			assert.deepEqual(scoped.towns.length, 1, "only the selected town's dots remain");
			assert.ok(scoped.n > 0, "the selected town keeps its own dots");

			// A different city is a different place.
			await scrollToSection(page, "#place-playa-del-carmen", 30);
			await page.waitForFunction((pattern) => new RegExp(pattern).test(document.querySelector("[data-map-background]")?.dataset.context ?? ""), CITY("playa-del-carmen"), { timeout: 20000 });
			await waitForCamera(page);
			const playa = await camera(page);
			assert.notDeepEqual(playa.center, tulum.center, "the camera actually travels between cities");
			assert.ok(playa.zoom >= 10 && playa.zoom <= 14, "a city is framed, not the coast");

			// Scrolling back is the same place, not a new one.
			await scrollToSection(page, "#place-tulum", 30);
			await page.waitForFunction((pattern) => new RegExp(pattern).test(document.querySelector("[data-map-background]")?.dataset.context ?? ""), CITY("tulum"), { timeout: 20000 });
			await waitForCamera(page);
			const back = await camera(page);
			assert.ok(Math.abs(back.center.lng - tulum.center.lng) < 0.01 && Math.abs(back.center.lat - tulum.center.lat) < 0.01, "reverse scroll restores the city");

			// The page never moves under the reader on its own.
			const before = await page.evaluate(() => window.scrollY);
			await page.waitForTimeout(900);
			assert.equal(await page.evaluate(() => window.scrollY), before, "no scroll hijack");

			await page.screenshot({ path: `${shots}/background-${locale}-${width}.png` });
			assert.deepEqual(errors, []);
			console.log(`${locale} ${width}: still-first, travel, town scoping, reverse, no hijack OK`);
			await page.close();
		}
	}

	// A city page walks its own neighbourhoods, and the filter matches the exact value.
	{
		const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
		const errors = [];
		page.on("pageerror", (error) => errors.push(String(error)));
		await page.goto(`${base}/towns/tulum`, { waitUntil: "networkidle", timeout: 120000 });
		const rows = await page.locator(".ca-nbhd-row").count();
		assert.ok(rows >= 3, "the city lists its catalogue neighbourhoods");
		await page.evaluate(() => window.scrollTo(0, 140));
		await page.waitForFunction(() => document.querySelector("[data-map-background] .ca-map.is-live"), null, { timeout: 60000 });
		await waitForCamera(page);
		assert.equal(await context(page), "city-tulum", "the city context is the page's own");
		const city = await camera(page);
		await scrollToSection(page, ".ca-nbhd-index__list", 40);
		await page.waitForFunction(() => /^nbhd-tulum-/.test(document.querySelector("[data-map-background]")?.dataset.context ?? ""), null, { timeout: 20000 });
		await waitForCamera(page);
		const row = await page.evaluate(() => document.querySelector("[data-map-background]")?.dataset.context ?? null);
		assert.match(row ?? "", /^nbhd-tulum-/, "a neighbourhood row becomes the context");
		const near = await camera(page);
		assert.ok(near.zoom > city.zoom, "a neighbourhood is closer than its city");

		// The neighbourhood link filters on the exact catalogue value.
		const href = await page.locator(".ca-nbhd-row__link").first().getAttribute("href");
		const name = await page.locator(".ca-nbhd-row__name").first().innerText();
		await page.goto(`${base}${href}`, { waitUntil: "networkidle", timeout: 120000 });
		const result = await page.evaluate(() => ({
			heading: document.querySelector(".ca-results__head")?.innerText ?? "",
			places: [...document.querySelectorAll(".ca-list [data-listing-neighbourhood]")].map((element) => element.getAttribute("data-listing-neighbourhood")),
			chip: document.querySelector('.ca-nbhds [aria-current="true"]')?.textContent?.trim() ?? "",
		}));
		assert.match(result.heading, /\d+/, "the filtered page reports its count");
		assert.ok(result.places.length > 0, "the filtered page shows rows");
		assert.ok(result.places.every((value) => value === name), `every row is exactly ${name}`);
		assert.ok(result.chip.startsWith(name), "the exact neighbourhood is marked current");
		assert.deepEqual(errors, []);
		console.log(`town: ${rows} neighbourhood rows, exact filter for ${name} OK`);
		await page.close();
	}

	// Fallbacks: the still, the copy and the links, with no camera to explain.
	{
		const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
		const page = await context.newPage();
		await page.goto(`${base}/`, { waitUntil: "networkidle", timeout: 120000 });
		await page.evaluate(() => window.scrollTo(0, 1200));
		await page.waitForTimeout(800);
		assert.equal(await page.evaluate(() => Boolean(document.querySelector("[data-map-background] .ca-map.is-live"))), false, "reduced motion keeps the still");
		assert.ok(await page.locator("[data-property] a").count() > 0, "reduced motion keeps the property links");
		await context.close();
	}
	{
		const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, javaScriptEnabled: false });
		const page = await context.newPage();
		await page.goto(`${base}/`, { waitUntil: "load", timeout: 120000 });
		assert.ok(await page.locator("[data-property] a").count() > 0, "no-JS keeps the property links");
		assert.ok(await page.locator("[data-map-background] .ca-map__still img").count() > 0, "no-JS keeps the still");
		assert.equal(await page.locator("[data-map-background] .maplibregl-canvas").count(), 0, "no-JS loads no map");
		await context.close();
	}
	console.log("reduced-motion and no-JS: still, content and links OK");
} finally {
	await browser.close();
}
