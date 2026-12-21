/*
 * city-lights.mjs — P2C first Riviera-standard night lighting layer: batched streetlight
 * network derived from the real archive road centerlines (runtime/city-lights-network.mjs,
 * generated from work/roads.json). Warm ground pools + soft lamp halos, junction emphasis,
 * and readable hierarchy (trunk -> residential), leaving the jungle, sea and roofs dark.
 *
 * Contract (no loop of its own, no DOM, no network, no timers):
 *   const layer = createLayer({ THREE, scene });
 *   layer.update({ time, hour, night, camera, effects });
 *   layer.dispose();
 *   layer.stats();
 *     time    shared simulation seconds (state.world.simTime / effectiveAmbientTime); frozen
 *             time gives an identical frame (twinkle is a pure function of time + phase).
 *     hour    local decimal hour 0..24 (mild late-night 23:00-05:30 dimming only).
 *     night   night factor 0..1 (state.world.light.phase.night); lamps ramp on over 0.15..0.85.
 *     camera  the Three camera (PerspectiveCamera.fov + position.y used for far-size clamp).
 *     effects boolean flags object; layer is ON unless effects.streetlights === false, and
 *             forced off when effects.daynight === false (fixed-day baseline never lights up).
 *
 * Scene assumption: layer group sits at identity in the world scene (pool coordinates are
 * world x/z, ground at y = 0.26 above the road ribbon top of 0.14). Cost: two draw calls
 * (one instanced pool mesh, one instanced billboard halo mesh) sharing one instance buffer.
 */

import { CITY_LIGHTS_NETWORK } from "./city-lights-network.mjs";

const KINDS = ["trunk", "primary", "secondary", "tertiary", "unclassified", "residential", "junction"];
const JUNCTION_KIND = 6;
const POOL_Y = 0.26;

// Per-hierarchy look. Colours are linear RGB (output goes through the renderer's ACES tone
// map + sRGB conversion like the rest of the scene). Higher ranks are brighter, wider and
// denser so main avenues read as warm ribbons over the dimmer residential fabric.
const BASE = [
	// trunk: widest pools, warmest/whitest halos, closest pitch
	{ key: "trunk", poolR: 12.0, poolI: 0.56, haloR: 3.20, haloI: 0.60, haloY: 8.6, twinkle: 0.040, haloMinFrac: 0.0046, poolColor: [1.00, 0.60, 0.27], haloColor: [1.00, 0.76, 0.50] },
	{ key: "primary", poolR: 11.0, poolI: 0.53, haloR: 3.00, haloI: 0.56, haloY: 8.4, twinkle: 0.042, haloMinFrac: 0.0044, poolColor: [1.00, 0.59, 0.26], haloColor: [1.00, 0.75, 0.49] },
	{ key: "secondary", poolR: 9.8, poolI: 0.50, haloR: 2.75, haloI: 0.52, haloY: 7.9, twinkle: 0.050, haloMinFrac: 0.0040, poolColor: [1.00, 0.57, 0.24], haloColor: [1.00, 0.72, 0.43] },
	{ key: "tertiary", poolR: 9.0, poolI: 0.46, haloR: 2.50, haloI: 0.48, haloY: 7.6, twinkle: 0.056, haloMinFrac: 0.0038, poolColor: [1.00, 0.56, 0.23], haloColor: [1.00, 0.70, 0.41] },
	{ key: "unclassified", poolR: 7.2, poolI: 0.40, haloR: 2.10, haloI: 0.40, haloY: 7.1, twinkle: 0.070, haloMinFrac: 0.0034, poolColor: [1.00, 0.57, 0.25], haloColor: [1.00, 0.68, 0.38] },
	{ key: "residential", poolR: 6.4, poolI: 0.36, haloR: 1.90, haloI: 0.36, haloY: 6.8, twinkle: 0.080, haloMinFrac: 0.0032, poolColor: [1.00, 0.55, 0.22], haloColor: [1.00, 0.67, 0.36] },
];
// junction: brighter, broader, whiter node placed on the real crossing; radius scales from
// the best base rank: poolR = base.poolR * 1.35 + 2.2, haloR = base.haloR * 1.5.
const JUNCTION_LOOK = { poolI: 0.74, haloI: 0.84, haloY: 9.2, twinkle: 0.028, haloMinFrac: 0.0062, poolColor: [1.00, 0.64, 0.31], haloColor: [1.00, 0.80, 0.56] };
const POOL_MIN_FRAC = 0.0028; // pool never shrinks below this fraction of screen height * distance

