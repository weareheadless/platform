/**
 * Pure helpers for the legacy -> platform parity report.
 *
 * The script fetches HTML/robots/sitemaps; everything decoded, normalised and compared lives here
 * so the comparison rules are testable without a network. The checks are the ones the migration
 * spec names: status / redirect target, title, meta description, canonical, hreflang, OG tags,
 * H1, normalised main text, image count and image resolution, robots and sitemap equivalence.
 *
 * Diffs carry a `kind`:
 *   - `structural`: status/redirect, SEO metadata, image resolution, robots, sitemap.
 *   - `design`: page presentation (H1, main text, image count). A design diff is still a diff: it
 *     counts as unexplained until an explanation entry names it (see `matchExplanation`).
 */

export type ImageRef = { src: string; url: string };

export type PageFacts = {
	url: string;
	title: string;
	metaDescription: string;
	metaRobots: string;
	canonical: string | null;
	hreflang: Record<string, string>;
	og: Record<string, string>;
	h1: string[];
	mainText: string;
	images: ImageRef[];
};

export type DiffKind = "structural" | "design";
export type ParityDiff = {
	field: string;
	kind: DiffKind;
	old?: unknown;
	new?: unknown;
	note?: string;
};

export type Explanation = {
	path?: string;
	field?: string;
	reason: string;
	category?: string;
};

export type ExplainedDiff = ParityDiff & {
	explained: boolean;
	explanation?: { reason: string; category: string };
};

export type GateMode = "proof" | "switch";

export type GateFailure = {
	path: string;
	field: string;
	code: string;
	category?: string;
	reason: string;
};

export type GateResult = {
	mode: GateMode;
	ok: boolean;
	failures: GateFailure[];
};

/** Categories that may explain a diff when a site is about to switch to the platform. */
export const SWITCH_GATE_CATEGORIES = ["platform", "legacy-defect"] as const;

export function explanationCategory(explanation: Pick<Explanation, "category"> | { category?: string } | undefined): string {
	return (explanation?.category ?? "design").trim() || "design";
}

/** Switch explanations must name an exact URL; a missing path matches every URL like "*". */
export function explanationHasWildcardPath(explanation: Pick<Explanation, "path">): boolean {
	const path = explanation.path?.trim();
	return !path || path.includes("*");
}

export function explanationAllowedForGate(explanation: Explanation, gate: GateMode): boolean {
	if (gate === "proof") return true;
	if (explanationHasWildcardPath(explanation)) return false;
	const category = explanationCategory(explanation);
	return category === "platform" || category === "legacy-defect";
}

const ENTITY_MAP: Record<string, string> = {
	amp: "&",
	lt: "<",
	gt: ">",
	quot: '"',
	apos: "'",
	nbsp: " ",
	ndash: "–",
	mdash: "—",
	lsquo: "‘",
	rsquo: "’",
	ldquo: "“",
	rdquo: "”",
	hellip: "…",
};

export function decodeEntities(value: string): string {
	return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]+);/gi, (match, body: string) => {
		if (body[0] === "#") {
			const code = body[1]?.toLowerCase() === "x" ? Number.parseInt(body.slice(2), 16) : Number.parseInt(body.slice(1), 10);
			if (Number.isFinite(code) && code > 0 && code <= 0x10ffff) {
				try {
					return String.fromCodePoint(code);
				} catch {
					return match;
				}
			}
			return match;
		}
		return ENTITY_MAP[body.toLowerCase()] ?? match;
	});
}

export function normalizeWhitespace(value: string): string {
	return decodeEntities(value).replace(/\s+/g, " ").trim();
}

export function normalizePath(path: string): string {
	let value = path.trim();
	if (!value.startsWith("/")) value = `/${value}`;
	value = value.replace(/\/{2,}/g, "/");
	if (value.length > 1 && value.endsWith("/")) value = value.replace(/\/+$/, "");
	return value || "/";
}

export function pathAndSearch(value: string): string {
	const url = new URL(value);
	return normalizePath(url.pathname) + url.search;
}

/**
 * Compare a URL found on a page (canonical, hreflang, og:url, redirect, robots Sitemap).
 *
 * A migration compares the same site across two hosts: the legacy address (often a workers.dev
 * host) and the new public address. A legacy page may name the canonical public host absolutely
 * while the new front writes the same link as a path, so every origin of the pair is site-local
 * and reduces to path+search; only a genuinely different origin stays absolute.
 */
