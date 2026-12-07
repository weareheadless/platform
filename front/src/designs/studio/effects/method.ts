/**
 * The method, pinned (desktop): reads → proposes → you approve. One cyan line draws through
 * the three steps as you scroll, and each step lights as the line reaches it. On a phone the
 * line still draws, but the list scrolls normally.
 */
import { gsapKit, reducedMotion } from "../../_shared/motion-kit";

export default async function (host: HTMLElement): Promise<void> {
	if (reducedMotion()) return;
	const steps = [...host.querySelectorAll<HTMLElement>(".method-step")];
	const line = host.querySelector<SVGPathElement>(".method-line");
	if (!steps.length || !line) return;
	const { gsap, ScrollTrigger } = await gsapKit();
	const mm = gsap.matchMedia();
	const mark = (active: number) =>
		steps.forEach((step, index) => {
			step.classList.toggle("is-active", index === active);
			step.classList.toggle("is-done", index < active);
		});

	mm.add("(min-width: 981px) and (min-height: 620px)", () => {
		host.classList.add("is-pinned");
		mark(0);
		line.style.strokeDashoffset = "1";
		const trigger = ScrollTrigger.create({
			trigger: host,
			start: "top 84px",
			end: () => `+=${innerHeight * 0.6}`,
			pin: true,
			pinSpacing: true,
			invalidateOnRefresh: true,
			refreshPriority: 20,
			onUpdate: (self) => {
				line.style.strokeDashoffset = String(1 - self.progress);
				mark(Math.min(steps.length - 1, Math.floor(self.progress * steps.length * 0.999)));
			},
			onRefresh: (self) => {
				line.style.strokeDashoffset = String(1 - self.progress);
			},
		});
		ScrollTrigger.refresh();
		return () => {
			host.classList.remove("is-pinned");
			trigger.kill();
			line.style.strokeDashoffset = "";
			steps.forEach((step) => step.classList.remove("is-active", "is-done"));
		};
	});

	mm.add("(max-width: 980px), (max-height: 619px)", () => {
		line.style.strokeDashoffset = "1";
		const trigger = ScrollTrigger.create({
			trigger: host,
			start: "top 72%",
			end: "bottom 72%",
			scrub: true,
			onUpdate: (self) => {
				line.style.strokeDashoffset = String(1 - self.progress);
				mark(Math.min(steps.length - 1, Math.floor(self.progress * steps.length * 0.999)));
			},
		});
		return () => {
			trigger.kill();
			line.style.strokeDashoffset = "";
			steps.forEach((step) => step.classList.remove("is-active", "is-done"));
		};
	});
}
