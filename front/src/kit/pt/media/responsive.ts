/**
 * Copied from EmDash 1.7.0 (media/responsive.ts): the pure srcset helpers. The front does not
 * optimize the site's own photos through Astro's image service (it has no image binding of its
 * own yet), so canOptimizeImage is always false and those photos render as plain <img>.
 */
/** Standard responsive breakpoints. Matches CDN-provider srcset generation. */
export const RESPONSIVE_BREAKPOINTS = [640, 750, 828, 960, 1080, 1280, 1600, 1920];

/** Matches absolute http(s) URLs — the only shape Astro's image services optimize. */
const ABSOLUTE_HTTP_URL = /^https?:\/\//i;

/**
 * Pick the srcset widths to generate for an image rendered at `maxWidth`.
 * Includes breakpoints up to 2x (retina) plus the rendered width itself, so the
 * browser always has an exact-fit candidate. A known `originalWidth` below 2x
 * lowers that limit, so the source is never upscaled for a high-density
 * candidate. The limit itself is a candidate up to the largest breakpoint, so
 * images narrower than the first breakpoint still get one.
 */
export function responsiveWidths(maxWidth: number, originalWidth?: number): number[] {
	const width = Math.round(maxWidth);
	if (!(width >= 1)) return [];
	const original = Math.round(originalWidth ?? 0);
	const cap = original >= 1 && original < width * 2 ? original : width * 2;
	const widths = new Set(RESPONSIVE_BREAKPOINTS.filter((w) => w <= cap));
	widths.add(width);
	if (cap <= Math.max(...RESPONSIVE_BREAKPOINTS)) widths.add(cap);
	return [...widths].toSorted((a, b) => a - b);
}

/** Build the `sizes` attribute for an image with a known display width. */
export function responsiveSizes(width: number | undefined): string {
	return width ? `(min-width: ${width}px) ${width}px, 100vw` : "100vw";
}

/** Column count `Gallery.astro` uses when a gallery block does not set one. */
export const GALLERY_DEFAULT_COLUMNS = 3;

/** The gallery block's column count: its positive integer `columns`, or the default. */
export function galleryColumns(columns: unknown): number {
	return typeof columns === "number" && Number.isInteger(columns) && columns > 0
		? columns
		: GALLERY_DEFAULT_COLUMNS;
}

/**
 * Build the `sizes` attribute for one cell of a Portable Text gallery.
 *
 * Mirrors the gallery's CSS: `columns` equal cells with a `1rem` gap, and two
 * columns at `640px` and below. Each cell is estimated against the viewport, so
 * a gallery inside a narrower content column still gets a larger slot than it
 * renders at; pass `sizes` to `Gallery` when the container width is known.
 */
export function gallerySizes(columns: number | undefined): string {
	const count = galleryColumns(columns);
	return `(max-width: 640px) ${galleryCell(2)}, ${galleryCell(count)}`;
}

function galleryCell(columns: number): string {
	return columns === 1 ? "100vw" : `calc((100vw - ${columns - 1}rem) / ${columns})`;
}

export function mediaOrigin(_astro: unknown): string | undefined {
	return undefined;
}

export function optimizableMediaUrl(_src: string, _origin: string | undefined): string | null {
	return null;
}

export async function canOptimizeImage(_getImage: unknown, _options: unknown): Promise<boolean> {
	return false;
}
