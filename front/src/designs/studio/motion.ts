/**
 * Studio's motion. Runs after first paint; the page is complete without it.
 *
 * - The hero entrance (wide screens only): a SplitText per-char reveal of the headline,
 *   then GSAP brings in nav, field, tape, lede, actions, live line and the cyan underline
 *   on one master timeline (~1.6 s, everything synchronized).
 * - The reveal-on-scroll of every `[data-reveal]`, on a rAF sweep (see the note below).
 * - The reading-progress bar and the pill nav's scrolled state.
 * - The marquee strip, the engine step rail, the magnetic primary links and the glow that
 *   follows the pointer.
 * - The page's background temperature, scrubbed from cyan toward violet down the page.
 * - The method page's contents rail highlights the section you are reading.
 * - Smooth scrolling (the kit's Lenis), the scroll effects (effects.ts) and the islands.
 * With prefers-reduced-motion nothing moves and every section is shown.
 */
import { finePointer, gsapKit, reducedMotion, smoothScroll } from "../_shared/motion-kit";
import { mountStudioEffects } from "./effects";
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
		await mountStudioEffects();
		await mountStudioIslands();
		return;
	}

	const { gsap, ScrollTrigger } = await gsapKit();
	const wide = matchMedia("(min-width: 900px)").matches;
	const fine = finePointer();

	/* ---------------- hero entrance (wide) ---------------- */
	if (wide) {
		// Headline char timeline (runs inside the master timeline window, t~0–0.9)
		// When SplitText succeeded the chars animate concurrently with the master timeline
		// below; the master timeline's elements are positioned relative to t=0 and overlay
		// the char reveal timing naturally.

		// Master timeline: orchestrate all other elements around the headline's char reveal.
		// Elements hidden by `.motion` CSS (opacity: 0) need `fromTo` with explicit targets
		// because `.from()` reads the computed value which is still 0 while the class is on.
		const intro = gsap.timeline({ defaults: { ease: "expo.out" } });

		// t=0.00: nav slides in from above (nav is NOT hidden by .motion, so .from works)
		intro.fromTo(".studio-nav", { y: -18, opacity: 0 }, { y: 0, opacity: 1, duration: 0.7 }, 0);
		// t=0.10: light field fades in (canvas already painting inside)
		intro.fromTo(".hero-field", { opacity: 0 }, { opacity: 1, duration: 1.2 }, 0.1);
		// t=0.15: tape fades in (marquee already scrolling from CSS, no jump)
		intro.fromTo(".hero-tape", { opacity: 0 }, { opacity: 1, duration: 0.9 }, 0.15);
		// t=0.75: lede rises and fades in
		intro.fromTo(".hero-intro .lede", { opacity: 0, y: 14 }, { opacity: 1, y: 0, duration: 0.8 }, 0.75);
		// t=0.88: action buttons stagger in
		intro.fromTo(".hero-intro .actions > *", { opacity: 0, y: 12 }, { opacity: 1, y: 0, duration: 0.7, stagger: 0.07 }, 0.88);
		// t=1.00: live line + tape marker fade in
		intro.fromTo(".hero-live", { opacity: 0 }, { opacity: 1, duration: 0.6 }, 1.0);
		intro.fromTo(".hero-tape-marker", { opacity: 0 }, { opacity: 1, duration: 0.6 }, 1.0);
		// t=1.10: cyan underline draws left→right
		intro.fromTo(".hero-underline", { scaleX: 0 }, { scaleX: 1, transformOrigin: "left center", duration: 0.7 }, 1.1);
	}

	// Smooth scrolling, the kit's own (Lenis): desktop and a real pointer only. It drives
	// ScrollTrigger through the shared ticker, so pins and scrubs stay in step.
	if (wide && fine) {
		const lenis = await smoothScroll(gsap, ScrollTrigger);
		(window as unknown as { __studioLenis?: unknown }).__studioLenis = lenis;
	}

	/* ---------------- reveal on scroll ---------------- */
	const reveal = [...document.querySelectorAll<HTMLElement>("[data-reveal]")];
	if (reveal.length) {
		let pending = false;
		const sweep = () => {
			pending = false;
			const limit = window.innerHeight * 0.92;
			const atBottom = window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2;
			for (const node of reveal) {
				if (node.classList.contains("visible")) continue;
				if (atBottom || node.getBoundingClientRect().top < limit) node.classList.add("visible");
			}
		};
		const onReveal = () => {
			if (!pending) {
				pending = true;
				requestAnimationFrame(sweep);
			}
		};
		addEventListener("scroll", onReveal, { passive: true });
		addEventListener("resize", onReveal);
		sweep();
		const settle = setInterval(() => {
			sweep();
			if (reveal.every((node) => node.classList.contains("visible"))) clearInterval(settle);
		}, 250);
	}
	clearTimeout((window as unknown as { __studioMotionFallback?: ReturnType<typeof setTimeout> }).__studioMotionFallback);
	doc.classList.remove("motion");

	/* ---------------- the page's temperature ---------------- */
	let lastTemp = -1;
	ScrollTrigger.create({
		start: 0,
		end: "max",
		onUpdate: (self) => {
			const value = Math.round(self.progress * 100) / 100;
			if (value === lastTemp) return;
			lastTemp = value;
			root.style.setProperty("--studio-temp", String(value));
		},
	});

	/* ---------------- the floating bar's scrolled state ---------------- */
	const nav = root.querySelector<HTMLElement>(".studio-nav");
	let frame = 0;
	const sync = () => {
		frame = 0;
		const y = window.scrollY;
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
		if (rail || steps.length) {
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
		root.querySelectorAll<HTMLElement>(".button.primary, [data-magnetic]").forEach((target) => {
			const strong = target.classList.contains("primary");
			const strength = strong ? { x: 0.16, y: 0.22 } : { x: 0.11, y: 0.16 };
			const x = gsap.quickTo(target, "x", { duration: 0.5, ease: "power3.out" });
			const y = gsap.quickTo(target, "y", { duration: 0.5, ease: "power3.out" });
			target.addEventListener("pointermove", (event) => {
				const rect = target.getBoundingClientRect();
				x((event.clientX - (rect.left + rect.width / 2)) * strength.x);
				y((event.clientY - (rect.top + rect.height / 2)) * strength.y);
			});
			target.addEventListener("pointerenter", () => target.classList.add("gsap-owned"));
			target.addEventListener("pointerleave", () => {
				x(0);
				y(0);
				setTimeout(() => target.classList.remove("gsap-owned"), 500);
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

	// The scroll effects (hero field, work panel, plans, method, dev) and the interactive
	// pieces (egg, queue, live, lab). Each effect is imported only when its section nears.
	await mountStudioEffects();
	await mountStudioIslands();
}