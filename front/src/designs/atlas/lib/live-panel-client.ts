/**
 * Client behaviour for the Atlas "Live now" strip.
 *
 * - One host is SSR-rendered at the top of the side panel. On phones it is moved (no overlay)
 *   into the active sheet tab: above the catalogue rail in Browse, top of the detail pane in
 *   Detail, hidden in Compare.
 * - Tiles are buttons; clicking one opens that reading's details with source, fetch time and
 *   the Open-Meteo / TomTom credits in flow below the tiles. Refresh preserves the open tile.
 * - Every five minutes the payload is re-fetched from `/api/atlas-live.json`, all ages are
 *   refreshed, and `atlas:live-data` is broadcast so the world vehicle layer follows the
 *   same reading. Failed refreshes keep the last payload; no diagnostics reach the page.
 */
import type { AtlasLiveData, LiveLocale } from "./live-types";
import { relativeTime } from "./live-model";
import { renderLivePanelHtml, renderPhoneSummaryText } from "./live-render";

const REFRESH_MS = 5 * 60 * 1000;
const AGE_TICK_MS = 30 * 1000;
const PHONE_MQ = "(max-width: 1023px)";

function parsePayload(text: string | null | undefined): AtlasLiveData | null {
	if (!text) return null;
	try {
		const parsed = JSON.parse(text) as AtlasLiveData;
		return parsed?.schema === "atlas-live-data/1" ? parsed : null;
	} catch {
		return null;
	}
}

export function initLivePanel(): void {
	const host = document.querySelector<HTMLElement>("[data-live-panel-host]");
	const payloadNode = document.querySelector<HTMLScriptElement>("[data-live-payload]");
	if (!host) return;
	const locale: LiveLocale = host.dataset.locale === "es" ? "es" : "en";
	let current: AtlasLiveData | null = parsePayload(payloadNode?.textContent);
	let openTile: string | null = null;
	let refreshing = false;

	const phoneMq = window.matchMedia(PHONE_MQ);

	function currentVariant(): "desktop" | "phone" {
		return phoneMq.matches ? "phone" : "desktop";
	}

	function ceRoot(): HTMLElement | null {
		return host?.closest<HTMLElement>(".ce") ?? document.querySelector<HTMLElement>(".ce");
	}

	function syncPlacement(): void {
		if (!host) return;
		const ce = ceRoot();
		if (!ce) return;
		const side = ce.querySelector<HTMLElement>(".ce__side");
		const subject = ce.querySelector<HTMLElement>(".ce__subject");
		if (!side) return;
		let target: HTMLElement = side;
		if (phoneMq.matches && ce.dataset.phoneTab === "browse" && subject) target = subject;
		if (target && host.parentElement !== target) target.insertBefore(host, target.firstChild);
	}

	function applyOpenState(root: HTMLElement): void {
		const details = root.querySelector<HTMLElement>("[data-live-details]");
		if (details) details.hidden = !openTile;
		for (const section of root.querySelectorAll<HTMLElement>("[data-live-detail]")) {
			section.hidden = section.dataset.liveDetail !== openTile;
		}
		for (const button of root.querySelectorAll<HTMLButtonElement>("[data-live-tile]")) {
			button.setAttribute("aria-expanded", button.dataset.liveTile === openTile ? "true" : "false");
		}
	}

	function updateAges(root: ParentNode = document): void {
		const nowMs = Date.now();
		for (const el of root.querySelectorAll<HTMLElement>("[data-live-age]")) {
			el.textContent = relativeTime(el.dataset.fetchedAt || null, locale, nowMs);
		}
	}

	function paint(): void {
		if (!current) return;
		const nowMs = Date.now();
		host!.innerHTML = renderLivePanelHtml(current, locale, currentVariant(), nowMs);
		host!.dataset.liveVariant = currentVariant();
		applyOpenState(host!);
		for (const summary of document.querySelectorAll<HTMLElement>("[data-live-phone-summary]")) {
			const text = renderPhoneSummaryText(current, locale);
			summary.textContent = text;
			summary.setAttribute("title", text);
		}
	}

	host.addEventListener("click", (event) => {
		const target = event.target as HTMLElement | null;
		const button = target?.closest<HTMLButtonElement>("[data-live-tile]");
		if (!button || !host.contains(button)) return;
		const key = button.dataset.liveTile ?? null;
		openTile = openTile === key ? null : key;
		applyOpenState(host);
	});

	syncPlacement();
	paint();

	phoneMq.addEventListener("change", () => {
		syncPlacement();
		paint();
	});
	window.addEventListener("resize", () => {
		syncPlacement();
	}, { passive: true });
	const ce = ceRoot();
	if (ce && typeof MutationObserver !== "undefined") {
		new MutationObserver(() => syncPlacement()).observe(ce, {
			attributes: true,
			attributeFilter: ["data-phone-tab", "data-selected", "data-surface", "data-snap", "data-sheet"],
		});
	}

	window.setInterval(() => {
		if (!document.hidden) updateAges(host);
	}, AGE_TICK_MS);

	async function refresh(): Promise<void> {
		if (refreshing || document.hidden) return;
		refreshing = true;
		try {
			const response = await fetch("/api/atlas-live.json", {
				headers: { accept: "application/json" },
				cache: "no-store",
			});
			if (!response.ok) return;
			const data = (await response.json()) as AtlasLiveData;
			if (!data || data.schema !== "atlas-live-data/1") return;
			current = data;
			if (payloadNode) payloadNode.textContent = JSON.stringify(data);
			paint();
			updateAges(document);
			window.dispatchEvent(new CustomEvent("atlas:live-data", { detail: data }));
		} catch {
			// Keep the last rendered payload and its state/fetch time.
		} finally {
			refreshing = false;
		}
	}

	window.setInterval(() => void refresh(), REFRESH_MS);
	document.addEventListener("visibilitychange", () => {
		if (!document.hidden) {
			updateAges(document);
			void refresh();
		}
	});
}
