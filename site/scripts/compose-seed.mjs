#!/usr/bin/env node
/**
 * seed/seed.json = seed/base.json + every design's section types (src/designs/<id>/blocks.json).
 * Run before every build (npm run build does). A design's section types are named <id>_<name>;
 * pages accept all of them, and the theme's "design" field lists every design.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";

const root = new URL("../", import.meta.url);
const base = JSON.parse(readFileSync(new URL("seed/base.json", root), "utf8"));
const dir = new URL("../front/src/designs/", root);
const designs = readdirSync(dir, { withFileTypes: true })
	.filter((d) => d.isDirectory() && existsSync(new URL(`${d.name}/design.json`, dir)))
	.map((d) => d.name)
	.sort();

const blockTypes = [...base.blockTypes];
for (const id of designs) {
	const file = new URL(`${id}/blocks.json`, dir);
	if (!existsSync(file)) continue;
	for (const block of JSON.parse(readFileSync(file, "utf8"))) {
		if (!block.slug.startsWith(`${id}_`)) throw new Error(`${id}/blocks.json: section type "${block.slug}" must start with "${id}_"`);
		for (const version of block.versions ?? []) {
			const seen = new Set();
			for (const field of version.fields ?? []) {
				if (seen.has(field.slug)) throw new Error(`${id}/blocks.json: ${block.slug} v${version.version} has the field "${field.slug}" twice`);
				seen.add(field.slug);
			}
		}
		blockTypes.push({ category: "Design", currentVersion: 1, ...block });
	}
}
const pages = base.collections.find((c) => c.slug === "pages");
const content = pages.fields.find((f) => f.slug === "content");
content.validation.allowedTypes = [...new Set([...content.validation.allowedTypes, ...blockTypes.map((b) => b.slug)])];
content.validation.maxItems = 24;
const theme = base.collections.find((c) => c.slug === "theme");
const designField = theme.fields.find((f) => f.slug === "design");
if (designField) designField.options = ["", ...designs];

writeFileSync(new URL("seed/seed.json", root), JSON.stringify({ ...base, blockTypes }, null, "\t") + "\n");
console.log(`seed: ${designs.length} designs (${designs.join(", ")}), ${blockTypes.length} section types`);
