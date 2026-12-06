/**
 * What the engine knows about the designs: their declarations only (design.json, pack.json),
 * read from the front, where designs live. The engine renders nothing; it applies a design to
 * a site's content (theme, menus, pages, starter entries) and seeds its section types.
 */
type DesignInfo = { id: string; name: string; tagline: string; bestFor: string[]; ecommerce: boolean; pages: string[] };

const infos = import.meta.glob<Omit<DesignInfo, "id">>("../../front/src/designs/*/design.json", { eager: true, import: "default" });
const packs = import.meta.glob<Record<string, unknown>>("../../front/src/designs/*/pack.json", { eager: true, import: "default" });
const idOf = (path: string) => path.split("/").at(-2)!;

const DESIGNS: Record<string, DesignInfo> = Object.fromEntries(Object.entries(infos).map(([path, info]) => [idOf(path), { ...info, id: idOf(path) }]));
const PACKS: Record<string, Record<string, unknown>> = Object.fromEntries(Object.entries(packs).map(([path, pack]) => [idOf(path), pack]));

export function designOf(id: string | null | undefined): DesignInfo | null {
	return id && DESIGNS[id] ? DESIGNS[id] : null;
}

export function packOf(id: string): Record<string, unknown> | null {
	return PACKS[id] ?? null;
}
