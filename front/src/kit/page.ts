/** What the front's code imports as "emdash/page": the page context is just its input. */
export type PublicPageContext = Record<string, any>;
export function createPublicPageContext(input: Record<string, any>): PublicPageContext {
	const { Astro, ...rest } = input;
	return { ...rest, path: Astro?.url?.pathname ?? "/", origin: Astro?.url?.origin ?? "" };
}
