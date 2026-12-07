/**
 * The listing page's sections, counted — not photographed.
 *
 * Prints the block count, the prose paragraph count and the Overview section's state for a
 * live page, and, when a saved copy of the previous render is given, the same counts for it:
 *
 *   node scripts/check-listing-sections.mjs http://127.0.0.1:4341/listings/kolmena [before.html]
 *
 * The saved copy is any HTML the old build served (curl it before rebuilding).
 */
import { readFileSync } from "node:fs";

const url = process.argv[2] ?? "http://127.0.0.1:4341/listings/kolmena";
const beforeFile = process.argv[3] ?? null;

const count = (html) => {
	const blocks = (html.match(/<article class="ca-listing-block"/g) ?? []).length;
	const prose = (html.match(/<p class="ca-prose">/g) ?? []).length;
	const section = /data-description[^>]*>([\s\S]*?)<\/article>/.exec(html);
	const text = section ? section[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim() : "";
	const declared = /data-description[^>]*data-paragraphs="(\d+)"/.exec(html)?.[1] ?? null;
	return {
		blocks,
		prose,
		overview: Boolean(section),
		declared: declared === null ? null : Number(declared),
		visibleTags: section ? /<[a-z/][^>]*>/i.test(section[1].replace(/<\/?(h2|p|article)[^>]*>/g, "")) : false,
		words: text ? text.split(" ").length : 0,
	};
};

const after = count(await (await fetch(url)).text());
console.log(`${url}\n  after  ${JSON.stringify(after)}`);
if (beforeFile) {
	const before = count(readFileSync(beforeFile, "utf8"));
	console.log(`  before ${JSON.stringify(before)}`);
	console.log(`  change blocks ${before.blocks} → ${after.blocks} · prose paragraphs ${before.prose} → ${after.prose}`);
}
const ok = after.overview ? after.prose === after.declared && !after.visibleTags : true;
console.log(`  ${ok ? "ok" : "FAIL"}: ${after.overview ? `${after.prose} paragraph(s), none carrying markup` : "no Overview section"}`);
process.exit(ok ? 0 : 1);
