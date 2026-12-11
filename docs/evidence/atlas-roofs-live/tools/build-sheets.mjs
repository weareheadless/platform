#!/usr/bin/env node
// Contact sheets for docs/evidence/atlas-roofs-live, built from the captured stills.
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
const sharp = createRequire("/home/admin/headless-platform/")("sharp");
const src = process.env.ROOFS_STILLS ?? "/home/admin/atlas-live-check/roofs-app/stills";
const closeSrc = process.env.ROOFS_CLOSE_STILLS ?? src;
const out = new URL("..", import.meta.url).pathname.replace(/\/tools\//, "/sheets");
// Build only the sheets named in ROOFS_ONLY (comma separated: desktop,phone,close), so a
// round that re-captured one instrument does not republish the others from stale stills.
const only = (process.env.ROOFS_ONLY ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const want = (name) => only.length === 0 || only.includes(name);
mkdirSync(out, { recursive: true });

const label = (text, sub, w, h) =>
	sharp(Buffer.from(`<svg width="${w}" height="${h}" xmlns="http://www.w3.org/2000/svg">
		<rect width="${w}" height="${h}" fill="#f4f1ea"/>
		<text x="18" y="40" font-family="DejaVu Sans" font-size="19" fill="#1c1c1a">${text}</text>
		<text x="18" y="66" font-family="DejaVu Sans" font-size="12.5" fill="#6b6b64">${sub}</text>
	</svg>`)).png().toBuffer();

const cell = async (file, w, h) =>
	sharp(file).resize(w, h, { fit: "cover", position: "centre" }).toBuffer();

const sheet = async (rows, cellW, cellH, name, header) => {
	const left = 300;
	const height = rows.length * (cellH + 8) + (header ? 34 : 0);
	const canvas = sharp({ create: { width: left + cellW * 2 + 8, height, channels: 3, background: "#f4f1ea" } });
	const parts = [];
	if (header) {
		parts.push({
			input: await sharp(Buffer.from(`<svg width="${left + cellW * 2}" height="34" xmlns="http://www.w3.org/2000/svg">
				<rect width="100%" height="34" fill="#f4f1ea"/>
				<text x="18" y="23" font-family="DejaVu Sans" font-size="14.5" fill="#1c1c1a">${header}</text>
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
	await canvas.composite(parts).jpeg({ quality: 84, mozjpeg: true }).toFile(`${out}/${name}`);
	console.log(`${out}/${name}`);
};

if (want("desktop")) await sheet(
	[
		["z15.8  Tulum", "pitch 52 — the descent frame the last round called invisible", `${src}/z15.8-tulum-on.png`, `${src}/z15.8-tulum-off.png`],
		["z16.3  Tulum", "pitch 60 — close pass", `${src}/z16.3-tulum-on.png`, `${src}/z16.3-tulum-off.png`],
		["z17.5  Tulum", "pitch 55 — close pass", `${src}/z17.5-tulum-on.png`, `${src}/z17.5-tulum-off.png`],
		["z16.3  Playa", "pitch 60", `${src}/z16.3-playa-on.png`, `${src}/z16.3-playa-off.png`],
		["z17.5  Playa", "pitch 55", `${src}/z17.5-playa-on.png`, `${src}/z17.5-playa-off.png`],
	],
	600, 375, "roofs-desktop-on-off.jpg",
	"left: roof-rim / roof-step / roof-ridge / roof-gear / roof-openings drawn    right: api.roofDetail.setVisible(false), same camera, same tiles",
);

if (want("phone")) await sheet(
	[
		["390 × 700  z15.8 Tulum", "partial-height clip", `${src}/phone-z15.8-tulum-on.png`, `${src}/phone-z15.8-tulum-off.png`],
		["390 × 700  z16.3 Tulum", "partial-height clip", `${src}/phone-z16.3-tulum-on.png`, `${src}/phone-z16.3-tulum-off.png`],
		["390 × 700  z16.3 Playa", "partial-height clip", `${src}/phone-z16.3-playa-on.png`, `${src}/phone-z16.3-playa-off.png`],
	],
	360, 646, "roofs-phone-on-off.jpg",
	"phone 390 wide; the viewport is 844 tall and the clip 700, because a full-height headless phone shot drops the WebGL canvas",
);

// The wall frames, cropped at 1:1 of the device pixels: the stills are 1800 x 1120
// (900 x 560 CSS at deviceScaleFactor 2), so one CSS pixel is two pixels here — the "2x" the
// owner asked for — and the crop is centred on the camera, which is a rendered window.
const crop = async (file, name, destBase, w = 700, h = 430) => {
	const meta = await sharp(file).metadata();
	const left = Math.round((meta.width - w) / 2);
	const top = Math.round((meta.height - h) / 2);
	await sharp(file).extract({ left, top, width: w, height: h }).jpeg({ quality: 90, mozjpeg: true }).toFile(`${destBase}/${name}`);
	return `${destBase}/${name}`;
};
const closeRows = [];
for (const [name, title, sub] of [
	["close-z16.3-tulum", "z16.3  Tulum wall", "pitch 58 — close pass at the app's native zoom range"],
	["close-z17", "z17  Tulum wall", "the app's own max zoom (maxZoom 17); 2× frame, 1:1 crop — a 1.15 m window is 2 CSS px, 4 here"],
	["close-z19-diagnostic", "z19  Tulum wall (diagnostic)", "maxZoom raised in the page for this shot only; the geometry the app draws at z17, seen larger"],
]) {
	const on = await crop(`${closeSrc}/${name}-on.png`, `${name}-on-crop.png`, closeSrc);
	const off = await crop(`${closeSrc}/${name}-off.png`, `${name}-off-crop.png`, closeSrc);
	closeRows.push([title, sub, on, off]);
}
if (want("close")) await sheet(closeRows, 700, 430, "roofs-wall-close-2x.jpg",
	"left: detail drawn    right: detail hidden — window bands and doors on the wall, 1:1 of a deviceScaleFactor 2 frame");
