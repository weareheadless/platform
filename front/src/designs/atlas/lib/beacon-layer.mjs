/**
 * The listing beacons: every home the workspace can open gets a thin stem with a small dim light
 * on its roof, drawn in the map canvas so it takes the tilt and the lens.
 *
 * Why a custom layer rather than a symbol layer with a generated icon — the expected shape of
 * this round. A symbol layer over the `listings` GeoJSON source is drawn once per source tile, so
 * at the close pose it costs four draws (measured: 440 → 444 with only its own layer added). This
 * layer draws every beacon in ONE batched draw call: a six-vertex quad per home, a screen-space
 * fragment that paints the stem and the light, and one `drawArrays` for the frame. It costs +1
 * draw, which is the round's budget, and it is the same approach the canopy and the shadows take.
 *
 * Geometry is screen space, anchored by `map.project()` each frame: the stem runs from the roof
 * upward `stem` CSS px, the light sits at its top with a soft halo. It scales with zoom exactly
 * as a symbol icon would. Past the canvas edges a beacon is culled on the CPU. The revealed
 * home's beacon is not drawn — its DOM lantern stands there instead.
 *
 * The layer is inserted before the lens composite (`atlas-miniature`), so the beacons are part of
 * the frame the lens samples: they are soft in the foreground and crisp through the focus, like
 * the roofs they stand on. It is added only on the workspace with the reveal on.
 *
 * No data, no fetch, no rAF: the points are the catalogue's own coordinates, handed in once.
 */

const VERT = `#version 300 es
in vec2 a_clip;   // clip space
in vec2 a_uv;     // CSS px from the light's centre, +y down
out vec2 v_uv;
void main() {
  v_uv = a_uv;
  gl_Position = vec4(a_clip, 0.0, 1.0);
}`;

