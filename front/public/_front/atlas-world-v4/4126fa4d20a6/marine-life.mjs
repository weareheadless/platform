/*
 * Costa Atlas V4 — isolated marine-life layer (P2B first standard pass: boats, wakes, birds).
 *
 * Named export createLayer({ THREE, scene }) ->
 *   { update({ time, hour, night, camera, effects }), dispose(), stats() }
 *
 * Contract:
 *   time   shared simulation seconds (main passes effectiveAmbientTime()); never a private clock
 *   hour   Tulum local decimal hour, 0..24 (used only for deterministic time-of-day activity)
 *   night  0..1 shared day/night phase (tints wakes, lights the night skiff lantern)
 *   camera Three camera (frustum / altitude / distance gates; camera is never mutated)
 *   effects { boat: boolean, birds: boolean }
 *
 * Every position, heading, wake vertex and wing angle is a pure function of `time`, `hour`,
 * `night` and the fixed specs below. There is no requestAnimationFrame, setTimeout, Date,
 * performance.now or Math.random anywhere in this module: if `time` is frozen (reduced motion,
 * low power, save-data, hidden tab, manual freeze) the layer renders the identical frame.
 * No DOM, no fetch, no external asset: bounded procedural geometry only.
 *
 * Routes are offset lanes derived from the archive ocean polygon and validated against
 * work/ocean.json, the CoastField ocean mask (dist/shared/coast-field.webp) and the sea mesh
 * (dist/sea.json) by evidence/marine-life/marine-life-verify.mjs (every 2 m sample inside the
 * polygon, R=255 ocean mask, sea-mesh triangle, sea distance >= 100 m; wake vertices re-checked).
 */

export const MARINE_SCHEMA = "atlas-v4-marine-life/1";
export const WATER_Y = -0.75; // sea mesh plane in runtime/main.mjs

/*
 * Closed, smoothed (2x Chaikin) nearshore loops. Each loop comes from an archive ocean lane:
 * x = CoastField shoreline(z) + seaward offset (inner lane then outer lane), no invented geography.
 */
export const MARINE_ROUTES = {
	watertaxi: {
		id: "marine-watertaxi-loop", kind: "water", closed: true,
		source: "archive ocean polygon nearshore lane z -400..1200, 118-346 m sea distance (validated)",
		points: [[2314.8,-250],[2249.8,-150],[2190.5,-50],[2136.8,50],[2088.7,150],[2046.2,250],[2006.1,350],[1968.4,450],[1933.1,550],[1900.1,650],[1867.3,750],[1834.6,850],[1802,950],[1769.4,1050],[1757.5,1125],[1766.2,1175],[1795.6,1200],[1845.6,1200],[1891.2,1175],[1932.5,1125],[1969.4,1050],[2002,950],[2034.6,850],[2067.3,750],[2100.2,650],[2133.1,550],[2168.3,450],[2206.1,350],[2246.2,250],[2288.7,150],[2336.8,50],[2390.5,-50],[2449.8,-150],[2514.8,-250],[2551,-325],[2558.5,-375],[2537.2,-400],[2487.2,-400],[2433.5,-375],[2376,-325]],
	},
	panga: {
		id: "marine-panga-loop", kind: "water", closed: true,
		source: "archive ocean polygon nearshore lane z 600..1300, 104-320 m sea distance (validated)",
		points: [[1878.8,637.5],[1868.8,662.5],[1860,687.5],[1852.5,712.5],[1846.3,737.5],[1841.3,762.5],[1835,787.5],[1827.5,812.5],[1818.8,837.5],[1808.8,862.5],[1799.4,887.5],[1790.7,912.5],[1782.5,937.5],[1775,962.5],[1768.8,987.5],[1763.8,1012.5],[1760,1037.5],[1757.5,1062.5],[1752.5,1087.5],[1745,1112.5],[1735,1137.5],[1722.5,1162.5],[1711.3,1187.5],[1701.3,1212.5],[1692.5,1237.5],[1685,1262.5],[1691.1,1281.2],[1710.8,1293.8],[1744,1300],[1790.8,1300],[1827.8,1293.8],[1854.9,1281.2],[1872.2,1262.5],[1879.8,1237.5],[1888.5,1212.5],[1898.5,1187.5],[1909.8,1162.5],[1922.2,1137.5],[1932.2,1112.5],[1939.8,1087.5],[1944.8,1062.5],[1947.2,1037.5],[1951,1012.5],[1956,987.5],[1962.2,962.5],[1969.8,937.5],[1977.9,912.5],[1986.6,887.5],[1996,862.5],[2006,837.5],[2014.8,812.5],[2022.2,787.5],[2028.5,762.5],[2033.5,737.5],[2039.8,712.5],[2047.2,687.5],[2056,662.5],[2066,637.5],[2061.8,618.8],[2043.4,606.2],[2010.8,600],[1964,600],[1926.4,606.2],[1898,618.8]],
	},
	catamaran: {
		id: "marine-catamaran-loop", kind: "water", closed: true,
		source: "archive ocean polygon north lane z -450..100, 111-359 m sea distance (validated)",
		points: [[2427.7,-415.6],[2405.8,-392.7],[2385.5,-369.8],[2366.8,-346.9],[2349.6,-323.9],[2333.9,-301.1],[2319.7,-278.1],[2306.9,-255.2],[2295.5,-232.3],[2285.5,-209.4],[2273.6,-186.5],[2259.9,-163.5],[2244.2,-140.6],[2226.8,-117.7],[2210.2,-94.8],[2194.7,-71.9],[2180.2,-48.9],[2166.6,-26],[2153.6,-3.1],[2141.1,19.8],[2129.1,42.7],[2117.7,65.6],[2124.5,82.8],[2149.5,94.3],[2192.8,100],[2254.3,100],[2303.3,94.3],[2339.8,82.8],[2363.8,65.6],[2375.2,42.7],[2387.2,19.8],[2399.7,-3.1],[2412.7,-26],[2426.3,-48.9],[2440.8,-71.9],[2456.3,-94.8],[2472.8,-117.7],[2490.3,-140.6],[2506,-163.5],[2519.7,-186.5],[2531.6,-209.4],[2541.6,-232.3],[2553,-255.2],[2565.8,-278.1],[2580,-301.1],[2595.7,-323.9],[2612.8,-346.9],[2631.6,-369.8],[2651.9,-392.7],[2673.8,-415.6],[2674.8,-432.8],[2655,-444.3],[2614.3,-450],[2552.8,-450],[2501.2,-444.3],[2459.5,-432.8]],
	},
	speedboat: {
		id: "marine-speedboat-loop", kind: "water", closed: true,
		source: "archive ocean polygon offshore oval centred (2380,400), rotated 1.1 rad to cross the City view broadside, 346-488 m sea distance (validated)",
		points: [[2443,558.7],[2432.2,560.5],[2420.9,560.7],[2409.4,559.4],[2397.4,556.6],[2385.2,552.2],[2373.1,546.4],[2361.1,539.2],[2349.2,530.6],[2337.4,520.7],[2326.3,509.7],[2315.6,497.8],[2305.6,484.8],[2296.2,470.9],[2287.6,456.4],[2280,441.5],[2273.4,426.1],[2267.6,410.2],[2263.1,394.5],[2259.6,378.9],[2257.4,363.4],[2256.2,348],[2256.3,333.4],[2257.6,319.5],[2260,306.3],[2263.7,293.8],[2268.4,282.4],[2274.1,272.3],[2280.9,263.4],[2288.8,255.7],[2297.4,249.4],[2306.8,244.6],[2317,241.3],[2327.8,239.5],[2339.1,239.3],[2350.6,240.6],[2362.6,243.4],[2374.8,247.8],[2386.9,253.6],[2398.9,260.8],[2410.8,269.4],[2422.6,279.3],[2433.7,290.3],[2444.4,302.2],[2454.4,315.2],[2463.8,329.1],[2472.4,343.6],[2480,358.5],[2486.6,373.9],[2492.4,389.8],[2496.9,405.5],[2500.4,421.1],[2502.6,436.6],[2503.8,452],[2503.7,466.6],[2502.4,480.5],[2500,493.7],[2496.3,506.2],[2491.6,517.6],[2485.9,527.7],[2479.1,536.6],[2471.2,544.3],[2462.6,550.6],[2453.2,555.4]],
	},
	nightskiff: {
		id: "marine-nightskiff-loop", kind: "water", closed: true,
		source: "archive ocean polygon mid lane z 50..600, 151-359 m sea distance (validated)",
		points: [[2132.8,84.4],[2123.5,107.3],[2114.5,130.2],[2106,153.1],[2097.8,176.1],[2090.2,199],[2082.1,221.9],[2073.6,244.8],[2064.8,267.7],[2055.7,290.6],[2046.7,313.5],[2038,336.5],[2029.4,359.4],[2021.1,382.3],[2013.5,405.2],[2006.8,428.1],[2000.8,451.1],[1995.5,473.9],[1988.8,496.9],[1980.4,519.8],[1970.5,542.7],[1959.1,565.6],[1963.2,582.8],[1982.9,594.3],[2018.1,600],[2069,600],[2109.9,594.3],[2141.1,582.8],[2162.4,565.6],[2173.8,542.7],[2183.7,519.8],[2192.1,496.9],[2198.8,473.9],[2204.1,451.1],[2210.1,428.1],[2216.8,405.2],[2224.4,382.3],[2232.7,359.4],[2241.2,336.5],[2250,313.5],[2259,290.6],[2268.1,267.7],[2276.9,244.8],[2285.4,221.9],[2293.5,199],[2301.2,176.1],[2309.3,153.1],[2317.8,130.2],[2326.8,107.3],[2336.1,84.4],[2330.5,67.2],[2309.7,55.7],[2274,50],[2223.1,50],[2182.7,55.7],[2152.6,67.2]],
	},
	fishing: {
		id: "marine-fishing-loop", kind: "water", closed: true,
		source: "archive ocean polygon offshore north lane z -700..-100, 134-400 m sea distance (validated)",
		points: [[2672.6,-662.5],[2652.6,-637.5],[2632.6,-612.5],[2612.6,-587.5],[2592.6,-562.5],[2572.6,-537.5],[2551.3,-512.5],[2528.8,-487.5],[2505.1,-462.5],[2480.1,-437.5],[2455.7,-412.5],[2432,-387.5],[2408.8,-362.5],[2386.3,-337.5],[2367.6,-312.5],[2352.6,-287.5],[2341.3,-262.5],[2333.8,-237.5],[2323.2,-212.5],[2309.5,-187.5],[2292.6,-162.5],[2272.6,-137.5],[2273.6,-118.8],[2295.8,-106.2],[2338.9,-100],[2403.1,-100],[2456.2,-106.2],[2498.4,-118.8],[2529.4,-137.5],[2549.4,-162.5],[2566.3,-187.5],[2580,-212.5],[2590.7,-237.5],[2598.2,-262.5],[2609.4,-287.5],[2624.4,-312.5],[2643.2,-337.5],[2665.7,-362.5],[2688.8,-387.5],[2712.5,-412.5],[2736.9,-437.5],[2761.9,-462.5],[2785.7,-487.5],[2808.2,-512.5],[2829.4,-537.5],[2849.4,-562.5],[2869.4,-587.5],[2889.4,-612.5],[2909.4,-637.5],[2929.4,-662.5],[2928.4,-681.2],[2906.2,-693.8],[2863.1,-700],[2798.9,-700],[2745.8,-693.8],[2703.6,-681.2]],
	},
};

