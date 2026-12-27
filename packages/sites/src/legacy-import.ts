/**
 * Pure mapping helpers for importing a legacy HelloAda Payload site into an EmDash site.
 *
 * The legacy side is the shared Payload schema (`@weareheadless/helloada-payload-core`):
 * pages/posts/products/postCategories/productCategories/media with *_locales tables,
 * site_settings + *_locales, navigation + navigation_items/footer + *_locales. The target is
 * the EmDash collections and endpoints the platform site already exposes:
 *
 *   legacy pages             -> EmDash `pages` (title + marketing_text blocks carrying Portable Text)
 *   legacy posts             -> EmDash `posts` (title, excerpt, cover, Portable Text body)
 *   legacy products          -> EmDash `products` (title, summary, price, image, Portable Text body)
 *   legacy postCategories    -> taxonomy `post_category` on `posts`
 *   legacy productCategories -> taxonomy `product_category` on `products`
 *   legacy media             -> uploaded to the site's media library (R2 copied by the script)
 *   legacy site_settings     -> EmDash site settings (title, tagline, logo, social, default OG image)
 *   legacy navigation        -> EmDash menus `primary` and `footer_company`, plus empty template
 *                               footer columns so no template links survive
 *   legacy locales           -> EmDash `locale` + `translationOf` on each entry; first locale is
 *                               the legacy default, other locale rows are translations
 *
 * Nothing here touches the network, filesystem or a database: the script reads the legacy D1 and
 * passes rows to these functions so this mapping is testable in isolation.
 */

export type LegacyMediaRow = {
	id: number;
	filename?: string | null;
	mime_type?: string | null;
	width?: number | null;
	height?: number | null;
	alt?: string | null;
	description?: string | null;
	url?: string | null;
	source_id?: string | null;
	focal_x?: number | null;
	focal_y?: number | null;
	/** Parsed legacy image analysis JSON (used only to derive image_kind). */
	analysis?: unknown;
};

export type LegacyMediaLocale = { locale: string; alt?: string | null; description?: string | null };

export type LegacyEntry = {
	key: string;
	blockType: string;
	order: number;
	label?: string;
	text?: string | null;
	href?: string | null;
	external?: boolean;
	newTab?: boolean;
	level?: string | null;
	imageId?: number | null;
	alt?: string | null;
	caption?: string | null;
	richText?: unknown;
	items?: LegacyListEntry[];
	formId?: number | null;
	bookingTypeId?: string | null;
};

export type LegacyListEntry = {
	key: string;
	order: number;
	title?: string | null;
	body?: string | null;
	linkText?: string | null;
	href?: string | null;
	imageId?: number | null;
	alt?: string | null;
};

export type LegacySection = {
	key: string;
	label: string;
	layout?: string | null;
	entries: LegacyEntry[];
};

export type LegacyDocumentLocale = {
	locale: string;
	title?: string | null;
	summary?: string | null;
	slug?: string | null;
	body?: unknown;
	seoTitle?: string | null;
	seoDescription?: string | null;
	seoImageId?: number | null;
	featuredImageId?: number | null;
	author?: string | null;
	availability?: string | null;
	locationAddress?: string | null;
	priceMinor?: number | null;
	locationCity?: string | null;
	locationRegion?: string | null;
	locationNeighbourhood?: string | null;
};

export type LegacyPage = {
	id: number;
	sourceId?: string | null;
	canonicalUrl?: string | null;
	published: boolean;
	status: string;
	featuredImageId?: number | null;
	updatedAt?: string | null;
	createdAt?: string | null;
	locales: Record<string, LegacyDocumentLocale>;
	sections: Record<string, LegacySection[]>;
};

export type LegacyPost = {
	id: number;
	sourceId?: string | null;
	canonicalUrl?: string | null;
	published: boolean;
	status: string;
	publishedAt?: string | null;
	modifiedAt?: string | null;
	categoryId?: number | null;
	author?: string | null;
	featuredImageId?: number | null;
	locales: Record<string, LegacyDocumentLocale>;
};

export type LegacyProduct = {
	id: number;
	sourceId?: string | null;
	canonicalUrl?: string | null;
	published: boolean;
	status: string;
	price?: number | null;
	currency?: string | null;
	priceMinor?: number | null;
	categoryId?: number | null;
	locationCity?: string | null;
	locationRegion?: string | null;
	locationNeighbourhood?: string | null;
	locationPostalCode?: string | null;
	locationCountryCode?: string | null;
	latitude?: number | null;
	longitude?: number | null;
	locales: Record<string, LegacyDocumentLocale>;
};

export type LegacyCategoryLocale = {
	title?: string | null;
	slug?: string | null;
	description?: string | null;
	summary?: string | null;
	seoTitle?: string | null;
	seoDescription?: string | null;
	criteriaCity?: string | null;
	criteriaRegion?: string | null;
	criteriaAvailability?: string | null;
	criteriaPriceMinMinor?: number | null;
	criteriaPriceMaxMinor?: number | null;
};

export type LegacyCategory = {
	id: number;
	sourceId?: string | null;
	sourceUrl?: string | null;
	canonicalUrl?: string | null;
	featuredImageId?: number | null;
	published?: boolean;
	status?: string;
	locales: Record<string, LegacyCategoryLocale>;
};

export type LegacyProductAttribute = {
	id: number;
	productId: number;
	sourceId?: string | null;
	key: string;
	valueType: string;
	valueText?: string | null;
	valueNumber?: number | null;
	valueBoolean?: boolean | null;
	unit?: string | null;
	group?: string | null;
	filterable: boolean;
	published: boolean;
	status: string;
	labels: Record<string, string>;
};

export type LegacyProductGalleryItem = {
	id: number;
	productId: number;
	order: number;
	path: string;
	locale: string;
	mediaId?: number | null;
};

export type LegacyContactFormField = {
	id: string;
	key: string;
	order: number;
	type: string;
	mapsTo: string;
	required: boolean;
	maxLength?: number | null;
	labels: Record<string, { label?: string | null; placeholder?: string | null }>;
};

export type LegacyContactForm = {
	id: number;
	slug: string;
	enabled: boolean;
	status: string;
	locales: Record<string, { title?: string | null; intro?: string | null; submitLabel?: string | null; successMessage?: string | null }>;
	fields: LegacyContactFormField[];
};

export type LegacyDroppedMediaStats = {
	/** Non-empty row counts for media columns that are not copied (analysis metadata and provenance). */
	columns: Record<string, number>;
	/** Row counts for media child tables that are not copied (analysis metadata). */
	tables: Record<string, number>;
};

export type LegacySetting = Record<string, Record<string, unknown>>;

export type LegacyNavItem = {
	key?: string;
	label: string;
	href: string;
	external?: boolean;
	visible?: boolean;
};

export type LegacyNavigation = {
	locales: Record<string, { items: LegacyNavItem[]; footer: LegacyNavItem[] }>;
};

export type LegacySite = {
	defaultLocale: string;
	locales: string[];
	media: LegacyMediaRow[];
	mediaLocales: Record<string, Record<string, LegacyMediaLocale>>;
	settings: LegacySetting;
	pages: LegacyPage[];
	posts: LegacyPost[];
	products: LegacyProduct[];
	productAttributes?: LegacyProductAttribute[];
	productGallery?: LegacyProductGalleryItem[];
	postCategories: LegacyCategory[];
	productCategories: LegacyCategory[];
	contactForms?: LegacyContactForm[];
	navigation: LegacyNavigation;
	droppedMediaStats?: LegacyDroppedMediaStats;
};