// Exposed read-only look tables for verification / integrator tuning.
export const CITY_LIGHTS_LOOKS = { base: BASE, junction: JUNCTION_LOOK, poolY: POOL_Y };

function smoothstep(a, b, x) {
	const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
	return t * t * (3 - 2 * t);
}
function clamp01(x) { return x < 0 ? 0 : x > 1 ? 1 : x; }
function unit(n) { // deterministic 0..1 from an integer
	n = (n ^ 61) ^ (n >>> 16); n = (n + (n << 3)) | 0; n ^= n >>> 4; n = Math.imul(n, 0x27d4eb2d); n ^= n >>> 15;
	return (n >>> 0) / 4294967296;
}

// ---- network decode + per-lamp derived arrays (cached at module scope; no per-frame work)
let RECORDS = null;
function decodeBase64(b64) {
	if (typeof atob === "function") {
		const bin = atob(b64), u8 = new Uint8Array(bin.length);
		for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
		return u8;
	}
	if (typeof Buffer !== "undefined") return new Uint8Array(Buffer.from(b64, "base64"));
	throw new Error("city-lights: no base64 decoder available");
}
function records() {
	if (RECORDS) return RECORDS;
	const bytes = decodeBase64(CITY_LIGHTS_NETWORK.base64);
	const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const n = dv.getUint16(0, true);
	if (n !== CITY_LIGHTS_NETWORK.count) throw new Error("city-lights: network count mismatch");
	// 5 bytes per lamp: int16 x/0.5m, int16 z/0.5m, tag = kind | junctionBase<<3.
	// Seed and phase are derived from the quantised position, so they stay stable for a lamp
	// regardless of list order, batch or release.
	const recs = new Array(n);
	for (let i = 0; i < n; i++) {
		const o = 2 + i * 5;
		const qx = dv.getInt16(o, true), qz = dv.getInt16(o + 2, true), tag = bytes[o + 4];
		let h = Math.imul(qx | 0, 0x27d4eb2d) ^ Math.imul(qz | 0, 0x165667b1);
		h ^= h >>> 15; h = Math.imul(h, 0x85ebca6b); h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35); h ^= h >>> 16; h >>>= 0;
		recs[i] = { x: qx * 0.5, z: qz * 0.5, kind: tag & 7, aux: (tag >> 3) & 7, seed: (h >>> 3) & 255, phase: (h >>> 11) & 255 };
	}
	RECORDS = { count: n, recs, bytes: bytes.length };
	return RECORDS;
}

