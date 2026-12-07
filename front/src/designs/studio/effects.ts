/**
 * The studio's scroll effects, mounted one at a time.
 *
 * `motion.ts` calls `mountStudioEffects()` after first paint. Each effect's section carries
 * `data-studio-effect="<name>"`; the section is watched, and only when it comes near is its
 * module dynamically imported — so a phone never downloads the WebGL field, a reduced-motion
 * visitor never downloads any of it, and a page without a section downloads nothing. Every
 * effect enhances markup the block already rendered; nothing here is required for content.
 */
const mounted = new WeakSet<Element>();

const loaders: Record<string, () => Promise<{ default: (host: HTMLElement) => unknown }>> = {
	field: () => import("./effects/field"),
	tape: () => import("./effects/tape"),
	work: () => import("./effects/work"),
	plans: () => import("./effects/plans"),
	method: () => import("./effects/method"),
	dev: () => import("./effects/dev"),
};

export async function mountStudioEffects(): Promise<void> {
	const hosts = [...document.querySelectorAll<HTMLElement>("[data-studio-effect]")];
	if (!hosts.length) return;

	const run = (host: HTMLElement) => {
		if (mounted.has(host)) return;
		mounted.add(host);
		const name = host.dataset.studioEffect ?? "";
		const load = loaders[name];
		if (!load) return;
		load()
			.then((module) => module.default?.(host))
			.catch((error) => console.warn("[studio] effect", name, error));
	};

	if (!("IntersectionObserver" in window)) {
		hosts.forEach(run);
		return;
	}
	// "Near" is generous: the WebGL field is in the hero and mounts at once; the pins mount well
	// before their section can be reached, so the layout change happens off screen and nothing
	// shifts under the reader.
	const watcher = new IntersectionObserver(
		(entries) => {
			for (const entry of entries) {
				if (!entry.isIntersecting) continue;
				watcher.unobserve(entry.target);
				run(entry.target as HTMLElement);
			}
		},
		{ rootMargin: "1800px 0px 1800px 0px" },
	);
	hosts.forEach((host) => watcher.observe(host));
}
