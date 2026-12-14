/**
 * The living miniature, phase 1: a tilt-shift lens and a warm model grade, as one MapLibre
 * custom layer, plus the one ambient render driver the rest of the motion plugs into.
 *
 * Lens. The frame drawn so far (ground, sea pass, volumes, roof mesh) is copied once, blurred
 * at half resolution with a separable Gaussian (two half-res draws), and composited back over
 * the foreground only: the blur is zero above the camera's focus row, so the sea, the horizon
 * and the far shore stay crisp, and it grows below it with one smooth ramp until full strength
 * in the last few percent of the frame. The reference softens only the near ground; a top band
 * smeared the sea like a dirty lens (owner, 13 Dec), so there is no top band. The strength
 * follows the pitch (none below 30 deg, full by 60 deg), so a top-down map is untouched. The
 * layer sits immediately before the first label layer: place names, prices, POI labels and
 * listing dots are drawn after it and stay sharp; pins are DOM.
 *
 * Grade. A gentle warm gain + lift + vignette, `out = g * (src + lift)` with `g = tint * vig`.
 * When the lens is active the composite applies it in the same draw; otherwise it is one
 * blended quad (`blendFunc(CONSTANT_COLOR, SRC_COLOR)` evaluates exactly that formula), so
 * the grade costs no copy.
 *
 * Settled only. The lens copies the whole framebuffer, so - like the sea pass - the whole
 * layer is skipped while the scripted camera flies or walks. The opening flight is then
 * identical to `?miniature=off`, with no pop: when the camera comes to rest the grade and the
 * lens fade in together over ~0.6 s (one bounded run of repaints). With reduced motion the
 * fade is skipped and the look is simply on.
 *
 * Numbers. Every colour and strength comes from the clock (`clock.miniature`), never from
 * this file; the defaults below are only the identity.
 *
 * The listing reveal (`reveal.ts`) rides the composite: `spot()` names the revealed home in
 * screen pixels and the veil (0.15) mixes the graded frame toward L* everywhere outside a soft
 * disc around it, so the town quiets without a second pass, a CSS filter or a lost grade.
 */

const VERT = `#version 300 es
precision highp float;
in vec2 a_pos;
out vec2 v_uv;
void main() {
  v_uv = a_pos;
  gl_Position = vec4(a_pos * 2.0 - 1.0, 0.0, 1.0);
}`;

