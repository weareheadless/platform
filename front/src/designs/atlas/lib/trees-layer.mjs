/**
 * The real canopy, as one MapLibre custom layer of instanced crowns.
 *
 * Data: `trees.bin` + `trees.index.json` (Phase 1a, `docs/CANOPY_TREES.md`). One 8-byte record per
 * tree — tile-local x/y on the z14 grid, height and crown radius in decimetres, a stable seed —
 * sorted per tile by height descending, so the first N records of a tile are its N tallest trees.
 * The layer range-requests only the visible tiles, and only the prefix it draws.
 *
 * Geometry: one shared low-poly crown (an octagonal bipyramid, 16 triangles), a crossed-quad
 * trunk (4) and a soft contact quad (2), drawn as a single instanced draw for every visible tile
 * merged into one buffer. Instances are thinned by zoom and then by one frame-wide instance
 * budget (20,000 × 22 = 440k triangles, under the Phase 1c z16.3 ceiling of 450k), so a dense
 * view costs one draw and a known triangle count rather than one draw per tile.
 *
 * Placement: below `buildings-flat`, above the ground and the canopy grain. Depth-tested and
 * depth-writing, so a wall occludes a crown behind it and a near crown occludes a far one.
 *
 * Light: the same world-fixed vector the roof mesh receives (`COAST_LIGHT`, then the clock's
 * `applyClockLight`); the shade is the cool sky fill, exactly as on the roofs. The crown tops add
 * a small upward term from the clock palette, which is what keeps a sunlit crown lighter than the
 * ground under it without touching the ground palette.
 *
 * Idle: no rAF, no per-frame work. A repaint is requested only when the index or a tile lands.
 * Fail-soft: a 404 (index or container) draws nothing, logs one warning and never throws.
 */

const EARTH_C = 40075016.68557849;
const DEG = Math.PI / 180;
const Z = 14;
const TILE_N = 1 << Z;
const EXTENT = 8192;
const RECORD_BYTES = 8;
// The one shared template: 16 crown triangles + 4 trunk + 2 contact.
const CROWN_TRIANGLES = 16;
const TRUNK_TRIANGLES = 4;
const CONTACT_TRIANGLES = 2;
export const TRIANGLES_PER_TREE = CROWN_TRIANGLES + TRUNK_TRIANGLES + CONTACT_TRIANGLES; // 22

// The frame-wide instance ceiling. 20,000 × 22 = 440,000 triangles, inside the Phase 1c
// z16.3 budget of +450k. Per-tile N(z) is a request; this is the hard floor under it.
export const MAX_INSTANCES = 20000;

/** The N(z) curve, documented in `docs/CANOPY_TREES.md` and the Phase 1b report. */
export function treesPerTile(zoom) {
	if (zoom < 14.5) return 0;
	if (zoom <= 15.2) return 2000;
	if (zoom <= 16.0) return Math.round(2000 + (4000 - 2000) * (zoom - 15.2) / 0.8);
	if (zoom <= 16.5) return Math.round(4000 + (5000 - 4000) * (zoom - 16.0) / 0.5);
	if (zoom <= 17.0) return Math.round(5000 + (12000 - 5000) * (zoom - 16.5) / 0.5);
	if (zoom <= 17.5) return Math.round(12000 + (20000 - 12000) * (zoom - 17.0) / 0.5);
	return 20000;
}

/** Opacity and scale both come up from 0 over the fade window (Phase 1b zoom rule). */
export function treeFade(zoom) {
	const t = Math.min(1, Math.max(0, (zoom - 14.5) / (15.2 - 14.5)));
	return t * t * (3 - 2 * t);
}

function hexRgb(hex) {
	const n = parseInt(hex.slice(1), 16);
	return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function lightVector(light, bearingRad) {
	const [r, az, polar] = light.position;
	const a = (az + 90) * DEG;
	const p = polar * DEG;
	const v = [r * Math.cos(a) * Math.sin(p), r * Math.sin(a) * Math.sin(p), r * Math.cos(p)];
	let out = v;
	if (light.anchor === "viewport") {
		const c = Math.cos(bearingRad), s = Math.sin(bearingRad);
		out = [v[0] * c - v[1] * s, v[0] * s + v[1] * c, v[2]];
	}
	const len = Math.hypot(out[0], out[1], out[2]) || 1;
	return [out[0] / len, out[1] / len, out[2] / len];
}

function compile(gl, type, src) {
	const sh = gl.createShader(type);
	gl.shaderSource(sh, src);
	gl.compileShader(sh);
	if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh));
	return sh;
}

