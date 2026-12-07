/**
 * Pixel diff for the before/after captures: same dimensions required, then a per-pixel
 * comparison. Writes one diff PNG per pair (differing pixels red over a pale copy) and a JSON
 * report with the differing pixel count and the maximum channel difference.
 *
 *   node /home/admin/hp-atlas/scripts/pixel-diff.mjs <beforeDir> <afterDir> <diffDir>
 */
import { createRequire } from "node:module";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";

const sharp = createRequire("/home/admin/headless-platform/")("sharp");
const before = process.argv[2] ?? "/home/admin/hp-atlas/shots/before";
const after = process.argv[3] ?? "/home/admin/hp-atlas/shots/after";
const out = process.argv[4] ?? "/home/admin/hp-atlas/shots/diff";
mkdirSync(out, { recursive: true });

const files = readdirSync(before).filter((file) => file.endsWith(".png")).sort();
// The map canvas is recorded by visual-capture; a pixel inside it is not compared.
const regionsFile = [`${after}/map-regions.json`, `${before}/map-regions.json`].find((file) => existsSync(file));
const regions = regionsFile ? JSON.parse(readFileSync(regionsFile, "utf8")) : {};
const rows = [];
for (const file of files) {
	const a = `${before}/${file}`;
	const b = `${after}/${file}`;
	if (!existsSync(b)) {
		rows.push({ file, missing: true });
		continue;
	}
	const left = await sharp(a).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
	const right = await sharp(b).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
	const sameSize = left.info.width === right.info.width && left.info.height === right.info.height;
	if (!sameSize) {
		rows.push({ file, size: `${left.info.width}x${left.info.height} vs ${right.info.width}x${right.info.height}` });
		continue;
	}
	const { width, height, channels } = left.info;
	const pixels = width * height;
	// Mask the map canvas (plus a 2px edge for antialiasing), so the comparison is the CSS.
	const mask = new Uint8Array(pixels);
	let masked = 0;
	for (const region of regions[file] ?? []) {
		const x0 = Math.max(0, region.x - 2);
		const y0 = Math.max(0, region.y - 2);
		const x1 = Math.min(width, region.x + region.w + 2);
		const y1 = Math.min(height, region.y + region.h + 2);
		for (let y = y0; y < y1; y += 1) for (let x = x0; x < x1; x += 1) mask[y * width + x] = 1;
	}
	for (let i = 0; i < pixels; i += 1) if (mask[i]) masked += 1;
	const diff = Buffer.alloc(pixels * 3);
	let differing = 0;
	let max = 0;
	for (let i = 0; i < pixels; i += 1) {
		const o = i * channels;
		const t = i * 3;
		if (mask[i]) {
			// The live map: shown pale, never counted.
			diff[t] = Math.round(left.data[o] * 0.25 + 255 * 0.75);
			diff[t + 1] = Math.round(left.data[o + 1] * 0.25 + 255 * 0.75);
			diff[t + 2] = Math.round(left.data[o + 2] * 0.25 + 255 * 0.75);
			continue;
		}
		const dr = Math.abs(left.data[o] - right.data[o]);
		const dg = Math.abs(left.data[o + 1] - right.data[o + 1]);
		const db = Math.abs(left.data[o + 2] - right.data[o + 2]);
		const delta = Math.max(dr, dg, db);
		if (delta > 0) differing += 1;
		if (delta > max) max = delta;
		// A pale copy of the before image, with differing pixels in red.
		diff[t] = delta > 0 ? 217 : Math.round(left.data[o] * 0.25 + 255 * 0.75);
		diff[t + 1] = delta > 0 ? 60 : Math.round(left.data[o + 1] * 0.25 + 255 * 0.75);
		diff[t + 2] = delta > 0 ? 40 : Math.round(left.data[o + 2] * 0.25 + 255 * 0.75);
	}
	const diffFile = `${out}/${file}`;
	await sharp(diff, { raw: { width, height, channels: 3 } }).png().toFile(diffFile);
	rows.push({ file, pixels, masked, differing, pct: Math.round((differing / pixels) * 100000) / 1000, max, diff: diffFile });
	console.log(`${file.padEnd(30)} differing ${differing} (${((differing / pixels) * 100).toFixed(3)}%) max ${max} · map ${((masked / pixels) * 100).toFixed(1)}% masked`);
}
writeFileSync(`${out}/diff.json`, JSON.stringify(rows, null, 1));
const failures = rows.filter((row) => row.missing || row.size || row.differing > 0);
console.log(`\n${rows.length} pairs, ${failures.length} with differences`);
process.exit(failures.length ? 1 : 0);
