/**
 * P07b shared world B preview: lazy Three.js MapLibre custom layer.
 *
 * This is the ONLY module that imports three (dynamic `import("three")`), and it is itself
 * dynamically imported by map-client only after useful geography when `?world=shared|three`.
 * It renders the same P06a seam-block mesh + P06b facade/roof/canopy kit through a matrix-driven
 * THREE.Camera on MapLibre's own canvas/GL context. No second canvas, context, loop, setSize,
 * setPixelRatio, shadow target or forced context loss.
 */
import { isAbortedFetch } from "../abort.ts";
import { buildWorldMesh } from "../world/mesh.ts";
import {
	buildSharedArchitecture,
	buildSharedArchitectureByMaterial,
	buildSharedFoliage,
	buildSharedFoliageInstanced,
	buildSharedRecessTrim,
	buildPropTemplate,
	type SharedFoliageRecord,
	type SharedPropTemplate,
} from "./geometry.ts";
import { parseWorldEnhancements, WORLD_ENHANCEMENT_IDS, WORLD_ENHANCEMENT_INFO, isWorldEnhancementId, enhancementListString, type WorldEnhancementId, type WorldEnhancements } from "./enhancements.ts";
import { nativeOwnershipFilter, nativeOwnershipKeys } from "../world/diagnostics.ts";
import { lonLatToENU, projectionOf } from "../world/fixture.ts";
import { WORLD_KIT, WORLD_KIT_ENTRIES } from "../world/kit-manifest.ts";
import { lightContractFor, ANISOTROPY_CAP } from "../world/materials.ts";
import {
	ingestSourceFeatures,
	completeTupleFootprints,
	fixtureFromFootprints,
	emptyDynamicFixture,
	dynamicTreeBounds,
	treeTileRangeForBounds,
	hashStable,
	type DynamicFootprint,
	type DynamicIngest,
} from "./dynamic.ts";
import {
	composeClipFromLocal,
	invert4,
	localToLngLat,
	ndcToCss,
	projectLocalToCss,
	projectRaisedWithBase,
	projectionSupported,
	mulVec4,
	type Vec3,
} from "./projection.ts";
import {
	captureGLState,
	restoreGLState,
	diffGLState,
	framebufferPolicy,
	snapshotDigest,
	SENTINEL,
	sentinelPixelsMatch,
} from "./context.ts";

const ARCH_VERT = `precision highp float;
in vec3 position;
in vec3 a_nrm;
in vec2 a_uv;
in vec4 a_rect;
in vec2 a_period;
in vec2 a_offset;
in vec4 a_flags;
in vec4 a_meta;
uniform mat4 u_matrix;
out vec3 v_nrm;
out vec3 v_pos;
out vec2 v_uv;
out vec4 v_rect;
out vec2 v_period;
out vec2 v_offset;
out vec4 v_flags;
out vec4 v_meta;
void main() {
  gl_Position = u_matrix * vec4(position, 1.0);
  v_nrm = a_nrm;
  v_pos = position;
  v_uv = a_uv;
  v_rect = a_rect;
  v_period = a_period;
  v_offset = a_offset;
  v_flags = a_flags;
  v_meta = a_meta;
}`;

const ARCH_FRAG = `precision highp float;
precision highp sampler2D;
in vec3 v_nrm;
in vec3 v_pos;
in vec2 v_uv;
in vec4 v_rect;
in vec2 v_period;
in vec2 v_offset;
in vec4 v_flags;
in vec4 v_meta;
uniform sampler2D u_albedo;
uniform sampler2D u_mask;
uniform vec3 u_camPosENU;
uniform vec3 u_lightDir;
uniform vec3 u_sunColor;
uniform vec3 u_skyColor;
uniform float u_sunIntensity;
uniform float u_skyFill;
uniform float u_contactSun;
uniform float u_contactSky;
uniform float u_opacity;
uniform float u_hiStrength;
uniform float u_hiShininess;
uniform float u_roughFloor;
uniform float u_recessRelief;
uniform float u_weathering;
uniform float u_lighting;
uniform float u_roofscape;
uniform float u_diagMode;
uniform int u_boxCount;
uniform vec4 u_boxes[8];
uniform vec2 u_boxZ[8];
out vec4 outColor;

vec3 srgbToLinear(vec3 c) {
  return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(vec3(0.04045), c));
}
float linearToSrgb1(float x) {
  x = clamp(x, 0.0, 1.0);
  return x <= 0.0031308 ? x * 12.92 : 1.055 * pow(x, 1.0 / 2.4) - 0.055;
}
vec3 linearToSrgb(vec3 c) { return vec3(linearToSrgb1(c.r), linearToSrgb1(c.g), linearToSrgb1(c.b)); }

float hash31(vec3 p) {
  p = fract(p * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.x + p.y) * p.z);
}
float noise3(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float n000 = hash31(i + vec3(0.0, 0.0, 0.0));
  float n100 = hash31(i + vec3(1.0, 0.0, 0.0));
  float n010 = hash31(i + vec3(0.0, 1.0, 0.0));
  float n110 = hash31(i + vec3(1.0, 1.0, 0.0));
  float n001 = hash31(i + vec3(0.0, 0.0, 1.0));
  float n101 = hash31(i + vec3(1.0, 0.0, 1.0));
  float n011 = hash31(i + vec3(0.0, 1.0, 1.0));
  float n111 = hash31(i + vec3(1.0, 1.0, 1.0));
  float nx00 = mix(n000, n100, f.x);
  float nx10 = mix(n010, n110, f.x);
  float nx01 = mix(n001, n101, f.x);
  float nx11 = mix(n011, n111, f.x);
  return mix(mix(nx00, nx10, f.y), mix(nx01, nx11, f.y), f.z);
}

bool rayBox(vec3 ro, vec3 rd, vec3 mn, vec3 mx, out float tHit) {
  vec3 inv = 1.0 / (rd + vec3(1.0e-6) * step(rd, vec3(0.0)));
  vec3 t0 = (mn - ro) * inv;
  vec3 t1 = (mx - ro) * inv;
  vec3 tmin3 = min(t0, t1);
  vec3 tmax3 = max(t0, t1);
  float tmin = max(max(tmin3.x, tmin3.y), tmin3.z);
  float tmax = min(min(tmax3.x, tmax3.y), tmax3.z);
  tHit = tmin;
  return tmax >= max(tmin, 0.0);
}

float sunVisibility(vec3 pos, vec3 n) {
  if (u_lighting < 0.5) return 1.0;
  vec3 L = normalize(u_lightDir);
  if (L.z <= 0.015) return 1.0;
  vec3 ro = pos + n * 0.18 + L * 0.02;
  vec3 up = abs(L.z) < 0.95 ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0);
  vec3 tx = normalize(cross(up, L));
  vec3 ty = cross(L, tx);
  float lit = 0.0;
  for (int s = 0; s < 3; s++) {
    vec2 off = s == 0 ? vec2(0.0) : (s == 1 ? tx.xy : ty.xy) * 0.055;
    vec3 rd = normalize(L + vec3(off, 0.0));
    bool occluded = false;
    for (int i = 0; i < 8; i++) {
      if (i >= u_boxCount) break;
      if (abs(float(i) - v_meta.w) < 0.5) continue;
      vec3 mn = vec3(u_boxes[i].x, u_boxes[i].y, u_boxZ[i].x);
      vec3 mx = vec3(u_boxes[i].z, u_boxes[i].w, u_boxZ[i].y);
      if (mn.x >= mx.x || mn.y >= mx.y || mn.z >= mx.z) continue;
      float tHit;
      if (rayBox(ro, rd, mn, mx, tHit) && tHit > 0.05) { occluded = true; break; }
    }
    if (!occluded) lit += 1.0;
  }
  return lit / 3.0;
}

float skyVisibility(vec3 pos, vec3 n) {
  if (u_lighting < 0.5) return 1.0;
  vec3 bent = normalize(n + vec3(0.0, 0.0, 0.55));
  vec3 ro = pos + n * 0.20;
  for (int i = 0; i < 8; i++) {
    if (i >= u_boxCount) break;
    if (abs(float(i) - v_meta.w) < 0.5) continue;
    vec3 mn = vec3(u_boxes[i].x, u_boxes[i].y, u_boxZ[i].x);
    vec3 mx = vec3(u_boxes[i].z, u_boxes[i].w, u_boxZ[i].y);
    if (mn.x >= mx.x || mn.y >= mx.y || mn.z >= mx.z) continue;
    float tHit;
    if (rayBox(ro, bent, mn, mx, tHit) && tHit > 0.05) return 0.62;
  }
  return 1.0;
}

void main() {
  int matId = int(floor(v_meta.y + 0.5));
  float seed = v_meta.x;
  float fu, fv;
  if (v_flags.w > 0.5) {
    fu = fract(v_uv.x);
    fv = fract(v_uv.y);
  } else {
    float phaseU = 0.0;
    float mirrorU = 1.0;
    if (matId == 0 || matId == 1) {
      phaseU = fract(seed * 37.0 + float(matId) * 0.377);
      mirrorU = fract(seed * 113.0 + float(matId) * 0.219) < 0.5 ? -1.0 : 1.0;
    } else if (matId == 3 || matId == 4) {
      phaseU = fract(seed * 29.0 + float(matId) * 0.413) * 0.25;
    }
    fu = fract((v_uv.x + v_offset.x * v_period.x) / v_period.x + phaseU);
    if (mirrorU < 0.0) fu = 1.0 - fu;
    fv = fract((v_uv.y + v_offset.y * v_period.y) / v_period.y);
    if (v_flags.x > 0.5) fv = 1.0 - fv;
  }
  vec2 auv = vec2(mix(v_rect.x, v_rect.z, fu), mix(v_rect.y, v_rect.w, fv));
  vec3 albedoLin = srgbToLinear(texture(u_albedo, auv, -0.65).rgb);
  float maskMode = floor(v_flags.y + 0.5);
  if (u_weathering > 0.5 && (matId == 3 || matId == 4)) {
    float fu2 = fract((v_uv.x + v_offset.x * v_period.x + 17.3) / v_period.x);
    float fv2 = fract((v_uv.y + v_offset.y * v_period.y + 9.1) / v_period.y);
    if (v_flags.x > 0.5) fv2 = 1.0 - fv2;
    vec2 auv2 = vec2(mix(v_rect.x, v_rect.z, fu2), mix(v_rect.y, v_rect.w, fv2));
    vec3 albedo2 = srgbToLinear(texture(u_albedo, auv2, -0.65).rgb);
    float mixAmt = clamp(0.30 + 0.12 * noise3(v_pos * 0.085 + vec3(seed * 9.0)), 0.0, 0.44);
    albedoLin = mix(albedoLin, albedo2, mixAmt);
  }
  float sunOcc = 1.0, skyOcc = 1.0;
  vec3 wallMask = vec3(0.0);
  if (maskMode > 0.5 && maskMode < 1.5) {
    wallMask = texture(u_mask, auv, -0.65).rgb;
    float om = wallMask.r;
    sunOcc = 1.0 - om * (1.0 - u_contactSun);
    skyOcc = 1.0 - om * (1.0 - u_contactSky);
    if (u_recessRelief > 0.5) {
      sunOcc *= 1.0 - wallMask.g * 0.18;
      skyOcc *= 1.0 - wallMask.g * 0.10;
    }
  } else if (maskMode > 1.5) {
    sunOcc = u_contactSun;
    skyOcc = u_contactSky;
  }
  vec3 n = normalize(v_nrm);
  float hemi = 0.5 + 0.5 * n.z;
  if (u_diagMode > 0.5 && u_diagMode < 1.5) {
    // P07d diagnostic clay: geometry, normals and cavity only; no texture sample contribution.
    float clayNl = max(dot(n, u_lightDir), 0.0);
    float cavity = clamp(v_meta.z, 0.0, 1.0);
    vec3 clay = vec3(0.56, 0.53, 0.47) * (0.32 + 0.68 * clayNl) * (1.0 - 0.32 * cavity) + vec3(0.08, 0.09, 0.10) * hemi;
    outColor = vec4(linearToSrgb(clay), u_opacity);
    return;
  }
  if (u_diagMode > 1.5) {
    // P07d diagnostic albedo-only: base colour texture without sun/sky lighting or weathering.
    outColor = vec4(linearToSrgb(albedoLin), u_opacity);
    return;
  }
  // Material conditioning runs after diagnostics so albedo-only still shows raw sheet sampling.
  if (matId == 0) {
    if (maskMode > 0.5 && maskMode < 1.5) {
      float openMask = clamp(wallMask.r, 0.0, 1.0);
      float timberMask = clamp(wallMask.g, 0.0, 1.0);
      float plasterMask = clamp(wallMask.b, 0.0, 1.0);
      albedoLin *= 1.0 - 0.20 * openMask;
      albedoLin *= mix(vec3(1.0), vec3(1.04, 0.985, 0.90), timberMask * 0.75);
      albedoLin *= mix(vec3(1.0), vec3(1.035, 1.0, 0.945), plasterMask * 0.60);
    } else if (maskMode < 0.5) {
      // Recessed walls use the solid cell; gently widen its tonal contrast and add world-space
      // tone variation so large faces carry material form without flattening sheet detail.
      float lum = max(dot(albedoLin, vec3(0.2126, 0.7152, 0.0722)), 1e-4);
      albedoLin *= 1.0 + 0.14 * (lum - 0.45);
      float lum2 = max(dot(albedoLin, vec3(0.2126, 0.7152, 0.0722)), 1e-4);
      albedoLin = mix(vec3(lum2), albedoLin, 1.04);
      float nA = noise3(v_pos * vec3(0.55, 0.55, 0.34) + vec3(seed * 19.0, seed * 7.0, 1.7));
      float nB = noise3(v_pos * vec3(2.2, 2.2, 1.3) + vec3(4.3, seed * 13.0, 8.1));
      albedoLin *= 1.0 + (nA - 0.5) * 0.11 + (nB - 0.5) * 0.05;
      albedoLin *= mix(0.94, 1.03, smoothstep(-0.2, 5.5, v_uv.y));
    }
  } else if (matId == 1 || matId == 3 || matId == 4) {
    // Roofscape surfaces are neutral grayscale; expand tonal detail while keeping L* 68-96 neutral.
    float lum = dot(albedoLin, vec3(0.2126, 0.7152, 0.0722));
    lum = clamp(0.60 + (lum - 0.60) * 1.16, 0.382, 0.898);
    albedoLin = vec3(lum);
  }
  float nl = max(dot(n, u_lightDir), 0.0);
  float skyTerm = max(u_skyFill * hemi * (1.0 - 0.34 + 0.34 * hemi), 0.02);
  vec3 v = normalize(u_camPosENU - v_pos);
  vec3 h = normalize(u_lightDir + v);
  float ndh = max(dot(n, h), 0.0);
  float shin = max(4.0, u_hiShininess / max(u_roughFloor, max(v_flags.z, 0.05)));
  float spec = u_hiStrength * pow(ndh, shin) * u_sunIntensity * nl * sunOcc;
  if (u_recessRelief > 0.5) {
    float cavity = clamp(v_meta.z, 0.0, 1.0);
    float relief = 1.0 - 0.40 * cavity;
    if (matId == 2) relief *= 0.86 + 0.20 * (1.0 - cavity);
    if (matId == 6) relief *= 1.04 - 0.34 * cavity;
    sunOcc *= relief;
    skyTerm *= mix(1.0, relief * 0.94, 1.0);
  }
  if (u_weathering > 0.5) {
    vec3 wp = v_pos + vec3(v_meta.x * 11.3, v_meta.x * 5.7, v_meta.x * 2.1);
    float n1 = noise3(wp * 0.16);
    float n2 = noise3(wp * 0.62 + vec3(7.1, 3.3, 5.7));
    float n3 = noise3(wp * 2.1 + vec3(1.3, 8.2, 4.4));
    if (matId == 0) {
      float rising = clamp(v_pos.z / 2.8, 0.0, 1.0);
      float base = 1.0 - smoothstep(0.0, 0.72, rising);
      float grime = base * (0.13 + 0.16 * n1);
      albedoLin *= vec3(1.0) - grime * vec3(0.92, 0.84, 0.90);
      albedoLin *= mix(vec3(1.0), vec3(1.03, 0.985, 0.93), (n1 - 0.5) * 0.58);
      albedoLin *= mix(vec3(1.0), vec3(0.91, 0.96, 0.92), max(0.0, 0.63 - n2) * 0.68);
      albedoLin *= 0.965 + (n3 - 0.5) * 0.11;
    } else if (matId == 1 || matId == 6) {
      albedoLin *= 0.94 + (n1 - 0.5) * 0.15 + (n2 - 0.5) * 0.07;
    } else if (matId == 3 || matId == 4) {
      float patchMask = smoothstep(0.30, 0.75, n1) * 0.12;
      albedoLin *= 1.0 + (n2 - 0.5) * 0.16 - patchMask * 0.46;
      albedoLin *= mix(vec3(1.0), vec3(0.955, 0.98, 1.025), (n3 - 0.5) * 0.68);
    } else if (matId == 5) {
      albedoLin *= 0.92 + (n2 - 0.5) * 0.12;
    }
    spec *= 0.78 + 0.42 * n2;
  }
  float shadow = sunVisibility(v_pos, n);
  float skyShadow = skyVisibility(v_pos, n);
  if (u_roofscape > 0.5) {
    if (matId == 4) {
      float topFace = step(0.5, n.z);
      albedoLin *= mix(0.84, 1.055, topFace);
      sunOcc *= mix(0.92, 1.03, topFace);
    } else if (matId == 3) {
      float deckBand = 0.97 + 0.06 * noise3(v_pos * 0.9 + vec3(v_meta.x * 7.0));
      albedoLin *= deckBand;
    }
  }
  float fres = 0.0;
  if (matId == 0 && maskMode > 0.5 && maskMode < 1.5) {
    fres = pow(1.0 - clamp(dot(n, v), 0.0, 1.0), 3.0);
  }
  vec3 col = albedoLin * (u_sunColor * (u_sunIntensity * nl * sunOcc * shadow) + u_skyColor * (skyTerm * skyOcc * skyShadow)) + u_sunColor * (spec * shadow);
  if (matId == 0 && maskMode > 0.5 && maskMode < 1.5) {
    col += u_skyColor * (u_skyFill * wallMask.r * (0.05 + 0.09 * fres) * skyShadow);
  }
  outColor = vec4(linearToSrgb(col), u_opacity);
}`;

const PROP_VERT = `precision highp float;
in vec3 position;
in vec3 a_nrm;
in vec2 a_uv;
in vec4 i_m0;
in vec4 i_m1;
in vec4 i_m2;
in vec4 i_m3;
in vec4 i_rect;
in vec2 i_period;
in vec2 i_offset;
in vec4 i_flags;
in vec4 i_meta;
uniform mat4 u_matrix;
out vec3 v_nrm;
out vec3 v_pos;
out vec2 v_uv;
out vec4 v_rect;
out vec2 v_period;
out vec2 v_offset;
out vec4 v_flags;
out vec4 v_meta;
void main() {
  mat4 i_matrix = mat4(i_m0, i_m1, i_m2, i_m3);
  vec4 wp = i_matrix * vec4(position, 1.0);
  vec3 n = normalize(mat3(i_matrix) * a_nrm);
  gl_Position = u_matrix * wp;
  v_nrm = n;
  v_pos = wp.xyz;
  v_uv = a_uv;
  v_rect = i_rect;
  v_period = i_period;
  v_offset = i_offset;
  v_flags = i_flags;
  v_meta = i_meta;
}`;

