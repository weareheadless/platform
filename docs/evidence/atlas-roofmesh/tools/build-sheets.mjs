#!/usr/bin/env node
// Contact sheets for docs/evidence/atlas-roofmesh, built from the captured stills.
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
const sharp = createRequire("/home/admin/headless-platform/")("sharp");
const src = "/home/admin/atlas-live-check/roofmesh-app/stills";
const out = "/home/admin/hp-atlas-living-ship/docs/evidence/atlas-roofmesh/sheets";
mkdirSync(out, { recursive: true });

const label = (text, sub, w, h) =>
	sharp(Buffer.from(`<svg width="${w}" height="${h}" xmlns="http://www.w3.org/2000/svg">
		<rect width="${w}" height="${h}" fill="#f4f1ea"/>
		<text x="18" y="40" font-family="DejaVu Sans" font-size="20" fill="#1c1c1a">${text}</text>
		<text x="18" y="68" font-family="DejaVu Sans" font-size="13" fill="#6b6b64">${sub}</text>
	</svg>`)).png().toBuffer();

const cell = async (file, w, h) =>
	sharp(file).resize(w, h, { fit: "cover", position: "centre" }).toBuffer();

const sheet = async (rows, cellW, cellH, name, header = true) => {
	const left = 300;
	const height = rows.length * (cellH + 8) + (header ? 34 : 0);
	const canvas = sharp({ create: { width: left + cellW * 2 + 8, height, channels: 3, background: "#f4f1ea" } });
	const parts = [];
	if (header) {
		parts.push({
			input: await sharp(Buffer.from(`<svg width="${left + cellW * 2}" height="34" xmlns="http://www.w3.org/2000/svg">
				<rect width="100%" height="34" fill="#f4f1ea"/>
				<text x="18" y="23" font-family="DejaVu Sans" font-size="15" fill="#1c1c1a">left: mesh drawn    right: api.roofmesh.setVisible(false)</text>
			</svg>`)).png().toBuffer(),
			left: 0, top: 0,
		});
	}
	for (let i = 0; i < rows.length; i++) {
		const [title, sub, on, off] = rows[i];
		const top = (header ? 34 : 0) + i * (cellH + 8);
		parts.push({ input: await label(title, sub, left, cellH), left: 0, top });
		parts.push({ input: await cell(on, cellW, cellH), left, top });
		parts.push({ input: await cell(off, cellW, cellH), left: left + cellW + 8, top });
	}
	await canvas.composite(parts).jpeg({ quality: 84 }).toFile(`${out}/${name}`);
	console.log(`${out}/${name}`);
};

await sheet(
	[
		["z13.0  Tulum", "minzoom, tz13 coarse LOD", `${src}/z13-tulum-on.png`, `${src}/z13-tulum-off.png`],
		["z14.0  Tulum", "pitch 50, tz14 coarse LOD", `${src}/z14-tulum-on.png`, `${src}/z14-tulum-off.png`],
		["z15.0  Tulum", "pitch 52, tz15 full LOD", `${src}/z15-tulum-on.png`, `${src}/z15-tulum-off.png`],
		["z16.3  Tulum", "pitch 60, close pass", `${src}/z16.3-tulum-on.png`, `${src}/z16.3-tulum-off.png`],
		["z17.5  Tulum", "pitch 55, gable comparison", `${src}/z17.5-tulum-on.png`, `${src}/z17.5-tulum-off.png`],
		["z16.3  Playa", "pitch 60", `${src}/z16.3-playa-on.png`, `${src}/z16.3-playa-off.png`],
	],
	600, 375, "roofmesh-desktop-on-off.jpg",
);

await sheet(
	[
		["390 x 700  z13.0 Tulum", "partial-height clip", `${src}/phone-z13-tulum-on.png`, `${src}/phone-z13-tulum-off.png`],
		["390 x 700  z16.3 Tulum", "partial-height clip", `${src}/phone-z16.3-tulum-on.png`, `${src}/phone-z16.3-tulum-off.png`],
	],
	300, 538, "roofmesh-phone-on-off.jpg",
);

// gable crop (2x) already built from the z17.5 pair
await sharp(`${src}/z17.5-crop-on-off.png`).jpeg({ quality: 88 }).toFile(`${out}/roofmesh-gable-z17.5-2x.jpg`);
await sharp(`${src}/z13-crop-on-off.png`).jpeg({ quality: 88 }).toFile(`${out}/roofmesh-z13-crop-2x.jpg`);
await sharp(`${src}/failsoft-index-z16.3.png`).resize(1200).jpeg({ quality: 82 }).toFile(`${out}/roofmesh-failsoft-404.jpg`);

// the rise band 13.6 -> 14.0: roof planes ride on the cap while the boxes rise
{
	const rows = ["13.6", "13.8", "13.95"];
	const w = 1000, h = 348;
	const parts = [];
	for (let i = 0; i < rows.length; i++) {
		parts.push({ input: await sharp(`${src}/z${rows[i]}-crop.png`).resize(w, h).toBuffer(), left: 0, top: i * (h + 6) });
	}
	await sharp({ create: { width: w, height: rows.length * (h + 6), channels: 3, background: "#f4f1ea" } })
		.composite(parts)
		.jpeg({ quality: 86 })
		.toFile(`${out}/roofmesh-rise-band-on-off.jpg`);
	console.log(`${out}/roofmesh-rise-band-on-off.jpg (z${rows.join(", z")}, left on / right off)`);
}
console.log("done");
