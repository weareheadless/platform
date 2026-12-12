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
	sky: { skyColor: "#0d1a2c", horizonColor: "#1a2436", fogColor: "#2a2226", skyHorizonBlend: 0.55, horizonFogBlend: 0.8, atmosphereBlend: 0.35 },
	bg: "#060b0e",
	earth: "#0a1114",
	landcover: { opacity: 0.30, min: 0.02, max: 0.18, contrast: 0.26, saturation: -0.72 },
	vegetation: { dark: "#08140f", mid: "#0b1913", park: "#0e1d16", opacity: 0.92 },
	canopy: { opacity: 0.55, min: 0.0, max: 0.12, contrast: 0.32 },
	beach: "#c9c2b2",
	water: "#020b12",
	shallow: "#0e2028",
	sand: "#c9c2b2",
	surf: "#b9c6ca",
	coast: "#5d7480",
	casing: "#070d10",
	road: "#f0d9b0",
	walk: "#f8e8c8",
	walkEdge: "#6a5f50",
	walls: ["#fbf6ec", "#f6eedf", "#ede2cd", "#dbcdb6", "#c6b79e"],
	flat: "#f6ebd8",
	light: { color: "#fff4e4", intensity: 0.32 },
	mesh: { skyColor: "#aebfd6", skyFill: 0.38, desat: 0.2 },
	sea: { deep: [0.0002, 0.0004, 0.0007], far: [0.002, 0.005, 0.009], warm: [0.72, 0.80, 0.96], edge: [0.62, 0.55, 0.45], pathGain: 0.28, horizonGain: 1.0, greenInvert: 1, waterLo: 0.012, waterHi: 0.040, greenLo: 0.055, greenHi: 0.075 },
	openings: { color: "#ffe0a8", door: "#e0a060", opacity: 1 },
	labels: { text: "#f6e8d2", halo: "#0a0f12", roadText: "#e8cfa8", roadHalo: "#0a0f12" },
	emissive: 1,
	emissiveColor: "#fff0d6",
	shadeBase: 0.82,
};

const DUSK = {
	...NIGHT,
	name: "dusk",
	sky: { skyColor: "#415270", horizonColor: "#d5764a", fogColor: "#6e5b5d", skyHorizonBlend: 0.55, horizonFogBlend: 0.8, atmosphereBlend: 0.4 },
	bg: "#0b1218",
	earth: "#10181b",
	landcover: { opacity: 0.55, min: 0.04, max: 0.30, contrast: 0.22, saturation: -0.25 },
	vegetation: { dark: "#1f3528", mid: "#2b4534", park: "#385540", opacity: 0.9 },
	canopy: { opacity: 0.65, min: 0.0, max: 0.15, contrast: 0.32 },
	water: "#04101a",
	shallow: "#122630",
	surf: "#cfc6b6",
	coast: "#7a8078",
	road: "#c9c3b2",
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
	bg: "#0d151b",
	earth: "#141c1e",
	landcover: { opacity: 0.75, min: 0.05, max: 0.34, contrast: 0.2, saturation: -0.18 },
	vegetation: { dark: "#263e2e", mid: "#344f3c", park: "#426049", opacity: 0.88 },
	canopy: { opacity: 0.7, min: 0.0, max: 0.17, contrast: 0.3 },
	water: "#061520",
	shallow: "#16303a",
	road: "#d8d0bf",
	walls: ["#f8ecd6", "#f0dfc0", "#e3ceab", "#d0b88f", "#b9a078"],
	flat: "#eee2cc",
	light: { color: "#ffd0a8", intensity: 0.32 },
	mesh: { skyColor: "#c0b8bc", skyFill: 0.55, desat: 0.3 },
	sea: { deep: [0.0008, 0.0018, 0.0026], far: [0.008, 0.018, 0.026], warm: [1.0, 0.55, 0.30], edge: [0.92, 0.64, 0.43], pathGain: 0.5, horizonGain: 1.0, greenInvert: 0, waterLo: 0.010, waterHi: 0.030, greenLo: 0.025, greenHi: 0.065 },
	openings: { color: "#ffd9a4", door: "#d99a5e", opacity: 1 },
	emissive: 0.5,
};

const GOLDEN = {
	...SUNSET,
	name: "golden",
	sky: { skyColor: "#a9c0d8", horizonColor: "#ffcf9a", fogColor: "#f5d2b0", skyHorizonBlend: 0.62, horizonFogBlend: 0.7, atmosphereBlend: 0.18 },
	bg: "#0c1418",
	earth: "#182123",
	landcover: { opacity: 0.9, min: 0.06, max: 0.40, contrast: 0.18, saturation: -0.14 },
	vegetation: { dark: "#2a4331", mid: "#3a5742", park: "#4a6550", opacity: 0.86 },
	canopy: { opacity: 0.74, min: 0.0, max: 0.18, contrast: 0.3 },
	water: "#061724",
	shallow: "#19323c",
	road: "#e2d8c2",
	walls: ["#f6e9d0", "#eedcba", "#e0c9a2", "#ccb285", "#b59a6f"],
	flat: "#eadfc9",
	light: { color: "#ffe2c4", intensity: 0.34 },
	mesh: { skyColor: "#b8c5d4", skyFill: 0.62, desat: 0.32 },
	sea: { deep: [0.0006, 0.0014, 0.0022], far: [0.007, 0.016, 0.023], warm: [1.0, 0.66, 0.40], edge: [0.88, 0.74, 0.56], pathGain: 0.46, horizonGain: 1.0, greenInvert: 0, waterLo: 0.006, waterHi: 0.024, greenLo: 0.020, greenHi: 0.060 },
	openings: { color: "#e8c08a", door: "#c98d58", opacity: 0.7 },
	emissive: 0.25,
};

