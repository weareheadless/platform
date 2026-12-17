import test from "node:test";
import assert from "node:assert/strict";

import { parseArgs } from "../scripts/import-legacy.mjs";
import {
	entryStatus,
	formatLegacyPrice,
	lexicalToPortableText,
	localeOrder,
	mapCategoryTerms,
	mapNavigation,
	mapSettings,
	mediaR2Keys,
	pageContentBlocks,
	parseJson,
	portableTextToPlainText,
} from "../src/legacy-import.ts";

const lexical = (children) => JSON.stringify({ root: { type: "root", children } });

test("lexicalToPortableText maps headings, paragraphs, marks, links, lists and quotes", () => {
	const body = lexical([
		{
			type: "heading",
			tag: "h2",
			children: [{ type: "text", text: "A heading", format: 0 }],
		},
		{
			type: "paragraph",
			children: [
				{ type: "text", text: "Bold ", format: 1 },
				{ type: "text", text: "italic", format: 2 },
				{ type: "text", text: " link", format: 0 },
				{ type: "link", fields: { url: "/about" }, children: [{ type: "text", text: " here", format: 0 }] },
			],
		},
		{
			type: "list",
			listType: "number",
			children: [
				{ type: "listitem", children: [{ type: "text", text: "First", format: 0 }] },
				{ type: "listitem", children: [{ type: "text", text: "Second", format: 0 }] },
			],
		},
		{ type: "quote", children: [{ type: "text", text: "Quiet mind", format: 2 }] },
		{ type: "paragraph", children: [{ type: "text", text: "", format: 0 }] },
	]);
	const blocks = lexicalToPortableText(body);
	assert.deepEqual(
		blocks.map((block) => [block._type, block.style, block.listItem ?? null]),
		[
			["block", "h2", null],
			["block", "normal", null],
			["block", "normal", "number"],
			["block", "normal", "number"],
			["block", "blockquote", null],
		],
	);
	const paragraph = blocks[1];
	assert.equal(paragraph._type, "block");
	assert.deepEqual(paragraph.children.map((span) => span.text), ["Bold ", "italic", " link", " here"]);
	assert.deepEqual(paragraph.children[0].marks, ["strong"]);
	assert.deepEqual(paragraph.children[1].marks, ["em"]);
	const linkMark = paragraph.markDefs.find((def) => def._type === "link");
	assert.equal(linkMark.href, "/about");
	assert.ok(paragraph.children[3].marks.includes(linkMark._key));
	assert.equal(portableTextToPlainText(blocks).split("\n")[0], "A heading");
	assert.equal(portableTextToPlainText(blocks).split("\n")[1], "Bold italic link here");
	assert.equal(blocks[2].children[0].text, "First");
	assert.equal(blocks[2].children[0].marks, undefined);
});

test("lexicalToPortableText tolerates malformed, empty and non-lexical input", () => {
	assert.deepEqual(lexicalToPortableText(null), []);
	assert.deepEqual(lexicalToPortableText("not json"), []);
	assert.deepEqual(lexicalToPortableText(""), []);
	assert.deepEqual(lexicalToPortableText({ root: { children: [] } }), []);
});

