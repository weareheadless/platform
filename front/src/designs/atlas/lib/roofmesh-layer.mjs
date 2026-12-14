/**
 * One MapLibre custom layer drawing the whole pitched-roof mesh, additive over
 * the coast style's own wall + roof-cap fill-extrusions.
 *
 * - One draw call per visible mesh tile (one VBO + IBO per tile).
 * - Depth-tested, drawn after `buildings`, so a wall occludes a roof behind it
 *   and a near roof occludes a far one.
 * - No per-frame work when the camera is still: no rAF, no triggerRepaint from
 *   render(); a repaint is requested only when a tile fetch lands.
 * - The eave is the building's archive height scaled by the same zoom factor the
 *   coast style applies to its box, plus the style's 0.25 m roof cap, so the
 *   planes sit on the cap the style already draws.
 */

import { loadGLTexture, createFallbackTexture } from "./material-kit.mjs";

const EARTH_C = 40075016.68557849;
const DEG = Math.PI / 180;
// One repeat of the AI roof/wall detail sheet spans about this many ground metres; the
// mercator metres used in the shader are inflated by 1/cos(lat), so the shipped 0.938 factor
// (Tulum's latitude) turns them back into ground metres.
const MATERIAL_UV_PERIOD = 18.0;
const MATERIAL_LAT_COS = 0.938;

// the coast style's ROOF_STOPS / ROOF_HEX, plus its 255 terracotta case
export const ROOF_STOPS = [0, 0.294, 0.577, 0.76, 0.924, 1];
export const ROOF_HEX = ["#f0f8ff", "#e5ebf6", "#d4dae5", "#c4cad4", "#b4bac4", "#a1a6b1"];
export const TERRACOTTA = "#dd7448";

// the coast style's wall ramp: `j([get wall], O, k)` in map-client.ts
export const WALL_STOPS = [0, 0.45, 0.72, 0.89, 1];
export const WALL_HEX = ["#f4ead7", "#e9d6b6", "#dcc39c", "#c9a170", "#b07f52"];

// The coast style's light block: one sun fixed in the world.
//
// First light over the Caribbean: azimuth 110 deg (east-south-east, sunrise over the sea),
// elevation 20 deg (MapLibre packs position as [radial, azimuth, polar], so polar = 90 - 20).
// `anchor: "map"` is the whole point: the sun belongs to the ground, not to the camera. A
// viewport-anchored light rotates the town's shading as the reader turns, which is what made
// the roofs read as a model on a turntable. The same numbers are repeated in map-client.ts
// (the style's fill-extruded walls and caps) and in the bake (`tools/bakelight`).
//
// The colour is warm pale rather than orange: limestone in first light is peach-white, and the
// shade is not the sun's colour at all — it is the cool sky, carried by the fill term below.
export const COAST_LIGHT = { anchor: "map", color: "#ffebd2", intensity: 0.38, position: [1.3, 110, 70] };

function hexRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function rampTexture(gl, stops, hex, terracotta) {
  const data = new Uint8Array(256 * 4);
  const cols = hex.map(hexRgb);
  for (let v = 0; v < 256; v++) {
    let r, g, b;
    if (terracotta && v === 255) {
      [r, g, b] = hexRgb(TERRACOTTA);
    } else {
      const t = terracotta ? v / 255 : (v + 0.5) / 256;
      let i = 0;
      while (i < stops.length - 2 && t > stops[i + 1]) i++;
      const f = (t - stops[i]) / (stops[i + 1] - stops[i]);
      r = cols[i][0] + (cols[i + 1][0] - cols[i][0]) * f;
      g = cols[i][1] + (cols[i + 1][1] - cols[i][1]) * f;
      b = cols[i][2] + (cols[i + 1][2] - cols[i][2]) * f;
    }
    data[v * 4] = Math.round(r);
    data[v * 4 + 1] = Math.round(g);
    data[v * 4 + 2] = Math.round(b);
    data[v * 4 + 3] = 255;
  }
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 256, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return tex;
}

const VERT = `#version 300 es
precision highp float;
in vec2 a_xy;        // tile-local mercator fraction
in float a_z;        // metres above the eave: the ridge rise, 0 at the eave
in float a_eave;     // the archive height, metres
in float a_value;    // the building's roof value, or its wall value on the gable ends
in float a_wall;     // 0 on slopes, 1 on the vertical gable-end fans
in vec3 a_normal;    // the triangle's own unit normal, computed at upload
uniform mat4 u_matrix;   // mvp * translate(tile origin in world px)
uniform float u_worldSize;
uniform float u_scale;   // the style's volumeHeight zoom scale
uniform float u_cap;     // the style's 0.25 m roof cap
uniform float u_pxPerMetre;  // world px per metre, for a consistent normal
out vec3 v_normal;
out float v_value;
out float v_wall;
void main() {
  // the coast style's volume height has a 3 m floor: max(height, 3)
  float eave = max(a_eave, 3.0);
  float z = u_cap + a_z + eave * u_scale;   // metres above the ground
  vec2 xy = a_xy * u_worldSize;             // world px
  v_normal = a_normal;
  v_value = a_value;
  v_wall = a_wall;
  gl_Position = u_matrix * vec4(xy, z, 1.0);
}`;

