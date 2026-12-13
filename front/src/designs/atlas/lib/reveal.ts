/**
 * The reveal: the product moment of the living atlas.
 *
 * One home is being read. Its building is lit in the map (a warm glow and an outline through the
 * listing's own feature id, and the rest of the town quietened in the lens pass), a lantern rises
 * from its roof, and a photo card unfolds above the lantern: the photograph, the price, the beds,
 * the area and the way to the listing. Nothing navigates: the map stays the background and the
 * card is the record brought to the ground it describes.
 *
 * The lantern and the card are DOM, for the same reason the journey's pins are (`journey-pins.ts`):
 * a composited layer is anchored by `map.project()` once per camera frame and the rise and the
 * unfold are transforms and opacities on the compositor, so the map never renders a frame to
 * animate them. The card is anchored to the lantern's top and clamped inside the map's safe area
 * (the padding the panels leave free), never the window. On a phone the card docks to the reading
 * sheet and the lantern stays in the map.
 *
 * One at a time. `show()` replaces the previous home; `fold()` returns the home to its beacon and
 * is what the wiring calls when the camera leaves, the selection changes, or the reader presses
 * Escape. With reduced motion the rise and the unfold are skipped and the card is simply there.
 *
 * The card's photograph is created on `show()` and never before: nothing of the reveal is fetched
 * until the reader is on the home. The unit is 2× (the card is 288 CSS px wide, the media request
 * is 560), `loading="lazy"`, `decoding="async"`.
 */

export type RevealPhoto = { src: string; width: number; height: number };

export type RevealHome = {
	slug: string;
	lng: number;
	lat: number;
	name: string;
	hood: string | null;
	price: string;
	beds: string | null;
	area: string | null;
	href: string;
	photo: RevealPhoto | null;
};

export type RevealGeometry = {
	project(lng: number, lat: number): { x: number; y: number };
	/** The map's safe area in stage pixels (MapLibre's padding, not the window). */
	safe(): { left: number; right: number; top: number; bottom: number };
	/** The reading sheet's box in stage pixels when the card should dock to it, else null. */
	dock(): { left: number; top: number; right: number; bottom: number } | null;
	/** The sheet's scrolling surface, the card's parent when docked. */
	dockHost(): HTMLElement | null;
	reduced(): boolean;
};

export type RevealState = {
	open: boolean;
	slug: string | null;
	cards: number;
	lanterns: number;
	rise: number;
	/** The moment the camera settled on this home; `show()` is called with it. */
	settledAt: number;
	/** The moment the lantern was put on the roof. */
	requestedAt: number;
	/** The first frame the card was in the layout and unfolding. */
	shownAt: number;
	/** The frame the unfold finished (or `shownAt` under reduced motion). */
	openedAt: number;
	/** `openedAt - settledAt`, the number V.8 reports per listing. */
	ms: number | null;
};

/** How tall the risen lantern is, in stage pixels: the bulb sits this far above the roof. */
export const LANTERN_HEIGHT = 62;
/** The bulb's climb, and the card's unfold. The card starts before the climb ends: one gesture. */
export const REVEAL_RISE_MS = 400;
/** The stylesheet's transition-delay and duration for the card; mirrored here for the fallback. */
export const REVEAL_CARD_DELAY_MS = 90;
export const REVEAL_CARD_MS = 240;
/** A card edge never comes closer than this to the safe area's edge. */
const MARGIN = 10;
/** How far outside the safe area the home may be before the reveal folds. */
const LEAVE_PX = 80;

const ease = (t: number) => {
	const x = Math.min(1, Math.max(0, t));
	return 1 - Math.pow(1 - x, 3);
};

type Nodes = {
	root: HTMLElement;
	shadow: HTMLElement;
	stem: HTMLElement;
	glow: HTMLElement;
	bulb: HTMLButtonElement;
	card: HTMLElement;
};

