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
export const ROOF_KIT_VERSION = "roof-kit-1.0.0";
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
};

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
		poolBase: 0.026, poolArea260: 0.040, poolArea520: 0.075, poolTall: 0.018,
		palapa: 0.075, palapaArea180: 0.080, palapaMacro: 0.060,
		malla: 0.100, mallaArea160: 0.050,
		garden: 0.105, gardenArea180: 0.055,
		serviceTinaco: 0.105, serviceTinacoElevated: 0.120,
		serviceAc: 0.085,
		hammockWithPalapa: 0.46,
		mallaTriangle: 0.32,
		secondMalla: 0.28,
	},
	// per-prototype scale range (uniform in X/Z/Y; footprints scale with it)
	prototypes: {
		palapa: { shape: "circle", r: 1.58, h: 3.15, material: "solid", kind: "shade", scale: [0.86, 1.12] },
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
		"pool:plunge": { shape: "rect", hx: 1.6, hz: 2.4, h: 0.37, material: "solid+water", kind: "pool", scale: [0.92, 1.04] },
		"pool:lap": { shape: "rect", hx: 1.3, hz: 3.1, h: 0.37, material: "solid+water", kind: "pool", scale: [0.92, 1.04] },
		"pool:round": { shape: "circle", r: 1.95, h: 0.37, material: "solid+water", kind: "pool", scale: [0.92, 1.04] },
	},
	// measured triangle counts per prototype (kept in sync with buildPrototypeGeometries; test-kit enforces the budget)
	estTris: {
		palapa: 56, "malla4:ivory": 56, "malla4:sand": 56, "malla4:clay": 56,
		"malla3:ivory": 33, "malla3:sand": 33, "garden:bed": 56, "garden:bed:flower": 56,
		"garden:pot": 40, "hammock:cream": 28, "hammock:ochre": 28, "tinaco:beige": 50,
		"tinaco:dark": 50, "tinaco:elevated": 70, "ac:unit": 32, lounger: 32,
		"pool:plunge": 32, "pool:lap": 32, "pool:round": 56,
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
