/**
 * Canonical neighbourhood keys, kept free of data reads so pure models and tests can use
 * the same rule as the Explorer.
 */

/** Town names that are suffix noise on a source neighbourhood label, not an area. */
const TOWNS = ["tulum", "playa del carmen", "puerto aventuras", "bacalar", "cancun", "akumal", "chemuyil", "cozumel", "puerto morelos"];

/** Lowercase, no accents, no trailing ", TOWN" / "(TOWN)", single spaces. */
export function hoodKey(value: string | null | undefined, town: string | null | undefined): string {
	if (!value) return "";
	let label = value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
	const names = [...new Set([...(town ? [town] : []), ...TOWNS])].map((name) => name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase());
	for (const name of names) {
		const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
		// "Holistika, Tulum" / "Holistika (Tulum)" / "Holistika Tulum" all become "holistika".
		label = label.replace(new RegExp(`\\s*[,;(]\\s*${escaped}\\s*\\)?\\s*$`), "").replace(new RegExp(`\\s+${escaped}\\s*$`), "").trim();
	}
	label = label.replace(/^[,;(\s]+|[,;)\s]+$/g, "").trim();
	// A label that is only the town is not an area.
	return names.includes(label) ? "" : label;
}

/** The display form comes from the canonical key: case and accents are not source data. */
export function hoodLabelFromKey(key: string): string {
	return key.replace(/\b\p{L}/gu, (char) => char.toLocaleUpperCase());
}
