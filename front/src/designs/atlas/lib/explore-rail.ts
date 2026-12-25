/**
 * Browse + compare rail model (docs/design/browse-compare.md §3).
 *
 * The rail is derived from the same payload the SSR catalogue already carries: ranked rows
 * are the listings with a normalised USD ask, sorted ascending; every other listing follows
 * under `Not ranked` in payload order and keeps the real reason it has no rank. Nothing is
 * guessed and no row re-sorts when it is picked — the compare tray is how a pick below the
 * fold stays visible.
 *
 * Pure functions only: the Astro component renders this server-side and the client rebuilds
 * the same rows after a selection change, so both lanes share one derivation.
 */

export type RailLocale = "en" | "es";

export type RailFact = { key: string; value: string; label?: string };
export type RailConfidence = { level: "high" | "medium" | "low"; label: string };

export type RailHome = {
	slug: string;
	title: string;
	askUsd: number | null;
	priceDisplay: string;
	priceState: string;
	sourceAskDisplay: string | null;
	photo: string | null;
	photoPosition?: string | null;
	outsideWorld: boolean;
	confidence?: RailConfidence | null;
};

export type RailPayload = {
	locale: RailLocale;
	cityName: string;
	region: {
		medianDisplay: string | null;
		total: number;
		priced: number;
		asOfDisplay: string | null;
		status: string;
	};
	homes: Record<string, RailHome>;
	details: Record<string, { facts: RailFact[] }>;
	/** Payload order, which is the unranked order the rail draws. */
	worldListings: { slug: string }[];
};

export type RailReason = "withdrawn" | "no-fx" | "no-price";

export type ExploreRailRow = {
	slug: string;
	title: string;
	/** Ranked position (1-based) or null when the listing is not ranked. */
	rank: number | null;
	reason: RailReason | null;
	/** Line 2: the real price display plus bedrooms when the payload states them. */
	line2: string;
	/** Line 3: delivery only, or the withholding reason for an unpriced row. */
	line3: string;
	stale: boolean;
	outside: boolean;
	photo: string | null;
	/** CSS object-position from the cover's media focal point; null/absent means centre. */
	photoPosition?: string | null;
	/** Confidence badge, or null when the source sent none (the row renders nothing extra). */
	confidence: RailConfidence | null;
	/** Compare pick order (1–4) or null; set from the URL/storage by the caller. */
	order: number | null;
};

export type ExploreRailLabels = {
	median: string;
	developments: string;
	checked: string;
	priced: (n: number) => string;
	inView: (n: number) => string;
	inViewTitle: (n: number) => string;
	ranked: (n: number) => string;
	notRanked: (n: number) => string;
	sort: readonly string[];
	sortAscending: string;
	compare: (n: number) => string;
	pickHint: string;
	chkTitle: (title: string) => string;
	remove: (title: string) => string;
	outside: string;
	stalePrefix: string;
	reason: Record<RailReason, string>;
	tabBrowse: string;
	tabDetail: string;
	tabCompare: (n: number) => string;
};

export type ExploreRail = {
	ranked: ExploreRailRow[];
	unranked: ExploreRailRow[];
	rankedCount: number;
	unrankedCount: number;
	total: number;
	summary: {
		median: string;
		total: number;
		priced: string;
		checked: string;
		checkedStale: boolean;
	};
	labels: ExploreRailLabels;
};

/** The text box holds about 30 mono characters at 11 px; no drawn row may truncate. */
export const RAIL_LINE_MAX = 30;

function t(locale: RailLocale, en: string, es: string): string {
	return locale === "es" ? es : en;
}

