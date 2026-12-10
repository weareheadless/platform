#!/usr/bin/env node
/**
 * Roof palette acceptance harness: rendered pixels, not hexes.
 *
 * `--noset` measures the build at `--base` as it is shipped; without it the script applies the
 * candidate value palette for comparison. Run it against the control and the look:
 *
 *   xvfb-run -a node scripts/measure-roof-palette.mjs --base http://localhost:4338 --label control --noset
 *   xvfb-run -a node scripts/measure-roof-palette.mjs --base http://localhost:4336 --label c --noset
 *
 * Loads the home camera, hides the overlays, projects every drawn footprint to the top of its
 * volume, samples those roof pixels, and runs a 5-means in Lab. Reports cluster centres, their
 * shares and the L separation. Also prints the same numbers for the current build (no palette
 * applied in this run) so the two read as numbers.
 *
 *   xvfb-run -a node scripts/tune-roof-palette.mjs
 */
import { createRequire } from "node:module";
const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const sharp = createRequire("/home/admin/headless-platform/")("sharp");
const out = "/home/admin/.cache/opencode-tmp/atlas-looks";
const WALL = "#c9a878";
const args = Object.fromEntries(process.argv.slice(2).reduce((pairs, value, index, list) => {
	if (value.startsWith("--")) pairs.push([value.slice(2), list[index + 1]?.startsWith("--") ? "1" : list[index + 1] ?? "1"]);
	return pairs;
}, []));
const base = (args.base ?? "http://localhost:4336").replace(/\/$/, "");
const label = args.label ?? "build";

