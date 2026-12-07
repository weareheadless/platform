/**
 * Unsplash credits, one source for the whole front.
 *
 * Unsplash's API guidelines require every photo to be attributed to its photographer (linked to
 * their Unsplash profile) and to Unsplash, with the app's utm parameters on every link. The
 * credit travels in the image value's meta (the webmaster writes it); an image without it — an
 * owner's own upload — shows nothing. Nothing here decides anything: it reads the meta and
 * formats it.
 */
export const UTM = "utm_source=weareheadless&utm_medium=referral";

/** One photographer to credit: the name, and their Unsplash profile when it is known. */
export type PhotoCredit = { name: string; url?: string | null };

export type CreditMeta = { photographer?: string; photographerUrl?: string; photoUrl?: string };

/** Add the utm parameters every link to Unsplash must carry. */
export const withUtm = (url: string): string => `${url}${url.includes("?") ? "&" : "?"}${UTM}`;

/** The credit an image value carries, or null (not Unsplash, or no photographer). */
export function creditOf(image: unknown): PhotoCredit | null {
	if (!image || typeof image !== "object") return null;
	const value = image as { provider?: string; meta?: CreditMeta };
	if (value.provider !== "unsplash") return null;
	const name = value.meta?.photographer;
	if (!name) return null;
	return { name, url: value.meta?.photographerUrl ?? null };
}

/**
 * Every photographer credited in a page's content, in the order the photos appear, each once.
 * The content is an arbitrary tree of blocks, so it is walked; only media values with a
 * photographer's name count.
 */
export function collectPhotoCredits(value: unknown): PhotoCredit[] {
	const found = new Map<string, PhotoCredit>();
	const walk = (node: unknown) => {
		if (Array.isArray(node)) {
			for (const item of node) walk(item);
			return;
		}
		if (!node || typeof node !== "object") return;
		const credit = creditOf(node);
		if (credit && !found.has(credit.name)) found.set(credit.name, credit);
		for (const child of Object.values(node as Record<string, unknown>)) walk(child);
	};
	walk(value);
	return [...found.values()];
}
