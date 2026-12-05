/**
 * Volt's motion. Runs after first paint; the page is complete without it.
 *
 * - Product rail (signature): pinned on computers, the products slide sideways while visitors
 *   scroll down; the giant outlined word behind them moves at less than half the speed, and the
 *   cards lean with the scroll speed. Phones keep the native swipe.
 * - Product index (signature): on a computer with a mouse, the product photo follows the cursor
 *   and tilts with its horizontal speed; the small row photos step aside.
 * - Hero words rise, the hero photo settles and drifts; tape strips run faster with the scroll;
 *   buttons are magnetic; product cards tilt in 3D; headlines rise word by word.
 * - Smooth scrolling (Lenis). With prefers-reduced-motion nothing moves.
 */
import { finePointer, gsapKit, reducedMotion, smoothScroll, splitWords } from "../_shared/motion-kit";

export default async function volt() {
	if (reducedMotion()) return;
	const { gsap, ScrollTrigger } = await gsapKit();
	document.documentElement.classList.add("vo-js");
	await smoothScroll(gsap, ScrollTrigger);
	const ease = "expo.out";
	const clamp = gsap.utils.clamp;
	const mouse = finePointer();

	// ---------- Hero ----------
	const hero = document.querySelector<HTMLElement>("[data-vo-hero]");
	if (hero) {
		const words = [...hero.querySelectorAll<HTMLElement>(".vo-w > span")];
		if (words.length) gsap.from(words, { y: 34, opacity: 0, duration: 1.1, ease, stagger: 0.07 });
		const img = hero.querySelector<HTMLElement>("[data-vo-hero-img]");
		if (img) {
			gsap.fromTo(img, { scale: 1.14 }, { scale: 1.05, duration: 2, ease });
			gsap.to(img, { yPercent: 4, ease: "none", scrollTrigger: { trigger: hero, start: "top top", end: "bottom top", scrub: true } });
		}
		const title = hero.querySelector<HTMLElement>("[data-vo-hero-title]");
		if (title) gsap.to(title, { xPercent: -5, ease: "none", scrollTrigger: { trigger: hero, start: "top top", end: "bottom top", scrub: true } });
	}

	// ---------- Headlines rise word by word ----------
	for (const element of document.querySelectorAll<HTMLElement>("[data-vo-reveal]")) {
		const parts = splitWords(element);
		if (parts.length) gsap.from(parts, { yPercent: 112, duration: 1.1, ease, stagger: 0.05, scrollTrigger: { trigger: element, start: "top 90%" } });
	}

	// ---------- Groups rise in ----------
	const risers = gsap.utils.toArray<HTMLElement>("[data-vo-rise]");
	if (risers.length) gsap.set(risers, { y: 56, opacity: 0 });
	ScrollTrigger.batch(risers, { start: "top 94%", onEnter: (batch) => gsap.to(batch, { y: 0, opacity: 1, duration: 1.1, ease, stagger: 0.08, overwrite: true }) });

	// ---------- Photos open from a clip, drift and float ----------
	for (const frame of document.querySelectorAll<HTMLElement>("[data-vo-clip]")) {
		gsap.fromTo(frame, { clipPath: "inset(10% 10% 10% 10% round 1.5rem)" }, { clipPath: "inset(0% 0% 0% 0% round 0.875rem)", ease: "none", scrollTrigger: { trigger: frame, start: "top 95%", end: "top 40%", scrub: 0.6 } });
	}
	for (const img of document.querySelectorAll<HTMLElement>("[data-vo-parallax]")) {
		gsap.fromTo(img, { yPercent: -5 }, { yPercent: 5, ease: "none", scrollTrigger: { trigger: img.parentElement ?? img, start: "top bottom", end: "bottom top", scrub: true } });
	}
	for (const small of document.querySelectorAll<HTMLElement>("[data-vo-float]")) {
		gsap.fromTo(small, { y: 70 }, { y: -40, ease: "none", scrollTrigger: { trigger: small.parentElement ?? small, start: "top bottom", end: "bottom top", scrub: true } });
	}

	// ---------- Tape strips run faster, and backwards when scrolling up ----------
	for (const track of document.querySelectorAll<HTMLElement>("[data-vo-ticker]")) {
		const animation = track.getAnimations()[0];
		if (!animation) continue;
		let boost = 0;
		let direction = 1;
		ScrollTrigger.create({
			trigger: track.parentElement ?? track,
			start: "top bottom",
			end: "bottom top",
			onUpdate: (self) => {
				boost = Math.min(6, Math.abs(self.getVelocity()) / 220);
				direction = self.direction;
			},
		});
		gsap.ticker.add(() => {
			boost *= 0.93;
			animation.playbackRate = direction * (1 + boost);
		});
	}

	// ---------- Product rail: pinned, sideways, the outlined word slower ----------
	const mm = gsap.matchMedia();
	mm.add("(min-width: 900px)", () => {
		const rails = [...document.querySelectorAll<HTMLElement>("[data-vo-rail]")];
		for (const section of rails) {
			const track = section.querySelector<HTMLElement>("[data-vo-track]");
			if (!track) continue;
			section.classList.add("is-pinned");
			const distance = () => Math.max(0, track.scrollWidth - innerWidth);
			if (distance() < 60) {
				section.classList.remove("is-pinned");
				continue;
			}
			const ghost = section.querySelector<HTMLElement>("[data-vo-ghost]");
			const bar = section.querySelector<HTMLElement>("[data-vo-rail-bar]");
			const items = section.querySelectorAll<HTMLElement>("[data-vo-rail-item]");
			const count = section.querySelector<HTMLElement>("[data-vo-rail-count]");
			const head = section.querySelector<HTMLElement>(".vo-rail__head");
			const skew = items.length ? gsap.quickTo(items, "skewX", { duration: 0.5, ease: "power3" }) : () => {};
			const timeline = gsap.timeline({
				scrollTrigger: {
					trigger: section,
					start: "top top",
					end: () => `+=${distance()}`,
					pin: true,
					scrub: 0.7,
					invalidateOnRefresh: true,
					onUpdate: (self) => {
						if (bar) bar.style.transform = `scaleX(${self.progress})`;
						if (count) count.textContent = String(Math.min(items.length, Math.floor(self.progress * items.length) + 1)).padStart(2, "0");
						skew(clamp(-7, 7, self.getVelocity() / -260));
					},
					onLeave: () => skew(0),
					onLeaveBack: () => skew(0),
				},
			});
			timeline.to(track, { x: () => -distance(), ease: "none" }, 0);
			// The intro is inside the moving track; counter-move it so it holds at the left edge.
			if (head) timeline.to(head, { x: () => distance(), ease: "none" }, 0);
			if (ghost) timeline.fromTo(ghost, { x: () => innerWidth * 0.08 }, { x: () => -distance() * 0.4, ease: "none" }, 0);
		}
		ScrollTrigger.refresh();
		return () => rails.forEach((section) => section.classList.remove("is-pinned"));
	});

	// ---------- Product index: the photo follows the cursor and leans with its speed ----------
	if (mouse && matchMedia("(min-width: 761px)").matches) {
		for (const section of document.querySelectorAll<HTMLElement>("[data-vo-index]")) {
			const floater = section.querySelector<HTMLElement>("[data-vo-floater]");
			const list = section.querySelector<HTMLElement>(".vo-index__list");
			if (!floater || !list) continue;
			const rows = [...section.querySelectorAll<HTMLElement>(".vo-index__item")];
			const links = [...section.querySelectorAll<HTMLElement>(".vo-index__row")];
			const shots = rows.map((row) => {
				const source = row.querySelector<HTMLImageElement>(".vo-index__thumb img");
				const img = document.createElement("img");
				img.alt = "";
				img.decoding = "async";
				if (source) {
					if (source.srcset) img.srcset = source.srcset;
					img.sizes = "21rem";
					img.src = source.currentSrc || source.src;
				}
				floater.append(img);
				return img;
			});
			document.documentElement.classList.add("vo-floating");
			ScrollTrigger.refresh();
			gsap.set(floater, { xPercent: -18, yPercent: -54, autoAlpha: 0, scale: 0.8 });
			const x = gsap.quickTo(floater, "x", { duration: 0.55, ease: "power3" });
			const y = gsap.quickTo(floater, "y", { duration: 0.55, ease: "power3" });
			const tilt = gsap.quickTo(floater, "rotation", { duration: 0.45, ease: "power3" });
			const capName = section.querySelector<HTMLElement>("[data-vo-cap-name]");
			const capPrice = section.querySelector<HTMLElement>("[data-vo-cap-price]");
			let lastX = 0;
			let lastTime = performance.now();
			let shown = false;
			const settle = gsap.delayedCall(0.12, () => tilt(0)).pause();
			links.forEach((row) =>
				row.addEventListener("pointerenter", () => {
					if (capName) capName.textContent = row.dataset.voName ?? "";
					if (capPrice) capPrice.textContent = row.dataset.voPrice ?? "";
				}),
			);
			list.addEventListener("pointermove", (event) => {
				const now = performance.now();
				const speed = (event.clientX - lastX) / Math.max(8, now - lastTime);
				lastX = event.clientX;
				lastTime = now;
				if (!shown) gsap.set(floater, { x: event.clientX, y: event.clientY });
				x(event.clientX);
				y(event.clientY);
				tilt(clamp(-16, 16, speed * 14));
				settle.restart(true);
			});
			rows.forEach((row, index) =>
				row.addEventListener("pointerenter", () => {
					shots.forEach((shot, i) => shot.classList.toggle("is-on", i === index));
					if (!shown) {
						shown = true;
						gsap.to(floater, { autoAlpha: 1, scale: 1, duration: 0.5, ease: "back.out(1.6)", overwrite: "auto" });
					}
				}),
			);
			list.addEventListener("pointerleave", () => {
				shown = false;
				gsap.to(floater, { autoAlpha: 0, scale: 0.8, duration: 0.35, ease: "power3.in", overwrite: "auto" });
			});
		}
	}

	// ---------- Magnetic buttons, 3D cards ----------
	if (mouse) {
		for (const button of document.querySelectorAll<HTMLElement>("[data-vo-magnetic]")) {
			const x = gsap.quickTo(button, "x", { duration: 0.7, ease: "elastic.out(1, 0.45)" });
			const y = gsap.quickTo(button, "y", { duration: 0.7, ease: "elastic.out(1, 0.45)" });
			button.addEventListener("pointermove", (event) => {
				const box = button.getBoundingClientRect();
				x((event.clientX - box.left - box.width / 2) * 0.22);
				y((event.clientY - box.top - box.height / 2) * 0.35);
			});
			button.addEventListener("pointerleave", () => (x(0), y(0)));
		}
		for (const card of document.querySelectorAll<HTMLElement>("[data-vo-tilt]")) {
			const media = card.querySelector<HTMLElement>(".vo-card__media");
			if (!media) continue;
			gsap.set(media, { transformPerspective: 900 });
			const rx = gsap.quickTo(media, "rotationX", { duration: 0.6, ease: "power3" });
			const ry = gsap.quickTo(media, "rotationY", { duration: 0.6, ease: "power3" });
			card.addEventListener("pointermove", (event) => {
				const box = media.getBoundingClientRect();
				ry(((event.clientX - box.left) / box.width - 0.5) * 12);
				rx(((event.clientY - box.top) / box.height - 0.5) * -10);
			});
			card.addEventListener("pointerleave", () => (rx(0), ry(0)));
		}
	}

	// ---------- Product page: the outlined name drifts; footer name rises ----------
	const ghost = document.querySelector<HTMLElement>(".vo-product__ghost");
	if (ghost) gsap.to(ghost, { xPercent: -22, ease: "none", scrollTrigger: { trigger: ghost.parentElement ?? ghost, start: "top top", end: "bottom top", scrub: true } });
	const mark = document.querySelector<HTMLElement>(".vo-footer__mark span");
	if (mark) gsap.from(mark, { yPercent: 70, duration: 1.4, ease, scrollTrigger: { trigger: mark.parentElement ?? mark, start: "top 98%" } });

	addEventListener("load", () => ScrollTrigger.refresh(), { once: true });
}
