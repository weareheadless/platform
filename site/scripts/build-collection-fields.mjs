#!/usr/bin/env node
/**
 * Generate the front kit's collection-field lookup from the shared schema.
 *
 *   node site/scripts/build-collection-fields.mjs [--check]
 *
 * The front is built from its own repository (a tenant repository has no sibling `site/seed/`),
 * so the `require` validator in `front-routes-manifest.mjs` cannot read `site/seed/base.json`
 * at build time. `front/src/kit/collection-fields.json` is the build-time snapshot it reads
 * instead: `{ "version": 1, "collections": { "<collection>": ["<field>", ...] } }`.
 *
 * `site/seed/base.json` remains the single source of truth. This script regenerates the kit file
 * deterministically; `site/tests/collection-fields.test.cjs` fails whenever the two drift.
 * `--check` compares without writing and exits non-zero on drift.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

const SEED = fileURLToPath(new URL("../seed/base.json", import.meta.url));
const OUT = fileURLToPath(new URL("../../front/src/kit/collection-fields.json", import.meta.url));

/** Collection -> field slugs, in the order the seed declares them. */
export function collectionFieldsFromSeed(seed) {
	if (!seed || typeof seed !== "object" || !Array.isArray(seed.collections)) {
		throw new Error("site/seed/base.json must have a collections array");
	}
	const collections = {};
	for (const collection of seed.collections) {
		if (!collection || typeof collection.slug !== "string" || collection.slug === "") {
			throw new Error("site/seed/base.json has a collection without a slug");
		}
		if (Object.prototype.hasOwnProperty.call(collections, collection.slug)) {
			throw new Error(`site/seed/base.json declares the ${JSON.stringify(collection.slug)} collection twice`);
		}
		if (!Array.isArray(collection.fields)) {
			throw new Error(`site/seed/base.json collection ${JSON.stringify(collection.slug)} has no fields array`);
		}
		const fields = [];
		const seen = new Set();
		for (const field of collection.fields) {
			if (!field || typeof field.slug !== "string" || field.slug === "") {
				throw new Error(`site/seed/base.json collection ${JSON.stringify(collection.slug)} has a field without a slug`);
			}
			if (seen.has(field.slug)) {
				throw new Error(`site/seed/base.json collection ${JSON.stringify(collection.slug)} declares the ${JSON.stringify(field.slug)} field twice`);
			}
			seen.add(field.slug);
			fields.push(field.slug);
		}
		collections[collection.slug] = fields;
	}
	return { version: 1, collections };
}

/** The exact bytes of `front/src/kit/collection-fields.json`. */
export function collectionFieldsJson(seed) {
	return `${JSON.stringify(collectionFieldsFromSeed(seed), null, "\t")}\n`;
}

const isMain = process.argv[1] !== undefined && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isMain) {
	const args = process.argv.slice(2);
	if (args.some((arg) => arg !== "--check")) {
		throw new Error("usage: node site/scripts/build-collection-fields.mjs [--check]");
	}
	const check = args.includes("--check");
	const expected = collectionFieldsJson(JSON.parse(readFileSync(SEED, "utf8")));
	const current = existsSync(OUT) ? readFileSync(OUT, "utf8") : null;
	if (check) {
		if (current !== expected) {
			console.error("front/src/kit/collection-fields.json is out of date with site/seed/base.json; run: node site/scripts/build-collection-fields.mjs");
			process.exit(1);
		}
		console.log("front/src/kit/collection-fields.json is up to date with site/seed/base.json");
	} else {
		writeFileSync(OUT, expected, "utf8");
		console.log(`wrote ${OUT} from ${SEED}`);
	}
}
