/**
 * The front's stand-in for EmDash's media provider loader: the only external provider the
 * hosted sites use is Unsplash (the engine's src/media/unsplash.ts), and this is its getEmbed,
 * the same sized URLs through Unsplash's image CDN.
 */
import { unsplashSized } from "../../media";

type Value = { width?: number; height?: number; alt?: string; dominantColor?: string; src?: string; previewUrl?: string; meta?: Record<string, unknown> };
type Options = { width?: number; height?: number; quality?: number | string };

const unsplash = {
	getEmbed(value: Value, options: Options = {}) {
		const base = String((value.meta as { raw?: string } | undefined)?.raw ?? value.src ?? value.previewUrl ?? "");
		const quality = typeof options.quality === "number" ? options.quality : undefined;
		const getSrc = (opts: { width?: number; height?: number; quality?: number | string }) =>
			unsplashSized(base, { width: opts.width, height: opts.height, quality: typeof opts.quality === "number" ? opts.quality : quality });
		return {
			type: "image" as const,
			src: getSrc({ width: Math.min(options.width ?? value.width ?? 1600, 1600) }),
			width: value.width,
			height: value.height,
			alt: value.alt,
			dominantColor: value.dominantColor,
			getSrc,
		};
	},
};

export async function getMediaProvider(id: string) {
	return id === "unsplash" ? unsplash : null;
}
