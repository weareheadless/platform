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

const TYPE_DEFS = {
	car: {
		len: 4.7, width: 1.9, lampY: 0.74, yawOffset: 0,
		buildGeo: buildCarGeometry,
		lights: { len: 4.7, width: 1.9, lampY: 0.74 },
		glow: { len: 4.7, width: 1.9, headReach: 8.6, headSpread: 1.35, tailReach: 2.8, tailSpread: 0.85 },
		colours: CAR_COLOURS, sizeBase: 1.0, sizeJitter: 0.10,
	},
	colectivo: {
		len: 7.9, width: 2.26, lampY: 0.86, yawOffset: 0,
		buildGeo: buildColectivoGeometry,
		lights: { len: 7.9, width: 2.26, lampY: 0.86 },
		glow: { len: 7.9, width: 2.26, headReach: 11.5, headSpread: 1.25, tailReach: 3.6, tailSpread: 0.78 },
		colours: COLECTIVO_COLOURS, sizeBase: 1.0, sizeJitter: 0.04,
	},
	scooter: {
		len: 2.05, width: 0.62, lampY: 0.92, yawOffset: 0,
		buildGeo: buildScooterGeometry,
		lights: { len: 2.05, width: 0.62, lampY: 0.92 },
		glow: { len: 2.05, width: 0.62, headReach: 6.0, headSpread: 2.0, tailReach: 2.2, tailSpread: 1.0 },
		colours: SCOOTER_COLOURS, sizeBase: 1.22, sizeJitter: 0.08, // slightly enlarged rider/scooter for miniature legibility
	},
};

