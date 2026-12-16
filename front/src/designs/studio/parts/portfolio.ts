/**
 * The public portfolio endpoint, read once per page render. The shape is the studio's own; a
 * failure returns null and every caller falls back to what it can say honestly without it.
 * Nothing here invents a number: a site the endpoint does not know shows none.
 *
 * The endpoint offers, per site, up to three dated series — PageSpeed, crawl health and a
 * growth index — plus the launch date. This turns them into chartable points, one continuous
 * series per kind, gaps handled by keeping the last value seen for a date and sorting.
 */
export type SeriesPoint = { date?: string; value?: number };
export type PortfolioSite = {
	key?: string;
	name?: string;
	domain?: string;
	url?: string;
	launchedAt?: string;
	health?: { score?: number; series?: SeriesPoint[] };
	speed?: { score?: number; series?: SeriesPoint[] };
	growth?: { changePct?: number; index?: SeriesPoint[] };
};
export type Portfolio = { generatedAt?: string; sites?: PortfolioSite[] } | null;

export type Point = { date: string; value: number };
export type Series = {
	id: "speed" | "health" | "growth";
	label: string;
	points: Point[];
	first: number;
	last: number;
	delta: number;
	from: string;
	to: string;
};

const LABELS: Record<Series["id"], string> = { speed: "Speed", health: "Health", growth: "Growth" };
const DEFAULT_ENDPOINT = "https://app.weareheadless.com/api/public/portfolio";

export async function fetchPortfolio(endpoint?: string): Promise<Portfolio> {
	const url = String(endpoint ?? "").trim() || DEFAULT_ENDPOINT;
	try {
		const response = await fetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(2500) });
		if (!response.ok) return null;
		const payload = (await response.json()) as Portfolio;
		return payload && Array.isArray(payload.sites) ? payload : null;
	} catch (error) {
		console.warn("[studio] portfolio unavailable", error);
		return null;
	}
}

/** One continuous series: last value per date, sorted; fewer than two points is not a line. */
function clean(points?: SeriesPoint[]): Point[] {
	const byDate = new Map<string, number>();
	for (const point of points ?? []) {
		if (typeof point?.value !== "number" || !point.date) continue;
		byDate.set(point.date, point.value);
	}
	return [...byDate].map(([date, value]) => ({ date, value })).sort((a, b) => a.date.localeCompare(b.date));
}

export function seriesFor(portfolio: Portfolio, key: string): Series[] {
	const site = (portfolio?.sites ?? []).find((entry) => entry?.key === key);
	if (!site) return [];
	const out: Series[] = [];
	const add = (id: Series["id"], raw?: SeriesPoint[]) => {
		const points = clean(raw);
		if (points.length < 2) return;
		const first = points[0]!.value;
		const last = points[points.length - 1]!.value;
		out.push({ id, label: LABELS[id], points, first, last, delta: +(last - first).toFixed(1), from: points[0]!.date, to: points[points.length - 1]!.date });
	};
	add("speed", site.speed?.series);
	add("health", site.health?.series);
	add("growth", site.growth?.index);
	return out;
}

/** The date range across a site's series, in epoch ms. */
export function timeRange(series: Series[]): { tMin: number; tMax: number } {
	let tMin = Number.POSITIVE_INFINITY;
	let tMax = Number.NEGATIVE_INFINITY;
	for (const item of series) {
		for (const point of item.points) {
			const t = Date.parse(point.date);
			if (t < tMin) tMin = t;
			if (t > tMax) tMax = t;
		}
	}
	return Number.isFinite(tMin) ? { tMin, tMax } : { tMin: 0, tMax: 1 };
}

/** One continuous polyline for a series, x by date, y normalized to the series' own range. */
export function chartPath(points: Point[], tMin: number, tMax: number, width = 100, height = 40, pad = 2): string {
	if (points.length < 2) return "";
	const values = points.map((point) => point.value);
	const min = Math.min(...values);
	const max = Math.max(...values);
	const span = max - min || 1;
	const tSpan = tMax - tMin || 1;
	return points
		.map((point, index) => {
			const t = (Date.parse(point.date) - tMin) / tSpan;
			const x = +(pad + t * (width - pad * 2)).toFixed(2);
			const y = +(height - pad - ((point.value - min) / span) * (height - pad * 2)).toFixed(2);
			return `${index === 0 ? "M" : "L"}${x},${y}`;
		})
		.join(" ");
}

export function median(values: number[]): number | undefined {
	const numbers = values.filter((value) => typeof value === "number" && Number.isFinite(value)).sort((a, b) => a - b);
	if (!numbers.length) return undefined;
	const middle = Math.floor(numbers.length / 2);
	return numbers.length % 2 ? numbers[middle] : Math.round((numbers[middle - 1]! + numbers[middle]!) / 2);
}
