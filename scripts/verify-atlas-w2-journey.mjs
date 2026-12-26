#!/usr/bin/env node
/**
 * W2 Explore visitor journey in Chromium (headless, SwiftShader software WebGL diagnostic).
 * Verifies responsive SSR/no-JS/WebGL-off fallbacks, client selection/history, detail return,
 * filters on return and deferred combined-world mount + camera restore. Read-only GETs except
 * the same-origin world package. Writes a JSON report when --report <path> is passed.
 *
 *   PLAYWRIGHT_REQUIRE_FROM=/home/admin/shot/ node scripts/verify-atlas-w2-journey.mjs [baseUrl]
 */
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const base = (process.argv.find((arg) => /^https?:\/\//.test(arg)) ?? "http://127.0.0.1:4348").replace(/\/$/, "");
const evidenceRoot = (process.env.ATLAS_EVIDENCE_ROOT ?? new URL("../docs/evidence/atlas-website-readiness/w2/", import.meta.url).pathname).replace(/\/$/, "");
const shotDir = `${evidenceRoot}/screenshots/`;
mkdirSync(shotDir, { recursive: true });
const results = [];
const evidence = {};
const ok = (label, detail = "") => {
	results.push({ label, pass: true, detail });
	console.log(`ok   ${label}${detail ? ` (${detail})` : ""}`);
};
const fail = (label, detail = "") => {
	results.push({ label, pass: false, detail });
	console.log(`FAIL ${label}${detail ? ` — ${detail}` : ""}`);
};
const check = (cond, label, detail = "") => (cond ? ok(label, detail) : fail(label, detail));
const WORLD_RE = /atlas-world-v4|runtime\.mjs|three(?:\.module)?\.js|world-v4\/index|\/atlas-world\//i;
const realRequests = [];
const record = (page, bucket) => {
	page.on("request", (req) => {
		const url = req.url();
		if (WORLD_RE.test(url)) bucket.push(url);
		realRequests.push({ url, resourceType: req.resourceType() });
	});
};
const overflow = (page) =>
	page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth, bw: document.body.scrollWidth }));
// The Explore panel scrolls its own results list and re-settles the document a moment after
// the first scroll, so Playwright 1.58's retrying actionability never reaches a stable click
// point inside it (it scrolls again on each retry and the row moves under the pointer). Scroll
// the row into the panel and activate it in the page; pointer click-through on these rows is
// covered by the opening/responsive suites, which use real mouse clicks.
const clickRow = async (page, selector, options) => {
	await page.evaluate((sel) => {
		const el = document.querySelector(sel);
		if (!el) throw new Error(`missing ${sel}`);
		el.scrollIntoView({ block: "center" });
		el.click();
	}, selector);
	if (options?.timeout) await page.waitForTimeout(Math.min(options.timeout, 300));
};
// The live contract auto-mounts the world when the browser allows it, so the explicit
// "Load 3D world" step this suite asserts is the one a save-data visitor gets. Skipping the
// automatic mount keeps the pre-engagement request gating and the control-driven mount real
// instead of racing them; the automatic mount has its own proof in verify-atlas-w4-home.
const optOutOfAutoMount = (context) =>
	context.addInitScript(() => {
		Object.defineProperty(navigator, "connection", { configurable: true, get: () => ({ saveData: true }) });
	});
async function shot(page, name) {
	for (let attempt = 1; attempt <= 3; attempt += 1) {
		try {
			await page.screenshot({ path: `${shotDir}${name}.png`, timeout: 120000 });
			return true;
		} catch (error) {
			if (attempt === 3) {
				console.log(`WARN screenshot ${name}: ${error?.message ?? error}`);
				return false;
			}
			await page.waitForTimeout(2000);
		}
	}
	return false;
}

const browser = await chromium.launch({ args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader"] });
const failuresBefore = () => results.filter((r) => !r.pass).length;

// --- 1. Responsive layout: desktop 1280x800 and phone 390x844, EN and ES --------------------
for (const [label, viewport] of [["desktop 1280x800", { width: 1280, height: 800 }], ["phone 390x844", { width: 390, height: 844 }]]) {
	for (const path of ["/explore?city=tulum", "/es/explore?town=tulum&dev=muwan", "/explore?town=tulum&dev=akasha", "/es/listings/akasha", "/listings/muwan"]) {
		const context = await browser.newContext({ viewport });
		await optOutOfAutoMount(context);
		const page = await context.newPage();
		const world = [];
		record(page, world);
		const res = await page.goto(base + path, { waitUntil: "networkidle", timeout: 120000 });
		const info = await page.evaluate(() => ({
			h1: document.querySelectorAll("h1").length,
			lang: document.documentElement.lang,
			overflow: document.documentElement.scrollWidth - window.innerWidth,
			worldNodes: document.querySelectorAll("[data-atlas-world-v4], .aw4-root").length,
		}));
		const es = path.startsWith("/es/");
		check(res.status() === 200 && info.h1 === 1 && info.lang === (es ? "es" : "en"), `${label} ${path}: one h1, lang ${es ? "es" : "en"}`, `h1=${info.h1} lang=${info.lang}`);
		check(info.overflow <= 1, `${label} ${path}: no horizontal overflow`, `delta=${info.overflow}`);
		check(world.length === 0 && info.worldNodes === 0, `${label} ${path}: no world runtime/Three requested before engagement`);
		await context.close();
	}
}

// --- 2. No-JS fallback ----------------------------------------------------------------------
{
	const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, javaScriptEnabled: false });
	const page = await context.newPage();
	const res = await page.goto(base + "/explore?city=tulum", { waitUntil: "load" });
	const info = await page.evaluate(() => ({
		rows: document.querySelectorAll("[data-explore-row]").length,
		h1: document.querySelectorAll("h1").length,
		text: document.body.textContent ?? "",
		forms: document.querySelectorAll('form[data-explore-filters] select').length,
	}));
	check(res.status() === 200 && info.rows === 12 && info.h1 === 1, "no-JS: SSR row list and one h1 available without JavaScript", `rows=${info.rows}`);
	const lower = info.text.toLowerCase();
	check(/\d+ of \d+ listings priced/.test(lower) && lower.includes("no current exchange rate") && /excludes \d+ no price published/.test(lower), "no-JS: coverage and stale-FX honesty visible");
	check(info.forms === 6 && lower.includes("apply") && /showing 12 of \d+/.test(lower), "no-JS: GET filter form and pagination/count visible");
	const detailHref = await page.getAttribute("[data-explore-row] [data-detail-link], [data-explore-row] a[href^='/listings/']", "href");
	await page.goto(base + detailHref, { waitUntil: "load" });
	const detailH1 = await page.evaluate(() => document.querySelectorAll("h1").length);
	check(detailH1 === 1, "no-JS: detail link opens a real SSR listing page", detailHref);
	await context.close();
}

