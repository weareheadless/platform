/**
 * The work, as a pinned instrument panel (desktop). The section holds still while scrolling
 * moves through the sites: the active site's "since we started" numbers and its growth lines
 * (one continuous path per series) are shown, and the lines draw as you scrub. Every row and
 * the readout link to the live site. On a phone, or with reduced motion, the same data is the
 * plain list the block already rendered — nothing is hidden, nothing is required.
 */
import { gsapKit, reducedMotion } from "../../_shared/motion-kit";

const pad = (value: number) => String(value).padStart(2, "0");
type Stat = { id: string; label: string; first: number; last: number; delta: string };
type Site = { i: number; name: string; note: string; domain: string; url: string; span: string; stats: Stat[]; paths: Record<string, string> };

export default async function (host: HTMLElement): Promise<void> {
	if (reducedMotion()) return;
	const rows = [...host.querySelectorAll<HTMLElement>(".work-row")];
	const readout = host.querySelector<HTMLElement>("[data-work-readout]");
	const payload = host.querySelector<HTMLScriptElement>("[data-studio-work]");
	if (rows.length < 2 || !readout || !payload) return;
	let sites: Site[] = [];
	try {
		sites = JSON.parse(payload.textContent || "[]") as Site[];
	} catch {
		return;
	}
	if (sites.length < 2) return;
	const { gsap, ScrollTrigger } = await gsapKit();
	const mm = gsap.matchMedia();

	mm.add("(min-width: 981px) and (min-height: 620px)", () => {
		host.classList.add("is-instrument");
		const indexEl = readout.querySelector<HTMLElement>("[data-work-index]");
		const nameEl = readout.querySelector<HTMLElement>("[data-work-name]");
		const noteEl = readout.querySelector<HTMLElement>("[data-work-note]");
		const spanEl = readout.querySelector<HTMLElement>("[data-work-span]");
		const domainEl = readout.querySelector<HTMLAnchorElement>("[data-work-domain]");
		const statsEl = readout.querySelector<HTMLElement>("[data-work-stats]");
		const chartEl = readout.querySelector<SVGElement>("[data-work-chart]");
		let active = -1;
		let lines: SVGPathElement[] = [];
		let reveal: SVGRectElement | null = null;

		const select = (index: number) => {
			if (index === active) return;
			active = index;
			const site = sites[index];
			rows.forEach((row, k) => row.classList.toggle("is-active", k === index));
			if (!site) return;
			if (indexEl) indexEl.textContent = pad(index + 1);
			if (nameEl) nameEl.textContent = site.name;
			if (noteEl) noteEl.textContent = site.note;
			if (spanEl) spanEl.textContent = site.span;
			if (domainEl) {
				domainEl.textContent = site.domain;
				domainEl.href = site.url || "#";
			}
			if (statsEl) {
				statsEl.innerHTML = site.stats
					.map((stat) => `<div class="work-stat"><dt>${stat.label}</dt><dd><span class="work-stat-from">${stat.first}</span><span class="work-stat-arrow">→</span><span class="work-stat-to">${stat.last}</span><span class="work-stat-delta">${stat.delta}</span></dd></div>`)
					.join("");
			}
			if (chartEl) {
				const defs = chartEl.querySelector("defs");
				const paths = Object.entries(site.paths)
					.map(([id, d]) => `<path class="work-line" data-series="${id}" d="${d}" clip-path="url(#work-reveal)" />`)
					.join("");
				// Keep the reveal clip beside the paths; one continuous path per series, revealed
				// left to right by the clip (a dash draw rendered as broken fragments).
				chartEl.innerHTML = (defs ? `<defs>${defs.innerHTML}</defs>` : "") + paths;
				lines = [...chartEl.querySelectorAll("path")];
				reveal = chartEl.querySelector<SVGRectElement>(".work-reveal");
			}
		};

		const render = (progress: number) => {
			const t = progress * sites.length;
			const index = Math.min(sites.length - 1, Math.max(0, Math.floor(t)));
			select(index);
			const k = Math.min(1, (t - index) / 0.7); // the lines are drawn before the segment ends
			if (reveal) reveal.setAttribute("width", String(k * 100));
		};

		select(0);
		render(0);
		const trigger = ScrollTrigger.create({
			trigger: host,
			start: "top 84px",
			end: () => `+=${innerHeight * sites.length * 0.6}`,
			pin: true,
			pinSpacing: true,
			invalidateOnRefresh: true,
			refreshPriority: 10,
			onUpdate: (self) => render(self.progress),
			onRefresh: (self) => render(self.progress),
		});
		ScrollTrigger.refresh();
		return () => {
			host.classList.remove("is-instrument");
			trigger.kill();
			rows.forEach((row) => row.classList.remove("is-active"));
		};
	});

	// Phone / short screens: the plain list is the design. Nothing to mount.
	mm.add("(max-width: 980px), (max-height: 619px)", () => () => {});
}