export type EmDashImage = { id: string; src: string; width?: number; height?: number; alt?: string };

export type PortableSpan = { _type: "span"; _key: string; text: string; marks?: string[] };
export type PortableMarkDef = { _key: string; _type: string; [key: string]: unknown };
export type PortableBlock = {
	_type: "block";
	_key: string;
	style: string;
	children: PortableSpan[];
	markDefs: PortableMarkDef[];
	listItem?: string;
	level?: number;
};
export type PortableImageBlock = {
	_type: "image";
	_key: string;
	asset: { _ref: string; url: string; _type?: string };
	alt?: string;
	caption?: string;
	width?: number;
	height?: number;
};
export type PortableBlockValue = PortableBlock | PortableImageBlock;

export type EmDashPageBlock =
	| { _type: "marketing_text"; _version: 1; _key: string; headline?: string; body: PortableBlockValue[] }
	| { _type: "marketing_hero"; _version: 1; _key: string; headline: string; subheadline?: string; image?: EmDashImage };

/** Deterministic JSON parser: Payload stores JSON text in SQLite columns. */
export function parseJson<T = unknown>(value: unknown, fallback: T): T {
	if (value === null || value === undefined) return fallback;
	if (typeof value === "object") return value as T;
	if (typeof value !== "string") return fallback;
	const text = value.trim();
	if (!text) return fallback;
	try {
		return JSON.parse(text) as T;
	} catch {
		return fallback;
	}
}

const bool = (value: unknown): boolean => value === true || value === 1 || value === "1" || value === "true";

const textOf = (value: unknown): string => (typeof value === "string" ? value.trim() : value === null || value === undefined ? "" : String(value).trim());

const keySuffix = (text: string): string => {
	let hash = 2166136261;
	for (let i = 0; i < text.length; i += 1) {
		hash ^= text.charCodeAt(i);
		hash = Math.imul(hash, 16777619);
	}
	return (hash >>> 0).toString(36);
};

/** Stable, unique-ish key for portable blocks: caller passes the counter. */
const blockKey = (prefix: string, counter: number, seed = ""): string => `${prefix}-${counter}-${keySuffix(seed)}`;

const LINK_MARKS = { bold: "strong", italic: "em", underline: "underline", strikethrough: "strike-through", code: "code" } as const;

function lexicalInline(node: unknown, marks: string[], markDefs: PortableMarkDef[], seed: string): PortableSpan[] {
	if (!node || typeof node !== "object") return [];
	const item = node as Record<string, unknown>;
	if (item.type === "text") {
		const text = typeof item.text === "string" ? item.text : "";
		if (!text) return [];
		const format = typeof item.format === "number" ? item.format : 0;
		const active = [...marks];
		for (const [bit, mark] of [
			[1, LINK_MARKS.bold],
			[2, LINK_MARKS.italic],
			[4, LINK_MARKS.strikethrough],
			[8, LINK_MARKS.underline],
			[16, LINK_MARKS.code],
		] as const) {
			if (format & bit) active.push(mark);
		}
		return [{ _type: "span", _key: blockKey("s", markDefs.length + active.length, `${seed}:${text}`), text, ...(active.length ? { marks: [...new Set(active)] } : {}) }];
	}
	if (item.type === "linebreak") return [{ _type: "span", _key: blockKey("s", markDefs.length, `${seed}:br`), text: "\n" }];
	if (item.type === "link" || item.type === "autolink") {
		const fields = (item.fields && typeof item.fields === "object" ? item.fields : {}) as Record<string, unknown>;
		const href = textOf(fields.url ?? fields.href ?? item.url);
		const children = Array.isArray(item.children) ? item.children : [];
		const linkMarks = [...marks];
		let markKey: string | null = null;
		if (href) {
			markKey = blockKey("l", markDefs.length, `${seed}:${href}`);
			markDefs.push({ _key: markKey, _type: "link", href });
			linkMarks.push(markKey);
		}
		return children.flatMap((child) => lexicalInline(child, linkMarks, markDefs, seed));
	}
	if (Array.isArray(item.children)) {
		return item.children.flatMap((child) => lexicalInline(child, marks, markDefs, seed));
	}
	return [];
}

function lexicalTextOfNode(node: unknown): string {
	if (!node || typeof node !== "object") return "";
	const item = node as Record<string, unknown>;
	if (item.type === "text") return typeof item.text === "string" ? item.text : "";
	if (!Array.isArray(item.children)) return "";
	return item.children.map(lexicalTextOfNode).join("");
}

/**
 * Convert a Payload Lexical editor state (JSON string or object) to EmDash Portable Text.
 * Paragraphs become `normal` blocks; headings keep their level; lists become listItem blocks;
 * quotes become blockquote blocks; inline bold/italic/underline/strike/code and links keep
 * their marks. Empty paragraphs are preserved only when they are the whole body (never invented
 * text, empty blocks are dropped to avoid phantom spacing).
 */
export function lexicalToPortableText(value: unknown): PortableBlockValue[] {
	const parsed = parseJson<Record<string, unknown> | null>(value, null);
	const root = (parsed && typeof parsed === "object" && parsed.root && typeof parsed.root === "object" ? parsed.root : parsed) as Record<string, unknown> | null;
	const children = Array.isArray(root?.children) ? (root!.children as unknown[]) : [];
	const out: PortableBlockValue[] = [];
	const pushBlock = (style: string, spans: PortableSpan[], markDefs: PortableMarkDef[], seed: string, listItem?: string) => {
		if (!spans.length || !spans.some((span) => span.text.trim() !== "")) return;
		out.push({
			_type: "block",
			_key: blockKey("b", out.length, seed),
			style,
			children: spans,
			markDefs,
			...(listItem ? { listItem } : {}),
		});
	};
	const visit = (node: unknown, listItem?: string): void => {
		if (!node || typeof node !== "object") return;
		const item = node as Record<string, unknown>;
		const type = String(item.type ?? "");
		if (type === "list") {
			const listType = String(item.listType ?? "bullet") === "number" ? "number" : "bullet";
			const items = Array.isArray(item.children) ? item.children : [];
			for (const child of items) visit({ ...(child as Record<string, unknown>), type: "listitem" }, listType);
			return;
		}
		if (type === "listitem") {
			const children = Array.isArray(item.children) ? item.children : [];
			const lines: PortableSpan[][] = [[]];
			for (const child of children) {
				const childType = String((child as Record<string, unknown>)?.type ?? "");
				if (childType === "list") {
					visit(child);
				} else {
					const spans = lexicalInline(child, [], [], `${out.length}:${lines.length}`);
					lines[lines.length - 1]!.push(...spans);
				}
			}
			for (const spans of lines) pushBlock("normal", spans, [], `li:${lexicalTextOfNode(item)}:${out.length}`, listItem ?? "bullet");
			return;
		}
		if (Array.isArray(item.children) && (type === "paragraph" || type === "heading" || type === "quote" || type === "listitem" || !type)) {
			const style = type === "heading" ? String(item.tag ?? "h2").toLowerCase() : type === "quote" ? "blockquote" : "normal";
			const markDefs: PortableMarkDef[] = [];
			const spans = item.children.flatMap((child) => lexicalInline(child, [], markDefs, `${out.length}:${lexicalTextOfNode(item)}`));
			if (spans.length) {
				const seed = lexicalTextOfNode(item) || String(item.text ?? "");
				pushBlock(style, spans, markDefs, seed, listItem);
				return;
			}
		}
		if (typeof item.text === "string" && item.text.trim()) {
			const markDefs: PortableMarkDef[] = [];
			const spans = lexicalInline(item, [], markDefs, `${out.length}:${item.text}`);
			// A paragraph whose text begins with markdown-style syntax is kept as literal text:
			// the legacy site rendered it literally, so parity compares the same characters.
			pushBlock("normal", spans, markDefs, item.text, listItem);
			return;
		}
		// Recurse into unknown containers that have children.
		if (Array.isArray(item.children)) {
			for (const child of item.children) visit(child, listItem);
		}
	};
	for (const child of children) visit(child);
	return out;
}