test("pageContentBlocks maps sections, entry kinds, links, lists and images into one marketing_text block", () => {
	const media = new Map([[7, { id: "media-7", src: "/_emdash/api/media/file/guide.jpg", width: 800, height: 600, alt: "Guide" }]]);
	const blocks = pageContentBlocks({
		title: "About",
		summary: "Short intro",
		featuredImage: { id: "media-9", src: "/_emdash/api/media/file/hero.jpg", width: 1200, height: 800, alt: "Hero" },
		media,
		sections: [
			{
				key: "about.hero",
				label: "Hero",
				entries: [
					{ key: "hero.heading", blockType: "helloAdaHeading", order: 1, text: "Meet Peter", level: "h2" },
					{ key: "hero.lead", blockType: "helloAdaParagraph", order: 2, text: "One-to-one coaching" },
					{ key: "hero.action", blockType: "helloAdaLink", order: 3, text: "Train with Peter", href: "https://wa.me/1" },
					{ key: "hero.portrait", blockType: "helloAdaImage", order: 4, imageId: 7, alt: "Portrait", caption: "At the cenote" },
					{
						key: "hero.list",
						blockType: "helloAdaContentList",
						order: 5,
						items: [
							{ key: "item-1", order: 1, title: "Playa del Carmen", body: "Cenotes and line", linkText: "Read", href: "/blog" },
						],
					},
					{ key: "hero.form", blockType: "helloAdaContactForm", order: 6 },
				],
			},
		],
	});
	assert.equal(blocks.length, 1);
	assert.equal(blocks[0]._type, "marketing_text");
	assert.equal(blocks[0]._version, 1);
	const body = blocks[0].body;
	const featured = body.find((node) => node._type === "image" && node.asset._ref === "media-9");
	assert.equal(featured.alt, "Hero");
	assert.ok(body.some((node) => node._type === "block" && node.style === "h2" && node.children[0].text === "Meet Peter"));
	assert.ok(body.some((node) => node._type === "block" && node.children[0].text === "Hero"));
	const link = body.find((node) => node._type === "block" && node.children.some((child) => child.text === "Train with Peter"));
	assert.equal(link.markDefs[0].href, "https://wa.me/1");
	const image = body.find((node) => node._type === "image" && node.asset._ref === "media-7");
	assert.equal(image.asset._ref, "media-7");
	assert.equal(image.asset.url, "/_emdash/api/media/file/guide.jpg");
	assert.equal(image.alt, "Portrait");
	assert.equal(image.caption, "At the cenote");
	assert.ok(body.some((node) => node._type === "block" && node.children[0].text === "Playa del Carmen"));
	assert.ok(!JSON.stringify(body).includes("helloAdaContactForm"));
});

test("pageContentBlocks keeps title-only pages empty and throws for a missing image entry", () => {
	assert.deepEqual(pageContentBlocks({ title: "Empty", sections: [], media: new Map() }), []);
	assert.throws(
		() =>
			pageContentBlocks({
				title: "Page",
				sections: [{ key: "s", label: "", entries: [{ key: "img", blockType: "helloAdaImage", order: 1, imageId: 99 }] }],
				media: new Map(),
			}),
		/legacy media 99/,
	);
});

test("formatLegacyPrice renders numeric prices with currency", () => {
	assert.equal(formatLegacyPrice(45, "USD"), "USD 45");
	assert.equal(formatLegacyPrice(1250, "MXN"), "MXN 1,250");
	assert.equal(formatLegacyPrice(19.5, "usd"), "usd 19.5");
	assert.equal(formatLegacyPrice(null, "USD"), undefined);
	assert.equal(formatLegacyPrice("not a number", "USD"), undefined);
});

test("mediaR2Keys prefers filename and decodes the legacy media URL", () => {
	assert.deepEqual(mediaR2Keys({ id: 1, filename: "hero.jpg", url: "/api/media/file/hero.jpg" }), ["hero.jpg"]);
	assert.deepEqual(
		mediaR2Keys({ id: 2, filename: null, url: "/api/media/file/WhatsApp%20Image%20(1).jpeg" }),
		["WhatsApp Image (1).jpeg"],
	);
	assert.deepEqual(mediaR2Keys({ id: 3, filename: "a.jpg", url: "/api/media/file/a%20copy.jpg" }), ["a.jpg", "a copy.jpg"]);
});

test("mapSettings maps title, tagline, supported social links, logo and OG image", () => {
	const settings = mapSettings({
		defaultLocale: "en",
		settings: {
			en: {
				site_name: "OceanicVibes",
				tagline: "Blue water. Clear mind.",
				instagram_url: "https://instagram.com/x",
				facebook_url: "https://facebook.com/x",
				tiktok_url: "https://tiktok.com/@x",
				logo_id: 3,
				default_social_image_id: 1,
				_status: "published",
			},
		},
		mediaIdByLegacy: new Map([
			[3, "media-logo"],
			[1, "media-hero"],
		]),
	});
	assert.equal(settings.title, "OceanicVibes");
	assert.equal(settings.staging, false);
	assert.equal(settings.tagline, "Blue water. Clear mind.");
	assert.deepEqual(settings.social, { facebook: "https://facebook.com/x", instagram: "https://instagram.com/x" });
	assert.equal(settings.social.tiktok, undefined);
	assert.deepEqual(settings.logo, { mediaId: "media-logo" });
	assert.deepEqual(settings.seo, { defaultOgImage: { mediaId: "media-hero" } });
});

