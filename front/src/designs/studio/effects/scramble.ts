/**
 * A short scramble for the plan prices. Only digits are randomized: they are tabular figures,
 * so the width never changes and nothing reflows while it runs. The exact text is restored at
 * the end, and the digits are the only thing that ever changes.
 */
const DIGITS = "0123456789";

export function scrambleNumerals(element: HTMLElement, duration = 480): void {
	const target = element.textContent ?? "";
	if (!/\d/.test(target)) return;
	const chars = [...target];
	const digit = chars.map((char) => /\d/.test(char));
	if (!digit.some(Boolean)) return;
	// Each digit settles at its own moment, left to right, so the number resolves.
	const settle = chars.map((_, index) => 0.3 + (index / chars.length) * 0.45 + Math.random() * 0.2);
	const start = performance.now();
	let last = 0;
	const tick = (now: number) => {
		const progress = (now - start) / duration;
		if (progress >= 1) {
			element.textContent = target;
			return;
		}
		const repaint = now - last > 45;
		if (repaint) last = now;
		element.textContent = chars
			.map((char, index) => (digit[index] && progress < settle[index]! ? (repaint ? DIGITS[Math.floor(Math.random() * DIGITS.length)] : char) : char))
			.join("");
		requestAnimationFrame(tick);
	};
	requestAnimationFrame(tick);
}