/** Plain text of Portable Text blocks (images contribute no text). Used by parity tests. */
export function portableTextToPlainText(value: unknown): string {
	if (!Array.isArray(value)) return "";
	return value
		.map((block) => {
			if (!block || typeof block !== "object") return "";
			const item = block as Record<string, unknown>;
			if (item._type === "image") return "";
			const children = Array.isArray(item.children) ? item.children : [];
			return children
				.map((child) => {
					if (typeof child === "string") return child;
					const span = child as Record<string, unknown>;
					return typeof span.text === "string" ? span.text : "";
				})
				.join("");
		})
		.filter(Boolean)
		.join("\n");
}

export function imageRef(media: LegacyMediaRow | undefined, emdash: EmDashImage | undefined): EmDashImage | undefined {
	if (!emdash) return undefined;
	return {
		id: emdash.id,
		src: emdash.src,
		...(emdash.width ?? media?.width ? { width: emdash.width ?? (media?.width ? Number(media.width) : undefined) } : {}),
		...(emdash.height ?? media?.height ? { height: emdash.height ?? (media?.height ? Number(media.height) : undefined) } : {}),
		...(emdash.alt ?? media?.alt ? { alt: (emdash.alt ?? media?.alt) || "" } : {}),
	};
}

export function portableImageBlock(key: string, image: EmDashImage, alt?: string | null, caption?: string | null): PortableImageBlock {
	return {
		_type: "image",
		_key: key,
		asset: { _type: "reference", _ref: image.id, url: image.src },
		...(alt ?? image.alt ? { alt: (alt ?? image.alt) || "" } : {}),
		...(caption ? { caption: caption.trim() } : {}),
		...(image.width ? { width: image.width } : {}),
		...(image.height ? { height: image.height } : {}),
	};
}

function splitParagraphs(text: string): string[] {
	const trimmed = text.trim();
	if (!trimmed) return [];
	return trimmed.split(/\n{2,}|\r?\n/).map((line) => line.trim()).filter(Boolean);
}

function paragraphBlocks(text: string, prefix: string, counter: { n: number }, style = "normal"): PortableBlock[] {
	return splitParagraphs(text).map((line) => ({
		_type: "block" as const,
		_key: blockKey(prefix, counter.n++, line),
		style,
		children: [{ _type: "span" as const, _key: blockKey("s", counter.n, line), text: line }],
		markDefs: [],
	}));
}

/**
 * Turn a legacy page's title/summary/sections into EmDash page content blocks.
 *
 * EmDash's generic front renders `marketing_text` (Portable Text body, optional headline) and
 * embeds images as Portable Text `image` nodes, so one marketing_text block carries the page's
 * whole body and every entry image in source order without inventing layout copy. The page's
 * own `title` is the EmDash entry title and the front renders it as the `<h1>` when no hero
 * block is present.
 */
export function pageContentBlocks(input: {
	title: string;
	summary?: string | null;
	sections: LegacySection[];
	body?: unknown;
	featuredImage?: EmDashImage | null;
	media: Map<number, EmDashImage>;
}): EmDashPageBlock[] {
	const body: PortableBlockValue[] = [];
	const counter = { n: 0 };
	const summary = textOf(input.summary);
	if (summary) body.push(...paragraphBlocks(summary, "summary", counter, "normal"));
	if (input.featuredImage) {
		body.push(portableImageBlock(blockKey("featured", counter.n++, input.featuredImage.id), input.featuredImage, input.featuredImage.alt ?? null, null));
	}
	const addImage = (imageId: number | null | undefined, alt?: string | null, caption?: string | null): boolean => {
		if (imageId === null || imageId === undefined) return false;
		const image = input.media.get(Number(imageId));
		if (!image) return false;
		body.push(portableImageBlock(blockKey("img", counter.n++, String(imageId)), image, alt, caption));
		return true;
	};
	const seenEntryBlocks = new Set<string>();
	for (const section of input.sections) {
		const label = textOf(section.label);
		if (label) body.push(...paragraphBlocks(label, "label", counter, "normal"));
		const entries = [...(section.entries ?? [])].sort((a, b) => a.order - b.order || a.key.localeCompare(b.key));
		for (const entry of entries) {
			const entryKey = entry.key || `${entry.blockType}:${entry.order}`;
			if (seenEntryBlocks.has(entryKey)) continue;
			seenEntryBlocks.add(entryKey);
			switch (entry.blockType) {
				case "helloAdaHeading": {
					const level = textOf(entry.level) || "h2";
					const style = /^h[1-6]$/.test(level) ? level : "h2";
					if (textOf(entry.text)) body.push(...paragraphBlocks(textOf(entry.text), "h", counter, style));
					break;
				}
				case "helloAdaParagraph":
					if (textOf(entry.text)) body.push(...paragraphBlocks(textOf(entry.text), "p", counter, "normal"));
					break;
				case "helloAdaLink": {
					const labelText = textOf(entry.text);
					if (!labelText) break;
					const href = textOf(entry.href);
					const markDefs: PortableMarkDef[] = [];
					const marks: string[] = [];
					if (href) {
						const markKey = blockKey("l", counter.n++, `${entryKey}:${href}`);
						markDefs.push({ _key: markKey, _type: "link", href });
						marks.push(markKey);
					}
					body.push({
						_type: "block",
						_key: blockKey("b", counter.n++, `${entryKey}:${labelText}`),
						style: "normal",
						children: [{ _type: "span", _key: blockKey("s", counter.n++, labelText), text: labelText, ...(marks.length ? { marks } : {}) }],
						markDefs,
					});
					break;
				}
				case "helloAdaRichText": {
					const blocks = lexicalToPortableText(entry.richText);
					for (const block of blocks) {
						body.push({ ...block, _key: blockKey("rt", counter.n++, `${entryKey}:${block._key}`) });
					}
					break;
				}
				case "helloAdaImage": {
					if (!addImage(entry.imageId, entry.alt, entry.caption)) {
						// An image entry whose media row has no copied file is visible in the summary
						// as a missing media id; never silently drop an image the legacy page references.
						const imageId = Number(entry.imageId);
						if (Number.isFinite(imageId) && imageId > 0 && !input.media.has(imageId)) {
							throw new Error(`page image entry "${entryKey}" references legacy media ${imageId} with no copied EmDash media id`);
						}
					}
					break;
				}
				case "helloAdaContentList": {
					const items = [...(entry.items ?? [])].sort((a, b) => a.order - b.order || a.key.localeCompare(b.key));
					for (const item of items) {
						if (textOf(item.title)) body.push(...paragraphBlocks(textOf(item.title), "li-t", counter, "normal"));
						if (textOf(item.body)) body.push(...paragraphBlocks(textOf(item.body), "li-b", counter, "normal"));
						if (textOf(item.linkText)) {
							const href = textOf(item.href);
							const markDefs: PortableMarkDef[] = [];
							const marks: string[] = [];
							if (href) {
								const markKey = blockKey("l", counter.n++, `${entryKey}:${item.key}:${href}`);
								markDefs.push({ _key: markKey, _type: "link", href });
								marks.push(markKey);
							}
							body.push({
								_type: "block",
								_key: blockKey("b", counter.n++, `${entryKey}:${item.key}:${textOf(item.linkText)}`),
								style: "normal",
								children: [{ _type: "span", _key: blockKey("s", counter.n++, textOf(item.linkText)), text: textOf(item.linkText), ...(marks.length ? { marks } : {}) }],
								markDefs,
							});
						}
						if (item.imageId !== null && item.imageId !== undefined) addImage(item.imageId, item.alt, null);
					}
					break;
				}
				case "helloAdaContactForm":
				case "helloAdaBooking":
					// Forms/bookings are handled by the site's own front/repo (5d), not as body copy.
					break;
				default:
					if (textOf(entry.text)) body.push(...paragraphBlocks(textOf(entry.text), "x", counter, "normal"));
			}
		}
	}
	if (!body.length && input.body) body.push(...lexicalToPortableText(input.body));
	const blocks: EmDashPageBlock[] = [];
	if (body.length) blocks.push({ _type: "marketing_text", _version: 1, _key: "content", body });
	// An entries page with only a title has no block: its title still renders as the H1.
	return blocks;
}