const FRAG = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform float u_stemLen;  // CSS px, roof to light
uniform float u_stemW;    // half-width, CSS px
uniform float u_bulbR;    // light radius, CSS px
uniform float u_haloR;    // halo radius, CSS px
uniform vec3 u_color;
out vec4 fragColor;
void main() {
  float r = length(v_uv);
  // The light: a hot core inside a short halo.
  float bulb = 1.0 - smoothstep(u_bulbR * 0.5, u_bulbR * 1.45, r);
  float halo = (1.0 - smoothstep(u_bulbR, u_haloR, r)) * 0.3;
  // The stem: from under the light down to the roof, dimmer at its foot, so a lamp on the
  // building reads rather than a line drawn over it.
  float stem = 0.0;
  float along = v_uv.y - u_bulbR * 0.45;
  if (along > 0.0 && along < u_stemLen && abs(v_uv.x) < u_stemW) {
    stem = 0.3 + 0.62 * (1.0 - along / u_stemLen);
  }
  float a = clamp(max(bulb, max(halo, stem)), 0.0, 1.0);
  if (a < 0.004) discard;
  vec3 col = mix(u_color, vec3(1.0, 0.985, 0.93), bulb);
  fragColor = vec4(col, a);
}`;

/** The icon scale for a zoom: the same stops a symbol icon would use. */
export function beaconScale(zoom) {
	const stops = [
		[13.4, 0.62],
		[16.3, 0.85],
		[18, 0.95],
	];
	if (zoom <= stops[0][0]) return 0;
	if (zoom <= 16.3) return stops[0][1] + ((stops[1][1] - stops[0][1]) * (zoom - 13.4)) / (16.3 - 13.4);
	if (zoom >= 18) return stops[2][1];
	return stops[1][1] + ((stops[2][1] - stops[1][1]) * (zoom - 16.3)) / (18 - 16.3);
}

/** The beacon's own numbers at a zoom, in CSS px. Shared with the hit test. */
export function beaconMetrics(zoom) {
	const s = beaconScale(zoom);
	if (s <= 0) return null;
	return { scale: s, stem: 20 * s, stemW: 0.75 * s + 0.15, bulb: 1.6 * s, halo: 6.5 * s };
}

function compile(gl, type, src) {
	const sh = gl.createShader(type);
	gl.shaderSource(sh, src);
	gl.compileShader(sh);
	if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh));
	return sh;
}

function hexRgb(hex) {
	const n = parseInt(String(hex ?? "#ffffff").slice(1), 16);
	return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

export function createBeaconLayer(options) {
	const opts = Object.assign({ id: "atlas-beacon", color: "#ffe2ae", minZoom: 13.4, enabled: () => true, revealed: () => null, points: () => [] }, options || {});
	const state = { map: null, program: null, loc: {}, buffer: null, cap: 0, color: hexRgb(opts.color), stats: { frames: 0, draws: 0, beacons: 0, failures: 0 } };

	const layer = {
		id: opts.id,
		type: "custom",
		renderingMode: "2d",

		onAdd(map, gl) {
			state.map = map;
			const program = gl.createProgram();
			gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERT));
			gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, FRAG));
			gl.linkProgram(program);
			if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
			state.program = program;
			state.loc = {
				a_clip: gl.getAttribLocation(program, "a_clip"),
				a_uv: gl.getAttribLocation(program, "a_uv"),
				u_stemLen: gl.getUniformLocation(program, "u_stemLen"),
				u_stemW: gl.getUniformLocation(program, "u_stemW"),
				u_bulbR: gl.getUniformLocation(program, "u_bulbR"),
				u_haloR: gl.getUniformLocation(program, "u_haloR"),
				u_color: gl.getUniformLocation(program, "u_color"),
			};
			state.buffer = gl.createBuffer();
		},

		render(gl) {
			if (!state.program) return;
			if (!opts.enabled()) return;
			const map = state.map;
			const metrics = beaconMetrics(map.getZoom());
			if (!metrics) return;
			const width = gl.drawingBufferWidth;
			const height = gl.drawingBufferHeight;
			if (!width || !height) return;
			const canvas = map.getCanvas();
			const cssW = Math.max(1, canvas.clientWidth);
			const cssH = Math.max(1, canvas.clientHeight);
			const revealed = opts.revealed();
			const rows = [];
			for (const point of opts.points()) {
				if (!point || point.slug === revealed) continue;
				const at = map.project([point.lng, point.lat]);
				if (at.x < -40 || at.x > cssW + 40 || at.y < -60 || at.y > cssH + 60) continue;
				rows.push(at);
			}
			state.stats.beacons = rows.length;
			if (!rows.length) {
				state.stats.frames++;
				return;
			}
			const data = new Float32Array(rows.length * 6 * 4);
			let k = 0;
			for (const at of rows) {
				const left = at.x - metrics.halo;
				const right = at.x + metrics.halo;
				const top = at.y - metrics.stem - metrics.halo;
				const bottom = at.y + 2;
				const cx = at.x;
				const cy = at.y - metrics.stem;
				const clipX = (x) => (x / cssW) * 2 - 1;
				const clipY = (y) => 1 - (y / cssH) * 2;
				const quad = [
					[left, top],
					[right, top],
					[left, bottom],
					[left, bottom],
					[right, top],
					[right, bottom],
				];
				for (const [x, y] of quad) {
					data[k++] = clipX(x);
					data[k++] = clipY(y);
					data[k++] = x - cx;
					data[k++] = y - cy;
				}
			}
			gl.useProgram(state.program);
			gl.bindBuffer(gl.ARRAY_BUFFER, state.buffer);
			if (data.byteLength > state.cap) {
				state.cap = data.byteLength * 2;
				gl.bufferData(gl.ARRAY_BUFFER, state.cap, gl.DYNAMIC_DRAW);
			}
			gl.bufferSubData(gl.ARRAY_BUFFER, 0, data);
			const L = state.loc;
			gl.enableVertexAttribArray(L.a_clip);
			gl.vertexAttribPointer(L.a_clip, 2, gl.FLOAT, false, 16, 0);
			gl.enableVertexAttribArray(L.a_uv);
			gl.vertexAttribPointer(L.a_uv, 2, gl.FLOAT, false, 16, 8);
			gl.uniform1f(L.u_stemLen, metrics.stem);
			gl.uniform1f(L.u_stemW, metrics.stemW);
			gl.uniform1f(L.u_bulbR, metrics.bulb);
			gl.uniform1f(L.u_haloR, metrics.halo);
			gl.uniform3f(L.u_color, state.color[0], state.color[1], state.color[2]);
			gl.viewport(0, 0, width, height);
			gl.enable(gl.BLEND);
			gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
			gl.disable(gl.DEPTH_TEST);
			gl.depthMask(false);
			gl.disable(gl.CULL_FACE);
			gl.drawArrays(gl.TRIANGLES, 0, rows.length * 6);
			gl.disableVertexAttribArray(L.a_clip);
			gl.disableVertexAttribArray(L.a_uv);
			// The contract the next layer expects.
			gl.disable(gl.BLEND);
			gl.enable(gl.DEPTH_TEST);
			gl.depthMask(true);
			state.stats.frames++;
			state.stats.draws++;
		},

		getStats() {
			return { ...state.stats };
		},

		onRemove(map, gl) {
			if (state.buffer) gl.deleteBuffer(state.buffer);
			if (state.program) gl.deleteProgram(state.program);
			state.buffer = null;
			state.program = null;
		},
	};
	return layer;
}
