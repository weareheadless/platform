#!/usr/bin/env node
/**
 * Roof and wall acceptance, measured on rendered pixels.
 *
 * Run the same script against the control build and against the round:
 *
 *   xvfb-run -a node scripts/measure-atlas-roofs.mjs --base http://[::1]:4339 --label control
 *   xvfb-run -a node scripts/measure-atlas-roofs.mjs --base http://[::1]:4336 --label round
 *
 * Writes `metrics-<label>.json`, the three captures and a montage beside the other look's.
 *
 * What is measured, and how:
 *  - a. home zoom, the residential block around the selected home: every rendered footprint is
 *       projected, its roof top is the footprint lifted by the extruded height, and the sample
 *       is the medoid of five points inside that lifted ring. The report is the share of the
 *       single most common quantised colour, the swatches above 5%, and 12-means clusters.
 *  - b. city landing: every pixel inside the projected town bounding box is classified, so a
 *       town painted in blocks shows up as one swatch holding a large share of the roofs.
 *  - c. walls vs roofs: the near wall band under a footprint's front edge (real town) and an
 *       isolated block scene that replays the style's own extrusion paint, where the faces are
 *       large enough to sample without a projection guess.
 *  - d. terracotta: the sampled roof pixels and every classified city pixel.
 *
 * The lift uses the style's own height exaggeration, interpolated exactly as the style
 * interpolates it, so the sampled pixel is on the roof in every build.
 */
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const sharp = createRequire("/home/admin/headless-platform/")("sharp");

const args = Object.fromEntries(
	process.argv.slice(2).reduce((pairs, value, index, list) => {
		if (value.startsWith("--")) pairs.push([value.slice(2), list[index + 1]?.startsWith("--") ? "1" : list[index + 1] ?? "1"]);
		return pairs;
	}, []),
);
const base = (args.base ?? "http://[::1]:4336").replace(/\/$/, "");
const label = args.label ?? "round";
const out = args.out ?? "/home/admin/hp-atlas-living/docs/evidence/atlas-roofs-living";
const rawDir = `${out}/raw-${label}`;
mkdirSync(out, { recursive: true });
mkdirSync(rawDir, { recursive: true });
const VIEW = { width: 1440, height: 1000 };
const NAV = 67;
const HIDE = ".cw__rail,.cw__context,.cw__poi-card,.cw__places-card,.cw__bloom,.ca-map__hud,.ca-inst{visibility:hidden!important}";