export function createReveal(
	host: HTMLElement,
	geometry: RevealGeometry,
	options: { openLabel: string; activateLabel: string; onActivate?: (slug: string) => void },
) {
	const state: RevealState = {
		open: false, slug: null, cards: 0, lanterns: 0, rise: 0,
		settledAt: 0, requestedAt: 0, shownAt: 0, openedAt: 0, ms: null,
	};
	let nodes: Nodes | null = null;
	let home: RevealHome | null = null;
	let riseFrame = 0;
	let openFallback = 0;
	let riseStart = 0;
	let cardShown = false;
	const reduce = () => geometry.reduced();

	const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className?: string) => {
		const node = document.createElement(tag);
		if (className) node.className = className;
		return node;
	};

	const build = (target: RevealHome): Nodes => {
		const root = el("div", "cw__lantern");
		root.dataset.revealSlug = target.slug;
		const shadow = el("span", "cw__lantern__shadow");
		const stem = el("span", "cw__lantern__stem");
		const glow = el("span", "cw__lantern__glow");
		const bulb = el("button", "cw__lantern__bulb") as HTMLButtonElement;
		bulb.type = "button";
		bulb.setAttribute("aria-label", options.activateLabel);
		bulb.addEventListener("click", (event) => {
			event.stopPropagation();
			if (home) options.onActivate?.(home.slug);
		});
		root.append(shadow, stem, glow, bulb);

		const card = el("article", "cw__reveal-card");
		card.dataset.revealCard = target.slug;
		const photo = el("span", "cw__reveal-photo");
		if (target.photo) {
			// Created here, never before: a reveal is the only moment a card's photograph is asked
			// for. The media pipeline has already sized it; the unit is 2× the card's own width.
			const image = el("img", "cw__reveal-img") as HTMLImageElement;
			image.loading = "lazy";
			image.decoding = "async";
			image.alt = "";
			image.width = Math.round(target.photo.width / 2);
			image.height = Math.round(target.photo.height / 2);
			image.src = target.photo.src;
			photo.append(image);
		} else {
			photo.classList.add("is-empty");
		}
		const body = el("span", "cw__reveal-body");
		const kicker = el("span", "cw__reveal-kicker");
		const name = el("span", "cw__reveal-name");
		name.textContent = target.name;
		if (target.hood) {
			const hood = el("span", "cw__reveal-hood");
			hood.textContent = ` · ${target.hood}`;
			kicker.append(name, hood);
		} else kicker.append(name);
		const line = el("span", "cw__reveal-line cw__num");
		const fields = [target.price, target.beds, target.area].filter((value): value is string => Boolean(value && value.trim()));
		line.textContent = fields.join(" · ") || options.openLabel;
		const open = el("a", "cw__reveal-open") as HTMLAnchorElement;
		open.href = target.href;
		open.textContent = options.openLabel;
		body.append(kicker, line, open);
		card.append(photo, body);
		return { root, shadow, stem, glow, bulb, card };
	};

	const setRise = (rise: number) => {
		if (!nodes) return;
		state.rise = rise;
		const h = LANTERN_HEIGHT * rise;
		nodes.stem.style.transform = `scaleY(${rise.toFixed(4)})`;
		nodes.glow.style.transform = `translate(-50%, -50%) translateY(${(-h).toFixed(1)}px)`;
		nodes.bulb.style.transform = `translate(-50%, -50%) translateY(${(-h).toFixed(1)}px)`;
		nodes.shadow.style.opacity = (0.34 * rise).toFixed(3);
		nodes.shadow.style.transform = `translate(-50%, -50%) scale(${(0.55 + rise * 0.55).toFixed(3)}, ${(0.4 + rise * 0.4).toFixed(3)})`;
		render();
	};

	const animateRise = () => {
		riseFrame = 0;
		if (!nodes) return;
		if (reduce()) {
			setRise(1);
			return;
		}
		const t = Math.min(1, (performance.now() - riseStart) / REVEAL_RISE_MS);
		setRise(ease(t));
		if (t < 1) riseFrame = requestAnimationFrame(animateRise);
	};

	/** The card's slot: docked into the reading sheet on a phone, over the lantern on a desktop. */
	const docked = () => Boolean(geometry.dock());

	/** A breakpoint change moves the card between the map and the sheet without rebuilding it. */
	const ensureParent = () => {
		if (!nodes || !cardShown) return;
		const target = docked() ? geometry.dockHost() : host;
		if (!target) return;
		if (nodes.card.parentElement === target) return;
		if (target === host) host.append(nodes.card);
		else target.insertBefore(nodes.card, target.firstChild);
	};

	const placeCard = () => {
		if (!nodes || !home) return;
		const card = nodes.card;
		if (docked()) {
			card.classList.add("cw__reveal-card--docked");
			card.style.left = "";
			card.style.top = "";
			card.style.width = "";
			return;
		}
		card.classList.remove("cw__reveal-card--docked");
		const point = geometry.project(home.lng, home.lat);
		const safe = geometry.safe();
		const width = card.offsetWidth || 288;
		const height = card.offsetHeight || 232;
		const left = Math.min(Math.max(safe.left + MARGIN, point.x - width / 2), safe.right - MARGIN - width);
		const top = Math.min(Math.max(safe.top + MARGIN, point.y - LANTERN_HEIGHT - 12 - height), safe.bottom - MARGIN - height);
		card.style.width = `${width}px`;
		card.style.left = `${Math.round(left)}px`;
		card.style.top = `${Math.round(top)}px`;
	};

	const placeLantern = () => {
		if (!nodes || !home) return;
		const point = geometry.project(home.lng, home.lat);
		nodes.root.style.transform = `translate3d(${Math.round(point.x)}px, ${Math.round(point.y)}px, 0)`;
	};

	/** Re-anchor without a new home: a camera move moves the ground under the lantern. */
	const render = () => {
		if (!nodes || !home) return;
		placeLantern();
		ensureParent();
		if (cardShown) placeCard();
	};

	const show = (target: RevealHome, settledAt: number) => {
		if (state.open && home?.slug === target.slug) {
			render();
			state.settledAt = settledAt;
			state.ms = state.openedAt ? Math.round(state.openedAt - settledAt) : null;
			return;
		}
		fold("replace");
		home = target;
		state.open = true;
		state.slug = target.slug;
		state.settledAt = settledAt;
		state.requestedAt = performance.now();
		state.shownAt = 0;
		state.openedAt = 0;
		state.ms = null;
		state.cards = 1;
		state.lanterns = 1;
		nodes = build(target);
		host.append(nodes.root);
		setRise(reduce() ? 1 : 0);
		riseStart = performance.now();
		if (!reduce()) riseFrame = requestAnimationFrame(animateRise);
		// The card is part of the settle, not a later event: it enters the DOM and starts its
		// unfold in the same task, so the moment has no timer the renderer can postpone. The
		// stylesheet's own transition-delay (90 ms) sequences it behind the first of the bulb's
		// climb; both are compositor properties, so the map is never repainted for either.
		cardShown = true;
		const card = nodes.card;
		const dockHost = docked() ? geometry.dockHost() : null;
		if (dockHost) dockHost.insertBefore(card, dockHost.firstChild);
		else host.append(card);
		placeCard();
		// Read the layout before the class: the browser needs a "from" style to transition from,
		// and this flush is synchronous — no animation frame is spent starting the unfold.
		void card.offsetWidth;
		state.shownAt = performance.now();
		card.classList.add("is-open");
		if (reduce()) {
			state.openedAt = state.shownAt;
			state.ms = Math.round(state.openedAt - state.settledAt);
			return;
		}
		const done = () => {
			if (!nodes || nodes.card !== card || state.openedAt) return;
			clearTimeout(openFallback);
			openFallback = 0;
			state.openedAt = performance.now();
			state.ms = Math.round(state.openedAt - state.settledAt);
		};
		card.addEventListener("transitionend", (event) => {
			if ((event as TransitionEvent).propertyName === "opacity") done();
		}, { once: true });
		// The stylesheet's delay + duration is the nominal end; a renderer that never paints is
		// still measured as the transition's own clock, not as a missing event.
		openFallback = window.setTimeout(done, REVEAL_CARD_DELAY_MS + REVEAL_CARD_MS + 240);
	};

	const fold = (_reason?: string) => {
		if (riseFrame) cancelAnimationFrame(riseFrame);
		riseFrame = 0;
		if (openFallback) clearTimeout(openFallback);
		openFallback = 0;
		if (nodes) {
			nodes.root.remove();
			nodes.card.remove();
		}
		nodes = null;
		home = null;
		cardShown = false;
		state.open = false;
		state.slug = null;
		state.cards = 0;
		state.lanterns = 0;
		state.rise = 0;
		state.shownAt = 0;
		state.openedAt = 0;
	};

	return {
		show,
		fold,
		render,
		/** True when the home's ground has left the safe area: a pan is a departure. */
		away(): boolean {
			if (!home) return false;
			const point = geometry.project(home.lng, home.lat);
			const safe = geometry.safe();
			return point.x < safe.left - LEAVE_PX || point.x > safe.right + LEAVE_PX || point.y < safe.top - LEAVE_PX || point.y > safe.bottom + LEAVE_PX;
		},
		state: (): RevealState => ({ ...state }),
		anchor: () => (home ? { lng: home.lng, lat: home.lat } : null),
	};
}

export type Reveal = ReturnType<typeof createReveal>;
