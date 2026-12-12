#!/usr/bin/env node
/**
 * The ramp from dusk to night, measured as the largest per-channel material change between
 * consecutive degrees, against the landscape day's own largest step over the same range.
 *
 *   node scripts/measure-warm-night-ramp.mjs
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { clockPalette } from "../front/src/designs/atlas/lib/clock.mjs";

const out = "/home/admin/hp-atlas-living-light/docs/evidence/atlas-first-light/warm-night";
mkdirSync(out, { recursive: true });
const flatten = (value, path = "", result = {}) => {
	if (typeof value === "number") result[path] = value;
	else if (typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value)) {
		const n = parseInt(value.slice(1), 16);
		result[`${path}.r`] = ((n >> 16) & 255) / 255;
		result[`${path}.g`] = ((n >> 8) & 255) / 255;
		result[`${path}.b`] = (n & 255) / 255;
	} else if (Array.isArray(value)) value.forEach((v, i) => flatten(v, `${path}[${i}]`, result));
	else if (value && typeof value === "object") for (const [k, v] of Object.entries(value)) flatten(v, path ? `${path}.${k}` : k, result);
	return result;
};
const material = (elevation, day) => {
	const palette = clockPalette(elevation, { day });
	const { at, name, elevation: _elevation, night, windows, ...rest } = palette;
	return flatten(rest);
};
const sweep = (day, from, to) => {
	const rows = [];
	let biggest = { from, delta: 0, field: "" };
	for (let e = from; e < to; e += 1) {
		const a = material(e, day);
		const b = material(e + 1, day);
		let delta = 0, field = "";
		for (const key of Object.keys(a)) {
			const d = Math.abs((b[key] ?? 0) - (a[key] ?? 0));
			if (d > delta) { delta = d; field = key; }
		}
		const row = { from: e, to: e + 1, delta: +delta.toFixed(5), field };
		rows.push(row);
		if (delta > biggest.delta) biggest = row;
	}
	return { rows, biggest };
};
const sunny = sweep("sunny", -40, 30);
const landscape = sweep("landscape", -40, 30);
const duskNight = sunny.rows.filter((r) => r.from >= -20 && r.to <= 5);
const landscapeDuskNight = landscape.rows.filter((r) => r.from >= -20 && r.to <= 5);
const biggest = (rows) => rows.reduce((best, row) => (row.delta > best.delta ? row : best), { delta: 0 });
const result = {
	when: new Date().toISOString(),
	method: "largest per-channel material change between consecutive 1-degree samples; `at`, `name`, `elevation`, `night` and `windows` excluded",
	sunny: { biggest: sunny.biggest, duskNightBiggest: biggest(duskNight), rows: sunny.rows },
	landscape: { biggest: landscape.biggest, duskNightBiggest: biggest(landscapeDuskNight), rows: landscape.rows },
	pass: biggest(duskNight).delta <= Math.max(landscape.biggest.delta, biggest(landscapeDuskNight).delta),
};
writeFileSync(`${out}/ramp.json`, `${JSON.stringify(result, null, 2)}\n`);
console.log(JSON.stringify({ sunny: { biggest: sunny.biggest, duskNight: result.sunny.duskNightBiggest }, landscape: { biggest: landscape.biggest, duskNight: result.landscape.duskNightBiggest }, pass: result.pass }, null, 1));
