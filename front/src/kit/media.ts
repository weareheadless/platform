/**
 * Image addresses, the front's own copy. Unsplash photos load from Unsplash (its API rules),
 * sized through its image CDN; the site's own photos load from the engine's media route,
 * whose address is part of the content contract.
 */
export const BREAKPOINTS = [640, 750, 828, 960, 1080, 1280, 1600, 1920];
export const MEDIA_PREFIX = "/_emdash/api/media/file/";

export function responsiveWidths(maxWidth: number, originalWidth?: number): number[] {
	const width = Math.round(maxWidth);
	if (!(width >= 1)) return [];
	const original = Math.round(originalWidth ?? 0);
	const cap = original >= 1 && original < width * 2 ? original : width * 2;
	const widths = new Set(BREAKPOINTS.filter((w) => w <= cap));
	widths.add(width);
	if (cap <= Math.max(...BREAKPOINTS)) widths.add(cap);
	return [...widths].sort((a, b) => a - b);
}

export function unsplashSized(base: string, options: { width?: number; height?: number; quality?: number }): string {
	const url = new URL(base);
	url.searchParams.set("auto", "format,compress");
	url.searchParams.set("q", String(options.quality ?? 40));
	if (options.width) url.searchParams.set("w", String(Math.round(options.width)));
	if (options.width && options.height) {
		url.searchParams.set("h", String(Math.round(options.height)));
		url.searchParams.set("fit", "crop");
	} else url.searchParams.set("fit", "max");
	return url.toString();
}

/**
 * The site's own photos are resized by the engine's image endpoint (/_image, Astro's, served by
 * the engine on the site's Cloudflare Images binding). Its query (href, w, h, fit, position) is
 * part of the content contract v1, like the media file route.
 */
export function engineImageUrl(origin: string, src: string, width: number, height?: number): string {
	const href = encodeURIComponent(new URL(src, origin).href);
	return height ? `/_image?href=${href}&w=${Math.round(width)}&h=${Math.round(height)}&fit=cover&position=center` : `/_image?href=${href}&w=${Math.round(width)}`;
}

/** src and srcset for a site photo (a media file route path) rendered at width × height. */
export function engineImageSet(origin: string, src: string, width: number, height?: number, originalWidth?: number) {
	const ratio = height ? height / width : undefined;
	return {
		src: engineImageUrl(origin, src, width, height),
		srcset: responsiveWidths(width, originalWidth).map((w) => `${engineImageUrl(origin, src, w, ratio ? w * ratio : undefined)} ${w}w`).join(", "),
		sizes: `(min-width: ${Math.round(width)}px) ${Math.round(width)}px, 100vw`,
	};
}

export type MediaValue = { id?: string; src?: string; provider?: string; previewUrl?: string; alt?: string; width?: number; height?: number; dominantColor?: string; focalX?: number; focalY?: number; meta?: Record<string, any> };

const HEX = /^#[0-9a-fA-F]{3,8}$/;
export const cssColor = (value: unknown) => (typeof value === "string" && HEX.test(value.trim()) ? value.trim() : undefined);

export function resolveMedia(image: MediaValue | string | null | undefined, width?: number, height?: number, quality?: number, origin?: string) {
	if (!image) return null;
	const img: MediaValue = typeof image === "string" ? { src: image } : image;
	const finalWidth = width ?? img.width;
	// A requested width never pairs with the native height: derive it from the native ratio, or omit it.
	const finalHeight = height ?? (width === undefined ? img.height : img.width && img.height ? Math.round((width * img.height) / img.width) : undefined);
	const ratio = finalWidth && finalHeight ? finalWidth / finalHeight : undefined;
	let src = "";
	let srcset: string | undefined;
	let sizes: string | undefined;
	const provider = img.provider ?? "local";
	if (provider === "unsplash" && !img.src) {
		const base = String(img.meta?.raw ?? img.previewUrl ?? "");
		if (base) {
			src = unsplashSized(base, { width: Math.min(finalWidth ?? img.width ?? 1600, 1600), quality });
			const max = finalWidth || 1200;
			srcset = responsiveWidths(max, img.width).map((w) => `${unsplashSized(base, { width: w, height: ratio ? Math.round(w / ratio) : undefined, quality })} ${w}w`).join(", ");
			sizes = finalWidth ? `(min-width: ${finalWidth}px) ${finalWidth}px, 100vw` : "100vw";
		}
	}
	if (!src) {
		src = img.src || (img.meta?.storageKey ? `${MEDIA_PREFIX}${img.meta.storageKey}` : img.id ? `${MEDIA_PREFIX}${img.id}` : "");
		if (origin && finalWidth && src.startsWith(MEDIA_PREFIX)) ({ src, srcset, sizes } = engineImageSet(origin, src, finalWidth, finalHeight, img.width));
	}
	const color = cssColor(img.dominantColor) ?? cssColor(img.meta?.dominantColor);
	const focal = typeof img.focalX === "number" && typeof img.focalY === "number" ? `object-position: ${Math.round(img.focalX * 100)}% ${Math.round(img.focalY * 100)}%;` : "";
	const style = [color ? `background-color: ${color};` : "", focal].filter(Boolean).join(" ");
	return { src, srcset, sizes, width: finalWidth, height: finalHeight, alt: img.alt, style };
}