// One program, three modes: 0 horizontal blur (full -> half), 1 vertical blur (half -> half),
// 2 composite (sharp band + blur + grade), 3 grade gain for the blended path.
const FRAG = `#version 300 es
precision highp float;
precision highp sampler2D;
in vec2 v_uv;
uniform sampler2D u_src;
uniform sampler2D u_blur;
uniform int u_mode;
uniform vec2 u_texel;      // source texel of the blur input
uniform float u_spread;    // blur tap spacing in source texels
uniform float u_focus;     // focus row, uv (0 bottom)
uniform float u_band;      // half-height of the sharp band, uv
uniform float u_rampUp;    // distance above the band to full blur
uniform float u_rampDown;  // distance below the band to full blur
uniform float u_strength;  // 0..1, pitch x rack-in x clock
uniform vec2 u_px;         // 1 / frame size
uniform float u_disc;      // extra disc radius at full blur, frame px
uniform vec3 u_tint;
uniform vec3 u_lift;
uniform float u_vignette;
uniform float u_intro;      // 0..1 fade-in after a flight; the grade and lens arrive together
uniform float u_exposure;   // R10 material prototype grade; 1 = identity
uniform float u_contrast;
uniform float u_saturation;
uniform float u_aspect;
uniform vec4 u_water;       // b-r lo/hi, g-r lo/hi: the sea pass's own water key
uniform float u_waterInvert; // 1: the slate sea (greener is not water)
uniform vec2 u_spot;         // the revealed home, uv (0 bottom); (2,2) when nothing is revealed
uniform float u_veil;        // 0..0.15: how far the town outside the spot loses saturation
out vec4 fragColor;

vec3 gauss(vec2 uv, vec2 dir) {
  // 9-tap Gaussian folded into 5 bilinear fetches.
  vec2 o1 = dir * u_texel * 1.3846153846 * u_spread;
  vec2 o2 = dir * u_texel * 3.2307692308 * u_spread;
  vec3 c = texture(u_src, uv).rgb * 0.2270270270;
  c += (texture(u_src, uv + o1).rgb + texture(u_src, uv - o1).rgb) * 0.3162162162;
  c += (texture(u_src, uv + o2).rgb + texture(u_src, uv - o2).rgb) * 0.0702702703;
  return c;
}

vec3 gain(float wet) {
  vec2 d = (v_uv - 0.5) * vec2(u_aspect, 1.0);
  float r = length(d) / length(vec2(u_aspect, 1.0) * 0.5);
  float vig = 1.0 - u_vignette * u_intro * pow(smoothstep(0.38, 1.0, r), 1.25);
  // The warm tint is the town's material grade. Water keeps its own palette — the clock's sea
  // key is matched to the reference, and a warm tint on a saturated cyan only reads as green —
  // so the tint fades out over water and the sea takes the sun's warmth from the sea pass.
  vec3 tint = mix(vec3(1.0), u_tint, u_intro * (1.0 - wet));
  return clamp(tint * vig, 0.0, 1.0);
}

void main() {
  if (u_mode == 0) { fragColor = vec4(gauss(v_uv, vec2(1.0, 0.0)), 1.0); return; }
  if (u_mode == 1) { fragColor = vec4(gauss(v_uv, vec2(0.0, 1.0)), 1.0); return; }
  if (u_mode == 3) { fragColor = vec4(gain(0.0), 1.0); return; }
  vec3 src = texture(u_src, v_uv).rgb;
  float dy = v_uv.y - u_focus;
  // The lens is a foreground cue only: nothing above the focus row is blurred, so the sea and
  // the horizon stay crisp, and the falloff below it is one smooth ramp that reaches full
  // strength only in the last few percent of the frame — no band start, no transition line.
  float k = (dy < 0.0 ? smoothstep(u_band, u_band + u_rampDown, -dy) : 0.0) * u_strength;
  vec3 col = src;
  if (k > 0.002) {
    // The half-res Gaussian is the base blur; a small disc over it, growing with k, makes the
    // near edge softer than the shoulder so the falloff reads as depth of field, not a mix.
    float r = u_disc * k;
    vec2 p = u_px * r;
    vec3 b = texture(u_blur, v_uv).rgb * 0.36;
    b += texture(u_blur, v_uv + vec2( p.x, 0.0)).rgb * 0.16;
    b += texture(u_blur, v_uv + vec2(-p.x, 0.0)).rgb * 0.16;
    b += texture(u_blur, v_uv + vec2(0.0,  p.y)).rgb * 0.16;
    b += texture(u_blur, v_uv + vec2(0.0, -p.y)).rgb * 0.16;
    col = mix(src, b, k);
  }
  // The tint's water test: the same key the sea pass uses to find water, so a graded sea and an
  // ungraded one are the same pixels.
  float blueness = src.b - src.r;
  float greenness = src.g - src.r;
  float greenTest = u_waterInvert > 0.5 ? 1.0 - smoothstep(u_water.z, u_water.w, greenness) : smoothstep(u_water.z, u_water.w, greenness);
  float wet = smoothstep(u_water.x, u_water.y, blueness) * greenTest;
  wet = smoothstep(0.25, 0.75, wet);
  vec3 lit = gain(wet) * (col + u_lift * u_intro * (1.0 - wet));
  // R10 cinematic grade (identity by default: exposure/contrast/saturation = 1):
  // enrich/desaturate around luma, deepen contrast around the calibrated 0.34 pivot,
  // then expose. Applied before the reveal veil so the unveiled frame keeps its relief.
  if (u_contrast != 1.0 || u_saturation != 1.0 || u_exposure != 1.0) {
    float l0 = dot(lit, vec3(0.2126, 0.7152, 0.0722));
    lit = mix(vec3(l0), lit, u_saturation);
    lit = (lit - 0.34) * u_contrast + 0.34;
    lit = max(lit, 0.0) * u_exposure;
  }
  // The listing reveal quiets the town, not the home: L* of the graded frame is mixed back in
  // everywhere outside a soft disc around the revealed building. Nothing outside the canvas is
  // touched (this is the map's own composite), the hero area keeps its colour, and the cost is
  // the uniform it already draws with — no second quad, no CSS filter over the labels.
  if (u_veil > 0.001) {
    float far = smoothstep(0.16, 0.55, length((v_uv - u_spot) * vec2(u_aspect, 1.0)));
    float l = dot(lit, vec3(0.2126, 0.7152, 0.0722));
    lit = mix(lit, vec3(l), u_veil * far);
  }
  fragColor = vec4(lit, 1.0);
}`;

