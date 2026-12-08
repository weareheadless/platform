/**
 * Browsing a city in place: the filtered homes are one sequence, and the map follows the one
 * being read.
 *
 * The page leads. A city block is a stage: the scope overview and the homes scroll in the
 * feed, while the map keeps its own ground beside them (or above them on a phone). Reading a
 * home selects it, frames its own surroundings and states where it sits in the filter. Only
 * the labelled full-details link leaves the page.
 *
 * There is one camera owner (`map-background.ts`). This controller decides what is being read
 * and asks for it; it never moves the camera itself.
 */
import {
	PAGE,
	emptyState,
	parseState,
	selectNeighbourhood,
	selectProperty,
	urlFor,
	type CatalogueIndex,
	type DiscoveryState,
} from "./discovery-state";
import type { DiscoveryCard, DiscoveryFocus, DiscoveryProperty, DiscoveryTown } from "./discovery-data";
import { scopeSpan, settleIndex, zoomForSpan, type Band } from "./discovery-view";

type Strings = {
	allHoods: string;
	showMore: string;
	homes: string;
	of: string;
	details: string;
	nearby: string;
	nearbyLimit: string;
	straightLine: string;
	moreAbout: string;
	mapped: string;
	chooseHome: string;
	noPlace: string;
	noLocation: string;
	noNearby: string;
	loading: string;
	error: string;
	poiFocus: string;
	categoryOther: string;
	scopeAll: string;
	noPhoto: string;
	empty: string;
	unknownPrice: string;
	from: string;
	overview: string;
	showAll: string;
	prev: string;
	next: string;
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
	feed: HTMLElement;
	band: HTMLElement;
	ground: HTMLElement;
	results: HTMLElement;
	more: HTMLButtonElement;
	overview: HTMLElement;
	bar: HTMLElement;
	scopeEl: HTMLElement;
	countEl: HTMLElement;
	allHoods: HTMLButtonElement;
	backOverview: HTMLButtonElement;
	showAll: HTMLButtonElement;
	live: HTMLElement;
	hoodLinks: HTMLAnchorElement[];
	serverHTML: string;
	scope: string;
	rows: DiscoveryCard[];
	total: number;
	mapped: number;
	pages: number;
	inflight: Promise<boolean> | null;
	token: number;
	engaged: boolean;
	sections: Map<string, HTMLElement>;
	details: Map<string, DiscoveryProperty>;
	pending: Set<string>;
};

const WIDE = matchMedia("(min-width: 1000px)");
const REDUCED = matchMedia("(prefers-reduced-motion: reduce)");
const READ_LINE = 0.42;
const MARGIN = 24;
const DWELL = 120;
/** One tilt for the whole neighbourhood level: scope and selection share it, so no re-tilt. */
const HOOD_PITCH = 40;

const esc = (value: string | null | undefined) =>
	String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] ?? char);

/**
 * Map labels are a short display string, not the record. The glyph set the basemap ships
 * covers Latin ranges only, so punctuation outside it is folded and anything unrepresentable
 * is left to the DOM list, which always carries the exact name.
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

/** The centre of a bounds pair: used when a scope has coordinates but no published centroid. */
const centreOf = (bounds?: [[number, number], [number, number]]): [number, number] | null =>
	bounds ? [(bounds[0][0] + bounds[1][0]) / 2, (bounds[0][1] + bounds[1][1]) / 2] : null;

