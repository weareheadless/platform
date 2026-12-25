/**
 * Browse + compare: pure compare model, marks and HTML renderers
 * (docs/design/browse-compare.md §4–§8).
 *
 * Everything here is derived from published payload fields. Nothing is guessed: a missing
 * structured fact prints `Not published by the developer` (or the localized equivalent), and
 * a row that is missing for every pick is hidden. Distances are straight-line km from the
 * listing's published pin to two named Tulum reference points (Av. Tulum × Av. Cobá and Playa
 * Ruinas) — never routed, always labelled as estimates.
 */
import type { ListingDetail } from "./listing-detail";
import type { Locale, Listing } from "./model";
import { formatNumber } from "./model";

/* ------------------------------------------------------------------ geography */

/** Named reference points for the honest straight-line estimates (no routing service). */
export const TULUM_CENTRE = { lat: 20.211, lng: -87.465 } as const; // Av. Tulum × Av. Cobá
export const TULUM_BEACH = { lat: 20.2135, lng: -87.4285 } as const; // Playa Ruinas

export function haversineKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
	const R = 6371.0088;
	const rad = (deg: number) => (deg * Math.PI) / 180;
	const dLat = rad(b.lat - a.lat);
	const dLng = rad(b.lng - a.lng);
	const la1 = rad(a.lat);
	const la2 = rad(b.lat);
	const h = Math.sin(dLat / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin(dLng / 2) ** 2;
	return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function distanceLabel(pin: { lat: number | null; lng: number | null } | null, ref: { lat: number; lng: number }): string | null {
	if (!pin || typeof pin.lat !== "number" || typeof pin.lng !== "number" || !Number.isFinite(pin.lat) || !Number.isFinite(pin.lng)) return null;
	return `${haversineKm({ lat: pin.lat, lng: pin.lng }, ref).toFixed(1)} km`;
}

/* ------------------------------------------------------------------ model */

export type CompareBenchmark = {
	listed: number | null;
	priced: number | null;
	signal: string | null;
	signalNote: string | null;
};

export type CompareHome = {
	slug: string;
	title: string;
	detailHref: string;
	photo: string | null;
	photoAlt: string | null;
	photoPosition?: string | null;
	outsideWorld: boolean;
	lat: number | null;
	lng: number | null;
	hoodLabel: string | null;
	hoodQualifier: string | null;
	hoodKey: string | null;
	hoodProse: boolean;
	typeLabel: string | null;
	unitTypesLabel: string | null;
	bedsLabel: string | null;
	bathroomsLabel: string | null;
	sizeLabel: string | null;
	sizeNote: string | null;
	unitsLabel: string | null;
	lotLabel: string | null;
	lotNote: string | null;
	deliveryLabel: string | null;
	deliveryNote: string | null;
	delivered: boolean;
	deliveryDate: string | null;
	developerLabel: string | null;
	financingLabel: string | null;
	financingNote: string | null;
	priceValue: string | null;
	priceQualifier: string | null;
	priceCurrency: string | null;
	priceNumber: number | null;
	isFrom: boolean;
	range: string | null;
	perAreaValue: string | null;
	perAreaQualifier: string | null;
	perAreaCurrency: string | null;
	perAreaNumber: number | null;
	state: string;
	stateLabel: string;
	stale: boolean;
	sheetDate: string | null;
	freshnessAsOf: string | null;
	updatedAt: string | null;
	distanceCentre: string | null;
	distanceBeach: string | null;
	precision: string;
	benchmark: CompareBenchmark;
};

export type CompareStrings = ReturnType<typeof compareStrings>;

const OPEN = "–";

function numberWord(n: number, es: boolean): string {
	if (es) return String(n);
	return ({ 2: "Both", 3: "All three", 4: "All four", 5: "All five", 6: "All six" } as Record<number, string>)[n] ?? `All ${n}`;
}

export function proseHood(summary: string | null | undefined): string | null {
	if (!summary) return null;
	const match = /\b(Regi[oó]n\s+\d+)\b/i.exec(summary);
	if (!match) return null;
	return match[1]!.replace(/Regi[oó]n/i, "Region");
}

function parseAmount(value: string | null | undefined): number | null {
	if (!value) return null;
	const digits = value.replace(/[^\d.,]/g, "").replace(/,/g, "");
	const n = Number(digits);
	return Number.isFinite(n) && n > 0 ? n : null;
}

function parseCurrency(value: string | null | undefined, fallback: string | null): string | null {
	const match = value ? /^([A-Z]{3})\b/.exec(value.trim()) : null;
	return match?.[1] ?? fallback;
}

function factOf(detail: ListingDetail, key: string): { value: string; note: string | null } | null {
	const fact = detail.facts.find((entry) => entry.key === key);
	return fact ? { value: fact.value, note: fact.note } : null;
}

export function buildCompareHome(input: {
	listing: Listing;
	detail: ListingDetail;
	detailHref: string;
	photo: string | null;
	photoAlt: string | null;
	photoPosition?: string | null;
	outsideWorld: boolean;
	benchmark: CompareBenchmark;
	locale: Locale;
	strings: CompareStrings;
}): CompareHome {
	const { listing, detail, locale, strings } = input;
	const es = locale === "es";
	const facts = detail.facts;
	const factV = (key: string) => factOf(detail, key)?.value ?? null;
	const typeLabel = factV("types");
	const unitTypesLabel = factV("unit-types");
	const bedsLabel = factV("beds");
	const bathroomsLabel = factV("baths");
	const size = factOf(detail, "size");
	const unitsLabel = factV("units");
	const lot = factOf(detail, "land");
	const deliveryLabel = factV("delivery");
	const developerLabel = factV("developer");
	const financingLabel = factV("financing");
	const structuredHood = factV("hood");
	const hoodProse = !structuredHood ? proseHood(listing.summary) : null;
	const hoodLabel = structuredHood ?? hoodProse;
	const hoodQualifier = !structuredHood && hoodProse ? strings.proseLabel : null;
	const deliveryState = (listing.delivery ?? "").toLowerCase();
	const delivered = deliveryState === "ready" || /^(ready|listo|terminado|entregado|entrega inmediata)/i.test(deliveryLabel ?? "");
	const deliveryDate = listing.deliveryDate ? String(listing.deliveryDate) : null;
	const hasDeliveryDate = Boolean(deliveryDate && !/^(inmediata|immediate|now)$/i.test(deliveryDate));
	const deliveryNote = deliveryLabel && !hasDeliveryDate && delivered ? strings.noDatePublished : null;
	const price = detail.price;
	const priceNumber = price.display ? parseAmount(price.display) : null;
	const priceCurrency = listing.currency ?? parseCurrency(price.range, null);
	const priceQualifier = !price.display
		? null
		: price.isFrom
			? strings.from
			: priceCurrency && priceCurrency !== "USD"
				? strings.sourceCurrency
				: strings.fixedPrice;
	const perAreaValue = price.perArea?.value ?? null;
	const perAreaCurrency = parseCurrency(perAreaValue, priceCurrency);
	const perAreaNumber = parseAmount(perAreaValue);
	const perAreaQualifier = perAreaValue ? strings.sourceCurrency : null;
	const financingNote = !financingLabel && listing.summary && /payment|financ|plan de pago|financiamiento/i.test(listing.summary)
		? strings.paymentPlanProse
		: null;
	return {
		slug: listing.slug,
		title: detail.title,
		detailHref: input.detailHref,
		photo: input.photo,
		photoAlt: input.photoAlt,
		photoPosition: input.photoPosition ?? null,
		outsideWorld: input.outsideWorld,
		lat: listing.lat,
		lng: listing.lng,
		hoodLabel,
		hoodQualifier,
		hoodKey: hoodLabel,
		hoodProse: Boolean(hoodProse),
		typeLabel,
		unitTypesLabel,
		bedsLabel,
		bathroomsLabel,
		sizeLabel: size?.value ?? null,
		sizeNote: size?.note ?? null,
		unitsLabel,
		lotLabel: lot?.value ?? null,
		lotNote: lot?.note ?? null,
		deliveryLabel,
		deliveryNote,
		delivered,
		deliveryDate,
		developerLabel,
		financingLabel,
		financingNote,
		priceValue: price.display,
		priceQualifier,
		priceCurrency,
		priceNumber: priceNumber !== null && price.state !== "expired" ? priceNumber : null,
		isFrom: price.isFrom,
		range: price.range,
		perAreaValue,
		perAreaQualifier,
		perAreaCurrency,
		perAreaNumber: price.state === "expired" ? null : perAreaNumber,
		state: price.state,
		stateLabel: price.stateLabel,
		stale: price.state === "stale",
		sheetDate: price.sheetDate,
		freshnessAsOf: price.freshnessAsOf,
		updatedAt: price.updatedAt,
		distanceCentre: distanceLabel({ lat: listing.lat, lng: listing.lng }, TULUM_CENTRE),
		distanceBeach: distanceLabel({ lat: listing.lat, lng: listing.lng }, TULUM_BEACH),
		precision: strings.precisionValue,
		benchmark: input.benchmark,
	};
}

/* ------------------------------------------------------------------ strings */

export function compareStrings(locale: Locale) {
	const es = locale === "es";
	const t = (en: string, sp: string) => (es ? sp : en);
	return {
		locale,
		es,
		compare: t("Compare", "Comparar"),
		compareN: (n: number) => t(`Compare (${n})`, `Comparar (${n})`),
		picks: (n: number) => t(`${n} ${n === 1 ? "pick" : "picks"}`, `${n} ${n === 1 ? "elegido" : "elegidos"}`),
		currency: (n: number, code: string) => `${code} ${t(n === 1 ? "currency" : "currencies", n === 1 ? "moneda" : "monedas")}`,
		currenciesCount: (n: number) => t(`${n} ${n === 1 ? "currency" : "currencies"}`, `${n} ${n === 1 ? "moneda" : "monedas"}`),
		fxNone: t("no current exchange rate", "sin tipo de cambio vigente"),
		snapshot: t("snapshot", "lote"),
		pickOrder: t("n = pick order", "n = orden de elección"),
		onlyDiff: t("Only differences", "Solo diferencias"),
		oneHidden: t("one identical row hidden", "se oculta una fila idéntica"),
		groupPrice: t("PRICE", "PRECIO"),
		groupUnits: t("UNITS", "UNIDADES"),
		groupDelivery: t("DELIVERY & TERMS", "ENTREGA Y CONDICIONES"),
		groupLocation: t("LOCATION", "UBICACIÓN"),
		groupNeighbourhood: t("NEIGHBOURHOOD", "COLONIA"),
		groupFreshness: t("FRESHNESS", "VIGENCIA"),
		unitsNote: t("Only published values · a blank names the reason", "Solo valores publicados · un hueco nombra el motivo"),
		locationNote: t(
			"≈ straight-line from Av. Tulum × Av. Cobá and Playa Ruinas, from each pin · not routed",
			"≈ línea recta desde Av. Tulum × Av. Cobá y Playa Ruinas, desde cada pin · sin ruta",
		),
		neighbourhoodNote: (total: number) =>
			t(`Counts from the ${total}-row snapshot · one price is a signal, not a median`, `Conteos del corte de ${total} filas · un precio es una señal, no una mediana`),
		freshnessNote: t(
			'Payload "updated" repeats "price status as of" · stale = older than the window',
			'«Actualizado» repite «estado del precio al» · desactualizado = fuera de ventana',
		),
		fromPrice: t("From price", "Precio desde"),
		perArea: t("Price per m²", "Precio por m²"),
		publishedRange: t("Published range", "Rango publicado"),
		type: t("Type", "Tipo"),
		unitTypes: t("Unit types", "Tipos de unidad"),
		bedrooms: t("Bedrooms", "Recámaras"),
		bathrooms: t("Bathrooms", "Baños"),
		size: t("Size", "Tamaño"),
		units: t("Units", "Unidades"),
		delivery: t("Delivery", "Entrega"),
		developer: t("Developer", "Desarrollador"),
		financing: t("Financing", "Financiamiento"),
		neighbourhood: t("Neighbourhood", "Colonia"),
		toCentre: t("≈ To centre", "≈ Al centro"),
		toBeach: t("≈ To beach", "≈ A la playa"),
		locationPrecision: t("Location precision", "Precisión de ubicación"),
		listedInArea: t("Listed in area", "Publicados en la zona"),
		withPrice: t("With a published price", "Con precio publicado"),
		priceSignal: t("Price signal", "Señal de precio"),
		listedPriced: t("Listed · priced", "Publicados · con precio"),
		priceStatus: t("Price status", "Estado del precio"),
		priceList: t("Price list", "Lista de precios"),
		priceStatusAsOf: t("Price status as of", "Estado del precio al"),
		from: t("From", "Desde"),
		fixedPrice: t("Fixed price", "Precio fijo"),
		sourceCurrency: t("Source currency", "Moneda de origen"),
		proseLabel: t("Label in prose only", "Etiqueta solo en prosa"),
		noDatePublished: t("No date published", "Sin fecha publicada"),
		noDateShort: t("No date", "Sin fecha"),
		paymentPlanProse: t("Payment plan in prose; no terms table", "Plan de pago en prosa; sin tabla de condiciones"),
		notPublished: t("Not published by the developer", "No publicado por el desarrollador"),
		onePublishedPrice: t("One published price", "Un precio publicado"),
		noPhoto: t("No photo published", "Sin fotografía publicada"),
		open: t("Open ↗", "Abrir ↗"),
		remove: (title: string) => t(`Remove ${title}`, `Quitar ${title}`),
		closeEsc: t("Close (Esc)", "Cerrar (Esc)"),
		ask: t("Ask about these", "Preguntar por estos"),
		askN: (n: number) => ` (${n})`,
		legendStrong: t("Marks are text + underline, never colour alone", "Las marcas son texto + subrayado, nunca solo color"),
		legendLowest: t("Lowest", "Mínimo"),
		legendLowestM2: t("Lowest / m²", "Mínimo / m²"),
		legendStraight: t("≈ straight-line", "≈ línea recta"),
		legendNumbers: t("numbers = pick order", "números = orden de elección"),
		earliest: t("Earliest", "Más pronto"),
		lowest: (code: string) => t(`Lowest · ${code}`, `Mínimo · ${code}`),
		lowestM2: (code: string) => t(`Lowest / m² · ${code}`, `Mínimo / m² · ${code}`),
		allDelivered: (n: number) =>
			t(
				`${numberWord(n, false)} have delivered · no Earliest mark when every pick is ready`,
				`${numberWord(n, true)} ya entregados · sin marca Más pronto cuando todos están listos`,
			),
		someDelivered: (n: number) => t(`${n} delivered · Earliest compares future dates only`, `${n} entregados · Más pronto solo compara fechas futuras`),
		deliveryMixed: t("Earliest compares future dates only", "Más pronto solo compara fechas futuras"),
		priceMixed: (usdPicks: string, otherPicks: string, otherCurrency: string) =>
			t(
				`USD marks cover picks ${usdPicks} · ${otherPicks} publishes in ${otherCurrency}`,
				`Las marcas USD cubren los elegidos ${usdPicks} · ${otherPicks} publica en ${otherCurrency}`,
			),
		priceSame: (currency: string) => t(`All picks publish in ${currency}`, `Todos los elegidos publican en ${currency}`),
		priceNoMarks: t("No like-for-like price marks across currencies", "Sin marcas de precio comparable entre monedas"),
		precisionValue: t("Unknown · pin only", "Desconocido · solo pin"),
		noBenchmark: t("Not in the published snapshot", "No está en el corte publicado"),
		phoneFxCaveat: (a: string, b: string, bothSame: boolean, currency: string) =>
			bothSame
				? t(
						`Pair ${a}–${b} are both ${currency}; nothing is converted.`,
						`La pareja ${a}–${b} está en ${currency}; no se convierte nada.`,
					)
				: t(
						`Pair ${a}–${b} mix currencies; nothing is converted.`,
						`La pareja ${a}–${b} mezcla monedas; no se convierte nada.`,
					),
		phoneNoExchange: t("No current exchange rate", "Sin tipo de cambio vigente"),
		phoneSnapshot: t("snapshot", "lote"),
		phoneFx: t(
			"≈ straight-line from Av. Tulum × Av. Cobá and Playa Ruinas, from each pin · not routed.",
			"≈ línea recta desde Av. Tulum × Av. Cobá y Playa Ruinas, desde cada pin · sin ruta.",
		),
		tabBrowse: t("Browse", "Explorar"),
		tabDetail: t("Detail", "Detalle"),
		toast: (n: number) => t(`Enquiry opened with ${n} picks · local test sink`, `Consulta abierta con ${n} elegidos · receptor local de prueba`),
		askTitle: (n: number) => t(`Ask about these (${n})`, `Preguntar por estos (${n})`),
		askPicksLabel: t("Picks attached", "Elegidos adjuntos"),
		outside: t("Outside the 3D area", "Fuera del área 3D"),
		pickHint: t("Pick 2–4", "Elige 2–4"),
		removeChip: (title: string) => t(`Remove ${title}`, `Quitar ${title}`),
	};
}

/* ------------------------------------------------------------------ marks */

export type CompareMarks = {
	lowestPrice: Record<string, string>;
	lowestPerArea: Record<string, string>;
	earliest: string | null;
	notes: {
		price: string;
		delivery: string;
		neighbourhood: string;
	};
	currencies: string[];
	fxSubtitle: string;
};

export function computeCompareMarks(input: {
	picks: readonly string[];
	homes: Record<string, CompareHome>;
	strings: CompareStrings;
	fxSubtitle: string;
	snapshotTotal: number;
}): CompareMarks {
	const { picks, homes, strings } = input;
	const present = picks.map((slug) => homes[slug]).filter((home): home is CompareHome => Boolean(home));

	// Lowest marks are scoped to each currency with at least two priced picks: ranking a single
	// MXN pick against USD picks would need an exchange rate the payload does not have.
	const lowestPrice: Record<string, string> = {};
	const lowestPerArea: Record<string, string> = {};
	const byCurrency = new Map<string, CompareHome[]>();
	for (const home of present) {
		const code = home.priceCurrency ?? "";
		if (!code || home.priceNumber === null) continue;
		const list = byCurrency.get(code) ?? [];
		list.push(home);
		byCurrency.set(code, list);
	}
	for (const [code, group] of byCurrency) {
		if (group.length < 2) continue;
		const min = group.reduce((best, home) => ((home.priceNumber ?? Infinity) < (best.priceNumber ?? Infinity) ? home : best), group[0]!);
		lowestPrice[min.slug] = strings.lowest(code);
	}
	const areaByCurrency = new Map<string, CompareHome[]>();
	for (const home of present) {
		const code = home.perAreaCurrency ?? "";
		if (!code || home.perAreaNumber === null) continue;
		const list = areaByCurrency.get(code) ?? [];
		list.push(home);
		areaByCurrency.set(code, list);
	}
	for (const [code, group] of areaByCurrency) {
		if (group.length < 2) continue;
		const min = group.reduce((best, home) => ((home.perAreaNumber ?? Infinity) < (best.perAreaNumber ?? Infinity) ? home : best), group[0]!);
		lowestPerArea[min.slug] = strings.lowestM2(code);
	}

	const currencies = [...new Set(present.map((home) => home.priceCurrency).filter((code): code is string => Boolean(code)))];
	const priceNote =
		currencies.length > 1
			? (() => {
					const usd = present.map((home, i) => ({ home, n: i + 1 })).filter(({ home }) => home.priceCurrency === "USD");
					const other = present.map((home, i) => ({ home, n: i + 1 })).filter(({ home }) => home.priceCurrency && home.priceCurrency !== "USD");
					if (usd.length && other.length) {
						const usdNumbers = usd.map(({ n }) => n).join(", ");
						const otherNumbers = other.map(({ n }) => n).join(", ");
						const otherCode = other[0]!.home.priceCurrency ?? "";
						return strings.priceMixed(usdNumbers, otherNumbers, otherCode);
					}
					return strings.priceNoMarks;
				})()
			: currencies.length === 1
				? strings.priceSame(currencies[0]!)
				: strings.priceNoMarks;

	// Delivered-first rule: Ready is a state, not a date to rank. Suppress when two or more
	// picks are already delivered; when none is delivered, mark the earliest future date.
	const delivered = present.filter((home) => home.delivered);
	let earliest: string | null = null;
	if (delivered.length < 2) {
		// Future dates only: an already-delivered pick is a state, not a date to rank.
		const dated = present
			.filter((home) => !home.delivered)
			.map((home) => ({ home, stamp: home.deliveryDate ? Date.parse(home.deliveryDate) : NaN }))
			.filter((entry) => Number.isFinite(entry.stamp));
		if (dated.length) {
			dated.sort((a, b) => a.stamp - b.stamp);
			earliest = dated[0]!.home.slug;
		}
	}
	let deliveryNote = strings.deliveryMixed;
	if (present.length > 1 && delivered.length === present.length) deliveryNote = strings.allDelivered(present.length);
	else if (delivered.length >= 2) deliveryNote = strings.someDelivered(delivered.length);

	return {
		lowestPrice,
		lowestPerArea,
		earliest,
		notes: {
			price: priceNote,
			delivery: deliveryNote,
			neighbourhood: strings.neighbourhoodNote(input.snapshotTotal),
		},
		currencies,
		fxSubtitle: input.fxSubtitle,
	};
}

/* ------------------------------------------------------------------ facts grid */

type Cell = { value: string | null; note?: string | null; qualifier?: string | null; missNote?: string | null; mark?: string | null; big?: boolean; state?: string; raw?: string | null };
type Row = { key: string; label: string; cells: Cell[]; same: boolean };
type Group = { key: string; label: string; note: string; rows: Row[] };

const missingCell = (strings: CompareStrings, note: string | null = null): Cell => ({ value: null, note, missNote: null });

function cellKey(cell: Cell): string {
	return [cell.value ?? "", cell.note ?? "", cell.qualifier ?? "", cell.mark ?? "", cell.state ?? ""].join("|");
}

function allMissing(cells: Cell[]): boolean {
	return cells.every((cell) => cell.value === null || cell.value === "");
}

export function buildCompareGroups(picks: readonly string[], homes: Record<string, CompareHome>, marks: CompareMarks, strings: CompareStrings, snapshotTotal: number): Group[] {
	const present = picks.map((slug) => homes[slug]);
	const mappable = present.filter((home): home is CompareHome => Boolean(home));
	const make = (key: string, label: string, fn: (home: CompareHome) => Cell, opts?: { keepWhenAllMissing?: boolean }): Row | null => {
		const cells = mappable.map(fn);
		if (!opts?.keepWhenAllMissing && allMissing(cells)) return null;
		const keys = new Set(cells.map(cellKey));
		return { key, label, cells, same: keys.size === 1 };
	};
	const groups: Group[] = [];
	const priceRows = [
		make("from-price", strings.fromPrice, (home) => ({
			value: home.priceValue,
			qualifier: home.priceQualifier,
			mark: marks.lowestPrice[home.slug] ?? null,
			big: true,
		})),
		make("per-area", strings.perArea, (home) => ({
			value: home.perAreaValue,
			qualifier: home.perAreaQualifier,
			mark: marks.lowestPerArea[home.slug] ?? null,
		})),
		make("published-range", strings.publishedRange, (home) => ({ value: home.range })),
	].filter((entry): entry is Row => Boolean(entry));
	if (priceRows.length) groups.push({ key: "price", label: strings.groupPrice, note: marks.notes.price, rows: priceRows });

	const unitRows = [
		make("type", strings.type, (home) => ({ value: home.typeLabel })),
		make("unit-types", strings.unitTypes, (home) => ({ value: home.unitTypesLabel })),
		make("bedrooms", strings.bedrooms, (home) => ({ value: home.bedsLabel })),
		make("bathrooms", strings.bathrooms, (home) => ({ value: home.bathroomsLabel })),
		make("size", strings.size, (home) => ({ value: home.sizeLabel, note: home.sizeNote })),
		make("lot", strings.size === "Tamaño" ? "Terreno" : "Land", (home) => ({ value: home.lotLabel, note: home.lotNote })),
		make("units", strings.units, (home) => ({ value: home.unitsLabel })),
	].filter((entry): entry is Row => Boolean(entry));
	if (unitRows.length) groups.push({ key: "units", label: strings.groupUnits, note: strings.unitsNote, rows: unitRows });

	const deliveryRows = [
		make("delivery", strings.delivery, (home) => ({ value: home.deliveryLabel, note: home.deliveryNote, mark: marks.earliest === home.slug ? strings.earliest : null })),
		make("developer", strings.developer, (home) => ({ value: home.developerLabel })),
		make("financing", strings.financing, (home) => ({ value: home.financingLabel, note: home.financingNote })),
	].filter((entry): entry is Row => Boolean(entry));
	if (deliveryRows.length) groups.push({ key: "delivery", label: strings.groupDelivery, note: marks.notes.delivery, rows: deliveryRows });

	const locationRows = [
		make("hood", strings.neighbourhood, (home) => ({ value: home.hoodLabel, qualifier: home.hoodQualifier })),
		make("to-centre", strings.toCentre, (home) => ({ value: home.distanceCentre })),
		make("to-beach", strings.toBeach, (home) => ({ value: home.distanceBeach })),
		make("precision", strings.locationPrecision, (home) => ({ value: home.precision })),
	].filter((entry): entry is Row => Boolean(entry));
	if (locationRows.length) groups.push({ key: "location", label: strings.groupLocation, note: strings.locationNote, rows: locationRows });

	const neighbourhoodRows = [
		make("listed", strings.listedInArea, (home) => ({ value: home.benchmark.listed !== null ? formatNumber(home.benchmark.listed, strings.locale) : null })),
		make("priced", strings.withPrice, (home) => ({ value: home.benchmark.priced !== null ? formatNumber(home.benchmark.priced, strings.locale) : null })),
		make("signal", strings.priceSignal, (home) => ({ value: home.benchmark.signal, note: home.benchmark.signalNote })),
	].filter((entry): entry is Row => Boolean(entry));
	if (neighbourhoodRows.length) groups.push({ key: "neighbourhood", label: strings.groupNeighbourhood, note: marks.notes.neighbourhood, rows: neighbourhoodRows });

	const freshnessRows = [
		make("state", strings.priceStatus, (home) => ({ value: home.stateLabel, state: home.state })),
		make("price-list", strings.priceList, (home) => ({ value: home.sheetDate })),
		make("status-as-of", strings.priceStatusAsOf, (home) => ({ value: home.freshnessAsOf })),
	].filter((entry): entry is Row => Boolean(entry));
	if (freshnessRows.length) groups.push({ key: "freshness", label: strings.groupFreshness, note: strings.freshnessNote, rows: freshnessRows });
	void snapshotTotal;
	return groups;
}

/* ------------------------------------------------------------------ HTML helpers */

export const esc = (value: unknown): string =>
	String(value ?? "")
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");

function cellHtml(cell: Cell, strings: CompareStrings, big = false): string {
	if (cell.value === null || cell.value === "") {
		return `<div class="cmp-v${big || cell.big ? " cmp-v--big" : ""}"><span class="cmp-vt"><span class="cmp-miss">${esc(strings.notPublished)}</span></span>${cell.note ? `<span class="cmp-note">${esc(cell.note)}</span>` : ""}</div>`;
	}
	let valueHtml: string;
	if (cell.state !== undefined) {
		valueHtml = `<span class="cmp-state${cell.state === "stale" ? " cmp-state--stale" : ""}"><i></i>${esc(cell.value)}</span>`;
	} else {
		valueHtml = esc(cell.value);
	}
	return `<div class="cmp-v${big || cell.big ? " cmp-v--big" : ""}"><span class="cmp-vt">${valueHtml}</span>${cell.qualifier ? `<span class="cmp-q">${esc(cell.qualifier)}</span>` : ""}${cell.mark ? `<span class="mark">${esc(cell.mark)}</span>` : ""}${cell.note ? `<span class="cmp-note">${esc(cell.note)}</span>` : ""}</div>`;
}

export function compareColumnHeaderHtml(home: CompareHome, order: number, strings: CompareStrings): string {
	const source = home.photo
		? `<div class="cmp-head__pic"><img src="${esc(home.photo)}" alt="${esc(home.photoAlt ?? "")}"${home.photoPosition ? ` style="object-position:${esc(home.photoPosition)};"` : ""} loading="eager" decoding="async" /><span class="badge">${order}</span></div>`
		: `<div class="cmp-head__pic hatch"><span class="cmp-head__none">${esc(strings.noPhoto)}</span><span class="badge">${order}</span></div>`;
	const hood = home.hoodLabel ?? strings.notPublished;
	const outside = home.outsideWorld ? `<span class="cmp-head__outside" data-compare-outside>${esc(strings.outside)}</span>` : "";
	return `<div class="cmp-head" data-compare-col="${esc(home.slug)}" data-pick="${order}">
		${source}
		<div class="cmp-head__side">
			<div class="cmp-head__nm"><b title="${esc(home.title)}">${esc(home.title)}</b><span>${esc(hood)} · ${esc(home.typeLabel ?? "—")}</span>${home.bedsLabel ? `<span>${esc(home.bedsLabel)} bd</span>` : ""}${outside}</div>
			<a class="cmp-head__open" href="${esc(home.detailHref)}" data-compare-open-listing>${esc(strings.open)}</a>
		</div>
		<button class="cmp-head__x" type="button" data-compare-remove="${esc(home.slug)}" title="${esc(strings.remove(home.title))}" aria-label="${esc(strings.remove(home.title))}">×</button>
	</div>`;
}

export function renderCompareSheetBody(input: {
	picks: readonly string[];
	homes: Record<string, CompareHome>;
	strings: CompareStrings;
	marks: CompareMarks;
	fxSubtitle: string;
	snapshotTotal: number;
}): string {
	const { picks, strings, marks } = input;
	const present = picks.map((slug) => input.homes[slug]).filter((home): home is CompareHome => Boolean(home));
	const n = present.length;
	const subtitle = [strings.picks(n), strings.currenciesCount(marks.currencies.length), marks.fxSubtitle].filter(Boolean).join(" · ");
	const groups = buildCompareGroups(picks, input.homes, marks, strings, input.snapshotTotal);
	const heads = present.map((home, i) => compareColumnHeaderHtml(home, i + 1, strings)).join("");
	const groupHtml = groups
		.map((group) => {
			const rows = group.rows
				.map((r) => {
					const cells = r.cells.map((cell) => `<div class="cmp-cell" data-compare-cell="${esc(r.key)}"${r.same ? ' data-same="1"' : ""}>${cellHtml(cell, strings)}</div>`).join("");
					return `<div class="cmp-label" data-compare-label="${esc(r.key)}"${r.same ? ' data-same="1"' : ""}>${esc(r.label)}</div>${cells}`;
				})
				.join("");
			return `<div class="cmp-group" data-compare-group="${esc(group.key)}"><b>${esc(group.label)}</b><span>${esc(group.note)}</span></div>${rows}`;
		})
		.join("");
	const lit = present.map(() => `<div class="sheet__lit" data-compare-lit></div>`).join("");
	return `<div class="sheet__bar" data-compare-bar>
		<div class="sheet__t">${esc(strings.compare)} <span data-compare-subtitle>${esc(subtitle)}</span></div>
		<button class="diff" type="button" data-compare-diff aria-pressed="false"><i></i>${esc(strings.onlyDiff)}</button>
		<span class="diffhint" data-compare-diff-hint>${esc(strings.oneHidden)}</span>
	</div>
	<div class="cmp-scroll" data-compare-scroll>
		<div class="cmp-grid" data-compare-grid style="--cmp-count:${Math.max(1, n)}">
			<div class="cmp-lhead"><b>${esc(strings.compare)}</b><span>${esc(strings.pickOrder)}</span></div>
			${heads}
			${groupHtml}
		</div>
	</div>
	<div class="cmp-foot" data-compare-foot>
		<div class="cmp-foot__lg"><b>${esc(strings.legendStrong)}</b><span>${esc(strings.legendLowest)}</span><span>${esc(strings.legendLowestM2)}</span><span>${esc(strings.legendStraight)}</span><span>${esc(strings.legendNumbers)}</span></div>
		<button class="btn btn--ghost" type="button" data-compare-close>${esc(strings.closeEsc)}</button>
		<button class="btn btn--p" type="button" data-compare-ask>${esc(strings.ask)}<span>${esc(strings.askN(n))}</span></button>
	</div>
	<div class="toast" data-compare-toast role="status" aria-live="polite"></div>${lit}`;
}

export function renderComparePhoneBody(input: {
	picks: readonly string[];
	homes: Record<string, CompareHome>;
	strings: CompareStrings;
	marks: CompareMarks;
	fxSubtitle: string;
	snapshotTotal: number;
	pairIndex: number;
}): string {
	const { picks, strings, marks } = input;
	const present = picks.map((slug) => input.homes[slug]).filter((home): home is CompareHome => Boolean(home));
	const n = present.length;
	const pages: { a: number; b: number }[] = [];
	for (let i = 0; i < n; i += 2) pages.push({ a: i, b: Math.min(i + 1, n - 1) });
	const page = pages[Math.max(0, Math.min(pages.length - 1, input.pairIndex))] ?? { a: 0, b: Math.min(1, n - 1) };
	const pair = [present[page.a], present[page.b]].filter((home): home is CompareHome => Boolean(home));
	const from = page.a + 1;
	const to = Math.min(page.b + 1, n);
	const names = pair.map((home, i) => `<b data-phone-pair-name>${page.a + i + 1} ${esc(home.title)}</b>`).join("");
	const groups = buildCompareGroups(picks, input.homes, marks, strings, input.snapshotTotal);
	const cellHtmlPhone = (cell: Cell, big = false): string => {
		if (cell.value === null || cell.value === "") {
			return `<span class="cmp-miss">${esc(strings.notPublished)}</span>${cell.note ? `<span class="cmp-note">${esc(cell.note)}</span>` : ""}`;
		}
		const value = cell.state !== undefined
			? `<span class="cmp-state${cell.state === "stale" ? " cmp-state--stale" : ""}"><i></i>${esc(cell.value)}</span>`
			: esc(cell.value);
		return `${value}${cell.mark ? `<span class="mark">${esc(cell.mark)}</span>` : ""}${cell.qualifier ? `<span class="cmp-note">${esc(cell.qualifier)}</span>` : ""}${cell.note ? `<span class="cmp-note">${esc(cell.note)}</span>` : ""}`;
	};
	const pageHomeA = present[page.a];
	const pageHomeB = present[Math.min(page.b, present.length - 1)];
	const sameCurrency = pageHomeA && pageHomeB && pageHomeA.priceCurrency === pageHomeB.priceCurrency;
	const fxLabel = marks.fxSubtitle.replace(/^([a-z])/, (m) => m.toUpperCase());
	const fxCaveat = `<b>${esc(fxLabel)}.</b> ${esc(strings.phoneFxCaveat(String(from), String(to), Boolean(sameCurrency), pageHomeA?.priceCurrency ?? ""))}`;
	const pairOutside = pair.some((home) => home.outsideWorld)
		? `<div class="p-wide p-wide--outside" data-compare-outside>${esc(strings.outside)}</div>`
		: "";
	const body = groups
		.map((group) => {
			const rows = group.rows
				.map((r) => {
					const cells = [page.a, page.b].filter((i) => i < present.length).map((i) => {
						const cell = r.cells[i] ?? missingCell(strings);
						return `<div class="p-cell${r.key === "from-price" ? " big" : ""}">${cellHtmlPhone(cell)}</div>`;
					});
					const pairHtml = `<div class="p-pair">${cells.join("")}</div>`;
					return `<div class="p-lab" data-compare-label="${esc(r.key)}"${r.same ? ' data-same="1"' : ""}>${esc(r.label)}</div>${pairHtml}`;
				})
				.join("");
			let extra = "";
			if (group.key === "price") extra = `<div class="p-wide">${fxCaveat}</div>`;
			if (group.key === "location") extra = `<div class="p-wide">${esc(strings.phoneFx)}</div>`;
			return `<div class="p-grp" data-compare-group="${esc(group.key)}">${esc(group.label)}</div>${rows}${extra}`;
		})
		.join("");
	return `<div class="p-compbar">
		<div class="p-pairnames" data-phone-pairnames>${names}</div>
		<div class="p-pager" data-phone-pager>
			<button type="button" data-phone-prev aria-label="${esc(strings.locale === "es" ? "Anterior" : "Previous")}"${page.a === 0 ? " disabled" : ""}>‹</button>
			<span data-phone-range>${from}–${to} ${strings.locale === "es" ? "de" : "of"} ${n}</span>
			<button type="button" data-phone-next aria-label="${esc(strings.locale === "es" ? "Siguiente" : "Next")}"${page.b >= n - 1 ? " disabled" : ""}>›</button>
		</div>
	</div>
	<div class="p-cmp" data-phone-cmp>${pairOutside}${body}</div>
	<div class="p-cta"><button class="btn btn--p" type="button" data-phone-ask>${esc(strings.ask)}<span>${esc(strings.askN(n))}</span></button></div>
	<div class="p-toast" data-phone-toast role="status" aria-live="polite"></div>`;
}
