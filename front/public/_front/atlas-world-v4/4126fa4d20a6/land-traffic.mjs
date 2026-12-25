/*
 * Costa Atlas V4 City — land traffic layer (P2B).
 * Distributed miniature traffic on real mapped roads: cars, colectivos and scooters on
 * closed right-hand-lane circuits built from work/roads.json (see land-routes.mjs and
 * tools/build-land-traffic.py). Shared-clock pure function of simulation time, hour and
 * night: deterministic on reload, batched in 3 body + 3 light + 3 ground-glow instanced
 * meshes, with stable per-vehicle ids/types/colours/speeds. No sound, no UI, no data
 * coupling.
 *
 * createLayer({ THREE, scene }) -> { update({time,hour,night,camera,effects}), dispose(), stats(), getVehicles() }
 */
import { LAND_ROUTES, LAND_ROUTE_META } from "./land-routes.mjs";
/* vehicles-enhance-v1 */
// Shared vehicle prototypes + liveries live in ./vehicles/kit.mjs.
import { LIVERY as KIT_LIVERY, PROTOTYPE_TYPES, PROTOTYPE_INFO, prototypeGeometry, buildFarBoxGeometry } from "./vehicles/kit.mjs";

const CORE_XZ = [-120, -360]; // Tulum town core (deterministic density weighting, never camera/view dependent)
const DENSITY_TIERS = [[450, 110], [900, 160], [1500, 230], [Infinity, 340]]; // [max min-distance to core, spacing m]
const MIN_ROUTE_M = 90;
const MAX_DUTY = 0.64;
const DUTY_LO = 0.02;
const LIGHTS_ALT_GATE_M = 2800; // above this altitude a car is sub-pixel; skip submit work
const ROAD_Y = 0.16; // sits on the mapped road surface (probed at integration: roads are flat at y≈0.12)

