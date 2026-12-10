#!/usr/bin/env node
/**
 * Town patchiness, measured as the colour of a *block*, not of a pixel.
 *
 * At the city landing a house is about one pixel, so a per-pixel census is dominated by
 * antialiasing and by the ground between roofs; it cannot tell a town painted in blocks from a
 * town of roofs. This reads the same landing frame at 24 x 24 px cells — a block of houses —
 * and reports the median roof-ish colour of each cell. If whole cells share one roof family,
 * a few cell colours hold the town; if each house has its own value, the cell medians spread.
 *
 *   node scripts/measure-atlas-patches.mjs
 *
 * Reads the two landing captures written by `measure-atlas-roofs.mjs` and writes
 * `docs/evidence/atlas-roofs-living/patches.json`.
 */
import { createRequire } from "node:module";
import { writeFileSync } from "node:fs";

const sharp = createRequire("/home/admin/headless-platform/")("sharp");
const dir = "/home/admin/hp-atlas-living/docs/evidence/atlas-roofs-living";
const RECT = { left: 60, top: 180, width: 1040, height: 720 }; // the town, clear of the sea and the HUD
const CELL = 24;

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
const labToRgb = (lab) => {
	const [L, a, b] = lab;
	const fy = (L + 16) / 116;
	const fx = fy + a / 500;
	const fz = fy - b / 200;
	const inv = (f) => (f ** 3 > 0.008856 ? f ** 3 : (f - 16 / 116) / 7.787);
	const X = 0.95047 * inv(fx);
	const Y = inv(fy);
	const Z = 1.08883 * inv(fz);
	const r = 3.2406 * X - 1.5372 * Y - 0.4986 * Z;
	const g = -0.9689 * X + 1.8758 * Y + 0.0415 * Z;
	const bl = 0.0557 * X - 0.204 * Y + 1.057 * Z;
	const enc = (v) => Math.round(255 * Math.max(0, Math.min(1, v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055)));
	return [enc(r), enc(g), enc(bl)];
};
// The same roof-like rule as the pixel measure: neutral, in the roofs' lightness band.
const roofLike = (lab) => Math.abs(lab[1]) <= 7 && Math.abs(lab[2]) <= 8 && lab[0] >= 45 && lab[0] <= 90;
const swatch = (rgb) => `${rgb[0] >> 3}:${rgb[1] >> 3}:${rgb[2] >> 3}`;
const median = (values) => values.slice().sort((x, y) => x - y)[Math.floor(values.length / 2)];

const measure = async (file) => {
	const { data, info } = await sharp(file).raw().toBuffer({ resolveWithObject: true });
	const cells = [];
	for (let y = RECT.top; y + CELL <= RECT.top + RECT.height; y += CELL) {
		for (let x = RECT.left; x + CELL <= RECT.left + RECT.width; x += CELL) {
			const labs = [];
			for (let dy = 0; dy < CELL; dy += 1) {
				for (let dx = 0; dx < CELL; dx += 1) {
					const o = ((y + dy) * info.width + x + dx) * info.channels;
					const lab = srgbLab([data[o], data[o + 1], data[o + 2]]);
					if (roofLike(lab)) labs.push(lab);
				}
			}
			if (labs.length < 60) continue; // a cell of roofs must be mostly built
			const cellLab = [0, 1, 2].map((i) => median(labs.map((lab) => lab[i])));
			cells.push({ L: cellLab[0], a: cellLab[1], b: cellLab[2], share: labs.length / (CELL * CELL) });
		}
	}
	const counts = {};
	for (const cell of cells) counts[swatch(labToRgb([cell.L, cell.a, cell.b]))] = (counts[swatch(labToRgb([cell.L, cell.a, cell.b]))] ?? 0) + 1;
	const ranked = Object.entries(counts).sort((a, b) => b[1] - a[1]);
	const Ls = cells.map((cell) => cell.L).sort((x, y) => x - y);
	return {
		cells: cells.length,
		cellPixels: `${CELL}x${CELL}`,
		rect: RECT,
		topCellSwatch: ranked[0]?.[0] ?? null,
		topCellShare: ranked[0] ? +(ranked[0][1] / cells.length).toFixed(3) : null,
		cellColours: ranked.length,
		Lp10: Ls[Math.floor(Ls.length * 0.1)]?.toFixed(1) ?? null,
		Lp50: Ls[Math.floor(Ls.length * 0.5)]?.toFixed(1) ?? null,
		Lp90: Ls[Math.floor(Ls.length * 0.9)]?.toFixed(1) ?? null,
	};
};

const result = {
	control: await measure(`${dir}/raw-control/city.png`),
	round: await measure(`${dir}/raw-round/city.png`),
};
writeFileSync(`${dir}/patches.json`, `${JSON.stringify(result, null, "\t")}\n`);
console.log(JSON.stringify(result, null, 2));
