/**
 * Atlas' motion. Runs after first paint; the page is complete without it.
 *
 * The map is the signature: it initialises here (after paint, when it is near the viewport)
 * and its first paint is the canvas the page already drew. Everything else is a quiet
 * rise-and-fade on the sections; nothing is hidden by CSS waiting for this file, and with
 * reduced motion nothing moves.
 */
import { reducedMotion, smoothScroll, gsapKit } from "../_shared/motion-kit";
import { initMaps } from "./lib/map-client";

export default async function atlas() {
	// The map is content, not decoration: it loads under reduced motion too.
	initMaps();
	if (reducedMotion()) return;

	const { gsap, ScrollTrigger } = await gsapKit();
	document.documentElement.classList.add("ca-js");
	await smoothScroll(gsap, ScrollTrigger);

	const hero = document.querySelector<HTMLElement>(".ca-hero__media img");
	if (hero) gsap.fromTo(hero, { scale: 1.05 }, { scale: 1, duration: 1.8, ease: "expo.out" });

	const reveals = gsap.utils.toArray<HTMLElement>(
		[
			".ca-section .ca-head-row",
			".ca-stats .ca-stat",
			".ca-market__col",
			".ca-wire .ca-signal",
			".ca-tiles > *",
			".ca-list > .ca-row",
			".ca-town-head__top",
			".ca-histogram",
			".ca-facts .ca-fact",
			".ca-method__block",
			".ca-detail-body > *",
			".ca-404 > *",
		].join(","),
	);
	for (const element of reveals) {
		gsap.from(element, {
			opacity: 0,
			y: 22,
			duration: 0.9,
			ease: "expo.out",
			scrollTrigger: { trigger: element, start: "top 92%", once: true },
		});
	}

	ScrollTrigger.refresh();
}
