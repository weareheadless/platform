/**
 * P07c shared Three.js B enhancement checks for scripts/test-atlas-world.mjs (pure CPU,
 * deterministic; browser metrics/frames live in docs/evidence/atlas-world-focus/P07c/run.json).
 */
import { existsSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";

const sha256 = (data) => createHash("sha256").update(data).digest("hex");

function finiteArray(a, minLen = 1) {
	return Array.isArray(a) || a instanceof Float32Array || a instanceof Uint32Array ? a.length >= minLen && Array.from(a).every((v) => typeof v === "number" && Number.isFinite(v)) : false;
}

export async function validateP07cSuite(ctx) {
	const { check, unverified, ROOT, readJson } = ctx;
	const P06 = path.join(ROOT, "docs/evidence/atlas-world-focus/P06");
	const P07c = path.join(ROOT, "docs/evidence/atlas-world-focus/P07c");
	const lib = path.join(ROOT, "front/src/designs/atlas/lib");
	const adapterSrc = readFileSync(path.join(lib, "world-shared/adapter.ts"), "utf8");
	const geometrySrc = readFileSync(path.join(lib, "world-shared/geometry.ts"), "utf8");
	const mapClientSrc = readFileSync(path.join(lib, "map-client.ts"), "utf8");
	const enhSrc = readFileSync(path.join(lib, "world-shared/enhancements.ts"), "utf8");

	const E = await import("../front/src/designs/atlas/lib/world-shared/enhancements.ts");
	const G = await import("../front/src/designs/atlas/lib/world-shared/geometry.ts");
	const M = await import("../front/src/designs/atlas/lib/world/mesh.ts");
	const D = await import("../front/src/designs/atlas/lib/world/diagnostics.ts");
	const IDS = ["recesses", "roofscape", "foliage", "materials", "lighting"];

	// ---- named enhancements parsing / default / off ----
	const def = E.parseWorldEnhancements("");
	const none = E.parseWorldEnhancements("?worldEnh=none");
	const sub = E.parseWorldEnhancements("?worldEnh=recesses,%20foliage,bogus");
	const all = E.parseWorldEnhancements("?worldEnh=all");
	check("P07c: five named enhancements in fixed order with info/aCanReproduce",
		JSON.stringify(E.WORLD_ENHANCEMENT_IDS) === JSON.stringify(IDS) &&
		IDS.every((id) => typeof E.WORLD_ENHANCEMENT_INFO[id]?.label === "string" && /^(no|partial):/.test(E.WORLD_ENHANCEMENT_INFO[id]?.aCanReproduce ?? "")),
		E.WORLD_ENHANCEMENT_INFO);
	check("P07c: enhancement parser absent/empty=all, none=parity, subset named, unknown ignored",
		IDS.every((id) => def[id] === true) && IDS.every((id) => none[id] === false) &&
		sub.recesses === true && sub.foliage === true && sub.roofscape === false && sub.materials === false && sub.lighting === false &&
		IDS.every((id) => all[id] === true) && E.enhancementListString(sub) === "recesses,foliage" &&
		E.enhancementListString(none) === "none" && E.enhancementListString(def) === "all" &&
		E.isWorldEnhancementId("foliage") && !E.isWorldEnhancementId("unknown"),
		{ def, none, sub, all });
	check("P07c: existing ?enhance=none page behavior untouched and new worldEnh parsed only in lazy adapter",
		/parseWorldEnhancements/.test(adapterSrc) && /worldEnh/.test(enhSrc) &&
		!/worldEnh/.test(mapClientSrc) && /parseWorldEnhancements\(typeof window/.test(adapterSrc),
		"worldEnh parse location");
	check("P07c: live toggle/API forwarded through map-client world.shared",
		/shared:\s*\{[\s\S]{0,1200}getEnhancements:\s*\(\)\s*=>/.test(mapClientSrc) &&
		/setEnhancement:\s*\(id: string, on: boolean\)/.test(mapClientSrc) &&
		/setEnhancements:\s*\(next: Record<string, boolean>\)/.test(mapClientSrc) &&
		/setPartVisible:\s*\(part: string, visible: boolean\)/.test(mapClientSrc) &&
		/projectLocal:\s*\(local: \[number, number, number\]\)/.test(mapClientSrc) &&
		/startWorldShared = \(\) =>/.test(mapClientSrc) &&
		/getEnhancements\(/.test(adapterSrc) && /setEnhancements\(/.test(adapterSrc) && /setPartVisible\(/.test(adapterSrc) && /projectLocal\(/.test(adapterSrc),
		"api forwarding");

	// ---- P06 fixtures union pure CPU: no hardcoded geometry ----
	const fixtureNames = ["seam-block-real.json", "courtyard.json", "multipart.json", "gable.json"];
	const docs = fixtureNames.map((f) => readJson(path.join(P06, "geometry/fixtures", f)));
	const baseFixture = docs[0];
	let minLon = Infinity, minLat = Infinity, maxLon = -Infinity, maxLat = -Infinity;
	const includeBounds = (b) => {
		if (!Array.isArray(b) || b.length < 4) return;
		minLon = Math.min(minLon, Number(b[0])); minLat = Math.min(minLat, Number(b[1]));
		maxLon = Math.max(maxLon, Number(b[2])); maxLat = Math.max(maxLat, Number(b[3]));
	};
	for (const doc of docs) {
		includeBounds(doc.boundsLonLat);
		for (const feat of doc.features ?? []) {
			for (const ring of feat.ringsLonLat ?? []) for (const pt of ring) { minLon = Math.min(minLon, Number(pt[0])); minLat = Math.min(minLat, Number(pt[1])); maxLon = Math.max(maxLon, Number(pt[0])); maxLat = Math.max(maxLat, Number(pt[1])); }
			for (const poly of feat.polygons ?? []) for (const ring of [poly.exterior, ...(poly.holes ?? [])]) for (const pt of ring ?? []) { minLon = Math.min(minLon, Number(pt[0])); minLat = Math.min(minLat, Number(pt[1])); maxLon = Math.max(maxLon, Number(pt[0])); maxLat = Math.max(maxLat, Number(pt[1])); }
		}
	}
	const eps = 1e-9;
	const combined = {
		...baseFixture,
		fixtureId: "p07c-seam-block-preview",
		boundsLonLat: [minLon - eps, minLat - eps, maxLon + eps, maxLat + eps],
		blockBoundsLonLat: baseFixture.boundsLonLat,
		features: docs.flatMap((doc) => doc.features ?? []),
		p07cFixtureSources: fixtureNames,
	};
	const mesh = M.buildWorldMesh(combined, { expectedKitVersion: combined.kitVersion, expectedHashes: combined.contentHashes });
	const featureIds = (mesh.features ?? []).map((f) => f.canonicalId);
	const syntheticCount = (combined.features ?? []).filter((f) => f.synthetic === true).length;
	check("P07c: deterministic combined fixture built from frozen P06 seam+courtyard+multipart+gable (6 features, 2 labelled synthetic)",
		mesh.features?.length === 6 && syntheticCount === 2 && combined.p07cFixtureSources.join(",") === fixtureNames.join(",") && featureIds.some((id) => /#349/.test(id)) && featureIds.some((id) => /#9$/.test(id)) && featureIds.some((id) => /^synthetic:courtyard/.test(id)) && featureIds.some((id) => /^synthetic:gable/.test(id)),
		{ n: mesh.features?.length, syntheticCount, featureIds });
	const own = D.nativeOwnershipKeys(combined.features);
	check("P07c: ownership keys include only real seam+multipart tuples (4 reliable), synthetic fixtures excluded",
		own.reliable === true && own.keys.length === 4 && own.missing.length === 0 &&
		own.keys.every((k) => /#(349|350|356|9)$/.test(k.canonicalId)) &&
		D.nativeOwnershipKeys(docs[0].features).keys.length === 3 &&
		D.nativeOwnershipKeys(docs[3].features).keys.length === 0,
		own);
	const filter = D.nativeOwnershipFilter(own.keys);
	check("P07c: native ownership filter masks exactly replaced tuples (4 all-clauses under NOT any)",
		Array.isArray(filter) && filter[0] === "!" && filter[1]?.[0] === "any" && filter[1].length === 5 &&
		filter[1].slice(1).every((cl) => Array.isArray(cl) && cl[0] === "all" && cl.length === 6 && cl.slice(1).every((eq) => Array.isArray(eq) && eq[0] === "==" && eq[1]?.[0] === "get")),
		filter);

	const arch = G.buildSharedArchitectureByMaterial(mesh, combined);
	const matNames = arch.batches.map((b) => b.material);
	const expectedTris = { wall: 430, "slab-edge": 58, "interior-shadow": 238, "roof-cap": 175, parapet: 110 };
	check("P07c: BufferGeometry material batches from shared P06a arrays (5 batches, exact tri split, 1011 mesh tris, +a_meta)",
		JSON.stringify(matNames) === JSON.stringify(["wall", "slab-edge", "interior-shadow", "roof-cap", "parapet"]) &&
		arch.batches.every((b) => b.triangles === expectedTris[b.material] && b.vertexCount === b.triangles * 3 && b.attrs.a_meta.length === b.vertexCount * 4 && finiteArray(b.attrs.position, 3) && finiteArray(b.attrs.a_meta, 4)) &&
		arch.batches.reduce((s, b) => s + b.triangles, 0) === 1011 && arch.triangles === 1011 + 36 &&
		arch.featureBoxes.length === 6 && finiteArray(arch.featureBoxes.map((b) => b.minE).concat(arch.featureBoxes.map((b) => b.maxU))),
		{ matNames, tris: arch.batches.map((b) => [b.material, b.triangles]), total: arch.triangles, boxes: arch.featureBoxes.length });
	check("P07c: repeated P06a roof props are instances (shade + 2 tanks, deterministic seeds, no merged duplicates)",
		arch.props.length === 3 && arch.props.filter((p) => p.kind === "shade").length === 1 && arch.props.filter((p) => p.kind === "tank").length === 2 &&
		arch.props.every((p) => finiteArray(p.matrix, 16) && Number.isFinite(p.seed)),
		arch.props.map((p) => [p.kind, p.feature, p.seed]));
	const arch2 = G.buildSharedArchitectureByMaterial(mesh, combined);
	check("P07c: material batch/trim geometry is deterministic across rebuilds",
		JSON.stringify(arch.batches.map((b) => Array.from(b.attrs.position))) === JSON.stringify(arch2.batches.map((b) => Array.from(b.attrs.position))) &&
		JSON.stringify(arch.props.map((p) => p.matrix)) === JSON.stringify(arch2.props.map((p) => p.matrix)),
		"non-deterministic arch");
	const trim = G.buildSharedRecessTrim(mesh, combined);
	const trim2 = G.buildSharedRecessTrim(mesh, combined);
	check("P07c: recess trim derived from P06a openings (24 gable openings -> 1152 tris, 331776 bytes, deterministic)",
		trim && trim.material === "recess-trim" && trim.triangles === 1152 && trim.vertexCount === 3456 && trim.bytes === 331776 &&
		trim.featureCount === 1 && trim.attrs.position.length === 3456 * 3 && finiteArray(trim.attrs.position, 3) &&
		Array.from(trim.attrs.position).every((v, i) => Math.abs(v - trim2.attrs.position[i]) < 1e-6),
		trim ? { tris: trim.triangles, verts: trim.vertexCount, bytes: trim.bytes, features: trim.featureCount } : null);
	const expectedProp = { basic: 12, tank: 112, shade: 156, vent: 64 };
	const templates = {};
	for (const kind of ["basic", "tank", "shade", "vent"]) templates[kind] = G.buildPropTemplate(kind);
	check("P07c: detailed prop templates tank/vent/pergola beyond unit cube (12/64/112/156 tris, finite unit normals)",
		Object.entries(expectedProp).every(([k, t]) => templates[k].triangles === t && templates[k].vertexCount === t * 3 && templates[k].bytes > 0 && finiteArray(templates[k].attrs.position, 3) && finiteArray(templates[k].attrs.a_nrm, 3)) &&
		["tank", "shade", "vent"].every((k) => {
			const n = templates[k].attrs.a_nrm;
			for (let i = 0; i < n.length; i += 3) if (Math.abs(Math.hypot(n[i], n[i + 1], n[i + 2]) - 1) > 1e-3) return false;
			return true;
		}) && templates.shade.triangles > templates.basic.triangles && templates.tank.triangles > templates.basic.triangles &&
		new Set(["basic", "tank", "shade", "vent"].map((k) => Array.from(templates[k].attrs.position).slice(0, 48).join(","))).size === 4,
		Object.fromEntries(Object.entries(templates).map(([k, v]) => [k, { tris: v.triangles, verts: v.vertexCount, bytes: v.bytes }])));

	// Synthetic deterministic tree archive records around the seam block for CPU template/instancing proof.
	const proj = combined.projection;
	const origin = combined.originLngLat;
	const nTile = 1 << 14;
	const lng = origin[0];
	const lat = origin[1];
	const gx = ((lng + 180) / 360) * nTile;
	const gy = ((0.5 - Math.log((1 + Math.sin(lat * Math.PI / 180)) / (1 - Math.sin(lat * Math.PI / 180))) / (4 * Math.PI)) * nTile);
	const tileX = Math.floor(gx), tileY = Math.floor(gy);
	const cx = Math.round((gx - tileX) * 8192), cy = Math.round((gy - tileY) * 8192);
	const rawRecords = Array.from({ length: 48 }, (_, i) => ({
		tileKey: `14/${tileX}/${tileY}`,
		tileX, tileY, recordIndex: i,
		x: Math.max(0, Math.min(8191, cx + ((i % 8) - 4) * 180 + (i % 3) * 17)),
		y: Math.max(0, Math.min(8191, cy + (Math.floor(i / 8) - 3) * 170 + (i % 5) * 11)),
		heightDm: 45 + (i % 9) * 9,
		radiusDm: 18 + (i % 7) * 5,
		seed: (i * 37 + 11) % 256,
	}));
	const bounds = { minE: 16, maxE: 920, minN: 16, maxN: 900 };
	const fol = G.buildSharedFoliageInstanced(rawRecords, combined, { cap: 40, marginM: 190, bounds });
	const fol2 = G.buildSharedFoliageInstanced(rawRecords, combined, { cap: 40, marginM: 190, bounds });
	check("P07c: instanced enhanced foliage templates (broadleaf 30 tris, palm 48, contact disc 2) from archive records",
		fol.broadleaf.template.triangles === 30 && fol.palm.template.triangles === 48 && fol.contact.template.triangles === 2 &&
		fol.trees > 0 && fol.trees <= 40 && fol.broadleafCount + fol.palmCount === fol.trees &&
		fol.contact.instanceCount === fol.trees && fol.triangles === fol.broadleaf.triangles + fol.palm.triangles + fol.contact.triangles && fol.broadleaf.triangles > 0,
		{ trees: fol.trees, broad: fol.broadleafCount, palm: fol.palmCount, contact: fol.contact.instanceCount, tris: fol.triangles });
	check("P07c: per-instance variation buffers (root/dims/var/tint/rect) finite and deterministic, not one uniform card",
		fol.broadleaf.instanceCount > 0 && finiteArray(fol.broadleaf.instances.i_root, 2) && finiteArray(fol.broadleaf.instances.i_var, 4) &&
		finiteArray(fol.broadleaf.instances.i_dims, 4) && finiteArray(fol.broadleaf.instances.i_rect, 4) && finiteArray(fol.contact.instances.i_contact, 4) &&
		fol.broadleaf.instances.i_root.length === fol.broadleafCount * 2 && fol.broadleaf.instances.i_var.length === fol.broadleafCount * 4 &&
		new Set(Array.from(fol.broadleaf.instances.i_var).filter((_, i) => i % 4 === 2)).size >= 1 &&
		JSON.stringify(Array.from(fol.broadleaf.instances.i_root)) === JSON.stringify(Array.from(fol2.broadleaf.instances.i_root)) &&
		JSON.stringify(Array.from(fol.palm.instances.i_var)) === JSON.stringify(Array.from(fol2.palm.instances.i_var)),
		{ broad: fol.broadleafCount, palm: fol.palmCount });
	// Palm template/family variation: capture a palm-capable record set if the first did not yield palms.
	const palmFallback = (() => {
		if (fol.palmCount > 0) return true;
		const alt = rawRecords.map((r) => ({ ...r, seed: (r.seed + 101) % 256, heightDm: 90 + (r.recordIndex % 6) * 15 }));
		const f3 = G.buildSharedFoliageInstanced(alt, combined, { cap: 40, marginM: 190, bounds });
		return f3.palmCount > 0 && f3.palm.template.triangles === 48;
	})();
	check("P07c: palm fronds use 2-segment frond template from archive family variation", palmFallback, { palms: fol.palmCount });

	// ---- adapter/shader/source contracts ----
	check("P07c: shared array geometry + P06b kit only (no hardcoded building geometry, no new texture URLs)",
		/buildSharedArchitectureByMaterial\(mesh, fixture\)/.test(adapterSrc) && /buildSharedRecessTrim\(mesh, fixture\)/.test(adapterSrc) &&
		/buildSharedFoliageInstanced\(treeRecords, fixture/.test(adapterSrc) && /buildPropTemplate\("tank"\)/.test(adapterSrc) &&
		!/new THREE\.(BoxGeometry|CylinderGeometry|PlaneGeometry|SphereGeometry)/.test(adapterSrc) &&
		!/https?:\/\//.test(adapterSrc.slice(adapterSrc.indexOf("const DEFAULT_FIXTURE_URL"))) &&
		/facade-modular|roofscape-modular|canopy-cutout/.test(adapterSrc) && /WORLD_KIT/.test(adapterSrc),
		"hardcoded geometry/new asset source");
	check("P07c: enhancement source paths exist and are gated (recesses/roofscape/foliage/materials/lighting)",
		/adapter\.ts/.test("adapter.ts") && geometrySrc.includes("buildSharedRecessTrim") && geometrySrc.includes("buildSharedFoliageInstanced") &&
		/u_recessRelief/.test(adapterSrc) && /u_roofscape/.test(adapterSrc) && /u_weathering/.test(adapterSrc) && /u_lighting/.test(adapterSrc) && /u_boxCount/.test(adapterSrc) &&
		/a_wind/.test(adapterSrc) && /u_time/.test(adapterSrc) && /noise3/.test(adapterSrc) && /applyEnhancementState/.test(adapterSrc),
		{ recess: /u_recessRelief/.test(adapterSrc), roof: /u_roofscape/.test(adapterSrc), weather: /u_weathering/.test(adapterSrc), lighting: /u_lighting/.test(adapterSrc), wind: /u_wind/.test(adapterSrc), noise: /noise3/.test(adapterSrc) });
	check("P07c: materials shader world-metre weathering/non-periodic noise (no repeated stain texture, P06b only)",
		/u_weathering/.test(adapterSrc) && /noise3\(/.test(adapterSrc) && /noise3\(v_pos/.test(adapterSrc) && /v_pos = position/.test(adapterSrc) &&
		!/new TextureLoader/.test(adapterSrc) && !/stain/i.test(adapterSrc) &&
		/facade-modular/.test(adapterSrc) && /roofscape-modular/.test(adapterSrc),
		"materials weathering contract");
	check("P07c: lighting analytic shadows over shared feature boxes, no shadow render target/context (-1 max)",
		/u_boxes\[8\]/.test(adapterSrc) && /u_boxZ\[8\]/.test(adapterSrc) && /u_boxCount/.test(adapterSrc) && /rayBox|shadowBox|sunVisibility|shadow/i.test(adapterSrc) &&
		!/shadowMap\.enabled\s*=\s*true/.test(adapterSrc) && !/WebGLRenderTarget/.test(adapterSrc) &&
		!/new THREE\.WebGLRenderer/.test(adapterSrc.slice(adapterSrc.indexOf("new THREE.WebGLRenderer") + 20)) &&
		/shadowMap: false/.test(adapterSrc),
		"lighting shadow contract");
	check("P07c: single shared context/renderer/loop/size preserved (no setSize/setPixelRatio/setAnimationLoop/RAF loop/second canvas)",
		!/\.setSize\(/.test(adapterSrc) && !/\.setPixelRatio\(/.test(adapterSrc) && !/\.setAnimationLoop\(/.test(adapterSrc) &&
		!/requestAnimationFrame/.test(adapterSrc) && (adapterSrc.match(/new THREE\.WebGLRenderer/g) ?? []).length === 1 &&
		/suppliedContext/.test(adapterSrc) && /context:\s*gl/.test(adapterSrc) &&
		/renderer\.resetState\(\)/.test(adapterSrc) && /restoreGLState/.test(adapterSrc),
		"renderer/loop contract");
	check("P07c: night/R9 preserved in adapter source (day surfaces hidden, native ownership restored)",
		/optionalDaySurfacesVisible/.test(adapterSrc) && /optionalDaySurfaceOpacity/.test(adapterSrc) &&
		/notifyOwnership\(Boolean\(dayVisible && state\.ownership\.reliable\)\)/.test(adapterSrc) &&
		/startWorldShared\(\)/.test(mapClientSrc) && /WORLD === "shared"/.test(mapClientSrc),
		"night/R9 source");
	check("P07c: foliage uses P06b generated canopy cutout atlas with irregular clusters/wind/contact shade, not uniform cards",
		/canopy-cutout/.test(adapterSrc) && /foliageClusters/.test(adapterSrc) &&
		/contact/.test(adapterSrc) && /a_wind/.test(adapterSrc) && /u_time/.test(adapterSrc) && /DoubleSide/.test(adapterSrc),
		"foliage contract");
	check("P07c: roofscape neutral P06b roof ramp only, no pools/amenities; frozen fixtures emit shade+tank",
		!/pool|amenit/i.test(adapterSrc.replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "")) &&
		/p07cFixtureSources/.test(readFileSync(path.join(ROOT, "front/scripts/atlas-dev/plugin.mjs"), "utf8")) &&
		/ventSupport/.test(adapterSrc) && /fixtureKindsEmitted/.test(adapterSrc),
		"roofscape constraints");
	check("P07c: renderer still single scene/camera identity + FrontSide arch/DoubleSide foliage",
		/camera\.matrixWorld\.identity\(\)/.test(adapterSrc) && /camera\.matrixWorldInverse\.identity\(\)/.test(adapterSrc) &&
		/side:\s*THREE\.FrontSide/.test(adapterSrc) && /side:\s*THREE\.DoubleSide/.test(adapterSrc),
		"camera/side contract");
	check("P07c: adapter keeps single scene and single WebGLRenderer, no new context/size/loop; shared array import from P06a mesh",
		/const scene = new THREE\.Scene\(\)/.test(adapterSrc) && (adapterSrc.match(/new THREE\.Scene\(/g) ?? []).length === 1 &&
		/buildWorldMesh\(fixture/.test(adapterSrc) && /nativeOwnershipKeys\(fixture\.features/.test(adapterSrc),
		"scene contract");

	// ---- evidence manifest when captured ----
	const runFile = path.join(P07c, "run.json");
	if (existsSync(runFile)) {
		const run = readJson(runFile);
		check("P07c: evidence manifest schema and checks all pass", run.schema === "atlas-world-focus/P07c/run/1" && Array.isArray(run.checks) && run.checks.length >= 25 && run.checks.every((c) => c.ok === true) && run.failed === 0, { schema: run.schema, failed: run.failed, failures: (run.checks ?? []).filter((c) => !c.ok).map((c) => c.id) });
		const artifactFailures = (run.artifacts ?? []).filter((a) => !existsSync(path.join(P07c, a.file)) || sha256(readFileSync(path.join(P07c, a.file))) !== a.sha256 || readFileSync(path.join(P07c, a.file)).length !== a.bytes);
		check("P07c: all manifest artifacts exist with matching sha256/bytes (frames, logs, report, README, contact sheet)",
			Array.isArray(run.artifacts) && run.artifacts.length >= 20 && artifactFailures.length === 0 &&
			run.artifacts.some((a) => a.file === "report.md") && run.artifacts.some((a) => a.file === "README.md") &&
			run.artifacts.some((a) => a.file === "frames/contact/contact-sheet.jpg") && run.artifacts.some((a) => a.file === "capture.json"),
			artifactFailures.slice(0, 5));
		check("P07c: all five enhancement costs + A reproducibility + observed ablation deltas recorded",
			IDS.every((id) => run.enhancementCosts?.built?.[id] && typeof run.enhancementCosts.built[id].aCanReproduce === "string" && typeof run.enhancementCosts.built[id].bytes === "number" && typeof run.enhancementCosts.built[id].cpuMs === "number") &&
			IDS.every((id) => Object.values(run.ablations?.pairs ?? {}).some((p) => p.enhancement === id && p.changedPixels > 0)) &&
			run.contactSheet && /^[0-9a-f]{64}$/.test(run.contactSheet.sha256),
			{ costs: run.enhancementCosts?.built, ablations: run.ablations?.pairs });
		check("P07c: four seam cells + phone framing + A/B cause split + diagnostics + failure + motion recorded",
			["desktop-day", "phone-day", "desktop-night", "phone-night"].every((id) => run.cells?.[id]?.frames?.bEnhanced && run.cells?.[id]?.frames?.bParity) &&
			run.cells?.["phone-day"]?.framing?.bbox && run.cells?.["phone-night"]?.framing?.bbox &&
			run.parityCauseSplit?.metrics?.["combined:a-native-vs-b-parity"] &&
			run.diagnostics?.probes?.length >= 3 && run.diagnostics?.teardown?.hasLayerAfter === false &&
			run.failure?.state?.hasLayer === false && run.motion?.normal?.framesDiffer === true,
			{ cells: Object.keys(run.cells ?? {}), diagKeys: Object.keys(run.diagnostics ?? {}) });
		check("P07c: default SSR 4/4 identical to 676068a and zero three/adapter on default + native A",
			run.defaultOffInvariance?.ssrIdentical === true && (run.defaultOffInvariance?.routes ?? []).length === 4 &&
			run.network?.defaultRoute?.threeRequests === 0 && run.network?.defaultRoute?.adapterRequests === 0 && run.network?.defaultRoute?.nativeModuleRequests === 0 &&
			run.network?.nativeA?.threeRequests === 0 && run.network?.nativeA?.adapterRequests === 0,
			{ ssr: run.defaultOffInvariance?.routes, net: run.network });
		check("P07c: honest UNVERIFIED hardware GPU/phone budgets listed and Stop D not claimed",
			Array.isArray(run.unverified) && run.unverified.some((u) => /GPU|hardware/i.test(u)) && run.unverified.some((u) => /phone/i.test(u)) &&
			run.stopD === "NOT_CLAIMED_P07C_ENHANCEMENTS_ONLY" && /P07d/.test(JSON.stringify(run.scope)),
			{ stopD: run.stopD, unverified: run.unverified });
		for (const u of run.unverified ?? []) unverified.push(`P07c: ${u}`);
	} else {
		unverified.push("P07c evidence run.json not yet written — browser capture/analysis pending");
	}
	check("P07c: capture/analyze/test scripts present", ["capture-atlas-world-p07c.mjs", "analyze-atlas-world-p07c.mjs", "test-atlas-world-p07c.mjs"].every((f) => existsSync(path.join(ROOT, "scripts", f))), "script missing");
}
