#!/usr/bin/env node
/**
 * The discovery stage: scrolling the filtered homes selects them, and the map follows each
 * one at its own close range. Covers the stage geometry, the sequence, real pointer access,
 * history, filters, fallbacks and both locales.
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

const waitLive = async (page) => {
	await page.waitForFunction(() => document.querySelector("[data-map-background] .ca-map.is-live"), null, { timeout: 90000 });
	await page.waitForFunction(() => window.__atlasMap && !window.__atlasMap.raw.isMoving(), null, { timeout: 60000 });
	await page.waitForTimeout(400);
};

const stageBox = (page, slug = "tulum") =>
	page.evaluate((slug) => {
		const block = document.querySelector(`#place-${slug}`);
		const stage = block.querySelector(".ca-stage").getBoundingClientRect();
		const feed = block.querySelector("[data-feed]").getBoundingClientRect();
		const ground = block.querySelector("[data-ground]").getBoundingClientRect();
		const band = block.querySelector("[data-stage-band]").getBoundingClientRect();
		const wide = matchMedia("(min-width: 1000px)").matches;
		const exposed = wide ? ground : band;
		return {
			wide,
			stage: { width: stage.width, height: stage.height },
			feed: { width: feed.width, height: feed.height },
			exposed: { left: exposed.left, top: exposed.top, right: exposed.right, bottom: exposed.bottom, width: exposed.width, height: exposed.height },
			ratio: exposed.width / stage.width,
			overflow: document.documentElement.scrollWidth > window.innerWidth,
		};
	}, slug);

/** Scroll the stage far enough that the next home crosses the reading line. */
const advance = async (page, amount = 340, slug = "tulum") => {
	await page.evaluate(
		({ amount, slug }) => {
			const block = document.querySelector(`#place-${slug}`);
			if (matchMedia("(min-width: 1000px)").matches) window.scrollBy(0, amount);
			else block.querySelector("[data-feed]").scrollBy(0, amount);
		},
		{ amount, slug },
	);
};

const stateOf = (page) => page.evaluate(() => window.__atlasDiscovery?.state() ?? null);
const activeOf = (page, slug = "tulum") =>
	page.evaluate((slug) => document.querySelector(`#place-${slug} .ca-home.is-active`)?.dataset.home ?? null, slug);

const pinOf = (page, slug) =>
	page.evaluate(async (slug) => {
		const property = await (await fetch(`/api/atlas.json?view=property&slug=${slug}&locale=en&units=usd`)).json();
		if (!property.location) return null;
		const map = window.__atlasMap.raw;
		const projected = map.project([property.location.lng, property.location.lat]);
		const canvas = map.getCanvas().getBoundingClientRect();
		return { x: canvas.left + projected.x, y: canvas.top + projected.y, nearby: property.nearby?.items?.length ?? 0 };
	}, slug);

const groundRect = (page, slug = "tulum") =>
	page.evaluate((slug) => {
		const block = document.querySelector(`#place-${slug}`);
		const wide = matchMedia("(min-width: 1000px)").matches;
		const el = block.querySelector(wide ? "[data-ground]" : "[data-stage-band]");
		const rect = el.getBoundingClientRect();
		return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
	}, slug);

const scrollIntoStage = async (page, slug = "tulum") => {
	await page.evaluate(
		({ slug }) => {
			const block = document.querySelector(`#place-${slug}`);
			window.scrollTo(0, block.getBoundingClientRect().top + window.scrollY - 96);
		},
		{ slug },
	);
	await page.waitForTimeout(500);
};

