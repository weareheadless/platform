/**
 * The design's own assets, imported so Astro serves them hashed from `_front`.
 *
 * The reel recordings and posters are the studio's real portfolio, bundled with the pack so
 * the starter renders exactly like the source site. `studio_hero`'s `reel_slides` repeater
 * carries a `key` naming one of these examples (and optional `poster`/`film` overrides for a
 * site that brings its own work).
 */
const stills720 = import.meta.glob("./assets/reel/*-720.webp", { eager: true, query: "?url", import: "default" }) as Record<string, string>;
const stills1440 = import.meta.glob("./assets/reel/*-1440.webp", { eager: true, query: "?url", import: "default" }) as Record<string, string>;
const films = import.meta.glob("./assets/reel/*-scroll-1280.mp4", { eager: true, query: "?url", import: "default" }) as Record<string, string>;
const pngs = import.meta.glob("./assets/*.png", { eager: true, query: "?url", import: "default" }) as Record<string, string>;

const byName = (files: Record<string, string>) =>
	Object.fromEntries(Object.entries(files).map(([path, url]) => [path.split("/").pop()!.replace(/-\d+\.webp$|\.png$/, ""), url]));

const S720 = byName(stills720);
const S1440 = byName(stills1440);
const FILM = Object.fromEntries(Object.entries(films).map(([path, url]) => [path.split("/").pop()!.replace(/-scroll-1280\.mp4$/, ""), url]));

/** The example work bundled with the pack, in the order the reel shows them. */
export const REEL_KEYS = ["susi", "casamigo", "inmersion", "astridrincon", "atelier", "oceanicvibes", "alaguillotine", "superincompetence"];

export const reelStill = (key: string, width: 720 | 1440): string | undefined => (width === 720 ? S720 : S1440)[key];
export const reelFilm = (key: string): string | undefined => FILM[key];

export const brandMark = byName(pngs)["brand-mark"];
export const brandFrame = byName(pngs)["brand-mark-frame"];
export const brandFigure = byName(pngs)["brand-mark-figure"];
