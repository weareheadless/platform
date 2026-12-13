/**
 * The town's real cast shadows, as one MapLibre custom layer of swept ground polygons.
 *
 * Data: `shadows.bin` + `shadows.index.json` (`docs/atlas-shadows.md`). One convex hull per
 * merged building-footprint part on the z16 grid, in tile-local units (extent 2048, 0.2985821
 * Mercator m per unit, 0.2802 real m at this latitude), `h` in half-metres. The layer reads the
 * index once, then range-requests only the visible tiles and only the byte prefix it draws:
 * records are sorted by volume, so a prefix cut keeps the tall buildings' long shadows and drops
 * the small ones, at a record boundary.
 *
 * Geometry: the shadow of a hull is the sweep of that hull along the live sun — `h / tan(elev)`
 * long, away from the sun's azimuth. For a convex footprint that swept region is exactly the
 * convex hull of the footprint and its offset copy, so each record becomes one flat polygon at
 * `SHADOW_HEIGHT` above the ground: one blended draw for every visible tile, no depth writes.
 *
 * The hull *topology* depends only on the sun's azimuth, so it is cached per tile and rebuilt
 * only when the sun turns; the elevation scales each record's offset at emit time. A camera move
 * therefore re-emits vertices, it does not re-hull 12,000 footprints.
 *
 * Sun: `setSun(azimuthDeg, elevationDeg)` from the map's one celestial light. At or below 2°
 * nothing is drawn or fetched (the sweep would be hundreds of metres of haze, and the clock's
 * alpha is already 0 at night).
 *
 * Colour: from the clock only — `clock.shadow` is a colour and an alpha per keyframe; there is
 * no art value in this file.
 *
 * Placement: immediately before `buildings-wall`, above the ground, the classified raster, the
 * canopy and the footprints, so a wall occludes a shadow behind it and a near volume over a far
 * shadow.
 *
 * Idle: no rAF, no timer. A repaint is requested only when the index or a range lands; a settled
 * map stays at 0 renders.
 *
 * Zoom: below `MIN_SHADOW_ZOOM` the footprints are sub-pixel and nothing is drawn or fetched;
 * 13.4 → 14.2 fades in under the growing volumes, which is where the map's own volumes start.
 *
 * Fail-soft: a 404 (index or container) draws nothing, logs one warning and never throws.
 */

const EARTH_C = 40075016.68557849;
const DEG = Math.PI / 180;
const Z = 16;
const TILE_N = 1 << Z;
const EXTENT = 2048;
const UNIT_M = 0.29858214173896974;
// Flat on the ground, a hand above the ground plane's own z: high enough to win the depth test
// against the ground fill and the classified raster, low enough to stay under every wall.
const SHADOW_HEIGHT = 0.22;
// A 3° sun is a 19 h shadow; past 900 units (269 m) it is a band across the town, not a building.
const MAX_SWEEP = 900;
export const MIN_SHADOW_ZOOM = 13.4;
const FULL_ZOOM = 14.2;

/** The byte prefix of a tile at this zoom: full records up close, 60 % at the area view. */
export function shadowPrefixFraction(zoom) {
	if (zoom >= 15.6) return 1;
	if (zoom <= 14.5) return 0.6;
	return 0.6 + (0.4 * (zoom - 14.5)) / 1.1;
}

/** The frame-wide ceiling for `shadows.bin` ranges: 250 KB close, 400 KB at the area view. */
export function shadowByteBudget(zoom) {
	return zoom >= 15.8 ? 250000 : 400000;
}

/** Fade under the volumes: 0 at their floor, full by 14.2. */
export function shadowFade(zoom) {
	if (zoom <= MIN_SHADOW_ZOOM) return 0;
	if (zoom >= FULL_ZOOM) return 1;
	const t = (zoom - MIN_SHADOW_ZOOM) / (FULL_ZOOM - MIN_SHADOW_ZOOM);
	return t * t * (3 - 2 * t);
}

