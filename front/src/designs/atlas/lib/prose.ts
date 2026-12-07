/**
 * A listing's own description, as prose.
 *
 * The catalogue stores this field as plain text, but a record can carry the pipeline's own
 * markup or a fixture string. The page shows paragraphs a reader can read: tags are removed
 * (never printed), blank lines and line breaks become paragraphs, and a value that is only
 * markup, or a known fixture, produces no Overview at all rather than a block of noise.
 */

/** Fixture text that reached the catalogue from a seed record, not from a person. */
const FIXTURE = /alpha paragraph|lorem ipsum|beta bold/i;

const BLOCK = /<\s*\/?\s*(?:p|div|li|ul|ol|h[1-6]|blockquote|section|article|figure|figcaption|br)\b[^>]*>/gi;

const ENTITIES: Record<string, string> = {
	"&amp;": "&",
	"&lt;": "<",
	"&gt;": ">",
	"&quot;": '"',
	"&#39;": "'",
	"&apos;": "'",
	"&nbsp;": " ",
	"&middot;": "·",
	"&mdash;": "—",
	"&ndash;": "–",
};

/** Tags out, line structure kept: a block boundary becomes a line break, not a space. */
export function plainText(value: string): string {
	return value
		.replace(BLOCK, "\n")
		.replace(/<[^>]*>/g, "")
		.replace(/&(?:amp|lt|gt|quot|apos|nbsp|middot|mdash|ndash|#39);/g, (entity) => ENTITIES[entity] ?? entity)
		.replace(/\r\n?/g, "\n");
}

/** Paragraphs, in order, with markup removed. A fixture or markup-only value yields none. */
export function proseParagraphs(value: string | null | undefined): string[] {
	if (!value) return [];
	const text = plainText(value);
	const paragraphs = text
		.split(/\n+/)
		.map((line) => line.replace(/[ \t]+/g, " ").trim())
		.filter((line) => line.length > 1);
	if (!paragraphs.length) return [];
	const joined = paragraphs.join(" ");
	// Markup-only (nothing survived the strip) and known fixtures are not prose.
	if (FIXTURE.test(joined)) return [];
	if (!/[a-z0-9]/i.test(joined)) return [];
	return paragraphs;
}