export function normalizeUrlForCompare(value: string | null | undefined, baseUrl: string, origin: string | string[]): string | null {
	if (value === null || value === undefined) return null;
	const text = value.trim();
	if (!text) return null;
	const origins = Array.isArray(origin) ? origin : [origin];
	try {
		const url = new URL(text, baseUrl);
		url.hash = "";
		if (origins.includes(url.origin)) return normalizePath(url.pathname) + url.search;
		return `${url.origin}${normalizePath(url.pathname)}${url.search}`;
	} catch {
		return text;
	}
}

function parseAttributes(tag: string): Record<string, string> {
	const attrs: Record<string, string> = {};
	const attrRe = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
	const nameEnd = tag.search(/\s/);
	if (nameEnd < 0) return attrs;
	const body = tag.slice(nameEnd);
	for (const match of body.matchAll(attrRe)) {
		const name = match[1]!.toLowerCase();
		if (name === "/") continue;
		const raw = match[2] ?? match[3] ?? match[4] ?? "";
		attrs[name] = decodeEntities(raw);
	}
	return attrs;
}

function stripNonContent(html: string): string {
	return html
		.replace(/<!--[\s\S]*?-->/g, " ")
		.replace(/<(script|style|noscript|template|svg|canvas)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
		.replace(/<(script|style|noscript|template|svg|canvas)\b[^>]*\/>/gi, " ");
}

function regionForMain(html: string): string {
	const cleaned = stripNonContent(html);
	const main = /<main\b[^>]*>([\s\S]*?)<\/main>/i.exec(cleaned);
	let region = main ? main[1]! : cleaned;
	if (!main) {
		const body = /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(cleaned);
		if (body) region = body[1]!;
	}
	// Navigation, footers and asides are chrome, not main copy. Header is kept inside main
	// because a page's own heading often sits in a <header>.
	region = region
		.replace(/<nav\b[^>]*>[\s\S]*?<\/nav>/gi, " ")
		.replace(/<footer\b[^>]*>[\s\S]*?<\/footer>/gi, " ")
		.replace(/<aside\b[^>]*>[\s\S]*?<\/aside>/gi, " ");
	return region;
}

export function mainTextFromHtml(html: string): string {
	let region = regionForMain(html);
	region = region
		.replace(/<br\s*\/?>/gi, "\n")
		.replace(/<\/(p|div|section|article|header|main|li|ul|ol|h[1-6]|tr|td|th|blockquote|figure|figcaption|dt|dd)>/gi, "$&\n")
		.replace(/<(hr)\b[^>]*>/gi, "$&\n")
		.replace(/<[^>]+>/g, "");
	return normalizeWhitespace(region);
}

function textFromHtmlFragment(fragment: string): string {
	return normalizeWhitespace(fragment.replace(/<[^>]+>/g, " "));
}

export function extractInternalLinks(html: string, pageUrl: string, origin: string): string[] {
	const links = new Set<string>();
	const cleaned = stripNonContent(html);
	for (const match of cleaned.matchAll(/<a\b[^>]*>/gi)) {
		const attrs = parseAttributes(match[0]);
		const href = attrs.href?.trim();
		if (!href || href.startsWith("#")) continue;
		if (/^(mailto:|tel:|javascript:|data:|sms:)/i.test(href)) continue;
		let url: URL;
		try {
			url = new URL(href, pageUrl);
		} catch {
			continue;
		}
		if (url.origin !== origin) continue;
		if (url.protocol !== "http:" && url.protocol !== "https:") continue;
		const path = normalizePath(url.pathname);
		if (/^\/(?:_next|_astro|_emdash|cdn-cgi|api|admin)\b/.test(path)) continue;
		if (/\.(?:js|mjs|css|map|json|xml|txt|ico|png|jpe?g|gif|webp|avif|svg|mp4|webm|mp3|wav|pdf|zip|woff2?|ttf|eot)$/i.test(path)) continue;
		links.add(path + url.search);
	}
	return [...links].sort();
}

export type FlowKind = "link" | "form" | "script-fetch" | "script-xhr";

/** One live flow a page points at: a same-origin link, form action or script request. */
export type PageFlow = {
	/** Path and query, exactly as the browser would request it (a trailing slash is kept). */
	target: string;
	kind: FlowKind;
	method?: string;
};

export function normalizeFlowTarget(url: URL): string {
	let path = url.pathname.replace(/\/{2,}/g, "/") || "/";
	if (!path.startsWith("/")) path = `/${path}`;
	return path + url.search;
}

const FLOW_FRAMEWORK_PREFIX = /^\/(?:_next|_astro|_emdash|cdn-cgi)\b/;

function addFlow(
	flows: Map<string, PageFlow>,
	raw: string | null | undefined,
	kind: FlowKind,
	pageUrl: string,
	origin: string,
	method?: string,
) {
	const value = (raw ?? "").trim();
	if (!value || value.startsWith("#") || /^(?:mailto:|tel:|javascript:|data:|sms:)/i.test(value)) return;
	// A template literal with an interpolation cannot be checked as one URL.
	if (value.includes("${") || /[\r\n]/.test(value)) return;
	let url: URL;
	try {
		url = new URL(value, pageUrl);
	} catch {
		return;
	}
	if ((url.protocol !== "http:" && url.protocol !== "https:") || url.origin !== origin) return;
	const target = normalizeFlowTarget(url);
	if (FLOW_FRAMEWORK_PREFIX.test(target)) return;
	const normalizedMethod = method?.trim().toLowerCase() || undefined;
	const key = `${kind}:${normalizedMethod ?? ""}:${target}`;
	if (!flows.has(key)) flows.set(key, { target, kind, ...(normalizedMethod ? { method: normalizedMethod } : {}) });
}

/** Scan the inside of an inline script for fetch/XHR/beacon/axios request URLs. */
function addScriptFlows(source: string, flows: Map<string, PageFlow>, pageUrl: string, origin: string) {
	const add = (raw: string, kind: FlowKind, method?: string) => addFlow(flows, raw, kind, pageUrl, origin, method);
	for (const match of source.matchAll(/\bfetch\s*\(\s*(['"`])((?:\\.|(?!\1)[\s\S])*?)\1/g)) add(match[2]!, "script-fetch");
	for (const match of source.matchAll(/\bsendBeacon\s*\(\s*(['"`])((?:\\.|(?!\1)[\s\S])*?)\1/g)) add(match[2]!, "script-fetch", "post");
	for (const match of source.matchAll(/\baxios(?:\.[A-Za-z]+)?\s*\(\s*(['"`])((?:\\.|(?!\1)[\s\S])*?)\1/g)) add(match[2]!, "script-fetch");
	for (const match of source.matchAll(/\baxios\s*\(\s*\{[\s\S]{0,400}?\burl\s*:\s*(['"`])((?:\\.|(?!\1)[\s\S])*?)\1/g)) add(match[2]!, "script-fetch");
	for (const match of source.matchAll(/\bnew\s+Request\s*\(\s*(['"`])((?:\\.|(?!\1)[\s\S])*?)\1/g)) add(match[2]!, "script-fetch");
	for (const match of source.matchAll(
		/\.open\s*\(\s*(['"])(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\1\s*,\s*(['"`])((?:\\.|(?!\3)[\s\S])*?)\3/gi,
	)) {
		add(match[4]!, "script-xhr", match[2]!);
	}
}

/**
 * Every same-origin flow a page uses: `<a href>`, `<form action>` (an empty action is the page
 * itself, as a browser treats it) and request URLs in inline scripts (`fetch`, `XHR.open`,
 * `sendBeacon`, `axios`, `new Request`). Same-origin script/style/admin assets are not flows;
 * `/api/...` is, because a form or script request to it is exactly what breaks after a switch.
 */
export function extractPageFlows(html: string, pageUrl: string, origin: string): PageFlow[] {
	const flows = new Map<string, PageFlow>();
	const cleaned = stripNonContent(html);
	for (const match of cleaned.matchAll(/<a\b[^>]*>/gi)) {
		const attrs = parseAttributes(match[0]);
		addFlow(flows, attrs.href, "link", pageUrl, origin);
	}
	for (const match of html.matchAll(/<form\b[^>]*>/gi)) {
		const attrs = parseAttributes(match[0]);
		const action = attrs.action?.trim() || "";
		const method = (attrs.method?.trim() || "get").toLowerCase();
		addFlow(flows, action || pageUrl, "form", pageUrl, origin, method);
	}
	for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
		const attrs = parseAttributes(`<script ${match[1] ?? ""}>`);
		if (attrs.src) continue;
		const type = (attrs.type ?? "").trim().toLowerCase();
		if (type && !["text/javascript", "application/javascript", "module", "text/ecmascript", "application/ecmascript"].includes(type)) continue;
		addScriptFlows(match[2] ?? "", flows, pageUrl, origin);
	}
	return [...flows.values()].sort((a, b) => a.target.localeCompare(b.target) || a.kind.localeCompare(b.kind) || (a.method ?? "").localeCompare(b.method ?? ""));
}

export type FlowCompareInput = {
	target: string;
	kinds: FlowKind[];
	oldStatus: number;
	newStatus: number;
	oldLocation?: string | null;
	newLocation?: string | null;
	oldError?: string | null;
	newError?: string | null;
	oldRequestUrl?: string;
	newRequestUrl?: string;
};

const EXPECTED_FLOW_ERRORS = new Set([400, 401, 403, 405, 429]);

/**
 * Whether a discovered flow resolves equivalently on the new site.
 *
 * A working new flow passes even if the legacy site had no such route. A new error status fails
 * unless the old site answered the same non-404 error (an API that only accepts another method
 * or requires sign-in). When both sides answer a success/redirect, the status must match and a
 * redirect must land on the same path.
 */
export function compareFlow(
	flow: FlowCompareInput,
	origins: { oldOrigin: string; newOrigin: string },
): ParityDiff | null {
	if (flow.newError) {
		return { field: "flow", kind: "structural", old: flow.oldError ?? flow.oldStatus, new: flow.newError, note: `flow (${flow.kinds.join(", ")}) failed on new site` };
	}
	if (flow.newStatus >= 400) {
		if (flow.newStatus === flow.oldStatus && EXPECTED_FLOW_ERRORS.has(flow.newStatus)) return null;
		return {
			field: "flow",
			kind: "structural",
			old: flow.oldError ?? flow.oldStatus,
			new: flow.newStatus,
			note: `flow (${flow.kinds.join(", ")}) does not resolve on new site`,
		};
	}
	if (flow.oldError || flow.oldStatus >= 400) return null;
	if (flow.oldStatus !== flow.newStatus) {
		return {
			field: "flow",
			kind: "structural",
			old: flow.oldStatus,
			new: flow.newStatus,
			note: `flow (${flow.kinds.join(", ")}) status differs`,
		};
	}
	if (flow.oldStatus >= 300 && flow.oldStatus < 400) {
		const siteOrigins = [origins.oldOrigin, origins.newOrigin];
		const oldTarget = normalizeUrlForCompare(flow.oldLocation, flow.oldRequestUrl ?? `${origins.oldOrigin}${flow.target}`, siteOrigins);
		const newTarget = normalizeUrlForCompare(flow.newLocation, flow.newRequestUrl ?? `${origins.newOrigin}${flow.target}`, siteOrigins);
		if (oldTarget !== newTarget) {
			return {
				field: "flow",
				kind: "structural",
				old: { status: flow.oldStatus, location: oldTarget },
				new: { status: flow.newStatus, location: newTarget },
				note: `flow (${flow.kinds.join(", ")}) redirect target differs`,
			};
		}
	}
	return null;
}

export function extractPageFacts(html: string, pageUrl: string): PageFacts {
	const base = new URL(pageUrl);
	const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html);
	const title = titleMatch ? normalizeWhitespace(titleMatch[1]!) : "";

	let metaDescription = "";
	let metaRobots = "";
	const og: Record<string, string> = {};
	for (const match of html.matchAll(/<meta\b[^>]*>/gi)) {
		const attrs = parseAttributes(match[0]);
		const name = (attrs.name ?? "").toLowerCase();
		const property = (attrs.property ?? "").toLowerCase();
		const content = normalizeWhitespace(attrs.content ?? "");
		if (name === "description" && !metaDescription) metaDescription = content;
		if (name === "robots" && !metaRobots) metaRobots = content.toLowerCase();
		const key = property.startsWith("og:") ? property : name.startsWith("twitter:") ? name : "";
		if (key && content) og[key] = content;
	}

	let canonical: string | null = null;
	const hreflang: Record<string, string> = {};
	for (const match of html.matchAll(/<link\b[^>]*>/gi)) {
		const attrs = parseAttributes(match[0]);
		const rel = (attrs.rel ?? "").toLowerCase().split(/\s+/);
		const href = (attrs.href ?? "").trim();
		if (!href) continue;
		if (rel.includes("canonical") && canonical === null) {
			canonical = href;
		}
		if (rel.includes("alternate") && attrs.hreflang) {
			const lang = attrs.hreflang.trim().toLowerCase();
			let normalized = href;
			try {
				const url = new URL(href, pageUrl);
				url.hash = "";
				normalized = url.origin === base.origin ? normalizePath(url.pathname) + url.search : url.href;
			} catch {
				/* keep raw */
			}
			hreflang[lang] = normalized;
		}
	}

	const h1: string[] = [];
	for (const match of html.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi)) {
		const text = textFromHtmlFragment(match[1]!);
		if (text) h1.push(text);
	}

	const region = regionForMain(html);
	const images: ImageRef[] = [];
	const pushImage = (rawSrc: string) => {
		const src = rawSrc.trim();
		if (!src || /^data:/i.test(src)) return;
		let resolved = src;
		try {
			resolved = new URL(src, base).href;
		} catch {
			/* keep raw src */
		}
		images.push({ src, url: resolved });
	};
	for (const match of region.matchAll(/<img\b[^>]*>/gi)) {
		const attrs = parseAttributes(match[0]);
		const src = attrs.src || attrs["data-src"] || "";
		if (src) {
			pushImage(src);
		} else if (attrs.srcset) {
			const first = attrs.srcset.split(",")[0]?.trim().split(/\s+/)[0];
			if (first) pushImage(first);
		}
	}
	for (const match of region.matchAll(/\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
		const style = decodeEntities(match[1] ?? match[2] ?? "");
		for (const urlMatch of style.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)'"]+))\s*\)/gi)) {
			const value = urlMatch[1] ?? urlMatch[2] ?? urlMatch[3] ?? "";
			if (value && !/^data:/i.test(value)) pushImage(value);
		}
	}

	return {
		url: pageUrl,
		title,
		metaDescription,
		metaRobots,
		canonical,
		hreflang,
		og,
		h1,
		mainText: mainTextFromHtml(html),
		images,
	};
}

const OG_IMAGE_KEY = /^(?:og:image(?::(?:url|secure_url))?|twitter:image(?::src)?)$/i;

export function isOgImageKey(key: string): boolean {
	return OG_IMAGE_KEY.test(key);
}

export type CompareOptions = {
	oldOrigin: string;
	newOrigin: string;
	/** Resolution status for page images, keyed by absolute URL. */
	oldImageStatus?: Map<string, { ok: boolean; status: number | string }>;
	newImageStatus?: Map<string, { ok: boolean; status: number | string }>;
	/** True when two differing OG image URLs are equivalent (both resolve). */
	sameOgImage?: (oldValue: string, newValue: string, key: string) => boolean;
};

function firstTextDiff(oldText: string, newText: string): { at: number; oldSnippet: string; newSnippet: string } {
	let at = 0;
	const limit = Math.min(oldText.length, newText.length);
	while (at < limit && oldText[at] === newText[at]) at += 1;
	const start = Math.max(0, at - 40);
	return {
		at,
		oldSnippet: oldText.slice(start, start + 120),
		newSnippet: newText.slice(start, start + 120),
	};
}

export function comparePageFacts(oldFacts: PageFacts, newFacts: PageFacts, options: CompareOptions): ParityDiff[] {
	const diffs: ParityDiff[] = [];

	if (oldFacts.title !== newFacts.title) {
		diffs.push({ field: "title", kind: "structural", old: oldFacts.title, new: newFacts.title });
	}
	if (oldFacts.metaDescription !== newFacts.metaDescription) {
		diffs.push({ field: "metaDescription", kind: "structural", old: oldFacts.metaDescription, new: newFacts.metaDescription });
	}
	if (oldFacts.metaRobots !== newFacts.metaRobots) {
		diffs.push({ field: "metaRobots", kind: "structural", old: oldFacts.metaRobots || null, new: newFacts.metaRobots || null });
	}

	const siteOrigins = [options.oldOrigin, options.newOrigin];
	const oldCanonical = normalizeUrlForCompare(oldFacts.canonical, oldFacts.url, siteOrigins);
	const newCanonical = normalizeUrlForCompare(newFacts.canonical, newFacts.url, siteOrigins);
	if (oldCanonical !== newCanonical) {
		diffs.push({ field: "canonical", kind: "structural", old: oldCanonical, new: newCanonical });
	}

	const oldHreflang = Object.fromEntries(
		Object.entries(oldFacts.hreflang)
			.sort(([a], [b]) => a.localeCompare(b))
			.map(([lang, href]) => [lang, normalizeUrlForCompare(href, oldFacts.url, siteOrigins)]),
	);
	const newHreflang = Object.fromEntries(
		Object.entries(newFacts.hreflang)
			.sort(([a], [b]) => a.localeCompare(b))
			.map(([lang, href]) => [lang, normalizeUrlForCompare(href, newFacts.url, siteOrigins)]),
	);
	if (JSON.stringify(oldHreflang) !== JSON.stringify(newHreflang)) {
		diffs.push({ field: "hreflang", kind: "structural", old: oldHreflang, new: newHreflang });
	}

	const ogKeys = [...new Set([...Object.keys(oldFacts.og), ...Object.keys(newFacts.og)])].sort();
	for (const key of ogKeys) {
		const oldValue = oldFacts.og[key];
		const newValue = newFacts.og[key];
		if (oldValue === undefined || newValue === undefined) {
			diffs.push({ field: key, kind: "structural", old: oldValue ?? null, new: newValue ?? null });
			continue;
		}
		let left = oldValue;
		let right = newValue;
		if (key === "og:url") {
			left = normalizeUrlForCompare(oldValue, oldFacts.url, siteOrigins) ?? "";
			right = normalizeUrlForCompare(newValue, newFacts.url, siteOrigins) ?? "";
		}
		if (left === right) continue;
		if (isOgImageKey(key) && options.sameOgImage?.(oldValue, newValue, key)) continue;
		diffs.push({ field: key, kind: "structural", old: oldValue, new: newValue });
	}

	if (JSON.stringify(oldFacts.h1) !== JSON.stringify(newFacts.h1)) {
		diffs.push({ field: "h1", kind: "design", old: oldFacts.h1, new: newFacts.h1 });
	}

	if (oldFacts.mainText !== newFacts.mainText) {
		const diff = firstTextDiff(oldFacts.mainText, newFacts.mainText);
		diffs.push({
			field: "mainText",
			kind: "design",
			old: { length: oldFacts.mainText.length, snippet: diff.oldSnippet },
			new: { length: newFacts.mainText.length, snippet: diff.newSnippet },
			note: `first difference at character ${diff.at}`,
		});
	}

	if (oldFacts.images.length !== newFacts.images.length) {
		diffs.push({ field: "imageCount", kind: "design", old: oldFacts.images.length, new: newFacts.images.length });
	}

	const checkImages = (side: "old" | "new", facts: PageFacts, statuses?: Map<string, { ok: boolean; status: number | string }>) => {
		if (!statuses) return;
		const seen = new Set<string>();
		for (const image of facts.images) {
			if (seen.has(image.url)) continue;
			seen.add(image.url);
			const status = statuses.get(image.url);
			if (status && !status.ok) {
				diffs.push({
					field: "imageResolve",
					kind: "structural",
					old: side === "old" ? { url: image.url, status: status.status } : undefined,
					new: side === "new" ? { url: image.url, status: status.status } : undefined,
					note: `${side} image did not resolve`,
				});
			}
		}
	};
	checkImages("old", oldFacts, options.oldImageStatus);
	checkImages("new", newFacts, options.newImageStatus);

	return diffs;
}

export function parseSitemapXml(xml: string): { kind: "index" | "urlset"; locs: string[] } {
	const kind = /<sitemapindex\b/i.test(xml) ? "index" : "urlset";
	const locs: string[] = [];
	for (const match of xml.matchAll(/<loc>\s*([\s\S]*?)\s*<\/loc>/gi)) {
		const value = decodeEntities(match[1]!).trim();
		if (value) locs.push(value);
	}
	return { kind, locs };
}

export function parseRobotsTxt(text: string): { rules: { directive: string; value: string }[]; sitemaps: string[] } {
	const rules: { directive: string; value: string }[] = [];
	const sitemaps: string[] = [];
	for (const rawLine of text.split(/\r?\n/)) {
		const line = rawLine.replace(/#.*$/, "").trim();
		if (!line) continue;
		const index = line.indexOf(":");
		if (index <= 0) continue;
		const directive = line.slice(0, index).trim().toLowerCase();
		const value = line.slice(index + 1).trim();
		if (!directive) continue;
		if (directive === "sitemap") {
			if (value) sitemaps.push(value);
			continue;
		}
		rules.push({ directive, value: directive === "user-agent" ? value.toLowerCase() : value });
	}
	return { rules, sitemaps };
}

export function compareRobots(
	oldParsed: { rules: { directive: string; value: string }[]; sitemaps: string[] },
	newParsed: { rules: { directive: string; value: string }[]; sitemaps: string[] },
	options: { oldOrigin: string; newOrigin: string },
): ParityDiff[] {
	const diffs: ParityDiff[] = [];
	const oldRules = JSON.stringify(oldParsed.rules);
	const newRules = JSON.stringify(newParsed.rules);
	if (oldRules !== newRules) {
		diffs.push({ field: "robots", kind: "structural", old: oldParsed.rules, new: newParsed.rules, note: "robots.txt crawl rules differ" });
	}
	const siteOrigins = [options.oldOrigin, options.newOrigin];
	const normalizeSitemaps = (list: string[], origin: string) =>
		[...new Set(list.map((value) => normalizeUrlForCompare(value, `${origin}/`, siteOrigins) ?? value))].sort();
	const oldMaps = normalizeSitemaps(oldParsed.sitemaps, options.oldOrigin);
	const newMaps = normalizeSitemaps(newParsed.sitemaps, options.newOrigin);
	if (JSON.stringify(oldMaps) !== JSON.stringify(newMaps)) {
		diffs.push({ field: "robotsSitemap", kind: "structural", old: oldMaps, new: newMaps });
	}
	return diffs;
}

export function compareSitemapPaths(oldPaths: string[], newPaths: string[]): ParityDiff[] {
	const oldSet = new Set(oldPaths.map(normalizePath));
	const newSet = new Set(newPaths.map(normalizePath));
	const missingInNew = [...oldSet].filter((path) => !newSet.has(path)).sort();
	const extraInNew = [...newSet].filter((path) => !oldSet.has(path)).sort();
	if (!missingInNew.length && !extraInNew.length) return [];
	return [
		{
			field: "sitemap",
			kind: "structural",
			old: { count: oldSet.size, paths: [...oldSet].sort() },
			new: { count: newSet.size, missingInNew, extraInNew },
			note: `${missingInNew.length} URL(s) in old sitemap absent from new; ${extraInNew.length} new URL(s) not in old sitemap`,
		},
	];
}

export function explanationMatches(explanation: Explanation, diff: ParityDiff, path: string): boolean {
	if (!explanation.reason || !String(explanation.reason).trim()) return false;
	const expPath = explanation.path;
	if (
		expPath !== undefined &&
		expPath !== "*" &&
		expPath !== path &&
		!(expPath.endsWith("*") && path.startsWith(expPath.slice(0, -1)))
	)
		return false;
	const field = explanation.field ?? "*";
	if (field === "*") return true;
	if (field === diff.field) return true;
	if (field.endsWith("*") && diff.field.startsWith(field.slice(0, -1))) return true;
	if (field === "og" && (diff.field.startsWith("og:") || diff.field.startsWith("twitter:"))) return true;
	if (field === "images" && (diff.field === "imageCount" || diff.field === "imageResolve")) return true;
	if (field === "hreflang" && diff.field.startsWith("hreflang")) return true;
	return false;
}

export function explainDiffs(
	diffs: ParityDiff[],
	path: string,
	explanations: Explanation[],
	gate: GateMode = "proof",
): ExplainedDiff[] {
	return diffs.map((diff) => {
		for (const explanation of explanations) {
			if (!explanationAllowedForGate(explanation, gate)) continue;
			if (!explanationMatches(explanation, diff, path)) continue;
			return {
				...diff,
				explained: true,
				explanation: {
					reason: String(explanation.reason).trim(),
					category: explanationCategory(explanation),
				},
			};
		}
		return { ...diff, explained: false };
	});
}

/**
 * Gate a parity run.
 *
 * - proof: existing report semantics, every diff needs an explanation, wildcards are fine.
 * - switch: the site's own front is built to match, so only exact-URL explanations with category
 *   `platform` or `legacy-defect` count, design diffs (H1, main text, image count) are failures,
 *   a main-content text diff is always a failure, and any wildcard-path explanation is invalid.
 */
export function checkGate(
	gate: GateMode,
	diffs: Array<ExplainedDiff & { path?: string }>,
	explanations: Explanation[],
): GateResult {
	const failures: GateFailure[] = [];
	if (gate === "switch") {
		for (const [index, explanation] of explanations.entries()) {
			if (!explanationHasWildcardPath(explanation)) continue;
			failures.push({
				path: explanation.path?.trim() || "*",
				field: explanation.field?.trim() || "*",
				code: "wildcard-explanation",
				reason: `explanation ${index} must name an exact URL path, not ${JSON.stringify(explanation.path ?? null)}`,
			});
		}
		for (const diff of diffs) {
			const path = diff.path ?? "/";
			const explanation = diff.explained ? diff.explanation : undefined;
			if (diff.field === "mainText") {
				failures.push({
					path,
					field: diff.field,
					code: "main-text-diff",
					...(explanation ? { category: explanation.category } : {}),
					reason: "page main-content text differs; a switch requires matching main content (chrome is excluded)",
				});
				continue;
			}
			if (diff.kind === "design") {
				failures.push({
					path,
					field: diff.field,
					code: "design-diff",
					...(explanation ? { category: explanation.category } : {}),
					reason: "design diff is not allowed for a switch gate",
				});
				continue;
			}
			if (!diff.explained || !explanation) {
				failures.push({
					path,
					field: diff.field,
					code: "unexplained",
					reason: "no exact platform or legacy-defect explanation covers this diff",
				});
				continue;
			}
			const category = explanationCategory(explanation);
			if (category !== "platform" && category !== "legacy-defect") {
				failures.push({
					path,
					field: diff.field,
					code: "disallowed-explanation-category",
					category,
					reason: `explanation category ${JSON.stringify(category)} is not allowed for a switch gate`,
				});
			}
		}
	} else {
		for (const diff of diffs) {
			if (diff.explained) continue;
			failures.push({
				path: diff.path ?? "/",
				field: diff.field,
				code: "unexplained",
				reason: "unexplained diff",
			});
		}
	}
	return { mode: gate, ok: failures.length === 0, failures };
}

export function parseUrlsFileContent(content: string): string[] {
	const trimmed = content.trim();
	if (!trimmed) return [];
	const normalizeEntry = (entry: string): string | null => {
		const text = entry.trim();
		if (!text || text.startsWith("#")) return null;
		if (/^https?:\/\//i.test(text)) {
			try {
				const url = new URL(text);
				return normalizePath(url.pathname) + url.search;
			} catch {
				return null;
			}
		}
		const hashIndex = text.indexOf("#");
		const withoutHash = hashIndex >= 0 ? text.slice(0, hashIndex) : text;
		if (!withoutHash.trim()) return null;
		const queryIndex = withoutHash.indexOf("?");
		const path = queryIndex >= 0 ? withoutHash.slice(0, queryIndex) : withoutHash;
		const search = queryIndex >= 0 ? withoutHash.slice(queryIndex) : "";
		return normalizePath(path.trim()) + search;
	};
	if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
		try {
			const parsed = JSON.parse(trimmed) as unknown;
			let entries: unknown[] = [];
			if (Array.isArray(parsed)) entries = parsed;
			else if (parsed && typeof parsed === "object") {
				const record = parsed as Record<string, unknown>;
				if (Array.isArray(record.urls)) entries = record.urls;
				else if (Array.isArray(record.routes)) entries = record.routes;
			}
			return entries
				.map((entry) => (typeof entry === "string" ? normalizeEntry(entry) : entry && typeof entry === "object" && typeof (entry as Record<string, unknown>).path === "string" ? normalizeEntry((entry as Record<string, unknown>).path as string) : null))
				.filter((entry): entry is string => Boolean(entry));
		} catch {
			/* fall through to line parsing */
		}
	}
	return trimmed
		.split(/\r?\n/)
		.map((line) => normalizeEntry(line))
		.filter((entry): entry is string => Boolean(entry));
}
