/**
 * Published world coverage: the towns whose real geometry ships in atlas-world-v4.
 *
 * This is not a per-site switch and not a rollout list. The world package models one
 * miniature; every catalogue town still ships its full catalogue, plate and dashboard,
 * and is offered honestly as catalogue-only. Add a slug here only when that town's
 * geometry is actually in the world package, never to hide a failure.
 */
export const WORLD_MODELLED_TOWNS: readonly string[] = ["tulum"];

export function isWorldModelled(slug: string | null | undefined): boolean {
	return Boolean(slug && WORLD_MODELLED_TOWNS.includes(slug));
}