const FOLIAGE_VERT = `precision highp float;
in vec3 position;
in vec3 a_nrm;
in vec2 a_uv;
in vec4 a_rect;
in vec3 a_tint;
in vec2 a_root;
in vec3 a_wind;
uniform mat4 u_matrix;
uniform float u_time;
out vec3 v_nrm;
out vec3 v_pos;
out vec2 v_uv;
out vec4 v_rect;
out vec3 v_tint;
void main() {
  float phase = a_wind.x;
  float bend = a_wind.y;
  float hm = a_wind.z;
  float gust = sin(u_time * 0.55 + a_root.x * 0.011 + a_root.y * 0.006 + phase);
  float rustle = sin(u_time * 1.9 + a_root.x * 0.05 - a_root.y * 0.03 + phase);
  float wind = 0.62 * gust + 0.38 * rustle;
  float factor = clamp(hm / 15.0, 0.55, 1.35);
  vec3 p = position;
  p.x += wind * 0.105 * hm * factor * bend;
  p.z += -abs(wind) * 0.012 * hm * factor * bend;
  gl_Position = u_matrix * vec4(p, 1.0);
  v_nrm = a_nrm;
  v_pos = position;
  v_uv = a_uv;
  v_rect = a_rect;
  v_tint = a_tint;
}`;

const FOLIAGE_FRAG = `precision highp float;
precision highp sampler2D;
in vec3 v_nrm;
in vec3 v_pos;
in vec2 v_uv;
in vec4 v_rect;
in vec3 v_tint;
uniform sampler2D u_canopy;
uniform vec3 u_camPosENU;
uniform vec3 u_lightDir;
uniform vec3 u_sunColor;
uniform vec3 u_skyColor;
uniform float u_sunIntensity;
uniform float u_skyFill;
uniform float u_diagMode;
out vec4 outColor;

vec3 srgbToLinear(vec3 c) {
  return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(vec3(0.04045), c));
}
float linearToSrgb1(float x) {
  x = clamp(x, 0.0, 1.0);
  return x <= 0.0031308 ? x * 12.92 : 1.055 * pow(x, 1.0 / 2.4) - 0.055;
}
vec3 linearToSrgb(vec3 c) { return vec3(linearToSrgb1(c.r), linearToSrgb1(c.g), linearToSrgb1(c.b)); }

float hash31(vec3 p) {
  p = fract(p * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.x + p.y) * p.z);
}
float noise3(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float n000 = hash31(i + vec3(0.0, 0.0, 0.0));
  float n100 = hash31(i + vec3(1.0, 0.0, 0.0));
  float n010 = hash31(i + vec3(0.0, 1.0, 0.0));
  float n110 = hash31(i + vec3(1.0, 1.0, 0.0));
  float n001 = hash31(i + vec3(0.0, 0.0, 1.0));
  float n101 = hash31(i + vec3(1.0, 0.0, 1.0));
  float n011 = hash31(i + vec3(0.0, 1.0, 1.0));
  float n111 = hash31(i + vec3(1.0, 1.0, 1.0));
  float nx00 = mix(n000, n100, f.x);
  float nx10 = mix(n010, n110, f.x);
  float nx01 = mix(n001, n101, f.x);
  float nx11 = mix(n011, n111, f.x);
  return mix(mix(nx00, nx10, f.y), mix(nx01, nx11, f.y), f.z);
}

void main() {
  vec2 auv = vec2(mix(v_rect.x, v_rect.z, v_uv.x), mix(v_rect.y, v_rect.w, v_uv.y));
  float foot = max(fwidth(v_uv.x), fwidth(v_uv.y));
  float cut = mix(0.46, 0.24, smoothstep(0.008, 0.085, foot));
  vec4 tex = texture(u_canopy, auv, -0.55);
  if (tex.a < cut) discard;
  vec3 albedoLin = srgbToLinear(tex.rgb) * v_tint;
  vec3 n = normalize(v_nrm);
  float hemi = 0.5 + 0.5 * n.z;
  if (u_diagMode > 1.5) { outColor = vec4(linearToSrgb(albedoLin), 1.0); return; }
  if (u_diagMode > 0.5) {
    float clayNl = max(dot(n, u_lightDir), 0.0);
    outColor = vec4(linearToSrgb(vec3(0.42, 0.45, 0.34) * (0.34 + 0.66 * clayNl) + vec3(0.06, 0.07, 0.07) * hemi), 1.0);
    return;
  }
  float clump = noise3(v_pos * vec3(1.35, 1.35, 1.05) + v_tint * 11.0);
  float fine = noise3(v_pos * vec3(3.6, 3.6, 2.6) + vec3(7.3, 1.9, 4.1));
  albedoLin *= 0.88 + 0.18 * clump + 0.06 * (fine - 0.5);
  float ndl = dot(n, u_lightDir);
  float nl = clamp(ndl * 0.74 + 0.26, 0.0, 1.0);
  float back = pow(clamp(-ndl, 0.0, 1.0), 2.0) * 0.12;
  float skyTerm = max(u_skyFill * hemi * (1.0 - 0.34 + 0.34 * hemi), 0.02);
  vec3 col = albedoLin * (u_sunColor * (u_sunIntensity * (nl * 0.92 + back)) + u_skyColor * (skyTerm * 0.95));
  outColor = vec4(linearToSrgb(col), 1.0);
}`;

const FOLIAGE_CLUSTER_VERT = `precision highp float;
in vec3 position;
in vec3 a_nrm;
in vec2 a_uv;
in vec4 a_flags;
in vec2 i_root;
in vec4 i_dims;
in vec4 i_var;
in vec3 i_tint;
in vec4 i_rect;
uniform mat4 u_matrix;
uniform float u_time;
out vec3 v_nrm;
out vec3 v_pos;
out vec2 v_uv;
out vec4 v_rect;
out vec3 v_tint;
out vec4 v_aux;
out float v_local;
void main() {
  float height = i_dims.x;
  float radius = i_dims.y;
  float rot = i_dims.z;
  float phase = i_dims.w;
  float ca = cos(rot), sa = sin(rot);
  vec2 lp = vec2(position.x * i_var.x, position.y * i_var.y);
  vec2 rp = vec2(ca * lp.x - sa * lp.y, sa * lp.x + ca * lp.y);
  vec3 p = vec3(i_root.x + rp.x * radius, i_root.y + rp.y * radius, position.z * height);
  float palm = (i_var.w > 0.5 && i_var.w < 1.5) ? 1.0 : 0.0;
  float gust = sin(u_time * 0.55 + i_root.x * 0.011 + i_root.y * 0.006 + phase);
  float rustle = sin(u_time * 1.9 + i_root.x * 0.05 - i_root.y * 0.03 + phase);
  float wind = 0.62 * gust + 0.38 * rustle;
  float amp = min(1.35, max(0.55, height / 15.0)) * mix(1.0, 1.15, palm);
  float bend = a_flags.w;
  vec3 rest = p;
  p.x += wind * 0.105 * height * amp * bend;
  p.z += -abs(wind) * 0.012 * height * amp * bend;
  vec3 n = a_nrm;
  vec2 rn = vec2(ca * n.x - sa * n.y, sa * n.x + ca * n.y);
  v_nrm = normalize(vec3(rn.x, rn.y, n.z));
  v_pos = rest;
  v_uv = a_uv;
  v_rect = i_rect;
  v_tint = i_tint;
  v_aux = a_flags;
  v_local = position.z;
  gl_Position = u_matrix * vec4(p, 1.0);
}`;

const FOLIAGE_CLUSTER_FRAG = `precision highp float;
precision highp sampler2D;
in vec3 v_nrm;
in vec3 v_pos;
in vec2 v_uv;
in vec4 v_rect;
in vec3 v_tint;
in vec4 v_aux;
in float v_local;
uniform sampler2D u_canopy;
uniform vec3 u_camPosENU;
uniform vec3 u_lightDir;
uniform vec3 u_sunColor;
uniform vec3 u_skyColor;
uniform float u_sunIntensity;
uniform float u_skyFill;
uniform float u_dayVisible;
uniform float u_diagMode;
out vec4 outColor;

vec3 srgbToLinear(vec3 c) {
  return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(vec3(0.04045), c));
}
float linearToSrgb1(float x) {
  x = clamp(x, 0.0, 1.0);
  return x <= 0.0031308 ? x * 12.92 : 1.055 * pow(x, 1.0 / 2.4) - 0.055;
}
vec3 linearToSrgb(vec3 c) { return vec3(linearToSrgb1(c.r), linearToSrgb1(c.g), linearToSrgb1(c.b)); }

float hash31(vec3 p) {
  p = fract(p * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.x + p.y) * p.z);
}
float noise3(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float n000 = hash31(i + vec3(0.0, 0.0, 0.0));
  float n100 = hash31(i + vec3(1.0, 0.0, 0.0));
  float n010 = hash31(i + vec3(0.0, 1.0, 0.0));
  float n110 = hash31(i + vec3(1.0, 1.0, 0.0));
  float n001 = hash31(i + vec3(0.0, 0.0, 1.0));
  float n101 = hash31(i + vec3(1.0, 0.0, 1.0));
  float n011 = hash31(i + vec3(0.0, 1.0, 1.0));
  float n111 = hash31(i + vec3(1.0, 1.0, 1.0));
  float nx00 = mix(n000, n100, f.x);
  float nx10 = mix(n010, n110, f.x);
  float nx01 = mix(n001, n101, f.x);
  float nx11 = mix(n011, n111, f.x);
  return mix(mix(nx00, nx10, f.y), mix(nx01, nx11, f.y), f.z);
}

void main() {
  vec3 albedoLin;
  float part = v_aux.x;
  if (part > 0.5) {
    albedoLin = srgbToLinear(vec3(0.34, 0.27, 0.19)) * mix(vec3(1.0), v_tint, 0.65);
  } else {
    vec2 uv = vec2(mix(v_uv.x, 1.0 - v_uv.x, step(0.5, v_aux.y)), mix(v_uv.y, 1.0 - v_uv.y, step(0.5, v_aux.z)));
    vec2 auv = vec2(mix(v_rect.x, v_rect.z, uv.x), mix(v_rect.y, v_rect.w, uv.y));
    float foot = max(fwidth(v_uv.x), fwidth(v_uv.y));
    float cut = mix(0.46, 0.24, smoothstep(0.008, 0.085, foot));
    vec4 tex = texture(u_canopy, auv, -0.55);
    if (tex.a < cut) discard;
    albedoLin = srgbToLinear(tex.rgb) * v_tint;
  }
  vec3 n = normalize(v_nrm);
  float hemi = 0.5 + 0.5 * n.z;
  if (u_diagMode > 1.5) { outColor = vec4(linearToSrgb(albedoLin), 1.0); return; }
  if (u_diagMode > 0.5) {
    float clayNl = max(dot(n, u_lightDir), 0.0);
    vec3 clay = vec3(0.42, 0.45, 0.34) * (0.34 + 0.66 * clayNl) + vec3(0.06, 0.07, 0.07) * hemi;
    if (part > 0.5) clay *= 0.8;
    outColor = vec4(linearToSrgb(clay), 1.0);
    return;
  }
  if (part > 0.5) {
    float bark = noise3(v_pos * vec3(8.0, 8.0, 3.0));
    albedoLin *= 0.80 + 0.35 * bark;
  } else {
    float clump = noise3(v_pos * vec3(1.35, 1.35, 1.05) + v_tint * 11.0);
    float fine = noise3(v_pos * vec3(3.6, 3.6, 2.6) + vec3(7.3, 1.9, 4.1));
    albedoLin *= 0.88 + 0.18 * clump + 0.06 * (fine - 0.5);
  }
  float ndl = dot(n, u_lightDir);
  float nl = clamp(ndl * 0.74 + 0.26, 0.0, 1.0);
  float back = part < 0.5 ? pow(clamp(-ndl, 0.0, 1.0), 2.0) * 0.12 : 0.0;
  float skyTerm = max(u_skyFill * hemi * (1.0 - 0.34 + 0.34 * hemi), 0.02);
  vec3 col = albedoLin * (u_sunColor * (u_sunIntensity * (nl * 0.95 + back)) + u_skyColor * (skyTerm * 0.97));
  if (part < 0.5) col *= mix(0.72, 1.0, smoothstep(0.0, 0.58, v_local));
  else col *= mix(0.80, 1.0, smoothstep(0.0, 0.35, v_local));
  outColor = vec4(linearToSrgb(col), 1.0);
}`;

const CONTACT_VERT = `precision highp float;
in vec3 position;
in vec2 a_uv;
in vec2 i_root;
in vec4 i_contact;
in vec3 i_tint;
uniform mat4 u_matrix;
out vec2 v_uv;
out vec3 v_tint;
void main() {
  float ca = cos(i_contact.w), sa = sin(i_contact.w);
  vec2 lp = vec2(position.x * i_contact.x * i_contact.y, position.y * i_contact.x * i_contact.z);
  vec2 rp = vec2(ca * lp.x - sa * lp.y, sa * lp.x + ca * lp.y);
  vec3 p = vec3(i_root.x + rp.x, i_root.y + rp.y, 0.06);
  gl_Position = u_matrix * vec4(p, 1.0);
  v_uv = a_uv;
  v_tint = i_tint;
}`;

const CONTACT_FRAG = `precision highp float;
in vec2 v_uv;
in vec3 v_tint;
uniform vec3 u_contactColor;
uniform float u_contactAlpha;
out vec4 outColor;
void main() {
  vec2 p = v_uv * 2.0 - 1.0;
  float d = length(p);
  float a = u_contactAlpha * (1.0 - smoothstep(0.18, 1.0, d));
  if (a < 0.004) discard;
  outColor = vec4(v_tint * u_contactColor, a);
}`;

const MARKER_VERT = `precision highp float;
in vec3 position;
in vec2 a_corner;
in vec3 a_color;
uniform mat4 u_matrix;
uniform vec2 u_viewportCss;
uniform float u_halfPx;
out vec3 v_color;
void main() {
  vec4 c = u_matrix * vec4(position, 1.0);
  vec2 off = a_corner * (u_halfPx * 2.0) * 2.0 / u_viewportCss;
  c.xy += off * c.w;
  gl_Position = c;
  v_color = a_color;
}`;

const MARKER_FRAG = `precision highp float;
in vec3 v_color;
out vec4 outColor;
void main() {
  outColor = vec4(v_color, 1.0);
}`;

const DEFAULT_FIXTURE_URL = "/atlas-world-preview/block.json";
const DEFAULT_TREE_INDEX_URL = "/atlas-map/a462a1a40b5c/trees.index.json";
const DEFAULT_TREE_BIN_URL = "/atlas-map/a462a1a40b5c/trees.bin";

type TextureDataLevel = { width: number; height: number; data: Uint8Array };
type TextureData = { levels: TextureDataLevel[]; bytes: number; decodedBytes: number; files: string[] };

function filesFor(entryId: string, group: string, tier: string): any[] {
	const entry: any = WORLD_KIT_ENTRIES[entryId];
	const files = entry?.files?.[group];
	if (!files) return [];
	if (Array.isArray(files)) return files;
	const list = files[tier] ?? files.desktop;
	return Array.isArray(list) ? list : [];
}

async function decodeLevels(files: any[], fetchImpl: any, signal?: AbortSignal): Promise<TextureData> {
	const levels: TextureDataLevel[] = [];
	let bytes = 0;
	let decodedBytes = 0;
	const names: string[] = [];
	for (const f of files) {
		const res = await fetchImpl(f.url, { signal });
		if (!res.ok) throw new Error(`${f.file}: HTTP ${res.status}`);
		const blob = await res.blob();
		bytes += blob.size;
		let bitmap: any;
		if (typeof createImageBitmap === "function") {
			try {
				bitmap = await createImageBitmap(blob, { premultiplyAlpha: "none", colorSpaceConversion: "none" });
			} catch {
				bitmap = await createImageBitmap(blob, { premultiplyAlpha: "none" });
			}
		} else {
			throw new Error("createImageBitmap unavailable");
		}
		const w = bitmap.width;
		const h = bitmap.height;
		let data: Uint8Array;
		if (typeof OffscreenCanvas === "function") {
			const oc = new OffscreenCanvas(w, h);
			const ctx = oc.getContext("2d");
			if (!ctx) throw new Error("OffscreenCanvas 2d unavailable");
			ctx.drawImage(bitmap, 0, 0);
			const img = ctx.getImageData(0, 0, w, h);
			data = new Uint8Array(img.data.buffer, img.data.byteOffset, img.data.byteLength);
		} else {
			throw new Error("OffscreenCanvas unavailable");
		}
		try { bitmap.close?.(); } catch {}
		levels.push({ width: w, height: h, data });
		decodedBytes += w * h * 4;
		names.push(f.file);
	}
	return { levels, bytes, decodedBytes, files: names };
}

function tileLngLat(tileX: number, tileY: number, x: number, y: number): [number, number] {
	const n = 1 << 14;
	const gx = tileX + x / 8192;
	const gy = tileY + y / 8192;
	return [(gx / n) * 360 - 180, (Math.atan(Math.sinh(Math.PI * (1 - (2 * gy) / n))) * 180) / Math.PI];
}

