/**
 * Shared tools for a design's motion.ts. Everything here runs after first paint and only
 * animates transform, opacity, clip-path and WebGL; content is complete without it.
 */
export const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
export const finePointer = () => matchMedia("(hover: hover) and (pointer: fine)").matches;

export async function gsapKit() {
	const [{ gsap }, { ScrollTrigger }] = await Promise.all([import("gsap"), import("gsap/ScrollTrigger")]);
	gsap.registerPlugin(ScrollTrigger);
	return { gsap, ScrollTrigger };
}

/** Lenis smooth scrolling, driven by GSAP's ticker so ScrollTrigger stays in step. */
export async function smoothScroll(gsap: typeof import("gsap").gsap, ScrollTrigger: typeof import("gsap/ScrollTrigger").ScrollTrigger) {
	const { default: Lenis } = await import("lenis");
	const lenis = new Lenis({ lerp: 0.09, wheelMultiplier: 1 });
	lenis.on("scroll", ScrollTrigger.update);
	gsap.ticker.add((time) => lenis.raf(time * 1000));
	gsap.ticker.lagSmoothing(0);
	return lenis;
}

/**
 * Wrap each word of an element in a mask, for line-by-line reveals. The element keeps its
 * text for screen readers (aria-label); the wrapped copy is hidden from them.
 */
export function splitWords(element: HTMLElement): HTMLElement[] {
	if (element.dataset.split) return [...element.querySelectorAll<HTMLElement>(".mk-word > span")];
	const text = element.textContent ?? "";
	element.setAttribute("aria-label", text.trim());
	element.dataset.split = "1";
	const words = text.split(/(\s+)/);
	element.innerHTML = "";
	const inner: HTMLElement[] = [];
	for (const word of words) {
		if (/^\s+$/.test(word)) {
			element.append(document.createTextNode(" "));
			continue;
		}
		if (!word) continue;
		const mask = document.createElement("span");
		mask.className = "mk-word";
		mask.setAttribute("aria-hidden", "true");
		mask.style.cssText = "display:inline-block;overflow:hidden;vertical-align:top;padding-block:0.08em;margin-block:-0.08em";
		const span = document.createElement("span");
		span.style.display = "inline-block";
		span.textContent = word;
		mask.append(span);
		element.append(mask);
		inner.push(span);
	}
	return inner;
}
