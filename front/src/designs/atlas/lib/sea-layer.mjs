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
 * never tinted. It runs from the coast pose (z12.6) up: at the area camera there is no water to
 * treat under a 12 km frame, and the coast pose is where the reference's shelf and glitter live.
 *
 * The shelf and the foam are *geometry*, not a screen ramp: the style's own `shallow` and `surf`
 * lines follow the water polygon under this pass, and the pass reads them back out of the copy
 * as luminance — a bright water pixel is the shelf, a near-white one is foam. So the band follows
 * the real shoreline and can never tint land (the mask above only writes water pixels). There is
 * no depth ramp by screen y: that was the band the owner saw, and it is gone (47b2b64).
 *
 * Idle. `render` is called only when the map paints; this layer starts no rAF and requests no
 * repaint. With `?miniature=off` there is no clock (`opts.time` absent), every motion term is 0
 * — including the swell's own phase, so the still is flat water, not a frozen wave pattern — and
 * a still and a live frame are the same frame, as shipped. With the miniature on, the one
 * ambient driver (`miniature-layer.mjs`) supplies `time` and asks for ~30 repaints a second while
 * the page is visible; the swell rolls, the glitter twinkles, the cloud shadows drift.
 */

import { SKYSEA, loadSkySeaTextures, sunVector, lngLatToMercator, composePixelToLocalMatrix } from "./skysea.mjs";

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
uniform float u_greenInvert; // 1: greener is not water (a slate sea); 0: teal sea
uniform vec3 u_deep;       // near water
uniform vec3 u_far;        // water at the horizon
uniform vec3 u_warm;       // the sun path
uniform float u_pathGain;
uniform float u_horizonGain;
uniform vec3 u_edge;       // the luminous line where the sea meets the sky
uniform vec3 u_skyTop;      // the screen sky band above the horizon (the model sky)
uniform vec3 u_skyHorizon;
uniform float u_skyGain;
uniform float u_time;      // ambient seconds (0 when the miniature is off: today's still frame)
uniform float u_swell;     // swell drift, rad/s
uniform float u_sparkle;   // sun glints on the path, 0 off
uniform vec3 u_shelf;      // the shallow shelf under the shore (the style's shallow line, read back)
uniform vec2 u_shelfFrom;  // source luminance window that reads as the shelf
uniform float u_shelfGain;
uniform vec2 u_shelfTap;   // how far the shelf is carried into the water, uv
uniform vec3 u_foam;       // the surf line, read back from the style's surf line
uniform vec2 u_foamFrom;
uniform float u_foamGain;
uniform float u_cloud;     // slow shadow field amplitude, 0 off
uniform float u_cloudScale;
uniform float u_cloudDrift;
uniform float u_pixelRatio; // device px per CSS px, so a glint cell is a CSS size
out vec4 fragColor;

float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

