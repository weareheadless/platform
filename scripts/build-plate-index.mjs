/**
 * The plate index: what a page needs to place a pre-rendered map still and its pins.
 *
 * The plates are rendered by the plates branch (front/public/atlas-plates/<set>/); this reads
 * every plate.json once and writes the compact lookup the server imports. The page never reads
 * the filesystem at request time: the index is bundled with the SSR entry.
 *
 *   node scripts/build-plate-index.mjs
 */
import { readdirSync, readFileSync, writeFileSync, statSync } from "node:fs";
import { join } from "node:path";

const root = new URL("../front/public/atlas-plates/", import.meta.url).pathname;
const out = new URL("../front/src/designs/atlas/lib/plate-index.json", import.meta.url).pathname;

const set = readdirSync(root).find((name) => statSync(join(root, name)).isDirectory());
if (!set) throw new Error("no plate set under front/public/atlas-plates/");

const index = { set, base: `/atlas-plates/${set}/`, plates: {} };
const kinds = ["coast", "town", "listing"];
for (const kind of kinds) {
	const dir = join(root, set, "plates", kind);
	let slugs = [];
	try {
		slugs = readdirSync(dir).filter((name) => statSync(join(dir, name)).isDirectory());
	} catch {
		continue;
	}
	for (const slug of slugs) {
		const meta = JSON.parse(readFileSync(join(dir, slug, "plate.json"), "utf8"));
		// A listing without coordinates gets a fallback record: its town's plate, no camera.
		if (!meta.pixel) {
			index.plates[`${kind}/${slug}`] = { kind, slug, fallback: meta.fallback ?? meta.town ?? null, attribution: meta.attribution };
			continue;
		}
		const widths = meta.pixel.widths;
		const files = {};
		for (const width of widths) {
			const entry = meta.files[String(width)];
			if (!entry) continue;
			files[width] = { avif: `plates/${kind}/${slug}/${entry.avif}`, webp: `plates/${kind}/${slug}/${entry.webp}` };
		}
		index.plates[`${kind}/${slug}`] = {
			kind,
			slug,
			w: meta.pixel.width,
			h: meta.pixel.height,
			widths,
			files,
			// x = (h0·lng + h1·lat + h2) / (h6·lng + h7·lat + h8), y likewise with h3..h5.
			h9: meta.projection.homography.matrix.map((value) => Math.round(value * 1e6) / 1e6),
			attribution: meta.attribution,
			town: meta.town ?? null,
			title: meta.title ?? null,
		};
	}
}

writeFileSync(out, `${JSON.stringify(index)}\n`);
const count = Object.keys(index.plates).length;
console.log(`${count} plates indexed from set ${set} → ${out} (${Math.round(statSync(out).size / 1024)} KB)`);
