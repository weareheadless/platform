#!/usr/bin/env node
/**
 * The sunny day's sea numbers, measured on the turquoise water itself.
 *
 * The map query cannot see the sea at z16.3 (the sea is a screen pass over the background), so
 * the sea mask is taken from the before frame's own turquoise pixels in the top band. The same
 * pixels are then sampled in the after frame. This replaces the `sea` block in `metrics.json`.
 *
 *   node scripts/measure-sunny-sea.mjs
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const dir = "/home/admin/hp-atlas-living-light/docs/evidence/atlas-first-light/sunny-day";
const metrics = JSON.parse(readFileSync(`${dir}/metrics.json`, "utf8"));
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
function seaMask(path) {
	const raw = readRgb(path);
	const width = 1440;
	const height = Math.floor(raw.length / (3 * width));
	const mask = [];
	for (let y = 0; y < Math.floor(height * 0.30); y += 3) {
		for (let x = 0; x < width; x += 3) {
			const i = (y * width + x) * 3;
			const c = lab(raw[i], raw[i + 1], raw[i + 2]);
			if (c.H >= 170 && c.H <= 230 && c.C >= 12 && c.L >= 25 && c.L <= 90) mask.push([x, y]);
		}
	}
	return mask;
}
function stats(path, mask) {
	const raw = readRgb(path);
	const width = 1440;
	const rows = mask.map(([x, y]) => {
		const i = (y * width + x) * 3;
		return lab(raw[i], raw[i + 1], raw[i + 2]);
	});
	if (!rows.length) return null;
	const l = rows.map((r) => r.L).sort((a, b) => a - b);
	return {
		n: rows.length,
		lumaMean: +(rows.reduce((s, r) => s + r.L, 0) / rows.length).toFixed(2),
		lumaP50: +pct(l, 0.5).toFixed(2),
		lumaP95: +pct(l, 0.95).toFixed(2),
		chromaMean: +(rows.reduce((s, r) => s + r.C, 0) / rows.length).toFixed(2),
		hueMean: hueMean(rows),
		under30: +((rows.filter((r) => r.L < 30).length / rows.length) * 100).toFixed(1),
		under20: +((rows.filter((r) => r.L < 20).length / rows.length) * 100).toFixed(1),
		turquoise: +((rows.filter((r) => r.H >= 180 && r.H <= 200).length / rows.length) * 100).toFixed(1),
	};
}
for (const frame of metrics.frames) {
	if (frame.pose === "area") {
		frame.before.sea = null;
		frame.after.sea = null;
		frame.mask.sea = 0;
		continue;
	}
	const beforePath = `${dir}/${frame.fileBefore}`;
	const mask = seaMask(beforePath);
	frame.before.sea = stats(beforePath, mask);
	frame.after.sea = stats(`${dir}/${frame.fileAfter}`, mask);
	frame.mask.sea = mask.length;
	frame.seaMask = "before-frame turquoise (H 170-230, C>=12, top 30%)";
	console.log(frame.time, frame.pose, JSON.stringify({ before: frame.before.sea, after: frame.after.sea }));
}
metrics.seaMethod = "Sea mask from the before frame's turquoise pixels in the top 30% (LCh H 170-230, C>=12, L 25-90); the same pixels are sampled in the after frame. The map query cannot see the z16.3 sea because it is a screen pass over the background.";
writeFileSync(`${dir}/metrics.json`, `${JSON.stringify(metrics, null, 2)}\n`);
