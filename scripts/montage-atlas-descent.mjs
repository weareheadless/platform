#!/usr/bin/env node
/**
 * Contact sheet from a descent capture: the eight review zooms in one image.
 *
 *   node scripts/montage-atlas-descent.mjs --dir /home/admin/atlas-live-check/descent/after-1440/png \
 *        --name after-desktop --out /home/admin/atlas-live-check/descent/
 *
 * Each tile is labelled with its zoom and the built-up share the capture measured, so the sheet
 * is evidence rather than decoration. Reads only PNGs and the capture's JSON; no browser.
 */
import { createRequire } from "node:module";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
const sharp = createRequire("/home/admin/headless-platform/")("sharp");

const args = Object.fromEntries(
	process.argv.slice(2).reduce((pairs, value, index, list) => {
		if (value.startsWith("--")) pairs.push([value.slice(2), list[index + 1] ?? "1"]);
		return pairs;
	}, []),
);
const dir = args.dir;
const name = args.name ?? "sheet";
const out = args.out ?? dir;
const cols = Number(args.cols ?? 2);
const ZOOMS = (args.zooms ?? "13.0,13.4,13.8,14.2,14.6,15.0,15.8,16.3").split(",");
const series = existsSync(`${dir}/../descent-${args.label ?? "after"}.json`)
	? JSON.parse(readFileSync(`${dir}/../descent-${args.label ?? "after"}.json`, "utf8")).steps
	: [];
const byZoom = new Map(series.map((row) => [row.zoom, row]));

const tiles = [];
for (const zoom of ZOOMS) {
	const file = `${dir}/grid-z${Number(zoom).toFixed(2)}.png`;
	if (!existsSync(file)) {
		console.log(`missing ${file}`);
		continue;
	}
	tiles.push({ zoom: Number(zoom), file });
}
if (!tiles.length) throw new Error("no tiles");

const first = await sharp(tiles[0].file).metadata();
const guys = Number(args.scale ?? 0.5);
const tileW = Math.round(first.width * guys);
const tileH = Math.round(first.height * guys);
const rows = Math.ceil(tiles.length / cols);
const labelH = 22;
const composites = [];
for (let i = 0; i < tiles.length; i += 1) {
	const tile = tiles[i];
	const resized = await sharp(tile.file).resize(tileW, tileH).toBuffer();
	const row = byZoom.get(tile.zoom);
	const share = row ? `  ·  built-up ${(row.buildingShare * 100).toFixed(1)}%` : "";
	const label = `z${tile.zoom.toFixed(2)}${share}`;
	const svg = Buffer.from(
		`<svg width="${tileW}" height="${labelH}" xmlns="http://www.w3.org/2000/svg"><rect width="100%" height="100%" fill="#141918"/><text x="6" y="15" font-family="monospace" font-size="12" fill="#f6f1e7">${label}</text></svg>`,
	);
	const block = await sharp({ create: { width: tileW, height: tileH + labelH, channels: 3, background: "#141918" } })
		.composite([{ input: resized, left: 0, top: labelH }, { input: svg, left: 0, top: 0 }])
		.png()
		.toBuffer();
	const x = (i % cols) * tileW;
	const y = Math.floor(i / cols) * (tileH + labelH);
	composites.push({ input: block, left: x, top: y });
}
const file = `${out}/${name}.jpg`;
await sharp({ create: { width: cols * tileW, height: rows * (tileH + labelH), channels: 3, background: "#141918" } })
	.composite(composites)
	.jpeg({ quality: 84 })
	.toFile(file);
writeFileSync(`${out}/${name}.json`, JSON.stringify({ tiles: tiles.map((t) => ({ zoom: t.zoom, share: byZoom.get(t.zoom)?.buildingShare ?? null })) }, null, 1));
console.log(file);
