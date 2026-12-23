/**
 * SITE-STANDARD rules 1 and 2: a front's pages, theme, code and menus are its own source, so
 * packaging must refuse a front that asks the CMS for one of them. These are the reads a front
 * could plausibly reintroduce; each is matched by the call it names, not by incidental copy.
 */
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { FORBIDDEN_CMS_READS, findForbiddenCmsReads, readDesigns } from "../src/front-artifact.ts";

const found = (source) => findForbiddenCmsReads({ "front/page.mjs": source }).map((hit) => hit.match);

describe("forbidden CMS reads", () => {
	it("includes only HTTPS design demos from design.json", async () => {
		const dir = await mkdtemp(join(tmpdir(), "design-demo-"));
		try {
			for (const [id, demo] of [["secure", "https://example.test"], ["insecure", "http://example.test"]]) {
				await mkdir(join(dir, id));
				await writeFile(join(dir, id, "design.json"), JSON.stringify({ name: id, tagline: id, demo }));
				await writeFile(join(dir, id, "recipe.md"), "");
			}
			const designs = await readDesigns(dir);
			assert.equal(designs.secure?.demo, "https://example.test");
			assert.equal("demo" in designs.insecure, false);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});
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

/**
 * Every design ships a starter (`src/designs/<id>/site/`) that the first build copies over the
 * site's `src/site/`. Those files end up in a real site's front, and packaging refuses a front
 * that reads page copy, theme or code from the CMS — so a starter that did would make every site
 * built on that design unpublishable. The check runs on the starter source, before any build.
 */
const starters = fileURLToPath(new URL("../../../front/src/designs/", import.meta.url));

async function sourceFiles(dir) {
	const files = [];
	for (const entry of await readdir(dir, { withFileTypes: true })) {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) files.push(...(await sourceFiles(path)));
		else if (/\.(ts|tsx|js|mjs|astro)$/.test(entry.name)) files.push(path);
	}
	return files;
}

describe("design starters", () => {
	it("read no page copy, theme, code or menus from the CMS", async () => {
		const designs = (await readdir(starters, { withFileTypes: true })).filter((entry) => entry.isDirectory() && !entry.name.startsWith("_"));
		assert.ok(designs.length >= 6, `found ${designs.length} designs`);
		for (const design of designs) {
			const files = await sourceFiles(join(starters, design.name, "site"));
			assert.ok(files.length > 0, `${design.name} ships no starter`);
			for (const file of files) {
				const name = relative(starters, file).split("\\").join("/");
				const hits = findForbiddenCmsReads({ [name]: await readFile(file, "utf8") });
				assert.deepEqual(hits, [], `${name} reads the CMS for its own source`);
			}
		}
	});
});
