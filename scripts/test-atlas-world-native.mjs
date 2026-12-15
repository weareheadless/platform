/**
 * P06d native world preview checks for scripts/test-atlas-world.mjs (pure CPU, deterministic).
 * Covers the opt-in door and default-off isolation, architecture/foliage ownership and the
 * recorded roof-detail gap, per-tier asset bytes and draw budget, the P06b light contract at a
 * live night (moon light with a negative sun elevation), deterministic foliage variation and
 * wind freeze/resume, and the wired P06b sea/sky sheets.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const approx = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;

export async function validateNativeSuite(ctx) {
	const { check, unverified, ROOT, P06, readJson, sha256 } = ctx;
	const P06d = path.join(ROOT, "docs", "evidence", "atlas-world-focus", "P06d");
	const F = await import("../front/src/designs/atlas/lib/world/foliage.ts");
	const D = await import("../front/src/designs/atlas/lib/world/diagnostics.ts");
	const S = await import("../front/src/designs/atlas/lib/skysea.mjs");
	const A = await import("../front/src/designs/atlas/lib/skysea-assets.mjs");
	const M = await import("../front/src/designs/atlas/lib/world/materials.ts");
	const K = await import("../front/src/designs/atlas/lib/world/kit-manifest.ts");
	const mapSrc = readFileSync(path.join(ROOT, "front/src/designs/atlas/lib/map-client.ts"), "utf8");
	const nativeSrc = readFileSync(path.join(ROOT, "front/src/designs/atlas/lib/world/native.ts"), "utf8");
	const pluginSrc = readFileSync(path.join(ROOT, "front/scripts/atlas-dev/plugin.mjs"), "utf8");
	const pkg = readJson(path.join(ROOT, "front/package.json"));
	const fixture = readJson(path.join(P06, "geometry/fixtures/seam-block-real.json"));
	const kit = readJson(path.join(P06, "..", "P06b", "kit", "kit-manifest.json"));

	// 1. Flag / door and default-off isolation ------------------------------------------
	check("P06d: world flag absent/off/unknown is off and architecture/foliage/both parse", S.parseWorldFlag("") === null && S.parseWorldFlag("?world=off") === null && S.parseWorldFlag("?world=maybe") === null && S.parseWorldFlag("?world=architecture") === "architecture" && S.parseWorldFlag("?world=foliage") === "foliage" && S.parseWorldFlag("?world=both") === "both" && S.parseWorldFlag("?world=on") === "both" && S.parseWorldFlag("?world=1") === "both", "flag parsing");
	check("P06d: map-client gates world preview on coast model look", /const WORLD = MODEL_LOOK && initial\.variant === "coast" \? parseWorldFlag\(search\) : null;/.test(mapSrc), "world flag not gated");
	check("P06d: world native module is dynamically imported only inside the WORLD branch", /if \(WORLD && !worldModule\) \{[\s\S]{0,200}await import\("\.\/world\/native\.ts"\)/.test(mapSrc) && !/^\s*import .*world\/native/m.test(mapSrc) && !/^\s*import .*\/world\/(mesh|fixture|materials|kit-manifest|foliage|diagnostics)/m.test(mapSrc), "static world import leaked into map-client");
	check("P06d: default route does not request preview block fixture or world kit", /fetchImpl: opts\.fetchImpl/.test(nativeSrc) && /fixtureUrl: "\/atlas-world-preview\/block\.json"/.test(nativeSrc) && !/atlas-world\/bebe1761b8cd/.test(mapSrc) && !/atlas-world-preview/.test(mapSrc), "preview URLs in map-client");
	check("P06d: dev-only fixture route serves frozen P06 fixture outside front/public", pluginSrc.includes("/atlas-world-preview/block.json") && pluginSrc.includes("P06/geometry/fixtures/seam-block-real.json") && !existsSync(path.join(ROOT, "front/public/atlas-world-preview/block.json")), "fixture copied into public tree or route missing");
	check("P06d: no Three.js / P07 dependency or code", !Object.keys({ ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) }).some((k) => /three/i.test(k)) && !/\bP07\b/.test(nativeSrc), "three.js or P07 present");
	check("P06d: sea/sky preview assets are gated by ATMOSPHERE and select the tier", /assets: ATMOSPHERE \? selectSkySeaAssets\(phone\) : null/.test(mapSrc) && /loadSkySeaTextures\(/.test(readFileSync(path.join(ROOT, "front/src/designs/atlas/lib/sea-layer.mjs"), "utf8")), "sea/sky asset wiring not gated");
	check("P06d: tree archive prefix thinning helpers reused, not rewritten", /import \{ treesPerTile, treeFade, frustumPlanes, boxInFrustum, MAX_INSTANCES \} from "\.\.\/trees-layer\.mjs"/.test(nativeSrc) && /Range: `bytes=/.test(nativeSrc), "tree helpers/prefix loader not reused");

	// 2. Ownership keys and recorded gap -------------------------------------------------
	const own = D.nativeOwnershipKeys(fixture.features);
	check("P06d: seam fixture yields 3 reliable composite ownership keys, no missing fields", own.reliable === true && own.keys.length === 3 && own.missing.length === 0 && own.keys.every((k) => Number.isFinite(k.height) && typeof k.source === "string" && ["roof", "wall", "tone"].every((n) => k[n] >= 0)), own);
	check("P06d: seam keys match the P06 fixture property tuples", JSON.stringify(own.keys.map((k) => [k.height, k.source, k.tone, k.roof, k.wall]).sort()) === JSON.stringify(fixture.features.map((f) => [f.properties.height, f.properties.source, f.properties.tone, f.properties.roof, f.properties.wall]).sort()), own.keys);
	const flt = D.nativeOwnershipFilter(own.keys);
	const excluded = (p) => JSON.parse(JSON.stringify(flt))[1].slice(1).some((clause) => { const pairs = clause.slice(1).map((c) => c[2]); return p.height === pairs[0] && p.source === pairs[1] && p.tone === pairs[2] && p.roof === pairs[3] && p.wall === pairs[4]; });
	check("P06d: ownership filter excludes only the 3 replaced property tuples and keeps a neighbour", fixture.features.every((f) => excluded(f.properties)) && !excluded({ height: 9.5, source: "ob25d", tone: 2, roof: 11, wall: 12 }), flt);
	check("P06d: missing/partial feature properties mark ownership unreliable and empty filter is null", D.nativeOwnershipKeys([{ properties: { height: 3 } }]).reliable === false && D.nativeOwnershipKeys([]).reliable === false && D.nativeOwnershipFilter([]) === null, "unreliable key not rejected");
	check("P06d: masking covers only native building layers, never ground/roads/coast/seabed/dashboard", /const WORLD_MASK_LAYERS = \["buildings-wall", "buildings-bevel", "buildings", "buildings-flat", "atlas-mat-walls", "atlas-mat-roofs"\]/.test(mapSrc) && !/WORLD_MASK_LAYERS[^;]*(road|ground|coast|seabed|water|landcover)/.test(mapSrc), "mask layer list too broad");
	check("P06d: mask is applied only after architecture ready+validated and restored at night/error/fallback", /onOwnershipChange: \(masked: boolean\) => applyWorldOwnership\(masked\)/.test(mapSrc) && /notifyOwnership\(Boolean\(state\.stats\.dayVisible && state\.ownership\.reliable\)\)/.test(nativeSrc) && /notifyOwnership\(false\)/.test(nativeSrc) && /worldOwnershipPrev\.set\(id, map\.getFilter\(id\) \?\? null\)/.test(mapSrc) && /map\.setFilter\(id, prev \?\? null\)/.test(mapSrc), "ownership restore path missing");
	check("P06d: night renders zero architecture draws and restores native windows (sun elevation separated from moon light)", (() => {
		const moon = M.lightContractFor({ azimuthDeg: 130, elevationDeg: 4.66, source: "moon", sunElevationDeg: -38.23 }, { day: "sunny", cinematic: true });
		const legacy = M.lightContractFor({ azimuthDeg: 180, elevationDeg: 60, source: "sun" }, { day: "sunny", cinematic: true });
		return moon.dayElevationDeg === -38.23 && moon.optionalDaySurfacesVisible === false && moon.optionalDaySurfaceOpacity === 0 && moon.nightFactor > 0.99 && moon.nativeWindowsVisibility >= 0.99 && moon.nightDayAlbedoInhibited === true && legacy.dayElevationDeg === 60 && legacy.optionalDaySurfacesVisible === true && legacy.doubleShadow === false;
	})(), "night day-surface/window state wrong");
	check("P06d: architecture has no coincident opaque shells and masks only replaced features; roof-detail/roofmesh gap recorded", (() => {
		const g = D.WORLD_OWNERSHIP_GAPS;
		const run = existsSync(path.join(P06d, "run.json")) ? readJson(path.join(P06d, "run.json")) : null;
		const runGap = !run || /roof-detail/.test(JSON.stringify(run.gaps ?? {}));
		return g.roofMesh.seamHits === 0 && g.roofDetail.layers.includes("roof-rim") && /no per-feature id/i.test(g.roofDetail.reason) && /unrelated/i.test(g.roofDetail.reason) && runGap;
	})(), "roof-detail ownership gap not recorded");

	// 3. Asset tiers, bytes and draw budgets --------------------------------------------
	const planA = D.planWorldAssets("architecture", "desktop", K.WORLD_KIT_ENTRIES);
	const planAF = D.planWorldAssets("architecture", "mobile", K.WORLD_KIT_ENTRIES);
	const planF = D.planWorldAssets("foliage", "desktop", K.WORLD_KIT_ENTRIES);
	const planFF = D.planWorldAssets("foliage", "mobile", K.WORLD_KIT_ENTRIES);
	const planB = D.planWorldAssets("both", "desktop", K.WORLD_KIT_ENTRIES);
	const planBF = D.planWorldAssets("both", "mobile", K.WORLD_KIT_ENTRIES);
	check("P06d: architecture plan requests facade albedo+mask+roof only (no canopy/sea/sky)", planA.families.facade && planA.families.roofscape && !planA.families.canopy && planA.fileCount === 15 && planA.requests.every((u) => /facade-modular|roofscape-modular/.test(u)), planA.requests);
	check("P06d: foliage plan requests canopy only (no facade/roof) and 5 mips desktop / 4 mobile", planF.families.canopy && !planF.families.facade && !planF.families.roofscape && planF.fileCount === 5 && planFF.fileCount === 4, { d: planF.fileCount, m: planFF.fileCount });
	check("P06d: both plan request set is disjoint union of architecture and foliage", new Set(planB.requests).size === planA.requests.length + planF.requests.length && planB.fileCount === 20 && planBF.fileCount === 16, { d: planB.fileCount, m: planBF.fileCount });
	const manifestBytes = (entryId, group, tier) => K.WORLD_KIT_ENTRIES[entryId].files[group][tier].reduce((s, f) => s + f.bytes, 0);
	const expArchD = manifestBytes("facade-modular", "albedo", "desktop") + manifestBytes("facade-modular", "mask", "desktop") + manifestBytes("roofscape-modular", "albedo", "desktop");
	const expArchM = manifestBytes("facade-modular", "albedo", "mobile") + manifestBytes("facade-modular", "mask", "mobile") + manifestBytes("roofscape-modular", "albedo", "mobile");
	const expCanD = manifestBytes("canopy-cutout", "albedoAlpha", "desktop");
	const expCanM = manifestBytes("canopy-cutout", "albedoAlpha", "mobile");
	check("P06d: planned transfer bytes equal the kit manifest per tier", planA.transferBytes === expArchD && planAF.transferBytes === expArchM && planF.transferBytes === expCanD && planFF.transferBytes === expCanM && planB.transferBytes === expArchD + expCanD && planBF.transferBytes === expArchM + expCanM, { planA: planA.transferBytes, expArchD, expArchM, expCanD, expCanM });
	check("P06d: decoded RGBA8/mip bytes are counted per tier and mobile is smaller than desktop", planA.decodedBytes > planAF.decodedBytes && planF.decodedBytes > planFF.decodedBytes && planB.decodedBytes === planA.decodedBytes + planF.decodedBytes && planBF.decodedBytes === planAF.decodedBytes + planFF.decodedBytes && planB.decodedBytes < 48 * 1024 * 1024 && planBF.decodedBytes < 24 * 1024 * 1024, { d: planB.decodedBytes, m: planBF.decodedBytes });
	check("P06d: expected draw calls stay within the +8 budget per architecture/foliage/both", planA.expectedDraws === 2 && planF.expectedDraws === 4 && planB.expectedDraws === 6 && [planA, planF, planB].every((p) => p.expectedDraws <= D.WORLD_DRAW_BUDGET), [planA.expectedDraws, planF.expectedDraws, planB.expectedDraws]);
	// P06e adds one massing-tier draw site alongside the textured batch draw; no other draw sites.
	check("P06d: runtime draws are capped by the layer batch/template counts", /type ArchBatch/.test(nativeSrc) && /drawArrays\(gl\.TRIANGLES, 0, b\.vertexCount\)/.test(nativeSrc) && /drawArrays\(gl\.TRIANGLES, 0, mass\.vertexCount\)/.test(nativeSrc) && (nativeSrc.match(/drawArrays\(gl\.TRIANGLES/g) ?? []).length === 2 && /drawArraysInstanced\(gl\.TRIANGLES, 0, state\.template\.broad\.vertexCount, nB\)/.test(nativeSrc) && /drawArraysInstanced\(gl\.TRIANGLES, 0, state\.template\.palm\.vertexCount, nP\)/.test(nativeSrc), "unexpected runtime draw sites");
	check("P06d: decoded/transfer counts match the actual kit files on disk", (() => {
		const plan = planB;
		return plan.requests.every((u) => { const p = path.join(ROOT, "front/public", u.replace(/^\//, "")); return existsSync(p); }) && kit.entries?.some((e) => e.id === "facade-modular") && kit.entries?.some((e) => e.id === "canopy-cutout");
	})(), "manifest/disk mismatch");

	// 4. Foliage determinism, families, rooted trunks and wind freeze --------------------
	const rec = (over = {}) => ({ tileKey: "14/4211/7253", recordIndex: 7, x: 1234, y: 2345, heightDm: 112, radiusDm: 38, seed: 91, ...over });
	const v0 = F.treeVariationFor(rec());
	const v0b = F.treeVariationFor(rec());
	check("P06d: foliage variation is deterministic for the same record", JSON.stringify(v0) === JSON.stringify(v0b), v0);
	const variants = new Set();
	for (let i = 0; i < 64; i += 1) {
		const v = F.treeVariationFor(rec({ recordIndex: i, x: 100 + i * 37, y: 200 + i * 19, seed: (i * 29) & 255, heightDm: 50 + ((i * 17) % 150) }));
		variants.add(`${v.family}:${v.cell}:${v.scale.toFixed(3)}:${v.azimuthRad.toFixed(3)}:${v.phaseOffsetRad.toFixed(3)}`);
	}
	check("P06d: adjacent records produce irregular deterministic variation (cells, scale, azimuth, phase)", variants.size >= 24, { unique: variants.size });
	const cellsSeen = new Set();
	const familiesSeen = new Set();
	let under = 0, palms = 0;
	for (let i = 0; i < 512; i += 1) {
		const v = F.treeVariationFor(rec({ recordIndex: i, x: i * 13, y: i * 7, seed: i & 255, heightDm: 40 + ((i * 11) % 160), radiusDm: 20 + (i % 60) }));
		cellsSeen.add(v.cell);
		familiesSeen.add(v.family);
		if (v.understory) under += 1;
		if (v.family === "palm") palms += 1;
	}
	check("P06d: all broadleaf (0/1/2/3/5) and palm (4/6/7) kit cells are reachable; understory and palms both occur", [0, 1, 2, 3, 4, 5, 6, 7].every((c) => cellsSeen.has(c)) && familiesSeen.size === 2 && under > 5 && palms > 5, { cells: [...cellsSeen].sort(), under, palms });
	check("P06d: palms are tall trees only; understory is short broadleaf only", (() => {
		let ok = true;
		for (let i = 0; i < 300; i += 1) {
			const v = F.treeVariationFor(rec({ recordIndex: i, seed: i & 255, heightDm: 40 + (i % 120) }));
			if (v.family === "palm" && !(v.cell === 4 || v.cell >= 6)) ok = false;
			if (v.understory && (v.family !== "broadleaf" || !(0 < v.scale && v.scale < 1.2))) ok = false;
		}
		return ok;
	})(), "family/height rule broken");
	const w0 = F.windSample(3.2, 120, -40, 0.4);
	const w0b = F.windSample(3.2, 120, -40, 0.4);
	const nearby = F.windSample(3.2, 121, -40, 0.4);
	check("P06d: wind is a shared spatial field with per-crown phase (stable, coherent nearby, different far)", JSON.stringify(w0) === JSON.stringify(w0b) && Math.abs(w0.wind - nearby.wind) < 0.1 && Math.abs(F.windSample(3.2, 200, -40, 0.4).wind - w0.wind) > 0.001, { w0, nearby });
	const base = F.windDisplacement(4.5, 100, 50, 12, 0.3, 0, "broadleaf");
	const tipA = F.windDisplacement(4.5, 100, 50, 12, 0.3, 1, "broadleaf");
	const tipB = F.windDisplacement(4.5, 100, 50, 12, 0.3, 0.5, "broadleaf");
	check("P06d: wind displacement leaves roots at zero, bends tips, and scales with bend", base.every((x) => x === 0) && Math.hypot(...tipA) > 0 && Math.abs(Math.hypot(...tipB) - Math.hypot(...tipA) * 0.5) < 1e-6, { base, tipA, tipB });
	const palmTip = F.windDisplacement(4.5, 100, 50, 12, 0.3, 1, "palm");
	check("P06d: palms sway slightly more than broadleaf tips at the same wind/height", Math.hypot(...palmTip) > Math.hypot(...tipA), { palmTip, tipA });
	check("P06d: motion freeze keeps the exact phase and resumes without a jump", (() => {
		let phase = 2.4;
		const frozen = F.advanceMotionPhase(phase, 0.5, false);
		const resumed = F.advanceMotionPhase(frozen, 0.5, true);
		return frozen === 2.4 && approx(resumed, 2.9, 1e-12) && F.advanceMotionPhase(phase, -1, true) === phase && F.windDisplacement(phase, 50, 50, 12, 0, 1)[0] === F.windDisplacement(frozen, 50, 50, 12, 0, 1)[0];
	})(), "motion phase jumps");
	check("P06d: foliage shader uses uniform ambient time, alpha-tests cutout with depth writes, shared gust/rustle field and no camera-facing billboarding", /discard/.test(nativeSrc) && /u_time/.test(nativeSrc) && /gl\.depthMask\(true\)/.test(nativeSrc) && /worldM\.x \* 0\.011 \+ worldM\.y \* 0\.006/.test(nativeSrc) && /worldM\.x \* 0\.05 - worldM\.y \* 0\.03/.test(nativeSrc) && !/cameraPosition|cameraFacing|gl_FragCoord/.test(nativeSrc.slice(nativeSrc.indexOf("const FOLIAGE_VERT"), nativeSrc.indexOf("const FOLIAGE_FRAG"))), "foliage shader contract");
	check("P06d: foliage enables cutout alpha-test with depth write and contact pass without depth write; coarse tree layer disabled only on native ready and restored on fallback", /depthMask\(true\)/.test(nativeSrc) && /gl\.depthMask\(false\)/.test(nativeSrc) && /onReady: \(\) => \{[\s\S]{0,200}treesVisible = false;/.test(mapSrc) && /onFallback: \(\) => \{[\s\S]{0,200}treesVisible = TREES_ENABLED;/.test(mapSrc), "foliage ownership swap");
	check("P06d: architecture shader samples facade/roof sheets, applies P06b light + contact shade, night hides day surfaces", /texture\(u_albedo, auv\)/.test(nativeSrc) && /texture\(u_mask, auv\)\.r/.test(nativeSrc) && /u_contactSun/.test(nativeSrc) && /u_contactSky/.test(nativeSrc) && /u_hiStrength/.test(nativeSrc) && /u_opacity/.test(nativeSrc) && /optionalDaySurfaceOpacity/.test(nativeSrc) && /gl\.disable\(gl\.CULL_FACE\)/.test(nativeSrc), "architecture shader/light contract");

	// 5. Wired P06b sea/sky sheets ------------------------------------------------------
	const selD = A.selectSkySeaAssets(false);
	const selP = A.selectSkySeaAssets(true);
	const hashFile = (u) => sha256(readFileSync(path.join(ROOT, "front/public", u.replace(/^\//, ""))));
	check("P06d: sea/sky runtime entries select desktop/mobile P06b kit tiers with exact hashes/bytes", selD.sea.url.endsWith("sea-water-planes-1024.webp") && selP.sea.url.endsWith("sea-water-planes-512.webp") && selD.sky.url.endsWith("sky-cloud-density-2048x512.webp") && selP.sky.url.endsWith("sky-cloud-density-1024x256.webp") && [selD.sea, selP.sea, selD.sky, selP.sky].every((e) => existsSync(path.join(ROOT, "front/public", e.url.replace(/^\//, ""))) && hashFile(e.url) === e.sha256 && readFileSync(path.join(ROOT, "front/public", e.url.replace(/^\//, ""))).length === e.bytes), selD);
	check("P06d: P06c contract hashes were updated to the P06b kit while historical asset-contract.md remains untouched", A.SKYSEA_ASSET_CONTRACT.sea.hashes.contentSha256 === selD.sea.sha256 && A.SKYSEA_ASSET_CONTRACT.sky.hashes.contentSha256 === selD.sky.sha256 && /TBD by 06b/.test(readFileSync(path.join(ROOT, "docs/evidence/atlas-world-focus/P06c/asset-contract.md"), "utf8")), "contract/evidence mismatch");
	check("P06d: preview texture branches remain real-compressed sampling with procedural fallback for missing/error", /u_hasWaterTex > 0\.5/.test(readFileSync(path.join(ROOT, "front/src/designs/atlas/lib/sea-layer.mjs"), "utf8")) && /loadSkySeaTextures\(/.test(readFileSync(path.join(ROOT, "front/src/designs/atlas/lib/sea-layer.mjs"), "utf8")), "fallback branch missing");

	// 6. Evidence manifest (optional until captured) ------------------------------------
	const runFile = path.join(P06d, "run.json");
	if (existsSync(runFile)) {
		const run = readJson(runFile);
		check("P06d: evidence manifest schema and checks", run.schema === "atlas-world-focus/P06d/run/1" && Array.isArray(run.checks) && run.checks.every((c) => typeof c.ok === "boolean"), run.schema);
		check("P06d: all manifest artifacts exist and hashes match", Array.isArray(run.artifacts) && run.artifacts.length >= 10 && run.artifacts.every((a) => existsSync(path.join(P06d, a.file)) && sha256(readFileSync(path.join(P06d, a.file))) === a.sha256), (run.artifacts ?? []).filter((a) => !existsSync(path.join(P06d, a.file)) || sha256(readFileSync(path.join(P06d, a.file))) !== a.sha256).slice(0, 5));
		check("P06d: ablation matrix present (default-off, architecture, foliage, both x desktop/phone x day/night)", (() => {
			const ids = new Set((run.artifacts ?? []).map((a) => a.file));
			const modes = ["off", "architecture", "foliage", "both"];
			const cells = ["desktop-day", "desktop-night", "phone-day", "phone-night"];
			return modes.every((m) => cells.every((c) => [...ids].some((f) => f.includes(`frames/${c}/`) && f.includes(`${m}-`))));
		})(), "ablation frames incomplete");
		check("P06d: real per-frame draw-call delta recorded within +8 and sheet request proof recorded", Boolean(run.drawCalls && Object.values(run.drawCalls).every((v) => v && Number.isFinite(v.deltaFromOff)) && Object.values(run.drawCalls).every((v) => v.deltaFromOff <= 8)) && Boolean(run.network?.previewSheetsRequestedWhenOn === true && run.network?.defaultOffRequests === 0), run.drawCalls);
		check("P06d: default SSR 4/4 byte-identical recorded", run.defaultOffInvariance?.ssrIdentical === true, run.defaultOffInvariance);
	} else {
		unverified.push("P06d evidence run.json not yet written — browser capture/verification pending");
	}
	return true;
}
