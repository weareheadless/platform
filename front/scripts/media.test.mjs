#!/usr/bin/env node
/**
 * resolveMedia's width/height pairing, unit tested.
 *
 *   node --test scripts/media.test.mjs
 *
 * A requested width never pairs with the image's native height (that crops /_image to portrait):
 * the height follows the native ratio, or is omitted when the native size is unknown.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { resolveMedia } from "../src/kit/media.ts";

const ORIGIN = "https://example.test";
const photo = (extra = {}) => ({ src: "/_emdash/api/media/file/a.jpg", ...extra });

describe("resolveMedia width/height pairing", () => {
	it("derives the height from the native ratio when only a width is requested", () => {
		const r = resolveMedia(photo({ width: 1600, height: 900 }), 720, undefined, undefined, ORIGIN);
		assert.equal(r.width, 720);
		assert.equal(r.height, 405);
		assert.match(r.src, /&w=720&h=405&/);
		assert.ok(!r.src.includes("h=900"));
	});

	it("omits the height when the native size is unknown", () => {
		const r = resolveMedia(photo(), 720, undefined, undefined, ORIGIN);
		assert.equal(r.width, 720);
		assert.equal(r.height, undefined);
		assert.ok(!/[?&]h=/.test(r.src));
		const onlyWidth = resolveMedia(photo({ width: 1600 }), 720, undefined, undefined, ORIGIN);
		assert.equal(onlyWidth.height, undefined);
	});

	it("leaves an explicit width and height unchanged", () => {
		const r = resolveMedia(photo({ width: 1600, height: 900 }), 720, 300, undefined, ORIGIN);
		assert.equal(r.width, 720);
		assert.equal(r.height, 300);
		assert.match(r.src, /&w=720&h=300&/);
	});

	it("uses the native size when neither is requested", () => {
		const r = resolveMedia(photo({ width: 1600, height: 900 }));
		assert.equal(r.width, 1600);
		assert.equal(r.height, 900);
	});
});
