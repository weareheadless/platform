/**
 * The clock palette: one material system sampled by the sun's elevation.
 *
 * Every paint value the model look owns is a keyframe here — sky, ground, water, walls, roads,
 * openings, labels, the sea pass and the two light blocks. The door is the sun's elevation, so
 * the town moves from night to dawn to noon to dusk continuously rather than in named modes.
 * The landscape look never calls this file; its stills are unchanged.
 *
 * The night state is the first model pass (ink ground, black sea, pale bone) with one material
 * correction from the second pass: the walls are bone, not tan. The day state is the second
 * pass. Both are samples of the same curve, not separate skins.
 */

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const smoothstep = (a, b, x) => {
	const t = clamp((x - a) / (b - a), 0, 1);
	return t * t * (3 - 2 * t);
};

function hexRgb(hex) {
	const n = parseInt(hex.slice(1), 16);
	return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
function rgbHex(rgb) {
	return `#${rgb.map((v) => Math.round(clamp(v, 0, 255)).toString(16).padStart(2, "0")).join("")}`;
}
function mixHex(a, b, t) {
	const A = hexRgb(a);
	const B = hexRgb(b);
	return rgbHex(A.map((v, i) => v + (B[i] - v) * t));
}
function mixNumber(a, b, t) {
	return a + (b - a) * t;
}
function mixArray(a, b, t) {
	return a.map((v, i) => v + (b[i] - v) * t);
}
function mixHexArray(a, b, t) {
	return a.map((v, i) => mixHex(v, b[i], t));
}

const NIGHT = {
	name: "night",
	// R9: the reference's night is a dark town with lit windows, not a pale model under a lamp.
	// The roofs and walls sit around L* 25 (85 % of the reference's building pixels are below
	// 40), the ground at L* 16 and the sea a deep blue; the windows and the street lamps are the
	// frame's only bright values. Colours below are the hour's own, and dusk/sunset/golden
	// override them, so the day and the landscape look are untouched.
	// R9: measured against the concept, whose sky is a deep blue-violet over a violet-pink band.
	// The previous mauve-warm pair rendered a dusty rose (100,83,85 against the reference's
	// 42,40,85 at the top of the frame).
	sky: { skyColor: "#1a1638", horizonColor: "#533f63", fogColor: "#241d3c", skyHorizonBlend: 0.42, horizonFogBlend: 0.7, atmosphereBlend: 0.28 },
	bg: "#0c0a10",
	earth: "#1b1e19",
	land: "#1b1e19",
	landcover: { opacity: 0.5, min: 0.06, max: 0.24, contrast: 0.24, saturation: -0.8 },
	vegetation: { dark: "#1d241f", mid: "#232c25", park: "#2a332b", opacity: 0.6 },
	canopy: { opacity: 0.35, min: 0.0, max: 0.10, contrast: 0.3 },
	// The real canopy crowns. Night is a deep green with a floor that keeps it off black; the
	// warm window and street light stay the frame's only bright values. `ambient` is the floor
	// as a fraction of the leaf, `topGain` the extra leaf on upward faces (the sunlit top).
	trees: { leaf: "#2b3a2e", trunk: "#3d3428", contact: "#0a100c", contactAlpha: 0.34, ambient: 0.70, topGain: 0.04 },
	// The real cast shadows (`shadow-layer.mjs`): one colour and one alpha per keyframe, nothing
	// hard-coded in the layer. Night has no sun to cast from, so the alpha is 0 and the layer
	// draws and fetches nothing.
	shadow: { color: "#1e2228", alpha: 0 },
	beach: "#4e4a40",
	water: "#0a1422",
	shallow: "#13202e",
	sand: "#4e4a40",
	surf: "#8fa0ac",
	coast: "#46586a",
	// R9: the reference's night roads are lit bands, not black ribbons — the street is where the
	// town's light sits after dark, and it is most of the frame's warm area. The carriageway takes
	// a warm mid; the casing stays dark so a street still has an edge.
	casing: "#1b1208",
	road: "#7a5c38",
	walk: "#6f563a",
	walkEdge: "#3a2a18",
	// R9: the coast's roofs are the style's near-neutral value ramp and the roof detail
	// (rims, ridges, gear) its pale variants; both are paint from the archive's `roof` value and
	// were never clocked, so at night they stayed daylight pale under the warm lamp. The hour
	// gets its own value ramp of the same shape: dark warm grey, still neutral in value.
	walls: ["#4c4539", "#463f34", "#3f3930", "#38322a", "#312c25"],
	flat: "#3a352d",
	roofs: ["#4b463e", "#46423a", "#413d35", "#3b3730", "#35312a", "#2f2b25"],
	roofRim: ["#5c564c", "#575248", "#524d43", "#4c473e", "#464138", "#403b33"],
	roofRidge: ["#525049", "#4d4b45", "#484640", "#43413b", "#3e3c37", "#393732"],
	roofGear: { tinaco: "#6a665e", bulkhead: "#5a564f", ac: "#4a4742" },
	roofTerracotta: "#6e3f2a",
	light: { color: "#fff4e4", intensity: 0.30 },
	mesh: { skyColor: "#5d6b82", skyFill: 0.16, desat: 0.50 },
	// R9, second pass: the measured sea read b* -4.5 where the reference sits at -16, so the
	// blue is given more chroma and less value rather than more lightness.
	sea: { deep: [0.002, 0.007, 0.068], far: [0.006, 0.020, 0.148], warm: [0.62, 0.70, 0.90], edge: [0.16, 0.22, 0.44], pathGain: 0.22, horizonGain: 0.62, greenInvert: 1, waterLo: 0.006, waterHi: 0.026, greenLo: 0.040, greenHi: 0.060 },
	openings: { color: "#ffdc95", door: "#d9813a", opacity: 1 },
	labels: { text: "#f6e8d2", halo: "#0a0f12", roadText: "#e8cfa8", roadHalo: "#0a0f12" },
	// R9: the roof mesh no longer glows warm by night. The emissive term is a thin warm floor
	// only: at 0.85 it flattened the whole town into one pale model, because every face then
	// carried the same light. The windows are the light source after dark.
	emissive: 0.03,
	emissiveColor: "#ffb877",
	shadeBase: 0.82,
	// The living miniature (`miniature-layer.mjs`): lens, grade, grounding and sea motion. The
	// night keeps its look: no tint, no lift, only the lens's own soft vignette.
	// R6b, on the owner's verdict: there is no top band any more (the sea and the far shore stay
	// crisp), the sharp band is wider (0.28 of the frame either side of the focus row), the
	// near-edge blur is roughly half of what it was (spread 1.15 + disc 4.0 at half-res, 7.7 CSS
	// px at full strength against 17.4), and full strength is reached only in the last ~2%.
	miniature: {
		tint: [1, 1, 1], lift: [0, 0, 0], vignette: 0.16,
		lens: 1, band: 0.28, rampUp: 0.30, rampDown: 0.20, spread: 1.15, disc: 4.0,
		ao: "#05070a", aoOpacity: 0.4, aoWidth: 1,
		// R6b: the moonlit sea is a dark field with a sprinkle of path glints, not a snowfield
		// (the day key raises this to 0.8 and the dusk keys to 0.9).
		sparkle: 0.12, swell: 0.5,
	},
};

const DUSK = {
	...NIGHT,
	name: "dusk",
	sky: { skyColor: "#4a4060", horizonColor: "#d5764a", fogColor: "#6e5b5d", skyHorizonBlend: 0.55, horizonFogBlend: 0.8, atmosphereBlend: 0.4 },
	bg: "#161016",
	earth: "#5a3a20",
	land: "#5a3a20",
	landcover: { opacity: 0.42, min: 0.08, max: 0.26, contrast: 0.2, saturation: -0.7 },
	vegetation: { dark: "#684422", mid: "#784e28", park: "#885830", opacity: 0.7 },
	canopy: { opacity: 0.4, min: 0.0, max: 0.14, contrast: 0.32 },
	shadow: { color: "#1e2228", alpha: 0 },
	water: "#0a1a20",
	shallow: "#122630",
	surf: "#cfc6b6",
	coast: "#7a8078",
	casing: "#e0a060",
	road: "#e8c9a0",
	walk: "#f0d8b0",
	walkEdge: "#7a5a3a",
	walls: ["#f6ead5", "#ecdcbf", "#dfcba8", "#cbb58e", "#b59d77"],
	flat: "#e6dcc8",
	light: { color: "#ffe0c4", intensity: 0.30 },
	mesh: { skyColor: "#b2b6c8", skyFill: 0.48, desat: 0.25 },
	sea: { deep: [0.0005, 0.0012, 0.0018], far: [0.006, 0.014, 0.021], warm: [1.0, 0.58, 0.34], edge: [0.82, 0.60, 0.42], pathGain: 0.40, horizonGain: 0.95, greenInvert: 0, waterLo: 0.010, waterHi: 0.030, greenLo: 0.025, greenHi: 0.065 },
	openings: { color: "#ffd39a", door: "#d99a5e", opacity: 1 },
	emissive: 0.8,
};

const SUNSET = {
	...DUSK,
	name: "sunset",
	sky: { skyColor: "#7f93b2", horizonColor: "#ff9f60", fogColor: "#c99277", skyHorizonBlend: 0.6, horizonFogBlend: 0.85, atmosphereBlend: 0.35 },
	bg: "#171116",
	earth: "#221916",
	land: "#221916",
	landcover: { opacity: 0.65, min: 0.06, max: 0.34, contrast: 0.2, saturation: -0.22 },
	vegetation: { dark: "#2a3b2a", mid: "#3a4c34", park: "#4a5c40", opacity: 0.88 },
	canopy: { opacity: 0.7, min: 0.0, max: 0.17, contrast: 0.3 },
	trees: { leaf: "#3f5c34", trunk: "#4a3d2d", contact: "#101810", contactAlpha: 0.32, ambient: 0.38, topGain: 0.06 },
	shadow: { color: "#221f1c", alpha: 0.05 },
	water: "#0c2026",
	shallow: "#16303a",
	casing: "#c98a5a",
	road: "#e8c9a0",
	walk: "#f0d8b0",
	walkEdge: "#7a5a3a",
	walls: ["#f8ecd6", "#f0dfc0", "#e3ceab", "#d0b88f", "#b9a078"],
	flat: "#eee2cc",
	light: { color: "#ffd0a8", intensity: 0.32 },
	mesh: { skyColor: "#c0b8bc", skyFill: 0.55, desat: 0.3 },
	sea: { deep: [0.0008, 0.0018, 0.0026], far: [0.008, 0.018, 0.026], warm: [1.0, 0.55, 0.30], edge: [0.92, 0.64, 0.43], pathGain: 0.5, horizonGain: 1.0, greenInvert: 0, waterLo: 0.010, waterHi: 0.030, greenLo: 0.025, greenHi: 0.065 },
	openings: { color: "#ffd9a4", door: "#d99a5e", opacity: 1 },
	emissive: 0.5,
	miniature: { ...NIGHT.miniature, tint: [1.0, 0.95, 0.87], lift: [0.025, 0.015, 0.002], vignette: 0.22, ao: "#2a1a10", aoOpacity: 0.4, sparkle: 0.9, swell: 0.6 },
};

const GOLDEN = {
	...SUNSET,
	name: "golden",
	sky: { skyColor: "#a9c0d8", horizonColor: "#ffcf9a", fogColor: "#f5d2b0", skyHorizonBlend: 0.62, horizonFogBlend: 0.7, atmosphereBlend: 0.18 },
	bg: "#17120f",
	earth: "#2a2118",
	land: "#2a2118",
	landcover: { opacity: 0.8, min: 0.06, max: 0.40, contrast: 0.18, saturation: -0.1 },
	vegetation: { dark: "#33452f", mid: "#43573a", park: "#536546", opacity: 0.86 },
	canopy: { opacity: 0.74, min: 0.0, max: 0.18, contrast: 0.3 },
	trees: { leaf: "#6f8c45", trunk: "#6a553d", contact: "#1a2618", contactAlpha: 0.30, ambient: 0.14, topGain: 0.10 },
	shadow: { color: "#242220", alpha: 0.17 },
	water: "#0a2228",
	shallow: "#19323c",
	casing: "#8a6a48",
	road: "#d8c0a0",
	walk: "#f4ecda",
	walkEdge: "#6a5a40",
	walls: ["#f6e9d0", "#eedcba", "#e0c9a2", "#ccb285", "#b59a6f"],
	flat: "#eadfc9",
	light: { color: "#ffe2c4", intensity: 0.34 },
	mesh: { skyColor: "#b8c5d4", skyFill: 0.62, desat: 0.32 },
	sea: { deep: [0.0006, 0.0014, 0.0022], far: [0.007, 0.016, 0.023], warm: [1.0, 0.66, 0.40], edge: [0.88, 0.74, 0.56], pathGain: 0.46, horizonGain: 1.0, greenInvert: 0, waterLo: 0.006, waterHi: 0.024, greenLo: 0.020, greenHi: 0.060 },
	openings: { color: "#e8c08a", door: "#c98d58", opacity: 0.7 },
	emissive: 0.25,
	miniature: { ...NIGHT.miniature, tint: [1.0, 0.955, 0.88], lift: [0.02, 0.01, 0.0], vignette: 0.22, ao: "#2a1d12", aoOpacity: 0.4, sparkle: 0.9, swell: 0.6 },
};

const LANDSCAPE_DAY = {
	...GOLDEN,
	name: "day",
	sky: { skyColor: "#bed6e8", horizonColor: "#f2e6d4", fogColor: "#f4e9da", skyHorizonBlend: 0.62, horizonFogBlend: 0.6, atmosphereBlend: 0.16 },
	bg: "#0b1418",
	earth: "#20291f",
	land: "#20291f",
	landcover: { opacity: 1, min: 0.08, max: 0.46, contrast: 0.16, saturation: -0.08 },
	vegetation: { dark: "#2f4a37", mid: "#42604a", park: "#57705a", opacity: 0.84 },
	canopy: { opacity: 0.76, min: 0.0, max: 0.2, contrast: 0.28 },
	shadow: { color: "#242220", alpha: 0.20 },
	water: "#0a2a30",
	shallow: "#1a4a4a",
	surf: "#eee8d8",
	coast: "#c8dceb",
	casing: "#070d10",
	road: "#e8dfc9",
	walk: "#f8e8c8",
	walkEdge: "#6a5f50",
	walls: ["#f3ecdd", "#e9e1d0", "#dcd2bf", "#cbc0aa", "#b5a98f"],
	flat: "#e9e2d2",
	light: { color: "#fff3e0", intensity: 0.30 },
	mesh: { skyColor: "#aec4e0", skyFill: 0.78, desat: 0.42 },
	sea: { deep: [0.03, 0.10, 0.11], far: [0.10, 0.28, 0.30], warm: [1.0, 0.78, 0.50], edge: [0.80, 0.84, 0.80], pathGain: 0.5, horizonGain: 1.0, greenInvert: 0, waterLo: 0.005, waterHi: 0.022, greenLo: 0.020, greenHi: 0.060 },
	openings: { color: "#5b564d", door: "#46423b", opacity: 1 },
	emissive: 0,
};

// The shipped day: the model's slate ground, dark green canopy and deep-teal sea in the clock's
// own day key. It is not an elevation override; the 16 -> 28 degree interpolation carries the
// material from golden to this key. `?day=landscape` swaps this key for LANDSCAPE_DAY.
const MODEL_DAY = {
	...LANDSCAPE_DAY,
	name: "day",
	bg: "#1c2422",
	earth: "#2a3130",
	land: "#2a3130",
	landcover: { opacity: 0.72, min: 0.08, max: 0.34, contrast: 0.2, saturation: -0.4 },
	vegetation: { dark: "#1d3327", mid: "#284634", park: "#34553f", opacity: 0.86 },
	canopy: { opacity: 0.68, min: 0.0, max: 0.18, contrast: 0.3 },
	shadow: { color: "#242220", alpha: 0.20 },
	beach: "#d8cfbb",
	water: "#0a2a30",
	shallow: "#17505a",
	sand: "#d8cfbb",
	surf: "#d8e4de",
	coast: "#b8d4d2",
	casing: "#1b2422",
	road: "#f0e4c8",
	walk: "#f8efd9",
	walkEdge: "#7a6f5c",
	walls: ["#fbf6ec", "#f6eedf", "#ede2cd", "#dbcdb6", "#c6b79e"],
	flat: "#f6ebd8",
	light: { color: "#fffaf4", intensity: 0.18 },
	mesh: { skyColor: "#aec4e0", skyFill: 0.78, desat: 0.55 },
	sea: { deep: [0.02, 0.09, 0.10], far: [0.06, 0.22, 0.24], warm: [1.0, 0.82, 0.55], edge: [0.82, 0.92, 0.90], pathGain: 0.55, horizonGain: 1.0, greenInvert: 0, waterLo: 0.005, waterHi: 0.022, greenLo: 0.020, greenHi: 0.060 },
};

// The default day is the pre-first-light Caribbean, not a new palette: turquoise water, warm
// sand and salmon ground, sunlit greens and warm limestone. The clock adds only the sun's
// warmth and its path on the sea; it may not darken, desaturate or cool this key. The values
// are the shipped `before` style's coast palette (front fd54ebae8abd), carried into the clock.
const SUNNY_DAY = {
	...GOLDEN,
	name: "day",
	sky: { skyColor: "#cfe3e8", horizonColor: "#f2ece0", fogColor: "#f2ece0", skyHorizonBlend: 0.62, horizonFogBlend: 0.6, atmosphereBlend: 0.16 },
	bg: "#e7efea",
	earth: "#f4ecdd",
	land: "#a9c69b",
	// R6: the classified ground, at identity. The archive now carries the reference's ground
	// colours itself — deep olive tree cover, pale warm built-up, sand bare (see
	// `docs/LAND_COVER.md`), because one scale can keep the town pale or the jungle dark, never
	// both. So this group is the identity map: a class hex is its colour on the frame, and the
	// z9 region entry (the reviewed first frame) is the same material as the area view, so the
	// descent no longer re-keys anything.
	landcover: { opacity: 1, min: 0.0, max: 1.0, contrast: 0.0, saturation: 0.0 },
	// A wash of OSM's landuse polygons over the classification, keyed to the archive's own tree
	// class: it must not be a pale green patch on dark olive ground. Three close shades of the
	// same material, so a polygon edge still reads as a change of canopy, not as a tint.
	vegetation: { dark: "#3c4226", mid: "#474d2c", park: "#525a36", opacity: 0.45 },
	// The tree-only mottle (`canopy-grain.pmtiles`, RGB 18,49,59 at alpha 0.30). Its paint used
	// to stretch the ink to (38,153,190) — a bright cyan wash on the canopy. Identity levels and
	// the archive's own dark ink make it what it is: shade between the crowns.
	canopy: { opacity: 0.55, min: 0.0, max: 1.0, contrast: 0.1 },
	// Lush, saturated, warm: L* ~80 with chroma ~48 in the raw leaf, against the measured
	// ground's L* ~69 and chroma ~25. The upward term takes the lit top past 80, so a crown
	// reads lighter than the ground it stands on.
	trees: { leaf: "#a8d47d", trunk: "#7d6a52", contact: "#233a22", contactAlpha: 0.28, ambient: 0.03, topGain: 0.24 },
	shadow: { color: "#242220", alpha: 0.20 },
	beach: "#f2e6c8",
	water: "#2fb7c2",
	shallow: "#9fe4dc",
	sand: "#f2e6c8",
	surf: "#f8fbf6",
	coast: "#c8dceb",
	// R4: one warm sand for every carriageway (see the style's `roadMinor`), and the casing is
	// only the night street light's pool by day above z14.
	casing: "#6f7f78",
	road: "#e0cda9",
	walk: "#f4ecda",
	walkEdge: "#12313b",
	walls: ["#f5eedd", "#ecd9b5", "#dcc094", "#bf7c4c", "#99552f"],
	flat: "#e9e2d2",
	light: { color: "#fff6ea", intensity: 0.20 },
	mesh: { skyColor: "#aec4e0", skyFill: 0.78, desat: 0.42 },
	sea: { deep: [103 / 255, 200 / 255, 198 / 255], far: [70 / 255, 178 / 255, 196 / 255], warm: [1.0, 0.82, 0.55], edge: [0.627, 0.847, 0.902], pathGain: 0.16, horizonGain: 1.0, greenInvert: 0, waterLo: 0.005, waterHi: 0.022, greenLo: 0.020, greenHi: 0.060 },
	openings: { color: "#5b564d", door: "#46423b", opacity: 1 },
	labels: { text: "#141413", halo: "#f6f1e7", roadText: "#141413", roadHalo: "#f6f1e7" },
	emissive: 0,
	// Warm low sun on a model: a little blue out of the mids, a warm lift in the shadows, a soft
	// lens vignette. Gain is <= 1 per channel (the blend path clamps), the lift restores the key.
	miniature: { ...NIGHT.miniature, tint: [1.0, 0.975, 0.955], lift: [0.03, 0.018, 0.004], vignette: 0.24, ao: "#3b2c1c", aoOpacity: 0.34, sparkle: 0.8, swell: 0.6 },
};

// The 16-degree golden key keeps its warm material. The shipped model starts its light ramp at
// 0.30 there; the landscape A/B keeps the old 0.34 so its day frames still reproduce.
const GOLDEN_16 = { ...GOLDEN, light: { ...GOLDEN.light, intensity: 0.30 } };

// The sunny day does not begin at 28 degrees: Tulum at 16:00 is 25.5 degrees, and the owner's
// acceptance is that hour. The 16-degree key therefore keeps the bright Caribbean ground and
// sea and only warms the light; the dark golden key stays below it, at 6 degrees, for sunrise
// and sunset. This is the clock adding warmth, not taking daylight away.
const SUNNY_GOLDEN = {
	...SUNNY_DAY,
	name: "golden",
	bg: "#6a5a4a",
	earth: "#b8a88a",
	land: "#9aa77e",
	sky: { skyColor: "#b8d4e0", horizonColor: "#ffd9a8", fogColor: "#f6d6b0", skyHorizonBlend: 0.62, horizonFogBlend: 0.7, atmosphereBlend: 0.18 },
	beach: "#f6e2c0",
	shallow: "#7fc8bc",
	road: "#d8c39f",
	trees: { leaf: "#7fa64d", trunk: "#766046", contact: "#1f3320", contactAlpha: 0.28, ambient: 0.08, topGain: 0.12 },
	shadow: { color: "#242220", alpha: 0.19 },
	light: { color: "#ffe2c4", intensity: 0.26 },
	sea: { ...SUNNY_DAY.sea, deep: [0.305, 0.697, 0.752], far: [0.305, 0.697, 0.752], warm: [1.0, 0.78, 0.48], edge: [0.70, 0.82, 0.80], pathGain: 0.22 },
	labels: { text: "#6a6258", halo: "#8a8274", roadText: "#6a6258", roadHalo: "#8a8274" },
	miniature: { ...SUNNY_DAY.miniature, tint: [1.0, 0.935, 0.85], lift: [0.028, 0.016, 0.002], vignette: 0.24, ao: "#30200f" },
};

// R10 material prototype: the cinematic daylight key, blended in only with `?materials=on`
// (owner-approved direction C — warm golden light, deeper contrast, richer jungle and a
// deeper teal sea). Night, dusk and the landscape look are untouched; the override fades in
// with the sun's elevation so dawn/dusk stay continuous.
const CINEMATIC_DAY = {
	sky: { ...SUNNY_DAY.sky, skyColor: "#b9d5df", horizonColor: "#efdfc4", fogColor: "#e8d8bc" },
	landcover: { opacity: 1, min: 0.02, max: 0.86, contrast: 0.2, saturation: 0.04 },
	canopy: { opacity: 0.86, min: 0.0, max: 0.28, contrast: 0.32 },
	trees: { leaf: "#7fae4d", trunk: "#5a4834", contact: "#192818", contactAlpha: 0.38, ambient: 0.02, topGain: 0.30 },
	shadow: { color: "#241f1a", alpha: 0.34 },
	beach: "#e6d3ae",
	water: "#2a9daa",
	shallow: "#84cac4",
	sand: "#e6d3ae",
	surf: "#f2efe6",
	coast: "#aac4cc",
	road: "#ceb892",
	walk: "#e9d7b4",
	walls: ["#fbf0d8", "#f0dcb9", "#dcc08f", "#c09a6d", "#9e7b59"],
	flat: "#e5d5b6",
	light: { color: "#ffe3bd", intensity: 0.36 },
	mesh: { skyColor: "#cbb694", skyFill: 0.64, desat: 0.34 },
	sea: {
		...SUNNY_DAY.sea,
		deep: [0.28, 0.66, 0.73],
		far: [0.15, 0.48, 0.62],
		warm: [1.0, 0.80, 0.52],
		edge: [0.57, 0.78, 0.82],
		pathGain: 0.36,
		horizonGain: 0.9,
	},
	miniature: {
		...SUNNY_DAY.miniature,
		tint: [1.045, 0.965, 0.845],
		lift: [0.012, 0.006, 0.0],
		vignette: 0.36,
		ao: "#1f150d",
		aoOpacity: 0.58,
		sparkle: 1.45,
		swell: 0.6,
		// Calibrated against the C reference on the 01 close-day pose:
		// full exposure, a stronger contrast around the 0.34 pivot (shader), and
		// a desaturated grade so the warm tint stays in the tan/olive range.
		exposure: 1.06,
		contrast: 1.32,
		saturation: 0.57,
	},
};

function cinematicBlend(out, elevation) {
	const t = clamp((elevation - 4) / 16, 0, 1);
	const k = t * t * (3 - 2 * t);
	if (k <= 0) return out;
	const merged = { ...out };
	for (const key of Object.keys(CINEMATIC_DAY)) merged[key] = mixValue(out[key], CINEMATIC_DAY[key], k);
	return merged;
}

const keysFor = (day) => {
	const sixteen = day === "sunny" ? SUNNY_GOLDEN : day === "model" ? GOLDEN_16 : GOLDEN;
	const dayKey = day === "landscape" ? LANDSCAPE_DAY : day === "model" ? MODEL_DAY : SUNNY_DAY;
	return [
		{ at: -90, ...NIGHT },
		{ at: -22, ...NIGHT },
		{ at: -12, ...DUSK },
		{ at: 0, ...SUNSET },
		{ at: 6, ...GOLDEN },
		{ at: 16, ...sixteen },
		{ at: 28, ...dayKey },
		{ at: 90, ...dayKey },
	];
};
const KEYS_SUNNY = keysFor("sunny");
const KEYS_MODEL = keysFor("model");
const KEYS_LANDSCAPE = keysFor("landscape");

// A keyframe's fields are flat except for the named groups. `sample` interpolates the groups
// recursively so a new field in a group is picked up without a second switch.
function mixValue(a, b, t) {
	if (typeof a === "number") return mixNumber(a, b, t);
	if (typeof a === "string" && a.startsWith("#")) return mixHex(a, b, t);
	if (Array.isArray(a)) return a.every((v) => typeof v === "string") ? mixHexArray(a, b, t) : mixArray(a, b, t);
	if (a && typeof a === "object") {
		const out = {};
		for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
			if (a[key] === undefined) out[key] = b[key];
			else if (b[key] === undefined) out[key] = a[key];
			else out[key] = mixValue(a[key], b[key], t);
		}
		return out;
	}
	return t < 0.5 ? a : b;
}

