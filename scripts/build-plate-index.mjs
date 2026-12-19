/**
 * The plate index: what a page needs to place a pre-rendered map still and its pins.
 *
 * The plate files are a front asset package: the avif/webp the index names are vendored under
 * front/vendor/atlas-plates/<set>/ and emitted to front/public/_front/atlas-plates/<set>/ by
 * front/scripts/atlas-plates/build.mjs at build time, so a page references
 * `/_front/atlas-plates/<set>/...`. This script only rebuilds the index when a new render lands,
 * because plate.json — the camera and projection the index carries — lives only in the render:
 *
 *   node scripts/build-plate-index.mjs --root /home/admin/hp-plates/front/public/atlas-plates
 *   node scripts/build-plate-index.mjs --root <dir> --set <hash>
 *
 * Then re-vendor front/vendor/atlas-plates from the same set (see its README). The build refuses
 * to run if the vendored files and this index disagree.
 */
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const flag = (name) => {
	const index = args.indexOf(name);
	return index >= 0 ? args[index + 1] : null;
};

const root = resolve(flag("--root") ?? fileURLToPath(new URL("../front/public/atlas-plates/", import.meta.url)));
const out = fileURLToPath(new URL("../front/src/designs/atlas/lib/plate-index.json", import.meta.url));

const sets = readdirSync(root).filter((name) => statSync(join(root, name)).isDirectory());
const wanted = flag("--set");
const set = wanted ?? (sets.length === 1 ? sets[0] : null);
if (!set) throw new Error(`expected one plate set under ${root}, found: ${sets.join(", ") || "none"} (pass --set)`);
if (!existsSync(join(root, set, "manifest.json"))) throw new Error(`no manifest.json under ${join(root, set)}`);

const index = { set, base: `/_front/atlas-plates/${set}/`, plates: {} };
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
const withPixels = Object.values(index.plates).filter((plate) => plate.h9).length;
console.log(`${count} plates indexed (${withPixels} with pixels) from set ${set} → ${out} (${Math.round(statSync(out).size / 1024)} KB)`);
