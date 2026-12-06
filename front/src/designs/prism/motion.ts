/**
 * Prism's motion. Runs after first paint; the page is complete without it.
 *
 * - Light field: a raw-WebGL flowing gradient behind each hero, bent by the pointer, pushed
 *   by the scroll, paused off screen (field.ts). Without WebGL the CSS gradient stays.
 * - Headlines resolve with a text scramble that never changes their size (the real glyph
 *   keeps the space; a scrambled one is drawn over it). The <h1> scrambles once after load,
 *   the others when they come into view.
 * - Process: on large screens the section holds still and the steps advance along a
 *   glowing line; on phones the line fills as the list scrolls by.
 * - Cards rise in, glass cards light up under the cursor, facts count up.
 * - Smooth scrolling (Lenis). With prefers-reduced-motion nothing moves.
 */
import { finePointer, gsapKit, reducedMotion, smoothScroll } from "../_shared/motion-kit";
import { lightField } from "./field";

const GLYPHS = "ABCDEFGHJKLMNPQRSTUVWXYZ0123456789#%&*+=/<>[]{}";

/** Split a plain-text heading into words of letters; screen readers keep one clean copy. */
function prepare(element: HTMLElement): HTMLElement[] {
	if (element.dataset.prSplit) return [...element.querySelectorAll<HTMLElement>(".pr-ch")];
	const text = (element.textContent ?? "").trim();
	element.dataset.prSplit = "1";
	element.textContent = "";
	const reader = document.createElement("span");
	reader.className = "pr-sr";
	reader.textContent = text;
	const visual = document.createElement("span");
	visual.setAttribute("aria-hidden", "true");
	const letters: HTMLElement[] = [];
	text.split(/(\s+)/).forEach((word) => {
		if (!word) return;
		if (/^\s+$/.test(word)) {
			visual.append(document.createTextNode(" "));
			return;
		}
		const box = document.createElement("span");
		box.className = "pr-word";
		for (const char of word) {
			const letter = document.createElement("span");
			letter.className = "pr-ch";
			letter.textContent = char;
			box.append(letter);
			letters.push(letter);
		}
		visual.append(box);
	});
	element.append(reader, visual);
	return letters;
}

function scramble(element: HTMLElement, duration = 1100) {
	const letters = prepare(element);
	if (!letters.length) return;
	const random = () => GLYPHS[Math.floor(Math.random() * GLYPHS.length)]!;
	const spread = Math.min(duration * 0.75, letters.length * 28);
	const ends = letters.map((_, index) => 260 + (index / letters.length) * spread + Math.random() * 220);
	letters.forEach((letter) => {
		letter.classList.add("is-scr");
		letter.dataset.s = random();
	});
	const begin = performance.now();
	let last = 0;
	const tick = (now: number) => {
		const elapsed = now - begin;
		const refresh = now - last > 55;
		if (refresh) last = now;
		let pending = 0;
		letters.forEach((letter, index) => {
			if (!letter.classList.contains("is-scr")) return;
			if (elapsed >= ends[index]!) letter.classList.remove("is-scr");
			else {
				pending++;
				if (refresh) letter.dataset.s = random();
			}
		});
		if (pending) requestAnimationFrame(tick);
	};
	requestAnimationFrame(tick);
}