export function lexicalToBody(value: unknown): PortableBlockValue[] {
	const blocks = lexicalToPortableText(value);
	return blocks;
}

export function formatLegacyPrice(price: unknown, currency: unknown): string | undefined {
	if (price === null || price === undefined || price === "") return undefined;
	const number = typeof price === "number" ? price : Number(price);
	if (!Number.isFinite(number)) return undefined;
	const code = textOf(currency) || "USD";
	const formatted = Number.isInteger(number) ? number.toLocaleString("en-US") : number.toLocaleString("en-US", { maximumFractionDigits: 2 });
	return `${code} ${formatted}`;
}

/** Map the legacy site settings (default locale + others) to an EmDash settings update body. */
export function mapSettings(input: {
	settings: LegacySetting;
	defaultLocale?: string;
	mediaIdByLegacy: Map<number, string>;
}): Record<string, unknown> {
	const locales = Object.keys(input.settings);
	const locale = input.defaultLocale && input.settings[input.defaultLocale] ? input.defaultLocale : locales[0];
	const data = locale ? input.settings[locale] ?? {} : {};
	const out: Record<string, unknown> = {};
	// A published legacy site is live and indexable; EmDash sites start in staging.
	if (textOf(data._status) === "published") out.staging = false;
	const title = textOf(data.site_name ?? data.siteName);
	if (title) out.title = title;
	const tagline = textOf(data.tagline);
	if (tagline) out.tagline = tagline;
	// EmDash settings social keys: twitter/github/facebook/instagram/linkedin/youtube.
	// The legacy schema has facebook_url, instagram_url and tiktok_url; tiktok has no
	// EmDash settings field and is reported by the importer rather than dropped silently.
	const socialEntries: Record<string, string> = {};
	for (const [legacyKey, target] of [
		["facebook_url", "facebook"],
		["instagram_url", "instagram"],
	] as const) {
		const value = textOf(data[legacyKey]);
		if (value) socialEntries[target] = value;
	}
	for (const [legacyKey, target] of [
		["twitter_url", "twitter"],
		["github_url", "github"],
		["linkedin_url", "linkedin"],
		["youtube_url", "youtube"],
	] as const) {
		const value = textOf(data[legacyKey]);
		if (value) socialEntries[target] = value;
	}
	if (Object.keys(socialEntries).length) out.social = socialEntries;
	const seo: Record<string, unknown> = {};
	if (textOf(data.default_seo_title)) {
		// EmDash settings has no per-site default SEO title field; it is kept in the tagline? No:
		// never invent. The per-page SEO titles are imported; this global default is not available.
	}
	if (textOf(data.default_seo_description)) {
		// Likewise, settings.seo has no meta description field; ignore (reported by the script).
	}
	const baseRow = data.__base as Record<string, unknown> | undefined;
	const defaultImageId = Number(baseRow?.default_social_image_id ?? data.default_social_image_id ?? NaN);
	const mediaId = Number.isFinite(defaultImageId) ? input.mediaIdByLegacy.get(defaultImageId) : undefined;
	if (mediaId) seo.defaultOgImage = { mediaId };
	const logoId = Number(baseRow?.logo_id ?? data.logo_id ?? NaN);
	const logoMediaId = Number.isFinite(logoId) ? input.mediaIdByLegacy.get(logoId) : undefined;
	if (logoMediaId) out.logo = { mediaId: logoMediaId };
	if (Object.keys(seo).length) out.seo = seo;
	return out;
}

/** Map legacy navigation items to EmDash menus, filtering hidden/empty items. */
export function mapNavigation(input: {
	navigation: LegacyNavigation;
	locale?: string;
}): { name: string; label: string; locale?: string; items: { type: "custom"; label: string; customUrl: string; target?: string; sortOrder: number }[] }[] {
	const locales = Object.keys(input.navigation.locales ?? {});
	const locale = input.locale && input.navigation.locales[input.locale] ? input.locale : locales[0];
	const emptyNav: LegacyNavigation["locales"][string] = { items: [], footer: [] };
	const nav = (locale ? input.navigation.locales[locale] : undefined) ?? emptyNav;
	const clean = (items: LegacyNavItem[]) =>
		(items ?? [])
			.filter((item) => item && textOf(item.label) && textOf(item.href) && item.visible !== false)
			.map((item, index) => ({
				type: "custom" as const,
				label: textOf(item.label),
				customUrl: textOf(item.href),
				...(item.external ? { target: "_blank" } : {}),
				sortOrder: index,
			}));
	const primary = clean(nav.items ?? []);
	const footer = clean(nav.footer ?? []);
	return [
		{ name: "primary", label: "Primary", ...(locale ? { locale } : {}), items: primary },
		{ name: "footer_company", label: "Footer", ...(locale ? { locale } : {}), items: footer },
	];
}