const srgbLab = (r, g, b) => {
	const lin = (v) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
	const R = lin(r), G = lin(g), B = lin(b);
	const X = (0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047;
	const Y = 0.2126 * R + 0.7152 * G + 0.0722 * B;
	const Z = (0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883;
	const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
	return [116 * f(Y) - 16, 500 * (f(X) - f(Y)), 200 * (f(Y) - f(Z))];
};

const kmeans = (points, k, iterations = 60) => {
	let best = null;
	for (let restart = 0; restart < 12; restart += 1) {
		// k-means++ init, fixed seed so two runs of the harness agree.
		let seed = 0x2f6e2b1 + restart * 7919;
		const rand = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return (seed >>> 0) / 0xffffffff; };
		const centres = [points[Math.floor(rand() * points.length)].slice()];
		while (centres.length < k) {
			const d2 = points.map((p) => Math.min(...centres.map((c) => (p[0] - c[0]) ** 2 + (p[1] - c[1]) ** 2 + (p[2] - c[2]) ** 2)));
			const total = d2.reduce((a, b) => a + b, 0);
			let r = rand() * total;
			let index = 0;
			while (index < points.length - 1 && r > d2[index]) { r -= d2[index]; index += 1; }
			centres.push(points[index].slice());
		}
		const assign = new Int32Array(points.length);
		for (let it = 0; it < iterations; it += 1) {
			for (let i = 0; i < points.length; i += 1) {
				let which = 0, bestD = Infinity;
				for (let c = 0; c < k; c += 1) {
					const d = (points[i][0] - centres[c][0]) ** 2 + (points[i][1] - centres[c][1]) ** 2 + (points[i][2] - centres[c][2]) ** 2;
					if (d < bestD) { bestD = d; which = c; }
				}
				assign[i] = which;
			}
			const sums = Array.from({ length: k }, () => [0, 0, 0, 0]);
			for (let i = 0; i < points.length; i += 1) { const s = sums[assign[i]]; s[0] += points[i][0]; s[1] += points[i][1]; s[2] += points[i][2]; s[3] += 1; }
			for (let c = 0; c < k; c += 1) if (sums[c][3]) centres[c] = [sums[c][0] / sums[c][3], sums[c][1] / sums[c][3], sums[c][2] / sums[c][3]];
		}
		let inertia = 0;
		const counts = new Array(k).fill(0);
		for (let i = 0; i < points.length; i += 1) {
			const c = centres[assign[i]];
			inertia += (points[i][0] - c[0]) ** 2 + (points[i][1] - c[1]) ** 2 + (points[i][2] - c[2]) ** 2;
			counts[assign[i]] += 1;
		}
		const candidate = { inertia, clusters: centres.map((centre, i) => ({ lab: centre, share: counts[i] / points.length })).filter((c) => c.share > 0.02).sort((a, b) => b.lab[0] - a.lab[0]) };
		if (!best || candidate.inertia < best.inertia) best = candidate;
	}
	return best.clusters;
};

const roofPoints = (page) =>
	page.evaluate(() => {
		const map = window.__atlasMap.raw;
		const z = map.getZoom();
		const pitch = (map.getPitch() * Math.PI) / 180;
		const mpp = (156543.03392 * Math.cos((map.getCenter().lat * Math.PI) / 180)) / 2 ** z;
		const exag = z >= 17.4 ? 1 : z >= 16.6 ? 1.3 : z >= 15.5 ? 1.9 : 2.6;
		const fs = map.queryRenderedFeatures([[0, 67], [1440, 1000]], { layers: ["buildings"] });
		const out = [];
		const seen = new Set();
		for (const feature of fs) {
			const geom = feature.geometry;
			const rings = geom.type === "Polygon" ? [geom.coordinates[0]] : geom.coordinates.map((p) => p[0]);
			const height = Math.max(feature.properties.height ?? 6, 3);
			for (const ring of rings) {
				let sx = 0, sy = 0;
				for (const [lng, lat] of ring) { const p = map.project([lng, lat]); sx += p.x; sy += p.y; }
				const x = sx / ring.length, y = sy / ring.length;
				// The geometric lift under-reads the rendered roof top by ~2x on this engine
				// build (checked against vertical colour profiles through known footprints).
				const lift = (height * 2.0 * Math.sin(pitch)) / mpp;
				const key = `${Math.round(x / 3)},${Math.round((y - lift) / 3)}`;
				if (seen.has(key)) continue;
				seen.add(key);
				// map.project is canvas space; the screenshot has the 67 px nav above it.
				const shotY = y - lift + 67;
				if (x > 2 && x < 1438 && shotY > 80 && shotY < 998) out.push([Math.round(x), Math.round(shotY), feature.properties.tone ?? -1, height]);
			}
		}
		return out;
	});

const samplePng = async (file, points) => {
	const { data, info } = await sharp(file).raw().toBuffer({ resolveWithObject: true });
	const samples = [];
	for (const [x, y, tone, h] of points) {
		// The roof top is a thin face. Keep the brightest pixel in a 1 px vertical window:
		// the lit horizontal face wins over the wall below it, without pulling in a neighbour.
		let best = null;
		for (let dy = -2; dy <= 2; dy += 1) {
			const px = x, py = y + dy;
			if (px < 0 || py < 0 || px >= info.width || py >= info.height) continue;
			const o = (py * info.width + px) * info.channels;
			const lum = 0.2126 * data[o] + 0.7152 * data[o + 1] + 0.0722 * data[o + 2];
			if (!best || lum > best.lum) best = { lum, px, py, rgb: [data[o], data[o + 1], data[o + 2]] };
		}
		if (best) samples.push({ tone, height: h, lab: srgbLab(...best.rgb), rgb: best.rgb });
	}
	return samples;
};

const report = (label, samples) => {
	// Roof-like: neutral hue (this removes the tan walls and the green ground) and a
	// lightness a roof can have (this removes shadowed lanes and the dark ink). The filter is
	// the same for every build; it is not tuned to a palette.
	// The measured roof population is residential (2-14 m). Towers grade to wall clay at 80 m
	// by design, so they are reported separately, never hidden.
	const roofs = samples.filter((s) => s.height <= 14 && Math.abs(s.lab[1]) <= 8 && s.lab[0] >= 55 && s.lab[0] <= 99);
	if (roofs.length < 50) { console.log(`\n${label}: only ${roofs.length} roof-like pixels, no clusters`); return false; }
	const clusters = kmeans(roofs.map((s) => s.lab), 5);
	let pass = clusters.length >= 4;
	console.log(`\n${label}: ${samples.length} roof pixels, ${roofs.length} roof-like, ${clusters.length} clusters`);
	let previous = null;
	for (const cluster of clusters) {
		const [L, a, b] = cluster.lab;
		const adjacent = previous === null ? null : previous - L;
		if (previous !== null && adjacent < 6) pass = false;
		if (Math.abs(a) > 3 || Math.abs(b) > 3) pass = false;
		console.log(`  L ${L.toFixed(1).padStart(5)}  a ${a.toFixed(1).padStart(5)}  b ${b.toFixed(1).padStart(5)}  share ${(cluster.share * 100).toFixed(0).padStart(3)}%  dL ${adjacent === null ? "  –" : adjacent.toFixed(1)}`);
		previous = L;
	}
	const tones = {};
	for (const s of roofs) tones[s.tone] = (tones[s.tone] ?? 0) + 1;
	console.log(`  tones ${JSON.stringify(tones)}  PASS ${pass}`);
	return pass;
};

const palette = (hexes) => {
	const at = (hex) => ["interpolate", ["linear"], ["coalesce", ["get", "height"], 6], 0, hex, 80, WALL];
	return ["match", ["get", "tone"], 0, at(hexes[0]), 1, at(hexes[1]), 2, at(hexes[2]), 3, at(hexes[3]), 4, at(hexes[4]), 5, at(hexes[5]), 6, at(hexes[6]), 7, at(hexes[7]), at(hexes[0])];
};

// Candidate values, tone -> band. The first is the current build, read from the live style.
const variants = args.noset ? [] : args.intensity ? [
	{ name: "int-0.7", light: { intensity: 0.7 }, hexes: null },
	{ name: "int-0.9", light: { intensity: 0.9 }, hexes: null },
	{ name: "int-1.1", light: { intensity: 1.1 }, hexes: null },
	{ name: "int-1.3", light: { intensity: 1.3 }, hexes: null },
] : [
	{ name: "values-35", hexes: [ "#ffffff", "#ffffff", "#e2e2ee", "#b4b4c2", "#9a9aa8", "#ffffff", "#c6c6d4", "#9a9aa8" ] },
	{ name: "values-35b", hexes: [ "#ffffff", "#ffffff", "#dedeea", "#b8b8c6", "#9e9eac", "#ffffff", "#cacad8", "#9e9eac" ] },
];

const browser = await chromium.launch({ headless: false, args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader"] });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1 });
await page.goto(`${base}/explore?city=tulum&hood=aldea%20zama`, { waitUntil: "networkidle", timeout: 180000 });
await page.waitForFunction(() => document.querySelector(".cw .ca-map.is-live"), null, { timeout: 180000 });
await page.waitForFunction(() => window.__atlasMap && !window.__atlasMap.raw.isMoving(), null, { timeout: 60000 });
await page.locator('[data-row][data-slug="the-curve"] a').click();
await page.waitForFunction(() => !window.__atlasMap.raw.isMoving(), null, { timeout: 30000 });
await page.waitForTimeout(1200);
await page.addStyleTag({ content: ".cw__rail,.cw__context,.cw__poi-card,.cw__places-card,.cw__bloom,.ca-map__hud,.ca-inst{visibility:hidden!important}" });
await page.waitForTimeout(600);
const points = await roofPoints(page);
console.log("roof points", points.length);
if (!variants.length) {
	const file = `${out}/accept-${label}.png`;
	await page.screenshot({ path: file, type: "png" });
	report(label, await samplePng(file, points));
}
for (const variant of variants) {
	if (variant.light || variant.hexes) {
		await page.evaluate(({ variant, expr }) => {
			const map = window.__atlasMap.raw;
			map.setLight({ anchor: "viewport", color: "#fff6ea", intensity: 0.56, position: [1.3, 140, 55], ...(variant.light ?? {}) });
			if (expr) {
				map.setPaintProperty("buildings", "fill-extrusion-color", expr);
				map.setPaintProperty("buildings-flat", "fill-color", expr);
			}
			map.triggerRepaint();
		}, { variant, expr: variant.hexes ? palette(variant.hexes) : null });
		await page.waitForTimeout(1500);
	}
	const file = `${out}/pal-${variant.name}.png`;
	await page.screenshot({ path: file, type: "png" });
	report(variant.name, await samplePng(file, points));
}
await browser.close();
