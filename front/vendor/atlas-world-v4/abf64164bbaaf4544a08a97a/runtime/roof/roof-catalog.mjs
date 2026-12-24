/*
 * Costa Atlas V4 — Riviera Maya rooftop diversity kit · catalog
 *
 * Shared, dependency-free metadata for the layout engine, the Three.js prototype
 * builder and the offline proof tools. Colours are sRGB hex here and converted to
 * linear once by the prototype builder (Three.js vertex colours are linear).
 *
 * Claim boundary: every item is GENERIC ARTISTIC URBAN DECORATION generated from
 * the building id. Nothing here is a verified feature of any real property and
 * nothing here is read from or written to listing data.
 */
export const ROOF_KIT_SCHEMA = "atlas-v4-roof-kit/1";
export const ROOF_BATCH_SCHEMA = "atlas-v4-roof-batch/1";
export const ROOF_KIT_VERSION = "roof-kit-1.2.0";
export const HASH_NS = "roof-kit|1";

/* ------------------------------------------------------------------ palette
 * Neutral warm Riviera Maya materials. Kept deliberately low-saturation so the
 * roofscape reads as limestone / sand / chukum / timber / thatch / off-white
 * canvas, with restrained terracotta, ochre, green and turquoise accents.
 */
export const PALETTE = {
	// palapa
	thatchSun: "#d5b983", thatchMid: "#bf9c68", thatchDark: "#94764c",
	timber: "#8b6a48", timberDark: "#6d5238", timberLight: "#a78560",
	// shade sails
	canvasIvory: "#e9dcc2", canvasSand: "#d3b98c", canvasClay: "#c47a55",
	canvasEdge: "#b9a888",
	// garden
	planterChukum: "#c7a482", planterStone: "#d2cab8", soil: "#6b5540",
	leafDark: "#53703f", leafMid: "#6f8e4e", leafLight: "#8ea65f", leafOlive: "#9aa968",
	flowerPink: "#c95f7e", flowerCoral: "#d9826a", flowerWhite: "#ece4d2",
	potClay: "#bf8f6c", potStone: "#cfc7b5",
	// hammock
	hamCream: "#ece0c6", hamClay: "#c47250", hamOchre: "#d6a24e", hamSand: "#d9c7a2",
	// utilities
	tinacoBeige: "#d6cdbc", tinacoDark: "#4f5354", tinacoLid: "#e9e3d4", tinacoBand: "#b9ae99",
	acBody: "#d2cfc5", acTop: "#dedbd1", acGrille: "#5f6567", acBase: "#b5b1a6",
	// pool / deck
	poolCoping: "#e7e0cf", poolOuter: "#cbc2ae", poolInner: "#b9ddd2", poolStep: "#dcd5c4",
	waterDeep: "#2f9da5", waterMid: "#45b7b7", waterShallow: "#7fd5cb", waterEdge: "#a7e2d8",
	loungeCushion: "#ece3cf", loungeFrame: "#8a6a48",
	metalDark: "#5a5f60", cable: "#8e8778",
	accessWall: "#c7a482", accessTop: "#d2cab8", accessDoor: "#6d5238",
	thatchLight: "#dcc391", thatchWarm: "#c9a56e", thatchShade: "#a88657",
	// quiet roofscape service props / lightweight deck furniture
	planterLeaf: "#6f8e4e", planterLeafLight: "#8ea65f",
};

/* Archive roof ramp (matches city/offline/bake_city.mjs). Parapet lips are derived from the
 * real building roof value so every lip sits slightly lighter inside / darker outside than
 * its own roof paint; never a random accent colour. */
