#!/usr/bin/env node
/**
 * Contact sheets for docs/evidence/atlas-enhance, built from the captured stills.
 *
 *   node build-sheets.mjs [stillsDir] [outDir]
 *
 * Rows are the camera, columns are the state, in the same order every time:
 * none · ss · bloom · grain · all. Nothing is sharpened, tinted or scaled unevenly: a state is
 * judged against its neighbours in the same row or not at all.
 */
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
const sharp = createRequire("/home/admin/headless-platform/")("sharp");

const src = process.argv[2] ?? "/home/admin/atlas-live-check/enhance";
const out = process.argv[3] ?? new URL("./sheets", import.meta.url).pathname;
mkdirSync(out, { recursive: true });

const STATES = ["none", "ss", "bloom", "grain", "all"];
const ZOOMS = [["z15", "z15 · wide area"], ["z16.3", "z16.3 · close pass"], ["z17.5", "z17.5 · roof detail"]];

const header = (w, title, sub) =>
	sharp(Buffer.from(`<svg width="${w}" height="46" xmlns="http://www.w3.org/2000/svg">
		<rect width="100%" height="46" fill="#f4f1ea"/>
		<text x="14" y="22" font-family="DejaVu Sans" font-size="15" fill="#1c1c1a">${title}</text>
		<text x="14" y="38" font-family="DejaVu Sans" font-size="11" fill="#6b6b64">${sub}</text>
	</svg>`)).png().toBuffer();

const cell = async (file, w, h) => sharp(file).resize(w, h, { fit: "cover", position: "centre" }).toBuffer();

const sheet = async (label, viewport, cellW, cellH) => {
	const pad = 6;
	const left = 150;
	const head = 46;
	const colHead = 26;
	const width = left + STATES.length * (cellW + pad);
	const height = head + colHead + ZOOMS.length * (cellH + pad);
	const parts = [{ input: await header(width, `${label} — one camera, five states`, "left to right: none · ss (2x supersample) · bloom · grain · all three. Same pose, same tiles, same label set."), left: 0, top: 0 }];
	for (const [i, state] of STATES.entries()) {
		parts.push({
			input: await sharp(Buffer.from(`<svg width="${cellW}" height="${colHead}" xmlns="http://www.w3.org/2000/svg"><rect width="100%" height="100%" fill="#f4f1ea"/><text x="6" y="18" font-family="DejaVu Sans Mono" font-size="12" fill="#1c1c1a">${state.toUpperCase()}</text></svg>`)).png().toBuffer(),
			left: left + i * (cellW + pad),
			top: head,
		});
	}
	for (const [row, [zoom, note]] of ZOOMS.entries()) {
		const top = head + colHead + row * (cellH + pad);
		parts.push({
			input: await sharp(Buffer.from(`<svg width="${left}" height="${cellH}" xmlns="http://www.w3.org/2000/svg"><rect width="100%" height="100%" fill="#f4f1ea"/><text x="10" y="${cellH / 2 - 4}" font-family="DejaVu Sans" font-size="13" fill="#1c1c1a">${note}</text><text x="10" y="${cellH / 2 + 14}" font-family="DejaVu Sans Mono" font-size="10" fill="#6b6b64">${viewport}</text></svg>`)).png().toBuffer(),
			left: 0,
			top,
		});
		for (const [i, state] of STATES.entries()) {
			const file = `${src}/stills/${viewport}-${zoom}-${state}.png`;
			parts.push({ input: await cell(file, cellW, cellH), left: left + i * (cellW + pad), top });
		}
	}
	await sharp({ create: { width, height, channels: 3, background: "#f4f1ea" } }).composite(parts).jpeg({ quality: 88 }).toFile(`${out}/states-${viewport}.jpg`);
	console.log(`${out}/states-${viewport}.jpg`);
};

await sheet("Desktop 1440x900", "desktop", 540, 337);
await sheet("Phone 390x700 (clipped)", "phone", 292, 524);

// The 1:1 crop pairs, stacked by region, so a lever is judged at native scale.
for (const region of ["roofs", "edge"]) {
	const rows = ["ss", "bloom", "grain", "all"];
	const files = rows.map((lever) => ({ lever, file: `${src}/crops/${region}-${lever}.png` }));
	const metas = await Promise.all(files.map(async (row) => ({ ...row, meta: await sharp(row.file).metadata() })));
	const w = Math.max(...metas.map((m) => m.meta.width));
	const h = metas.reduce((sum, m) => sum + m.meta.height + 4, 0);
	const parts = [];
	let top = 0;
	const { width } = await sharp(Buffer.from(`<svg width="1" height="1" xmlns="http://www.w3.org/2000/svg"/>`)).metadata();
	void width;
	for (const row of metas) {
		parts.push({ input: await sharp(row.file).toBuffer(), left: 0, top });
		top += row.meta.height + 4;
	}
	await sharp({ create: { width: w, height: h, channels: 3, background: "#f4f1ea" } }).composite(parts).jpeg({ quality: 92 }).toFile(`${out}/crops-${region}.jpg`);
	console.log(`${out}/crops-${region}.jpg`);
}
