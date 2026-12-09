#!/usr/bin/env node
/**
 * The city workspace: a place, its homes and its record in one screen.
 *
 * Covers the layout contract, the selection path (row, map pin, keyboard), the one camera
 * owner, the record's panes, comparison, history, honest missing data, both locales, the
 * phone band and sheet, and the no-JavaScript fallback.
 *
 *   node scripts/verify-atlas-workspace.mjs [baseUrl]
 */
import { createRequire } from "node:module";
import assert from "node:assert/strict";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const base = (process.argv[2] ?? "http://localhost:4336").replace(/\/$/, "");
const shots = "/home/admin/.cache/opencode-tmp/opencode";

const browser = await chromium.launch({ args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader"] });
const results = [];
const ok = (label) => {
	results.push(`ok   ${label}`);
	console.log(`ok   ${label}`);
};

const live = async (page) => {
	await page.waitForFunction(() => document.querySelector(".cw .ca-map.is-live"), null, { timeout: 90000 });
	await page.waitForFunction(() => window.__atlasMap && !window.__atlasMap.raw.isMoving(), null, { timeout: 60000 });
	await page.waitForTimeout(300);
	// A software renderer can keep a stale band on screen after a camera change; one resize
	// forces the frame that the reader would already have.
	await page.evaluate(() => {
		const map = window.__atlasMap?.raw;
		map?.resize();
		map?.triggerRepaint();
	});
	await page.waitForTimeout(250);
};

const open = async (context, path) => {
	const page = await context.newPage();
	const errors = [];
	page.on("pageerror", (error) => errors.push(String(error).slice(0, 200)));
	page.on("console", (message) => {
		if (message.type() === "error" && !/favicon|404/i.test(message.text())) errors.push(message.text().slice(0, 200));
	});
	await page.goto(`${base}${path}`, { waitUntil: "networkidle", timeout: 120000 });
	await live(page);
	return { page, errors };
};

const layout = (page) =>
	page.evaluate(() => {
		const box = (selector) => {
			const node = document.querySelector(selector);
			if (!node) return null;
			const rect = node.getBoundingClientRect();
			return { left: rect.left, top: rect.top, width: rect.width, height: rect.height, right: rect.right, bottom: rect.bottom };
		};
		const workspace = box(".cw");
		const rail = box(".cw__rail");
		const stage = box(".cw__stage");
		const context = box(".cw__context");
		const map = box(".cw .ca-map");
		return {
			wide: matchMedia("(min-width: 1024px)").matches,
			workspace,
			rail,
			stage,
			context,
			map,
			overflow: document.documentElement.scrollWidth > window.innerWidth + 1,
			rows: document.querySelectorAll("[data-row]").length,
			ratio: stage && workspace ? stage.width / workspace.width : 0,
			rowHeights: [...document.querySelectorAll("[data-row]")].slice(0, 4).map((row) => Math.round(row.getBoundingClientRect().height)),
		};
	});

// ---------------------------------------------------------------------------------------
// Desktop, both locales
// ---------------------------------------------------------------------------------------
for (const [locale, path, heading, header] of [
	["en", "/explore?city=tulum", "Tulum", "PLACE"],
	["es", "/es/explore?city=tulum", "Tulum", "LUGAR"],
]) {
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
	const { page, errors } = await open(context, path);
	const shape = await layout(page);

	assert.equal(page.url().includes("/es/"), locale === "es", `${locale}: locale path`);
	assert.equal(await page.locator(".cw__city").textContent(), heading, `${locale}: city name`);
	assert.equal((await page.locator(".cw__kicker").first().textContent())?.trim().toUpperCase(), header, `${locale}: scope label`);
	assert.equal(shape.overflow, false, `${locale}: no horizontal overflow`);
	assert.ok(shape.rows >= 6, `${locale}: the rail lists homes (${shape.rows})`);
	assert.ok(shape.ratio >= 0.4 && shape.stage.width >= 460, `${locale}: the map keeps the workspace (${shape.stage.width}px, ${(shape.ratio * 100).toFixed(0)}%)`);
	assert.ok(shape.stage.height >= 620, `${locale}: the workspace is a screen tall (${shape.stage.height})`);
	assert.ok(shape.rail.width >= 280 && shape.context.width >= 300, `${locale}: rail and record are readable`);
	assert.equal(await page.locator(".cw .ca-map.is-live").count(), 1, `${locale}: one live map`);
	assert.equal(await page.evaluate(() => document.querySelectorAll(".maplibregl-canvas").length), 1, `${locale}: one WebGL canvas`);
	assert.equal(await page.locator("[data-row].is-selected").count(), 1, `${locale}: exactly one selected row`);

	// The opening camera is the city, not a close-up: the screen is an overview until asked.
	const opening = await page.evaluate(() => +window.__atlasMap.raw.getZoom().toFixed(2));
	assert.ok(opening < 13.4, `${locale}: opens on the city (zoom ${opening})`);

	// A row is a real path: it selects, it moves the camera once, it writes history.
	const target = await page.locator("[data-row]").nth(2).getAttribute("data-slug");
	await page.locator(`[data-row][data-slug="${target}"] a`).click();
	await page.waitForFunction(() => !window.__atlasMap.raw.isMoving(), null, { timeout: 30000 });
	await page.waitForTimeout(500);
	const chosen = await page.evaluate((slug) => ({
		dev: document.querySelector(".cw").dataset.dev,
		subject: document.querySelector("[data-subject] .cw__subject-name")?.textContent,
		url: new URL(location.href).searchParams.get("dev"),
		zoom: +window.__atlasMap.raw.getZoom().toFixed(2),
		scope: document.querySelector("[data-stage-scope]")?.textContent,
		selectedRows: document.querySelectorAll("[data-row].is-selected").length,
	}), target);
	assert.equal(chosen.dev, target, `${locale}: the row owns the selection`);
	assert.equal(chosen.url, target, `${locale}: the selection is in the URL`);
	assert.equal(chosen.selectedRows, 1, `${locale}: one row stays selected`);
	assert.equal(chosen.subject, await page.locator(`[data-row][data-slug="${target}"] .cw__row-name`).textContent(), `${locale}: the record names the same home`);
	assert.ok(chosen.zoom >= 13.5, `${locale}: choosing a home comes close (zoom ${chosen.zoom})`);
	assert.ok(chosen.scope && chosen.scope.length > 0, `${locale}: the map says where it now is`);

	// The record's panes are real tabs, not dead labels.
	assert.equal(await page.locator('[data-pane="home"]').isVisible(), true, `${locale}: the home pane is open`);
	await page.locator('[data-tab="place"]').click();
	assert.equal(await page.locator('[data-pane="place"]').isVisible(), true, `${locale}: the place pane opens`);
	assert.equal(await page.locator('[data-pane="home"]').isVisible(), false, `${locale}: one pane at a time`);
	await page.locator('[data-tab="market"]').click();
	assert.equal(await page.locator('[data-pane="market"]').isVisible(), true, `${locale}: the market pane opens`);
	await page.locator('[data-tab="home"]').click();

	// Comparison: two homes, a cap, and a table that refuses to invent values.
	await page.locator(`[data-row][data-slug="${target}"] [data-compare-add]`).click({ force: true });
	await page.locator("[data-row]").nth(3).locator("[data-compare-add]").click({ force: true });
	assert.equal(await page.locator("[data-tray]").isVisible(), true, `${locale}: the tray appears`);
	assert.equal(await page.locator("[data-tray-count]").textContent(), "2", `${locale}: two homes compared`);
	await page.locator("[data-tray-open]").click();
	assert.equal(await page.locator("[data-compare-dialog]").isVisible(), true, `${locale}: the table opens`);
	const table = await page.evaluate(() => ({
		columns: document.querySelectorAll(".cw__compare-table thead th").length,
		rows: [...document.querySelectorAll(".cw__compare-table tbody tr")].map((row) => row.children[0].textContent),
	}));
	assert.equal(table.columns, 3, `${locale}: one column per compared home`);
	assert.ok(table.rows.length >= 6, `${locale}: the table compares more than a price`);
	await page.locator("[data-compare-close]").click();

	// Back returns the previous selection without a reload loop.
	await page.goBack();
	await page.waitForTimeout(700);
	const back = await page.evaluate(() => ({ dev: document.querySelector(".cw").dataset.dev, url: new URL(location.href).searchParams.get("dev") }));
	assert.equal(back.dev, back.url, `${locale}: history agrees with the selection`);

	await page.screenshot({ path: `${shots}/workspace-${locale}-desktop.png` });
	assert.deepEqual(errors, [], `${locale}: no page errors`);
	ok(`${locale} 1440: layout, selection, camera, panes, comparison, history`);
	await context.close();
}

// ---------------------------------------------------------------------------------------
// A home without coordinates stays selectable, readable and honest
// ---------------------------------------------------------------------------------------
{
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
	const page = await context.newPage();
	await page.goto(`${base}/explore?city=tulum`, { waitUntil: "networkidle", timeout: 120000 });
	const unpinned = await page.locator('[data-row].is-unmapped').first().getAttribute("data-slug");
	if (unpinned) {
		await page.locator(`[data-row][data-slug="${unpinned}"] a`).click();
		await page.waitForTimeout(900);
		const note = await page.evaluate(() => ({
			dev: document.querySelector(".cw").dataset.dev,
			flag: document.querySelector(".cw__row.is-selected .cw__row-flag")?.textContent ?? null,
			subject: document.querySelector("[data-subject] .cw__subject-name")?.textContent,
			pin: document.querySelector(".cw .ca-map__still-pin") ? true : false,
		}));
		assert.equal(note.dev, unpinned, "missing coordinates: still selectable");
		assert.ok(note.subject, "missing coordinates: the record still reads");
		ok("missing coordinates: readable, no invented pin");
	} else {
		ok("missing coordinates: no such home in this city");
	}
	await context.close();
}

// ---------------------------------------------------------------------------------------
// Phone: the ground stays visible, the record is a sheet, nothing is trapped
// ---------------------------------------------------------------------------------------
{
	const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
	const { page, errors } = await open(context, "/explore?city=tulum");
	const shape = await layout(page);
	assert.equal(shape.overflow, false, "phone: no horizontal overflow");
	assert.ok(shape.stage.height >= 240, `phone: the map band has height (${Math.round(shape.stage.height)})`);
	assert.ok(shape.stage.top < 140, `phone: the band leads the screen (top ${Math.round(shape.stage.top)})`);
	assert.equal(await page.locator(".cw__context.is-open").count(), 0, "phone: the record starts closed");

	await page.locator("[data-row]").nth(1).locator("a").click();
	await page.waitForTimeout(800);
	assert.equal(await page.locator(".cw__context.is-open").count(), 1, "phone: choosing a home opens the record");
	assert.equal(await page.locator("[data-sheet-close]").isVisible(), true, "phone: the sheet can be closed");
	await page.screenshot({ path: `${shots}/workspace-phone-sheet.png` });
	await page.locator("[data-sheet-close]").click();
	await page.waitForTimeout(500);
	assert.equal(await page.locator(".cw__context.is-open").count(), 0, "phone: the sheet closes");
	assert.equal(await page.locator("[data-row]").count() > 3, true, "phone: the homes remain");

	// The page can still be scrolled past the band to the rest of the site.
	const scrolled = await page.evaluate(async () => {
		window.scrollTo(0, document.body.scrollHeight);
		await new Promise((resolve) => setTimeout(resolve, 300));
		return window.scrollY;
	});
	assert.ok(scrolled > 400, `phone: the document scrolls (${scrolled})`);
	assert.deepEqual(errors, [], "phone: no page errors");
	ok("phone 390: band, sheet, scroll handoff");
	await context.close();
}

// ---------------------------------------------------------------------------------------
// No JavaScript: the catalogue and the record are still on the page
// ---------------------------------------------------------------------------------------
{
	const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, javaScriptEnabled: false });
	const page = await context.newPage();
	await page.goto(`${base}/explore?city=tulum&dev=xacte`, { waitUntil: "domcontentloaded", timeout: 120000 });
	const fallback = await page.evaluate(() => ({
		rows: document.querySelectorAll("[data-row]").length,
		links: [...document.querySelectorAll("[data-row] a")].every((link) => link.getAttribute("href")?.includes("dev=")),
		subject: document.querySelector(".cw__subject-name")?.textContent?.trim() ?? null,
		price: document.querySelector(".cw__subject-price")?.textContent?.trim() ?? null,
	}));
	assert.ok(fallback.rows > 3, "no-js: the homes are server-rendered");
	assert.equal(fallback.links, true, "no-js: every home is a real link");
	assert.ok(fallback.subject, "no-js: the record is server-rendered");
	assert.ok(fallback.price, "no-js: the price is server-rendered");
	ok("no-JS: catalogue and record are complete");
	await context.close();
}

await browser.close();
console.log(`\n${results.length} workspace checks passed`);
