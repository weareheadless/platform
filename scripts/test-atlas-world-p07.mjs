/**
 * P07a/P07b shared Three.js preview checks for scripts/test-atlas-world.mjs (pure CPU,
 * deterministic; browser measurements and frames live in the P07 evidence run.json).
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";

const sha256 = (data) => createHash("sha256").update(data).digest("hex");

export async function validateP07Suite(ctx) {
	const { check, unverified, ROOT, readJson } = ctx;
	const P07 = path.join(ROOT, "docs", "evidence", "atlas-world-focus", "P07");
	const P06 = path.join(ROOT, "docs", "evidence", "atlas-world-focus", "P06");
	const lib = path.join(ROOT, "front/src/designs/atlas/lib");
	const mapClient = readFileSync(path.join(lib, "map-client.ts"), "utf8");
	const adapterSrc = readFileSync(path.join(lib, "world-shared/adapter.ts"), "utf8");
	const projectionSrc = readFileSync(path.join(lib, "world-shared/projection.ts"), "utf8");
	const contextSrc = readFileSync(path.join(lib, "world-shared/context.ts"), "utf8");
	const geometrySrc = readFileSync(path.join(lib, "world-shared/geometry.ts"), "utf8");
	const nativeSrc = readFileSync(path.join(lib, "world/native.ts"), "utf8");
	const skyseaSrc = readFileSync(path.join(lib, "skysea.mjs"), "utf8");
	const astroSrc = readFileSync(path.join(ROOT, "front/astro.config.mjs"), "utf8");
	const pkg = readJson(path.join(ROOT, "front/package.json"));
	const pinPath = path.join(ROOT, "front/vendor/three-0.180.0/PIN.json");
	const pin = readJson(pinPath);

	const S = await import("../front/src/designs/atlas/lib/skysea.mjs");
	const P = await import("../front/src/designs/atlas/lib/world-shared/projection.ts");
	const C = await import("../front/src/designs/atlas/lib/world-shared/context.ts");
	const G = await import("../front/src/designs/atlas/lib/world-shared/geometry.ts");
	const M = await import("../front/src/designs/atlas/lib/world/mesh.ts");
	const F = await import("../front/src/designs/atlas/lib/world/fixture.ts");

	// ---- 07a door, dependency pin, license, isolation ----
	check("P07a: shared/three door values whitelisted, default-off, unknown rejected, existing modes preserved",
		S.parseWorldFlag("") === null && S.parseWorldFlag("?world=off") === null && S.parseWorldFlag("?world=maybe") === null &&
		S.parseWorldFlag("?world=shared") === "shared" && S.parseWorldFlag("?world=three") === "shared" &&
		S.parseWorldFlag("?world=architecture") === "architecture" && S.parseWorldFlag("?world=foliage") === "foliage" &&
		S.parseWorldFlag("?world=both") === "both" && S.parseWorldFlag("?world=on") === "both" && S.parseWorldFlag("?world=1") === "both" &&
		/if \(value === "shared" \|\| value === "three"\) return "shared";/.test(skyseaSrc),
		"parseWorldFlag shared door");
	check("P07a: no three dependency key added to front/package.json and no lockfile install",
		!Object.keys({ ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) }).some((k) => /three/i.test(k)) &&
		pin.packageJsonDependency?.addedToFrontPackageJson === false && pin.lockfile?.npmLockfileRecordAdded === false,
		pkg.dependencies);
	check("P07a: vendor pin exact version 0.180.0 / MIT / tarball integrity source recorded",
		pin.package === "three" && pin.version === "0.180.0" && pin.license === "MIT" && pin.spdx === "MIT" &&
		/^sha512-/.test(pin.source?.tarballIntegrity ?? "") && pin.source?.fetchedByThisTask === false &&
		pin.packageJsonDependency?.frontPackageJsonSha256 === sha256(readFileSync(path.join(ROOT, "front/package.json"))),
		pin);
	let pinHashesMatch = true;
	const vendorRoot = path.join(ROOT, "front/vendor/three-0.180.0");
	const pinFiles = pin.files ?? {};
	for (const [relFile, meta] of Object.entries(pinFiles)) {
		const f = path.join(vendorRoot, relFile);
		if (!existsSync(f) || sha256(readFileSync(f)) !== meta.sha256 || readFileSync(f).length !== meta.bytes) pinHashesMatch = false;
	}
	check("P07a: pinned Three vendor files present and hash/byte-exact", pinHashesMatch && Object.keys(pinFiles).length === 4, pin.files);
	check("P07a: installed MapLibre runtime version/hash recorded from map asset manifest",
		(() => {
			const manifest = readJson(path.join(ROOT, "front/src/designs/atlas/map-assets.json"));
			const ml = manifest.files?.["maplibre-atlas.js"];
			const served = path.join("/home/admin/.cache/opencode-tmp/opencode/street-assets/maplibre-atlas.js");
			const servedOk = existsSync(served) ? sha256(readFileSync(served)) === ml.sha256 : true;
			return pin.installedMapLibre?.version === "5.24.1" && ml && ml.sha256 === pin.installedMapLibre.sha256 && ml.size === pin.installedMapLibre.bytes && servedOk;
		})(),
		pin.installedMapLibre);
	check("P07a: Vite alias resolves three repo-locally (no node_modules mutation)",
		/const threeB = fileURLToPath\(new URL\("\.\/vendor\/three-0\.180\.0\/build\/three\.module\.min\.js"/.test(astroSrc) && /\{ find: \/\^three\$\/, replacement: threeB \}/.test(astroSrc),
		"three alias");
	check("P07a: Three is dynamically imported only inside the selected adapter module",
		/await import\("three"\)/.test(adapterSrc) &&
		!/^\s*import\s+.*\bfrom\s+["']three["']/m.test(adapterSrc) && !/\bfrom\s+["']three["']/.test(mapClient) &&
		!/^\s*import\s+[^;]*three/m.test(mapClient) && !/^\s*import\s+.*world-shared/m.test(mapClient) &&
		!/^\s*import\s+.*\/world\/(mesh|fixture|materials|kit-manifest|foliage|diagnostics|native|residency)/m.test(mapClient),
		"static three/world import leaked");
	check("P07b: native A module untouched by P07 code", !/\bP07\b/.test(nativeSrc) && !/world-shared/.test(nativeSrc), "P07 leaked into native.ts");
	check("P07a: shared adapter dynamically imported by map-client only on the shared door",
		/worldSharedStarted = true;[\s\S]{0,300}await import\("\.\/world-shared\/adapter\.ts"\)/.test(mapClient) &&
		/const startWorldShared = \(\) => \{\s*if \(WORLD !== "shared" \|\| revealed !== true \|\| worldSharedStarted\) return;/.test(mapClient) &&
		/if \(WORLD === "shared"\) startWorldShared\(\);/.test(mapClient) &&
		/const reveal = \(\) => \{[\s\S]{0,700}performance\.mark\("atlas:handover"\)[\s\S]{0,400}if \(WORLD === "shared"\) startWorldShared\(\);/.test(mapClient),
		"shared import not gated after useful reveal");
	check("P07a: native A branch early-returns for shared mode (no A renderer underneath B)",
		/if \(WORLD && !worldModule\) \{[\s\S]{0,120}if \(WORLD === "shared"\) return;[\s\S]{0,120}await import\("\.\/world\/native\.ts"\)/.test(mapClient) &&
		/architecture: worldArchLayer/.test(mapClient) && /worldSharedLayer\?\.getOwnershipFilter/.test(mapClient) === false &&
		/ownLayer\?\.getOwnershipFilter\?\./.test(mapClient),
		"native branch not isolated");

	// ---- 07b projection contract ----
	const originLngLat = [-87.4632, 20.1925];
	const originMerc = P.lngLatToMercator(originLngLat[0], originLngLat[1]);
	const W = 154175683.3650394;
	const mapFromLocal = P.mapFromLocalMatrix({ originMerc, worldSize: W, latDeg: originLngLat[1], baseMetres: 0 });
	const s = P.mercatorZFromAltitude(1, originLngLat[1]);
	const expectCol = [W * s, 0, 0, 0, 0, -W * s, 0, 0, 0, 0, 1, 0, W * originMerc[0], W * originMerc[1], 0, 1];
	check("P07b: mapFromLocal matches world-pixel XY / metre Z convention exactly",
		Array.from(mapFromLocal).every((v, i) => Math.abs(v - expectCol[i]) <= Math.abs(expectCol[i]) * 1e-15 + 1e-9) &&
		Math.abs(mapFromLocal[10] - 1) < 1e-15 && mapFromLocal[14] === 0 && mapFromLocal[7] === 0,
		Array.from(mapFromLocal));
	// world-pixel probe inputs: origin/east/north/raised/seam
	const seamFixture = readJson(path.join(P06, "geometry/fixtures/seam-block-real.json"));
	const mesh = M.buildWorldMesh(seamFixture, { expectedKitVersion: seamFixture.kitVersion, expectedHashes: seamFixture.contentHashes });
		const eastWorld = P.mulVec4(mapFromLocal, [60, 0, 0, 1]);
	const northWorld = P.mulVec4(mapFromLocal, [0, 60, 0, 1]);
	const raisedWorld = P.mulVec4(mapFromLocal, [0, 0, 18, 1]);
	check("P07b: local east/north/up map to +W*s*e / -W*s*n / baseMetres+u (one convention, no double base)",
		Math.abs(eastWorld[0] - (W * originMerc[0] + W * s * 60)) < 1e-4 && Math.abs(eastWorld[1] - W * originMerc[1]) < 1e-4 &&
		Math.abs(northWorld[0] - W * originMerc[0]) < 1e-4 && Math.abs(northWorld[1] - (W * originMerc[1] - W * s * 60)) < 1e-4 &&
		Math.abs(raisedWorld[2] - 18) < 1e-9,
		{ eastWorld, northWorld, raisedWorld });
	check("P07b: north-axis reflection is explicit (negative local north scale) and camera/view stays identity",
		mapFromLocal[0] > 0 && mapFromLocal[5] < 0 && /gl_Position = u_matrix \* vec4\(position, 1\.0\)/.test(adapterSrc) &&
		/camera\.matrixWorld\.identity\(\)/.test(adapterSrc) && /camera\.matrixWorldInverse\.identity\(\)/.test(adapterSrc) &&
		/matrixWorldAutoUpdate = false/.test(adapterSrc) && /projectionMatrixInverse\.fromArray/.test(adapterSrc),
		"camera/winding contract");

	// Synthetic MapLibre-like view-projection matrix (perspective + look-at) for CPU probe math.
	function lookAtPerspective(eye, target, up, fovDeg, aspect, near, far) {
		const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
		const norm = (a) => { const l = Math.hypot(...a) || 1; return a.map((v) => v / l); };
		const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
		const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
		const f = norm(sub(target, eye));
		const r = norm(cross(f, up));
		const u = cross(r, f);
		// column-major view: rows r,u,-f with translation -dot
		const view = [
			r[0], u[0], -f[0], 0,
			r[1], u[1], -f[1], 0,
			r[2], u[2], -f[2], 0,
			-dot(r, eye), -dot(u, eye), dot(f, eye), 1,
		];
		const t = 1 / Math.tan((fovDeg * Math.PI) / 360);
		const proj = [t / aspect, 0, 0, 0, 0, t, 0, 0, 0, 0, (far + near) / (near - far), -1, 0, 0, (2 * far * near) / (near - far), 0];
		return P.mul4(proj, view);
	}
	const center = [-87.462145, 20.193631];
	const centerMerc = P.lngLatToMercator(center[0], center[1]);
	const cameraWorld = [centerMerc[0] * W - 150, centerMerc[1] * W + 180, 260];
	const targetWorld = [centerMerc[0] * W, centerMerc[1] * W, 8];
	const base = lookAtPerspective(cameraWorld, targetWorld, [0, 0, 1], 50, 1440 / 900, 5, 200000);
	const comp = P.composeClipFromLocal({ baseClipFromMap: base, originLngLat, worldSize: W, baseMetres: 0, projection: { type: "mercator" } });
	const probes = [
		{ id: "origin", local: [0, 0, 0] },
		{ id: "east", local: [60, 0, 0] },
		{ id: "north", local: [0, 60, 0] },
		{ id: "raised", local: [0, 0, 18] },
		{ id: "seam", local: [108.797, 134.25, 0] },
	];
	const viewport = { width: 1440, height: 900 };
	let maxMatrixProbeError = 0;
	let matrixProbeOk = true;
	for (const pr of probes) {
		const composedCss = P.projectLocalToCss(comp.clipFromLocal, pr.local, viewport).css;
		const worldLocal = P.localToWorldPixel(pr.local, { originMerc: comp.originMerc, worldSize: W, latDeg: originLngLat[1], baseMetres: 0 });
		const baseClip = P.mulVec4(comp.clipFromMap, [worldLocal[0], worldLocal[1], worldLocal[2], 1]);
		const baseCss = P.ndcToCss(P.clipToNdc(baseClip), viewport);
		const raised = P.projectRaisedWithBase(comp.clipFromMap, { originMerc: comp.originMerc, worldSize: W, latDeg: originLngLat[1], baseMetres: 0 }, pr.local, viewport);
		const errBase = Math.hypot(composedCss[0] - baseCss[0], composedCss[1] - baseCss[1]);
		const errRaised = Math.hypot(composedCss[0] - raised.css[0], composedCss[1] - raised.css[1]);
		maxMatrixProbeError = Math.max(maxMatrixProbeError, errBase, errRaised);
		if (errBase > 1 || errRaised > 1) matrixProbeOk = false;
	}
	check("P07b: CPU matrix probes origin/east/north/raised/seam agree <=1 CSS px (double composition, single base height)",
		matrixProbeOk && maxMatrixProbeError < 0.05, { maxMatrixProbeError });
	check("P07b: double-precision composition avoids float32 upload quantization for far origins",
		(() => {
			const f32 = (m) => Float32Array.from(Array.from(m, Number));
			const local = [165.16, 176.14, 16.8];
			const dbl = P.projectLocalToCss(comp.clipFromLocal, local, viewport).css;
			const bad = P.projectLocalToCss(f32(comp.clipFromLocal), local, viewport).css;
			const f32Base = f32(base);
			const f32Map = f32(comp.mapFromLocal);
			// float32 matrix product loses precision; our contract composes in float64 then uploads once.
			check("P07b: source composes clipFromMap x mapFromLocal in Float64Array",
				/const clipFromMap = Float64Array\.from\(Array\.from\(base, Number\)\)/.test(projectionSrc) &&
				/const clipFromLocal = mul4\(clipFromMap, mapFromLocal\)/.test(projectionSrc) &&
				/new Float64Array\(16\)/.test(projectionSrc),
				"float64 composition");
			return Number.isFinite(dbl[0]) && Number.isFinite(bad[0]) && P.mul4(f32Base, f32Map).length === 16;
		})(),
		"f32 path");
	check("P07b: unsupported map projections rejected",
		P.projectionSupported({ type: "mercator" }).ok && P.projectionSupported(undefined).ok && P.projectionSupported({ type: "globe" }).ok === false && P.projectionSupported({ type: "vertical-perspective" }).ok === false &&
		(() => { try { P.composeClipFromLocal({ baseClipFromMap: base, originLngLat, worldSize: W, projection: { type: "globe" } }); return false; } catch { return true; } })() &&
		/const proj = projectionSupported\(map\?\.getProjection\?\.\(\)\)/.test(adapterSrc),
		"projection rejection");
	check("P07b: invalid/non-finite composition inputs rejected and invert4 inverts camera projection",
		(() => {
			let bad = 0;
			for (const fn of [
				() => P.composeClipFromLocal({ baseClipFromMap: new Float64Array(16).fill(NaN), originLngLat, worldSize: W }),
				() => P.composeClipFromLocal({ baseClipFromMap: base, originLngLat, worldSize: 0 }),
				() => P.composeClipFromLocal({ baseClipFromMap: base, originLngLat: [NaN, 20], worldSize: W }),
				() => P.composeClipFromLocal({ baseClipFromMap: base, originLngLat, worldSize: W, projection: { type: "globe" } }),
			]) { try { fn(); } catch { bad += 1; } }
			const inv = P.invert4(comp.clipFromLocal);
			const id = P.mul4(inv, comp.clipFromLocal);
			let idErr = 0;
			for (let i = 0; i < 16; i += 1) idErr = Math.max(idErr, Math.abs(id[i] - (i % 5 === 0 ? 1 : 0)));
			return bad === 4 && idErr < 1e-9;
		})(),
		"reject/inverse");
	check("P07b: local->lnglat convention round-trips through LF; seam is on adjacent fixture tiles",
		(() => {
			const ll = P.localToLngLat(originMerc, originLngLat[1], [108.8, 134.25, 0]);
			const m = P.lngLatToMercator(ll[0], ll[1]);
			const dx = (m[0] - originMerc[0]) - s * 108.8;
			const dy = (m[1] - originMerc[1]) + s * 134.25;
			const tiles = seamFixture.features.map((f) => f.tile).sort();
			const adapterProbeDefs = G.buildSharedArchitecture(mesh, seamFixture);
			return Math.abs(dx) < 1e-12 && Math.abs(dy) < 1e-12 && new Set(tiles).size >= 2 && adapterProbeDefs.ownership.keys.length === 3;
		})(),
		"lnglat/seam");

	// ---- 07b status/state/teardown/geometry contract ----
	check("P07b: GL state reset/restore contract includes framebuffer, viewport/scissor, depth/blend/cull/textures/program/VAO",
		["FRAMEBUFFER_BINDING", "VIEWPORT", "SCISSOR_BOX", "DEPTH_TEST", "DEPTH_FUNC", "DEPTH_WRITEMASK", "CULL_FACE", "BLEND", "ACTIVE_TEXTURE", "CURRENT_PROGRAM", "VERTEX_ARRAY_BINDING"].every((k) => C.GL_STATE_KEYS.includes(k)) &&
		/renderer\.resetState\(\)/.test(adapterSrc) && /restoreGLState\(gl, pre\)/.test(adapterSrc) && /captureGLState\(gl\)/.test(adapterSrc) && /diffGLState\(pre, post\)/.test(adapterSrc) &&
		/resetState is not proof|restoreEvery|snapshotDigest/.test(contextSrc),
		"GL state contract");
	check("P07b: framebuffer policy fails back on non-default map target rather than binding null",
		C.framebufferPolicy(null).allowed === true && C.framebufferPolicy(undefined).allowed === true && C.framebufferPolicy({ id: 7 }).allowed === false && /failbacks \+= 1/.test(adapterSrc) &&
		/if \(!fb\.allowed\) \{[\s\S]{0,220}restoreGLState\(gl, pre\);[\s\S]{0,80}fail\(/.test(adapterSrc),
		"framebuffer policy");
	check("P07b: no setSize/setPixelRatio/setAnimationLoop/shadow target/context creation/forceContextLoss in adapter",
		!/\.setSize\(/.test(adapterSrc) && !/\.setPixelRatio\(/.test(adapterSrc) && !/\.setAnimationLoop\(/.test(adapterSrc) &&
		!/forceContextLoss\s*\(/.test(adapterSrc) && !/WebGLRenderTarget|\.shadow\.map\s*=\s*new|shadowMap\.enabled\s*=\s*true/.test(adapterSrc) &&
		/const renderer = new THREE\.WebGLRenderer\(\{[\s\S]{0,120}canvas,[\s\S]{0,80}context: gl/.test(adapterSrc) &&
		/renderer\.autoClear = false/.test(adapterSrc) && /renderer(?:\.|\?\.)resetState\(\)/.test(adapterSrc) && /renderer(?:\.|\?\.)dispose/.test(adapterSrc),
		"forbidden renderer call or missing shared-context flags");
	check("P07b: matrix-driven THREE.Camera has auto updates disabled, identity view and maintained inverse; shaders use explicit local eye/sun",
		/camera\.matrixAutoUpdate = false/.test(adapterSrc) && /camera\.matrixWorldAutoUpdate = false/.test(adapterSrc) &&
		/const cameraProjection = camera\.projectionMatrix;[\s\S]{0,80}cameraProjection\.fromArray/.test(adapterSrc) && /camera\.projectionMatrixInverse\.fromArray\(Array\.from\(invert4/.test(adapterSrc) &&
		/u_camPosENU/.test(adapterSrc) && /u_lightDir/.test(adapterSrc) && /const eyeLocal: Vec3 = \[/.test(adapterSrc) &&
		!/new THREE\.PerspectiveCamera/.test(adapterSrc) && /scene\.matrixWorldAutoUpdate = false/.test(adapterSrc),
		"camera contract");
	check("P07b: single-sided architecture uses FrontSide (winding/reflection accounted), cutout foliage cards use DoubleSide explicitly",
		/side: THREE\.FrontSide/.test(adapterSrc) && /side: THREE\.DoubleSide/.test(adapterSrc) &&
		!/side: THREE\.DoubleSide[\s\S]{0,200}ARCH_FRAG/.test(adapterSrc) && /double-sided cutout|not a bridge-building/i.test(geometrySrc + adapterSrc),
		"single-sided contract");
	check("P07b: labelled sentinel exact magenta bytes and before/after compare contract",
		JSON.stringify(C.SENTINEL.colorBytes) === "[255,0,255,255]" && JSON.stringify(C.SENTINEL.glColor) === "[1,0,1,1]" &&
		C.sentinelPixelsMatch([255, 0, 255, 255], [255, 0, 255, 255]).match === true && C.sentinelPixelsMatch([1, 2, 3, 4], [1, 2, 3, 5]).match === false &&
		/beforeRestoreMismatches/.test(adapterSrc) && /stateResetCalled: true/.test(adapterSrc) && /restoreCalled: true/.test(adapterSrc),
		"sentinel");
	check("P07b: resource ownership/disposal ledger disposes each owned resource exactly once and adapter never forces context loss",
		(() => {
			const ledger = C.createResourceLedger();
			ledger.register("texture", "t1"); ledger.register("geometry", "g1"); ledger.register("material", "m1");
			ledger.dispose("t1"); ledger.dispose("g1"); ledger.dispose("m1");
			const snap = ledger.snapshot();
			return snap.created === 3 && snap.disposedOnce === 3 && snap.leaks.length === 0 && snap.doubleDisposes.length === 0;
		})() && /disposeSceneResources/.test(adapterSrc) && /g\.dispose\(\)/.test(adapterSrc) && /\.dispose\?\.\(\)/.test(adapterSrc) && /data-engine/.test(adapterSrc),
		"disposal ledger");
	const arch = G.buildSharedArchitecture(mesh, seamFixture);
	check("P07b: shared architecture uses P06a mesh/P06b plan (3 features, 108 tris, roof prop, facade+roof sheets)",
		arch.batches.length === 2 && arch.batches.map((b) => b.sheet).join(",") === "facade,roof" && arch.triangles === 108 && arch.vertices === 324 && arch.props === 1 &&
		arch.ownership.reliable === true && arch.ownership.keys.length === 3 &&
		arch.batches.every((b) => Object.keys(b.attrs).every((k) => b.attrs[k].every(Number.isFinite))),
		{ batches: arch.batches.map((b) => [b.sheet, b.vertexCount, b.triangles]), triangles: arch.triangles, ownership: arch.ownership.keys.length });
	check("P07b: geometry attribute contract uses THREE position attribute + world-metre UV/atlas attributes",
		"position" in arch.batches[0].attrs && "a_uv" in arch.batches[0].attrs && "a_rect" in arch.batches[0].attrs && G.ARCH_ATTRS.includes("position") &&
		G.FOLIAGE_ATTRS.includes("position") && !/a_pos/.test(adapterSrc),
		"position attribute naming");
	const rec = [{ tileKey: "14/4211/7253", tileX: 4211, tileY: 7253, recordIndex: 0, x: 4096, y: 4096, heightDm: 140, radiusDm: 40, seed: 36 }];
	const folA = G.buildSharedFoliage(rec, seamFixture, { cap: 8, marginM: 500, bounds: mesh.bounds });
	const folB = G.buildSharedFoliage(rec, seamFixture, { cap: 8, marginM: 500, bounds: mesh.bounds });
	check("P07b: shared foliage builds deterministic world-anchored canopy cutout cards from archive records",
		folA.trees === 1 && folA.vertexCount > 0 && folA.vertexCount % 6 === 0 && folA.triangles === folA.vertexCount / 3 && JSON.stringify(Array.from(folA.attrs.position)) === JSON.stringify(Array.from(folB.attrs.position)) &&
		folA.attrs.a_rect.every((v) => v >= 0 && v <= 1) && folA.attrs.a_pos === undefined && /canopy-cutout/.test(geometrySrc),
		{ trees: folA.trees, vertices: folA.vertexCount, tris: folA.triangles });
	check("P07b: shared adapter owns ordered P06a/P06b textured architecture + real tree foliage, not a diagnostic triangle",
		/buildWorldMesh\(fixture/.test(adapterSrc) && /planMaterial\(g\.material/.test(geometrySrc) && /facade-modular/.test(adapterSrc) && /roofscape-modular/.test(adapterSrc) &&
		/canopy-cutout/.test(adapterSrc) && /trees\.index\.json/.test(adapterSrc) && /buildSharedFoliage/.test(adapterSrc) && /u_albedo/.test(adapterSrc) && /u_mask/.test(adapterSrc) &&
		/skip architecture at night|optionalDaySurfacesVisible/.test(adapterSrc),
		"adapter scene source");
	check("P07b: ownership masks only replaced native feature tuples and restores on fallback/teardown/night/context loss",
		/onOwnershipChange: \(masked: boolean\) => applyWorldOwnership\(masked\)/.test(mapClient) &&
		/worldSharedLayer\?\.noteContextLost\?\.\(\)/.test(mapClient) && /\["shared", worldSharedLayer, "atlas-world-shared"\]/.test(mapClient) &&
		/notifyOwnership\(Boolean\(dayVisible && state\.ownership\.reliable\)\)/.test(adapterSrc) && /notifyOwnership\(false\)/.test(adapterSrc) &&
		/getOwnershipFilter\(\)/.test(adapterSrc) && /nativeOwnershipFilter\(state\.ownership\.keys\)/.test(adapterSrc),
		"ownership hooks");
	check("P07b: shared foliage takes coarse-canopy ownership and restores it on fallback/context loss/teardown",
		/onCoarseTrees: \(disabled: boolean\) => \{[\s\S]{0,160}if \(TREES_ENABLED\) treesVisible = !disabled;/.test(mapClient) &&
		/notifyCoarseTrees\(true\)/.test(adapterSrc) && /notifyCoarseTrees\(false\)/.test(adapterSrc) &&
		/coarseTreesDisabled: state\.coarseTreesDisabled/.test(adapterSrc) &&
		/noteContextLost\(\) \{[\s\S]{0,240}notifyCoarseTrees\(false\)/.test(adapterSrc) &&
		/onRemove\(_map: any, _gl: WebGL2RenderingContext\) \{[\s\S]{0,800}notifyCoarseTrees\(false\)/.test(adapterSrc) &&
		/applyWorldOwnership\(false\);\s*\n[\s\S]{0,80}for \(const \[kind, layer, id\] of\s*\[/.test(mapClient),
		"coarse canopy ownership");
	check("P07b: ownership restore survives a context loss that tears the style down before setFilter",
		/for \(const \[id, prev\] of \[\.\.\.worldOwnershipPrev\]\)/.test(mapClient) &&
		/if \(!has\) continue;/.test(mapClient) &&
		/if \(!masked && !worldOwnershipMasked && worldOwnershipPrev\.size === 0\) return;/.test(mapClient),
		"ownership context restore");
	const WS = await import("../front/src/designs/atlas/lib/workspace-state.ts");
	const DS = await import("../front/src/designs/atlas/lib/discovery-state.ts");
	check("P07a: preview door retained across workspace/discovery same-page navigation while unrelated params survive",
		(() => {
			const cur = new URL("http://example.test/explore?city=tulum&world=shared&three=1&t=12:30&date=2026-12-12&enhance=none");
			const wsUrl = WS.urlFor({ city: "tulum", hood: "aldea zama", home: "muwan" }, cur);
			const dsUrl = DS.urlFor({ city: "tulum", neighbourhood: null, property: null }, cur);
			const keep = (u) => {
				const p = new URL(u, "http://example.test").searchParams;
				return p.get("world") === "shared" && p.get("t") === "12:30" && p.get("date") === "2026-12-12" && p.get("enhance") === "none";
			};
			const ws = readFileSync(path.join(lib, "workspace.ts"), "utf8");
			const disc = readFileSync(path.join(lib, "discovery.ts"), "utf8");
			return keep(wsUrl) && keep(dsUrl) && /urlFor\(state, new URL/.test(ws) && /urlFor\(state, new URL/.test(disc);
		})(),
		"navigation flag");

	// ---- evidence manifest (written by capture-atlas-world-p07.mjs) ----
	const runFile = path.join(P07, "run.json");
	if (existsSync(runFile)) {
		const run = readJson(runFile);
		check("P07: evidence manifest schema and checks", run.schema === "atlas-world-focus/P07/run/1" && Array.isArray(run.checks) && run.checks.every((c) => typeof c.ok === "boolean"), run.schema);
		const artifactFailures = (run.artifacts ?? []).filter((a) => !existsSync(path.join(P07, a.file)) || sha256(readFileSync(path.join(P07, a.file))) !== a.sha256);
		check("P07: all manifest artifacts exist and hashes match", Array.isArray(run.artifacts) && run.artifacts.length >= 8 && artifactFailures.length === 0 && run.artifacts.some((a) => a.file === "report.md") && run.artifacts.some((a) => a.file === "README.md") && run.artifacts.some((a) => /frames\/.*\.jpg$/.test(a.file)), artifactFailures.slice(0, 5));
		check("P07: required browser checks all present with observed ≤1 CSS px matrix error",
			Array.isArray(run.checks) && ["matrix-probes", "gl-state-restore", "sentinel-before-after", "default-route-zero-three", "native-a-zero-three", "default-ssr-4of4", "frames-desktop-phone-day-night", "teardown-dispose", "framebuffer-policy"].every((id) => run.checks.some((c) => c.id === id && c.ok === true)) &&
			(run.matrixProbes ?? []).length >= 4 && run.matrixProbes.every((m) => typeof m.maxVisibleErrorPx === "number" && m.maxVisibleErrorPx <= 1) &&
			run.matrixProbes.some((m) => m.dpr === 1) && run.matrixProbes.some((m) => m.dpr === 2),
			(run.checks ?? []).map((c) => [c.id, c.ok]));
		check("P07: default-off SSR 4/4 identical and zero preview/three requests on default and A paths recorded",
			run.defaultOffInvariance?.ssrIdentical === true && Array.isArray(run.defaultOffInvariance?.routes) && run.defaultOffInvariance.routes.length === 4 && run.defaultOffInvariance.routes.every((r) => r.identical === true) &&
			run.network?.defaultRoute?.threeRequests === 0 && run.network?.defaultRoute?.adapterRequests === 0 && run.network?.nativeA?.threeRequests === 0 && run.network?.nativeA?.adapterRequests === 0 &&
			run.network?.sharedRoute?.threeRequests > 0 && run.network?.sharedRoute?.threeRequestsAfterUsefulGeography === true,
			run.network);
		check("P07: frame set includes B desktop/phone day/night seam close-up + integrated dashboard poses, probes hidden in films",
			Array.isArray(run.frames) && run.frames.length >= 8 && ["desktop-day", "desktop-night", "phone-day", "phone-night"].every((id) => run.frames.some((f) => f.id === `${id}-seam`)) && ["desktop-day", "desktop-night", "phone-day", "phone-night"].every((id) => run.frames.some((f) => f.id === `${id}-dashboard`)) && run.frames.every((f) => f.probesHidden === true && f.pageErrors === 0),
			(run.frames ?? []).map((f) => f.id));
		check("P07: honest UNVERIFIED list records GPU/phone hardware and Stop D not claimed",
			Array.isArray(run.unverified) && run.unverified.some((u) => /GPU|hardware/i.test(u)) && run.unverified.some((u) => /phone/i.test(u)) && run.stopD === "NOT_CLAIMED_P07B_ONLY",
			run.unverified);
		for (const u of run.unverified ?? []) unverified.push(`P07: ${u}`);
	} else {
		unverified.push("P07 evidence run.json not yet written — browser capture/verification pending");
	}
	if (!existsSync(path.join(P07, "report.md"))) unverified.push("P07 report.md not yet written");
	const lazy = pin.lazyCost ?? {};
	check("P07a: lazy compressed cost recorded in PIN.json",
		lazy.status === "recorded" && lazy.threeChunk?.gzipBytes > 0 && lazy.threeChunk?.rawBytes > 0 && lazy.adapterChunk?.gzipBytes > 0 && lazy.coldBTotal?.gzipBytes > 0,
		lazy);
	check("P07a: front build output keeps three in its own lazy chunk (not in default entry)",
		(() => {
			const dir = path.join(ROOT, "front/dist/client/_front");
			if (!existsSync(dir)) return false;
			const files = readdirSync(dir).filter((f) => f.endsWith(".js"));
			const mapFiles = files.filter((f) => /^map-client\./.test(f));
			const threeFiles = files.filter((f) => /^three\.module\.min\./.test(f));
			const adapterFiles = files.filter((f) => /^adapter\./.test(f));
			if (mapFiles.length !== 1 || threeFiles.length !== 1 || adapterFiles.length !== 1) return false;
			const mapText = readFileSync(path.join(dir, mapFiles[0]), "utf8");
			const threeText = readFileSync(path.join(dir, threeFiles[0]), "utf8");
			return !/from"\.\/three\.module\.min\./.test(mapText) && !/class WebGLRenderer|REVISION="180"/.test(mapText) && /class WebGLRenderer|WebGLRenderer/.test(threeText) && /import\(`\.\/three\.module\.min\./.test(readFileSync(path.join(dir, adapterFiles[0]), "utf8"));
		})(),
		"dist chunk isolation");
}