function lngLatTile(lng: number, lat: number, z: number): [number, number] {
	const n = 1 << z;
	const x = Math.floor(((lng + 180) / 360) * n);
	const sin = Math.sin((lat * Math.PI) / 180);
	const y = Math.floor(((0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * n));
	return [x, y];
}

async function loadTreeRecords(fixture: any, indexUrl: string, binUrl: string, fetchImpl: any, signal?: AbortSignal): Promise<SharedFoliageRecord[]> {
	const proj = fixture.projection ?? {};
	const bounds = fixture.blockBoundsLonLat ?? fixture.boundsLonLat;
	if (!Array.isArray(bounds) || bounds.length < 4) return [];
	const marginLon = 220 / (Number(proj.metresPerDegreeLon) || 111320);
	const marginLat = 220 / (Number(proj.metresPerDegreeLat) || 110574);
	const res = await fetchImpl(indexUrl, { signal });
	if (!res.ok) throw new Error(`tree index HTTP ${res.status}`);
	const index = await res.json();
	const tiles = index?.tiles ?? {};
	const z = 14;
	const min = lngLatTile(bounds[0] - marginLon, bounds[1] - marginLat, z);
	const max = lngLatTile(bounds[2] + marginLon, bounds[3] + marginLat, z);
	const keys: string[] = [];
	for (let x = min[0]; x <= max[0]; x += 1) {
		for (let ty = max[1]; ty <= min[1]; ty += 1) keys.push(`${z}/${x}/${ty}`);
	}
	const out: SharedFoliageRecord[] = [];
	for (const key of keys) {
		const entry = tiles[key];
		if (!entry || !entry.n || !entry.o) continue;
		const start = Number(entry.o);
		const count = Number(entry.n);
		const end = start + count * 8 - 1;
		const r = await fetchImpl(binUrl, { headers: { Range: `bytes=${start}-${end}` }, signal });
		if (!r.ok && r.status !== 206) throw new Error(`${key} tree range HTTP ${r.status}`);
		const buf = await r.arrayBuffer();
		const view = new DataView(buf);
		const parts = key.split("/");
		const tileX = Number(parts[1]);
		const tileY = Number(parts[2]);
		const n = Math.min(count, Math.floor(buf.byteLength / 8));
		for (let i = 0; i < n; i += 1) {
			const o = i * 8;
			out.push({
				tileKey: key,
				tileX,
				tileY,
				recordIndex: i,
				x: view.getUint16(o, true),
				y: view.getUint16(o + 2, true),
				heightDm: view.getUint8(o + 4),
				radiusDm: view.getUint8(o + 5),
				seed: view.getUint8(o + 6),
			});
		}
	}
	return out;
}

async function loadTreeIndex(indexUrl: string, fetchImpl: any, signal?: AbortSignal): Promise<Map<string, { o: number; n: number }> | null> {
	try {
		const res = await fetchImpl(indexUrl, { signal });
		if (!res.ok) throw new Error(`tree index HTTP ${res.status}`);
		const json = await res.json();
		const out = new Map<string, { o: number; n: number }>();
		for (const [key, value] of Object.entries(json?.tiles ?? {})) {
			const parts = String(key).split("/");
			if (parts.length !== 3 || Number(parts[0]) !== 14) continue;
			const o = Number((value as any)?.o);
			const n = Number((value as any)?.n);
			if (!Number.isFinite(o) || !Number.isFinite(n) || n <= 0) continue;
			out.set(key, { o, n });
		}
		return out;
	} catch {
		return null;
	}
}

function probeDefinitions(fixture: any, mesh: any) {
	const origin = fixture.originLngLat as [number, number];
	const mpLon = Number(fixture.projection?.metresPerDegreeLon) || 111320;
	const features = fixture.features ?? [];
	const convs = features.map((f: any) => f.tileConvention).filter(Boolean);
	let seamE = Number(mesh?.bounds?.maxE ?? 0) * 0.5;
	let tileA: string | null = null;
	let tileB: string | null = null;
	if (convs.length >= 2) {
		const xs = [...new Set(convs.map((c: any) => Number(c.x)))].sort((a, b) => a - b);
		let adjacent: [number, number] | null = null;
		for (let i = 1; i < xs.length; i += 1) if (xs[i] === xs[i - 1] + 1) { adjacent = [xs[i - 1], xs[i]]; break; }
		if (adjacent) {
			const z = Number(convs[0].z) || 15;
			const boundaryLon = ((adjacent[0] + 1) / (1 << z)) * 360 - 180;
			seamE = (boundaryLon - origin[0]) * mpLon;
			const tileY = Number(convs[0].y);
			tileA = `${z}/${adjacent[0]}/${tileY}`;
			tileB = `${z}/${adjacent[1]}/${tileY}`;
		}
	}
	const seamIds = new Set(convs.map((c: any) => c.tile.replace(/^15\//, "15/")));
	const seamFeatureIds = new Set(features.filter((f: any) => f.tileConvention).map((f: any) => f.canonicalId ?? f.featureId));
	const seamFeats = (mesh?.features ?? []).filter((f: any) => seamFeatureIds.has(f.canonicalId) && f.bounds);
	const b = seamFeats.length ? {
		minN: Math.min(...seamFeats.map((f: any) => Number(f.bounds.minN))),
		maxN: Math.max(...seamFeats.map((f: any) => Number(f.bounds.maxN))),
		minE: Math.min(...seamFeats.map((f: any) => Number(f.bounds.minE))),
		maxE: Math.max(...seamFeats.map((f: any) => Number(f.bounds.maxE))),
	} : (mesh?.bounds ?? { minE: 0, maxE: 100, minN: 0, maxN: 100 });
	const midN = (Number(b.minN) + Number(b.maxN)) * 0.5;
	void seamIds;
	return [
		{ id: "origin", kind: "ground", local: [0, 0, 0] as Vec3, color: [1, 0.12, 0.1] },
		{ id: "east", kind: "ground", local: [60, 0, 0] as Vec3, color: [0.1, 0.95, 0.2] },
		{ id: "north", kind: "ground", local: [0, 60, 0] as Vec3, color: [0.15, 0.4, 1] },
		{ id: "raised", kind: "raised", local: [0, 0, 18] as Vec3, color: [1, 0.82, 0.1] },
		{ id: "seam", kind: "ground", local: [seamE, midN, 0] as Vec3, color: [0.1, 0.9, 1], tileA, tileB, seamTileBoundaryE: seamE },
	];
}

function fixturePreviewBounds(fixture: any) {
	const b = fixture?.blockBoundsLonLat ?? fixture?.boundsLonLat;
	if (!Array.isArray(b) || b.length < 4) return undefined;
	try {
		const proj = projectionOf(fixture);
		const a = lonLatToENU(proj, b[0], b[1]);
		const c = lonLatToENU(proj, b[2], b[3]);
		return { minE: Math.min(a[0], c[0]), maxE: Math.max(a[0], c[0]), minN: Math.min(a[1], c[1]), maxN: Math.max(a[1], c[1]) };
	} catch {
		return undefined;
	}
}

export function createSharedWorldLayer(options: any = {}) {
	const opts = Object.assign({
		id: "atlas-world-shared",
		tier: "desktop",
		// Explicit diagnostic fixtures pass a URL; the default runtime ingests the live map source.
		fixtureUrl: null as string | null,
		treeIndexUrl: DEFAULT_TREE_INDEX_URL,
		treeBinUrl: DEFAULT_TREE_BIN_URL,
		fetchImpl: (u: string, o?: any) => fetch(u, o),
		time: undefined as undefined | (() => number),
		onReady: null as null | (() => void),
		onError: null as null | ((message: string) => void),
		onFallback: null as null | ((message?: string) => void),
		onOwnershipChange: null as null | ((masked: boolean) => void),
		onOwnershipUpdate: null as null | (() => void),
		onCoarseTrees: null as null | ((disabled: boolean) => void),
	}, options || {});
	if ((options as any)?.fixtureUrl === true) opts.fixtureUrl = DEFAULT_FIXTURE_URL;
	const tier = opts.tier === "mobile" ? "mobile" : "desktop";
	const createdAt = Date.now();
	const state: any = {
		map: null,
		gl: null,
		canvas: null,
		THREE: null,
		renderer: null,
		scene: null,
		camera: null,
		meshes: { facade: null, roof: null, foliage: null, probes: null, sentinel: null, arch: [] as any[], trim: null, propsBase: null, propDetailed: [] as any[], foliageBaseline: null, foliageEnhanced: [] as any[], contact: null },
		materials: { facade: null, roof: null, foliage: null, foliageClusters: null, contact: null, prop: null, marker: null, sentinel: null },
		materialList: [] as any[],
		geometries: [] as any[],
		textures: [] as any[],
		textureData: null as any,
		fixture: null as any,
		mesh: null as any,
		arch: null as any,
		foliageCpu: null as any,
		foliageInstanced: null as any,
		propTemplates: null as any,
		propTemplatesDetailed: null as any,
		treeRecords: [] as SharedFoliageRecord[],
		fixtureBounds: undefined as any,
		enhancements: (options?.enhancements ?? parseWorldEnhancements(typeof window !== "undefined" ? window.location?.search ?? "" : "")) as WorldEnhancements,
		enhancementBuilt: new Set<string>(),
		enhancementStats: {} as Record<string, any>,
		enhancementBaseTiming: { dataBuildMs: 0, sceneBuildMs: 0 },
		boxBuffers: { minmax: new Float32Array(8 * 4), z: new Float32Array(8 * 2) },
		boxCount: 0,
		probes: [] as any[],
		sentinelLocal: [0, 0, 0] as Vec3,
		cached: null as any,
		disposed: false,
		contextLost: false,
		diagnosticMode: 0,
		ready: false,
		readyNotified: false,
		failed: false,
		error: null as string | null,
		onAddCount: 0,
		onRemoveCount: 0,
		contextRestoreCount: 0,
		generation: 0,
		controller: null as AbortController | null,
		disposedObjects: new WeakSet<object>(),
		ownership: { reliable: false, keys: [] as any[], missing: [] as string[] },
		ownershipMasked: false,
		ownershipDirty: false,
		dynamicMode: false,
		dynamic: null as any,
		coarseTreesDisabled: false,
		celestial: { azimuthDeg: 180, elevationDeg: 60, source: "sun" as const, sunElevationDeg: 60 },
		lightOpts: {} as any,
		dayVisible: false,
		opacity: 0,
		probesVisible: false,
		sentinelPending: null as null | { resolve: (v: any) => void; reject: (e: any) => void; timeout: any },
		lastBase: null as Float64Array | null,
		lastViewportW: 0,
		lastViewportH: 0,
		lastProof: null as any,
		lastSentinel: null as any,
		stats: {
			frames: 0,
			draws: 0,
			triangles: 0,
			vertices: 0,
			glError: null as any,
			renderTiming: { calls: 0, totalMs: 0, lastMs: 0, avgMs: 0 },
			dayVisible: false,
			opacity: 0,
			fallback: false,
			contextLost: false,
			onAddCount: 0,
			onRemoveCount: 0,
			viewportUpdates: 0,
			forbiddenCalls: { setSize: 0, setPixelRatio: 0, setAnimationLoop: 0, shadowTarget: 0, forceContextLoss: 0, newContext: 0 },
			framebuffer: { checks: 0, failbacks: 0, lastBindingKind: null as string | null, lastAllowed: null as boolean | null, threeRenderTarget: null as string | null, matchedFrames: 0 },
			glState: { boundaryFrames: 0, totalMismatches: 0, constructorMismatches: null as number | null, lastMismatches: [] as any[], lastPreDigest: null as string | null, lastPostDigest: null as string | null },
			projection: { lastWorldSize: null as number | null, lastViewportCss: null as any, lastS: null as number | null, lastOriginMerc: null as any, lastBaseMetres: 0, lastComposedDigest: null as string | null },
			camera: { matrixDriven: true, autoUpdate: false, viewIdentity: true, projectionMatchesComposed: false, inverseMaintained: true, autoUpdateDisabled: true },
			timeline: { createdAt, handoverTriggeredAt: (typeof performance !== "undefined" ? performance.now() : 0), adapterStartedAt: typeof performance !== "undefined" ? performance.now() : nowMs(), threeImportedAt: null as number | null, dataLoadedAt: null as number | null, readyAt: null as number | null },
			renderer: { suppliedContext: true, autoClear: false, rendererSizeMutations: 0, pixelRatioMutations: 0, animationLoopMutations: 0, shadowMapEnabled: false, dataEngineAttribute: null as string | null },
			textures: null as any,
			geometry: null as any,
			foliage: null as any,
			ownership: { masked: false, keys: 0, reliable: false },
			coarseTreesDisabled: false,
			dynamic: null as any,
			disposed: { geometries: 0, materials: 0, textures: 0, renderer: 0, total: 0, doubleDispose: 0 },
			phase: "idle" as string,
		},
	};

	for (const id of WORLD_ENHANCEMENT_IDS) {
		state.enhancementStats[id] = {
			id, label: WORLD_ENHANCEMENT_INFO[id].label, aCanReproduce: WORLD_ENHANCEMENT_INFO[id].aCanReproduce, note: WORLD_ENHANCEMENT_INFO[id].note,
			enabled: Boolean(state.enhancements[id]), built: false, cpuMs: 0, gpuMs: 0, bytes: 0, gpuBytes: 0, vertices: 0, triangles: 0, draws: 0, detail: null as any,
		};
	}

	function nowMs() {
		return typeof performance !== "undefined" ? performance.now() : Date.now();
	}

	function fail(message: string) {
		if (state.disposed) return;
		const text = String(message).slice(0, 240);
		state.failed = true;
		state.stats.fallback = true;
		state.error = text;
		state.stats.phase = "failed";
		notifyOwnership(false);
		notifyCoarseTrees(false);
		try { opts.onError?.(text); } catch {}
		try { Promise.resolve().then(() => { if (!state.disposed) { try { opts.onFallback?.(text); } catch {} } }); } catch {}
		try { state.map?.triggerRepaint?.(); } catch {}
	}

	function notifyOwnership(masked: boolean) {
		const next = Boolean(masked && state.ownership.reliable && state.ownership.keys.length > 0);
		state.stats.ownership.masked = next;
		if (next && state.ownershipMasked && state.ownershipDirty) {
			state.ownershipDirty = false;
			try { opts.onOwnershipUpdate?.(); } catch {}
			return;
		}
		if (!next) state.ownershipDirty = false;
		if (state.ownershipMasked === next) return;
		state.ownershipMasked = next;
		state.ownershipDirty = false;
		try { opts.onOwnershipChange?.(next); } catch {}
	}

	function notifyCoarseTrees(disabled: boolean) {
		// Live detail covers only a small set of crowns, not the surrounding forest.
		const next = Boolean(disabled && opts.fixtureUrl);
		if (state.coarseTreesDisabled === next) return;
		state.coarseTreesDisabled = next;
		state.stats.coarseTreesDisabled = next;
		try { opts.onCoarseTrees?.(next); } catch {}
	}

	function lightNow() {
		return lightContractFor(state.celestial ?? {}, state.lightOpts || {});
	}

	function makeGeometry(THREE: any, attrs: Record<string, Float32Array>, itemSize: Record<string, number>) {
		const g = new THREE.BufferGeometry();
		for (const key of Object.keys(attrs)) g.setAttribute(key, new THREE.BufferAttribute(attrs[key], itemSize[key]));
		return g;
	}

	function makeDataTexture(THREE: any, data: TextureData, maxAniso: number) {
		const base = data.levels[0];
		const tex = new THREE.DataTexture(base.data, base.width, base.height, THREE.RGBAFormat, THREE.UnsignedByteType);
		tex.mipmaps = data.levels.map((l) => ({ width: l.width, height: l.height, data: l.data }));
		tex.generateMipmaps = false;
		tex.minFilter = THREE.LinearMipmapLinearFilter;
		tex.magFilter = THREE.LinearFilter;
		tex.wrapS = THREE.ClampToEdgeWrapping;
		tex.wrapT = THREE.ClampToEdgeWrapping;
		tex.colorSpace = THREE.NoColorSpace;
		tex.flipY = false;
		tex.anisotropy = Math.min(ANISOTROPY_CAP, maxAniso || 1);
		tex.needsUpdate = true;
		return tex;
	}

	function createMarkerGeometry(THREE: any, items: { local: Vec3; color: number[] }[], halfPx: number) {
		const pos: number[] = [];
		const corners: number[] = [];
		const colors: number[] = [];
		const corner = [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]];
		for (const it of items) {
			for (const c of corner) {
				pos.push(it.local[0], it.local[1], it.local[2]);
				corners.push(c[0], c[1]);
				colors.push(it.color[0], it.color[1], it.color[2]);
			}
		}
		const g = new THREE.BufferGeometry();
		g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(pos), 3));
		g.setAttribute("a_corner", new THREE.BufferAttribute(new Float32Array(corners), 2));
		g.setAttribute("a_color", new THREE.BufferAttribute(new Float32Array(colors), 3));
		return { geometry: g, vertices: pos.length / 3, triangles: pos.length / 9, halfPx };
	}

	function makeArchMaterial(THREE: any, albedo: any, mask: any) {
		return new THREE.RawShaderMaterial({
			glslVersion: THREE.GLSL3,
			vertexShader: ARCH_VERT,
			fragmentShader: ARCH_FRAG,
			side: THREE.FrontSide,
			transparent: false,
			depthTest: true,
			depthWrite: true,
			uniforms: {
				u_matrix: { value: new THREE.Matrix4() },
				u_albedo: { value: albedo },
				u_mask: { value: mask },
				u_camPosENU: { value: [0, 0, 0] },
				u_lightDir: { value: [0, 0, 1] },
				u_sunColor: { value: [1, 1, 1] },
				u_skyColor: { value: [1, 1, 1] },
				u_sunIntensity: { value: 1 },
				u_skyFill: { value: 0.4 },
				u_contactSun: { value: 0.38 },
				u_contactSky: { value: 0.26 },
				u_opacity: { value: 1 },
				u_hiStrength: { value: 0.035 },
				u_hiShininess: { value: 48 },
				u_roughFloor: { value: 0.22 },
				u_recessRelief: { value: 0 },
				u_weathering: { value: 0 },
				u_lighting: { value: 0 },
				u_roofscape: { value: 0 },
				u_diagMode: { value: 0 },
				u_boxCount: { value: 0 },
				u_boxes: { value: state.boxBuffers.minmax },
				u_boxZ: { value: state.boxBuffers.z },
			},
		});
	}

	function makePropMaterial(THREE: any, albedo: any, mask: any) {
		const m = makeArchMaterial(THREE, albedo, mask);
		m.vertexShader = PROP_VERT;
		return m;
	}

	function makeFoliageMaterial(THREE: any, canopy: any) {
		return new THREE.RawShaderMaterial({
			glslVersion: THREE.GLSL3,
			vertexShader: FOLIAGE_VERT,
			fragmentShader: FOLIAGE_FRAG,
			side: THREE.DoubleSide,
			transparent: false,
			depthTest: true,
			depthWrite: true,
			uniforms: {
				u_matrix: { value: new THREE.Matrix4() },
				u_time: { value: 0 },
				u_canopy: { value: canopy },
				u_camPosENU: { value: [0, 0, 0] },
				u_lightDir: { value: [0, 0, 1] },
				u_sunColor: { value: [1, 1, 1] },
				u_skyColor: { value: [1, 1, 1] },
				u_sunIntensity: { value: 1 },
				u_skyFill: { value: 0.4 },
				u_diagMode: { value: 0 },
			},
		});
	}

	function makeFoliageClusterMaterial(THREE: any, canopy: any) {
		return new THREE.RawShaderMaterial({
			glslVersion: THREE.GLSL3,
			vertexShader: FOLIAGE_CLUSTER_VERT,
			fragmentShader: FOLIAGE_CLUSTER_FRAG,
			side: THREE.DoubleSide,
			transparent: false,
			depthTest: true,
			depthWrite: true,
			uniforms: {
				u_matrix: { value: new THREE.Matrix4() },
				u_time: { value: 0 },
				u_canopy: { value: canopy },
				u_camPosENU: { value: [0, 0, 0] },
				u_lightDir: { value: [0, 0, 1] },
				u_sunColor: { value: [1, 1, 1] },
				u_skyColor: { value: [1, 1, 1] },
				u_sunIntensity: { value: 1 },
				u_skyFill: { value: 0.4 },
				u_dayVisible: { value: 1 },
				u_diagMode: { value: 0 },
			},
		});
	}

	function makeContactMaterial(THREE: any) {
		return new THREE.RawShaderMaterial({
			glslVersion: THREE.GLSL3,
			vertexShader: CONTACT_VERT,
			fragmentShader: CONTACT_FRAG,
			side: THREE.DoubleSide,
			transparent: true,
			depthTest: true,
			depthWrite: false,
			uniforms: {
				u_matrix: { value: new THREE.Matrix4() },
				u_contactColor: { value: [0.12, 0.16, 0.1] },
				u_contactAlpha: { value: 0.24 },
			},
		});
	}

	function makeMarkerMaterial(THREE: any, halfPx: number) {
		return new THREE.RawShaderMaterial({
			glslVersion: THREE.GLSL3,
			vertexShader: MARKER_VERT,
			fragmentShader: MARKER_FRAG,
			side: THREE.DoubleSide,
			transparent: false,
			depthTest: false,
			depthWrite: false,
			uniforms: {
				u_matrix: { value: new THREE.Matrix4() },
				u_viewportCss: { value: [1, 1] },
				u_halfPx: { value: halfPx },
			},
		});
	}

	function trackGeometry(g: any) { state.geometries.push(g); return g; }
	function trackMaterial(m: any) { state.materialList.push(m); return m; }
	function trackTexture(t: any) { state.textures.push(t); return t; }

	function makeInstancedGeometry(THREE: any, template: { attrs: Record<string, Float32Array>; itemSize: Record<string, number> }, instances: Record<string, Float32Array>, instanceItemSize: Record<string, number>, instanceCount: number) {
		const g = new THREE.InstancedBufferGeometry();
		for (const key of Object.keys(template.attrs)) g.setAttribute(key, new THREE.BufferAttribute(template.attrs[key], template.itemSize[key]));
		for (const key of Object.keys(instances)) g.setAttribute(key, new THREE.InstancedBufferAttribute(instances[key], instanceItemSize[key]));
		g.instanceCount = Math.max(0, instanceCount);
		return g;
	}

	function makeMesh(THREE: any, geometry: any, material: any, renderOrder = 0) {
		const mesh = new THREE.Mesh(geometry, material);
		mesh.matrixAutoUpdate = false;
		mesh.matrixWorldAutoUpdate = false;
		mesh.matrix.identity();
		mesh.matrixWorld.identity();
		mesh.frustumCulled = false;
		mesh.renderOrder = renderOrder;
		return mesh;
	}

	function propInstanceArrays(props: any[]) {
		const n = props.length;
		const i_m0 = new Float32Array(n * 4);
		const i_m1 = new Float32Array(n * 4);
		const i_m2 = new Float32Array(n * 4);
		const i_m3 = new Float32Array(n * 4);
		const i_rect = new Float32Array(n * 4);
		const i_period = new Float32Array(n * 2);
		const i_offset = new Float32Array(n * 2);
		const i_flags = new Float32Array(n * 4);
		const i_meta = new Float32Array(n * 4);
		for (let i = 0; i < n; i += 1) {
			const p = props[i];
			i_m0.set(p.matrix.slice(0, 4), i * 4);
			i_m1.set(p.matrix.slice(4, 8), i * 4);
			i_m2.set(p.matrix.slice(8, 12), i * 4);
			i_m3.set(p.matrix.slice(12, 16), i * 4);
			i_rect.set([p.rect.u0, p.rect.v0, p.rect.u1, p.rect.v1], i * 4);
			i_period.set([p.periodU, p.periodV], i * 2);
			i_offset.set([p.offsetU, p.offsetV], i * 2);
			i_flags.set([0, 0, 0.7, 1], i * 4);
			i_meta.set([((p.seed % 65536) + 0.5) / 65536, 5, 0, p.featureIndex], i * 4);
		}
		return {
			instances: { i_m0, i_m1, i_m2, i_m3, i_rect, i_period, i_offset, i_flags, i_meta },
			itemSize: { i_m0: 4, i_m1: 4, i_m2: 4, i_m3: 4, i_rect: 4, i_period: 2, i_offset: 2, i_flags: 4, i_meta: 4 },
			bytes: i_m0.byteLength + i_m1.byteLength + i_m2.byteLength + i_m3.byteLength + i_rect.byteLength + i_period.byteLength + i_offset.byteLength + i_flags.byteLength + i_meta.byteLength,
		};
	}

	function buildPropMeshes(scene: any, cached: any, detailed: boolean) {
		const THREE = state.THREE;
		const props: any[] = cached.arch.props ?? [];
		if (!props.length) return [];
		const made: any[] = [];
		const roofMat = state.materials.prop;
		if (!detailed) {
			const tpl = cached.propTemplates.basic;
			if (!tpl) return [];
			const arr = propInstanceArrays(props);
			const g = trackGeometry(makeInstancedGeometry(THREE, tpl, arr.instances, arr.itemSize, props.length));
			const mesh = makeMesh(THREE, g, roofMat, 0);
			mesh.visible = !state.enhancements.roofscape;
			scene.add(mesh);
			state.meshes.propsBase = mesh;
			made.push({ mesh, kind: "basic", count: props.length, template: tpl, instanceBytes: arr.bytes, bytes: tpl.bytes + arr.bytes, triangles: tpl.triangles * props.length });
			return made;
		}
		const kinds: any = { tank: [], shade: [], vent: [] };
		for (const p of props) kinds[p.kind]?.push(p);
		for (const kind of ["tank", "shade", "vent"]) {
			const list = kinds[kind];
			if (!list.length) continue;
			const tpl = cached.propTemplatesDetailed?.[kind];
			if (!tpl) continue;
			const arr = propInstanceArrays(list);
			const g = trackGeometry(makeInstancedGeometry(THREE, tpl, arr.instances, arr.itemSize, list.length));
			const mesh = makeMesh(THREE, g, roofMat, 0);
			mesh.visible = Boolean(state.enhancements.roofscape);
			scene.add(mesh);
			state.meshes.propDetailed.push(mesh);
			made.push({ mesh, kind, count: list.length, template: tpl, instanceBytes: arr.bytes, bytes: tpl.bytes + arr.bytes, triangles: tpl.triangles * list.length });
		}
		return made;
	}

	function buildFoliageBaselineMesh(scene: any, cached: any) {
		const THREE = state.THREE;
		if (!cached.foliageCpu || cached.foliageCpu.vertexCount <= 0) return;
		if (!state.materials.foliage) state.materials.foliage = trackMaterial(makeFoliageMaterial(THREE, state.texturesByName.canopy));
		const g = trackGeometry(makeGeometry(THREE, cached.foliageCpu.attrs, cached.foliageCpu.itemSize));
		const mesh = makeMesh(THREE, g, state.materials.foliage, 1);
		mesh.visible = !state.enhancements.foliage;
		scene.add(mesh);
		state.meshes.foliageBaseline = mesh;
		state.meshes.foliage = mesh;
	}

	function buildFoliageEnhancedMeshes(scene: any, cached: any) {
		const THREE = state.THREE;
		const enh = cached.foliageInstanced;
		if (!enh || !enh.trees) return;
		if (!state.materials.foliageClusters) state.materials.foliageClusters = trackMaterial(makeFoliageClusterMaterial(THREE, state.texturesByName.canopy));
		if (!state.materials.contact) state.materials.contact = trackMaterial(makeContactMaterial(THREE));
		for (const family of ["broadleaf", "palm"]) {
			const set = enh[family];
			if (!set?.instanceCount) continue;
			const g = trackGeometry(makeInstancedGeometry(THREE, set.template, set.instances, set.itemSize, set.instanceCount));
			const mesh = makeMesh(THREE, g, state.materials.foliageClusters, 1);
			mesh.visible = Boolean(state.enhancements.foliage);
			scene.add(mesh);
			state.meshes.foliageEnhanced.push(mesh);
			if (!state.meshes.foliage) state.meshes.foliage = mesh;
		}
		const c = enh.contact;
		if (c?.instanceCount) {
			const g = trackGeometry(makeInstancedGeometry(THREE, c.template, c.instances, c.itemSize, c.instanceCount));
			const mesh = makeMesh(THREE, g, state.materials.contact, 2);
			mesh.visible = Boolean(state.enhancements.foliage);
			scene.add(mesh);
			state.meshes.foliageEnhanced.push(mesh);
			state.meshes.contact = mesh;
		}
	}

	function applyEnhancementState() {
		const cfg = state.enhancements;
		const archOn = Boolean(state.dayVisible) && state.partsHidden?.architecture !== true;
		const foliageOn = state.partsHidden?.foliage !== true;
		for (const mesh of state.meshes.arch ?? []) mesh.visible = archOn;
		if (state.meshes.trim) state.meshes.trim.visible = Boolean(archOn && cfg.recesses);
		if (state.meshes.propsBase) state.meshes.propsBase.visible = Boolean(archOn && !(cfg.roofscape && state.enhancementBuilt.has("roofscape")));
		for (const mesh of state.meshes.propDetailed ?? []) mesh.visible = Boolean(archOn && cfg.roofscape);
		if (state.meshes.foliageBaseline) state.meshes.foliageBaseline.visible = Boolean(foliageOn && !cfg.foliage);
		for (const mesh of state.meshes.foliageEnhanced ?? []) mesh.visible = Boolean(foliageOn && cfg.foliage);
	}

	function syncEnhancementStats(cached: any) {
		const cfg = state.enhancements;
		const times = cached?.enhancementTimes ?? {};
		for (const id of WORLD_ENHANCEMENT_IDS) {
			const rec = state.enhancementStats[id];
			rec.enabled = Boolean(cfg[id]);
			rec.built = state.enhancementBuilt.has(id);
			if (!rec.built) continue;
			rec.cpuMs = Number(times[id]?.cpuMs ?? 0);
			rec.gpuMs = Number(times[id]?.gpuMs ?? 0);
			rec.live = true;
			if (id === "recesses") {
				const t = cached.trim;
				rec.bytes = t?.bytes ?? 0; rec.gpuBytes = t?.bytes ?? 0; rec.vertices = t?.vertexCount ?? 0; rec.triangles = t?.triangles ?? 0; rec.draws = 1;
				rec.detail = { trimBatch: t ? { material: t.material, sheet: t.sheet, vertices: t.vertexCount, triangles: t.triangles, bytes: t.bytes } : null };
			} else if (id === "roofscape") {
				const det = state.detailedPropStats ?? [];
				rec.bytes = det.reduce((s: number, x: any) => s + x.bytes, 0);
				rec.gpuBytes = rec.bytes;
				rec.vertices = det.reduce((s: number, x: any) => s + x.template.vertexCount * x.count, 0);
				rec.triangles = det.reduce((s: number, x: any) => s + x.triangles, 0);
				rec.draws = det.length;
				rec.detail = { kinds: Object.fromEntries(det.map((x: any) => [x.kind, x.count])), templateTriangles: Object.fromEntries(det.map((x: any) => [x.kind, x.template.triangles])), instanceBytes: det.reduce((s: number, x: any) => s + x.instanceBytes, 0), parapetDeckRelief: "shader relief on shared P06a parapet/roof-cap groups", fixtureKindsEmitted: ["shade", "tank"], ventSupport: "template supported; frozen fixtures emit no vent prop" };
			} else if (id === "foliage") {
				const f = cached.foliageInstanced;
				rec.bytes = f?.bytes ?? 0; rec.gpuBytes = f?.bytes ?? 0; rec.vertices = f ? f.broadleaf.template.vertexCount + f.palm.template.vertexCount + f.contact.template.vertexCount : 0;
				rec.triangles = f?.triangles ?? 0; rec.draws = f ? (f.broadleafCount ? 1 : 0) + (f.palmCount ? 1 : 0) + (f.contact.instanceCount ? 1 : 0) : 0;
				rec.detail = f ? {
					trees: f.trees, broadleaf: f.broadleafCount, palm: f.palmCount, understory: f.understoryCount,
					broadleafTemplateTriangles: f.broadleaf.template.triangles, palmTemplateTriangles: f.palm.template.triangles,
					contactDiscs: f.contact.instanceCount, contactTemplateTriangles: f.contact.template.triangles,
					instanced: true, baselineCpuBytes: cached.foliageCpuBaseBytes ?? null,
				} : null;
			} else if (id === "materials") {
				rec.bytes = 0; rec.gpuBytes = 0; rec.vertices = 0; rec.triangles = 0; rec.draws = 0;
				rec.detail = { shaderOnly: true, uniforms: ["u_weathering"], textureBytesAdded: 0, uvContract: "world-metre P06b UV + anisotropy cap 8; non-periodic world-space weathering" };
			} else if (id === "lighting") {
				rec.bytes = state.boxBuffers.minmax.byteLength + state.boxBuffers.z.byteLength; rec.gpuBytes = rec.bytes; rec.vertices = 0; rec.triangles = 0; rec.draws = 0;
				rec.detail = { shaderOnly: true, boxes: state.boxCount, uniformBytes: rec.bytes, shadowMap: false, raysPerFragment: 4, shadowBoxes: state.boxCount, nightRule: "day surfaces hidden; native windows restored" };
			}
		}
	}

	function cachedEnhancementTiming() {
		return {
			base: { ...state.enhancementBaseTiming },
			byEnhancement: Object.fromEntries(WORLD_ENHANCEMENT_IDS.map((id) => [id, { ...(state.cached?.enhancementTimes?.[id] ?? {}) }])),
			data: { ...(state.cached?.enhancementCpuTiming ?? {}) },
		};
	}

	function disposeGeometryAndMaterials() {
		const seen = state.disposedObjects ?? (state.disposedObjects = new WeakSet());
		const once = (obj: any, fn: () => void) => {
			if (!obj) return;
			if (seen.has(obj)) { state.stats.disposed.doubleDispose += 1; return; }
			seen.add(obj);
			try { fn(); } catch {}
		};
		let geometries = 0, materials = 0;
		for (const g of state.geometries ?? []) { once(g, () => g.dispose()); geometries += 1; }
		for (const m of state.materialList ?? []) { once(m, () => m?.dispose?.()); materials += 1; }
		state.stats.disposed.geometries += geometries;
		state.stats.disposed.materials += materials;
		state.stats.disposed.total += geometries + materials;
		state.geometries = [];
		state.materialList = [];
	}

	function buildThreeScene(cached: any, sceneOptions: any = {}) {
		const THREE = state.THREE;
		const sceneStart = nowMs();
		const scene = new THREE.Scene();
		scene.matrixWorldAutoUpdate = false;
		const camera = new THREE.Camera();
		camera.matrixAutoUpdate = false;
		camera.matrixWorldAutoUpdate = false;
		camera.matrix.identity();
		camera.matrixWorld.identity();
		camera.matrixWorldInverse.identity();
		camera.projectionMatrix = new THREE.Matrix4();
		camera.projectionMatrixInverse = new THREE.Matrix4();

		const reuseTextures = Boolean(sceneOptions.reuseTextures && state.renderer && state.texturesByName);
		if (reuseTextures) {
			disposeGeometryAndMaterials();
		} else {
			state.geometries = [];
			state.textures = [];
			state.materialList = [];
		}
		state.materials = { facade: null, roof: null, foliage: null, foliageClusters: null, contact: null, prop: null, marker: null, sentinel: null };
		state.meshes = { facade: null, roof: null, foliage: null, probes: null, sentinel: null, arch: [], trim: null, propsBase: null, propDetailed: [], foliageBaseline: null, foliageEnhanced: [], contact: null };
		state.enhancementBuilt = new Set<string>();
		state.detailedPropStats = [];
		const maxAniso = Number(state.renderer?.capabilities?.getMaxAnisotropy?.() || 1);
		let tex: any;
		if (reuseTextures) {
			tex = state.texturesByName;
			state.textures = Object.values(tex);
		} else {
			tex = {
				facadeAlbedo: trackTexture(makeDataTexture(THREE, cached.textureData.facadeAlbedo, maxAniso)),
				facadeMask: trackTexture(makeDataTexture(THREE, cached.textureData.facadeMask, maxAniso)),
				roofAlbedo: trackTexture(makeDataTexture(THREE, cached.textureData.roofAlbedo, maxAniso)),
				canopy: trackTexture(makeDataTexture(THREE, cached.textureData.canopy, maxAniso)),
			};
			state.texturesByName = tex;
		}

		const facadeMat = trackMaterial(makeArchMaterial(THREE, tex.facadeAlbedo, tex.facadeMask));
		const roofMat = trackMaterial(makeArchMaterial(THREE, tex.roofAlbedo, tex.facadeMask));
		const propMat = trackMaterial(makePropMaterial(THREE, tex.roofAlbedo, tex.facadeMask));
		state.materials.facade = facadeMat;
		state.materials.roof = roofMat;
		state.materials.prop = propMat;
		for (const batch of cached.arch.batches) {
			const g = trackGeometry(makeGeometry(THREE, batch.attrs, batch.itemSize));
			const mat = batch.sheet === "facade" ? facadeMat : roofMat;
			const mesh = makeMesh(THREE, g, mat, 0);
			mesh.visible = Boolean(state.dayVisible);
			scene.add(mesh);
			state.meshes.arch.push(mesh);
			state.meshes[batch.sheet] = mesh;
			mesh.userData.materialBatch = batch.material;
		}
		if (!cached.enhancementTimes) cached.enhancementTimes = {};
		if (cached.trim) {
			const t0 = nowMs();
			const g = trackGeometry(makeGeometry(THREE, cached.trim.attrs, cached.trim.itemSize));
			const mesh = makeMesh(THREE, g, roofMat, 0);
			scene.add(mesh);
			state.meshes.trim = mesh;
			state.enhancementBuilt.add("recesses");
			cached.enhancementTimes.recesses = { ...(cached.enhancementTimes.recesses ?? {}), gpuMs: nowMs() - t0 };
		}
		// Base unit-cube prop instances (parity) + detailed templates (roofscape).
		const baseProps = buildPropMeshes(scene, cached, false);
		state.stats.propBase = baseProps.map((x: any) => ({ kind: x.kind, count: x.count, templateBytes: x.template.bytes, instanceBytes: x.instanceBytes, bytes: x.bytes, triangles: x.triangles }));
		if (cached.propTemplatesDetailed) {
			const t0 = nowMs();
			state.detailedPropStats = buildPropMeshes(scene, cached, true);
			if (state.detailedPropStats.length) {
				state.enhancementBuilt.add("roofscape");
				cached.enhancementTimes.roofscape = { ...(cached.enhancementTimes.roofscape ?? {}), gpuMs: nowMs() - t0 };
			}
		}
		// Foliage: baseline cutout cards (parity) + enhanced instanced templates (toggled).
		if (cached.foliageCpu) buildFoliageBaselineMesh(scene, cached);
		if (cached.foliageInstanced) {
			const t0 = nowMs();
			buildFoliageEnhancedMeshes(scene, cached);
			state.enhancementBuilt.add("foliage");
			cached.enhancementTimes.foliage = { ...(cached.enhancementTimes.foliage ?? {}), gpuMs: nowMs() - t0 };
		}
		state.enhancementBuilt.add("materials");
		state.enhancementBuilt.add("lighting");
		// Analytic sun-shadow boxes (local ENU AABB per P06a feature, aligned with a_meta.w).
		state.boxBuffers = { minmax: new Float32Array(8 * 4), z: new Float32Array(8 * 2) };
		for (let i = 0; i < 8; i += 1) {
			const b = cached.arch.featureBoxes?.[i];
			if (!b) continue;
			state.boxBuffers.minmax.set([b.minE, b.minN, b.maxE, b.maxN], i * 4);
			state.boxBuffers.z.set([b.minU, b.maxU], i * 2);
		}
		state.boxCount = Math.min(8, cached.arch.featureBoxes?.length ?? 0);

		const probeDefs = probeDefinitions(cached.fixture, cached.mesh);
		state.probes = probeDefs;
		const seamIds = new Set((cached.fixture.features ?? []).filter((f: any) => f.tileConvention).map((f: any) => f.canonicalId ?? f.featureId));
		const seamFeats = (cached.mesh.features ?? []).filter((f: any) => seamIds.has(f.canonicalId) && f.bounds);
		const sb = seamFeats.length ? seamFeats.map((f: any) => f.bounds) : [cached.mesh.bounds];
		const sMinE = Math.min(...sb.map((b: any) => Number(b.minE)));
		const sMaxE = Math.max(...sb.map((b: any) => Number(b.maxE)));
		const sMinN = Math.min(...sb.map((b: any) => Number(b.minN)));
		const sMaxN = Math.max(...sb.map((b: any) => Number(b.maxN)));
		const sMinU = Math.min(...sb.map((b: any) => Number(b.minU)));
		const sMaxU = Math.max(...sb.map((b: any) => Number(b.maxU)));
		state.sentinelLocal = [
			(sMinE + sMaxE) * 0.5,
			(sMinN + sMaxN) * 0.5,
			sMinU + Math.min(8, Math.max(1, (sMaxU - sMinU) * 0.5)),
		];
		const probeGeo = createMarkerGeometry(THREE, probeDefs.map((p: any) => ({ local: p.local, color: p.color })), 5);
		const probeMat = trackMaterial(makeMarkerMaterial(THREE, 5));
		state.materials.marker = probeMat;
		const probeMesh = makeMesh(THREE, trackGeometry(probeGeo.geometry), probeMat, 1000);
		probeMesh.visible = false;
		scene.add(probeMesh);
		state.meshes.probes = probeMesh;

		const sentinelGeo = createMarkerGeometry(THREE, [{ local: state.sentinelLocal, color: SENTINEL.glColor.slice(0, 3) }], 8);
		const sentinelMat = trackMaterial(makeMarkerMaterial(THREE, 8));
		state.materials.sentinel = sentinelMat;
		const sentinelMesh = makeMesh(THREE, trackGeometry(sentinelGeo.geometry), sentinelMat, 1001);
		sentinelMesh.visible = false;
		scene.add(sentinelMesh);
		state.meshes.sentinel = sentinelMesh;

		state.scene = scene;
		state.camera = camera;
		state.stats.textures = {
			facadeAlbedo: { width: cached.textureData.facadeAlbedo.levels[0].width, height: cached.textureData.facadeAlbedo.levels[0].height, levels: cached.textureData.facadeAlbedo.levels.length, bytes: cached.textureData.facadeAlbedo.bytes, decodedBytes: cached.textureData.facadeAlbedo.decodedBytes, files: cached.textureData.facadeAlbedo.files },
			facadeMask: { width: cached.textureData.facadeMask.levels[0].width, height: cached.textureData.facadeMask.levels[0].height, levels: cached.textureData.facadeMask.levels.length, bytes: cached.textureData.facadeMask.bytes, decodedBytes: cached.textureData.facadeMask.decodedBytes, files: cached.textureData.facadeMask.files },
			roofAlbedo: { width: cached.textureData.roofAlbedo.levels[0].width, height: cached.textureData.roofAlbedo.levels[0].height, levels: cached.textureData.roofAlbedo.levels.length, bytes: cached.textureData.roofAlbedo.bytes, decodedBytes: cached.textureData.roofAlbedo.decodedBytes, files: cached.textureData.roofAlbedo.files },
			canopy: { width: cached.textureData.canopy.levels[0].width, height: cached.textureData.canopy.levels[0].height, levels: cached.textureData.canopy.levels.length, bytes: cached.textureData.canopy.bytes, decodedBytes: cached.textureData.canopy.decodedBytes, files: cached.textureData.canopy.files },
			totalBytes: cached.textureData.facadeAlbedo.bytes + cached.textureData.facadeMask.bytes + cached.textureData.roofAlbedo.bytes + cached.textureData.canopy.bytes,
			totalDecodedBytes: cached.textureData.facadeAlbedo.decodedBytes + cached.textureData.facadeMask.decodedBytes + cached.textureData.roofAlbedo.decodedBytes + cached.textureData.canopy.decodedBytes,
		};
		const trimTriangles = cached.trim && state.enhancements.recesses ? cached.trim.triangles : 0;
		const trimBytes = cached.trim && state.enhancements.recesses ? cached.trim.bytes : 0;
		state.stats.geometry = {
			batches: cached.arch.batches.map((b: any) => ({ material: b.material, sheet: b.sheet, featureCount: b.featureCount, vertices: b.vertexCount, triangles: b.triangles, bytes: b.bytes })),
			vertices: cached.arch.vertices + (cached.trim && state.enhancements.recesses ? cached.trim.vertexCount : 0),
			triangles: (cached.mesh.triangleCount ?? 0) + (cached.arch.propCount ?? 0) * 12 + trimTriangles,
			props: cached.arch.propCount ?? (cached.arch.props?.length ?? 0),
			bytes: cached.arch.baseBytes + trimBytes,
			meshTriangles: cached.mesh.triangleCount ?? 0,
			propTrianglesBase: (cached.arch.propCount ?? 0) * 12,
			trimTriangles,
			basePropInstances: cached.arch.props?.length ?? 0,
		};
		const folActive = state.enhancements.foliage && cached.foliageInstanced;
		state.stats.foliage = {
			mode: folActive ? "instanced-clusters" : cached.foliageCpu ? "cutout-cards" : "none",
			trees: folActive ? cached.foliageInstanced.trees : cached.foliageCpu?.trees ?? 0,
			vertices: folActive
				? cached.foliageInstanced.broadleaf.template.vertexCount * cached.foliageInstanced.broadleafCount + cached.foliageInstanced.palm.template.vertexCount * cached.foliageInstanced.palmCount + cached.foliageInstanced.contact.template.vertexCount * cached.foliageInstanced.contact.instanceCount
				: cached.foliageCpu?.vertexCount ?? 0,
			triangles: folActive ? cached.foliageInstanced.triangles : cached.foliageCpu?.triangles ?? 0,
			bytes: folActive ? cached.foliageInstanced.bytes : cached.foliageCpu?.bytes ?? 0,
			cells: folActive ? cached.foliageInstanced.crowns?.length ?? 0 : cached.foliageCpu?.crowns?.length ?? 0,
			archiveRecords: cached.treeRecords.length,
			broadleaf: folActive ? cached.foliageInstanced.broadleafCount : 0,
			palm: folActive ? cached.foliageInstanced.palmCount : 0,
			understory: folActive ? cached.foliageInstanced.understoryCount : 0,
			contactDiscs: folActive ? cached.foliageInstanced.contact.instanceCount : 0,
			crownSamples: (folActive ? cached.foliageInstanced.crowns : cached.foliageCpu?.crowns ?? []).slice(0, 24).map((c: any) => ({ e: Math.round(c.e * 100) / 100, n: Math.round(c.n * 100) / 100, heightM: Math.round(c.heightM * 100) / 100 })),
		};
		state.stats.fixture = {
			fixtureId: cached.fixture.fixtureId,
			featureCount: cached.mesh.features?.length ?? 0,
			features: (cached.mesh.features ?? []).map((f: any) => ({ id: f.canonicalId, family: f.family, openingMode: f.openingMode, openings: f.openings?.length ?? 0, props: f.props?.length ?? 0, heightM: f.heightM, synthetic: Boolean((cached.fixture.features ?? []).find((x: any) => (x.canonicalId ?? x.featureId) === f.canonicalId)?.synthetic) })),
			ownershipKeys: cached.ownership.keys.length,
			ownershipReliable: cached.ownership.reliable,
			sourceFiles: cached.fixture.p07cFixtureSources ?? null,
		};
		const sceneMs = nowMs() - sceneStart;
		state.enhancementBaseTiming.sceneBuildMs = sceneMs;
		syncEnhancementStats(cached);
		applyEnhancementState();
	}

	function createRendererFromContext() {
		const THREE = state.THREE;
		const gl = state.gl;
		const map = state.map;
		const canvas = map.getCanvas();
		const pre = captureGLState(gl);
		const fb = framebufferPolicy(pre.values.FRAMEBUFFER_BINDING);
		if (!fb.allowed) {
			restoreGLState(gl, pre);
			throw new Error(fb.reason ?? "non-default framebuffer");
		}
		const prevEngine = canvas.getAttribute("data-engine");
		const renderer = new THREE.WebGLRenderer({
			canvas,
			context: gl,
			antialias: false,
			alpha: true,
			stencil: false,
			depth: true,
			preserveDrawingBuffer: false,
			powerPreference: "default",
		});
		renderer.autoClear = false;
		renderer.autoClearColor = false;
		renderer.autoClearDepth = false;
		renderer.autoClearStencil = false;
		if (renderer.shadowMap) renderer.shadowMap.enabled = false;
		renderer.setViewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
		state.lastViewportW = gl.drawingBufferWidth;
		state.lastViewportH = gl.drawingBufferHeight;
		restoreGLState(gl, pre);
		const post = captureGLState(gl);
		const diff = diffGLState(pre, post);
		state.stats.glState.constructorMismatches = diff.length;
		state.stats.glState.constructorMismatchesList = diff.slice(0, 12);
		state.stats.renderer.dataEngineAttribute = canvas.getAttribute("data-engine");
		state.renderer = renderer;
		state.prevEngineAttr = prevEngine;
		state.canvas = canvas;
		if (diff.length) {
			restoreGLState(gl, pre);
		}
	}

	async function loadAll() {
		const fetchImpl = opts.fetchImpl;
		const signal = state.controller?.signal;
		const dataStart = nowMs();
		const res = await fetchImpl(opts.fixtureUrl, { signal });
		if (!res.ok) throw new Error(`fixture HTTP ${res.status}`);
		const fixture = await res.json();
		const mesh = buildWorldMesh(fixture, { expectedKitVersion: fixture.kitVersion, expectedHashes: fixture.contentHashes });
		const arch = buildSharedArchitectureByMaterial(mesh, fixture);
		// Base parity units are all built; enhancement-only resources are timed separately so the
		// reported incremental CPU/GPU cost is honest and each enhancement can be toggled live.
		const propTemplates = { basic: buildPropTemplate("basic") };
		const tRecess0 = nowMs();
		const trim = buildSharedRecessTrim(mesh, fixture);
		const recessCpuMs = nowMs() - tRecess0;
		const tRoof0 = nowMs();
		const propTemplatesDetailed = {
			tank: buildPropTemplate("tank"),
			shade: buildPropTemplate("shade"),
			vent: buildPropTemplate("vent"),
		};
		const roofCpuMs = nowMs() - tRoof0;
		const [facadeAlbedo, facadeMask, roofAlbedo, canopy, treeRecords] = await Promise.all([
			decodeLevels(filesFor("facade-modular", "albedo", tier), fetchImpl, signal),
			decodeLevels(filesFor("facade-modular", "mask", tier), fetchImpl, signal),
			decodeLevels(filesFor("roofscape-modular", "albedo", tier), fetchImpl, signal),
			decodeLevels(filesFor("canopy-cutout", "albedoAlpha", tier), fetchImpl, signal),
			loadTreeRecords(fixture, opts.treeIndexUrl, opts.treeBinUrl, fetchImpl, signal).catch(() => []),
		]);
		const bounds = fixturePreviewBounds(fixture) ?? mesh.bounds;
		const foliageCpu = buildSharedFoliage(treeRecords, fixture, { cap: tier === "mobile" ? 120 : 190, marginM: 190, bounds });
		const tFoliage0 = nowMs();
		const foliageInstanced = buildSharedFoliageInstanced(treeRecords, fixture, { cap: tier === "mobile" ? 120 : 190, marginM: 190, bounds });
		const foliageCpuMs = nowMs() - tFoliage0;
		const ownership = nativeOwnershipKeys(fixture.features ?? []);
		const enhancementTimes: Record<string, any> = {
			recesses: { cpuMs: recessCpuMs, gpuMs: 0 },
			roofscape: { cpuMs: roofCpuMs, gpuMs: 0 },
			foliage: { cpuMs: foliageCpuMs, gpuMs: 0 },
			materials: { cpuMs: 0, gpuMs: 0 },
			lighting: { cpuMs: 0, gpuMs: 0 },
		};
		const dataBuildMs = nowMs() - dataStart;
		return {
			fixture,
			mesh,
			arch,
			trim,
			propTemplates,
			propTemplatesDetailed,
			foliageCpu,
			foliageCpuBaseBytes: foliageCpu?.bytes ?? 0,
			foliageInstanced,
			treeRecords,
			textureData: { facadeAlbedo, facadeMask, roofAlbedo, canopy },
			ownership,
			enhancementTimes,
			enhancementCpuTiming: { dataBuildMs, recessCpuMs, roofCpuMs, foliageCpuMs },
		};
	}

	// ---------------------------------------------------------------------------
	// Dynamic runtime: ingest live source features + archive foliage in bounded batches
	// ---------------------------------------------------------------------------
	const DYNAMIC_KIT_VERSION = "atlas-world-kit-p06b-1";

	function createDynamicState() {
		const mobile = tier === "mobile";
		return {
			listeners: [] as [string, any][],
			viewSig: "",
			ingest: null as DynamicIngest | null,
			byId: new Map<string, DynamicFootprint>(),
			metaById: new Map<string, { score: number; x: number; y: number }>(),
			accepted: new Map<string, any>(),
			candidateOrder: [] as string[],
			cursor: 0,
			groups: new Map<string, any>(),
			origin: null as [number, number] | null,
			treeIndex: null as Map<string, { o: number; n: number }> | null,
			treeTiles: new Map<string, any>(),
			treeInflight: new Map<string, Promise<any>>(),
			treeNeededActive: [] as string[],
			treeBounds: null as [number, number, number, number] | null,
			treeBoundsKey: "",
			foliageKey: "",
			foliageCpu: null as any,
			foliageInstanced: null as any,
			foliageCpuMs: 0,
			treeRecords: [] as SharedFoliageRecord[],
			treeRecordsCount: 0,
			textureData: null as any,
			propTemplates: null as any,
			propTemplatesDetailed: null as any,
			batchSize: mobile ? 120 : 240,
			maxFeatures: mobile ? 600 : 1200,
			maxTreeTiles: mobile ? 4 : 6,
			maxCachedTreeTiles: mobile ? 8 : 12,
			updates: 0,
			sceneBuilds: 0,
			builtCount: 0,
			lastBuildMs: 0,
			extractTimer: null as any,
			idleScheduled: null as { kind: "idle" | "timeout"; id: any } | null,
			lastReason: "init",
			appliedSignature: "",
			errors: [] as string[],
		};
	}

	function dynamicViewSignature(map: any) {
		const c = map?.getCenter?.();
		const zoom = Number(map?.getZoom?.() ?? 0);
		const pitch = Number(map?.getPitch?.() ?? 0);
		const bearing = Number(map?.getBearing?.() ?? 0);
		const canvas = map?.getCanvas?.();
		const w = Number(canvas?.clientWidth || map?.getContainer?.()?.clientWidth || 0);
		const h = Number(canvas?.clientHeight || map?.getContainer?.()?.clientHeight || 0);
		let tiles = "";
		try {
			const ids = map?.style?.tileManagers?.heights?.getRenderableIds?.();
			if (Array.isArray(ids)) tiles = ids.slice().sort().join(",");
		} catch {}
		return `${c ? Number(c.lng).toFixed(5) : ""},${c ? Number(c.lat).toFixed(5) : ""}|${zoom.toFixed(3)}|${pitch.toFixed(1)}|${bearing.toFixed(1)}|${w}x${h}|${tiles}`;
	}

	function queryHeightFeatures(map: any): any[] {
		try {
			if (!map?.style?.tileManagers?.heights && !map?.getSource?.("heights")) return [];
			const features = map.querySourceFeatures("heights", { sourceLayer: "buildings" });
			return Array.isArray(features) ? features : [];
		} catch {
			return [];
		}
	}

	function tileCenterDistance(key: string, center: [number, number]): number {
		const [z, x, y] = key.split("/").map(Number);
		const n = 2 ** z;
		const lon = ((x + 0.5) / n) * 360 - 180;
		const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 0.5)) / n))) * 180) / Math.PI;
		const dx = (lon - center[0]) * Math.cos((center[1] * Math.PI) / 180);
		const dy = lat - center[1];
		return Math.hypot(dx, dy);
	}

	function extractDynamicView(preserveAccepted: boolean, initial: boolean, viewSig?: string) {
		const dyn = state.dynamic;
		const map = state.map;
		if (!dyn || !map) return;
		const centerLL: [number, number] = [Number(map.getCenter?.().lng ?? 0), Number(map.getCenter?.().lat ?? 0)];
		const zoom = Number(map.getZoom?.() ?? 0);
		const canvas = map.getCanvas?.();
		const W = Number(canvas?.clientWidth || map.getContainer?.()?.clientWidth || 1440);
		const H = Number(canvas?.clientHeight || map.getContainer?.()?.clientHeight || 900);
		const raw = queryHeightFeatures(map);
		const ingest = ingestSourceFeatures(raw);
		dyn.ingest = ingest;
		dyn.groups = ingest.groups;
		dyn.byId = new Map<string, DynamicFootprint>(ingest.footprints.map((f) => [f.canonicalId, f]));
		if (!dyn.origin || initial) dyn.origin = centerLL;
		else if (dyn.origin) {
			const mpLon = 111320 * Math.cos((dyn.origin[1] * Math.PI) / 180);
			const dx = (centerLL[0] - dyn.origin[0]) * mpLon;
			const dy = (centerLL[1] - dyn.origin[1]) * 110574;
			if (Math.hypot(dx, dy) > 2500) dyn.origin = centerLL;
		}
		const marginPx = 160;
		const scored: { id: string; score: number; x: number; y: number }[] = [];
		for (const fp of ingest.footprints) {
			let x = NaN, y = NaN;
			try {
				const p = map.project([fp.centroid[0], fp.centroid[1]]);
				x = Number(p.x); y = Number(p.y);
			} catch {}
			if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
			if (x < -marginPx || x > W + marginPx || y < -marginPx || y > H + marginPx) continue;
			scored.push({ id: fp.canonicalId, score: Math.hypot(x - W * 0.5, y - H * 0.5), x, y });
		}
		scored.sort((a, b) => a.score - b.score || a.id.localeCompare(b.id));
		dyn.metaById = new Map(scored.map((s) => [s.id, { score: s.score, x: s.x, y: s.y }]));
		dyn.candidateOrder = scored.map((s) => s.id);
		dyn.detailIds = new Set(dyn.candidateOrder.slice(0, tier === "mobile" ? 36 : 96));
		let accepted = new Map<string, any>();
		if (preserveAccepted) {
			const preferred = new Set(dyn.candidateOrder.slice(0, dyn.maxFeatures));
			const retained: { id: string; fp: DynamicFootprint; score: number; x: number; y: number }[] = [];
			for (const [id] of dyn.accepted) {
				if (!preferred.has(id)) continue;
				const fp = dyn.byId.get(id);
				const meta = dyn.metaById.get(id);
				if (!fp || !meta) continue;
				retained.push({ id, fp, score: meta.score, x: meta.x, y: meta.y });
			}
			retained.sort((a, b) => a.score - b.score || a.id.localeCompare(b.id));
			for (const item of retained.slice(0, dyn.maxFeatures)) accepted.set(item.id, { fp: item.fp, score: item.score, x: item.x, y: item.y });
		}
		let cursor = 0;
		let added = 0;
		while (cursor < scored.length && accepted.size < dyn.maxFeatures && added < dyn.batchSize) {
			const item = scored[cursor++];
			if (accepted.has(item.id)) continue;
			const fp = dyn.byId.get(item.id);
			if (!fp) continue;
			accepted.set(item.id, { fp, score: item.score, x: item.x, y: item.y });
			added += 1;
		}
		dyn.accepted = accepted;
		dyn.cursor = cursor;
		const treeBoundsInfo = dynamicTreeBounds(centerLL, zoom, W, H);
		const treeBoundsKey = treeBoundsInfo.boundsLonLat.map((v) => v.toFixed(6)).join(",");
		if (treeBoundsKey !== dyn.treeBoundsKey) {
			dyn.treeBoundsKey = treeBoundsKey;
			dyn.treeBounds = treeBoundsInfo.boundsLonLat;
		}
		let needed = treeTileRangeForBounds(treeBoundsInfo.boundsLonLat, 14);
		if (dyn.treeIndex) needed = needed.filter((k) => dyn.treeIndex!.has(k));
		else needed = [];
		needed.sort((a, b) => tileCenterDistance(a, centerLL) - tileCenterDistance(b, centerLL) || a.localeCompare(b));
		dyn.treeNeededActive = needed.slice(0, dyn.maxTreeTiles);
		// Keep the archive cache bounded while roaming: evict distant inactive tiles once over cap.
		if (dyn.treeTiles.size > dyn.maxCachedTreeTiles) {
			const active = new Set(dyn.treeNeededActive as string[]);
			const evictable = [...dyn.treeTiles.keys()]
				.filter((k: string) => !active.has(k) && !dyn.treeInflight.has(k))
				.sort((a: string, b: string) => tileCenterDistance(b, centerLL) - tileCenterDistance(a, centerLL) || a.localeCompare(b));
			for (const key of evictable) {
				if (dyn.treeTiles.size <= dyn.maxCachedTreeTiles) break;
				dyn.treeTiles.delete(key);
			}
		}
		dyn.viewSig = viewSig ?? dynamicViewSignature(map);
	}

	async function fetchDynamicTreeTile(dyn: any, key: string): Promise<any> {
		const cachedTile = dyn.treeTiles.get(key);
		if (cachedTile) return cachedTile;
		const inflight = dyn.treeInflight.get(key);
		if (inflight) return inflight;
		const entry = dyn.treeIndex?.get(key);
		if (!entry) {
			const missing = { records: [] as SharedFoliageRecord[], failed: true, bytes: 0 };
			dyn.treeTiles.set(key, missing);
			return missing;
		}
		const signal = state.controller?.signal;
		const promise = (async () => {
			try {
				const start = Number(entry.o);
				const count = Number(entry.n);
				const end = start + count * 8 - 1;
				const r = await opts.fetchImpl(opts.treeBinUrl, { headers: { Range: `bytes=${start}-${end}` }, signal });
				if (!r.ok && r.status !== 206) throw new Error(`${key} tree range HTTP ${r.status}`);
				const buf = await r.arrayBuffer();
				const view = new DataView(buf);
				const parts = key.split("/");
				const tileX = Number(parts[1]);
				const tileY = Number(parts[2]);
				const n = Math.min(count, Math.floor(buf.byteLength / 8));
				const records: SharedFoliageRecord[] = new Array(n);
				for (let i = 0; i < n; i += 1) {
					const o = i * 8;
					records[i] = {
						tileKey: key,
						tileX,
						tileY,
						recordIndex: i,
						x: view.getUint16(o, true),
						y: view.getUint16(o + 2, true),
						heightDm: view.getUint8(o + 4),
						radiusDm: view.getUint8(o + 5),
						seed: view.getUint8(o + 6),
					};
				}
				const loaded = { records, failed: false, bytes: buf.byteLength };
				dyn.treeTiles.set(key, loaded);
				return loaded;
			} catch (error: any) {
				if (signal?.aborted || state.disposed) return { records: [] as SharedFoliageRecord[], failed: true, aborted: true, bytes: 0 };
				const failed = { records: [] as SharedFoliageRecord[], failed: true, error: String(error?.message ?? error).slice(0, 120), bytes: 0 };
				dyn.treeTiles.set(key, failed);
				return failed;
			} finally {
				dyn.treeInflight.delete(key);
			}
		})();
		dyn.treeInflight.set(key, promise);
		return promise;
	}

	async function loadDynamicTreeTiles(dyn: any, maxTiles: number) {
		const pending = dyn.treeNeededActive.filter((k: string) => !dyn.treeTiles.has(k) && !dyn.treeInflight.has(k));
		const batch = pending.slice(0, Math.max(0, maxTiles));
		if (!batch.length) return 0;
		await Promise.all(batch.map((key: string) => fetchDynamicTreeTile(dyn, key)));
		return batch.length;
	}

	function collectDynamicTreeRecords(dyn: any): SharedFoliageRecord[] {
		const bounds = dyn.treeBounds;
		if (!bounds) return [];
		const centerLat = (bounds[1] + bounds[3]) * 0.5;
		const marginLon = 280 / (111320 * Math.cos((centerLat * Math.PI) / 180));
		const marginLat = 280 / 110574;
		const minLon = bounds[0] - marginLon, maxLon = bounds[2] + marginLon;
		const minLat = bounds[1] - marginLat, maxLat = bounds[3] + marginLat;
		const out: SharedFoliageRecord[] = [];
		for (const key of dyn.treeNeededActive) {
			const tile = dyn.treeTiles.get(key);
			if (!tile || !tile.records?.length) continue;
			for (const rec of tile.records as SharedFoliageRecord[]) {
				const [lon, lat] = tileLngLat(rec.tileX, rec.tileY, rec.x, rec.y);
				if (lon < minLon || lon > maxLon || lat < minLat || lat > maxLat) continue;
				out.push(rec);
			}
		}
		return out;
	}

	function dynamicPendingTreeKeys(dyn: any): string[] {
		return (dyn.treeNeededActive as string[]).filter((k: string) => !dyn.treeTiles.has(k) && !dyn.treeInflight.has(k));
	}

	function dynamicPendingCandidateIds(dyn: any): string[] {
		if (!dyn.ingest || dyn.accepted.size >= dyn.maxFeatures) return [];
		const out: string[] = [];
		const budget = dyn.maxFeatures - dyn.accepted.size;
		for (let i = dyn.cursor; i < dyn.candidateOrder.length && out.length < budget; i += 1) {
			const id = dyn.candidateOrder[i];
			if (!dyn.accepted.has(id) && dyn.byId.has(id)) out.push(id);
		}
		return out;
	}

	function dynamicBuiltFootprints(dyn: any): DynamicFootprint[] {
		return completeTupleFootprints(dyn.ingest, dyn.accepted.keys());
	}

	function dynamicLoadedTreeKeys(dyn: any): string[] {
		return (dyn.treeNeededActive as string[])
			.filter((k: string) => dyn.treeTiles.get(k)?.records?.length)
			.map((k: string) => `${k}:${dyn.treeTiles.get(k).records.length}`);
	}

	function dynamicSceneSignature(dyn: any, built: DynamicFootprint[]): string {
		const origin: [number, number] = dyn.origin ? [dyn.origin[0], dyn.origin[1]] : [0, 0];
		return hashStable(`${built.map((f) => f.canonicalId).join(",")}|${[...(dyn.detailIds ?? [])].sort().join(",")}|${origin[0].toFixed(5)},${origin[1].toFixed(5)}|${dynamicLoadedTreeKeys(dyn).join(",")}|${dyn.treeBoundsKey}|${tier}`);
	}

	function buildDynamicCached(dyn: any) {
		const built = dynamicBuiltFootprints(dyn);
		dyn.builtCount = built.length;
		const origin: [number, number] = dyn.origin ? [dyn.origin[0], dyn.origin[1]] : [0, 0];
		const buildStart = nowMs();
		let fixture: any;
		let mesh: any;
		if (built.length) {
			const fx = fixtureFromFootprints(built, { originLngLat: origin, kitVersion: DYNAMIC_KIT_VERSION });
			fixture = fx.fixture;
			// Illustrative relief only. Keep all neighbours in the setback/collision test.
			mesh = buildWorldMesh(fixture, { expectedKitVersion: fixture.kitVersion, propIds: dyn.detailIds });
		} else {
			const b = dyn.treeBounds ?? [origin[0] - 0.01, origin[1] - 0.01, origin[0] + 0.01, origin[1] + 0.01];
			fixture = emptyDynamicFixture(origin, b, DYNAMIC_KIT_VERSION);
			mesh = {
				key: "dynamic-live",
				revision: fixture.revision,
				originLngLat: [origin[0], origin[1]],
				kitVersion: fixture.kitVersion,
				positionsENU: new Float32Array(),
				normalsENU: new Float32Array(),
				uv: new Float32Array(),
				indices: new Uint32Array(),
				groups: [],
				instances: [],
				instanceMeta: [],
				features: [],
				gaps: [],
				bounds: { minE: 0, maxE: 0, minN: 0, maxN: 0, minU: 0, maxU: 0 },
				vertexCount: 0,
				triangleCount: 0,
			};
		}
		const arch = buildSharedArchitectureByMaterial(mesh, fixture);
		if (!dyn.propTemplates) dyn.propTemplates = { basic: buildPropTemplate("basic") };
		if (!dyn.propTemplatesDetailed) dyn.propTemplatesDetailed = { tank: buildPropTemplate("tank"), shade: buildPropTemplate("shade"), vent: buildPropTemplate("vent") };
		const tRecess0 = nowMs();
		const trim = buildSharedRecessTrim(mesh, fixture);
		const recessCpuMs = nowMs() - tRecess0;
		const propTemplates = dyn.propTemplates;
		const propTemplatesDetailed = dyn.propTemplatesDetailed;
		const treeRecords = collectDynamicTreeRecords(dyn);
		dyn.treeRecords = treeRecords;
		dyn.treeRecordsCount = treeRecords.length;
		const proj = projectionOf(fixture);
		const tb = dyn.treeBounds ?? fixture.boundsLonLat;
		const a = lonLatToENU(proj, tb[0], tb[1]);
		const c = lonLatToENU(proj, tb[2], tb[3]);
		const bounds = { minE: Math.min(a[0], c[0]), maxE: Math.max(a[0], c[0]), minN: Math.min(a[1], c[1]), maxN: Math.max(a[1], c[1]) };
		const loadedTreeKeys = dynamicLoadedTreeKeys(dyn);
		const foliageKey = hashStable(`${loadedTreeKeys.join(",")}|${dyn.treeBoundsKey}|${origin[0].toFixed(6)},${origin[1].toFixed(6)}|${tier}`);
		let foliageCpu = dyn.foliageCpu;
		let foliageInstanced = dyn.foliageInstanced;
		if (dyn.foliageKey !== foliageKey || !foliageInstanced) {
			const tFoliage0 = nowMs();
			const cap = tier === "mobile" ? 120 : 190;
			foliageCpu = buildSharedFoliage(treeRecords, fixture, { cap, marginM: 190, bounds });
			foliageInstanced = buildSharedFoliageInstanced(treeRecords, fixture, { cap, marginM: 190, bounds });
			dyn.foliageCpuMs = nowMs() - tFoliage0;
			dyn.foliageCpu = foliageCpu;
			dyn.foliageInstanced = foliageInstanced;
			dyn.foliageKey = foliageKey;
		}
		const ownership = nativeOwnershipKeys(fixture.features ?? []);
		const enhancementTimes: Record<string, any> = {
			recesses: { cpuMs: recessCpuMs, gpuMs: 0 },
			roofscape: { cpuMs: 0, gpuMs: 0 },
			foliage: { cpuMs: dyn.foliageCpuMs ?? 0, gpuMs: 0 },
			materials: { cpuMs: 0, gpuMs: 0 },
			lighting: { cpuMs: 0, gpuMs: 0 },
		};
		const dataBuildMs = nowMs() - buildStart;
		dyn.lastBuildMs = dataBuildMs;
		return {
			fixture,
			mesh,
			arch,
			trim,
			propTemplates,
			propTemplatesDetailed,
			foliageCpu,
			foliageCpuBaseBytes: foliageCpu?.bytes ?? 0,
			foliageInstanced,
			treeRecords,
			textureData: dyn.textureData,
			ownership,
			enhancementTimes,
			enhancementCpuTiming: { dataBuildMs, recessCpuMs, roofCpuMs: 0, foliageCpuMs: dyn.foliageCpuMs ?? 0 },
		};
	}

	function syncDynamicStats(dyn: any) {
		const fixtureFeatures = state.stats.fixture?.features?.length ?? 0;
		const pendingIds = dynamicPendingCandidateIds(dyn);
		state.stats.dynamic = {
			mode: "dynamic",
			updates: dyn.updates,
			sceneBuilds: dyn.sceneBuilds,
			lastReason: dyn.lastReason,
			accepted: dyn.accepted.size,
			built: dyn.builtCount,
			builtFeatures: fixtureFeatures,
			cap: dyn.maxFeatures,
			batchSize: dyn.batchSize,
			pendingBatches: Math.ceil(pendingIds.length / dyn.batchSize),
			pendingCandidates: pendingIds.length,
			pendingTreeTiles: dynamicPendingTreeKeys(dyn).length,
			sourceFeatures: dyn.ingest?.stats.sourceFeatures ?? 0,
			sourceFootprints: dyn.ingest?.footprints.length ?? 0,
			validSourceFeatures: dyn.ingest?.stats.valid ?? 0,
			invalidSourceFeatures: dyn.ingest?.stats.skippedInvalid ?? 0,
			clippedFragments: dyn.ingest?.stats.clippedFragments ?? 0,
			clippedMergedComponents: dyn.ingest?.stats.clippedMergedComponents ?? 0,
			clippedMergedFootprints: dyn.ingest?.stats.clippedMergedFootprints ?? 0,
			clippedUnresolved: dyn.ingest?.stats.clippedUnresolved ?? 0,
			duplicateDropped: dyn.ingest?.stats.duplicateDropped ?? 0,
			blockedTuples: dyn.ingest?.stats.blockedTuples ?? 0,
			multiInstanceTuples: dyn.ingest?.stats.multiInstanceTuples ?? 0,
			ownershipKeys: state.ownership.keys.length,
			ownershipReliable: state.ownership.reliable,
			treesNeeded: dyn.treeNeededActive.length,
			treeTilesLoaded: dyn.treeNeededActive.filter((k: string) => dyn.treeTiles.get(k)?.records?.length).length,
			treeTilesFailed: dyn.treeNeededActive.filter((k: string) => dyn.treeTiles.get(k)?.failed).length,
			treeTiles: [...dyn.treeTiles.entries()].filter(([, t]: any) => t?.records?.length).map(([k, t]: any) => `${k}:${t.records.length}`),
			archiveRecords: dyn.treeRecordsCount,
			foliageTrees: dyn.foliageInstanced?.trees ?? 0,
			foliageBroadleaf: dyn.foliageInstanced?.broadleafCount ?? 0,
			foliagePalm: dyn.foliageInstanced?.palmCount ?? 0,
			foliageUnderstory: dyn.foliageInstanced?.understoryCount ?? 0,
			originLngLat: dyn.origin ? [...dyn.origin] : null,
			treeBoundsLonLat: dyn.treeBounds ? [...dyn.treeBounds] : null,
			lastBuildMs: Math.round((dyn.lastBuildMs ?? 0) * 10) / 10,
			foliageCpuMs: Math.round((dyn.foliageCpuMs ?? 0) * 10) / 10,
			listenerCount: dyn.listeners.length,
			errors: dyn.errors.slice(-6),
		};
	}

	function applyDynamicScene(reason: string) {
		const dyn = state.dynamic;
		if (!dyn || state.disposed || state.contextLost || state.failed) return;
		dyn.lastReason = reason;
		const builtNow = dynamicBuiltFootprints(dyn);
		const signature = dynamicSceneSignature(dyn, builtNow);
		if (dyn.appliedSignature === signature && state.cached && state.fixture) {
			syncDynamicStats(dyn);
			notifyOwnership(Boolean(state.dayVisible && state.ownership.reliable && state.ownership.keys.length > 0));
			return;
		}
		dyn.appliedSignature = signature;
		let cached: any;
		try {
			cached = buildDynamicCached(dyn);
		} catch (error: any) {
			dyn.errors.push(String(error?.message ?? error).slice(0, 160));
			if (dyn.errors.length > 16) dyn.errors.shift();
			fail(String(error?.message ?? error));
			return;
		}
		state.fixture = cached.fixture;
		state.mesh = cached.mesh;
		state.arch = cached.arch;
		state.foliageCpu = cached.foliageCpu;
		state.foliageInstanced = cached.foliageInstanced;
		state.treeRecords = cached.treeRecords;
		state.textureData = cached.textureData;
		state.cached = cached;
		state.ownership = { reliable: cached.ownership.reliable, keys: cached.ownership.keys, missing: cached.ownership.missing };
		state.stats.ownership = { masked: Boolean(state.ownershipMasked && state.ownership.reliable), keys: cached.ownership.keys.length, reliable: cached.ownership.reliable };
		state.ownershipDirty = true;
		const reuseTextures = Boolean(state.ready && state.renderer && state.texturesByName);
		buildThreeScene(cached, { reuseTextures });
		dyn.sceneBuilds += 1;
		dyn.updates += 1;
		syncDynamicStats(dyn);
		notifyOwnership(Boolean(state.dayVisible && state.ownership.reliable && state.ownership.keys.length > 0));
		try { state.map?.triggerRepaint?.(); } catch {}
	}

	function scheduleDynamicIdle() {
		const dyn = state.dynamic;
		if (!dyn || state.disposed || state.contextLost || state.failed || dyn.idleScheduled) return;
		if (!dynamicPendingTreeKeys(dyn).length && !dynamicPendingCandidateIds(dyn).length) return;
		const gen = state.generation;
		const timer = dyn;
		const run = async () => {
			if (timer.idleScheduled === null) return;
			timer.idleScheduled = null;
			if (state.disposed || state.contextLost || state.failed || state.generation !== gen || state.dynamic !== timer) return;
			let changed = false;
			const pendingTrees = dynamicPendingTreeKeys(timer);
			if (pendingTrees.length) {
				await Promise.all(pendingTrees.slice(0, 1).map((key: string) => fetchDynamicTreeTile(timer, key)));
				if (state.disposed || state.contextLost || state.failed || state.generation !== gen || state.dynamic !== timer) return;
				changed = true;
			}
			if (timer.ingest && timer.accepted.size < timer.maxFeatures) {
				let added = 0;
				while (timer.cursor < timer.candidateOrder.length && timer.accepted.size < timer.maxFeatures && added < timer.batchSize) {
					const id = timer.candidateOrder[timer.cursor++];
					if (timer.accepted.has(id)) continue;
					const fp = timer.byId.get(id);
					if (!fp) continue;
					const meta = timer.metaById.get(id);
					timer.accepted.set(id, { fp, score: meta?.score ?? 0, x: meta?.x ?? 0, y: meta?.y ?? 0 });
					added += 1;
				}
				if (added) changed = true;
			}
			if (changed && state.dynamic === timer) applyDynamicScene("idle-batch");
			if (state.dynamic === timer && dynamicPendingTreeKeys(timer).length + dynamicPendingCandidateIds(timer).length > 0) scheduleDynamicIdle();
		};
		if (typeof (window as any).requestIdleCallback === "function") {
			const id = (window as any).requestIdleCallback(() => { run(); }, { timeout: 400 });
			dyn.idleScheduled = { kind: "idle", id };
		} else {
			const id = window.setTimeout(() => { run(); }, 50);
			dyn.idleScheduled = { kind: "timeout", id };
		}
	}

	function handleDynamicMapEvent(reason: string) {
		const dyn = state.dynamic;
		if (!dyn || state.disposed || state.contextLost || state.failed) return;
		const map = state.map;
		if (map?.isMoving?.()) return;
		const sig = dynamicViewSignature(map);
		if (sig === dyn.viewSig) return;
		// Debounce camera updates: a descent or ease fires moveend every frame, so only the
		// settled pose extracts and rebuilds the scene instead of rebuilding 60 times a second.
		if (dyn.extractTimer != null) clearTimeout(dyn.extractTimer);
		const gen = state.generation;
		dyn.extractTimer = window.setTimeout(() => {
			dyn.extractTimer = null;
			if (state.disposed || state.contextLost || state.failed || state.generation !== gen || state.dynamic !== dyn) return;
			if (state.map?.isMoving?.()) return;
			const nextSig = dynamicViewSignature(state.map);
			if (nextSig === dyn.viewSig) return;
			extractDynamicView(true, false, nextSig);
			dyn.lastReason = `view:${reason}`;
			applyDynamicScene(`view:${reason}`);
			scheduleDynamicIdle();
		}, 140);
	}

	function attachDynamicListeners() {
		const dyn = state.dynamic;
		const map = state.map;
		if (!dyn || !map || typeof map.on !== "function") return;
		const onMoveEnd = () => handleDynamicMapEvent("moveend");
		const onIdle = () => handleDynamicMapEvent("idle");
		const onSourceData = (event: any) => {
			if (event?.sourceId === "heights") handleDynamicMapEvent("sourcedata");
		};
		map.on("moveend", onMoveEnd);
		map.on("idle", onIdle);
		map.on("sourcedata", onSourceData);
		dyn.listeners = [["moveend", onMoveEnd], ["idle", onIdle], ["sourcedata", onSourceData]];
		syncDynamicStats(dyn);
	}

	function detachDynamic() {
		const dyn = state.dynamic;
		if (!dyn) return;
		for (const [event, fn] of dyn.listeners ?? []) {
			try { state.map?.off?.(event, fn); } catch {}
		}
		dyn.listeners = [];
		if (dyn.extractTimer != null) {
			try { clearTimeout(dyn.extractTimer); } catch {}
			dyn.extractTimer = null;
		}
		if (dyn.idleScheduled) {
			const s = dyn.idleScheduled;
			dyn.idleScheduled = null;
			try {
				if (s.kind === "idle" && typeof (window as any).cancelIdleCallback === "function") (window as any).cancelIdleCallback(s.id);
				else clearTimeout(s.id);
			} catch {}
		}
	}

	async function initDynamic(gen: number, gl: WebGL2RenderingContext, map: any) {
		try {
			state.stats.phase = "loading-data";
			state.dynamicMode = true;
			const dyn = createDynamicState();
			state.dynamic = dyn;
			const fetchImpl = opts.fetchImpl;
			const signal = state.controller?.signal;
			const dataStart = nowMs();
			const [facadeAlbedo, facadeMask, roofAlbedo, canopy, treeIndex] = await Promise.all([
				decodeLevels(filesFor("facade-modular", "albedo", tier), fetchImpl, signal),
				decodeLevels(filesFor("facade-modular", "mask", tier), fetchImpl, signal),
				decodeLevels(filesFor("roofscape-modular", "albedo", tier), fetchImpl, signal),
				decodeLevels(filesFor("canopy-cutout", "albedoAlpha", tier), fetchImpl, signal),
				loadTreeIndex(opts.treeIndexUrl, fetchImpl, signal),
			]);
			if (state.disposed || state.contextLost || state.generation !== gen || state.dynamic !== dyn) return;
			dyn.textureData = { facadeAlbedo, facadeMask, roofAlbedo, canopy };
			dyn.treeIndex = treeIndex;
			state.textureData = dyn.textureData;
			state.stats.timeline.dataLoadedAt = nowMs();
			state.stats.phase = "importing-three";
			const THREE = await import("three");
			if (state.disposed || state.contextLost || state.generation !== gen || state.dynamic !== dyn) return;
			state.THREE = THREE;
			state.stats.timeline.threeImportedAt = nowMs();
			if (String(THREE.REVISION) !== "180") throw new Error(`unexpected three revision ${THREE.REVISION}`);
			createRendererFromContext();
			state.stats.phase = "building-scene";
			extractDynamicView(false, true);
			await loadDynamicTreeTiles(dyn, tier === "mobile" ? 3 : 4);
			if (state.disposed || state.contextLost || state.generation !== gen || state.dynamic !== dyn) return;
			applyDynamicScene("initial");
			if (state.failed) return;
			attachDynamicListeners();
			state.ready = true;
			state.failed = false;
			state.stats.phase = "ready";
			state.stats.timeline.readyAt = nowMs();
			state.enhancementBaseTiming.dataBuildMs = nowMs() - dataStart;
			syncDynamicStats(dyn);
			notifyCoarseTrees(true);
			notifyOwnership(Boolean(state.dayVisible && state.ownership.reliable && state.ownership.keys.length > 0));
			if (!state.readyNotified) {
				state.readyNotified = true;
				try { opts.onReady?.(); } catch {}
			}
			try { map?.triggerRepaint?.(); } catch {}
			scheduleDynamicIdle();
		} catch (error: any) {
			if (state.disposed || state.contextLost || state.generation !== gen) return;
			if (isAbortedFetch(error, state.controller?.signal)) return;
			fail(String(error?.message ?? error));
		}
	}

	async function init() {
		const gen = ++state.generation;
		state.controller?.abort?.();
		state.controller = new AbortController();
		if (opts.fixtureUrl) return initFixture(gen);
		return initDynamic(gen, state.gl as WebGL2RenderingContext, state.map);
	}

	async function initFixture(gen: number) {
		const map = state.map;
		try {
			state.stats.phase = "loading-data";
			state.controller?.abort?.();
			state.controller = new AbortController();
			const cached = await loadAll();
			if (state.disposed || state.contextLost || state.generation !== gen) return;
			state.stats.timeline.dataLoadedAt = nowMs();
			state.fixture = cached.fixture;
			state.mesh = cached.mesh;
			state.arch = cached.arch;
			state.foliageCpu = cached.foliageCpu;
			state.treeRecords = cached.treeRecords;
			state.textureData = cached.textureData;
			state.cached = cached;
			state.ownership = { reliable: cached.ownership.reliable, keys: cached.ownership.keys, missing: cached.ownership.missing };
			state.stats.ownership = { masked: false, keys: cached.ownership.keys.length, reliable: cached.ownership.reliable };
			state.stats.phase = "importing-three";
			const THREE = await import("three");
			if (state.disposed || state.contextLost || state.generation !== gen) return;
			state.THREE = THREE;
			state.stats.timeline.threeImportedAt = nowMs();
			if (String(THREE.REVISION) !== "180") throw new Error(`unexpected three revision ${THREE.REVISION}`);
			state.stats.phase = "building-scene";
			createRendererFromContext();
			buildThreeScene(cached);
			state.ready = true;
			state.failed = false;
			state.stats.phase = "ready";
			state.stats.timeline.readyAt = nowMs();
			notifyCoarseTrees(true);
			if (!state.readyNotified) {
				state.readyNotified = true;
				try { opts.onReady?.(); } catch {}
			}
			try { map?.triggerRepaint?.(); } catch {}
		} catch (error: any) {
			if (state.disposed || state.contextLost || state.generation !== gen) return;
			if (isAbortedFetch(error, state.controller?.signal)) return;
			fail(String(error?.message ?? error));
		}
	}

	function updateMaterialLight(material: any, light: any, eyeLocal: Vec3, matrix?: any) {
		if (!material) return;
		const u = material.uniforms;
		if (u.u_matrix && matrix) u.u_matrix.value.copy(matrix);
		if (u.u_camPosENU) u.u_camPosENU.value = eyeLocal;
		if (u.u_lightDir) u.u_lightDir.value = light.sunDirENU;
		if (u.u_sunColor) u.u_sunColor.value = light.sunColorLinear;
		if (u.u_skyColor) u.u_skyColor.value = light.skyColorLinear;
		if (u.u_sunIntensity) u.u_sunIntensity.value = light.sunIntensity;
		if (u.u_skyFill) u.u_skyFill.value = light.skyFill;
		if (u.u_contactSun) u.u_contactSun.value = light.contactShade.openingRimOcclusion;
		if (u.u_contactSky) u.u_contactSky.value = light.contactShade.recessInteriorAmbient;
		if (u.u_opacity) u.u_opacity.value = light.optionalDaySurfaceOpacity;
		if (u.u_hiStrength) u.u_hiStrength.value = light.highlight.strength;
		if (u.u_hiShininess) u.u_hiShininess.value = light.highlight.shininess;
		if (u.u_roughFloor) u.u_roughFloor.value = light.highlight.roughnessFloor;
		if (u.u_recessRelief) u.u_recessRelief.value = state.enhancements.recesses ? 1 : 0;
		if (u.u_weathering) u.u_weathering.value = state.enhancements.materials ? 1 : 0;
		if (u.u_lighting) u.u_lighting.value = state.enhancements.lighting ? 1 : 0;
		if (u.u_roofscape) u.u_roofscape.value = state.enhancements.roofscape ? 1 : 0;
		if (u.u_diagMode) u.u_diagMode.value = state.diagnosticMode;
		if (u.u_boxCount) u.u_boxCount.value = state.boxCount;
		if (u.u_boxes) u.u_boxes.value = state.boxBuffers.minmax;
		if (u.u_boxZ) u.u_boxZ.value = state.boxBuffers.z;
	}

	function readPixel(gl: WebGL2RenderingContext, x: number, y: number) {
		const out = new Uint8Array(4);
		const w = gl.drawingBufferWidth;
		const h = gl.drawingBufferHeight;
		if (x < 0 || y < 0 || x >= w || y >= h) return { ok: false, bytes: null, x, y };
		gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, out);
		return { ok: true, bytes: Array.from(out), x, y };
	}

	function composeForTransform(base: ArrayLike<number>, tr: any) {
		const fixture = state.fixture;
		if (!fixture) throw new Error("shared adapter: fixture not ready");
		return composeClipFromLocal({
			baseClipFromMap: base,
			originLngLat: fixture.originLngLat,
			worldSize: Number(tr.worldSize) || 1,
			baseMetres: Number(fixture.baseMetres) || 0,
			projection: state.map?.getProjection?.(),
		});
	}

	function finishSentinel(proof: any) {
		const pending = state.sentinelPending;
		state.sentinelPending = null;
		state.lastSentinel = proof;
		state.stats.sentinel = proof;
		if (pending) {
			try { clearTimeout(pending.timeout); } catch {}
			pending.resolve(proof);
		}
	}

	function render(gl: WebGL2RenderingContext, args: any) {
		if (state.disposed || state.failed || state.contextLost || !state.ready || !state.renderer || !state.scene || !state.camera) return;
		const map = state.map;
		const tr: any = map?.transform;
		const base = args?.modelViewProjectionMatrix;
		if (!base || !tr || !state.fixture) return;
		const proj = projectionSupported(map?.getProjection?.());
		if (!proj.ok) {
			state.stats.framebuffer.checks += 1;
			fail(proj.reason ?? "unsupported projection");
			return;
		}
		state.lastBase = Float64Array.from(Array.from(base, Number));
		const pre = captureGLState(gl);
		const fb = framebufferPolicy(pre.values.FRAMEBUFFER_BINDING);
		state.stats.framebuffer.checks += 1;
		state.stats.framebuffer.lastBindingKind = fb.bindingKind;
		state.stats.framebuffer.lastAllowed = fb.allowed;
		state.stats.framebuffer.threeRenderTarget = state.renderer.getRenderTarget() === null ? "default/null" : "non-default";
		if (!fb.allowed) {
			state.stats.framebuffer.failbacks += 1;
			restoreGLState(gl, pre);
			fail(fb.reason ?? "non-default framebuffer target");
			return;
		}
		let comp: any;
		try {
			comp = composeForTransform(base, tr);
		} catch (error: any) {
			restoreGLState(gl, pre);
			fail(String(error?.message ?? error));
			return;
		}
		const THREE = state.THREE;
		const camera = state.camera;
		const cameraProjection = camera.projectionMatrix;
		cameraProjection.fromArray(Array.from(comp.clipFromLocal));
		camera.projectionMatrixInverse.fromArray(Array.from(invert4(comp.clipFromLocal)));
		camera.matrix.identity();
		camera.matrixWorld.identity();
		camera.matrixWorldInverse.identity();
		const light = lightNow();
		const dayVisible = Boolean(light.optionalDaySurfacesVisible && light.optionalDaySurfaceOpacity > 0.001);
		state.dayVisible = dayVisible;
		state.opacity = light.optionalDaySurfaceOpacity;
		state.stats.dayVisible = dayVisible;
		state.stats.opacity = light.optionalDaySurfaceOpacity;
		applyEnhancementState();
		const cp = tr.cameraPosition ?? [0, 0, 0];
		const worldSize = comp.worldSize;
		const eyeLocal: Vec3 = [
			(cp[0] / worldSize - comp.originMerc[0]) / comp.s,
			-(cp[1] / worldSize - comp.originMerc[1]) / comp.s,
			Number(cp[2]) || 0,
		];
		updateMaterialLight(state.materials.facade, light, eyeLocal, cameraProjection);
		updateMaterialLight(state.materials.roof, light, eyeLocal, cameraProjection);
		updateMaterialLight(state.materials.prop, light, eyeLocal, cameraProjection);
		updateMaterialLight(state.materials.trim, light, eyeLocal, cameraProjection);
		const folMat = state.materials.foliage;
		if (folMat) {
			const u = folMat.uniforms;
			u.u_matrix.value.copy(cameraProjection);
			u.u_camPosENU.value = eyeLocal;
			u.u_lightDir.value = light.sunDirENU;
			u.u_sunColor.value = light.sunColorLinear;
			u.u_skyColor.value = light.skyColorLinear;
			u.u_sunIntensity.value = light.sunIntensity;
			u.u_skyFill.value = light.skyFill;
			const t = opts.time ? Number(opts.time()) : 0;
			u.u_time.value = Number.isFinite(t) ? t : 0;
		}
		const clusterMat = state.materials.foliageClusters;
		if (clusterMat) {
			const u = clusterMat.uniforms;
			u.u_matrix.value.copy(cameraProjection);
			u.u_camPosENU.value = eyeLocal;
			u.u_lightDir.value = light.sunDirENU;
			u.u_sunColor.value = light.sunColorLinear;
			u.u_skyColor.value = light.skyColorLinear;
			u.u_sunIntensity.value = light.sunIntensity;
			u.u_skyFill.value = light.skyFill;
			u.u_dayVisible.value = 1;
			const t = opts.time ? Number(opts.time()) : 0;
			u.u_time.value = Number.isFinite(t) ? t : 0;
		}
		const contactMat = state.materials.contact;
		if (contactMat) contactMat.uniforms.u_matrix.value.copy(cameraProjection);
		if (state.materials.facade) {
			state.materials.facade.transparent = light.optionalDaySurfaceOpacity < 0.999;
			state.materials.roof.transparent = light.optionalDaySurfaceOpacity < 0.999;
		}
		const viewportCss = { width: Number(tr.width) || 1, height: Number(tr.height) || 1 };
		const markerMat = state.materials.marker;
		if (markerMat) {
			markerMat.uniforms.u_matrix.value.copy(cameraProjection);
			markerMat.uniforms.u_viewportCss.value = [viewportCss.width, viewportCss.height];
		}
		const sentinelMat = state.materials.sentinel;
		if (sentinelMat) {
			sentinelMat.uniforms.u_matrix.value.copy(cameraProjection);
			sentinelMat.uniforms.u_viewportCss.value = [viewportCss.width, viewportCss.height];
		}
		if (state.meshes.probes) state.meshes.probes.visible = Boolean(state.probesVisible);
		if (state.meshes.sentinel) state.meshes.sentinel.visible = Boolean(state.sentinelPending);
		const pending = state.sentinelPending;
		const sentinelNdc = pending ? (() => {
			const clip = mulVec4(comp.clipFromLocal, [state.sentinelLocal[0], state.sentinelLocal[1], state.sentinelLocal[2], 1]);
			const w = clip[3];
			return w > 1e-9 ? [clip[0] / w, clip[1] / w, clip[2] / w, w] : null;
		})() : null;
		const dw = gl.drawingBufferWidth;
		const dh = gl.drawingBufferHeight;
		if (state.lastViewportW !== dw || state.lastViewportH !== dh) {
			state.renderer.setViewport(0, 0, dw, dh);
			state.lastViewportW = dw;
			state.lastViewportH = dh;
			state.stats.viewportUpdates += 1;
		}
		const drawOnce = () => {
			const t0 = nowMs();
			state.renderer.resetState();
			state.renderer.render(state.scene, camera);
			const dt = nowMs() - t0;
			const rt = state.stats.renderTiming;
			rt.calls += 1;
			rt.totalMs += dt;
			rt.lastMs = dt;
			rt.avgMs = rt.totalMs / rt.calls;
		};
		drawOnce();
		let sentinelProof: any = null;
		if (pending && sentinelNdc) {
			const readX = Math.round((sentinelNdc[0] * 0.5 + 0.5) * dw - 0.5);
			const readY = Math.round((sentinelNdc[1] * 0.5 + 0.5) * dh - 0.5);
			const before = readPixel(gl, readX, readY);
			// Boundary restore + supported library state reset, then render the same labelled sentinel again.
			restoreGLState(gl, pre);
			const afterRestoreSnap = captureGLState(gl);
			const afterRestoreMismatches = diffGLState(pre, afterRestoreSnap);
			drawOnce();
			const after = readPixel(gl, readX, readY);
			const match = before.ok && after.ok ? sentinelPixelsMatch(before.bytes!, after.bytes!, 0) : { match: false, before: before.bytes ?? [], after: after.bytes ?? [], maxDelta: 255 };
			sentinelProof = {
				ok: Boolean(match.match),
				label: SENTINEL.id,
				description: SENTINEL.label,
				match,
				positionCss: ndcToCss(sentinelNdc, viewportCss),
				readBuffer: { x: readX, y: readY },
				expectedBytes: SENTINEL.colorBytes,
				beforeRestoreMismatches: afterRestoreMismatches.length,
				stateResetCalled: true,
				restoreCalled: true,
			};
		}
		restoreGLState(gl, pre);
		const post = captureGLState(gl);
		const mismatches = diffGLState(pre, post);
		const preDigest = snapshotDigest(pre);
		const postDigest = snapshotDigest(post);
		if (mismatches.length) {
			restoreGLState(gl, pre);
			const post2 = captureGLState(gl);
			const rem = diffGLState(pre, post2);
			mismatches.push(...rem.map((m) => ({ ...m, afterSecondRestore: true })));
		}
		state.stats.glState.boundaryFrames += 1;
		state.stats.glState.totalMismatches += mismatches.length;
		state.stats.glState.lastMismatches = mismatches.slice(0, 12);
		state.stats.glState.lastPreDigest = preDigest;
		state.stats.glState.lastPostDigest = postDigest;
		state.stats.framebuffer.matchedFrames += mismatches.length === 0 ? 1 : 0;
		const info = state.renderer.info;
		state.stats.frames += 1;
		state.stats.draws = Number(info?.render?.calls) || 0;
		state.stats.triangles = Number(info?.render?.triangles) || 0;
		state.stats.vertices = state.stats.geometry.vertices + (dayVisible ? 0 : 0);
		state.stats.glError = gl.getError();
		state.stats.projection.lastWorldSize = worldSize;
		state.stats.projection.lastViewportCss = viewportCss;
		state.stats.projection.lastS = comp.s;
		state.stats.projection.lastOriginMerc = comp.originMerc;
		state.stats.projection.lastBaseMetres = comp.baseMetres;
		state.stats.projection.lastComposedDigest = digestMatrix(comp.clipFromLocal);
		state.stats.camera.projectionMatchesComposed = true;
		state.stats.camera.inverseMaintained = true;
		state.lastComposed = comp;
		notifyOwnership(Boolean(dayVisible && state.ownership.reliable));
		if (sentinelProof) finishSentinel(sentinelProof);
	}

	function digestMatrix(m: ArrayLike<number>) {
		let h = 2166136261 >>> 0;
		for (let i = 0; i < 16; i += 1) {
			const v = Math.round(Number(m[i]) * 1e6) >>> 0;
			h ^= v + i;
			h = Math.imul(h, 16777619) >>> 0;
		}
		return (h >>> 0).toString(16).padStart(8, "0");
	}

	function measureProbes(map: any) {
		const fixture = state.fixture;
		if (!fixture) return { ok: false, error: "fixture not ready" };
		const tr: any = map?.transform;
		if (!tr) return { ok: false, error: "map transform missing" };
		const proj = projectionSupported(map.getProjection?.());
		if (!proj.ok) return { ok: false, error: proj.reason, projection: proj };
		const base = tr.modelViewProjectionMatrix ?? state.lastBase;
		if (!base) return { ok: false, error: "no modelViewProjectionMatrix" };
		const comp = composeForTransform(base, tr);
		const viewport = { width: Number(tr.width) || Number(map.getCanvas?.()?.clientWidth) || 1, height: Number(tr.height) || Number(map.getCanvas?.()?.clientHeight) || 1 };
		const maxError = Number.isFinite(Number(state.mesh?.bounds?.maxE)) ? state.mesh.bounds.maxE : 1;
		const defs = state.probes.length ? state.probes : probeDefinitions(fixture, state.mesh);
		const results = defs.map((def: any) => {
			const local = def.local as Vec3;
			const projected = projectLocalToCss(comp.clipFromLocal, local, viewport);
			let expectedCss: [number, number] | null = null;
			let expectedKind = def.kind;
			let expectedError: string | null = null;
			if (def.kind === "ground") {
				const lngLat = localToLngLat(comp.originMerc, comp.latDeg, local);
				const p = map.project(lngLat);
				expectedCss = [Number(p.x), Number(p.y)];
				if (!Number.isFinite(expectedCss[0]) || !Number.isFinite(expectedCss[1])) expectedError = "map.project non-finite";
			} else {
				const raised = projectRaisedWithBase(base, { originMerc: comp.originMerc, worldSize: comp.worldSize, latDeg: comp.latDeg, baseMetres: comp.baseMetres }, local, viewport);
				expectedCss = raised.css;
				expectedKind = "native-base-transform";
				if (raised.behind) expectedError = "expected raised point behind camera";
			}
			const dx = expectedCss ? projected.css[0] - expectedCss[0] : NaN;
			const dy = expectedCss ? projected.css[1] - expectedCss[1] : NaN;
			const errorPx = Math.hypot(dx, dy);
			const expectedVisible = projected.visible && Boolean(expectedCss && expectedCss[0] >= 0 && expectedCss[1] >= 0 && expectedCss[0] <= viewport.width && expectedCss[1] <= viewport.height);
			return {
				id: def.id,
				kind: def.kind,
				local,
				expectedKind,
				expectedCss,
				projectedCss: projected.css,
				ndc: projected.ndc,
				clip: projected.clip,
				deltaPx: [dx, dy],
				errorPx,
				visible: projected.visible,
				expectedVisible,
				behind: projected.behind,
				error: expectedError ?? (!Number.isFinite(errorPx) ? "non-finite error" : null),
				tileA: def.tileA ?? null,
				tileB: def.tileB ?? null,
				seamTileBoundaryE: def.seamTileBoundaryE ?? null,
			};
		});
		const visible = results.filter((r: any) => r.visible && r.expectedVisible && Number.isFinite(r.errorPx));
		const maxVisibleErrorPx = visible.length ? Math.max(...visible.map((r: any) => r.errorPx)) : null;
		const maxErrorPx = results.filter((r: any) => Number.isFinite(r.errorPx)).length ? Math.max(...results.filter((r: any) => Number.isFinite(r.errorPx)).map((r: any) => r.errorPx)) : null;
		return {
			ok: true,
			utc: new Date().toISOString(),
			viewport,
			dpr: typeof devicePixelRatio !== "undefined" ? devicePixelRatio : 1,
			canvas: { width: map.getCanvas?.()?.width ?? null, height: map.getCanvas?.()?.height ?? null, pixelRatio: map.getPixelRatio?.() ?? null },
			zoom: map.getZoom?.() ?? null,
			pitch: map.getPitch?.() ?? null,
			bearing: map.getBearing?.() ?? null,
			worldSize: comp.worldSize,
			originMerc: comp.originMerc,
			latDeg: comp.latDeg,
			s: comp.s,
			baseMetres: comp.baseMetres,
			projection: proj,
			northAxisReflection: true,
			probes: results,
			visibleCount: visible.length,
			maxVisibleErrorPx,
			maxErrorPx,
			limitPx: 1,
			pass: maxVisibleErrorPx === null ? visible.length === 0 && results.every((r: any) => !r.behind || r.expectedKind === "native-base-transform") : maxVisibleErrorPx <= 1,
			blockMaxE: maxError,
		};
	}

	function disposeSceneResources() {
		const disposed = { geometries: 0, materials: 0, textures: 0, renderer: 0, doubleDispose: 0 };
		const seen = state.disposedObjects ?? (state.disposedObjects = new WeakSet());
		const once = (obj: any, fn: () => void) => {
			if (!obj) return;
			if (seen.has(obj)) { disposed.doubleDispose += 1; return; }
			seen.add(obj);
			try { fn(); } catch {}
		};
		for (const g of state.geometries ?? []) { once(g, () => g.dispose()); disposed.geometries += 1; }
		for (const m of state.materialList ?? []) { once(m, () => m?.dispose?.()); disposed.materials += 1; }
		for (const t of state.textures ?? []) { once(t, () => t.dispose()); disposed.textures += 1; }
		if (state.renderer) { once(state.renderer, () => state.renderer?.dispose?.()); disposed.renderer += 1; }
		state.geometries = [];
		state.materialList = [];
		state.materials = { facade: null, roof: null, foliage: null, foliageClusters: null, contact: null, prop: null, marker: null, sentinel: null };
		state.textures = [];
		state.texturesByName = null;
		state.renderer = null;
		state.scene = null;
		state.camera = null;
		state.meshes = { facade: null, roof: null, foliage: null, probes: null, sentinel: null, arch: [], trim: null, propsBase: null, propDetailed: [], foliageBaseline: null, foliageEnhanced: [], contact: null };
		if (state.canvas) {
			try {
				if (state.prevEngineAttr === null || state.prevEngineAttr === undefined) state.canvas.removeAttribute("data-engine");
				else state.canvas.setAttribute("data-engine", state.prevEngineAttr);
			} catch {}
		}
		state.stats.disposed.geometries += disposed.geometries;
		state.stats.disposed.materials += disposed.materials;
		state.stats.disposed.textures += disposed.textures;
		state.stats.disposed.renderer += disposed.renderer;
		state.stats.disposed.doubleDispose += disposed.doubleDispose;
		state.stats.disposed.total += disposed.geometries + disposed.materials + disposed.textures + disposed.renderer;
	}

	const layer: any = {
		id: opts.id,
		type: "custom",
		renderingMode: "3d",
		onAdd(map: any, gl: WebGL2RenderingContext) {
			state.map = map;
			state.gl = gl;
			state.disposed = false;
			state.contextLost = false;
			state.onAddCount += 1;
			state.stats.onAddCount = state.onAddCount;
			init();
		},
		render,
		setLight(celestial: any, lightOpts: any = {}) {
			state.celestial = celestial || state.celestial;
			state.lightOpts = lightOpts || {};
			try { state.map?.triggerRepaint?.(); } catch {}
		},
		getOwnership() {
			return { reliable: Boolean(state.ownership.reliable), keys: state.ownership.keys.map((k: any) => ({ ...k })), missing: [...state.ownership.missing] };
		},
		getOwnershipFilter() {
			if (!state.ownership.reliable || !state.ownership.keys.length) return null;
			return nativeOwnershipFilter(state.ownership.keys);
		},
		isReady() { return state.ready; },
		hasFailed() { return state.failed; },
		setProbes(visible: boolean) {
			state.probesVisible = Boolean(visible);
			try { state.map?.triggerRepaint?.(); } catch {}
			return state.probesVisible;
		},
		getProbeDefinitions() { return state.probes ? state.probes.map((p: any) => ({ ...p, local: [...p.local] })) : []; },
		measureProbes(map: any) { return measureProbes(map ?? state.map); },
		sentinelCheck(timeoutMs = 12000) {
			if (state.disposed || state.failed || !state.ready) return Promise.reject(new Error("shared adapter not ready"));
			return new Promise((resolve, reject) => {
				if (state.sentinelPending) { try { state.sentinelPending.resolve({ ok: false, error: "superseded" }); } catch {} }
				const timeout = setTimeout(() => {
					if (state.sentinelPending) {
						state.sentinelPending = null;
						state.stats.sentinel = { ok: false, error: "sentinel timeout" };
						reject(new Error("sentinel timeout"));
					}
				}, timeoutMs);
				state.sentinelPending = { resolve, reject, timeout };
				try { state.map?.triggerRepaint?.(); } catch {}
			});
		},
		noteContextLost() {
			state.contextLost = true;
			state.ready = false;
			state.stats.contextLost = true;
			notifyOwnership(false);
			notifyCoarseTrees(false);
		},
		handleContextLost() { layer.noteContextLost(); },
		noteContextRestore() { layer.handleContextRestored(); },
		handleContextRestored() {
			if (state.disposed) return;
			state.contextRestoreCount += 1;
			state.contextLost = false;
			state.stats.contextLost = false;
			state.failed = false;
			state.error = null;
			state.stats.fallback = false;
			if (!state.cached) { init(); return; }
			try {
				disposeSceneResources();
				state.ready = false;
				createRendererFromContext();
				buildThreeScene(state.cached);
				state.ready = true;
				state.stats.phase = "ready";
				state.ownershipDirty = true;
				if (state.dynamic) syncDynamicStats(state.dynamic);
				notifyCoarseTrees(true);
				try { opts.onReady?.(); } catch {}
				try { state.map?.triggerRepaint?.(); } catch {}
				scheduleDynamicIdle();
			} catch (error: any) {
				fail(String(error?.message ?? error));
			}
		},
		setPartVisible(part: string, visible: boolean) {
			const on = Boolean(visible);
			if (part === "architecture") {
				state.partsHidden = state.partsHidden ?? {};
				state.partsHidden.architecture = !on;
			} else if (part === "foliage") {
				state.partsHidden = state.partsHidden ?? {};
				state.partsHidden.foliage = !on;
			} else return false;
			applyEnhancementState();
			try { state.map?.triggerRepaint?.(); } catch {}
			return true;
		},
		setEnhancement(id: string, on: boolean) {
			if (!isWorldEnhancementId(id)) return { ok: false, error: `unknown enhancement ${id}`, ...layer.getEnhancements() };
			state.enhancements[id] = Boolean(on);
			applyEnhancementState();
			syncEnhancementStats(state.cached);
			try { state.map?.triggerRepaint?.(); } catch {}
			return { ok: true, ...layer.getEnhancements() };
		},
		setDiagnosticMode(mode: string = "lit") {
			const key = String(mode ?? "lit").toLowerCase();
			const value = key === "clay" ? 1 : key === "albedo" || key === "albedo-only" ? 2 : key === "lit" ? 0 : null;
			if (value === null) return { ok: false, error: `unknown diagnostic mode ${mode}` };
			state.diagnosticMode = value;
			for (const m of state.materialList ?? []) {
				const u = m?.uniforms?.u_diagMode;
				if (u) u.value = value;
			}
			try { state.map?.triggerRepaint?.(); } catch {}
			return { ok: true, mode: value === 1 ? "clay" : value === 2 ? "albedo" : "lit" };
		},
		getDiagnosticMode() {
			return state.diagnosticMode === 1 ? "clay" : state.diagnosticMode === 2 ? "albedo" : "lit";
		},
		setEnhancements(next: any = {}) {
			for (const id of WORLD_ENHANCEMENT_IDS) if (id in (next ?? {})) state.enhancements[id] = Boolean(next[id]);
			applyEnhancementState();
			syncEnhancementStats(state.cached);
			try { state.map?.triggerRepaint?.(); } catch {}
			return { ok: true, ...layer.getEnhancements() };
		},
		getEnhancements() {
			return {
				ids: [...WORLD_ENHANCEMENT_IDS],
				enabled: { ...state.enhancements },
				list: enhancementListString(state.enhancements),
				built: [...state.enhancementBuilt],
				info: WORLD_ENHANCEMENT_INFO,
				stats: Object.fromEntries(WORLD_ENHANCEMENT_IDS.map((id) => [id, { ...state.enhancementStats[id], detail: state.enhancementStats[id]?.detail ? JSON.parse(JSON.stringify(state.enhancementStats[id].detail)) : null }])),
			};
		},
		projectLocal(local: Vec3) {
			if (!state.fixture || !state.map?.transform) return null;
			const tr: any = state.map.transform;
			const base = tr.modelViewProjectionMatrix ?? state.lastBase;
			if (!base) return null;
			const comp = composeForTransform(base, tr);
			const viewport = { width: Number(tr.width) || Number(state.map.getCanvas?.()?.clientWidth) || 1, height: Number(tr.height) || Number(state.map.getCanvas?.()?.clientHeight) || 1 };
			return projectLocalToCss(comp.clipFromLocal, local, viewport);
		},
		getStats() {
			const THREE = state.THREE;
			const sentinel = state.lastSentinel;
			return {
				...state.stats,
				mode: "shared",
				diagnosticMode: state.diagnosticMode === 1 ? "clay" : state.diagnosticMode === 2 ? "albedo" : "lit",
				tier,
				threeVersion: THREE?.REVISION ? String(THREE.REVISION) : null,
				ready: state.ready,
				failed: state.failed,
				error: state.error,
				library: THREE ? { name: "three", revision: String(THREE.REVISION), license: "MIT", version: "0.180.0" } : null,
				renderer: {
					...state.stats.renderer,
					suppliedContext: true,
					autoClear: state.renderer ? state.renderer.autoClear : null,
					autoClearDisabled: state.renderer ? state.renderer.autoClear === false : null,
					contextLost: Boolean(state.renderer?.getContext?.()?.isContextLost?.()),
					drawingBuffer: state.gl ? { width: state.gl.drawingBufferWidth, height: state.gl.drawingBufferHeight } : null,
				},
				geometry: state.stats.geometry,
				textures: state.stats.textures,
				foliage: state.stats.foliage,
				enhancements: layer.getEnhancements(),
				enhancementTiming: { ...cachedEnhancementTiming() },
				framebuffer: { ...state.stats.framebuffer },
				glState: { ...state.stats.glState, passed: state.stats.glState.totalMismatches === 0 },
				projection: { ...state.stats.projection },
				camera: { ...state.stats.camera },
				ownership: { ...state.stats.ownership, keys: state.ownership.keys.length, reliable: state.ownership.reliable, masked: state.ownershipMasked },
				coarseTreesDisabled: state.coarseTreesDisabled,
				probesVisible: Boolean(state.probesVisible),
				sentinel,
				timeline: { ...state.stats.timeline },
				disposed: { ...state.stats.disposed },
				context: { restoreCount: state.contextRestoreCount, onAddCount: state.onAddCount, onRemoveCount: state.onRemoveCount, contextLost: state.contextLost },
				kit: { id: WORLD_KIT.kitId, digest: WORLD_KIT.kitDigest, hash12: WORLD_KIT.hash12 },
				forbiddenCalls: { ...state.stats.forbiddenCalls },
				probeDefinitions: state.probes?.length ?? 0,
				debug: state.renderer ? {
					renderInfo: { calls: state.renderer.info?.render?.calls ?? null, triangles: state.renderer.info?.render?.triangles ?? null, autoReset: state.renderer.info?.autoReset ?? null },
					sceneChildren: state.scene?.children?.length ?? 0,
					visibleMeshes: Object.fromEntries(Object.entries(state.meshes ?? {}).map(([k, m]: any) => [k, Boolean(m?.visible)])),
					materialsPresent: Object.fromEntries(Object.entries(state.materials ?? {}).map(([k, m]: any) => [k, Boolean(m)])),
					dayVisible: state.dayVisible,
					opacity: state.opacity,
					lastBase: state.lastBase ? Array.from(state.lastBase.slice(0, 4)) : null,
					camera: state.camera ? {
						isCamera: state.camera.isCamera,
						type: state.camera.type,
						layerMask: state.camera.layers?.mask,
						matrixWorldAutoUpdate: state.camera.matrixWorldAutoUpdate,
						projection: Array.from(state.camera.projectionMatrix?.elements ?? []).slice(0, 4),
					} : null,
					scene: state.scene ? {
						isScene: state.scene.isScene,
						visible: state.scene.visible,
						layerMask: state.scene.layers?.mask,
						children: state.scene.children.map((c: any) => ({ type: c.type, visible: c.visible, isMesh: c.isMesh, layerMask: c.layers?.mask, matType: c.material?.type, matVisible: c.material?.visible, attrs: Object.keys(c.geometry?.attributes ?? {}), posCount: c.geometry?.attributes?.position?.count ?? null, drawRange: c.geometry?.drawRange ?? null })),
					} : null,
					renderFrame: state.renderer.info?.render?.frame ?? null,
					contextLostThree: state.renderer.getContext?.()?.isContextLost?.() ?? null,
				} : null,
			};
		},
		onRemove(_map: any, _gl: WebGL2RenderingContext) {
			detachDynamic();
			state.disposed = true;
			state.onRemoveCount += 1;
			state.stats.onRemoveCount = state.onRemoveCount;
			state.ready = false;
			state.generation += 1;
			try { state.controller?.abort?.(); } catch {}
			try { if (state.sentinelPending) { clearTimeout(state.sentinelPending.timeout); state.sentinelPending.resolve({ ok: false, error: "removed" }); state.sentinelPending = null; } } catch {}
			notifyOwnership(false);
			notifyCoarseTrees(false);
			try { opts.onOwnershipChange?.(false); } catch {}
			disposeSceneResources();
			state.cached = null;
			state.fixture = null;
			state.mesh = null;
			state.textureData = null;
			state.foliageCpu = null;
			state.foliageInstanced = null;
			state.propTemplates = null;
			state.propTemplatesDetailed = null;
			state.treeRecords = [];
			state.dynamic = null;
			state.dynamicMode = false;
			state.THREE = null;
			state.stats.phase = "disposed";
		},
	};
	return layer;
}
