#!/usr/bin/env node
/**
 * The pixel measurement for the looks round, the same one the last round used: same camera,
 * same frame, map pixels only (the captures' `-map.png` shots have every overlay hidden).
 *
 * Reports mean per-channel absolute delta, the share of pixels whose largest channel delta is
 * over 12 and over 32 levels, and the mean luminance delta (look minus control). Writes a JSON
 * report and one red-over-pale diff PNG per pair.
 *
 *   node scripts/atlas-looks-diff.mjs <controlDir> <lookDir> <outDir>
 */
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync } from "node:fs";
const sharp = createRequire("/home/admin/headless-platform/")("sharp");

const control = process.argv[2] ?? "/home/admin/.cache/opencode-tmp/atlas-looks/raw-control";
const look = process.argv[3] ?? "/home/admin/.cache/opencode-tmp/atlas-looks/raw-c";
const out = process.argv[4] ?? "/home/admin/hp-atlas-living/docs/evidence/atlas-looks";
mkdirSync(out, { recursive: true });

const pairs = [
	["city", `${control}/city-control-bcam-map.png`, `${look}/city-c-map.png`],
	["area", `${control}/area-control-map.png`, `${look}/area-c-map.png`],
	["home", `${control}/home-control-map.png`, `${look}/home-c-map.png`],
];

const rows = [];
for (const [name, before, after] of pairs) {
	const a = await sharp(before).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
	const b = await sharp(after).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
	if (a.info.width !== b.info.width || a.info.height !== b.info.height) {
		rows.push({ name, size: `${a.info.width}x${a.info.height} vs ${b.info.width}x${b.info.height}` });
		continue;
	}
	const { width, height, channels } = a.info;
	// The nav is not map; start at the canvas top. The `-map` shots have no overlays.
	const y0 = 67;
	const region = (width * (height - y0));
	const sums = [0, 0, 0];
	let over12 = 0, over32 = 0, lumSum = 0;
	const diff = Buffer.alloc(width * height * 3);
	for (let y = 0; y < height; y += 1) {
		for (let x = 0; x < width; x += 1) {
			const i = y * width + x;
			const o = i * channels;
			const dr = Math.abs(a.data[o] - b.data[o]);
			const dg = Math.abs(a.data[o + 1] - b.data[o + 1]);
			const db = Math.abs(a.data[o + 2] - b.data[o + 2]);
			if (y >= y0) {
				sums[0] += dr; sums[1] += dg; sums[2] += db;
				const max = Math.max(dr, dg, db);
				if (max > 12) over12 += 1;
				if (max > 32) over32 += 1;
				const la = 0.2126 * a.data[o] + 0.7152 * a.data[o + 1] + 0.0722 * a.data[o + 2];
				const lb = 0.2126 * b.data[o] + 0.7152 * b.data[o + 1] + 0.0722 * b.data[o + 2];
				lumSum += lb - la;
			}
			const t = i * 3;
			diff[t] = Math.max(dr, dg, db) > 12 ? 208 : Math.round((a.data[o] + b.data[o]) / 2 * 0.35 + 255 * 0.65);
			diff[t + 1] = Math.max(dr, dg, db) > 12 ? 54 : Math.round((a.data[o + 1] + b.data[o + 1]) / 2 * 0.35 + 255 * 0.65);
			diff[t + 2] = Math.max(dr, dg, db) > 12 ? 40 : Math.round((a.data[o + 2] + b.data[o + 2]) / 2 * 0.35 + 255 * 0.65);
		}
	}
	const row = {
		name,
		width,
		height,
		meanDelta: [sums[0] / region, sums[1] / region, sums[2] / region].map((v) => +v.toFixed(2)),
		meanDeltaAll: +((sums[0] + sums[1] + sums[2]) / (region * 3)).toFixed(2),
		over12: +((over12 / region) * 100).toFixed(2),
		over32: +((over32 / region) * 100).toFixed(2),
		meanLuminanceDelta: +(lumSum / region).toFixed(2),
	};
	rows.push(row);
	await sharp(diff, { raw: { width, height, channels: 3 } }).png().toFile(`${out}/diff-${name}.png`);
	console.log(`${name.padEnd(5)} mean dRGB ${row.meanDelta.join(" / ")} (all ${row.meanDeltaAll})  >12 ${row.over12}%  >32 ${row.over32}%  dLum ${row.meanLuminanceDelta}`);
}
writeFileSync(`${out}/diff.json`, JSON.stringify(rows, null, 1));