/*
 * Six varied miniature boats. windows = local-hour activity [start, end, fadeHours]; the boat is
 * present only while its activity is above the layer threshold, and wake opacity follows activity.
 * wake.length is metres of trail behind the stern (elongated, bright enough to read at City view).
 */
export const BOATS = [
	{
		id: "watertaxi", name: "Lancha water taxi", model: "watertaxi", route: "watertaxi",
		length: 11.0, speed: 5.3, phase: 560, seed: 1.7, windows: [[6.5, 21.5, 0.8]],
		wake: { length: 46, stern: 4.6, halfWidth: 1.5, spread: 1.6, opacity: 0.98, seed: 1.3 },
		maxDist: 6200, maxAlt: 3000,
	},
	{
		id: "panga", name: "Panga pescadora", model: "panga", route: "panga",
		length: 6.4, speed: 4.2, phase: 310, seed: 2.9, windows: [[5.5, 18.5, 0.75]],
		wake: { length: 34, stern: 2.8, halfWidth: 1.05, spread: 1.2, opacity: 0.92, seed: 2.7 },
		maxDist: 6200, maxAlt: 3000,
	},
	{
		id: "catamaran", name: "Catamarán velero", model: "catamaran", route: "catamaran",
		length: 9.2, speed: 2.9, phase: 880, seed: 3.6, windows: [[7.0, 19.5, 0.75]],
		wake: { length: 38, stern: 4.0, halfWidth: 1.9, spread: 1.15, opacity: 0.86, seed: 3.9 },
		maxDist: 6200, maxAlt: 3000,
	},
	{
		id: "speedboat", name: "Lancha rápida", model: "speedboat", route: "speedboat",
		length: 7.2, speed: 8.2, phase: 600, seed: 4.4, windows: [[9.0, 18.5, 0.6]],
		wake: { length: 64, stern: 3.1, halfWidth: 1.15, spread: 1.9, opacity: 1.0, seed: 4.6 },
		maxDist: 6200, maxAlt: 3000,
	},
	{
		id: "nightskiff", name: "Bote nocturno", model: "nightskiff", route: "nightskiff",
		length: 5.8, speed: 3.3, phase: 640, seed: 5.2, windows: [[19.0, 24.0, 0.9], [0.0, 5.5, 0.9]],
		wake: { length: 30, stern: 2.6, halfWidth: 0.95, spread: 1.1, opacity: 0.9, seed: 5.4 },
		maxDist: 6200, maxAlt: 3000, lantern: true,
	},
	{
		id: "fishing", name: "Barco pesquero", model: "fishing", route: "fishing",
		length: 8.2, speed: 4.6, phase: 260, seed: 6.1, windows: [[5.0, 16.0, 0.7]],
		wake: { length: 42, stern: 3.5, halfWidth: 1.35, spread: 1.45, opacity: 0.95, seed: 6.3 },
		maxDist: 6200, maxAlt: 3000,
	},
];

/*
 * Three coastal flocks over verified ocean water. Each bird's slot in the flock plus its weave,
 * altitude and wing flap is a deterministic function of shared time (no integration state).
 */
export const BIRD_FLOCKS = [
	{ id: "coast-pelicans", name: "Pelícanos de costa", center: [2180, 250], rx: 170, rz: 120, rot: -0.35, omega: 0.045, phase: Math.PI, alt: 30, spreadU: 46, spreadV: 24, spreadY: 9, count: 16, halfSpan: [1.9, 2.6], lightRatio: 0.82, seed: 11, flap: 1.0 },
	{ id: "north-frigates", name: "Fragatas del norte", center: [2540, -260], rx: 150, rz: 110, rot: 0.25, omega: 0.039, phase: 0.6, alt: 44, spreadU: 36, spreadV: 18, spreadY: 8, count: 14, halfSpan: [2.2, 3.0], lightRatio: 0.15, seed: 23, flap: 0.85 },
	{ id: "south-gulls", name: "Gaviotas del sur", center: [1970, 960], rx: 125, rz: 90, rot: -0.3, omega: 0.052, phase: 2.4, alt: 22, spreadU: 30, spreadV: 16, spreadY: 6, count: 12, halfSpan: [1.5, 2.0], lightRatio: 0.7, seed: 37, flap: 0.7 },
];

const WAKE_SEGMENTS = 22;
const WAKE_COLS = 5;
const WAKE_ACROSS = [-1, -0.5, 0, 0.5, 1];
const DAY_WAKE = [0.93, 0.97, 0.95];
const NIGHT_WAKE = [0.42, 0.54, 0.70];

// ------------------------------------------------------------------ deterministic route sampler
const routeCache = new Map();
function routeData(id) {
	let c = routeCache.get(id);
	if (c) return c;
	const src = MARINE_ROUTES[id];
	if (!src) throw new Error("unknown marine route: " + id);
	const pts = src.points;
	const n = pts.length;
	const segLen = new Array(n);
	const cum = new Array(n + 1);
	cum[0] = 0;
	for (let i = 0; i < n; i++) {
		const a = pts[i], b = pts[(i + 1) % n];
		const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
		segLen[i] = L; cum[i + 1] = cum[i] + L;
	}
	c = { pts, n, segLen, cum, length: cum[n], route: src };
	routeCache.set(id, c);
	return c;
}

