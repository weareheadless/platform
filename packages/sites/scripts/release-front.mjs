#!/usr/bin/env node
/**
 * Store the current build of front/ as a front version.
 *
 *   node packages/sites/scripts/release-front.mjs [--no-promote]
 *
 * A front version is named by the fingerprint of its bytes and never changes. Sites keep the
 * front they have: storing a new one changes no site. Unless --no-promote, current.json names
 * it as the front new sites are created with. Run `npx astro build` in front/ first.
 *
 * Needs CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

import { frontFingerprint } from "../src/release.ts";
import { account, bucket, readAssets, readModules, withoutFiles } from "./build-store.mjs";

/** The content contract this front reads (front/src/kit/engine.ts). */
const CONTRACT = "content-v1";

const dist = fileURLToPath(new URL("../../../front/dist/", import.meta.url));
const promote = !process.argv.includes("--no-promote");
const store = bucket(account());

const modules = readModules(join(dist, "server"), "front/");
if (!modules["front/entry.mjs"]) throw new Error("front/dist has no entry.mjs: build front/ first");

// A built front answers content from the engine the composed Worker attaches. A development
// content reader would answer from a snapshot instead, and one marker in a stored front would
// hand review data to every visitor of every site built on it. Refuse before anything is stored.
const DEVELOPMENT_ONLY = ["WH_DEV_FIXTURE_MARKER", "virtual:wh-review-content"];
const leaked = Object.entries(modules).flatMap(([name, source]) => DEVELOPMENT_ONLY.filter((needle) => source.includes(needle)).map((needle) => `${name}: ${needle}`));
if (leaked.length > 0) throw new Error(`front/dist contains a development content reader (${leaked.slice(0, 5).join(", ")}): build front/ in a production environment, without WH_REVIEW_SNAPSHOT`);

const assets = await readAssets(join(dist, "client"), "/_front/");
const version = await frontFingerprint(modules, withoutFiles(assets));

// The designs this front renders, and the recipe the AI follows for each.
function readDesigns() {
	const dir = fileURLToPath(new URL("../../../front/src/designs/", import.meta.url));
	return Object.fromEntries(
		readdirSync(dir, { withFileTypes: true })
			.filter((entry) => entry.isDirectory() && !entry.name.startsWith("_"))
			.filter((entry) => { try { statSync(join(dir, entry.name, "design.json")); return true; } catch { return false; } })
			.map((entry) => {
				const info = JSON.parse(readFileSync(join(dir, entry.name, "design.json"), "utf8"));
				let recipe = "";
				try { recipe = readFileSync(join(dir, entry.name, "recipe.md"), "utf8"); } catch {}
				let directions = {};
				try {
					const files = readdirSync(join(dir, entry.name, "directions")).filter((file) => file.endsWith(".md"));
					directions = Object.fromEntries(files.map((file) => {
						const kind = file.slice(0, -3);
						let photos = undefined;
						try { photos = JSON.parse(readFileSync(join(dir, entry.name, "directions", `${kind}.photos.json`), "utf8")); } catch {}
						return [kind, { text: readFileSync(join(dir, entry.name, "directions", file), "utf8"), photos }];
					}));
				} catch {}
				let photos = undefined;
				try { photos = JSON.parse(readFileSync(join(dir, entry.name, "photos.json"), "utf8")); } catch {}
				return [entry.name, { name: info.name, tagline: info.tagline, bestFor: info.bestFor ?? [], ecommerce: Boolean(info.ecommerce), pages: info.pages ?? [], recipe, directions, photos }];
			}),
	);
}

console.log(`front ${version}: ${Object.keys(modules).length} modules, ${Object.keys(assets).length} assets`);
await store.ensure();
const existing = await store.store.get(`fronts/${version}/manifest.json`);
if (existing) {
	console.log("already stored (same bytes)");
} else {
	await store.putAssets(assets);
	await store.put(`fronts/${version}/modules.json.gz`, gzipSync(JSON.stringify(modules)), "application/gzip");
	const manifest = { version, createdAt: new Date().toISOString(), contract: CONTRACT, assets: withoutFiles(assets), designs: readDesigns() };
	await store.put(`fronts/${version}/manifest.json`, JSON.stringify(manifest), "application/json");
}
if (promote) {
	const current = await store.current();
	await store.put("current.json", JSON.stringify({ ...current, front: version }), "application/json");
	console.log(`new sites now get front ${version}`);
}
console.log(`FRONT=${version}`);