const POOL_VERT = `
attribute vec3 aCenter;
attribute vec3 aColor;
attribute vec4 aParams; // x poolRadius, y poolIntensity, z haloRadius, w haloIntensity
attribute vec4 aMisc;   // x phase 0..1, y seed 0..1, z twinkleAmp, w haloMinFrac
uniform float uTime;
uniform float uTanHalfFov;
uniform float uPoolLevel;
varying vec2 vUv;
varying vec3 vColor;
varying float vInt;
void main() {
	vec4 mv = viewMatrix * vec4(aCenter.x, ${POOL_Y.toFixed(2)}, aCenter.z, 1.0);
	float dist = max(1.0, -mv.z);
	float r = max(aParams.x, dist * uTanHalfFov * ${POOL_MIN_FRAC.toFixed(4)});
	// keep far min-size pools from gaining energy; near pools unchanged
	float sizeDim = clamp(pow(aParams.x / r, 0.75), 0.35, 1.0);
	float tw = 1.0 + aMisc.z * 0.45 * sin(uTime * 0.85 + aMisc.x * 6.2831853);
	vec3 wp = vec3(aCenter.x + position.x * r, ${POOL_Y.toFixed(2)}, aCenter.z + position.y * r);
	vUv = position.xy;
	vColor = aColor;
	vInt = aParams.y * tw * sizeDim;
	gl_Position = projectionMatrix * (viewMatrix * vec4(wp, 1.0));
}
`;
const POOL_FRAG = `
uniform float uPoolLevel;
varying vec2 vUv;
varying vec3 vColor;
varying float vInt;
void main() {
	float r2 = dot(vUv, vUv);
	if (r2 > 1.0) discard;
	float r = sqrt(r2);
	float core = exp(-4.6 * r2);
	float body = exp(-1.7 * r2) * 0.28;
	float fall = (core * 0.72 + body) * (1.0 - smoothstep(0.70, 1.0, r));
	float a = fall * vInt * uPoolLevel;
	gl_FragColor = vec4(vColor * a, 1.0);
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}
`;
const HALO_VERT = `
attribute vec3 aCenter;
attribute vec3 aColor;
attribute vec4 aParams;
attribute vec4 aMisc;
uniform float uTime;
uniform float uTanHalfFov;
varying vec2 vUv;
varying vec3 vColor;
varying float vInt;
void main() {
	vec3 center = vec3(aCenter.x, aCenter.y, aCenter.z);
	vec4 mv = viewMatrix * vec4(center, 1.0);
	float dist = max(1.0, -mv.z);
	float r = max(aParams.z, dist * uTanHalfFov * aMisc.w);
	float sizeDim = clamp(pow(aParams.z / r, 0.8), 0.25, 1.0);
	float tw = 1.0 + aMisc.z * sin(uTime * 0.9 + aMisc.x * 6.2831853);
	vec3 p = mv.xyz;
	p.xy += position.xy * r;
	vUv = position.xy;
	vColor = aColor;
	vInt = aParams.w * tw * sizeDim;
	gl_Position = projectionMatrix * vec4(p, 1.0);
}
`;
const HALO_FRAG = `
uniform float uHaloLevel;
uniform float uHaloFarDim;
varying vec2 vUv;
varying vec3 vColor;
varying float vInt;
void main() {
	float r2 = dot(vUv, vUv);
	if (r2 > 1.0) discard;
	float r = sqrt(r2);
	float glow = exp(-r2 * 6.5);
	float core = exp(-r2 * 42.0);
	float fall = (glow * 0.42 + core * 0.75) * (1.0 - smoothstep(0.72, 1.0, r));
	float a = fall * vInt * uHaloLevel * uHaloFarDim;
	// hot centre drifts toward warm white, outer glow stays amber
	vec3 col = mix(vColor, vec3(1.0, 0.90, 0.76), core * 0.42);
	gl_FragColor = vec4(col * a, 1.0);
	#include <tonemapping_fragment>
	#include <colorspace_fragment>
}
`;