export const ROOF_RAMP = {
	stops: [0, 0.294, 0.577, 0.76, 0.924, 1],
	roofHex: ["#fbfaf4", "#f2ece0", "#e2dbc9", "#cfc8b6", "#bcb5a3", "#a9a291"],
	terracotta: "#dd7448",
};
const _s2l = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
const _hexBytes = (hex) => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
export function lipColorLin(roofValue, inner) {
	const rv = Number.isFinite(Number(roofValue)) ? Number(roofValue) : 128;
	let raw;
	if (rv === 255) raw = _hexBytes(ROOF_RAMP.terracotta);
	else {
		const t = Math.max(0, Math.min(1, rv / 255));
		const stops = ROOF_RAMP.stops, hexes = ROOF_RAMP.roofHex;
		let i = 0;
		while (i < stops.length - 2 && t > stops[i + 1]) i++;
		const f = (t - stops[i]) / (stops[i + 1] - stops[i]);
		const a = _hexBytes(hexes[i]), b = _hexBytes(hexes[i + 1]);
		raw = [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
	}
	const k = inner ? 1.09 : 0.88;
	return [_s2l(Math.min(255, raw[0] * k)), _s2l(Math.min(255, raw[1] * k)), _s2l(Math.min(255, raw[2] * k))];
}

/* ------------------------------------------------------------------ config
 * All tuning lives here; runtime and bake read the same object.
 */
export const KIT_CONFIG = {
	schema: ROOF_KIT_SCHEMA,
	version: ROOF_KIT_VERSION,
	maxTopAboveDeckM: 3.9,           // hard height constraint: no item may exceed deck + this
	roofEdgeSetbackM: 0.42,          // minimum distance from any item footprint to roof edge / hole / obstacle
	itemGapM: 0.30,                  // minimum gap between two placed items
	stepCapMarginM: 0.35,            // keep-out margin around the baked city step-cap volumes
	canopyMarginM: 0.30,             // keep-out margin around real tree / canopy-volume circles
	floorLiftM: 0.012,               // anti-z-fight lift of every base above the roof deck
	slopeToleranceM: 0.06,           // max elevation spread across one item's footprint
	maxFlatPlaceableAreaM2: 4200,    // larger footprints (macro parcels) get no props
	// eligibility + scene-wide sparsity (conditional probabilities in layoutBuilding)
	prob: {
		// one coherent archetype per building (see layoutBuilding / classifyBuilding)
		palapaRoof: 0.58, condo: 0.88, hotelBeach: 0.24, commercial: 0.14, terrace: 0.48,
		serviceBox: 0.90, serviceSecondTinaco: 0.42,
		beachPalapa: 0.19, beachSecond: 0.55, beachThird: 0.20,
	},
	// deterministic archetype thresholds (metres / m2 / ratios; position via ctx.site)
	archetype: {
		palapaMaxShoreM: 380, palapaMaxHeightM: 9.6, palapaMinAreaM2: 24, palapaMaxAreaM2: 280,
		palapaMinSideM: 2.8, palapaMinRatio: 0.52, palapaMaxAspect: 2.9,
		// Tulum norm: 3+ storeys or a large footprint gets the composed pool-deck roof when it fits.
		condoMinFloors: 3, condoLargeAreaM2: 150, condoMinAreaM2: 58, condoMinSideM: 4.2, condoMinLongM: 5.4,
		condoMinRatio: 0.58, condoMaxAspect: 3.2,
		hotelMaxShoreM: 520, hotelMinAreaM2: 90, hotelMinSideM: 4.6, hotelMinRatio: 0.60, hotelMaxAspect: 3.1,
		commercialMajorRoadM: 50, commercialMinAreaM2: 120, commercialByRoadM: 25, commercialByRoadMinAreaM2: 80,
		commercialLargeAreaM2: 300, commercialLargeRoadM: 90, commercialWideRoadM: 75, commercialWideAreaM2: 220, commercialMinHeightM: 6, commercialMaxHeightM: 18,
		terraceMinAreaM2: 30, terraceMinSideM: 2.9, terraceMaxHeightM: 14,
		terraceLargeAreaM2: 120,
		beachMinShoreM: 22, beachMaxShoreM: 360, beachMaxHeightM: 10, beachMinAreaM2: 22, beachMaxAreaM2: 520,
	},
	// per-prototype scale range (uniform in X/Z/Y; footprints scale with it)
	prototypes: {
		palapa: { shape: "circle", r: 1.58, h: 3.15, material: "solid", kind: "shade", scale: [0.86, 1.12] },
		pergola: { shape: "rect", hx: 1.35, hz: 0.80, h: 2.10, material: "solid", kind: "shade", scale: [0.86, 1.14] },
		"malla4:ivory": { shape: "rect", hx: 2.2, hz: 1.7, h: 2.68, material: "solid", kind: "shade", scale: [0.9, 1.1] },
		"malla4:sand": { shape: "rect", hx: 2.2, hz: 1.7, h: 2.68, material: "solid", kind: "shade", scale: [0.9, 1.1] },
		"malla4:clay": { shape: "rect", hx: 2.2, hz: 1.7, h: 2.68, material: "solid", kind: "shade", scale: [0.9, 1.1] },
		"malla3:ivory": { shape: "poly", pts: [[2.25, 1.4], [-2.15, 1.25], [-0.15, -2.02]], h: 2.72, material: "solid", kind: "shade", scale: [0.9, 1.1] },
		"malla3:sand": { shape: "poly", pts: [[2.25, 1.4], [-2.15, 1.25], [-0.15, -2.02]], h: 2.72, material: "solid", kind: "shade", scale: [0.9, 1.1] },
		"garden:bed": { shape: "rect", hx: 1.1, hz: 0.52, h: 1.18, material: "solid", kind: "garden", scale: [0.88, 1.14] },
		"garden:bed:flower": { shape: "rect", hx: 1.1, hz: 0.52, h: 1.22, material: "solid", kind: "garden", scale: [0.88, 1.14] },
		"garden:pot": { shape: "circle", r: 0.44, h: 1.28, material: "solid", kind: "garden", scale: [0.9, 1.18] },
		"hammock:cream": { shape: "rect", hx: 1.72, hz: 0.52, h: 2.08, material: "solid", kind: "hammock", scale: [0.9, 1.08] },
		"hammock:ochre": { shape: "rect", hx: 1.72, hz: 0.52, h: 2.08, material: "solid", kind: "hammock", scale: [0.9, 1.08] },
		"tinaco:beige": { shape: "circle", r: 0.82, h: 2.2, material: "solid", kind: "utility", scale: [0.9, 1.08] },
		"tinaco:dark": { shape: "circle", r: 0.82, h: 2.2, material: "solid", kind: "utility", scale: [0.9, 1.08] },
		"tinaco:elevated": { shape: "circle", r: 0.86, h: 2.26, material: "solid", kind: "utility", scale: [0.9, 1.06] },
		"ac:unit": { shape: "rect", hx: 0.52, hz: 0.28, h: 0.78, material: "solid", kind: "utility", scale: [0.92, 1.08] },
		"lounger": { shape: "rect", hx: 1.0, hz: 0.4, h: 0.76, material: "solid", kind: "deck", scale: [0.92, 1.06] },
		"lounger:deck": { shape: "rect", hx: 0.98, hz: 0.37, h: 0.72, material: "solid", kind: "deck", scale: [0.82, 1.06] },
		"tinaco:roof:beige": { shape: "circle", r: 0.68, h: 2.06, material: "solid", kind: "utility", scale: [0.9, 1.08] },
		"tinaco:roof:dark": { shape: "circle", r: 0.68, h: 2.06, material: "solid", kind: "utility", scale: [0.9, 1.08] },
		"planter:long": { shape: "rect", hx: 1.05, hz: 0.40, h: 0.95, material: "solid", kind: "garden", scale: [0.86, 1.15] },
		"pool:plunge": { shape: "rect", hx: 1.6, hz: 2.4, h: 0.37, material: "solid+water", kind: "pool", scale: [0.92, 1.04] },
		"pool:lap": { shape: "rect", hx: 1.3, hz: 3.1, h: 0.37, material: "solid+water", kind: "pool", scale: [0.92, 1.04] },
		"pool:round": { shape: "circle", r: 1.95, h: 0.37, material: "solid+water", kind: "pool", scale: [0.92, 1.04] },
		"service:box": { shape: "rect", hx: 1.15, hz: 0.88, h: 1.85, material: "solid", kind: "utility", scale: [0.94, 1.06] },
		"ac:roof:unit": { shape: "rect", hx: 0.50, hz: 0.32, h: 0.78, material: "solid", kind: "utility", scale: [0.92, 1.08] },
		"palapa:roof": { shape: "rect", hx: 3.3, hz: 2.1, h: 1.9, material: "solid", kind: "thatch", scale: [0.78, 1.45] },
		"palapa:roof:deep": { shape: "rect", hx: 2.15, hz: 3.1, h: 1.95, material: "solid", kind: "thatch", scale: [0.78, 1.45] },
		"palapa:roof:square": { shape: "rect", hx: 2.65, hz: 2.65, h: 1.85, material: "solid", kind: "thatch", scale: [0.78, 1.45] },
		"palapa:umbrella": { shape: "circle", r: 1.5, h: 2.55, material: "solid", kind: "beach", scale: [0.86, 1.12] },
	},
	// measured triangle counts per prototype (kept in sync with buildPrototypeGeometries; test-kit enforces the budget)
	estTris: {
		palapa: 40, pergola: 22, "malla4:ivory": 18, "malla4:sand": 18, "malla4:clay": 18,
		"malla3:ivory": 15, "malla3:sand": 15, "garden:bed": 56, "garden:bed:flower": 56,
		"garden:pot": 40, "hammock:cream": 28, "hammock:ochre": 28, "tinaco:beige": 50,
		"tinaco:dark": 50, "tinaco:elevated": 70, "ac:unit": 32, lounger: 32,
		"pool:plunge": 32, "pool:lap": 32, "pool:round": 42,
		"service:box": 12, "palapa:roof": 42, "palapa:roof:deep": 42, "palapa:roof:square": 42, "palapa:umbrella": 32,
		"lounger:deck": 10, "tinaco:roof:beige": 15, "tinaco:roof:dark": 15, "planter:long": 12, "ac:roof:unit": 12,
	},
};

export const PROTOTYPE_NAMES = Object.keys(KIT_CONFIG.prototypes);
export const CANVAS_VARIANTS = ["malla4:ivory", "malla4:sand", "malla4:clay", "malla3:ivory", "malla3:sand"];

/* Shape footprint polygon in prototype-local coordinates (x, z), scaled by s. */
export function footprintLocal(meta) {
	if (meta.shape === "rect") return [[-meta.hx, -meta.hz], [meta.hx, -meta.hz], [meta.hx, meta.hz], [-meta.hx, meta.hz]];
	if (meta.shape === "poly") return meta.pts.map((p) => [p[0], p[1]]);
	const n = 10, pts = [];
	for (let i = 0; i < n; i++) { const a = (i / n) * Math.PI * 2; pts.push([Math.cos(a) * meta.r, Math.sin(a) * meta.r]); }
	return pts;
}
