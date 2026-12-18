#!/usr/bin/env node
/**
 * seed/seed.json = seed/base.json.
 *
 * SITE-STANDARD rule 6: one schema for every site, collection types only. Page copy, design and
 * code are the front's source (rules 1 and 2), so there are no `pages`, `theme` or `code`
 * collections, no page-section blockTypes and no CMS menu seed to compose in. The script still
 * exists because the build (`npm run build`) and active sites' schema sync read `seed/seed.json`.
 */
import { readFileSync, writeFileSync } from "node:fs";

const root = new URL("../", import.meta.url);
const base = JSON.parse(readFileSync(new URL("seed/base.json", root), "utf8"));

const allowed = (base.collections ?? []).filter((collection) => ["pages", "theme", "code"].includes(collection.slug) === false);
if (allowed.length !== (base.collections ?? []).length) {
	throw new Error("seed/base.json must not declare pages, theme or code: page copy, design and code are the front's source");
}
if (base.blockTypes && base.blockTypes.length > 0) throw new Error("seed/base.json must not declare page-section blockTypes: pages are code");
if (base.menus && base.menus.length > 0) throw new Error("seed/base.json must not seed CMS menus: navigation labels are code");
if (base.content && Object.keys(base.content).length > 0) throw new Error("seed/base.json must not seed CMS content; collections start empty (SITE-STANDARD rule 6)");

writeFileSync(new URL("seed/seed.json", root), JSON.stringify(base, null, "\t") + "\n");
console.log(`seed: ${allowed.length} collection types, no page/theme/code collections`);
