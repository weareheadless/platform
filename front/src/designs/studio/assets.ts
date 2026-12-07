/**
 * The design's own assets, imported so Astro serves them hashed from `_front`.
 *
 * Only the brand mark is bundled — the stickman's stage in the pill nav. The work is shown as
 * performance data, not screenshots, so no site images or recordings ship with the design.
 */
const pngs = import.meta.glob("./assets/*.png", { eager: true, query: "?url", import: "default" }) as Record<string, string>;

const byName = (files: Record<string, string>) =>
	Object.fromEntries(Object.entries(files).map(([path, url]) => [path.split("/").pop()!.replace(/\.png$/, ""), url]));

const P = byName(pngs);

export const brandMark = P["brand-mark"];
export const brandFrame = P["brand-mark-frame"];
export const brandFigure = P["brand-mark-figure"];
