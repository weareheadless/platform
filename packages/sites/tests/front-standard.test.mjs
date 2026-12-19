/**
 * SITE-STANDARD rules 1 and 2: a front's pages, theme, code and menus are its own source, so
 * packaging must refuse a front that asks the CMS for one of them. These are the reads a front
 * could plausibly reintroduce; each is matched by the call it names, not by incidental copy.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { FORBIDDEN_CMS_READS, findForbiddenCmsReads } from "../src/front-artifact.ts";

const found = (source) => findForbiddenCmsReads({ "front/page.mjs": source }).map((hit) => hit.match);

describe("forbidden CMS reads", () => {
	it("refuses page, theme and code collections", () => {
		assert.equal(found(`await getEmDashEntry("pages", slug)`).length, 1);
		assert.equal(found(`await getEmDashCollection("theme")`).length, 1);
		assert.equal(found(`await v1("entry", { collection: "code", slug })`).length, 1);
		assert.ok(found(`await v1("entries", { fn: "entries", collection: "pages" })`).length >= 1);
		assert.ok(found(`await v1("entries", { collection: "pages", fn: "entries" })`).length >= 1);
	});

	it("refuses CMS menu reads", () => {
		assert.equal(found(`await call(handle, "site", { menus: "all" })`).length, 1);
		assert.equal(found(`await siteOnce()` + `// menus: "all"`).length, 1);
		assert.equal(found(`const { data } = await getMenuWithCacheHint("primary")`).length, 1);
		assert.equal(found(`const menu = await getMenu("primary")`).length, 1);
		assert.equal(found(`await v1("site", { menus: ["primary"] })`).length, 1);
	});

	it("allows the site's own code and settings", () => {
		for (const source of [
			`await getSiteSettingsWithCacheHint()`,
			`await call(handle, "site", {})`,
			`const menus = SITE_CONFIG.menus.primary.items`,
			`await getEmDashCollection("products", { limit: 12 })`,
			`await getEmDashEntry("faqs", "shipping")`,
		]) {
			assert.deepEqual(found(source), [], source);
		}
	});

	it("does not match page copy that merely contains a word", () => {
		assert.deepEqual(found(`const body = "our pages, theme and code"`), []);
		assert.deepEqual(found(`{ _type: "marketing_code", code: "…" }`), []);
	});

	it("keeps every pattern global and independently resettable", () => {
		for (const pattern of FORBIDDEN_CMS_READS) assert.equal(pattern.global, true);
	});
});
