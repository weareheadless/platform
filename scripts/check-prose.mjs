/**
 * The listing description, rendered: three inputs through the same helper the page uses.
 *
 *   node --experimental-strip-types scripts/check-prose.mjs
 *
 * Asserts the rendered paragraph output, not a screenshot: a plain multi-paragraph value
 * becomes N <p>; an HTML value becomes paragraphs with no tag text; a fixture value renders
 * no Overview section at all.
 */
import { proseParagraphs } from "../front/src/designs/atlas/lib/prose.ts";

const cases = [
	{
		name: "plain multi-paragraph",
		input: "Two towers, 48 homes.\n\nDelivery is phased: tower A first.\n\nPrices include the parking space.",
		paragraphs: 3,
		absent: false,
		mustNotContain: ["<", ">"],
	},
	{
		name: "html string",
		input: "<p>One <strong>bold</strong> point.</p><p>Two more, with <em>emphasis</em>.</p>",
		paragraphs: 2,
		absent: false,
		mustNotContain: ["<p>", "</p>", "<strong>", "<em>"],
	},
	{
		name: "fixture text",
		input: "<p>alpha paragraph</p><p>beta <strong>bold</strong></p>",
		paragraphs: 0,
		absent: true,
		mustNotContain: ["alpha paragraph", "beta bold"],
	},
	{
		name: "markup only",
		input: "<p></p><div> </div>",
		paragraphs: 0,
		absent: true,
		mustNotContain: [],
	},
];

let failures = 0;
const render = (paragraphs) => paragraphs.map((text) => `<p class="ca-prose">${text}</p>`).join("");

for (const item of cases) {
	const paragraphs = proseParagraphs(item.input);
	const html = render(paragraphs);
	const body = paragraphs.join("\n");
	const problems = [];
	if (paragraphs.length !== item.paragraphs) problems.push(`expected ${item.paragraphs} paragraphs, got ${paragraphs.length}`);
	if (item.absent && html !== "") problems.push("expected no Overview markup, got some");
	if (!item.absent && html === "") problems.push("expected Overview markup, got none");
	if ((html.match(/<p class="ca-prose">/g) ?? []).length !== paragraphs.length) problems.push("paragraph markup count does not match the paragraph list");
	// The reader's text must not carry markup; the wrapper the page adds is expected.
	for (const bad of item.mustNotContain) if (body.includes(bad)) problems.push(`paragraph text still contains ${JSON.stringify(bad)}`);
	if (problems.length) failures += 1;
	console.log(`${problems.length ? "FAIL" : "ok  "} ${item.name.padEnd(22)} paragraphs:${paragraphs.length}  html:${html.slice(0, 90)}`);
	for (const problem of problems) console.log(`     ${problem}`);
}

console.log(`\n${cases.length} cases, ${failures} failed`);
process.exit(failures ? 1 : 0);