test("mapNavigation maps visible items, keeps destination and filters hidden rows", () => {
	const menus = mapNavigation({
		locale: "en",
		navigation: {
			locales: {
				en: {
					items: [
						{ key: "a", label: "Philosophy", href: "#philosophy", visible: true },
						{ key: "b", label: "Hidden", href: "/hidden", visible: false },
						{ key: "c", label: "No href", href: "  ", visible: true },
						{ key: "d", label: "Journal", href: "/blog", visible: true },
						{ key: "e", label: "Instagram", href: "https://instagram.com/x", external: true, visible: true },
					],
					footer: [{ key: "f", label: "Journal", href: "/blog" }],
				},
			},
		},
	});
	assert.equal(menus.length, 2);
	assert.equal(menus[0].name, "primary");
	assert.deepEqual(
		menus[0].items.map((item) => ({ label: item.label, url: item.customUrl, target: item.target ?? null, sortOrder: item.sortOrder })),
		[
			{ label: "Philosophy", url: "#philosophy", target: null, sortOrder: 0 },
			{ label: "Journal", url: "/blog", target: null, sortOrder: 1 },
			{ label: "Instagram", url: "https://instagram.com/x", target: "_blank", sortOrder: 2 },
		],
	);
	assert.equal(menus[0].locale, undefined);
	assert.equal(menus[1].name, "footer_company");
	assert.equal(menus[1].items.length, 1);
});

test("mapCategoryTerms maps one locale of categories to taxonomy terms", () => {
	const map = mapCategoryTerms({
		taxonomy: "product_category",
		collection: "products",
		locale: "es",
		categories: [
			{ id: 1, locales: { es: { title: "Cenotes", slug: "cenotes", description: "Buceo en cenotes" }, en: { title: "Cenotes", slug: "cenotes" } } },
			{ id: 2, locales: { es: { title: "Sin slug", slug: null } } },
			{ id: 3, locales: { es: { title: "Playa", slug: "playa", summary: "Mar" } } },
		],
	});
	assert.equal(map.name, "product_category");
	assert.equal(map.collection, undefined);
	assert.deepEqual(map.collections, ["products"]);
	assert.equal(map.locale, "es");
	assert.deepEqual(map.terms, [
		{ slug: "cenotes", label: "Cenotes", description: "Buceo en cenotes" },
		{ slug: "playa", label: "Playa", description: "Mar" },
	]);
});

test("localeOrder puts the default first then sorts the rest", () => {
	assert.deepEqual(localeOrder(["fr", "en", "es"], "es"), ["es", "en", "fr"]);
	assert.deepEqual(localeOrder(["en", "en"], "en"), ["en"]);
	assert.deepEqual(localeOrder([], "en"), []);
});

test("entryStatus and parseJson handle legacy values", () => {
	assert.equal(entryStatus({ status: "published", published: true }), "published");
	assert.equal(entryStatus({ status: "draft", published: true }), "draft");
	assert.equal(entryStatus({ status: "published", published: false }), "draft");
	assert.deepEqual(parseJson('{"a":1}', null), { a: 1 });
	assert.deepEqual(parseJson("bad", { fallback: true }), { fallback: true });
	assert.deepEqual(parseJson({ a: 2 }, null), { a: 2 });
});

test("--plan is a read-only plan with no target site; --dry-run still accepts a target site id", () => {
	const d1 = "56d3f277-fbaf-43d4-91e5-b3a195653a05";
	const plan = parseArgs(["--legacy-d1", d1, "--legacy-r2", "legacy-media", "--plan"]);
	assert.equal(plan.plan, true);
	assert.equal(plan.dryRun, true);
	assert.equal(plan.site, null);
	const dry = parseArgs(["--legacy-d1", d1, "--legacy-r2", "legacy-media", "--site", "import-site", "--dry-run"]);
	assert.equal(dry.dryRun, true);
	assert.equal(dry.site, "import-site");
	assert.throws(() => parseArgs(["--legacy-d1", d1, "--legacy-r2", "legacy-media", "--dry-run"]), /--site is required/);
});