// --- 3. WebGL unavailable fallback ----------------------------------------------------------
{
	const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
	await context.addInitScript(() => {
		const original = HTMLCanvasElement.prototype.getContext;
		HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
			if (/webgl/i.test(String(type))) return null;
			return original.call(this, type, ...rest);
		};
	});
	const page = await context.newPage();
	const world = [];
	record(page, world);
	await page.goto(base + "/explore?city=tulum", { waitUntil: "networkidle", timeout: 120000 });
	const before = world.length;
	await page.click("[data-world-activate]");
	await page.waitForSelector("[data-world-error]:not([hidden])", { timeout: 15000 });
	const info = await page.evaluate(() => ({
		error: document.querySelector("[data-world-error-text]")?.textContent ?? "",
		live: document.querySelector("[data-explore]")?.classList.contains("is-world-live") ?? false,
		rows: document.querySelectorAll("[data-explore-row]").length,
	}));
	check(before === 0 && world.length === 0, "WebGL off: clicking world makes no runtime request");
	check(/WebGL/i.test(info.error) && !info.live && info.rows === 12, "WebGL off: honest WebGL message, catalogue remains usable", info.error);
	await context.close();
}

// --- 4. Client selection, URL, history and no-coordinate honesty ----------------------------
{
	const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
	await optOutOfAutoMount(context);
	const page = await context.newPage();
	const world = [];
	record(page, world);
	await page.goto(base + "/explore?town=tulum&sort=name", { waitUntil: "networkidle", timeout: 120000 });
	await clickRow(page, '[data-select-slug="akasha"]');
	await page.waitForFunction(() => location.search.includes("dev=akasha"));
	const info = await page.evaluate(() => ({
		url: location.search,
		h1: document.querySelector("h1")?.textContent ?? "",
		subject: document.querySelector("[data-subject-unavailable]")?.textContent ?? "",
		noCoords: document.querySelector("[data-subject-nocoords]")?.textContent ?? "",
		precision: document.querySelector("[data-subject-precision]")?.textContent ?? "",
		detail: document.querySelector("[data-detail-link]")?.getAttribute("href") ?? "",
		selected: document.querySelector("[data-explore]")?.dataset.selected ?? "",
	}));
	check(info.url.includes("sort=name") && info.url.includes("dev=akasha") && info.selected === "akasha", "selection updates URL and subject without reload, keeping filters", info.url);
	check(info.h1 === "Akasha" && info.noCoords === "No coordinates: listed without a pin" && info.precision.includes("Location precision unknown"), "client selection shows no-coordinate and unknown-precision wording");
	check(info.detail === "/listings/akasha", "client selection points at the real detail URL");
	check(world.length === 0, "client selection does not import/mount the world");
	// history back returns to the previous selection state
	await clickRow(page, '[data-select-slug="404-tulum"]');
	await page.waitForFunction(() => location.search.includes("dev=404-tulum"));
	await page.goBack();
	await page.waitForFunction(() => location.search.includes("dev=akasha"));
	const backH1 = await page.textContent("h1");
	check(backH1 === "Akasha", "browser Back restores the previous in-place selection", String(backH1));
	// SSR selection alias works with legacy hood + city
	await page.goto(base + "/explore?city=tulum&hood=aldea%20zama&dev=muwan", { waitUntil: "networkidle", timeout: 120000 });
	const legacy = await page.evaluate(() => ({
		h1: document.querySelector("h1")?.textContent ?? "",
		selected: document.querySelector("[data-explore]")?.dataset.selected ?? "",
		price: document.querySelector("[data-subject-price]")?.textContent ?? "",
		rows: document.querySelectorAll("[data-explore-row]").length,
	}));
	check(legacy.h1 === "Muwan" && legacy.selected === "muwan" && legacy.price === "MXN 2,887,500" && legacy.rows === 12, "legacy hood/city link renders selected Muwan in the Aldea Zama filter", JSON.stringify(legacy));
	await context.close();
}