// ---------------------------------------------------------------------------------------
const srgbLab = (rgb) => {
	const lin = (v) => {
		const c = v / 255;
		return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
	};
	const [r, g, b] = rgb.map(lin);
	const X = (0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047;
	const Y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
	const Z = (0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883;
	const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
	return [116 * f(Y) - 16, 500 * (f(X) - f(Y)), 200 * (f(Y) - f(Z))];
};

/** One swatch: 8 levels per channel. A town painted in blocks lands in one swatch. */
const swatch = (rgb) => `${rgb[0] >> 3}:${rgb[1] >> 3}:${rgb[2] >> 3}`;

const kmeans = (points, k, iterations = 80) => {
	let best = null;
	for (let restart = 0; restart < 6; restart += 1) {
		let seed = 0x2f6e2b1 + restart * 7919;
		const rand = () => {
			seed ^= seed << 13;
			seed ^= seed >>> 17;
			seed ^= seed << 5;
			return (seed >>> 0) / 0xffffffff;
		};
		const centres = [points[Math.floor(rand() * points.length)].slice()];
		while (centres.length < k) {
			const d2 = points.map((p) => Math.min(...centres.map((c) => (p[0] - c[0]) ** 2 + (p[1] - c[1]) ** 2 + (p[2] - c[2]) ** 2)));
			const total = d2.reduce((a, b) => a + b, 0);
			let r = rand() * total;
			let index = 0;
			while (index < points.length - 1 && r > d2[index]) {
				r -= d2[index];
				index += 1;
			}
			centres.push(points[index].slice());
		}
		const assign = new Int32Array(points.length);
		for (let it = 0; it < iterations; it += 1) {
			for (let i = 0; i < points.length; i += 1) {
				let which = 0;
				let bestD = Infinity;
				for (let c = 0; c < k; c += 1) {
					const d = (points[i][0] - centres[c][0]) ** 2 + (points[i][1] - centres[c][1]) ** 2 + (points[i][2] - centres[c][2]) ** 2;
					if (d < bestD) {
						bestD = d;
						which = c;
					}
				}
				assign[i] = which;
			}
			const sums = Array.from({ length: k }, () => [0, 0, 0, 0]);
			for (let i = 0; i < points.length; i += 1) {
				const s = sums[assign[i]];
				s[0] += points[i][0];
				s[1] += points[i][1];
				s[2] += points[i][2];
				s[3] += 1;
			}
			for (let c = 0; c < k; c += 1) if (sums[c][3]) centres[c] = [sums[c][0] / sums[c][3], sums[c][1] / sums[c][3], sums[c][2] / sums[c][3]];
		}
		let inertia = 0;
		const counts = new Array(k).fill(0);
		for (let i = 0; i < points.length; i += 1) {
			const c = centres[assign[i]];
			inertia += (points[i][0] - c[0]) ** 2 + (points[i][1] - c[1]) ** 2 + (points[i][2] - c[2]) ** 2;
			counts[assign[i]] += 1;
		}
		const candidate = {
			inertia,
			clusters: centres
				.map((centre, i) => ({ lab: centre, share: counts[i] / points.length }))
				.filter((c) => c.share >= 0.01)
				.sort((a, b) => b.lab[0] - a.lab[0]),
		};
		if (!best || candidate.inertia < best.inertia) best = candidate;
	}
	return best.clusters;
};

// ---------------------------------------------------------------------------------------
const launch = () => chromium.launch({ headless: false, args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader"] });

const settle = async (page) => {
	await page.waitForFunction(() => document.querySelector(".cw .ca-map.is-live"), null, { timeout: 180000 });
	await page.waitForFunction(() => window.__atlasMap && !window.__atlasMap.raw.isMoving(), null, { timeout: 120000 });
	await page.waitForTimeout(1400);
	await page.evaluate(async () => {
		const map = window.__atlasMap.raw;
		map.resize();
		map.triggerRepaint();
		await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
	});
	await page.waitForTimeout(400);
};

const camera = (page) =>
	page.evaluate(() => {
		const map = window.__atlasMap.raw;
		return {
			zoom: +map.getZoom().toFixed(3),
			pitch: +map.getPitch().toFixed(2),
			bearing: +map.getBearing().toFixed(2),
			center: map.getCenter().toArray().map((v) => +v.toFixed(6)),
			extrusions: map.getStyle().layers.filter((entry) => entry.type === "fill-extrusion").map((entry) => entry.id),
		};
	});

const capture = async (page, name) => {
	const file = `${rawDir}/${name}.png`;
	await page.screenshot({ path: file, type: "png", clip: { x: 0, y: 0, ...VIEW } });
	return file;
};

/**
 * Every rendered footprint, projected. The roof is the top face: the footprint lifted by the
 * extruded height; the sample is the medoid of five points inside that lifted ring (the centroid
 * and four points half way to the ring's extreme vertices). The wall is the near band: a point
 * between the footprint's lowest screen vertex and the roof edge above it.
 */
const footprintSamples = (page) =>
	page.evaluate((NAV) => {
		const map = window.__atlasMap.raw;
		const zoom = map.getZoom();
		const pitch = (map.getPitch() * Math.PI) / 180;
		const mpp = (156543.03392 * Math.cos((map.getCenter().lat * Math.PI) / 180)) / 2 ** zoom;
		// The style interpolates its exaggeration by zoom; the same interpolation here, or the
		// roof sample lands a pixel or two above the house.
		const stop = (z) => (z <= 14 ? 2.6 : z <= 15.5 ? 2.6 + ((z - 14) / 1.5) * (1.9 - 2.6) : z <= 16.6 ? 1.9 + ((z - 15.5) / 1.1) * (1.3 - 1.9) : z <= 17.4 ? 1.3 + ((z - 16.6) / 0.8) * (1 - 1.3) : 1);
		const multiplier = stop(zoom);
		const features = map
			.queryRenderedFeatures([[0, NAV], [1440, 1000]])
			.filter((feature) => feature.source === "heights" && feature.sourceLayer === "buildings");
		const ringsOf = (feature) => {
			const geometry = feature.geometry;
			if (geometry.type === "Polygon") return geometry.coordinates;
			if (geometry.type === "MultiPolygon") return geometry.coordinates.flat();
			return [];
		};
		const out = [];
		const seen = new Set();
		for (const feature of features) {
			const height = Math.max(Number(feature.properties.height ?? 6), 3);
			const lift = (height * multiplier * Math.sin(pitch)) / mpp;
			for (const ring of ringsOf(feature)) {
				const points = ring.map(([lng, lat]) => map.project([lng, lat]));
				const cx = points.reduce((sum, p) => sum + p.x, 0) / points.length;
				const cy = points.reduce((sum, p) => sum + p.y, 0) / points.length;
				const key = `${Math.round(cx / 3)},${Math.round((cy - lift) / 3)}`;
				if (seen.has(key)) continue;
				seen.add(key);
				const roofY = cy - lift;
				if (cx < 6 || cx > 1434 || roofY < NAV + 12 || roofY > 992) continue;
				const extreme = (pick, compare) => points.reduce((best, p) => (compare(p[pick], best[pick]) ? p : best), points[0]);
				const corners = [extreme("x", (a, b) => a < b), extreme("x", (a, b) => a > b), extreme("y", (a, b) => a < b), extreme("y", (a, b) => a > b)];
				const candidates = [[cx, roofY], ...corners.map((p) => [cx + (p.x - cx) * 0.55, roofY + (p.y - cy) * 0.55])];
				const base = points.reduce((best, p) => (p.y > best.y ? p : best), points[0]);
				const wallTop = base.y - lift;
				out.push({
					roof: candidates.map(([x, y]) => [Math.round(x), Math.round(y + NAV)]),
					wall: [Math.round(base.x), Math.round(wallTop + (base.y - wallTop) * 0.6 + NAV)],
					height,
					roofValue: feature.properties.roof ?? null,
				});
			}
		}
		return out;
	}, NAV);

const readPixels = async (file) => {
	const { data, info } = await sharp(file).raw().toBuffer({ resolveWithObject: true });
	const at = (x, y) => {
		const o = (y * info.width + x) * info.channels;
		return [data[o], data[o + 1], data[o + 2]];
	};
	return { at, info };
};

const patch = (image, x, y, radius = 1) => {
	let best = null;
	for (let dy = -radius; dy <= radius; dy += 1) {
		for (let dx = -radius; dx <= radius; dx += 1) {
			const px = x + dx;
			const py = y + dy;
			if (px < 0 || py < 0 || px >= image.info.width || py >= image.info.height) continue;
			const rgb = image.at(px, py);
			const lum = 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
			if (!best || lum > best.lum) best = { lum, rgb };
		}
	}
	return best;
};

/** The medoid of the roof candidates: the point closest to the median colour of the five. */
const medoid = (candidates) => {
	if (!candidates.length) return null;
	const sorted = [...candidates].sort((a, b) => a.lum - b.lum);
	const reference = sorted[Math.floor(sorted.length / 2)];
	return candidates.reduce((best, c) => {
		if (!best) return c;
		const d = Math.abs(c.rgb[0] - reference.rgb[0]) + Math.abs(c.rgb[1] - reference.rgb[1]) + Math.abs(c.rgb[2] - reference.rgb[2]);
		const bd = Math.abs(best.rgb[0] - reference.rgb[0]) + Math.abs(best.rgb[1] - reference.rgb[1]) + Math.abs(best.rgb[2] - reference.rgb[2]);
		return d < bd ? c : best;
	}, null);
};

const mean = (values) => values.reduce((a, b) => a + b, 0) / (values.length || 1);
const median = (values) => {
	const sorted = [...values].sort((a, b) => a - b);
	return sorted[Math.floor(sorted.length / 2)] ?? 0;
};

const report = (samples) => {
	if (!samples.length) return { samples: 0, clusters: [], clusterLSpan: 0, topShare: null, topSwatch: null, swatchesOver5pct: 0 };
	const counts = {};
	const exact = {};
	for (const sample of samples) {
		const key = swatch(sample.rgb);
		counts[key] = (counts[key] ?? 0) + 1;
		const rgbKey = sample.rgb.join(",");
		exact[rgbKey] = (exact[rgbKey] ?? 0) + 1;
	}
	const ranked = Object.entries(counts).sort((a, b) => b[1] - a[1]);
	const exactRanked = Object.entries(exact).sort((a, b) => b[1] - a[1]);
		// 12-means on a deterministic stride of the samples: a pixel view can hold half a million
	// roof pixels and the clustering is a shape measure, not a census.
	const stride = Math.max(1, Math.ceil(samples.length / 20000));
	const clusters = samples.length >= 50 ? kmeans(samples.filter((_, index) => index % stride === 0).map((s) => s.lab), 12) : [];
	const ls = clusters.map((c) => c.lab[0]).sort((a, b) => a - b);
	return {
		samples: samples.length,
		topSwatch: ranked[0][0],
		topShare: +(ranked[0][1] / samples.length).toFixed(3),
		topExactShare: +(exactRanked[0][1] / samples.length).toFixed(3),
		swatchesOver5pct: ranked.filter(([, n]) => n / samples.length > 0.05).length,
		clusters: clusters.map((c) => ({ L: +c.lab[0].toFixed(1), a: +c.lab[1].toFixed(1), b: +c.lab[2].toFixed(1), share: +c.share.toFixed(3) })),
		clusterLSpan: ls.length ? +(ls[ls.length - 1] - ls[0]).toFixed(1) : 0,
		meanL: +mean(samples.map((s) => s.lab[0])).toFixed(1),
		meanB: +mean(samples.map((s) => s.lab[2])).toFixed(1),
	};
};

// A roof pixel is neutral and in the roofs' lightness band. In the control the walls are the
// same colour as the roofs and count as roof pixels — that is the complaint, not a filter bug.
const roofLike = (lab) => Math.abs(lab[1]) <= 7 && Math.abs(lab[2]) <= 8 && lab[0] >= 45 && lab[0] <= 90;
const terracottaLike = (lab) => lab[1] >= 18 && lab[2] >= 18 && lab[0] >= 35;

// ---------------------------------------------------------------------------------------
const browser = await launch();
const result = { label, base, viewport: VIEW, browser: await browser.version(), views: {}, walls: {}, wallsBlocks: {}, terracotta: {}, cost: {}, capture: {} };

// 1. City landing: per-footprint roof sampling over the whole town.
{
	const context = await browser.newContext({ viewport: VIEW, deviceScaleFactor: 1 });
	const page = await context.newPage();
	await page.goto(`${base}/explore?city=tulum`, { waitUntil: "domcontentloaded", timeout: 180000 });
	await settle(page);
	await page.addStyleTag({ content: HIDE });
	await page.waitForTimeout(500);
	result.views.city = await camera(page);
	const file = await capture(page, "city");
	result.capture.city = file;
	const image = await readPixels(file);
	// Per-footprint roof sampling, the same method as at home: a town painted in blocks shows
	// as one swatch holding a large share of the roofs, and the projected footprint is the only
	// way to know a pixel is a roof at this scale (the ground is neutral too).
	const points = await footprintSamples(page);
	const roofs = [];
	const terracotta = [];
	for (const point of points) {
		const candidates = point.roof.map(([x, y]) => patch(image, x, y, 2)).filter(Boolean);
		const roof = medoid(candidates);
		if (!roof) continue;
		roofs.push({ rgb: roof.rgb, lab: srgbLab(roof.rgb) });
		if (terracottaLike(srgbLab(roof.rgb))) terracotta.push({ rgb: roof.rgb });
	}
	const usable = roofs.filter((s) => roofLike(s.lab));
	result.views.city.roofs = report(usable);
	result.views.city.pixels = { footprints: points.length, sampled: roofs.length, roofs: usable.length, terracotta: terracotta.length };
	result.terracotta.city = { roofs: usable.length, terracotta: terracotta.length, share: +(terracotta.length / (usable.length + terracotta.length || 1)).toFixed(4) };

	// The same town from directly above at the same camera, where every visible roof is a
	// footprint and no wall stands between the camera and it. This is the patchiness measure:
	// a town painted in blocks collapses into one swatch, a town of roofs does not.
	const roofView = await page.evaluate(async () => {
		const map = window.__atlasMap.raw;
		const camera = map.getCenter();
		map.jumpTo({ center: camera, zoom: map.getZoom(), pitch: 0, bearing: 0 });
		// The workspace keeps a small mark animating, so "idle" is not a thing to wait on.
		await new Promise((resolve) => setTimeout(resolve, 1200));
		await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
		const features = map.queryRenderedFeatures([[0, 67], [1440, 1000]]).filter((feature) => feature.source === "heights" && feature.sourceLayer === "buildings");
		let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
		for (const feature of features) {
			const rings = feature.geometry.type === "Polygon" ? feature.geometry.coordinates : feature.geometry.type === "MultiPolygon" ? feature.geometry.coordinates.flat() : [];
			for (const ring of rings) for (const [lng, lat] of ring) {
				const point = map.project([lng, lat]);
				minX = Math.min(minX, point.x); maxX = Math.max(maxX, point.x);
				minY = Math.min(minY, point.y); maxY = Math.max(maxY, point.y);
			}
		}
		return { zoom: +map.getZoom().toFixed(3), pitch: +map.getPitch().toFixed(1), footprints: features.length, bbox: { minX: Math.max(0, Math.floor(minX)), maxX: Math.min(1440, Math.ceil(maxX)), minY: Math.max(67, Math.floor(minY + 67)), maxY: Math.min(1000, Math.ceil(maxY + 67)) } };
	});
	await page.waitForTimeout(800);
	const roofFile = await capture(page, "city-roofs");
	result.capture.cityRoofs = roofFile;
	result.views.cityRoofs = roofView;
	const roofImage = await readPixels(roofFile);
	const box = roofView.bbox;
	const roofPixels = [];
	const terracottaPixels = [];
	for (let y = box.minY; y < box.maxY; y += 1) {
		for (let x = box.minX; x < box.maxX; x += 1) {
			const rgb = roofImage.at(x, y);
			const lab = srgbLab(rgb);
			if (roofLike(lab)) roofPixels.push({ rgb, lab });
			else if (terracottaLike(lab)) terracottaPixels.push({ rgb, lab });
		}
	}
	result.views.cityRoofs.roofs = report(roofPixels);
	result.views.cityRoofs.pixels = { sampled: (box.maxX - box.minX) * (box.maxY - box.minY), roofs: roofPixels.length, terracotta: terracottaPixels.length };
	result.terracotta.cityRoofs = { roofs: roofPixels.length, terracotta: terracottaPixels.length, share: +(terracottaPixels.length / (roofPixels.length + terracottaPixels.length || 1)).toFixed(4) };
	await context.close();
}

// 2. Area (visual only)
{
	const context = await browser.newContext({ viewport: VIEW, deviceScaleFactor: 1 });
	const page = await context.newPage();
	await page.goto(`${base}/explore?city=tulum&hood=aldea%20zama`, { waitUntil: "domcontentloaded", timeout: 180000 });
	await settle(page);
	await page.addStyleTag({ content: HIDE });
	await page.waitForTimeout(500);
	result.views.area = await camera(page);
	result.capture.area = await capture(page, "area");
	await context.close();
}

// 3. Home: per-house roofs, near walls, the block scene, the frame cost.
{
	const context = await browser.newContext({ viewport: VIEW, deviceScaleFactor: 1 });
	const page = await context.newPage();
	await page.goto(`${base}/explore?city=tulum&hood=aldea%20zama`, { waitUntil: "domcontentloaded", timeout: 180000 });
	await settle(page);
	await page.locator('[data-row][data-slug="the-curve"] a').click();
	await settle(page);
	await page.addStyleTag({ content: HIDE });
	await page.waitForTimeout(500);
	result.views.home = await camera(page);
	const file = await capture(page, "home");
	result.capture.home = file;
	const image = await readPixels(file);
	const points = await footprintSamples(page);

	const roofs = [];
	const walls = [];
	for (const point of points) {
		const candidates = point.roof.map(([x, y]) => patch(image, x, y, 1)).filter(Boolean);
		const roof = medoid(candidates);
		if (roof) roofs.push({ rgb: roof.rgb, lab: srgbLab(roof.rgb), height: point.height, roofValue: point.roofValue });
		const [wx, wy] = point.wall;
		if (wx > 2 && wx < 1438 && wy > NAV + 2 && wy < 996) walls.push({ rgb: image.at(wx, wy), lab: srgbLab(image.at(wx, wy)) });
	}
	const usableRoofs = roofs.filter((s) => s.height <= 14 && roofLike(s.lab));
	result.views.home.roofs = report(usableRoofs);
	const sampledHouses = roofs.filter((s) => s.height <= 14);
	const terracottaHouses = sampledHouses.filter((s) => terracottaLike(s.lab));
	result.terracotta.home = {
		houses: sampledHouses.length,
		terracotta: terracottaHouses.length,
		share: +(terracottaHouses.length / (sampledHouses.length || 1)).toFixed(4),
	};
	// The near wall band: inside the band, so any sample there is a wall (or a neighbour in
	// front of it); the lightness band only drops the near-black cast shadow and the sky.
	const usableWalls = walls.filter((s) => s.lab[0] >= 20 && s.lab[0] <= 96 && Math.abs(s.lab[1]) <= 30);
	result.walls.home = {
		samples: usableWalls.length,
		roofMeanL: +mean(usableRoofs.map((s) => s.lab[0])).toFixed(1),
		roofMeanB: +mean(usableRoofs.map((s) => s.lab[2])).toFixed(1),
		wallMeanL: +mean(usableWalls.map((s) => s.lab[0])).toFixed(1),
		wallMeanB: +mean(usableWalls.map((s) => s.lab[2])).toFixed(1),
		wallMedianL: +median(usableWalls.map((s) => s.lab[0])).toFixed(1),
		wallMedianB: +median(usableWalls.map((s) => s.lab[2])).toFixed(1),
		wallFoootprints: await page.evaluate(() => window.__atlasMap.raw.queryRenderedFeatures({ layers: window.__atlasMap.raw.getStyle().layers.filter((entry) => entry.type === "fill-extrusion").map((entry) => entry.id) }).length),
	};

	result.cost = await page.evaluate(async () => {
		const map = window.__atlasMap.raw;
		const times = [];
		for (let i = 0; i < 24; i += 1) {
			const start = performance.now();
			map.triggerRepaint();
			await new Promise((resolve) => map.once("render", resolve));
			times.push(performance.now() - start);
		}
		times.sort((a, b) => a - b);
		const style = map.getStyle();
		const extrusionIds = style.layers.filter((entry) => entry.type === "fill-extrusion").map((entry) => entry.id);
		return {
			medianFrameMs: +times[Math.floor(times.length / 2)].toFixed(2),
			p75FrameMs: +times[Math.floor(times.length * 0.75)].toFixed(2),
			extrusions: extrusionIds,
			rendered: map.queryRenderedFeatures({ layers: extrusionIds }).length,
		};
	});

	// The block scene: isolated boxes over the sea, painted by the live style's own extrusion
	// paint (colour, base, height, vertical gradient). Faces are tens of pixels, so a roof and
	// a wall are sampled without any projection arithmetic.
	const blockInfo = await page.evaluate(() => {
		const map = window.__atlasMap.raw;
		const style = map.getStyle();
		const extrusions = style.layers.filter((entry) => entry.type === "fill-extrusion");
		const features = [];
		const boxes = [];
		// Place the boxes inside the current frame where no footprint is drawn, so nothing is
		// occluded and the camera never moves (the app owns the camera).
		for (let y = 240; y <= 880 && boxes.length < 12; y += 110) {
			for (let x = 240; x <= 1200 && boxes.length < 12; x += 150) {
				const hits = map.queryRenderedFeatures([[x, y], [x, y]]).filter((feature) => feature.source === "heights");
				if (hits.length) continue;
				const centre = map.unproject([x, y]);
				const dx = 0.00016;
				const dy = 0.00013;
				boxes.push({
					height: 14 + (boxes.length % 4) * 6,
					roof: 20 + (boxes.length % 5) * 45,
					wall: 24 + (boxes.length % 4) * 60,
					ring: [
						[centre.lng - dx, centre.lat - dy],
						[centre.lng + dx, centre.lat - dy],
						[centre.lng + dx, centre.lat + dy],
						[centre.lng - dx, centre.lat + dy],
						[centre.lng - dx, centre.lat - dy],
					],
				});
			}
		}
		for (const [index, box] of boxes.entries()) features.push({ type: "Feature", id: index, properties: { height: box.height, roof: box.roof, wall: box.wall }, geometry: { type: "Polygon", coordinates: [box.ring] } });
		map.addSource("measure-boxes", { type: "geojson", data: { type: "FeatureCollection", features } });
		extrusions.forEach((entry, index) => {
			const paint = {};
			for (const [key, value] of Object.entries(entry.paint ?? {})) paint[key] = value;
			map.addLayer({ id: `measure-boxes-${index}`, type: "fill-extrusion", source: "measure-boxes", paint }, "places");
		});
		map.triggerRepaint();
		return {
			layers: extrusions.map((entry) => entry.id),
			boxes: boxes.length,
			paint: extrusions.map((entry) => ({ id: entry.id, color: entry.paint?.["fill-extrusion-color"], base: entry.paint?.["fill-extrusion-base"] ?? null })),
		};
	});
	await page.waitForTimeout(1200);
	const blockFile = `${rawDir}/blocks.png`;
	await page.screenshot({ path: blockFile, type: "png", clip: { x: 0, y: 0, ...VIEW } });
	result.capture.blocks = blockFile;

	const blockSamples = await page.evaluate(() => {
		const map = window.__atlasMap.raw;
		const zoom = map.getZoom();
		const pitch = (map.getPitch() * Math.PI) / 180;
		const mpp = (156543.03392 * Math.cos((map.getCenter().lat * Math.PI) / 180)) / 2 ** zoom;
		const features = map.queryRenderedFeatures([[0, 67], [1440, 1000]]).filter((feature) => feature.source === "measure-boxes");
		const out = [];
		for (const feature of features) {
			const ring = (feature.geometry.type === "Polygon" ? feature.geometry.coordinates : feature.geometry.coordinates.flat())[0];
			const points = ring.map(([lng, lat]) => map.project([lng, lat]));
			const cx = points.reduce((sum, p) => sum + p.x, 0) / points.length;
			const cy = points.reduce((sum, p) => sum + p.y, 0) / points.length;
			const base = points.reduce((best, p) => (p.y > best.y ? p : best), points[0]);
			const height = Math.max(feature.properties.height ?? 6, 3);
			const lift = (height * 1.41 * Math.sin(pitch)) / mpp;
			out.push({ cx: Math.round(cx), cy: Math.round(cy + 67), baseY: Math.round(base.y + 67), lift: Math.max(2, lift), height });
		}
		return out;
	});
	const blockImage = await readPixels(blockFile);
	const blockRoofs = [];
	const blockWalls = [];
	for (const sample of blockSamples) {
		// The box's near edge is its base; the roof's near edge is that base lifted by the
		// extruded height. Two pixels above it is the top face, and the wall is the band below.
		const roofY = Math.round(sample.baseY - sample.lift - 2);
		const wallY = Math.round(sample.baseY - sample.lift * 0.55);
		if (roofY > 80 && roofY < 985) {
			const rgb = blockImage.at(sample.cx, roofY);
			blockRoofs.push({ rgb, lab: srgbLab(rgb) });
		}
		if (wallY > 80 && wallY < 990) {
			const rgb = blockImage.at(sample.cx, wallY);
			blockWalls.push({ rgb, lab: srgbLab(rgb) });
		}
	}
	result.wallsBlocks = {
		boxes: blockSamples.length,
		layers: blockInfo.layers,
		paint: blockInfo.paint,
		roofMeanL: +mean(blockRoofs.map((s) => s.lab[0])).toFixed(1),
		roofMeanB: +mean(blockRoofs.map((s) => s.lab[2])).toFixed(1),
		wallMeanL: +mean(blockWalls.map((s) => s.lab[0])).toFixed(1),
		wallMeanB: +mean(blockWalls.map((s) => s.lab[2])).toFixed(1),
		deltaL: +(mean(blockWalls.map((s) => s.lab[0])) - mean(blockRoofs.map((s) => s.lab[0]))).toFixed(1),
		deltaB: +(mean(blockWalls.map((s) => s.lab[2])) - mean(blockRoofs.map((s) => s.lab[2]))).toFixed(1),
		roofs: blockRoofs.map((s) => s.lab.map((v) => +v.toFixed(1))),
		walls: blockWalls.map((s) => s.lab.map((v) => +v.toFixed(1))),
	};
	await context.close();
}

await browser.close();
writeFileSync(`${out}/metrics-${label}.json`, `${JSON.stringify(result, null, "\t")}\n`);
console.log(JSON.stringify(result, null, 2));
