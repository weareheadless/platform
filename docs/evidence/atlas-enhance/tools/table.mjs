#!/usr/bin/env node
/**
 * The numbers table for every still: mean luma, clipped white, the hard-edge / ramp split that
 * true supersampling moves in opposite directions, and the roof band's L*.
 *
 *   node table.mjs [stillsDir]
 */
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
const sharp = createRequire("/home/admin/headless-platform/")("sharp");
const dir = process.argv[2] ?? "/home/admin/atlas-live-check/enhance/stills";

const LAB = (r, g, b) => {
	const f = (v) => {
		v /= 255;
		return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
	};
	const y = 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
	return y * 903.3 <= 8 ? y * 903.3 : 116 * Math.cbrt(y) - 16;
};

const stats = async (file) => {
	const { data, info } = await sharp(file).raw().toBuffer({ resolveWithObject: true });
	const { width, height, channels } = info;
	const TOP = 70;
	const n = width * (height - TOP);
	const lum = new Float32Array(width * height);
	for (let i = 0, p = 0; i < data.length; i += channels, p++) lum[p] = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
	let sum = 0, clipped = 0, near = 0;
	for (let y = TOP; y < height; y++) for (let x = 0; x < width; x++) {
		const p = y * width + x;
		sum += lum[p];
		if (lum[p] >= 250) near++;
		const o = p * channels;
		if (data[o] >= 254 && data[o + 1] >= 254 && data[o + 2] >= 254) clipped++;
	}
	let hard = 0, ramp = 0, edges = 0;
	for (let y = TOP + 1; y < height - 1; y++) for (let x = 1; x < width - 1; x++) {
		const p = y * width + x;
		const g = Math.max(Math.abs(lum[p + 1] - lum[p - 1]), Math.abs(lum[p + width] - lum[p - width]));
		if (g > 30) hard++;
		else if (g > 4) ramp++;
		edges++;
	}
	const ls = [];
	for (let i = 0, p = 0; i < data.length; i += channels, p++) {
		const r = data[i], g = data[i + 1], b = data[i + 2];
		if (Math.max(r, g, b) - Math.min(r, g, b) > 12 || lum[p] < 210) continue;
		ls.push(LAB(r, g, b));
	}
	ls.sort((a, b) => a - b);
	const q = (f) => (ls.length ? +ls[Math.floor(ls.length * f)].toFixed(1) : null);
	return {
		mean: +(sum / n).toFixed(2),
		clip: +((clipped / n) * 100).toFixed(3),
		near: +((near / n) * 100).toFixed(2),
		hard: +((hard / edges) * 100).toFixed(2),
		ramp: +((ramp / edges) * 100).toFixed(2),
		p50: q(0.5),
		p99: q(0.99),
	};
};

for (const viewport of ["desktop", "phone"]) {
	console.log(`\n### ${viewport}\n`);
	console.log("| pose | state | mean luma | clipped 254+ % | near-white 250+ % | hard-edge % | ramp % | roof L* p50 | roof L* p99 |");
	console.log("| --- | --- | --- | --- | --- | --- | --- | --- | --- |");
	for (const pose of ["z15", "z16.3", "z17.5"]) {
		for (const state of ["none", "ss", "bloom", "grain", "all"]) {
			const file = `${dir}/${viewport}-${pose}-${state}.png`;
			if (!existsSync(file)) continue;
			const s = await stats(file);
			console.log(`| ${pose} | ${state} | ${s.mean} | ${s.clip} | ${s.near} | ${s.hard} | ${s.ramp} | ${s.p50} | ${s.p99} |`);
		}
	}
}
