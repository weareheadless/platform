/**
 * Resolve-or-404 for dynamic routes.
 *
 * Dynamic route data is resolved in the top-level page frontmatter, before any output is
 * streamed. The resolver returns the entry's data, or `null` when there is no published entry
 * for the path. Read errors are never disguised as a 404: they propagate (throw) out of the
 * resolver and the page fails as an error. Only a literal `null` asks the page to rewrite to
 * `/404`.
 */
export type ResolveOr404Astro = {
	rewrite(path: string): unknown;
};

export type RouteResolver<T> = () => Promise<T | null> | T | null;

export async function resolveOr404<T>(Astro: ResolveOr404Astro, resolver: RouteResolver<T>): Promise<T | null> {
	const resolved = await resolver();
	if (resolved === null) {
		await Astro.rewrite("/404");
		return null;
	}
	return resolved;
}