function compile(gl, type, src) {
	const sh = gl.createShader(type);
	gl.shaderSource(sh, src);
	gl.compileShader(sh);
	if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh));
	return sh;
}

const smooth = (a, b, x) => {
	const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
	return t * t * (3 - 2 * t);
};

/** The lens strength for a pitch: none at top-down, full at a model-maker's eye height. */
export function lensForPitch(pitch) {
	return smooth(30, 60, pitch);
}

const IDENTITY = {
	tint: [1, 1, 1], lift: [0, 0, 0], vignette: 0,
	exposure: 1, contrast: 1, saturation: 1,
	lens: 1, band: 0.28, rampUp: 0.30, rampDown: 0.20, spread: 1.15, disc: 4.0,
};

export function createMiniatureLayer(options) {
	const opts = Object.assign({ id: "atlas-miniature", lensEnabled: () => true, reduced: false }, options || {});
	const state = {
		map: null, program: null, loc: {}, quad: null,
		srcTex: null, aTex: null, bTex: null, srcFbo: null, aFbo: null, bFbo: null,
		width: 0, height: 0, hw: 0, hh: 0,
		grade: { ...IDENTITY },
		/** The sea pass's water key, so the material tint leaves water alone. */
		water: [0.012, 0.040, 0.055, 0.075],
		waterInvert: 1,
		rack: opts.reduced ? 1 : 0, rackAt: 0, lensWas: false, intro: opts.reduced ? 1 : 0, introAt: 0,
		stats: { frames: 0, lensFrames: 0, gradeFrames: 0, skipped: 0, copies: 0, draws: 0, strength: 0, blurPx: 0, focus: 0, intro: 0, veil: 0, failures: 0 },
	};

	function texture(gl, w, h) {
		const t = gl.createTexture();
		gl.bindTexture(gl.TEXTURE_2D, t);
		gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
		return t;
	}
	function fbo(gl, tex) {
		const f = gl.createFramebuffer();
		gl.bindFramebuffer(gl.FRAMEBUFFER, f);
		gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
		const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
		gl.bindFramebuffer(gl.FRAMEBUFFER, null);
		if (status !== gl.FRAMEBUFFER_COMPLETE) throw new Error(`miniature framebuffer incomplete (0x${status.toString(16)})`);
		return f;
	}
	function allocate(gl, width, height) {
		if (state.width === width && state.height === height && state.aFbo) return true;
		if (gl.isContextLost()) return false;
		for (const t of [state.srcTex, state.aTex, state.bTex]) if (t) gl.deleteTexture(t);
		for (const f of [state.aFbo, state.bFbo, state.srcFbo]) if (f) gl.deleteFramebuffer(f);
		state.width = width;
		state.height = height;
		state.hw = Math.max(1, Math.floor(width / 2));
		state.hh = Math.max(1, Math.floor(height / 2));
		state.srcTex = texture(gl, width, height);
		state.aTex = texture(gl, state.hw, state.hh);
		state.bTex = texture(gl, state.hw, state.hh);
		state.aFbo = fbo(gl, state.aTex);
		state.bFbo = fbo(gl, state.bTex);
		state.srcFbo = fbo(gl, state.srcTex);
		return true;
	}

	function setCommon(gl, g, width, height) {
		const L = state.loc;
		gl.uniform3f(L.u_tint, g.tint[0], g.tint[1], g.tint[2]);
		gl.uniform3f(L.u_lift, g.lift[0], g.lift[1], g.lift[2]);
		gl.uniform1f(L.u_vignette, g.vignette);
		gl.uniform1f(L.u_exposure, g.exposure ?? 1);
		gl.uniform1f(L.u_contrast, g.contrast ?? 1);
		gl.uniform1f(L.u_saturation, g.saturation ?? 1);
		gl.uniform1f(L.u_intro, state.intro);
		gl.uniform1f(L.u_aspect, width / Math.max(1, height));
		const w = g.water || state.water;
		gl.uniform4f(L.u_water, w[0], w[1], w[2], w[3]);
		gl.uniform1f(L.u_waterInvert, state.waterInvert);
	}

	const layer = {
		id: opts.id,
		type: "custom",
		renderingMode: "2d",

		onAdd(map, gl) {
			state.map = map;
			const prog = gl.createProgram();
			gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, VERT));
			gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, FRAG));
			gl.linkProgram(prog);
			if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
			state.program = prog;
			const names = ["u_src", "u_blur", "u_mode", "u_texel", "u_spread", "u_focus", "u_band", "u_rampUp", "u_rampDown", "u_strength", "u_px", "u_disc", "u_tint", "u_lift", "u_vignette", "u_intro", "u_exposure", "u_contrast", "u_saturation", "u_aspect", "u_water", "u_waterInvert", "u_spot", "u_veil"];
			state.loc = { a_pos: gl.getAttribLocation(prog, "a_pos") };
			for (const n of names) state.loc[n] = gl.getUniformLocation(prog, n);
			state.quad = gl.createBuffer();
			gl.bindBuffer(gl.ARRAY_BUFFER, state.quad);
			gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1, 1]), gl.STATIC_DRAW);
		},

		render(gl) {
			if (!state.program) return;
			const map = state.map;
			// No miniature at all while the scripted camera flies or walks: the opening shot is
			// then byte-identical to `?miniature=off`, and the grade and lens arrive together in
			// the rack-in when the camera settles.
			if (!opts.lensEnabled()) {
				state.rack = 0;
				state.lensWas = false;
				state.intro = opts.reduced ? 1 : 0;
				state.introAt = 0;
				state.stats.skipped++;
				return;
			}
			const now = performance.now();
			if (!state.introAt) state.introAt = now;
			state.intro = opts.reduced ? 1 : smooth(0, 1, (now - state.introAt) / 600);
			state.stats.intro = +state.intro.toFixed(3);
			if (state.intro < 1) map.triggerRepaint();
			const width = gl.drawingBufferWidth;
			const height = gl.drawingBufferHeight;
			if (!width || !height) return;
			const g = state.grade;
			const L = state.loc;

			// The lens: pitch x clock x rack-in, and only when the camera is not flying.
			const pitchLens = lensForPitch(map.getPitch());
			const lensOn = pitchLens > 0.001 && (g.lens ?? 1) > 0.001 && opts.lensEnabled();
			if (lensOn && !state.lensWas) state.rackAt = performance.now();
			if (!lensOn) state.rack = opts.reduced ? 1 : 0;
			state.lensWas = lensOn;
			if (lensOn && state.rack < 1) {
				const since = (performance.now() - state.rackAt) / 600;
				state.rack = opts.reduced ? 1 : smooth(0, 1, since);
				if (state.rack < 1) map.triggerRepaint();
			}
			const strength = lensOn ? pitchLens * (g.lens ?? 1) * state.rack : 0;
			state.stats.strength = +strength.toFixed(3);
			// The blur actually asked for at the frame edge, in CSS pixels: the widest half-res
			// Gaussian tap (3.23 * spread, two drawing-buffer pixels each) plus the disc, all
			// scaled by the mix.
			state.stats.blurPx = +((3.2307 * g.spread + g.disc) * strength).toFixed(1);

			gl.useProgram(state.program);
			gl.bindBuffer(gl.ARRAY_BUFFER, state.quad);
			gl.enableVertexAttribArray(L.a_pos);
			gl.vertexAttribPointer(L.a_pos, 2, gl.FLOAT, false, 8, 0);
			gl.disable(gl.DEPTH_TEST);
			gl.depthMask(false);
			gl.disable(gl.CULL_FACE);
			gl.disable(gl.STENCIL_TEST);

			if (strength > 0.002) {
				try {
					allocate(gl, width, height);
				} catch (error) {
					state.stats.failures++;
					if (state.stats.failures <= 3) console.warn("atlas miniature lens attempt failed:", String(error), width, height);
					// A first attempt can land on a resizing canvas or a restoring context. Retry a
					// few frames, then stop trying so a broken driver does not warn forever.
					if (state.stats.failures > 5) opts.lensEnabled = () => false;
				}
			}
			if (strength > 0.002 && state.aFbo && state.srcFbo) {
				const canvas = map.getCanvas();
				const c = map.project(map.getCenter());
				const focus = 1 - c.y / Math.max(1, canvas.clientHeight);
				state.stats.focus = +focus.toFixed(3);
				// The frame so far, into srcTex through a blit. The texture is not bound to a
				// sampler while the default framebuffer is the read source, which some drivers
				// (SwiftShader) reject as a feedback loop at the next draw.
				gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
				gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, state.srcFbo);
				gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.COLOR_BUFFER_BIT, gl.NEAREST);
				gl.bindFramebuffer(gl.FRAMEBUFFER, null);
				state.stats.copies++;
				gl.disable(gl.BLEND);
				gl.uniform1i(L.u_src, 0);
				gl.uniform1i(L.u_blur, 1);
				gl.uniform1f(L.u_spread, g.spread);
				// Horizontal: full -> half. Unit 1 must be empty: the program's other sampler is
				// active even in this branch, and a texture attached to the draw framebuffer that
				// is still bound there is a feedback loop (SwiftShader loses the context on it).
				gl.activeTexture(gl.TEXTURE1);
				gl.bindTexture(gl.TEXTURE_2D, null);
				gl.activeTexture(gl.TEXTURE0);
				gl.bindTexture(gl.TEXTURE_2D, state.srcTex);
				gl.bindFramebuffer(gl.FRAMEBUFFER, state.aFbo);
				gl.viewport(0, 0, state.hw, state.hh);
				// Taps are spaced in half-res texels on both axes so the kernel is round.
				gl.uniform1i(L.u_mode, 0);
				gl.uniform2f(L.u_texel, 1 / state.hw, 1 / state.hh);
				gl.drawArrays(gl.TRIANGLES, 0, 6);
				// Vertical: half -> half. bTex is the draw target here, so unit 0 takes aTex and
				// unit 1 stays empty.
				gl.bindFramebuffer(gl.FRAMEBUFFER, state.bFbo);
				gl.bindTexture(gl.TEXTURE_2D, state.aTex);
				gl.uniform1i(L.u_mode, 1);
				gl.uniform2f(L.u_texel, 1 / state.hw, 1 / state.hh);
				gl.drawArrays(gl.TRIANGLES, 0, 6);
				// Composite + grade, back on the frame.
				gl.bindFramebuffer(gl.FRAMEBUFFER, null);
				gl.viewport(0, 0, width, height);
				gl.activeTexture(gl.TEXTURE1);
				gl.bindTexture(gl.TEXTURE_2D, state.bTex);
				gl.activeTexture(gl.TEXTURE0);
				gl.bindTexture(gl.TEXTURE_2D, state.srcTex);
				gl.uniform1i(L.u_mode, 2);
				gl.uniform1f(L.u_focus, focus);
				gl.uniform1f(L.u_band, g.band);
				gl.uniform1f(L.u_rampUp, g.rampUp);
				gl.uniform1f(L.u_rampDown, g.rampDown);
				gl.uniform1f(L.u_strength, strength);
				gl.uniform2f(L.u_px, 1 / width, 1 / height);
				gl.uniform1f(L.u_disc, g.disc * (width / Math.max(1, canvas.clientWidth)));
				// The reveal's spot, in uv (framebuffer origin is the bottom-left). No spot means
				// a point far outside the frame, which every pixel counts as far from.
				const spot = typeof opts.spot === "function" ? opts.spot() : null;
				const veil = spot && spot.veil > 0.001 ? spot.veil : 0;
				state.stats.veil = +veil.toFixed(3);
				gl.uniform2f(L.u_spot, spot ? spot.x / Math.max(1, canvas.clientWidth) : 2, spot ? 1 - spot.y / Math.max(1, canvas.clientHeight) : 2);
				gl.uniform1f(L.u_veil, veil);
				setCommon(gl, g, width, height);
				gl.drawArrays(gl.TRIANGLES, 0, 6);
				state.stats.draws += 3;
				state.stats.lensFrames++;
			} else {
				// Grade only: out = src * gain + gain * lift, in one blended quad, no copy.
				gl.bindFramebuffer(gl.FRAMEBUFFER, null);
				gl.viewport(0, 0, width, height);
				gl.enable(gl.BLEND);
				gl.blendColor(g.lift[0], g.lift[1], g.lift[2], 0);
				gl.blendFunc(gl.CONSTANT_COLOR, gl.SRC_COLOR);
				gl.colorMask(true, true, true, false);
				gl.uniform1i(L.u_mode, 3);
				setCommon(gl, g, width, height);
				// The linear blend path can only carry exposure (fold it into the tint); the
				// nonlinear contrast/saturation grade lives in the lens composite path.
				const ex = g.exposure ?? 1;
				if (ex !== 1) gl.uniform3f(L.u_tint, g.tint[0] * ex, g.tint[1] * ex, g.tint[2] * ex);
				gl.drawArrays(gl.TRIANGLES, 0, 6);
				gl.colorMask(true, true, true, true);
				gl.blendColor(0, 0, 0, 0);
				state.stats.draws += 1;
				state.stats.gradeFrames++;
			}
			state.stats.frames++;

			// Restore the contract MapLibre's later layers expect. The grade path changes the
			// blend function (a constant-colour multiply) and the painter caches state, so put
			// the default back rather than trusting a later layer to notice.
			gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
			gl.blendEquation(gl.FUNC_ADD);
			gl.blendColor(0, 0, 0, 0);
			gl.disable(gl.BLEND);
			gl.enable(gl.DEPTH_TEST);
			gl.depthMask(true);
		},

		/** Merge the clock's miniature numbers; the next frame reads them. */
		setGrade(next) {
			state.grade = { ...state.grade, ...(next || {}) };
			state.map?.triggerRepaint();
		},

		/** The sea pass's water key; water keeps its own colour instead of taking the grade. */
		setWater(water, invert) {
			if (Array.isArray(water) && water.length >= 4) state.water = [...water.slice(0, 4)];
			state.waterInvert = invert ? 1 : 0;
			state.map?.triggerRepaint();
		},
		getStats() {
			return { ...state.stats, grade: { ...state.grade }, rack: +state.rack.toFixed(3) };
		},
		onRemove(map, gl) {
			for (const t of [state.srcTex, state.aTex, state.bTex]) if (t) gl.deleteTexture(t);
			for (const f of [state.srcFbo, state.aFbo, state.bFbo]) if (f) gl.deleteFramebuffer(f);
			if (state.quad) gl.deleteBuffer(state.quad);
			if (state.program) gl.deleteProgram(state.program);
		},
	};
	return layer;
}

