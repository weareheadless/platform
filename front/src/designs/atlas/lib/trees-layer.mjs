/**
 * The real canopy, as one MapLibre custom layer of instanced crowns.
 *
 * Data: `trees.bin` + `trees.index.json` (Phase 1a, `docs/CANOPY_TREES.md`). One 8-byte record per
 * tree — tile-local x/y on the z14 grid, height and crown radius in decimetres, a stable seed —
 * sorted per tile by height descending, so the first N records of a tile are its N tallest trees.
 * The layer range-requests only the visible tiles, and only the prefix it draws.
 *
 * Geometry: one shared low-poly crown (six overlapping octahedral lobes, 48 triangles), a
 * crossed-quad trunk (4) and a soft contact quad (2), drawn as a single instanced draw for every
 * visible tile merged into one buffer. Instances are thinned by zoom, then per-tree against the
 * camera frustum, then by one frame-wide instance budget (60,000 × 54 = 3.2 M triangles), so a
 * dense view costs one draw and a known triangle count rather than one draw per tile.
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

import { loadGLTexture, createFallbackTexture } from "./material-kit.mjs";

const EARTH_C = 40075016.68557849;
const DEG = Math.PI / 180;
// Crown-local material UVs are in metres, wrapped once every TREE_MATERIAL_PERIOD metres so the
// foliage sheet tiles at leaf-clump scale on every crown.
const TREE_MATERIAL_PERIOD = 12.0;
const TREE_MATERIAL_STRENGTH = 0.7;
const Z = 14;
const TILE_N = 1 << Z;
const EXTENT = 8192;
const RECORD_BYTES = 8;
// The one shared template: a six-lobed crown (6 × 8 triangles) + a 4-triangle trunk + a
// 2-triangle contact disc. Six smaller lobes clump into a canopy mass while keeping each lobe
// a 4-8 m crown; three 3.4× lobes read as one oversized broccoli head.
const CROWN_TRIANGLES = 48;
const TRUNK_TRIANGLES = 4;
const CONTACT_TRIANGLES = 2;
export const TRIANGLES_PER_TREE = CROWN_TRIANGLES + TRUNK_TRIANGLES + CONTACT_TRIANGLES; // 54

// The frame-wide instance ceiling. 60,000 × 54 = 3.2 M triangles. The old 450k was an estimate,
// not a cap; the reference says the canopy is the subject, so the budget is spent on crowns.
export const MAX_INSTANCES = 60000;

/** The N(z) curve, documented in `docs/CANOPY_TREES.md` and the Phase 1b report.
 *  These are per-tile *requests*; the screen-area allocation below spends one frame-wide byte
 *  budget, so the near town tile gets its full prefix while a far sliver gets a few hundred
 *  records. The frame-wide instance ceiling is the hard cap. */
