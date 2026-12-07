/**
 * Studio's motion. Runs after first paint; the page is complete without it.
 *
 * Ported from the source site's `useStudioMotion` plus the reveal-on-scroll observer its
 * pages ran. Nothing here is an island: the egg, the reel, the live numbers, the queue and
 * the scoring lab are separate modules mounted by their `data-studio-island` placeholders.
 *
 * - The hero entrance (wide screens only) and the reveal-on-scroll of every `[data-reveal]`.
 * - The reading-progress bar and the pill nav's scrolled state.
 * - The marquee strip, the engine step rail, the magnetic primary buttons and the glow that
 *   follows the pointer.
 * - The method page's contents rail highlights the section you are reading.
 * With prefers-reduced-motion nothing moves and every section is shown.
 */
import { finePointer, gsapKit, reducedMotion } from "../_shared/motion-kit";
import { mountStudioIslands } from "./islands";

export default async function studio() {
	const root = document.querySelector<HTMLElement>(".studio");
	if (!root) {
		await mountStudioIslands();
		return;
	}
	const doc = document.documentElement;

	if (reducedMotion()) {
		doc.classList.remove("motion");
		for (const node of document.querySelectorAll("[data-reveal]")) node.classList.add("visible");
		// The islands still mount: the reel shows its stills, and the queue and lab stay usable.
		await mountStudioIslands();
		return;
	}

	const { gsap, ScrollTrigger } = await gsapKit();
	const wide = matchMedia("(min-width: 900px)").matches;
	const fine = finePointer();

	/* ---------------- hero ---------------- */
	// The entrance runs on wide screens only: on a phone it would hold the largest paint back
	// by a second, and the page's own claim is that it is fast.
	if (wide) {
		const intro = gsap.timeline({ defaults: { ease: "expo.out" } });
		intro
			.from(".hero-intro .eyebrow", { opacity: 0, y: 8, duration: 0.6 })
			.from(".hero-title .mline > span", { yPercent: 115, duration: 1.15, stagger: 0.075 }, "-=0.45")
			.from(".hero-intro .lede", { opacity: 0, y: 18, duration: 0.9 }, "-=0.95")
			.from(".hero-intro .actions > *", { opacity: 0, y: 14, duration: 0.8, stagger: 0.08 }, "-=0.8")
			.from(".reel", { opacity: 0, y: 44, rotate: 7, scale: 0.95, duration: 1.2 }, "-=1.05");
	}
	doc.classList.remove("motion");

	/* ---------------- reveal on scroll ---------------- */
	const reveal = [...document.querySelectorAll<HTMLElement>("[data-reveal]")];
	if (reveal.length) {
		if (!("IntersectionObserver" in window)) reveal.forEach((node) => node.classList.add("visible"));
		else {
			const observer = new IntersectionObserver(
				(entries) =>
					entries.forEach((entry) => {
						if (!entry.isIntersecting) return;
						entry.target.classList.add("visible");
						observer.unobserve(entry.target);
					}),
				{ threshold: 0.08 },
			);
			reveal.forEach((node) => observer.observe(node));
		}
	}

	/* ---------------- reading progress and the floating bar ---------------- */
	const bar = root.querySelector<HTMLElement>(".scroll-progress");
	const nav = root.querySelector<HTMLElement>(".studio-nav");
	let frame = 0;
	const sync = () => {
		frame = 0;
		const y = window.scrollY;
		const max = document.documentElement.scrollHeight - window.innerHeight;
		if (bar) bar.style.transform = `scaleX(${max > 0 ? Math.min(1, Math.max(0, y / max)) : 0})`;
		if (nav) nav.classList.toggle("is-scrolled", y > 72);
	};
	const onScroll = () => {
		if (!frame) frame = requestAnimationFrame(sync);
	};
	addEventListener("scroll", onScroll, { passive: true });
	addEventListener("resize", onScroll);
	sync();

	/* ---------------- the strip ---------------- */
	const track = root.querySelector<HTMLElement>(".strip-track");
	if (track) {
		const marquee = gsap.to(track, { xPercent: -50, duration: 44, ease: "none", repeat: -1 });
		let settle: ReturnType<typeof setTimeout> | undefined;
		ScrollTrigger.create({
			start: 0,
			end: "max",
			onUpdate: (self) => {
				const boost = 1 + Math.min(3.2, Math.abs(self.getVelocity()) / 1400);
				marquee.timeScale(boost);
				clearTimeout(settle);
				settle = setTimeout(() => gsap.to(marquee, { timeScale: 1, duration: 0.9, overwrite: true }), 140);
			},
		});
	}

	/* ---------------- the engine ---------------- */
	const engine = root.querySelector<HTMLElement>("#engine");
	if (engine) {
		const rail = engine.querySelector<HTMLElement>(".engine-rail i");
		const steps = [...engine.querySelectorAll<HTMLElement>(".engine-grid article")];
		const timeline = gsap.timeline({
			scrollTrigger: { trigger: engine.querySelector(".engine-grid") ?? engine, start: "top 88%", end: "bottom 62%", scrub: 0.55 },
		});
		if (rail) timeline.fromTo(rail, { scaleX: 0 }, { scaleX: 1, ease: "none", duration: 1 }, 0);
		steps.forEach((step, index) => {
			const at = 0.06 + index * 0.23;
			timeline.fromTo(step, { opacity: 0.3, y: 18 }, { opacity: 1, y: 0, duration: 0.26, ease: "power2.out" }, at);
			const number = step.querySelector("span");
			if (number) timeline.fromTo(number, { color: "#4a5878" }, { color: "#22e6f0", duration: 0.26 }, at);
		});
		const source = engine.querySelector(".engine-source");
		if (source) timeline.fromTo(source, { opacity: 0, y: 12 }, { opacity: 1, y: 0, duration: 0.2 }, 0.94);
	}

	/* ---------------- the method page's contents rail ---------------- */
	const railLinks = [...document.querySelectorAll<HTMLAnchorElement>(".ep-rail li a")];
	if (railLinks.length) {
		const sections = railLinks.map((link) => document.getElementById(link.getAttribute("href")!.slice(1))).filter((node): node is HTMLElement => node !== null);
		if (sections.length) {
			const spy = new IntersectionObserver(
				(entries) => {
					const visible = entries.filter((entry) => entry.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
					if (!visible[0]) return;
					railLinks.forEach((link) => link.setAttribute("aria-current", link.getAttribute("href") === `#${visible[0].target.id}` ? "true" : "false"));
				},
				{ rootMargin: "-20% 0px -65% 0px" },
			);
			sections.forEach((section) => spy.observe(section));
		}
	}

	/* ---------------- magnetic calls ---------------- */
	if (fine) {
		root.querySelectorAll<HTMLElement>(".button.primary").forEach((button) => {
			const x = gsap.quickTo(button, "x", { duration: 0.5, ease: "power3.out" });
			const y = gsap.quickTo(button, "y", { duration: 0.5, ease: "power3.out" });
			button.addEventListener("pointermove", (event) => {
				const rect = button.getBoundingClientRect();
				x((event.clientX - (rect.left + rect.width / 2)) * 0.16);
				y((event.clientY - (rect.top + rect.height / 2)) * 0.22);
			});
			button.addEventListener("pointerenter", () => button.classList.add("gsap-owned"));
			button.addEventListener("pointerleave", () => {
				x(0);
				y(0);
				setTimeout(() => button.classList.remove("gsap-owned"), 500);
			});
		});
	}

	/* ---------------- light that follows the hand ---------------- */
	const glow = root.querySelector<HTMLElement>(".studio-glow");
	if (glow) {
		const toX = gsap.quickTo(glow, "x", { duration: 0.9, ease: "power3.out" });
		const toY = gsap.quickTo(glow, "y", { duration: 0.9, ease: "power3.out" });
		addEventListener("pointermove", (event) => {
			toX(event.clientX);
			toY(event.clientY);
		}, { passive: true });
		document.addEventListener("pointerleave", () => glow.classList.remove("is-live"));
		root.addEventListener("pointerenter", () => glow.classList.add("is-live"));
	}

	/* ---------------- the enquiry card ---------------- */
	const contact = root.querySelector<HTMLElement>(".contact-core");
	if (contact && fine) {
		contact.addEventListener("pointermove", (event) => {
			const rect = contact.getBoundingClientRect();
			contact.style.setProperty("--gx", `${((event.clientX - rect.left) / rect.width) * 100}%`);
			contact.style.setProperty("--gy", `${((event.clientY - rect.top) / rect.height) * 100}%`);
		});
	}

	// Fonts change the height of every heading; measure once they land.
	document.fonts?.ready.then(() => ScrollTrigger.refresh());
	addEventListener("load", () => ScrollTrigger.refresh(), { once: true });

	// The interactive pieces (egg, reel, live numbers, queue, scoring lab). Each is imported
	// only when its `data-studio-island` element exists and its own conditions hold.
	await mountStudioIslands();
}