function mul4(a, b) {
	// column-major a * b, float64
	const out = new Float64Array(16);
	for (let c = 0; c < 4; c++) {
		for (let r = 0; r < 4; r++) {
			let s = 0;
			for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k];
			out[c * 4 + r] = s;
		}
	}
	return out;
}

/**
 * The six frustum planes of the frame's own model-view-projection matrix, in world axes
 * (mercator world pixels in x/y, metres in z). Extracted rather than guessed, so a tile behind
 * the camera or beyond the side of a pitched frame is rejected exactly; this is the "better than
 * the roof mesh's padded bbox" cull.
 */
export function frustumPlanes(m) {
	const r0 = [m[0], m[4], m[8], m[12]];
	const r1 = [m[1], m[5], m[9], m[13]];
	const r2 = [m[2], m[6], m[10], m[14]];
	const r3 = [m[3], m[7], m[11], m[15]];
	const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2], a[3] + b[3]];
	const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2], a[3] - b[3]];
	// inside is dot(plane, p) >= 0
	return [add(r3, r0), sub(r3, r0), add(r3, r1), sub(r3, r1), add(r3, r2), sub(r3, r2)];
}

/** True when the axis-aligned world box intersects (or is inside) the frustum. */
export function boxInFrustum(planes, x0, y0, z0, x1, y1, z1) {
	for (const [a, b, c, d] of planes) {
		const px = a >= 0 ? x1 : x0;
		const py = b >= 0 ? y1 : y0;
		const pz = c >= 0 ? z1 : z0;
		if (a * px + b * py + c * pz + d < 0) return false;
	}
	return true;
}

/* ---------------------------------------------------------------------------------------------
 * The template. Every triangle carries its own flat unit normal; positions are unit-ish and are
 * scaled per instance in the shader. Part: 0 crown, 1 trunk, 2 contact quad.
 * ------------------------------------------------------------------------------------------- */
function buildTemplate() {
	const out = [];
	const push = (ax, ay, az, bx, by, bz, cx, cy, cz, part, u0 = 0, v0 = 0, u1 = 0, v1 = 0, u2 = 0, v2 = 0) => {
		let nx = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
		let ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
		let nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
		const len = Math.hypot(nx, ny, nz) || 1;
		nx /= len; ny /= len; nz /= len;
		// outward from the template origin: fixes any winding choice without culling
		const mx = (ax + bx + cx) / 3, my = (ay + by + cy) / 3, mz = (az + bz + cz) / 3;
		if (nx * mx + ny * my + nz * mz < 0) { nx = -nx; ny = -ny; nz = -nz; }
		out.push(
			ax, ay, az, nx, ny, nz, part, u0, v0,
			bx, by, bz, nx, ny, nz, part, u1, v1,
			cx, cy, cz, nx, ny, nz, part, u2, v2,
		);
	};
	// crown: octagonal bipyramid, equator at z=0, apex at +1, underside at -1
	const SEG = 8;
	for (let i = 0; i < SEG; i++) {
		const a0 = (i / SEG) * Math.PI * 2;
		const a1 = ((i + 1) / SEG) * Math.PI * 2;
		const x0 = Math.cos(a0), y0 = Math.sin(a0);
		const x1 = Math.cos(a1), y1 = Math.sin(a1);
		push(0, 0, 1, x0, y0, 0, x1, y1, 0, 0);
		push(0, 0, -1, x1, y1, 0, x0, y0, 0, 0);
	}
	// trunk: two crossed quads from z=0 to z=1, unit half-width
	push(-1, 0, 0, 1, 0, 0, 1, 0, 1, 1, 0, 0, 1, 0, 1, 1);
	push(-1, 0, 0, 1, 0, 1, -1, 0, 1, 1, 0, 0, 1, 1, 0, 1);
	push(0, -1, 0, 0, 1, 0, 0, 1, 1, 1, 0, 0, 1, 0, 1, 1);
	push(0, -1, 0, 0, 1, 1, 0, -1, 1, 1, 0, 0, 1, 1, 0, 1);
	// contact: one quad in the ground plane, uv = [-1,1] for the radial falloff
	push(-1, -1, 0, 1, -1, 0, 1, 1, 0, 2, -1, -1, 1, -1, 1, 1);
	push(-1, -1, 0, 1, 1, 0, -1, 1, 0, 2, -1, -1, 1, 1, -1, 1);
	return new Float32Array(out);
}

