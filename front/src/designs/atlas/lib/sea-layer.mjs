/**
 * First-light sea, as one MapLibre custom layer.
 *
 * The classified ground is a flat turquoise band because it is one `fill-color`. This layer
 * treats the water pixels the frame already painted: it copies the default framebuffer, finds
 * the sea by its own colour (blue-green, unlike the sky, the roofs and the jungle), and writes
 * a depth ramp, a warm sun path and a pale horizon band back only where the mask is water.
 *
 * It is deliberately a screen treatment, not a bathymetry: the prototype has no depth source
 * and the brief allows a simpler plane if the cost is measured. The cost is one full-resolution
 * colour copy and one full-screen draw at the sea's depth, no CPU readback, no extra tiles.
 *
 * Placement. It is added immediately before `buildings-flat`, so the water, beach, coast line
 * and roads are already in the copy; the volumes, labels and pins are drawn after it and are
 * never tinted. At city zoom it is disabled (nothing to treat under a 12 km camera).
 *
 * Idle. `render` is called only when the map paints; this layer starts no rAF and requests no
 * repaint, so the settled map stays at 0 renders. The warm path is static: no time uniform, so
 * a still and a live frame are the same frame.
 */

const VERT = `#version 300 es
precision highp float;
in vec2 a_pos;
out vec2 v_uv;
void main() {
  v_uv = a_pos;
  gl_Position = vec4(a_pos * 2.0 - 1.0, 0.0, 1.0);
}`;

const FRAG = `#version 300 es
precision highp float;
precision highp sampler2D;
in vec2 v_uv;
uniform sampler2D u_src;
uniform float u_sun;       // screen x of the sun's azimuth, 0..1
uniform float u_horizon;   // screen y (uv, 0 bottom) of the geometric horizon
uniform float u_waterLo;   // b - r thresholds for the sea mask
uniform float u_waterHi;
uniform float u_greenLo;   // g - r thresholds
uniform float u_greenHi;
uniform vec3 u_deep;       // near water
uniform vec3 u_far;        // water at the horizon
uniform vec3 u_warm;       // the sun path
uniform float u_pathGain;
uniform float u_horizonGain;
out vec4 fragColor;

void main() {
  vec3 src = texture(u_src, v_uv).rgb;
  float blueness = src.b - src.r;
  float greenness = src.g - src.r;
  float water = smoothstep(u_waterLo, u_waterHi, blueness) * smoothstep(u_greenLo, u_greenHi, greenness);
  // The sky is above the geometric horizon; the sea is below it. The mask alone is not enough
  // in the model look, where the dark sky is as blue as the dark sea.
  water *= step(v_uv.y, u_horizon + 0.004);
  if (water < 0.004) {
    fragColor = vec4(src, 1.0);
    return;
  }
  float t = clamp(v_uv.y / max(0.001, u_horizon), 0.0, 1.0);
  // Depth: the water close to the reader is the deep colour, the water under the sky is the
  // luminous one. smoothstep keeps the join soft; there is no band across the middle.
  vec3 sea = mix(u_deep, u_far, smoothstep(0.45, 1.0, t));
  // A little surface structure, not a texture: long, low-contrast bands that read as swell at
  // this distance and cost one sine.
  sea *= 1.0 + 0.028 * sin(v_uv.y * 420.0 + sin(v_uv.x * 36.0) * 2.2) * (1.0 - t);
  // The sun path: a soft vertical column at the sun's screen bearing, widening towards the
  // reader and fading before it reaches the near water. It is a screen treatment because the
  // sun is fixed in the world and the camera only changes where it lands.
  float spread = mix(0.10, 0.030, t);
  float dx = (v_uv.x - u_sun) / spread;
  float path = exp(-dx * dx);
  float nearHorizon = pow(smoothstep(0.18, 1.0, t), 2.0);
  sea = mix(sea, u_warm, path * nearHorizon * u_pathGain);
  // The far edge: a thin luminous line where the plane meets the sky, and a little haze just
  // under it so the sea does not end in a cut.
  float dy = (v_uv.y - (u_horizon - 0.004)) / 0.012;
  float band = exp(-dy * dy);
  sea = mix(sea, u_far + u_warm * 0.22, band * u_horizonGain);
  fragColor = vec4(mix(src, sea, water), 1.0);
}`;

