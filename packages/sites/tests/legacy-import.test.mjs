import test from "node:test";
import assert from "node:assert/strict";

import { closeFirstBuild, parseArgs } from "../scripts/import-legacy.mjs";
import {
	buildPlanSummary,
	categoryCriteriaData,
	classifyImageKind,
	categoryStatus,
	contactFormEntryData,
	contactFormStatus,
	effectiveMediaMetadata,
	entryStatus,
	factRowsForLocale,
	formatLegacyPrice,
	lexicalToPortableText,
	localeOrder,
	mapCategoryTerms,
	mapNavigation,
	mapSettings,
	mediaMetadataData,
	mediaR2Keys,
	normalizeLegacyFocalPoint,
	pageContentBlocks,
	parseJson,
	portableTextToPlainText,
	productFieldsForLocale,
	settingsDetailsData,
	settingsDetailsLocales,
	settingsDetailsStatus,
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
	assert.equal(menus[0].locale, "en");
	assert.equal(menus[1].locale, "en");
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

test("mapNavigation includes a non-English default locale explicitly", () => {
	const menus = mapNavigation({
		locale: "es",
		navigation: { locales: { es: { items: [{ label: "Inicio", href: "/" }], footer: [] } } },
	});
	assert.equal(menus[0].locale, "es");
	assert.equal(menus[1].locale, "es");
});

test("normalizeLegacyFocalPoint converts 0..100 percentages to 0..1", () => {
	assert.deepEqual(normalizeLegacyFocalPoint(50, 50), { focalX: 0.5, focalY: 0.5 });
	assert.deepEqual(normalizeLegacyFocalPoint(0, 100), { focalX: 0, focalY: 1 });
	assert.equal(normalizeLegacyFocalPoint(null, 50), undefined);
	assert.equal(normalizeLegacyFocalPoint(101, 50), undefined);
});

test("classifyImageKind mirrors the front image-kind derivation order and guards", () => {
	assert.equal(classifyImageKind(null), "unknown");
	assert.equal(classifyImageKind({ description: "Photograph of a living room", tags: ["interior"], quality_notes: [] }), "photograph");
	// Construction beats showroom and render; showroom beats render.
	assert.equal(classifyImageKind({ description: "A 3D render of a showroom under construction", tags: [] }), "construction");
	assert.equal(classifyImageKind({ description: "A 3D render of the model apartment", tags: [] }), "showroom");
	assert.equal(classifyImageKind({ description: "Interior", tags: ["architectural visualization"] }), "render");
	// Lone ambiguous construction tags do not count without concrete in the description.
	assert.equal(classifyImageKind({ description: "Finished lobby", tags: ["construction", "unfinished", "scaffolding"] }), "photograph");
	assert.equal(classifyImageKind({ description: "Bare concrete lobby", tags: ["construction", "unfinished", "scaffolding"] }), "construction");
	// Quality notes can only raise a photograph to render, not construction.
	assert.equal(classifyImageKind({ description: "Interior", tags: [], quality_notes: ["looks like a render"] }), "render");
	assert.equal(classifyImageKind({ description: "Interior", tags: [], quality_notes: ["construction site nearby"] }), "render");
});

test("mediaMetadataData stores the generic image_kind field alongside the EmDash media id", () => {
	const data = mediaMetadataData(
		{ id: 7, filename: "house.jpg", source_id: "media:7", analysis: { description: "Showroom model apartment", tags: [] } },
		"01MEDIAID",
	);
	assert.deepEqual(data, {
		title: "house.jpg",
		media_id: "01MEDIAID",
		filename: "house.jpg",
		source_id: "media:7",
		image_kind: "showroom",
	});
	assert.equal(mediaMetadataData({ id: 8, filename: null, analysis: null }, "01OTHER").image_kind, "unknown");
	assert.equal(mediaMetadataData({ id: 8, filename: null, analysis: null }, "01OTHER").title, "media-8");
});

test("effectiveMediaMetadata prefers default-locale alt/caption and falls back to base or other locales", () => {
	const row = { id: 1, filename: "a.jpg", alt: "Base alt", description: "Base caption", focal_x: 25, focal_y: 75 };
	assert.deepEqual(
		effectiveMediaMetadata(row, { en: { locale: "en", alt: "English alt", description: "English caption" }, es: { locale: "es", alt: "Spanish alt", description: null } }, "es"),
		{ alt: "Spanish alt", caption: "English caption", focalX: 0.25, focalY: 0.75 },
	);
	assert.deepEqual(
		effectiveMediaMetadata({ id: 2, filename: "b.jpg", focal_x: null, focal_y: null }, undefined, "en"),
		{},
	);
	assert.deepEqual(effectiveMediaMetadata(row, undefined, "en"), { alt: "Base alt", caption: "Base caption", focalX: 0.25, focalY: 0.75 });
});

test("productFieldsForLocale keeps locale overrides and falls back to base catalog columns", () => {
	const product = {
		id: 1,
		published: true,
		status: "published",
		priceMinor: 14080300,
		currency: "USD",
		locationCity: "Tulum",
		locationRegion: "Region 15",
		locationNeighbourhood: null,
		locationPostalCode: null,
		locationCountryCode: "MX",
		latitude: 20.18,
		longitude: -87.47,
		locales: {
			en: { locale: "en", slug: "a", title: "A", availability: "Ready", priceMinor: null, locationCity: null },
			es: { locale: "es", slug: "a", title: "A es", availability: "Listo", priceMinor: 15000000, locationCity: "Playa del Carmen" },
		},
	};
	const en = productFieldsForLocale(product, "en");
	assert.equal(en.priceMinor, 14080300);
	assert.equal(en.locationCity, "Tulum");
	assert.equal(en.availability, "Ready");
	assert.equal(en.latitude, 20.18);
	const es = productFieldsForLocale(product, "es");
	assert.equal(es.priceMinor, 15000000);
	assert.equal(es.locationCity, "Playa del Carmen");
	assert.equal(es.currency, "USD");
});

test("factRowsForLocale maps all attributes with locale label fallback, filterable and status", () => {
	const attributes = [
		{
			id: 2, productId: 1, key: "bedrooms-min", valueType: "number", valueText: null, valueNumber: 2, valueBoolean: null,
			unit: null, group: "facts", filterable: true, published: true, status: "published",
			labels: { en: "Bedrooms (minimum)", es: "Recámaras (mínimo)" },
		},
		{
			id: 1, productId: 1, key: "amenities", valueType: "text", valueText: "pool", valueNumber: null, valueBoolean: null,
			unit: null, group: "facts", filterable: false, published: true, status: "draft",
			labels: { en: "Amenities" },
		},
	];
	const es = factRowsForLocale(attributes, "es", "en");
	assert.deepEqual(es.map((row) => row.key), ["amenities", "bedrooms-min"]);
	assert.equal(es[0].label, "Amenities");
	assert.equal(es[0].status, "draft");
	assert.equal(es[0].filterable, false);
	assert.equal(es[0].value_text, "pool");
	assert.equal(es[1].label, "Recámaras (mínimo)");
	assert.equal(es[1].value_number, 2);
	assert.equal(es[1].filterable, true);
	assert.equal(es[1].value_text, undefined);
});

test("settings detail helpers map all legacy settings fields and preserve draft status", () => {
	const row = {
		_status: "draft",
		site_name: "Superincompetence",
		description: "Description",
		tagline: "Tagline",
		journal_title: "The Archive",
		journal_description: "Notes",
		contact_label: "Talk",
		email: "hello@example.com",
		tiktok_url: "https://tiktok.com/@x",
		footer_note: "Note",
	};
	const data = settingsDetailsData(row);
	assert.equal(data.site_name, "Superincompetence");
	assert.equal(data.journal_title, "The Archive");
	assert.equal(data.journal_description, "Notes");
	assert.equal(data.email, "hello@example.com");
	assert.equal(settingsDetailsStatus(row), "draft");
	assert.equal(settingsDetailsStatus({ _status: "published" }), "published");
	const entries = settingsDetailsLocales(
		{ en: { ...row, _status: "published", logo_id: 3 }, es: { ...row, site_name: "Nombre", logo_id: null } },
		"es",
	);
	assert.deepEqual(entries.map((entry) => entry.locale), ["es", "en"]);
	assert.equal(entries[0].status, "draft");
	assert.equal(entries[0].logoId, undefined);
	assert.equal(entries[1].status, "published");
	assert.equal(entries[1].logoId, 3);
});

test("category criteria and contact form helpers map locale fields and statuses", () => {
	const category = {
		id: 4,
		sourceId: "productCategories:colosio",
		sourceUrl: null,
		canonicalUrl: "https://example.com/collections/colosio/",
		published: true,
		status: "published",
		locales: {
			en: { title: "Colosio", slug: "colosio", description: "Desc", criteriaCity: "Playa del Carmen", criteriaRegion: "Colosio", criteriaPriceMaxMinor: 100000000 },
			es: { title: "Colosio es", slug: "colosio", criteriaCity: "Playa del Carmen", criteriaRegion: "Colosio", criteriaAvailability: "Ready", criteriaPriceMinMinor: 0 },
		},
	};
	assert.equal(categoryStatus(category), "published");
	const es = categoryCriteriaData(category, "es");
	assert.equal(es.title, "Colosio es");
	assert.equal(es.city, "Playa del Carmen");
	assert.equal(es.region, "Colosio");
	assert.equal(es.availability, "Ready");
	assert.equal(es.price_min_minor, 0);
	assert.equal(es.price_max_minor, undefined);
	assert.equal(es.source_id, "productCategories:colosio");
	assert.equal(categoryStatus({ ...category, status: "draft" }), "draft");

	const form = {
		id: 1,
		slug: "consulta-novia",
		enabled: true,
		status: "published",
		locales: { es: { title: "Consulta", intro: "Cuéntame", submitLabel: "Enviar", successMessage: "Gracias" } },
		fields: [
			{ id: "f2", key: "ha-email", order: 2, type: "email", mapsTo: "email", required: true, maxLength: 500, labels: { es: { label: "Correo", placeholder: "tu@correo.com" } } },
			{ id: "f1", key: "ha-name", order: 1, type: "text", mapsTo: "name", required: true, maxLength: 500, labels: { es: { label: "Nombre" } } },
		],
	};
	assert.equal(contactFormStatus(form), "published");
	const data = contactFormEntryData(form, "es", "es");
	assert.equal(data.title, "Consulta");
	assert.equal(data.enabled, true);
	assert.equal(data.submit_label, "Enviar");
	assert.deepEqual(data.fields.map((field) => [field.key, field.label, field.required]), [
		["ha-name", "Nombre", true],
		["ha-email", "Correo", true],
	]);
	assert.equal(data.fields[1].placeholder, "tu@correo.com");
	assert.equal(contactFormStatus({ ...form, enabled: false }), "draft");
});

test("buildPlanSummary reports mapped facts/gallery/settings, dropped analysis metadata and unmapped provenance", () => {
	const site = {
		defaultLocale: "en",
		locales: ["en", "es"],
		media: [
			{ id: 1, filename: "a.jpg", mime_type: "image/jpeg", width: 10, height: 10, alt: null, description: null, focal_x: 50, focal_y: 50, analysis: { description: "A 3D render of a living room", tags: [] } },
			{ id: 2, filename: "b.jpg", mime_type: "image/jpeg", width: 10, height: 10, alt: null, description: null, focal_x: null, focal_y: null, analysis: null },
		],
		mediaLocales: { 1: { en: { locale: "en", alt: "Alt A", description: "Cap A" } } },
		settings: {
			en: { _status: "draft", site_name: "Casa", journal_title: "Journal", journal_description: "Notes" },
			es: { _status: "draft", site_name: "Casa", journal_title: "Diario", journal_description: "Notas" },
		},
		pages: [],
		posts: [{ id: 1, published: true, status: "published", publishedAt: "2026-01-01T00:00:00.000Z", modifiedAt: "2026-01-02T00:00:00.000Z", locales: { en: { locale: "en", slug: "p", title: "P", author: "Ada" } } }],
		products: [{
			id: 3, published: true, status: "published", priceMinor: 1000, currency: "USD",
			locationCity: "Tulum", locationRegion: "Centro", latitude: 20.1, longitude: -87.4,
			locales: {
				en: { locale: "en", slug: "p1", title: "P1", availability: "Ready", priceMinor: null, locationCity: null },
				es: { locale: "es", slug: "p1-es", title: "P1 es", availability: "Listo", priceMinor: 2000, locationCity: "Tulum" },
			},
		}],
		productAttributes: [
			{ id: 1, productId: 3, key: "bedrooms-min", valueType: "number", valueText: null, valueNumber: 2, valueBoolean: null, unit: null, group: "facts", filterable: true, published: true, status: "published", labels: { en: "Bedrooms" } },
			{ id: 2, productId: 3, key: "amenities", valueType: "text", valueText: "pool", valueNumber: null, valueBoolean: null, unit: null, group: "facts", filterable: false, published: true, status: "published", labels: { en: "Amenities" } },
		],
		productGallery: [{ id: 1, productId: 3, order: 1, path: "gallery", locale: "en", mediaId: 1 }],
		postCategories: [],
		productCategories: [{
			id: 1, sourceId: "productCategories:c", canonicalUrl: "https://example.com/collections/c/", published: true, status: "published",
			locales: { en: { title: "C", slug: "c", criteriaCity: "Tulum", criteriaPriceMaxMinor: 100000000 }, es: { title: "C es", slug: "c", criteriaCity: "Tulum" } },
		}],
		contactForms: [{
			id: 1, slug: "form", enabled: true, status: "published",
			locales: { es: { title: "Formulario" } },
			fields: [{ id: "f", key: "k", order: 1, type: "text", mapsTo: "name", required: true, maxLength: 10, labels: { es: { label: "Nombre" } } }],
		}],
		navigation: { locales: {} },
		droppedMediaStats: {
			columns: { ocr_text: 1, analysis: 2, source_url: 1 },
			tables: { media_tags: 4, media_quality_notes: 0, media_dominant_colors: 3, media_suggested_uses: 0 },
		},
	};
	const report = buildPlanSummary(site);
	assert.equal(report.mapped.posts.authorRows, 1);
	assert.equal(report.mapped.posts.modifiedAtRows, 1);
	assert.equal(report.mapped.products.prices.priceMinorRows, 2);
	assert.equal(report.mapped.products.facts.rows, 2);
	assert.equal(report.mapped.products.facts.keys, 2);
	assert.deepEqual(report.mapped.products.facts.keyList, ["amenities", "bedrooms-min"]);
	assert.equal(report.mapped.products.facts.filterable, 1);
	assert.equal(report.mapped.products.gallery.rows, 1);
	assert.equal(report.mapped.products.gallery.products, 1);
	assert.equal(report.mapped.media.alt, 1);
	assert.equal(report.mapped.media.caption, 1);
	assert.equal(report.mapped.media.focal, 1);
	assert.deepEqual(report.mapped.media.imageKind, { photograph: 0, render: 1, showroom: 0, construction: 0, unknown: 1 });
	assert.equal(report.mapped.media.imageKindRows, 2);
	assert.equal(report.mapped.media.fields.includes("image_kind"), true);
	assert.equal(report.mapped.settings.detailEntries, 2);
	assert.deepEqual(report.mapped.settings.detailStatuses, { en: "draft", es: "draft" });
	assert.equal(report.mapped.settings.detailFields.includes("journal_title"), true);
	assert.equal(report.mapped.categories.criteria.entries, 2);
	assert.equal(report.mapped.contactForms.count, 1);
	assert.equal(report.mapped.contactForms.fields, 1);
	const ocr = report.dropped.find((item) => item.source === "media.ocr_text");
	assert.equal(ocr.rows, 1);
	assert.match(ocr.reason, /pure analysis metadata/);
	const tags = report.dropped.find((item) => item.source === "media_tags");
	assert.equal(tags.rows, 4);
	assert.equal(report.dropped.some((item) => item.source === "media.analysis"), true);
	assert.deepEqual(report.unmapped, [{ source: "media.source_url", rows: 1, reason: report.unmapped[0].reason }]);
	assert.match(report.platform.contact.endpoint, /wh-events-v1/);
	assert.match(report.platform.contact.formDefinitions, /no generic engine form-definition/);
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
	const plan = parseArgs(["--legacy-d1", d1, "--legacy-r2", "legacy-media", "--plan", "--default-locale", "es"]);
	assert.equal(plan.plan, true);
	assert.equal(plan.dryRun, true);
	assert.equal(plan.site, null);
	assert.equal(plan.defaultLocale, "es");
	const dry = parseArgs(["--legacy-d1", d1, "--legacy-r2", "legacy-media", "--site", "import-site", "--dry-run"]);
	assert.equal(dry.dryRun, true);
	assert.equal(dry.site, "import-site");
	assert.throws(() => parseArgs(["--legacy-d1", d1, "--legacy-r2", "legacy-media", "--dry-run"]), /--site is required/);
});

test("closeFirstBuild closes the target site's first build through the ops route before writing", async () => {
	const calls = [];
	const result = await closeFirstBuild({
		dashboardUrl: "https://app.weareheadless.com/",
		opsToken: "ops-token-fixture",
		siteId: "astrid-rincon-6b89",
		fetchImpl: async (url, init) => {
			calls.push({ url, init });
			return { ok: true, status: 200, text: async () => JSON.stringify({ siteId: "astrid-rincon-6b89", closed: true }) };
		},
	});
	assert.equal(calls.length, 1);
	assert.equal(calls[0].url, "https://app.weareheadless.com/api/ops/close-first-build");
	assert.equal(calls[0].init.method, "POST");
	assert.equal(calls[0].init.headers.authorization, "Bearer ops-token-fixture");
	assert.deepEqual(JSON.parse(calls[0].init.body), { siteId: "astrid-rincon-6b89" });
	assert.deepEqual(result, { siteId: "astrid-rincon-6b89", closed: true });
});

test("closeFirstBuild fails closed without a token and when the route refuses, so an import writes nothing", async () => {
	await assert.rejects(
		() => closeFirstBuild({ dashboardUrl: "https://app.weareheadless.com", opsToken: "", siteId: "import-site" }),
		/OPS_TOKEN is required/,
	);
	await assert.rejects(
		() =>
			closeFirstBuild({
				dashboardUrl: "https://app.weareheadless.com",
				opsToken: "ops-token-fixture",
				siteId: "import-site",
				fetchImpl: async () => ({ ok: false, status: 500, text: async () => "the ops route failed" }),
			}),
		/close first build for import-site → 500/,
	);
});
