/**
 * Atelier's motion. Runs after first paint; the page is complete without it.
 *
 * - Hero reel: the stage stays while visitors scroll; a WebGL liquid ripple carries each
 *   photo into the next (plain crossfade if WebGL is unavailable). Headlines change with it.
 * - Headlines rise word by word; photos open from a clip and drift (parallax); the lookbook
 *   slides sideways while scrolling down; the marquee speeds up and leans with the scroll.
 * - Smooth scrolling (Lenis). With prefers-reduced-motion nothing moves.
 */
import { finePointer, gsapKit, reducedMotion, smoothScroll, splitWords } from "../_shared/motion-kit";
import { liquidTransition } from "../_shared/liquid";

export default async function atelier() {
	if (reducedMotion()) return;
	const { gsap, ScrollTrigger } = await gsapKit();
	document.documentElement.classList.add("at-js");
	await smoothScroll(gsap, ScrollTrigger);
	const ease = "expo.out";

	// ---------- Hero reel ----------
	const hero = document.querySelector<HTMLElement>("[data-at-hero]");
	if (hero) {
		const images = [...hero.querySelectorAll<HTMLImageElement>(".at-hero__img")];
		const slides = [...hero.querySelectorAll<HTMLElement>(".at-hero__slide")];
		const count = hero.querySelector<HTMLElement>("[data-at-count]");
		const bar = hero.querySelector<HTMLElement>("[data-at-bar]");
		// The first headline arrives word by word.
		const firstTitle = slides[0]?.querySelector<HTMLElement>(".at-hero__title");
		if (firstTitle) gsap.from(splitWords(firstTitle), { yPercent: 115, duration: 1.4, ease, stagger: 0.06, delay: 0.1 });
		if (images.length > 1) {
			hero.classList.add("is-reel");
			ScrollTrigger.refresh();
			let active = 0;
			const show = (index: number) => {
				if (index === active) return;
				active = index;
				slides.forEach((slide, i) => {
					slide.classList.toggle("is-active", i === index);
					slide.setAttribute("aria-hidden", String(i !== index));
				});
				const title = slides[index]?.querySelector<HTMLElement>(".at-hero__title");
				if (title) gsap.fromTo(splitWords(title), { yPercent: 115 }, { yPercent: 0, duration: 1.1, ease, stagger: 0.05, overwrite: true });
				if (count) count.textContent = (count.dataset.roman?.split(",") ?? [])[index] ?? String(index + 1);
			};
			slides[0]?.classList.add("is-active");
			const canvas = hero.querySelector<HTMLCanvasElement>(".at-hero__canvas");
			const sources = images.map((img) => img.currentSrc || img.src);
			const liquid = canvas ? await liquidTransition(canvas, sources) : null;
			if (liquid && canvas) canvas.classList.add("is-on");
			const last = images.length - 1;
			ScrollTrigger.create({
				trigger: hero,
				start: "top top",
				end: "bottom bottom",
				scrub: true,
				onUpdate: (self) => {
					const value = self.progress * last;
					if (liquid) liquid.set(value);
					else images.forEach((img, i) => (img.style.opacity = String(Math.max(0, 1 - Math.abs(value - i)))));
					show(Math.round(value));
					if (bar) bar.style.transform = `scaleX(${self.progress})`;
				},
			});
		}
	}

	// ---------- Headlines rise word by word ----------
	for (const element of document.querySelectorAll<HTMLElement>("[data-at-reveal]")) {
		gsap.from(splitWords(element), { yPercent: 115, duration: 1.2, ease, stagger: 0.045, scrollTrigger: { trigger: element, start: "top 88%" } });
	}

	// ---------- Cards and lists rise in, in groups ----------
	const risers = gsap.utils.toArray<HTMLElement>("[data-at-rise]");
	gsap.set(risers, { y: 70, opacity: 0 });
	ScrollTrigger.batch(risers, { start: "top 92%", onEnter: (batch) => gsap.to(batch, { y: 0, opacity: 1, duration: 1.2, ease, stagger: 0.09, overwrite: true }) });

	// ---------- Photos open from a clip, then drift ----------
	for (const frame of document.querySelectorAll<HTMLElement>("[data-at-clip]")) {
		gsap.fromTo(frame, { clipPath: "inset(14% 12% 14% 12%)" }, { clipPath: "inset(0% 0% 0% 0%)", ease: "none", scrollTrigger: { trigger: frame, start: "top 95%", end: "top 35%", scrub: 0.6 } });
	}
	for (const img of document.querySelectorAll<HTMLElement>("[data-at-parallax]")) {
		gsap.fromTo(img, { yPercent: -7 }, { yPercent: 7, ease: "none", scrollTrigger: { trigger: img.parentElement ?? img, start: "top bottom", end: "bottom top", scrub: true } });
	}
	for (const small of document.querySelectorAll<HTMLElement>("[data-at-float]")) {
		gsap.fromTo(small, { y: 90 }, { y: -50, ease: "none", scrollTrigger: { trigger: small.parentElement ?? small, start: "top bottom", end: "bottom top", scrub: true } });
	}

	// ---------- Lookbook slides sideways ----------
	const mm = gsap.matchMedia();
	mm.add("(min-width: 761px)", () => {
		for (const section of document.querySelectorAll<HTMLElement>("[data-at-lookbook]")) {
			const track = section.querySelector<HTMLElement>("[data-at-track]");
			if (!track) continue;
			const distance = () => Math.max(0, track.scrollWidth - innerWidth);
			if (distance() < 40) continue;
			section.classList.add("is-pinned");
			gsap.to(track, {
				x: () => -distance(),
				ease: "none",
				scrollTrigger: { trigger: section, start: "top top", end: () => `+=${distance()}`, pin: true, scrub: 0.8, invalidateOnRefresh: true },
			});
		}
		return () => document.querySelectorAll("[data-at-lookbook]").forEach((s) => s.classList.remove("is-pinned"));
	});

	// ---------- Marquee leans and speeds up with the scroll ----------
	for (const track of document.querySelectorAll<HTMLElement>("[data-at-marquee]")) {
		const animation = track.getAnimations()[0];
		const skew = gsap.quickTo(track, "skewX", { duration: 0.6, ease: "power3" });
		ScrollTrigger.create({
			trigger: track,
			start: "top bottom",
			end: "bottom top",
			onUpdate: (self) => {
				const velocity = gsap.utils.clamp(-1200, 1200, self.getVelocity());
				skew(velocity / -240);
				if (animation) animation.playbackRate = 1 + Math.abs(velocity) / 300;
			},
		});
	}

	// ---------- Product photos follow the pointer slightly ----------
	if (finePointer()) {
		for (const media of document.querySelectorAll<HTMLElement>(".at-card__media")) {
			const imgs = media.querySelectorAll<HTMLElement>("img");
			const x = gsap.quickTo(imgs, "xPercent", { duration: 0.9, ease: "power3" });
			const y = gsap.quickTo(imgs, "yPercent", { duration: 0.9, ease: "power3" });
			media.addEventListener("pointermove", (event) => {
				const box = media.getBoundingClientRect();
				x(((event.clientX - box.left) / box.width - 0.5) * -3);
				y(((event.clientY - box.top) / box.height - 0.5) * -3);
			});
			media.addEventListener("pointerleave", () => (x(0), y(0)));
		}
	}

	addEventListener("load", () => ScrollTrigger.refresh(), { once: true });
}
