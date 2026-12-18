/**
 * Per-site locale routing and alternates.
 *
 * A site's languages are content (`site()` answers the published `locales` and `defaultLocale`
 * from its own `site_settings`), never build configuration. The default locale is unprefixed;
 * every other configured locale lives under `/<locale>`; a prefix for the default locale or a
 * prefix the site does not publish is not a route. When the site has no published locale
 * configuration the kit falls back to English only (`["en"]` / `"en"`), the same fallback the
 * platform engine uses.
 *
 * The generated URLs match the engine's per-site sitemap (`site/src/lib/sitemap-i18n.ts`):
 * default unprefixed, other configured locales under `/<locale>`. This module is pure (no
 * Astro/DOM/filesystem) except for `getSiteLocales`, so the same rules are reused by pages and
 * tested against the engine's sitemap.
 */
import { siteOnce } from "./engine.ts";

export const LOCALE_CODE_PATTERN = /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i;
export const DEFAULT_SITE_LOCALES = ["en"] as const;
export const DEFAULT_SITE_LOCALE = "en";

export type SiteLocales = { locales: string[]; defaultLocale: string };

export function isValidLocaleCode(value: unknown): value is string {
	return typeof value === "string" && LOCALE_CODE_PATTERN.test(value.trim());
}

export function normalizeLocaleCode(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const code = value.trim().toLowerCase();
	return LOCALE_CODE_PATTERN.test(code) ? code : null;
}

function parseLocaleList(value: unknown): string[] {
	let raw = value;
	if (typeof raw === "string") {
		const trimmed = raw.trim();
		if (!trimmed) return [];
		try {
			raw = JSON.parse(trimmed);
		} catch {
			return [];
		}
	}
	if (!Array.isArray(raw)) return [];
	const out: string[] = [];
	for (const entry of raw) {
		const candidate =
			typeof entry === "string"
				? entry
				: entry && typeof entry === "object"
					? ((entry as { locale?: unknown }).locale ?? (entry as { code?: unknown }).code)
					: undefined;
		const code = normalizeLocaleCode(candidate);
		if (code && !out.includes(code)) out.push(code);
	}
	return out;
}

/** Parse the published site locale fields; absent/invalid configuration falls back to en only. */
export function parseSiteLocales(input: unknown): SiteLocales {
	const raw = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
	const explicitDefault = normalizeLocaleCode(raw.defaultLocale ?? raw.default_locale);
	let locales = parseLocaleList(raw.locales);
	if (locales.length === 0) locales = explicitDefault ? [explicitDefault] : [...DEFAULT_SITE_LOCALES];
	let defaultLocale = explicitDefault;
	if (!defaultLocale) {
		defaultLocale = locales.includes(DEFAULT_SITE_LOCALE) ? DEFAULT_SITE_LOCALE : locales[0]!;
	} else if (!locales.includes(defaultLocale)) {
		locales = [defaultLocale, ...locales];
	}
	if (!locales.includes(defaultLocale)) locales = [defaultLocale, ...locales];
	return { locales, defaultLocale };
}

/**
 * The site's locale configuration from the kit's `site()` call (content-v2 answers top-level
 * `locales` and `defaultLocale`; older or local settings may carry them in `settings`).
 * Missing or unreadable configuration defaults to English only.
 */
export async function getSiteLocales(): Promise<SiteLocales> {
	const answer = await siteOnce<{ locales?: unknown; defaultLocale?: unknown; settings?: Record<string, unknown> }>();
	if (answer && typeof answer === "object") {
		if (answer.locales !== undefined || answer.defaultLocale !== undefined) {
			return parseSiteLocales({ locales: answer.locales, defaultLocale: answer.defaultLocale });
		}
		if (answer.settings && typeof answer.settings === "object") return parseSiteLocales(answer.settings);
	}
	return parseSiteLocales(null);
}

