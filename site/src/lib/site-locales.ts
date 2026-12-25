/**
 * The locales a site configured, stored in its own published `site_settings` entry.
 *
 * The shared Astro config cannot name a default locale: every site runs the same engine build,
 * and a site's languages belong to the site. So `site_settings` (one entry, slug `settings`)
 * carries two generic fields:
 *   - `locales`: a JSON list of locale codes, e.g. `["en", "es"]`;
 *   - `default_locale`: the locale an omitted `locale` resolves to, e.g. `"en"`.
 *
 * Both are optional and additive: a site that has not set them (or has no published settings
 * entry yet) is English only, `["en"]` / `"en"`. That is what keeps every existing single-locale
 * site's routes and sitemap byte-identical.
 */
import { sql, type Kysely } from "kysely";

export const DEFAULT_SITE_LOCALES = ["en"] as const;
export const DEFAULT_SITE_LOCALE = "en";

/** Same shape EmDash accepts as a locale code (e.g. `en`, `es`, `pt-br`). */
export const LOCALE_CODE_PATTERN = /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i;

export type SiteLocales = {
	locales: string[];
	defaultLocale: string;
};

export type SiteLocalesRow = {
	locales?: unknown;
	default_locale?: unknown;
} | null | undefined;

export function isValidLocaleCode(value: unknown): value is string {
	return typeof value === "string" && LOCALE_CODE_PATTERN.test(value.trim());
}

function normalizeCode(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const code = value.trim().toLowerCase();
	return LOCALE_CODE_PATTERN.test(code) ? code : null;
}

/** Read a JSON column that may arrive already parsed (Postgres) or as text (D1/SQLite). */
function parseLocalesList(value: unknown): string[] {
	let raw = value;
	if (typeof raw === "string") {
		const text = raw.trim();
		if (!text) return [];
		try {
			raw = JSON.parse(text);
		} catch {
			return [];
		}
	}
	if (!Array.isArray(raw)) return [];
	const out: string[] = [];
	for (const entry of raw) {
		const candidate =
			typeof entry === "string" ? entry : entry && typeof entry === "object" ? (entry as { locale?: unknown; code?: unknown }).locale ?? (entry as { code?: unknown }).code : undefined;
		const code = normalizeCode(candidate);
		if (code && !out.includes(code)) out.push(code);
	}
	return out;
}

/** Turn one `site_settings` row (or none) into the site's locale configuration. */
export function parseSiteLocalesRow(row: SiteLocalesRow): SiteLocales {
	const rawLocales = parseLocalesList(row?.locales);
	const explicitDefault = normalizeCode(row?.default_locale);

	let locales = rawLocales;
	if (locales.length === 0) locales = explicitDefault ? [explicitDefault] : [...DEFAULT_SITE_LOCALES];

	let defaultLocale = explicitDefault;
	if (!defaultLocale || !locales.includes(defaultLocale)) {
		// An omitted default is English when the site offers it, otherwise its first locale.
		// A default that is not listed is still the site's default, so add it to the list.
		if (!defaultLocale) defaultLocale = locales.includes(DEFAULT_SITE_LOCALE) ? DEFAULT_SITE_LOCALE : locales[0]!;
		else if (!locales.includes(defaultLocale)) locales = [defaultLocale, ...locales];
	}
	if (!locales.includes(defaultLocale)) locales = [defaultLocale, ...locales];
	return { locales, defaultLocale };
}

/**
 * Read the site's locale configuration from its published `site_settings` entry.
 * A missing table/column (an old site before its schema sync) or no published row answers
 * the defaults; it never guesses a locale from content rows.
 */
export async function getSiteLocales(db: Kysely<unknown>): Promise<SiteLocales> {
	try {
		const result = await sql<{ locales: unknown; default_locale: unknown }>`
			SELECT locales, default_locale
			FROM ${sql.ref("ec_site_settings")}
			WHERE slug = 'settings'
				AND status = 'published'
				AND deleted_at IS NULL
			ORDER BY updated_at DESC, locale ASC, id ASC
			LIMIT 1
		`.execute(db);
		return parseSiteLocalesRow(result.rows[0]);
	} catch (error) {
		// Sites that have not yet synced the additive locale fields keep the English default.
		// Do not turn transient D1/Kysely failures into a successful English page response.
		const message = error instanceof Error ? error.message : String(error);
		if (/\b(no such table|no such column|undefined table|undefined column|does not exist)\b/i.test(message)) {
			return parseSiteLocalesRow(null);
		}
		const detail = error instanceof Error ? error : new Error(message);
		console.error("[site-locales] settings read failed", {
			name: detail.name,
			message: detail.message,
			cause: detail.cause,
		});
		throw error;
	}
}

/** Resolve a request's locale: explicit request, otherwise the site's default locale. */
export function resolveSiteLocale(site: SiteLocales, requested?: string | null): string {
	if (requested === undefined || requested === null || requested === "") return site.defaultLocale;
	const code = normalizeCode(requested);
	if (!code) throw new Error(`invalid locale: ${JSON.stringify(requested)}`);
	return code;
}

/** True when a site has more than one configured locale (the only case CMS hreflang applies). */
export function isMultilingual(site: SiteLocales): boolean {
	return site.locales.length > 1;
}