/** How wide a bounds pair really is on the ground, in metres. */
const widthOf = (bounds: [[number, number], [number, number]]) => {
	const lat = (bounds[0][1] + bounds[1][1]) / 2;
	return Math.abs(bounds[1][0] - bounds[0][0]) * 111320 * Math.cos((lat * Math.PI) / 180);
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
			const feed = el.querySelector<HTMLElement>("[data-feed]");
			const band = el.querySelector<HTMLElement>("[data-stage-band]");
			const ground = el.querySelector<HTMLElement>("[data-ground]");
			const results = el.querySelector<HTMLElement>("[data-results]");
			const overview = el.querySelector<HTMLElement>("[data-overview]");
			const more = el.querySelector<HTMLButtonElement>("[data-results-more]");
			const bar = el.querySelector<HTMLElement>("[data-results-bar]");
			if (!feed || !band || !ground || !results || !overview || !more || !bar) return null;
			return {
				el,
				slug,
				name: town.name,
				town,
				feed,
				band,
				ground,
				results,
				more,
				overview,
				bar,
				scopeEl: bar.querySelector<HTMLElement>("[data-results-scope]") ?? bar,
				countEl: bar.querySelector<HTMLElement>("[data-results-count]") ?? bar,
				live: el.querySelector<HTMLElement>("[data-results-live]") ?? bar,
				allHoods: bar.querySelector<HTMLButtonElement>("[data-all-hoods]") ?? more,
				backOverview: bar.querySelector<HTMLButtonElement>("[data-overview-back]") ?? more,
				showAll: bar.querySelector<HTMLButtonElement>("[data-show-all]") ?? more,
				hoodLinks: [...el.querySelectorAll<HTMLAnchorElement>("[data-hood]")],
				serverHTML: results.innerHTML,
				scope: "",
				rows: [],
				total: 0,
				mapped: 0,
				pages: 0,
				inflight: null,
				token: 0,
				engaged: false,
				sections: new Map(),
				details: new Map(),
				pending: new Set(),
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
	let applySeq = 0;
	let candidate: { block: Block; slug: string | null } | null = null;
	let candidateTimer = 0;
	let jumpUntil = 0;
	let activePoi: number | null = null;
	let scrollFrame = 0;

	const api = (params: Record<string, string | null>) => {
		const query = new URLSearchParams({ locale, units });
		for (const [key, value] of Object.entries(params)) if (value !== null && value !== "") query.set(key, value);
		return `/api/atlas.json?${query.toString()}`;
	};

	let stageScroll: { block: Block; until: number } | null = null;
	let placedAt = 0;
	const placeStage = (block: Block) => {
		placedAt = performance.now();
		const header = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--ca-head-h")) || 67;
		const rect = block.el.getBoundingClientRect();
		if (Math.abs(rect.top - header) < 24) return;
		window.scrollTo({ top: Math.max(0, rect.top + window.scrollY - header), behavior: "auto" });
	};

	const dispatchMap = (name: string, detail: unknown) => {
		const target = document.querySelector("[data-map]") ?? window;
		target.dispatchEvent(new CustomEvent(name, { detail }));
	};

	// The map loads on engagement. A phone browses inside the feed, so that scroll counts.
	let engaged = false;
	const engage = () => {
		if (engaged) return;
		engaged = true;
		window.dispatchEvent(new CustomEvent("atlas:engage"));
	};

	const dispatchDiscovery = (
		block: Block,
		detail: { key: string; focus: DiscoveryFocus; selected: string | null; duration: number },
	) => {
		window.dispatchEvent(
			new CustomEvent("atlas:discovery", {
				detail: { section: block.el, scopeTown: block.name, neighbourhood: state.neighbourhood, ...detail },
			}),
		);
	};

	const bearingFor = (block: Block) => (boot.towns.findIndex((town) => town.slug === block.slug) % 2 === 0 ? -3 : 3);

	const writeUrl = (push: boolean) => {
		const next = urlFor(state, new URL(location.href));
		const current = `${location.pathname}${location.search}`;
		if (next === current) return;
		const meta = { atlas: { city: state.city, neighbourhood: state.neighbourhood, property: state.property } };
		if (push) history.pushState(meta, "", next);
		else history.replaceState({ ...(history.state ?? {}), ...meta }, "", next);
	};

	const selectHref = (slug: string, block: Block) => {
		const next = {
			...selectProperty(state, slug),
			city: block.slug,
			neighbourhood: state.city === block.slug ? state.neighbourhood : null,
			shown: PAGE,
		};
		return urlFor(next, new URL(location.href));
	};

	// ---- framing --------------------------------------------------------------

	/** The rectangle of the map the reader can actually see, measured from the canvas. */
	const protectedRect = (block: Block) => {
		const canvas = document.querySelector<HTMLElement>("[data-map] .maplibregl-canvas")?.getBoundingClientRect();
		const originX = canvas?.left ?? 0;
		const originY = canvas?.top ?? 0;
		const width = canvas?.width ?? innerWidth;
		const height = canvas?.height ?? innerHeight;
		const hmax = Math.round(width * 0.45);
		const vmax = Math.round(height * 0.45);
		const clamp = (value: number, max: number) => Math.max(8, Math.min(Math.round(value), max));
		const target = WIDE.matches ? block.ground : block.band;
		const rect = target.getBoundingClientRect();
		// The exposed rectangle is what the reader can actually see of the map: the column
		// intersected with the canvas. A tall column scrolled past the fold still leaves the
		// viewport over ground.
		const left = Math.max(rect.left, originX);
		const right = Math.min(rect.right, originX + width);
		const top = Math.max(rect.top, originY);
		const bottom = Math.min(rect.bottom, originY + height);
		if (right - left < 80 || bottom - top < 80) {
			return { top: 8, right: 8, bottom: 8, left: 8, width: Math.max(80, width - 16), height: Math.max(80, height - 16) };
		}
		return {
			top: clamp(top - originY, vmax),
			right: clamp(originX + width - right, hmax),
			bottom: clamp(originY + height - bottom, vmax),
			left: clamp(left - originX, hmax),
			width: right - left,
			height: bottom - top,
		};
	};

	/**
	 * Reading a home pans to it at the neighbourhood's scale. The home is the subject and the
	 * homes around it are the context, so the zoom never changes while the feed moves: the
	 * camera only travels. A deep link, a pin click and a scroll all land the same way.
	 */
	const frameHome = (block: Block, row: DiscoveryCard) => {
		if (row.lng === null || row.lat === null) {
			frameScope(block);
			return;
		}
		const area = protectedRect(block);
		const metres = scopeSpan(WIDE.matches);
		const zoom = zoomForSpan({ metres, pixels: area.width, lat: row.lat }, 12.4, 15.4);
		dispatchDiscovery(block, {
			key: `home-${block.slug}-${row.slug}-${Math.round(metres)}`,
			focus: {
				center: [row.lng, row.lat],
				zoom,
				pitch: HOOD_PITCH,
				bearing: bearingFor(block),
				padding: { top: area.top, right: area.right, bottom: area.bottom, left: area.left },
			},
			selected: row.slug,
			duration: REDUCED.matches ? 0 : 620,
		});
	};

	/** The scope overview: a city is a place, a neighbourhood is a part of it. */
	const frameScope = (block: Block, options: { all?: boolean } = {}) => {
		const hood = state.neighbourhood ? block.town.neighbourhoods.find((row) => row.name === state.neighbourhood) ?? null : null;
		const area = protectedRect(block);
		const bounds = options.all ? hood?.focus.bounds ?? null : null;
		if (bounds) {
			dispatchDiscovery(block, {
				key: `scope-all-${block.slug}-${state.neighbourhood ?? ""}`,
				focus: {
					bounds,
					zoom: 16.2,
					pitch: 40,
					bearing: bearingFor(block),
					padding: { top: area.top, right: area.right, bottom: area.bottom, left: area.left },
				},
				selected: null,
				duration: REDUCED.matches ? 0 : 800,
			});
			return;
		}
		const center = (hood ? hood.focus.center ?? centreOf(hood.focus.bounds) : block.town.focus.center ?? centreOf(block.town.focus.bounds)) ?? null;
		if (!center) return;
		const metres = hood ? scopeSpan(WIDE.matches) : WIDE.matches ? 12000 : 7000;
		const zoom = zoomForSpan({ metres, pixels: area.width, lat: center[1] }, hood ? 12.4 : 10.5, hood ? 15.4 : 13.6);
		dispatchDiscovery(block, {
			key: `scope-${block.slug}-${state.neighbourhood ?? ""}`,
			focus: {
				center,
				zoom,
				pitch: hood ? HOOD_PITCH : 44,
				bearing: bearingFor(block),
				padding: { top: area.top, right: area.right, bottom: area.bottom, left: area.left },
			},
			selected: null,
			duration: REDUCED.matches ? 0 : 800,
		});
	};

	// ---- sequence data --------------------------------------------------------

	/** Another block stops being the one being read; its sequence is kept for the way back. */
	const releaseBlock = (block: Block) => {
		markActive(block, null);
		block.bar.hidden = true;
	};

	const updateBar = (block: Block) => {
		block.bar.hidden = false;
		block.scopeEl.textContent = state.neighbourhood ?? `${strings.scopeAll} ${block.name}`;
		block.countEl.textContent = `${block.total} ${strings.homes} · ${block.mapped} ${strings.mapped}`;
		block.allHoods.hidden = !state.neighbourhood;
		block.backOverview.hidden = !state.neighbourhood && !state.property;
		block.more.hidden = block.rows.length >= block.total;
		block.more.textContent = `${strings.showMore} (${block.rows.length} ${strings.of} ${block.total})`;
		const hood = state.neighbourhood ? block.town.neighbourhoods.find((row) => row.name === state.neighbourhood) : null;
		const bounds = hood?.focus.bounds ?? null;
		const offscreen = bounds ? widthOf(bounds) > scopeSpan(WIDE.matches) * 1.15 : false;
		block.showAll.hidden = !offscreen;
		block.showAll.textContent = strings.showAll;
	};

	const priceHtml = (price: DiscoveryCard["price"]) => {
		const value = price.display
			? `<span class="ca-price__value ca-num"${price.source ? ` title="${esc(price.source)}"` : ""}>${esc(price.display)}</span>`
			: `<span class="ca-price__value ca-price__value--unknown">${esc(strings.unknownPrice)}</span>`;
		const from = price.from && price.display ? `<span class="ca-price__from">${esc(strings.from)}</span>` : "";
		const secondary = price.secondary ? `<span class="ca-price__secondary ca-mono">${esc(price.secondary)}</span>` : "";
		return `<span class="ca-price ca-price--md ca-state--${esc(price.state)}" data-price-state="${esc(price.state)}">${value}${from}${secondary}</span>`;
	};

	const sectionHtml = (block: Block, row: DiscoveryCard, position: number) => {
		const photo = row.photo
			? `<img class="ca-img" src="${esc(row.photo.src)}"${row.photo.srcset ? ` srcset="${esc(row.photo.srcset)}"` : ""}${row.photo.sizes ? ` sizes="${esc(row.photo.sizes)}"` : ""} alt="" loading="lazy" decoding="async">`
			: `<span class="ca-home__photo-empty ca-mono" aria-hidden="true">${esc(strings.noPhoto)}</span>`;
		const facts = [row.beds, row.area, row.delivery].filter(Boolean).join(" · ");
		const missing = row.lng === null || row.lat === null ? `<span class="ca-home__note ca-mono">${esc(strings.noLocation)}</span>` : "";
		return `<article class="ca-home" id="home-${esc(row.slug)}" data-home="${esc(row.slug)}" data-property="${esc(row.slug)}" data-neighbourhood="${esc(row.neighbourhood ?? "")}">
	<a class="ca-home__main" href="${esc(selectHref(row.slug, block))}" data-home-jump="${esc(row.slug)}">
		<span class="ca-home__media">${photo}</span>
		<span class="ca-home__body">
			<span class="ca-home__place ca-mono">${esc(row.place ?? strings.noPlace)}</span>
			<span class="ca-home__name">${esc(row.title)}</span>
			${facts ? `<span class="ca-home__facts ca-mono">${esc(facts)}</span>` : ""}
			${missing}
		</span>
		<span class="ca-home__price">${priceHtml(row.price)}</span>
	</a>
	<div class="ca-home__detail" data-home-detail></div>
	<footer class="ca-home__foot">
		<a class="ca-home__full ca-mono" href="${esc(row.href)}">${esc(strings.details)} ↗</a>
		<div class="ca-home__pager">
			<button type="button" class="ca-home__step" data-home-step="prev" aria-label="${esc(strings.prev)}">←</button>
			<span class="ca-mono ca-home__pos" data-home-pos>${position} ${strings.of} ${block.total}</span>
			<button type="button" class="ca-home__step" data-home-step="next" aria-label="${esc(strings.next)}">→</button>
		</div>
	</footer>
</article>`;
	};

	const renderSections = (block: Block) => {
		const missing = block.rows.filter((row) => !block.sections.has(row.slug));
		if (!missing.length) return;
		const html = missing.map((row) => sectionHtml(block, row, block.rows.indexOf(row) + 1)).join("");
		block.results.insertAdjacentHTML("beforeend", html);
		for (const row of missing) {
			const element = block.results.querySelector<HTMLElement>(`[data-home="${CSS.escape(row.slug)}"]`);
			if (element) block.sections.set(row.slug, element);
		}
	};

	const markPositions = (block: Block) => {
		block.rows.forEach((row, position) => {
			const element = block.sections.get(row.slug);
			const label = element?.querySelector<HTMLElement>("[data-home-pos]");
			if (label) label.textContent = `${position + 1} ${strings.of} ${block.total}`;
		});
	};

	const fetchInventory = async (block: Block, hood: string | null, offset: number) => {
		const token = block.token;
		try {
			const response = await fetch(api({ view: "inventory", city: block.slug, neighbourhood: hood, offset: String(offset), limit: String(PAGE) }), {
				headers: { accept: "application/json" },
			});
			if (!response.ok) return null;
			const data = await response.json();
			if (token !== block.token) return null;
			return data as { rows: DiscoveryCard[]; total: number; mapped: number };
		} catch {
			return null;
		}
	};

	const loadPage = async (block: Block, hood: string | null): Promise<boolean> => {
		const data = await fetchInventory(block, hood, block.rows.length);
		if (!data) {
			block.more.hidden = false;
			block.more.textContent = `${strings.error} · ${strings.showMore}`;
			return false;
		}
		const known = new Set(block.rows.map((row) => row.slug));
		block.rows = [...block.rows, ...data.rows.filter((row) => !known.has(row.slug))];
		block.total = data.total;
		block.mapped = data.mapped;
		block.pages += 1;
		renderSections(block);
		markPositions(block);
		updateBar(block);
		if (!block.total) block.results.innerHTML = `<p class="ca-results__empty ca-mono">${esc(strings.empty)}</p>`;
		block.live.textContent = `${block.scopeEl.textContent} · ${block.total} ${strings.homes}`;
		return true;
	};

	/**
	 * One page at a time per stage. A second request waits for the page already in flight
	 * rather than being dropped, so a deep link to a later home still reaches it.
	 */
	const ensurePage = async (block: Block, hood: string | null): Promise<boolean> => {
		if (block.inflight) {
			await block.inflight;
			return block.pages > 0;
		}
		if (block.pages > 0 && block.rows.length >= block.total) return true;
		block.inflight = loadPage(block, hood);
		try {
			return await block.inflight;
		} finally {
			block.inflight = null;
		}
	};

	const ensureScope = async (block: Block, hood: string | null, target: string | null) => {
		const scope = `${block.slug}|${hood ?? ""}`;
		if (block.scope !== scope) {
			block.scope = scope;
			block.token += 1;
			block.rows = [];
			block.total = 0;
			block.mapped = 0;
			block.pages = 0;
			block.sections.clear();
			block.details.clear();
			block.pending.clear();
			block.results.innerHTML = "";
			block.results.dataset.view = "sequence";
			block.bar.hidden = false;
			block.scopeEl.textContent = hood ?? `${strings.scopeAll} ${block.name}`;
			block.countEl.textContent = strings.loading;
			block.more.hidden = true;
		}
		// The first page is loaded once per scope. A second apply for the same scope (a deep
		// link resolving twice) must not fetch the next page as a side effect.
		if (!block.pages) await ensurePage(block, hood);
		if (!target) return;
		// A shared link can name a home beyond the first page: walk the bounded pages until it
		// is rendered, then let the caller bring it into view.
		while (!block.sections.has(target) && block.rows.length < block.total && block.pages < 24) {
			if (!(await ensurePage(block, hood))) break;
		}
		updateBar(block);
	};

	// ---- detail ---------------------------------------------------------------

	const nearbyHtml = (data: DiscoveryProperty) => {
		if (!data.nearby?.items.length) {
			return `<section class="ca-home__block" data-nearby><p class="ca-home__label ca-mono">${esc(strings.nearby)}</p><p class="ca-home__note ca-mono">${esc(strings.noNearby)}</p></section>`;
		}
		const note = `${esc(strings.nearbyLimit)} · ${esc(data.nearby.distance ?? strings.straightLine)}${data.nearby.attribution ? ` · ${esc(data.nearby.attribution)}` : ""}${data.nearby.asOf ? ` · ${esc(data.nearby.asOf)}` : ""}`;
		return `<section class="ca-home__block" data-nearby>
	<p class="ca-home__label ca-mono">${esc(strings.nearby)}</p>
	<ol class="ca-home__pois">
		${data.nearby.items
			.map(
				(item) => `<li>
			<button type="button" class="ca-home__poi" data-poi="${item.id}" aria-pressed="false" title="${esc(strings.poiFocus)}">
				<span class="ca-home__poi-id ca-mono">${item.id}</span>
				<span class="ca-home__poi-name">${esc(item.name ?? item.categoryLabel)}</span>
				<span class="ca-home__poi-meta ca-mono">${item.name ? `${esc(item.categoryLabel)} · ` : ""}${esc(item.distance)}</span>
			</button>
		</li>`,
			)
			.join("")}
	</ol>
	<p class="ca-home__note ca-mono">${note}</p>
</section>`;
	};

	const detailHtml = (data: DiscoveryProperty) => {
		const summary = data.summary.length ? `<div class="ca-home__summary">${data.summary.map((paragraph) => `<p>${esc(paragraph)}</p>`).join("")}</div>` : "";
		const amenities = data.amenities.length
			? `<section class="ca-home__block"><p class="ca-home__label ca-mono">${esc(locale === "es" ? "Servicios" : "Amenities")}</p><ul class="ca-home__amenities">${data.amenities.map((item) => `<li>${esc(item)}</li>`).join("")}</ul></section>`
			: "";
		const thumbs = data.gallery.length
			? `<div class="ca-home__gallery">${data.gallery.map((thumb) => `<img class="ca-img" src="${esc(thumb.src)}" alt="${esc(thumb.alt)}" loading="lazy" decoding="async">`).join("")}</div>`
			: "";
		const more = summary || amenities || thumbs ? `<details class="ca-home__more"><summary class="ca-mono">${esc(strings.moreAbout)}</summary>${thumbs}${summary}${amenities}</details>` : "";
		const location = data.location ? "" : `<p class="ca-home__note ca-home__note--coral ca-mono">${esc(strings.noLocation)}</p>`;
		return `${location}${nearbyHtml(data)}${more}`;
	};

	const setPois = (data: DiscoveryProperty | null) => {
		activePoi = null;
		if (!data?.location) {
			dispatchMap("atlas:nearby-pois", { points: [] });
			return;
		}
		dispatchMap("atlas:nearby-pois", {
			points: (data.nearby?.items ?? []).map((item) => ({
				...item,
				mapText: mapText(item.name ?? item.categoryLabel) || mapText(strings.categoryOther),
			})),
		});
	};

	const loadDetail = async (block: Block, slug: string) => {
		if (block.details.has(slug) || block.pending.has(slug)) return;
		block.pending.add(slug);
		try {
			const response = await fetch(api({ view: "property", slug, city: block.slug, neighbourhood: state.neighbourhood }), {
				headers: { accept: "application/json" },
			});
			if (!response.ok) throw new Error(String(response.status));
			const data = (await response.json()) as DiscoveryProperty;
			block.details.set(slug, data);
			const section = block.sections.get(slug);
			const target = section?.querySelector<HTMLElement>("[data-home-detail]");
			if (target) {
				target.innerHTML = detailHtml(data);
				section?.classList.add("has-detail");
			}
			if (state.city === block.slug && state.property === slug) {
				const row = block.rows.find((item) => item.slug === slug);
				if (row) frameHome(block, row);
				setPois(data);
			}
		} catch {
			const section = block.sections.get(slug);
			const target = section?.querySelector<HTMLElement>("[data-home-detail]");
			if (target && !target.innerHTML) target.innerHTML = `<p class="ca-home__note ca-mono">${esc(strings.error)}</p>`;
		} finally {
			block.pending.delete(slug);
		}
	};

	// ---- selection ------------------------------------------------------------

	const markActive = (block: Block, slug: string | null) => {
		for (const [key, element] of block.sections) {
			const active = key === slug;
			element.classList.toggle("is-active", active);
			const jump = element.querySelector<HTMLElement>("[data-home-jump]");
			if (jump) {
				if (active) jump.setAttribute("aria-current", "true");
				else jump.removeAttribute("aria-current");
			}
		}
	};

	const focusPoi = (block: Block, id: number) => {
		const pressed = activePoi === id;
		activePoi = pressed ? null : id;
		for (const button of block.el.querySelectorAll<HTMLElement>("[data-poi]")) {
			button.setAttribute("aria-pressed", button.dataset.poi === String(activePoi) ? "true" : "false");
		}
		dispatchMap("atlas:poi-focus", { id: activePoi });
	};

	const selectHome = (block: Block, slug: string, origin: "scroll" | "explicit" | "restore") => {
		const row = block.rows.find((item) => item.slug === slug);
		if (!row) return;
		const sameCity = state.city === block.slug;
		const changed = state.property !== slug || !sameCity;
		state = { ...selectProperty(state, slug), city: block.slug, neighbourhood: sameCity ? state.neighbourhood : null };
		if (changed) {
			writeUrl(origin === "explicit");
			setPois(null);
		}
		block.el.classList.add("is-browsing");
		block.bar.hidden = false;
		// Only one stage is being read: the others drop their selection and their scope bar.
		for (const other of blocks) if (other !== block) releaseBlock(other);
		markActive(block, slug);
		const cached = block.details.get(slug);
		if (cached) {
			frameHome(block, row);
			setPois(cached);
		} else {
			frameHome(block, row);
			void loadDetail(block, slug);
		}
		const note = block.band.querySelector<HTMLElement>(".ca-stage__band-note");
		if (note) note.textContent = row.title;
		updateBar(block);
		// The next home is the likely next read: fetch its detail before it is needed.
		const next = block.rows[block.rows.indexOf(row) + 1];
		if (next && !block.details.has(next.slug)) void loadDetail(block, next.slug);
	};

	const selectOverview = (block: Block) => {
		if (state.city !== block.slug) return;
		if (state.property) {
			state = { ...state, property: null };
			writeUrl(false);
			setPois(null);
		}
		for (const other of blocks) if (other !== block) releaseBlock(other);
		markActive(block, null);
		const note = block.band.querySelector<HTMLElement>(".ca-stage__band-note");
		if (note) note.textContent = strings.chooseHome;
		updateBar(block);
		frameScope(block);
	};

	// ---- reading position -----------------------------------------------------

	const readLine = (block: Block) => {
		if (WIDE.matches) return innerHeight * 0.45;
		const rect = block.feed.getBoundingClientRect();
		return rect.top + rect.height * READ_LINE;
	};

	const bandsOf = (block: Block): Band[] => {
		const bands: Band[] = [];
		for (const [slug, element] of block.sections) {
			const rect = element.getBoundingClientRect();
			bands.push({ slug, top: rect.top, bottom: rect.bottom });
		}
		return bands;
	};

	const blockAt = (line: number) => {
		for (const block of blocks) {
			const rect = block.el.getBoundingClientRect();
			if (rect.top <= line && rect.bottom > line) return block;
		}
		return null;
	};

	const activeIndex = (block: Block, bands: Band[]) => (state.city === block.slug && state.property ? bands.findIndex((band) => band.slug === state.property) : -1);

	const target = () => {
		if (performance.now() < jumpUntil) return null;
		// A shared link is still placing its stage: that scroll is ours, not the reader's.
		if (stageScroll && performance.now() < stageScroll.until) return null;
		const block = blockAt(innerHeight * 0.5);
		if (!block) return null;
		const bands = bandsOf(block);
		const index = settleIndex(bands, readLine(block), activeIndex(block, bands), MARGIN);
		return { block, slug: index >= 0 ? bands[index].slug : null };
	};

	const commit = () => {
		const next = candidate;
		candidate = null;
		if (!next) return;
		if (!next.slug) selectOverview(next.block);
		else selectHome(next.block, next.slug, "scroll");
	};

	const schedule = () => {
		engage();
		// Once our own placement has settled, a later scroll is the reader's.
		if (stageScroll && performance.now() - placedAt > 250) stageScroll = null;
		if (scrollFrame) return;
		scrollFrame = requestAnimationFrame(() => {
			scrollFrame = 0;
			const next = target();
			if (!next) return;
			const same = candidate && candidate.block === next.block && candidate.slug === next.slug;
			if (same) return;
			candidate = next;
			clearTimeout(candidateTimer);
			candidateTimer = window.setTimeout(commit, DWELL);
		});
	};

	const jumpTo = (block: Block, slug: string, origin: "explicit" | "restore") => {
		const element = block.sections.get(slug);
		if (!element) return;
		// A programmatic jump is not the reader scrolling through the homes in between.
		jumpUntil = performance.now() + 700;
		clearTimeout(candidateTimer);
		candidate = null;
		selectHome(block, slug, origin);
		const line = readLine(block);
		const delta = element.getBoundingClientRect().top - line + MARGIN;
		if (Math.abs(delta) > 4) {
			if (WIDE.matches) window.scrollTo({ top: window.scrollY + delta, behavior: "auto" });
			else block.feed.scrollTo({ top: block.feed.scrollTop + delta, behavior: "auto" });
		}
	};

	const scrollOverview = (block: Block) => {
		jumpUntil = performance.now() + 700;
		clearTimeout(candidateTimer);
		candidate = null;
		const line = readLine(block);
		const delta = block.overview.getBoundingClientRect().top - line + MARGIN;
		if (WIDE.matches) window.scrollTo({ top: window.scrollY + delta, behavior: "auto" });
		else block.feed.scrollTo({ top: block.feed.scrollTop + delta, behavior: "auto" });
	};

	// ---- applying a state -----------------------------------------------------

	const apply = async (next: DiscoveryState, options: { push?: boolean; scroll?: boolean; restore?: boolean } = {}) => {
		const token = ++applySeq;
		const block = next.city ? byCity.get(next.city) ?? null : null;
		state = next;
		if (options.push) writeUrl(true);
		for (const other of blocks) if (other !== block) releaseBlock(other);
		if (!block) {
			setPois(null);
			// A listing outside the browsed cities has no block to open in: its own page is the
			// honest destination. An unknown slug is dropped, not guessed.
			if (next.property && boot.propertyCity[next.property]) {
				location.replace(`${locale === "es" ? "/es" : ""}/listings/${next.property}`);
				return;
			}
			if (next.property) {
				state = { ...next, property: null, city: null };
				writeUrl(false);
			}
			return;
		}
		block.el.classList.add("is-browsing");
		for (const link of block.hoodLinks) {
			if (link.dataset.hood === next.neighbourhood) link.setAttribute("aria-current", "true");
			else link.removeAttribute("aria-current");
		}
		block.bar.hidden = false;
		await ensureScope(block, next.neighbourhood, next.property);
		if (token !== applySeq) return;
		updateBar(block);
		const property = next.property && block.sections.has(next.property) ? next.property : null;
		if (options.scroll || options.restore) {
			// A shared link is an explicit engagement: the place it names should be drawn.
			engage();
			// A shared link lands on the place it names, not at the top of the page. The page is
			// still settling its own images, fonts and map: place it now and again when those
			// land, without fighting a reader who has started scrolling.
			stageScroll = { block, until: performance.now() + 2600 };
			requestAnimationFrame(() =>
				requestAnimationFrame(() => {
					if (candidate) return;
					placeStage(block);
					if (property) jumpTo(block, property, options.restore ? "restore" : "explicit");
				}),
			);
		}
		if (property) {
			if (!options.scroll && !options.restore) selectHome(block, property, options.restore ? "restore" : "explicit");
			return;
		}
		// The home is not in this filter, or there is none: the overview is the honest place.
		if (next.property) {
			state = { ...state, property: null };
			writeUrl(false);
		}
		selectOverview(block);
		if (options.scroll || options.restore) scrollOverview(block);
	};

	const chooseNeighbourhood = (block: Block, hood: string | null) => {
		void apply(selectNeighbourhood(state, block.slug, hood), { push: true, scroll: true });
	};

	const chooseProperty = (block: Block, slug: string) => {
		const next = {
			...selectProperty(state, slug),
			city: block.slug,
			neighbourhood: state.city === block.slug ? state.neighbourhood : null,
			shown: PAGE,
		};
		void apply(next, { push: true, scroll: true });
	};

	// ---- wiring ---------------------------------------------------------------

	document.addEventListener("click", (event) => {
		const element = event.target as HTMLElement | null;
		if (!element) return;

		// The exposed map is a transparent window in the page: a click there belongs to the
		// map, which decides whether a pin was hit. Nothing else in the ground is interactive.
		if (element.closest("[data-ground], [data-stage-band]")) {
			dispatchMap("atlas:map-point", { x: event.clientX, y: event.clientY });
			return;
		}

		const jump = element.closest<HTMLAnchorElement>("[data-home-jump]");
		if (jump) {
			if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
			const section = jump.closest<HTMLElement>("[data-home]");
			const block = jump.closest<HTMLElement>("[data-place]");
			const owner = block?.dataset.place ? byCity.get(block.dataset.place) : null;
			if (!owner || !section?.dataset.home) return;
			event.preventDefault();
			// Choosing the home already being read is not a navigation.
			if (state.city === owner.slug && state.property === section.dataset.home) return;
			void chooseProperty(owner, section.dataset.home);
			return;
		}

		const hood = element.closest<HTMLAnchorElement>("[data-hood]");
		if (hood) {
			if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
			const block = hood.closest<HTMLElement>("[data-place]");
			const owner = block?.dataset.place ? byCity.get(block.dataset.place) : null;
			if (!owner) return;
			event.preventDefault();
			chooseNeighbourhood(owner, hood.dataset.hood ?? null);
			return;
		}

		const all = element.closest<HTMLElement>("[data-all-hoods]");
		if (all) {
			const block = all.closest<HTMLElement>("[data-place]");
			const owner = block?.dataset.place ? byCity.get(block.dataset.place) : null;
			if (owner) chooseNeighbourhood(owner, null);
			return;
		}

		const back = element.closest<HTMLElement>("[data-overview-back]");
		if (back) {
			const block = back.closest<HTMLElement>("[data-place]");
			const owner = block?.dataset.place ? byCity.get(block.dataset.place) : null;
			if (!owner) return;
			if (state.property) {
				state = { ...state, property: null };
				writeUrl(true);
				setPois(null);
			}
			markActive(owner, null);
			frameScope(owner);
			scrollOverview(owner);
			return;
		}

		const showAll = element.closest<HTMLElement>("[data-show-all]");
		if (showAll) {
			const block = showAll.closest<HTMLElement>("[data-place]");
			const owner = block?.dataset.place ? byCity.get(block.dataset.place) : null;
			if (owner) frameScope(owner, { all: true });
			return;
		}

		const step = element.closest<HTMLElement>("[data-home-step]");
		if (step) {
			const block = step.closest<HTMLElement>("[data-place]");
			const owner = block?.dataset.place ? byCity.get(block.dataset.place) : null;
			const section = step.closest<HTMLElement>("[data-home]");
			if (!owner || !section?.dataset.home) return;
			const index = owner.rows.findIndex((row) => row.slug === section.dataset.home);
			const row = owner.rows[index + (step.dataset.homeStep === "prev" ? -1 : 1)];
			if (row) jumpTo(owner, row.slug, "explicit");
			return;
		}

		const more = element.closest<HTMLElement>("[data-results-more]");
		if (more) {
			const block = more.closest<HTMLElement>("[data-place]");
			const owner = block?.dataset.place ? byCity.get(block.dataset.place) : null;
			if (owner) void ensurePage(owner, state.neighbourhood);
			return;
		}

		const moreHoods = element.closest<HTMLElement>("[data-more-hoods]");
		if (moreHoods) {
			const list = moreHoods.closest<HTMLElement>("[data-nbhds]");
			if (!list) return;
			const open = list.classList.toggle("is-open");
			moreHoods.setAttribute("aria-expanded", open ? "true" : "false");
			const extra = list.querySelectorAll(".is-extra").length;
			moreHoods.textContent = open ? "−" : `+${extra}`;
			return;
		}

		const poi = element.closest<HTMLElement>("[data-poi]");
		if (poi) {
			const block = poi.closest<HTMLElement>("[data-place]");
			const owner = block?.dataset.place ? byCity.get(block.dataset.place) : null;
			if (owner) focusPoi(owner, Number(poi.dataset.poi));
		}
	});

	window.addEventListener("popstate", () => {
		const parsed = parseState(new URL(location.href).searchParams, index);
		void apply(parsed.state, { restore: Boolean(parsed.state.city) });
	});

	window.addEventListener("atlas:select-property", (event: Event) => {
		const slug = (event as CustomEvent<{ slug?: string }>).detail?.slug;
		if (!slug) return;
		const owner = boot.propertyCity[slug];
		const block = owner ? byCity.get(owner) : null;
		if (!block) return;
		void chooseProperty(block, slug);
	});

	window.addEventListener("atlas:map-ready", () => {
		const block = state.city ? byCity.get(state.city) ?? null : null;
		if (!block) return;
		if (stageScroll && performance.now() < stageScroll.until) requestAnimationFrame(() => placeStage(block));
		const row = block.rows.find((item) => item.slug === state.property);
		if (row) {
			frameHome(block, row);
			// The places may have arrived before the map had a listener for them (a deep link
			// fetches the property while the still is still a still). Say them again now.
			const detail = block.details.get(row.slug);
			if (detail) setPois(detail);
		} else frameScope(block);
	});

	// A reader who starts scrolling owns the page again; a late re-place must not pull it back.
	for (const name of ["wheel", "touchstart", "keydown"] as const) {
		window.addEventListener(name, () => (stageScroll = null), { passive: true });
	}
	window.addEventListener("load", () => {
		if (stageScroll && performance.now() < stageScroll.until) requestAnimationFrame(() => placeStage(stageScroll!.block));
	});

	// Reading position. A phone browses inside the stage's own feed, so its scroll is heard
	// there as well as on the page.
	for (const block of blocks) block.feed.addEventListener("scroll", schedule, { passive: true });
	window.addEventListener("scroll", schedule, { passive: true });
	window.addEventListener("resize", () => {
		const block = state.city ? byCity.get(state.city) ?? null : null;
		if (!block) return;
		const row = block.rows.find((item) => item.slug === state.property);
		if (row) frameHome(block, row);
		else frameScope(block);
	});

	// Engagement, not page load: the sequence is rendered when its stage comes near.
	const observer = new IntersectionObserver(
		(entries) => {
			for (const entry of entries) {
				if (!entry.isIntersecting) continue;
				const block = blocks.find((row) => row.el === entry.target);
				if (!block || block.engaged) continue;
				block.engaged = true;
				const hood = state.city === block.slug ? state.neighbourhood : null;
				void ensureScope(block, hood, state.city === block.slug ? state.property : null).then(() => {
					if (state.city === block.slug && state.property) {
						const row = block.rows.find((item) => item.slug === state.property);
						if (row) selectHome(block, state.property, "restore");
					}
				});
			}
		},
		{ rootMargin: "0px" },
	);
	for (const block of blocks) observer.observe(block.el);

	// A test hook, not a public API: it reports what the page resolved, never drives it.
	(window as any).__atlasDiscovery = {
		state: () => ({ ...state }),
		rows: () => (state.city ? byCity.get(state.city)?.rows.map((row) => row.slug) ?? [] : []),
		total: () => (state.city ? byCity.get(state.city)?.total ?? 0 : 0),
		mapped: () => (state.city ? byCity.get(state.city)?.mapped ?? 0 : 0),
		poi: () => activePoi,
		zoomForSpan,
	};

	const parsed = parseState(new URL(location.href).searchParams, index);
	if (parsed.corrected) writeUrl(false);
	if (parsed.state.city || parsed.state.property) {
		void apply(parsed.state, { scroll: Boolean(parsed.state.city), restore: false });
	}
}
