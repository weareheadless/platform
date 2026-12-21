#!/usr/bin/env node
/**
 * The front-routes.json validator's publish requirements (`collections.<name>.require`).
 *
 *   node --test scripts/front-routes.test.mjs   (via npm run test:guard)
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { parseFrontRoutesManifest } from "./front-routes-manifest.mjs";

const schema = JSON.parse(readFileSync(new URL("../src/kit/collection-fields.json", import.meta.url), "utf8"));

describe("front-routes.json collection publish requirements", () => {
	it("emits a collection's require list alongside its locale patterns", () => {
		const manifest = parseFrontRoutesManifest(
			{
				version: 1,
				routes: [{ path: "/" }],
				collections: {
					listings: { en: "/listings/{slug}", es: "/propiedades/{slug}", require: ["cover", "price_from"] },
					places: { en: "/towns/{slug}" },
				},
			},
			{ schema: () => schema },
		);
		assert.deepEqual(manifest, {
			version: 1,
			routes: [{ path: "/" }],
			collections: {
				listings: { en: "/listings/{slug}", es: "/propiedades/{slug}", require: ["cover", "price_from"] },
				places: { en: "/towns/{slug}" },
			},
		});
	});

	it("leaves declarations without require unchanged and does not read the schema", () => {
		let reads = 0;
		const manifest = parseFrontRoutesManifest(
			{ version: 1, routes: [], collections: { places: { en: "/towns/{slug}" } } },
			{
				schema: () => {
					reads += 1;
					throw new Error("schema should not be read");
				},
			},
		);
		assert.deepEqual(manifest.collections, { places: { en: "/towns/{slug}" } });
		assert.equal("require" in manifest.collections.places, false);
		assert.equal(reads, 0);
	});

	it("accepts an empty requirement list as a valid declaration", () => {
		const manifest = parseFrontRoutesManifest(
			{ version: 1, routes: [], collections: { listings: { en: "/listings/{slug}", require: [] } } },
			{ schema },
		);
		assert.deepEqual(manifest.collections.listings.require, []);
	});

	it("rejects a requirement that is not a list of field slugs", () => {
		for (const bad of ["cover", null, [123], [""], ["Bad-Field"], [{ field: "cover" }], { field: "cover" }]) {
			assert.throws(
				() =>
					parseFrontRoutesManifest(
						{ version: 1, routes: [], collections: { listings: { en: "/listings/{slug}", require: bad } } },
						{ schema },
					),
				/require/,
				JSON.stringify(bad),
			);
		}
	});

	it("rejects fields that are not in that collection's schema", () => {
		assert.throws(
			() =>
				parseFrontRoutesManifest(
					{ version: 1, routes: [], collections: { listings: { en: "/listings/{slug}", require: ["not_a_field"] } } },
					{ schema },
				),
			/not a field of the listings collection/,
		);
		assert.throws(
			() =>
				parseFrontRoutesManifest(
					{ version: 1, routes: [], collections: { places: { en: "/towns/{slug}", require: ["source_id"] } } },
					{ schema },
				),
			/not a field of the places collection/,
		);
		assert.throws(
			() =>
				parseFrontRoutesManifest(
					{ version: 1, routes: [], collections: { ghost: { en: "/ghost/{slug}", require: ["cover"] } } },
					{ schema },
				),
			/is not declared/,
		);
	});
});