/** Map legacy product/post categories to EmDash taxonomy terms. */
export function mapCategoryTerms(input: {
	categories: LegacyCategory[];
	taxonomy: "product_category" | "post_category";
	collection: "products" | "posts";
	locale: string;
}): {
	name: string;
	label: string;
	labelSingular: string;
	hierarchical: boolean;
	collections: string[];
	locale: string;
	terms: { slug: string; label: string; description?: string }[];
} {
	const terms = input.categories
		.map((category) => {
			const row = category.locales?.[input.locale] ?? Object.values(category.locales ?? {})[0] ?? {};
			const slug = textOf(row.slug);
			const label = textOf(row.title) || slug;
			if (!slug || !label) return null;
			const description = textOf(row.description) || textOf(row.summary);
			return { slug, label, ...(description ? { description } : {}) };
		})
		.filter((term): term is { slug: string; label: string; description?: string } => Boolean(term));
	return {
		name: input.taxonomy,
		label: input.taxonomy === "product_category" ? "Product categories" : "Post categories",
		labelSingular: input.taxonomy === "product_category" ? "Product category" : "Post category",
		hierarchical: false,
		collections: [input.collection],
		locale: input.locale,
		terms,
	};
}

export function mediaR2Keys(row: LegacyMediaRow): string[] {
	const keys: string[] = [];
	const filename = textOf(row.filename);
	if (filename) keys.push(filename);
	const url = textOf(row.url);
	if (url) {
		const marker = "/api/media/file/";
		const index = url.indexOf(marker);
		const encoded = index >= 0 ? url.slice(index + marker.length) : url.split("/").pop() ?? "";
		if (encoded) {
			try {
				const decoded = decodeURIComponent(encoded);
				if (decoded && !keys.includes(decoded)) keys.push(decoded);
			} catch {
				if (!keys.includes(encoded)) keys.push(encoded);
			}
		}
	}
	return keys;
}

export function entryStatus(row: { status?: string | null; published?: boolean }): "published" | "draft" {
	return row.status === "published" && row.published !== false ? "published" : "draft";
}

export function legacyEntryPublished(row: { status?: string | null; published?: boolean }): boolean {
	return entryStatus(row) === "published";
}

/** Locale order: the legacy default first, then every other locale sorted. */
export function localeOrder(locales: string[], defaultLocale: string): string[] {
	const unique = [...new Set(locales.filter(Boolean))];
	const ordered = unique.includes(defaultLocale) ? [defaultLocale, ...unique.filter((locale) => locale !== defaultLocale)] : unique;
	return ordered.sort((a, b) => (a === defaultLocale ? -1 : b === defaultLocale ? 1 : a.localeCompare(b)));
}

// ---------------------------------------------------------------------------------------
// Property / settings / contact / media gap helpers

export type LegacyImageKind = "photograph" | "render" | "showroom" | "construction" | "unknown";

export const LEGACY_IMAGE_KINDS: readonly LegacyImageKind[] = ["photograph", "render", "showroom", "construction", "unknown"];

/**
 * The buyer-facing image classification, ported exactly from the legacy front's
 * `src/lib/image-kind.ts` so a property page can keep labelling renders, showrooms and
 * construction progress without storing the whole analysis payload. Keep this algorithm in
 * lockstep with that file: the order of checks and the ambiguous-tag guard are intentional.
 */
export function classifyImageKind(analysis: unknown): LegacyImageKind {
	if (!analysis || typeof analysis !== "object") return "unknown";
	const record = analysis as { description?: unknown; tags?: unknown; quality_notes?: unknown };
	const words = (value: unknown): string => {
		if (Array.isArray(value)) return value.map((item) => String(item ?? "")).join(" ");
		return String(value ?? "");
	};
	const render = [
		"3d render", "render", "rendering", "architectural visualization", "architectural visualisation",
		"cgi", "computer-generated", "computer generated", "visualization",
	];
	const construction = [
		"under construction", "construction site", "construction progress", "still being built",
		"building under construction", "exposed rebar", "concrete shell", "structural shell",
		"building site", "unfinished concrete", "no roof yet", "crane on site",
	];
	const constructionTags = ["construction", "unfinished", "scaffolding", "scaffold"];
	const showroom = [
		"showroom", "show room", "model unit", "model apartment", "sales gallery", "sales center",
		"sales centre", "furniture store", "display kitchen", "mock-up", "mockup",
	];
	const matches = (haystack: string, needles: string[]): boolean => needles.some((needle) => haystack.includes(needle));
	const description = String(record.description ?? "").toLowerCase();
	const tags = words(record.tags).toLowerCase();
	const notes = words(record.quality_notes).toLowerCase();
	const strong = `${description} ${tags}`;

	if (matches(strong, construction)) return "construction";
	if (matches(strong, showroom)) return "showroom";
	if (matches(strong, render)) return "render";

	const tagList = (Array.isArray(record.tags) ? record.tags : []).map((tag) => String(tag ?? "").toLowerCase());
	const ambiguousTags = tagList.filter((tag) => constructionTags.includes(tag)).length;
	if (ambiguousTags >= 3 && description.includes("concrete")) return "construction";

	if (matches(notes, construction) || matches(notes, render)) return "render";
	return "photograph";
}

/** Map one legacy media row to the site-defined media_metadata entry data. */
export function mediaMetadataData(row: LegacyMediaRow, mediaId: string): Record<string, unknown> {
	const slug = `media-${row.id}`;
	return {
		title: row.filename || slug,
		media_id: mediaId,
		...(row.filename ? { filename: row.filename } : {}),
		...(row.source_id ? { source_id: row.source_id } : {}),
		image_kind: classifyImageKind(row.analysis),
	};
}

/** Convert the legacy Payload focal point (0..100 percentages) to EmDash's 0..1 fractions. */
export function normalizeLegacyFocalPoint(focalX: unknown, focalY: unknown): { focalX: number; focalY: number } | undefined {
	const x = typeof focalX === "number" ? focalX : typeof focalX === "string" && focalX.trim() ? Number(focalX) : NaN;
	const y = typeof focalY === "number" ? focalY : typeof focalY === "string" && focalY.trim() ? Number(focalY) : NaN;
	if (!Number.isFinite(x) || !Number.isFinite(y)) return undefined;
	if (x < 0 || x > 100 || y < 0 || y > 100) return undefined;
	return { focalX: x / 100, focalY: y / 100 };
}

/**
 * The single EmDash media record carries one alt, one caption and one focal point. Prefer the
 * site's default locale, then the other locales in order, then the legacy base row (some sites
 * keep alt/description on the base row and only migrate the other rows to media_locales).
 */
export function effectiveMediaMetadata(
	row: LegacyMediaRow,
	locales: Record<string, LegacyMediaLocale> | undefined,
	defaultLocale: string,
): { alt?: string; caption?: string; focalX?: number; focalY?: number } {
	const ordered = localeOrder([defaultLocale, ...Object.keys(locales ?? {})], defaultLocale);
	const pick = (field: "alt" | "description"): string => {
		for (const locale of ordered) {
			const value = textOf(locales?.[locale]?.[field]);
			if (value) return value;
		}
		return field === "alt" ? textOf(row.alt) : textOf(row.description);
	};
	const alt = pick("alt");
	const caption = pick("description");
	const focal = normalizeLegacyFocalPoint(row.focal_x, row.focal_y);
	return {
		...(alt ? { alt } : {}),
		...(caption ? { caption } : {}),
		...(focal ? focal : {}),
	};
}

export type ProductLocaleFields = {
	priceMinor: number | null;
	currency: string | null;
	availability: string | null;
	locationAddress: string | null;
	locationCity: string | null;
	locationRegion: string | null;
	locationNeighbourhood: string | null;
	locationPostalCode: string | null;
	locationCountryCode: string | null;
	latitude: number | null;
	longitude: number | null;
};

