/**
 * One glyph per place category, as an inline SVG for a 10×10 box.
 *
 * Shared by the map's POI overlay and a page's static plate, so a category looks the same
 * wherever it appears.
 */
const GLYPHS: Record<string, string> = {
	beach: '<path d="M1 7c1-1.1 2.1-1.1 3.1 0s2.1 1.1 3.1 0 2-1.1 2.6 0"/><circle cx="7.4" cy="2.6" r="1.1"/>',
	cenote: '<circle cx="5" cy="5" r="3.1"/><circle cx="5" cy="5" r="1"/>',
	restaurant: '<path d="M3.1 1.2v7.6M3.1 1.2c-1.1 1.2-1.1 3 0 4.1M6.9 1.2c1.2 1.2 1.2 3 0 4.2v3.4"/>',
	cafe: '<path d="M1.9 4.1h5.1v2.6a2 2 0 0 1-2 2H3.9a2 2 0 0 1-2-2z"/><path d="M7 4.8h1a1.2 1.2 0 0 1 0 2.4H7"/>',
	nightlife: '<path d="M6.2 1.1a4 4 0 1 0 2.7 5.6 4.3 4.3 0 0 1-2.7-5.6z"/>',
	grocery: '<path d="M1.9 3.9h6.2l-.8 4.6H2.7z"/><path d="M3.5 3.9V2.7a1.5 1.5 0 0 1 3 0v1.2"/>',
	pharmacy: '<path d="M5 2.1v5.8M2.1 5h5.8"/>',
	health: '<circle cx="5" cy="5" r="3.6"/><path d="M5 3.2v3.6M3.2 5h3.6"/>',
	school: '<path d="M1 3.9 5 1.8l4 2.1-4 2.1z"/><path d="M3.1 5.4v1.7c0 .7.9 1.2 1.9 1.2s1.9-.5 1.9-1.2V5.4"/>',
	gym: '<path d="M2.1 5h5.8M2.1 3.1v3.8M7.9 3.1v3.8"/>',
	coworking: '<rect x="1.4" y="2.2" width="7.2" height="4.6"/><path d="M3.8 8.6h2.4"/>',
	bank: '<path d="M1 3.9 5 1.5l4 2.4z"/><path d="M2.1 4.4v3.2M5 4.4v3.2M7.9 4.4v3.2M1.2 8.5h7.6"/>',
	town: '<circle cx="5" cy="5" r="2.4"/><path d="M5 1.2v1M5 7.8v1M1.2 5h1M7.8 5h1"/>',
	other: '<circle cx="5" cy="5" r="1.8"/>',
};

export function glyphMarkup(category: string): string {
	return `<svg viewBox="0 0 10 10" aria-hidden="true">${GLYPHS[category] ?? GLYPHS.other}</svg>`;
}
