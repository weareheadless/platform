/**
 * The plans. The monthly/yearly toggle works with or without motion; on enter the cards rise in
 * and each price resolves with a short scramble of its digits (tabular figures, so nothing
 * reflows). The toggle is a control, not an animation, so it is wired under reduced motion too.
 */
import { gsapKit, reducedMotion } from "../../_shared/motion-kit";
import { scrambleNumerals } from "./scramble";

export default async function (host: HTMLElement): Promise<void> {
	const buttons = [...host.querySelectorAll<HTMLButtonElement>("[data-plan-toggle]")];
	const fields = [...host.querySelectorAll<HTMLElement>("[data-monthly]")];
	const amounts = [...host.querySelectorAll<HTMLElement>(".plan-amount")];
	const motionOk = !reducedMotion();

	const setMode = (mode: "monthly" | "yearly") => {
		host.dataset.planMode = mode;
		for (const button of buttons) button.setAttribute("aria-pressed", String(button.dataset.planToggle === mode));
		for (const field of fields) {
			const next = field.dataset[mode];
			if (next) field.textContent = next;
		}
		if (motionOk) for (const amount of amounts) scrambleNumerals(amount, 420);
	};
	for (const button of buttons) button.addEventListener("click", () => setMode(button.dataset.planToggle === "yearly" ? "yearly" : "monthly"));

	if (!motionOk) return;
	const { gsap, ScrollTrigger } = await gsapKit();
	gsap.from(host.querySelectorAll(".plan-card"), {
		y: 28,
		opacity: 0,
		duration: 0.9,
		ease: "expo.out",
		stagger: 0.07,
		scrollTrigger: { trigger: host, start: "top 74%", once: true },
	});
	// Each price resolves with a short scramble of its digits as the cards arrive.
	ScrollTrigger.create({
		trigger: host,
		start: "top 74%",
		once: true,
		onEnter: () => amounts.forEach((amount, index) => setTimeout(() => scrambleNumerals(amount, 460), 160 + index * 80)),
	});
}
