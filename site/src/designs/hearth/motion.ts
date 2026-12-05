/**
 * Hearth's motion. Runs after first paint; the page is complete and readable without it.
 *
 * - The offerings deck: cards are sticky in CSS, so they already stack; here each card swings
 *   in with a little extra tilt and settles, and the card underneath shrinks and dims as the
 *   next one lands on it.
 * - The ribbon: its words travel along the curved band as the page scrolls.
 * - Headlines pop up word by word; hand-drawn underlines draw themselves; photos drift inside
 *   their arches; small cards rise in groups. Smooth scrolling (Lenis).
 * - With prefers-reduced-motion nothing moves (stickers stop spinning in CSS as well).
 */
import { gsapKit, reducedMotion, smoothScroll, splitWords } from "../_shared/motion-kit";

export default async function hearth() {
	if (reducedMotion()) return;
	const { gsap, ScrollTrigger } = await gsapKit();
	document.documentElement.classList.add("he-js");
	await smoothScroll(gsap, ScrollTrigger);
	const bounce = "back.out(1.7)";

	// ---------- Hero: the headline pops in, the underline draws, the photo breathes ----------
	const hero = document.querySelector<HTMLElement>("[data-he-hero], .he-phero");
	if (hero) {
		// The heading keeps its whole text for screen readers before its words are wrapped.
		const title = hero.querySelector<HTMLElement>("h1");
		if (title) title.setAttribute("aria-label", (title.textContent ?? "").replace(/\s+/g, " ").trim());
		const words = [...hero.querySelectorAll<HTMLElement>("[data-he-pop]")].flatMap((part) => {
			const target = part.querySelector<HTMLElement>(":scope > span") ?? part;
			return splitWords(target);
		});
		gsap.from(words, { yPercent: 110, rotate: () => gsap.utils.random(-8, 8), duration: 1, ease: bounce, stagger: 0.06, delay: 0.05 });
		const line = hero.querySelector<SVGPathElement>(".he-scribble path");
		if (line) gsap.fromTo(line, { strokeDashoffset: 1 }, { strokeDashoffset: 0, duration: 0.9, ease: "power2.inOut", delay: 0.55 + words.length * 0.06 });
		const img = hero.querySelector<HTMLElement>(".he-hero__img, .he-phero__img");
		if (img) gsap.fromTo(img, { scale: 1 }, { scale: 1.12, yPercent: 4, ease: "none", scrollTrigger: { trigger: hero, start: "top top", end: "bottom top", scrub: true } });
		const back = hero.querySelector<HTMLElement>(".he-hero__back");
		if (back) gsap.to(back, { rotate: 9, ease: "none", scrollTrigger: { trigger: hero, start: "top top", end: "bottom top", scrub: true } });
	}

	// ---------- Ribbon: words travel along the curve ----------
	for (const ribbon of document.querySelectorAll<HTMLElement>("[data-he-ribbon]")) {
		const textPath = ribbon.querySelector<SVGTextPathElement>("[data-he-ribbon-text]");
		const path = ribbon.querySelector<SVGPathElement>("path[id]");
		if (!textPath || !path) continue;
		const length = path.getTotalLength();
		const state = { offset: -0.02 * length };
		const apply = () => textPath.setAttribute("startOffset", state.offset.toFixed(1));
		gsap.to(state, { offset: -0.02 * length - 1100, ease: "none", onUpdate: apply, scrollTrigger: { trigger: ribbon, start: "top bottom", end: "bottom top", scrub: 0.6 } });
		for (const sticker of ribbon.querySelectorAll<HTMLElement>(".he-ribbon__sticker")) {
			gsap.fromTo(sticker, { y: 40 }, { y: -40, rotate: "+=40", ease: "none", scrollTrigger: { trigger: ribbon, start: "top bottom", end: "bottom top", scrub: true } });
		}
	}

	// ---------- The deck: cards swing in and settle; the one underneath sinks ----------
	for (const deck of document.querySelectorAll<HTMLElement>("[data-he-deck]")) {
		const items = [...deck.querySelectorAll<HTMLElement>(".he-deck__item")];
		items.forEach((item, index) => {
			const card = item.querySelector<HTMLElement>("[data-he-card]");
			if (!card) return;
			const tilt = parseFloat(getComputedStyle(item).getPropertyValue("--tilt")) || 0;
			gsap.set(card, { rotate: tilt });
			if (index > 0) {
				gsap.fromTo(card, { rotate: tilt + (tilt > 0 ? 7 : -7), y: 60 }, { rotate: tilt, y: 0, ease: "power2.out", scrollTrigger: { trigger: item, start: "top bottom", end: "top 35%", scrub: 0.5 } });
			}
			const next = items[index + 1];
			if (!next) return;
			const shade = card.querySelector<HTMLElement>(".he-card__shade");
			const sink = gsap.timeline({ scrollTrigger: { trigger: next, start: "top 90%", end: "top 15%", scrub: 0.5 } });
			sink.to(card, { scale: 0.9, ease: "none" }, 0);
			if (shade) sink.to(shade, { opacity: 0.28, ease: "none" }, 0);
			const img = card.querySelector<HTMLElement>(".he-card__img");
			if (img) gsap.fromTo(img, { scale: 1.15 }, { scale: 1, ease: "none", scrollTrigger: { trigger: item, start: "top bottom", end: "top 20%", scrub: true } });
		});
	}

	// ---------- Headlines pop up word by word ----------
	for (const element of document.querySelectorAll<HTMLElement>("[data-he-rise]")) {
		gsap.from(splitWords(element), { yPercent: 110, rotate: 4, duration: 0.9, ease: bounce, stagger: 0.05, scrollTrigger: { trigger: element, start: "top 88%" } });
	}

	// ---------- Underlines under signatures draw themselves ----------
	for (const line of document.querySelectorAll<SVGPathElement>(".he-signature .he-scribble path")) {
		gsap.fromTo(line, { strokeDashoffset: 1 }, { strokeDashoffset: 0, duration: 1, ease: "power2.inOut", scrollTrigger: { trigger: line.closest(".he-signature") ?? line, start: "top 90%" } });
	}

	// ---------- Small cards rise in, once each, and never stay hidden ----------
	// Only cards below the fold are hidden first: a deep link or a fast scroll still shows them,
	// and the timer is the belt to the ScrollTrigger's braces.
	const risers = gsap.utils.toArray<HTMLElement>("[data-he-rise-card]");
	const show = (batch: Element[]) => gsap.to(batch, { y: 0, opacity: 1, duration: 0.9, ease: "power3.out", stagger: 0.07, overwrite: true, clearProps: "transform" });
	if (risers.length) {
		const below = risers.filter((element) => element.getBoundingClientRect().top > innerHeight * 0.94);
		gsap.set(below, { y: 46, opacity: 0 });
		ScrollTrigger.batch(below, { start: "top 94%", once: true, onEnter: show });
		setTimeout(() => gsap.to(below, { y: 0, opacity: 1, duration: 0.6, ease: "power2.out", overwrite: "auto" }), 2600);
	}

	// ---------- Photos drift inside their arches; the round one floats ----------
	for (const frame of document.querySelectorAll<HTMLElement>("[data-he-drift]")) {
		const img = frame.querySelector<HTMLElement>("img");
		if (img) gsap.fromTo(img, { yPercent: -6, scale: 1.14 }, { yPercent: 6, scale: 1.14, ease: "none", scrollTrigger: { trigger: frame, start: "top bottom", end: "bottom top", scrub: true } });
	}
	for (const small of document.querySelectorAll<HTMLElement>("[data-he-float]")) {
		gsap.fromTo(small, { y: 60, rotate: -6 }, { y: -30, rotate: 4, ease: "none", scrollTrigger: { trigger: small.parentElement ?? small, start: "top bottom", end: "bottom top", scrub: true } });
	}

	// ---------- Banner sticker rolls with the scroll ----------
	for (const sticker of document.querySelectorAll<HTMLElement>(".he-banner__sticker, .he-visit__sticker")) {
		gsap.fromTo(sticker, { rotate: -30, scale: 0.7 }, { rotate: 12, scale: 1, ease: "back.out(2)", scrollTrigger: { trigger: sticker, start: "top 95%", end: "top 45%", scrub: 0.8 } });
	}

	addEventListener("load", () => ScrollTrigger.refresh(), { once: true });
	document.fonts?.ready.then(() => ScrollTrigger.refresh());
}
