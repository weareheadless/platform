#!/usr/bin/env node
/**
 * Side-by-side captures: the control build on the left, the round on the right.
 *
 *   node scripts/atlas-roofs-montage.mjs   # reads docs/evidence/atlas-roofs-living/raw-*
 *
 * The two frames are captured by `measure-atlas-roofs.mjs` at the same absolute cameras
 * (home z16.4/56, area z15.2/54, city landing z14.6/54) and the same overlays hidden, so the
 * comparison is the pixels and nothing else.
 */
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";

const sharp = createRequire("/home/admin/headless-platform/")("sharp");
const src = "/home/admin/hp-atlas-living/docs/evidence/atlas-roofs-living";
const out = "/home/admin/hp-atlas-living/docs/evidence/atlas-options";
mkdirSync(out, { recursive: true });

const VIEWS = [
	["home", "home · z16.4 · pitch 56", "The Curve, Aldea Zama"],
	["area", "area · z15.2 · pitch 54", "Aldea Zama"],
	["city", "city · z14.6 · pitch 54", "Tulum landing"],
];
const PANEL = { width: 700, height: 466 };
const GAP = 18;
const HEADER = 67; // the app's own bar is not part of the comparison
const CAPTION = 32;
const FOOT = 22;

const label = (text, x, y, anchor = "start", size = 13) =>
	`<text x="${x}" y="${y}" text-anchor="${anchor}" font-family="ui-monospace, SFMono-Regular, Menlo, monospace" font-size="${size}" letter-spacing="1.1" fill="#3b3a37">${text}</text>`;

for (const [view, title, subtitle] of VIEWS) {
	const panel = async (file) =>
		sharp(file)
			.extract({ left: 0, top: HEADER, width: 1440, height: 933 })
			.resize(PANEL.width, PANEL.height, { fit: "cover" })
			.toBuffer();
	const a = await panel(`${src}/raw-control/${view}.png`);
	const b = await panel(`${src}/raw-round/${view}.png`);
	const width = PANEL.width * 2 + GAP;
	const height = CAPTION * 2 + PANEL.height + FOOT;
	const svg = Buffer.from(
		`<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">` +
			`<rect width="${width}" height="${height}" fill="#f4f1ea"/>` +
			label(`${title} — ${subtitle}`.toUpperCase(), 0, 20, "start", 12.5) +
			label("CONTROL · c919e77 · one tone family per block", PANEL.width / 2, 20 + CAPTION - 4, "middle", 11.5) +
			label("ONE ROOF VALUE PER HOUSE · 85525619c70a", PANEL.width + GAP + PANEL.width / 2, 20 + CAPTION - 4, "middle", 11.5) +
			`</svg>`,
	);
	await sharp(svg)
		.composite([
			{ input: a, left: 0, top: CAPTION * 2 },
			{ input: b, left: PANEL.width + GAP, top: CAPTION * 2 },
		])
		.jpeg({ quality: 88 })
		.toFile(`${out}/compare-${view}.jpg`);
	console.log(`wrote ${out}/compare-${view}.jpg`);
}