/** The locale columns a product can override; a missing locale row contributes nothing. */
type ProductLocaleSource = Partial<Pick<ProductLocaleFields, "priceMinor" | "availability" | "locationAddress" | "locationCity" | "locationRegion" | "locationNeighbourhood">>;

/**
 * Resolve the product's catalog fields for one locale. The old base-table columns are retained
 * by the legacy migrations (and still hold prices/cities for rows the locale backfill missed), so
 * a missing locale value falls back to the base column rather than silently losing the fact.
 */
export function productFieldsForLocale(product: LegacyProduct, locale: string): ProductLocaleFields {
	const loc: ProductLocaleSource = product.locales?.[locale] ?? {};
	return {
		priceMinor: loc.priceMinor ?? product.priceMinor ?? null,
		currency: product.currency ?? null,
		availability: loc.availability ?? null,
		locationAddress: loc.locationAddress ?? null,
		locationCity: loc.locationCity ?? product.locationCity ?? null,
		locationRegion: loc.locationRegion ?? product.locationRegion ?? null,
		locationNeighbourhood: loc.locationNeighbourhood ?? product.locationNeighbourhood ?? null,
		locationPostalCode: product.locationPostalCode ?? null,
		locationCountryCode: product.locationCountryCode ?? null,
		latitude: product.latitude ?? null,
		longitude: product.longitude ?? null,
	};
}

/** Build one product's facts repeater rows for a locale (labels fall back to default/no locale). */
export function factRowsForLocale(
	attributes: LegacyProductAttribute[],
	locale: string,
	defaultLocale: string,
): Record<string, unknown>[] {
	const pickLabel = (attribute: LegacyProductAttribute): string => {
		const candidates = [locale, defaultLocale, "en", ...Object.keys(attribute.labels ?? {})];
		for (const candidate of candidates) {
			const label = textOf(attribute.labels?.[candidate]);
			if (label) return label;
		}
		return attribute.key;
	};
	return [...attributes]
		.sort((a, b) => a.key.localeCompare(b.key) || a.id - b.id)
		.map((attribute) => ({
			key: attribute.key,
			label: pickLabel(attribute),
			value_type: textOf(attribute.valueType) || "text",
			...(attribute.valueText !== null && attribute.valueText !== undefined ? { value_text: attribute.valueText } : {}),
			...(attribute.valueNumber !== null && attribute.valueNumber !== undefined ? { value_number: attribute.valueNumber } : {}),
			...(attribute.valueBoolean !== null && attribute.valueBoolean !== undefined ? { value_boolean: attribute.valueBoolean } : {}),
			...(textOf(attribute.unit) ? { unit: textOf(attribute.unit) } : {}),
			...(textOf(attribute.group) ? { group: textOf(attribute.group) } : {}),
			filterable: attribute.filterable,
			published: attribute.published,
			status: attribute.status === "published" ? "published" : "draft",
			...(textOf(attribute.sourceId) ? { source_id: textOf(attribute.sourceId) } : {}),
		}));
}

export const SETTINGS_DETAIL_FIELDS = [
	"site_name",
	"description",
	"tagline",
	"promo_text",
	"promo_href",
	"promo_cta",
	"footer_kicker",
	"footer_title",
	"footer_note",
	"default_seo_title",
	"default_seo_description",
	"journal_title",
	"journal_description",
	"address_street_address",
	"address_address_locality",
	"address_address_region",
	"address_address_country",
	"contact_label",
	"email",
	"telephone",
	"facebook_url",
	"instagram_url",
	"tiktok_url",
	"address_postal_code",
] as const;

/** Map one locale's legacy settings row to the site-defined site_settings entry data. */
export function settingsDetailsData(row: Record<string, unknown>): Record<string, unknown> {
	const data: Record<string, unknown> = {};
	for (const field of SETTINGS_DETAIL_FIELDS) {
		const value = textOf(row?.[field]);
		if (value) data[field] = value;
	}
	return data;
}

export function settingsDetailsStatus(row: Record<string, unknown>): "published" | "draft" {
	return textOf(row?._status) === "draft" ? "draft" : "published";
}

export type SettingsDetailsLocale = {
	locale: string;
	data: Record<string, unknown>;
	status: "published" | "draft";
	logoId?: number;
	defaultSocialImageId?: number;
};

/** Every locale settings row that has detail fields, in the site's locale order (default first). */
export function settingsDetailsLocales(settings: LegacySetting, defaultLocale: string): SettingsDetailsLocale[] {
	const locales = Object.keys(settings ?? {});
	const ordered = localeOrder(locales, defaultLocale);
	const out: SettingsDetailsLocale[] = [];
	for (const locale of ordered) {
		const row = settings[locale] ?? {};
		const data = settingsDetailsData(row);
		if (!Object.keys(data).length) continue;
		const logoId = Number(row.logo_id ?? NaN);
		const socialId = Number(row.default_social_image_id ?? NaN);
		out.push({
			locale,
			data,
			status: settingsDetailsStatus(row),
			...(Number.isFinite(logoId) && logoId > 0 ? { logoId } : {}),
			...(Number.isFinite(socialId) && socialId > 0 ? { defaultSocialImageId: socialId } : {}),
		});
	}
	return out;
}

/** Map one legacy product category locale to the site-defined collection_criteria entry data. */
export function categoryCriteriaData(category: LegacyCategory, locale: string): Record<string, unknown> {
	const row = category.locales?.[locale];
	if (!row) return {};
	const data: Record<string, unknown> = {};
	const title = textOf(row.title) || textOf(row.slug);
	if (title) data.title = title;
	if (textOf(row.description)) data.description = textOf(row.description);
	if (textOf(row.seoTitle)) data.seo_title = textOf(row.seoTitle);
	if (textOf(row.seoDescription)) data.seo_description = textOf(row.seoDescription);
	if (textOf(category.canonicalUrl)) data.canonical_url = textOf(category.canonicalUrl);
	if (textOf(row.criteriaCity)) data.city = textOf(row.criteriaCity);
	if (textOf(row.criteriaRegion)) data.region = textOf(row.criteriaRegion);
	if (textOf(row.criteriaAvailability)) data.availability = textOf(row.criteriaAvailability);
	if (typeof row.criteriaPriceMinMinor === "number" && Number.isFinite(row.criteriaPriceMinMinor)) data.price_min_minor = row.criteriaPriceMinMinor;
	if (typeof row.criteriaPriceMaxMinor === "number" && Number.isFinite(row.criteriaPriceMaxMinor)) data.price_max_minor = row.criteriaPriceMaxMinor;
	if (textOf(category.sourceId)) data.source_id = textOf(category.sourceId);
	if (textOf(category.sourceUrl)) data.source_url = textOf(category.sourceUrl);
	if (category.published !== undefined) data.source_published = category.published;
	return data;
}

export function categoryStatus(category: LegacyCategory): "published" | "draft" {
	return category.status === "published" && category.published !== false ? "published" : "draft";
}