export type LocaleRoute = {
	/** The locale the request path addresses (default when no configured prefix is present). */
	locale: string;
	/** The path with the configured non-default locale prefix removed. */
	path: string;
	/** True when the first segment is the configured default locale prefix (never valid). */
	unsupportedDefaultPrefix: boolean;
};

function cleanPath(pathname: string): string {
	const clean = pathname.replace(/\/+$/, "") || "/";
	return clean.startsWith("/") ? clean : `/${clean}`;
}

/**
 * Resolve a request pathname against the site's published locales.
 * - `/` and unprefixed paths use the default locale.
 * - `/<configured non-default locale>` and `/<locale>/...` use that locale.
 * - `/<defaultLocale>` (explicit prefix for the default locale) is flagged unsupported.
 * Unconfigured prefixes are left intact, so the router finds no route and answers 404.
 */
export function localeRoute(pathname: string, siteInput: unknown): LocaleRoute {
	const site = parseSiteLocales(siteInput);
	const clean = cleanPath(pathname);
	const segments = clean.split("/").filter(Boolean);
	if (segments.length === 0) return { locale: site.defaultLocale, path: "/", unsupportedDefaultPrefix: false };
	let first = segments[0]!;
	try {
		first = decodeURIComponent(first);
	} catch {
		first = segments[0]!;
	}
	const code = normalizeLocaleCode(first);
	if (code && code === site.defaultLocale) {
		return { locale: site.defaultLocale, path: clean, unsupportedDefaultPrefix: true };
	}
	if (code && site.locales.includes(code) && code !== site.defaultLocale) {
		const rest = segments.slice(1).join("/");
		return { locale: code, path: rest ? `/${rest}` : "/", unsupportedDefaultPrefix: false };
	}
	return { locale: site.defaultLocale, path: clean, unsupportedDefaultPrefix: false };
}

/** Remove this request locale's configured prefix (non-default locales live under /<locale>). */
export function stripLocalePath(pathname: string, locale: string, siteInput: unknown): string {
	const site = parseSiteLocales(siteInput);
	const clean = cleanPath(pathname);
	if (locale === site.defaultLocale) return clean;
	const prefix = `/${locale}`;
	if (clean === prefix) return "/";
	if (clean.startsWith(`${prefix}/`)) return clean.slice(prefix.length) || "/";
	return clean;
}

function withPrefix(path: string, locale: string): string {
	const match = /^([^?#]*)(.*)$/.exec(path);
	const pathname = match?.[1] || "/";
	const suffix = match?.[2] ?? "";
	const normalized = pathname.startsWith("/") ? pathname : `/${pathname}`;
	const prefixed = normalized === "/" ? `/${locale}` : `/${locale}${normalized}`;
	return `${prefixed}${suffix}`;
}

/** Public address of a path in one configured locale: default unprefixed, others prefixed. */
export function localizedPath(path: string, locale: string, siteInput: unknown): string {
	const site = parseSiteLocales(siteInput);
	const normalized = path.startsWith("/") ? path : `/${path}`;
	if (locale === site.defaultLocale) return normalized;
	if (!site.locales.includes(locale)) return normalized;
	return withPrefix(normalized, locale);
}

export { parseSiteLocales as siteLocalesFrom };

/**
 * Pick the published slug for one locale from an entry's translation variants.
 * The locale's own published variant wins; otherwise the default-locale variant (the same row
 * the front renders as fallback), then the first published variant, then the current slug.
 */
export function localeSlugFor(
	translations: { locale: string; slug: string | null }[],
	locale: string,
	siteInput: unknown,
	fallback: string,
): string {
	const own = translations.find((variant) => variant.locale === locale && variant.slug);
	if (own?.slug) return own.slug;
	const site = parseSiteLocales(siteInput);
	const fallbackVariant =
		translations.find((variant) => variant.locale === site.defaultLocale && variant.slug) ??
		translations.find((variant) => variant.slug);
	return fallbackVariant?.slug ?? fallback;
}