/** Deterministic position + heading (rotation.y for a +X-forward mesh) on a closed marine route. */
export function sampleMarineRoute(id, s) {
	const c = routeData(id);
	const L = c.length;
	let d = ((s % L) + L) % L;
	// binary search cumulative length
	let lo = 0, hi = c.n - 1;
	while (lo < hi) {
		const mid = (lo + hi + 1) >> 1;
		if (c.cum[mid] <= d) lo = mid; else hi = mid - 1;
	}
	const a = c.pts[lo], b = c.pts[(lo + 1) % c.n];
	const seg = c.segLen[lo] || 1e-6;
	const t = Math.max(0, Math.min(1, (d - c.cum[lo]) / seg));
	const dx = b[0] - a[0], dz = b[1] - a[1];
	const headingRad = Math.atan2(-dz, dx);
	return { x: a[0] + dx * t, z: a[1] + dz * t, headingRad, headingDeg: headingRad * 180 / Math.PI, distanceAlong: d, routeLength: L };
}

// ------------------------------------------------------------------ deterministic activity envelopes
function clamp01(v) { return v < 0 ? 0 : v > 1 ? 1 : v; }
function smooth(edge0, edge1, x) {
	const t = clamp01((x - edge0) / (edge1 - edge0));
	return t * t * (3 - 2 * t);
}
function withinHour(h, a, b, ramp) {
	if (h <= a || h >= b) return 0;
	const r = Math.max(0.001, ramp);
	return smooth(a, a + r, h) * (1 - smooth(b - r, b, h));
}
/** 0..1 boat presence for a Tulum local decimal hour; windows do not wrap. */
export function boatActivity(hour, windows) {
	let m = 0;
	for (const w of windows) { const v = withinHour(hour, w[0], w[1], w[2]); if (v > m) m = v; }
	return m;
}
/** 0..1 coastal bird presence: diurnal, with dawn and dusk flocking peaks, silent at night. */
export function birdActivity(hour, night) {
	const presence = smooth(5.4, 6.8, hour) * (1 - smooth(18.6, 20.0, hour));
	const dawn = Math.exp(-Math.pow((hour - 6.4) / 1.15, 2));
	const dusk = Math.exp(-Math.pow((hour - 17.9) / 1.25, 2));
	const flocking = 0.60 + 0.40 * Math.min(1, dawn + dusk);
	return clamp01(presence * flocking * (1 - 0.9 * clamp01(night)));
}

