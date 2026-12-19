#!/usr/bin/env node
/**
 * Pre-rendered Atlas plates: a server-rendered still of the existing map style at a fixed
 * camera, as AVIF + WebP in three widths, plus one metadata JSON per plate.
 *
 * The page stops loading MapLibre: it shows one of these images and moves it with a CSS
 * transform. The interactive Explorer keeps the live map on its own page.
 *
 * Everything here is derived from the design pack, not re-coloured:
 *   - the style layers mirror `styleFor` in src/designs/atlas/lib/map-client.ts;
 *   - the palette, light, sun and sky come from src/designs/atlas/lib/sun.ts, imported
 *     directly (Node 22 strips the types);
 *   - the tiles, glyphs, sprites and heights come from the shared `/atlas-map/<hash>/` set
 *     through the `.map-assets/` symlinks;
 *   - rendering is headless Chromium + SwiftShader (Playwright from /home/admin/shot).
 *
 * Deterministic by construction: one fixed sun time, the calm marine default (one fixed dot
 * radius), no live clock, no random, no animation, `fadeDuration: 0`, and a fresh page per
 * plate. Two runs are compared by the SHA-256 of the decoded pixels, never the file bytes.
 *
 *   node --experimental-strip-types front/scripts/atlas-plates/render.mjs --proof
 *   node --experimental-strip-types front/scripts/atlas-plates/render.mjs --all
 *   node --experimental-strip-types front/scripts/atlas-plates/render.mjs --all --encode-only
 *
 * This is shell tooling. It writes `front/public/atlas-plates/<hash>/` and nothing else;
 * it uploads nothing and reads no credential except an optional catalogue fetch.
 */
import { createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync, rmSync, renameSync, copyFileSync } from "node:fs";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { extname, join, normalize, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const repo = fileURLToPath(new URL("../../../", import.meta.url));
const front = join(repo, "front");
const publicDir = join(front, "public", "atlas-plates");
const scriptDir = here;
const tmpRoot = "/tmp/opencode/plates";

const args = process.argv.slice(2);
const arg = (name, fallback) => {
	const index = args.indexOf(`--${name}`);
	return index >= 0 ? args[index + 1] : fallback;
};
const flag = (name) => args.includes(`--${name}`);

// Re-exec once with type stripping, so `node render.mjs` also works.
if (!process.features.typescript && !process.execArgv.includes("--experimental-strip-types")) {
	const { spawnSync } = await import("node:child_process");
	const result = spawnSync(process.execPath, ["--experimental-strip-types", ...process.argv.slice(1)], { stdio: "inherit" });
	process.exit(result.status ?? 1);
}

const PORT = Number(arg("port", "4387"));
const TIME = arg("time", "2026-12-07T12:30");
const HORIZON_PCT = Number(arg("horizon", "28"));
const CATALOGUE = arg("catalogue", join(tmpRoot, "catalogue.json"));
const STAGING = join(publicDir, `.staging-${process.pid}`);
const SHOTS = arg("shots", join(repo, "shots", "plates"));

// Fixed marine: the design's calm default (wave height 0.3 m, period 6 s, from 90°), so the
// sea dot radius is one constant and no live reading can move a plate.
const SEA = { waveHeight: 0.3, period: 6, direction: 90 };
const SEA_RADIUS = 0.8 + Math.min(SEA.waveHeight, 4) * 0.45;

const COAST = { width: 2560, height: 1440, zoom: Number(arg("coast-zoom", "10.2")), pitch: 57, bearing: -18 };
// The design's city/town camera: the scale where the building extrusions read. z13 would be
// below the heights layer's own minzoom (13.2), so a listing would show no building at all.
const CITY = { width: 1600, height: 1000, zoom: 13.7, pitch: 68, bearing: -14 };

const WIDTHS = {
	coast: [2560, 1600, 1024],
	town: [1600, 1000, 640],
	listing: [1600, 1000, 640],
};
const QUALITY = {
	coast: { avif: 60, webp: 68 },
	town: { avif: 50, webp: 56 },
	listing: { avif: 48, webp: 54 },
};
const SMALL_QUALITY = { avif: 44, webp: 48 };

const ATTRIBUTION = "Map data © OpenStreetMap contributors · Overture Maps Foundation · Foursquare";
const manifestPath = join(front, "src", "designs", "atlas", "map-assets.json");
const mapManifest = JSON.parse(readFileSync(manifestPath, "utf8"));
const MAP_BASE = `${mapManifest.base}${mapManifest.hash}/`;
const assetsDir = arg("assets", process.env.WH_DEV_ASSETS ?? (existsSync(join(repo, ".map-assets")) ? join(repo, ".map-assets") : "/home/admin/hp-atlas/.map-assets"));
const styleCommit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim();

// ---------- catalogue ----------

function dedupePublished(listings) {
	const seen = new Map();
	for (const row of listings) {
		if (row.status !== "published") continue;
		const key = row.data?.source_id ?? row.slug;
		if (!seen.has(key)) seen.set(key, row);
	}
	return [...seen.values()];
}

async function fetchCatalogue() {
	const site = process.env.WH_DEV_SITE;
	const tokenFile = process.env.WH_DEV_TOKEN;
	if (!site || !tokenFile) throw new Error("no catalogue: pass --catalogue <file> or set WH_DEV_SITE and WH_DEV_TOKEN (a token file)");
	const token = readFileSync(tokenFile, "utf8").trim();
	const headers = { authorization: `Bearer ${token}`, "x-emdash-request": "1", accept: "application/json" };
	const list = async (collection) => {
		const out = [];
		for (let page = 1; page <= 20; page += 1) {
			const response = await fetch(`${site.replace(/\/+$/, "")}/_emdash/api/content/${collection}?limit=100&page=${page}`, { headers });
			const body = await response.json();
			if (!body?.success) throw new Error(`${collection}: ${response.status} ${JSON.stringify(body).slice(0, 200)}`);
			const items = body.data.items ?? [];
			out.push(...items);
			if (items.length < 100) break;
		}
		return out;
	};
	return { listings: await list("listings"), places: await list("places") };
}

function loadCatalogue() {
	if (existsSync(CATALOGUE)) return JSON.parse(readFileSync(CATALOGUE, "utf8"));
	return fetchCatalogue();
}

function buildSpecs(catalogue) {
	const listings = dedupePublished(catalogue.listings);
	const places = (catalogue.places ?? []).filter((row) => row.status === "published");
	const placeName = new Map(places.map((row) => [row.slug, row.data?.title ?? row.slug]));

	// Town centres are the design's own: the mean of the town's published listings that carry
	// coordinates (Map.astro groups its points and frames the town on their centroid).
	const townRows = new Map();
	for (const row of listings) {
		const slug = row.data?.town_slug;
		if (!slug) continue;
		const group = townRows.get(slug) ?? [];
		group.push(row);
		townRows.set(slug, group);
	}
	const towns = [];
	for (const [slug, rows] of townRows) {
		const withCoords = rows.filter((row) => typeof row.data?.lng === "number" && typeof row.data?.lat === "number");
		if (!withCoords.length) continue;
		const lng = withCoords.reduce((sum, row) => sum + row.data.lng, 0) / withCoords.length;
		const lat = withCoords.reduce((sum, row) => sum + row.data.lat, 0) / withCoords.length;
		towns.push({ slug, name: placeName.get(slug) ?? rows[0]?.data?.town ?? slug, lng, lat, count: rows.length, withCoords: withCoords.length });
	}
	// The coast camera is the Explorer's: the town with the most points, then the design's
	// own offset (`[home.lng - 0.06, home.lat - 0.08]`).
	const home = [...towns].sort((a, b) => b.withCoords - a.withCoords)[0];
	if (!home) throw new Error("no town with coordinates");
	const coastCenter = [home.lng - 0.06, home.lat - 0.08];

	const specs = [
		{ slug: "coast", class: "coast", center: coastCenter, size: COAST, horizonPct: HORIZON_PCT },
	];
	for (const town of towns) {
		specs.push({
			slug: `town/${town.slug}`,
			class: "town",
			center: [town.lng, town.lat],
			size: CITY,
			horizonPct: HORIZON_PCT,
			town: town.slug,
			townName: town.name,
			listings: town.count,
			listingsWithCoords: town.withCoords,
		});
	}
	const fallbacks = [];
	for (const row of listings) {
		const slug = row.slug;
		const townSlug = row.data?.town_slug ?? "";
		const lng = row.data?.lng;
		const lat = row.data?.lat;
		if (typeof lng !== "number" || typeof lat !== "number") {
			fallbacks.push({ slug: `listing/${slug}`, class: "listing", town: townSlug, fallback: `town/${townSlug}`, reason: "no coordinates" });
			continue;
		}
		specs.push({
			slug: `listing/${slug}`,
			class: "listing",
			center: [lng, lat],
			size: CITY,
			horizonPct: HORIZON_PCT,
			town: townSlug,
			title: row.data?.title ?? slug,
			freshness: row.data?.freshness ?? null,
			priceFrom: row.data?.price_from ?? null,
		});
	}
	return { specs, fallbacks, towns, listings };
}

// ---------- static server (Range for PMTiles) ----------

const TYPES = {
	".js": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".pmtiles": "application/octet-stream",
	".pbf": "application/x-protobuf",
	".png": "image/png",
	".webp": "image/webp",
	".avif": "image/avif",
	".svg": "image/svg+xml",
};

function startServer() {
	const server = createServer((req, res) => {
		try {
			const url = new URL(req.url ?? "/", `http://127.0.0.1:${PORT}`);
			if (url.pathname === "/health") return res.end("ok");
			if (url.pathname === "/plate.html") {
				const template = readFileSync(join(scriptDir, "plate.html"), "utf8");
				res.setHeader("content-type", "text/html; charset=utf-8");
				return res.end(template.replaceAll("__MAP_BASE__", MAP_BASE));
			}
			if (url.pathname === "/plate-style.js" || url.pathname === "/plate.js") {
				res.setHeader("content-type", "text/javascript; charset=utf-8");
				return res.end(readFileSync(join(scriptDir, url.pathname.slice(1))));
			}
			if (url.pathname.startsWith("/atlas-map/")) return serveAsset(req, res, url);
			res.statusCode = 404;
			res.end("not found");
		} catch (error) {
			res.statusCode = 500;
			res.end(String(error?.stack ?? error));
		}
	});
	return new Promise((resolve) => server.listen(PORT, "127.0.0.1", () => resolve(server)));
}

function serveAsset(req, res, url) {
	const rest = decodeURIComponent(url.pathname.slice("/atlas-map/".length));
	const [first, ...tail] = rest.split("/");
	if (first !== mapManifest.hash) {
		res.statusCode = 404;
		res.end(`map asset set ${mapManifest.hash} is current`);
		return;
	}
	let key = tail.join("/");
	if (key.startsWith("glyphs/")) key = `glyphs/${key.split("/").pop()}`;
	const file = normalize(join(assetsDir, key));
	if (!file.startsWith(normalize(assetsDir)) || !existsSync(file) || !statSync(file).isFile()) {
		res.statusCode = 404;
		res.end("not found");
		return;
	}
	const type = TYPES[extname(file)] ?? "application/octet-stream";
	const stat = statSync(file);
	const size = stat.size;
	res.setHeader("content-type", type);
	res.setHeader("cache-control", "public, max-age=31536000, immutable");
	res.setHeader("access-control-allow-origin", "*");
	res.setHeader("accept-ranges", "bytes");
	res.setHeader("etag", `"${size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`);
	const range = req.headers.range;
	if (range) {
		const match = /^bytes=(\d*)-(\d*)$/.exec(range);
		if (!match) {
			res.statusCode = 416;
			res.setHeader("content-range", `bytes */${size}`);
			return res.end();
		}
		const start = match[1] ? Number(match[1]) : 0;
		const end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
		if (start > end) {
			res.statusCode = 416;
			res.setHeader("content-range", `bytes */${size}`);
			return res.end();
		}
		res.statusCode = 206;
		res.setHeader("content-range", `bytes ${start}-${end}/${size}`);
		res.setHeader("content-length", String(end - start + 1));
		if (req.method === "HEAD") return res.end();
		return createReadStream(file, { start, end }).pipe(res);
	}
	res.setHeader("content-length", String(size));
	if (req.method === "HEAD") return res.end();
	createReadStream(file).pipe(res);
}

// ---------- render ----------

function decodeHash(file) {
	const raw = execFileSync("convert", [file, "-depth", "8", "rgb:-"], { maxBuffer: 1024 * 1024 * 256 });
	return createHash("sha256").update(raw).digest("hex");
}

function copyTree(from, to) {
	mkdirSync(to, { recursive: true });
	for (const entry of readdirSync(from, { withFileTypes: true })) {
		const source = join(from, entry.name);
		const target = join(to, entry.name);
		if (entry.isDirectory()) copyTree(source, target);
		else if (entry.isFile()) copyFileSync(source, target);
	}
}

function encode(png, outDir, baseName, widths, height, quality) {
	const files = {};
	const sizes = {};
	for (const width of widths) {
		const h = Math.round((height * width) / widths[0]);
		const avifQ = width === widths[0] ? quality.avif : SMALL_QUALITY.avif;
		const webpQ = width === widths[0] ? quality.webp : SMALL_QUALITY.webp;
		const avif = join(outDir, `${baseName}-${width}.avif`);
		const webp = join(outDir, `${baseName}-${width}.webp`);
		execFileSync("convert", [png, "-filter", "Lanczos", "-resize", `${width}x${h}!`, "-strip", "-depth", "8", "-colorspace", "sRGB", "-quality", String(avifQ), avif], { maxBuffer: 1024 * 1024 * 64 });
		execFileSync("convert", [png, "-filter", "Lanczos", "-resize", `${width}x${h}!`, "-strip", "-depth", "8", "-colorspace", "sRGB", "-quality", String(webpQ), "-define", "webp:method=6", webp], { maxBuffer: 1024 * 1024 * 64 });
		files[width] = { avif: relative(outDir, avif).split("\\").join("/"), webp: relative(outDir, webp).split("\\").join("/") };
		sizes[width] = { avif: statSync(avif).size, webp: statSync(webp).size };
	}
	return { files, sizes };
}

function verify() {
	const candidates = existsSync(publicDir)
		? readdirSync(publicDir, { withFileTypes: true }).filter((entry) => entry.isDirectory() && /^[0-9a-f]{12}$/.test(entry.name)).map((entry) => entry.name)
		: [];
	const dirName = arg("set", null) ?? candidates.sort().pop();
	if (!dirName) throw new Error("no built plate set under front/public/atlas-plates");
	const setDir = join(publicDir, dirName);
	const manifest = JSON.parse(readFileSync(join(setDir, "manifest.json"), "utf8"));
	const plates = [];
	const walk = (dir) => {
		for (const entry of readdirSync(dir, { withFileTypes: true })) {
			const path = join(dir, entry.name);
			if (entry.isDirectory()) walk(path);
			else if (entry.name === "plate.json") plates.push(JSON.parse(readFileSync(path, "utf8")));
		}
	};
	walk(join(setDir, "plates"));

	const budgets = { coast: 250 * 1024, town: 140 * 1024, listing: 120 * 1024 };
	const classes = {};
	const failures = [];
	for (const cls of ["coast", "town", "listing"]) {
		const rows = plates.filter((plate) => plate.class === cls && plate.files);
		const largest = rows.map((plate) => plate.sizes[plate.pixel.widths[0]].avif);
		const max = Math.max(...largest);
		classes[cls] = {
			plates: rows.length,
			avifLargestMaxBytes: max,
			avifLargestMeanBytes: Math.round(largest.reduce((sum, value) => sum + value, 0) / largest.length),
			budgetBytes: budgets[cls],
			withinBudget: max <= budgets[cls],
		};
		if (max > budgets[cls]) failures.push(`${cls} largest AVIF ${max} > ${budgets[cls]}`);
	}
	const total = Object.values(manifest.files).reduce((sum, entry) => sum + entry.size, 0);
	if (total > 45 * 1024 * 1024) failures.push(`set ${total} > 45 MB`);

	// The coast plate's own invariants: no empty basemap, the arc where it belongs, the
	// design's field colours.
	const coastAvif = join(setDir, "plates", "coast", "coast", "plate-2560.avif");
	const coast = {};
	if (existsSync(coastAvif)) {
		const [w, h] = execFileSync("identify", ["-format", "%w %h", coastAvif], { encoding: "utf8" }).trim().split(" ").map(Number);
		const raw = execFileSync("convert", [coastAvif, "-depth", "8", "rgb:-"], { maxBuffer: 1024 * 1024 * 64 });
		const bg = [250, 246, 238];
		const isBg = (x, y) => {
			const i = (y * w + x) * 3;
			return Math.abs(raw[i] - bg[0]) + Math.abs(raw[i + 1] - bg[1]) + Math.abs(raw[i + 2] - bg[2]) < 12;
		};
		let worstLeft = 0;
		let worstRight = 0;
		for (let y = Math.floor(h * 0.3); y < h; y += 3) {
			let left = 0;
			while (left < w && isBg(left, y)) left += 1;
			let right = w - 1;
			while (right >= 0 && isBg(right, y)) right -= 1;
			worstLeft = Math.max(worstLeft, left);
			worstRight = Math.max(worstRight, w - 1 - right);
		}
		const arc = [];
		for (let k = 0; k <= 10; k += 1) {
			const x = Math.round((w * k) / 10);
			let best = 1e9;
			let by = 0;
			for (let y = 0; y < Math.floor(h * 0.3); y += 1) {
				const i = (y * w + x) * 3;
				const l = 0.2126 * raw[i] + 0.7152 * raw[i + 1] + 0.0722 * raw[i + 2];
				if (l < best) {
					best = l;
					by = y;
				}
			}
			arc.push((by / h) * 100);
		}
		const arcMin = Math.min(...arc);
		const arcMax = Math.max(...arc);
		coast.width = w;
		coast.height = h;
		coast.worstLeftVoidPx = worstLeft;
		coast.worstRightVoidPx = worstRight;
		coast.arcPercent = { min: Math.round(arcMin * 10) / 10, max: Math.round(arcMax * 10) / 10 };
		if (worstLeft > 8 || worstRight > 8) failures.push(`coast empty basemap at an edge: left ${worstLeft}px, right ${worstRight}px`);
		if (arcMin < 20 || arcMax > 30) failures.push(`coast arc ${arcMin.toFixed(1)}–${arcMax.toFixed(1)}% is outside 20–30%`);

		const histogram = execFileSync("convert", [coastAvif, "-colorspace", "sRGB", "-depth", "8", "-format", "%c", "-define", "histogram:unique-colors=false", "histogram:info:-"], { encoding: "utf8" });
		const colours = [];
		for (const line of histogram.split("\n")) {
			const match = /^\s*(\d+):\s*\((\d+),(\d+),(\d+)\)/.exec(line);
			if (match) colours.push({ count: Number(match[1]), rgb: [Number(match[2]), Number(match[3]), Number(match[4])] });
		}
		colours.sort((a, b) => b.count - a.count);
		const fields = { sea: [195, 229, 223], land: [212, 227, 200], earth: [248, 241, 227], fog: [250, 246, 238] };
		coast.colours = {};
		for (const [name, expected] of Object.entries(fields)) {
			const nearest = colours.slice(0, 12).map((entry) => ({ ...entry, delta: Math.max(...entry.rgb.map((value, index) => Math.abs(value - expected[index]))) })).sort((a, b) => a.delta - b.delta)[0];
			coast.colours[name] = { expected, decoded: nearest?.rgb ?? null, delta: nearest?.delta ?? null };
			if (!nearest || nearest.delta > 4 || nearest.count < 10000) failures.push(`coast ${name} colour not found (${JSON.stringify(nearest)})`);
		}
	}

	const reportFile = join(tmpRoot, `report-${manifest.hash}.json`);
	const determinism = existsSync(reportFile) ? JSON.parse(readFileSync(reportFile, "utf8")).determinism : [];
	if (determinism.length) {
		const failed = determinism.filter((row) => !row.renderEqual || !row.avifEqual);
		if (failed.length) failures.push(`${failed.length} plates not deterministic`);
	}

	const summary = {
		set: manifest.hash,
		base: `${manifest.base}${manifest.hash}/`,
		plates: plates.filter((plate) => plate.files).length,
		fallbacks: plates.filter((plate) => plate.fallback).length,
		files: Object.keys(manifest.files).length,
		totalBytes: total,
		classes,
		coast,
		determinism: { checked: determinism.length, identical: determinism.filter((row) => row.renderEqual && row.avifEqual).length },
		pass: failures.length === 0,
		failures,
	};
	console.log(JSON.stringify(summary, null, 2));
	if (failures.length) process.exitCode = 1;
}

async function main() {
	if (flag("verify")) return verify();
	const catalogue = loadCatalogue();
	const { specs, fallbacks, towns, listings } = buildSpecs(catalogue);
	const proof = flag("proof") ? proofSelection(specs, fallbacks) : null;
	const selected = flag("all")
		? specs
		: proof
			? proof.specs
			: specs.filter((spec) => spec.slug === arg("only"));
	if (!selected.length) throw new Error("nothing selected: use --proof, --all or --only <slug>");
	const fallbackEntries = flag("all") ? fallbacks : proof?.fallback ? [proof.fallback] : [];

	// The design's own sun for each camera centre, at one fixed local time.
	const sun = await import(pathToFileURL(join(front, "src", "designs", "atlas", "lib", "sun.ts")).href);
	const at = sun.parseTimeParam(TIME);
	if (!at) throw new Error(`bad --time ${TIME}`);

	const staging = flag("encode-only") ? arg("staging", STAGING) : STAGING;
	const sourcesDir = join(tmpRoot, "sources");
	if (!flag("encode-only")) {
		rmSync(staging, { recursive: true, force: true });
		mkdirSync(join(staging, "plates"), { recursive: true });
		mkdirSync(sourcesDir, { recursive: true });
	}

	const results = [];
	if (!flag("encode-only")) {
		const require = createRequire("/home/admin/shot/");
		const { chromium } = require("playwright");
		const server = await startServer();
		const browser = await chromium.launch({ args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader"] });
		const context = await browser.newContext({ deviceScaleFactor: 1, reducedMotion: "reduce", colorScheme: "light" });
		const page = await context.newPage();
		page.on("console", (message) => {
			if (message.type() === "error") console.error("[page]", message.text());
		});
		const twice = flag("twice");
		try {
			for (let index = 0; index < selected.length; index += 1) {
				const spec = selected[index];
				const skyFor = sun.skyFor(sun.sunFor({ lat: spec.center[1], lng: spec.center[0] }, at), "en");
				const payload = {
					slug: spec.slug,
					class: spec.class,
					width: spec.size.width,
					height: spec.size.height,
					camera: { center: spec.center, zoom: spec.size.zoom, pitch: spec.size.pitch, bearing: spec.size.bearing },
					sky: skyFor,
					seaRadius: SEA_RADIUS,
					base: MAP_BASE,
					horizonPct: spec.horizonPct,
				};
				await page.setViewportSize({ width: spec.size.width, height: spec.size.height });
				await page.goto(`http://127.0.0.1:${PORT}/plate.html`, { waitUntil: "load", timeout: 120000 });
				const meta = await page.evaluate((value) => window.renderPlate(value), payload);
				await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
				const outClass = spec.class === "coast" ? "coast" : spec.class;
				const slugPath = spec.slug.split("/").slice(1).join("/") || "coast";
				const dir = join(staging, "plates", outClass, slugPath);
				mkdirSync(dir, { recursive: true });
				const sourcePng = join(sourcesDir, outClass, `${slugPath}.png`);
				mkdirSync(join(sourcesDir, outClass), { recursive: true });
				await page.screenshot({ clip: { x: 0, y: 0, width: spec.size.width, height: spec.size.height }, path: sourcePng, timeout: 180000 });
				const renderedHash = decodeHash(sourcePng);
				let secondRenderHash = null;
				let secondHash = null;
				if (twice) {
					// A second, fresh page: same inputs, nothing carried over.
					await page.goto(`http://127.0.0.1:${PORT}/plate.html`, { waitUntil: "load", timeout: 120000 });
					await page.evaluate((value) => window.renderPlate(value), payload);
					await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
					const png2 = join(sourcesDir, outClass, `${slugPath}-twice.png`);
					await page.screenshot({ clip: { x: 0, y: 0, width: spec.size.width, height: spec.size.height }, path: png2, timeout: 180000 });
					secondRenderHash = decodeHash(png2);
					// The decoded final image, not just the screenshot: encode run two and compare.
					const tmpAvif = join(dir, "second.avif");
					execFileSync("convert", [png2, "-filter", "Lanczos", "-resize", `${spec.size.width}x${spec.size.height}!`, "-strip", "-depth", "8", "-colorspace", "sRGB", "-quality", String((QUALITY[spec.class] ?? QUALITY.listing).avif), tmpAvif], { maxBuffer: 1024 * 1024 * 64 });
					secondHash = decodeHash(tmpAvif);
					rmSync(tmpAvif, { force: true });
					rmSync(png2, { force: true });
				}
				const quality = QUALITY[spec.class] ?? QUALITY.listing;
				const widths = WIDTHS[spec.class] ?? WIDTHS.listing;
				const { files, sizes } = encode(sourcePng, dir, "plate", widths, spec.size.height, quality);
				const contentHash = decodeHash(join(dir, files[widths[0]].avif));
				const metaPath = join(dir, "plate.json");
				const plate = {
					slug: spec.slug,
					class: spec.class,
					camera: meta.camera,
					pixel: {
						width: widths[0],
						height: spec.size.height,
						widths,
						heights: widths.map((width) => Math.round((spec.size.height * width) / widths[0])),
						formats: ["avif", "webp"],
					},
					projection: meta.projection,
					attribution: ATTRIBUTION,
					source: {
						design: "atlas",
						styleCommit,
						mapSet: mapManifest.hash,
						sun: { time: TIME, state: meta.sky.state, azimuth: meta.sky.azimuth, altitude: meta.sky.altitude, localTime: meta.sky.localTime },
						sea: { mode: "calm", ...SEA },
						horizonPct: HORIZON_PCT,
					},
					contentHash,
					files,
					sizes,
					totalBytes: Object.values(sizes).reduce((sum, entry) => sum + entry.avif + entry.webp, 0),
					...(spec.town ? { town: spec.town, townName: spec.townName, listings: spec.listings, listingsWithCoords: spec.listingsWithCoords } : {}),
					...(spec.title ? { title: spec.title, freshness: spec.freshness, priceFrom: spec.priceFrom } : {}),
				};
				writeFileSync(metaPath, `${JSON.stringify(plate, null, "\t")}\n`);
				results.push({ plate, renderedHash, secondRenderHash, secondHash, meta });
				const kb = (plate.totalBytes / 1024).toFixed(0);
				const deterministic = !twice || (plate.contentHash === secondHash && renderedHash === secondRenderHash);
				console.log(`[${index + 1}/${selected.length}] ${spec.slug} ${widths[0]}px ${kb} KB${twice ? (deterministic ? " deterministic" : " NOT DETERMINISTIC") : ""}`);
			}
		} finally {
			await browser.close();
			server.close();
		}
	} else {
		// Re-encode from the kept source PNGs, at the current quality table, without a render.
		const from = arg("from", null);
		if (from) {
			rmSync(staging, { recursive: true, force: true });
			mkdirSync(join(staging, "plates"), { recursive: true });
			copyTree(join(from, "plates"), join(staging, "plates"));
		}
		const jsonFiles = [];
		const collect = (dir) => {
			for (const name of readdirSync(dir, { withFileTypes: true })) {
				const path = join(dir, name.name);
				if (name.isDirectory()) collect(path);
				else if (name.name === "plate.json") jsonFiles.push(path);
			}
		};
		collect(join(staging, "plates"));
		for (const jsonPath of jsonFiles) {
			const plate = JSON.parse(readFileSync(jsonPath, "utf8"));
			if (!plate.files) continue;
			const dir = jsonPath.slice(0, -"/plate.json".length);
			const slugPath = plate.slug.split("/").slice(1).join("/") || "coast";
			const sourcePng = join(sourcesDir, plate.class, `${slugPath}.png`);
			if (!existsSync(sourcePng)) throw new Error(`missing source for ${plate.slug}: ${sourcePng}`);
			const { files, sizes } = encode(sourcePng, dir, "plate", plate.pixel.widths, plate.pixel.height, QUALITY[plate.class] ?? QUALITY.listing);
			plate.files = files;
			plate.sizes = sizes;
			plate.contentHash = decodeHash(join(dir, files[plate.pixel.widths[0]].avif));
			plate.totalBytes = Object.values(sizes).reduce((sum, entry) => sum + entry.avif + entry.webp, 0);
			writeFileSync(jsonPath, `${JSON.stringify(plate, null, "\t")}\n`);
			console.log(`re-encoded ${plate.slug} ${(plate.totalBytes / 1024).toFixed(0)} KB`);
		}
	}

	// Fallback entries: a listing without coordinates points at its town's plate.
	for (const entry of fallbackEntries) {
		const dir = join(staging, "plates", "listing", entry.slug.split("/")[1]);
		mkdirSync(dir, { recursive: true });
		writeFileSync(
			join(dir, "plate.json"),
			`${JSON.stringify(
				{
					slug: entry.slug,
					class: "listing",
					fallback: entry.fallback,
					reason: entry.reason,
					town: entry.town,
					attribution: ATTRIBUTION,
				},
				null,
				"\t",
			)}\n`,
		);
	}

	// The set hash is over every file except the manifest itself, exactly like atlas-map.
	const files = {};
	const walk = (dir) => {
		for (const name of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
			const path = join(dir, name.name);
			if (name.isDirectory()) walk(path);
			else if (name.isFile()) {
				const key = relative(staging, path).split("\\").join("/");
				const bytes = readFileSync(path);
				files[key] = { size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"), contentType: TYPES[extname(path)] ?? "application/octet-stream" };
			}
		}
	};
	walk(join(staging, "plates"));
	const setText = Object.keys(files).sort().map((name) => `${name}\0${files[name].size}\0${files[name].sha256}\n`).join("");
	const hash = createHash("sha256").update(setText).digest("hex").slice(0, 12);
	const manifest = { base: "/_front/atlas-plates/", hash, files };
	writeFileSync(join(staging, "manifest.json"), `${JSON.stringify(manifest, null, "\t")}\n`);

	const target = join(publicDir, hash);
	rmSync(target, { recursive: true, force: true });
	renameSync(staging, target);

	// Report: per class, the largest-width AVIF against its budget, and the whole set.
	const plates = [];
	const walkPlates = (dir) => {
		for (const name of readdirSync(dir, { withFileTypes: true })) {
			const path = join(dir, name.name);
			if (name.isDirectory()) walkPlates(path);
			else if (name.name === "plate.json") plates.push(JSON.parse(readFileSync(path, "utf8")));
		}
	};
	walkPlates(join(target, "plates"));
	const budgets = { coast: 250 * 1024, town: 140 * 1024, listing: 120 * 1024 };
	const classReport = {};
	for (const cls of ["coast", "town", "listing"]) {
		const rows = plates.filter((plate) => plate.class === cls && plate.files);
		if (!rows.length) continue;
		const largest = rows.map((plate) => plate.sizes[plate.pixel.widths[0]].avif);
		classReport[cls] = {
			plates: rows.length,
			largestWidth: rows[0].pixel.widths[0],
			avifLargestMaxBytes: Math.max(...largest),
			avifLargestMeanBytes: Math.round(largest.reduce((sum, value) => sum + value, 0) / largest.length),
			budgetBytes: budgets[cls],
			withinBudget: Math.max(...largest) <= budgets[cls],
			allFilesBytes: rows.reduce((sum, plate) => sum + plate.totalBytes, 0),
		};
	}
	const total = Object.values(files).reduce((sum, entry) => sum + entry.size, 0);
	const report = {
		hash,
		base: `/_front/atlas-plates/${hash}/`,
		plates: plates.filter((plate) => plate.files).length,
		fallbacks: plates.filter((plate) => plate.fallback).length,
		listings: listings.length,
		towns: towns.length,
		totalBytes: total,
		totalWithinBudget: total <= 45 * 1024 * 1024,
		classes: classReport,
		determinism: results.filter((row) => row.secondHash).map((row) => ({
			slug: row.plate.slug,
			renderEqual: row.renderedHash === row.secondRenderHash,
			avifEqual: row.plate.contentHash === row.secondHash,
			renderHash: row.renderedHash,
			contentHash: row.plate.contentHash,
			secondContentHash: row.secondHash,
		})),
	};
	writeFileSync(join(tmpRoot, `report-${hash}.json`), `${JSON.stringify(report, null, "\t")}\n`);
	console.log(`set ${hash} -> ${relative(repo, target)} (${(total / 1024 / 1024).toFixed(2)} MB, ${Object.keys(files).length} files)`);
	console.log(JSON.stringify(classReport, null, 2));
	console.log(`determinism: ${report.determinism.filter((row) => row.renderEqual && row.avifEqual).length}/${report.determinism.length} identical (decoded pixels)`);

	if (proof) saveShots(target, results, proof.fallback);
}

function proofSelection(specs, fallbacks) {
	const pick = (slug) => {
		const found = specs.find((spec) => spec.slug === slug);
		if (!found) throw new Error(`proof plate not found: ${slug}`);
		return found;
	};
	// One listing with coordinates, one without, one expired / never priced. The one without
	// coordinates has no plate of its own: it proves the fallback, and its town plate is saved
	// under the listing's name so the human sees what that page will show.
	const withCoords =
		specs.find((spec) => spec.class === "listing" && spec.freshness && spec.freshness !== "expired" && spec.priceFrom !== null) ??
		specs.find((spec) => spec.class === "listing");
	const expired =
		specs.find((spec) => spec.class === "listing" && (spec.freshness === "expired" || spec.priceFrom === null) && spec.slug !== withCoords?.slug) ??
		specs.find((spec) => spec.class === "listing" && spec.slug !== withCoords?.slug);
	const fallback = fallbacks.find((entry) => entry.town === "tulum") ?? fallbacks[0];
	const chosen = [pick("coast"), pick("town/tulum"), pick("town/playa-del-carmen"), pick("town/bacalar"), withCoords, expired].filter(Boolean);
	console.log(`proof listings: with coordinates ${withCoords?.slug}, expired/no price ${expired?.slug}, no coordinates ${fallback?.slug} -> ${fallback?.fallback}`);
	return { specs: chosen, fallback };
}

function saveShots(target, results, fallback) {
	mkdirSync(SHOTS, { recursive: true });
	const save = (avif, name) => {
		copyFileSync(avif, join(SHOTS, `${name}.avif`));
		execFileSync("convert", [avif, "-quality", "88", join(SHOTS, `${name}.jpg`)]);
	};
	for (const row of results) {
		const cls = row.plate.class;
		const slug = row.plate.slug.split("/").slice(1).join("-") || "coast";
		const width = row.plate.pixel.widths[0];
		const path = row.plate.slug.split("/").slice(1).join("/") || "coast";
		const avif = join(target, "plates", cls, path, `plate-${width}.avif`);
		if (existsSync(avif)) save(avif, `${cls}-${slug}`);
	}
	if (fallback) {
		const townSlug = fallback.fallback.split("/")[1];
		const town = results.find((row) => row.plate.slug === fallback.fallback);
		if (town) {
			const width = town.plate.pixel.widths[0];
			const avif = join(target, "plates", "town", townSlug, `plate-${width}.avif`);
			if (existsSync(avif)) save(avif, `listing-${fallback.slug.split("/")[1]}-fallback-${townSlug}`);
		}
	}
	console.log(`${results.length + (fallback ? 1 : 0)} proof plates in ${SHOTS}`);
}

await main();