// ------------------------------------------------------------------ layer
export function createLayer({ THREE, scene }) {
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

	// --- allocate vehicles deterministically: stable id = type + route id + slot
	const vehicles = [];
	const typeBuckets = { car: [], colectivo: [], scooter: [] };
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
			const tPick = rng();
			let type;
			// colectivos only on 8 m mapped roads (never squeezed into 5.5 m residential lanes)
			const canColectivo = route.w >= 8;
			if (major) type = canColectivo && tPick < 0.20 ? "colectivo" : tPick < 0.36 ? "scooter" : "car";
			else if (mixed) type = canColectivo && tPick < 0.16 ? "colectivo" : tPick < 0.38 ? "scooter" : "car";
			else type = tPick < 0.30 ? "scooter" : "car";
			const def = TYPE_DEFS[type];
			const colour = def.colours[Math.floor(rng() * def.colours.length) % def.colours.length];
			const size = def.sizeBase * (1 - def.sizeJitter + 2 * def.sizeJitter * rng());
			const jitter = (rng() - 0.5) * 0.16; // fraction of a cell
			const phase = ((j + 0.5 + jitter + n) % n) / n * route.length;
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
	for (const type of ["car", "colectivo", "scooter"]) {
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
		const lampGeo = buildLampGeometry(THREE, def.lights, type === "colectivo");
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
		meshes[type] = { body, lamps, glow, list, count };
		disposables.push(bodyGeo, lampGeo, glowGeo);
		const tris = (geo) => (geo.index ? geo.index.count / 3 : geo.attributes.position.count / 3);
		triangles += count * (tris(bodyGeo) + tris(lampGeo) + tris(glowGeo));
	}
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
	const statsObj = {
		layer: "land-traffic", routes: routes.length, vehicles: vehicles.length,
		byType: { car: typeBuckets.car.length, colectivo: typeBuckets.colectivo.length, scooter: typeBuckets.scooter.length },
		active: 0, visible: 0, activeByType: { car: 0, colectivo: 0, scooter: 0 },
		activity: 0, hour: 0, night: 0, lights: 0, time: 0, drawMeshes: 0, triangles,
		source: "work/roads.json", schema: LAND_ROUTE_META.schema, totalRouteM: LAND_ROUTE_META.totalLengthM,
		gate: "off",
	};

	function update({ time, hour, night, camera, effects } = {}) {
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

		// update vehicle states
		let activeCount = 0;
		const activeByType = { car: 0, colectivo: 0, scooter: 0 };
		for (let vi = 0; vi < vehicles.length; vi++) {
			const v = vehicles[vi];
			const route = routes[v.routeIndex];
			const s = v.phase + v.cruise * timeFactor * t;
			v.dist = s % route.length;
			sampleRoute(route, s, _smp);
			v.x = _smp.x; v.z = _smp.z; v.headingRad = _smp.headingRad + v.yawJitter;
			v.speed = v.cruise * timeFactor;
			let sc = smoothstep(v.duty, v.duty + 0.10, A);
			if (v.type === "colectivo" && !colectivoOn) sc = 0;
			v.scale = sc;
			const act = sc > 0.001 ? 1 : 0;
			v.active = act;
			if (act) { activeCount++; activeByType[v.type]++; }
		}

		// write instance matrices only when needed (hidden layers and unchanged frames do no work)
		const stateChanged = t !== lastWriteTime || h !== lastWriteHour || ng !== lastWriteNight || colectivoOn !== lastColectivoOn;
		if (show && (stateChanged || !wasShown)) {
			const lampsOn = lights > 0.01;
			lampMat.color.setRGB(lights, lights, lights);
			glowMat.opacity = 0.9 * lights;
			for (const type of ["car", "colectivo", "scooter"]) {
				const m = meshes[type];
				if (!m) continue;
				const list = m.list, body = m.body, lamps = m.lamps, glow = m.glow;
				lamps.visible = lampsOn; glow.visible = lampsOn;
				for (let i = 0; i < m.count; i++) {
					const v = list[i];
					const sc = v.scale;
					if (sc <= 0.001) {
						_m.makeScale(0, 0, 0); _m.setPosition(v.x, 0, v.z);
						body.setMatrixAt(i, _m);
						if (lampsOn) { lamps.setMatrixAt(i, _m); glow.setMatrixAt(i, _m); }
						continue;
					}
					_p.set(v.x, ROAD_Y, v.z);
					// THREE rotation about Y: +X forward headingRad = atan2(-dz, dx) maps +X to (dx,dz)
					_q.setFromAxisAngle(_up, v.headingRad);
					_s.set(sc * v.size, sc * v.size, sc * v.size);
					_m.compose(_p, _q, _s);
					body.setMatrixAt(i, _m);
					if (lampsOn) { lamps.setMatrixAt(i, _m); glow.setMatrixAt(i, _m); }
				}
				body.instanceMatrix.needsUpdate = true;
				if (lampsOn) { lamps.instanceMatrix.needsUpdate = true; glow.instanceMatrix.needsUpdate = true; }
			}
			lastWriteTime = t; lastWriteHour = h; lastWriteNight = ng; lastColectivoOn = colectivoOn;
		}
		wasShown = show;
		statsObj.active = activeCount; statsObj.visible = show ? activeCount : 0;
		statsObj.activeByType = activeByType; statsObj.activity = Math.round(A * 1000) / 1000;
		statsObj.hour = Math.round(h * 1000) / 1000; statsObj.night = Math.round(ng * 1000) / 1000;
		statsObj.lights = Math.round(lights * 1000) / 1000; statsObj.time = Math.round(t * 1000) / 1000;
		statsObj.drawMeshes = show ? 3 * 3 : 0; // body+lamps+glow per type (lamps/glow hidden by day)
		statsObj.gate = !on ? "effect-off" : altGate ? "altitude-gate" : "visible";
		statsObj.colectivoOn = colectivoOn;
		return statsObj;
	}

	function getVehicles() {
		return vehicles.map((v) => {
			const route = routes[v.routeIndex];
			return {
				id: v.id, type: v.type, routeId: v.routeId, slot: v.slot,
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
		for (const g of disposables) { try { g.dispose(); } catch (_) {} }
		for (const type of Object.keys(meshes)) {
			const m = meshes[type];
			for (const im of [m.body, m.lamps, m.glow]) {
				try { if (im.dispose) im.dispose(); } catch (_) {}
			}
		}
	}

	return { update, dispose, stats: () => statsObj, getVehicles, routes: () => routes, meta: LAND_ROUTE_META };
}