export default async function prism() {
	if (reducedMotion()) return;
	const { gsap, ScrollTrigger } = await gsapKit();
	document.documentElement.classList.add("pr-js");
	await smoothScroll(gsap, ScrollTrigger);
	const ease = "expo.out";

	// ---------- Light field behind each hero ----------
	document.querySelectorAll<HTMLElement>("[data-pr-field]").forEach((field) => {
		const page = field.closest(".pr-hero--page");
		lightField(field, { power: page ? 0.8 : 1 });
	});
	// The hero copy drifts up and dims as it scrolls away.
	for (const hero of document.querySelectorAll<HTMLElement>("[data-pr-hero]")) {
		const inner = hero.querySelector<HTMLElement>(".pr-hero__inner");
		if (!inner) continue;
		gsap.to(inner, { yPercent: -12, opacity: 0.25, ease: "none", scrollTrigger: { trigger: hero, start: "top top", end: "bottom top", scrub: true } });
	}

	// ---------- Headlines resolve ----------
	for (const heading of document.querySelectorAll<HTMLElement>('[data-pr-scramble="load"]')) scramble(heading, 1300);
	const later = [...document.querySelectorAll<HTMLElement>('[data-pr-scramble]:not([data-pr-scramble="load"])')];
	if (later.length) {
		const watch = new IntersectionObserver(
			(entries) => {
				for (const entry of entries) {
					if (!entry.isIntersecting) continue;
					watch.unobserve(entry.target);
					scramble(entry.target as HTMLElement);
				}
			},
			{ rootMargin: "0px 0px -18% 0px" },
		);
		later.forEach((heading) => {
			prepare(heading);
			watch.observe(heading);
		});
	}

	// ---------- Cards and rows rise in, in groups ----------
	const risers = gsap.utils.toArray<HTMLElement>("[data-pr-rise]");
	gsap.set(risers, { y: 56, opacity: 0 });
	ScrollTrigger.batch(risers, { start: "top 92%", onEnter: (batch) => gsap.to(batch, { y: 0, opacity: 1, duration: 1.3, ease, stagger: 0.08, overwrite: true }) });

	// ---------- Photo drifts inside its frame ----------
	for (const img of document.querySelectorAll<HTMLElement>("[data-pr-parallax]")) {
		gsap.fromTo(img, { yPercent: -5 }, { yPercent: 5, ease: "none", scrollTrigger: { trigger: img.parentElement ?? img, start: "top bottom", end: "bottom top", scrub: true } });
	}

	// ---------- Facts count up ----------
	for (const counter of document.querySelectorAll<HTMLElement>("[data-pr-count]")) {
		const raw = (counter.textContent ?? "").trim();
		if (!/^\d+([.,]\d+)?$/.test(raw)) continue;
		const decimals = raw.includes(".") || raw.includes(",") ? raw.split(/[.,]/)[1]!.length : 0;
		const end = Number(raw.replace(",", "."));
		const state = { value: 0 };
		ScrollTrigger.create({
			trigger: counter,
			start: "top 90%",
			once: true,
			onEnter: () =>
				gsap.to(state, {
					value: end,
					duration: 1.8,
					ease: "power3.out",
					onUpdate: () => (counter.textContent = state.value.toFixed(decimals).replace(".", raw.includes(",") ? "," : ".")),
				}),
		});
		counter.textContent = (0).toFixed(decimals);
	}

	// ---------- Process ----------
	const mm = gsap.matchMedia();
	for (const section of document.querySelectorAll<HTMLElement>("[data-pr-process]")) {
		const steps = [...section.querySelectorAll<HTMLElement>("[data-pr-step]")];
		const bodies = steps.map((step) => step.querySelector<HTMLElement>(".pr-step__body")!);
		const fill = section.querySelector<HTMLElement>("[data-pr-fill]");
		const now = section.querySelector<HTMLElement>("[data-pr-step-now]");
		if (!steps.length || !fill) continue;
		const mark = (active: number) =>
			steps.forEach((step, i) => {
				step.classList.toggle("is-active", i === active);
				step.classList.toggle("is-done", i < active);
			});

		mm.add("(min-width: 981px) and (min-height: 620px)", () => {
			section.classList.add("is-pinned");
			let active = 0;
			mark(0);
			gsap.set(bodies, { opacity: 0, y: 48 });
			gsap.set(bodies[0]!, { opacity: 1, y: 0 });
			gsap.set(fill, { scaleY: 0 });
			const show = (index: number) => {
				if (index === active) return;
				const down = index > active;
				gsap.to(bodies[active]!, { opacity: 0, y: down ? -48 : 48, duration: 0.6, ease: "power3.out", overwrite: true });
				gsap.fromTo(bodies[index]!, { opacity: 0, y: down ? 48 : -48 }, { opacity: 1, y: 0, duration: 0.9, ease, overwrite: true });
				active = index;
				mark(index);
				if (now) now.textContent = String(index + 1).padStart(2, "0");
			};
			ScrollTrigger.create({
				trigger: section,
				start: "top top",
				end: () => `+=${innerHeight * (steps.length * 0.45)}`,
				pin: true,
				scrub: true,
				invalidateOnRefresh: true,
				onUpdate: (self) => {
					gsap.set(fill, { scaleY: self.progress });
					show(Math.min(steps.length - 1, Math.floor(self.progress * steps.length * 0.999)));
				},
			});
			return () => {
				section.classList.remove("is-pinned");
				gsap.set([...bodies, fill], { clearProps: "all" });
				steps.forEach((step) => step.classList.remove("is-active", "is-done"));
			};
		});

		mm.add("(max-width: 980px), (max-height: 619px)", () => {
			gsap.fromTo(fill, { scaleY: 0 }, { scaleY: 1, ease: "none", scrollTrigger: { trigger: section.querySelector(".pr-process__body"), start: "top 70%", end: "bottom 70%", scrub: true } });
			steps.forEach((step, i) => ScrollTrigger.create({ trigger: step, start: "top 72%", onEnter: () => mark(i), onLeaveBack: () => mark(i - 1) }));
		});
	}

	// ---------- Glass lights up under the cursor ----------
	if (finePointer()) {
		for (const card of document.querySelectorAll<HTMLElement>("[data-pr-spot]")) {
			card.addEventListener("pointermove", (event) => {
				const box = card.getBoundingClientRect();
				card.style.setProperty("--mx", `${event.clientX - box.left}px`);
				card.style.setProperty("--my", `${event.clientY - box.top}px`);
			});
			card.addEventListener("pointerleave", () => {
				card.style.removeProperty("--mx");
				card.style.removeProperty("--my");
			});
		}
	}

	addEventListener("load", () => ScrollTrigger.refresh(), { once: true });
	document.fonts?.ready.then(() => ScrollTrigger.refresh());
}