function mulberry32(a) {
	return function () {
		a |= 0; a = (a + 0x6D2B79F5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}
function flockBirds(f) {
	const rng = mulberry32(f.seed * 7919 + 13);
	const out = [];
	for (let i = 0; i < f.count; i++) {
		// stratified slots keep a coherent flock shape; seeded jitter makes it organic
		const su = ((i + 0.5) / f.count - 0.5) * 2; // -1..1
		const r1 = rng(), r2 = rng(), r3 = rng(), r4 = rng(), r5 = rng(), r6 = rng(), r7 = rng(), r8 = rng();
		const u = su * f.spreadU * 0.5 + (r1 - 0.5) * f.spreadU * 0.22;
		const v = (r2 - 0.5) * f.spreadV;
		const y = (r3 - 0.5) * f.spreadY;
		out.push({
			u, v, y,
			au: f.spreadU * (0.035 + 0.045 * r4), av: f.spreadV * (0.10 + 0.12 * r5), ay: f.spreadY * (0.14 + 0.16 * r6),
			w1: 0.55 + 0.5 * r1, w2: 0.45 + 0.5 * r2, w3: 0.6 + 0.6 * r3,
			p1: r4 * 6.283, p2: r5 * 6.283, p3: r6 * 6.283,
			flapPhase: r7 * 6.283, flapRate: 5.4 + 2.8 * r8,
			glidePhase: r1 * 6.283, glideFreq: 0.24 + 0.3 * r2,
			halfSpan: f.halfSpan[0] + (f.halfSpan[1] - f.halfSpan[0]) * r3,
			light: r4 < f.lightRatio,
			color: r4 < f.lightRatio ? 0xf3ecda : 0x2a2c33,
		});
	}
	return out;
}

// ------------------------------------------------------------------ procedural vertex-colour mesh builder
function createMeshBuilder(THREE) {
	const pos = [], nor = [], col = [];
	const tmp = new THREE.Color();
	const colorOf = (hex) => { tmp.set(hex); return [tmp.r, tmp.g, tmp.b]; };
	const colorCache = new Map();
	const colOf = (hex) => { let c = colorCache.get(hex); if (!c) { c = colorOf(hex); colorCache.set(hex, c); } return c; };
	function tri(a, b, c, hex) {
		const cc = colOf(hex);
		const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2];
		const vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
		let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
		const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
		for (const v of [a, b, c]) { pos.push(v[0], v[1], v[2]); nor.push(nx, ny, nz); col.push(cc[0], cc[1], cc[2]); }
	}
	function quad(a, b, c, d, hex) { tri(a, b, c, hex); tri(a, c, d, hex); }
	function box(cx, cy, cz, w, h, d, hex, yaw = 0) {
		const hw = w / 2, hh = h / 2, hd = d / 2, cs = Math.cos(yaw), sn = Math.sin(yaw);
		const R = (x, y, z) => [cx + x * cs + z * sn, cy + y, cz - x * sn + z * cs];
		const v = [R(-hw, -hh, -hd), R(hw, -hh, -hd), R(hw, -hh, hd), R(-hw, -hh, hd), R(-hw, hh, -hd), R(hw, hh, -hd), R(hw, hh, hd), R(-hw, hh, hd)];
		quad(v[4], v[5], v[6], v[7], hex); // top
		quad(v[0], v[1], v[2], v[3], hex); // bottom
		quad(v[0], v[1], v[5], v[4], hex); // -z
		quad(v[3], v[2], v[6], v[7], hex); // +z
		quad(v[0], v[3], v[7], v[4], hex); // -x
		quad(v[1], v[2], v[6], v[5], hex); // +x
	}
	function hull(L, Bm, H, colors, opts = {}) {
		const z0 = opts.z || 0;
		const st = [
			{ x: -0.5 * L, wt: 0.48 * Bm, wb: 0.32 * Bm, ty: H, by: 0.03 * H },
			{ x: -0.12 * L, wt: 0.50 * Bm, wb: 0.34 * Bm, ty: 0.98 * H, by: 0 },
			{ x: 0.24 * L, wt: 0.42 * Bm, wb: 0.22 * Bm, ty: 1.04 * H, by: 0.04 * H },
			{ x: 0.5 * L, wt: 0.03 * Bm, wb: 0.014 * Bm, ty: 1.14 * H, by: 0.32 * H },
		];
		const bottom = colors.bottom != null ? colors.bottom : 0x2a3a40;
		const deck = colors.deck != null ? colors.deck : 0xe2d6b8;
		const halfAt = (s, y) => s.wb + (s.wt - s.wb) * clamp01((y - s.by) / Math.max(1e-6, s.ty - s.by));
		for (let i = 0; i < st.length - 1; i++) {
			const a = st[i], b = st[i + 1];
			quad([a.x, a.ty, z0 - a.wt], [a.x, a.ty, z0 + a.wt], [b.x, b.ty, z0 + b.wt], [b.x, b.ty, z0 - b.wt], deck);
			quad([a.x, a.by, z0 - a.wb], [b.x, b.by, z0 - b.wb], [b.x, b.by, z0 + b.wb], [a.x, a.by, z0 + a.wb], bottom);
			for (const sgn of [-1, 1]) {
				quad([a.x, a.ty, z0 + sgn * a.wt], [b.x, b.ty, z0 + sgn * b.wt], [b.x, b.by, z0 + sgn * b.wb], [a.x, a.by, z0 + sgn * a.wb], colors.side);
				if (colors.stripe != null) {
					const a0 = Math.max(a.by, a.ty - 0.40 * H), a1 = Math.max(a.by, a.ty - 0.17 * H);
					const b0 = Math.max(b.by, b.ty - 0.40 * H), b1 = Math.max(b.by, b.ty - 0.17 * H);
					quad(
						[a.x, a1, z0 + sgn * (halfAt(a, a1) + 0.02)], [b.x, b1, z0 + sgn * (halfAt(b, b1) + 0.02)],
						[b.x, b0, z0 + sgn * (halfAt(b, b0) + 0.02)], [a.x, a0, z0 + sgn * (halfAt(a, a0) + 0.02)],
						colors.stripe
					);
				}
			}
		}
		const s0 = st[0];
		quad([s0.x, s0.ty, z0 - s0.wt], [s0.x, s0.ty, z0 + s0.wt], [s0.x, s0.by, z0 + s0.wb], [s0.x, s0.by, z0 - s0.wb], colors.side);
	}
	function build() {
		const g = new THREE.BufferGeometry();
		g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
		g.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
		g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
		g.computeBoundingSphere();
		g.computeBoundingBox();
		return g;
	}
	return { tri, quad, box, hull, build, triangles: () => pos.length / 9 };
}

function buildBoatGeometry(THREE, spec) {
	const B = createMeshBuilder(THREE);
	switch (spec.model) {
		case "panga": {
			B.hull(6.4, 1.95, 0.95, { side: 0xf5f1e4, stripe: 0x1b98a0, deck: 0xe9dcbc, bottom: 0x2c5e63 });
			B.box(-3.45, 0.62, 0, 0.62, 0.95, 0.5, 0x232a2f);
			B.box(-3.45, 0.14, 0, 0.42, 0.42, 0.32, 0x232a2f);
			B.box(-0.45, 2.02, 0, 2.5, 0.08, 1.6, 0x1b98a0); // turquoise sun shade
			for (const sx of [-1.55, 0.65]) for (const sz of [-0.7, 0.7]) B.box(sx, 1.5, sz, 0.07, 1.06, 0.07, 0xf2eee2);
			B.box(-1.35, 0.62, 0, 0.42, 0.12, 1.45, 0xd8c39b);
			B.box(0.25, 0.58, 0, 0.42, 0.12, 1.35, 0xd8c39b);
			B.box(1.95, 1.05, 0, 0.85, 0.10, 0.95, 0xd9632a); // orange foredeck patch
			B.box(0.9, 0.72, 0.35, 0.5, 0.4, 0.45, 0xf0e6cc);
			break;
		}
		case "catamaran": {
			for (const z of [-1.5, 1.5]) B.hull(9.2, 1.2, 0.92, { side: 0xf6f3e8, stripe: 0x1e8c99, deck: 0xe9ddc0, bottom: 0x2c4a55 }, { z });
			B.box(-0.25, 1.05, 0, 5.6, 0.24, 3.4, 0xf1e8d4); // bridge deck
			B.box(2.75, 1.02, 0, 2.7, 0.10, 2.9, 0x2c3a40); // trampoline
			B.box(-0.65, 1.72, 0, 3.0, 0.95, 2.3, 0xf7f4ea); // cabin
			B.box(-0.65, 2.22, 0, 3.2, 0.10, 2.5, 0x1e7f8d);
			B.box(0.92, 1.82, 0, 0.10, 0.44, 1.9, 0x20353f);
			B.box(-2.25, 2.72, 0, 2.3, 0.08, 2.6, 0x1f86a8); // blue bimini
			for (const sx of [-3.25, -1.25]) for (const sz of [-1.15, 1.15]) B.box(sx, 1.95, sz, 0.08, 1.5, 0.08, 0xe8e2d2);
			B.box(0.55, 5.95, 0, 0.16, 9.6, 0.16, 0xf0ece0); // mast
			B.box(0.55, 7.1, 0, 0.08, 0.08, 2.4, 0xf0ece0); // spreaders
			B.box(-1.05, 2.78, 0, 3.0, 0.12, 0.12, 0xdcd4bf); // boom
			B.box(-1.05, 2.98, 0, 2.8, 0.24, 0.3, 0xf3efe2); // furled sail
			break;
		}
		case "speedboat": {
			B.hull(7.2, 2.25, 0.82, { side: 0xf2a52e, stripe: 0xfbf5e6, deck: 0xf6ecd4, bottom: 0x334049 });
			B.box(0.35, 1.02, 0, 1.25, 0.48, 1.5, 0xf7f3e8);
			B.box(0.99, 1.32, 0, 0.12, 0.46, 1.6, 0x1f3038);
			B.box(-0.95, 2.0, 0, 2.05, 0.08, 1.7, 0xf9f5ea); // white bimini
			for (const sx of [-1.9, 0.0]) for (const sz of [-0.74, 0.74]) B.box(sx, 1.44, sz, 0.07, 1.08, 0.07, 0x2a3035);
			B.box(1.95, 0.95, 0, 1.6, 0.09, 1.15, 0xd8b07c); // bow sunpad
			B.box(-3.72, 0.62, 0, 0.6, 0.9, 0.5, 0x232a2f);
			break;
		}
		case "watertaxi": {
			B.hull(11.0, 3.0, 1.15, { side: 0xf6f2e7, stripe: 0x168b94, deck: 0xe9dcc0, bottom: 0x274b59 });
			B.box(-1.35, 1.82, 0, 4.9, 1.12, 2.35, 0xf2eee2); // cabin
			B.box(-1.35, 2.46, 0, 5.2, 0.10, 2.55, 0x146f7a);
			for (const sz of [-1.19, 1.19]) B.box(-1.2, 2.02, sz, 3.6, 0.36, 0.05, 0x1c3039);
			B.box(1.12, 1.95, 0, 0.08, 0.42, 2.0, 0x1c3039);
			B.box(-1.5, 2.88, 0, 7.2, 0.10, 2.7, 0x168b94); // long teal sun roof
			for (const sx of [-5.0, -2.6, -0.2, 2.0]) for (const sz of [-1.25, 1.25]) B.box(sx, 2.55, sz, 0.08, 0.72, 0.08, 0xece5d4);
			B.box(-4.35, 0.84, 0, 0.5, 0.12, 2.0, 0xcfb185);
			B.box(-3.75, 0.84, 0, 0.5, 0.12, 2.0, 0xcfb185);
			B.box(-5.72, 0.62, -0.5, 0.55, 0.85, 0.42, 0x232a2f);
			B.box(-5.72, 0.62, 0.5, 0.55, 0.85, 0.42, 0x232a2f);
			B.box(3.4, 1.03, 0, 1.3, 0.07, 1.6, 0xd8b07c);
			break;
		}
		case "nightskiff": {
			B.hull(5.8, 1.75, 0.8, { side: 0x21425c, stripe: 0xd3b06a, deck: 0xcdbb96, bottom: 0x16222b });
			B.box(0.55, 1.05, 0, 1.65, 0.62, 1.25, 0xe7dfcc); // cuddy
			B.box(0.55, 1.38, 0, 1.35, 0.06, 1.05, 0x1a3146);
			for (const sz of [-0.64, 0.64]) B.box(0.75, 1.08, sz, 0.55, 0.24, 0.05, 0xffb44d); // warm windows
			B.box(-0.55, 0.66, 0, 0.55, 0.18, 0.9, 0xe8dfc8);
			B.box(-1.65, 1.55, 0, 0.09, 1.55, 0.09, 0x6b5238); // lantern pole
			B.box(-1.65, 2.34, 0, 0.26, 0.07, 0.26, 0x4a3a2b);
			break;
		}
		case "fishing": {
			B.hull(8.2, 2.6, 1.05, { side: 0xeef0ea, stripe: 0xc64b3b, deck: 0xd9c7a3, bottom: 0x4a2e2a });
			B.box(1.15, 1.86, 0, 2.25, 1.5, 2.0, 0xf4f2ea); // wheelhouse
			B.box(1.15, 2.64, 0, 2.5, 0.10, 2.25, 0x54717a);
			for (const sz of [-1.02, 1.02]) B.box(1.25, 2.08, sz, 1.5, 0.34, 0.05, 0x1e3038);
			B.box(2.29, 2.02, 0, 0.07, 0.4, 1.75, 0x1e3038);
			B.box(-2.05, 2.7, 0, 0.14, 3.3, 0.14, 0x5b4632); // mast
			B.box(-3.15, 3.62, 0, 2.4, 0.11, 0.11, 0x5b4632); // boom
			B.box(-2.6, 1.36, 0, 0.7, 0.45, 0.6, 0xe07a2f); // crates
			B.box(-3.25, 1.32, 0.3, 0.6, 0.38, 0.55, 0xe8c23a);
			B.box(-3.2, 1.32, -0.35, 0.65, 0.38, 0.55, 0x2a9d9a);
			B.box(-1.85, 1.28, 0.5, 0.5, 0.32, 0.45, 0xc64b3b);
			B.box(3.25, 1.11, 0, 1.0, 0.08, 1.35, 0xe1cfae);
			break;
		}
		default: throw new Error("unknown boat model: " + spec.model);
	}
	return { geometry: B.build(), triangles: B.triangles() };
}

// right (+Z) / left (-Z) wing, unit half-span in metres before per-bird scaling
function buildWingGeometry(THREE, sign) {
	const v = [
		[0.42, 0, 0.06 * sign], [-0.46, 0, 0.06 * sign],
		[0.28, 0.05, 0.55 * sign], [-0.36, 0.05, 0.55 * sign],
		[-0.02, 0.07, 1.0 * sign],
	];
	const tris = sign > 0 ? [[0, 1, 3], [0, 3, 2], [2, 3, 4]] : [[0, 3, 1], [0, 2, 3], [2, 4, 3]];
	const pos = [];
	for (const t of tris) for (const i of t) pos.push(v[i][0], v[i][1], v[i][2]);
	const g = new THREE.BufferGeometry();
	g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
	g.computeVertexNormals();
	g.computeBoundingSphere();
	return g;
}

const WAKE_VERT = `
attribute vec2 aWake;
varying vec2 vWake;
void main() {
	vWake = aWake;
	gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;
const WAKE_FRAG = `
uniform float uTime, uOpacity, uSeed;
uniform vec3 uColor;
varying vec2 vWake;
float mlHash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float mlNoise(vec2 p) {
	vec2 i = floor(p), f = fract(p);
	f = f * f * (3.0 - 2.0 * f);
	return mix(mix(mlHash(i), mlHash(i + vec2(1.0, 0.0)), f.x), mix(mlHash(i + vec2(0.0, 1.0)), mlHash(i + vec2(1.0, 1.0)), f.x), f.y);
}
void main() {
	float age = clamp(vWake.x, 0.0, 1.0);
	float ac = clamp(vWake.y, -1.0, 1.0);
	float aa = abs(ac);
	vec2 p = vec2(age * 14.0 - uTime * 0.55, ac * 2.6 + uSeed);
	float n = mlNoise(p * 1.35) * 0.55 + mlNoise(p * 3.1 + vec2(7.3, 2.1)) * 0.30 + mlNoise(p * 6.7 + vec2(1.7, 9.4)) * 0.15;
	float fade = pow(1.0 - age, 1.45);
	float born = smoothstep(0.0, 0.035, age);
	float centre = exp(-ac * ac * 5.5);
	float arm = smoothstep(0.42, 0.78, aa) * (1.0 - smoothstep(0.86, 1.0, aa));
	float foam = centre * (0.42 + 0.58 * n);
	foam += arm * (0.35 + 0.65 * smoothstep(0.30, 0.72, n)) * 0.95;
	foam *= fade * born;
	float churn = exp(-age * 16.0) * exp(-ac * ac * 2.6) * (0.55 + 0.45 * n);
	foam += churn * 0.95;
	float edge = 1.0 - smoothstep(0.88, 1.0, aa);
	float alpha = clamp(foam * edge, 0.0, 1.0) * uOpacity;
	if (alpha < 0.008) discard;
	gl_FragColor = vec4(uColor * (0.86 + 0.14 * n), alpha);
}`;

function round1(v) { return Math.round(v * 10) / 10; }
function round3(v) { return Math.round(v * 1000) / 1000; }

// ------------------------------------------------------------------ layer factory
/**
 * Create the isolated marine-life layer and attach its root group to `scene`.
 * @param {{ THREE: any, scene: any }} deps
 */
export function createLayer({ THREE, scene } = {}) {
	if (!THREE || !scene) throw new Error("createLayer({ THREE, scene }) requires THREE and scene");
	const root = new THREE.Group();
	root.name = "marine-life";
	const boatsRoot = new THREE.Group(); boatsRoot.name = "marine-life:boats";
	const wakesRoot = new THREE.Group(); wakesRoot.name = "marine-life:wakes";
	const birdsRoot = new THREE.Group(); birdsRoot.name = "marine-life:birds";
	root.add(boatsRoot, wakesRoot, birdsRoot);
	scene.add(root);

	let disposed = false;
	const geometries = new Set();
	const materials = new Set();
	const trackGeo = (g) => { geometries.add(g); return g; };
	const trackMat = (m) => { materials.add(m); return m; };

	const hullMat = trackMat(new THREE.MeshStandardMaterial({ name: "marine-life:hull", vertexColors: true, roughness: 0.62, metalness: 0.0, side: THREE.DoubleSide }));
	const lanternMat = trackMat(new THREE.MeshBasicMaterial({ name: "marine-life:lantern", color: 0xffc46b, transparent: true, opacity: 1, depthWrite: false }));
	const birdMat = trackMat(new THREE.MeshBasicMaterial({ name: "marine-life:bird-wings", color: 0xffffff, side: THREE.DoubleSide }));

	// ---- boats + wakes
	const boats = [];
	let hullTriangles = 0;
	const lanternGeo = trackGeo(new THREE.IcosahedronGeometry(0.24, 0));
	for (const spec of BOATS) {
		const built = buildBoatGeometry(THREE, spec);
		trackGeo(built.geometry);
		hullTriangles += built.triangles;
		const group = new THREE.Group();
		group.name = "marine:boat:" + spec.id;
		const hull = new THREE.Mesh(built.geometry, hullMat);
		hull.name = "marine:hull:" + spec.id;
		hull.castShadow = false; hull.receiveShadow = false; hull.frustumCulled = false;
		group.add(hull);
		let lantern = null;
		if (spec.lantern) {
			lantern = new THREE.Mesh(lanternGeo, lanternMat);
			lantern.name = "marine:lantern:" + spec.id;
			lantern.position.set(-1.65, 2.12, 0);
			lantern.frustumCulled = false;
			lantern.visible = false;
			group.add(lantern);
		}
		group.visible = false;
		boatsRoot.add(group);

		// wake ribbon: (WAKE_SEGMENTS x WAKE_COLS) vertices, static topology + per-vertex age/across
		const vCount = WAKE_SEGMENTS * WAKE_COLS;
		const wGeo = trackGeo(new THREE.BufferGeometry());
		const wPos = trackGeo(new THREE.BufferAttribute(new Float32Array(vCount * 3), 3));
		wPos.setUsage(THREE.DynamicDrawUsage);
		wGeo.setAttribute("position", wPos);
		const wAttr = new Float32Array(vCount * 2);
		const idx = [];
		let k = 0;
		for (let i = 0; i < WAKE_SEGMENTS; i++) {
			const age = i / (WAKE_SEGMENTS - 1);
			for (let j = 0; j < WAKE_COLS; j++) { wAttr[k++] = age; wAttr[k++] = WAKE_ACROSS[j]; }
		}
		wGeo.setAttribute("aWake", new THREE.BufferAttribute(wAttr, 2));
		for (let i = 0; i < WAKE_SEGMENTS - 1; i++) {
			for (let j = 0; j < WAKE_COLS - 1; j++) {
				const a = i * WAKE_COLS + j, b = a + 1, c = a + WAKE_COLS, d = c + 1;
				idx.push(a, c, b, b, c, d);
			}
		}
		wGeo.setIndex(idx);
		const wakeMat = trackMat(new THREE.ShaderMaterial({
			name: "marine-life:wake:" + spec.id,
			uniforms: {
				uTime: { value: 0 }, uOpacity: { value: 0 }, uSeed: { value: spec.wake.seed },
				uColor: { value: new THREE.Color().setRGB(DAY_WAKE[0], DAY_WAKE[1], DAY_WAKE[2]) },
			},
			vertexShader: WAKE_VERT, fragmentShader: WAKE_FRAG,
			transparent: true, depthWrite: false, side: THREE.DoubleSide,
		}));
		const wake = new THREE.Mesh(wGeo, wakeMat);
		wake.name = "marine:wake:" + spec.id;
		wake.frustumCulled = false;
		wake.renderOrder = 3;
		wake.visible = false;
		wakesRoot.add(wake);

		boats.push({
			spec, group, wake, wakeMat, wakePos: wPos, wakeVertices: vCount, wakeTriangles: idx.length / 3,
			hullTriangles: built.triangles,
			lantern, activity: 0, status: { visible: false, reason: "init" },
		});
	}

	// ---- birds (two instanced wing meshes, compacted count for active flocks)
	const wingRGeo = trackGeo(buildWingGeometry(THREE, 1));
	const wingLGeo = trackGeo(buildWingGeometry(THREE, -1));
	const flocks = BIRD_FLOCKS.map((f) => ({ spec: f, birds: flockBirds(f), activity: 0, status: { visible: false, reason: "init" } }));
	const totalBirds = flocks.reduce((a, f) => a + f.birds.length, 0);
	const wingR = new THREE.InstancedMesh(wingRGeo, birdMat, totalBirds);
	const wingL = new THREE.InstancedMesh(wingLGeo, birdMat, totalBirds);
	for (const m of [wingR, wingL]) {
		m.name = "marine:birds:" + (m === wingR ? "right" : "left");
		m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
		m.frustumCulled = false;
		m.castShadow = false; m.receiveShadow = false;
		m.count = 0; m.visible = false;
		birdsRoot.add(m);
	}
	// per-bird colours (light coastal birds, dark frigatebirds); re-applied whenever active
	// instances are compacted, so a gated flock can never lend its colour to a visible one.
	{
		const c = new THREE.Color();
		let n = 0;
		for (const f of flocks) for (const b of f.birds) {
			c.set(b.color);
			wingR.setColorAt(n, c); wingL.setColorAt(n, c); n++;
		}
		if (wingR.instanceColor) wingR.instanceColor.needsUpdate = true;
		if (wingL.instanceColor) wingL.instanceColor.needsUpdate = true;
	}
	const birdWingTriangles = 3; // triangles per wing geometry

	// scratch objects (no per-update allocation)
	const _v = new THREE.Vector3();
	const _v2 = new THREE.Vector3();
	const _quat = new THREE.Quaternion();
	const _euler = new THREE.Euler();
	const _birdM = new THREE.Matrix4();
	const _wingM = new THREE.Matrix4();
	const _unit = new THREE.Vector3(1, 1, 1);
	const _pos2 = new THREE.Vector3();
	const _scale = new THREE.Vector3();
	const _colorTmp = new THREE.Color();
	const _scratch = new Float64Array(15); // 5 positions x (x,y,z) for bird derivative stencil

	const statsState = {
		time: 0, hour: 12, night: 0, flags: { boat: false, birds: false },
		updates: 0, maxDrawCalls: 0, maxTriangles: 0, maxVisibleBoats: 0, maxVisibleBirds: 0,
		lastDrawCalls: 0, lastTriangles: 0, lastVisibleBirds: 0,
	};

	function evalBird(f, b, t, ox, oy, oz) {
		// ox/oy/oz = output offset into _scratch
		const th = f.omega * t + f.phase;
		const rt = 1 + 0.11 * Math.sin(t * 0.13 + f.phase * 1.7);
		const rzf = 1 + 0.10 * Math.cos(t * 0.10 + f.phase * 2.3);
		const ct = Math.cos(th), st = Math.sin(th);
		const ex = f.rx * rt * ct, ez = f.rz * rzf * st;
		const cr = Math.cos(f.rot), sr = Math.sin(f.rot);
		const cx = f.center[0] + ex * cr - ez * sr;
		const cz = f.center[1] + ex * sr + ez * cr;
		const cy = f.alt + 4.2 * Math.sin(t * 0.19 + f.phase) + 2.0 * Math.sin(t * 0.37 + f.phase * 3.1);
		// flock tangent (forward)
		const tx = -f.rx * rt * st * cr - f.rz * rzf * ct * sr;
		const tz = -f.rx * rt * st * sr + f.rz * rzf * ct * cr;
		const tl = Math.hypot(tx, tz) || 1;
		const fx = tx / tl, fz = tz / tl;
		// local slot: along-track (u), lateral (v), vertical (y) with individual weave
		const lu = b.u + b.au * Math.sin(t * b.w1 + b.p1);
		const lv = b.v + b.av * Math.cos(t * b.w2 + b.p2);
		const ly = b.y + b.ay * Math.sin(t * b.w3 + b.p3);
		_scratch[ox] = cx + fx * lu - fz * lv;
		_scratch[oy] = cy + ly;
		_scratch[oz] = cz + fz * lu + fx * lv;
	}

	function updateWake(b, time, s, activity, night) {
		const spec = b.spec, wk = spec.wake, arr = b.wakePos.array;
		let k = 0;
		for (let i = 0; i < WAKE_SEGMENTS; i++) {
			const age = i / (WAKE_SEGMENTS - 1);
			// ribbon lies behind the boat along the route; eased so the near wake stretches smoothly
			const back = wk.stern + wk.length * age;
			const pt = sampleMarineRoute(spec.route, s - back);
			const hx = Math.cos(pt.headingRad), hz = -Math.sin(pt.headingRad);
			const rx = -hz, rz = hx; // lateral
			const halfW = wk.halfWidth + wk.spread * Math.pow(age, 0.85);
			for (let j = 0; j < WAKE_COLS; j++) {
				const ac = WAKE_ACROSS[j];
				arr[k++] = pt.x + rx * ac * halfW;
				arr[k++] = WATER_Y + 0.16;
				arr[k++] = pt.z + rz * ac * halfW;
			}
		}
		b.wakePos.needsUpdate = true;
		const u = b.wakeMat.uniforms;
		u.uTime.value = time;
		u.uOpacity.value = wk.opacity * activity * (0.95 - 0.42 * night);
		u.uColor.value.setRGB(
			DAY_WAKE[0] + (NIGHT_WAKE[0] - DAY_WAKE[0]) * night,
			DAY_WAKE[1] + (NIGHT_WAKE[1] - DAY_WAKE[1]) * night,
			DAY_WAKE[2] + (NIGHT_WAKE[2] - DAY_WAKE[2]) * night
		);
	}

	function update(params = {}) {
		if (disposed) return;
		const time = Number.isFinite(params.time) ? params.time : 0;
		const hourRaw = Number.isFinite(params.hour) ? params.hour : 12;
		const hour = ((hourRaw % 24) + 24) % 24;
		const night = clamp01(Number.isFinite(params.night) ? params.night : 0);
		const fx = params.effects || {};
		const runBoat = !!fx.boat;
		const runBirds = !!fx.birds;
		const cam = params.camera || null;
		statsState.time = time; statsState.hour = hour; statsState.night = night;
		statsState.flags = { boat: runBoat, birds: runBirds };
		statsState.updates++;

		let drawCalls = 0, triangles = 0, visibleBoats = 0, visibleWings = 0;
		statsState.lastVisibleBirds = 0;

		// ---- boats
		for (const b of boats) {
			const spec = b.spec;
			const activity = boatActivity(hour, spec.windows);
			b.activity = activity;
			const s = spec.phase + spec.speed * time;
			const pt = sampleMarineRoute(spec.route, s);
			let visible = false, reason = "ok";
			if (!runBoat) reason = "boat-off";
			else if (activity <= 0.02) reason = "inactive-hour";
			else if (cam) {
				const dx = pt.x - cam.position.x, dz = pt.z - cam.position.z, dy = (WATER_Y + 1.0) - cam.position.y;
				const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
				if (cam.position.y > spec.maxAlt) reason = "altitude-gate";
				else if (dist > spec.maxDist) reason = "distance-gate";
				else {
					_v.set(pt.x, WATER_Y + 1.3, pt.z).project(cam);
					if (_v.z < -1 || _v.z > 1) reason = "behind-camera";
					else if (_v.x < -1.12 || _v.x > 1.12 || _v.y < -1.12 || _v.y > 1.12) reason = "frustum-gate";
					else visible = true;
				}
			} else visible = true;

			b.group.visible = visible;
			b.wake.visible = visible;
			if (visible) {
				const bob = Math.sin(time * 1.25 + spec.seed) * 0.05 + Math.sin(time * 2.3 + spec.seed * 2.1) * 0.018;
				const roll = Math.sin(time * 1.05 + spec.seed) * 0.02;
				const pitch = Math.sin(time * 0.83 + spec.seed * 1.7) * 0.024;
				b.group.position.set(pt.x, WATER_Y - 0.05 + bob, pt.z);
				b.group.rotation.set(roll, pt.headingRad, pitch);
				updateWake(b, time, s, activity, night);
				if (b.lantern) {
					const lit = night > 0.08;
					b.lantern.visible = lit;
					if (lit) lanternMat.opacity = clamp01(night * 1.25);
				}
				visibleBoats++;
				drawCalls += 2 + (b.lantern && b.lantern.visible ? 1 : 0); // hull + wake (+ lantern)
				triangles += b.hullTriangles + b.wakeTriangles + (b.lantern && b.lantern.visible ? 20 : 0);
			}
			b.status = {
				visible, reason, activity: round3(activity), x: round1(pt.x), z: round1(pt.z),
				headingDeg: round1(pt.headingDeg), distanceAlong: round1(pt.distanceAlong), routeId: spec.route,
				wakeOpacity: visible ? round3(b.wakeMat.uniforms.uOpacity.value) : 0, wakeLength: spec.wake.length,
			};
		}

		// ---- birds
		const bAct = birdActivity(hour, night);
		if (!runBirds) {
			for (const f of flocks) { f.activity = bAct; f.status = { visible: false, reason: "birds-off", activity: round3(bAct) }; }
		} else if (bAct <= 0.06) {
			for (const f of flocks) { f.activity = 0; f.status = { visible: false, reason: "inactive-hour", activity: 0 }; }
		} else {
			const dt = 0.42;
			let cursor = 0;
			for (const f of flocks) {
				const sp = f.spec;
				const act = clamp01(bAct * (0.9 + 0.1 * sp.flap));
				f.activity = act;
				// flock centre at current time (for camera gates)
				const th = sp.omega * time + sp.phase;
				const rt = 1 + 0.11 * Math.sin(time * 0.13 + sp.phase * 1.7);
				const rzf = 1 + 0.10 * Math.cos(time * 0.10 + sp.phase * 2.3);
				const ex = sp.rx * rt * Math.cos(th), ez = sp.rz * rzf * Math.sin(th);
				const cr = Math.cos(sp.rot), sr = Math.sin(sp.rot);
				const cx = sp.center[0] + ex * cr - ez * sr;
				const cz = sp.center[1] + ex * sr + ez * cr;
				const cy = sp.alt + 4.2 * Math.sin(time * 0.19 + sp.phase) + 2.0 * Math.sin(time * 0.37 + sp.phase * 3.1);
				let visible = true, reason = "ok";
				if (cam) {
					const dx = cx - cam.position.x, dz = cz - cam.position.z, dy = cy - cam.position.y;
					const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
					if (cam.position.y > 2800) { visible = false; reason = "altitude-gate"; }
					else if (dist > 6000) { visible = false; reason = "distance-gate"; }
					else {
						_v.set(cx, cy, cz).project(cam);
						if (_v.z < -1 || _v.z > 1) { visible = false; reason = "behind-camera"; }
						else if (_v.x < -1.3 || _v.x > 1.3 || _v.y < -1.3 || _v.y > 1.3) { visible = false; reason = "frustum-gate"; }
					}
				}
				if (!visible) { f.status = { visible: false, reason, activity: round3(act) }; continue; }
				const flapAct = 0.55 + 0.45 * act;
				for (const b of f.birds) {
					// position/tangent stencil: t-2dt, t-dt, t, t+dt, t+2dt
					for (let e = 0; e < 5; e++) evalBird(sp, b, time + (e - 2) * dt, e * 3, e * 3 + 1, e * 3 + 2);
					const x = _scratch[6], y = _scratch[7], z = _scratch[8];
					const vx = (_scratch[9] - _scratch[3]) / (2 * dt), vy = (_scratch[10] - _scratch[4]) / (2 * dt), vz = (_scratch[11] - _scratch[5]) / (2 * dt);
					const yaw = Math.atan2(-vz, vx);
					const pitch = Math.atan2(vy, Math.hypot(vx, vz) || 1e-6);
					const yawPrev = Math.atan2(-(_scratch[5] - _scratch[2]) / (2 * dt), (_scratch[3] - _scratch[0]) / (2 * dt));
					const yawNext = Math.atan2(-(_scratch[14] - _scratch[11]) / (2 * dt), (_scratch[12] - _scratch[9]) / (2 * dt));
					let dyaw = yawNext - yawPrev;
					while (dyaw > Math.PI) dyaw -= 2 * Math.PI;
					while (dyaw < -Math.PI) dyaw += 2 * Math.PI;
					const roll = Math.max(-0.6, Math.min(0.6, -(dyaw / (2 * dt)) * 0.42));
					_euler.set(pitch, yaw, roll, "YZX");
					_quat.setFromEuler(_euler);
					_pos2.set(x, y, z);
					_birdM.compose(_pos2, _quat, _unit);
					// slow glide envelope alternating with active flaps
					const glide = 0.28 + 0.72 * Math.pow(0.5 + 0.5 * Math.sin(time * b.glideFreq + b.glidePhase), 1.5);
					const flap = 0.08 + 0.62 * flapAct * glide * Math.sin(b.flapPhase + b.flapRate * time);
					const hs = b.halfSpan;
					_scale.set(hs, hs, hs);
					_wingM.makeRotationX(-flap); _wingM.scale(_scale); _wingM.premultiply(_birdM);
					wingR.setMatrixAt(cursor, _wingM);
					_wingM.makeRotationX(flap); _wingM.scale(_scale); _wingM.premultiply(_birdM);
					wingL.setMatrixAt(cursor, _wingM);
					_colorTmp.set(b.color);
					wingR.setColorAt(cursor, _colorTmp); wingL.setColorAt(cursor, _colorTmp);
					cursor++;
				}
				f.status = { visible: true, reason: "ok", activity: round3(act), center: [round1(cx), round1(cz)], altitude: round1(cy), birds: sp.count };
			}
			visibleWings = cursor;
			if (cursor > 0) {
				wingR.count = cursor; wingL.count = cursor;
				wingR.instanceMatrix.needsUpdate = true; wingL.instanceMatrix.needsUpdate = true;
				if (wingR.instanceColor) wingR.instanceColor.needsUpdate = true;
				if (wingL.instanceColor) wingL.instanceColor.needsUpdate = true;
				wingR.visible = true; wingL.visible = true;
				drawCalls += 2;
				triangles += cursor * 2 * birdWingTriangles;
			} else { wingR.visible = false; wingL.visible = false; wingR.count = 0; wingL.count = 0; }
		}
		if (!runBirds || bAct <= 0.06) {
			visibleWings = 0;
			wingR.visible = false; wingL.visible = false; wingR.count = 0; wingL.count = 0;
		}

		statsState.lastVisibleBirds = visibleWings;
		statsState.lastDrawCalls = drawCalls; statsState.lastTriangles = triangles;
		statsState.maxDrawCalls = Math.max(statsState.maxDrawCalls, drawCalls);
		statsState.maxTriangles = Math.max(statsState.maxTriangles, triangles);
		statsState.maxVisibleBoats = Math.max(statsState.maxVisibleBoats, visibleBoats);
		statsState.maxVisibleBirds = Math.max(statsState.maxVisibleBirds, visibleWings);
	}

	function stats() {
		const boatItems = boats.map((b) => ({ id: b.spec.id, name: b.spec.name, model: b.spec.model, routeId: b.spec.route, routeLengthM: round1(routeData(b.spec.route).length), speedMps: b.spec.speed, ...b.status }));
		const birdItems = flocks.map((f) => ({ id: f.spec.id, name: f.spec.name, count: f.spec.count, ...f.status }));
		return {
			schema: MARINE_SCHEMA, disposed,
			time: round3(statsState.time), hour: round3(statsState.hour), night: round3(statsState.night),
			effects: { ...statsState.flags }, updates: statsState.updates,
			boats: {
				total: boats.length, visible: boatItems.filter((b) => b.visible).length,
				activeHour: boatItems.filter((b) => b.activity > 0.02).length, items: boatItems,
			},
			birds: {
				total: disposed ? 0 : totalBirds, visible: statsState.lastVisibleBirds,
				flocks: birdItems,
			},
			cost: {
				drawCalls: statsState.lastDrawCalls, maxDrawCalls: statsState.maxDrawCalls,
				triangles: statsState.lastTriangles, maxTriangles: statsState.maxTriangles,
				maxVisibleBoats: statsState.maxVisibleBoats, maxVisibleBirds: statsState.maxVisibleBirds,
				boatModels: boats.length, hullTrianglesTotal: hullTriangles, wakeTrianglesPerBoat: (WAKE_SEGMENTS - 1) * (WAKE_COLS - 1) * 2,
				wakeSegments: WAKE_SEGMENTS, wakeColumns: WAKE_COLS, wakeVerticesPerBoat: WAKE_SEGMENTS * WAKE_COLS,
				wakeTrianglesTotalWhenAllVisible: boats.length * (WAKE_SEGMENTS - 1) * (WAKE_COLS - 1) * 2,
				birdInstances: totalBirds, birdWingTriangles: birdWingTriangles, birdDrawCallsWhenVisible: 2,
				assetsLoaded: 0, textures: 0, bytesFetched: 0,
			},
		};
	}

	function dispose() {
		if (disposed) return;
		disposed = true;
		try { scene.remove(root); } catch (_) {}
		for (const g of geometries) { try { g.dispose(); } catch (_) {} }
		for (const m of materials) { try { m.dispose(); } catch (_) {} }
		geometries.clear(); materials.clear();
		root.clear();
		boats.length = 0; flocks.length = 0;
		statsState.flags = { boat: false, birds: false };
	}

	return { update, dispose, stats };
}

/* COAST-LOOPS:start */
// Added for the coast site: extra validated nearshore loops (generated by tools/coast.mjs).
MARINE_ROUTES["pescadores-panga"] = {"id":"marine-pescadores-panga-loop","kind":"water","closed":true,"source":"CoastField shoreline(z) + 145-220 m seaward lane, z -1850..-1250 (validated)","points":[[3072.15,-1812.5],[3071.8,-1787.5],[3071.54,-1762.5],[3071.36,-1737.5],[3071.27,-1712.5],[3071.27,-1687.5],[3071.27,-1662.5],[3071.27,-1637.5],[3071.27,-1612.5],[3071.27,-1587.5],[3070.51,-1562.5],[3068.98,-1537.5],[3066.69,-1512.5],[3063.64,-1487.5],[3060.59,-1462.5],[3057.54,-1437.5],[3054.48,-1412.5],[3051.43,-1387.5],[3048.65,-1362.5],[3046.13,-1337.5],[3043.89,-1312.5],[3041.91,-1287.5],[3040.61,-1267.85],[3039.97,-1253.56],[3040.01,-1244.62],[3040.73,-1241.03],[3041.77,-1237.58],[3043.14,-1234.27],[3044.85,-1231.09],[3046.88,-1228.05],[3049.16,-1225.26],[3051.7,-1222.72],[3054.49,-1220.44],[3057.53,-1218.4],[3060.71,-1216.7],[3064.02,-1215.33],[3067.47,-1214.28],[3071.06,-1213.57],[3074.65,-1213.21],[3078.24,-1213.21],[3081.82,-1213.57],[3085.41,-1214.28],[3088.86,-1215.33],[3092.18,-1216.7],[3095.36,-1218.4],[3098.4,-1220.44],[3101.19,-1222.72],[3103.72,-1225.26],[3106.01,-1228.05],[3108.04,-1231.09],[3109.74,-1234.27],[3111.12,-1237.58],[3112.16,-1241.03],[3112.87,-1244.62],[3113.9,-1253.56],[3115.25,-1267.85],[3116.91,-1287.5],[3118.89,-1312.5],[3121.13,-1337.5],[3123.65,-1362.5],[3126.43,-1387.5],[3129.48,-1412.5],[3132.54,-1437.5],[3135.59,-1462.5],[3138.64,-1487.5],[3141.69,-1512.5],[3143.98,-1537.5],[3145.51,-1562.5],[3146.27,-1587.5],[3146.27,-1612.5],[3146.27,-1637.5],[3146.27,-1662.5],[3146.27,-1687.5],[3146.27,-1712.5],[3146.36,-1737.5],[3146.54,-1762.5],[3146.8,-1787.5],[3147.15,-1812.5],[3147.24,-1832.15],[3147.06,-1846.44],[3146.62,-1855.38],[3145.9,-1858.97],[3144.86,-1862.42],[3143.49,-1865.73],[3141.78,-1868.91],[3139.75,-1871.95],[3137.47,-1874.74],[3134.93,-1877.28],[3132.14,-1879.56],[3129.1,-1881.6],[3125.92,-1883.3],[3122.61,-1884.67],[3119.16,-1885.72],[3115.57,-1886.43],[3111.98,-1886.79],[3108.39,-1886.79],[3104.8,-1886.43],[3101.22,-1885.72],[3097.77,-1884.67],[3094.45,-1883.3],[3091.27,-1881.6],[3088.23,-1879.56],[3085.44,-1877.28],[3082.91,-1874.74],[3080.62,-1871.95],[3078.59,-1868.91],[3076.89,-1865.73],[3075.51,-1862.42],[3074.47,-1858.97],[3073.76,-1855.38],[3073.13,-1846.44],[3072.6,-1832.15]]};
MARINE_ROUTES["pescadores-approach"] = {"id":"marine-pescadores-approach-loop","kind":"water","closed":true,"source":"landing tip 24 m off Playa Pescadores shoreline, lobe 145-230 m offshore, z -1780..-1280 (validated; landing-approach exception inside 130 m of tip)","points":[[2935.61,-1309.37],[2942.11,-1315.62],[2949.79,-1322.5],[2958.67,-1330],[2968.73,-1338.12],[2979.98,-1346.87],[2991.99,-1356.56],[3004.77,-1367.19],[3018.31,-1378.75],[3032.61,-1391.25],[3044.54,-1406.25],[3054.1,-1423.75],[3061.28,-1443.75],[3066.1,-1466.25],[3069.89,-1490],[3072.67,-1515],[3074.42,-1541.25],[3075.16,-1568.75],[3075.72,-1596.25],[3076.08,-1623.75],[3076.27,-1651.25],[3076.27,-1678.75],[3078.77,-1703.12],[3083.77,-1724.37],[3091.27,-1742.5],[3101.27,-1757.5],[3111.27,-1766.87],[3121.27,-1770.62],[3131.27,-1768.75],[3141.27,-1761.25],[3148.77,-1750.62],[3153.77,-1736.87],[3156.27,-1720],[3156.27,-1700],[3156.27,-1679.37],[3156.27,-1658.12],[3156.27,-1636.25],[3156.27,-1613.75],[3155.19,-1591.25],[3153.04,-1568.75],[3149.82,-1546.25],[3145.52,-1523.75],[3141.04,-1502.5],[3136.39,-1482.5],[3131.56,-1463.75],[3126.56,-1446.25],[3118.97,-1430],[3108.77,-1415],[3095.98,-1401.25],[3080.6,-1388.75],[3065.89,-1377.19],[3051.87,-1366.56],[3038.52,-1356.87],[3025.85,-1348.12],[3013.67,-1339.69],[3001.96,-1331.56],[2990.73,-1323.75],[2979.98,-1316.25],[2969.67,-1309.19],[2959.79,-1302.56],[2950.36,-1296.37],[2941.36,-1290.62],[2934.48,-1287.44],[2929.73,-1286.81],[2927.11,-1288.75],[2926.61,-1293.25],[2927.86,-1298.19],[2930.86,-1303.56]]};
BOATS.push({ id: "fishing-pescadores", name: "Panga pescadora de Playa Pescadores", model: "fishing", route: "pescadores-panga", length: 8.2, speed: 4.1, phase: 240, seed: 7.3, windows: [[5.2, 16.5, 0.7]], wake: { length: 40, stern: 3.4, halfWidth: 1.3, spread: 1.4, opacity: 0.94, seed: 7.7 }, maxDist: 6200, maxAlt: 3000 });
BOATS.push({ id: "panga-approach", name: "Panga de Playa Pescadores", model: "panga", route: "pescadores-approach", length: 6.4, speed: 3.1, phase: 18, seed: 8.1, windows: [[5.5, 18.5, 0.75]], wake: { length: 32, stern: 2.8, halfWidth: 1.0, spread: 1.15, opacity: 0.9, seed: 8.4 }, maxDist: 6200, maxAlt: 3000 });
/* COAST-LOOPS:end */
