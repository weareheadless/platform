/**
 * Dynamic shared-world runtime checks for scripts/test-atlas-world.mjs (pure CPU,
 * deterministic). Covers live source ingestion, seam-pair merging, duplicate dropping,
 * tuple-complete ownership, fixture/mesh construction from real footprints, bounded empty
 * views, tree archive bounds, and the default-vs-explicit-fixture source contract.
 */
import { readFileSync, statSync } from "node:fs";
import path from "node:path";

export async function validateDynamicSuite(ctx) {
	const { check, ROOT, readJson, sha256 } = ctx;
	const lib = path.join(ROOT, "front/src/designs/atlas/lib");
	const adapterSrc = readFileSync(path.join(lib, "world-shared/adapter.ts"), "utf8");
	const dynamicSrc = readFileSync(path.join(lib, "world-shared/dynamic.ts"), "utf8");
	const mapClientSrc = readFileSync(path.join(lib, "map-client.ts"), "utf8");
	const nativeTestSrc = readFileSync(path.join(ROOT, "scripts/test-atlas-world-native.mjs"), "utf8");

	const D = await import("../front/src/designs/atlas/lib/world-shared/dynamic.ts");
	const G = await import("../front/src/designs/atlas/lib/world-shared/geometry.ts");
	const M = await import("../front/src/designs/atlas/lib/world/mesh.ts");
	const F = await import("../front/src/designs/atlas/lib/world/fixture.ts");
	const DIAG = await import("../front/src/designs/atlas/lib/world/diagnostics.ts");

	// ---- synthetic source fixtures derived from real z14 tile boundaries ----
	const TX = 4210, TY = 7252, TZ = 14;
	const [lon0, lat0, lon1, lat1] = D.tileBoundsLonLat(TZ, TX, TY);
	const lonB = ((TX + 1) / 2 ** TZ) * 360 - 180;
	const dLon = (lon1 - lon0) * 0.42;
	const dLat = (lat1 - lat0) * 0.3;
	const latA = lat0 + (lat1 - lat0) * 0.35;
	const latB = latA + dLat;
	const ring = (pts) => ({ type: "Polygon", coordinates: [[...pts, pts[0]]] });
	const leftRing = [[lonB - dLon, latA], [lonB, latA], [lonB, latB], [lonB - dLon, latB]];
	const rightRing = [[lonB, latA], [lonB + dLon, latA], [lonB + dLon, latB], [lonB, latB]];
	const propsPair = { height: 9.1, source: "ob25d", tone: 2, roof: 100, wall: 40 };
	const propsWhole = { height: 6.3, source: "ghsl", tone: 1, roof: 20, wall: 10 };
	const propsResolved = { height: 12.6, source: "ob25d", tone: 6, roof: 90, wall: 70 };
	const sq = (x, y, w, h) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
	const tileA = { z: TZ, x: TX, y: TY };
	const tileB = { z: TZ, x: TX + 1, y: TY };
	const makeFeatures = () => [
		{ geometry: ring(leftRing), properties: { ...propsPair }, tile: tileA },
		{ geometry: ring(rightRing), properties: { ...propsPair }, tile: tileB },
		{ geometry: ring(sq(lon0 + 0.00008, lat0 + 0.00008, 0.00012, 0.00012)), properties: { ...propsWhole }, tile: tileA },
		// exact duplicate of the whole feature (different source order/extra props allowed)
		{ geometry: ring(sq(lon0 + 0.00008, lat0 + 0.00008, 0.00012, 0.00012)), properties: { ...propsWhole, tag: "dup" }, tile: tileA },
		// second physical instance sharing a property tuple
		{ geometry: ring(sq(lon0 + 0.00045, lat0 + 0.00042, 0.00011, 0.00011)), properties: { ...propsWhole }, tile: tileA },
		// unresolved clipped fragment with a unique tuple
		{ geometry: ring([[lon1 - 0.00015, lat0 + 0.0007], [lon1, lat0 + 0.0007], [lon1, lat0 + 0.00085], [lon1 - 0.00015, lat0 + 0.00085]]), properties: { ...propsResolved }, tile: tileA },
		// whole feature sharing the unresolved tuple: must stay native with the whole tuple
		{ geometry: ring(sq(lon0 + 0.0007, lat0 + 0.0007, 0.0001, 0.0001)), properties: { ...propsResolved }, tile: tileA },
		// invalid height and invalid geometry
		{ geometry: ring(sq(lon0 + 0.0002, lat0 + 0.0007, 0.0001, 0.0001)), properties: { ...propsWhole, height: 0 }, tile: tileA },
		{ geometry: { type: "Point", coordinates: [lon0 + 0.0003, lat0 + 0.0003] }, properties: { ...propsWhole }, tile: tileA },
	];
	const features = makeFeatures();
	const ingest = D.ingestSourceFeatures(features);
	const st = ingest.stats;
	check("dynamic: ingest stats count real valid/invalid/clipped/merged/deduped features",
		st.sourceFeatures === 9 && st.valid === 7 && st.skippedInvalid === 2 && st.skippedHeight === 0 &&
		st.clippedFragments === 3 && st.clippedMergedComponents === 1 && st.clippedMergedFootprints === 1 &&
		st.clippedUnresolved === 1 && st.duplicateDropped === 1 && st.footprints === 4 &&
		st.tuples === 3 && st.multiInstanceTuples === 1 && st.blockedTuples === 1,
		st);

	const merged = ingest.footprints.find((f) => f.kind === "merged-fragments");
	const whole = ingest.footprints.filter((f) => f.tuple.includes('"ghsl"') || f.tuple.includes("|ghsl|"));
	const unresolvedWhole = ingest.footprints.find((f) => f.heightM === 12.6);
	check("dynamic: seam pair across z14 tiles joins into one complete footprint",
		Boolean(merged) && merged.clipped === true && merged.mergedFragments === 2 &&
		merged.tiles.length === 2 && merged.polygons.length === 1 &&
		Math.abs(merged.bbox[0] - (lonB - dLon)) < 1e-9 && Math.abs(merged.bbox[2] - (lonB + dLon)) < 1e-9 &&
		Math.abs(merged.bbox[1] - latA) < 1e-9 && Math.abs(merged.bbox[3] - latB) < 1e-9 &&
		/^dyn:[0-9a-f]{16}$/.test(merged.canonicalId),
		merged);
	check("dynamic: exact duplicate dropped and two real instances keep separate canonical ids",
		whole.length === 2 && new Set(whole.map((f) => f.canonicalId)).size === 2 &&
		whole.every((f) => f.kind === "whole" && f.clipped === false) && Boolean(unresolvedWhole),
		whole.map((f) => ({ id: f.canonicalId, kind: f.kind })));
	const groupResolved = ingest.groups.get(unresolvedWhole.tuple);
	check("dynamic: unresolved tuple is marked incomplete/blocked with its whole instance listed",
		Boolean(groupResolved) && groupResolved.unresolved === 1 && groupResolved.complete === false &&
		groupResolved.ids.includes(unresolvedWhole.canonicalId) && ingest.unresolvedTuples.includes(unresolvedWhole.tuple),
		groupResolved);

	const shuffled = D.ingestSourceFeatures(features.slice().reverse());
	check("dynamic: ingestion is order-independent for stable ids/stats",
		JSON.stringify(shuffled.footprints.map((f) => f.canonicalId)) === JSON.stringify(ingest.footprints.map((f) => f.canonicalId)) &&
		JSON.stringify(shuffled.stats) === JSON.stringify(ingest.stats),
		{ a: ingest.footprints.map((f) => f.canonicalId), b: shuffled.footprints.map((f) => f.canonicalId) });

	// ---- tuple-complete footprints gate ownership (no partial tuple masking) ----
	const allIds = ingest.footprints.map((f) => f.canonicalId);
	const completeAll = D.completeTupleFootprints(ingest, allIds);
	check("dynamic: unresolved tuple stays native and complete footprints build",
		completeAll.length === 3 && completeAll.every((f) => f.tuple !== unresolvedWhole.tuple) &&
		completeAll.some((f) => f.kind === "merged-fragments") && completeAll.filter((f) => f.heightM === 6.3).length === 2,
		completeAll.map((f) => ({ id: f.canonicalId, h: f.heightM })));
	const onlyOneWhole = D.completeTupleFootprints(ingest, [whole[0].canonicalId, merged.canonicalId]);
	check("dynamic: multi-instance tuple is withheld until every instance is accepted",
		onlyOneWhole.length === 1 && onlyOneWhole[0].canonicalId === merged.canonicalId,
		onlyOneWhole.map((f) => f.canonicalId));
	check("dynamic: empty ingestion resolves to zero footprints without throwing",
		D.completeTupleFootprints(null, allIds).length === 0 &&
		D.ingestSourceFeatures([]).footprints.length === 0 &&
		D.ingestSourceFeatures([{ properties: { height: 3, source: "x", tone: 1, roof: 1, wall: 1 } }]).stats.valid === 0,
		"empty ingestion");

	// ---- dynamic fixture -> real mesh -> shared geometry -> ownership filter ----
	const origin = [lonB, latA + dLat * 0.5];
	const fx = D.fixtureFromFootprints(completeAll, { originLngLat: origin, kitVersion: "atlas-world-kit-p06b-1" });
	const fxErrors = F.validateWorldFixture(fx.fixture, { expectedKitVersion: "atlas-world-kit-p06b-1" });
	const mesh = M.buildWorldMesh(fx.fixture, { expectedKitVersion: fx.fixture.kitVersion, props: false });
	const arch = G.buildSharedArchitectureByMaterial(mesh, fx.fixture);
	const keys = DIAG.nativeOwnershipKeys(fx.fixture.features);
	const filter = DIAG.nativeOwnershipFilter(keys.keys);
	check("dynamic: dynamic fixture validates and builds real mesh/geometry without synthetic features",
		fxErrors.length === 0 && fx.featureCount === 3 && fx.fixture.features.every((f) => f.synthetic === false) &&
		mesh.triangleCount > 0 && mesh.vertexCount > 0 && mesh.features.length === 3 && mesh.gaps.length === 0 &&
		arch.batches.length >= 2 && arch.batches.every((b) => b.vertexCount > 0 && b.triangles > 0) && arch.propCount === 0,
		{ fxErrors, triangles: mesh.triangleCount, gaps: mesh.gaps, batches: arch.batches.map((b) => [b.material, b.vertexCount, b.triangles]), props: arch.propCount });
	check("dynamic: ownership keys/filter cover only built complete tuples and never unresolved ones",
		keys.reliable === true && keys.keys.length === 3 && keys.missing.length === 0 &&
		Array.isArray(filter) && filter[0] === "!" && filter[1][0] === "any" && filter[1].length === 4 &&
		!JSON.stringify(filter).includes("12.6") && filter[1].slice(1).every((c) => c[0] === "all" && c.length === 6),
		{ reliable: keys.reliable, n: keys.keys.length, filter: JSON.stringify(filter).slice(0, 240) });
	const emptyFx = D.emptyDynamicFixture(origin, [lonB - dLon, latA, lonB + dLon, latB], "atlas-world-kit-p06b-1");
	check("dynamic: empty view fixture has no features and is never passed to buildWorldMesh",
		emptyFx.features.length === 0 && emptyFx.schema === "atlas-world-focus/dynamic/1" &&
		F.validateWorldFixture(emptyFx).some((e) => /non-empty/.test(e)) &&
		/emptyDynamicFixture\(origin, b, DYNAMIC_KIT_VERSION\)/.test(adapterSrc) &&
		/if \(built\.length\) \{[\s\S]{0,600}buildWorldMesh\(fixture/.test(adapterSrc),
		"empty fixture contract");
	const fol = G.buildSharedFoliageInstanced([], fx.fixture, { cap: 10 });
	check("dynamic: foliage builder accepts dynamic fixture with zero archive records",
		fol.trees === 0 && fol.triangles === 0 && fol.broadleafCount === 0 && fol.palmCount === 0, fol);

	// ---- tree bounds / tile range helpers ----
	const tb16 = D.dynamicTreeBounds([lonB, latA], 16, 1440, 900);
	const tb15 = D.dynamicTreeBounds([lonB, latA], 15, 1440, 900);
	const tb18 = D.dynamicTreeBounds([lonB, latA], 18, 1440, 900);
	const tbPhone = D.dynamicTreeBounds([lonB, latA], 16, 390, 844);
	const contains = (b, p) => b[0] <= p[0] && p[0] <= b[2] && b[1] <= p[1] && p[1] <= b[3];
	check("dynamic: tree bounds are positive/centered, zoom scaled and clamped, phone narrower",
		contains(tb16.boundsLonLat, [lonB, latA]) && contains(tb15.boundsLonLat, [lonB, latA]) && contains(tb18.boundsLonLat, [lonB, latA]) &&
		tb16.halfExtentM === 520 && tb15.halfExtentM === 900 && tb18.halfExtentM === 240 && tb16.halfExtentM > tb18.halfExtentM &&
		(tbPhone.boundsLonLat[2] - tbPhone.boundsLonLat[0]) <= (tb16.boundsLonLat[2] - tb16.boundsLonLat[0]) &&
		(tbPhone.boundsLonLat[3] - tbPhone.boundsLonLat[1]) <= (tb16.boundsLonLat[3] - tb16.boundsLonLat[1]) &&
		tbPhone.halfExtentM === tb16.halfExtentM,
		{ z16: tb16, z15: tb15, z18: tb18, phone: tbPhone });
	const range = D.treeTileRangeForBounds(tb16.boundsLonLat, 14);
	const rangeCross = D.treeTileRangeForBounds([lonB - 0.001, latA - 0.001, lonB + 0.001, latA + 0.001], 14);
	check("dynamic: tree tile range returns unique z14 tile keys covering the seam",
		range.length >= 1 && range.every((k) => /^14\/\d+\/\d+$/.test(k)) && new Set(range).size === range.length &&
		range.includes(`14/${TX}/${TY}`) && rangeCross.length >= 2 && rangeCross.includes(`14/${TX + 1}/${TY}`) && rangeCross.includes(`14/${TX}/${TY}`),
		{ range, rangeCross });

	// ---- source contract: default dynamic door vs explicit diagnostic fixture ----
	const fixtureIdx = adapterSrc.indexOf("async function initFixture(");
	const dynamicInitStart = adapterSrc.indexOf("async function initDynamic(");
	const dispatchIdx = adapterSrc.indexOf("async function init()", dynamicInitStart);
	const runtimeStart = adapterSrc.indexOf("const DYNAMIC_KIT_VERSION");
	const dynamicRegion = adapterSrc.slice(dynamicInitStart, dispatchIdx);
	const runtimeRegion = adapterSrc.slice(runtimeStart, fixtureIdx);
	check("dynamic: default runtime dispatches to dynamic source ingestion; fixture only on explicit option",
		/fixtureUrl: null as string \| null/.test(adapterSrc) &&
		/if \(\(options as any\)\?\.fixtureUrl === true\) opts\.fixtureUrl = DEFAULT_FIXTURE_URL;/.test(adapterSrc) &&
		/if \(opts\.fixtureUrl\) return initFixture\(gen\);\s*return initDynamic\(gen, state\.gl as WebGL2RenderingContext, state\.map\);/.test(adapterSrc) &&
		dynamicRegion.length > 500 && !/fixtureUrl|DEFAULT_FIXTURE_URL/.test(dynamicRegion),
		"branch order");
	check("dynamic: queries live heights/buildings source and never fetches block.json in dynamic mode",
		/querySourceFeatures\("heights", \{ sourceLayer: "buildings" \}\)/.test(runtimeRegion) &&
		/ingestSourceFeatures\(raw\)/.test(runtimeRegion) &&
		/buildWorldMesh\(fixture, \{ expectedKitVersion: fixture\.kitVersion, propIds: dyn\.detailIds \}\)/.test(runtimeRegion) &&
		!/block\.json|atlas-world-preview/.test(runtimeRegion),
		"source query");
	check("dynamic: progressive bounded batches, idle scheduling, caps and tree cache eviction",
		/batchSize: mobile \? 120 : 240/.test(adapterSrc) && /maxFeatures: mobile \? 600 : 1200/.test(adapterSrc) &&
		/maxTreeTiles: mobile \? 4 : 6/.test(adapterSrc) && /maxCachedTreeTiles: mobile \? 8 : 12/.test(adapterSrc) &&
		/requestIdleCallback/.test(adapterSrc) && /scheduleDynamicIdle/.test(adapterSrc) &&
		/dynamicSceneSignature/.test(adapterSrc) && /appliedSignature/.test(adapterSrc) &&
		!/requestAnimationFrame\s*\(/.test(adapterSrc),
		"batching/caps");
	check("dynamic: real archive foliage loads bounded byte ranges and feeds existing shared foliage builder",
		/loadTreeIndex\(opts\.treeIndexUrl/.test(adapterSrc) && /Range: `bytes=\$\{start\}-\$\{end\}`/.test(adapterSrc) &&
		/buildSharedFoliageInstanced\(treeRecords, fixture, \{ cap, marginM: 190, bounds \}\)/.test(runtimeRegion) &&
		/const cap = tier === "mobile" \? 120 : 190/.test(runtimeRegion) &&
		/collectDynamicTreeRecords/.test(adapterSrc) && /tileLngLat\(rec\.tileX, rec\.tileY, rec\.x, rec\.y\)/.test(adapterSrc),
		"foliage archive");
	check("dynamic: live mesh rebuild reuses kit textures/materials disposal and updates ownership filter callback",
		/reuseTextures/.test(adapterSrc) && /disposeGeometryAndMaterials\(\)/.test(adapterSrc) &&
		/onOwnershipUpdate: \(\) => applyWorldOwnership\(true, true\)/.test(mapClientSrc) &&
		/onOwnershipUpdate: null as null \| \(\(\) => void\)/.test(adapterSrc) &&
		mapClientSrc.includes('import.meta.env.DEV && search.has("worldFixture")') &&
		/\.\.\.\(WORLD_FIXTURE \? \{ fixtureUrl: WORLD_FIXTURE \} : \{\}\)/.test(mapClientSrc) &&
		!/\/atlas-world-preview\//.test(mapClientSrc) && /block\\.json/.test(nativeTestSrc),
		"map-client wiring");
	const dynamicCode = dynamicSrc.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
	check("dynamic: pure ingestion module has no THREE/DOM/network dependency and no synthetic geometry constructor",
		!/\bfrom\s+["']|^\s*import\s/m.test(dynamicCode) && !/\b(document|window|fetch|XMLHttpRequest|THREE)\b/.test(dynamicCode) &&
		!/new THREE\.(Box|Plane|Cylinder|Cone|Sphere|Extrude|Shape)Geometry/.test(runtimeRegion) &&
		!/\bnew\s+THREE\./.test(runtimeRegion),
		"pure helper/module isolation");
	check("dynamic: explicit diagnostic fixture block and capture script still exist",
		/const DEFAULT_FIXTURE_URL = "\/atlas-world-preview\/block\.json"/.test(adapterSrc) &&
		/async function loadAll\(/.test(adapterSrc) && /async function initFixture\(/.test(adapterSrc) &&
		readJson(path.join(ROOT, "docs/evidence/atlas-world-focus/P07d/run.json"))?.schema !== undefined,
		"fixture regression");

	// ---- P07e dynamic browser evidence package (real screenshots + observed counts) ----
	const P07E = path.join(ROOT, "docs/evidence/atlas-world-focus/P07e");
	const evRun = readJson(path.join(P07E, "run.json"));
	const evReport = readFileSync(path.join(P07E, "report.md"), "utf8");
	const evSummary = evRun.summary ?? {};
	const byId = Object.fromEntries((evRun.checks ?? []).map((c) => [c.id, c]));
	check("dynamic-evidence: P07e run schema, all browser checks pass, report present",
		evRun.schema === "atlas-world-focus/P07e/dynamic/1" && (evRun.failures ?? []).length === 0 &&
		(evRun.checks ?? []).length >= 16 && evRun.checks.every((c) => c.ok === true) &&
		/16\/16/.test(evReport) && (evRun.screenshots ? Object.keys(evRun.screenshots).length >= 18 : false),
		{ schema: evRun.schema, checks: evRun.checks?.length, failures: evRun.failures?.length });
	const dayStages = ["city", "hood", "home"].map((k) => evSummary.desktopDay?.[k]);
	check("dynamic-evidence: city/hood/home build real dynamic buildings + archive foliage with zero synthetic features",
		dayStages.every((s) => s && s.accepted > 0 && s.built > 0 && s.syntheticInFixture === 0 && s.fixtureFeatures > 0 &&
			s.sourceFeatures > 0 && s.ownershipMasked === true && s.filterMasked === true && s.ownershipKeys === s.built &&
			s.foliageTrees > 0 && s.archiveRecords > 0 && s.treeTiles?.length > 0 && s.geometryTriangles > 0 &&
			s.pendingBatches === 0 && s.glError === 0 && s.glMismatches === 0 && s.framebufferFailbacks === 0),
		{ city: evSummary.desktopDay?.city, home: evSummary.desktopDay?.home });
	check("dynamic-evidence: desktop caps/batches and range-only archive network with no default block.json fetch",
		dayStages.every((s) => s.cap === 1200 && s.batchSize === 240 && s.accepted <= s.cap) &&
		evSummary.desktopDay?.city?.accepted === 1200 && evSummary.desktopDay?.hood?.accepted === 1200 &&
		(evSummary.defaultNetwork?.treeRangeRequests?.length ?? 0) >= 1 &&
		evSummary.defaultNetwork.treeRangeRequests.every((r) => /trees\.bin$/.test(r.url) && /^bytes=\d+-\d+$/.test(r.range ?? "")) &&
		evSummary.defaultNetwork.blockFixtureRequests === 0 && (evSummary.defaultNetwork.badResponses ?? []).length === 0 &&
		(evSummary.defaultNetwork.pageErrors ?? []).length === 0 && (evSummary.defaultNetwork.consoleErrors ?? []).length === 0,
		evSummary.defaultNetwork);
	check("dynamic-evidence: night hides shared surfaces and restores native filter; phone uses mobile tier caps",
		evSummary.desktopNight?.dayVisible === false && evSummary.desktopNight?.opacity <= 0.001 &&
		evSummary.desktopNight?.ownershipMasked === false && evSummary.desktopNight?.filterMasked === false &&
		evSummary.desktopNight?.built > 0 && evSummary.desktopNight?.foliageTrees > 0 &&
		evSummary.phoneDay?.cap === 600 && evSummary.phoneDay?.batchSize === 120 &&
		evSummary.phoneDay?.accepted <= 600 && evSummary.phoneDay?.built > 0 && evSummary.phoneDay?.foliageTrees > 0 &&
		evSummary.phoneDay?.ownershipMasked === true,
		{ night: evSummary.desktopNight, phone: evSummary.phoneDay });
	check("dynamic-evidence: selection/pan/empty/recovery/fallback checks recorded real state changes",
		byId["selection-switch-baktun-dynamic-updated"]?.ok && byId["selection-return-muwan-dynamic-restored"]?.ok &&
		byId["camera-move-pan-updates-dynamic"]?.ok && byId["empty-view-is-not-error"]?.ok &&
		byId["return-from-empty-restores-dynamic"]?.ok && byId["remove-restores-native-and-disposes"]?.ok &&
		byId["reinsert-dynamic-recovers-and-masks"]?.ok && byId["style-reload-dynamic-recovers"]?.ok &&
		byId["context-loss-restore-recovers-dynamic"]?.ok && byId["explicit-fixture-mode-works"]?.ok &&
		byId["kit-failure-falls-back-to-native-map"]?.ok && byId["tree-archive-failure-degrades-foliage-only"]?.ok,
		(evRun.checks ?? []).filter((c) => !c.ok).map((c) => c.id));
	check("dynamic-evidence: explicit fixture mode stays fixture-only; kit outage falls back; archive outage degrades foliage only",
		evRun.sections?.recovery?.fixtureMode?.stats?.dynamic === null &&
		evRun.sections.recovery.fixtureMode.stats.fixture?.synthetic > 0 &&
		(evRun.sections?.recovery?.fallback?.state?.fallbackEvents?.length ?? 0) >= 1 &&
		evRun.sections.recovery.fallback.state.hasLayer === false &&
		evRun.sections.recovery.fallback.state.masked === false &&
		evRun.sections.recovery.fallback.state.rawAlive === true &&
		evRun.sections?.recovery?.archiveFailure?.stats?.dynamic?.built > 0 &&
		evRun.sections.recovery.archiveFailure.stats.foliage?.trees === 0 &&
		evRun.sections.recovery.archiveFailure.stats.dynamic?.treeTilesFailed >= 1,
		{ fixtureDynamic: evRun.sections?.recovery?.fixtureMode?.stats?.dynamic, fallback: evRun.sections?.recovery?.fallback?.state?.fallbackEvents });
	let frameHashesOk = true;
	for (const [name, shot] of Object.entries(evRun.screenshots ?? {})) {
		const file = path.join(P07E, shot.file);
		if (!sha256(readFileSync(file)) || sha256(readFileSync(file)) !== shot.sha256 || statSync(file).size !== shot.bytes) { frameHashesOk = false; break; }
	}
	check("dynamic-evidence: every referenced screenshot frame exists with matching bytes/sha256",
		frameHashesOk && Object.keys(evRun.screenshots ?? {}).length >= 18,
		{ frames: Object.keys(evRun.screenshots ?? {}).length });
}