/** Map one legacy contact form locale to the site-defined contact_forms entry data. */
export function contactFormEntryData(form: LegacyContactForm, locale: string, defaultLocale: string): Record<string, unknown> {
	const candidates = [locale, defaultLocale, "en", ...Object.keys(form.locales ?? {})];
	const pickLocale = <T>(read: (row: { title?: string | null; intro?: string | null; submitLabel?: string | null; successMessage?: string | null }) => T): T | undefined => {
		for (const candidate of candidates) {
			const row = form.locales?.[candidate];
			if (!row) continue;
			const value = read(row);
			if (value !== undefined && value !== null && value !== "") return value;
		}
		return undefined;
	};
	const title = pickLocale((row) => textOf(row.title)) || form.slug;
	const data: Record<string, unknown> = {
		title,
		enabled: form.enabled !== false,
		...(textOf(form.id) ? { source_id: String(form.id) } : {}),
	};
	const intro = pickLocale((row) => textOf(row.intro));
	if (intro) data.intro = intro;
	const submitLabel = pickLocale((row) => textOf(row.submitLabel));
	if (submitLabel) data.submit_label = submitLabel;
	const successMessage = pickLocale((row) => textOf(row.successMessage));
	if (successMessage) data.success_message = successMessage;
	const fields = [...(form.fields ?? [])]
		.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
		.map((field) => {
			const fieldCandidates = [locale, defaultLocale, "en", ...Object.keys(field.labels ?? {})];
			const pickField = (key: "label" | "placeholder"): string => {
				for (const candidate of fieldCandidates) {
					const value = textOf(field.labels?.[candidate]?.[key]);
					if (value) return value;
				}
				return "";
			};
			const label = pickField("label");
			const placeholder = pickField("placeholder");
			return {
				key: field.key || field.id,
				type: field.type || "text",
				maps_to: field.mapsTo || "none",
				required: field.required === true,
				...(field.maxLength !== null && field.maxLength !== undefined ? { max_length: field.maxLength } : {}),
				...(label ? { label } : {}),
				...(placeholder ? { placeholder } : {}),
			};
		});
	if (fields.length) data.fields = fields;
	return data;
}

export function contactFormStatus(form: LegacyContactForm): "published" | "draft" {
	return form.status === "published" && form.enabled !== false ? "published" : "draft";
}

export function contactFormFieldsCount(form: LegacyContactForm): number {
	return form.fields?.length ?? 0;
}

// ---------------------------------------------------------------------------------------
// Plan report (read-only mapping / dropping inventory)

const ANALYSIS_MEDIA_COLUMNS: Array<[string, string]> = [
	["ocr_text", "pure analysis metadata (OCR text)"],
	["proposed_knowledge", "derived analysis metadata (proposed knowledge markdown)"],
	["analysis", "image analysis JSON; only the derived image_kind is kept (description, tags, quality, colors, suggested uses, OCR dropped)"],
	["analysis_status", "analysis pipeline bookkeeping"],
	["analysis_provider", "analysis pipeline bookkeeping"],
	["analysis_model", "analysis pipeline bookkeeping"],
	["analysis_version", "analysis pipeline bookkeeping"],
	["analysis_error", "analysis pipeline bookkeeping"],
	["analysis_updated_at", "analysis pipeline bookkeeping"],
];

const ANALYSIS_MEDIA_TABLES: Array<[string, string]> = [
	["media_tags", "pure analysis metadata (image tags)"],
	["media_quality_notes", "pure analysis metadata (quality notes)"],
	["media_dominant_colors", "pure analysis metadata (dominant colors)"],
	["media_suggested_uses", "pure analysis metadata (suggested uses)"],
];

