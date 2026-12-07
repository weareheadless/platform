/**
 * The instrument: the readout rail, the stop timeline and the shareable hash.
 *
 * Pure functions only, so `scripts/check-model.mjs` can bundle and check them without a
 * browser: the deep link is `#<stop-slug>/<readout>` (e.g. `#maia/waves`), and a readout is
 * one of the six layers the rail can highlight.
 */
export const READOUTS = ["waves", "sea", "sun", "beach", "median", "fx"] as const;
export type Readout = (typeof READOUTS)[number];

export type HashState = { stop: string | null; readout: Readout | null };

/** `#maia/waves` → `{ stop: "maia", readout: "waves" }`; anything unknown is dropped. */
export function parseHash(hash: string): HashState {
	const clean = (hash ?? "").replace(/^#/, "").trim();
	if (!clean) return { stop: null, readout: null };
	const [stop, readout] = clean.split("/");
	const known = READOUTS.includes(readout as Readout) ? (readout as Readout) : null;
	return { stop: stop ? decodeURIComponent(stop) : null, readout: known };
}

/** The hash for a stop and a readout; no stop means no hash. */
export function formatHash(stop: string | null, readout: Readout | null): string {
	if (!stop) return "";
	return `#${encodeURIComponent(stop)}${readout ? `/${readout}` : ""}`;
}

/** The next readout in the rail, wrapping; `null` clears the highlight. */
export function nextReadout(current: Readout | null, step: number): Readout | null {
	if (current === null) return step > 0 ? READOUTS[0] : READOUTS[READOUTS.length - 1];
	const index = READOUTS.indexOf(current);
	const next = index + step;
	if (next < 0 || next >= READOUTS.length) return null;
	return READOUTS[next]!;
}

/** Ease-out cubic over 0..1, for the numerals that tick to their value on arrival. */
export function tickValue(from: number, to: number, progress: number): number {
	const p = Math.min(1, Math.max(0, progress));
	const eased = 1 - (1 - p) ** 3;
	return from + (to - from) * eased;
}

/** A price with the same grouping as the string the server rendered (`$155,384`). */
export function formatLike(value: number, sample: string): string {
	const grouped = sample.includes(".") && !sample.includes(",");
	const separator = grouped ? "." : ",";
	const digits = Math.round(value).toString();
	return digits.replace(/\B(?=(\d{3})+(?!\d))/g, separator);
}

/** The sea-temperature band for the brief tint, or null when there is no reading. */
export function seaBand(sst: number | null): string | null {
	if (sst === null || !Number.isFinite(sst)) return null;
	if (sst < 26) return "#b9d8e6";
	if (sst < 28) return "#a9d3dd";
	if (sst < 29.5) return "#9cccc9";
	return "#8fc2bd";
}
