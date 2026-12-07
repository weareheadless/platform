/**
 * The developer block. When the section enters, the MCP request types itself, then the answer
 * streams in line by line. The full code is in the HTML first and is restored at the end; the
 * panes keep their height, so nothing shifts.
 */
import { gsapKit, reducedMotion } from "../../_shared/motion-kit";

const typeText = (element: HTMLElement, text: string, charsPerSecond: number) =>
	new Promise<void>((resolve) => {
		const start = performance.now();
		const step = (now: number) => {
			const count = Math.min(text.length, Math.floor(((now - start) / 1000) * charsPerSecond));
			element.textContent = text.slice(0, count);
			if (count >= text.length) {
				resolve();
				return;
			}
			requestAnimationFrame(step);
		};
		requestAnimationFrame(step);
	});

const streamLines = (element: HTMLElement, text: string, lineMs: number) =>
	new Promise<void>((resolve) => {
		const lines = text.split("\n");
		let shown = 0;
		element.textContent = "";
		const next = () => {
			shown += 1;
			element.textContent = lines.slice(0, shown).join("\n");
			if (shown >= lines.length) {
				resolve();
				return;
			}
			setTimeout(next, lineMs);
		};
		next();
	});

export default async function (host: HTMLElement): Promise<void> {
	if (reducedMotion()) return;
	const request = host.querySelector<HTMLElement>('[data-dev-code="request"]');
	const response = host.querySelector<HTMLElement>('[data-dev-code="response"]');
	if (!request && !response) return;
	const { ScrollTrigger } = await gsapKit();
	const requestText = request?.textContent ?? "";
	const responseText = response?.textContent ?? "";
	// Reserve each pane's height before clearing it, so typing cannot shift the page.
	for (const code of [request, response]) {
		const pre = code?.closest("pre");
		if (code && pre) pre.style.minHeight = `${pre.getBoundingClientRect().height}px`;
	}

	let running = false;
	const run = async () => {
		if (running) return;
		running = true;
		if (request) await typeText(request, requestText, 220);
		if (response) await streamLines(response, responseText, 110);
		running = false;
	};

	ScrollTrigger.create({ trigger: host, start: "top 68%", once: true, onEnter: () => void run() });
}