const FRAG = `#version 300 es
precision highp float;
precision highp sampler2D;
in vec3 v_normal;
in float v_value;
in float v_wall;
uniform sampler2D u_roofRamp;
uniform sampler2D u_wallRamp;
uniform vec3 u_lightpos;
uniform vec3 u_lightcolor;
uniform vec3 u_skycolor;     // the cool fill: open sky at first light
uniform float u_intensity;
uniform float u_skyfill;     // how much of the sky reaches a face turned from the sun
uniform float u_desat;       // model only: pull the roof ramp toward bone without changing its value
uniform float u_roofScale;   // R10 material prototype: roof value multiplier (1 = shipped)
uniform float u_emissive;    // model only: the town carries its own warm light after dark
uniform vec3 u_emissiveColor;
uniform float u_emissiveGain;
uniform float u_hideWalls;   // palette gate reads roof planes only
uniform float u_normals;     // gate 5: colour each fragment by its own normal
uniform float u_values;      // gate 5a: colour each fragment by the value it was drawn with
out vec4 fragColor;
void main() {
  if (v_wall > 0.5 && u_hideWalls > 0.5) discard;
  vec3 n0 = normalize(v_normal);
  if (u_normals > 0.5) {
    // the geometric normal as uploaded, before any facing fix: a gate can then
    // prove which triangle a pixel belongs to instead of trusting the centroid
    fragColor = vec4(n0 * 0.5 + 0.5, 1.0);
    return;
  }
  if (u_values > 0.5) {
    // the archive value and the wall flag exactly as uploaded. Two buildings whose
    // walls are coplanar or nearly so share a normal, so a normal cannot prove
    // which value was drawn; this can.
    fragColor = vec4(v_value / 255.0, v_wall, 0.5, 1.0);
    return;
  }
  vec3 n = n0;
  if (abs(n.z) > 0.2) {
    if (n.z < 0.0) n = -n;
  } else if (!gl_FrontFacing) {
    n = -n;
  }
  // gable ends carry the building's wall value and the style's wall ramp
  vec4 col = v_wall > 0.5
    ? texture(u_wallRamp, vec2((v_value + 0.5) / 256.0, 0.5))
    : texture(u_roofRamp, vec2((v_value + 0.5) / 256.0, 0.5));
  if (v_wall < 0.5) col.rgb *= u_roofScale;
  float lum = dot(col.rgb, vec3(0.2126, 0.7152, 0.0722));
  // A low sun has a soft terminator: wrap the last 10 deg of the geometric dot so a roof
  // plane that is just past the sun does not fall off a cliff into a black facet.
  float ndl = dot(n, u_lightpos);
  float wrap = clamp((ndl + 0.18) / 1.18, 0.0, 1.0);
  float d = mix(1.0 - u_intensity, max(1.0 - lum + u_intensity, 1.0), clamp(ndl, 0.0, 1.0));
  vec3 sunlit = (col.rgb + 0.03) * d * u_lightcolor;
  // The shade is the sky, not a dimmer sun. Without this term a map-anchored light has no
  // ambient and every face turned from the sun falls to brown-black; that is the failure the
  // first prototype hit. Sky fill is cool and never zero.
  vec3 shade = (col.rgb + 0.02) * u_skyfill * u_skycolor;
  vec3 c = clamp(mix(shade, sunlit, wrap), 0.0, 1.0);
  // The model keeps the measured roof value but takes the orange out of the lit ramp: a grey
  // mix of the same luminance, so a roof reads bone rather than tan and no value is blown.
  float grey = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = mix(c, vec3(grey), u_desat);
  // The town as its own light source: the material keeps a warm bone value after dark,
  // independent of the moon. This is the emissive floor the model study has and a lit-model
  // render does not; it is a mix, not an addition, so a pale roof cannot blow out.
  vec3 self = (col.rgb + 0.02) * u_emissiveColor * u_emissiveGain;
  c = clamp(mix(c, self, u_emissive * 0.65), 0.0, 1.0);
  fragColor = vec4(c, 1.0);
}`;

/** ONLY called when a `material` option is present: with no material the original VERT/FRAG
 *  strings above are compiled unchanged, so the OFF path is identical down to the shader. */
