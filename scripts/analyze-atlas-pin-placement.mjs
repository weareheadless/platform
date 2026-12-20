#!/usr/bin/env node
/**
 * Does every listing pin land where its own published lat/lng says it does?
 *
 * Reads the frozen staging seed and the shipped world package, takes each Tulum listing's
 * published lat/lng through the package's own `worldAnchorFromLngLat`, converts the result
 * back to lat/lng, and compares it with the source coordinate in metres. The same anchor is
 * tested against the package's real coastline (`sea.json`) and its modelled region
 * (`sectors.json`): a pin whose source coordinate is on land must not be drawn in the sea.
 *
 * Proof for one defect only: the world's z axis is SOUTH (`sectors.json` coordinateFrame
 * axes.z), so a north-positive conversion mirrors every pin across the origin's latitude.
 *
 *   node scripts/analyze-atlas-pin-placement.mjs --world=front/public/_front/atlas-world-v4/<hash>
 *
 * Writes markdown + JSON beside the other W4 evidence. Read-only; no network.
 */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const ROOT = resolve(dirname(new URL(import.meta.url).pathname), "..");
const SEED = join(ROOT, "docs/evidence/atlas-website-readiness/w4/staging-seed/content-v2.json");
const OUT_DIR = join(ROOT, "docs/evidence/atlas-website-readiness/w4/pin-placement");

const arg = (name, fallback = null) => {
	const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
	return hit ? hit.slice(name.length + 3) : fallback;
};

const worldDir = resolve(ROOT, arg("world", "front/public/_front/atlas-world-v4/c81339e75688"));
const mod = await import(pathToFileURL(join(worldDir, "runtime.mjs")).href);
const anchors = mod.worldAnchorFromLngLat;
if (typeof anchors !== "function") throw new Error(`no worldAnchorFromLngLat export in ${worldDir}`);

const sectors = JSON.parse(readFileSync(join(worldDir, "sectors.json"), "utf8"));
const sea = JSON.parse(readFileSync(join(worldDir, "sea.json"), "utf8"));
const seed = JSON.parse(readFileSync(SEED, "utf8"));
const frame = sectors.coordinateFrame;
const [lon0, lat0] = frame.originLonLat;
const { m_lon, m_lat } = frame.mPerDeg;
const [xMin, zMin, xMax, zMax] = sectors.region;

const P = sea.positions;
const I = sea.indices;
function inSea(x, z) {
	for (let t = 0; t < I.length; t += 3) {
		const a = P[I[t]];
		const b = P[I[t + 1]];
		const c = P[I[t + 2]];
		const d = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1]);
		if (Math.abs(d) < 1e-9) continue;
		const u = ((b[1] - c[1]) * (x - c[0]) + (c[0] - b[0]) * (z - c[1])) / d;
		const v = ((c[1] - a[1]) * (x - c[0]) + (a[0] - c[0]) * (z - c[1])) / d;
		if (u >= -1e-9 && v >= -1e-9 && u + v <= 1 + 1e-9) return true;
	}
	return false;
}

// The frame's own contract: x east metres, z SOUTH metres. A published lat/lng is therefore
// x = (lng - lon0) * m_lon, z = -(lat - lat0) * m_lat.
const expectedAnchor = (lng, lat) => [(lng - lon0) * m_lon, -(lat - lat0) * m_lat];

const listings = seed.collections.listings.filter((l) => l.locale === "en" && l.data.town_slug === "tulum");
const rows = [];
for (const l of listings) {
	const lat = l.data.lat;
	const lng = l.data.lng;
	const has = Number.isFinite(lat) && Number.isFinite(lng);
	const anchor = has ? anchors(lng, lat, frame) : null;
	const want = has ? expectedAnchor(lng, lat) : null;
	// Frame-correct inverse: x east, z south, so northing is -z.
	const back = anchor ? { lng: lon0 + anchor[0] / m_lon, lat: lat0 - anchor[1] / m_lat } : null;
	// The defect metric: how far the drawn ground point is from the frame-correct one, in metres
	// (equivalently, the source coordinate against the drawn anchor converted back to lat/lng).
	const errorM = anchor ? Math.hypot(anchor[0] - want[0], anchor[1] - want[1]) : null;
	const seaNow = anchor ? inSea(anchor[0], anchor[1]) : null;
	const seaWant = want ? inSea(want[0], want[1]) : null;
	const insideNow = anchor ? anchor[0] >= xMin && anchor[0] <= xMax && anchor[1] >= zMin && anchor[1] <= zMax : null;
	const insideWant = want ? want[0] >= xMin && want[0] <= xMax && want[1] >= zMin && want[1] <= zMax : null;
	rows.push({
		slug: l.slug,
		title: l.data.title,
		lat,
		lng,
		latLngFinite: has,
		anchorNow: anchor ? anchor.map((v) => Math.round(v * 10) / 10) : null,
		anchorExpected: want ? want.map((v) => Math.round(v * 10) / 10) : null,
		backLngLat: back ? { lng: Math.round(back.lng * 1e7) / 1e7, lat: Math.round(back.lat * 1e7) / 1e7 } : null,
		errorM: errorM === null ? null : Math.round(errorM * 10) / 10,
		seaNow,
		seaExpected: seaWant,
		insideRegionNow: insideNow,
		insideRegionExpected: insideWant,
	});
}