const VERT = `#version 300 es
precision highp float;

in vec3 a_pos;        // template position (unit-ish; scaled per instance)
in vec3 a_normal;     // flat template normal
in float a_part;      // 0 crown, 1 trunk, 2 contact quad
in vec2 a_uv;         // contact radial uv
in vec2 a_delta;      // tile units relative to the frame's base tile (float, exact at 40k units)
in uvec4 a_hrs;       // h_dm, r_dm, seed, pad, exactly the archive's record

uniform mat4 u_matrix;      // mvp * translate(base tile origin in world px)
uniform float u_pxPerUnit;  // world px per z14 tile unit
uniform float u_pxPerMetre; // world px per ground metre at the base tile's latitude
uniform float u_fade;
uniform float u_scale;

out vec3 v_normal;
out float v_part;
out vec2 v_uv;
out float v_seed;

void main() {
  float h = float(a_hrs.x) * 0.1;
  float r = max(0.45, float(a_hrs.y) * 0.1);
  v_seed = float(a_hrs.z) / 255.0;

  // per-tree yaw from the stable seed: eight facets repeated across a tile read as a pattern
  // without it; a rotation is two multiplies and changes no draw.
  float ang = v_seed * 6.2831853;
  float ca = cos(ang), sa = sin(ang);
  vec2 lxy = vec2(ca * a_pos.x - sa * a_pos.y, sa * a_pos.x + ca * a_pos.y);
  vec2 nxy = vec2(ca * a_normal.x - sa * a_normal.y, sa * a_normal.x + ca * a_normal.y);

  // crown: top exactly at the measured height, underside clear of the trunk
  float crownHalf = r * 0.82;
  float crownCentre = h - crownHalf;
  // trunk: ground to just inside the crown
  float trunkTop = max(0.18, crownCentre - crownHalf * 0.82);
  float trunkR = clamp(0.02 * h, 0.08, 0.22);

  vec3 p;
  vec3 n;
  if (a_part > 1.5) {
    p = vec3(lxy * r * 1.04, 0.05);
    n = vec3(0.0, 0.0, 1.0);
  } else if (a_part > 0.5) {
    p = vec3(lxy * trunkR, a_pos.z * trunkTop);
    n = vec3(nxy, 0.0);
  } else {
    p = vec3(lxy * r, crownCentre + a_pos.z * crownHalf);
    // inverse-transpose of the crown's non-uniform scale, then normalise
    n = normalize(vec3(nxy * crownHalf, a_normal.z * r));
  }

  p *= u_scale;
  v_normal = normalize(n);
  v_part = a_part;
  v_uv = a_uv;

  vec2 worldPx = a_delta * u_pxPerUnit + p.xy * u_pxPerMetre;
  gl_Position = u_matrix * vec4(worldPx, p.z, 1.0);
}`;

