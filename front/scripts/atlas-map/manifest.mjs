#!/usr/bin/env node
/**
 * The Atlas map asset set: one shared, immutable base for every page and every tenant.
 *
 * The pack never carries the ~28 MB of tiles and library code. It names one path,
 * `/atlas-map/<set-hash>/`, and this manifest is where the hash comes from. The set hash is
 * the SHA-256 of every file's name, size and content hash, so it changes when — and only
 * when — a file in the set changes. A page request for an older hash is a 404, never a
 * silently different tile.
 *
 * The set is the files that are identical for every site using the design:
 * the MapLibre bundle and stylesheet, the basemap, building-height and rebuilt-roads PMTiles,
 * the pitched-roof mesh and the roof-detail PMTiles, the sun-shadow hulls and their index, the
 * glyphs and the sprites. `poi/` is not
 * in it: a POI layer is a site's own data, not a shared immutable asset.
 *
 *   node front/scripts/atlas-map/manifest.mjs --write     # after changing a file in the set
 *   node front/scripts/atlas-map/manifest.mjs --check     # fails when set and manifest differ
 *   node front/scripts/atlas-map/manifest.mjs --print-base
 *
 * `--assets <dir>` reads another copy of the set (default `.map-assets/` at the repo root).
 * This is shell tooling: it runs when the shared set changes, never per site or per tenant.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { extname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const repo = fileURLToPath(new URL("../../../", import.meta.url));
const manifestFile = fileURLToPath(new URL("../../src/designs/atlas/map-assets.json", import.meta.url));
const args = process.argv.slice(2);
const option = (name, fallback) => {
	const index = args.indexOf(`--${name}`);
	return index >= 0 ? args[index + 1] : fallback;
};
const assetsDir = option("assets", join(repo, ".map-assets"));

/** Files at the root of the set. */
const FILES = ["maplibre-atlas.js", "maplibre-atlas.css", "basemap.pmtiles", "heights.pmtiles", "landcover.pmtiles", "roads.pmtiles", "roofmesh.bin", "roofs.pmtiles", "shadows.bin", "shadows.index.json"];
/** Directories of the set, walked recursively. */
const DIRS = ["glyphs", "sprites"];
/** The base the pack reads; the deployment maps this prefix to the shared bucket. */
const BASE = "/atlas-map/";

const TYPES = {
	".js": "text/javascript; charset=utf-8",
	".mjs": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".pmtiles": "application/octet-stream",
	".pbf": "application/x-protobuf",
	".png": "image/png",
	".jpg": "image/jpeg",
	".webp": "image/webp",
	".svg": "image/svg+xml",
	".woff2": "font/woff2",
};

function walk(dir) {
	const out = [];
	// Follow symlinks: a font stack is usually linked in, and a glyph directory only counts
	// when its own name is in the key (`glyphs/costa-mono/0-255.pbf`, which is what a style
	// asks for). Classify with stat, not the dirent, or a linked directory disappears.
	for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
		const path = join(dir, entry.name);
		let stat;
		try {
			stat = statSync(path);
		} catch {
			continue;
		}
		if (stat.isDirectory()) out.push(...walk(path));
		else if (stat.isFile()) out.push(path);
	}
	return out;
}

function readSet(dir) {
	if (!existsSync(dir)) throw new Error(`map asset directory not found: ${dir}`);
	const files = {};
	for (const name of FILES) {
		const path = join(dir, name);
		if (!existsSync(path)) throw new Error(`missing map asset: ${name}`);
		files[name] = entryOf(path, name);
	}
	for (const name of DIRS) {
		const path = join(dir, name);
		if (!existsSync(path)) continue;
		for (const file of walk(path)) {
			const key = relative(dir, file).split("\\").join("/");
			files[key] = entryOf(file, key);
		}
	}
	return files;
}

function entryOf(path, name) {
	const bytes = readFileSync(path);
	return {
		size: bytes.length,
		sha256: createHash("sha256").update(bytes).digest("hex"),
		contentType: TYPES[extname(name)] ?? "application/octet-stream",
	};
}

function setHash(files) {
	const text = Object.keys(files)
		.sort()
		.map((name) => `${name}\0${files[name].size}\0${files[name].sha256}\n`)
		.join("");
	return createHash("sha256").update(text).digest("hex").slice(0, 12);
}

const files = readSet(assetsDir);
const hash = setHash(files);
const manifest = { base: BASE, hash, files };

if (args.includes("--print-base")) {
	console.log(`${BASE}${hash}/`);
} else if (args.includes("--write")) {
	writeFileSync(manifestFile, `${JSON.stringify(manifest, null, "\t")}\n`);
	const bytes = Object.values(files).reduce((total, file) => total + file.size, 0);
	console.log(`wrote ${relative(repo, manifestFile)}: ${BASE}${hash}/ (${Object.keys(files).length} files, ${(bytes / 1024 / 1024).toFixed(1)} MB)`);
} else if (args.includes("--check")) {
	const current = JSON.parse(readFileSync(manifestFile, "utf8"));
	const same = current.hash === hash && JSON.stringify(current.files) === JSON.stringify(files);
	if (!same) {
		console.error(`map asset set changed: manifest ${current.hash}, files ${hash}. Run: node front/scripts/atlas-map/manifest.mjs --write`);
		process.exit(1);
	}
	console.log(`map asset set ${hash} matches the manifest (${Object.keys(files).length} files)`);
} else {
	console.log(`${BASE}${hash}/`);
}