export function createLayer({ THREE, scene } = {}) {
	if (!THREE) throw new Error("city-lights: THREE module is required");
	if (!scene) throw new Error("city-lights: scene is required");
	const net = records();
	const n = net.count;
	const aCenter = new THREE.InstancedBufferAttribute(new Float32Array(n * 3), 3);
	const aColor = new THREE.InstancedBufferAttribute(new Float32Array(n * 3), 3);
	const aParams = new THREE.InstancedBufferAttribute(new Float32Array(n * 4), 4);
	const aMisc = new THREE.InstancedBufferAttribute(new Float32Array(n * 4), 4);
	let junctions = 0;
	const perKind = new Array(KINDS.length).fill(0);
	for (let i = 0; i < n; i++) {
		const r = net.recs[i];
		const isJ = r.kind === JUNCTION_KIND;
		const base = BASE[isJ ? (r.aux < BASE.length ? r.aux : 5) : (r.kind < BASE.length ? r.kind : 5)];
		const look = isJ ? JUNCTION_LOOK : base;
		const poolR = isJ ? base.poolR * 1.35 + 2.2 : base.poolR;
		const haloR = isJ ? base.haloR * 1.5 : base.haloR;
		const seed01 = r.seed / 255;
		const phase01 = r.phase / 255;
		// deterministic per-lamp variation from the packed seed byte (never from load order)
		const jr = isJ ? 1 : 0.90 + 0.20 * unit(r.seed * 131 + 7);
		const ji = isJ ? 1 : 0.88 + 0.24 * unit(r.seed * 197 + r.kind * 17 + 3);
		const temp = isJ ? 0.5 : unit(r.seed * 53 + 11); // 0 amber .. 1 warm-white
		const pc = poolR * jr, pi = look.poolI * ji, hr = haloR * (isJ ? 1 : 0.92 + 0.16 * temp), hi = look.haloI * (isJ ? 1 : 0.86 + 0.28 * temp);
		const o3 = i * 3, o4 = i * 4;
		aCenter.array[o3] = r.x; aCenter.array[o3 + 1] = look.haloY; aCenter.array[o3 + 2] = r.z;
		const pm = 0.93 + 0.07 * temp;
		aColor.array[o3] = Math.min(1, look.poolColor[0] * pm);
		aColor.array[o3 + 1] = Math.min(1, look.poolColor[1] * pm * (0.94 + 0.08 * temp));
		aColor.array[o3 + 2] = Math.min(1, look.poolColor[2] * pm * (0.90 + 0.22 * temp));
		aParams.array[o4] = pc; aParams.array[o4 + 1] = pi; aParams.array[o4 + 2] = hr; aParams.array[o4 + 3] = hi;
		aMisc.array[o4] = phase01; aMisc.array[o4 + 1] = seed01; aMisc.array[o4 + 2] = look.twinkle * (0.7 + 0.6 * unit(r.phase * 29 + 5)); aMisc.array[o4 + 3] = look.haloMinFrac;
		perKind[r.kind] = (perKind[r.kind] || 0) + 1;
		if (isJ) junctions++;
	}
	for (const a of [aCenter, aColor, aParams, aMisc]) { a.setUsage(THREE.StaticDrawUsage); a.needsUpdate = true; }

	// Shared base quad (4 verts, 2 tris) + the four shared per-instance attributes.
	const corner = new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3);
	const index = new THREE.BufferAttribute(new Uint16Array([0, 1, 2, 0, 2, 3]), 1);
	const uniforms = {
		uTime: { value: 0 }, uPoolLevel: { value: 0 }, uHaloLevel: { value: 0 },
		uTanHalfFov: { value: Math.tan(23 * Math.PI / 180) }, uHaloFarDim: { value: 1 },
	};
	const mkGeometry = () => {
		const g = new THREE.InstancedBufferGeometry();
		g.setAttribute("position", corner); g.setIndex(index);
		g.setAttribute("aCenter", aCenter); g.setAttribute("aColor", aColor);
		g.setAttribute("aParams", aParams); g.setAttribute("aMisc", aMisc);
		g.instanceCount = n;
		g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 12000);
		return g;
	};
	const poolGeo = mkGeometry(), haloGeo = mkGeometry();
	const poolMat = new THREE.ShaderMaterial({
		name: "city-lights:pools", uniforms,
		vertexShader: POOL_VERT, fragmentShader: POOL_FRAG,
		transparent: true, depthWrite: false, depthTest: true, blending: THREE.AdditiveBlending,
		side: THREE.DoubleSide, fog: false, toneMapped: true,
		polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
	});
	const haloMat = new THREE.ShaderMaterial({
		name: "city-lights:halos", uniforms,
		vertexShader: HALO_VERT, fragmentShader: HALO_FRAG,
		transparent: true, depthWrite: false, depthTest: true, blending: THREE.AdditiveBlending,
		side: THREE.DoubleSide, fog: false, toneMapped: true,
	});
	const poolMesh = new THREE.Mesh(poolGeo, poolMat);
	poolMesh.name = "city-lights:pools"; poolMesh.frustumCulled = false; poolMesh.matrixAutoUpdate = false; poolMesh.renderOrder = 6;
	const haloMesh = new THREE.Mesh(haloGeo, haloMat);
	haloMesh.name = "city-lights:halos"; haloMesh.frustumCulled = false; haloMesh.matrixAutoUpdate = false; haloMesh.renderOrder = 7;
	const group = new THREE.Group();
	group.name = "city-lights"; group.matrixAutoUpdate = false; group.visible = false;
	group.add(poolMesh, haloMesh);
	scene.add(group);

	const state = {
		disposed: false, visible: false, enabled: true, night: 0, hour: 21, time: 0, level: 0,
		updates: 0, visibleUpdates: 0, skippedFrozen: 0, lastChange: "init",
		lastT: NaN, lastLevel: NaN, lastTan: NaN, lastFar: NaN,
	};
	const cpuBytes = n * 14 * 4;
	const gpuBytes = n * 14 * 4 + 4 * 3 * 4 + 6 * 2;
	const triangles = n * 4;

	function stats() {
		return {
			name: "city-lights", enabled: state.enabled, visible: state.visible,
			lamps: n, junctions, perKind: { trunk: perKind[0], primary: perKind[1], secondary: perKind[2], tertiary: perKind[3], unclassified: perKind[4], residential: perKind[5], junction: perKind[6] },
			drawCalls: state.visible ? 2 : 0, triangles: state.visible ? triangles : 0, maxTriangles: triangles,
			gpuBytes, cpuBytes, networkBytes: net.bytes,
			level: +state.level.toFixed(4), night: +state.night.toFixed(4), hour: state.hour, time: state.time,
			updates: state.updates, visibleUpdates: state.visibleUpdates, skippedFrozen: state.skippedFrozen, lastChange: state.lastChange,
		};
	}

	function update(args = {}) {
		if (state.disposed) return stats();
		state.updates++;
		const time = Number.isFinite(args.time) ? args.time : 0;
		const hourRaw = Number.isFinite(args.hour) ? args.hour : 21;
		const hour = ((hourRaw % 24) + 24) % 24;
		let night = Number.isFinite(args.night) ? clamp01(args.night) : 0;
		const fx = args.effects && typeof args.effects === "object" ? args.effects : null;
		const flagOn = !fx || fx.streetlights !== false;
		const dayFixed = !!(fx && fx.daynight === false);
		if (dayFixed) night = 0;
		const enabled = flagOn && !dayFixed;
		// late-night dimmer (23:00 -> 05:30), deterministic in local hour; never a day leak
		let late = 1;
		if (hour >= 23) late = 1 - 0.14 * smoothstep(23, 24, hour);
		else if (hour < 5.5) late = 1 - 0.14 * (1 - smoothstep(4.5, 5.5, hour));
		const level = enabled ? smoothstep(0.15, 0.85, night) * late : 0;
		const cam = args.camera;
		const tanHalf = cam && Number.isFinite(cam.fov) ? Math.tan(cam.fov * Math.PI / 360) : (Number.isFinite(state.lastTan) ? state.lastTan : Math.tan(23 * Math.PI / 180));
		const alt = cam && cam.position && Number.isFinite(cam.position.y) ? cam.position.y : 0;
		const farDim = 1 - 0.36 * smoothstep(900, 3300, alt);
		const visible = level > 0.003;
		state.enabled = enabled; state.night = night; state.hour = hour; state.time = time; state.level = level;
		// frozen-time / unchanged-state fast path: no uniform churn when nothing that affects
		// the rendered result changed (e.g. reduced motion holds time at 0).
		if (state.visible === visible && state.lastT === time && state.lastLevel === level && state.lastTan === tanHalf && state.lastFar === farDim) {
			state.skippedFrozen++; state.lastChange = "unchanged";
			return stats();
		}
		const wasVisible = state.visible;
		state.visible = visible;
		group.visible = visible;
		uniforms.uTime.value = time;
		uniforms.uPoolLevel.value = level;
		uniforms.uHaloLevel.value = level;
		uniforms.uTanHalfFov.value = tanHalf;
		uniforms.uHaloFarDim.value = farDim;
		state.lastT = time; state.lastLevel = level; state.lastTan = tanHalf; state.lastFar = farDim;
		if (visible) state.visibleUpdates++;
		state.lastChange = visible !== wasVisible ? (visible ? "on" : "off") : enabled ? "level" : "disabled";
		return stats();
	}

	function dispose() {
		if (state.disposed) return;
		state.disposed = true; state.visible = false; state.level = 0;
		group.visible = false;
		if (group.parent) group.parent.remove(group);
		poolGeo.dispose(); haloGeo.dispose(); poolMat.dispose(); haloMat.dispose();
		aCenter.array = new Float32Array(0); // drop CPU copies of instance data
	}

	return { update, dispose, stats, group };
}

export default createLayer;
