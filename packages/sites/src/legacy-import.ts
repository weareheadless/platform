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
	locales: Record<string, LegacyDocumentLocale>;
};

export type LegacyCategory = {
	id: number;
	locales: Record<string, { title?: string | null; slug?: string | null; description?: string | null; summary?: string | null; seoTitle?: string | null; seoDescription?: string | null }>;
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
	postCategories: LegacyCategory[];
	productCategories: LegacyCategory[];
	navigation: LegacyNavigation;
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

const LINK_MARKS: Record<string, string> = { bold: "strong", italic: "em", underline: "underline", strikethrough: "strike-through", code: "code" };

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
	const nav = locale ? input.navigation.locales[locale] : { items: [], footer: [] };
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
		{ name: "primary", label: "Primary", ...(locale && locale !== "en" ? { locale } : {}), items: primary },
		{ name: "footer_company", label: "Footer", ...(locale && locale !== "en" ? { locale } : {}), items: footer },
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
