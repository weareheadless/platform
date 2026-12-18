/**
 * Projection-only normalisation for the Atlas dev reader.
 *
 * The local Atlas projection is an upstream EmDash REST snapshot (mirror.json) whose rows were
 * produced before the published content-v2 envelope existed. The production Atlas front never
 * imports this file: it lives only in `scripts/atlas-dev/` and turns the dev upstream data into
 * the same published content-v2 shapes the real engine returns (`{ id, slug, locale,
 * translationGroup, data }`, `entries` pages with `nextCursor`/`hasMore`, `translations`).
 *
 * Projection-only assumptions kept here:
 *  - upstream rows without `translation_group` get a stable projection-only group key derived
 *    from collection + slug (the real engine allocates real translation groups);
 *  - a missing published `site_settings` entry falls back to the projection's en/es setup
 *    (the managed site reads real `site_settings` through the engine);
 *  - the upstream separate `fx` collection is published as a `datasets` row with envelope slug
 *    `fx`, so the front reads only the standard `datasets` collection.
 */

export const PROJECTION_LOCALES = { locales: ["en", "es"], defaultLocale: "en" };

const LOCALE_RE = /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i;

export function normalizeLocale(value) {
	if (typeof value !== "string") return null;
	const code = value.trim().toLowerCase();
	return LOCALE_RE.test(code) ? code : null;
}

function parseLocaleList(value) {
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
	const out = [];
	for (const item of raw) {
		const candidate = typeof item === "string" ? item : item && typeof item === "object" ? item.locale ?? item.code : undefined;
		const code = normalizeLocale(candidate);
		if (code && !out.includes(code)) out.push(code);
	}
	return out;
}

/** Parse a published `site_settings` row (when the dev upstream carries one), else projection defaults. */
export function parseProjectionSiteLocales(rows = []) {
	const row = Array.isArray(rows) ? rows.find((item) => item && (item.slug ?? item.data?.slug) === "settings") ?? rows[0] : null;
	if (!row) return { ...PROJECTION_LOCALES, locales: [...PROJECTION_LOCALES.locales] };
	const data = row.data && typeof row.data === "object" ? row.data : {};
	const rawLocales = data.locales ?? row.locales;
	const rawDefault = data.default_locale ?? data.defaultLocale ?? row.default_locale ?? row.defaultLocale;
	let locales = parseLocaleList(rawLocales);
	const explicitDefault = normalizeLocale(rawDefault);
	if (locales.length === 0) locales = explicitDefault ? [explicitDefault] : [...PROJECTION_LOCALES.locales];
	let defaultLocale = explicitDefault;
	if (!defaultLocale) defaultLocale = locales.includes("en") ? "en" : locales[0];
	else if (!locales.includes(defaultLocale)) locales = [defaultLocale, ...locales];
	return { locales, defaultLocale };
}

const clone = (value) => JSON.parse(JSON.stringify(value === undefined ? {} : value));
const text = (value) => (typeof value === "string" && value.trim() ? value.trim() : null);

function projectionGroup(collection, slug) {
	// Dev projection only: the upstream REST snapshot lacks translation_group. Stable per
	// logical slug; never used by the production reader to invent a translation identity.
	return `projection:${collection}:${slug}`;
}

/** Normalise one upstream REST row to the published content-v2 envelope (custom data only). */
export function toPublishedEnvelope(collection, raw, requestedLocale = "en") {
	const data = clone(raw?.data ?? {});
	const slug = text(raw?.slug) ?? text(data.slug) ?? text(raw?.id);
	if (!slug) throw new Error(`projection ${collection}: row has no slug (${raw?.id ?? "?"})`);
	const locale = normalizeLocale(raw?.locale) ?? normalizeLocale(data.locale) ?? normalizeLocale(requestedLocale) ?? "en";
	const translationGroup =
		text(raw?.translationGroup) ??
		text(raw?.translation_group) ??
		text(data.translationGroup) ??
		text(data.translation_group) ??
		projectionGroup(collection, slug);
	return {
		id: text(raw?.id) ?? `${collection}:${locale}:${slug}`,
		slug,
		locale,
		translationGroup,
		data,
	};
}

/** Publish the projection's synthetic/side-channel data as standard `datasets` envelopes. */
export function projectionDatasets({ fxRows = [], poiLayers = [], marineFixture = null, localUpdatesFixture = null } = {}, locale = "en") {
	const out = [];
	const fxRow = (Array.isArray(fxRows) ? fxRows : []).find((row) => (normalizeLocale(row?.locale) ?? "en") === locale) ?? null;
	if (fxRow) {
		const rawData = fxRow.data && typeof fxRow.data === "object" ? fxRow.data : {};
		const payload = rawData.data && typeof rawData.data === "object" ? rawData.data : {};
		const asOf = text(rawData.as_of) ?? text(payload.as_of);
		out.push({
			id: text(fxRow.id) ?? "fx-frozen",
			slug: "fx",
			locale,
			translationGroup: text(fxRow.translationGroup) ?? text(fxRow.translation_group) ?? "projection:datasets:fx",
			data: {
				title: text(rawData.title) ?? "fx",
				as_of: asOf,
				data: { ...payload, ...(asOf ? { as_of: asOf } : {}) },
			},
		});
	}
	if (locale === "en") {
		for (const layer of poiLayers ?? []) {
			const townSlug = text(layer?.town_slug) ?? text(layer?.townSlug);
			if (!townSlug) continue;
			out.push({
				id: `poi-${townSlug}`,
				slug: `poi-${townSlug}`,
				locale: "en",
				translationGroup: `projection:datasets:poi-${townSlug}`,
				data: {
					title: `Points of interest · ${layer.town ?? townSlug}`,
					summary: layer.attribution,
					data: layer,
					as_of: layer.as_of,
				},
			});
		}
		if (marineFixture) {
			const marine = { ...marineFixture, as_of: marineFixture.as_of ?? new Date().toISOString() };
			out.push({
				id: "marine",
				slug: "marine",
				locale: "en",
				translationGroup: "projection:datasets:marine",
				data: { title: "Marine conditions", summary: marine.attribution, data: marine, as_of: marine.as_of },
			});
		}
		if (localUpdatesFixture) {
			out.push({
				id: "local-updates",
				slug: "local-updates",
				locale: "en",
				translationGroup: "projection:datasets:local-updates",
				data: { title: "Local research sample", data: localUpdatesFixture, as_of: localUpdatesFixture.as_of },
			});
		}
	}
	return out;
}