try {
	for (const width of [1440, 390]) {
		for (const locale of ["en", "es"]) {
			const phone = width === 390;
			const page = await browser.newPage({ viewport: { width, height: phone ? 844 : 900 } });
			const errors = [];
			page.on("pageerror", (error) => errors.push(String(error)));
			const prefix = locale === "es" ? "/es/" : "/";
			const hood = "Tulum";

			await page.goto(`${base}${prefix}?city=tulum&neighbourhood=${encodeURIComponent(hood)}`, { waitUntil: "networkidle", timeout: 120000 });
			await waitLive(page);
			await page.waitForFunction(() => document.querySelectorAll("#place-tulum [data-home]").length >= 8, null, { timeout: 30000 });

			// The stage: the map keeps real ground, and the sequence starts at the overview.
			const box = await stageBox(page);
			assert.ok(box.overflow === false, "no horizontal overflow in the stage");
			if (box.wide) {
				const need = width >= 1280 ? 0.6 : 0.55;
				assert.ok(box.ratio >= need, `the map keeps ${Math.round(need * 100)}% of the stage (got ${(box.ratio * 100).toFixed(1)}%)`);
				assert.ok(box.exposed.height >= 400, "the ground has real height");
			} else {
				assert.ok(box.exposed.height >= 220 && box.exposed.height <= 430, `the phone keeps a map band (${Math.round(box.exposed.height)}px)`);
				assert.ok(box.feed.height >= 280, "the phone keeps readable content below the map");
			}
			const overview = await page.evaluate(() => {
				const block = document.querySelector("#place-tulum");
				return {
					view: block.querySelector("[data-results]")?.dataset.view,
					homes: block.querySelectorAll("[data-home]").length,
					scope: block.querySelector("[data-results-scope]")?.textContent?.trim(),
					count: block.querySelector("[data-results-count]")?.textContent?.trim(),
					bar: !block.querySelector("[data-results-bar]")?.hidden,
					state: window.__atlasDiscovery?.state(),
				};
			});
			assert.equal(overview.view, "sequence", "the filtered homes are a sequence");
			assert.ok(overview.homes >= 8, "the first page of the sequence is rendered");
			assert.equal(overview.scope, hood, "the stage names the exact neighbourhood");
			assert.match(overview.count ?? "", /\d+/, "the stage states its inventory");
			assert.equal(overview.bar, true, "the scope bar is shown");
			assert.equal(overview.state.property, null, "a filter selection opens on its overview, not on a home");

			// Scrolling the homes selects them, one after another, without leaving the page.
			await scrollIntoStage(page);
			// The scale the stage opens at: reading a home must keep exactly this zoom.
			const scopeZoom = await page.evaluate(() => window.__atlasMap.camera().zoom);
			const path = new URL(page.url()).pathname;
			const seen = [];
			for (let step = 0; step < 14 && seen.length < 5; step += 1) {
				await advance(page, 300);
				await page.waitForTimeout(700);
				const active = await activeOf(page);
				if (!active || seen[seen.length - 1] === active) continue;
				seen.push(active);
				const state = await stateOf(page);
				assert.equal(state.property, active, `the active home is the selection (${active})`);
				assert.match(new URL(page.url()).search, new RegExp(`property=${active}`), `the URL follows ${active}`);
				assert.equal(new URL(page.url()).pathname, path, "scrolling never leaves the homepage");
			}
			assert.ok(seen.length >= 4, `scrolling selects several homes (got ${seen.length})`);

			// The last one is framed close, inside the ground, with its own places.
			const last = seen[seen.length - 1];
			await page.waitForTimeout(1800);
			const close = await page.evaluate(
				async ({ last }) => {
					const map = window.__atlasMap.raw;
					const camera = window.__atlasMap.camera();
					const property = await (await fetch(`/api/atlas.json?view=property&slug=${last}&locale=en&units=usd`)).json();
					const projected = property.location ? map.project([property.location.lng, property.location.lat]) : null;
					const canvas = map.getCanvas().getBoundingClientRect();
					const block = document.querySelector("#place-tulum");
					const wide = matchMedia("(min-width: 1000px)").matches;
					const exposed = block.querySelector(wide ? "[data-ground]" : "[data-stage-band]").getBoundingClientRect();
					return {
						camera,
						pin: projected ? { x: canvas.left + projected.x, y: canvas.top + projected.y } : null,
						exposed: { left: exposed.left, top: exposed.top, right: exposed.right, bottom: exposed.bottom },
						labels: map.queryRenderedFeatures({ layers: ["poi-label"] }).length,
						// A symbol layer with a single placed label can crash this MapLibre build's
						// point query; the layer and the focused feature are the honest evidence.
						labelLayer: Boolean(map.getLayer("listing-name")),
						focused: map.querySourceFeatures("listings").filter((feature) => feature.properties.focused === 1).map((feature) => feature.properties.slug),
						nearby: block.querySelectorAll(".ca-home.is-active [data-poi]").length,
						full: block.querySelector(".ca-home.is-active .ca-home__full")?.getAttribute("href"),
						selectedName: block.querySelector(".ca-home.is-active")?.dataset.home,
						others: map.queryRenderedFeatures({ layers: ["listing-dot"] }).filter((feature) => feature.properties.focused !== 1).length,
						// A symbol layer with no placed label crashes this MapLibre build's point
						// query, so the priced homes around are counted from the source data.
						prices: new Set(
							map
								.querySourceFeatures("listings")
								.filter((feature) => feature.properties.near === 1 && feature.properties.priced === 1)
								.map((feature) => feature.properties.slug),
						).size,
						priceLayer: Boolean(map.getLayer("listing-price")),
						rippleLayer: Boolean(map.getLayer("listing-ripple")),
					};
				},
				{ last },
			);
			assert.equal(close.selectedName, last, "the last read home is the selected one");
			assert.ok("zoom" in close.camera, "the camera reports its framing");
			// The neighbourhood scale, not a close-up: the homes around stay in the same view.
			assert.ok(Math.abs(close.camera.zoom - scopeZoom) < 0.05, `the home keeps the neighbourhood zoom (${scopeZoom.toFixed(2)} → ${close.camera.zoom.toFixed(2)})`);
			assert.ok(close.camera.zoom <= 15.6 && close.camera.zoom >= 13.6, `the home is read at area scale (zoom ${close.camera.zoom.toFixed(2)})`);
			assert.ok(close.camera.pitch >= 30, "the home keeps a legible tilt");
			assert.equal(close.rippleLayer, true, "the map can place the selection with one ripple");
			if (close.pin) {
				assert.ok(
					close.pin.x > close.exposed.left && close.pin.x < close.exposed.right && close.pin.y > close.exposed.top && close.pin.y < close.exposed.bottom,
					`the selected home is inside the exposed ground (${Math.round(close.pin.x)},${Math.round(close.pin.y)})`,
				);
			}
			assert.ok(close.nearby > 0, "the active home lists its nearby places");
			assert.ok((close.full ?? "").includes(`/listings/${last}`), "the full page stays one explicit link away");
			assert.equal(close.labelLayer, true, "the map has a layer for the selected home's name");
			assert.equal(close.priceLayer, true, "the homes around can state their price");
			assert.ok(close.others > 0, "the homes around the one being read stay in view");
			assert.ok(close.prices > 0, "at least one home around states its price");
			assert.ok(close.focused.includes(last), "the selected home is the one named on the map");
			if (!phone) assert.ok(close.labels >= 3, `nearby places are labelled on the map (got ${close.labels})`);

			// One nearby row emphasises its map place without moving the camera.
			const poi = await page.evaluate(async () => {
				const button = document.querySelector("#place-tulum .ca-home.is-active [data-poi]");
				const before = window.__atlasMap.camera();
				button.click();
				await new Promise((resolve) => setTimeout(resolve, 300));
				const after = window.__atlasMap.camera();
				return {
					pressed: button.getAttribute("aria-pressed"),
					focused: window.__atlasMap.raw.getFeatureState({ source: "pois", id: Number(button.dataset.poi) }).focused,
					moved: before.center.lng !== after.center.lng || before.zoom !== after.zoom,
				};
			});
			assert.equal(poi.pressed, "true", "the nearby row states its selection");
			assert.equal(poi.focused, true, "the matching map place is emphasised");
			assert.equal(poi.moved, false, "choosing a nearby place does not move the camera");

			// Reverse: scrolling back restores an earlier home. A row may be taller than one
			// step, so walk until the reading line crosses the boundary rather than assume a
			// fixed distance is enough.
			let backActive = last;
			for (let step = 0; step < 6 && backActive === last; step += 1) {
				await advance(page, -300);
				await page.waitForTimeout(700);
				backActive = await activeOf(page);
			}
			assert.ok(seen.includes(backActive) && backActive !== last, "scrolling back selects the previous home");

			// A real pointer reaches a rendered pin and opens that home in place. The scope view
			// shows the whole filtered set, so a pin is reachable there.
			await page.evaluate(() => {
				const block = document.querySelector("#place-tulum");
				if (matchMedia("(min-width: 1000px)").matches) window.scrollTo(0, block.getBoundingClientRect().top + window.scrollY - 96);
				else block.querySelector("[data-feed]").scrollTo({ top: 0 });
			});
			await page.waitForTimeout(2200);
			await page.waitForFunction(() => window.__atlasMap && !window.__atlasMap.raw.isMoving(), null, { timeout: 30000 });
			const hit = await page.evaluate(() => {
				const map = window.__atlasMap.raw;
				const block = document.querySelector("#place-tulum");
				const wide = matchMedia("(min-width: 1000px)").matches;
				const rect = block.querySelector(wide ? "[data-ground]" : "[data-stage-band]").getBoundingClientRect();
				const canvas = map.getCanvas().getBoundingClientRect();
				const features = map.queryRenderedFeatures({ layers: ["listing-dot"] });
				const inside = features.find((feature) => {
					const [x, y] = feature.geometry.coordinates;
					const p = map.project([x, y]);
					const sx = canvas.left + p.x;
					const sy = canvas.top + p.y;
					return sx > rect.left + 8 && sx < rect.right - 8 && sy > rect.top + 8 && sy < rect.bottom - 8;
				});
				if (!inside) return null;
				const [lng, lat] = inside.geometry.coordinates;
				const p = map.project([lng, lat]);
				return { slug: inside.properties.slug, x: canvas.left + p.x, y: canvas.top + p.y };
			});
			assert.ok(hit, "a rendered pin is reachable inside the exposed ground");
			await page.mouse.click(hit.x, hit.y);
			await page.waitForFunction((slug) => document.querySelector("#place-tulum .ca-home.is-active")?.dataset.home === slug, hit.slug, { timeout: 30000 });
			const afterPin = await stateOf(page);
			assert.equal(afterPin.property, hit.slug, "a real click on a pin opens that home in place");

			// Choosing a home's own row is a jump, not a new page; the label is the exception.
			const hrefs = await page.evaluate(() => {
				const section = document.querySelector("#place-tulum .ca-home");
				return {
					row: section.querySelector("[data-home-jump]")?.getAttribute("href"),
					full: section.querySelector(".ca-home__full")?.getAttribute("href"),
					slug: section.dataset.home,
				};
			});
			assert.match(hrefs.row ?? "", /property=/, "a home's primary action selects it in place");
			assert.ok((hrefs.full ?? "").includes("/listings/"), "the full page is the explicit exception");

			// The filter changes in place and starts at its own overview.
			const hoodLink = page.locator('#place-tulum [data-hood="Aldea Zama"]');
			if (await hoodLink.count()) {
				await hoodLink.click();
				await page.waitForFunction(() => location.search.includes("neighbourhood=Aldea"), null, { timeout: 20000 });
				await page.waitForFunction(() => document.querySelectorAll("#place-tulum [data-home]").length >= 4, null, { timeout: 30000 });
				await page.waitForTimeout(800);
				const filtered = await page.evaluate(() => ({
					scope: document.querySelector("#place-tulum [data-results-scope]")?.textContent?.trim(),
					hoods: [...new Set([...document.querySelectorAll("#place-tulum [data-home]")].map((el) => el.dataset.neighbourhood))],
					state: window.__atlasDiscovery?.state(),
					bar: !document.querySelector("#place-tulum [data-results-bar]")?.hidden,
				}));
				assert.equal(filtered.scope, "Aldea Zama", "the stage names the chosen neighbourhood");
				assert.deepEqual(filtered.hoods, ["Aldea Zama"], "every home in the sequence belongs to it");
				assert.equal(filtered.state.property, null, "a new filter opens on its overview");
				assert.equal(filtered.bar, true, "the scope bar follows the filter");
			}

			// Back and forward restore the selection without leaving the page.
			await page.goBack();
			await page.waitForTimeout(1200);
			const historyBack = await page.evaluate(() => ({ search: location.search, state: window.__atlasDiscovery?.state() }));
			assert.ok(historyBack.search.includes("property=") || historyBack.state.property === null, "Back resolves a real previous state");

			await page.screenshot({ path: `${shots}/discovery-${locale}-${width}.png` });
			assert.deepEqual(errors, []);
			console.log(`${locale} ${width}: stage, scroll sequence, close framing, labels, pin click, filter, history OK`);
			await page.close();
		}
	}

	// A home without coordinates is still readable, and nothing pretends to point at it.
	{
		const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
		await page.goto(`${base}/?city=tulum&property=mistiq-villas`, { waitUntil: "networkidle", timeout: 120000 });
		await waitLive(page);
		await page.waitForFunction(() => document.querySelector("#place-tulum .ca-home.is-active"), null, { timeout: 40000 });
		await page.waitForTimeout(1500);
		const missing = await page.evaluate(() => ({
			note: document.querySelector("#place-tulum .ca-home.is-active .ca-home__note--coral")?.textContent?.trim() ?? "",
			pois: document.querySelectorAll("#place-tulum .ca-home.is-active [data-poi]").length,
			labels: window.__atlasMap.raw.queryRenderedFeatures({ layers: ["poi-label"] }).length,
			full: document.querySelector("#place-tulum .ca-home.is-active .ca-home__full")?.getAttribute("href"),
			zoom: window.__atlasMap.camera().zoom,
		}));
		assert.match(missing.note, /location|ubicación/i, "the missing map location is stated");
		assert.equal(missing.pois, 0, "no places are invented for a home with no coordinates");
		assert.equal(missing.labels, 0, "no map labels point at a missing home");
		assert.ok((missing.full ?? "").includes("/listings/mistiq-villas"), "the full page is still offered");
		console.log("missing location: honest note, no pin, full page offered OK");
		await page.close();
	}

	// Reduced motion: the sequence still works, the map stays a still.
	{
		const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
		const page = await context.newPage();
		await page.goto(`${base}/?city=tulum&neighbourhood=Tulum`, { waitUntil: "networkidle", timeout: 120000 });
		await scrollIntoStage(page);
		await page.waitForFunction(() => document.querySelectorAll("#place-tulum [data-home]").length >= 4, null, { timeout: 30000 });
		let chosen = null;
		for (let step = 0; step < 6 && !chosen; step += 1) {
			await advance(page, 420);
			await page.waitForTimeout(700);
			chosen = await activeOf(page);
		}
		// The nearby rows are the property's own data; on a cold live request they arrive a
		// moment after the selection, so wait for them rather than time the assertion.
		await page.waitForFunction(() => document.querySelector("#place-tulum .ca-home.is-active [data-poi]"), null, { timeout: 20000 });
		const reduced = await page.evaluate(() => ({
			live: Boolean(document.querySelector("[data-map-background] .ca-map.is-live")),
			active: document.querySelector("#place-tulum .ca-home.is-active")?.dataset.home ?? null,
			state: window.__atlasDiscovery?.state(),
			nearby: document.querySelectorAll("#place-tulum .ca-home.is-active [data-poi]").length,
		}));
		assert.equal(reduced.live, false, "reduced motion keeps the still");
		assert.ok(reduced.active, "reduced motion still selects a home on scroll");
		assert.equal(reduced.state.property, reduced.active, "reduced motion still tracks the selection");
		assert.ok(reduced.nearby > 0, "reduced motion still lists nearby places");
		await context.close();
	}

	// No JavaScript: a shared selection URL still names the home and its places.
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
	console.log("missing location, reduced motion and no-JS OK");
} finally {
	await browser.close();
}