/**
 * @param {number} elevation sun elevation in degrees
 * @param {{ day?: "sunny" | "model" | "landscape", cinematic?: boolean }} [options] `day`
 *   selects the day key: the shipped sunny Caribbean (default), the earlier slate/teal model
 *   day for reference, or the old landscape wash for the A/B. `cinematic` blends the
 *   `?materials=on` C-key daylight overrides in with the sun's elevation.
 * @returns the material state at that elevation
 */
export function clockPalette(elevation, options = {}) {
	const KEYS = options.day === "landscape" ? KEYS_LANDSCAPE : options.day === "model" ? KEYS_MODEL : KEYS_SUNNY;
	const e = clamp(elevation, -90, 90);
	let i = 0;
	while (i < KEYS.length - 2 && e > KEYS[i + 1].at) i++;
	const a = KEYS[i];
	const b = KEYS[i + 1];
	const raw = clamp((e - a.at) / (b.at - a.at), 0, 1);
	const t = smoothstep(0, 1, raw);
	let out = mixValue(a, b, t);
	// The name belongs to the nearer keyframe; it is for the evidence, not for a branch.
	out.name = raw < 0.5 ? a.name : b.name;
	out.elevation = elevation;
	out.night = 1 - smoothstep(-8, 0, elevation);
	out.windows = 1 - smoothstep(2, 10, elevation);
	if (options.cinematic) out = cinematicBlend(out, elevation);
	return out;
}

/**
 * The shade bake is sun-only, at azimuth 110 and elevation 20. It is honest only when the live
 * sun is close to that direction; otherwise the map carries face lighting and no cast shade.
 */
export function shadeStrength(elevation, azimuth) {
	if (elevation < 8) return 0;
	const dAz = Math.abs((((azimuth - 110) % 360) + 540) % 360 - 180);
	const dEl = elevation - 20;
	const distance = Math.hypot(dAz, dEl);
	return 1 - smoothstep(8, 30, distance);
}
