/**
 * Unsplash photos, shown from Unsplash itself.
 *
 * Unsplash's API guidelines require every use of a photo to load from the address the API
 * returned (photo.urls), so photographers' views are counted. The platform stores that
 * address in the image field ({ provider: "unsplash", meta: { raw: photo.urls.raw, credit… } },
 * and previewUrl for the editor's thumbnail). Not in "src": EmDash shows a value with a src
 * as it is, without asking the provider for sizes.
 * this provider turns it into sized URLs through Unsplash's image CDN (imgix parameters), and
 * EmDash's Image builds the srcset from getSrc. Nothing is copied into the site's media.
 *
 * Browsing, upload and delete are off: photos are chosen by the platform's webmaster.
 */
import type { EmbedOptions, MediaProvider, MediaValue } from "emdash/media";

function sized(base: string, options: { width?: number; height?: number; quality?: EmbedOptions["quality"] }): string {
	const url = new URL(base);
	// compress + quality 40 (AVIF): what PageSpeed's image-delivery audit accepts; format picks AVIF/WebP.
	url.searchParams.set("auto", "format,compress");
	url.searchParams.set("q", String(typeof options.quality === "number" ? options.quality : 40));
	if (options.width) url.searchParams.set("w", String(Math.round(options.width)));
	if (options.width && options.height) {
		url.searchParams.set("h", String(Math.round(options.height)));
		url.searchParams.set("fit", "crop");
	} else {
		url.searchParams.set("fit", "max");
	}
	return url.toString();
}

export function createMediaProvider(): MediaProvider {
	return {
		async list() {
			return { items: [] };
		},
		getEmbed(value: MediaValue, options: EmbedOptions = {}) {
			const base = String((value.meta as { raw?: string } | undefined)?.raw ?? value.src ?? value.previewUrl ?? "");
			const getSrc = (opts: { width?: number; height?: number; quality?: EmbedOptions["quality"] }) => sized(base, opts);
			return {
				type: "image" as const,
				src: getSrc({ width: Math.min(options.width ?? value.width ?? 1600, 1600), quality: options.quality }),
				width: value.width,
				height: value.height,
				alt: value.alt,
				dominantColor: value.dominantColor,
				getSrc,
			};
		},
	};
}