const FRAG = `#version 300 es
precision highp float;

in vec3 v_normal;
in float v_part;
in vec2 v_uv;
in float v_seed;

uniform vec3 u_leaf;
uniform vec3 u_trunk;
uniform vec3 u_contact;
uniform float u_contactAlpha;
uniform float u_ambient;   // the night floor: deep green, never black
uniform float u_topGain;   // extra leaf on upward faces: the sunlit crown top
uniform vec3 u_lightpos;
uniform vec3 u_lightcolor;
uniform vec3 u_skycolor;
uniform float u_intensity;
uniform float u_skyfill;
uniform float u_fade;
uniform float u_debug;     // 0 normal, 1 crown mask, 2 crown-top mask

out vec4 fragColor;

void main() {
  if (u_debug > 0.5) {
    if (v_part > 0.5) discard;
    if (u_debug > 1.5) {
      vec3 nd = normalize(v_normal);
      if (nd.z < 0.55) discard;
    }
    fragColor = vec4(1.0, 0.0, 1.0, 1.0);
    return;
  }

  if (v_part > 1.5) {
    // contact: a flat soft disc, not a cast shadow
    float d = length(v_uv);
    float a = u_contactAlpha * (1.0 - smoothstep(0.35, 1.0, d));
    if (a < 0.004) discard;
    fragColor = vec4(u_contact, a * u_fade);
    return;
  }

  // Per-tree value jitter, ±4% of L*, from the stable seed. A hue wobble of the same size keeps
  // a stand from reading as one material without turning it noisy.
  float jit = 1.0 + (v_seed - 0.5) * 0.08;
  float hue = (v_seed - 0.5) * 0.10;
  vec3 base = v_part > 0.5
    ? u_trunk * (0.94 + 0.12 * v_seed)
    : u_leaf * jit + vec3(0.012, 0.008, -0.004) * hue;

  vec3 n = normalize(v_normal);
  // The template normal is already outward. Do not flip by gl_FrontFacing: this engine's
  // projection reverses screen-space winding, so a front-facing crown top reports as a back
  // face and the flip would turn its normal down — the whole canopy goes to sky-shade.
  float ndl = dot(n, u_lightpos);
  float wrap = clamp((ndl + 0.22) / 1.22, 0.0, 1.0);
  float lum = dot(base, vec3(0.2126, 0.7152, 0.0722));
  float d = mix(1.0 - u_intensity, max(1.0 - lum + u_intensity, 1.0), clamp(ndl, 0.0, 1.0));
  vec3 sunlit = (base + 0.03) * d * u_lightcolor;
  vec3 shade = (base + 0.02) * u_skyfill * u_skycolor;
  vec3 c = clamp(mix(shade, sunlit, wrap), 0.0, 1.0);
  // The upward term is what makes a crown top read lighter than the ground it stands on.
  float up = max(n.z, 0.0);
  c += base * u_topGain * up * up;
  // The night floor: a mix, not an addition, so a deep-green crown stays deep green and never
  // falls to black. Zero by day.
  c = max(c, base * u_ambient);
  fragColor = vec4(min(c, vec3(1.0)), u_fade);
}`;

