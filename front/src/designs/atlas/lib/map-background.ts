/**
 * The living background: the page is the interface, the map follows it.
 *
 * One controller owns the camera. It reads the section the reader is actually in
 * (`[data-context]`), then asks the map to travel there. Navigation is ordinary: the map
 * never owns the wheel, a gesture or a pin, so nothing waits for it. A section's own focus
 * is plain data, which keeps this identical on every route.
 *
 * A discovery selection (a neighbourhood or a property opened in place) is explicit and
 * wins over the scroll-derived context while the reader stays inside its city block. It is
 * the same camera owner either way: no second listener, no competing animation.
 */
type Focus = {
	center?: [number, number];
	bounds?: [[number, number], [number, number]];
	zoom?: number;
	pitch?: number;
	bearing?: number;
	duration?: number;
	padding?: { top: number; right: number; bottom: number; left: number };
	choreography?: boolean;
};

type Target = {
	section: HTMLElement;
	focus: Focus;
	scope: string[] | null;
	scopeTown: string | null;
	neighbourhood: string | null;
	selected: string | null;
	key: string;
};

type DiscoveryDetail = {
	section: HTMLElement;
	key: string;
	focus: Focus;
	scopeTown: string | null;
	neighbourhood: string | null;
	selected: string | null;
	duration?: number;
};
const READ_LINE = 0.44;
const ENTER_MARGIN = 24;
const LEAVE_MARGIN = 72;

function parse<T>(raw: string | undefined, fallback: T): T {
	if (!raw) return fallback;
	try {
		return JSON.parse(raw) as T;
	} catch {
		return fallback;
	}
}