export function railLabels(locale: RailLocale): ExploreRailLabels {
	return {
		median: t(locale, "Median from", "Mediana desde"),
		developments: t(locale, "Developments", "Desarrollos"),
		checked: t(locale, "Checked", "Revisado"),
		priced: (n) => t(locale, `${n} priced`, `${n} con precio`),
		inView: (n) => t(locale, `In view ${n}`, `En vista ${n}`),
		inViewTitle: (n) => t(locale, `${n} ranked in view`, `${n} clasificados a la vista`),
		ranked: (n) => t(locale, `Ranked · ${n}`, `Clasificados · ${n}`),
		notRanked: (n) => t(locale, `Not ranked · ${n}`, `Sin clasificar · ${n}`),
		sort: [
			t(locale, "Price", "Precio"),
			t(locale, "Price / m²", "Precio / m²"),
			t(locale, "Delivery", "Entrega"),
			t(locale, "Bedrooms", "Recámaras"),
		],
		sortAscending: t(locale, "Price ↑", "Precio ↑"),
		compare: (n) => t(locale, `Compare (${n})`, `Comparar (${n})`),
		pickHint: t(locale, "Pick 2–4", "Elige 2–4"),
		chkTitle: (title) => t(locale, `Compare ${title}`, `Comparar ${title}`),
		remove: (title) => t(locale, `Remove ${title}`, `Quitar ${title}`),
		outside: t(locale, "Outside the 3D area", "Fuera del área 3D"),
		stalePrefix: t(locale, "Stale", "Desactualizado"),
		reason: {
			withdrawn: t(locale, "Price withdrawn", "Precio retirado"),
			"no-fx": t(locale, "No current exchange rate", "Sin tipo de cambio vigente"),
			"no-price": t(locale, "No price published", "Sin precio publicado"),
		},
		tabBrowse: t(locale, "Browse", "Explorar"),
		tabDetail: t(locale, "Detail", "Detalle"),
		tabCompare: (n) => t(locale, `Compare (${n})`, `Comparar (${n})`),
	};
}

/**
 * Why an unpriced listing has no rank. The three cases are the payload's own states, not a
 * judgement: a withdrawn price, a source ask with no current exchange rate, or no price at all.
 */
export function railReason(home: RailHome): RailReason | null {
	if (home.askUsd != null) return null;
	if (home.priceState === "expired") return "withdrawn";
	if (home.priceState === "unknown" || !home.sourceAskDisplay) return "no-price";
	return "no-fx";
}

function factValue(facts: RailFact[] | undefined, key: string): string | null {
	const fact = facts?.find((f) => f.key === key);
	return fact && fact.value ? fact.value : null;
}

/** Line 3 keeps `Stale ·` and, where the phase string is long, only its date segment. */
export function railLine3(delivery: string | null, stale: boolean, labels: ExploreRailLabels): string {
	if (!delivery) return stale ? labels.stalePrefix : "";
	const line = stale ? `${labels.stalePrefix} · ${delivery}` : delivery;
	if (line.length <= RAIL_LINE_MAX) return line;
	if (!stale) return line;
	const dateSegment = delivery.includes(" · ") ? delivery.split(" · ").pop() ?? delivery : delivery;
	return `${labels.stalePrefix} · ${dateSegment}`;
}

export function buildExploreRail(
	payload: RailPayload,
	picks: readonly string[] = [],
): ExploreRail {
	const labels = railLabels(payload.locale);
	const orderOf = new Map<string, number>();
	picks.slice(0, 4).forEach((slug, index) => orderOf.set(slug, index + 1));

	const rows: ExploreRailRow[] = payload.worldListings.map((listing) => {
		const home = payload.homes[listing.slug];
		const facts = payload.details[listing.slug]?.facts;
		const beds = factValue(facts, "beds");
		const delivery = factValue(facts, "delivery");
		const reason = railReason(home);
		const stale = home.priceState === "stale";
		const priced = reason == null;
		const line2 = beds ? `${home.priceDisplay} · ${beds} bd` : home.priceDisplay;
		const line3 = home.outsideWorld
			? labels.outside
			: priced
				? railLine3(delivery, stale, labels)
				: labels.reason[reason];
		return {
			slug: home.slug,
			title: home.title,
			rank: null,
			reason,
			line2,
			line3,
			stale,
			outside: home.outsideWorld,
			photo: home.photo,
			photoPosition: home.photoPosition ?? null,
			confidence: home.confidence ?? null,
			order: orderOf.get(home.slug) ?? null,
		};
	});

	const ranked = rows
		.filter((row) => row.reason == null)
		.sort((a, b) => {
			const askA = payload.homes[a.slug].askUsd ?? Number.POSITIVE_INFINITY;
			const askB = payload.homes[b.slug].askUsd ?? Number.POSITIVE_INFINITY;
			return askA - askB;
		})
		.map((row, index) => ({ ...row, rank: index + 1 }));
	const rankedSlugs = new Set(ranked.map((row) => row.slug));
	const unranked = rows.filter((row) => !rankedSlugs.has(row.slug));

	return {
		ranked,
		unranked,
		rankedCount: ranked.length,
		unrankedCount: unranked.length,
		total: payload.region.total,
		summary: {
			median: payload.region.medianDisplay ?? "—",
			total: payload.region.total,
			priced: labels.priced(payload.region.priced),
			checked: payload.region.asOfDisplay ?? "—",
			checkedStale: payload.region.status === "stale",
		},
		labels,
	};
}


