/**
 * The city workspace's controller.
 *
 * The page arrives server-rendered and complete: every home, every price, the place and the
 * market. JavaScript does one thing — it lets a reader move the selection, the record and the
 * camera without a page load. A link still works on its own, so the page is usable without
 * any of this.
 *
 * The camera has one owner: this controller decides when the map moves and the map module
 * performs it. Passive re-renders never move the map.
 */
type NearbyRow = { label: string; name: string | null; category: string; distance: string };
type Card = {
	slug: string;
	name: string;
	hood: string | null;
	town: string;
	price: string;
	state: string;
	stateNote: string;
	lng: number | null;
	lat: number | null;
	href: string;
	developer: string | null;
	perSqm: string | null;
	secondary: string | null;
	facts: { label: string; value: string }[];
	nearby: NearbyRow[];
};
type Bootstrap = {
	locale: "en" | "es";
	city: string;
	hood: string | null;
	homeHref: string;
	selected: string | null;
	cards: Card[];
	bounds: [[number, number], [number, number]] | null;
	center: [number, number] | null;
	strings: {
		nearby: string;
		noNearby: string;
		nearbyLimit: string;
		straightLine: string;
		statusUnknown: string;
		noHood: string;
		noPin: string;
		aroundNote: string;
		openListing: string;
		compare: string;
		compareAdd: string;
		compareRemove: string;
		compareFull: string;
		compareEmpty: string;
		close: string;
		homes: string;
	};
};

const COORDS = (card: Card) =>
	card.lng === null || card.lat === null ? null : `${Math.abs(card.lat).toFixed(3)}°N · ${Math.abs(card.lng).toFixed(3)}°W`;

