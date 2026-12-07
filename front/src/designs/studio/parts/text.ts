/**
 * Repeater sub-fields cannot be repeaters (EmDash's schema), so a list inside a row is a
 * `text` field with one item per line. `lines()` splits it; the block renders each as a chip,
 * a keep, a bullet or an evidence line.
 */
export const lines = (value: unknown): string[] =>
	String(value ?? "")
		.split("\n")
		.map((line) => line.trim())
		.filter(Boolean);
