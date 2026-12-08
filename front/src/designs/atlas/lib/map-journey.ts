import { gsap } from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";

/** One map, one scroll playhead. No timed tour, smooth-scroll hijack or idle camera loop. */
export function initMapJourney() {
	const journey = document.querySelector<HTMLElement>("[data-map-journey]");
	const root = journey?.querySelector<HTMLElement>("[data-map]");
	if (!journey || !root) return;
	const reduced = matchMedia("(prefers-reduced-motion: reduce)");
	const saveData = Boolean((navigator as any).connection?.saveData);
	if (reduced.matches || saveData) return; // The image and ordinary destination links remain.
	const stops = [...journey.querySelectorAll<HTMLElement>("[data-journey-stop]")];
	const camera = (stop: HTMLElement) => {
		const [lng, lat] = JSON.parse(stop.dataset.center!);
		return { lng, lat, zoom: Number(stop.dataset.zoom), pitch: Number(stop.dataset.pitch), bearing: Number(stop.dataset.bearing) };
	};
	let free = false;
	let started = false;
	let dispose = () => {};
	const button = journey.querySelector<HTMLButtonElement>("[data-journey-explore]")!;
	const send = (state: ReturnType<typeof camera>) => {
		if (!free) root.dispatchEvent(new CustomEvent("atlas:journey-camera", { detail: { center: [state.lng, state.lat], zoom: state.zoom, pitch: state.pitch, bearing: state.bearing } }));
	};
	const start = async () => {
		if (started || window.scrollY < 8) return;
		started = true;
		window.removeEventListener("scroll", start);
		try {
			const { activateMap } = await import("./map-client");
			await activateMap(root);
			if (!journey.isConnected || reduced.matches) return;
			gsap.registerPlugin(ScrollTrigger);
			const state = camera(stops[0]);
			const timeline = gsap.timeline({ paused: true, onUpdate: () => send(state) });
			for (const stop of stops.slice(1)) timeline.to(state, { ...camera(stop), duration: 1, ease: "none" });
			const trigger = ScrollTrigger.create({
				trigger: journey, start: "top top", end: () => `+=${Math.max(1, stops[stops.length - 1].offsetTop)}`,
				animation: timeline, scrub: 0.45, invalidateOnRefresh: true,
			});
			journey.classList.add("is-guided");
			journey.querySelector<HTMLElement>("[data-journey-controls]")!.hidden = false;
			timeline.progress(trigger.progress);
			send(state);
			const toggle = () => {
				free = !free;
				journey.classList.toggle("is-exploring", free);
				button.textContent = free ? button.dataset.resumeLabel! : button.dataset.exploreLabel!;
				button.setAttribute("aria-pressed", String(free));
				root.dispatchEvent(new CustomEvent("atlas:journey-interactive", { detail: free }));
				if (!free) send(state);
			};
			button.addEventListener("click", toggle);
			dispose = () => { trigger.kill(); timeline.kill(); button.removeEventListener("click", toggle); };
			const refresh = () => ScrollTrigger.refresh();
			document.fonts.ready.then(refresh);
		} catch {
			// Keep the still and links; don't strand the visitor behind a loading state.
		}
	};
	window.addEventListener("scroll", start, { passive: true });
	void start(); // Also restore a deep-linked/back-navigation scroll position.
	const cleanup = () => { window.removeEventListener("scroll", start); dispose(); };
	document.addEventListener("astro:before-swap", cleanup, { once: true });
	reduced.addEventListener("change", () => {
		cleanup();
		journey.classList.remove("is-guided", "is-exploring");
		journey.querySelector<HTMLElement>("[data-journey-controls]")!.hidden = true;
		root.classList.remove("is-live");
		root.dispatchEvent(new CustomEvent("atlas:journey-interactive", { detail: false }));
	}, { once: true });
}