export function initWorkspace() {
	const root = document.querySelector<HTMLElement>("[data-workspace]");
	const raw = document.querySelector("[data-workspace-data]")?.textContent;
	if (!root || !raw) return;
	let data: Bootstrap;
	try {
		data = JSON.parse(raw);
	} catch {
		return;
	}
	const cards = new Map(data.cards.map((card) => [card.slug, card]));
	const map = root.querySelector<HTMLElement>("[data-map]");
	const stage = root.querySelector<HTMLElement>("[data-stage]");
	const rail = root.querySelector<HTMLElement>(".cw__rail");
	const context = root.querySelector<HTMLElement>("[data-context]");
	const rows = [...root.querySelectorAll<HTMLElement>("[data-row]")];
	const live = root.querySelector<HTMLElement>("[data-live]");
	let selected = root.dataset.dev || data.selected || null;
	let compare: string[] = [];
	const phone = () => matchMedia("(max-width: 1023px)").matches;
	const es = data.locale === "es";

	root.classList.add("is-enhanced");

	/* ---------- the map ---------- */

	let mapLive = false;

	/**
	 * The ground the panels leave free. Both columns are translucent overlays now, so the map
	 * has to know where they actually are: a selected home centred under a column is not on
	 * screen. Measured from the live rectangles on load, resize and sheet open/close, never
	 * from a guess at the panel widths.
	 */
	const measure = () => {
		if (!stage) return null;
		const stageRect = stage.getBoundingClientRect();
		let pad: { top: number; right: number; bottom: number; left: number };
		if (phone()) {
			const sheet = context?.classList.contains("is-open") ? context.offsetHeight : 0;
			const sheetTop = window.innerHeight - sheet;
			const visible = Math.max(120, Math.min(stageRect.height - 10, sheetTop - stageRect.top));
			pad = { top: 46, right: 12, bottom: Math.max(14, Math.round(stageRect.height - visible) + 10), left: 12 };
			root.style.setProperty("--cw-safe-left", "10px");
			root.style.setProperty("--cw-safe-right", "10px");
			root.style.setProperty("--cw-band-lift", `${Math.max(0, Math.round(stageRect.height - visible))}px`);
		} else {
			const left = rail ? Math.round(rail.getBoundingClientRect().right - stageRect.left + 18) : 72;
			const right = context ? Math.round(stageRect.right - context.getBoundingClientRect().left + 18) : 72;
			pad = { top: 56, right, bottom: 64, left };
			root.style.setProperty("--cw-safe-left", `${left}px`);
			root.style.setProperty("--cw-safe-right", `${right}px`);
			root.style.setProperty("--cw-band-lift", "0px");
		}
		map?.dispatchEvent(new CustomEvent("atlas:workspace-padding", { detail: { padding: pad } }));
		return pad;
	};
	let measureFrame = 0;
	const scheduleMeasure = () => {
		if (measureFrame) return;
		measureFrame = requestAnimationFrame(() => {
			measureFrame = 0;
			measure();
		});
	};
	window.addEventListener("resize", scheduleMeasure);
	if (typeof ResizeObserver !== "undefined" && stage) {
		// The band changes height with browser chrome and orientation; a column does not move.
		new ResizeObserver(scheduleMeasure).observe(stage);
	}

	// A close, tilted look at the home being read. The map module performs it; this decides it.
	const settled = () => ({
		zoom: phone() ? 14.4 : 15.4,
		pitch: phone() ? 40 : 54,
		bearing: 0,
		duration: 900,
	});
	const cameraFor = (card: Card) => ({ center: [card.lng, card.lat], ...settled() });
	const pushSelection = (options: { camera?: boolean } = {}) => {
		const detail: any = { selected };
		const card = selected ? cards.get(selected) : null;
		if (options.camera && card && card.lng !== null && card.lat !== null) detail.camera = cameraFor(card);
		map?.dispatchEvent(new CustomEvent("atlas:workspace-select", { detail, bubbles: false }));
	};
	const frameCity = (overview = true) => {
		map?.dispatchEvent(
			new CustomEvent("atlas:workspace-frame", {
				detail: data.bounds
					? { bounds: data.bounds, maxZoom: 12.4, pitch: phone() ? 38 : 44, duration: 780 }
					: { center: data.center, zoom: 12.2, pitch: phone() ? 36 : 44, duration: overview ? 780 : 0 },
				bubbles: false,
			}),
		);
	};

	// The camera says where the selection ended up; the button that brings it back appears
	// only when it is genuinely out of the free ground.
	const recenter = root.querySelector<HTMLButtonElement>("[data-recenter]");
	map?.addEventListener("atlas:workspace-framed", (event: any) => {
		if (!recenter) return;
		const card = selected ? cards.get(selected) : null;
		recenter.hidden = !(event.detail && event.detail.inside === false && card && card.lng !== null);
	});
	root.querySelector("[data-overview]")?.addEventListener("click", () => {
		if (recenter) recenter.hidden = true;
		frameCity();
	});
	recenter?.addEventListener("click", () => {
		pushSelection({ camera: true });
	});

	/* ---------- the record ---------- */

	const paneHome = root.querySelector<HTMLElement>('[data-pane="home"]');
	const aroundList = root.querySelector<HTMLElement>("[data-around]");
	const aroundNote = root.querySelector<HTMLElement>("[data-around-note]");
	const subject = root.querySelector<HTMLElement>("[data-subject]");

	const el = (tag: string, className?: string, text?: string) => {
		const node = document.createElement(tag);
		if (className) node.className = className;
		if (text !== undefined) node.textContent = text;
		return node;
	};

	const renderAround = (card: Card) => {
		if (!aroundList || !aroundNote) return;
		aroundList.replaceChildren();
		if (card.nearby.length === 0) {
			aroundNote.textContent = data.strings.noNearby;
			return;
		}
		for (const poi of card.nearby) {
			const item = el("li");
			item.append(el("span", "cw__around-name", poi.name ?? poi.category));
			item.append(el("span", "cw__around-dist cw__num", poi.distance));
			aroundList.append(item);
		}
		aroundNote.textContent = `${data.strings.nearbyLimit} · ${data.strings.straightLine}`;
	};

	const renderSubject = (card: Card) => {
		if (!subject) return;
		subject.replaceChildren();
		const where = el("p", "cw__subject-where", card.hood ?? data.strings.noHood);
		const name = el("h2", "cw__subject-name", card.name);
		const priceRow = el("div", "cw__subject-price");
		priceRow.append(el("strong", "cw__num", card.price));
		if (card.stateNote) priceRow.append(el("span", "cw__subject-state", card.stateNote));
		subject.append(where, name, priceRow);
		if (card.secondary) subject.append(el("p", "cw__subject-source", card.secondary));
		const actions = el("div", "cw__actions");
		const open = el("a", "cw__action cw__action--solid", es ? "Abrir listado ↗" : "Open listing ↗") as HTMLAnchorElement;
		open.href = card.href;
		const compareButton = el("button", "cw__action", data.strings.compareAdd) as HTMLButtonElement;
		compareButton.type = "button";
		compareButton.dataset.compareAdd = card.slug;
		compareButton.setAttribute("aria-pressed", compare.includes(card.slug) ? "true" : "false");
		actions.append(open, compareButton);
		subject.append(actions);

		const facts = subject.closest(".cw__context-scroll")?.querySelector<HTMLElement>("[data-facts]");
		if (facts) {
			facts.replaceChildren();
			for (const fact of card.facts) {
				const row = el("div");
				row.append(el("dt", undefined, fact.label), el("dd", undefined, fact.value));
				facts.append(row);
			}
			const developer = el("div");
			developer.append(el("dt", undefined, es ? "Desarrollador" : "Developer"), el("dd", undefined, card.developer ?? (es ? "No publicado" : "Not published")));
			facts.append(developer);
			if (card.perSqm) {
				const row = el("div");
				row.append(el("dt", undefined, es ? "Precio por m²" : "Price per m²"), el("dd", "cw__num", card.perSqm));
				facts.append(row);
			}
		}

		// The photograph: the row already carries the image, so the record reuses that element.
		const hero = context?.querySelector<HTMLElement>("[data-hero]");
		const rowImage = root.querySelector<HTMLImageElement>(`[data-row][data-slug="${cssEscape(card.slug)}"] img`);
		if (hero && rowImage) {
			const figure = hero.cloneNode(false) as HTMLElement;
			const image = rowImage.cloneNode(true) as HTMLImageElement;
			image.sizes = "(max-width: 1023px) 100vw, 372px";
			image.removeAttribute("loading");
			figure.append(image);
			const caption = el("figcaption", "cw__hero-cap");
			caption.append(el("span", undefined, card.town));
			caption.append(el("span", "cw__num", COORDS(card) ?? data.strings.noPin));
			figure.append(caption);
			hero.replaceWith(figure);
		}
	};

	const cssEscape = (value: string) => (window.CSS?.escape ? CSS.escape(value) : value.replace(/"/g, '\\"'));

	/* ---------- selection ---------- */

	const urlFor = (slug: string) => {
		const url = new URL(window.location.href);
		if (data.city) url.searchParams.set("city", data.city);
		if (data.hood) url.searchParams.set("hood", data.hood);
		url.searchParams.set("dev", slug);
		return `${url.pathname}?${url.searchParams.toString()}`;
	};

	const select = (slug: string, options: { camera?: boolean; history?: "push" | "replace" | null } = {}) => {
		const card = cards.get(slug);
		if (!card) return;
		selected = slug;
		root.dataset.dev = slug;
		for (const row of rows) {
			const isSelected = row.dataset.slug === slug;
			row.classList.toggle("is-selected", isSelected);
			const link = row.querySelector<HTMLAnchorElement>("[data-row-link]");
			if (link) {
				if (isSelected) link.setAttribute("aria-current", "true");
				else link.removeAttribute("aria-current");
			}
		}
		renderSubject(card);
		renderAround(card);
		const rail = root.querySelector<HTMLElement>(".cw__rail-scroll");
		const row = root.querySelector<HTMLElement>(`[data-row][data-slug="${cssEscape(slug)}"]`);
		if (rail && row && !phone()) {
			const railRect = rail.getBoundingClientRect();
			const rowRect = row.getBoundingClientRect();
			const top = rowRect.top - railRect.top + rail.scrollTop;
			const bottom = top + rowRect.height;
			if (top < rail.scrollTop + 40) rail.scrollTo({ top: top - 40, behavior: "smooth" });
			else if (bottom > rail.scrollTop + rail.clientHeight - 8) rail.scrollTo({ top: bottom - rail.clientHeight + 8, behavior: "smooth" });
		}
		if (options.history === "push") history.pushState({ dev: slug }, "", urlFor(slug));
		else if (options.history === "replace") history.replaceState(history.state ?? {}, "", urlFor(slug));
		// The sheet changes the free ground on a phone, so it opens before the safe area is
		// measured and the camera is asked to move.
		if (phone()) {
			openSheet();
			measure();
		}
		if (mapLive) pushSelection({ camera: options.camera });
		renderTray();
		const stageScope = root.querySelector<HTMLElement>("[data-stage-scope]");
		if (stageScope) stageScope.textContent = card.hood ?? card.town;
		if (live) live.textContent = `${card.name} · ${card.price}`;
	};

	/* ---------- the sheet (phones) ---------- */

	const openSheet = () => {
		if (!context || !phone()) return;
		context.classList.add("is-open");
		root.classList.add("is-sheet");
		const close = context.querySelector<HTMLButtonElement>("[data-sheet-close]");
		close?.focus({ preventScroll: true });
	};
	const closeSheet = () => {
		if (!context) return;
		context.classList.remove("is-open");
		root.classList.remove("is-sheet");
		// The band is whole again; the camera keeps its position, the safe area grows back.
		measure();
	};
	root.querySelector("[data-sheet-close]")?.addEventListener("click", closeSheet);
	document.addEventListener("keydown", (event) => {
		if (event.key === "Escape" && root.classList.contains("is-sheet")) closeSheet();
	});

	/* ---------- rows ---------- */

	for (const row of rows) {
		const link = row.querySelector<HTMLAnchorElement>("[data-row-link]");
		link?.addEventListener("click", (event) => {
			if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
			event.preventDefault();
			select(row.dataset.slug!, { camera: true, history: "push" });
		});
		link?.addEventListener("focus", () => {
			// Keyboard focus previews the record without moving the camera.
			if (row.dataset.slug && row.dataset.slug !== selected) {
				const card = cards.get(row.dataset.slug);
				if (card) renderSubject(card);
			}
		});
	}

	/* ---------- tabs ---------- */

	const tabs = [...root.querySelectorAll<HTMLButtonElement>("[data-tab]")];
	const panes = [...root.querySelectorAll<HTMLElement>("[data-pane]")];
	const activate = (key: string, focus = false) => {
		for (const tab of tabs) {
			const on = tab.dataset.tab === key;
			tab.setAttribute("aria-selected", on ? "true" : "false");
			tab.tabIndex = on ? 0 : -1;
			if (on && focus) tab.focus();
		}
		for (const pane of panes) pane.hidden = pane.dataset.pane !== key;
	};
	for (const tab of tabs) {
		tab.addEventListener("click", () => activate(tab.dataset.tab!));
		tab.addEventListener("keydown", (event) => {
			if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
			const index = tabs.indexOf(tab);
			const next = tabs[(index + (event.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length];
			activate(next.dataset.tab!, true);
		});
	}
	activate("home");

	/* ---------- comparison ---------- */

	const tray = root.querySelector<HTMLElement>("[data-tray]");
	const trayList = root.querySelector<HTMLElement>("[data-tray-list]");
	const trayCount = root.querySelector<HTMLElement>("[data-tray-count]");
	const dialog = root.querySelector<HTMLDialogElement>("[data-compare-dialog]");
	const compareBody = root.querySelector<HTMLElement>("[data-compare-body]");

	const renderTray = () => {
		if (!tray || !trayList || !trayCount) return;
		tray.hidden = compare.length === 0;
		trayCount.textContent = String(compare.length);
		trayList.replaceChildren();
		for (const slug of compare) {
			const card = cards.get(slug);
			if (!card) continue;
			const chip = el("span", "cw__tray-chip");
			chip.append(el("span", undefined, card.name));
			const remove = el("button", "cw__tray-remove") as HTMLButtonElement;
			remove.type = "button";
			remove.setAttribute("aria-label", `${data.strings.compareRemove} · ${card.name}`);
			remove.textContent = "×";
			remove.addEventListener("click", () => toggleCompare(slug));
			chip.append(remove);
			trayList.append(chip);
		}
		for (const button of root.querySelectorAll<HTMLButtonElement>("[data-compare-add]")) {
			const on = compare.includes(button.dataset.compareAdd!);
			button.setAttribute("aria-pressed", on ? "true" : "false");
			// The row's small button is a symbol; the record's is a named action.
			if (button.classList.contains("cw__row-compare")) button.textContent = on ? "−" : "+";
		}
	};

	const toggleCompare = (slug: string) => {
		const index = compare.indexOf(slug);
		if (index >= 0) compare.splice(index, 1);
		else if (compare.length >= 3) {
			if (live) live.textContent = data.strings.compareFull;
			return;
		} else compare.push(slug);
		renderTray();
	};

	// The buttons live in rows and in the record's header, and the record is re-rendered on
	// every selection: one delegated listener keeps them all working.
	root.addEventListener("click", (event) => {
		const button = (event.target as HTMLElement | null)?.closest<HTMLButtonElement>("[data-compare-add]");
		if (!button) return;
		event.preventDefault();
		toggleCompare(button.dataset.compareAdd!);
	});

	const renderCompare = () => {
		if (!compareBody) return;
		compareBody.replaceChildren();
		if (compare.length === 0) {
			compareBody.append(el("p", "cw__note", data.strings.compareEmpty));
			return;
		}
		const table = el("table", "cw__compare-table");
		const head = el("thead");
		const headRow = el("tr");
		headRow.append(el("th", undefined, ""));
		for (const slug of compare) headRow.append(el("th", undefined, cards.get(slug)?.name ?? slug));
		head.append(headRow);
		table.append(head);
		const body = el("tbody");
		const rowsFor: [string, (card: Card) => string | null][] = [
			[es ? "Colonia" : "Neighbourhood", (card) => card.hood ?? data.strings.noHood],
			[es ? "Precio" : "Price", (card) => card.price],
			[es ? "Estado" : "Price state", (card) => card.stateNote || (es ? "Vigente" : "Current")],
			[es ? "Superficie" : "Size", (card) => card.facts.find((fact) => fact.label === (es ? "Superficie" : "Size"))?.value ?? null],
			[es ? "Recámaras" : "Bedrooms", (card) => card.facts.find((fact) => fact.label === (es ? "Recámaras" : "Bedrooms"))?.value ?? null],
			[es ? "Entrega" : "Delivery", (card) => card.facts.find((fact) => fact.label === (es ? "Entrega" : "Delivery"))?.value ?? null],
			[es ? "Desarrollador" : "Developer", (card) => card.developer],
			[es ? "Precio por m²" : "Price per m²", (card) => card.perSqm],
		];
		for (const [label, read] of rowsFor) {
			const row = el("tr");
			row.append(el("th", undefined, label));
			for (const slug of compare) {
				const card = cards.get(slug);
				row.append(el("td", "cw__num", (card && read(card)) || "—"));
			}
			body.append(row);
		}
		table.append(body);
		compareBody.append(table);
	};

	root.querySelector("[data-tray-open]")?.addEventListener("click", () => {
		renderCompare();
		dialog?.showModal();
	});
	root.querySelector("[data-compare-close]")?.addEventListener("click", () => dialog?.close());
	dialog?.addEventListener("click", (event) => {
		if (event.target === dialog) dialog.close();
	});

	/* ---------- history ---------- */

	window.addEventListener("popstate", () => {
		const params = new URLSearchParams(window.location.search);
		const slug = params.get("dev");
		if (slug && cards.has(slug) && slug !== selected) select(slug, { camera: true, history: null });
	});

	/* ---------- boot ---------- */

	import("./map-client").then(({ activateMap }) => {
		if (!map) return;
		map.addEventListener("atlas:map-live", () => {
			mapLive = true;
			// The screen opens on the city: the selected home is marked, not framed. Clicking a
			// home is what moves the camera, so the first view stays an overview.
			measure();
			pushSelection();
			frameCity();
		});
		activateMap(map).catch(() => {
			// The still and the record stay; the page is usable without the live map.
			map.classList.add("is-still-only");
		});
	});

	if (selected) history.replaceState(history.state ?? {}, "", urlFor(selected));
	renderTray();
}
