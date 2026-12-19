/**
 * A plate: the pre-rendered still of a place, and the projection that puts a pin on it.
 *
 * The plates are rendered once by the plates pipeline, vendored under
 * front/vendor/atlas-plates/<set>/, and indexed at build time by
 * scripts/build-plate-index.mjs. `astro build` emits them as front assets under
 * /_front/atlas-plates/<set>/, so a page can look one up without a filesystem, a
 * tile or a map library. The projection is the plate's own homography: it maps
 * a lon/lat to a pixel in the plate image, which the page turns into a percentage.
 */
import index from "./plate-index.json";

export type PlateKind = "coast" | "town" | "listing";

type PlateEntry = {
	kind: PlateKind;
	slug: string;
	w?: number;
	h?: number;
	widths?: number[];
	files?: Record<string, { avif: string; webp: string }>;
	h9?: number[];
	fallback?: string | null;
	attribution?: string;
	town?: string | null;
	title?: string | null;
};

export type Plate = {
	key: string;
	kind: PlateKind;
	base: string;
	w: number;
	h: number;
	widths: number[];
	files: Record<string, { avif: string; webp: string }>;
	hom: number[];
	attribution: string;
	town: string | null;
	title: string | null;
};

const data = index as unknown as { set: string; base: string; plates: Record<string, PlateEntry> };

export const PLATE_SET = data.set;

function resolve(key: string, seen = 0): Plate | null {
	const entry = data.plates[key];
	if (!entry || seen > 3) return null;
	if (entry.fallback) return resolve(entry.fallback, seen + 1);
	if (!entry.w || !entry.h || !entry.h9 || !entry.files) return null;
	return {
		key,
		kind: entry.kind,
		base: data.base,
		w: entry.w,
		h: entry.h,
		widths: entry.widths ?? [entry.w],
		files: entry.files,
		hom: entry.h9,
		attribution: entry.attribution ?? "",
		town: entry.town ?? null,
		title: entry.title ?? null,
	};
}

/** The plate for a page: a listing's own, its town's when it has no coordinates, or the coast. */
export function plateFor(kind: PlateKind, slug: string | null | undefined): Plate | null {
	if (!slug) return null;
	const own = resolve(`${kind}/${slug}`);
	if (own) return own;
	if (kind === "listing") return null;
	return resolve(`town/${slug}`) ?? resolve("coast/coast");
}

export function coastPlate(): Plate | null {
	return resolve("coast/coast");
}

/** Plate pixels for a coordinate: the homography, exactly as the renderer recorded it. */
export function platePoint(plate: Plate, lng: number, lat: number): { x: number; y: number } {
	const [h0, h1, h2, h3, h4, h5, h6, h7, h8] = plate.hom;
	const w = h6 * lng + h7 * lat + h8;
	if (!w) return { x: plate.w / 2, y: plate.h / 2 };
	return { x: (h0 * lng + h1 * lat + h2) / w, y: (h3 * lng + h4 * lat + h5) / w };
}

/** The same point as a percentage of the plate, which is what the page positions with. */
export function platePercent(plate: Plate, lng: number, lat: number): { x: number; y: number } {
	const point = platePoint(plate, lng, lat);
	return { x: (point.x / plate.w) * 100, y: (point.y / plate.h) * 100 };
}

export function srcset(plate: Plate, format: "avif" | "webp"): string {
	return plate.widths
		.filter((width) => plate.files[String(width)])
		.map((width) => `${plate.base}${plate.files[String(width)]![format]} ${width}w`)
		.join(", ");
}

export function plateSrc(plate: Plate, format: "avif" | "webp"): string {
	const width = Math.max(...plate.widths);
	return `${plate.base}${plate.files[String(width)]![format]}`;
}

/** True when the coordinate lands inside the plate's frame (with a margin of a few percent). */
export function insidePlate(plate: Plate, lng: number, lat: number, margin = 4): boolean {
	const point = platePercent(plate, lng, lat);
	return point.x > -margin && point.y > -margin && point.x < 100 + margin && point.y < 100 + margin;
}
