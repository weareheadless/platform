/** Published content, not a browser-side news integration. Place scope is explicit data. */
export type LocalUpdate = {
	id: string;
	townSlug: string;
	neighbourhood: string | null;
	title: string;
	publisher: string;
	publishedAt: string;
	language: string;
	url: string;
};

export function localUpdates(raw: unknown, townSlug: string, neighbourhood: string | null = null): { mock: boolean; items: LocalUpdate[] } {
	const dataset = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
	const items: LocalUpdate[] = [];
	const seen = new Set<string>();
	for (const value of Array.isArray(dataset.items) ? dataset.items : []) {
		if (!value || typeof value !== "object") continue;
		const row = value as Record<string, unknown>;
		const required = ["id", "townSlug", "title", "publisher", "publishedAt", "language", "url"] as const;
		if (required.some((key) => typeof row[key] !== "string" || !String(row[key]).trim())) continue;
		if (row.townSlug !== townSlug) continue;
		// No city-level news masquerading as neighbourhood-level information.
		if (neighbourhood !== null && row.neighbourhood !== neighbourhood) continue;
		if (row.neighbourhood !== null && row.neighbourhood !== undefined && typeof row.neighbourhood !== "string") continue;
		if (!Number.isFinite(Date.parse(String(row.publishedAt)))) continue;
		let url: URL;
		try { url = new URL(String(row.url)); } catch { continue; }
		if (url.protocol !== "https:" || url.username || url.password) continue;
		url.hash = "";
		if (seen.has(url.href)) continue;
		seen.add(url.href);
		items.push({
			id: String(row.id), townSlug, neighbourhood: typeof row.neighbourhood === "string" ? row.neighbourhood : null,
			title: String(row.title), publisher: String(row.publisher), publishedAt: String(row.publishedAt),
			language: String(row.language), url: url.href,
		});
	}
	items.sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt));
	return { mock: dataset.mock === true, items: items.slice(0, 2) };
}
