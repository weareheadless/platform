/**
 * Meridian's motion. Runs after first paint; the page is complete without it, and with
 * prefers-reduced-motion nothing moves.
 *
 * - Services: on wide screens the photo beside the list changes for the service in view, the
 *   new one wiping up over the last with a precise clip-path; a counter and title follow.
 * - Photos below the fold uncover with a clip-path wipe; the hero photo drifts slowly.
 * - Key facts count up from zero to the owner's numbers (tabular figures, so nothing shifts).
 * - Headlines rise word by word; steps, facts and details rise in groups. Smooth scroll (Lenis).
 */
import { gsapKit, reducedMotion, smoothScroll, splitWords } from "../_shared/motion-kit";

export default async function meridian() {
	if (reducedMotion()) return;
	const { gsap, ScrollTrigger } = await gsapKit();
	document.documentElement.classList.add("me-js");
	await smoothScroll(gsap, ScrollTrigger);
	const ease = "expo.out";
	const below = (element: Element) => element.getBoundingClientRect().top > innerHeight * 0.92;

	// ---------- Headlines rise word by word (only those not yet on screen) ----------
	for (const element of document.querySelectorAll<HTMLElement>("[data-me-reveal]")) {
		if (!below(element)) continue;
		gsap.from(splitWords(element), { yPercent: 110, duration: 1.15, ease, stagger: 0.04, scrollTrigger: { trigger: element, start: "top 88%" } });
	}

	// ---------- Groups rise in ----------
	const risers = gsap.utils.toArray<HTMLElement>("[data-me-rise]").filter(below);
	gsap.set(risers, { y: 36, opacity: 0 });
	ScrollTrigger.batch(risers, { start: "top 92%", onEnter: (batch) => gsap.to(batch, { y: 0, opacity: 1, duration: 1.1, ease, stagger: 0.08, overwrite: true }) });

	// ---------- Photos uncover with a wipe (up by default, or from the left) ----------
	for (const frame of document.querySelectorAll<HTMLElement>("[data-me-wipe]")) {
		if (!below(frame) || frame.offsetParent === null) continue;
		const from = frame.dataset.meWipe === "left" ? "inset(0% 100% 0% 0%)" : "inset(100% 0% 0% 0%)";
		const img = frame.querySelector("img");
		const tl = gsap.timeline({ scrollTrigger: { trigger: frame, start: "top 85%" } });
		tl.fromTo(frame, { clipPath: from }, { clipPath: "inset(0% 0% 0% 0%)", duration: 1.5, ease: "expo.inOut" });
		if (img) tl.fromTo(img, { scale: 1.18 }, { scale: 1, duration: 2, ease }, 0);
	}

	// ---------- The hero photo drifts slowly ----------
	for (const img of document.querySelectorAll<HTMLElement>("[data-me-drift]")) {
		const frame = img.closest(".me-hero__media") ?? img.parentElement!;
		gsap.fromTo(img, { yPercent: 0, scale: 1.08 }, { yPercent: 7, scale: 1.08, ease: "none", scrollTrigger: { trigger: frame, start: "top top+=80", end: "bottom top", scrub: true } });
	}

	// ---------- Key facts count up ----------
	for (const element of document.querySelectorAll<HTMLElement>("[data-me-count]")) {
		const raw = element.dataset.meCount ?? "";
		const target = Number(raw.replace(/,/g, ""));
		if (!Number.isFinite(target)) continue;
		const decimals = (raw.split(".")[1] ?? "").length;
		const grouped = raw.includes(",");
		const format = (n: number) => (grouped ? n.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals }) : n.toFixed(decimals));
		const counter = { n: 0 };
		element.textContent = format(0);
		gsap.to(counter, {
			n: target,
			duration: 2.2,
			ease: "power3.out",
			scrollTrigger: { trigger: element, start: "top 90%" },
			onUpdate: () => (element.textContent = format(counter.n)),
			onComplete: () => (element.textContent = raw),
		});
	}

	// ---------- Services: the pinned photo follows the service in view ----------
	const mm = gsap.matchMedia();
	mm.add("(min-width: 1024px)", () => {
		const cleanups: (() => void)[] = [];
		for (const section of document.querySelectorAll<HTMLElement>("[data-me-services]")) {
			const list = section.querySelector<HTMLElement>(".me-services__list");
			const items = [...section.querySelectorAll<HTMLElement>("[data-me-service]")];
			if (!list) continue;
			const frames = new Map([...section.querySelectorAll<HTMLElement>("[data-me-stage]")].map((frame) => [Number(frame.dataset.meStage), frame]));
			const count = section.querySelector<HTMLElement>("[data-me-stage-count]");
			const title = section.querySelector<HTMLElement>("[data-me-stage-title]");
			if (!frames.size) continue;
			let active = -1;
			let shown: number | null = frames.has(0) ? 0 : null;
			const settle = () => {
				frames.forEach((frame, key) => {
					gsap.killTweensOf(frame);
					frame.classList.remove("is-top");
					frame.classList.toggle("is-active", key === shown);
					gsap.set(frame, { clipPath: "inset(0% 0% 0% 0%)" });
				});
			};
			const show = (index: number) => {
				if (index === active) return;
				active = index;
				items.forEach((item, i) => item.classList.toggle("is-active", i === index));
				if (count) count.textContent = String(index + 1).padStart(2, "0");
				if (title) {
					const next = items[index]?.dataset.title ?? "";
					if (title.textContent !== next) gsap.fromTo(title, { yPercent: 30, opacity: 0 }, { yPercent: 0, opacity: 1, duration: 0.6, ease, overwrite: true, onStart: () => (title.textContent = next) });
				}
				const next = frames.get(index);
				const previous = shown === null ? null : frames.get(shown);
				if (!next || index === shown) return;
				shown = index;
				const down = previous === null || index > (previous ? Number(previous.dataset.meStage) : -1);
				frames.forEach((frame, key) => {
					gsap.killTweensOf(frame);
					frame.classList.remove("is-top");
					if (key !== index) {
						frame.classList.remove("is-active");
						gsap.set(frame, { clipPath: "inset(0% 0% 0% 0%)" });
					}
				});
				next.classList.add("is-top", "is-active");
				gsap.fromTo(next, { clipPath: down ? "inset(100% 0% 0% 0%)" : "inset(0% 0% 100% 0%)" }, {
					clipPath: "inset(0% 0% 0% 0%)",
					duration: 1.05,
					ease: "expo.inOut",
					overwrite: true,
					onComplete: () => next.classList.remove("is-top"),
				});
				const img = next.querySelector("img");
				if (img) gsap.fromTo(img, { scale: 1.12, yPercent: down ? 5 : -5 }, { scale: 1, yPercent: 0, duration: 1.5, ease, overwrite: true });
			};
			settle();
			// One trigger reads the list: the service nearest the middle of the viewport is the one
			// whose photo shows, so a fast scroll can never skip one.
			const pick = () => {
				let best = 0;
				let distance = Infinity;
				const middle = innerHeight * 0.5;
				items.forEach((item, index) => {
					const box = item.getBoundingClientRect();
					const offset = Math.abs((box.top + box.bottom) / 2 - middle);
					if (offset < distance) {
						distance = offset;
						best = index;
					}
				});
				show(best);
			};
			const trigger = ScrollTrigger.create({ trigger: list, start: "top bottom", end: "bottom top", onUpdate: pick, onRefresh: pick });
			cleanups.push(() => {
				trigger.kill();
				frames.forEach((frame, key) => {
					gsap.killTweensOf(frame);
					frame.classList.remove("is-top");
					frame.classList.toggle("is-active", key === 0);
				});
				items.forEach((item, i) => item.classList.toggle("is-active", i === 0));
			});
		}
		return () => cleanups.forEach((cleanup) => cleanup());
	});

	addEventListener("load", () => ScrollTrigger.refresh(), { once: true });
}
