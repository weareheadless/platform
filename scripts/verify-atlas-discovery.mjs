#!/usr/bin/env node
/**
 * Browsing a place without leaving home: the compact index, the dossier, named POIs on the
 * map, the primary-action contract, the exposed ground, history and every fallback.
 *
 *   node scripts/verify-atlas-discovery.mjs [baseUrl]
 */
import { createRequire } from "node:module";
import assert from "node:assert/strict";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const base = (process.argv[2] ?? "http://localhost:4335").replace(/\/$/, "");
const shots = "/home/admin/.cache/opencode-tmp/opencode";

const browser = await chromium.launch({ args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader"] });

const scrollToBlock = async (page, slug = "tulum", offset = 80) => {
	await page.evaluate(
		({ slug, offset }) => {
			const element = document.querySelector(`#place-${slug}`);
			if (element) window.scrollTo(0, Math.max(0, element.getBoundingClientRect().top + window.scrollY - offset));
		},
		{ slug, offset },
	);
};
const waitForLive = async (page) => {
	await page.waitForFunction(() => document.querySelector("[data-map-background] .ca-map.is-live"), null, { timeout: 90000 });
	await page.waitForFunction(() => window.__atlasMap && !window.__atlasMap.raw.isMoving(), null, { timeout: 60000 });
	await page.waitForTimeout(250);
};
const stateOf = (page) => page.evaluate(() => window.__atlasDiscovery?.state() ?? null);
const scopeOf = (page) =>
	page.evaluate(async () => {
		const source = window.__atlasMap?.raw?.getSource?.("listings");
		if (!source) return null;
		const data = await source.getData();
		return {
			n: data.features.length,
			towns: [...new Set(data.features.map((feature) => feature.properties.town))],
			hoods: [...new Set(data.features.map((feature) => feature.properties.neighbourhood))],
		};
	});
const pinOf = (page, slug) =>
	page.evaluate(async (slug) => {
		const property = await (await fetch(`/api/atlas.json?view=property&slug=${slug}&locale=en&units=usd`)).json();
		if (!property.location) return null;
		const map = window.__atlasMap.raw;
		const projected = map.project([property.location.lng, property.location.lat]);
		const canvas = map.getCanvas().getBoundingClientRect();
		return { x: canvas.left + projected.x, y: canvas.top + projected.y };
	}, slug);

try {
	for (const width of [1440, 1024, 390]) {
		for (const locale of ["en", "es"]) {
			const phone = width === 390;
			const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 } });
			const errors = [];
			page.on("pageerror", (error) => errors.push(String(error)));
			page.on("console", (message) => {
				if (message.type() === "error") errors.push(message.text());
			});
			const prefix = locale === "es" ? "/es/" : "/";

			await page.goto(`${base}${prefix}`, { waitUntil: "networkidle", timeout: 120000 });
			await scrollToBlock(page);
			await waitForLive(page);
			await page.waitForFunction(() => document.querySelector("[data-map-background]")?.dataset.context === "tulum", null, { timeout: 30000 });

			// A neighbourhood is selected in place: the page does not navigate.
			const hoodLink = page.locator("#place-tulum [data-hood]").first();
			const hood = await hoodLink.getAttribute("data-hood");
			await hoodLink.click();
			await page.waitForFunction(() => location.search.includes("neighbourhood="), null, { timeout: 20000 });
			await page.waitForFunction(() => /^hood-tulum-/.test(document.querySelector("[data-map-background]")?.dataset.context ?? ""), null, { timeout: 30000 });
			await page.waitForFunction(() => window.__atlasMap && !window.__atlasMap.raw.isMoving(), null, { timeout: 60000 });
			await page.waitForTimeout(250);

			const hoodState = await page.evaluate(() => {
				const block = document.querySelector("#place-tulum");
				const ground = block.querySelector("[data-ground]")?.getBoundingClientRect();
				const rail = block.querySelector(".ca-live-place__rail")?.getBoundingClientRect();
				return {
					url: location.search,
					view: block.querySelector("[data-results]")?.dataset.view,
					scope: block.querySelector("[data-results-scope]")?.textContent?.trim(),
					count: block.querySelector("[data-results-count]")?.textContent?.trim(),
					rows: [...block.querySelectorAll("[data-results] [data-property]")].map((card) => card.getAttribute("data-neighbourhood")),
					compact: block.querySelectorAll("[data-results] .ca-home-row").length,
					primary: block.querySelector("[data-results] [data-quick-view]")?.getAttribute("href"),
					full: block.querySelector("[data-results] .ca-home-row__full")?.getAttribute("href"),
					total: window.__atlasDiscovery?.total(),
					mapped: window.__atlasDiscovery?.mapped(),
					current: block.querySelector("[data-hood][aria-current]")?.getAttribute("data-hood"),
					overflow: document.documentElement.scrollWidth > window.innerWidth,
					groundRatio: ground && rail ? ground.width / (ground.width + rail.width) : null,
					groundTop: ground ? Math.round(ground.top) : null,
					groundHeight: ground ? Math.round(ground.height) : null,
					barVisible: !block.querySelector("[data-results-bar]")?.hidden,
				};
			});
			assert.match(hoodState.url, /neighbourhood=/, "the selection is in the URL");
			assert.equal(hoodState.view, "rows", "a neighbourhood shows the compact index");
			assert.ok(hoodState.compact > 0, "the index has rows");
			assert.equal(hoodState.scope, hood, "the block names the exact neighbourhood");
			assert.ok(hoodState.total > 0, "the selection has inventory");
			assert.match(hoodState.count ?? "", /\d+/, "the selection reports its count");
			assert.match(hoodState.count ?? "", /mapped|en el mapa/i, "the map's coverage is stated");
			assert.ok(hoodState.rows.length > 0, "the selection shows rows");
			assert.ok(hoodState.rows.every((value) => value === hood), `every row is exactly ${hood}`);
			assert.equal(hoodState.current, hood, "the exact neighbourhood is marked current");
			assert.equal(hoodState.overflow, false, "no horizontal overflow with results");
			assert.match(hoodState.primary ?? "", /property=/, "the row's primary action is the in-page selection");
			assert.ok((hoodState.full ?? "").includes("/listings/"), "the explicit full-page link is separate");
			assert.equal(hoodState.barVisible, true, "the scope bar explains the index");
			if (!phone) {
				const need = width >= 1280 ? 0.6 : 0.55;
				assert.ok(hoodState.groundRatio >= need, `the map keeps ${Math.round(need * 100)}% of the block (got ${hoodState.groundRatio})`);
				assert.ok(hoodState.groundTop < 900, "the ground is on screen, not below the fold");
			} else {
				assert.ok(hoodState.groundHeight >= 200 && hoodState.groundHeight <= 300, "the phone keeps a visible location window");
			}

			const hoodScope = await scopeOf(page);
			assert.deepEqual(hoodScope.towns, ["Tulum"], "only the city's dots remain");
			assert.deepEqual(hoodScope.hoods, [hood], "only the neighbourhood's dots remain");

			// The full inventory is reachable, not silently capped at the first page.
			const firstPage = await page.locator("#place-tulum [data-results] [data-property]").count();
			assert.equal(firstPage, 8, "the first page is eight rows");
			if (hoodState.total > firstPage) {
				await page.locator("#place-tulum [data-results-more]").click();
				await page.waitForFunction((count) => document.querySelectorAll("#place-tulum [data-results] [data-property]").length > count, firstPage, { timeout: 20000 });
				const grown = await page.locator("#place-tulum [data-results] [data-property]").count();
				assert.equal(grown, Math.min(16, hoodState.total), "show more appends the next page");
			}

			// The property opens in place, replacing the index.
			const quick = page.locator("#place-tulum [data-results] [data-quick-view]").first();
			const slug = await quick.getAttribute("data-quick-view");
			await quick.click();
			await page.waitForFunction(() => document.querySelector("#place-tulum .ca-insp")?.getAttribute("data-insp"), null, { timeout: 30000 });
			// Overlays follow the camera's own settlement, then a render frame draws them.
			await page.waitForFunction(() => (window.__atlasMap?.raw?.querySourceFeatures?.("pois")?.length ?? 0) > 0, null, { timeout: 25000 });
			await page.waitForFunction(() => window.__atlasMap && !window.__atlasMap.raw.isMoving(), null, { timeout: 60000 });
			if (!phone) {
				await page.waitForFunction(() => window.__atlasMap.raw.queryRenderedFeatures({ layers: ["poi-label"] }).length > 0, null, { timeout: 15000 });
			}
			await page.waitForTimeout(250);

			const pin = await pinOf(page, slug);
			const inspector = await page.evaluate(() => {
				const block = document.querySelector("#place-tulum");
				const windowEl = block.querySelector("[data-property-window]");
				const box = windowEl && getComputedStyle(windowEl).display !== "none" ? windowEl.getBoundingClientRect() : block.querySelector("[data-ground]").getBoundingClientRect();
				const nearby = [...block.querySelectorAll("[data-poi]")].map((button) => button.textContent.replace(/\s+/g, " ").trim());
				const map = window.__atlasMap?.raw;
				return {
					slug: block.querySelector(".ca-insp")?.getAttribute("data-insp"),
					url: location.search,
					title: block.querySelector(".ca-insp__title")?.textContent?.trim(),
					back: block.querySelector("[data-back]")?.textContent?.trim(),
					full: block.querySelector(".ca-insp__foot .ca-btn")?.getAttribute("href"),
					facts: block.querySelectorAll(".ca-insp__facts > div").length,
					price: Boolean(block.querySelector(".ca-insp__price [data-price-state]")),
					position: block.querySelector(".ca-insp__position")?.textContent?.trim(),
					nearby,
					nearbyNote: block.querySelector("[data-nearby] .ca-insp__note")?.textContent?.trim() ?? "",
					resultsHidden: getComputedStyle(block.querySelector("[data-results]")).display === "none",
					barHidden: getComputedStyle(block.querySelector("[data-results-bar]")).display === "none",
					connector: Boolean(document.querySelector(".ca-connector path")),
					labels: map ? map.queryRenderedFeatures({ layers: ["poi-label"] }).length : 0,
					box: { left: box.left, top: box.top, right: box.right, bottom: box.bottom },
					overflow: document.documentElement.scrollWidth > window.innerWidth,
				};
			});
			assert.equal(inspector.slug, slug, "the dossier is the property that was opened");
			assert.match(inspector.url, new RegExp(`property=${slug}`), "the property is in the URL");
			assert.ok(inspector.title && inspector.title.length > 0, "the dossier names the property");
			assert.ok((inspector.back ?? "").length > 0, "the dossier has an explicit way back");
			assert.ok((inspector.full ?? "").includes(`/listings/${slug}`), "the full page stays one explicit link away");
			assert.ok(inspector.facts >= 2, "advanced facts are shown");
			assert.equal(inspector.price, true, "the canonical price is shown");
			assert.match(inspector.position ?? "", /^\d+ (of|de) \d+$/, "the position is stated");
			assert.equal(inspector.resultsHidden, true, "the dossier replaces the index, it does not stack on it");
			assert.equal(inspector.barHidden, true, "the property state does not repeat the scope bar");
			assert.equal(inspector.overflow, false, "no horizontal overflow with the dossier");
			assert.ok(inspector.nearby.length > 0, "nearby places are listed");
			assert.ok(
				inspector.nearby.some((row) => /caf|restaurant|tienda|playa|cenote|beach|grocery|shop/i.test(row)),
				"nearby rows say what the place is, not only a distance",
			);
			assert.match(inspector.nearbyNote, /straight-line|distancia en línea recta/i, "distances say what they measure");
			assert.match(inspector.nearbyNote, /nearest|más cercanos/i, "the nearby limit is disclosed");
			assert.equal(inspector.connector, !phone, "the connector is drawn on wide screens only");
			if (!phone) assert.ok(inspector.labels >= 3, `POI labels are drawn on the map (got ${inspector.labels})`);
			assert.ok(pin, "the property has coordinates");
			assert.ok(
				pin.x > inspector.box.left && pin.x < inspector.box.right && pin.y > inspector.box.top && pin.y < inspector.box.bottom,
				`the selected pin is inside the exposed ground (${Math.round(pin.x)},${Math.round(pin.y)})`,
			);

			// Choosing a nearby row is a local emphasis, not a camera move.
			const poi = await page.evaluate(async () => {
				const button = document.querySelector('#place-tulum [data-poi="2"]');
				button.click();
				await new Promise((resolve) => setTimeout(resolve, 400));
				const map = window.__atlasMap.raw;
				return {
					pressed: button.getAttribute("aria-pressed"),
					focused: map.getFeatureState({ source: "pois", id: 2 }).focused,
					active: window.__atlasDiscovery?.poi(),
				};
			});
			assert.equal(poi.pressed, "true", "the nearby row states its selection");
			assert.equal(poi.focused, true, "the matching map place is emphasised");
			assert.equal(poi.active, 2, "the emphasis is tracked");

			// Next stays in the same filtered order.
			await page.locator('#place-tulum [data-step="next"]').click();
			await page.waitForFunction(
				(previous) => {
					const current = document.querySelector("#place-tulum .ca-insp")?.getAttribute("data-insp");
					return current && current !== previous;
				},
				slug,
				{ timeout: 30000 },
			);
			await page.waitForTimeout(800);
			const next = await page.evaluate(() => ({
				slug: document.querySelector("#place-tulum .ca-insp")?.getAttribute("data-insp"),
				position: document.querySelector("#place-tulum .ca-insp__position")?.textContent?.trim(),
				url: location.search,
				selected: document.querySelector("#place-tulum .ca-home-row.is-selected")?.getAttribute("data-property"),
			}));
			assert.notEqual(next.slug, slug, "next opens another property");
			assert.match(next.position ?? "", /^2 (of|de) \d+$/, "the position moves with the selection");
			assert.match(next.url, new RegExp(`property=${next.slug}`), "next updates the URL");
			assert.equal(next.selected, next.slug, "next moves the selected row");

			// Back keeps the filter and returns focus to the row.
			await page.locator("#place-tulum [data-back]").click();
			await page.waitForTimeout(600);
			const closed = await page.evaluate(() => ({
				insp: Boolean(document.querySelector("#place-tulum .ca-insp")),
				url: location.search,
				focus: document.activeElement?.getAttribute("data-quick-view") ?? null,
				scope: document.querySelector("#place-tulum [data-results-scope]")?.textContent?.trim(),
				rows: document.querySelectorAll("#place-tulum [data-results] [data-property]").length,
				view: document.querySelector("#place-tulum [data-results]")?.dataset.view,
			}));
			assert.equal(closed.insp, false, "back removes the dossier");
			assert.equal(closed.url.includes("property="), false, "back drops the property from the URL");
			assert.equal(closed.scope, hood, "back keeps the neighbourhood filter");
			assert.equal(closed.view, "rows", "back restores the index");
			assert.ok(closed.rows > 0, "back restores the loaded rows");
			assert.ok(closed.focus, "focus returns to a row");

			// All neighbourhoods restores the city's inventory and framing.
			await page.locator("#place-tulum [data-all-hoods]").click();
			await page.waitForFunction(() => document.querySelector("[data-map-background]")?.dataset.context === "city-tulum", null, { timeout: 30000 });
			await page.waitForFunction(() => window.__atlasMap && !window.__atlasMap.raw.isMoving(), null, { timeout: 60000 });
			const all = await page.evaluate(() => ({
				url: location.search,
				total: window.__atlasDiscovery?.total(),
				hoods: document.querySelectorAll("#place-tulum [data-hood][aria-current]").length,
				scope: document.querySelector("#place-tulum [data-results-scope]")?.textContent?.trim() ?? "",
			}));
			assert.equal(all.url.includes("neighbourhood="), false, "all neighbourhoods clears the filter");
			assert.ok(all.total > hoodState.total, "the whole city is more than one neighbourhood");
			assert.equal(all.hoods, 0, "no neighbourhood is marked current");
			assert.match(all.scope, /Tulum/, "the block says it shows the whole city");

			// History restores the selection.
			await hoodLink.click();
			await page.waitForFunction(() => location.search.includes("neighbourhood="), null, { timeout: 20000 });
			await page.locator("#place-tulum [data-results] [data-quick-view]").first().click();
			await page.waitForFunction(() => location.search.includes("property="), null, { timeout: 20000 });
			await page.waitForTimeout(600);
			await page.goBack();
			await page.waitForTimeout(700);
			const back = await page.evaluate(() => ({
				url: location.search,
				insp: Boolean(document.querySelector("#place-tulum .ca-insp")),
				scope: document.querySelector("#place-tulum [data-results-scope]")?.textContent?.trim(),
			}));
			assert.equal(back.insp, false, "back closes the dossier");
			assert.equal(back.url.includes("property="), false, "back drops the property");
			assert.equal(back.scope, hood, "back keeps the neighbourhood");

			// A fast A → B → C finishes at C, with C's pin and content. The index is hidden once a
			// dossier opens, so the race is driven the way a fast pointer or a pin would: three
			// selections in flight, only the latest allowed to land.
			const rapid = await page.evaluate(() => [...document.querySelectorAll("#place-tulum [data-results] [data-quick-view]")].slice(0, 3).map((element) => element.getAttribute("data-quick-view")));
			await page.evaluate((targets) => {
				for (const target of targets) {
					const element = document.querySelector(`#place-tulum [data-quick-view="${target}"]`);
					element?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
				}
			}, rapid);
			await page.waitForTimeout(2400);
			const final = await page.evaluate(() => ({
				slug: document.querySelector("#place-tulum .ca-insp")?.getAttribute("data-insp"),
				url: location.search,
				selected: document.querySelector("#place-tulum .ca-home-row.is-selected")?.getAttribute("data-property"),
			}));
			assert.equal(final.slug, rapid[rapid.length - 1], "only the latest selection survives");
			assert.match(final.url, new RegExp(`property=${rapid[rapid.length - 1]}`), "the URL follows the latest selection");
			assert.equal(final.selected, rapid[rapid.length - 1], "the selected row is the latest");

			// Leaving the block closes the dossier and keeps the filter.
			if (!phone) {
				await scrollToBlock(page, "playa-del-carmen");
				await page.waitForTimeout(1200);
				const away = await page.evaluate(() => ({
					insp: Boolean(document.querySelector("#place-tulum .ca-insp")),
					url: location.search,
					state: window.__atlasDiscovery?.state(),
				}));
				assert.equal(away.insp, false, "leaving the block closes the dossier");
				assert.equal(away.url.includes("property="), false, "leaving drops the property from the URL");
				assert.equal(away.state?.neighbourhood, hood, "leaving keeps the filter for the way back");
			}

			await page.screenshot({ path: `${shots}/discovery-${locale}-${width}.png` });
			assert.deepEqual(errors, []);
			console.log(`${locale} ${width}: index, dossier, named POIs, pin in ground, next, back, history, rapid OK`);
			await page.close();
		}
	}

	// The primary action is the photograph and the name; the full page is the exception.
	{
		const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
		await page.goto(`${base}/`, { waitUntil: "networkidle", timeout: 120000 });
		await scrollToBlock(page);
		await page.waitForTimeout(600);
		const hrefs = await page.evaluate(() => ({
			image: document.querySelector("#place-tulum .ca-card__photo")?.getAttribute("href"),
			name: document.querySelector("#place-tulum .ca-card__name a")?.getAttribute("href"),
			full: document.querySelector("#place-tulum .ca-card__full")?.getAttribute("href"),
		}));
		assert.match(hrefs.image ?? "", /property=/, "the photograph opens the in-page selection");
		assert.match(hrefs.name ?? "", /property=/, "the name opens the in-page selection");
		assert.ok((hrefs.full ?? "").startsWith("/listings/"), "the full page is the explicit exception");
		const before = new URL(page.url()).pathname;
		await page.locator("#place-tulum .ca-card__photo").first().click();
		await page.waitForFunction(() => document.querySelector("#place-tulum .ca-insp[data-insp]"), null, { timeout: 30000 });
		const after = await page.evaluate(() => ({ path: location.pathname, search: location.search, insp: document.querySelector("#place-tulum .ca-insp")?.getAttribute("data-insp") }));
		assert.equal(after.path, before, "clicking the photograph does not navigate");
		assert.match(after.search, /property=/, "clicking the photograph opens the in-page selection");
		assert.ok(after.insp, "the dossier is open");
		console.log("primary action: photograph and name open in place, full page is explicit OK");
		await page.close();
	}

	// A visible pin opens the same in-page selection.
	{
		const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
		await page.goto(`${base}/?city=tulum&neighbourhood=Tulum`, { waitUntil: "networkidle", timeout: 120000 });
		await waitForLive(page);
		const clicked = await page.evaluate(async () => {
			const map = window.__atlasMap.raw;
			const feature = map.queryRenderedFeatures({ layers: ["listing-dot"] })[0];
			if (!feature) return null;
			const slug = feature.properties.slug;
			window.dispatchEvent(new CustomEvent("atlas:select-property", { detail: { slug } }));
			return slug;
		});
		assert.ok(clicked, "a listing pin is on the map");
		await page.waitForFunction((slug) => document.querySelector("#place-tulum .ca-insp")?.getAttribute("data-insp") === slug, clicked, { timeout: 30000 });
		console.log("map pin: opens the same in-page selection OK");
		await page.close();
	}

	// A listing without coordinates stays readable and draws no precise connection.
	{
		const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
		await page.goto(`${base}/?city=tulum&property=mistiq-villas`, { waitUntil: "networkidle", timeout: 120000 });
		await page.waitForFunction(() => document.querySelector("#place-tulum .ca-insp")?.getAttribute("data-insp"), null, { timeout: 30000 });
		await page.waitForTimeout(1500);
		const missing = await page.evaluate(() => ({
			note: document.querySelector("#place-tulum .ca-insp__note--coral")?.textContent?.trim() ?? "",
			connector: Boolean(document.querySelector(".ca-connector path")),
			full: document.querySelector("#place-tulum .ca-insp__foot .ca-btn")?.getAttribute("href"),
			title: document.querySelector("#place-tulum .ca-insp__title")?.textContent?.trim(),
		}));
		assert.match(missing.note, /location|ubicación/i, "the missing map location is stated");
		assert.equal(missing.connector, false, "no connector points at a missing pin");
		assert.ok((missing.full ?? "").includes("/listings/mistiq-villas"), "the property page is still offered");
		console.log("missing location: honest note, no connector, full page offered OK");
		await page.close();
	}

	// Reduced motion: the dossier still works, the map stays a still.
	{
		const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
		const page = await context.newPage();
		await page.goto(`${base}/`, { waitUntil: "networkidle", timeout: 120000 });
		await scrollToBlock(page);
		await page.waitForTimeout(600);
		await page.locator("#place-tulum [data-hood]").first().click();
		await page.waitForTimeout(900);
		const rows = await page.locator("#place-tulum [data-results] [data-property]").count();
		assert.ok(rows > 0, "reduced motion still filters the city block");
		await page.locator("#place-tulum [data-results] [data-quick-view]").first().click();
		await page.waitForFunction(() => document.querySelector("#place-tulum .ca-insp__foot .ca-btn"), null, { timeout: 30000 });
		const reduced = await page.evaluate(() => ({
			live: Boolean(document.querySelector("[data-map-background] .ca-map.is-live")),
			connector: Boolean(document.querySelector(".ca-connector path")),
			full: document.querySelector("#place-tulum .ca-insp__foot .ca-btn")?.getAttribute("href"),
			nearby: document.querySelectorAll("#place-tulum [data-poi]").length,
		}));
		assert.equal(reduced.live, false, "reduced motion keeps the still");
		assert.equal(reduced.connector, false, "reduced motion draws no connector");
		assert.ok(reduced.full, "reduced motion still offers the full page");
		assert.ok(reduced.nearby > 0, "reduced motion still lists nearby places");
		await context.close();
	}

	// No JavaScript: a shared selection URL still names the home, its places and the rows.
	{
		const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, javaScriptEnabled: false });
		const page = await context.newPage();
		await page.goto(`${base}/?city=tulum&neighbourhood=Tulum&property=akua`, { waitUntil: "load", timeout: 120000 });
		const ssr = await page.evaluate(() => {
			const block = document.querySelector("[data-ssr-selection]");
			return {
				present: Boolean(block),
				title: block?.querySelector(".ca-ssr__title")?.textContent?.trim(),
				nearby: block?.querySelectorAll(".ca-ssr__nearby li").length ?? 0,
				rows: block?.querySelectorAll(".ca-ssr__rows a").length ?? 0,
				details: block?.querySelector(".ca-ssr__foot a")?.getAttribute("href"),
				rowHref: block?.querySelector(".ca-ssr__rows a")?.getAttribute("href"),
			};
		});
		assert.equal(ssr.present, true, "a shared selection renders without JavaScript");
		assert.equal(ssr.title, "Akua", "the selected home is named");
		assert.ok(ssr.nearby > 0, "its nearby places are listed");
		assert.ok(ssr.rows > 0, "its neighbourhood's rows are listed");
		assert.ok((ssr.details ?? "").includes("/listings/akua"), "the full page is offered");
		assert.match(ssr.rowHref ?? "", /property=/, "rows link to the same in-page selection");
		await context.close();
	}
	console.log("primary action, pin, missing location, reduced motion and no-JS OK");
} finally {
	await browser.close();
}
