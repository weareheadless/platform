#!/usr/bin/env node
/**
 * Recompute the warm-night numbers from the saved stills and the before masks, so the area
 * (900 px) and the z16.3 crop (833 px) are measured on their own pixels. Writes the two metrics
 * files and one comparison summary.
 *
 *   node scripts/measure-warm-night.mjs
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const dir = "/home/admin/hp-atlas-living-light/docs/evidence/atlas-first-light/warm-night";
const masks = JSON.parse(readFileSync(`${dir}/masks.json`, "utf8"));
const readRgb = (path) => execFileSync("convert", [path, "-depth", "8", "rgb:-"], { maxBuffer: 96 * 1024 * 1024 });
const linear = (v) => {
	const c = v / 255;
	return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const lab = (r, g, b) => {
	const R = linear(r), G = linear(g), B = linear(b);
	let x = (R * 0.4124 + G * 0.3576 + B * 0.1805) / 0.95047;
	let y = R * 0.2126 + G * 0.7152 + B * 0.0722;
	let z = (R * 0.0193 + G * 0.1192 + B * 0.9505) / 1.08883;
	const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
	x = f(x); y = f(y); z = f(z);
	const L = 116 * y - 16;
	const a = 500 * (x - y);
	const bb = 200 * (y - z);
	return { L, a, b: bb, C: Math.hypot(a, bb), H: ((Math.atan2(bb, a) * 180) / Math.PI + 360) % 360 };
};
const hueMean = (rows) => {
	let sx = 0, sy = 0, n = 0;
	for (const row of rows) {
		if (row.C < 4) continue;
		const r = (row.H * Math.PI) / 180;
		sx += Math.cos(r); sy += Math.sin(r); n += 1;
	}
	if (!n) return null;
	return +(((Math.atan2(sy, sx) * 180) / Math.PI + 360) % 360).toFixed(1);
};
const pct = (sorted, q) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * q)))];
function stats(path, points) {
	const raw = readRgb(path);
	const width = 1440;
	const height = Math.floor(raw.length / (3 * width));
	const rows = [];
	for (const [x, y] of points) {
		if (y >= height) continue;
		const i = (y * width + x) * 3;
		rows.push(lab(raw[i], raw[i + 1], raw[i + 2]));
	}
	if (!rows.length) return null;
	const l = rows.map((r) => r.L).sort((a, b) => a - b);
	const c = rows.map((r) => r.C);
	const warm = rows.filter((r) => r.H >= 0 && r.H <= 80).length / rows.length;
	const glow = rows.filter((r) => r.H >= 20 && r.H <= 75 && r.C >= 15 && r.L >= 50).length / rows.length;
	return {
		n: rows.length,
		lumaMean: +(rows.reduce((s, r) => s + r.L, 0) / rows.length).toFixed(2),
		lumaP50: +pct(l, 0.5).toFixed(2),
		lumaP95: +pct(l, 0.95).toFixed(2),
		chromaMean: +(c.reduce((s, v) => s + v, 0) / rows.length).toFixed(2),
		hueMean: hueMean(rows),
		warmShare: +(warm * 100).toFixed(1),
		glowShare: +(glow * 100).toFixed(1),
		under20: +((rows.filter((r) => r.L < 20).length / rows.length) * 100).toFixed(1),
		under30: +((rows.filter((r) => r.L < 30).length / rows.length) * 100).toFixed(1),
	};
}
for (const tag of ["before", "after"]) {
	const file = `${dir}/metrics-${tag}.json`;
	const data = JSON.parse(readFileSync(file, "utf8"));
	for (const frame of data.frames) {
		const mask = masks[frame.case]?.[frame.pose];
		if (!mask) continue;
		frame.metrics = { land: stats(`${dir}/${frame.file}`, mask.land), water: stats(`${dir}/${frame.file}`, mask.water) };
		frame.mask = { land: mask.land.length, water: mask.water.length };
	}
	writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
}
const before = JSON.parse(readFileSync(`${dir}/metrics-before.json`, "utf8"));
const after = JSON.parse(readFileSync(`${dir}/metrics-after.json`, "utf8"));
const byKey = (data) => Object.fromEntries(data.frames.map((f) => [`${f.case}/${f.pose}`, f.metrics.land]));
const b = byKey(before), a = byKey(after);
const rows = Object.keys(b).map((key) => ({ key, before: b[key], after: a[key] }));
writeFileSync(`${dir}/summary.json`, `${JSON.stringify({ when: new Date().toISOString(), rows }, null, 2)}\n`);
for (const row of rows) console.log(row.key, JSON.stringify({ before: row.before, after: row.after }));