function materialVertSource(src) {
	let out = src;
	const before = out;
	out = out.replace(
		"uniform float u_pxPerMetre;  // world px per metre, for a consistent normal",
		"uniform float u_pxPerMetre;  // world px per metre, for a consistent normal\nuniform vec2 u_tileOrigin;   // tile origin in world mercator fraction (0..1)",
	);
	out = out.replace(
		"out float v_wall;\nvoid main() {",
		"out float v_wall;\nout vec2 v_matUV;\nvoid main() {",
	);
	out = out.replace(
		"  v_wall = a_wall;\n  gl_Position",
		`  v_wall = a_wall;
  // Stable, world-anchored material UVs: global mercator fraction * ground metres / period.
  // Slopes use world x/y; vertical gable ends use horizontal distance + height so they do not
  // smear along the normal. Continuous across tile boundaries and steady under the camera.
  vec2 gm = u_tileOrigin + a_xy;
  float k = ${EARTH_C.toFixed(2)} * ${MATERIAL_LAT_COS.toFixed(3)} / ${MATERIAL_UV_PERIOD.toFixed(1)};
  if (a_wall > 0.5) {
    float horiz = (gm.x + gm.y) * 0.70710678 * k;
    v_matUV = vec2(horiz, z / ${MATERIAL_UV_PERIOD.toFixed(1)});
  } else {
    v_matUV = gm * k;
  }
  gl_Position`,
	);
	if (out === before || !out.includes("v_matUV = gm * k;")) throw new Error("roofmesh material vertex shader patch failed");
	return out;
}

function materialFragSource(src) {
	let out = src;
	const before = out;
	out = out.replace(
		"in float v_wall;\nuniform sampler2D u_roofRamp;",
		"in float v_wall;\nin vec2 v_matUV;\nuniform sampler2D u_roofRamp;",
	);
	out = out.replace(
		"uniform float u_values;      // gate 5a: colour each fragment by the value it was drawn with",
		"uniform float u_values;      // gate 5a: colour each fragment by the value it was drawn with\nuniform float u_material;     // 1 when the AI detail sheet is loaded\nuniform sampler2D u_materialTex;\nuniform float u_materialStrength;",
	);
	out = out.replace(
		"    : texture(u_roofRamp, vec2((v_value + 0.5) / 256.0, 0.5));\n  float lum",
		`    : texture(u_roofRamp, vec2((v_value + 0.5) / 256.0, 0.5));
  if (u_material > 0.5) {
    // RGBA detail sheet: white RGB carries positive lightening, black RGB darkening, alpha the
    // delta. Multiply the ramp colour before lighting; average delta is ~0, so the macro roof
    // palette and hue stay the same.
    vec4 t = texture(u_materialTex, v_matUV);
    float delta = (max(t.r, max(t.g, t.b)) * 2.0 - 1.0) * t.a;
    col.rgb = clamp(col.rgb * (1.0 + delta * u_materialStrength), 0.0, 1.0);
  }
  float lum`,
	);
	if (out === before || !out.includes("v_matUV")) throw new Error("roofmesh material fragment shader patch failed");
	return out;
}

function compile(gl, type, src) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    throw new Error(gl.getShaderInfoLog(sh));
  }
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

// The coast style's own draw-height factor: its `RISE` table in map-client.ts, unchanged.
// 0 at the extrusion floor, 0.3 at 13.6, 0.95 at 13.8, 2.6 at 14, then the shipped volume
// stops. Using the shipped stops alone (2.6 everywhere below 14) leaves the roofs floating
// above boxes that are still rising out of the plan between 13.4 and 14.
const HEIGHT_STOPS = [[13.4, 0], [13.6, 0.3], [13.8, 0.95], [14, 2.6], [15.5, 1.9], [16.6, 1.3], [17.4, 1]];

export function volumeScale(zoom) {
  if (zoom <= HEIGHT_STOPS[0][0]) return HEIGHT_STOPS[0][1];
  if (zoom >= HEIGHT_STOPS[HEIGHT_STOPS.length - 1][0]) return 1;
  for (let i = 0; i < HEIGHT_STOPS.length - 1; i++) {
    const [z0, s0] = HEIGHT_STOPS[i];
    const [z1, s1] = HEIGHT_STOPS[i + 1];
    if (zoom <= z1) return s0 + (s1 - s0) * (zoom - z0) / (z1 - z0);
  }
  return 1;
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
  // a unit vector: an un-normalised light saturates dot(N, L) for every plane
  // within ~40 degrees of it, which flattens the whole roof field to one tone
  const len = Math.hypot(out[0], out[1], out[2]) || 1;
  return [out[0] / len, out[1] / len, out[2] / len];
}

