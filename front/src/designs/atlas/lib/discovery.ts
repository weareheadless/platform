/**
 * Browsing a city without leaving the homepage.
 *
 * A neighbourhood shows its homes as a compact index beside real ground. Choosing a home
 * replaces that index with one dossier beside the same ground, names the places around it
 * and marks them on the map. Every listing's photograph and name is the primary action;
 * only the explicitly labelled full-details link leaves for the property page.
 *
 * The page is still a page: content appears immediately, the URL is shareable, the map is
 * decoration, and nothing here runs when the catalogue does not answer.
 */
import type { DiscoveryCard, DiscoveryFocus, DiscoveryProperty, DiscoveryTown } from "./discovery-data";
import {
	closeProperty,
	emptyState,
	PAGE,
	parseState,
	selectNeighbourhood,
	selectProperty,
	urlFor,
	type CatalogueIndex,
	type DiscoveryState,
} from "./discovery-state";

type Strings = {
	quickView: string;
	details: string;
	close: string;
	allHoods: string;
	showMore: string;
	homes: string;
	of: string;
	prev: string;
	next: string;
	fullDetails: string;
	back: string;
	backHomes: string;
	nearby: string;
	nearbyLimit: string;
	straightLine: string;
	nameMissing: string;
	moreAbout: string;
	mapped: string;
	shown: string;
	chooseHome: string;
	noPlace: string;
	noLocation: string;
	noNearby: string;
	loading: string;
	error: string;
	poiFocus: string;
	categoryOther: string;
	results: string;
	scopeAll: string;
	noPhoto: string;
	from: string;
	unknownPrice: string;
	empty: string;
};

type Bootstrap = {
	locale: "en" | "es";
	units: "usd" | "mxn";
	towns: DiscoveryTown[];
	propertyCity: Record<string, string>;
	strings: Strings;
};

type Block = {
	el: HTMLElement;
	slug: string;
	name: string;
	town: DiscoveryTown;
	results: HTMLElement;
	bar: HTMLElement;
	scopeEl: HTMLElement;
	countEl: HTMLElement;
	inspector: HTMLElement;
	live: HTMLElement;
	more: HTMLButtonElement;
	allHoods: HTMLButtonElement;
	hoodLinks: HTMLAnchorElement[];
	ground: HTMLElement | null;
	serverHTML: string;
	browsed: boolean;
};

const REDUCED = matchMedia("(prefers-reduced-motion: reduce)");
const WIDE = matchMedia("(min-width: 900px)");

const esc = (value: string) =>
	value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] ?? char);

/**
 * Map labels are a short display string, not the record. The glyph set the basemap ships
 * covers Latin ranges only, so punctuation outside it is folded to its ASCII equivalent and
 * anything unrepresentable is left to the DOM list, which always carries the exact name.
 */
const mapText = (value: string) =>
	value
		.replace(/[\u2010-\u2015]/g, "-")
		.replace(/[\u2018\u2019]/g, "'")
		.replace(/[\u201C\u201D]/g, '"')
		.replace(/\u2026/g, "...")
		.replace(/[\u00A0\u2007\u202F]/g, " ")
		.replace(/[^\u0000-\u03FF]/g, "")
		.trim();

const boundsOf = (points: [number, number][], grow = 0.14): [[number, number], [number, number]] | null => {
	if (!points.length) return null;
	const lngs = points.map((point) => point[0]);
	const lats = points.map((point) => point[1]);
	const minLng = Math.min(...lngs);
	const maxLng = Math.max(...lngs);
	const minLat = Math.min(...lats);
	const maxLat = Math.max(...lats);
	const dx = Math.max((maxLng - minLng) * grow, 0.0016);
	const dy = Math.max((maxLat - minLat) * grow, 0.0016);
	return [
		[minLng - dx, minLat - dy],
		[maxLng + dx, maxLat + dy],
	];
};