// Deterministic stable hash / rng (FNV-1a 32-bit + mulberry32) — never list-order or camera dependent.
function fnv1a(str) {
	let h = 0x811c9dc5;
	for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
	return h >>> 0;
}
function mulberry32(seed) {
	let a = seed >>> 0;
	return function () {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}
function smoothstep(a, b, x) {
	const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
	return t * t * (3 - 2 * t);
}
/** Time-of-day activity multiplier (Tulum local decimal hour): quiet night, morning and evening peaks. */
export function landActivityAt(hour) {
	const h = ((Number(hour) % 24) + 24) % 24;
	const g = (c, s) => Math.exp(-((h - c) / s) * ((h - c) / s));
	const a = 0.30 + 0.55 * g(8.2, 1.8) + 0.38 * g(12.5, 3.2) + 0.62 * g(18.0, 2.2);
	return Math.max(0.22, Math.min(1.05, a));
}
/** Headlight/taillight level from night (0..1). */
export function landLightsAt(night) {
	return smoothstep(0.18, 0.75, Number(night) || 0);
}
/** Deterministic road spacing for a route from its nearest approach to the town core. */
export function landSpacingFor(minCoreDistM, major) {
	let sp = DENSITY_TIERS[DENSITY_TIERS.length - 1][1];
	for (const [maxD, s] of DENSITY_TIERS) { if (minCoreDistM <= maxD) { sp = s; break; } }
	return major ? sp * 0.88 : sp;
}

// Vehicle paint palettes: [bodyTint r,g,b] multiplied over white vertex-coloured body boxes.
const CAR_COLOURS = [
	[0.94, 0.94, 0.92], [0.88, 0.88, 0.86], [0.80, 0.82, 0.84], [0.72, 0.16, 0.13], [0.18, 0.34, 0.58],
	[0.12, 0.52, 0.55], [0.90, 0.72, 0.22], [0.92, 0.46, 0.16], [0.24, 0.27, 0.30], [0.95, 0.84, 0.68],
	[0.52, 0.24, 0.42], [0.34, 0.55, 0.32],
];
const COLECTIVO_COLOURS = [[0.94, 0.93, 0.88], [0.96, 0.90, 0.74], [0.86, 0.90, 0.92], [0.82, 0.32, 0.22], [0.18, 0.55, 0.60]];
const SCOOTER_COLOURS = [[0.92, 0.92, 0.90], [0.86, 0.22, 0.18], [0.16, 0.42, 0.68], [0.92, 0.72, 0.20], [0.22, 0.55, 0.42], [0.26, 0.26, 0.30]];

// ------------------------------------------------------------------ merged low-poly geometry
function BoxBuilder() {
	this.pos = []; this.nor = []; this.col = []; this.idx = []; this.count = 0;
}
BoxBuilder.prototype.addBox = function (cx, cy, cz, sx, sy, sz, r, g, b, faces) {
	const hx = sx / 2, hy = sy / 2, hz = sz / 2;
	const x0 = cx - hx, x1 = cx + hx, y0 = cy - hy, y1 = cy + hy, z0 = cz - hz, z1 = cz + hz;
	const defs = [
		// [+nx, -nx, +ny, -ny, +nz, -nz] face: 4 corner offsets
		[1, 0, 0, [[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]]],
		[-1, 0, 0, [[x0, y0, z1], [x0, y1, z1], [x0, y1, z0], [x0, y0, z0]]],
		[0, 1, 0, [[x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0]]],
		[0, -1, 0, [[x0, y0, z1], [x0, y0, z0], [x1, y0, z0], [x1, y0, z1]]],
		[0, 0, 1, [[x1, y0, z1], [x1, y1, z1], [x0, y1, z1], [x0, y0, z1]]],
		[0, 0, -1, [[x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [x1, y0, z0]]],
	];
	const mask = faces == null ? 63 : faces;
	for (let f = 0; f < 6; f++) {
		if (!(mask & (1 << f))) continue;
		const d = defs[f];
		for (const c of d[3]) { this.pos.push(c[0], c[1], c[2]); this.nor.push(d[0], d[1], d[2]); this.col.push(r, g, b); }
		const i = this.count;
		this.idx.push(i, i + 1, i + 2, i, i + 2, i + 3);
		this.count += 4;
	}
};
BoxBuilder.prototype.build = function (THREE) {
	const geo = new THREE.BufferGeometry();
	geo.setAttribute("position", new THREE.Float32BufferAttribute(this.pos, 3));
	geo.setAttribute("normal", new THREE.Float32BufferAttribute(this.nor, 3));
	geo.setAttribute("color", new THREE.Float32BufferAttribute(this.col, 3));
	geo.setIndex(this.idx);
	geo.computeBoundingSphere();
	return geo;
};

// Body geometry: +X forward, origin at road contact, vertex colours white where instanceColor tints.
function buildCarGeometry(THREE) {
	const b = new BoxBuilder();
	// lower body
	b.addBox(0, 0.62, 0, 4.7, 0.66, 1.9, 1, 1, 1);
	// glass band
	b.addBox(-0.18, 1.12, 0, 2.62, 0.42, 1.78, 0.16, 0.21, 0.26);
	// roof
	b.addBox(-0.20, 1.42, 0, 2.40, 0.14, 1.70, 1, 1, 1);
	// hood/boot caps (body colour) front & rear overhang
	b.addBox(1.72, 0.99, 0, 1.18, 0.10, 1.84, 1, 1, 1);
	b.addBox(-1.78, 0.99, 0, 0.98, 0.10, 1.84, 1, 1, 1);
	// axles / dark wheel bands
	b.addBox(1.42, 0.30, 0, 0.74, 0.56, 1.94, 0.10, 0.10, 0.11);
	b.addBox(-1.42, 0.30, 0, 0.74, 0.56, 1.94, 0.10, 0.10, 0.11);
	return b.build(THREE);
}
function buildColectivoGeometry(THREE) {
	const b = new BoxBuilder();
	// body shell
	b.addBox(0, 1.42, 0, 7.9, 1.78, 2.26, 1, 1, 1);
	// painted waist stripe (teal fixed tint so every colectivo reads as transit)
	b.addBox(0, 0.92, 0, 7.94, 0.34, 2.30, 0.34, 0.72, 0.76);
	// window band
	b.addBox(-0.12, 1.72, 0, 7.05, 0.66, 2.30, 0.14, 0.18, 0.23);
	// windshield
	b.addBox(3.96, 1.66, 0, 0.10, 0.72, 1.96, 0.14, 0.18, 0.23);
	// roof
	b.addBox(0, 2.36, 0, 7.5, 0.16, 2.10, 1, 1, 1);
	// axles
	b.addBox(2.45, 0.40, 0, 0.84, 0.72, 2.32, 0.10, 0.10, 0.11);
	b.addBox(-2.45, 0.40, 0, 0.84, 0.72, 2.32, 0.10, 0.10, 0.11);
	return b.build(THREE);
}
function buildScooterGeometry(THREE) {
	const b = new BoxBuilder();
	// scooter deck/body (tinted)
	b.addBox(0.05, 0.56, 0, 1.9, 0.46, 0.52, 1, 1, 1);
	// front leg shield + handlebar
	b.addBox(0.80, 0.92, 0, 0.26, 0.78, 0.62, 1, 1, 1);
	b.addBox(0.72, 1.32, 0, 0.16, 0.12, 0.88, 0.14, 0.14, 0.16);
	// wheels
	b.addBox(0.74, 0.28, 0, 0.52, 0.52, 0.16, 0.10, 0.10, 0.11);
	b.addBox(-0.74, 0.28, 0, 0.52, 0.52, 0.16, 0.10, 0.10, 0.11);
	// rider torso + helmet (dark jacket, light helmet so the scooter reads from above)
	b.addBox(-0.22, 1.24, 0, 0.56, 0.72, 0.58, 0.30, 0.33, 0.40);
	b.addBox(-0.12, 1.76, 0, 0.38, 0.36, 0.40, 0.88, 0.88, 0.84);
	// rear box
	b.addBox(-0.68, 0.92, 0, 0.46, 0.32, 0.50, 0.22, 0.22, 0.24);
	return b.build(THREE);
}

// Lamp geometry: warm head lamps at +X, red tail lamps at -X. Vertex colours only.
const WARM = [1.0, 0.92, 0.68];
const RED = [1.0, 0.14, 0.08];
function buildLampGeometry(THREE, dims, big) {
	const b = new BoxBuilder();
	const { len, width, lampY } = dims;
	const zOff = width * 0.30;
	const ls = big ? 1.45 : 1.25;
	// head lamps (two) — slightly oversized for legibility at City altitude
	for (const s of [-1, 1]) b.addBox(len / 2 + 0.04, lampY, s * zOff, 0.12, 0.34 * ls, 0.56 * ls, WARM[0], WARM[1], WARM[2]);
	// tail lamps (two)
	for (const s of [-1, 1]) b.addBox(-len / 2 - 0.04, lampY + 0.06, s * zOff, 0.12, 0.30 * ls, 0.50 * ls, RED[0], RED[1], RED[2]);
	return b.build(THREE);
}
// Ground light pools: additive gradient quads (bright near lamp -> black far) on the road surface.
function buildGlowGeometry(THREE, dims) {
	const pos = [], col = [], idx = [];
	const { len, width, headReach, headSpread, tailReach, tailSpread } = dims;
	function quad(x0, z0a, z0b, x1, z1a, z1b, c0, c1, y) {
		const i = pos.length / 3;
		pos.push(x0, y, z0a, x0, y, z0b, x1, y, z1b, x1, y, z1a);
		col.push(c0[0], c0[1], c0[2], c0[0], c0[1], c0[2], c1[0], c1[1], c1[2], c1[0], c1[1], c1[2]);
		idx.push(i, i + 1, i + 2, i, i + 2, i + 3);
	}
	const hz0 = width * 0.34, hz1 = width * headSpread;
	// lifted slightly above the road ribbon so the additive pool never z-fights at city distance
	const GY = 0.30;
	quad(len / 2 + 0.15, hz0, -hz0, len / 2 + headReach, hz1, -hz1, [1.05, 0.86, 0.52], [0, 0, 0], GY);
	const tz0 = width * 0.34, tz1 = width * tailSpread;
	quad(-len / 2 - 0.15, -tz0, tz0, -len / 2 - tailReach, -tz1, tz1, [0.88, 0.07, 0.04], [0, 0, 0], GY);
	const geo = new THREE.BufferGeometry();
	geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
	geo.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
	geo.setIndex(idx);
	geo.computeBoundingSphere();
	return geo;
}

// City zone-profile moving-traffic mix (city mode).
const VEH_CITY_MODE = true;
const VEH_PROFILE_NAMES = ["centro","residential","frontier","coast","condo"];
const VEH_FALLBACK_PROFILE = "residential";
const VEH_TRAFFIC_MIX = {"centro":{"major":{"car":26,"colectivo":24,"scooter":10,"taxi":26,"coach":1.5,"beetle":6,"pickup":4,"pickup_cargo":2.5},"mixed":{"car":31,"colectivo":20,"scooter":12,"taxi":20,"coach":1,"beetle":7,"pickup":6,"pickup_cargo":3},"avenue":{"car":35,"colectivo":14,"scooter":16,"taxi":12,"coach":0.6,"beetle":9,"pickup":10,"pickup_cargo":3.4},"lane":{"car":50,"colectivo":0,"scooter":20,"taxi":10,"coach":0,"beetle":10,"pickup":7.5,"pickup_cargo":2.5}},"residential":{"major":{"car":27,"colectivo":20,"scooter":14,"taxi":13,"coach":1.5,"beetle":13,"pickup":8,"pickup_cargo":3.5},"mixed":{"car":31,"colectivo":15,"scooter":16,"taxi":11,"coach":1,"beetle":14,"pickup":8,"pickup_cargo":4},"avenue":{"car":35,"colectivo":11,"scooter":18,"taxi":9,"coach":0.6,"beetle":14,"pickup":8,"pickup_cargo":4.4},"lane":{"car":40,"colectivo":0,"scooter":27,"taxi":4,"coach":0,"beetle":18,"pickup":8,"pickup_cargo":3}},"frontier":{"major":{"car":34,"colectivo":6,"scooter":17,"taxi":4,"coach":0.5,"beetle":12,"pickup":20.5,"pickup_cargo":6},"mixed":{"car":36,"colectivo":4,"scooter":19,"taxi":3,"coach":0.2,"beetle":12,"pickup":19,"pickup_cargo":5.8},"avenue":{"car":38,"colectivo":3,"scooter":21,"taxi":2,"coach":0,"beetle":12,"pickup":18,"pickup_cargo":6},"lane":{"car":40,"colectivo":0,"scooter":25,"taxi":2,"coach":0,"beetle":12,"pickup":17,"pickup_cargo":4}},"coast":{"major":{"car":24,"colectivo":16,"scooter":22,"taxi":18,"coach":1,"beetle":6,"pickup":9,"pickup_cargo":4},"mixed":{"car":28,"colectivo":12,"scooter":24,"taxi":14,"coach":0.5,"beetle":7,"pickup":9,"pickup_cargo":5.5},"avenue":{"car":33,"colectivo":10,"scooter":24,"taxi":11,"coach":0.4,"beetle":8,"pickup":9,"pickup_cargo":4.6},"lane":{"car":42,"colectivo":0,"scooter":30,"taxi":8,"coach":0,"beetle":6,"pickup":11,"pickup_cargo":3}},"condo":{"major":{"car":18,"colectivo":24,"scooter":8,"taxi":12,"coach":1,"beetle":4,"pickup":21,"pickup_cargo":12},"mixed":{"car":24,"colectivo":20,"scooter":10,"taxi":11,"coach":0.5,"beetle":5,"pickup":19,"pickup_cargo":10.5},"avenue":{"car":31,"colectivo":15,"scooter":14,"taxi":10,"coach":0.5,"beetle":6,"pickup":15,"pickup_cargo":8.5},"lane":{"car":35,"colectivo":0,"scooter":18,"taxi":6,"coach":0,"beetle":7,"pickup":21,"pickup_cargo":13}}};
const VEH_TYPE_ORDER = ["car", "colectivo", "scooter", "taxi", "coach", "beetle", "pickup", "pickup_cargo"];
const VEH_PROFILE_COUNTS = {};
const _vehWarnedProfiles = new Set();
function vehNormalizeProfile(name) {
	const p = String(name == null ? "" : name).trim().toLowerCase();
	if (VEH_PROFILE_NAMES.indexOf(p) >= 0) return p;
	if (!_vehWarnedProfiles.has(p)) {
		_vehWarnedProfiles.add(p);
		console.warn('vehicles: unknown zone profile "' + p + '"; treating as ' + VEH_FALLBACK_PROFILE);
	}
	return VEH_FALLBACK_PROFILE;
}
async function vehLoadZones() {
	try {
		const [mj, png] = await Promise.all([
			fetch(new URL("./shared/zones.json", import.meta.url)).then((r) => (r.ok ? r.json() : null)),
			fetch(new URL("./shared/zones.png", import.meta.url)).then((r) => (r.ok ? r.arrayBuffer() : null)),
		]);
		if (!mj || !png) { console.warn("vehicles: shared zones texture missing; using " + VEH_FALLBACK_PROFILE + " mix"); return null; }
		const bytes = new Uint8Array(png);
		if (bytes.length < 33 || bytes[0] !== 0x89 || bytes[1] !== 0x50 || bytes[2] !== 0x4e || bytes[3] !== 0x47) throw new Error("not a PNG");
		const dv = new DataView(png);
		let pos = 8, w = 0, h = 0, bitDepth = 0, colorType = 0, interlace = 0;
		const idats = [];
		let idatLen = 0;
		while (pos + 8 <= bytes.length) {
			const len = dv.getUint32(pos);
			const type = String.fromCharCode(bytes[pos + 4], bytes[pos + 5], bytes[pos + 6], bytes[pos + 7]);
			if (type === "IHDR") {
				w = dv.getUint32(pos + 8); h = dv.getUint32(pos + 12);
				bitDepth = bytes[pos + 16]; colorType = bytes[pos + 17]; interlace = bytes[pos + 20];
			} else if (type === "IDAT") {
				idats.push(bytes.subarray(pos + 8, pos + 8 + len)); idatLen += len;
			} else if (type === "IEND") break;
			pos += 12 + len;
		}
		if (bitDepth !== 8 || colorType !== 6 || interlace !== 0) throw new Error("unsupported PNG layout");
		const packed = new Uint8Array(idatLen);
		let off = 0;
		for (const part of idats) { packed.set(part, off); off += part.length; }
		const stream = new Blob([packed]).stream().pipeThrough(new DecompressionStream("deflate"));
		const rawBuf = await new Response(stream).arrayBuffer();
		const raw = new Uint8Array(rawBuf);
		const bpp = 4, stride = w * bpp;
		if (raw.length < (stride + 1) * h) throw new Error("truncated PNG data");
		const px = new Uint8Array(w * h * 4);
		const prev = new Uint8Array(stride), cur = new Uint8Array(stride);
		let rp = 0;
		for (let y = 0; y < h; y++) {
			const filter = raw[rp++];
			for (let x = 0; x < stride; x++) {
				const rv = raw[rp++];
				const a = x >= bpp ? cur[x - bpp] : 0;
				const b = prev[x];
				const c = x >= bpp ? prev[x - bpp] : 0;
				let v;
				if (filter === 0) v = rv;
				else if (filter === 1) v = rv + a;
				else if (filter === 2) v = rv + b;
				else if (filter === 3) v = rv + ((a + b) >> 1);
				else if (filter === 4) {
					const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c);
					v = rv + ((pa <= pb && pa <= pc) ? a : (pb <= pc ? b : c));
				} else throw new Error("bad PNG filter " + filter);
				cur[x] = v & 255;
			}
			px.set(cur, y * stride);
			prev.set(cur);
		}
		const names = Array.isArray(mj.profiles) && mj.profiles.length ? mj.profiles.slice() : VEH_PROFILE_NAMES.slice();
		const reds = new Set();
		for (let i = 0; i < px.length; i += 4) reds.add(px[i]);
		const vals = Array.from(reds).sort((a, b) => a - b);
		let stops;
		if (vals.length === names.length) stops = vals;
		else if (names.length <= 1) stops = [0];
		else {
			let step = Math.round(255 / (names.length - 1));
			const enc = mj.encoding && typeof mj.encoding.R === "string" ? mj.encoding.R : "";
			const mm = /index\s*\*\s*(\d+)/i.exec(enc);
			if (mm && Number(mm[1]) > 0 && Number(mm[1]) * (names.length - 1) <= 255) step = Number(mm[1]);
			stops = names.map((_, i) => i * step);
		}
		return { meta: mj, px, w, h, names, stops };
	} catch (err) {
		console.warn("vehicles: could not read shared zones texture (" + String((err && err.message) || err) + "); using " + VEH_FALLBACK_PROFILE + " mix");
		return null;
	}
}
const VEH_ZONE_DATA = await vehLoadZones();
function vehZoneAt(x, z) {
	const d = VEH_ZONE_DATA;
	if (!d) return { profile: VEH_FALLBACK_PROFILE, commercial: 0, weight: 0 };
	const m = d.meta || {};
	const b = Array.isArray(m.bounds) ? m.bounds : null;
	if (!b || b.length < 4) return { profile: VEH_FALLBACK_PROFILE, commercial: 0, weight: 0 };
	const cellM = Number(m.cellM) || 50;
	const col = Math.floor((x - b[0]) / cellM), row = Math.floor((z - b[1]) / cellM);
	if (col < 0 || row < 0 || col >= d.w || row >= d.h) return { profile: VEH_FALLBACK_PROFILE, commercial: 0, weight: 0 };
	const o = (row * d.w + col) * 4;
	const r = d.px[o];
	let best = 0, bd = 1e9;
	for (let i = 0; i < d.stops.length; i++) { const dd = Math.abs(d.stops[i] - r); if (dd < bd) { bd = dd; best = i; } }
	const rawName = d.names[best] != null ? d.names[best] : VEH_FALLBACK_PROFILE;
	return { profile: vehNormalizeProfile(rawName), commercial: Math.max(0, Math.min(1, d.px[o + 1] / 255)), weight: Math.max(0, Math.min(1, d.px[o + 2] / 255)) };
}
const _vehMixCache = new Map();
function vehMixCumulative(profile, cls, commercial) {
	const band = Math.round(Math.max(0, Math.min(1, Number(commercial) || 0)) * 4) / 4;
	const key = profile + "|" + cls + "|" + band;
	let hit = _vehMixCache.get(key);
	if (hit) return hit;
	const prof = VEH_TRAFFIC_MIX[profile] || VEH_TRAFFIC_MIX[VEH_FALLBACK_PROFILE];
	const row = (prof && (prof[cls] || prof.avenue || prof.major || prof.lane)) || {};
	const boost = 1 + 0.55 * band;
	const cum = [];
	let total = 0;
	for (const type of VEH_TYPE_ORDER) {
		let w = Number(row[type]) || 0;
		if (type === "taxi" || type === "colectivo") w *= boost;
		if (cls === "lane" && (type === "coach" || type === "colectivo")) w = 0;
		total += w; cum.push(total);
	}
	hit = { total, cum };
	_vehMixCache.set(key, hit);
	return hit;
}
function pickTrafficTypeCity(profile, commercial, route, major, mixed, t) {
	const p = vehNormalizeProfile(profile);
	const wide = route.w >= 8;
	const cls = wide ? (major ? "major" : mixed ? "mixed" : "avenue") : "lane";
	const mix = vehMixCumulative(p, cls, commercial);
	const pick = Math.max(0, Math.min(0.999999, Number(t) || 0)) * mix.total;
	for (let i = 0; i < mix.cum.length; i++) if (pick < mix.cum[i]) return VEH_TYPE_ORDER[i];
	return "car";
}
function routePointAt(route, s, out) {
	const L = route.length;
	let d = s % L; if (d < 0) d += L;
	const cum = route.cum, n = route.n;
	let lo = 0, hi = n;
	while (lo + 1 < hi) { const mid = (lo + hi) >> 1; if (cum[mid] <= d) lo = mid; else hi = mid; }
	const i = lo, j = (i + 1) % n;
	const seg = cum[i + 1] - cum[i];
	const tt = seg > 1e-6 ? (d - cum[i]) / seg : 0;
	out.x = route.x[i] + (route.x[j] - route.x[i]) * tt;
	out.z = route.z[i] + (route.z[j] - route.z[i]) * tt;
}
const _vehZp = { x: 0, z: 0 };
const TYPES = PROTOTYPE_TYPES;
const UNIFORM = [[1, 1, 1]];
function makeKitDef(type, colours, sizeJitter) {
	const inf = PROTOTYPE_INFO[type];
	return {
		len: inf.len, width: inf.width, lampY: inf.lampY, yawOffset: 0, bigLamps: !!inf.bigLamps,
		buildGeo: (THREE) => prototypeGeometry(THREE, type),
		lights: { len: inf.len, width: inf.width, lampY: inf.lampY },
		glow: { len: inf.len, width: inf.width, headReach: inf.glowHeadReach, headSpread: inf.glowHeadSpread, tailReach: inf.glowTailReach, tailSpread: inf.glowTailSpread },
		colours, sizeBase: 1.0, sizeJitter,
	};
}
const TYPE_DEFS = {
	car: makeKitDef("car", KIT_LIVERY.car.colours, 0.07),
	taxi: makeKitDef("taxi", UNIFORM, 0.03),
	colectivo: makeKitDef("colectivo", UNIFORM, 0.03),
	coach: makeKitDef("coach", UNIFORM, 0.03),
	beetle: makeKitDef("beetle", KIT_LIVERY.beetle.colours, 0.05),
	pickup: makeKitDef("pickup", KIT_LIVERY.pickup.colours, 0.04),
	pickup_cargo: makeKitDef("pickup_cargo", KIT_LIVERY.pickup_cargo.colours, 0.04),
	scooter: {
		len: 2.05, width: 0.62, lampY: 0.92, yawOffset: 0,
		buildGeo: buildScooterGeometry,
		lights: { len: 2.05, width: 0.62, lampY: 0.92 },
		glow: { len: 2.05, width: 0.62, headReach: 6.0, headSpread: 2.0, tailReach: 2.2, tailSpread: 1.0 },
		colours: KIT_LIVERY.scooter.colours, sizeBase: 1.22, sizeJitter: 0.08,
	},
};
// Road-class mix: major avenues carry more colectivos/taxis and a few coaches
// (coaches only on >=8 m mapped roads); residential streets stay mostly cars,
// beetles, pickups and scooters. Returns a prototype type for t in [0,1).
function pickTrafficType(route, major, mixed, t) {
	const wide = route.w >= 8;
	if (wide && major) {
		if (t < 0.015) return "coach";
		if (t < 0.225) return "colectivo";
		if (t < 0.425) return "taxi";
		if (t < 0.515) return "beetle";
		if (t < 0.575) return "pickup";
		if (t < 0.595) return "pickup_cargo";
		if (t < 0.715) return "scooter";
		return "car";
	}
	if (wide && mixed) {
		if (t < 0.012) return "coach";
		if (t < 0.192) return "colectivo";
		if (t < 0.352) return "taxi";
		if (t < 0.452) return "beetle";
		if (t < 0.522) return "pickup";
		if (t < 0.550) return "pickup_cargo";
		if (t < 0.710) return "scooter";
		return "car";
	}
	if (wide) {
		if (t < 0.005) return "coach";
		if (t < 0.115) return "colectivo";
		if (t < 0.215) return "taxi";
		if (t < 0.365) return "beetle";
		if (t < 0.435) return "pickup";
		if (t < 0.460) return "pickup_cargo";
		if (t < 0.680) return "scooter";
		return "car";
	}
	// residential (narrow 5.5 m lanes): mostly cars, beetles, pickups, scooters
	if (t < 0.260) return "scooter";
	if (t < 0.440) return "beetle";
	if (t < 0.540) return "pickup";
	if (t < 0.570) return "pickup_cargo";
	if (t < 0.620) return "taxi";
	return "car";
}
// Moving-fleet LOD: full models inside 250 m, one 10-tri bevelled box beyond,
// per-instance cull past the old land-route traffic range (2600 m).
const FAR_LOD_M = 250;
const TRAFFIC_RANGE_M = Number(LAND_ROUTE_META && LAND_ROUTE_META.radiusM) || 2600;
const triCount = (g) => (g.index ? g.index.count / 3 : g.attributes.position.count / 3);

// ------------------------------------------------------------------ layer
export function createLayer({ THREE, scene, traffic: initialTraffic = null }) {
	const group = new THREE.Group();
	group.name = "land-traffic";
	group.visible = false;

	// --- decode routes into compact sample tables
	const routes = [];
	for (const r of LAND_ROUTES) {
		const raw = r.pts;
		const n = raw.length / 2;
		const x = new Float32Array(n), z = new Float32Array(n);
		for (let i = 0; i < n; i++) { x[i] = raw[i * 2]; z[i] = raw[i * 2 + 1]; }
		const cum = new Float32Array(n + 1);
		let total = 0;
		for (let i = 0; i < n; i++) {
			const j = (i + 1) % n;
			total += Math.hypot(x[j] - x[i], z[j] - z[i]);
			cum[i + 1] = total;
		}
		// nearest approach to the town core (density weighting only; stable world geometry)
		let minCore = Infinity;
		for (let i = 0; i < n; i++) {
			const dx = x[i] - CORE_XZ[0], dz = z[i] - CORE_XZ[1];
			const d2 = dx * dx + dz * dz;
			if (d2 < minCore) minCore = d2;
		}
		routes.push({ id: r.id, maj: r.maj || 0, w: r.w || 5.5, x, z, cum, n, length: total, minCore: Math.sqrt(minCore) });
	}
	// deterministic order by id (data file is sorted; re-sort defensively)
	routes.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
	/* live-traffic-v1 */
	let trafficInput = null;
	let trafficRevision = 0;
	const trafficState = { mode: "simulated", feedState: "simulated", fetchedAt: null, matchedRoutes: 0, corridors: [] };
	const trafficCorridorStats = new Map();
	function _liveSegDist2(px, pz, ax, az, bx, bz) {
		const dx = bx - ax, dz = bz - az;
		const l2 = dx * dx + dz * dz;
		let t = l2 > 1e-9 ? ((px - ax) * dx + (pz - az) * dz) / l2 : 0;
		t = t < 0 ? 0 : t > 1 ? 1 : t;
		const qx = ax + dx * t, qz = az + dz * t;
		return (px - qx) * (px - qx) + (pz - qz) * (pz - qz);
	}
	function _liveRouteDist(route, corridor) {
		if (route.maxX < corridor.minX - corridor.radius || route.minX > corridor.maxX + corridor.radius || route.maxZ < corridor.minZ - corridor.radius || route.minZ > corridor.maxZ + corridor.radius) return Infinity;
		let best = Infinity;
		const path = corridor.path;
		for (let i = 0; i < route.n; i++) {
			const px = route.x[i], pz = route.z[i];
			for (let p = 0; p + 3 < path.length; p += 2) {
				const d = _liveSegDist2(px, pz, path[p], path[p + 1], path[p + 2], path[p + 3]);
				if (d < best) best = d;
			}
		}
		return Math.sqrt(best);
	}
	function _coerceTraffic(next) {
		if (!next || typeof next !== "object") return null;
		const source = next.traffic && Array.isArray(next.traffic.corridors) ? next.traffic : next;
		if (!Array.isArray(source.corridors)) return null;
		return {
			state: source.state, fetchedAt: source.fetchedAt || null,
			corridors: source.corridors.map((c) => ({
				id: c.id, label: c.label || c.nameEn || c.id, state: c.state,
				worldPath: Array.isArray(c.worldPath) ? c.worldPath : [], matchRadiusM: c.matchRadiusM,
				densityFactor: c.densityFactor, speedFactor: c.speedFactor, confidence: c.confidence,
			})),
		};
	}
	function applyTraffic(next) {
		trafficInput = _coerceTraffic(next);
		const rawCorridors = trafficInput && Array.isArray(trafficInput.corridors) ? trafficInput.corridors : [];
		const liveCorridors = [];
		for (let ci = 0; ci < rawCorridors.length; ci++) {
			const c = rawCorridors[ci];
			if (!c || c.state !== "live" || !Array.isArray(c.worldPath) || c.worldPath.length < 4) continue;
			const path = c.worldPath;
			let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
			for (let p = 0; p + 1 < path.length; p += 2) {
				if (path[p] < minX) minX = path[p]; if (path[p] > maxX) maxX = path[p];
				if (path[p + 1] < minZ) minZ = path[p + 1]; if (path[p + 1] > maxZ) maxZ = path[p + 1];
			}
			liveCorridors.push({
				id: String(c.id || ("corridor-" + ci)),
				label: String(c.label || c.id || "corridor"),
				path, minX, maxX, minZ, maxZ,
				radius: Number.isFinite(Number(c.matchRadiusM)) ? Number(c.matchRadiusM) : 35,
				densityFactor: Math.max(0.35, Math.min(1.9, Number.isFinite(Number(c.densityFactor)) ? Number(c.densityFactor) : 1)),
				speedFactor: Math.max(0.25, Math.min(1.6, Number.isFinite(Number(c.speedFactor)) ? Number(c.speedFactor) : 1)),
				matched: 0,
			});
		}
		for (let ri = 0; ri < routes.length; ri++) {
			const route = routes[ri];
			route.trafficDensity = 1;
			route.trafficSpeed = 1;
			route.trafficCorridor = null;
			if (!liveCorridors.length) continue;
			let best = null, bestD = Infinity;
			for (let ci = 0; ci < liveCorridors.length; ci++) {
				const corridor = liveCorridors[ci];
				const d = _liveRouteDist(route, corridor);
				if (d <= corridor.radius && d < bestD) { best = corridor; bestD = d; }
			}
			if (best) {
				route.trafficDensity = best.densityFactor;
				route.trafficSpeed = best.speedFactor;
				route.trafficCorridor = best.id;
				best.matched++;
			}
		}
		trafficCorridorStats.clear();
		for (let ci = 0; ci < liveCorridors.length; ci++) {
			const c = liveCorridors[ci];
			trafficCorridorStats.set(c.id, { id: c.id, label: c.label, matchedRoutes: c.matched, densityFactor: c.densityFactor, speedFactor: c.speedFactor });
		}
		let matchedRoutes = 0;
		for (const route of routes) if (route.trafficCorridor) matchedRoutes++;
		const feedState = trafficInput ? String(trafficInput.state || "unknown") : "simulated";
		const liveActive = liveCorridors.length > 0;
		trafficState.mode = liveActive ? "live" : "simulated";
		trafficState.feedState = feedState;
		trafficState.fetchedAt = trafficInput && typeof trafficInput.fetchedAt === "string" ? trafficInput.fetchedAt : null;
		trafficState.matchedRoutes = matchedRoutes;
		trafficState.corridors = Array.from(trafficCorridorStats.values()).map((c) => ({ ...c }));
		trafficRevision++;
		return { mode: trafficState.mode, state: trafficState.feedState, fetchedAt: trafficState.fetchedAt, matchedRoutes, corridors: trafficState.corridors.map((c) => ({ ...c })) };
	}
	for (let ri = 0; ri < routes.length; ri++) {
		const r = routes[ri];
		let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
		for (let i = 0; i < r.n; i++) { const x = r.x[i], z = r.z[i]; if (x < minX) minX = x; if (x > maxX) maxX = x; if (z < minZ) minZ = z; if (z > maxZ) maxZ = z; }
		r.minX = minX; r.maxX = maxX; r.minZ = minZ; r.maxZ = maxZ;
	}
	applyTraffic(initialTraffic || (typeof globalThis !== "undefined" ? globalThis.__ATLAS_LIVE_TRAFFIC__ : null));
	if (typeof window !== "undefined" && window.addEventListener) {
		window.addEventListener("atlas:live-data", (ev) => { try { applyTraffic(ev && ev.detail); } catch (_) {} });
	}

	// --- allocate vehicles deterministically: stable id = type + route id + slot
	const vehicles = [];
	const typeBuckets = {};
	for (const t of TYPES) typeBuckets[t] = [];
	for (const route of routes) {
		if (route.length < MIN_ROUTE_M) continue;
		const major = route.maj >= 0.5;
		const mixed = route.maj > 0.2;
		const spacing = landSpacingFor(route.minCore, major);
		const n = Math.max(1, Math.floor(route.length / spacing));
		const rngRoute = mulberry32(fnv1a("route|cruise|" + route.id));
		// one cruise speed per circuit so same-lane vehicles never catch/clip each other
		const cruise = (major ? 11.2 : mixed ? 9.4 : 8.2) * (0.90 + 0.22 * rngRoute());
		for (let j = 0; j < n; j++) {
			const seed = fnv1a(route.id + "|slot|" + j);
			const rng = mulberry32(seed);
			let type, def, colour, size, phase;
			if (VEH_CITY_MODE) {
				const tPick = rng();
				const colourPick = rng(), sizePick = rng();
				const jitter = (rng() - 0.5) * 0.16; // fraction of a cell
				phase = ((j + 0.5 + jitter + n) % n) / n * route.length;
				routePointAt(route, phase, _vehZp);
				const zone = vehZoneAt(_vehZp.x, _vehZp.z);
				type = pickTrafficTypeCity(zone.profile, zone.commercial, route, major, mixed, tPick);
				VEH_PROFILE_COUNTS[zone.profile] = (VEH_PROFILE_COUNTS[zone.profile] || 0) + 1;
				def = TYPE_DEFS[type];
				colour = def.colours[Math.floor(colourPick * def.colours.length) % def.colours.length];
				size = def.sizeBase * (1 - def.sizeJitter + 2 * def.sizeJitter * sizePick);
			} else {
				const tPick = rng();
				type = pickTrafficType(route, major, mixed, tPick);
				def = TYPE_DEFS[type];
				colour = def.colours[Math.floor(rng() * def.colours.length) % def.colours.length];
				size = def.sizeBase * (1 - def.sizeJitter + 2 * def.sizeJitter * rng());
				const jitter = (rng() - 0.5) * 0.16; // fraction of a cell
				phase = ((j + 0.5 + jitter + n) % n) / n * route.length;
			}
			const duty = DUTY_LO + (MAX_DUTY - DUTY_LO) * rng();
			const yawJitter = (rng() - 0.5) * 0.0; // keep exact lane tangent
			const v = {
				index: vehicles.length, id: `${type}-${route.id}-${j}`, type, routeIndex: routes.indexOf(route),
				routeId: route.id, slot: j, phase, cruise, duty, colour, size, yawJitter,
				x: 0, z: 0, headingRad: 0, speed: 0, active: 1, scale: 1, dist: 0,
			};
			vehicles.push(v);
			typeBuckets[type].push(v);
		}
	}
	// route.index lookup (avoid indexOf in hot path)
	for (let ri = 0; ri < routes.length; ri++) routes[ri].index = ri;

	// --- batched instanced meshes
	const bodyMat = new THREE.MeshLambertMaterial({ name: "land-traffic:bodies", vertexColors: true, toneMapped: true });
	const lampMat = new THREE.MeshBasicMaterial({ name: "land-traffic:lamps", vertexColors: true, toneMapped: false });
	const glowMat = new THREE.MeshBasicMaterial({
		name: "land-traffic:glow", vertexColors: true, transparent: true, opacity: 0.9,
		blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, side: THREE.DoubleSide,
	});
	const meshes = {};
	const disposables = [bodyMat, lampMat, glowMat];
	let triangles = 0;
	for (const type of TYPES) {
		const def = TYPE_DEFS[type];
		const list = typeBuckets[type];
		const count = list.length;
		if (!count) continue;
		const bodyGeo = def.buildGeo(THREE);
		const body = new THREE.InstancedMesh(bodyGeo, bodyMat, count);
		body.name = `land-traffic:${type}:bodies`;
		body.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
		body.frustumCulled = false; body.castShadow = false; body.receiveShadow = false;
		body.renderOrder = 1;
		const c = new THREE.Color();
		for (let i = 0; i < count; i++) {
			const v = list[i];
			c.setRGB(v.colour[0], v.colour[1], v.colour[2], THREE.SRGBColorSpace);
			body.setColorAt(i, c);
			v.instIndex = i;
		}
		if (body.instanceColor) body.instanceColor.needsUpdate = true;
		const lampGeo = buildLampGeometry(THREE, def.lights, !!def.bigLamps);
		const lamps = new THREE.InstancedMesh(lampGeo, lampMat, count);
		lamps.name = `land-traffic:${type}:lamps`;
		lamps.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
		lamps.frustumCulled = false; lamps.castShadow = false; lamps.receiveShadow = false;
		lamps.renderOrder = 2; lamps.visible = false;
		const glowGeo = buildGlowGeometry(THREE, def.glow);
		const glow = new THREE.InstancedMesh(glowGeo, glowMat, count);
		glow.name = `land-traffic:${type}:glow`;
		glow.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
		glow.frustumCulled = false; glow.castShadow = false; glow.receiveShadow = false;
		glow.renderOrder = 3; glow.visible = false;
		group.add(body, lamps, glow);
		meshes[type] = { body, lamps, glow, list, count, bodyTris: triCount(bodyGeo), lampTris: triCount(lampGeo), glowTris: triCount(glowGeo) };
		disposables.push(bodyGeo, lampGeo, glowGeo);
		const tris = (geo) => (geo.index ? geo.index.count / 3 : geo.attributes.position.count / 3);
		triangles += count * (tris(bodyGeo) + tris(lampGeo) + tris(glowGeo));
	}
	// one shared far-LOD instanced mesh: single bevelled box with roof colour (10 tris)
	const farGeo = buildFarBoxGeometry(THREE);
	const farBodies = new THREE.InstancedMesh(farGeo, bodyMat, vehicles.length);
	farBodies.name = "land-traffic:far:bodies";
	farBodies.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
	farBodies.frustumCulled = false; farBodies.castShadow = false; farBodies.receiveShadow = false;
	farBodies.renderOrder = 1; farBodies.count = 0; farBodies.visible = false;
	const _fc = new THREE.Color();
	for (let fi = 0; fi < vehicles.length; fi++) {
		const v = vehicles[fi];
		_fc.setRGB(v.colour[0], v.colour[1], v.colour[2], THREE.SRGBColorSpace);
		farBodies.setColorAt(fi, _fc);
	}
	if (farBodies.instanceColor) farBodies.instanceColor.needsUpdate = true;
	group.add(farBodies);
	disposables.push(farGeo);
	const farBoxTris = triCount(farGeo);
	scene.add(group);

	// scratch objects
	const _m = new THREE.Matrix4();
	const _p = new THREE.Vector3();
	const _q = new THREE.Quaternion();
	const _s = new THREE.Vector3();
	const _up = new THREE.Vector3(0, 1, 0);
	const _fwd = new THREE.Vector3();

	// raw point on a route at distance s (binary search, no allocation)
	function pointAt(route, s, out) {
		const L = route.length;
		let d = s % L; if (d < 0) d += L;
		const cum = route.cum, n = route.n;
		let lo = 0, hi = n;
		while (lo + 1 < hi) {
			const mid = (lo + hi) >> 1;
			if (cum[mid] <= d) lo = mid; else hi = mid;
		}
		const i = lo, j = (i + 1) % n;
		const seg = cum[i + 1] - cum[i];
		const t = seg > 1e-6 ? (d - cum[i]) / seg : 0;
		out.x = route.x[i] + (route.x[j] - route.x[i]) * t;
		out.z = route.z[i] + (route.z[j] - route.z[i]) * t;
	}
	const _pA = { x: 0, z: 0 }, _pB = { x: 0, z: 0 }, _pC = { x: 0, z: 0 };
	// Precompute a smoothed heading table per route (0.5 m spacing): centred chord over +/-2.4 m,
	// unwrapped around the closed circuit and box-smoothed over +/-3 m. This spreads hairpins and
	// cul-de-sac U-turns into a continuous rotation instead of snapping at mapped corners.
	const HEAD_HALF_M = 2.4, HEAD_SMOOTH_M = 3.0;
	for (const route of routes) {
		if (route.length < MIN_ROUTE_M) continue;
		const L = route.length;
		const N = Math.max(16, Math.round(L / 0.5));
		const step = L / N;
		const raw = new Float32Array(N);
		for (let i = 0; i < N; i++) {
			const s = i * step;
			pointAt(route, s - HEAD_HALF_M, _pA);
			pointAt(route, s + HEAD_HALF_M, _pB);
			const dx = _pB.x - _pA.x, dz = _pB.z - _pA.z;
			raw[i] = dx * dx + dz * dz > 1e-8 ? Math.atan2(-dz, dx) : (i ? raw[i - 1] : 0);
		}
		const uh = new Float32Array(N);
		uh[0] = raw[0];
		for (let i = 1; i < N; i++) {
			const d = raw[i] - raw[i - 1];
			uh[i] = uh[i - 1] + Math.atan2(Math.sin(d), Math.cos(d));
		}
		let wrap = raw[0] - raw[N - 1];
		wrap = Math.atan2(Math.sin(wrap), Math.cos(wrap));
		const turn = uh[N - 1] - uh[0] + wrap;
		const K = Math.max(1, Math.round(HEAD_SMOOTH_M / step));
		const out = new Float32Array(N);
		const inv = 1 / (2 * K + 1);
		for (let i = 0; i < N; i++) {
			let sm = 0;
			for (let k = -K; k <= K; k++) {
				const j = i + k;
				if (j < 0) sm += uh[j + N] - turn;
				else if (j >= N) sm += uh[j - N] + turn;
				else sm += uh[j];
			}
			out[i] = sm * inv;
		}
		route.head = out;
		route.headN = N;
		route.headTurn = turn;
	}
	// sample a route at distance s: position at s, interpolated smoothed heading
	function sampleRoute(route, s, out) {
		const L = route.length;
		pointAt(route, s, _pA);
		out.x = _pA.x; out.z = _pA.z;
		const N = route.headN;
		let d = s % L; if (d < 0) d += L;
		const hp = (d / L) * N;
		let i = Math.floor(hp);
		const f = hp - i;
		i %= N;
		const j = i + 1 === N ? 0 : i + 1;
		const h0 = route.head[i];
		const h1 = j === 0 ? route.head[0] + route.headTurn : route.head[j];
		const h = h0 + (h1 - h0) * f;
		out.headingRad = Math.atan2(Math.sin(h), Math.cos(h));
	}
	const _smp = { x: 0, z: 0, headingRad: 0 };

	let lastWriteTime = NaN, lastWriteHour = NaN, lastWriteNight = NaN, lastColectivoOn = null, wasShown = false;
	let lastCamX = NaN, lastCamZ = NaN, lastCamY = NaN, lastNear = 0, lastFar = 0, lastCulled = 0, lastDrawnTris = 0, lastDrawMeshes = 0;
	let lastWriteTrafficRevision = -1;
	const statsObj = {
		layer: "land-traffic", routes: routes.length, vehicles: vehicles.length,
		byType: Object.fromEntries(TYPES.map((t) => [t, typeBuckets[t].length])),
		active: 0, visible: 0, activeByType: Object.fromEntries(TYPES.map((t) => [t, 0])),
		activity: 0, hour: 0, night: 0, lights: 0, time: 0, drawMeshes: 0, triangles, near: 0, far: 0, culled: 0, farLodM: FAR_LOD_M, rangeM: TRAFFIC_RANGE_M, mixMode: VEH_CITY_MODE ? "zone-profile" : "legacy", profileCounts: VEH_PROFILE_COUNTS,
		source: "work/roads.json", schema: LAND_ROUTE_META.schema, totalRouteM: LAND_ROUTE_META.totalLengthM,
		gate: "off", trafficMode: "simulated", trafficState: "simulated", trafficMatchedRoutes: 0, trafficCorridors: [],
	};

	function update({ time, hour, night, camera, effects, openingMotion, openingSlow, openingFrame } = {}) {
		// ATLAS-PERF-R3: live-traffic simulation runs at ~15 Hz during opening motion (skipping the
		// first 3 of every 4 motion frames); on a very slow display cadence the paused-motion frame
		// cost is skipped like the static layers. Holds/rest and the first frame keep full cadence.
		if (openingMotion && (openingSlow || (((openingFrame | 0) + 1) & 3) !== 0)) return statsObj;
		const t = Number.isFinite(time) ? time : 0;
		const h = Number.isFinite(hour) ? hour : 12;
		const ng = Math.max(0, Math.min(1, Number.isFinite(night) ? night : 0));
		const fx = effects || {};
		const on = !!fx.traffic;
		const colectivoOn = on && fx.colectivo !== false;
		const alt = camera && camera.position ? camera.position.y : 0;
		const altGate = camera ? alt > LIGHTS_ALT_GATE_M : false;
		const show = on && !altGate;
		if (group.visible !== show) group.visible = show;

		const A = landActivityAt(h);
		const lights = landLightsAt(ng);
		// time-dependent speed: shared-clock pure function (deterministic stills, smooth live advance)
		const timeFactor = A;
		if (!show) {
			statsObj.visible = 0; statsObj.drawMeshes = 0; statsObj.triangles = 0;
			statsObj.near = 0; statsObj.far = 0; statsObj.culled = 0;
			statsObj.gate = !on ? "effect-off" : "altitude-gate"; statsObj.colectivoOn = colectivoOn;
			wasShown = false; lastWriteTime = NaN;
			return statsObj;
		}
		const camX = camera && camera.position ? camera.position.x : 0;
		const camZ = camera && camera.position ? camera.position.z : 0;
		const camY = camera && camera.position ? camera.position.y : 0;
		const camMoved = Math.abs(camX - lastCamX) > 0.05 || Math.abs(camZ - lastCamZ) > 0.05 || Math.abs(camY - lastCamY) > 0.05;
		const stateChanged = t !== lastWriteTime || h !== lastWriteHour || ng !== lastWriteNight || colectivoOn !== lastColectivoOn || camMoved || trafficRevision !== lastWriteTrafficRevision;
		if (!stateChanged && wasShown) return statsObj;

		// update vehicle states
		let activeCount = 0;
		const activeByType = Object.fromEntries(TYPES.map((t) => [t, 0]));
		for (let vi = 0; vi < vehicles.length; vi++) {
			const v = vehicles[vi];
			const route = routes[v.routeIndex];
			const factor = A * (route.trafficSpeed || 1);
			if (v.trafficFactor === undefined) { v.trafficFactor = factor; v.trafficOffset = 0; v.trafficLastTime = t; }
			else if (v.trafficFactor !== factor) {
				const prevT = Number.isFinite(v.trafficLastTime) ? v.trafficLastTime : t;
				v.trafficOffset = (v.trafficOffset || 0) + v.cruise * (v.trafficFactor - factor) * prevT;
				v.trafficFactor = factor;
			}
			v.trafficLastTime = t;
			const densityScale = route.trafficDensity || 1;
			const s = v.phase + (v.trafficOffset || 0) + v.cruise * factor * t;
			v.dist = s % route.length;
			sampleRoute(route, s, _smp);
			v.x = _smp.x; v.z = _smp.z; v.headingRad = _smp.headingRad + v.yawJitter;
			v.speed = v.cruise * factor;
			const dutyAt = v.duty / densityScale;
			let sc = smoothstep(dutyAt, dutyAt + 0.10, A);
			if (v.type === "colectivo" && !colectivoOn) sc = 0;
			v.scale = sc;
			const act = sc > 0.001 ? 1 : 0;
			v.active = act;
			if (act) { activeCount++; activeByType[v.type]++; }
		}

		// per-instance distance LOD/cull + compacted instance matrices
		if (show && (stateChanged || !wasShown)) {
			const lampsOn = lights > 0.01;
			lampMat.color.setRGB(lights, lights, lights);
			glowMat.opacity = 0.9 * lights;
			const nearCount = {};
			for (const type of TYPES) nearCount[type] = 0;
			let farCount = 0, culledCount = 0, drawsNow = 0, trisNow = 0;
			for (let vi = 0; vi < vehicles.length; vi++) {
				const v = vehicles[vi];
				const sc = v.scale;
				if (sc <= 0.001) { v.lod = 0; continue; }
				const dx = v.x - camX, dz = v.z - camZ;
				const d2 = dx * dx + dz * dz;
				if (d2 > TRAFFIC_RANGE_M * TRAFFIC_RANGE_M) { v.lod = -1; culledCount++; continue; }
				_p.set(v.x, ROAD_Y, v.z);
				_q.setFromAxisAngle(_up, v.headingRad);
				if (d2 > FAR_LOD_M * FAR_LOD_M) {
					const inf = PROTOTYPE_INFO[v.type] || { len: 4.5, width: 1.9, lodH: 1.5 };
					const fi = farCount++;
					_s.set(sc * v.size * inf.len, sc * v.size * (inf.lodH || 1.5), sc * v.size * inf.width);
					_m.compose(_p, _q, _s);
					farBodies.setMatrixAt(fi, _m);
					_fc.setRGB(v.colour[0], v.colour[1], v.colour[2], THREE.SRGBColorSpace);
					farBodies.setColorAt(fi, _fc);
					v.lod = 2;
				} else {
					const m = meshes[v.type];
					if (!m) { v.lod = 0; continue; }
					const ni = nearCount[v.type]++;
					_s.set(sc * v.size, sc * v.size, sc * v.size);
					_m.compose(_p, _q, _s);
					m.body.setMatrixAt(ni, _m);
					_fc.setRGB(v.colour[0], v.colour[1], v.colour[2], THREE.SRGBColorSpace);
					m.body.setColorAt(ni, _fc);
					if (lampsOn) { m.lamps.setMatrixAt(ni, _m); m.glow.setMatrixAt(ni, _m); }
					v.lod = 1;
				}
			}
			for (const type of TYPES) {
				const m = meshes[type];
				if (!m) continue;
				const nc = nearCount[type];
				m.body.count = nc; m.body.visible = nc > 0;
				m.body.instanceMatrix.needsUpdate = true;
				if (nc > 0 && m.body.instanceColor) m.body.instanceColor.needsUpdate = true;
				if (nc > 0) {
					drawsNow++;
					trisNow += nc * m.bodyTris;
					if (lampsOn) trisNow += nc * (m.lampTris + m.glowTris);
				}
				m.lamps.count = lampsOn ? nc : 0; m.lamps.visible = lampsOn && nc > 0;
				m.glow.count = lampsOn ? nc : 0; m.glow.visible = lampsOn && nc > 0;
				if (lampsOn) { m.lamps.instanceMatrix.needsUpdate = true; m.glow.instanceMatrix.needsUpdate = true; }
				if (lampsOn && nc > 0) drawsNow += 2;
			}
			farBodies.count = farCount; farBodies.visible = farCount > 0;
			farBodies.instanceMatrix.needsUpdate = true;
			if (farCount > 0 && farBodies.instanceColor) farBodies.instanceColor.needsUpdate = true;
			if (farCount > 0) { drawsNow++; trisNow += farCount * farBoxTris; }
			let nearTotal = 0;
			for (const type of TYPES) nearTotal += nearCount[type];
			lastNear = nearTotal; lastFar = farCount; lastCulled = culledCount;
			lastDrawnTris = trisNow; lastDrawMeshes = drawsNow;
			lastWriteTime = t; lastWriteHour = h; lastWriteNight = ng; lastColectivoOn = colectivoOn;
			lastCamX = camX; lastCamZ = camZ; lastCamY = camY;
			lastWriteTrafficRevision = trafficRevision;
		}
		wasShown = show;
		statsObj.active = activeCount; statsObj.visible = show ? activeCount : 0;
		statsObj.activeByType = activeByType; statsObj.activity = Math.round(A * 1000) / 1000;
		statsObj.hour = Math.round(h * 1000) / 1000; statsObj.night = Math.round(ng * 1000) / 1000;
		statsObj.lights = Math.round(lights * 1000) / 1000; statsObj.time = Math.round(t * 1000) / 1000;
		statsObj.drawMeshes = show ? lastDrawMeshes : 0;
		statsObj.triangles = show ? lastDrawnTris : 0;
		statsObj.near = show ? lastNear : 0; statsObj.far = show ? lastFar : 0; statsObj.culled = show ? lastCulled : 0;
		statsObj.gate = !on ? "effect-off" : altGate ? "altitude-gate" : "visible";
		statsObj.colectivoOn = colectivoOn;
		statsObj.trafficMode = trafficState.mode;
		statsObj.trafficState = trafficState.feedState;
		statsObj.trafficMatchedRoutes = trafficState.matchedRoutes;
		statsObj.trafficCorridors = trafficState.corridors.map((c) => ({ ...c }));
		return statsObj;
	}

	function getVehicles() {
		return vehicles.map((v) => {
			const route = routes[v.routeIndex];
			return {
				id: v.id, type: v.type, routeId: v.routeId, slot: v.slot,
				trafficCorridor: route.trafficCorridor || null,
				trafficDensity: Math.round((route.trafficDensity || 1) * 1000) / 1000,
				trafficSpeed: Math.round((route.trafficSpeed || 1) * 1000) / 1000,
				x: Math.round(v.x * 100) / 100, z: Math.round(v.z * 100) / 100,
				headingDeg: Math.round(((v.headingRad * 180 / Math.PI) * 100)) / 100,
				speedMps: Math.round(v.speed * 100) / 100, distanceAlong: Math.round(v.dist * 100) / 100,
				routeLengthM: Math.round(route.length * 100) / 100,
				phaseM: Math.round(v.phase * 100) / 100, cruiseMps: Math.round(v.cruise * 100) / 100,
				duty: Math.round(v.duty * 1000) / 1000, active: !!v.active, scale: Math.round(v.scale * 1000) / 1000,
				size: Math.round(v.size * 1000) / 1000, colour: v.colour,
			};
		});
	}

	function dispose() {
		scene.remove(group);
		try { if (farBodies && farBodies.dispose) farBodies.dispose(); } catch (_) {}
		for (const g of disposables) { try { g.dispose(); } catch (_) {} }
		for (const type of Object.keys(meshes)) {
			const m = meshes[type];
			for (const im of [m.body, m.lamps, m.glow]) {
				try { if (im.dispose) im.dispose(); } catch (_) {}
			}
		}
	}

	return { update, dispose, stats: () => statsObj, getVehicles, routes: () => routes, meta: LAND_ROUTE_META, setTraffic: applyTraffic, trafficInfo: () => ({ mode: trafficState.mode, state: trafficState.feedState, fetchedAt: trafficState.fetchedAt, matchedRoutes: trafficState.matchedRoutes, corridors: trafficState.corridors.map((c) => ({ ...c })) }) };
}