const placed = rows.filter((r) => r.latLngFinite);
const seaNow = placed.filter((r) => r.seaNow).length;
const seaExpected = placed.filter((r) => r.seaExpected).length;
const maxError = placed.reduce((m, r) => Math.max(m, r.errorM ?? 0), 0);
const meanError = placed.reduce((s, r) => s + (r.errorM ?? 0), 0) / placed.length;
const errOver1km = placed.filter((r) => (r.errorM ?? 0) > 1000).length;

const md = [];
md.push("# Listing pin placement — proof table");
md.push("");
md.push(`World package: \`${worldDir.replace(ROOT + "/", "")}\``);
md.push(`Coordinate frame: origin \`[${lon0}, ${lat0}]\`, m/deg \`{ m_lon: ${m_lon}, m_lat: ${m_lat} }\`, axes \`x ${frame.axes.x} / y ${frame.axes.y} / z ${frame.axes.z}\``);
md.push(`Region: x ∈ [${xMin}, ${xMax}], z ∈ [${zMin}, ${zMax}]`);
md.push("");
md.push("`source lat/lng` is the listing's own published coordinate. `rendered lat/lng` is what the shipped");
md.push("package's `worldAnchorFromLngLat` produces for it, converted back to lat/lng under the frame's own");
md.push("axes (z south). `error` is the distance, in metres, between the rendered point and the source");
md.push("coordinate. No listing in the seed carries a precision field,");
md.push("so every placed listing reads `unknown (no field in seed)` — the UI shows the approximate-area");
md.push("label for exactly that reason. `in sea` triangulates the package's own `sea.json`; `in region`");
md.push("tests the drawn anchor against `sectors.json` region.");
md.push("");
md.push("| Listing | source lat | source lng | precision | rendered lat | rendered lng | error (m) | in sea | in region |");
md.push("| --- | --- | --- | --- | --- | --- | --- | --- | --- |");
for (const r of rows) {
	const f = (n, d = 7) => (n === null || n === undefined ? "—" : Number(n).toFixed(d));
	md.push(
		`| ${r.slug} | ${f(r.lat)} | ${f(r.lng)} | ${r.latLngFinite ? "unknown (no field in seed)" : "—"} | ${f(r.backLngLat?.lat)} | ${f(r.backLngLat?.lng)} | ${r.errorM === null ? "—" : r.errorM.toFixed(1)} | ${r.seaNow === null ? "—" : r.seaNow ? "YES" : "no"} | ${r.insideRegionNow === null ? "—" : r.insideRegionNow ? "yes" : "NO"} |`,
	);
}
md.push("");
md.push("## Summary");
md.push("");
md.push(`- Tulum listings in the seed: **${rows.length}** (${placed.length} with coordinates, ${rows.length - placed.length} without — no pin, no guess).`);
md.push(`- Pins drawn in the sea: **${seaNow}** now, **${seaExpected}** with the frame's z-south conversion.`);
md.push(`- Round-trip error: mean **${meanError.toFixed(1)} m**, max **${maxError.toFixed(1)} m**, over 1 km **${errOver1km}**.`);
md.push(`- Outside the modelled region: **${placed.filter((r) => !r.insideRegionNow).length}** now (source coordinates outside x/z region: ${placed.filter((r) => !r.insideRegionExpected).length}).`);
md.push("");

mkdirSync(OUT_DIR, { recursive: true });
writeFileSync(join(OUT_DIR, "table.md"), md.join("\n"));
writeFileSync(join(OUT_DIR, "table.json"), JSON.stringify({ worldDir: worldDir.replace(ROOT + "/", ""), frame, region: sectors.region, summary: { listings: rows.length, placed: placed.length, seaNow, seaExpected, meanErrorM: Math.round(meanError * 10) / 10, maxErrorM: maxError, over1km: errOver1km }, rows }, null, 1));
console.log(JSON.stringify({ worldDir: worldDir.replace(ROOT + "/", ""), listings: rows.length, placed: placed.length, seaNow, seaExpected, meanErrorM: Math.round(meanError * 10) / 10, maxErrorM: maxError, over1km: errOver1km }, null, 1));
