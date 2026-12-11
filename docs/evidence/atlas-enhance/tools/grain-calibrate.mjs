#!/usr/bin/env node
/**
 * Grain calibration, off the map: a flat field with the grain layer over it, measured. The
 * point is the number the brief asks for — 3-5% modulation — with the mean left where it was.
 *
 *   node grain-calibrate.mjs
 */
import { createRequire } from "node:module";
const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const sharp = createRequire("/home/admin/headless-platform/")("sharp");

const GRAIN = (opts) => `data:image/svg+xml,${encodeURIComponent(
	`<svg xmlns='http://www.w3.org/2000/svg' width='160' height='160'><filter id='n' color-interpolation-filters='${opts.space}'><feTurbulence type='fractalNoise' baseFrequency='${opts.freq}' numOctaves='${opts.oct}' stitchTiles='stitch'/><feColorMatrix type='matrix' values='0.33 0.33 0.33 0 0 0.33 0.33 0.33 0 0 0.33 0.33 0.33 0 0 0 0 0 0 1'/>${opts.slope ? `<feComponentTransfer><feFuncR type='linear' slope='${opts.slope}' intercept='${0.5 - 0.5 * opts.slope}'/><feFuncG type='linear' slope='${opts.slope}' intercept='${0.5 - 0.5 * opts.slope}'/><feFuncB type='linear' slope='${opts.slope}' intercept='${0.5 - 0.5 * opts.slope}'/></feComponentTransfer>` : ""}</filter><rect width='160' height='160' filter='url(#n)'/></svg>`,
)}`;

const variants = [
	{ name: "linear-noslope", space: "linearRGB", freq: 0.82, oct: 3, slope: 0 },
	{ name: "srgb-noslope", space: "sRGB", freq: 0.82, oct: 3, slope: 0 },
	{ name: "srgb-2.0", space: "sRGB", freq: 0.82, oct: 3, slope: 2.0 },
	{ name: "srgb-3.0", space: "sRGB", freq: 0.82, oct: 3, slope: 3.0 },
	{ name: "srgb-4.0", space: "sRGB", freq: 0.82, oct: 3, slope: 4.0 },
	{ name: "srgb-3.0-coarse", space: "sRGB", freq: 0.62, oct: 4, slope: 3.0 },
];

const browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] });
const page = await browser.newPage({ viewport: { width: 640, height: 480 } });
const rows = [];
for (const v of variants) {
	for (const base of ["#f6f1e7", "#8a8a8a"]) {
		await page.setContent(`<body style="margin:0;background:${base}">
			<div style="position:fixed;inset:0;background-image:url('${GRAIN(v)}');background-repeat:repeat;background-size:160px 160px;mix-blend-mode:overlay;opacity:1"></div>
		</body>`);
		const buf = await page.screenshot({ clip: { x: 100, y: 100, width: 400, height: 300 } });
		const { data, info } = await sharp(buf).raw().toBuffer({ resolveWithObject: true });
		let s = 0;
		const lum = new Float32Array(info.width * info.height);
		for (let i = 0, p = 0; i < data.length; i += info.channels, p++) {
			lum[p] = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
			s += lum[p];
		}
		const n = lum.length;
		const mean = s / n;
		let ss = 0;
		for (let i = 0; i < n; i++) ss += (lum[i] - mean) ** 2;
		const sd = Math.sqrt(ss / n);
		rows.push({ variant: v.name, base, mean: +mean.toFixed(2), std: +sd.toFixed(2), modulationPct: +((sd / 255) * 100).toFixed(2) });
		console.log(`${v.name.padEnd(18)} ${base} mean ${mean.toFixed(2)} std ${sd.toFixed(2)} = ${((sd / 255) * 100).toFixed(2)}% of full scale`);
	}
}
// baseline (no grain) for the mean comparison
for (const base of ["#f6f1e7", "#8a8a8a"]) {
	await page.setContent(`<body style="margin:0;background:${base}"></body>`);
	const buf = await page.screenshot({ clip: { x: 100, y: 100, width: 400, height: 300 } });
	const { data, info } = await sharp(buf).raw().toBuffer({ resolveWithObject: true });
	let s = 0;
	for (let i = 0; i < data.length; i += info.channels) s += 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
	console.log(`baseline ${base} mean ${(s / (info.width * info.height)).toFixed(2)}`);
}
await browser.close();
