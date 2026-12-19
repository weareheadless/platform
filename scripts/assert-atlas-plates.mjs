#!/usr/bin/env node
/**
 * Every plate URL the SSR emits must resolve to a file the front actually ships.
 *
 * Reads the home pair, the EN and ES Explore landings and every town plate the design knows,
 * collects each `/_front/atlas-plates/<set>/...` URL in the server-rendered HTML (img
 * src/srcset, preload links, inline style, island payload) and checks it exists in the built
 * front artifact. It also proves no page still points at the retired `/atlas-plates/` root.
 * The plate package itself is byte- and hash-verified against plate-index.json at build time
 * (front/scripts/atlas-plates/build.mjs), so these pages only need to be proven to use it.
 * Read-only: GET requests only, no browser.
 *
 *   node scripts/assert-atlas-plates.mjs [baseUrl] [--dist <dir>]
 *
 * Defaults: http://127.0.0.1:4348 and front/dist. The adapter writes client assets under
 * client/, so the package is looked for at both `_front/...` and `client/_front/...`.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const distArg = args.indexOf("--dist") >= 0 ? args[args.indexOf("--dist") + 1] : null;
const base = (args.find((arg) => /^https?:\/\//.test(arg)) ?? "http://127.0.0.1:4348").replace(/\/$/, "");
const front = fileURLToPath(new URL("../front/", import.meta.url));
const dist = distArg ? distArg : join(front, "dist");

const index = JSON.parse(readFileSync(join(front, "src/designs/atlas/lib/plate-index.json"), "utf8"));
const set = index.set;
const basePath = `/_front/atlas-plates/${set}/`;

const distRoot = [
	join(dist, "_front/atlas-plates", set),
	join(dist, "client/_front/atlas-plates", set),
].find((dir) => existsSync(dir));
if (!distRoot) {
	console.error(
		`FAIL no packaged plate set ${set} under ${dist} (_front/atlas-plates or client/_front/atlas-plates); run the front build first`,
	);
	process.exit(1);
}

let passed = 0;
let failed = 0;
const ok = (label, detail = "") => {
	passed += 1;
	console.log(`ok   ${label}${detail ? ` (${detail})` : ""}`);
};
const fail = (label, detail = "") => {
	failed += 1;
	console.log(`FAIL ${label}${detail ? ` — ${detail}` : ""}`);
};

async function get(path) {
	const response = await fetch(base + path, { redirect: "manual" });
	const html = await response.text();
	return { path, status: response.status, html };
}

/** Every plate URL in one page's HTML, normalized to a path. */
function plateUrls(html) {
	const text = html
		.replace(/&#38;|&amp;/g, "&")
		.replace(/&#x2F;|&#47;/g, "/")
		.replace(/\\\//g, "/");
	const urls = new Set();
	for (const match of text.matchAll(/\/_front\/atlas-plates\/[0-9a-f]{8,64}\/[^"'\s,)>\\]+/g)) {
		const url = match[0].replace(/[),.;]+$/, "").split("?")[0].split("#")[0];
		urls.add(url);
	}
	return urls;
}

/** A page that still points at the retired root, outside the /_front package. */
function hasOldPath(html) {
	return /(?<!_front)\/atlas-plates\//.test(html);
}

// The pages the design gives a plate to, from its own index: the coast still (home), the
// town dashboards, and the 286 listings. Towns are the required set; each is visited in both
// locales so the ES copy is proven too.
const towns = Object.values(index.plates)
	.filter((plate) => plate.kind === "town")
	.map((plate) => plate.slug)
	.sort();

const paths = ["/", "/es/", "/explore", "/es/explore"];
for (const slug of towns) {
	paths.push(`/explore?town=${slug}`, `/es/explore?town=${slug}`);
}

const seenUrls = new Map();
const emitted = new Map();
let pages = 0;

for (const path of paths) {
	const page = await get(path);
	if (page.status !== 200) {
		fail(`${path} answers 200`, String(page.status));
		continue;
	}
	pages += 1;
	const found = plateUrls(page.html);
	emitted.set(path, found.size);
	for (const url of found) seenUrls.set(url, path);
	if (hasOldPath(page.html)) fail(`${path} carries no /atlas-plates/ outside /_front`);
}

if (!towns.length) {
	fail("the plate index names at least one town");
} else {
	const silent = paths.filter((path) => path.includes("town=") && !emitted.get(path));
	if (silent.length) fail("every town dashboard emits a plate URL", `${silent.length}/${towns.length * 2} silent, e.g. ${silent[0]}`);
	else ok(`all ${towns.length} town dashboards emit plate URLs in both locales`);
}

const allUrls = [...seenUrls.keys()].sort();
const missing = [];
let bytes = 0;
for (const url of allUrls) {
	if (!url.startsWith(basePath)) {
		missing.push({ url, why: `not under ${basePath}` });
		continue;
	}
	const file = join(distRoot, url.slice(basePath.length));
	if (!existsSync(file) || !statSync(file).isFile() || statSync(file).size === 0) {
		missing.push({ url, why: "not in the build artifact" });
		continue;
	}
	bytes += statSync(file).size;
}
if (!allUrls.length) {
	fail("the visited pages emit at least one plate URL");
} else if (missing.length) {
	for (const { url, why } of missing) fail(`plate ${url}`, `${why} (${seenUrls.get(url)})`);
} else {
	ok(
		`all ${allUrls.length} distinct plate URLs exist in the build artifact`,
		`${pages} pages, ${bytes} B referenced`,
	);
}

console.log(`\n${passed} passed, ${failed} failed — set ${set}, ${pages} pages, ${allUrls.length} distinct plate URLs`);
process.exit(failed ? 1 : 0);
