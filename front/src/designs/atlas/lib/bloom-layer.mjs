/**
 * Highlight-safe bloom, as one MapLibre custom layer.
 *
 * What it is. The frame drawn so far is copied into a texture, box-filtered down to a quarter
 * of its linear size, and every pixel whose own luminance is above a threshold is turned into
 * neutral light. That small image is then upsampled over the frame with a screen blend. The
 * downsample/upsample pair *is* the blur — there is no blur kernel and no blur pass — so the
 * glow's radius is the quarter-res texel, four CSS pixels, and its cost is one 1-tap full-res
 * draw plus one 16-tap quarter-res draw.
 *
 * Why it cannot clip. Screen is `out = src + dst * (1 - src)`, which is monotone and bounded by
 * white: a pixel that was not already white cannot be pushed to white by any strength. Additive
 * blending could; difference/overlay could; screen cannot. That is the whole reason this is a
 * screen blend and not the usual additive one.
 *
 * Why the glow is neutral. It carries `lum`, not `rgb`. The roof palette has a hard rule here
 * (near-neutral, L* 68-96, `docs/ROOF_PALETTE.md`), and a coloured glow is exactly how a
 * neutral roof field takes a cast and starts to read as one lit surface. A neutral glow raises
 * L* and leaves a* and b* where they were.
 *
 * Where it sits in the layer stack. It is added immediately before the first symbol layer, so
 * the copy it glows never contains a label: text is drawn after it and is neither sampled nor
 * covered. Pins, the drawer and the HUD are DOM, outside the canvas, so a glow cannot wash over
 * the UI — it can only reach the map's own ground, roofs and sea.
 *
 * What it costs at rest. Nothing. `render` is called by MapLibre only when the map paints; this
 * layer starts no rAF and requests no repaint, so an idle map stays at 0 renders.
 *
 * State. Like `roofmesh-layer.mjs`, it uses raw GL in a custom layer and restores the trio of
 * states MapLibre's opaque pass expects on exit (depth test on, depth mask on, blend off). The
 * copy reads the default framebuffer with `copyTexSubImage2D`, so no readback to the CPU and no
 * `preserveDrawingBuffer` are involved.
 */

const VERT = `#version 300 es
precision highp float;
in vec2 a_pos;            // 0..1 across the target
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
uniform vec2 u_dstTexel;   // 1 / downsample target size
uniform int u_mode;        // 0: downsample + gate, 1: composite
uniform float u_threshold;
uniform float u_knee;
uniform float u_strength;
out vec4 fragColor;

void main() {
  if (u_mode == 0) {
    // Four bilinear taps half a destination texel out: at 4x, each tap is itself a 2x2
    // average, so this is a 16-texel box in four fetches.
    vec2 o = u_dstTexel * 0.5;
    vec4 c = texture(u_src, v_uv + vec2(-o.x, -o.y))
           + texture(u_src, v_uv + vec2( o.x, -o.y))
           + texture(u_src, v_uv + vec2(-o.x,  o.y))
           + texture(u_src, v_uv + vec2( o.x,  o.y));
    c *= 0.25;
    float lum = dot(c.rgb, vec3(0.2126, 0.7152, 0.0722));
    float gate = smoothstep(u_threshold, u_threshold + u_knee, lum);
    // Unit amplitude: the gate is the whole signal, so u_strength is the light the glow adds
    // at a full highlight and the frame's own peak (this style tops out near 0.84) is not also
    // multiplied into it.
    fragColor = vec4(vec3(gate), 1.0);
  } else {
    vec3 g = texture(u_src, v_uv).rgb;
    fragColor = vec4(g * u_strength, 1.0);
  }
}`;

function compile(gl, type, src) {
	const sh = gl.createShader(type);
	gl.shaderSource(sh, src);
	gl.compileShader(sh);
	if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh));
	return sh;
}