export function createTreesLayer(options) {
	const opts = Object.assign({
		id: "atlas-trees",
		binUrl: "/atlas-map/2b8e9b70bd0a/trees.bin",
		indexUrl: "/atlas-map/2b8e9b70bd0a/trees.index.json",
		minzoom: 14.5,
		light: { anchor: "map", color: "#fff6ea", intensity: 0.20, position: [1.3, 110, 70] },
		sky: { color: "#aec4e0", fill: 0.78 },
		palette: {
			leaf: "#a8d47d",
			trunk: "#7d6a52",
			contact: "#233a22",
			contactAlpha: 0.28,
			ambient: 0.03,
			topGain: 0.16,
		},
		maxInstances: MAX_INSTANCES,
		fetchImpl: (u, o) => fetch(u, o),
		onReady: null,
	}, options || {});

	const state = {
		index: null,
		failed: false,
		ready: false,
		tiles: new Map(),     // key -> { entry, bytes: Uint8Array, have: number }
		pending: new Map(),   // key -> { controller, target }
		lost: new Set(),      // keys whose range could not be read: never retried
		program: null,
		loc: {},
		template: null,
		instanceBuffer: null,
		vao: null,
		signature: "",
		instanceCount: 0,
		disposed: false,
		stats: {
			visible: 0,
			tiles: 0,
			instances: 0,
			triangles: 0,
			draws: 0,
			fetched: 0,
			pending: 0,
			bytes: 0,
			indexBytes: 0,
			failures: 0,
			zoom: 0,
			perTile: 0,
		},
		lightVec: null,
		mvp: null,
		worldSize: 0,
		width: 0,
		height: 0,
	};

	const toMercX = (lon) => (180 + lon) / 360;
	const toMercY = (lat) => (180 - (180 / Math.PI) * Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360))) / 360;

	function tileLat(y) {
		return Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 0.5)) / TILE_N))) / DEG;
	}

	async function loadIndex() {
		try {
			const res = await opts.fetchImpl(opts.indexUrl, {});
			if (!res.ok) throw new Error(`index ${res.status}`);
			const text = await res.text();
			state.stats.indexBytes = text.length;
			const json = JSON.parse(text);
			if (!json || json.format?.struct !== "<HHBBBB" || !json.tiles) throw new Error("bad index format");
			const map = new Map();
			for (const [key, value] of Object.entries(json.tiles)) {
				if (!value || !value.n) continue;
				const parts = key.split("/").map(Number);
				if (parts.length !== 3 || parts[0] !== Z) continue;
				map.set(key, { o: value.o, n: value.n, maxH: value.max_h ?? 30, z: parts[0], x: parts[1], y: parts[2] });
			}
			state.index = map;
			state.map?.triggerRepaint();
		} catch (error) {
			state.failed = true;
			// One warning, then the map is exactly the map without this layer.
			console.warn("[atlas] canopy trees unavailable", String(error).slice(0, 120));
			state.map?.triggerRepaint();
		}
	}

	function tileState(key) {
		let tile = state.tiles.get(key);
		if (!tile) {
			const entry = state.index.get(key);
			tile = { entry, bytes: new Uint8Array(0), have: 0, lastSeen: 0 };
			state.tiles.set(key, tile);
		}
		return tile;
	}

	function abortPending(key) {
		const pending = state.pending.get(key);
		if (!pending) return;
		pending.controller.abort();
		state.pending.delete(key);
	}

	function fetchPrefix(map, key, target) {
		const entry = state.index.get(key);
		if (!entry || target <= 0) return;
		if (state.pending.has(key)) return;
		const tile = tileState(key);
		if (tile.have >= target) return;
		const controller = new AbortController();
		state.pending.set(key, { controller, target });
		const start = entry.o + tile.have * RECORD_BYTES;
		const end = entry.o + target * RECORD_BYTES; // exclusive
		(async () => {
			try {
				const res = await opts.fetchImpl(opts.binUrl, {
					headers: { Range: `bytes=${start}-${end - 1}` },
					signal: controller.signal,
				});
				if (!res.ok && res.status !== 206) throw new Error(`range ${res.status}`);
				const chunk = new Uint8Array(await res.arrayBuffer());
				if (state.disposed) return;
				const need = end - start;
				if (chunk.byteLength < need) throw new Error(`short range ${chunk.byteLength}/${need}`);
				const capacity = Math.min(entry.n, Math.max(target, tile.have)) * RECORD_BYTES;
				if (tile.bytes.byteLength < capacity) {
					const grown = new Uint8Array(capacity);
					grown.set(tile.bytes.subarray(0, tile.have * RECORD_BYTES));
					tile.bytes = grown;
				}
				tile.bytes.set(chunk.subarray(0, need), tile.have * RECORD_BYTES);
				tile.have = target;
				state.stats.bytes += need;
				state.stats.fetched += 1;
				if (!state.ready) {
					state.ready = true;
					opts.onReady?.();
				}
			} catch (error) {
				if (controller.signal.aborted || state.disposed) return;
				state.lost.add(key);
				state.stats.failures += 1;
				if (state.stats.failures === 1) {
					console.warn("[atlas] canopy tree tile failed", key, String(error).slice(0, 100));
				}
			} finally {
				state.pending.delete(key);
				if (!state.disposed) map.triggerRepaint();
			}
		})();
	}

	/** Visible z14 tiles: exact frustum test on the frame's own matrix, plus a metre of pad for
	 *  crowns leaning across a tile edge. No 0.75-tile bbox padding. */
	function visibleTiles(base, worldSize) {
		const planes = frustumPlanes(base);
		const out = [];
		const padPx = 10; // a crown radius is at most 7 m; 10 px is generous at these zooms
		for (const [key, entry] of state.index) {
			const x0 = (entry.x / TILE_N) * worldSize - padPx;
			const x1 = ((entry.x + 1) / TILE_N) * worldSize + padPx;
			const y0 = (entry.y / TILE_N) * worldSize - padPx;
			const y1 = ((entry.y + 1) / TILE_N) * worldSize + padPx;
			if (!boxInFrustum(planes, x0, y0, 0, x1, y1, Math.max(35, entry.maxH + 4))) continue;
			out.push(key);
		}
		out.sort();
		return out;
	}

	function allocate(keys, zoom) {
		const perTile = treesPerTile(zoom);
		if (!perTile) return { perTile, counts: new Map(), total: 0 };
		const wants = keys.map((key) => Math.min(perTile, state.index.get(key).n));
		let total = wants.reduce((sum, n) => sum + n, 0);
		const cap = Math.max(1, opts.maxInstances);
		if (total > cap) {
			// Uniform thinning across the visible tiles, never one tile at the expense of others.
			let assigned = 0;
			const counts = new Map();
			keys.forEach((key, i) => {
				const n = Math.max(1, Math.floor((wants[i] * cap) / total));
				counts.set(key, n);
				assigned += n;
			});
			// the floor can exceed the cap by one per tile; trim from the largest counts
			let over = assigned - cap;
			const ordered = [...counts.entries()].sort((a, b) => b[1] - a[1]);
			for (let i = 0; over > 0 && i < ordered.length; i++) {
				const key = ordered[i][0];
				const n = counts.get(key);
				const cut = Math.min(n - 1, over);
				counts.set(key, n - cut);
				over -= cut;
			}
			total = [...counts.values()].reduce((sum, n) => sum + n, 0);
			return { perTile, counts, total };
		}
		const counts = new Map();
		keys.forEach((key, i) => counts.set(key, wants[i]));
		return { perTile, counts, total };
	}

	function buildInstances(gl, keys, counts, baseKey) {
		const baseEntry = state.index.get(baseKey);
		const baseX = baseEntry.x, baseY = baseEntry.y;
		let total = 0;
		for (const key of keys) total += counts.get(key) || 0;
		if (state.instanceCount !== total) {
			state.instanceCount = total;
			if (!state.instanceBuffer) state.instanceBuffer = gl.createBuffer();
			gl.bindBuffer(gl.ARRAY_BUFFER, state.instanceBuffer);
			gl.bufferData(gl.ARRAY_BUFFER, total * 12, gl.DYNAMIC_DRAW);
		}
		if (!total) return { total, baseX, baseY };
		const buffer = new ArrayBuffer(total * 12);
		const dv = new DataView(buffer);
		const bytes = new Uint8Array(buffer);
		let w = 0;
		for (const key of keys) {
			const count = counts.get(key) || 0;
			const tile = state.tiles.get(key);
			if (!tile || !tile.have) continue;
			const n = Math.min(count, tile.have);
			const entry = tile.entry;
			const dx0 = (entry.x - baseX) * EXTENT;
			const dy0 = (entry.y - baseY) * EXTENT;
			const src = tile.bytes;
			for (let i = 0; i < n; i++) {
				const o = i * RECORD_BYTES;
				const x = src[o] | (src[o + 1] << 8);
				const y = src[o + 2] | (src[o + 3] << 8);
				const at = w * 12;
				dv.setFloat32(at, dx0 + x, true);
				dv.setFloat32(at + 4, dy0 + y, true);
				bytes[at + 8] = src[o + 4];
				bytes[at + 9] = src[o + 5];
				bytes[at + 10] = src[o + 6];
				bytes[at + 11] = 0;
				w += 1;
			}
		}
		gl.bindBuffer(gl.ARRAY_BUFFER, state.instanceBuffer);
		gl.bufferSubData(gl.ARRAY_BUFFER, 0, buffer);
		return { total: w, baseX, baseY };
	}

	const layer = {
		id: opts.id,
		type: "custom",
		renderingMode: "3d",

		onAdd(map, gl) {
			state.map = map;
			state.gl = gl;
			const vs = compile(gl, gl.VERTEX_SHADER, VERT);
			const fs = compile(gl, gl.FRAGMENT_SHADER, FRAG);
			const prog = gl.createProgram();
			gl.attachShader(prog, vs);
			gl.attachShader(prog, fs);
			gl.linkProgram(prog);
			if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
			state.program = prog;
			const loc = {};
			for (const name of ["a_pos", "a_normal", "a_part", "a_uv", "a_delta", "a_hrs"]) {
				loc[name] = gl.getAttribLocation(prog, name);
			}
			for (const name of [
				"u_matrix", "u_pxPerUnit", "u_pxPerMetre", "u_fade", "u_scale",
				"u_leaf", "u_trunk", "u_contact", "u_contactAlpha", "u_ambient", "u_topGain",
				"u_lightpos", "u_lightcolor", "u_skycolor", "u_intensity", "u_skyfill", "u_debug",
			]) {
				loc[name] = gl.getUniformLocation(prog, name);
			}
			state.loc = loc;

			const template = buildTemplate();
			state.template = gl.createBuffer();
			gl.bindBuffer(gl.ARRAY_BUFFER, state.template);
			gl.bufferData(gl.ARRAY_BUFFER, template, gl.STATIC_DRAW);
			state.templateCount = template.length / 9;

			const vao = gl.createVertexArray();
			gl.bindVertexArray(vao);
			state.vao = vao;
			gl.bindBuffer(gl.ARRAY_BUFFER, state.template);
			const stride = 9 * 4;
			gl.enableVertexAttribArray(loc.a_pos);
			gl.vertexAttribPointer(loc.a_pos, 3, gl.FLOAT, false, stride, 0);
			gl.enableVertexAttribArray(loc.a_normal);
			gl.vertexAttribPointer(loc.a_normal, 3, gl.FLOAT, false, stride, 12);
			gl.enableVertexAttribArray(loc.a_part);
			gl.vertexAttribPointer(loc.a_part, 1, gl.FLOAT, false, stride, 24);
			gl.enableVertexAttribArray(loc.a_uv);
			gl.vertexAttribPointer(loc.a_uv, 2, gl.FLOAT, false, stride, 28);
			gl.bindVertexArray(null);

			loadIndex();
		},

		render(gl, args) {
			const map = state.map;
			if (!state.index || !state.program || state.failed) return;
			if (typeof opts.enabled === "function" && !opts.enabled()) {
				state.stats.draws = 0;
				state.stats.instances = 0;
				state.stats.triangles = 0;
				return;
			}
			const zoom = map.getZoom();
			const fade = treeFade(zoom);
			state.stats.zoom = +zoom.toFixed(3);
			if (fade <= 0.002) {
				// below the zoom rule: cancel work in flight and draw nothing
				for (const key of [...state.pending.keys()]) abortPending(key);
				state.stats.visible = 0;
				state.stats.tiles = 0;
				state.stats.instances = 0;
				state.stats.triangles = 0;
				state.stats.draws = 0;
				state.stats.pending = 0;
				window.__atlasTreesStats = state.stats;
				return;
			}

			const base = args.modelViewProjectionMatrix;
			const worldSize = map.transform.worldSize;
			const keys = visibleTiles(base, worldSize);
			const { perTile, counts, total } = allocate(keys, zoom);
			state.stats.visible = keys.length;
			state.stats.perTile = perTile;

			// cancel requests for tiles that left the frame
			const inView = new Set(keys);
			for (const key of [...state.pending.keys()]) {
				if (!inView.has(key)) abortPending(key);
			}

			// fetch the prefixes this frame wants; bounded concurrency, longest-first
			let inflight = state.pending.size;
			for (const key of keys) {
				if (inflight >= 6) break;
				const want = counts.get(key) || 0;
				if (!want || state.lost.has(key)) continue;
				const tile = state.tiles.get(key);
				if (tile && tile.have >= want) continue;
				fetchPrefix(map, key, want);
				inflight += 1;
			}

			// merge the visible tiles into one instance buffer when the set, counts or loaded
			// prefixes changed (a landing tile must appear without a camera move)
			const baseKey = keys[0];
			const signature = baseKey
				? `${baseKey}|${keys.map((k) => `${k}:${counts.get(k)}:${state.tiles.get(k)?.have ?? 0}`).join(",")}`
				: "";
			if (baseKey && signature !== state.signature) {
				state.signature = signature;
				buildInstances(gl, keys, counts, baseKey);
			} else if (!baseKey && state.instanceCount) {
				state.signature = "";
				state.instanceCount = 0;
			}
			const live = state.instanceCount;

			let drawn = 0;
			if (live > 0 && baseKey) {
				const baseEntry = state.index.get(baseKey);
				const light = opts.light;
				const L = lightVector(light, map.transform.bearingInRadians || (map.getBearing() * DEG));
				const lc = hexRgb(light.color).map((v) => v / 255);
				const sky = opts.sky || { color: "#aec4e0", fill: 0.78 };
				const sc = hexRgb(sky.color).map((v) => v / 255);
				const p = opts.palette;
				const pxPerUnit = worldSize / (EXTENT * TILE_N);
				const lat = tileLat(baseEntry.y);
				const pxPerMetre = worldSize / (EARTH_C * Math.cos(lat * DEG));
				const ox = (baseEntry.x / TILE_N) * worldSize;
				const oy = (baseEntry.y / TILE_N) * worldSize;
				const m = mul4(base, new Float64Array([
					1, 0, 0, 0,
					0, 1, 0, 0,
					0, 0, 1, 0,
					ox, oy, 0, 1,
				]));

				gl.useProgram(state.program);
				gl.enable(gl.DEPTH_TEST);
				gl.depthFunc(gl.LEQUAL);
				gl.depthMask(true);
				gl.disable(gl.CULL_FACE);
				gl.enable(gl.BLEND);
				gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

				gl.uniformMatrix4fv(state.loc.u_matrix, false, new Float32Array(m));
				gl.uniform1f(state.loc.u_pxPerUnit, pxPerUnit);
				gl.uniform1f(state.loc.u_pxPerMetre, pxPerMetre);
				gl.uniform1f(state.loc.u_fade, fade);
				gl.uniform1f(state.loc.u_scale, fade);
				gl.uniform3f(state.loc.u_leaf, ...hexRgb(p.leaf).map((v) => v / 255));
				gl.uniform3f(state.loc.u_trunk, ...hexRgb(p.trunk).map((v) => v / 255));
				gl.uniform3f(state.loc.u_contact, ...hexRgb(p.contact).map((v) => v / 255));
				gl.uniform1f(state.loc.u_contactAlpha, p.contactAlpha);
				gl.uniform1f(state.loc.u_ambient, p.ambient);
				gl.uniform1f(state.loc.u_topGain, p.topGain);
				gl.uniform3f(state.loc.u_lightpos, L[0], L[1], L[2]);
				gl.uniform3f(state.loc.u_lightcolor, lc[0], lc[1], lc[2]);
				gl.uniform3f(state.loc.u_skycolor, sc[0], sc[1], sc[2]);
				gl.uniform1f(state.loc.u_intensity, light.intensity);
				gl.uniform1f(state.loc.u_skyfill, sky.fill);
				gl.uniform1f(state.loc.u_debug, Number(opts.debug) || 0);

				gl.bindVertexArray(state.vao);
				gl.bindBuffer(gl.ARRAY_BUFFER, state.instanceBuffer);
				gl.enableVertexAttribArray(state.loc.a_delta);
				gl.vertexAttribPointer(state.loc.a_delta, 2, gl.FLOAT, false, 12, 0);
				gl.vertexAttribDivisor(state.loc.a_delta, 1);
				gl.enableVertexAttribArray(state.loc.a_hrs);
				gl.vertexAttribIPointer(state.loc.a_hrs, 4, gl.UNSIGNED_BYTE, 12, 8);
				gl.vertexAttribDivisor(state.loc.a_hrs, 1);
				gl.drawArraysInstanced(gl.TRIANGLES, 0, state.templateCount, live);
				gl.bindVertexArray(null);
				gl.disable(gl.BLEND);
				drawn = 1;
				state.lightVec = L;
			}

			state.stats.tiles = keys.filter((key) => (counts.get(key) || 0) > 0 && (state.tiles.get(key)?.have ?? 0) > 0).length;
			state.stats.instances = live;
			state.stats.triangles = live * TRIANGLES_PER_TREE;
			state.stats.draws = drawn;
			state.stats.pending = state.pending.size;
			window.__atlasTreesStats = state.stats;
			state.mvp = base;
			state.worldSize = worldSize;
			state.width = map.transform.width;
			state.height = map.transform.height;
		},

		getStats() {
			return { ...state.stats, ready: state.ready, failed: state.failed };
		},

		isReady() {
			return state.ready;
		},

		hasFailed() {
			return state.failed;
		},

		/** The clock's material for the crowns; also re-lights the frame with the same vector. */
		setPalette(palette) {
			opts.palette = { ...opts.palette, ...palette };
			state.map?.triggerRepaint();
		},

		setLight(light) {
			opts.light = { ...opts.light, ...light };
			state.map?.triggerRepaint();
		},

		setSky(sky) {
			opts.sky = { ...(opts.sky || {}), ...sky };
			state.map?.triggerRepaint();
		},

		/** Harness only: 0 normal, 1 crown mask, 2 crown-top mask (the stills' ground proof). */
		setDebug(mode) {
			opts.debug = Math.max(0, Math.min(2, Number(mode) || 0));
			state.map?.triggerRepaint();
		},

		project(lon, lat, alt) {
			if (!state.mvp) return null;
			const wx = toMercX(lon) * state.worldSize;
			const wy = toMercY(lat) * state.worldSize;
			const m = state.mvp;
			const cx = m[0] * wx + m[4] * wy + m[8] * alt + m[12];
			const cy = m[1] * wx + m[5] * wy + m[9] * alt + m[13];
			const cw = m[3] * wx + m[7] * wy + m[11] * alt + m[15];
			if (!(cw > 0)) return null;
			return [((cx / cw + 1) / 2) * state.width, ((1 - cy / cw) / 2) * state.height];
		},

		onRemove(map, gl) {
			state.disposed = true;
			for (const key of [...state.pending.keys()]) abortPending(key);
			state.tiles.clear();
			if (state.instanceBuffer) gl.deleteBuffer(state.instanceBuffer);
			if (state.template) gl.deleteBuffer(state.template);
			if (state.vao) gl.deleteVertexArray(state.vao);
			if (state.program) gl.deleteProgram(state.program);
		},
	};
	return layer;
}