export function buildPlanSummary(site: LegacySite): {
	mapped: Record<string, unknown>;
	dropped: Array<{ source: string; rows: number; reason: string }>;
	unmapped: Array<{ source: string; rows: number; reason: string }>;
	platform: Record<string, unknown>;
} {
	const localeSetFor = (records: Array<{ locales?: Record<string, unknown> }>) =>
		localeOrder([...new Set(records.flatMap((record) => Object.keys(record.locales ?? {})))], site.defaultLocale);

	const pageLocales = pageLocaleEntries(site.pages);
	const postLocales = postLocaleEntries(site.posts);
	const productLocales = productLocaleEntries(site.products);

	const attributeKeys = [...new Set((site.productAttributes ?? []).map((attribute) => attribute.key))].sort();
	const attributeFilterable = (site.productAttributes ?? []).filter((attribute) => attribute.filterable).length;
	const attributeDraft = (site.productAttributes ?? []).filter((attribute) => attribute.status !== "published").length;
	const attributesByLocale: Record<string, { attributes: number; nativeLabels: number; fallbackLabels: number }> = {};
	for (const locale of site.locales) {
		const attributes = site.productAttributes ?? [];
		const nativeLabels = attributes.filter((attribute) => Boolean(textOf(attribute.labels?.[locale]))).length;
		attributesByLocale[locale] = {
			attributes: attributes.length,
			nativeLabels,
			fallbackLabels: attributes.length - nativeLabels,
		};
	}

	const galleryLocales: Record<string, number> = {};
	for (const row of site.productGallery ?? []) galleryLocales[row.locale] = (galleryLocales[row.locale] ?? 0) + 1;

	let priceMinorCount = 0;
	let availabilityCount = 0;
	let cityCount = 0;
	let regionCount = 0;
	let neighbourhoodCount = 0;
	let addressCount = 0;
	let currencyCount = 0;
	for (const product of site.products) {
		for (const locale of Object.keys(product.locales ?? {})) {
			const fields = productFieldsForLocale(product, locale);
			if (fields.priceMinor !== null) priceMinorCount += 1;
			if (fields.availability !== null && textOf(fields.availability)) availabilityCount += 1;
			if (textOf(fields.locationCity)) cityCount += 1;
			if (textOf(fields.locationRegion)) regionCount += 1;
			if (textOf(fields.locationNeighbourhood)) neighbourhoodCount += 1;
			if (textOf(fields.locationAddress)) addressCount += 1;
			if (textOf(fields.currency)) currencyCount += 1;
		}
	}

	const mediaMetadata = site.media.map((row) => effectiveMediaMetadata(row, site.mediaLocales?.[row.id], site.defaultLocale));
	const imageKindCounts: Record<LegacyImageKind, number> = { photograph: 0, render: 0, showroom: 0, construction: 0, unknown: 0 };
	for (const row of site.media) imageKindCounts[classifyImageKind(row.analysis)] += 1;
	const mediaCounts = {
		count: site.media.length,
		alt: mediaMetadata.filter((meta) => Boolean(meta.alt)).length,
		caption: mediaMetadata.filter((meta) => Boolean(meta.caption)).length,
		focal: mediaMetadata.filter((meta) => meta.focalX !== undefined && meta.focalY !== undefined).length,
		localeRows: Object.values(site.mediaLocales ?? {}).reduce((total, locales) => total + Object.keys(locales ?? {}).length, 0),
		imageKind: imageKindCounts,
		imageKindRows: site.media.length,
	};

	const settingsDetails = settingsDetailsLocales(site.settings, site.defaultLocale);
	const settingsBuiltIn = mapSettings({ settings: site.settings, defaultLocale: site.defaultLocale, mediaIdByLegacy: new Map() });
	const settingsFieldNames = [...new Set(settingsDetails.flatMap((row) => Object.keys(row.data)))].sort();

	const criteriaEntries: Array<{ categoryId: number; locale: string; data: Record<string, unknown> }> = [];
	for (const category of site.productCategories ?? []) {
		for (const locale of Object.keys(category.locales ?? {})) {
			const data = categoryCriteriaData(category, locale);
			if (Object.keys(data).length) criteriaEntries.push({ categoryId: category.id, locale, data });
		}
	}
	const criteriaFieldCounts: Record<string, number> = {};
	for (const entry of criteriaEntries) {
		for (const [key, value] of Object.entries(entry.data)) {
			if (key === "title" || key === "description" || key === "seo_title" || key === "seo_description") continue;
			if (value !== undefined && value !== null && value !== "") criteriaFieldCounts[key] = (criteriaFieldCounts[key] ?? 0) + 1;
		}
	}

	const contactForms = site.contactForms ?? [];
	const contactFormLocaleEntries = contactForms.reduce((total, form) => total + Object.keys(form.locales ?? {}).length, 0);
	const contactFormFieldCount = contactForms.reduce((total, form) => total + contactFormFieldsCount(form), 0);

	const categoryTermCount = (categories: LegacyCategory[]) =>
		categories.reduce(
			(total, category) =>
				total +
				Object.values(category.locales ?? {}).filter((row) => textOf(row?.slug) && (textOf(row?.title) || textOf(row?.slug))).length,
			0,
		);

	const mapped = {
		locales: { defaultLocale: site.defaultLocale, locales: site.locales },
		pages: {
			count: site.pages.length,
			localeEntries: pageLocales,
			locales: localeSetFor(site.pages),
			fields: ["title", "summary", "content/sections", "featured_image", "seo_title", "seo_description", "seo_image", "canonical_url"],
			publicRoles: { published: site.pages.filter((page) => entryStatus({ status: page.status, published: page.published }) === "published").length, draft: site.pages.filter((page) => entryStatus({ status: page.status, published: page.published }) === "draft").length },
		},
		posts: {
			count: site.posts.length,
			localeEntries: postLocales,
			locales: localeSetFor(site.posts),
			fields: ["title", "summary", "body", "featured_image", "author", "modified_at", "published_at", "canonical_url", "seo", "post_category"],
			authorRows: site.posts.reduce((total, post) => total + Object.values(post.locales ?? {}).filter((loc) => Boolean(textOf(loc.author))).length, 0),
			modifiedAtRows: site.posts.filter((post) => Boolean(textOf(post.modifiedAt))).length,
		},
		products: {
			count: site.products.length,
			localeEntries: productLocales,
			locales: localeSetFor(site.products),
			fields: [
				"title", "summary", "body", "price", "price_minor", "currency", "availability", "image",
				"facts", "gallery", "location_address", "location_city", "location_region",
				"location_neighbourhood", "location_postal_code", "location_country_code",
				"latitude", "longitude", "canonical_url", "seo", "product_category",
			],
			prices: { priceMinorRows: priceMinorCount, currencyRows: currencyCount },
			location: {
				cityRows: cityCount,
				regionRows: regionCount,
				neighbourhoodRows: neighbourhoodCount,
				addressRows: addressCount,
				latitudeRows: site.products.filter((product) => typeof product.latitude === "number" && Number.isFinite(product.latitude)).length,
				longitudeRows: site.products.filter((product) => typeof product.longitude === "number" && Number.isFinite(product.longitude)).length,
			},
			availabilityRows: availabilityCount,
			facts: {
				rows: (site.productAttributes ?? []).length,
				keys: attributeKeys.length,
				keyList: attributeKeys,
				filterable: attributeFilterable,
				draftRows: attributeDraft,
				labelsByLocale: attributesByLocale,
			},
			gallery: {
				rows: (site.productGallery ?? []).length,
				products: new Set((site.productGallery ?? []).map((row) => row.productId)).size,
				locales: galleryLocales,
			},
		},
		media: {
			...mediaCounts,
			fields: ["bytes", "filename", "mime_type", "width", "height", "alt", "caption", "focalX", "focalY", "image_kind"],
		},
		categories: {
			postCategoryTerms: categoryTermCount(site.postCategories ?? []),
			productCategoryTerms: categoryTermCount(site.productCategories ?? []),
			criteria: {
				categories: (site.productCategories ?? []).length,
				entries: criteriaEntries.length,
				fields: criteriaFieldCounts,
				locales: localeSetFor(site.productCategories ?? []),
			},
		},
		settings: {
			builtIn: settingsBuiltIn,
			builtInFields: Object.keys(settingsBuiltIn).sort(),
			detailEntries: settingsDetails.length,
			detailStatuses: Object.fromEntries(settingsDetails.map((row) => [row.locale, row.status])),
			detailFields: settingsFieldNames,
		},
		navigation: {
			locales: Object.keys(site.navigation.locales ?? {}),
			items: Object.values(site.navigation.locales ?? {}).reduce((total, nav) => total + (nav.items?.length ?? 0) + (nav.footer?.length ?? 0), 0),
		},
		contactForms: {
			count: contactForms.length,
			localeEntries: contactFormLocaleEntries,
			fields: contactFormFieldCount,
			statuses: Object.fromEntries(contactForms.map((form) => [form.slug, contactFormStatus(form)])),
			mappedFields: ["title", "intro", "submit_label", "success_message", "enabled", "fields"],
		},
	};

	const stats = site.droppedMediaStats ?? { columns: {}, tables: {} };
	const dropped: Array<{ source: string; rows: number; reason: string }> = [
		...ANALYSIS_MEDIA_COLUMNS.map(([column, reason]) => ({
			source: `media.${column}`,
			rows: stats.columns?.[column] ?? 0,
			reason,
		})),
		...ANALYSIS_MEDIA_TABLES.map(([table, reason]) => ({
			source: table,
			rows: stats.tables?.[table] ?? 0,
			reason,
		})),
	];

	const unmapped: Array<{ source: string; rows: number; reason: string }> = [];
	for (const [column, reason] of [
		["source_url", "media provenance metadata; the file bytes are copied and the new media URL is stored"],
		["original_url", "media provenance metadata; the file bytes are copied and the new media URL is stored"],
		["source_kind", "media provenance metadata; not an EmDash media field"],
		["owner_note", "owner-authored media note; EmDash media has alt and caption only"],
	] as const) {
		const rows = stats.columns?.[column] ?? 0;
		if (rows > 0) unmapped.push({ source: `media.${column}`, rows, reason });
	}

	const platform = {
		contact: {
			submissionsCollection: "submissions",
			endpoint: "POST /wh-events-v1",
			formDefinitions:
				"Form definitions live in site-defined contact_forms; the platform's submissions collection and /wh-events-v1 endpoint receive submissions. There is no generic engine form-definition collection or API, so rendering a form's labels/extra fields needs the front component props.",
			formsImported: contactForms.length,
		},
	};

	return { mapped, dropped, unmapped, platform };
}

function pageLocaleEntries(pages: LegacyPage[]): number {
	return pages.reduce((total, page) => total + Object.keys(page.locales ?? {}).length, 0);
}
function postLocaleEntries(posts: LegacyPost[]): number {
	return posts.reduce((total, post) => total + Object.keys(post.locales ?? {}).length, 0);
}
function productLocaleEntries(products: LegacyProduct[]): number {
	return products.reduce((total, product) => total + Object.keys(product.locales ?? {}).length, 0);
}