/* ------------------------------------------------------------------ HTML */

const railEsc = (value: unknown): string =>
	String(value ?? "")
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");

export function railRowHtml(row: ExploreRailRow, locale: RailLocale, selectedSlug: string | null): string {
	const title = railEsc(row.title);
	const cls = ["row", row.stale ? "is-stale" : "", row.slug === selectedSlug ? "is-sel" : "", row.outside ? "is-outside" : "", row.order != null ? "is-picked" : ""].filter(Boolean).join(" ");
	const thumb = row.photo
		? `<a class="thumb" href="${locale === "es" ? "/es" : ""}/explore?dev=${encodeURIComponent(row.slug)}" data-rail-select="${railEsc(row.slug)}" aria-label="${title}"><img src="${railEsc(row.photo)}" alt=""${row.photoPosition ? ` style="object-position:${railEsc(row.photoPosition)};"` : ""} loading="lazy" decoding="async" /></a>`
		: `<a class="thumb thumb--hatch" href="${locale === "es" ? "/es" : ""}/explore?dev=${encodeURIComponent(row.slug)}" data-rail-select="${railEsc(row.slug)}" title="${locale === "es" ? "Sin fotografía publicada" : "No photo published"}" aria-label="${title}"></a>`;
	const chkTitle = (locale === "es" ? `Comparar ${row.title}` : `Compare ${row.title}`);
	const labelHint = locale === "es" ? `En comparación ${row.order ?? ""}` : `In compare ${row.order ?? ""}`;
	return `<div class="${cls}" data-rail-row data-slug="${railEsc(row.slug)}"${row.rank != null ? ` data-rank="${row.rank}"` : ""}>
		${thumb}
		<a class="tx" href="${locale === "es" ? "/es" : ""}/explore?dev=${encodeURIComponent(row.slug)}" data-rail-select="${railEsc(row.slug)}">
			<div class="tx__n" title="${title}">${title}</div>
			<div class="tx__2" title="${railEsc(row.line2)}">${railEsc(row.line2)}</div>
			<div class="tx__3" title="${railEsc(row.line3)}">${railEsc(row.line3)}</div>
			${row.confidence ? `<div class="tx__cf" data-confidence-badge data-confidence-level="${railEsc(row.confidence.level)}">${railEsc(row.confidence.label)}</div>` : ""}
		</a>
		<button class="chk${row.order != null ? " on" : ""}" type="button" data-compare-toggle="${railEsc(row.slug)}" title="${railEsc(chkTitle)}" aria-label="${railEsc(row.order != null ? labelHint : chkTitle)}" aria-pressed="${row.order != null ? "true" : "false"}"><b aria-hidden="true">${row.order != null ? "✓" : ""}</b></button>
	</div>`;
}

export function railRowsHtml(rail: ExploreRail, locale: RailLocale, selectedSlug: string | null): string {
	const ranked = rail.ranked.map((row) => railRowHtml(row, locale, selectedSlug)).join("");
	const unranked = rail.unranked.map((row) => railRowHtml(row, locale, selectedSlug)).join("");
	return `${ranked}${rail.unrankedCount > 0 ? `<div class="listdiv" data-rail-unranked>${railEsc(rail.labels.notRanked(rail.unrankedCount))}</div>${unranked}` : ""}`;
}