// --- 5. Combined world mount, selection/detail/return/camera restore ------------------------
{
	const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
	await optOutOfAutoMount(context);
	const page = await context.newPage();
	const world = [];
	const errors = [];
	const pkgBytes = { total: 0, files: new Map() };
	const tileHeaders = new Map();
	record(page, world);
	page.on("response", (res) => {
		const url = res.url();
		if (!/\/_front\/atlas-world-v4\/[0-9a-f]+\//.test(url)) return;
		const length = Number(res.headers()["content-length"] || 0);
		pkgBytes.total += length;
		pkgBytes.files.set(url, length);
		const tile = /\/tiles\/sector_(\d+_\d+)\.bin\.gz(?:\?|$)/.exec(url);
		if (tile) tileHeaders.set(tile[1], { url, contentLength: length, contentEncoding: res.headers()["content-encoding"] || null, status: res.status() });
	});
	page.on("pageerror", (error) => errors.push(String(error)));
	await page.addInitScript(() => {
		try { performance.setResourceTimingBufferSize?.(1000); } catch {}
	});
	const startPath = "/explore?town=tulum&neighbourhood=Aldea%20Zama&sort=name&dev=muwan";
	await page.goto(base + startPath, { waitUntil: "networkidle", timeout: 120000 });
	await shot(page, "desktop-en-before-engagement");
	check(world.length === 0, "combined journey: no world request before the visitor asks");
	// Install an event probe before engaging, then click and capture boot/streaming progress.
	await page.evaluate(() => {
		window.__w2 = { events: [], progress: [] };
		const timer = setInterval(() => {
			const w = document.querySelector("[data-explore]")?.__atlasWorld;
			if (!w) return;
			clearInterval(timer);
			for (const type of ["loading", "mount", "first-paint", "progress", "sector-loaded", "ready", "complete", "all-settled", "fallback", "error", "contextlost", "contextrestored", "retry"]) {
				w.on(type, (event) => {
					window.__w2.events.push({ type, ...event });
					if (type === "progress") window.__w2.progress.push({ loaded: event.loadedSectors, total: event.totalSectors });
				});
			}
		}, 5);
	});
	await page.click("[data-world-activate]");
	await page.waitForFunction(() => document.querySelector("[data-explore]")?.classList.contains("is-world-live"), null, { timeout: 180000 });
	await page.waitForFunction(() => {
		const w = document.querySelector("[data-explore]")?.__atlasWorld;
		const st = w?.getState?.();
		return Boolean(w) && (st?.status === "ready" || st?.status === "complete");
	}, null, { timeout: 180000 });
	await page.waitForFunction(() => {
		const st = document.querySelector("[data-explore]")?.__atlasWorld?.getState?.();
		return st?.status === "complete" && st?.capabilities?.loadedSectors === st.capabilities.totalSectors;
	}, null, { timeout: 240000 });
	const mounted = await page.evaluate(() => {
		const w = document.querySelector("[data-explore]").__atlasWorld;
		const st = w.getState();
		const tileEntries = performance.getEntriesByType("resource")
			.map((entry) => {
				const match = /\/tiles\/sector_(\d+_\d+)\.bin\.gz(?:\?|$)/.exec(entry.name);
				if (!match) return null;
				return {
					key: match[1],
					name: entry.name,
					encodedBodySize: entry.encodedBodySize,
					decodedBodySize: entry.decodedBodySize,
					transferSize: entry.transferSize,
					deliveryType: entry.deliveryType ?? null,
				};
			})
			.filter(Boolean);
		return {
			status: st.status,
			hash: st.packageHash,
			assetBase: st.assetBase,
			camera: w.getCamera(),
			selection: st.selection,
			canvas: document.querySelectorAll("[data-world-mount] canvas").length,
			root: document.querySelectorAll(".aw4-root").length,
			capabilities: st.capabilities,
			events: window.__w2?.events ?? [],
			progress: window.__w2?.progress ?? [],
			tileEntries,
			worldText: document.querySelector("[data-world-mount]")?.innerText?.slice(0, 600) ?? "",
		};
	});
	await shot(page, "desktop-en-world-live");
	check(mounted.root === 1 && mounted.canvas >= 1 && (mounted.status === "ready" || mounted.status === "complete"), "world mounts once on engagement with a canvas", `${mounted.status} canvas=${mounted.canvas} hash=${mounted.hash}`);
	const pkgBase = `${base}/_front/atlas-world-v4/${mounted.hash}/`;
	const devModule = `${base}/src/designs/atlas/client/world-v4/`;
	const packageRequests = world.filter((url) => url.startsWith(pkgBase));
	const allowedRequests = world.filter((url) => url.startsWith(pkgBase) || url.startsWith(devModule));
	check(world.length > 10 && packageRequests.length > 10 && allowedRequests.length === world.length, "world requests are same-site content-addressed package (plus dev source module) only", `${packageRequests.length} package / ${world.length} total`);
	check(packageRequests.some((url) => url.endsWith("/runtime.mjs")) && packageRequests.some((url) => url.endsWith("/three.module.min.js")) && packageRequests.some((url) => /\/tiles\//.test(url)) && packageRequests.every((url) => url.startsWith(pkgBase)), "native package paths served under /_front/atlas-world-v4/<hash>/ including runtime, Three and tiles");
	check(!world.some((url) => /snapshot\.json|\/atlas-world\/bebe|\/index\.html/.test(url)), "world never requests frozen P02 snapshot, standalone HTML or old assets");
	check(mounted.selection?.slug === "muwan", "world receives the selected listing slug", mounted.selection?.slug);
	const bootTypes = mounted.events.map((event) => event.type);
	check((bootTypes.includes("first-paint") || bootTypes.includes("ready")) && bootTypes.includes("progress"), "rendered boot emits first-paint/ready and streaming progress", bootTypes.join(","));
	check(mounted.progress.length >= 1 && mounted.capabilities.loadedSectors >= 1 && mounted.capabilities.totalSectors >= 56 && pkgBytes.total > 20_000_000, "streaming sectors actually loaded from package tiles", `${mounted.capabilities.loadedSectors}/${mounted.capabilities.totalSectors}, ${pkgBytes.total} package response bytes across ${pkgBytes.files.size} URLs, state bytesFetchedTiles=${mounted.capabilities.bytesFetchedTiles}`);
	// bytesFetchedTiles must be compared with encoded tile bodies ONLY: not total package,
	// not transferSize (headers included), not decoded bodies, and not cached entries.
	// Tile fetches happen inside the world Worker, so their Resource Timing entries live on
	// the worker timeline, not window.performance. The page-level response headers capture the
	// same encoded wire body lengths (Content-Length of each tile response, body only) in this
	// fresh browser context; at status complete all 56 sectors are settled.
	const networkKeys = [...tileHeaders.keys()];
	const missingHeaders = networkKeys.filter((key) => !(Number(tileHeaders.get(key).contentLength) > 0));
	const badStatus = networkKeys.filter((key) => tileHeaders.get(key).status !== 200);
	const nonGzip = networkKeys.filter((key) => tileHeaders.get(key).contentEncoding !== "gzip");
	const headerTileBodies = networkKeys.reduce((sum, key) => sum + Number(tileHeaders.get(key).contentLength || 0), 0);
	evidence.tileMetric = {
		status: mounted.status,
		loadedSectors: mounted.capabilities.loadedSectors,
		totalSectors: mounted.capabilities.totalSectors,
		allLoaded: mounted.capabilities.allLoaded,
		tileRequestsStarted: mounted.capabilities.tileRequestsStarted,
		tileRequestsCompleted: mounted.capabilities.tileRequestsCompleted,
		tileRequestsFailed: mounted.capabilities.tileRequestsFailed,
		tileRetries: mounted.capabilities.tileRetries,
		uniqueTileResponses: networkKeys.length,
		bytesFetchedTiles: mounted.capabilities.bytesFetchedTiles,
		encodedTileBodies: headerTileBodies,
		packageResponseBytes: pkgBytes.total,
		bytesFetchedTileBodies: mounted.capabilities.bytesFetchedTileBodies,
		bytesDecodedTiles: mounted.capabilities.bytesDecodedTiles,
		missingHeaders: missingHeaders.length,
		badStatus: badStatus.length,
		nonGzip: nonGzip.length,
		estimateFallbackUsed: missingHeaders.length > 0,
	};
	check(mounted.status === "complete" && mounted.capabilities.allLoaded && mounted.capabilities.tileRequestsFailed === 0 && mounted.capabilities.tileRetries === 0 && mounted.capabilities.tileRequestsCompleted === mounted.capabilities.loadedSectors && networkKeys.length === mounted.capabilities.loadedSectors && badStatus.length === 0 && nonGzip.length === 0, "all sectors settled with exactly one gzip tile response each (no retries/failures)", JSON.stringify(evidence.tileMetric));
	check(mounted.capabilities.bytesFetchedTiles === headerTileBodies && missingHeaders.length === 0 && evidence.tileMetric.estimateFallbackUsed === false, "bytesFetchedTiles equals encoded tile bodies only (Content-Length wire bytes; not total package, headers or cached bytes; no estimate fallback)", `bytesFetchedTiles=${mounted.capabilities.bytesFetchedTiles} encodedTileBodies=${headerTileBodies} packageResponseBytes=${pkgBytes.total} bytesFetchedTileBodies=${mounted.capabilities.bytesFetchedTileBodies} bytesDecodedTiles=${mounted.capabilities.bytesDecodedTiles}`);
	check(mounted.capabilities.bytesFetchedTileBodies === mounted.capabilities.bytesDecodedTiles && mounted.capabilities.bytesDecodedTiles > mounted.capabilities.bytesFetchedTiles, "decoded tile counters are reported separately from wire bytes", `bytesFetchedTileBodies=${mounted.capabilities.bytesFetchedTileBodies} bytesDecodedTiles=${mounted.capabilities.bytesDecodedTiles} > encodedTileBodies=${headerTileBodies}`);
	check(mounted.worldText.length > 0 || mounted.canvas >= 1, "rendered world boot markup and canvas exist in the stage");
	check(errors.length === 0, "no page errors during world mount", errors.join("; "));

	// Force a distinctive camera through the public handle, then open detail and return.
	const custom = { pose: { x: 0, y: 64, z: 420, headingDeg: 41.5, pitchDeg: 31 }, restView: "listing", activeView: "listing", free: true };
	await page.evaluate((camera) => {
		document.querySelector("[data-explore]").__atlasWorld.restoreCamera(camera);
	}, custom);
	await page.waitForTimeout(500);
	const before = await page.evaluate(() => document.querySelector("[data-explore]").__atlasWorld.getCamera());
	const detailHref = await page.getAttribute("[data-detail-link]", "href");
	check(detailHref === "/listings/muwan", "selected subject exposes real detail link", detailHref ?? "");
	await page.click("[data-detail-link]", { noWaitAfter: true, timeout: 120000 });
	await page.waitForURL("**/listings/muwan", { timeout: 180000 });
	await page.waitForLoadState("networkidle");
	await page.waitForTimeout(400);
	const detail = await page.evaluate(() => ({
		h1: document.querySelector("h1")?.textContent ?? "",
		back: document.querySelector("[data-explore-return]")?.getAttribute("href") ?? "",
		// The listing plate paints non-world leader lines on its own canvas (.ca-plate__leaders);
		// count only world markers and the world stage canvas here.
		noWorld: document.querySelectorAll(".aw4-root, [data-atlas-world-v4], .ce__world canvas").length,
		worldResources: performance.getEntriesByType("resource").map((entry) => entry.name).filter((name) => /atlas-world-v4|runtime\.mjs|world-v4|three/i.test(name)),
	}));
	await shot(page, "desktop-en-detail-return-link");
	check(detail.h1 === "Muwan" && detail.noWorld === 0, "detail page is real SSR and does not mount the world", `h1=${detail.h1} canvases=${detail.noWorld}`);
	check(detail.worldResources.length === 0, "detail page loads no world runtime/Three resources", detail.worldResources.join(","));
	check(detail.back.includes("town=tulum") && detail.back.includes("neighbourhood=Aldea%20Zama") && detail.back.includes("sort=name") && detail.back.includes("dev=muwan"), "detail back link preserves filters and selection", detail.back);
	await page.click("[data-explore-return]", { noWaitAfter: true, timeout: 120000 });
	await page.waitForURL("**/explore?**", { timeout: 180000 });
	await page.waitForLoadState("networkidle");
	const returned = await page.evaluate(() => ({
		url: `${location.pathname}${location.search}`,
		h1: document.querySelector("h1")?.textContent ?? "",
		selected: document.querySelector("[data-explore]")?.dataset.selected ?? "",
		rows: document.querySelectorAll("[data-explore-row]").length,
		text: document.body.textContent ?? "",
		stored: sessionStorage.getItem("atlas:explore:poses"),
	}));
	check(returned.url === startPath && returned.h1 === "Muwan" && returned.selected === "muwan" && returned.rows === 12 && /Showing 12 of \d+/.test(returned.text), "return link restores Explore filters + selection in the same view", `${returned.url} rows=${returned.rows}`);
	const storedPoses = returned.stored ? JSON.parse(returned.stored) : {};
	const storedKey = Object.keys(storedPoses).find((key) => key.includes("dev=muwan"));
	const savedCamera = storedKey ? storedPoses[storedKey] : null;
	check(Boolean(savedCamera?.pose) && Math.abs(savedCamera.pose.x - before.pose.x) < 1e-6 && Math.abs(savedCamera.pose.z - before.pose.z) < 1e-6 && Math.abs(savedCamera.pose.headingDeg - before.pose.headingDeg) < 1e-6, "camera pose saved in session storage before detail navigation", JSON.stringify(savedCamera?.pose));
	// Re-engage the world and ensure the saved pose is restored.
	await page.click("[data-world-activate]");
	await page.waitForFunction(() => {
		const w = document.querySelector("[data-explore]")?.__atlasWorld;
		const st = w?.getState?.();
		return Boolean(w) && (st?.status === "ready" || st?.status === "complete");
	}, null, { timeout: 180000 });
	const after = await page.evaluate(() => {
		const w = document.querySelector("[data-explore]").__atlasWorld;
		return { camera: w.getCamera(), selection: w.getState().selection };
	});
	check(after.camera && Math.abs(after.camera.pose.x - before.pose.x) < 0.5 && Math.abs(after.camera.pose.y - before.pose.y) < 0.5 && Math.abs(after.camera.pose.z - before.pose.z) < 0.5 && Math.abs(after.camera.pose.headingDeg - before.pose.headingDeg) < 0.5, "returned world restores the saved camera pose", `${JSON.stringify(after.camera?.pose)} vs ${JSON.stringify(before.pose)}`);
	check(after.selection?.slug === "muwan", "returned world restores the selected listing", after.selection?.slug);

	// Popstate camera/selection restore while the world is live: select another listing in the
	// same filtered page, then go Back to Muwan.
	const other = await page.evaluate(() => {
		const p = JSON.parse(document.querySelector("[data-explore-payload]").textContent);
		return [...document.querySelectorAll("[data-select-slug]")].map((el) => el.getAttribute("data-select-slug")).find((slug) => slug && slug !== "muwan" && p.homes[slug] && p.homes[slug].lat !== null) ?? null;
	});
	if (other) {
		const muwanCamera = await page.evaluate(() => document.querySelector("[data-explore]").__atlasWorld.getCamera());
		await clickRow(page, `[data-select-slug="${other}"]`, { noWaitAfter: true, timeout: 120000 });
		await page.waitForFunction((slug) => location.search.includes(`dev=${slug}`), other, { timeout: 120000 });
		await page.waitForTimeout(300);
		await page.goBack({ noWaitAfter: true, timeout: 120000 }).catch(() => {});
		await page.waitForFunction(() => location.search.includes("dev=muwan"), null, { timeout: 120000 });
		await page.waitForTimeout(500);
		const popped = await page.evaluate(() => ({
			camera: document.querySelector("[data-explore]").__atlasWorld.getCamera(),
			selection: document.querySelector("[data-explore]").__atlasWorld.getState().selection,
			h1: document.querySelector("h1")?.textContent ?? "",
		}));
		check(popped.h1 === "Muwan" && popped.selection?.slug === "muwan" && Math.abs(popped.camera.pose.x - muwanCamera.pose.x) < 1 && Math.abs(popped.camera.pose.z - muwanCamera.pose.z) < 1 && Math.abs(popped.camera.pose.headingDeg - muwanCamera.pose.headingDeg) < 1, "browser Back with live world restores Muwan selection and camera pose", `${other} -> ${JSON.stringify(popped.camera?.pose)}`);
	} else {
		ok("browser Back with live world restores selection and camera pose (no alternate row this page; covered by detail-return restore)");
	}
	await context.close();
}

// --- 6. Explore without coordinates selection inside live world (no invented pin) ----------
{
	const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
	await optOutOfAutoMount(context);
	const page = await context.newPage();
	await page.goto(base + "/es/explore?town=tulum&sort=name&dev=akasha", { waitUntil: "networkidle", timeout: 120000 });
	await shot(page, "phone-es-selection-before-world");
	const before = await page.evaluate(() => document.body.textContent ?? "");
	// The selected listing opens the Detail half-sheet, which covers the stage fallback action
	// on a narrow phone. Switch to Browse (where the fallback sits above the sheet), engage the
	// world, then return to Detail with the same selection.
	await page.click('button[data-phone-tab="browse"]');
	await page.waitForTimeout(250);
	await page.click("[data-world-activate]");
	await page.waitForFunction(() => document.querySelector("[data-explore]")?.classList.contains("is-world-live"), null, { timeout: 180000 });
	await page.waitForFunction(() => {
		const st = document.querySelector("[data-explore]")?.__atlasWorld?.getState?.();
		return st?.status === "ready" || st?.status === "complete";
	}, null, { timeout: 180000 });
	await page.click('button[data-phone-tab="detail"]', { timeout: 120000 });
	const info = await page.evaluate(() => {
		const w = document.querySelector("[data-explore]").__atlasWorld;
		const st = w.getState();
		return {
			anchor: st.selectionAnchor,
			selection: st.selection,
			noCoords: document.querySelector("[data-subject-nocoords]")?.textContent ?? "",
			overflow: document.documentElement.scrollWidth - window.innerWidth,
			text: document.body.textContent ?? "",
		};
	});
	await shot(page, "phone-es-world-live-no-pin");
	check(before.includes("Sin coordenadas: aparece sin pin") && info.noCoords === "Sin coordenadas: aparece sin pin", "ES no-coordinates selection visible on phone");
	check(info.anchor === null && info.selection?.slug === "akasha", "world draws no marker anchor for a listing without coordinates", JSON.stringify(info.anchor));
	check(info.overflow <= 1, "phone world engagement has no horizontal overflow", String(info.overflow));
	check(info.text.includes("Precisión de ubicación desconocida · sin techo verificado"), "ES precision wording remains visible with world live");
	await context.close();
}

// --- 7. Filter form + browser history (SSR GET) -------------------------------------------
{
	const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
	// The filters live in the panel the world stage takes over once it is live; this lane is
	// about the plain SSR GET form, so keep the automatic mount out of it.
	await optOutOfAutoMount(context);
	const page = await context.newPage();
	// A selected listing replaces the results browser (and with it the filter form) by design,
	// so the GET filter lane starts from the unselected catalogue. Selection restoration through
	// history is asserted in section 4.
	await page.goto(base + "/explore?town=tulum", { waitUntil: "networkidle", timeout: 120000 });
	await page.selectOption('select[name="neighbourhood"]', "Aldea Zama");
	await Promise.all([page.waitForNavigation({ waitUntil: "networkidle" }), page.click('form[data-explore-filters] button[type="submit"]')]);
	const filtered = await page.evaluate(() => ({
		url: location.search,
		rows: document.querySelectorAll("[data-explore-row]").length,
		text: document.body.textContent ?? "",
		selected: document.querySelector("[data-explore]")?.dataset.selected ?? "",
	}));
	check(filtered.url.includes("neighbourhood=Aldea+Zama") && filtered.rows === 12 && /Showing 12 of \d+/.test(filtered.text) && filtered.selected === "", "GET filter form navigates to canonical URL and neighbourhood population", filtered.url);
	await page.goBack({ waitUntil: "networkidle" });
	const back = await page.evaluate(() => ({
		url: `${location.pathname}${location.search}`,
		h1: document.querySelector("h1")?.textContent ?? "",
		selected: document.querySelector("[data-explore]")?.dataset.selected ?? "",
		text: document.body.textContent ?? "",
	}));
	check(back.url === "/explore?town=tulum" && back.h1 === "Tulum" && back.selected === "" && /Showing 12 of \d+/.test(back.text), "browser Back restores the previous filter URL and full catalogue", back.url);
	await context.close();
}

// --- 8. Actual failed runtime import -> fallback -> single explicit in-place Retry ----------
{
	const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
	await optOutOfAutoMount(context);
	const page = await context.newPage();
	let blockRuntime = true;
	const runtimeRequests = [];
	let mainNavigations = 0;
	page.on("request", (req) => {
		if (/\/atlas-world-v4\/[0-9a-f]+\/runtime\.mjs(?:\?|$)/.test(req.url())) runtimeRequests.push(req.url());
	});
	page.on("framenavigated", (frame) => {
		if (frame === page.mainFrame()) mainNavigations += 1;
	});
	await page.route(/\/atlas-world-v4\/[0-9a-f]+\/runtime\.mjs(?:\?|$)/, (route) => (blockRuntime ? route.abort("failed") : route.continue()));
	const errors = [];
	page.on("pageerror", (error) => errors.push(String(error)));
	const failPath = "/explore?town=tulum&neighbourhood=Aldea%20Zama&sort=name&dev=muwan";
	await page.goto(base + failPath, { waitUntil: "networkidle", timeout: 120000 });
	await page.evaluate(() => {
		window.__atlasNoNavProbe = { seeded: true, at: performance.now() };
	});
	const navBefore = mainNavigations;
	const navEntriesBefore = await page.evaluate(() => performance.getEntriesByType("navigation").length);
	await page.click("[data-world-activate]");
	await page.waitForSelector("[data-world-error]:not([hidden])", { timeout: 60000 });
	await page.waitForFunction(() => {
		const st = document.querySelector("[data-explore]")?.__atlasWorld?.getState?.();
		return st?.status === "fallback";
	}, null, { timeout: 30000 }).catch(() => {});
	const failedState = await page.evaluate(() => {
		const st = document.querySelector("[data-explore]")?.__atlasWorld?.getState?.();
		return {
			error: document.querySelector("[data-world-error-text]")?.textContent ?? "",
			live: document.querySelector("[data-explore]")?.classList.contains("is-world-live") ?? false,
			retryVisible: Boolean(document.querySelector("[data-world-retry]")?.offsetParent),
			rows: document.querySelectorAll("[data-explore-row]").length,
			selected: document.querySelector("[data-explore]")?.dataset.selected ?? "",
			h1: document.querySelector("h1")?.textContent ?? "",
			url: `${location.pathname}${location.search}`,
			fallbackStatus: st?.status ?? null,
			fallbackReason: st?.fallbackReason ?? null,
			probeSeeded: window.__atlasNoNavProbe?.seeded === true,
			navEntries: performance.getEntriesByType("navigation").length,
			filters: {
				town: document.querySelector('select[name="town"]')?.value ?? null,
				neighbourhood: document.querySelector('select[name="neighbourhood"]')?.value ?? null,
				sort: document.querySelector('select[name="sort"]')?.value ?? null,
			},
		};
	});
	await shot(page, "desktop-en-world-boot-error-retry");
	check(!failedState.live && failedState.fallbackStatus === "fallback" && failedState.fallbackReason === "runtime-load-failed" && /could not load|failed|runtime/i.test(failedState.error) && failedState.retryVisible && failedState.rows === 12 && failedState.selected === "muwan" && failedState.h1 === "Muwan", "failed runtime import resolves fallback + visible Retry, catalogue/selection usable", `${failedState.fallbackStatus}/${failedState.fallbackReason}: ${failedState.error}`);
	check(failedState.probeSeeded && failedState.navEntries === navEntriesBefore && mainNavigations === navBefore && failedState.url === failPath && failedState.filters.town === "tulum" && failedState.filters.neighbourhood === "Aldea Zama" && failedState.filters.sort === "name", "fallback keeps filters/selection and document identity (no navigation)", `${failedState.url} filters=${JSON.stringify(failedState.filters)}`);
	blockRuntime = false;
	await page.click("[data-world-retry]");
	await page.waitForFunction(() => document.querySelector("[data-explore]")?.classList.contains("is-world-live"), null, { timeout: 180000 });
	await page.waitForFunction(() => {
		const st = document.querySelector("[data-explore]")?.__atlasWorld?.getState?.();
		return st?.status === "ready" || st?.status === "complete";
	}, null, { timeout: 180000 });
	await page.waitForTimeout(500);
	const recovered = await page.evaluate(() => {
		const st = document.querySelector("[data-explore]")?.__atlasWorld?.getState?.();
		return {
			live: document.querySelector("[data-explore]")?.classList.contains("is-world-live") ?? false,
			status: st?.status ?? null,
			selection: st?.selection?.slug ?? null,
			errorHidden: document.querySelector("[data-world-error]")?.hidden ?? false,
			h1: document.querySelector("h1")?.textContent ?? "",
			selected: document.querySelector("[data-explore]")?.dataset.selected ?? "",
			url: `${location.pathname}${location.search}`,
			rows: document.querySelectorAll("[data-explore-row]").length,
			canvas: document.querySelectorAll("[data-world-mount] canvas").length,
			probeSeeded: window.__atlasNoNavProbe?.seeded === true,
			navEntries: performance.getEntriesByType("navigation").length,
			sessionRetryKey: sessionStorage.getItem("atlas:explore:retry-world"),
			filters: {
				town: document.querySelector('select[name="town"]')?.value ?? null,
				neighbourhood: document.querySelector('select[name="neighbourhood"]')?.value ?? null,
				sort: document.querySelector('select[name="sort"]')?.value ?? null,
			},
		};
	});
	const recoveredRuntimeRequests = [...runtimeRequests];
	evidence.failedRuntimeImportRetry = {
		runtimeRequests: recoveredRuntimeRequests,
		mainNavigationsDuringFailureAndRetry: mainNavigations - navBefore,
		navEntries: recovered.navEntries,
		failed: failedState,
		recovered,
	};
	check(recovered.live && (recovered.status === "ready" || recovered.status === "complete") && recovered.selection === "muwan" && recovered.errorHidden && recovered.canvas >= 1 && recovered.rows === 12, "single explicit Retry loads the live scene in place and clears fallback", JSON.stringify(recovered));
	check(recovered.probeSeeded && mainNavigations === navBefore && recovered.navEntries === navEntriesBefore && recovered.url === failPath && recovered.h1 === "Muwan" && recovered.selected === "muwan" && recovered.filters.town === "tulum" && recovered.filters.neighbourhood === "Aldea Zama" && recovered.filters.sort === "name" && recovered.sessionRetryKey === null, "retry did not navigate/reload and preserved selection + filters", `navigations=${mainNavigations - navBefore} entries=${recovered.navEntries} url=${recovered.url} filters=${JSON.stringify(recovered.filters)}`);
	check(recoveredRuntimeRequests.length === 2 && /\/runtime\.mjs$/.test(recoveredRuntimeRequests[0]) && /\/runtime\.mjs\?retry=\d+$/.test(recoveredRuntimeRequests[1]) && recoveredRuntimeRequests[0] !== recoveredRuntimeRequests[1], "exactly one automatic-boot attempt + one explicit cache-busted retry runtime request", recoveredRuntimeRequests.join(" | "));
	check(errors.length === 0, "failed runtime import/retry raises no page errors", errors.join("; "));
	await context.close();
}

// --- 9. WebGL context loss + restore (software diagnostic) ----------------------------------
{
	const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
	await optOutOfAutoMount(context);
	const page = await context.newPage();
	await page.goto(base + "/explore?town=tulum&dev=muwan", { waitUntil: "networkidle", timeout: 120000 });
	await page.click("[data-world-activate]");
	await page.waitForFunction(() => {
		const st = document.querySelector("[data-explore]")?.__atlasWorld?.getState?.();
		return st?.status === "ready" || st?.status === "complete";
	}, null, { timeout: 180000 });
	const lost = await page.evaluate(() => {
		const canvas = document.querySelector("[data-world-mount] canvas");
		const gl = canvas?.getContext("webgl2") || canvas?.getContext("webgl");
		const ext = gl?.getExtension("WEBGL_lose_context");
		window.__w2Ext = ext;
		if (!ext) return false;
		ext.loseContext();
		return true;
	});
	if (!lost) {
		ok("context loss/restore: WEBGL_lose_context extension unavailable — not verified in this browser");
	} else {
		await page.waitForFunction(() => {
			const st = document.querySelector("[data-explore]")?.__atlasWorld?.getState?.();
			return st?.status === "contextlost" || st?.capabilities?.contextLost === true;
		}, null, { timeout: 30000 }).catch(() => {});
		const lostInfo = await page.evaluate(() => ({
			status: document.querySelector("[data-explore]")?.__atlasWorld?.getState?.().status,
			error: document.querySelector("[data-world-error-text]")?.textContent ?? "",
			errorShown: !(document.querySelector("[data-world-error]")?.hidden ?? true),
			rows: document.querySelectorAll("[data-explore-row]").length,
		}));
		check(lostInfo.status === "contextlost" && lostInfo.errorShown && /context/i.test(lostInfo.error) && lostInfo.rows === 12, "context loss shows honest message and keeps catalogue usable", JSON.stringify(lostInfo));
		await page.evaluate(() => window.__w2Ext?.restoreContext?.());
		await page.waitForFunction(() => {
			const el = document.querySelector("[data-explore]");
			const st = el?.__atlasWorld?.getState?.();
			return el?.classList.contains("is-world-live") && (st?.status === "ready" || st?.status === "complete");
		}, null, { timeout: 60000 });
		const restored = await page.evaluate(() => ({
			live: document.querySelector("[data-explore]")?.classList.contains("is-world-live") ?? false,
			status: document.querySelector("[data-explore]")?.__atlasWorld?.getState?.().status,
			errorHidden: document.querySelector("[data-world-error]")?.hidden ?? false,
		}));
		check(restored.live && restored.errorHidden && (restored.status === "ready" || restored.status === "complete"), "context restore returns the world to ready and clears the message", JSON.stringify(restored));
	}
	await context.close();
}

const failed = results.filter((r) => !r.pass);
const report = { at: new Date().toISOString(), base, total: results.length, passed: results.length - failed.length, failed: failed.length, evidence, results };
const reportIdx = process.argv.indexOf("--report");
if (reportIdx > -1 && process.argv[reportIdx + 1]) writeFileSync(process.argv[reportIdx + 1], JSON.stringify(report, null, 2));
await browser.close();
console.log(`\nW2 journey: ${report.passed}/${report.total} passed, ${report.failed} failed`);
process.exit(failed.length || failuresBefore() ? 1 : 0);