// Value noise, for the cloud field: one large, soft, very slow shadow pattern.
float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash(i);
  float b = hash(i + vec2(1.0, 0.0));
  float c = hash(i + vec2(0.0, 1.0));
  float d = hash(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

// The shelf's own signal: the luminance of the frame the pass copied, windowed. It is maxed
// over four taps by the caller to carry the line into the water past the polygon edge.
float shelfAt(vec2 uv) {
  return smoothstep(u_shelfFrom.x, u_shelfFrom.y, dot(texture(u_src, uv).rgb, vec3(0.2126, 0.7152, 0.0722)));
}

void main() {
  vec3 src = texture(u_src, v_uv).rgb;
  float blueness = src.b - src.r;
  float greenness = src.g - src.r;
  float lum = dot(src, vec3(0.2126, 0.7152, 0.0722));
  float greenTest = u_greenInvert > 0.5
    ? 1.0 - smoothstep(u_greenLo, u_greenHi, greenness)
    : smoothstep(u_greenLo, u_greenHi, greenness);
  // A bright pixel is sky, never sea: the pale band above the water is left to the sky layer.
  // Model only: the landscape stills keep the mask they shipped with.
  float brightCut = u_greenInvert > 0.5 ? 1.0 - smoothstep(0.52, 0.68, lum) : 1.0;
  float water = smoothstep(u_waterLo, u_waterHi, blueness) * greenTest * brightCut;
  // The slate sea's key is a weaker signal than the landscape's teal, so the model closes the
  // mask to a decision: a partial mix would leave the grey classified water showing through.
  if (u_greenInvert > 0.5) water = smoothstep(0.02, 0.10, water);
  // Where the frame is still water-coloured, the sea continues: the projected 12 km edge is
  // only the point past which the coast camera's tiles thin out, and at the coast pose the
  // water polygon carries on to the top of the frame. So the projected horizon bounds the sky
  // band and the sea's luminous edge, not the sea itself. At night the sky is as blue as the
  // sea, so the slate key keeps the strict cut.
  float aboveHorizon = step(u_horizon + 0.004, v_uv.y);
  float voidHere = 1.0 - smoothstep(u_waterLo, u_waterHi, blueness);
  if (u_greenInvert > 0.5) water *= 1.0 - aboveHorizon;
  else water *= 1.0 - aboveHorizon * clamp(voidHere, 0.0, 1.0);
  if (water < 0.004) {
    vec3 outEarly = src;
    if (u_skyGain > 0.5) {
      // MapLibre's sky pass leaves the no-data void at steep pitch uninitialised (pure black)
      // where its mathematical horizon cuts above the rendered ground; the sea sky band below
      // only runs on water pixels, so it never reached that void. Fill only pure-black void
      // pixels above the horizon with the clock's own sky gradient; land, town, bright pixels
      // and night palettes are untouched (u_skyHorizon/u_skyTop come from the active clock).
      float voidBlack = 1.0 - smoothstep(0.0, 0.012, max(src.r, max(src.g, src.b)));
      float above = smoothstep(u_horizon - 0.001, u_horizon + 0.002, v_uv.y);
      float t = clamp((v_uv.y - u_horizon) / max(0.001, 1.0 - u_horizon), 0.0, 1.0);
      vec3 sky = mix(u_skyHorizon, u_skyTop, t);
      outEarly = mix(outEarly, sky, above * voidBlack);
    }
    fragColor = vec4(outEarly, 1.0);
    return;
  }
  float t = clamp(v_uv.y / max(0.001, u_horizon), 0.0, 1.0);
  // Depth: the water close to the reader is the deep colour, the water under the sky is the
  // luminous one. smoothstep keeps the join soft; there is no band across the middle.
  vec3 sea = mix(u_deep, u_far, smoothstep(0.45, 1.0, t));
  // A little surface structure, not a texture: long, low-contrast bands that read as swell at
  // this distance and cost one sine. It only exists when an ambient clock does: with the driver
  // off (u_swell 0) the still is flat water — a frozen wave pattern on a still photograph was
  // texture the plan's lens metric (V.3) then measured as content. With the driver the bands
  // roll slowly towards the reader.
  float driving = step(0.0001, u_swell);
  float swellPhase = u_time * u_swell;
  // R6c: the coast pose's sea is all t=1 (its horizon is the far tile edge), so a (1-t) term is
  // dead water there. The bands are strongest under the horizon and never off.
  sea *= 1.0 + driving * 0.042 * sin(v_uv.y * 22.0 + sin(v_uv.x * 9.0 + swellPhase * 0.23) * 1.4 + swellPhase) * mix(0.55, 1.0, t);
  // The sun path: a soft vertical column at the sun's screen bearing, widening towards the
  // reader and fading before it reaches the near water. It is a screen treatment because the
  // sun is fixed in the world and the camera only changes where it lands.
  float spread = mix(0.10, 0.030, t);
  float dx = (v_uv.x - u_sun) / spread;
  float path = exp(-dx * dx);
  float nearHorizon = pow(smoothstep(0.18, 1.0, t), 2.0);
  sea = mix(sea, u_warm, path * nearHorizon * u_pathGain);
  // The shelf and the foam are real coast geometry, drawn under this pass by the style's own
  // shallow and surf lines; the pass reads them back out of the frame as luminance. The
  // mask above is water-only, so a bright band behind land cannot tint land, and the band
  // follows the actual shoreline rather than a screen row. The shelf is carried a few screen
  // pixels further into the water (a max over four taps) because the line is centred on the
  // polygon edge: half of its width is over the beach, which the mask already discards.
  float shelf = shelfAt(v_uv);
  shelf = max(shelf, shelfAt(v_uv + vec2(u_shelfTap.x, 0.0)));
  shelf = max(shelf, shelfAt(v_uv - vec2(u_shelfTap.x, 0.0)));
  shelf = max(shelf, shelfAt(v_uv + vec2(0.0, u_shelfTap.y)));
  shelf = max(shelf, shelfAt(v_uv - vec2(0.0, u_shelfTap.y)));
  shelf *= u_shelfGain;
  float foam = smoothstep(u_foamFrom.x, u_foamFrom.y, lum) * u_foamGain;
  sea = mix(sea, u_shelf, shelf);
  sea = mix(sea, u_foam, foam);
  // Cloud shadows: one low-frequency field, multiplied, drifting with the ambient clock. Day
  // only (u_cloud 0 at night); it darkens without touching the hue.
  if (u_cloud > 0.0) {
    vec2 q = v_uv * u_cloudScale + vec2(u_time * u_cloudDrift, u_time * u_cloudDrift * 0.55);
    float cloud = vnoise(q) * 0.62 + vnoise(q * 2.1 + 11.3) * 0.26 + vnoise(q * 4.3 + 3.7) * 0.12;
    sea *= 1.0 - u_cloud * smoothstep(0.30, 0.74, cloud);
  }
  // Sun glints: a sparse field of small, round glints on the sun's side of the frame, each
  // twinkling on its own phase. A cell is a CSS size, so a 2x buffer does not turn them into
  // beads, and a glint is a dot inside its cell rather than the whole cell.
  if (u_sparkle > 0.0) {
    float cell = mix(6.0, 3.5, t) * u_pixelRatio;
    vec2 g = gl_FragCoord.xy / cell;
    vec2 id = floor(g);
    vec2 f = fract(g) - 0.5;
    float h = hash(id);
    float gate = step(0.64, hash(id + 17.0));
    float tw = pow(max(0.0, sin(u_time * (1.9 + 3.1 * h) + h * 6.2832)), 5.0);
    // Only cells near the top of their own twinkle draw at all: a field of always-faint dots
    // reads as noise, not as the sun on water.
    float on = gate * smoothstep(0.15, 0.45, tw);
    float glint = 1.0 - smoothstep(0.36, 0.58, length(f));
    // The sun itself can sit outside the frame at this bearing; the glitter is its reflection,
    // so the field is kept on screen at the sun's side and is wide, not a laser.
    float gx = clamp(u_sun, 0.30, 0.80);
    float field = exp(-pow((v_uv.x - gx) / 0.16, 2.0)) * smoothstep(0.30, 0.72, t);
    sea = mix(sea, vec3(1.0, 0.98, 0.92), on * tw * glint * field * u_sparkle * 3.0);
  }
  // The far edge: a thin luminous line where the plane meets the sky, and a little haze just
  // under it so the sea does not end in a cut. It belongs to the void above the sea; where the
  // water itself continues past the projected edge there is no line to draw. The clock narrows
  // the line; the landscape keeps its shipped band exactly.
  float bandOffset = u_skyGain > 0.5 ? 0.006 : 0.004;
  float bandWidth = u_skyGain > 0.5 ? 0.004 : 0.012;
  float dy = (v_uv.y - (u_horizon - bandOffset)) / bandWidth;
  float band = exp(-dy * dy);
  float edgeHere = u_greenInvert > 0.5 ? 1.0 : clamp(voidHere, 0.0, 1.0);
  sea = mix(sea, u_edge, band * u_horizonGain * edgeHere);
  vec3 outCol = mix(src, sea, water);
  // At a 70 deg pitch the geometric sky is just above the canvas; MapLibre's sky layer is then
  // a black void. The model paints its own thin sky band above the horizon, using the clock's
  // sky colours, so the night is deep blue and the golden hour has a warm edge. No extra pass:
  // this is the sea quad that is already here. It only fills a real void: at the coast pose the
  // water polygon reaches the top of the frame and the sky is never painted over it.
  if (u_skyGain > 0.5) {
    float above = smoothstep(u_horizon - 0.001, u_horizon + 0.002, v_uv.y) * (u_greenInvert > 0.5 ? 1.0 : clamp(voidHere, 0.0, 1.0));
    float t = clamp((v_uv.y - u_horizon) / max(0.001, 1.0 - u_horizon), 0.0, 1.0);
    vec3 sky = mix(u_skyHorizon, u_skyTop, t);
    outCol = mix(outCol, sky, above);
  }
  fragColor = vec4(outCol, 1.0);
}`;


// ---------------------------------------------------------------------------
// P06c preview shader: world-anchored water + wrapped cloud sky.
//
// The shipped FRAG above is left byte-for-byte unchanged and the default route compiles and
// draws only it. With ?atmosphere=on the same full-screen copy/water mask feeds a second
// program: the coastline mask still decides where water is painted; inside it the fragment
// ray is intersected with the z=0 water plane, two world-anchored wave scales are evaluated
// in metres and attenuated by the pixel footprint, and glints come from the world view,
// normal and live light direction. Outside the water mask, sky pixels above the horizon
// (P05 black void or the exact clock background colour) sample wrapped azimuth/elevation
// cloud density; land pixels are never masked in.
// ---------------------------------------------------------------------------
const num = (n) => (Number.isInteger(n) ? `${n}.0` : String(Number(n.toFixed(6))));
const waveGradientGLSL = (name, scale) => {
	const lines = [
		`void grad_${name}(vec2 pos, float mt, float foot, out vec2 g, out float attOut) {`,
		"  float att = 0.0;",
		"  g = vec2(0.0);",
	];
	for (const [i, c] of scale.components.entries()) {
		const k = (2 * Math.PI) / c.wavelengthM;
		const d = [Math.sin((c.directionDeg * Math.PI) / 180), Math.cos((c.directionDeg * Math.PI) / 180)];
		const amp = c.weight * k * scale.slopeGain;
		lines.push(`  float a${i} = waveAtten(foot, ${num(c.wavelengthM)});`);
		lines.push(`  att = max(att, a${i});`);
		lines.push(`  float ph${i} = ${num(k)} * dot(pos, vec2(${num(d[0])}, ${num(d[1])})) - ${num(k * c.speed)} * mt;`);
		lines.push(`  g += vec2(${num(d[0])}, ${num(d[1])}) * (${num(amp)} * cos(ph${i}) * a${i});`);
	}
	lines.push("  attOut = att;", "}");
	return lines.join("\n");
};
const broadRot = (SKYSEA.broad.components[0].directionDeg * Math.PI) / 180;
const fineRot = (SKYSEA.fine.components[0].directionDeg * Math.PI) / 180;
const cloud = SKYSEA.cloud;
const FRAG_PREVIEW = `#version 300 es
precision highp float;
precision highp sampler2D;
in vec2 v_uv;
uniform sampler2D u_src;
uniform sampler2D u_waterTex;
uniform sampler2D u_skyTex;
uniform float u_hasWaterTex;
uniform float u_hasSkyTex;
uniform float u_sun;
uniform float u_horizon;
uniform float u_waterLo;
uniform float u_waterHi;
uniform float u_greenLo;
uniform float u_greenHi;
uniform float u_greenInvert;
uniform vec3 u_deep;
uniform vec3 u_far;
uniform vec3 u_warm;
uniform float u_pathGain;
uniform float u_horizonGain;
uniform vec3 u_edge;
uniform vec3 u_skyTop;
uniform vec3 u_skyHorizon;
uniform float u_skyGain;
uniform float u_time;
uniform float u_swell;
uniform float u_sparkle;
uniform vec3 u_shelf;
uniform vec2 u_shelfFrom;
uniform float u_shelfGain;
uniform vec2 u_shelfTap;
uniform vec3 u_foam;
uniform vec2 u_foamFrom;
uniform float u_foamGain;
uniform float u_cloud;
uniform float u_cloudScale;
uniform float u_cloudDrift;
uniform float u_pixelRatio;
uniform mat4 u_pixLocal;
uniform vec3 u_eyeLocal;
uniform vec3 u_sunDir;
uniform float u_pixelAngle;
uniform vec2 u_cssSize;
uniform float u_worldWater;
uniform float u_skyClouds;
uniform vec3 u_bg;
uniform float u_cloudGain;
uniform float u_cloudAlt;
uniform float u_cloudFade;
uniform float u_cloudEdgeGain;
uniform vec3 u_cloudColor;
out vec4 fragColor;

float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash(i);
  float b = hash(i + vec2(1.0, 0.0));
  float c = hash(i + vec2(0.0, 1.0));
  float d = hash(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

float shelfAt(vec2 uv) {
  return smoothstep(u_shelfFrom.x, u_shelfFrom.y, dot(texture(u_src, uv).rgb, vec3(0.2126, 0.7152, 0.0722)));
}

float waveAtten(float foot, float lambda) {
  float q = foot / lambda;
  return exp(-${num(SKYSEA.attenuationK)} * q * q);
}
${waveGradientGLSL("broad", SKYSEA.broad)}
${waveGradientGLSL("fine", SKYSEA.fine)}

vec3 viewRayLocal(vec2 cssPx) {
  vec4 a = u_pixLocal * vec4(cssPx, 0.0, 1.0);
  vec4 b = u_pixLocal * vec4(cssPx, 1.0, 1.0);
  vec3 pa = a.xyz / max(abs(a.w), 1.0e-9) * sign(a.w);
  vec3 pb = b.xyz / max(abs(b.w), 1.0e-9) * sign(b.w);
  return normalize(pb - pa);
}

vec2 rotate2(vec2 p, float a) {
  float c = cos(a);
  float s = sin(a);
  return vec2(c * p.x - s * p.y, s * p.x + c * p.y);
}

vec3 waterSurface(vec2 pos, float foot, float mt, out float roughOut) {
  if (u_hasWaterTex > 0.5) {
    vec2 pb = rotate2(pos, -${num(broadRot)}) / ${num(SKYSEA.waterPeriodBroadM)} + vec2(0.0, -mt * 0.020);
    vec2 pf = rotate2(pos, -${num(fineRot)}) / ${num(SKYSEA.waterPeriodFineM)} + vec2(0.0, -mt * 0.080);
    vec4 tb = texture(u_waterTex, pb);
    vec4 tf = texture(u_waterTex, pf);
    vec2 nb = tb.rg * 2.0 - 1.0;
    vec2 nf = tf.rg * 2.0 - 1.0;
    float ab = waveAtten(foot, ${num(SKYSEA.waterPeriodBroadM)});
    float af = waveAtten(foot, ${num(SKYSEA.waterPeriodFineM)});
    roughOut = clamp(0.5 * (tb.b + tf.b), 0.05, 0.95);
    return normalize(vec3(-(nb.x * ab * 0.62 + nf.x * af * 0.45), -(nb.y * ab * 0.62 + nf.y * af * 0.45), 1.0));
  }
  vec2 gb;
  vec2 gf;
  float attB;
  float attF;
  grad_broad(pos, mt, foot, gb, attB);
  grad_fine(pos, mt, foot, gf, attF);
  roughOut = 0.42;
  return normalize(vec3(-(gb.x + gf.x), -(gb.y + gf.y), 1.0));
}

float skyHash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float skyNoise(vec2 p, vec2 period) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  vec2 i0 = mod(i, period);
  vec2 i1 = mod(i + vec2(1.0), period);
  float a = skyHash(i0);
  float b = skyHash(vec2(i1.x, i0.y));
  float c = skyHash(vec2(i0.x, i1.y));
  float d = skyHash(i1);
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

float cloudBand(float u, float v, float mt, float band) {
  float su = band < 0.5 ? ${num(cloud.band1Scale[0])} : ${num(cloud.band2Scale[0])};
  float sv = band < 0.5 ? ${num(cloud.band1Scale[1])} : ${num(cloud.band2Scale[1])};
  float drift = band < 0.5 ? ${num(cloud.band1Drift)} : ${num(cloud.band2Drift)};
  float period = su;
  float x = fract(u) * su + mt * drift * su;
  float y = v * sv + band * 3.7 + ${num(cloud.verticalOffset)} + 0.18 * sin(6.2831853 * fract(u) * 3.0 + band * 1.3);
  float n = 0.56 * skyNoise(vec2(x, y), vec2(period, 1.0e4))
          + 0.29 * skyNoise(vec2(x * 2.0, y * 2.0), vec2(period * 2.0, 1.0e4))
          + 0.15 * skyNoise(vec2(x * 4.0, y * 4.0), vec2(period * 4.0, 1.0e4));
  return smoothstep(0.30, 0.48, n);
}

float skyDensity(vec3 dir, float mt) {
  vec3 d = normalize(dir);
  float elev = asin(clamp(d.z, -1.0, 1.0));
  float az = atan(d.x, d.y);
  float u = fract(az / 6.28318530718);
  float v = clamp(elev / 1.57079632679, 0.0, 1.0);
  if (u_hasSkyTex > 0.5) {
    float d1 = texture(u_skyTex, vec2(fract(u + mt * 0.0005), v)).r;
    float d2 = texture(u_skyTex, vec2(fract(u * 0.5 + 0.37 + mt * 0.00015), clamp(v * 0.5 + 0.22, 0.0, 1.0))).r;
    return clamp(d1 * ${num(1 - cloud.bandMix)} + d2 * ${num(cloud.bandMix)}, 0.0, 1.0);
  }
  float d1 = cloudBand(u, v, mt, 0.0);
  float d2 = cloudBand(u, v, mt, 1.0);
  return clamp(d1 * ${num(1 - cloud.bandMix)} + d2 * ${num(cloud.bandMix)}, 0.0, 1.0);
}

vec3 applySky(vec3 skyBase, vec3 dir, float mt) {
  vec3 sunUnit = normalize(u_sunDir);
  vec3 toward = normalize(dir + ${num(cloud.edgeOffset)} * sunUnit);
  float d = skyDensity(dir, mt);
  float dSun = skyDensity(toward, mt);
  float edge = clamp((d - dSun) * u_cloudEdgeGain, 0.0, 1.0);
  float dz = max(dir.z, 0.001);
  float layerHeight = max(1.0, u_cloudAlt - u_eyeLocal.z);
  float dist = layerHeight / dz;
  float fade = exp(-dist / max(1.0, u_cloudFade));
  float dens = d * fade;
  vec3 cloudLit = mix(skyBase, u_cloudColor, 0.82 + 0.16 * edge);
  cloudLit += u_warm * edge * 0.10;
  vec3 cloudShade = mix(skyBase, u_cloudColor, 0.25);
  vec3 cloud = mix(cloudShade, cloudLit, clamp(dens * 1.5 + edge * 0.6, 0.0, 1.0));
  float alpha = clamp((dens * 1.35 + edge * fade * 0.35) * u_cloudGain, 0.0, 1.0);
  return mix(skyBase, cloud, alpha);
}

void main() {
  vec3 src = texture(u_src, v_uv).rgb;
  float blueness = src.b - src.r;
  float greenness = src.g - src.r;
  float lum = dot(src, vec3(0.2126, 0.7152, 0.0722));
  float greenTest = u_greenInvert > 0.5
    ? 1.0 - smoothstep(u_greenLo, u_greenHi, greenness)
    : smoothstep(u_greenLo, u_greenHi, greenness);
  float brightCut = u_greenInvert > 0.5 ? 1.0 - smoothstep(0.52, 0.68, lum) : 1.0;
  float water = smoothstep(u_waterLo, u_waterHi, blueness) * greenTest * brightCut;
  if (u_greenInvert > 0.5) water = smoothstep(0.02, 0.10, water);
  float aboveHorizon = step(u_horizon + 0.004, v_uv.y);
  float voidHere = 1.0 - smoothstep(u_waterLo, u_waterHi, blueness);
  if (u_greenInvert > 0.5) water *= 1.0 - aboveHorizon;
  else water *= 1.0 - aboveHorizon * clamp(voidHere, 0.0, 1.0);

  // Sky mask: above the horizon, the P05 pure-black void or the active clock's own
  // sky/background colour line (MapLibre paints a sky-colour-to-horizon gradient over the
  // clock bg layer). Matching the whole clock sky line, rather than only the flat bg,
  // keeps the preview's water pass off bright sky pixels while land/sea colours stay out.
  float above = smoothstep(u_horizon - 0.001, u_horizon + 0.002, v_uv.y);
  float voidBlack = 1.0 - smoothstep(0.0, 0.012, max(src.r, max(src.g, src.b)));
  float bgDiff = max(abs(src.r - u_bg.r), max(abs(src.g - u_bg.g), abs(src.b - u_bg.b)));
  vec3 skyLineVec = u_skyTop - u_skyHorizon;
  float skyProj = clamp(dot(src - u_skyHorizon, skyLineVec) / max(dot(skyLineVec, skyLineVec), 1.0e-5), 0.0, 1.0);
  vec3 skyLine = u_skyHorizon + skyLineVec * skyProj;
  float lineDist = max(abs(src.r - skyLine.r), max(abs(src.g - skyLine.g), abs(src.b - skyLine.b)));
  float colorMatch = 1.0 - smoothstep(0.035, 0.11, min(lineDist, bgDiff));
  float skyMask = above * max(voidBlack, colorMatch);
  water *= 1.0 - skyMask;

  vec2 cssPx = vec2(v_uv.x * u_cssSize.x, (1.0 - v_uv.y) * u_cssSize.y);
  float t = clamp(v_uv.y / max(0.001, u_horizon), 0.0, 1.0);
  vec3 skyBase = mix(u_skyHorizon, u_skyTop, t);

  if (water < 0.004) {
    vec3 outEarly = src;
    if (u_skyGain > 0.5) {
      // Preserve the P05 black-horizon fix exactly: pure-black void above the horizon gets
      // the active clock's own sky gradient; land, bright pixels and night palettes untouched.
      float aboveFill = smoothstep(u_horizon - 0.001, u_horizon + 0.002, v_uv.y);
      float tFill = clamp((v_uv.y - u_horizon) / max(0.001, 1.0 - u_horizon), 0.0, 1.0);
      vec3 skyFill = mix(u_skyHorizon, u_skyTop, tFill);
      outEarly = mix(outEarly, skyFill, aboveFill * voidBlack);
      if (u_skyClouds > 0.5 && skyMask > 0.001) {
        vec3 dir = viewRayLocal(cssPx);
        vec3 skyCol = applySky(skyBase, dir, u_time);
        outEarly = mix(outEarly, skyCol, skyMask);
      }
    }
    fragColor = vec4(outEarly, 1.0);
    return;
  }

  vec3 sea;
  if (u_worldWater > 0.5) {
    vec3 dir = viewRayLocal(cssPx);
    float dist;
    vec2 pos;
    if (dir.z < -0.0001 && u_eyeLocal.z > 0.0) {
      float td = -u_eyeLocal.z / dir.z;
      if (td > 0.0 && td <= ${num(SKYSEA.maxWaterDistanceM)}) {
        dist = td;
        pos = u_eyeLocal.xy + dir.xy * td;
      } else {
        float h = length(dir.xy);
        vec2 hd = h > 1.0e-5 ? dir.xy / h : vec2(0.0, 1.0);
        dist = ${num(SKYSEA.maxWaterDistanceM)};
        pos = u_eyeLocal.xy + hd * dist;
      }
    } else {
      // Near-parallel / backward ray: distant-water limit, used only inside this water branch.
      float h = length(dir.xy);
      vec2 hd = h > 1.0e-5 ? dir.xy / h : vec2(0.0, 1.0);
      dist = ${num(SKYSEA.maxWaterDistanceM)};
      pos = u_eyeLocal.xy + hd * dist;
    }
    float foot = min(100000.0, (dist * u_pixelAngle) / max(abs(dir.z), 0.001));
    float mt = u_time * u_swell;
    float rough;
    vec3 N = waterSurface(pos, foot, mt, rough);
    float tWorld = clamp(dist / ${num(SKYSEA.maxWaterDistanceM)}, 0.0, 1.0);
    sea = mix(u_deep, u_far, smoothstep(0.04, 1.0, tWorld));
    vec3 V = normalize(u_eyeLocal - vec3(pos, 0.0));
    vec3 L = normalize(u_sunDir);
    float fres = pow(1.0 - max(dot(N, V), 0.0), 4.0);
    // World-anchored wave shading: both scales tilt the normal toward the live light and the
    // view, so broad swell and fine chop read as light/dark water at every clock (including
    // the moonlit night sea), not only as glints. Attenuated by the same pixel footprint.
    vec2 lightH = normalize(L.xy + vec2(1.0e-5));
    vec2 viewH = normalize(V.xy + vec2(1.0e-5));
    float waveShade = clamp(dot(N.xy, lightH) * 1.35 + dot(N.xy, viewH) * 1.15, -0.9, 0.9);
    sea *= 1.0 + waveShade * 0.65;
    vec3 skyReflect = mix(u_far, u_skyTop, 0.35);
    sea += skyReflect * max(waveShade, 0.0) * 0.20;
    sea = mix(sea, skyReflect, fres * 0.12);
    vec3 H = normalize(L + V);
    float nh = max(dot(N, H), 0.0);
    float r = clamp(rough, 0.05, 0.95);
    float shin = mix(360.0, 40.0, r);
    float specBroad = pow(nh, max(8.0, shin * 0.28)) * 0.35;
    float specTight = pow(nh, shin) * 2.2;
    float specSpark = pow(nh, shin * 3.2) * 3.2;
    float glint = (specBroad + specTight + specSpark) * u_sparkle * 1.6;
    vec3 glintCol = mix(vec3(1.0, 0.98, 0.92), u_warm, 0.18);
    sea = mix(sea, glintCol, clamp(glint, 0.0, 0.9));
    sea = mix(sea, u_warm, pow(nh, 12.0) * u_pathGain * 0.55);
    // Shore shelf/foam still come only from the style's shallow/surf lines read from the copy.
    float shelf = shelfAt(v_uv);
    shelf = max(shelf, shelfAt(v_uv + vec2(u_shelfTap.x, 0.0)));
    shelf = max(shelf, shelfAt(v_uv - vec2(u_shelfTap.x, 0.0)));
    shelf = max(shelf, shelfAt(v_uv + vec2(0.0, u_shelfTap.y)));
    shelf = max(shelf, shelfAt(v_uv - vec2(0.0, u_shelfTap.y)));
    shelf *= u_shelfGain;
    float foam = smoothstep(u_foamFrom.x, u_foamFrom.y, lum) * u_foamGain;
    sea = mix(sea, u_shelf, shelf);
    sea = mix(sea, u_foam, foam);
    if (u_cloud > 0.0) {
      vec2 q = pos * (u_cloudScale / 180.0) + vec2(u_time * u_cloudDrift, u_time * u_cloudDrift * 0.55);
      float cs = vnoise(q) * 0.62 + vnoise(q * 2.1 + 11.3) * 0.26 + vnoise(q * 4.3 + 3.7) * 0.12;
      sea *= 1.0 - u_cloud * smoothstep(0.30, 0.74, cs);
    }
  } else {
    // Sky-only isolation keeps the legacy screen-shading sea path underneath the new sky.
    sea = mix(u_deep, u_far, smoothstep(0.45, 1.0, t));
    float driving = step(0.0001, u_swell);
    float swellPhase = u_time * u_swell;
    sea *= 1.0 + driving * 0.042 * sin(v_uv.y * 22.0 + sin(v_uv.x * 9.0 + swellPhase * 0.23) * 1.4 + swellPhase) * mix(0.55, 1.0, t);
    float spread = mix(0.10, 0.030, t);
    float dx = (v_uv.x - u_sun) / spread;
    float path = exp(-dx * dx);
    float nearHorizon = pow(smoothstep(0.18, 1.0, t), 2.0);
    sea = mix(sea, u_warm, path * nearHorizon * u_pathGain);
    float shelf = shelfAt(v_uv);
    shelf = max(shelf, shelfAt(v_uv + vec2(u_shelfTap.x, 0.0)));
    shelf = max(shelf, shelfAt(v_uv - vec2(u_shelfTap.x, 0.0)));
    shelf = max(shelf, shelfAt(v_uv + vec2(0.0, u_shelfTap.y)));
    shelf = max(shelf, shelfAt(v_uv - vec2(0.0, u_shelfTap.y)));
    shelf *= u_shelfGain;
    float foam = smoothstep(u_foamFrom.x, u_foamFrom.y, lum) * u_foamGain;
    sea = mix(sea, u_shelf, shelf);
    sea = mix(sea, u_foam, foam);
    if (u_cloud > 0.0) {
      vec2 q = v_uv * u_cloudScale + vec2(u_time * u_cloudDrift, u_time * u_cloudDrift * 0.55);
      float cs = vnoise(q) * 0.62 + vnoise(q * 2.1 + 11.3) * 0.26 + vnoise(q * 4.3 + 3.7) * 0.12;
      sea *= 1.0 - u_cloud * smoothstep(0.30, 0.74, cs);
    }
    if (u_sparkle > 0.0) {
      float cell = mix(6.0, 3.5, t) * u_pixelRatio;
      vec2 g = gl_FragCoord.xy / cell;
      vec2 id = floor(g);
      vec2 f = fract(g) - 0.5;
      float h = hash(id);
      float gate = step(0.64, hash(id + 17.0));
      float tw = pow(max(0.0, sin(u_time * (1.9 + 3.1 * h) + h * 6.2832)), 5.0);
      float on = gate * smoothstep(0.15, 0.45, tw);
      float glint = 1.0 - smoothstep(0.36, 0.58, length(f));
      float gx = clamp(u_sun, 0.30, 0.80);
      float field = exp(-pow((v_uv.x - gx) / 0.16, 2.0)) * smoothstep(0.30, 0.72, t);
      sea = mix(sea, vec3(1.0, 0.98, 0.92), on * tw * glint * field * u_sparkle * 3.0);
    }
  }
  float bandOffset = u_skyGain > 0.5 ? 0.006 : 0.004;
  float bandWidth = u_skyGain > 0.5 ? 0.004 : 0.012;
  float dy = (v_uv.y - (u_horizon - bandOffset)) / bandWidth;
  float band = exp(-dy * dy);
  float edgeHere = u_greenInvert > 0.5 ? 1.0 : clamp(voidHere, 0.0, 1.0);
  sea = mix(sea, u_edge, band * u_horizonGain * edgeHere);
  vec3 outCol = mix(src, sea, water);
  if (u_skyGain > 0.5) {
    float aboveSky = smoothstep(u_horizon - 0.001, u_horizon + 0.002, v_uv.y) * (u_greenInvert > 0.5 ? 1.0 : clamp(voidHere, 0.0, 1.0));
    float tSky = clamp((v_uv.y - u_horizon) / max(0.001, 1.0 - u_horizon), 0.0, 1.0);
    vec3 sky = mix(u_skyHorizon, u_skyTop, tSky);
    outCol = mix(outCol, sky, aboveSky);
  }
  fragColor = vec4(outCol, 1.0);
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
		edge: [0.49, 0.641, 0.616], pathGain: 0.50, horizonGain: 0.5, greenInvert: 0,
		skyGain: 0, skyTop: [0, 0, 0], skyHorizon: [0, 0, 0],
		shelf: null, shelfFrom: [0.62, 0.73], shelfGain: 0, foam: null, foamFrom: [0.79, 0.86], foamGain: 0,
		cloud: 0, cloudScale: 2.6, cloudDrift: 0.02,
	},
	model: {
		waterLo: 0.012, waterHi: 0.040, greenLo: 0.055, greenHi: 0.075,
		deep: [0.0005, 0.0012, 0.0018], far: [0.004, 0.010, 0.013], warm: [1.0, 0.80, 0.52],
		edge: [0.90, 0.87, 0.76], pathGain: 0.55, horizonGain: 1.0, greenInvert: 1,
		shelf: null, shelfFrom: [0.62, 0.73], shelfGain: 0, foam: null, foamFrom: [0.79, 0.86], foamGain: 0,
		cloud: 0, cloudScale: 4.2, cloudDrift: 0.02,
	},
};

const UNIFORM_NAMES = [
	"u_src", "u_sun", "u_horizon", "u_waterLo", "u_waterHi", "u_greenLo", "u_greenHi", "u_greenInvert",
	"u_deep", "u_far", "u_warm", "u_pathGain", "u_horizonGain", "u_edge", "u_skyTop", "u_skyHorizon",
	"u_skyGain", "u_time", "u_swell", "u_sparkle", "u_shelf", "u_shelfFrom", "u_shelfGain", "u_shelfTap",
	"u_foam", "u_foamFrom", "u_foamGain", "u_cloud", "u_cloudScale", "u_cloudDrift", "u_pixelRatio",
	// preview-only
	"u_waterTex", "u_skyTex", "u_hasWaterTex", "u_hasSkyTex", "u_pixLocal", "u_eyeLocal", "u_sunDir", "u_pixelAngle", "u_cssSize", "u_worldWater", "u_skyClouds",
	"u_bg", "u_cloudGain", "u_cloudAlt", "u_cloudFade", "u_cloudEdgeGain", "u_cloudColor",
];

function linkProgram(gl, fragSource) {
	const vs = compile(gl, gl.VERTEX_SHADER, VERT);
	const fs = compile(gl, gl.FRAGMENT_SHADER, fragSource);
	const prog = gl.createProgram();
	gl.attachShader(prog, vs);
	gl.attachShader(prog, fs);
	gl.linkProgram(prog);
	if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
	return prog;
}

function locationsFor(gl, prog) {
	const loc = { a_pos: gl.getAttribLocation(prog, "a_pos") };
	for (const name of UNIFORM_NAMES) loc[name] = gl.getUniformLocation(prog, name);
	return loc;
}

const normalizeMode = (mode) => (mode === "water" || mode === "sky" || mode === "both" ? mode : mode ? "both" : null);

export function createSeaLayer(options) {
	const opts = Object.assign({ id: "atlas-sea", enabled: () => true, sunAzimuth: 110 }, options || {});
	const mode0 = normalizeMode(opts.preview);
	const preview = Boolean(mode0);
	const state = {
		map: null, gl: null, program: null, loc: {}, previewProgram: null, previewLoc: null, quad: null,
		srcTex: null, fallbackTex: null, waterTex: null, skyTex: null, width: 0, height: 0,
		look: "landscape", preview, mode: mode0 || "both", originMerc: null,
		assetsDiag: {
			sea: { requested: false, loaded: false, error: null, bytes: 0, width: 0, height: 0, decodedBytes: 0 },
			sky: { requested: false, loaded: false, error: null, bytes: 0, width: 0, height: 0, decodedBytes: 0 },
			errors: [],
		},
		stats: { frames: 0, copies: 0, draws: 0, width: 0, height: 0, enabled: true },
		/** -1: the shipped zoom/travel gate; 0/1: forced by the measurement harness only. */
		force: -1,
		disposed: false,
	};

	const layer = {
		id: opts.id,
		type: "custom",
		renderingMode: "2d",

		onAdd(map, gl) {
			state.map = map;
			state.gl = gl;
			const centre = map.getCenter?.();
			state.originMerc = centre ? lngLatToMercator(centre.lng, centre.lat) : [0.5, 0.5];
			state.program = linkProgram(gl, FRAG);
			state.loc = locationsFor(gl, state.program);
			if (state.preview) {
				state.previewProgram = linkProgram(gl, FRAG_PREVIEW);
				state.previewLoc = locationsFor(gl, state.previewProgram);
				state.fallbackTex = gl.createTexture();
				gl.bindTexture(gl.TEXTURE_2D, state.fallbackTex);
				gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([128, 128, 255, 255]));
				gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
				gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
				state.assetsDiag.sea.requested = Boolean(opts.assets?.sea?.url);
				state.assetsDiag.sky.requested = Boolean(opts.assets?.sky?.url);
				if (opts.assets && (opts.assets.sea?.url || opts.assets.sky?.url)) {
					loadSkySeaTextures(gl, opts.assets)
						.then((res) => {
							if (state.disposed) {
								if (res.sea?.texture) gl.deleteTexture(res.sea.texture);
								if (res.sky?.texture) gl.deleteTexture(res.sky.texture);
								return;
							}
							if (res.sea) { state.waterTex = res.sea; Object.assign(state.assetsDiag.sea, { loaded: true, bytes: res.sea.bytes, width: res.sea.width, height: res.sea.height, decodedBytes: res.sea.decodedBytes, format: res.sea.format }); }
							if (res.sky) { state.skyTex = res.sky; Object.assign(state.assetsDiag.sky, { loaded: true, bytes: res.sky.bytes, width: res.sky.width, height: res.sky.height, decodedBytes: res.sky.decodedBytes, format: res.sky.format }); }
							if (res.errors?.length) { state.assetsDiag.errors = res.errors.slice(); state.assetsDiag.sea.error = res.errors.find((e) => e.startsWith("sea:")) ?? null; state.assetsDiag.sky.error = res.errors.find((e) => e.startsWith("sky:")) ?? null; }
							map.triggerRepaint?.();
						})
						.catch((error) => { state.assetsDiag.errors.push(String(error?.message ?? error).slice(0, 120)); });
				}
			}
			state.quad = gl.createBuffer();
			gl.bindBuffer(gl.ARRAY_BUFFER, state.quad);
			gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1, 1]), gl.STATIC_DRAW);
		},

		render(gl, args) {
			const forced = state.force;
			if (forced === 0 || (forced !== 1 && typeof opts.enabled === "function" && !opts.enabled())) {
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
			const look = state.look === "model" && opts.palette ? { ...LOOKS.model, ...opts.palette } : LOOKS[state.look] || LOOKS.landscape;
			const az = (opts.sunAzimuth * Math.PI) / 180;
			const centre = map.getCenter();
			const lat = centre.lat;
			const dLng = (3000 * Math.sin(az)) / (111320 * Math.cos((lat * Math.PI) / 180));
			const dLat = (3000 * Math.cos(az)) / 110574;
			const sunPoint = map.project([centre.lng + dLng, lat + dLat]);
			const sunX = Math.min(1.4, Math.max(-0.4, sunPoint.x / Math.max(1, map.getCanvas().clientWidth)));
			// The visible horizon: the landscape keeps the walk's shipped projection
			// (0.5 - 1.5/tan(pitch) from the top). The model uses the far edge of the sea the
			// basemap has tiles for, because at 70 deg the geometric horizon is off-frame and
			// the sky band needs a real edge. A point 12 km out projects to that edge on the
			// water at both 70 and 78 deg, and moves correctly with pitch and bearing. In uv,
			// 0 is the bottom of the canvas.
			const pitch = Math.max(1, map.getPitch()) * (Math.PI / 180);
			let horizon = Math.min(1.0, 0.5 + 1.5 / Math.tan(pitch));
			if (state.look === "model") {
				const bearing = (map.getBearing() * Math.PI) / 180;
				const farLng = centre.lng + (12000 * Math.sin(bearing)) / (111320 * Math.cos((lat * Math.PI) / 180));
				const farLat = lat + (12000 * Math.cos(bearing)) / 110574;
				const far = map.project([farLng, farLat]);
				horizon = Math.min(1.0, Math.max(0.0, 1 - far.y / Math.max(1, map.getCanvas().clientHeight)));
			}
			state.stats.sunX = +sunX.toFixed(3);
			state.stats.horizon = +horizon.toFixed(3);

			const prog = state.preview ? state.previewProgram : state.program;
			const loc = state.preview ? state.previewLoc : state.loc;
			gl.useProgram(prog);
			gl.disable(gl.DEPTH_TEST);
			gl.depthMask(false);
			gl.disable(gl.BLEND);
			gl.disable(gl.CULL_FACE);
			gl.activeTexture(gl.TEXTURE0);
			gl.bindTexture(gl.TEXTURE_2D, state.srcTex);
			gl.uniform1i(loc.u_src, 0);
			gl.uniform1f(loc.u_sun, sunX);
			gl.uniform1f(loc.u_horizon, horizon);
			gl.uniform1f(loc.u_waterLo, look.waterLo);
			gl.uniform1f(loc.u_waterHi, look.waterHi);
			gl.uniform1f(loc.u_greenLo, look.greenLo);
			gl.uniform1f(loc.u_greenHi, look.greenHi);
			gl.uniform1f(loc.u_greenInvert, look.greenInvert);
			gl.uniform3f(loc.u_deep, look.deep[0], look.deep[1], look.deep[2]);
			gl.uniform3f(loc.u_far, look.far[0], look.far[1], look.far[2]);
			gl.uniform3f(loc.u_warm, look.warm[0], look.warm[1], look.warm[2]);
			gl.uniform1f(loc.u_pathGain, look.pathGain);
			gl.uniform1f(loc.u_horizonGain, look.horizonGain);
			gl.uniform3f(loc.u_edge, look.edge[0], look.edge[1], look.edge[2]);
			const skyTop = look.skyTop || [0, 0, 0];
			const skyHorizon = look.skyHorizon || [0, 0, 0];
			gl.uniform3f(loc.u_skyTop, skyTop[0], skyTop[1], skyTop[2]);
			gl.uniform3f(loc.u_skyHorizon, skyHorizon[0], skyHorizon[1], skyHorizon[2]);
			gl.uniform1f(loc.u_skyGain, look.skyGain || 0);
			// The shelf and foam: the clock's own `shallow`/`surf` colours, and the gains that
			// let the pass keep the geometry drawn under it. A key with no shelf is a sea with
			// no lit shelf (night), so the defaults are 0 and the frame is untouched.
			const shelf = look.shelf || [0, 0, 0];
			const foam = look.foam || [0, 0, 0];
			const shelfFrom = look.shelfFrom || [0.62, 0.73];
			const foamFrom = look.foamFrom || [0.79, 0.86];
			gl.uniform3f(loc.u_shelf, shelf[0], shelf[1], shelf[2]);
			gl.uniform1f(loc.u_shelfGain, Number(look.shelfGain) || 0);
			gl.uniform2f(loc.u_shelfFrom, shelfFrom[0], shelfFrom[1]);
			// The shelf is carried six CSS pixels into the water, so the band reads from the
			// shore out to ~12 px instead of the line's own 4-6 px on the water side.
			const cssW = Math.max(1, map.getCanvas().clientWidth);
			const cssH = Math.max(1, map.getCanvas().clientHeight);
			const tap = Number(look.shelfTap) || 9;
			gl.uniform2f(loc.u_shelfTap, tap / cssW, tap / cssH);
			gl.uniform3f(loc.u_foam, foam[0], foam[1], foam[2]);
			gl.uniform1f(loc.u_foamGain, Number(look.foamGain) || 0);
			gl.uniform2f(loc.u_foamFrom, foamFrom[0], foamFrom[1]);
			gl.uniform1f(loc.u_cloud, Number(look.cloud) || 0);
			gl.uniform1f(loc.u_cloudScale, Number(look.cloudScale) || 2.6);
			gl.uniform1f(loc.u_cloudDrift, Number(look.cloudDrift) || 0.02);
			gl.uniform1f(loc.u_pixelRatio, width / Math.max(1, map.getCanvas().clientWidth));
			// Ambient motion: only when a driver supplies a clock. Without one every term is 0.
			const time = typeof opts.time === "function" ? Number(opts.time()) || 0 : 0;
			gl.uniform1f(loc.u_time, time);
			gl.uniform1f(loc.u_swell, typeof opts.time === "function" ? Number(look.swell) || 0 : 0);
			gl.uniform1f(loc.u_sparkle, state.preview ? Number(look.sparkle) || 0 : typeof opts.time === "function" ? Number(look.sparkle) || 0 : 0);

			if (state.preview) {
				const tr = map.transform;
				const pixInv = tr?._pixelMatrixInverse;
				const worldSize = Number(tr?.worldSize) || 1;
				const metresPerMerc = 2 * Math.PI * 6371008.8 * Math.cos((lat * Math.PI) / 180);
				const origin = state.originMerc || [0.5, 0.5];
				const cp = tr?.cameraPosition || [0, 0, 0];
				const eyeLocal = [
					(cp[0] / worldSize - origin[0]) * metresPerMerc,
					-(cp[1] / worldSize - origin[1]) * metresPerMerc,
					Number(cp[2]) || 0,
				];
				const pixLocal = pixInv ? composePixelToLocalMatrix(pixInv, worldSize, origin, lat) : null;
				const fov = Number(tr?.fovInRadians) || (Number(tr?.fov) * Math.PI) / 180 || 0.6435011087932844;
				const pixelAngle = (2 * Math.tan(fov / 2)) / Math.max(1, height);
				const elev = Number.isFinite(Number(opts.sunElevation)) ? Number(opts.sunElevation) : 20;
				const sunDir = sunVector(Number(opts.sunAzimuth) || 0, elev);
				const bg = look.bg || [0.9, 0.9, 0.9];
				const cloudColor = look.cloudColor || [1, 0.98, 0.94];
				const cloudGain = look.cloudGain === undefined ? 0.8 : Number(look.cloudGain) || 0;
				const waterBit = state.mode === "water" || state.mode === "both" ? 1 : 0;
				const skyBit = state.mode === "sky" || state.mode === "both" ? 1 : 0;
				const bindTex = (unit, tex) => {
					gl.activeTexture(gl.TEXTURE0 + unit);
					gl.bindTexture(gl.TEXTURE_2D, tex || state.fallbackTex);
				};
				bindTex(1, state.waterTex?.texture);
				bindTex(2, state.skyTex?.texture);
				gl.activeTexture(gl.TEXTURE0);
				gl.uniform1i(loc.u_waterTex, 1);
				gl.uniform1i(loc.u_skyTex, 2);
				gl.uniform1f(loc.u_hasWaterTex, state.waterTex ? 1 : 0);
				gl.uniform1f(loc.u_hasSkyTex, state.skyTex ? 1 : 0);
				if (pixLocal) gl.uniformMatrix4fv(loc.u_pixLocal, false, new Float32Array(pixLocal));
				gl.uniform3f(loc.u_eyeLocal, eyeLocal[0], eyeLocal[1], eyeLocal[2]);
				gl.uniform3f(loc.u_sunDir, sunDir[0], sunDir[1], sunDir[2]);
				gl.uniform1f(loc.u_pixelAngle, pixelAngle);
				gl.uniform2f(loc.u_cssSize, cssW, cssH);
				gl.uniform1f(loc.u_worldWater, waterBit);
				gl.uniform1f(loc.u_skyClouds, skyBit);
				gl.uniform3f(loc.u_bg, bg[0], bg[1], bg[2]);
				gl.uniform1f(loc.u_cloudGain, cloudGain);
				gl.uniform1f(loc.u_cloudAlt, Number(look.cloudAlt) || SKYSEA.cloud.heightM);
				gl.uniform1f(loc.u_cloudFade, Number(look.cloudFade) || SKYSEA.cloud.fadeM);
				gl.uniform1f(loc.u_cloudEdgeGain, Number(look.cloudEdgeGain) || SKYSEA.cloud.edgeGain);
				gl.uniform3f(loc.u_cloudColor, cloudColor[0], cloudColor[1], cloudColor[2]);
				state.stats.mode = state.mode;
				state.stats.waterBit = waterBit;
				state.stats.skyBit = skyBit;
			}

			gl.bindBuffer(gl.ARRAY_BUFFER, state.quad);
			gl.enableVertexAttribArray(loc.a_pos);
			gl.vertexAttribPointer(loc.a_pos, 2, gl.FLOAT, false, 8, 0);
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

		/** Merge the clock's sea palette; the shader reads it on the next settled frame. */
		setPalette(palette) {
			opts.palette = { ...(opts.palette || {}), ...(palette || {}) };
			state.map?.triggerRepaint();
		},

		setSunAzimuth(deg) {
			const n = Number(deg);
			opts.sunAzimuth = Number.isFinite(n) ? n : 110;
			state.map?.triggerRepaint();
		},

		/** Live sun/moon direction: azimuth clockwise from north, elevation above horizon. */
		setSun(azimuthDeg, elevationDeg) {
			const a = Number(azimuthDeg);
			const e = Number(elevationDeg);
			if (Number.isFinite(a)) opts.sunAzimuth = a;
			if (Number.isFinite(e)) opts.sunElevation = e;
			state.map?.triggerRepaint();
		},

		/** Harness/evidence only: isolate world water or wrapped sky behind the preview flag. */
		setPreviewMode(mode) {
			const next = normalizeMode(mode);
			if (!next || !state.preview) return;
			state.mode = next;
			state.map?.triggerRepaint();
		},

		/**
		 * Harness only: force the pass on or off for a paired frame-time measurement at one
		 * camera. `null` returns to the shipped zoom/travel gate.
		 */
		setEnabled(on) {
			state.force = on === null || on === undefined ? -1 : on ? 1 : 0;
			state.map?.triggerRepaint();
		},

		getStats() {
			return {
				...state.stats,
				look: state.look,
				sunAzimuth: opts.sunAzimuth,
				sunElevation: Number.isFinite(Number(opts.sunElevation)) ? Number(opts.sunElevation) : 20,
				preview: state.preview,
				previewMode: state.preview ? state.mode : null,
				hasWaterTex: Boolean(state.waterTex),
				hasSkyTex: Boolean(state.skyTex),
				assets: state.preview ? JSON.parse(JSON.stringify(state.assetsDiag)) : null,
				originMerc: state.originMerc ? [...state.originMerc] : null,
			};
		},

		onRemove(map, gl) {
			state.disposed = true;
			if (state.srcTex) gl.deleteTexture(state.srcTex);
			if (state.fallbackTex) gl.deleteTexture(state.fallbackTex);
			if (state.waterTex?.texture) gl.deleteTexture(state.waterTex.texture);
			if (state.skyTex?.texture) gl.deleteTexture(state.skyTex.texture);
			if (state.quad) gl.deleteBuffer(state.quad);
			if (state.program) gl.deleteProgram(state.program);
			if (state.previewProgram) gl.deleteProgram(state.previewProgram);
		},
	};
	return layer;
}