export function initDiscovery() {
	const holder = document.querySelector<HTMLScriptElement>("[data-atlas-discovery]");
	if (!holder?.textContent) return;
	let boot: Bootstrap;
	try {
		boot = JSON.parse(holder.textContent) as Bootstrap;
	} catch {
		return;
	}
	const { strings, locale, units } = boot;

	const blocks = [...document.querySelectorAll<HTMLElement>("[data-place]")]
		.map((el): Block | null => {
			const slug = el.dataset.place ?? "";
			const town = boot.towns.find((row) => row.slug === slug);
			if (!town) return null;
			const results = el.querySelector<HTMLElement>("[data-results]");
			const bar = el.querySelector<HTMLElement>("[data-results-bar]");
			const inspector = el.querySelector<HTMLElement>("[data-inspector]");
			const more = el.querySelector<HTMLButtonElement>("[data-results-more]");
			if (!results || !bar || !inspector || !more) return null;
			return {
				el,
				slug,
				name: town.name,
				town,
				results,
				bar,
				scopeEl: bar.querySelector<HTMLElement>("[data-results-scope]") ?? bar,
				countEl: bar.querySelector<HTMLElement>("[data-results-count]") ?? bar,
				inspector,
				live: el.querySelector<HTMLElement>("[data-results-live]") ?? bar,
				more,
				allHoods: bar.querySelector<HTMLButtonElement>("[data-all-hoods]") ?? more,
				hoodLinks: [...el.querySelectorAll<HTMLAnchorElement>("[data-hood]")],
				ground: el.querySelector<HTMLElement>("[data-ground]"),
				serverHTML: results.innerHTML,
				browsed: false,
			};
		})
		.filter((block): block is Block => block !== null);
	if (!blocks.length) return;

	const byCity = new Map(blocks.map((block) => [block.slug, block]));
	const index: CatalogueIndex = {
		cities: blocks.map((block) => block.slug),
		hoods: Object.fromEntries(blocks.map((block) => [block.slug, block.town.neighbourhoods.map((hood) => hood.name)])),
		propertyCity: boot.propertyCity,
	};

	let state: DiscoveryState = emptyState();
	let rows: DiscoveryCard[] = [];
	let total = 0;
	let mapped = 0;
	let loadedScope = "";
	let renderedKey = "";
	let inventorySeq = 0;
	let applying = 0;
	let detailSeq = 0;
	let applySeq = 0;
	let settleTimer = 0;
	let anchorFrame = 0;
	let watchUntil = 0;
	let lastFocus: HTMLElement | null = null;
	let lastFocusSlug: string | null = null;
	// A programmatic scroll into the selected block must not be mistaken for leaving it.
	let selectedAt = 0;
	let revealPending: (() => void) | null = null;
	let activePoi: number | null = null;
	let lastProperty: DiscoveryProperty | null = null;

	const currentBlock = () => (state.city ? byCity.get(state.city) ?? null : null);

	const api = (params: Record<string, string | null>) => {
		const query = new URLSearchParams({ locale, units });
		for (const [key, value] of Object.entries(params)) if (value !== null && value !== "") query.set(key, value);
		return `/api/atlas.json?${query.toString()}`;
	};

	/** The homepage URL that opens this home in place: what every primary anchor points at. */
	const selectHref = (slug: string, block: Block) => {
		const next = {
			...selectProperty(state, slug),
			city: block.slug,
			neighbourhood: state.city === block.slug ? state.neighbourhood : null,
			shown: PAGE,
		};
		return urlFor(next, new URL(location.href));
	};

	const pushUrl = () => {
		const next = urlFor(state, new URL(location.href));
		if (`${location.pathname}${location.search}` === next) return;
		history.pushState({ atlas: true }, "", next);
	};

	const dispatchDiscovery = (block: Block, detail: { key: string; focus: DiscoveryFocus; neighbourhood: string | null; selected: string | null; duration: number }) => {
		window.dispatchEvent(
			new CustomEvent("atlas:discovery", {
				detail: { section: block.el, scopeTown: block.name, ...detail },
			}),
		);
	};

	const bearingFor = (block: Block, level: "hood" | "property") => {
		const order = boot.towns.findIndex((town) => town.slug === block.slug);
		const turn = order % 2 === 0 ? 1 : -1;
		return level === "hood" ? turn * 3 : turn * -4;
	};

	/**
	 * The map's usable rectangle, measured from the page rather than guessed: the exposed
	 * ground beside the rail on wide screens, the visible location window on a phone.
	 */
	const groundPadding = (block: Block) => {
		// Padding is measured from the map canvas, not the viewport: the canvas sits under the
		// site header, and a viewport-relative padding would shift every pin by that offset.
		const canvas = document.querySelector<HTMLElement>("[data-map] .maplibregl-canvas")?.getBoundingClientRect();
		const originX = canvas?.left ?? 0;
		const originY = canvas?.top ?? 0;
		const canvasWidth = canvas?.width ?? innerWidth;
		const canvasHeight = canvas?.height ?? innerHeight;
		const hmax = Math.round(canvasWidth * 0.45);
		const vmax = Math.round(canvasHeight * 0.45);
		const clamp = (value: number, max: number) => Math.max(12, Math.min(Math.round(value), max));
		if (!WIDE.matches) {
			const windowEl = block.inspector.querySelector<HTMLElement>("[data-property-window]") ?? block.ground;
			const rect = windowEl?.getBoundingClientRect();
			if (rect && rect.height > 0 && rect.top > 40 && rect.bottom < innerHeight - 8) {
				return {
					top: clamp(rect.top - originY, vmax),
					right: clamp(originX + canvasWidth - rect.right, hmax),
					bottom: clamp(originY + canvasHeight - rect.bottom, vmax),
					left: clamp(rect.left - originX, hmax),
				};
			}
			return { top: 96, right: 20, bottom: Math.min(Math.round(canvasHeight * 0.42), vmax), left: 20 };
		}
		const ground = block.ground ?? block.results;
		const rect = ground.getBoundingClientRect();
		return {
			top: clamp(rect.top - originY, vmax),
			right: clamp(originX + canvasWidth - rect.right, hmax),
			bottom: clamp(originY + canvasHeight - rect.bottom, vmax),
			left: clamp(rect.left - originX, hmax),
		};
	};

	const frameCity = (block: Block) => {
		let focus: DiscoveryFocus = block.town.focus;
		try {
			focus = { ...focus, ...JSON.parse(block.el.dataset.focus ?? "{}") };
		} catch {
			// the bootstrap focus is enough
		}
		dispatchDiscovery(block, { key: `city-${block.slug}`, focus: { ...focus, zoom: 13.2, padding: groundPadding(block) }, neighbourhood: null, selected: null, duration: 1000 });
	};

	const frameHood = (block: Block) => {
		const hood = block.town.neighbourhoods.find((row) => row.name === state.neighbourhood);
		if (!hood) return frameCity(block);
		dispatchDiscovery(block, {
			key: `hood-${block.slug}-${hood.name}`,
			focus: { ...hood.focus, bearing: bearingFor(block, "hood"), zoom: 14.6, padding: groundPadding(block) },
			neighbourhood: hood.name,
			selected: null,
			duration: 950,
		});
	};

	const frameProperty = (block: Block, data: DiscoveryProperty) => {
		if (!data.location) {
			frameHood(block);
			return;
		}
		lastProperty = data;
		const run = () => {
			const points: [number, number][] = [
				[data.location!.lng, data.location!.lat],
				...(data.nearby?.items ?? []).map((item) => [item.lng, item.lat] as [number, number]),
			];
			const padding = groundPadding(block);
			// A phone window is short: centre the home in it rather than fitting a pitched bound
			// into a band too small to hold one. A wide screen has room for the whole set.
			if (!WIDE.matches) {
				dispatchDiscovery(block, {
					key: `property-${data.slug}`,
					focus: {
						center: [data.location!.lng, data.location!.lat],
						zoom: 15.2,
						pitch: 40,
						bearing: bearingFor(block, "property"),
						padding,
					},
					neighbourhood: state.neighbourhood,
					selected: data.slug,
					duration: 700,
				});
				return;
			}
			// A pitched view stretches the ground plane towards the bottom of the screen, so the
			// fit is given real margin: the property and its places sit inside the band, not on
			// its edge.
			const bounds = boundsOf(points, 0.55);
			if (!bounds) return;
			dispatchDiscovery(block, {
				key: `property-${data.slug}`,
				focus: {
					bounds,
					zoom: 15.6,
					pitch: 52,
					bearing: bearingFor(block, "property"),
					padding,
				},
				neighbourhood: state.neighbourhood,
				selected: data.slug,
				duration: 700,
			});
		};
		// On a phone the location window is in the page, not the viewport: bring it into view
		// before framing, so the pin lands in the window the reader can actually see.
		if (!WIDE.matches) {
			const windowEl = block.inspector.querySelector<HTMLElement>("[data-property-window]");
			const rect = windowEl?.getBoundingClientRect();
			if (rect && (rect.top < 72 || rect.bottom > innerHeight - 8)) {
				// Instant, not smooth: the framing must measure the window where it will actually
				// sit, and a moving layout cannot be measured.
				windowEl?.scrollIntoView({ block: "center", behavior: "auto" });
				requestAnimationFrame(run);
				return;
			}
		}
		// The dossier has just replaced the list: measure the ground after that layout lands.
		requestAnimationFrame(run);
	};

	// ---- data -----------------------------------------------------------------

	const ensureInventory = async (block: Block, neighbourhood: string | null) => {
		const scope = `${block.slug}|${neighbourhood ?? ""}`;
		if (scope === loadedScope) return true;
		const token = ++inventorySeq;
		loadedScope = scope;
		rows = [];
		total = 0;
		mapped = 0;
		block.results.setAttribute("aria-busy", "true");
		try {
			const response = await fetch(api({ view: "inventory", city: block.slug, neighbourhood, limit: String(PAGE) }), { headers: { accept: "application/json" } });
			if (!response.ok) throw new Error(String(response.status));
			const data = await response.json();
			if (token !== inventorySeq) return false;
			rows = data.rows;
			total = data.total;
			mapped = data.mapped ?? 0;
			return true;
		} catch {
			if (token === inventorySeq) {
				rows = [];
				total = 0;
				mapped = 0;
				loadedScope = "";
			}
			return false;
		} finally {
			if (token === inventorySeq) block.results.setAttribute("aria-busy", "false");
		}
	};

	const loadMore = async (block: Block) => {
		if (rows.length >= total) return;
		const token = ++inventorySeq;
		const scope = loadedScope;
		const offset = Math.min(rows.length, total);
		try {
			const response = await fetch(api({ view: "inventory", city: block.slug, neighbourhood: state.neighbourhood, offset: String(offset), limit: String(PAGE) }), {
				headers: { accept: "application/json" },
			});
			if (!response.ok) return;
			const data = await response.json();
			if (token !== inventorySeq || scope !== loadedScope) return;
			// The catalogue can change between pages: append only rows that are not already
			// shown, and trust the latest totals over the ones this block started with.
			const known = new Set(rows.map((row) => row.slug));
			rows = [...rows, ...data.rows.filter((row: DiscoveryCard) => !known.has(row.slug))];
			total = data.total;
			mapped = data.mapped ?? mapped;
			renderResults(block);
		} catch {
			// the rows already shown stay
		}
	};

	const fetchProperty = async (slug: string, direction: "prev" | "next" | null) => {
		try {
			const response = await fetch(api({ view: "property", slug, city: state.city, neighbourhood: state.neighbourhood, direction }), {
				headers: { accept: "application/json" },
			});
			if (!response.ok) return null;
			return (await response.json()) as DiscoveryProperty;
		} catch {
			return null;
		}
	};

	// ---- rendering ------------------------------------------------------------

	const priceHtml = (price: DiscoveryCard["price"]) => {
		const stateName = price.state;
		const value = price.display
			? `<span class="ca-price__value ca-num"${price.source ? ` title="${esc(price.source)}"` : ""}>${esc(price.display)}</span>`
			: `<span class="ca-price__value ca-price__value--unknown">${esc(strings.unknownPrice)}</span>`;
		const from = price.from && price.display ? `<span class="ca-price__from">${esc(strings.from)}</span>` : "";
		const secondary = price.secondary ? `<span class="ca-price__secondary ca-mono">${esc(price.secondary)}</span>` : "";
		return `<span class="ca-price ca-price--md ca-state--${esc(stateName)}" data-price-state="${esc(stateName)}">${value}${from}${secondary}</span>`;
	};

	/** One home as a compact index row: the whole row is the primary action. */
	const rowHtml = (block: Block, row: DiscoveryCard) => {
		const photo = row.photo
			? `<img class="ca-img" src="${esc(row.photo.src)}"${row.photo.srcset ? ` srcset="${esc(row.photo.srcset)}"` : ""}${row.photo.sizes ? ` sizes="${esc(row.photo.sizes)}"` : ""} alt="" loading="lazy" decoding="async">`
			: `<span class="ca-home-row__photo-empty ca-mono" aria-hidden="true"></span>`;
		const facts = [row.beds, row.area, row.delivery].filter(Boolean).join(" · ");
		const href = selectHref(row.slug, block);
		return `<article class="ca-home-row" data-property="${esc(row.slug)}" data-neighbourhood="${esc(row.neighbourhood ?? "")}">
	<a class="ca-home-row__main" href="${esc(href)}" data-quick-view="${esc(row.slug)}" aria-expanded="false">
		<span class="ca-home-row__thumb">${photo}</span>
		<span class="ca-home-row__body">
			<span class="ca-home-row__place ca-mono">${esc(row.place ?? strings.noPlace)}</span>
			<span class="ca-home-row__name">${esc(row.title)}</span>
			${facts ? `<span class="ca-home-row__facts ca-mono">${esc(facts)}</span>` : ""}
			${row.lng === null || row.lat === null ? `<span class="ca-home-row__note ca-mono">${esc(strings.noLocation)}</span>` : ""}
		</span>
		<span class="ca-home-row__price">${priceHtml(row.price)}</span>
	</a>
	<a class="ca-home-row__full ca-mono" href="${esc(row.href)}">${esc(strings.details)} ↗</a>
</article>`;
	};

	const renderResults = (block: Block) => {
		block.results.dataset.view = "rows";
		block.results.classList.remove("ca-live-place__homes");
		block.results.classList.add("ca-results-rows");
		block.results.innerHTML = rows.length
			? rows.map((row) => rowHtml(block, row)).join("")
			: `<p class="ca-results__empty ca-mono">${esc(strings.empty)}</p>`;
		renderedKey = `${block.slug}|${state.neighbourhood ?? ""}|${rows.length}`;
		block.bar.hidden = false;
		block.scopeEl.textContent = state.neighbourhood ?? `${strings.scopeAll} ${block.name}`;
		block.countEl.textContent = `${total} ${strings.homes} · ${mapped} ${strings.mapped}`;
		block.allHoods.hidden = !state.neighbourhood;
		block.more.hidden = rows.length >= total;
		block.more.textContent = `${strings.showMore} (${rows.length} ${strings.of} ${total})`;
		block.live.textContent = `${block.scopeEl.textContent} · ${total} ${strings.homes} · ${rows.length} ${strings.of} ${total} ${strings.shown}`;
		markSelected(block);
	};

	const markSelected = (block: Block) => {
		for (const card of block.el.querySelectorAll<HTMLElement>("[data-property]")) {
			card.classList.toggle("is-selected", card.dataset.property === state.property);
			for (const quick of card.querySelectorAll<HTMLElement>("[data-quick-view]")) {
				quick.setAttribute("aria-expanded", card.dataset.property === state.property ? "true" : "false");
			}
		}
	};

	const skeleton = (slug: string) => `<article class="ca-insp ca-insp--loading" aria-busy="true" data-insp="${esc(slug)}">
	<p class="ca-mono ca-insp__where">${esc(strings.loading)}</p>
	<div class="ca-insp__skeleton"></div>
</article>`;

	const nearbyHtml = (data: DiscoveryProperty) => {
		if (!data.nearby?.items.length) {
			return `<section class="ca-insp__block" data-nearby><p class="ca-insp__label ca-mono">${esc(strings.nearby)}</p><p class="ca-insp__note ca-mono">${esc(strings.noNearby)}</p></section>`;
		}
		const note = `${esc(strings.nearbyLimit)} · ${esc(data.nearby.distance ?? strings.straightLine)}${data.nearby.attribution ? ` · ${esc(data.nearby.attribution)}` : ""}${data.nearby.asOf ? ` · ${esc(data.nearby.asOf)}` : ""}`;
		return `<section class="ca-insp__block" data-nearby>
	<p class="ca-insp__label ca-mono">${esc(strings.nearby)}</p>
	<ol class="ca-insp__pois">
		${data.nearby.items
			.map(
				(item) => `<li>
			<button type="button" class="ca-insp__poi" data-poi="${item.id}" aria-pressed="false" title="${esc(strings.poiFocus)}">
				<span class="ca-insp__poi-id ca-mono">${item.id}</span>
				<span class="ca-insp__poi-name">${esc(item.name ?? item.categoryLabel)}</span>
				<span class="ca-insp__poi-meta ca-mono">${item.name ? `${esc(item.categoryLabel)} · ` : ""}${esc(item.distance)}</span>
			</button>
		</li>`,
			)
			.join("")}
	</ol>
	<p class="ca-insp__note ca-mono">${note}</p>
</section>`;
	};

	const inspectorHtml = (data: DiscoveryProperty) => {
		const where = [data.neighbourhood && data.neighbourhood !== data.town ? data.neighbourhood : null, data.town].filter(Boolean).join(" · ");
		const photo = data.photo
			? `<img class="ca-img" src="${esc(data.photo.src)}"${data.photo.srcset ? ` srcset="${esc(data.photo.srcset)}"` : ""}${data.photo.sizes ? ` sizes="${esc(data.photo.sizes)}"` : ""} alt="${esc(data.photo.alt)}" loading="lazy" decoding="async">`
			: `<span class="ca-card__photo-empty ca-mono">${esc(strings.noPhoto)}</span>`;
		const thumbs = data.gallery.length
			? `<div class="ca-insp__gallery">${data.gallery
					.map((thumb) => `<img class="ca-img" src="${esc(thumb.src)}" alt="${esc(thumb.alt)}" loading="lazy" decoding="async">`)
					.join("")}</div>`
			: "";
		const facts = data.facts.map((fact) => `<div><dt>${esc(fact.label)}</dt><dd>${esc(fact.value)}</dd></div>`).join("");
		const summary = data.summary.length ? `<div class="ca-insp__summary">${data.summary.map((paragraph) => `<p>${esc(paragraph)}</p>`).join("")}</div>` : "";
		const amenities = data.amenities.length
			? `<section class="ca-insp__block"><p class="ca-mono ca-insp__label">${esc(locale === "es" ? "Servicios" : "Amenities")}</p><ul class="ca-insp__amenities">${data.amenities.map((item) => `<li>${esc(item)}</li>`).join("")}</ul></section>`
			: "";
		const more = summary || amenities || thumbs ? `<details class="ca-insp__more"><summary class="ca-mono">${esc(strings.moreAbout)}</summary>${thumbs}${summary}${amenities}</details>` : "";
		const location = data.location ? "" : `<p class="ca-insp__note ca-insp__note--coral ca-mono">${esc(strings.noLocation)}</p>`;
		const position = data.position ? `${data.position.index} ${strings.of} ${data.position.total}` : "";
		const prev = !data.position || data.position.index <= 1;
		const next = !data.position || data.position.index >= data.position.total;
		const backLabel = state.neighbourhood ? `${strings.back} ${state.neighbourhood}` : `${strings.backHomes} ${data.town}`;
		// The dossier is two cards with a transparent gap: on a phone that gap is the location
		// window, where the fixed map behind the page is genuinely visible. On a wide screen it
		// collapses and the two cards read as one.
		const head = `<article class="ca-insp ca-insp--head" role="region" aria-label="${esc(data.title)}" data-insp="${esc(data.slug)}">
	<header class="ca-insp__head">
		<button class="ca-insp__back ca-mono" type="button" data-back>← ${esc(backLabel)}</button>
		<p class="ca-mono ca-insp__where">${esc(where)}</p>
		<h3 class="ca-insp__title">${esc(data.title)}</h3>
		<button class="ca-insp__close" type="button" data-close-inspector aria-label="${esc(strings.close)}">×</button>
		<span class="ca-insp__anchor" data-insp-anchor aria-hidden="true"></span>
	</header>
	<div class="ca-insp__media">
		<div class="ca-insp__photo">${photo}</div>
	</div>
	<div class="ca-insp__price">${priceHtml(data.price)}<span class="ca-mono ca-insp__state ca-state--${esc(data.price.state)}">${esc(data.stateLabel)}</span></div>
	<dl class="ca-insp__facts">${facts}</dl>
	${location}
</article>`;
		const window = `<div class="ca-insp__window" data-property-window aria-hidden="true"><span class="ca-mono">${esc(data.title)}</span></div>`;
		const body = `<article class="ca-insp ca-insp--body" aria-label="${esc(data.title)}" data-insp="${esc(data.slug)}">
	${nearbyHtml(data)}
	${more}
	<footer class="ca-insp__foot">
		<a class="ca-btn ca-btn--solid" href="${esc(data.href)}">${esc(strings.fullDetails)} ↗</a>
		<div class="ca-insp__pager">
			<button type="button" class="ca-insp__step" data-step="prev"${prev ? " disabled" : ""}>← ${esc(strings.prev)}</button>
			<span class="ca-mono ca-insp__position">${esc(position)}</span>
			<button type="button" class="ca-insp__step" data-step="next"${next ? " disabled" : ""}>${esc(strings.next)} →</button>
		</div>
	</footer>
</article>`;
		return `${head}${window}${body}`;
	};

	// ---- connector and nearby places -----------------------------------------

	const dispatchMap = (name: string, detail: unknown) => {
		const target = document.querySelector("[data-map]") ?? window;
		target.dispatchEvent(new CustomEvent(name, { detail }));
	};

	const clearOverlays = () => {
		clearTimeout(settleTimer);
		revealPending = null;
		watchUntil = 0;
		activePoi = null;
		dispatchMap("atlas:connector", { slug: null });
		dispatchMap("atlas:nearby-pois", { points: [] });
		dispatchMap("atlas:poi-focus", { id: null });
		window.removeEventListener("scroll", onAnchorScroll);
	};

	const sendConnector = (block: Block, slug: string) => {
		const anchor = block.inspector.querySelector<HTMLElement>("[data-insp-anchor]");
		if (!anchor) return;
		const rect = anchor.getBoundingClientRect();
		if (rect.bottom < 0 || rect.top > innerHeight || rect.right < 0 || rect.right > innerWidth) {
			dispatchMap("atlas:connector", { slug: null });
			return;
		}
		dispatchMap("atlas:connector", { slug, anchor: { x: rect.right, y: rect.top + rect.height / 2 }, reveal: true });
	};

	function onAnchorScroll() {
		if (anchorFrame) return;
		anchorFrame = requestAnimationFrame(() => {
			anchorFrame = 0;
			const block = currentBlock();
			if (!block || !state.property) return;
			sendConnector(block, state.property);
		});
	}

	// The page may still be settling (a smooth scroll, a photo arriving) when the connector is
	// first drawn. Follow the anchor for a moment, then stop: no perpetual loop.
	const watchAnchor = () => {
		if (performance.now() > watchUntil) return;
		const block = currentBlock();
		if (block && state.property) sendConnector(block, state.property);
		requestAnimationFrame(watchAnchor);
	};

	/**
	 * Overlays wait for the camera to actually settle. The map announces that; a fallback
	 * timer keeps a failed or disabled map from leaving the dossier half-rendered.
	 */
	const scheduleOverlays = (block: Block, data: DiscoveryProperty, token: number) => {
		clearTimeout(settleTimer);
		revealPending = null;
		if (!data.location) {
			clearOverlays();
			return;
		}
		const reveal = () => {
			if (token !== detailSeq || state.property !== data.slug) return;
			dispatchMap("atlas:nearby-pois", {
				points: (data.nearby?.items ?? []).map((item) => ({
					...item,
					mapText: mapText(item.name ?? item.categoryLabel) || mapText(strings.categoryOther),
				})),
			});
			if (WIDE.matches) {
				sendConnector(block, data.slug);
				watchUntil = performance.now() + 700;
				requestAnimationFrame(watchAnchor);
				window.addEventListener("scroll", onAnchorScroll, { passive: true });
			}
		};
		revealPending = reveal;
		settleTimer = window.setTimeout(() => {
			const pending = revealPending;
			revealPending = null;
			pending?.();
		}, REDUCED.matches ? 60 : 2200);
	};

	const settleNow = () => {
		const pending = revealPending;
		revealPending = null;
		clearTimeout(settleTimer);
		pending?.();
	};

	// ---- inspector ------------------------------------------------------------

	const restoreFocus = (block: Block) => {
		// The first inventory render replaces the server cards, so the element that was clicked
		// may be gone. The property it belonged to is still there: find its primary action again.
		const sameCard = lastFocusSlug ? block.results.querySelector<HTMLElement>(`[data-quick-view="${CSS.escape(lastFocusSlug)}"]`) : null;
		const target =
			lastFocus && lastFocus.isConnected
				? lastFocus
				: sameCard ?? block.hoodLinks.find((link) => link.dataset.hood === state.neighbourhood) ?? block.el.querySelector<HTMLElement>(".ca-live-place__title a");
		target?.focus({ preventScroll: true });
	};

	const closeInspector = (block: Block, restore = false) => {
		detailSeq += 1;
		block.inspector.hidden = true;
		block.inspector.innerHTML = "";
		block.inspector.removeAttribute("aria-busy");
		block.el.classList.remove("has-inspector");
		clearOverlays();
		markSelected(block);
		if (restore) restoreFocus(block);
	};

	const revealInspector = (block: Block, data: DiscoveryProperty, token: number, scroll: boolean) => {
		if (token !== detailSeq) return;
		block.inspector.hidden = false;
		block.inspector.setAttribute("aria-busy", "false");
		block.inspector.innerHTML = inspectorHtml(data);
		block.el.classList.add("has-inspector");
		markSelected(block);
		frameProperty(block, data);
		scheduleOverlays(block, data, token);
		if (scroll) {
			const rect = block.inspector.getBoundingClientRect();
			if (rect.top < 80) block.inspector.scrollIntoView({ block: "start", behavior: REDUCED.matches ? "auto" : "smooth" });
		}
	};

	const openInspector = async (block: Block, slug: string, options: { scroll: boolean }) => {
		const token = ++detailSeq;
		// The previous property's pin, connector and places are not this property's: clear them
		// now, not when the new camera settles.
		clearOverlays();
		block.inspector.hidden = false;
		block.el.classList.add("has-inspector");
		block.inspector.setAttribute("aria-busy", "true");
		block.inspector.innerHTML = skeleton(slug);
		const data = await fetchProperty(slug, null);
		if (token !== detailSeq) return;
		if (!data) {
			block.inspector.setAttribute("aria-busy", "false");
			block.inspector.innerHTML = `<article class="ca-insp" role="region" aria-label="${esc(strings.error)}" data-insp="${esc(slug)}"><p class="ca-mono ca-insp__where">${esc(strings.error)}</p><p><a class="ca-btn ca-btn--ghost" href="${esc(locale === "es" ? `/es/listings/${slug}` : `/listings/${slug}`)}">${esc(strings.fullDetails)} ↗</a></p><button class="ca-insp__close" type="button" data-close-inspector aria-label="${esc(strings.close)}">×</button></article>`;
			return;
		}
		revealInspector(block, data, token, options.scroll);
	};

	const stepProperty = async (block: Block, direction: "prev" | "next") => {
		if (!state.property) return;
		const token = ++detailSeq;
		clearOverlays();
		const data = await fetchProperty(state.property, direction);
		if (token !== detailSeq) return;
		if (!data) return;
		state = selectProperty(state, data.slug);
		pushUrl();
		revealInspector(block, data, token, false);
	};

	// ---- state ----------------------------------------------------------------

	const clearBlock = (block: Block) => {
		closeInspector(block, false);
		block.bar.hidden = true;
		block.more.hidden = true;
		block.el.classList.remove("has-selection", "is-browsing");
		block.results.dataset.view = "cards";
		block.results.classList.add("ca-live-place__homes");
		block.results.classList.remove("ca-results-rows");
		if (!block.browsed) block.results.innerHTML = block.serverHTML;
		for (const link of block.hoodLinks) link.removeAttribute("aria-current");
	};

	const apply = async (next: DiscoveryState, options: { push?: boolean; scroll?: boolean; restore?: boolean } = {}) => {
		const token = ++applySeq;
		applying = token;
		selectedAt = performance.now();
		const finish = () => {
			if (applying === token) applying = 0;
		};
		const block = next.city ? byCity.get(next.city) ?? null : null;
		state = next;
		if (options.push) pushUrl();
		for (const candidate of blocks) {
			if (candidate === block) continue;
			clearBlock(candidate);
		}
		if (!block) {
			clearOverlays();
			// A listing outside the four browsed cities has no block to open in: its own page
			// is the honest destination. An unknown slug is dropped, not guessed.
			if (next.property && boot.propertyCity[next.property]) {
				location.replace(`${locale === "es" ? "/es" : ""}/listings/${next.property}`);
				finish();
				return;
			}
			if (next.property) {
				state = { ...next, property: null, city: null };
				history.replaceState(history.state, "", urlFor(state, new URL(location.href)));
			}
			finish();
			return;
		}
		block.el.classList.toggle("has-selection", Boolean(next.neighbourhood));
		block.el.classList.toggle("is-browsing", Boolean(next.neighbourhood || next.property) || block.browsed);
		// A shared link lands on the place it names, not at the top of the page.
		if (options.scroll) {
			const top = block.el.getBoundingClientRect().top;
			if (top < 0 || top > innerHeight * 0.5) block.el.scrollIntoView({ block: "start", behavior: "auto" });
		}
		for (const link of block.hoodLinks) {
			if (link.dataset.hood === next.neighbourhood) link.setAttribute("aria-current", "true");
			else link.removeAttribute("aria-current");
		}
		const browsing = Boolean(next.neighbourhood || next.property) || block.browsed;
		if (browsing) {
			block.browsed = true;
			if (loadedScope !== `${block.slug}|${next.neighbourhood ?? ""}`) {
				block.results.classList.add("is-loading");
				block.bar.hidden = false;
				block.scopeEl.textContent = next.neighbourhood ?? `${strings.scopeAll} ${block.name}`;
				block.countEl.textContent = strings.loading;
			}
			await ensureInventory(block, next.neighbourhood);
			if (token !== applySeq) {
				finish();
				return;
			}
			block.results.classList.remove("is-loading");
			const key = `${block.slug}|${next.neighbourhood ?? ""}|${rows.length}`;
			if (key !== renderedKey) renderResults(block);
			else markSelected(block);
		} else {
			block.results.innerHTML = block.serverHTML;
			block.results.dataset.view = "cards";
			block.results.classList.add("ca-live-place__homes");
			block.results.classList.remove("ca-results-rows");
			block.bar.hidden = true;
			block.more.hidden = true;
			renderedKey = "";
		}
		if (next.property) {
			if (state.property === next.property) await openInspector(block, next.property, { scroll: Boolean(options.scroll) });
			finish();
			return;
		}
		closeInspector(block, false);
		if (next.neighbourhood) frameHood(block);
		else frameCity(block);
		finish();
	};

	const chooseNeighbourhood = (block: Block, neighbourhood: string | null) => {
		void apply(selectNeighbourhood(state, block.slug, neighbourhood), { push: true });
	};

	const chooseProperty = (block: Block, slug: string, source: HTMLElement | null) => {
		lastFocus = source;
		lastFocusSlug = slug;
		const next = {
			...selectProperty(state, slug),
			city: block.slug,
			// A property in another city starts that city's block on its whole inventory.
			neighbourhood: state.city === block.slug ? state.neighbourhood : null,
			shown: PAGE,
		};
		void apply(next, { push: true, scroll: true });
	};

	const focusPoi = (block: Block, id: number) => {
		const pressed = activePoi === id;
		activePoi = pressed ? null : id;
		for (const button of block.inspector.querySelectorAll<HTMLElement>("[data-poi]")) {
			button.setAttribute("aria-pressed", button.dataset.poi === String(activePoi) ? "true" : "false");
		}
		dispatchMap("atlas:poi-focus", { id: activePoi });
	};

	// ---- wiring ---------------------------------------------------------------

	document.addEventListener("click", (event) => {
		const target = event.target as HTMLElement | null;
		if (!target) return;

		// The primary action: photograph, name, whole row or quick view. Always in place.
		const quick = target.closest<HTMLAnchorElement>("[data-quick-view]");
		if (quick) {
			if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
			const block = quick.closest<HTMLElement>("[data-place]");
			const owner = block?.dataset.place ?? boot.propertyCity[quick.dataset.quickView ?? ""];
			const targetBlock = owner ? byCity.get(owner) : null;
			if (!targetBlock) {
				// A listing outside the four browsed cities opens its own page.
				return;
			}
			event.preventDefault();
			chooseProperty(targetBlock, quick.dataset.quickView ?? "", quick);
			return;
		}

		const hood = target.closest<HTMLAnchorElement>("[data-hood]");
		if (hood) {
			if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
			const block = hood.closest<HTMLElement>("[data-place]");
			if (!block) return;
			const owner = block.dataset.place ? byCity.get(block.dataset.place) : null;
			if (!owner) return;
			event.preventDefault();
			chooseNeighbourhood(owner, hood.dataset.hood ?? null);
			return;
		}

		const all = target.closest<HTMLElement>("[data-all-hoods]");
		if (all) {
			const block = all.closest<HTMLElement>("[data-place]");
			const owner = block?.dataset.place ? byCity.get(block.dataset.place) : null;
			if (owner) chooseNeighbourhood(owner, null);
			return;
		}

		const more = target.closest<HTMLElement>("[data-results-more]");
		if (more) {
			const block = more.closest<HTMLElement>("[data-place]");
			const owner = block?.dataset.place ? byCity.get(block.dataset.place) : null;
			if (owner) void loadMore(owner);
			return;
		}

		const moreHoods = target.closest<HTMLElement>("[data-more-hoods]");
		if (moreHoods) {
			const list = moreHoods.closest<HTMLElement>("[data-nbhds]");
			if (!list) return;
			const open = list.classList.toggle("is-open");
			moreHoods.setAttribute("aria-expanded", open ? "true" : "false");
			const extra = list.querySelectorAll(".is-extra").length;
			moreHoods.textContent = open ? "−" : `+${extra}`;
			return;
		}

		const poi = target.closest<HTMLElement>("[data-poi]");
		if (poi) {
			const block = poi.closest<HTMLElement>("[data-place]");
			const owner = block?.dataset.place ? byCity.get(block.dataset.place) : null;
			if (owner) focusPoi(owner, Number(poi.dataset.poi));
			return;
		}

		const close = target.closest<HTMLElement>("[data-close-inspector], [data-back]");
		if (close) {
			const block = close.closest<HTMLElement>("[data-place]");
			const owner = block?.dataset.place ? byCity.get(block.dataset.place) : null;
			if (!owner) return;
			const next = closeProperty(state);
			state = next;
			pushUrl();
			closeInspector(owner, true);
			if (next.neighbourhood) frameHood(owner);
			else frameCity(owner);
			return;
		}

		const step = target.closest<HTMLElement>("[data-step]");
		if (step) {
			const block = step.closest<HTMLElement>("[data-place]");
			const owner = block?.dataset.place ? byCity.get(block.dataset.place) : null;
			if (!owner) return;
			void stepProperty(owner, step.dataset.step === "prev" ? "prev" : "next");
		}
	});

	document.addEventListener("keydown", (event) => {
		if (event.key !== "Escape") return;
		const block = currentBlock();
		if (!block || !state.property) return;
		const active = document.activeElement;
		if (!(active instanceof HTMLElement) || !block.inspector.contains(active)) return;
		event.preventDefault();
		state = closeProperty(state);
		pushUrl();
		closeInspector(block, true);
		if (state.neighbourhood) frameHood(block);
		else frameCity(block);
	});

	window.addEventListener("popstate", () => {
		const parsed = parseState(new URL(location.href).searchParams, index);
		void apply(parsed.state, { push: false, restore: false });
	});

	// The map is a second way into the same selection: a visible pin opens the home in place.
	window.addEventListener("atlas:select-property", (event: Event) => {
		const slug = (event as CustomEvent<{ slug?: string }>).detail?.slug;
		if (!slug) return;
		const owner = boot.propertyCity[slug];
		const target = owner ? byCity.get(owner) : null;
		if (!target) return;
		chooseProperty(target, slug, null);
	});

	// The camera announces its own settlement; overlays follow it rather than a guess.
	window.addEventListener("atlas:camera-settled", settleNow);

	// A selection made before the map was live carried the layout it had then. Once the map
	// exists, frame the same selection again against the ground that is actually on screen.
	window.addEventListener("atlas:map-ready", () => {
		const block = currentBlock();
		if (!block) return;
		if (state.property && lastProperty && lastProperty.slug === state.property) frameProperty(block, lastProperty);
		else if (state.neighbourhood) frameHood(block);
		else if (block.browsed) frameCity(block);
	});

	// The same rule without a live map: once the reader has left the block, the inspector and
	// its overlays go. The filter stays. The check is debounced so a programmatic scroll into
	// the block is never mistaken for leaving it.
	let closeTimer = 0;
	window.addEventListener(
		"scroll",
		() => {
			if (!state.property || applying) return;
			clearTimeout(closeTimer);
			closeTimer = window.setTimeout(() => {
				if (!state.property || applying) return;
				const block = currentBlock();
				if (!block) return;
				const rect = block.el.getBoundingClientRect();
				const line = innerHeight * 0.44;
				if (rect.bottom > line - 72 && rect.top < line) return;
				state = closeProperty(state);
				history.replaceState(history.state, "", urlFor(state, new URL(location.href)));
				closeInspector(block, false);
			}, 350);
		},
		{ passive: true },
	);

	// The reader has scrolled out of the block that owned the selection: the inspector and its
	// overlays go, the filter stays for the way back. Passive scrolling writes no history.
	window.addEventListener("atlas:context-released", (event: Event) => {
		const section = (event as CustomEvent<{ section: HTMLElement }>).detail?.section;
		const block = currentBlock();
		if (!block || !state.property || applying || section !== block.el) return;
		if (performance.now() - selectedAt < 1200) return;
		state = closeProperty(state);
		history.replaceState(history.state, "", urlFor(state, new URL(location.href)));
		closeInspector(block, false);
	});

	// A test hook, not a public API: it reports what the page resolved, never drives it.
	(window as any).__atlasDiscovery = {
		state: () => ({ ...state }),
		rows: () => rows.map((row) => row.slug),
		total: () => total,
		mapped: () => mapped,
		loaded: () => loadedScope,
		poi: () => activePoi,
	};

	const parsed = parseState(new URL(location.href).searchParams, index);
	if (parsed.corrected) history.replaceState(history.state, "", urlFor(parsed.state, new URL(location.href)));
	if (parsed.state.city || parsed.state.property) {
		void apply(parsed.state, { push: false, scroll: Boolean(parsed.state.city) });
	}
}
