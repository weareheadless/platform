/**
 * Shared indexability guard for interactive state URLs, called from Base for every route.
 *
 * Selection, compare, filters and map camera live in query parameters; each is a transient
 * view of the same stateless page, so any recognised state parameter present makes the URL
 * noindex. The guard keys on parameter presence, not parsed values: `?dev=` still counts.
 * Canonicals and hreflang remain stateless (Base's default canonical and `alternatesFor`
 * both use the pathname only), so a state URL never becomes its own canonical.
 */
export const STATE_QUERY_PARAMS = [
	"compare",
	"dev",
	"property",
	"selected",
	"city",
	"town",
	"hood",
	"neighbourhood",
	"type",
	"state",
	"beds",
	"sort",
	"page",
	"lat",
	"lon",
	"zoom",
	"pitch",
	"units",
	"focus",
	"look",
	"trees",
	"shadows",
	"miniature",
	"baseload",
	"enhance",
] as const;

export function stateRobots(params: URLSearchParams): "noindex" | undefined {
	for (const key of STATE_QUERY_PARAMS) {
		if (params.has(key)) return "noindex";
	}
	return undefined;
}