export function initMapBackground() {
	const shell = document.querySelector<HTMLElement>("[data-map-background]");
	const root = shell?.querySelector<HTMLElement>("[data-map]");
	if (!shell || !root) return;
	const targets: Target[] = [...document.querySelectorAll<HTMLElement>("[data-context]")]
		.map((section) => ({
			section,
			focus: parse<Focus>(section.dataset.focus, {}),
			scope: parse<string[] | null>(section.dataset.scope, null),
			scopeTown: section.dataset.scopeTown ?? null,
			neighbourhood: section.dataset.scopeNeighbourhood ?? null,
			selected: section.dataset.selected ?? null,
			key: section.dataset.contextKey ?? section.id,
		}))
		.filter((target) => target.focus.center || target.focus.bounds);
	if (!targets.length) return;

	// A still is a complete background: no library, no tiles, no camera to explain.
	const reduced = matchMedia("(prefers-reduced-motion: reduce)");
	const saveData = Boolean((navigator as any).connection?.saveData);
	if (reduced.matches || saveData) return;

	let active = -1;
	// The last target actually sent. Scrolling re-resolves every frame; a camera request is
	// only made when the resolved target really changed.
	let lastKey = "";
	let explicit: { section: HTMLElement; key: string; detail: DiscoveryDetail } | null = null;
	// A programmatic scroll into the selected block must not be mistaken for leaving it.
	let holdUntil = 0;
	let started = false;
	let disposed = false;
	let frame = 0;

	const offsetTop = (element: HTMLElement) => element.getBoundingClientRect().top + window.scrollY;
	const send = (focus: Focus) => root.dispatchEvent(new CustomEvent("atlas:background-focus", { detail: focus }));
	const scope = (detail: { town: string | null; neighbourhood: string | null; selected: string | null; slugs?: string[] | null }) =>
		root.dispatchEvent(new CustomEvent("atlas:background-scope", { detail }));

	const padKey = (padding?: Focus["padding"]) =>
		padding ? `${padding.top},${padding.right},${padding.bottom},${padding.left}` : "";

	const apply = (index: number, travel: boolean) => {
		const target = targets[index];
		if (!target) return;
		active = index;
		const key = `${target.key}|${target.scopeTown ?? ""}|${target.neighbourhood ?? ""}|${target.selected ?? ""}|${padKey(target.focus.padding)}`;
		if (key === lastKey) return;
		lastKey = key;
		send({ ...target.focus, duration: travel ? (target.focus.duration ?? 900) : 0 });
		scope({ town: target.scopeTown, neighbourhood: target.neighbourhood, selected: target.selected, slugs: target.scope });
		shell.dataset.context = target.key;
	};

	const applyDiscovery = (detail: DiscoveryDetail) => {
		const index = targets.findIndex((target) => target.section === detail.section);
		if (index >= 0) active = index;
		holdUntil = performance.now() + 1200;
		const key = `${detail.key}|${detail.scopeTown ?? ""}|${detail.neighbourhood ?? ""}|${detail.selected ?? ""}|${padKey(detail.focus.padding)}`;
		if (key === lastKey) return;
		lastKey = key;
		send({ ...detail.focus, duration: detail.duration ?? detail.focus.duration ?? 900, choreography: true });
		scope({ town: detail.scopeTown, neighbourhood: detail.neighbourhood, selected: detail.selected });
		shell.dataset.context = detail.key;
	};

	const resolve = (first: boolean) => {
		if (!first && performance.now() < holdUntil) return;
		const line = window.scrollY + innerHeight * READ_LINE;
		let index = 0;
		for (let i = 0; i < targets.length; i += 1) {
			if (offsetTop(targets[i].section) <= line) index = i;
			else break;
		}
		if (!first && index !== active) {
			const activeTop = active >= 0 ? offsetTop(targets[active].section) : 0;
			const nextTop = offsetTop(targets[index].section);
			// A boundary is not a place to oscillate: the reader must be clearly past it.
			if (index > active && line < nextTop + ENTER_MARGIN) return;
			if (index < active && line > activeTop - LEAVE_MARGIN) return;
		}
		// An open selection owns the camera while its block is the block being read. Leaving
		// that block releases it; coming back restores ordinary scroll context.
		if (!first && explicit) {
			if (targets[index]?.section === explicit.section) return;
			const released = explicit.section;
			explicit = null;
			window.dispatchEvent(new CustomEvent("atlas:context-released", { detail: { section: released } }));
		}
		if (explicit) return;
		apply(index, !first);
	};

	const onScroll = () => {
		if (frame) return;
		frame = requestAnimationFrame(() => {
			frame = 0;
			resolve(false);
		});
	};
	const onResize = () => {
		if (explicit) return;
		resolve(true);
	};
	const onDiscovery = (event: Event) => {
		const detail = (event as CustomEvent<DiscoveryDetail | null>).detail;
		if (!detail) {
			explicit = null;
			lastKey = "";
			active = -1;
			resolve(false);
			return;
		}
		explicit = { section: detail.section, key: detail.key, detail };
		applyDiscovery(detail);
	};

	// A selection is recorded even while the background is still a still, so the first frame
	// the map draws is the place the reader chose.
	window.addEventListener("atlas:discovery", onDiscovery);

	const start = async () => {
		if (started || disposed) return;
		started = true;
		window.removeEventListener("scroll", engage);
		window.removeEventListener("pointerdown", engage);
		window.removeEventListener("keydown", engage);
		try {
			const { activateMap } = await import("./map-client");
			await activateMap(root);
			if (disposed) return;
			active = -1;
			lastKey = "";
			resolve(true);
			window.addEventListener("scroll", onScroll, { passive: true });
			window.addEventListener("resize", onResize, { passive: true });
			// A selection made while the map was still a still frames the place it names now
			// that there is a camera to move.
			if (explicit) applyDiscovery(explicit.detail);
			// The page can now measure itself against a real canvas; the discovery controller
			// re-frames the current selection with the ground it actually has.
			window.dispatchEvent(new CustomEvent("atlas:map-ready"));
		} catch {
			// The still is the background; the page is unchanged.
		}
	};
	// Engagement, not page load: a reader who never scrolls downloads no map.
	const engage = () => void start();

	window.addEventListener("scroll", engage, { passive: true });
	window.addEventListener("pointerdown", engage, { passive: true });
	window.addEventListener("keydown", engage);
	// A phone browses inside the stage's own feed: that scroll is engagement too.
	window.addEventListener("atlas:engage", engage);
	if (window.scrollY > 4) void start();

	const cleanup = () => {
		disposed = true;
		window.removeEventListener("scroll", engage);
		window.removeEventListener("pointerdown", engage);
		window.removeEventListener("keydown", engage);
		window.removeEventListener("scroll", onScroll);
		window.removeEventListener("resize", onResize);
		window.removeEventListener("atlas:discovery", onDiscovery);
		window.removeEventListener("atlas:engage", engage);
		reduced.removeEventListener("change", onPreference);
		if (frame) cancelAnimationFrame(frame);
	};
	document.addEventListener("astro:before-swap", cleanup, { once: true });
	// A live preference change to reduced motion drops back to the still, not a jump.
	const onPreference = () => {
		if (!reduced.matches) return;
		cleanup();
		root.classList.remove("is-live");
	};
	reduced.addEventListener("change", onPreference);
}
