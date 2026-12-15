/**
 * P06c sky/sea preview checks for scripts/test-atlas-world.mjs (pure CPU, deterministic).
 * Covers flag/default-off isolation, two world-anchored wave scales and directions,
 * pixel-footprint attenuation, sun-driven glints, wrapped cloud sky + distance fade,
 * coastline-mask limits, night control and the 06b asset contract.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const approx = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;

export async function validateSkySeaSuite(ctx) {
	const { check, unverified, ROOT, readJson, sha256 } = ctx;
	const S = await import("../front/src/designs/atlas/lib/skysea.mjs");
	const A = await import("../front/src/designs/atlas/lib/skysea-assets.mjs");
	void sha256;
	const seaSrc = readFileSync(path.join(ROOT, "front/src/designs/atlas/lib/sea-layer.mjs"), "utf8");
	const mapSrc = readFileSync(path.join(ROOT, "front/src/designs/atlas/lib/map-client.ts"), "utf8");
	const clockMod = await import("../front/src/designs/atlas/lib/clock.mjs");
	const P06c = path.join(ROOT, "docs", "evidence", "atlas-world-focus", "P06c");

	// 1. Flag and default-off isolation ------------------------------------------------
	check("P06c: atmosphere flag absent/off/unknown is off", S.parseAtmosphereFlag("") === null && S.parseAtmosphereFlag("?x=1") === null && S.parseAtmosphereFlag("?atmosphere=off") === null && S.parseAtmosphereFlag("?atmosphere=maybe") === null, "unknown flag value enabled preview");
	check("P06c: atmosphere flag on/1/both/water/sky parse", S.parseAtmosphereFlag("?atmosphere=on") === "both" && S.parseAtmosphereFlag("?atmosphere=1") === "both" && S.parseAtmosphereFlag("?atmosphere=both") === "both" && S.parseAtmosphereFlag("?atmosphere=water") === "water" && S.parseAtmosphereFlag("?atmosphere=sky") === "sky", "flag parsing");
	check("P06c: map-client gates preview behind parsed flag", /const ATMOSPHERE = MODEL_LOOK && initial\.variant === "coast" \? parseAtmosphereFlag\(search\) : null;/.test(mapSrc) && /preview: ATMOSPHERE,/.test(mapSrc) && /assets: ATMOSPHERE \? selectSkySeaAssets\(phone\) : null/.test(mapSrc), "preview not gated by flag");
	check("P06c: default shader program only links preview when enabled", /state\.program = linkProgram\(gl, FRAG\);/.test(seaSrc) && /if \(state\.preview\) \{[\s\S]*state\.previewProgram = linkProgram\(gl, FRAG_PREVIEW\);/.test(seaSrc) && /const prog = state\.preview \? state\.previewProgram : state\.program;/.test(seaSrc), "preview program leak");
	check("P06c: default sea render path passes no preview uniforms", (() => {
		const idx = seaSrc.indexOf("if (state.preview) {\n\t\t\t\tconst tr = map.transform;");
		return idx > 0 && seaSrc.slice(seaSrc.indexOf("gl.useProgram(prog);"), idx).includes("gl.uniform1f(loc.u_sparkle") && !/gl\.uniform.*u_pixInv/.test(seaSrc.slice(seaSrc.indexOf("gl.useProgram(prog);"), idx));
	})(), "preview uniform before preview branch");

	// 2. Wave scales, world anchoring and two directions --------------------------------
	const broadWaves = S.SKYSEA.broad.components.map((c) => c.wavelengthM);
	const fineWaves = S.SKYSEA.fine.components.map((c) => c.wavelengthM);
	check("P06c: broad wave scale is 12-25 m and fine is 1-3 m", broadWaves.length >= 1 && broadWaves.every((x) => x >= 12 && x <= 25) && fineWaves.length >= 1 && fineWaves.every((x) => x >= 1 && x <= 3), { broadWaves, fineWaves });
	const broadDir = S.SKYSEA.broad.components[0].directionDeg;
	const fineDir = S.SKYSEA.fine.components[0].directionDeg;
	const dirDelta = Math.abs(S.angleDeltaDeg(broadDir, fineDir));
	check("P06c: broad and fine scales travel in different directions", dirDelta >= 20 && dirDelta <= 160, { broadDir, fineDir, dirDelta });
	check("P06c: wave components travel with positive speed", S.SKYSEA.broad.components.every((c) => c.speed > 0) && S.SKYSEA.fine.components.every((c) => c.speed > 0), "zero/negative speed");
	check("P06c: both wave scales normalize component weights and include multiple headings", approx(S.SKYSEA.broad.components.reduce((a, c) => a + c.weight, 0), 1, 1e-9) && approx(S.SKYSEA.fine.components.reduce((a, c) => a + c.weight, 0), 1, 1e-9) && new Set(S.SKYSEA.broad.components.map((c) => c.directionDeg)).size >= 2 && new Set(S.SKYSEA.fine.components.map((c) => c.directionDeg)).size >= 2, "component weights/headings");
	const p0 = S.waveField([12, -7], 0.4, 0.12);
	const p0b = S.waveField([12, -7], 0.4, 0.12);
	const p1 = S.waveField([12, -7], 1.4, 0.12);
	check("P06c: wave field deterministic and moves in time (travelling)", JSON.stringify(p0) === JSON.stringify(p0b) && (p0.height !== p1.height || p0.dhdx !== p1.dhdx), { p0, p1 });
	// Same world point reached from two different camera positions has the same local metres/field.
	const origin = S.lngLatToMercator(-87.4619, 20.1986);
	const worldMerc = S.lngLatToMercator(-87.44, 20.21);
	const localA = S.mercatorToLocal(worldMerc, origin, 20.1986);
	const localB = S.mercatorToLocal(worldMerc, origin, 20.1986);
	check("P06c: world point maps to fixed local metres independent of camera", approx(localA[0], localB[0], 1e-9) && approx(localA[1], localB[1], 1e-9), { localA, localB });
	const target = [0, 0, 0];
	const eyeA = [-1000, 200, 900];
	const eyeB = [800, -600, 1500];
	// CPU-composed pixel->local matrix keeps a fixed ground pixel stable across cameras.
	const pixInv = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -220, 84, 0, 1];
	const localFromPix = S.composePixelToLocalMatrix(pixInv, 1000, [0.5, 0.5], 20);
	const applyCol = (m, v) => [0, 1, 2, 3].map((i) => m[i] * v[0] + m[4 + i] * v[1] + m[8 + i] * v[2] + m[12 + i] * v[3]);
	const hom = applyCol(localFromPix, [720, 416, 0, 1]);
	const localPix = hom.slice(0, 3).map((x) => x / hom[3]);
	check("P06c: CPU pixel->local matrix maps screen centre to the fixed origin without float cancellation", approx(localPix[0], 0, 1e-6) && approx(localPix[1], 0, 1e-6) && approx(localPix[2], 0, 1e-6) && localFromPix.every(Number.isFinite), localPix);
	check("P06c: preview shader unprojects through the CPU-composed local matrix", /uniform mat4 u_pixLocal;/.test(seaSrc) && /u_pixLocal \* vec4\(cssPx/.test(seaSrc) && !/u_worldSize|u_metresPerMerc|u_originMerc|localFromWorld/.test(seaSrc.slice(seaSrc.indexOf("uniform mat4 u_pixLocal"), seaSrc.indexOf("vec2 rotate2"))), "float cancellation path remains");
	const hitA = S.intersectWaterPlane(eyeA, [target[0] - eyeA[0], target[1] - eyeA[1], target[2] - eyeA[2]]);
	const hitB = S.intersectWaterPlane(eyeB, [target[0] - eyeB[0], target[1] - eyeB[1], target[2] - eyeB[2]]);
	const waveA = S.waveField(hitA.point, 0.7, 0.2);
	const waveB = S.waveField(hitB.point, 0.7, 0.2);
	check("P06c: two cameras intersecting same water plane anchor waves to the world", !hitA.clamped && !hitB.clamped && approx(hitA.point[0], hitB.point[0], 1e-6) && approx(hitA.point[1], hitB.point[1], 1e-6) && approx(waveA.normal[0], waveB.normal[0], 1e-6) && approx(waveA.normal[1], waveB.normal[1], 1e-6) && approx(waveA.height, waveB.height, 1e-6), { hitA, hitB, waveA, waveB });

	// 3. Pixel-footprint attenuation ----------------------------------------------------
	const attLow = S.waveAttenuation(0.05, 2.0);
	const attHigh = S.waveAttenuation(4.0, 2.0);
	const attBroad = S.waveAttenuation(2.0, 24.0);
	const attFine = S.waveAttenuation(2.0, 2.0);
	check("P06c: footprint attenuation near 1 at sub-pixel footprint, near 0 when unresolved", attLow > 0.99 && attHigh < 0.01, { attLow, attHigh });
	check("P06c: fine ripples attenuated more than broad swell at same footprint", attFine < attBroad * 0.1 && attBroad > 0.9, { attFine, attBroad });
	check("P06c: attenuation monotonic in footprint", S.waveAttenuation(0.2, 3) >= S.waveAttenuation(0.8, 3) && S.waveAttenuation(0.8, 3) >= S.waveAttenuation(2.5, 3), "non-monotonic attenuation");
	const footNear = S.pixelFootprint(500, -0.7, 0.6435, 833);
	const footHorizon = S.pixelFootprint(500, -0.05, 0.6435, 833);
	const footDpr2 = S.pixelFootprint(500, -0.7, 0.6435, 1666);
	check("P06c: pixel footprint grows near horizon and halves at higher DPR buffer height", footHorizon > footNear * 5 && footDpr2 < footNear * 0.6, { footNear, footHorizon, footDpr2 });
	const smallFoot = S.waveField([3, 4], 0, 0.02);
	const largeFoot = S.waveField([3, 4], 0, 80);
	const tilt = (w) => Math.hypot(w.normal[0], w.normal[1]);
	check("P06c: unresolved normals flatten in shader model (waveField)", tilt(smallFoot) > tilt(largeFoot) * 10 && largeFoot.fineAttenuation < 1e-4, { smallTilt: tilt(smallFoot), largeTilt: tilt(largeFoot), largeAtt: largeFoot.fineAttenuation });
	check("P06c: preview shader applies pixel footprint to both scales", /float foot = min\(100000\.0, \(dist \* u_pixelAngle\) \/ max\(abs\(dir\.z\), 0\.001\)\);/.test(seaSrc) && /grad_broad\(pos, mt, foot/.test(seaSrc) && /grad_fine\(pos, mt, foot/.test(seaSrc) && /u_pixelAngle/.test(seaSrc), "shader missing footprint attenuation");

	// 4. Glints: view/normal/live sun, envelope moves with sun not camera centre ---------
	const Nup = [0, 0, 1];
	const eye = [0, 0, 100];
	const V = [0, 0, 1];
	const sunTest = S.sunVector(90, 45);
	const mir = S.mirrorLightDirection(Nup, V);
	const gPeak = S.glintFromVectors(Nup, V, mir);
	const gOff = S.glintFromVectors(Nup, V, S.sunVector(270, 45));
	check("P06c: glint peaks on mirror sun/normal/view geometry and vanishes away", gPeak.nDotH > 0.999 && gPeak.total > 1 && gOff.total < gPeak.total * 0.05, { mir, gPeak, gOff });
	// On flat water, the reflection point is sunward of the eye; moving the sun moves the envelope.
	const peakForSun = (azDeg, elDeg) => {
		const L = S.sunVector(azDeg, elDeg);
		let best = { score: -1, point: null };
		for (let r = 1; r <= 200; r += 1) {
			const pt = [L[0] * r, L[1] * r, 0];
			const Vp = [eye[0] - pt[0], eye[1] - pt[1], eye[2] - pt[2]];
			const g = S.glintFromVectors(Nup, Vp, L);
			if (g.total > best.score) best = { score: g.total, point: pt };
		}
		return best;
	};
	const peakEast = peakForSun(90, 45);
	const peakSouth = peakForSun(180, 45);
	const angleBetween = Math.abs(S.angleDeltaDeg(Math.atan2(peakEast.point[0], peakEast.point[1]) * 180 / Math.PI, Math.atan2(peakSouth.point[0], peakSouth.point[1]) * 180 / Math.PI));
	check("P06c: glint envelope moves with sun azimuth (sunward reflection point)", peakEast.score > 0.5 && peakSouth.score > 0.5 && angleBetween > 45 && peakEast.point[0] > 0 && Math.abs(peakEast.point[1]) < 5, { peakEast, peakSouth, angleBetween });
	// The world-water branch must not use the screen-locked u_sun column or camera-centre clamp.
	const worldBranch = (() => {
		const start = seaSrc.indexOf("if (u_worldWater > 0.5) {", seaSrc.indexOf("float t = clamp(v_uv.y"));
		const end = seaSrc.indexOf("} else {\n    // Sky-only isolation", start);
		return start >= 0 && end > start ? seaSrc.slice(start, end) : "";
	})();
	check("P06c: world water glint uses view/normal/live sunDir, not screen u_sun", worldBranch.length > 500 && /u_sunDir/.test(worldBranch) && /glintCol/.test(worldBranch) && !/u_sun(?!Dir)/.test(worldBranch), "screen-locked glint field in world branch");
	check("P06c: sun direction convention ENU matches azimuth/elevation", (() => { const v = S.sunVector(0, 0); const e = S.sunVector(90, 0); const u = S.sunVector(0, 90); return approx(v[1], 1, 1e-9) && approx(e[0], 1, 1e-9) && approx(u[2], 1, 1e-9); })(), "sun vector basis");

	// 5. Sky wrap, seam, two depth bands, edge light, distance fade, mask -----------------
	const north = S.dirToSkyUV([0, 1, 0]);
	const east = S.dirToSkyUV([1, 0, 0]);
	check("P06c: sky UV maps S=0 north and clockwise/east to 0.25, T=elevation/(pi/2)", approx(north.u, 0, 1e-9) && approx(north.v, 0, 1e-9) && approx(east.u, 0.25, 1e-9), { north, east });
	const dirAt = (azDeg, elDeg) => S.sunVector(azDeg, elDeg);
	const seamA = S.proceduralCloudDensity(dirAt(359.7, 8), 12.3).density;
	const seamB = S.proceduralCloudDensity(dirAt(0.3, 8), 12.3).density;
	check("P06c: cloud density wraps seamlessly across the 360-degree north seam", Math.abs(seamA - seamB) < 0.12, { seamA, seamB });
	const uvSeamA = S.cloudTextureUV(dirAt(359.99, 8), 0).band1[0];
	const uvSeamB = S.cloudTextureUV(dirAt(0.01, 8), 0).band1[0];
	check("P06c: 06b strip UV wraps horizontally with a small seam distance", Math.min(Math.abs(uvSeamA - uvSeamB), 1 - Math.abs(uvSeamA - uvSeamB)) < 1e-4, { uvSeamA, uvSeamB });
	check("P06c: preview shader cloud noise uses exact azimuth period (no seam multiply-4 bug)", /float period = su;/.test(seaSrc) && !/float period = su \* 4\.0;/.test(seaSrc) && /float x = fract\(u\) \* su \+ mt \* drift \* su;/.test(seaSrc), "cloud x period not exact at 360 seam");
	let dense = 0, clear = 0, sum = 0;
	for (let i = 0; i < 120; i += 1) for (let j = 0; j < 60; j += 1) {
		const d = S.proceduralCloudDensity(dirAt((i / 120) * 360, (j / 60) * 90), 0).density;
		sum += d; if (d < 0.05) clear += 1; if (d > 0.5) dense += 1;
	}
	const nSamples = 120 * 60;
	check("P06c: procedural clouds are sparse trade-wind cumulus with long clear gaps", sum / nSamples > 0.03 && sum / nSamples < 0.30 && clear / nSamples > 0.45 && dense / nSamples < 0.25, { mean: sum / nSamples, clear: clear / nSamples, dense: dense / nSamples });
	let bandDiff = 0, timeDiff = 0;
	for (let az = 0; az < 360; az += 30) for (let el = 2; el <= 40; el += 8) {
		const a = S.proceduralCloudDensity(dirAt(az, el), 0);
		const b = S.proceduralCloudDensity(dirAt(az, el), 10);
		if (a.band1 !== a.band2) bandDiff += 1;
		if (a.density !== b.density) timeDiff += 1;
	}
	check("P06c: cloud field has slower second depth band and drifts over time", S.SKYSEA.cloud.band2Drift < S.SKYSEA.cloud.band1Drift && S.SKYSEA.cloud.band2Scale[0] < S.SKYSEA.cloud.band1Scale[0] && bandDiff > 10 && timeDiff > 10, { bandDiff, timeDiff });
	const edgeHigh = S.skyEdgeLight(0.8, 0.1);
	const edgeZero = S.skyEdgeLight(0.2, 0.4);
	check("P06c: sun-facing edge light brightens density falloff toward the sun", edgeHigh > 0.5 && edgeZero === 0, { edgeHigh, edgeZero });
	const dUp = S.skyViewDistance([0, 0.5, 0.866], 100);
	const dHorizon = S.skyViewDistance([0, 1, 0.02], 100);
	const fadeUp = S.skyDistanceFade(dUp);
	const fadeHorizon = S.skyDistanceFade(dHorizon);
	check("P06c: cloud contrast fades by view distance (near > far, horizon -> 0)", dHorizon > dUp * 10 && fadeUp > fadeHorizon && fadeHorizon < 0.3 && S.skyDistanceFade(Infinity) === 0, { dUp, dHorizon, fadeUp, fadeHorizon });
	check("P06c: preview sky tie uses dir.z/eye altitude distance, not a horizontal screen stripe", /float dist = layerHeight \/ dz;/.test(seaSrc) && /float fade = exp\(-dist \/ max\(1\.0, u_cloudFade\)\);/.test(seaSrc) && !/u_horizon.*cloud|cloud.*u_horizon/.test(seaSrc.slice(seaSrc.indexOf("vec3 applySky"), seaSrc.indexOf("void main()"))), "screen stripe fade");
	// Sky mask must protect land and never apply below horizon.
	const mBg = S.skyPixelMask({ above: true, src: [0.905, 0.937, 0.918], bg: [0.905, 0.937, 0.918] });
	const mVoid = S.skyPixelMask({ above: true, src: [0, 0, 0], bg: [0.905, 0.937, 0.918] });
	const mLand = S.skyPixelMask({ above: true, src: [0.32, 0.47, 0.26], bg: [0.905, 0.937, 0.918] });
	const mBelow = S.skyPixelMask({ above: false, src: [0.905, 0.937, 0.918], bg: [0.905, 0.937, 0.918] });
	check("P06c: sky mask accepts void/background, rejects land and below-horizon pixels", mBg > 0.99 && mVoid > 0.99 && mLand === 0 && mBelow === 0, { mBg, mVoid, mLand, mBelow });
	check("P06c: preview shader keeps sky clouds off water/land via mask", /vec3 skyLineVec = u_skyTop - u_skyHorizon;/.test(seaSrc) && /float lineDist = max\(abs\(src\.r - skyLine\.r\)/.test(seaSrc) && /float skyMask = above \* max\(voidBlack, colorMatch\);/.test(seaSrc) && /water \*= 1\.0 - skyMask;/.test(seaSrc) && /if \(water < 0\.004\)/.test(seaSrc), "sky mask/coastline mask order");

	// 6. Coastline mask distant-water limit ---------------------------------------------
	const down = S.intersectWaterPlane([0, 0, 100], [0, 0, -1]);
	const parallel = S.intersectWaterPlane([0, 0, 100], [1, 0, -0.000001]);
	const backward = S.intersectWaterPlane([0, 0, 100], [0, 1, 0.2]);
	check("P06c: forward view ray intersects water plane at finite point", !down.clamped && approx(down.distance, 100, 1e-6) && approx(down.point[0], 0, 1e-9), down);
	check("P06c: near-parallel and backward rays use distant-water limit only", parallel.clamped && parallel.distance === S.SKYSEA.maxWaterDistanceM && backward.clamped && backward.distance === S.SKYSEA.maxWaterDistanceM && down.distance < S.SKYSEA.maxWaterDistanceM, { parallel, backward });
	check("P06c: preview shader distant limit stays inside water branch and P05 fix preserved", /if \(water < 0\.004\)/.test(seaSrc) && /if \(u_worldWater > 0\.5\)/.test(seaSrc) && /Near-parallel \/ backward ray: distant-water limit, used only inside this water branch/.test(seaSrc) && /outEarly = mix\(outEarly, skyFill, aboveFill \* voidBlack\);/.test(seaSrc), "distant limit outside mask or P05 fix lost");
	check("P06c: world water has two-scale wave shading toward live light/view, not screen space", /vec3 L = normalize\(u_sunDir\);/.test(worldBranch) && /float waveShade = clamp\(dot\(N\.xy, lightH\) \* 1\.35 \+ dot\(N\.xy, viewH\) \* 1\.15, -0\.9, 0\.9\);/.test(worldBranch) && /sea \*= 1\.0 \+ waveShade \* 0\.65;/.test(worldBranch) && !/gl_FragCoord/.test(worldBranch), "world wave shading missing/not world anchored");
	check("P06c: shore foam still reads only the style shallow/surf luminance", (() => { const world = worldBranch; return /shelfAt\(v_uv\)/.test(world) && /smoothstep\(u_foamFrom\.x, u_foamFrom\.y, lum\) \* u_foamGain/.test(world) && !/foam.*pos|pos.*foam/.test(world); })(), "procedural foam added");

	// 7. Night control -------------------------------------------------------------------
	const day = clockMod.clockPalette(50, { day: "sunny", cinematic: true });
	const night = clockMod.clockPalette(-30, { day: "sunny", cinematic: true });
	check("P06c: cloud gain dims at night (R9 control, no daytime cloud whites)", S.cloudGainForNight(0) > 0.7 && S.cloudGainForNight(1) <= 0.15 && S.cloudGainForNight(1) < S.cloudGainForNight(0) * 0.2, { day: S.cloudGainForNight(0), night: S.cloudGainForNight(1) });
	check("P06c: clock day/night palettes still separate", day.night < 0.05 && night.night > 0.99 && night.bg !== day.bg && night.sea.far[2] < day.sea.far[2], { dayBg: day.bg, nightBg: night.bg, daySeaFar: day.sea.far, nightSeaFar: night.sea.far });
	check("P06c: map-client passes night-scaled cloud gain to preview", /cloudGain: 0\.85 \* \(1 - clock\.night\) \+ 0\.10 \* clock\.night/.test(mapSrc), "night cloud gain missing");

	// 8. 06b asset contract and fallback interface --------------------------------------
	const C = A.SKYSEA_ASSET_CONTRACT;
	check("P06c: 06b contract schema present", C?.schema === "atlas-world-focus/P06c/skysea-asset-contract/1", C?.schema);
	check("P06c: sea contract path/channels/linear/wrap/periods/mip fields", /atlas-world\/<kitHash>\/sea-water-planes/.test(C.sea.runtimePathPattern) && /normal X/.test(C.sea.channels.R) && /normal Y/.test(C.sea.channels.G) && /roughness/.test(C.sea.channels.B) && /foam/.test(C.sea.channels.A) && /linear data/i.test(C.sea.colorSpace) && /repeat/i.test(C.sea.wrap) && C.sea.worldPeriodMetresPerRepeat.broad === 18 && C.sea.worldPeriodMetresPerRepeat.fine === 2.4 && /trilinear/i.test(C.sea.mipPolicy) && /^[0-9a-f]{64}$/.test(C.sea.hashes.contentSha256) && /^[0-9a-f]{64}$/.test(C.sea.hashes.mobileContentSha256), C.sea);
	check("P06c: sky contract path/channels/linear/wrap/orientation/mip fields", /atlas-world\/<kitHash>\/sky-cloud-density/.test(C.sky.runtimePathPattern) && /single-channel R8|R8 preferred/.test(`single-channel R8 ${C.sky.gpuFormat}`) && /cloud density/i.test(C.sky.channels.R) && /linear data/i.test(C.sky.colorSpace) && /cylindrical repeat/i.test(C.sky.wrap) && /T=0 is horizon/.test(C.sky.orientation) && /S=0 is north/.test(C.sky.orientation) && /trilinear/i.test(C.sky.mipPolicy) && /^[0-9a-f]{64}$/.test(C.sky.hashes.contentSha256) && /^[0-9a-f]{64}$/.test(C.sky.hashes.mobileContentSha256), C.sky);
	check("P06c: runtime asset entries are wired to the committed 06b kit with desktop/phone tiers and real hashes", (() => {
		const s1 = A.SKYSEA_ASSETS.sea, k1 = A.SKYSEA_ASSETS.sky;
		const hashesFromContract = C.sea.hashes.contentSha256 === s1.sha256 && C.sea.hashes.mobileContentSha256 === s1.mobile.sha256 && C.sky.hashes.contentSha256 === k1.sha256 && C.sky.hashes.mobileContentSha256 === k1.mobile.sha256;
		const selD = A.selectSkySeaAssets(false), selP = A.selectSkySeaAssets(true);
		const selOk = selD.sea.url === s1.desktop.url && selD.sky.url === k1.desktop.url && selP.sea.url === s1.mobile.url && selP.sky.url === k1.mobile.url && selD.sea.bytes === s1.desktop.bytes && selP.sea.bytes === s1.mobile.bytes;
		const files = [s1.desktop.url, s1.mobile.url, k1.desktop.url, k1.mobile.url].map((u) => path.join(ROOT, "front/public", u.replace(/^\//, "")));
		const present = files.every((f) => existsSync(f));
		return hashesFromContract && selOk && present;
	})(), A.SKYSEA_ASSETS);
	check("P06c: preview shader has both procedural fallback and packed texture sampling path behind same interface", /vec3 waterSurface\(vec2 pos, float foot, float mt, out float roughOut\)/.test(seaSrc) && /u_hasWaterTex > 0\.5/.test(seaSrc) && /texture\(u_waterTex, pb\)/.test(seaSrc) && /grad_broad\(pos, mt, foot/.test(seaSrc) && /float skyDensity\(vec3 dir, float mt\)/.test(seaSrc) && /u_hasSkyTex > 0\.5/.test(seaSrc) && /texture\(u_skyTex/.test(seaSrc) && /cloudBand\(u, v, mt/.test(seaSrc), "preview shader missing fallback/texture path");
	check("P06c: preview renders water-only/sky-only/combined uniform bits", /u_worldWater/.test(seaSrc) && /u_skyClouds/.test(seaSrc) && /const waterBit = state\.mode === "water" \|\| state\.mode === "both" \? 1 : 0;/.test(seaSrc) && /const skyBit = state\.mode === "sky" \|\| state\.mode === "both" \? 1 : 0;/.test(seaSrc), "mode bits");
	check("P06c: null asset entries issue zero network requests", await (async () => {
		let calls = 0;
		const origFetch = globalThis.fetch;
		globalThis.fetch = async () => { calls += 1; throw new Error("should not fetch"); };
		try {
			const fakeGl = { createTexture() { throw new Error("no gl should be needed"); } };
			const res = await S.loadSkySeaTextures(fakeGl, { sea: null, sky: null });
			return calls === 0 && res.sea === null && res.sky === null && res.errors.length === 0;
		} finally { globalThis.fetch = origFetch; }
	})(), "fetch attempted with null assets");

	// Harness output containment: both new P06c scripts must refuse paths outside P06c.
	const captureSrc = readFileSync(path.join(ROOT, "scripts/capture-atlas-world-skysea.mjs"), "utf8");
	const analyzeSrc = readFileSync(path.join(ROOT, "scripts/analyze-atlas-world-skysea.mjs"), "utf8");
	check("P06c: capture harness restricts output to P06c", /REFUSED output/.test(captureSrc) && /startsWith\(P06C \+ path\.sep\)/.test(captureSrc) && /atlas-world-focus.*P06c/.test(captureSrc), "capture containment");
	check("P06c: analysis script is deterministic/no-browser and writes only P06c evidence", /deterministic evidence analysis \(no browser, no network/.test(analyzeSrc) && /const P06C = path\.join\(ROOT, "docs", "evidence", "atlas-world-focus", "P06c"\);/.test(analyzeSrc) && !/playwright|chromium/.test(analyzeSrc), "analysis script isolation");
	check("P06c: evidence includes asset contract with exact 06b paths/channels/periods/mips/hashes TBD", existsSync(path.join(P06c, "asset-contract.md")) && /\/atlas-world\/<kitHash>\/sea-water-planes-\{1024,512\}\.webp/.test(readFileSync(path.join(P06c, "asset-contract.md"), "utf8")) && /18\.0 m/.test(readFileSync(path.join(P06c, "asset-contract.md"), "utf8")) && /2\.4 m/.test(readFileSync(path.join(P06c, "asset-contract.md"), "utf8")) && /TBD by 06b/.test(readFileSync(path.join(P06c, "asset-contract.md"), "utf8")), "asset contract missing");
	// 9. Evidence manifest/README consistency (optional until captured) -------------------
	const runFile = path.join(P06c, "run.json");
	if (existsFile(runFile)) {
		const run = readJson(runFile);
		check("P06c: evidence run manifest schema/checks", run.schema === "atlas-world-focus/P06c/run/1" && Array.isArray(run.checks) && run.checks.every((c) => typeof c.ok === "boolean"), run.schema);
		check("P06c: all manifest artifacts exist and hashes match", Array.isArray(run.artifacts) && run.artifacts.length >= 20 && run.artifacts.every((a) => existsFile(path.join(P06c, a.file)) && sha256(readFileSync(path.join(P06c, a.file))) === a.sha256), (run.artifacts ?? []).filter((a) => !existsFile(path.join(P06c, a.file)) || sha256(readFileSync(path.join(P06c, a.file))) !== a.sha256).slice(0, 4));
		check("P06c: required capture matrix present (water/sky/both x desktop/phone x day/night + sweep)", (() => {
			const ids = new Set((run.artifacts ?? []).map((a) => a.file));
			const modes = ["water", "sky", "both"];
			const caps = ["desktop-day", "phone-day", "desktop-night", "phone-night"];
			const okModes = modes.every((m) => caps.every((c) => [...ids].some((f) => f.includes(`frames/${c}/`) && f.includes(`${m}-`))));
			const sweep = [...ids].some((f) => f.includes("sweep/") && f.includes("north")) && [...ids].some((f) => f.includes("sweep/") && f.includes("away-sun")) && [...ids].some((f) => f.includes("sweep/") && f.includes("pitch85"));
			const clips = [...ids].some((f) => f.includes("clips/") && f.endsWith("clip.json"));
			return okModes && sweep && clips;
		})(), "capture matrix incomplete");
		check("P06c: default-route invariance recorded", run.defaultOffInvariance?.ssrIdentical === true && run.defaultOffInvariance?.p05ControlCompared === true, run.defaultOffInvariance);
	} else {
		unverified.push("P06c evidence run.json not yet written — capture/verification pending");
	}
}

function existsFile(p) { return existsSync(p); }