/**
 * The one ambient render driver. It asks MapLibre for a repaint at ~30 fps while something at
 * rest wants motion, and stops - no rAF, no repaint - when the page is hidden, the reader asks
 * for reduced motion, or the battery is discharging below 20%. Camera motion is not its job:
 * while the map is moving it only advances the clock, the engine is painting anyway.
 *
 * `time()` is the ambient clock in seconds; it advances only while the driver runs, so a
 * pause freezes the sea where it was and a resume continues from there.
 */
export function createAmbientDriver(options) {
	const opts = Object.assign({ fps: 30, wants: () => true, busy: () => false }, options || {});
	const map = opts.map;
	const interval = 1000 / opts.fps;
	const state = {
		raf: 0, last: 0, prev: 0, time: 0,
		hidden: typeof document !== "undefined" ? document.hidden : false,
		reduced: false, battery: false, disposed: false,
		ticks: 0, requests: 0,
	};
	const mq = typeof matchMedia === "function" ? matchMedia("(prefers-reduced-motion: reduce)") : null;
	state.reduced = Boolean(mq?.matches);

	const reason = () => {
		if (state.disposed) return "disposed";
		if (state.hidden) return "hidden";
		if (state.reduced) return "reduced-motion";
		if (state.battery) return "battery";
		if (!opts.wants()) return "idle";
		return null;
	};
	const loop = (now) => {
		state.raf = 0;
		if (reason()) { state.prev = 0; return; }
		state.raf = requestAnimationFrame(loop);
		if (now - state.last < interval - 2) return;
		const dt = state.prev ? Math.min(0.1, (now - state.prev) / 1000) : 0;
		state.prev = now;
		state.last = now;
		state.time += dt;
		state.ticks++;
		if (!opts.busy()) {
			state.requests++;
			map.triggerRepaint();
		}
	};
	const update = () => {
		if (reason()) {
			if (state.raf) cancelAnimationFrame(state.raf);
			state.raf = 0;
			state.prev = 0;
		} else if (!state.raf) {
			state.raf = requestAnimationFrame(loop);
		}
	};
	const onVisibility = () => { state.hidden = document.hidden; update(); };
	const onMotion = () => { state.reduced = Boolean(mq?.matches); update(); };
	document.addEventListener("visibilitychange", onVisibility);
	mq?.addEventListener?.("change", onMotion);
	try {
		navigator.getBattery?.().then((battery) => {
			const read = () => {
				state.battery = !battery.charging && battery.level < 0.2;
				update();
			};
			battery.addEventListener("chargingchange", read);
			battery.addEventListener("levelchange", read);
			read();
		}).catch(() => {});
	} catch {}
	// A camera that comes to rest (or a style change that makes motion wanted again) re-arms
	// the loop; `idle` is MapLibre's own "nothing left to draw" signal.
	map.on("idle", update);
	map.on("moveend", update);
	update();

	return {
		time: () => state.time,
		update,
		stats: () => ({ running: Boolean(state.raf), paused: reason(), ticks: state.ticks, requests: state.requests, time: +state.time.toFixed(2), fps: opts.fps }),
		dispose() {
			state.disposed = true;
			update();
			document.removeEventListener("visibilitychange", onVisibility);
			mq?.removeEventListener?.("change", onMotion);
			map.off("idle", update);
			map.off("moveend", update);
		},
	};
}