export function createBloomLayer(options) {
	const opts = Object.assign(
		{
			id: "atlas-bloom",
			threshold: 0.78,
			knee: 0.14,
			strength: 0.45,
			downscale: 4,
			enabled: () => true,
		},
		options || {},
	);

	const state = {
		map: null,
		gl: null,
		program: null,
		loc: {},
		quad: null,
		srcTex: null,
		glowTex: null,
		fbo: null,
		width: 0,
		height: 0,
		glowWidth: 0,
		glowHeight: 0,
		stats: { frames: 0, copies: 0, draws: 0, width: 0, height: 0, glowWidth: 0, glowHeight: 0, failures: 0 },
		disposed: false,
	};

	function allocate(gl, width, height) {
		if (state.width === width && state.height === height && state.fbo) return;
		state.width = width;
		state.height = height;
		const gw = Math.max(1, Math.floor(width / opts.downscale));
		const gh = Math.max(1, Math.floor(height / opts.downscale));
		state.glowWidth = gw;
		state.glowHeight = gh;

		if (state.srcTex) gl.deleteTexture(state.srcTex);
		state.srcTex = gl.createTexture();
		gl.bindTexture(gl.TEXTURE_2D, state.srcTex);
		gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

		if (state.glowTex) gl.deleteTexture(state.glowTex);
		state.glowTex = gl.createTexture();
		gl.bindTexture(gl.TEXTURE_2D, state.glowTex);
		gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gw, gh, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

		if (!state.fbo) state.fbo = gl.createFramebuffer();
		gl.bindFramebuffer(gl.FRAMEBUFFER, state.fbo);
		gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, state.glowTex, 0);
		const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
		gl.bindFramebuffer(gl.FRAMEBUFFER, null);
		if (!ok) throw new Error("bloom framebuffer incomplete");

		state.stats.width = width;
		state.stats.height = height;
		state.stats.glowWidth = gw;
		state.stats.glowHeight = gh;
	}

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
				u_dstTexel: gl.getUniformLocation(prog, "u_dstTexel"),
				u_mode: gl.getUniformLocation(prog, "u_mode"),
				u_threshold: gl.getUniformLocation(prog, "u_threshold"),
				u_knee: gl.getUniformLocation(prog, "u_knee"),
				u_strength: gl.getUniformLocation(prog, "u_strength"),
			};
			state.quad = gl.createBuffer();
			gl.bindBuffer(gl.ARRAY_BUFFER, state.quad);
			gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1, 1]), gl.STATIC_DRAW);
		},

		render(gl) {
			if (state.disposed || !state.program) return;
			if (typeof opts.enabled === "function" && !opts.enabled()) return;
			const width = gl.drawingBufferWidth;
			const height = gl.drawingBufferHeight;
			if (!width || !height) return;
			try {
				allocate(gl, width, height);
			} catch (error) {
				state.stats.failures++;
				opts.enabled = () => false;
				console.warn("atlas bloom disabled:", String(error));
				return;
			}

			gl.activeTexture(gl.TEXTURE0);
			gl.bindTexture(gl.TEXTURE_2D, state.srcTex);
			gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
			gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
			gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 0, 0, width, height);
			state.stats.copies++;

			gl.useProgram(state.program);
			gl.bindBuffer(gl.ARRAY_BUFFER, state.quad);
			gl.enableVertexAttribArray(state.loc.a_pos);
			gl.vertexAttribPointer(state.loc.a_pos, 2, gl.FLOAT, false, 0, 0);
			gl.disable(gl.DEPTH_TEST);
			gl.depthMask(false);
			gl.disable(gl.CULL_FACE);

			// Pass 1: downsample and gate into the quarter-res target.
			gl.bindFramebuffer(gl.FRAMEBUFFER, state.fbo);
			gl.viewport(0, 0, state.glowWidth, state.glowHeight);
			gl.disable(gl.BLEND);
			gl.colorMask(true, true, true, true);
			gl.uniform1i(state.loc.u_mode, 0);
			gl.uniform1i(state.loc.u_src, 0);
			gl.uniform2f(state.loc.u_dstTexel, 1 / state.glowWidth, 1 / state.glowHeight);
			gl.uniform1f(state.loc.u_threshold, opts.threshold);
			gl.uniform1f(state.loc.u_knee, opts.knee);
			gl.drawArrays(gl.TRIANGLES, 0, 6);
			state.stats.draws++;

			// Pass 2: upsample over the frame with a screen blend, alpha untouched.
			gl.bindFramebuffer(gl.FRAMEBUFFER, null);
			gl.viewport(0, 0, width, height);
			gl.bindTexture(gl.TEXTURE_2D, state.glowTex);
			gl.enable(gl.BLEND);
			gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_COLOR);
			gl.colorMask(true, true, true, false);
			gl.uniform1i(state.loc.u_mode, 1);
			gl.uniform1f(state.loc.u_strength, opts.strength);
			gl.drawArrays(gl.TRIANGLES, 0, 6);
			state.stats.draws++;

			// Leave the state an opaque MapLibre layer leaves: the engine's own cache is not
			// told what a custom layer did, so the exit state is the one it already expects.
			gl.colorMask(true, true, true, true);
			gl.disable(gl.BLEND);
			gl.enable(gl.DEPTH_TEST);
			gl.depthMask(true);
			state.stats.frames++;
			window.__atlasBloomStats = state.stats;
		},

		setStrength(value) {
			opts.strength = Math.max(0, Number(value) || 0);
			state.map?.triggerRepaint();
		},
		setThreshold(value) {
			opts.threshold = Math.min(1, Math.max(0, Number(value) || 0));
			state.map?.triggerRepaint();
		},
		getSettings() {
			return { threshold: opts.threshold, knee: opts.knee, strength: opts.strength, downscale: opts.downscale };
		},
		getStats() {
			return { ...state.stats };
		},

		onRemove(map, gl) {
			state.disposed = true;
			if (state.srcTex) gl.deleteTexture(state.srcTex);
			if (state.glowTex) gl.deleteTexture(state.glowTex);
			if (state.fbo) gl.deleteFramebuffer(state.fbo);
			if (state.quad) gl.deleteBuffer(state.quad);
			if (state.program) gl.deleteProgram(state.program);
		},
	};
	return layer;
}