function compile(gl, type, src) {
	const sh = gl.createShader(type);
	gl.shaderSource(sh, src);
	gl.compileShader(sh);
	if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh));
	return sh;
}

const LOOKS = {
	landscape: {
		waterLo: 0.17, waterHi: 0.27, greenLo: 0.09, greenHi: 0.17,
		deep: [0.02, 0.20, 0.26], far: [0.27, 0.52, 0.55], warm: [1.0, 0.55, 0.30],
		pathGain: 0.50, horizonGain: 0.5,
	},
	model: {
		waterLo: 0.035, waterHi: 0.075, greenLo: 0.02, greenHi: 0.05,
		deep: [0.010, 0.030, 0.040], far: [0.06, 0.11, 0.13], warm: [1.0, 0.65, 0.38],
		pathGain: 0.30, horizonGain: 0.38,
	},
};

export function createSeaLayer(options) {
	const opts = Object.assign({ id: "atlas-sea", enabled: () => true, sunAzimuth: 110 }, options || {});
	const state = {
		map: null, gl: null, program: null, loc: {}, quad: null,
		srcTex: null, width: 0, height: 0,
		look: "landscape",
		stats: { frames: 0, copies: 0, draws: 0, width: 0, height: 0, enabled: true },
		disposed: false,
	};

	const layer = {
		id: opts.id,
		type: "custom",
		renderingMode: "2d",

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
			state.loc = {
				a_pos: gl.getAttribLocation(prog, "a_pos"),
				u_src: gl.getUniformLocation(prog, "u_src"),
				u_sun: gl.getUniformLocation(prog, "u_sun"),
				u_horizon: gl.getUniformLocation(prog, "u_horizon"),
				u_waterLo: gl.getUniformLocation(prog, "u_waterLo"),
				u_waterHi: gl.getUniformLocation(prog, "u_waterHi"),
				u_greenLo: gl.getUniformLocation(prog, "u_greenLo"),
				u_greenHi: gl.getUniformLocation(prog, "u_greenHi"),
				u_deep: gl.getUniformLocation(prog, "u_deep"),
				u_far: gl.getUniformLocation(prog, "u_far"),
				u_warm: gl.getUniformLocation(prog, "u_warm"),
				u_pathGain: gl.getUniformLocation(prog, "u_pathGain"),
				u_horizonGain: gl.getUniformLocation(prog, "u_horizonGain"),
			};
			state.quad = gl.createBuffer();
			gl.bindBuffer(gl.ARRAY_BUFFER, state.quad);
			gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1, 1]), gl.STATIC_DRAW);
		},

		render(gl, args) {
			if (typeof opts.enabled === "function" && !opts.enabled()) {
				state.stats.enabled = false;
				return;
			}
			state.stats.enabled = true;
			const map = state.map;
			const width = gl.drawingBufferWidth;
			const height = gl.drawingBufferHeight;
			if (!width || !height) return;
			if (state.width !== width || state.height !== height) {
				state.width = width;
				state.height = height;
				if (state.srcTex) gl.deleteTexture(state.srcTex);
				state.srcTex = gl.createTexture();
				gl.bindTexture(gl.TEXTURE_2D, state.srcTex);
				gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
				gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
				gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
				gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
				gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
				state.stats.width = width;
				state.stats.height = height;
			}
			// The frame drawn so far, into a texture. No preserveDrawingBuffer, no CPU readback.
			gl.bindFramebuffer(gl.FRAMEBUFFER, null);
			gl.activeTexture(gl.TEXTURE0);
			gl.bindTexture(gl.TEXTURE_2D, state.srcTex);
			gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 0, 0, width, height);
			state.stats.copies += 1;

			// The sun's screen x: a point 3 km along the fixed azimuth from the camera centre,
			// projected with the map's own matrix. The sun does not move with the camera, but its
			// screen column does, and this is the one number the shader needs.
			const look = LOOKS[state.look] || LOOKS.landscape;
			const az = (opts.sunAzimuth * Math.PI) / 180;
			const centre = map.getCenter();
			const lat = centre.lat;
			const dLng = (3000 * Math.sin(az)) / (111320 * Math.cos((lat * Math.PI) / 180));
			const dLat = (3000 * Math.cos(az)) / 110574;
			const sunPoint = map.project([centre.lng + dLng, lat + dLat]);
			const sunX = Math.min(1.4, Math.max(-0.4, sunPoint.x / Math.max(1, map.getCanvas().clientWidth)));
			// The geometric horizon, measured the way the walk's own capture does: 0.5 - 1.5/tan(pitch)
			// from the top of the canvas. In uv (0 bottom) that is 0.5 + 1.5/tan(pitch).
			const pitch = Math.max(1, map.getPitch()) * (Math.PI / 180);
			const horizon = Math.min(1.0, 0.5 + 1.5 / Math.tan(pitch));
			state.stats.sunX = +sunX.toFixed(3);
			state.stats.horizon = +horizon.toFixed(3);

			gl.useProgram(state.program);
			gl.disable(gl.DEPTH_TEST);
			gl.depthMask(false);
			gl.disable(gl.BLEND);
			gl.disable(gl.CULL_FACE);
			gl.activeTexture(gl.TEXTURE0);
			gl.bindTexture(gl.TEXTURE_2D, state.srcTex);
			gl.uniform1i(state.loc.u_src, 0);
			gl.uniform1f(state.loc.u_sun, sunX);
			gl.uniform1f(state.loc.u_horizon, horizon);
			gl.uniform1f(state.loc.u_waterLo, look.waterLo);
			gl.uniform1f(state.loc.u_waterHi, look.waterHi);
			gl.uniform1f(state.loc.u_greenLo, look.greenLo);
			gl.uniform1f(state.loc.u_greenHi, look.greenHi);
			gl.uniform3f(state.loc.u_deep, look.deep[0], look.deep[1], look.deep[2]);
			gl.uniform3f(state.loc.u_far, look.far[0], look.far[1], look.far[2]);
			gl.uniform3f(state.loc.u_warm, look.warm[0], look.warm[1], look.warm[2]);
			gl.uniform1f(state.loc.u_pathGain, look.pathGain);
			gl.uniform1f(state.loc.u_horizonGain, look.horizonGain);

			gl.bindBuffer(gl.ARRAY_BUFFER, state.quad);
			gl.enableVertexAttribArray(state.loc.a_pos);
			gl.vertexAttribPointer(state.loc.a_pos, 2, gl.FLOAT, false, 8, 0);
			gl.drawArrays(gl.TRIANGLES, 0, 6);
			state.stats.draws += 1;
			state.stats.frames += 1;

			// The contract MapLibre's opaque pass expects on exit.
			gl.enable(gl.DEPTH_TEST);
			gl.depthMask(true);
			gl.disable(gl.BLEND);
		},

		setLook(name) {
			state.look = name === "model" ? "model" : "landscape";
			state.map?.triggerRepaint();
		},

		setSunAzimuth(deg) {
			opts.sunAzimuth = Number(deg) || 110;
			state.map?.triggerRepaint();
		},

		getStats() {
			return { ...state.stats, look: state.look, sunAzimuth: opts.sunAzimuth };
		},

		onRemove(map, gl) {
			state.disposed = true;
			if (state.srcTex) gl.deleteTexture(state.srcTex);
			if (state.quad) gl.deleteBuffer(state.quad);
			if (state.program) gl.deleteProgram(state.program);
		},
	};
	return layer;
}