export function treesPerTile(zoom) {
	if (zoom < 14.5) return 0;
	if (zoom <= 15.2) return 12000;
	if (zoom <= 16.0) return Math.round(12000 + (40000 - 12000) * (zoom - 15.2) / 0.8);
	return 40000;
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
 * The template. A crown is six overlapping octahedral lobes with smooth (radial) normals: 48
 * triangles, enough to read as a clump from above without spending the budget on an icosphere.
 * Positions are scaled per instance in the shader. Part: 0 crown, 1 trunk, 2 contact quad.
 * ------------------------------------------------------------------------------------------- */
const LOBES = [
	// cx, cy, cz, sx, sy, sz, yaw
	[0, 0, 0.16, 0.54, 0.52, 0.55, 0],
	[0.60, 0.10, -0.06, 0.40, 0.42, 0.40, 0.55],
	[-0.55, -0.20, 0.00, 0.38, 0.36, 0.38, -0.40],
	[0.10, 0.58, 0.02, 0.35, 0.37, 0.35, 1.10],
	[-0.16, -0.55, -0.05, 0.33, 0.33, 0.33, 2.00],
	[0.52, -0.42, 0.04, 0.31, 0.31, 0.31, -1.20],
];

function crownExtent() {
	let maxR = 0;
	let top = -Infinity;
	let bottom = Infinity;
	for (const [cx, cy, cz, sx, sy, sz] of LOBES) {
		maxR = Math.max(maxR, Math.hypot(cx, cy) + Math.max(sx, sy));
		top = Math.max(top, cz + sz);
		bottom = Math.min(bottom, cz - sz);
	}
	return { maxR, top, bottom };
}

const CROWN_EXTENT = crownExtent();
const CROWN_TOP = CROWN_EXTENT.top / CROWN_EXTENT.maxR;
const CROWN_BOTTOM = CROWN_EXTENT.bottom / CROWN_EXTENT.maxR;
const CROWN_HEIGHT = CROWN_TOP - CROWN_BOTTOM;
// The measured radius is a crown *footprint*; the reference's canopy closes over the gaps
// between buildings, so one tree is a clump of six lobes that spans several survey radii,
// not a sphere on the record. The lobes stay broad and rounded; the clump is what closes a
// stand where the records are dense. Both are geometry, not colour: the clock palette still
// owns every tone.
const CROWN_WIDTH = 4.30;
const CROWN_RISE = 2.80;

function buildTemplate() {
	const out = [];
	const push = (x, y, z, nx, ny, nz, part, u = 0, v = 0) => {
		out.push(x, y, z, nx, ny, nz, part, u, v);
	};

	// Three octahedral lobes. Vertices sit on the axes; the ellipsoid's normal at an axis
	// vertex is that axis, so the smooth normal is the same rotation as the vertex.
	const AXES = [
		[1, 0, 0],
		[0, 1, 0],
		[-1, 0, 0],
		[0, -1, 0],
		[0, 0, 1],
		[0, 0, -1],
	];
	const k = 1 / CROWN_EXTENT.maxR;
	for (const [cx, cy, cz, sx, sy, sz, yaw] of LOBES) {
		const c = Math.cos(yaw);
		const s = Math.sin(yaw);
		const verts = AXES.map(([x, y, z]) => {
			const px = x * sx;
			const py = y * sy;
			return [c * px - s * py + cx, s * px + c * py + cy, z * sz + cz];
		});
		const norms = AXES.map(([x, y, z]) => [c * x - s * y, s * x + c * y, z]);
		const face = (a, b, d) => {
			for (const index of [a, b, d]) {
				const p = verts[index];
				const n = norms[index];
				push(p[0] * k, p[1] * k, p[2] * k, n[0], n[1], n[2], 0);
			}
		};
		// top cap (z=+1) and underside (z=-1) around the equator
		for (let i = 0; i < 4; i++) {
			face(4, i, (i + 1) % 4);
			face(5, (i + 1) % 4, i);
		}
	}

	// trunk: two crossed quads from z=0 to z=1 (4 triangles)
	push(-1, 0, 0, 0, -1, 0, 1, 0, 0);
	push(1, 0, 0, 0, -1, 0, 1, 1, 0);
	push(1, 0, 1, 0, -1, 0, 1, 1, 1);
	push(-1, 0, 0, 0, -1, 0, 1, 0, 0);
	push(1, 0, 1, 0, -1, 0, 1, 1, 1);
	push(-1, 0, 1, 0, -1, 0, 1, 0, 1);
	push(0, -1, 0, 1, 0, 0, 1, 0, 0);
	push(0, 1, 0, 1, 0, 0, 1, 1, 0);
	push(0, 1, 1, 1, 0, 0, 1, 1, 1);
	push(0, -1, 0, 1, 0, 0, 1, 0, 0);
	push(0, 1, 1, 1, 0, 0, 1, 1, 1);
	push(0, -1, 1, 1, 0, 0, 1, 0, 1);

	// contact: one quad in the ground plane, uv = [-1,1] for the radial falloff
	push(-1, -1, 0, 0, 0, 1, 2, -1, -1);
	push(1, -1, 0, 0, 0, 1, 2, 1, -1);
	push(1, 1, 0, 0, 0, 1, 2, 1, 1);
	push(-1, -1, 0, 0, 0, 1, 2, -1, -1);
	push(1, 1, 0, 0, 0, 1, 2, 1, 1);
	push(-1, 1, 0, 0, 0, 1, 2, -1, 1);
	return new Float32Array(out);
}

const VERT = `#version 300 es
precision highp float;

in vec3 a_pos;        // template position (unit-ish; scaled per instance)
in vec3 a_normal;     // smooth crown normal / flat trunk normal
in float a_part;      // 0 crown, 1 trunk, 2 contact quad
in vec2 a_uv;         // contact radial uv
in vec2 a_delta;      // tile units relative to the frame's base tile (float, exact at 40k units)
in uvec4 a_hrs;       // h_dm, r_dm, seed, pad, exactly the archive's record

uniform mat4 u_matrix;      // mvp * translate(base tile origin in world px)
uniform float u_pxPerUnit;  // world px per z14 tile unit
uniform float u_pxPerMetre; // world px per ground metre at the base tile's latitude
uniform float u_fade;
uniform float u_scale;
uniform float u_time;       // ambient seconds (0 when the miniature is off: today's still frame)

out vec3 v_normal;
out float v_part;
out vec2 v_uv;
out float v_seed;
out float v_local;    // crown 0..1 from underside to top; trunk 0..1 from ground to top

const float CROWN_TOP = ${CROWN_TOP.toFixed(6)};
const float CROWN_BOTTOM = ${CROWN_BOTTOM.toFixed(6)};
const float CROWN_HEIGHT = ${CROWN_HEIGHT.toFixed(6)};

void main() {
  float h = float(a_hrs.x) * 0.1;
  float r = max(0.45, float(a_hrs.y) * 0.1);
  v_seed = float(a_hrs.z) / 255.0;

  // per-tree yaw from the stable seed: identical facets repeated across a tile read as a
  // pattern without it; a rotation is two multiplies and changes no draw.
  float ang = v_seed * 6.2831853;
  float ca = cos(ang), sa = sin(ang);
  vec2 lxy = vec2(ca * a_pos.x - sa * a_pos.y, sa * a_pos.x + ca * a_pos.y);
  vec2 nxy = vec2(ca * a_normal.x - sa * a_normal.y, sa * a_normal.x + ca * a_normal.y);

  // A little per-tree girth/rise variation from the same stable seed keeps a stand from
  // repeating one silhouette. The top stays at the measured height, and a sapling's crown is
  // clamped so it cannot grow taller than the tree.
  float girth = 0.92 + 0.16 * v_seed;
  float rise = 0.90 + 0.20 * v_seed;
  float crownScale = min(r * ${CROWN_RISE.toFixed(6)} * rise, (h * 0.92) / CROWN_HEIGHT);
  float crownBase = h - CROWN_TOP * crownScale;
  float crownBottom = crownBase + CROWN_BOTTOM * crownScale;
  float trunkTop = max(0.30, crownBottom + 0.25 * r);
  float trunkR = clamp(0.09 * h, 0.18, 0.60);

  vec3 p;
  vec3 n;
  if (a_part > 1.5) {
    // contact: a soft canopy shade, a little larger than the crown footprint
    p = vec3(lxy * r * 1.90 * girth, 0.12);
    n = vec3(0.0, 0.0, 1.0);
    v_local = 0.0;
  } else if (a_part > 0.5) {
    p = vec3(lxy * trunkR, a_pos.z * trunkTop);
    n = vec3(nxy, 0.0);
    v_local = a_pos.z;
  } else {
    p = vec3(lxy * r * ${CROWN_WIDTH.toFixed(6)} * girth, crownBase + a_pos.z * crownScale);
    n = normalize(vec3(nxy, a_normal.z));
    v_local = clamp((a_pos.z - CROWN_BOTTOM) / CROWN_HEIGHT, 0.0, 1.0);
  }

  // R8 sway: the canopy breathes, the ground does not. The gust field is a slow wave over the
  // world (two waves, one broad and one leaf-scale) so a stand moves as patches, not as one
  // object; the crown top carries ~2.2 m, the base a sixth of it, and the trunk follows at the
  // top so no crown detaches from its stem. The contact quad stays put. u_time is the ambient
  // driver's clock and is 0 with ?miniature=off, so that build is still.
  vec2 worldM = a_delta * (u_pxPerUnit / u_pxPerMetre) + p.xy;
  float gust = sin(u_time * 0.55 + worldM.x * 0.011 + worldM.y * 0.006);
  float rustle = sin(u_time * 1.9 + worldM.x * 0.05 - worldM.y * 0.03 + v_seed * 6.2831853);
  float wind = 0.62 * gust + 0.38 * rustle;
  float lift = a_part > 1.5 ? 0.0 : (a_part > 0.5 ? 0.15 * v_local : 0.15 + 0.85 * v_local);
  p.x += wind * 2.2 * clamp(h / 15.0, 0.55, 1.35) * lift;

  p *= u_scale;
  v_normal = normalize(n);
  v_part = a_part;
  v_uv = a_uv;

  vec2 worldPx = a_delta * u_pxPerUnit + p.xy * u_pxPerMetre;
  gl_Position = u_matrix * vec4(worldPx, p.z, 1.0);
  // The contact quad sits on the ground plane, where a metre is sub-pixel in depth. Bias it
  // toward the camera so it cannot z-fight the ground or a roof cap it crosses.
  if (a_part > 1.5) gl_Position.z -= 0.00012 * gl_Position.w;
}`;

const FRAG = `#version 300 es
precision highp float;

in vec3 v_normal;
in float v_part;
in vec2 v_uv;
in float v_seed;
in float v_local;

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
    float a = u_contactAlpha * (1.0 - smoothstep(0.18, 1.0, d));
    if (a < 0.004) discard;
    fragColor = vec4(u_contact, a * u_fade);
    return;
  }

  // The clock's leaf is a sunlit top tone; the canopy body keeps most of that value and only
  // leans toward the contact green, while the underside below carries the shadow. Both ends are
  // clock.trees keys.
  vec3 leaf = mix(u_leaf, u_contact, 0.33);
  float jit = 1.0 + (v_seed - 0.5) * 0.10;
  float hue = (v_seed - 0.5) * 0.12;
  vec3 base = v_part > 0.5
    ? u_trunk * (0.72 + 0.20 * v_seed)
    : leaf * jit + vec3(0.012, 0.006, -0.006) * hue;

  vec3 n = normalize(v_normal);
  float ndl = dot(n, u_lightpos);
  float wrap = clamp((ndl + 0.28) / 1.28, 0.0, 1.0);
  // The same world-fixed sun and cool sky fill as the roofs, with the crown's own vertical
  // gradient on top: warm light on the upper faces, the contact/understory green below.
  vec3 sun = base * (0.62 + 0.80 * max(ndl, 0.0)) * u_lightcolor;
  vec3 sky = base * (0.46 + 0.30 * u_skyfill) * u_skycolor;
  vec3 lit = mix(sky, sun, wrap);
  vec3 deep = mix(base, u_contact, 0.78) * (0.48 + 0.22 * u_skyfill);
  float under = smoothstep(0.62, 0.0, v_local);
  vec3 c = mix(lit, deep, under * 0.78);
  // The upward term is what makes a crown top read lighter than the ground under it.
  float up = max(n.z, 0.0);
  c += base * u_topGain * up * up * (0.75 + 0.25 * v_local);
  // The night floor: a mix, not an addition, so a deep-green crown stays deep green and never
  // falls to black. Zero by day.
  c = max(c, base * u_ambient);
  fragColor = vec4(clamp(c, 0.0, 1.0), u_fade);
}`;

/** ONLY called when a `material` option is present: null keeps VERT/FRAG above byte-identical. */
function materialVertSource(src) {
	let out = src;
	const before = out;
	out = out.replace(
		"out float v_local;    // crown 0..1 from underside to top; trunk 0..1 from ground to top",
		"out float v_local;    // crown 0..1 from underside to top; trunk 0..1 from ground to top\nout vec2 v_matUV;",
	);
	out = out.replace(
		"  vec3 p;\n  vec3 n;",
		"  vec3 p;\n  vec3 n;\n  v_matUV = vec2(0.0);",
	);
	out = out.replace(
		"    v_local = clamp((a_pos.z - CROWN_BOTTOM) / CROWN_HEIGHT, 0.0, 1.0);",
		`    v_local = clamp((a_pos.z - CROWN_BOTTOM) / CROWN_HEIGHT, 0.0, 1.0);
    // Crown-local, sway-independent UVs: rotated template xy and height in metres, so the
    // foliage sheet stays fixed on the crown while the gust moves it (no swimming).
    float ux = lxy.x * 0.62 + lxy.y * 0.48;
    float uy = lxy.y * 0.62 - lxy.x * 0.48;
    float rw = r * ${CROWN_WIDTH.toFixed(6)} * girth;
    v_matUV = vec2(ux * rw + uy * rw * 0.35, crownBase + a_pos.z * crownScale + uy * rw * 0.45) / ${TREE_MATERIAL_PERIOD.toFixed(1)};`,
	);
	if (out === before || !out.includes("v_matUV = vec2(ux")) throw new Error("trees material vertex shader patch failed");
	return out;
}

function materialFragSource(src) {
	let out = src;
	const before = out;
	out = out.replace(
		"in float v_local;\n\nuniform vec3 u_leaf;",
		"in float v_local;\nin vec2 v_matUV;\n\nuniform vec3 u_leaf;",
	);
	out = out.replace(
		"uniform float u_debug;     // 0 normal, 1 crown mask, 2 crown-top mask",
		"uniform float u_debug;     // 0 normal, 1 crown mask, 2 crown-top mask\nuniform float u_material;\nuniform sampler2D u_materialTex;\nuniform vec3 u_materialMean;\nuniform float u_materialStrength;",
	);
	out = out.replace(
		"  vec3 n = normalize(v_normal);\n  float ndl = dot(n, u_lightpos);",
		`  if (u_material > 0.5 && v_part < 0.5) {
    // Opaque foliage albedo normalised by its own mean: average colour is unchanged (1,1,1),
    // hue variation is real, and the palette/night floor below still owns light and value.
    vec3 detail = texture(u_materialTex, v_matUV).rgb / max(u_materialMean, vec3(0.05));
    detail = clamp(detail, vec3(0.35), vec3(2.2));
    base *= mix(vec3(1.0), detail, u_materialStrength);
  }

  vec3 n = normalize(v_normal);
  float ndl = dot(n, u_lightpos);`,
	);
	if (out === before || !out.includes("u_materialMean")) throw new Error("trees material fragment shader patch failed");
	return out;
}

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
		// Opt-in AI foliage sheet: { url, meanRGB: [r,g,b] (0..255), strength? }. Null = original path.
		material: null,
		onMaterialChange: null,
	}, options || {});

	const state = {
		index: null,
		failed: false,
		ready: false,
		materialTex: null,
		materialFallback: null,
		material: opts.material
			? {
					requested: true,
					active: false,
					url: opts.material.url || null,
					strength: Number(opts.material.strength ?? TREE_MATERIAL_STRENGTH),
					meanRGB: Array.isArray(opts.material.meanRGB) ? opts.material.meanRGB.slice() : [128, 128, 128],
					bytes: 0,
					error: null,
				}
			: { requested: false, active: false, url: null, strength: 0, meanRGB: [128, 128, 128], bytes: 0, error: null },
		tiles: new Map(),     // key -> { entry, bytes: Uint8Array, have: number }
		pending: new Map(),   // key -> { controller, target }
		lost: new Set(),      // keys whose range could not be read: never retried
		program: null,
		loc: {},
		template: null,
		instanceBuffer: null,
		instanceCapacity: 0,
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
			requestedBytes: 0,
			failures: 0,
			zoom: 0,
			perTile: 0,
			candidates: 0,
			culled: 0,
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
	function visibleTiles(base, worldSize, planes = frustumPlanes(base)) {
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

	/** How much of each visible tile is actually on screen, so the fetch budget follows the
	 *  camera instead of every tile in the frustum. A tile behind the horizon or off the side
	 *  contributes nothing; the near town tile gets the full prefix, which is what brings the
	 *  shorter garden trees in (records are sorted by height, so a small uniform prefix keeps
	 *  only the tall forest and leaves the lawns bare). */
	function tileScreenArea(map, entry) {
		const width = map.transform.width;
		const height = map.transform.height;
		const pts = [];
		for (const [dx, dy] of [[0, 0], [1, 0], [1, 1], [0, 1]]) {
			const x = entry.x + dx;
			const y = entry.y + dy;
			const lon = (x / TILE_N) * 360 - 180;
			const lat = Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / TILE_N))) / DEG;
			const p = map.project([lon, lat]);
			pts.push(p);
		}
		const xs = pts.map((p) => p.x);
		const ys = pts.map((p) => p.y);
		const w = Math.max(0, Math.min(width, Math.max(...xs)) - Math.max(0, Math.min(...xs)));
		const h = Math.max(0, Math.min(height, Math.max(...ys)) - Math.max(0, Math.min(...ys)));
		return w * h;
	}

	function allocate(keys, zoom, map) {
		const perTile = treesPerTile(zoom);
		if (!perTile) return { perTile, counts: new Map() };
		// Bytes still matter on a cold view: one screen-weighted budget, not 40k records from
		// every far tile. At z16.3 the near tile's 40k prefix is 320 KB and the far slivers add
		// ~245 KB, 565 KB in total.
		const budget = zoom >= 15.8 ? 160000 : 70000;
		const weights = keys.map((key) => Math.max(1, tileScreenArea(map, state.index.get(key))));
		const totalWeight = weights.reduce((sum, w) => sum + w, 0) || 1;
		const counts = new Map();
		keys.forEach((key, i) => {
			const entry = state.index.get(key);
			const share = Math.max(400, Math.round((budget * weights[i]) / totalWeight));
			counts.set(key, Math.min(perTile, entry.n, share));
		});
		return { perTile, counts };
	}

	/** Merge the visible prefixes into one instanced buffer, keeping only trees whose crown box
	 *  is inside the frame. The old build spent the budget on every tree of every visible tile,
	 *  including the far ones; at z16.3 that put a few hundred crowns in a view that had room
	 *  for thousands. Candidates are two-passed so the cap can thin them evenly without keeping
	 *  a second copy of the records. */
	function buildInstances(gl, keys, counts, baseKey, planes, worldSize) {
		const baseEntry = state.index.get(baseKey);
		const baseX = baseEntry.x;
		const baseY = baseEntry.y;
		const cap = Math.max(1, opts.maxInstances);
		const pxPerUnit = worldSize / (EXTENT * TILE_N);
		const pxPerMetre = worldSize / (EARTH_C * Math.cos(tileLat(baseY) * DEG));

		const inFrame = (entry, x, y, h, r) => {
			const wx = ((entry.x + x / EXTENT) / TILE_N) * worldSize;
			const wy = ((entry.y + y / EXTENT) / TILE_N) * worldSize;
			const rPx = Math.max(0.45, r) * pxPerMetre + 2;
			return boxInFrustum(planes, wx - rPx, wy - rPx, 0, wx + rPx, wy + rPx, h + 0.5);
		};

		let candidates = 0;
		for (const key of keys) {
			const count = counts.get(key) || 0;
			const tile = state.tiles.get(key);
			if (!tile || !tile.have) continue;
			const n = Math.min(count, tile.have);
			const src = tile.bytes;
			const entry = tile.entry;
			for (let i = 0; i < n; i++) {
				const o = i * RECORD_BYTES;
				const h = src[o + 4] * 0.1;
				if (h < 0.5) continue;
				const x = src[o] | (src[o + 1] << 8);
				const y = src[o + 2] | (src[o + 3] << 8);
				if (inFrame(entry, x, y, h, src[o + 5] * 0.1)) candidates += 1;
			}
		}

		const draw = Math.min(candidates, cap);
		if (!state.instanceBuffer) state.instanceBuffer = gl.createBuffer();
		if (state.instanceCapacity < cap) {
			gl.bindBuffer(gl.ARRAY_BUFFER, state.instanceBuffer);
			gl.bufferData(gl.ARRAY_BUFFER, cap * 12, gl.DYNAMIC_DRAW);
			state.instanceCapacity = cap;
		}
		state.instanceCount = draw;
		state.stats.candidates = candidates;
		state.stats.culled = Math.max(0, candidates - draw);
		if (!draw) return { total: 0, candidates };

		const buffer = new ArrayBuffer(draw * 12);
		const dv = new DataView(buffer);
		const bytes = new Uint8Array(buffer);
		const every = candidates / draw;
		let seen = 0;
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
				const h = src[o + 4] * 0.1;
				if (h < 0.5) continue;
				const x = src[o] | (src[o + 1] << 8);
				const y = src[o + 2] | (src[o + 3] << 8);
				if (!inFrame(entry, x, y, h, src[o + 5] * 0.1)) continue;
				seen += 1;
				if (draw < candidates && Math.floor((seen * draw) / candidates) === Math.floor(((seen - 1) * draw) / candidates)) continue;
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
		return { total: w, candidates };
	}

	const layer = {
		id: opts.id,
		type: "custom",
		renderingMode: "3d",

		onAdd(map, gl) {
			state.map = map;
			state.gl = gl;
			const hasMaterial = Boolean(opts.material && opts.material.url);
			const vs = compile(gl, gl.VERTEX_SHADER, hasMaterial ? materialVertSource(VERT) : VERT);
			const fs = compile(gl, gl.FRAGMENT_SHADER, hasMaterial ? materialFragSource(FRAG) : FRAG);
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
				"u_matrix", "u_pxPerUnit", "u_pxPerMetre", "u_fade", "u_scale", "u_time",
				"u_leaf", "u_trunk", "u_contact", "u_contactAlpha", "u_ambient", "u_topGain",
				"u_lightpos", "u_lightcolor", "u_skycolor", "u_intensity", "u_skyfill", "u_debug",
				"u_material", "u_materialTex", "u_materialMean", "u_materialStrength",
			]) {
				loc[name] = gl.getUniformLocation(prog, name);
			}
			state.loc = loc;

			if (hasMaterial) {
				state.materialFallback = createFallbackTexture(gl);
				loadGLTexture(gl, opts.material.url, { fetchImpl: opts.fetchImpl })
					.then((loaded) => {
						if (state.disposed) {
							gl.deleteTexture(loaded.texture);
							return;
						}
						state.materialTex = loaded.texture;
						state.material.active = true;
						state.material.bytes = loaded.bytes;
						state.material.error = null;
						opts.onMaterialChange?.(layer.getMaterial());
						if (!state.disposed) map.triggerRepaint();
					})
					.catch((error) => {
						// Fail-soft: keep the flat palette canopy, warn once, never break the map.
						state.material.error = String(error).slice(0, 160);
						console.warn("[atlas] canopy material unavailable", state.material.error);
						opts.onMaterialChange?.(layer.getMaterial());
					});
			}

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
				state.stats.perTile = 0;
				state.stats.candidates = 0;
				state.stats.culled = 0;
				state.stats.requestedBytes = 0;
				window.__atlasTreesStats = state.stats;
				return;
			}

			const base = args.modelViewProjectionMatrix;
			const worldSize = map.transform.worldSize;
			const planes = frustumPlanes(base);
			const keys = visibleTiles(base, worldSize, planes);
			const { perTile, counts } = allocate(keys, zoom, map);
			state.stats.visible = keys.length;
			state.stats.perTile = perTile;
			let requestedBytes = 0;
			for (const [key, n] of counts) requestedBytes += Math.min(n, state.index.get(key).n) * RECORD_BYTES;
			state.stats.requestedBytes = requestedBytes;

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

			// Merge the visible prefixes into one instance buffer when the tile set, the loaded
			// prefixes or the camera changed (the cull is in the frame's own frustum; a landing
			// tile must appear without a camera move).
			const baseKey = keys[0];
			const centre = map.getCenter();
			const cameraKey = `${zoom.toFixed(3)}|${centre.lng.toFixed(5)}|${centre.lat.toFixed(5)}|${map.getPitch().toFixed(1)}|${map.getBearing().toFixed(1)}`;
			const signature = baseKey
				? `${baseKey}|${cameraKey}|${keys.map((k) => `${k}:${counts.get(k)}:${state.tiles.get(k)?.have ?? 0}`).join(",")}`
				: "";
			if (baseKey && signature !== state.signature) {
				state.signature = signature;
				buildInstances(gl, keys, counts, baseKey, planes, worldSize);
			} else if (!baseKey && state.instanceCount) {
				state.signature = "";
				state.instanceCount = 0;
				state.stats.candidates = 0;
				state.stats.culled = 0;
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
				// A crown is a closed clump: the camera never needs its backfaces, and culling them
				// halves the fragment work on the largest crowns. The contact quad winds upward and
				// the crossed trunk keeps one quad per side.
				gl.enable(gl.CULL_FACE);
				gl.cullFace(gl.BACK);
				gl.enable(gl.BLEND);
				gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

				gl.uniformMatrix4fv(state.loc.u_matrix, false, new Float32Array(m));
				gl.uniform1f(state.loc.u_pxPerUnit, pxPerUnit);
				gl.uniform1f(state.loc.u_pxPerMetre, pxPerMetre);
				gl.uniform1f(state.loc.u_fade, fade);
				gl.uniform1f(state.loc.u_scale, fade);
				gl.uniform1f(state.loc.u_time, typeof opts.time === "function" ? Number(opts.time()) || 0 : 0);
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
				if (state.loc.u_material) {
					gl.uniform1f(state.loc.u_material, state.materialTex ? 1 : 0);
					gl.uniform1f(state.loc.u_materialStrength, state.material.strength);
					const raw = state.material.meanRGB;
					const norm = Math.max(raw[0] || 0, raw[1] || 0, raw[2] || 0) > 2 ? 1 / 255 : 1;
					gl.uniform3f(state.loc.u_materialMean, (raw[0] || 0) * norm, (raw[1] || 0) * norm, (raw[2] || 0) * norm);
					gl.activeTexture(gl.TEXTURE2);
					gl.bindTexture(gl.TEXTURE_2D, state.materialTex || state.materialFallback);
					gl.uniform1i(state.loc.u_materialTex, 2);
				}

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

		/** Diagnostics for the capture harness: whether the AI canopy sheet is in force. */
		getMaterial() {
			return { ...state.material, active: Boolean(state.materialTex) };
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
			if (state.materialTex) gl.deleteTexture(state.materialTex);
			if (state.materialFallback) gl.deleteTexture(state.materialFallback);
			if (state.program) gl.deleteProgram(state.program);
		},
	};
	return layer;
}