function hexRgb(hex) {
	const n = parseInt(String(hex ?? "#000000").slice(1), 16);
	return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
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

/** The six frustum planes of the frame's own matrix, in world axes (mercator px x/y, metres z).
 *  The same extraction the canopy uses: exact, so a tile behind the camera is rejected. */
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

export function boxInFrustum(planes, x0, y0, z0, x1, y1, z1) {
	for (const [a, b, c, d] of planes) {
		const px = a >= 0 ? x1 : x0;
		const py = b >= 0 ? y1 : y0;
		const pz = c >= 0 ? z1 : z0;
		if (a * px + b * py + c * pz + d < 0) return false;
	}
	return true;
}

/* ---- the swept hull --------------------------------------------------------------------- */

const MAX_POINTS = 255;
const scratchX = new Float64Array(2 * MAX_POINTS);
const scratchY = new Float64Array(2 * MAX_POINTS);
const order = new Int32Array(2 * MAX_POINTS);
const stack = new Int32Array(2 * MAX_POINTS);

/**
 * The convex hull of a footprint and its translated copy, as point indices into the 2n set
 * (`i < n` is the footprint, `i >= n` is the copy at +1 unit of the given direction). Only the
 * direction matters here; the length is applied per record when a frame is emitted. Returns the
 * number of hull vertices written to `out`.
 */
export function sweptHull(vx, vy, vBase, n, dx, dy, out) {
	const m = 2 * n;
	for (let i = 0; i < n; i++) {
		const x = vx[vBase + i];
		const y = vy[vBase + i];
		scratchX[i] = x;
		scratchY[i] = y;
		scratchX[n + i] = x + dx;
		scratchY[n + i] = y + dy;
	}
	// A merged footprint is a quad to an octagon in practice, so an insertion sort beats a
	// comparator call; a pathological 255-gon takes the typed-array sort instead.
	for (let i = 0; i < m; i++) order[i] = i;
	if (m > 96) {
		order.subarray(0, m).sort((a, b) => scratchX[a] - scratchX[b] || scratchY[a] - scratchY[b]);
	} else {
		for (let i = 1; i < m; i++) {
			const v = order[i];
			const x = scratchX[v];
			const y = scratchY[v];
			let j = i - 1;
			while (j >= 0) {
				const u = order[j];
				const ux = scratchX[u];
				if (ux < x || (ux === x && scratchY[u] <= y)) break;
				order[j + 1] = u;
				j -= 1;
			}
			order[j + 1] = v;
		}
	}
	// Turn of (last, new) around the second-to-last point on the stack, as a 2D cross product.
	const turn = (i, j, x, y) => {
		const ox = scratchX[stack[i]];
		const oy = scratchY[stack[i]];
		return (scratchX[stack[j]] - ox) * (y - oy) - (scratchY[stack[j]] - oy) * (x - ox);
	};
	let k = 0;
	for (let i = 0; i < m; i++) {
		const v = order[i];
		const x = scratchX[v];
		const y = scratchY[v];
		while (k >= 2 && turn(k - 2, k - 1, x, y) <= 0) k -= 1;
		stack[k] = v;
		k += 1;
	}
	const lower = k + 1;
	for (let i = m - 2; i >= 0; i--) {
		const v = order[i];
		const x = scratchX[v];
		const y = scratchY[v];
		while (k >= lower && turn(k - 2, k - 1, x, y) <= 0) k -= 1;
		stack[k] = v;
		k += 1;
	}
	const length = Math.max(0, k - 1); // the last point repeats the first
	for (let i = 0; i < length; i++) out[i] = stack[i];
	return length;
}

/* ---- the shaders ------------------------------------------------------------------------ */
const VERT = `#version 300 es
precision highp float;

in vec2 a_xy;              // z16 tile units, relative to the frame's base tile
uniform mat4 u_matrix;     // mvp * translate(base tile origin in world px)
uniform float u_pxPerUnit; // world px per z16 tile unit
uniform float u_height;    // metres above the ground plane

void main() {
  vec2 worldPx = a_xy * u_pxPerUnit;
  gl_Position = u_matrix * vec4(worldPx, u_height, 1.0);
  // The ground fill is coplanar in depth for all practical purposes; a shadow a hand above it
  // still z-fights the classified raster without a nudge toward the camera.
  gl_Position.z -= 0.00010 * gl_Position.w;
}`;

const FRAG = `#version 300 es
precision highp float;

uniform vec3 u_color;
uniform float u_alpha;
out vec4 fragColor;

void main() {
  if (u_alpha < 0.002) discard;
  fragColor = vec4(u_color, u_alpha);
}`;

export function createShadowLayer(options) {
	const opts = Object.assign({
		id: "atlas-shadows",
		binUrl: "/atlas-map/14cb526d9801/shadows.bin",
		indexUrl: "/atlas-map/14cb526d9801/shadows.index.json",
		palette: { color: "#242220", alpha: 0 },
		fetchImpl: (u, o) => fetch(u, o),
		onReady: null,
	}, options || {});

	const state = {
		index: null,
		failed: false,
		ready: false,
		tiles: new Map(),      // "x/y" -> { entry, bytes, have, records, hull, hullStart, hullDir }
		pending: new Map(),    // "x/y" -> { controller, target }
		lost: new Set(),
		program: null,
		loc: {},
		vao: null,
		buffer: null,
		bufferCapacity: 0,
		arr: new Float32Array(0),
		signature: "",
		vertexCount: 0,
		sun: null,             // { azimuth, elevation } as set by the clock
		disposed: false,
		stats: {
			visible: 0,
			tiles: 0,
			records: 0,
			triangles: 0,
			draws: 0,
			fetched: 0,
			pending: 0,
			bytes: 0,
			indexBytes: 0,
			requestedBytes: 0,
			failures: 0,
			zoom: 0,
			elevation: null,
			azimuth: null,
		},
		mvp: null,
		worldSize: 0,
		width: 0,
		height: 0,
		pxPerUnit: 0,
	};

	const toMercX = (lon) => (180 + lon) / 360;
	const toMercY = (lat) => (180 - (180 / Math.PI) * Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360))) / 360;
	const tileLat = (y) => Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 0.5)) / TILE_N))) / DEG;

	async function loadIndex() {
		try {
			const res = await opts.fetchImpl(opts.indexUrl, {});
			if (!res.ok) throw new Error(`index ${res.status}`);
			const text = await res.text();
			state.stats.indexBytes = text.length;
			const json = JSON.parse(text);
			if (!json || !Array.isArray(json.tiles) || !json.format) throw new Error("bad index format");
			const map = new Map();
			for (const row of json.tiles) {
				if (!Array.isArray(row) || row.length < 6) continue;
				const [tx, ty, o, b, n, hmax] = row;
				if (!b || !n) continue;
				map.set(`${tx}/${ty}`, { x: tx, y: ty, o, b, n, hmax });
			}
			state.index = map;
			state.map?.triggerRepaint();
		} catch (error) {
			state.failed = true;
			// One warning, then the map is exactly the map without this layer.
			console.warn("[atlas] building shadows unavailable", String(error).slice(0, 120));
			state.map?.triggerRepaint();
		}
	}

	function abortPending(key) {
		const pending = state.pending.get(key);
		if (!pending) return;
		pending.controller.abort();
		state.pending.delete(key);
	}

	/** Parse a tile prefix into flat vertex arrays. A prefix may cut a record in half; the tail
	 *  is dropped, which is the published "a byte prefix cut lands on a record boundary" rule. */
	function decode(bytes) {
		let recCount = 0;
		let vertCount = 0;
		for (let o = 0; o + 2 <= bytes.length; ) {
			const n = bytes[o + 1];
			if (n < 3 || o + 2 + 4 * n > bytes.length) break;
			recCount += 1;
			vertCount += n;
			o += 2 + 4 * n;
		}
		if (!recCount) {
			return { vx: new Float32Array(0), vy: new Float32Array(0), recStart: new Int32Array(1), recH: new Uint8Array(0), recCount: 0 };
		}
		const vx = new Float32Array(vertCount);
		const vy = new Float32Array(vertCount);
		const recStart = new Int32Array(recCount + 1);
		const recH = new Uint8Array(recCount);
		let r = 0;
		let v = 0;
		let o = 0;
		while (r < recCount) {
			const h = bytes[o];
			const n = bytes[o + 1];
			recH[r] = h;
			recStart[r] = v;
			let p = o + 2;
			for (let i = 0; i < n; i++) {
				vx[v] = bytes[p] | (bytes[p + 1] << 8);
				vy[v] = bytes[p + 2] | (bytes[p + 3] << 8);
				p += 4;
				v += 1;
			}
			r += 1;
			o = p;
		}
		recStart[recCount] = v;
		return { vx, vy, recStart, recH, recCount };
	}

	function fetchPrefix(map, key, target) {
		const entry = state.index.get(key);
		if (!entry || target <= 0) return;
		if (state.pending.has(key)) return;
		let tile = state.tiles.get(key);
		if (!tile) {
			tile = { entry, bytes: new Uint8Array(0), have: 0, records: null, hull: null, hullStart: null, hullDir: "" };
			state.tiles.set(key, tile);
		}
		if (tile.have >= target) return;
		const controller = new AbortController();
		state.pending.set(key, { controller, target });
		const start = entry.o + tile.have;
		const end = entry.o + Math.min(entry.b, target); // exclusive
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
				const capacity = Math.min(entry.b, Math.max(target, tile.have));
				if (tile.bytes.byteLength < capacity) {
					const grown = new Uint8Array(capacity);
					grown.set(tile.bytes.subarray(0, tile.have));
					tile.bytes = grown;
				}
				tile.bytes.set(chunk.subarray(0, need), tile.have);
				tile.have = Math.min(entry.b, Math.max(target, tile.have));
				tile.records = decode(tile.bytes.subarray(0, tile.have));
				tile.hull = null;
				tile.hullStart = null;
				tile.hullDir = "";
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
				if (state.stats.failures === 1) console.warn("[atlas] building shadow tile failed", key, String(error).slice(0, 100));
			} finally {
				state.pending.delete(key);
				if (!state.disposed) map.triggerRepaint();
			}
		})();
	}

	/** Visible z16 tiles: the frame's own frustum, with the tile's tallest hull as its z extent. */
	function visibleTiles(worldSize, planes) {
		const out = [];
		const step = worldSize / TILE_N;
		const pad = Math.max(2, step * 0.02);
		for (const [key, entry] of state.index) {
			if (!boxInFrustum(planes, entry.x * step - pad, entry.y * step - pad, 0, (entry.x + 1) * step + pad, (entry.y + 1) * step + pad, Math.max(4, entry.hmax * 0.5))) continue;
			out.push(key);
		}
		out.sort();
		return out;
	}

	/** How much of a tile is on screen, so the byte budget follows the camera: the near town
	 *  gets its full prefix, a far sliver — or a tile past the horizon — gets nothing. */
	function tileScreenArea(map, entry) {
		const width = map.transform.width;
		const height = map.transform.height;
		let minX = Infinity;
		let minY = Infinity;
		let maxX = -Infinity;
		let maxY = -Infinity;
		for (const [dx, dy] of [[0, 0], [1, 0], [1, 1], [0, 1]]) {
			const x = entry.x + dx;
			const y = entry.y + dy;
			const lon = (x / TILE_N) * 360 - 180;
			const lat = Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / TILE_N))) / DEG;
			const p = map.project([lon, lat]);
			if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return 0;
			minX = Math.min(minX, p.x);
			minY = Math.min(minY, p.y);
			maxX = Math.max(maxX, p.x);
			maxY = Math.max(maxY, p.y);
		}
		return Math.max(0, Math.min(width, maxX) - Math.max(0, minX)) * Math.max(0, Math.min(height, maxY) - Math.max(0, minY));
	}

	/**
	 * Split one frame-wide byte budget between the visible tiles by screen area, then cut each
	 * tile to its own LOD prefix. A tile that cannot use its share hands it back, so the near
	 * town is full and the far edge is a short prefix, never a uniform sprinkle of nothing.
	 */
	function allocate(map, keys, zoom) {
		const fraction = shadowPrefixFraction(zoom);
		const budget = shadowByteBudget(zoom);
		const targets = new Map();
		const caps = new Map();
		const weights = new Map();
		let weightSum = 0;
		for (const key of keys) {
			const entry = state.index.get(key);
			const area = tileScreenArea(map, entry);
			const w = area < 40 ? 0 : area;
			weights.set(key, w);
			weightSum += w;
			caps.set(key, Math.max(0, Math.ceil(entry.b * fraction)));
		}
		if (!weightSum) return { targets, fraction };
		let remaining = budget;
		let active = keys.filter((key) => weights.get(key) > 0);
		while (active.length && remaining > 0) {
			let wsum = 0;
			for (const key of active) wsum += weights.get(key);
			if (!wsum) break;
			const next = [];
			let capped = 0;
			for (const key of active) {
				const share = (remaining * weights.get(key)) / wsum;
				if (share > caps.get(key)) {
					targets.set(key, caps.get(key));
					remaining -= caps.get(key);
					capped += 1;
				} else {
					next.push(key);
				}
			}
			if (!capped) {
				for (const key of next) targets.set(key, Math.floor((remaining * weights.get(key)) / wsum));
				break;
			}
			active = next;
		}
		for (const key of [...targets.keys()]) {
			if (targets.get(key) < 8) targets.delete(key);
		}
		return { targets, fraction };
	}

	function ensureBuffer(gl, vertices) {
		const floats = vertices * 2;
		if (state.arr.length < floats) {
			state.arr = new Float32Array(Math.max(floats, Math.ceil(state.arr.length * 1.5), 8192));
		}
		if (!state.buffer) state.buffer = gl.createBuffer();
		gl.bindBuffer(gl.ARRAY_BUFFER, state.buffer);
		const need = state.arr.length * 4;
		if (state.bufferCapacity < need) {
			gl.bufferData(gl.ARRAY_BUFFER, need, gl.DYNAMIC_DRAW);
			state.bufferCapacity = need;
		}
		return state.arr;
	}

	/** Build the frame's triangles: every visible record's swept hull, in one buffer. The hull is
	 *  cached per tile and per sun azimuth; only the per-record offset length changes with the
	 *  elevation, so a moving camera re-emits vertices rather than re-hulling the town. */
	function buildGeometry(gl, keys, targets, baseKey, sx, sy, sweepTerm, dirKey) {
		const baseEntry = state.index.get(baseKey);
		let hulls = 0;
		let vertices = 0;
		for (const key of keys) {
			const tile = state.tiles.get(key);
			const want = targets.get(key) || 0;
			if (!tile || !tile.records || !want) continue;
			const records = tile.records;
			if (!records.recCount) continue;
			if (tile.hullDir !== dirKey) {
				const hullStart = new Int32Array(records.recCount + 1);
				const hull = new Int32Array(Math.max(4, records.recStart[records.recCount] * 2));
				let used = 0;
				for (let r = 0; r < records.recCount; r++) {
					hullStart[r] = used;
					const n = records.recStart[r + 1] - records.recStart[r];
					used += sweptHull(records.vx, records.vy, records.recStart[r], n, sx, sy, hull.subarray(used));
				}
				hullStart[records.recCount] = used;
				tile.hull = hull;
				tile.hullStart = hullStart;
				tile.hullDir = dirKey;
			}
			const hullStart = tile.hullStart;
			for (let r = 0; r < records.recCount; r++) {
				const length = hullStart[r + 1] - hullStart[r];
				if (length >= 3) {
					hulls += 1;
					vertices += length;
				}
			}
		}
		state.stats.records = hulls;
		state.vertexCount = vertices;
		state.stats.triangles = Math.max(0, vertices - 2 * hulls);
		if (!vertices) return 0;

		const arr = ensureBuffer(gl, vertices);
		let w = 0;
		const baseX = baseEntry.x;
		const baseY = baseEntry.y;
		for (const key of keys) {
			const tile = state.tiles.get(key);
			const want = targets.get(key) || 0;
			if (!tile || !tile.records || !tile.hull || !want) continue;
			const records = tile.records;
			const entry = tile.entry;
			const originX = (entry.x - baseX) * EXTENT;
			const originY = (entry.y - baseY) * EXTENT;
			const hull = tile.hull;
			const hullStart = tile.hullStart;
			for (let r = 0; r < records.recCount; r++) {
				const from = hullStart[r];
				const to = hullStart[r + 1];
				if (to - from < 3) continue;
				const vBase = records.recStart[r];
				const n = records.recStart[r + 1] - vBase;
				const sweep = Math.min(MAX_SWEEP, records.recH[r] * 0.5 * sweepTerm);
				const ox = sx * sweep;
				const oy = sy * sweep;
				for (let i = from; i < to; i++) {
					const idx = hull[i];
					if (idx < n) {
						arr[w] = originX + records.vx[vBase + idx];
						arr[w + 1] = originY + records.vy[vBase + idx];
					} else {
						arr[w] = originX + records.vx[vBase + idx - n] + ox;
						arr[w + 1] = originY + records.vy[vBase + idx - n] + oy;
					}
					w += 2;
				}
			}
		}
		gl.bindBuffer(gl.ARRAY_BUFFER, state.buffer);
		gl.bufferSubData(gl.ARRAY_BUFFER, 0, arr.subarray(0, w));
		state.vertexCount = w / 2;
		return state.vertexCount;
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
			const loc = { a_xy: gl.getAttribLocation(prog, "a_xy") };
			for (const name of ["u_matrix", "u_pxPerUnit", "u_height", "u_color", "u_alpha"]) {
				loc[name] = gl.getUniformLocation(prog, name);
			}
			state.loc = loc;
			state.buffer = gl.createBuffer();
			const vao = gl.createVertexArray();
			gl.bindVertexArray(vao);
			gl.bindBuffer(gl.ARRAY_BUFFER, state.buffer);
			gl.bufferData(gl.ARRAY_BUFFER, 8192, gl.DYNAMIC_DRAW);
			state.bufferCapacity = 8192;
			gl.enableVertexAttribArray(loc.a_xy);
			gl.vertexAttribPointer(loc.a_xy, 2, gl.FLOAT, false, 8, 0);
			gl.bindVertexArray(null);
			state.vao = vao;
			loadIndex();
		},

		render(gl, args) {
			const map = state.map;
			const zoom = map.getZoom();
			const zero = () => {
				state.stats.visible = 0;
				state.stats.tiles = 0;
				state.stats.records = 0;
				state.stats.triangles = 0;
				state.stats.draws = 0;
				state.stats.pending = 0;
				state.stats.requestedBytes = 0;
				state.stats.zoom = +zoom.toFixed(3);
				state.vertexCount = 0;
				state.signature = "";
				return state.stats;
			};
			if (!state.index || !state.program || state.failed) return zero();
			if (typeof opts.enabled === "function" && !opts.enabled()) {
				for (const key of [...state.pending.keys()]) abortPending(key);
				return zero();
			}
			const fade = shadowFade(zoom);
			const alpha = Number(opts.palette?.alpha) || 0;
			state.stats.zoom = +zoom.toFixed(3);
			state.stats.elevation = state.sun ? +state.sun.elevation.toFixed(2) : null;
			state.stats.azimuth = state.sun ? +state.sun.azimuth.toFixed(2) : null;
			if (!state.sun || fade <= 0.002 || alpha <= 0.002 || state.sun.elevation <= 2) {
				// No clock, no sun, night, or the volume-less coast: fetch nothing, draw nothing.
				for (const key of [...state.pending.keys()]) abortPending(key);
				return zero();
			}

			const base = args.modelViewProjectionMatrix;
			const worldSize = map.transform.worldSize;
			const planes = frustumPlanes(base);
			const keys = visibleTiles(worldSize, planes);
			state.stats.visible = keys.length;
			const { targets } = allocate(map, keys, zoom);
			let requestedBytes = 0;
			for (const bytes of targets.values()) requestedBytes += bytes;
			state.stats.requestedBytes = requestedBytes;

			const inView = new Set(keys);
			for (const key of [...state.pending.keys()]) {
				if (!inView.has(key)) abortPending(key);
			}
			let inflight = state.pending.size;
			for (const [key, want] of targets) {
				if (inflight >= 6) break;
				if (state.lost.has(key)) continue;
				const tile = state.tiles.get(key);
				if (tile && tile.have >= want) continue;
				fetchPrefix(map, key, want);
				inflight += 1;
			}

			const baseKey = keys[0];
			const az = state.sun.azimuth;
			const el = state.sun.elevation;
			// Away from the sun in tile units (x east, y south), and the sweep in tile units per
			// metre of height: h / tan(elevation) ground metres, over the unit's Mercator metres
			// with the latitude correction.
			const radians = az * DEG;
			const sx = -Math.sin(radians);
			const sy = Math.cos(radians);
			const dirKey = `${Math.round(az * 4) / 4}`;
			const centre = map.getCenter();
			const cameraKey = `${zoom.toFixed(3)}|${centre.lng.toFixed(5)}|${centre.lat.toFixed(5)}|${map.getPitch().toFixed(1)}|${map.getBearing().toFixed(1)}`;
			const signature = baseKey
				? `${baseKey}|${cameraKey}|${dirKey}|${el.toFixed(2)}|${keys.map((k) => `${k}:${targets.get(k) || 0}:${Math.min(state.tiles.get(k)?.have ?? 0, targets.get(k) || 0)}`).join(",")}`
				: "";
			let drawn = 0;
			if (baseKey && signature !== state.signature) {
				state.signature = signature;
				const lat = tileLat(state.index.get(baseKey).y);
				const sweepTerm = 1 / (Math.tan(Math.max(2, el) * DEG) * UNIT_M * Math.cos(lat * DEG));
				state.pxPerUnit = worldSize / (EXTENT * TILE_N);
				buildGeometry(gl, keys, targets, baseKey, sx, sy, sweepTerm, dirKey);
			}

			const live = state.vertexCount;
			if (live >= 3 && baseKey) {
				const baseEntry = state.index.get(baseKey);
				const ox = (baseEntry.x / TILE_N) * worldSize;
				const oy = (baseEntry.y / TILE_N) * worldSize;
				const m = mul4(base, new Float64Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, ox, oy, 0, 1]));
				const c = hexRgb(opts.palette.color);
				gl.useProgram(state.program);
				gl.enable(gl.DEPTH_TEST);
				gl.depthFunc(gl.LEQUAL);
				gl.depthMask(false);
				gl.disable(gl.CULL_FACE);
				gl.enable(gl.BLEND);
				gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
				gl.uniformMatrix4fv(state.loc.u_matrix, false, new Float32Array(m));
				gl.uniform1f(state.loc.u_pxPerUnit, state.pxPerUnit);
				gl.uniform1f(state.loc.u_height, SHADOW_HEIGHT);
				gl.uniform3f(state.loc.u_color, c[0], c[1], c[2]);
				gl.uniform1f(state.loc.u_alpha, alpha * fade);
				gl.bindVertexArray(state.vao);
				gl.bindBuffer(gl.ARRAY_BUFFER, state.buffer);
				gl.vertexAttribPointer(state.loc.a_xy, 2, gl.FLOAT, false, 8, 0);
				gl.drawArrays(gl.TRIANGLES, 0, live);
				gl.bindVertexArray(null);
				gl.disable(gl.BLEND);
				gl.depthMask(true);
				drawn = 1;
			}
			state.stats.tiles = keys.filter((key) => (state.tiles.get(key)?.have ?? 0) > 0 && (targets.get(key) || 0) > 0).length;
			state.stats.draws = drawn;
			state.stats.pending = state.pending.size;
			state.mvp = base;
			state.worldSize = worldSize;
			state.width = map.transform.width;
			state.height = map.transform.height;
			return state.stats;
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

		/** The clock's one light, in degrees: azimuth clockwise from north, elevation above the
		 *  horizon. At or below 2° the layer draws nothing. */
		setSun(azimuth, elevation) {
			const az = Number(azimuth);
			const el = Number(elevation);
			if (!Number.isFinite(az) || !Number.isFinite(el)) return;
			if (state.sun && Math.abs(state.sun.azimuth - az) < 0.01 && Math.abs(state.sun.elevation - el) < 0.01) return;
			state.sun = { azimuth: az, elevation: el };
			state.signature = "";
			state.map?.triggerRepaint();
		},

		/** The clock's shadow group: colour and alpha, never a value from this file. */
		setPalette(palette) {
			opts.palette = { ...opts.palette, ...palette };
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
			if (state.buffer) gl.deleteBuffer(state.buffer);
			if (state.vao) gl.deleteVertexArray(state.vao);
			if (state.program) gl.deleteProgram(state.program);
		},
	};
	return layer;
}