export function createRoofMeshLayer(options) {
  const opts = Object.assign({
    id: "roofmesh",
    url: "/roofmesh/roofmesh.bin",
    minzoom: 13,
    light: COAST_LIGHT,
    // The shade's own light: cool open sky, carrying about half of the ambient a roof sees.
    sky: { color: "#aec4e0", fill: 0.78 },
    desat: 0,
    roofScale: 1,
    emissive: 0,
    emissiveColor: "#ffd9b0",
    emissiveGain: 1.1,
    // Opt-in AI material sheet: { url, strength? }. Null keeps the original shader and path.
    material: null,
    onMaterialChange: null,
    fetchImpl: (u, o) => fetch(u, o),
  }, options || {});

  const state = {
    index: null,
    tiles: new Map(),
    pending: new Map(),
    program: null,
    loc: {},
    ramp: null,
    header: null,
    stats: { visible: 0, drawn: 0, triangles: 0, draws: 0, fetched: 0, bytes: 0, failures: 0 },
    disposed: false,
    lastScale: null,
    roofScale: Number(opts.roofScale ?? 1),
    materialTex: null,
    materialFallback: null,
    material: opts.material
      ? { requested: true, active: false, url: opts.material.url || null, strength: Number(opts.material.strength ?? 1.0), bytes: 0, error: null }
      : { requested: false, active: false, url: null, strength: 0, bytes: 0, error: null },
    materialDirty: false,
  };

  const toMercX = (lon) => (180 + lon) / 360;
  const toMercY = (lat) => (180 - (180 / Math.PI) * Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360))) / 360;

  async function range(url, start, end) {
    const res = await opts.fetchImpl(url, { headers: { Range: `bytes=${start}-${end - 1}` } });
    if (!res.ok && res.status !== 206) throw new Error(`range ${res.status}`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    state.stats.bytes += bytes.byteLength;
    return bytes;
  }

  async function loadIndex() {
    const head = await range(opts.url, 0, 32);
    const dv = new DataView(head.buffer, head.byteOffset, head.byteLength);
    if (dv.getUint32(0, true) !== 0x48534d52) throw new Error("bad magic");
    const version = dv.getUint16(4, true);
    const count = dv.getUint32(8, true);
    const indexOffset = dv.getUint32(12, true);
    const entryBytes = dv.getUint16(16, true);
    if (version !== 2 || entryBytes !== 48) throw new Error("bad version");
    const raw = await range(opts.url, indexOffset, indexOffset + count * entryBytes);
    const idx = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    const map = new Map();
    for (let i = 0; i < count; i++) {
      const o = i * entryBytes;
      const z = idx.getUint8(o), lod = idx.getUint8(o + 1);
      const x = idx.getUint32(o + 4, true), y = idx.getUint32(o + 8, true);
      const off = idx.getUint32(o + 12, true), len = idx.getUint32(o + 16, true);
      const verts = idx.getUint32(o + 20, true), tris = idx.getUint32(o + 24, true);
      map.set(`${z}/${x}/${y}`, { z, x, y, lod, off, len, verts, tris });
    }
    state.header = { count, indexOffset };
    state.index = map;
  }

  async function inflate(bytes) {
    if (typeof DecompressionStream === "undefined") throw new Error("no DecompressionStream");
    const ds = new DecompressionStream("deflate");
    const stream = new Blob([bytes]).stream().pipeThrough(ds);
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  function tileGeometry(entry, gl) {
    const z = entry.z, x = entry.x, y = entry.y;
    const lon0 = x / 2 ** z * 360 - 180, lon1 = (x + 1) / 2 ** z * 360 - 180;
    const lat1 = Math.atan(Math.sinh(Math.PI * (1 - 2 * y / 2 ** z))) / DEG;
    const lat0 = Math.atan(Math.sinh(Math.PI * (1 - 2 * (y + 1) / 2 ** z))) / DEG;
    const spanx = lon1 - lon0, spany = lat1 - lat0;
    const ox = x / 2 ** z, oy = y / 2 ** z;
    const alt = 1 / (EARTH_C * Math.cos((lat0 + lat1) / 2 * DEG));
    return { z, x, y, lon0, spanx, lat0, spany, ox, oy, alt };
  }

  function decode(bytes) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const n = dv.getUint16(0, true);
    const icount = dv.getUint16(2, true);
    const nBuildings = dv.getUint16(6, true);
    const xs = new Float32Array(n), ys = new Float32Array(n), hs = new Float32Array(n);
    const dz = new Float32Array(n);
    let o = 8, base = 0;
    const starts = [];
    for (let b = 0; b < nBuildings; b++) {
      const nv = dv.getUint8(o);
      const h = dv.getUint16(o + 1, true) / 100;
      const roof = dv.getUint8(o + 3);
      const wall = dv.getUint8(o + 4);
      const ni = dv.getUint16(o + 5, true);
      const niWall = dv.getUint16(o + 7, true);
      o += 9;
      starts.push({ base, ni, niWall, wall, roof });
      for (let i = 0; i < nv; i++) {
        xs[base + i] = dv.getUint16(o, true);
        ys[base + i] = dv.getUint16(o + 2, true);
        dz[base + i] = dv.getUint8(o + 4) / 100;
        hs[base + i] = h;
        o += 5;
      }
      base += nv;
    }
    const idx = new Uint32Array(icount);
    let k = 0;
    for (const st of starts) {
      for (let i = 0; i < st.ni; i++) {
        idx[k++] = st.base + dv.getUint16(o, true);
        o += 2;
      }
    }
    return { n, icount, xs, ys, hs, dz, idx, starts };
  }

  // 9 floats per vertex: tile-local mercator x/y, rise m, eave m, palette value,
  // wall flag, and the triangle's own (flat) normal in tile-local metres.
  const STRIDE = 9;

  function buildBuffers(gl, entry, data) {
    const t = tileGeometry(entry);
    const n = data.n;
    const ax = t.spanx * 111319.49 * Math.cos((t.lat0 + t.spany / 2) * Math.PI / 180);
    const ay = t.spany * 110574;
    const nt = data.icount / 3;
    const buf = new Float32Array(nt * 3 * STRIDE);
    // one copy of each vertex per triangle: a shared ridge vertex cannot carry
    // two slopes' normals, and a gable end must not inherit a roof normal.
    const mx = new Float32Array(n), my = new Float32Array(n), mz = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      mx[i] = (data.xs[i] / 65535) * ax;
      my[i] = (data.ys[i] / 65535) * ay;
      mz[i] = data.hs[i] + data.dz[i];
    }
    let w = 0;
    let tri = 0;
    for (const st of data.starts) {
      const wallFrom = st.ni - st.niWall;
      for (let k = 0; k < st.ni; k += 3, tri++) {
        const isWall = k >= wallFrom;
        const ia = data.idx[tri * 3], ib = data.idx[tri * 3 + 1], ic = data.idx[tri * 3 + 2];
        const ux = mx[ib] - mx[ia], uy = my[ib] - my[ia], uz = mz[ib] - mz[ia];
        const vx = mx[ic] - mx[ia], vy = my[ic] - my[ia], vz = mz[ic] - mz[ia];
        let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
        const l = Math.hypot(nx, ny, nz);
        if (l > 1e-9) { nx /= l; ny /= l; nz /= l; } else { nx = 0; ny = 0; nz = 1; }
        const value = isWall ? st.wall : st.roof;
        for (let j = 0; j < 3; j++) {
          const i = j === 0 ? ia : j === 1 ? ib : ic;
          const lon = t.lon0 + (data.xs[i] / 65535) * t.spanx;
          const lat = t.lat0 + (data.ys[i] / 65535) * t.spany;
          const b0 = w * STRIDE;
          buf[b0] = toMercX(lon) - t.ox;
          buf[b0 + 1] = toMercY(lat) - t.oy;
          buf[b0 + 2] = data.dz[i];
          buf[b0 + 3] = data.hs[i];
          buf[b0 + 4] = value;
          buf[b0 + 5] = isWall ? 1 : 0;
          buf[b0 + 6] = nx;
          buf[b0 + 7] = ny;
          buf[b0 + 8] = nz;
          w++;
        }
      }
    }
    const vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, buf, gl.STATIC_DRAW);
    return {
      vbo, count: w, stride: STRIDE * 4, triangles: nt,
      alt: t.alt, ox: t.ox, oy: t.oy, midLat: (t.lat0 + t.lat1) / 2,
    };
  }

  async function ensureTile(map, gl, z, x, y) {
    const key = `${z}/${x}/${y}`;
    if (state.tiles.has(key) || state.pending.has(key)) return;
    const entry = state.index.get(key);
    if (!entry) { state.tiles.set(key, null); return; }
    const p = (async () => {
      try {
        const raw = await range(opts.url, entry.off, entry.off + entry.len);
        const bytes = await inflate(raw);
        if (state.disposed) return;
        const data = decode(bytes);
        state.tiles.set(key, buildBuffers(gl, entry, data));
        state.stats.fetched++;
      } catch (e) {
        console.warn("roofmesh tile failed", key, String(e));
        state.stats.failures++;
        state.tiles.set(key, null);
      } finally {
        state.pending.delete(key);
        if (!state.disposed) map.triggerRepaint();
      }
    })();
    state.pending.set(key, p);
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
      state.loc = {
        a_xy: gl.getAttribLocation(prog, "a_xy"),
        a_z: gl.getAttribLocation(prog, "a_z"),
        a_eave: gl.getAttribLocation(prog, "a_eave"),
        a_value: gl.getAttribLocation(prog, "a_value"),
        a_wall: gl.getAttribLocation(prog, "a_wall"),
        a_normal: gl.getAttribLocation(prog, "a_normal"),
        u_roofRamp: gl.getUniformLocation(prog, "u_roofRamp"),
        u_wallRamp: gl.getUniformLocation(prog, "u_wallRamp"),
        u_matrix: gl.getUniformLocation(prog, "u_matrix"),
        u_worldSize: gl.getUniformLocation(prog, "u_worldSize"),
        u_scale: gl.getUniformLocation(prog, "u_scale"),
        u_cap: gl.getUniformLocation(prog, "u_cap"),

        u_lightpos: gl.getUniformLocation(prog, "u_lightpos"),
        u_lightcolor: gl.getUniformLocation(prog, "u_lightcolor"),
        u_skycolor: gl.getUniformLocation(prog, "u_skycolor"),
        u_intensity: gl.getUniformLocation(prog, "u_intensity"),
        u_skyfill: gl.getUniformLocation(prog, "u_skyfill"),
        u_desat: gl.getUniformLocation(prog, "u_desat"),
        u_roofScale: gl.getUniformLocation(prog, "u_roofScale"),
        u_emissive: gl.getUniformLocation(prog, "u_emissive"),
        u_emissiveColor: gl.getUniformLocation(prog, "u_emissiveColor"),
        u_emissiveGain: gl.getUniformLocation(prog, "u_emissiveGain"),
        u_hideWalls: gl.getUniformLocation(prog, "u_hideWalls"),
        u_normals: gl.getUniformLocation(prog, "u_normals"),
        u_values: gl.getUniformLocation(prog, "u_values"),
        u_tileOrigin: gl.getUniformLocation(prog, "u_tileOrigin"),
        u_material: gl.getUniformLocation(prog, "u_material"),
        u_materialTex: gl.getUniformLocation(prog, "u_materialTex"),
        u_materialStrength: gl.getUniformLocation(prog, "u_materialStrength"),
      };
      state.ramp = rampTexture(gl, ROOF_STOPS, ROOF_HEX, true);
      state.wallRamp = rampTexture(gl, WALL_STOPS, WALL_HEX, false);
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
          .catch((e) => {
            // Fail-soft: keep the flat roof shader, warn once, never break the map.
            state.material.error = String(e).slice(0, 160);
            console.warn("[atlas] roof material unavailable", state.material.error);
            opts.onMaterialChange?.(layer.getMaterial());
          });
      }
      loadIndex()
        .then(() => map.triggerRepaint())
        .catch((e) => {
          // A missing set (a stale hash, a 404) must read as a failure, not as an empty map:
          // the layer draws nothing and the map is unaffected.
          console.warn("roofmesh index failed", String(e));
          state.stats.failures++;
          if (!state.disposed) map.triggerRepaint();
        });
    },

    render(gl, args) {
      const map = state.map;
      if (!state.index || !state.program) return;
      if (typeof opts.enabled === "function" && !opts.enabled()) return;
      const zoom = map.getZoom();
      if (zoom < opts.minzoom) return;
      const tz = zoom >= 14.6 ? 15 : zoom >= 13.6 ? 14 : 13;

      const b = map.getBounds();
      const mx0 = toMercX(b.getWest()), mx1 = toMercX(b.getEast());
      const my0 = toMercY(b.getNorth()), my1 = toMercY(b.getSouth());
      const tileSpan = 1 / 2 ** tz;
      const pad = tileSpan * 0.75;
      const nx = 2 ** tz;
      const x0 = Math.max(0, Math.floor((Math.min(mx0, mx1) - pad) * nx));
      const x1 = Math.min(nx - 1, Math.floor((Math.max(mx0, mx1) + pad) * nx));
      const y0 = Math.max(0, Math.floor((Math.min(my0, my1) - pad) * nx));
      const y1 = Math.min(nx - 1, Math.floor((Math.max(my0, my1) + pad) * nx));

      const visible = [];
      for (let x = x0; x <= x1; x++) {
        for (let y = y0; y <= y1; y++) {
          const key = `${tz}/${x}/${y}`;
          if (state.index.has(key)) visible.push(key);
        }
      }
      let drawn = 0, triangles = 0;
      const scale = volumeScale(zoom);
      state.lastScale = scale;

      // fetch missing tiles (bounded concurrency)
      let inflight = state.pending.size;
      for (const key of visible) {
        if (inflight >= 6) break;
        if (state.tiles.has(key)) continue;
        const [z, x, y] = key.split("/").map(Number);
        ensureTile(map, gl, z, x, y);
        inflight++;
      }

      gl.useProgram(state.program);
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LEQUAL);
      gl.depthMask(true);
      gl.disable(gl.CULL_FACE);
      gl.disable(gl.BLEND);

      const light = opts.light;
      const L = lightVector(light, map.transform.bearingInRadians || (map.getBearing() * DEG));
      const lc = hexRgb(light.color).map((v) => v / 255);
      const sky = opts.sky || { color: "#aec4e0", fill: 0.78 };
      const sc = hexRgb(sky.color).map((v) => v / 255);

      const base = args.modelViewProjectionMatrix;
      const worldSize = map.transform.worldSize;
      // the coast style's own roof cap, in metres
      const CAP = 0.25;

      for (const key of visible) {
        const tile = state.tiles.get(key);
        if (!tile) continue;
        const [z, x, y] = key.split("/").map(Number);
        const ox = x / 2 ** z, oy = y / 2 ** z;
        // modelViewProjectionMatrix expects world pixels in x/y and metres in z,
        // so the tile origin moves in world pixels and z is left alone.
        const s = new Float64Array([
          1, 0, 0, 0,
          0, 1, 0, 0,
          0, 0, 1, 0,
          worldSize * ox, worldSize * oy, 0, 1,
        ]);
        const m = mul4(base, s);
        gl.uniformMatrix4fv(state.loc.u_matrix, false, new Float32Array(m));
        gl.uniform1f(state.loc.u_worldSize, worldSize);
        gl.uniform1f(state.loc.u_scale, scale);
        gl.uniform1f(state.loc.u_cap, CAP);
        // the matrix's own z scale, so the normal's units match
        gl.uniform3f(state.loc.u_lightpos, L[0], L[1], L[2]);
        gl.uniform3f(state.loc.u_lightcolor, lc[0], lc[1], lc[2]);
        gl.uniform3f(state.loc.u_skycolor, sc[0], sc[1], sc[2]);
        gl.uniform1f(state.loc.u_intensity, light.intensity);
        gl.uniform1f(state.loc.u_skyfill, sky.fill);
        gl.uniform1f(state.loc.u_desat, opts.desat || 0);
        if (state.loc.u_roofScale) gl.uniform1f(state.loc.u_roofScale, state.roofScale);
        gl.uniform1f(state.loc.u_emissive, opts.emissive || 0);
        gl.uniform3f(state.loc.u_emissiveColor, ...hexRgb(opts.emissiveColor || "#ffd9b0").map((v) => v / 255));
        gl.uniform1f(state.loc.u_emissiveGain, opts.emissiveGain || 1.05);
        gl.uniform1f(state.loc.u_hideWalls, opts.hideWalls ? 1 : 0);
        gl.uniform1f(state.loc.u_normals, opts.debugNormals ? 1 : 0);
        gl.uniform1f(state.loc.u_values, opts.debugValues ? 1 : 0);
        if (state.loc.u_tileOrigin) gl.uniform2f(state.loc.u_tileOrigin, ox, oy);
        if (state.loc.u_material) {
          gl.uniform1f(state.loc.u_material, state.materialTex ? 1 : 0);
          gl.uniform1f(state.loc.u_materialStrength, state.material.strength);
          gl.activeTexture(gl.TEXTURE2);
          gl.bindTexture(gl.TEXTURE_2D, state.materialTex || state.materialFallback);
          gl.uniform1i(state.loc.u_materialTex, 2);
        }
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, state.ramp);
        gl.uniform1i(state.loc.u_roofRamp, 0);
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, state.wallRamp);
        gl.uniform1i(state.loc.u_wallRamp, 1);

        gl.bindBuffer(gl.ARRAY_BUFFER, tile.vbo);
        const stride = tile.stride;
        gl.enableVertexAttribArray(state.loc.a_xy);
        gl.vertexAttribPointer(state.loc.a_xy, 2, gl.FLOAT, false, stride, 0);
        gl.enableVertexAttribArray(state.loc.a_z);
        gl.vertexAttribPointer(state.loc.a_z, 1, gl.FLOAT, false, stride, 8);
        gl.enableVertexAttribArray(state.loc.a_eave);
        gl.vertexAttribPointer(state.loc.a_eave, 1, gl.FLOAT, false, stride, 12);
        gl.enableVertexAttribArray(state.loc.a_value);
        gl.vertexAttribPointer(state.loc.a_value, 1, gl.FLOAT, false, stride, 16);
        gl.enableVertexAttribArray(state.loc.a_wall);
        gl.vertexAttribPointer(state.loc.a_wall, 1, gl.FLOAT, false, stride, 20);
        gl.enableVertexAttribArray(state.loc.a_normal);
        gl.vertexAttribPointer(state.loc.a_normal, 3, gl.FLOAT, false, stride, 24);
        gl.drawArrays(gl.TRIANGLES, 0, tile.count);
        drawn++;
        triangles += tile.triangles;
      }
      state.stats.drawn = drawn;
      state.stats.draws = drawn;
      state.stats.triangles = triangles;
      state.stats.visible = visible.length;
      window.__roofmeshStats = state.stats;
      state.lightVec = L;
      state.mvp = args.modelViewProjectionMatrix;
      state.worldSize = worldSize;
      state.width = map.transform.width;
      state.height = map.transform.height;
    },

    /** Measure roof planes only: gable ends become walls, so the palette gate
     *  hides them instead of averaging a warm wall into a neutral roof. */
    setHideWalls(on) {
      opts.hideWalls = !!on;
      state.map.triggerRepaint();
    },

    /** The last frame's counters: a gate waits for visible>0 && drawn>0 before
     *  it measures, instead of photographing a tile that is still fetching. */
    getStats() {
      return { ...state.stats };
    },

    /** Colour each fragment by its own flat normal, so a gate can identify the
     *  triangle under a pixel (occlusion makes a centroid unreliable in town). */
    setDebugNormals(on) {
      opts.debugNormals = !!on;
      state.map.triggerRepaint();
    },

    /** Colour each fragment with the archive value and the wall flag it was drawn
     *  with, so a gate can prove a pixel is a wall of *this* value where two
     *  buildings' walls are coplanar and their normals are the same. */
    setDebugValues(on) {
      opts.debugValues = !!on;
      state.map.triggerRepaint();
    },

    /** Relight at runtime: the clock's sun or moon, same uniforms as the first frame. */
    setLight(light) {
      opts.light = { ...opts.light, ...light };
      state.map?.triggerRepaint();
    },

    /** The sky fill behind the sun term: cool at night, open blue by day. */
    setSky(sky) {
      opts.sky = { ...(opts.sky || {}), ...sky };
      state.map?.triggerRepaint();
    },

    /** Pull the roof ramp toward bone; 0 keeps the measured roof colour. */
    setDesat(value) {
      opts.desat = Number(value) || 0;
      state.map?.triggerRepaint();
    },

    /** The self-lit town floor: 1 at night, 0 by day. */
    setEmissive(value, color) {
      opts.emissive = Math.max(0, Math.min(1, Number(value) || 0));
      if (color) opts.emissiveColor = color;
      state.map?.triggerRepaint();
    },

    /** The light direction used by the frame just drawn, in world axes. */
    getLight() {
      return state.lightVec ? state.lightVec.slice() : null;
    },

    /** Diagnostics for the capture harness: whether the AI roof detail texture is in force. */
    getMaterial() {
      return { ...state.material, active: Boolean(state.materialTex) };
    },

    /** R10 material prototype: darken the neutral roof ramp without changing its hue. */
    setRoofScale(scale) {
      const next = Math.max(0.3, Math.min(1.5, Number(scale) || 1));
      if (Math.abs(next - state.roofScale) < 0.0005) return;
      state.roofScale = next;
      state.map?.triggerRepaint();
    },

    /** Project lon/lat/altitude to screen pixels with the frame's own matrix.
     *  Returns null for a point at or behind the near plane. */
    project(lon, lat, alt) {
      if (!state.mvp) return null;
      const wx = toMercX(lon) * state.worldSize;
      const wy = toMercY(lat) * state.worldSize;
      const wz = alt;
      const m = state.mvp;
      const cx = m[0] * wx + m[4] * wy + m[8] * wz + m[12];
      const cy = m[1] * wx + m[5] * wy + m[9] * wz + m[13];
      const cw = m[3] * wx + m[7] * wy + m[11] * wz + m[15];
      if (!(cw > 0)) return null;
      return [(cx / cw + 1) / 2 * state.width, (1 - cy / cw) / 2 * state.height];
    },

    /** project() without the near-plane rejection, and with w at [2]. */
    projectW(lon, lat, alt) {
      if (!state.mvp) return null;
      const wx = toMercX(lon) * state.worldSize;
      const wy = toMercY(lat) * state.worldSize;
      const wz = alt;
      const m = state.mvp;
      const cx = m[0] * wx + m[4] * wy + m[8] * wz + m[12];
      const cy = m[1] * wx + m[5] * wy + m[9] * wz + m[13];
      const cw = m[3] * wx + m[7] * wy + m[11] * wz + m[15];
      return [(cx / cw + 1) / 2 * state.width, (1 - cy / cw) / 2 * state.height, cw];
    },

    onRemove(map, gl) {
      state.disposed = true;
      for (const t of state.tiles.values()) {
        if (t) gl.deleteBuffer(t.vbo);
      }
      state.tiles.clear();
      if (state.ramp) gl.deleteTexture(state.ramp);
      if (state.wallRamp) gl.deleteTexture(state.wallRamp);
      if (state.materialTex) gl.deleteTexture(state.materialTex);
      if (state.materialFallback) gl.deleteTexture(state.materialFallback);
      if (state.program) gl.deleteProgram(state.program);
    },
  };
  return layer;
}