const DAY = {
	...GOLDEN,
	name: "day",
	sky: { skyColor: "#bed6e8", horizonColor: "#f2e6d4", fogColor: "#f4e9da", skyHorizonBlend: 0.62, horizonFogBlend: 0.6, atmosphereBlend: 0.16 },
	bg: "#0b1418",
	earth: "#20291f",
	landcover: { opacity: 1, min: 0.08, max: 0.46, contrast: 0.16, saturation: -0.08 },
	vegetation: { dark: "#2f4a37", mid: "#42604a", park: "#57705a", opacity: 0.84 },
	canopy: { opacity: 0.76, min: 0.0, max: 0.2, contrast: 0.28 },
	water: "#0a2a30",
	shallow: "#1a4a4a",
	surf: "#eee8d8",
	coast: "#c8dceb",
	road: "#e8dfc9",
	walls: ["#f3ecdd", "#e9e1d0", "#dcd2bf", "#cbc0aa", "#b5a98f"],
	flat: "#e9e2d2",
	light: { color: "#fff3e0", intensity: 0.30 },
	mesh: { skyColor: "#aec4e0", skyFill: 0.78, desat: 0.42 },
	sea: { deep: [0.03, 0.10, 0.11], far: [0.10, 0.28, 0.30], warm: [1.0, 0.78, 0.50], edge: [0.80, 0.84, 0.80], pathGain: 0.5, horizonGain: 1.0, greenInvert: 0, waterLo: 0.005, waterHi: 0.022, greenLo: 0.020, greenHi: 0.060 },
	openings: { color: "#5b564d", door: "#46423b", opacity: 1 },
	emissive: 0,
};

// The model-day test material (`?day=model`): the model's slate ground, dark green jungle and
// deep-teal sea under the day sun. It overrides the material fields only; the sampled sky and
// light colour stay on the clock, so 16:00 keeps the warmer sun.
const MODEL_DAY = {
	name: "model-day",
	bg: "#1c2422",
	earth: "#2a3130",
	landcover: { opacity: 0.72, min: 0.08, max: 0.34, contrast: 0.2, saturation: -0.4 },
	vegetation: { dark: "#1d3327", mid: "#284634", park: "#34553f", opacity: 0.86 },
	canopy: { opacity: 0.68, min: 0.0, max: 0.18, contrast: 0.3 },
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
	sea: { deep: [0.02, 0.09, 0.10], far: [0.06, 0.22, 0.24], warm: [1.0, 0.82, 0.55], edge: [0.82, 0.92, 0.90], pathGain: 0.55, horizonGain: 1.0, greenInvert: 0, waterLo: 0.005, waterHi: 0.022, greenLo: 0.020, greenHi: 0.060 },
};

const KEYS = [
	{ at: -90, ...NIGHT },
	{ at: -18, ...NIGHT },
	{ at: -6, ...DUSK },
	{ at: 0, ...SUNSET },
	{ at: 6, ...GOLDEN },
	{ at: 16, ...SUNSET, ...GOLDEN, name: "golden" },
	{ at: 28, ...DAY },
	{ at: 90, ...DAY },
];

// A keyframe's fields are flat except for the named groups. `sample` interpolates the groups
// recursively so a new field in a group is picked up without a second switch.
function mixValue(a, b, t) {
	if (typeof a === "number") return mixNumber(a, b, t);
	if (typeof a === "string" && a.startsWith("#")) return mixHex(a, b, t);
	if (Array.isArray(a)) return a.every((v) => typeof v === "string") ? mixHexArray(a, b, t) : mixArray(a, b, t);
	if (a && typeof a === "object") {
		const out = {};
		for (const key of Object.keys(a)) out[key] = mixValue(a[key], b[key], t);
		return out;
	}
	return t < 0.5 ? a : b;
}

/**
 * @param {number} elevation sun elevation in degrees
 * @param {{ modelDay?: boolean }} [options] `modelDay` swaps the day's landscape ground/sea
 *   for the model's ink/slate material; the sampled light, walls, sky and roofs stay.
 * @returns the material state at that elevation
 */
export function clockPalette(elevation, options = {}) {
	const e = clamp(elevation, -90, 90);
	let i = 0;
	while (i < KEYS.length - 2 && e > KEYS[i + 1].at) i++;
	const a = KEYS[i];
	const b = KEYS[i + 1];
	const raw = clamp((e - a.at) / (b.at - a.at), 0, 1);
	const t = smoothstep(0, 1, raw);
	const out = mixValue(a, b, t);
	// The name belongs to the nearer keyframe; it is for the evidence, not for a branch.
	out.name = raw < 0.5 ? a.name : b.name;
	out.elevation = elevation;
	out.night = 1 - smoothstep(-8, 0, elevation);
	out.windows = 1 - smoothstep(2, 10, elevation);
	if (options.modelDay && elevation > 8) {
		Object.assign(out, MODEL_DAY);
		// MapLibre's fill-extrusion `intensity` is an ambient subtraction, not a gain:
		// `directional = mix(1 - I, ..., directional)`. At 0.30 a wall turned from the sun gets
		// 0.70 of its base; 0.18 gives 0.82, which is the cheap wall lift. The light colour
		// stays on the clock, so 16:00 keeps its warmer sun.
		const highSun = clamp((elevation - 24) / 28, 0, 1);
		out.light = { ...out.light, color: mixHex(out.light.color, "#fffaf4", highSun * 0.65), intensity: 0.18 };
		out.mesh = { ...out.mesh, desat: Math.max(0.55, out.mesh.desat) };
		out.name = "model-day";
		out.elevation = elevation;
		out.night = 0;
		out.windows = 0;
	}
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
