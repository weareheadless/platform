/**
 * P06e LOD, residency, caps and failure-handling deterministic checks (pure CPU, no browser).
 * Wired into scripts/test-atlas-world.mjs.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function validateResidencySuite(ctx) {
	const { check, unverified, ROOT, readJson, sha256 } = ctx;
	const R = await import("../front/src/designs/atlas/lib/world/residency.ts");
	const F = await import("../front/src/designs/atlas/lib/world/foliage.ts");
	const D = await import("../front/src/designs/atlas/lib/world/diagnostics.ts");
	const P06e = path.join(ROOT, "docs", "evidence", "atlas-world-focus", "P06e");
	const nativeSrc = readFileSync(path.join(ROOT, "front/src/designs/atlas/lib/world/native.ts"), "utf8");
	const mapSrc = readFileSync(path.join(ROOT, "front/src/designs/atlas/lib/map-client.ts"), "utf8");
	const resinSrc = readFileSync(path.join(ROOT, "front/src/designs/atlas/lib/world/residency.ts"), "utf8");
	const fixture = readJson(path.join(ROOT, "docs", "evidence", "atlas-world-focus", "P06", "geometry", "fixtures", "seam-block-real.json"));
	const kit = readJson(path.join(ROOT, "docs", "evidence", "atlas-world-focus", "P06b", "kit", "kit-manifest.json"));

	// 1. Projected CSS extent from transformed bounds, near-plane clipping, resize, DPR ----------
	const bounds = { minE: -8, maxE: 8, minN: -8, maxN: 8, minU: 0, maxU: 12 };
	const identity = new Float64Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
	const e100 = R.projectBoundsExtent(bounds, identity, { width: 100, height: 100 });
	// identity maps [-8,8] to NDC [-8,8] -> width = 16*50 = 800 CSS px
	check("P06e: projected extent measured from transformed bounds in CSS px", Math.abs(e100.cssWidth - 800) < 1e-6 && Math.abs(e100.cssHeight - 800) < 1e-6 && Math.abs(e100.cssExtent - 800) < 1e-6, e100);
	const e200 = R.projectBoundsExtent(bounds, identity, { width: 200, height: 100 });
	check("P06e: resize changes CSS extent with viewport CSS size (width 2x, height same)", Math.abs(e200.cssWidth - 1600) < 1e-6 && Math.abs(e200.cssHeight - 800) < 1e-6, { e100, e200 });
	// Same zoom/matrix but different scales: extent depends on matrix, not DPR or zoom string.
	const scaleM = (s) => new Float64Array([s, 0, 0, 0, 0, s, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
	const eHalf = R.projectBoundsExtent(bounds, scaleM(0.5), { width: 100, height: 100 });
	check("P06e: transformed matrix scale changes projected extent (not DPR/zoom alone)", Math.abs(eHalf.cssWidth - 400) < 1e-6, eHalf);
	// Near plane: a box entirely behind the camera (w <= 0) must not produce a huge extent.
	const behind = { minE: -8, maxE: 8, minN: -8, maxN: 8, minU: 0, maxU: 12 };
	const behindM = new Float64Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, -1, 0, 0, -100, 0]); // w = -z - 100 < 0 for z>=0
	const eb = R.projectBoundsExtent(behind, behindM, { width: 100, height: 100 });
	check("P06e: near-plane clipping rejects box behind camera before dividing by W", eb.visible === false && eb.cssExtent === 0 && eb.clippedNear === true && Number.isFinite(eb.cssExtent), eb);
	// Proper perspective projection (eye at origin, looking -z, near=2, far=100): a box
	// straddling the near plane has w>0 but z+w<0 for its near corners, and must clip finitely.
	const near = 2, far = 100;
	const A = -(far + near) / (far - near), B = -(2 * far * near) / (far - near);
	const persp = new Float64Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, A, -1, 0, 0, B, 0]);
	const behindPts = [[-4, -4, 1], [4, -4, 1], [4, 4, 3], [-4, 4, 3]].map((p) => p);
	const behindPersp = R.projectPointsExtent(behindPts, persp, { width: 100, height: 100 });
	check("P06e: near-plane clipping rejects a box behind the camera (w < 0)", behindPersp.visible === false && behindPersp.cssExtent === 0 && behindPersp.clippedNear === true, behindPersp);
	const straddlePts = R.boundsCornersENU({ minE: -4, maxE: 4, minN: -4, maxN: 4, minU: -1, maxU: -3 }).map((p) => p);
	const es = R.projectPointsExtent(straddlePts, persp, { width: 100, height: 100 });
	check("P06e: near-plane-straddling box is clipped and projected finitely", es.visible === true && es.clippedNear === true && es.cssExtent > 0 && es.cssExtent < 2000 && Number.isFinite(es.cssExtent), es);
	// Source: render uses projectPointsExtent with map.transform width/height, never DOM measurement.
	check("P06e: native render measures transformed bounds via projectPointsExtent and CSS transform size", /projectPointsExtent\(toWorldPx\(state\.mesh\.bounds\), base, viewportCss\)/.test(nativeSrc) && /width: Number\(tr\.width\) \|\| 1, height: Number\(tr\.height\) \|\| 1/.test(nativeSrc), "projection wiring missing");
	check("P06e: no per-frame DOM measurements or DPR/zoom-only LOD in native/residency source", !/getBoundingClientRect|offsetWidth|offsetHeight|clientWidth|clientHeight|window\.innerWidth|devicePixelRatio|\.getZoom\(\)/.test(nativeSrc.slice(nativeSrc.indexOf("export function createNativeArchitectureLayer"), nativeSrc.indexOf("// ----------------------------------------------------------------------------- foliage templates"))) && !/getBoundingClientRect|offsetWidth|clientWidth|innerWidth|devicePixelRatio|getZoom/.test(resinSrc), "DOM/DPR/zoom LOD measurement found");

	// 2. Thresholds + hysteresis: slow approach, oscillation, rapid reverse, resize --------------
	const slow = [];
	let tier = null;
	for (const px of [2, 4, 6, 7.9, 8, 12, 30, 47, 48, 60]) {
		tier = R.nextLodTier(px, tier);
		slow.push(tier);
	}
	check("P06e: slow approach enters massing/material/relief at 8 and 48 px", JSON.stringify(slow) === JSON.stringify(["massing", "massing", "massing", "massing", "material", "material", "material", "material", "relief", "relief"]), slow);
	const back = [];
	for (const px of [47, 40.8, 40.9, 20, 6.9, 6.8, 7.5, 8, 2]) {
		tier = R.nextLodTier(px, tier);
		back.push(tier);
	}
	// relief stays until strictly <40.8; material until strictly <6.8; massing re-enters at 8.
	check("P06e: exit hysteresis holds relief to 40.8 and material to 6.8", JSON.stringify(back) === JSON.stringify(["relief", "relief", "relief", "material", "material", "material", "material", "material", "massing"]), back);
	const osc = [];
	let t2 = "massing";
	for (let i = 0; i < 20; i += 1) { t2 = R.nextLodTier(i % 2 ? 8.4 : 7.7, t2); osc.push(t2); }
	check("P06e: threshold oscillation around 8 px enters once and does not flap", osc[0] === "massing" && osc.slice(1).every((t) => t === "material"), [...new Set(osc)]);
	const oscHi = [];
	let t3 = "material";
	for (let i = 0; i < 20; i += 1) { t3 = R.nextLodTier(i % 2 ? 47.5 : 48.4, t3); oscHi.push(t3); }
	check("P06e: threshold oscillation around 48 px enters once and does not flap", oscHi.slice(1).every((t) => t === "relief") && oscHi[0] === "relief", [...new Set(oscHi)]);
	check("P06e: LOD constants are 8/48 enter and 6.8/40.8 exit (15% hysteresis)", R.LOD_THRESHOLDS.materialEnterPx === 8 && R.LOD_THRESHOLDS.reliefEnterPx === 48 && R.LOD_THRESHOLDS.materialExitPx === 6.8 && R.LOD_THRESHOLDS.reliefExitPx === 40.8 && Math.abs(8 * 0.85 - 6.8) < 1e-9 && Math.abs(48 * 0.85 - 40.8) < 1e-9, R.LOD_THRESHOLDS);

	// 3. LOD controller: previous valid tier until next resident; rapid reverse; single owner ----
	const ctl = R.createLodController();
	const resident = new Set(["massing"]);
	let s = ctl.update({ extentPx: 5, resident: (t) => resident.has(t) });
	check("P06e: controller activates resident massing at small extent", s.activeTier === "massing" && s.requestedTier === null, s);
	// Target material not resident: keep massing owner, request material.
	s = ctl.update({ extentPx: 20, resident: (t) => resident.has(t) });
	check("P06e: previous valid tier (massing) kept until material is resident", s.activeTier === "massing" && s.requestedTier === "material" && s.desiredTier === "material" && s.singleOpaqueOwner === true, s);
	// Rapid reverse before material lands: still massing, no material owner.
	s = ctl.update({ extentPx: 5, resident: (t) => resident.has(t) });
	check("P06e: rapid reverse cancels pending upgrade and keeps single massing owner", s.activeTier === "massing" && s.requestedTier === null && s.desiredTier === "massing", s);
	// Relief requested while material resident: keep material until relief resident.
	resident.add("material");
	s = ctl.update({ extentPx: 20, resident: (t) => resident.has(t) });
	check("P06e: material switches active only once resident", s.activeTier === "material" && s.requestedTier === null, s);
	s = ctl.update({ extentPx: 80, resident: (t) => resident.has(t) });
	check("P06e: relief pending keeps material owner", s.activeTier === "material" && s.requestedTier === "relief", s);
	resident.add("relief");
	s = ctl.update({ extentPx: 80, resident: (t) => resident.has(t) });
	check("P06e: relief becomes owner only after resident (never two opaque owners)", s.activeTier === "relief" && s.requestedTier === null && s.singleOpaqueOwner === true, s);
	// Failure of requested/master tier lowers detail and logs reason, keeps previous owner.
	const ctl2 = R.createLodController();
	const res2 = new Set(["massing"]);
	ctl2.update({ extentPx: 5, resident: (t) => res2.has(t) });
	ctl2.markFailed("material", "missing texture");
	const s2 = ctl2.update({ extentPx: 20, resident: (t) => res2.has(t), failed: (t) => t === "material" });
	check("P06e: failed higher tier lowers detail to resident lower tier and logs why", s2.activeTier === "massing" && s2.desiredTier === "massing" && s2.events.some((e) => e.type === "tier-failed" && /missing texture/.test(e.detail?.reason ?? "")), s2);
	// Resize case: resize scaling crosses thresholds in both directions.
	const vr = { width: 390, height: 844 };
	const vm = scaleM(0.006);
	const rSmall = R.projectBoundsExtent(bounds, vm, { width: 390, height: 844 });
	const rWide = R.projectBoundsExtent(bounds, vm, { width: 1440, height: 900 });
	check("P06e: resize changes projected extent and tier (phone -> desktop width)", rSmall.cssExtent > 0 && rWide.cssExtent > rSmall.cssExtent && R.nextLodTier(rSmall.cssExtent, null) !== R.nextLodTier(rWide.cssExtent, null), { small: rSmall.cssExtent, wide: rWide.cssExtent, ts: R.nextLodTier(rSmall.cssExtent, null), tw: R.nextLodTier(rWide.cssExtent, null) });

	// 4. Byte arithmetic: all mips, array slices, vertex/index/instance buffers ----------------
	const mip512 = R.rgba8MipLevels(512, 512, 4, 1);
	check("P06e: RGBA8 mip bytes count every level as w*h*4 (not compressed)", mip512.length === 4 && mip512[0].bytes === 512 * 512 * 4 && mip512[1].bytes === 256 * 256 * 4 && mip512[2].bytes === 128 * 128 * 4 && mip512[3].bytes === 64 * 64 * 4 && R.rgba8MipBytes(512, 512, 4) === mip512.reduce((a, b) => a + b.bytes, 0), mip512);
	const slices = R.rgba8MipBytes(64, 32, 2, 3);
	check("P06e: array slices multiply every mip level", slices === (64 * 32 * 4 + 32 * 16 * 4) * 3, slices);
	const buf = R.bufferResourceBytes({ vertexCount: 100, vertexStrideBytes: 88, indexCount: 300, indexStrideBytes: 2, instanceCount: 50, instanceStrideBytes: 12, templateBytes: 4096 });
	check("P06e: vertex/index/instance/template buffers all count", buf === 100 * 88 + 300 * 2 + 50 * 12 + 4096, buf);
	const facadeKit = kit.entries.find((e) => e.id === "facade-modular");
	const descKitFiles = kit.entries.find((e) => e.id === "facade-modular").files;
	check("P06e: kit manifest exists for budget audit", Boolean(facadeKit && descKitFiles), facadeKit?.id);
	const texSpec = R.textureResourceSpec({ key: "tex:test", width: 512, height: 512, levels: 4, transferBytes: 1234 });
	const expectedMip = R.rgba8MipBytes(512, 512, 4);
	check("P06e: texture spec counts decoded mip bytes + separate transfer + staging overlap", texSpec.bytes === expectedMip && texSpec.transferBytes === 1234 && texSpec.stagingBytes === expectedMip && texSpec.kind === "texture", texSpec);

	// 5. Residency manager: shared immutable keys, refs, revision tokens, abort, stale ---------
	const mgr = R.createResidencyManager({ caps: { firstVisibleBytes: 10000, residentBytes: 100000 }, now: (() => { let t = 0; return () => ++t; })() });
	const vA = mgr.beginView("viewA");
	const vB = mgr.beginView("viewB");
	let resolveLoader;
	let loaderCalls = 0;
	let disposed = 0;
	const spec = { key: "shared:key:1", kind: "texture", bytes: 1000, transferBytes: 500, stagingBytes: 1000, firstVisible: true, dispose: () => { disposed += 1; } };
	const pA = mgr.request(vA, spec, () => { loaderCalls += 1; return new Promise((r) => { resolveLoader = r; }); });
	const pB = mgr.request(vB, spec, () => { loaderCalls += 1; return new Promise(() => {}); });
	check("P06e: shared immutable key reuses one loader/promise across views", loaderCalls === 1 && pA === pB, { loaderCalls });
	resolveLoader({ texture: "shared" });
	const [rA, rB] = await Promise.all([pA, pB]);
	check("P06e: both views receive the shared ready value", rA.ok && rB.ok && rA.value.texture === "shared" && rB.value.texture === "shared" && pA === pB, { rA: rA.status, rB: rB.status });
	// Aborting view A must not destroy resource still referenced by view B.
	mgr.releaseView(vA);
	check("P06e: aborting one view does not destroy resource referenced by another", mgr.ledger().entries.some((e) => e.key === spec.key && e.status === "ready" && e.refs >= 1) && disposed === 0, mgr.ledger());
	// Stale revision token: renew view A while old loader pending; late result must be discarded.
	const staleMgr = R.createResidencyManager({ caps: { firstVisibleBytes: 10000, residentBytes: 100000 } });
	const v1 = staleMgr.beginView("viewS");
	let resolveStale;
	let staleDisposed = 0;
	const slowSpec = { key: "stale:key", kind: "texture", bytes: 500, transferBytes: 100, stagingBytes: 500, dispose: () => { staleDisposed += 1; } };
	const pStale = staleMgr.request(v1, slowSpec, () => new Promise((r) => { resolveStale = r; }));
	const v2 = staleMgr.beginView("viewS"); // renews revision -> v1 stale, releases its ref
	resolveStale({ late: true });
	const resStale = await pStale;
	check("P06e: stale view revision discards late result and disposes it once", resStale.ok === false && resStale.status === "stale" && staleDisposed === 1 && staleMgr.ledger().entries.length === 0 && !staleMgr.isCurrent(v1) && staleMgr.isCurrent(v2), { resStale, staleDisposed, entries: staleMgr.ledger().entries });
	// Shared stale view request still delivers to the new current view.
	const sharedMgr = R.createResidencyManager({ caps: { firstVisibleBytes: 10000, residentBytes: 100000 } });
	const sv1 = sharedMgr.beginView("viewT");
	let resolveShared;
	const sharedSpec = { key: "stale:shared", kind: "texture", bytes: 500, transferBytes: 100, stagingBytes: 500 };
	const ps1 = sharedMgr.request(sv1, sharedSpec, () => new Promise((r) => { resolveShared = r; }));
	const sv2 = sharedMgr.beginView("viewT");
	const ps2 = sharedMgr.request(sv2, sharedSpec, () => Promise.resolve({ shouldNotLoad: true }));
	// The new revision joins the pending entry/promise created by the old one.
	resolveShared({ value: "current" });
	const [rs1, rs2] = await Promise.all([ps1, ps2]);
	check("P06e: view revision renewal shares pending key and keeps result for current view", rs2.ok && rs2.value.value === "current" && rs1.status === "ready" && sharedMgr.ledger().entries[0].refs === 1, { rs1: rs1.status, rs2: rs2.status, entries: sharedMgr.ledger().entries });

	// 6. Pre-allocation caps, staging overlap, eviction order, lower detail + logs ---------------
	const capMgr = R.createResidencyManager({ caps: { firstVisibleBytes: 1000, residentBytes: 4000 } });
	const cv = capMgr.beginView("capView");
	const tSmall = { key: "t:small", kind: "texture", bytes: 1000, transferBytes: 300, stagingBytes: 1000, firstVisible: true };
	const resSmall = await capMgr.request(cv, tSmall, () => ({ ok: 1 }));
	check("P06e: pre-allocation accepts resource within transfer and resident caps", resSmall.ok && capMgr.ledger().residentBytes === 1000, capMgr.ledger());
	const tHuge = { key: "t:huge", kind: "texture", bytes: 3500, transferBytes: 100, stagingBytes: 3500, firstVisible: false };
	const resHuge = await capMgr.request(cv, tHuge, () => ({ ok: 2 }));
	check("P06e: resident cap includes staging overlap and rejects before allocation", resHuge.ok === false && resHuge.status === "rejected" && /resident cap/.test(resHuge.reason ?? "") && /staging overlap/.test(resHuge.reason ?? ""), resHuge);
	const tTransfer = { key: "t:transfer", kind: "texture", bytes: 100, transferBytes: 800, stagingBytes: 100, firstVisible: true };
	const resTransfer = await capMgr.request(cv, tTransfer, () => ({ ok: 3 }));
	check("P06e: first-visible transfer cap rejects before allocation/loader", resTransfer.ok === false && resTransfer.status === "rejected" && /first-visible/.test(resTransfer.reason ?? ""), resTransfer);
	const overflow = await capMgr.request(cv, tTransfer, () => ({ ok: 4 }), { allowFirstVisibleOverflow: true });
	check("P06e: recorded first-visible overflow is allowed only with explicit trade-off flag and logged", overflow.ok && capMgr.logs().some((l) => l.type === "first-visible-overage"), overflow);
	// Evict invisible unreferenced before visible/referenced, oldest first.
	const evMgr = R.createResidencyManager({ caps: { firstVisibleBytes: 100000, residentBytes: 3000 } });
	const ev1 = evMgr.beginView("ev1");
	const ev2 = evMgr.beginView("ev2");
	await evMgr.request(ev1, { key: "old:invisible", kind: "texture", bytes: 1000, transferBytes: 0, stagingBytes: 0, dispose: () => {} }, () => 1);
	await evMgr.request(ev1, { key: "new:invisible", kind: "texture", bytes: 1000, transferBytes: 0, stagingBytes: 0, dispose: () => {} }, () => 1);
	evMgr.releaseView(ev1); // now both unreferenced+invisible, old lastUsed first
	evMgr.markVisible(ev2, ["new:invisible"]);
	const evRes = await evMgr.request(ev2, { key: "need:space", kind: "texture", bytes: 1500, transferBytes: 0, stagingBytes: 0, dispose: () => {} }, () => 1);
	check("P06e: eviction picks invisible unreferenced oldest first before visible resources", evRes.ok && evMgr.ledger().entries.some((e) => e.key === "old:invisible") === false && evMgr.ledger().entries.some((e) => e.key === "new:invisible") === true, evMgr.ledger());
	// admitTierResources lowers detail and logs why when visible set cannot fit.
	const adMgr = R.createResidencyManager({ caps: { firstVisibleBytes: 100000, residentBytes: 2000 } });
	const adView = adMgr.beginView("adView");
	const tierSpecs = {
		massing: [R.geometryResourceSpec({ key: "geo:massing", bytes: 500, stagingBytes: 500, detail: "massing" })],
		material: [R.geometryResourceSpec({ key: "geo:material", bytes: 5000, stagingBytes: 5000, detail: "material" })],
		relief: [R.geometryResourceSpec({ key: "geo:relief", bytes: 9000, stagingBytes: 9000, detail: "relief" })],
	};
	const ad = adMgr.admitTierResources(adView, { requestedTier: "relief", tiers: tierSpecs });
	check("P06e: visible set that cannot fit lowers detail and logs the reason", ad.ok && ad.tier === "massing" && ad.downgraded && /resident cap/.test(ad.reason ?? "") && adMgr.logs().some((l) => l.type === "lowered-detail"), ad);
	check("P06e: caps keep mobile 512 KiB first-visible / 24 MiB resident and desktop caps exported", R.CAPS.mobile.firstVisibleBytes === 512 * 1024 && R.CAPS.mobile.residentBytes === 24 * 1024 * 1024 && R.CAPS.desktop.firstVisibleBytes === 1024 * 1024 && R.CAPS.desktop.residentBytes === 48 * 1024 * 1024 && R.DRAW_BUDGET === 8 && D.WORLD_DRAW_BUDGET === 8, R.CAPS);
	// Context invalidation discards late result without disposing through dead GL.
	const ctxMgr = R.createResidencyManager({ caps: { firstVisibleBytes: 10000, residentBytes: 100000 } });
	const ctxTok = ctxMgr.beginView("ctxView");
	let resolveCtx;
	let ctxDisposed = 0;
	const pCtx = ctxMgr.request(ctxTok, { key: "ctx:late", kind: "texture", bytes: 100, transferBytes: 10, stagingBytes: 100, dispose: () => { ctxDisposed += 1; } }, () => new Promise((r) => { resolveCtx = r; }));
	ctxMgr.invalidateContext(false);
	resolveCtx({ late: true });
	const rCtx = await pCtx;
	check("P06e: context invalidation discards late upload result and never disposes via dead GL", rCtx.ok === false && rCtx.status === "stale" && ctxDisposed === 0 && ctxMgr.ledger().entries.length === 0, { rCtx, ctxDisposed });

	// 7. Foliage transition, revision fence, fallback restore helper ----------------------------
	const trLow = R.foliageOwnerFor({ fade: 0.2, nativeReady: true });
	const trHigh = R.foliageOwnerFor({ fade: 0.8, nativeReady: true });
	const trFallback = R.foliageOwnerFor({ fade: 1, nativeReady: true, nativeFailed: true });
	check("P06e: tree transition switches owner at fade midpoint and never draws both", trLow.owner === "coarse" && trHigh.owner === "native" && trLow.overlapForbidden && trHigh.overlapForbidden && trFallback.owner === "coarse", { trLow, trHigh, trFallback });
	const fence = R.createRevisionFence();
	const rq1 = fence.beginRequest("tileA");
	const rq2 = fence.beginRequest("tileB");
	check("P06e: concurrent tile requests stay current; abort/replace makes only that request stale", fence.isCurrent(rq1) && fence.isCurrent(rq2) && (fence.abort("tileA"), !fence.isCurrent(rq1) && fence.isCurrent(rq2)), { rq1, rq2 });
	const restore = R.computeFallbackRestore({
		originalOrder: ["ground", "atlas-trees", "buildings-flat", "buildings-wall"],
		ownedLayerIds: ["atlas-world-foliage", "atlas-world-architecture"],
		currentOrder: ["ground", "atlas-trees", "atlas-world-foliage", "atlas-world-architecture", "buildings-flat", "buildings-wall"],
		originalFilters: { "buildings-wall": null, "buildings-flat": null },
		maskedLayerIds: ["buildings-wall", "buildings-flat"],
		coarseTreesExpected: true,
		selectionBefore: "muwan",
	});
	check("P06e: fallback restores original layer order, filters, coarse trees and selection", restore.orderRestored && restore.noWorldOwnedLayers && restore.filtersRestored && restore.coarseTreesRestored && restore.selectionPreserved && restore.selectionBefore === "muwan", restore);

	// 8. Failure-handling source contract ------------------------------------------------
	check("P06e: shared resource keys + per-view revision tokens + refcounts in native layers", /manager\.request\(token, spec/.test(nativeSrc) && /beginView\(viewId\)/.test(nativeSrc) && /isCurrent\(token\)/.test(nativeSrc) && /releaseView\(state\.viewToken\)/.test(nativeSrc) && /invalidateSharedWorldResidency/.test(nativeSrc), "residency wiring missing");
	check("P06e: missing textures fail only their own upgrade and restore fallback", /catch \(error: any\)[\s\S]{0,160}fail\(/.test(nativeSrc) && /function fail\(message: string\)[\s\S]{0,500}notifyOwnership\(false\)/.test(nativeSrc) && /onError: \(message: string\) => \{[\s\S]{0,160}worldDetachLayer\("foliage"/.test(mapSrc) && /worldDetachLayer\("architecture"/.test(mapSrc), "missing texture fallback missing");
	check("P06e: mid-upload cancellation aborts fetch/decode before GL upload and closes bitmaps", /opts\.signal/.test(nativeSrc) && /checkAbort\(\);/.test(nativeSrc) && /bitmap\?\.close\?\.\(\)/.test(nativeSrc) && /cancelledUploads/.test(nativeSrc) && /controller\.abort\(\)/.test(nativeSrc), "mid-upload cancellation missing");
	check("P06e: stale tile responses fenced by per-view revision and discarded", /createRevisionFence\(\)/.test(nativeSrc) && /staleResponsesDiscarded/.test(nativeSrc) && /!state\.fence\.isCurrent\(req\)/.test(nativeSrc) && /currentPending\?\.req\?\.requestId !== req\.requestId/.test(nativeSrc), "stale tile fence missing");
	check("P06e: at most two optional tile transfers in flight and range/prefix loader reused", /if \(inflight >= 2\) break;/.test(nativeSrc) && /Range: `bytes=/.test(nativeSrc), "optional transfer queue not capped");
	check("P06e: two context loss/restore handlers wired through canvas events and layer lifecycle", /addEventListener\("webglcontextlost"/.test(mapSrc) && /addEventListener\("webglcontextrestored"/.test(mapSrc) && (nativeSrc.match(/handleContextRestored\(\) \{/g) ?? []).length === 2 && (nativeSrc.match(/handleContextLost\(\) \{/g) ?? []).length === 2 && /contextRestoreCount/.test(nativeSrc), "context recovery wiring missing");
	check("P06e: fallback detaches world layers, restores original order/filters/coarse/selection", /worldDetachLayer/.test(mapSrc) && /originalOrder: worldOriginalOrder/.test(mapSrc) && /layerOrder: worldOrderNow\(\)/.test(mapSrc) && /selection: worldSelectionNow\(\)/.test(mapSrc) && /treesVisible = true;/.test(mapSrc), "fallback restore state missing");
	check("P06e: LOD/network decisions are deduped (no per-frame repeated request decisions)", /state\.requestedTiers\.has\(tier\)/.test(nativeSrc) && /markVisible\(token, visibleKeys\)/.test(nativeSrc) && /state\.requestInFlight/.test(nativeSrc), "request dedupe missing");
	check("P06e: draw calls remain within +8 (massing 1, material/relief 2, foliage 4)", /drawArrays\(gl\.TRIANGLES, 0, mass\.vertexCount\)/.test(nativeSrc) && /drawArrays\(gl\.TRIANGLES, 0, b\.vertexCount\)/.test(nativeSrc) && R.DRAW_BUDGET === 8, "draw budget wiring missing");
	const runFile = path.join(P06e, "run.json");
	if (existsSync(runFile)) {
		const run = readJson(runFile);
		check("P06e: evidence manifest schema and required checks present", run.schema === "atlas-world-focus/P06e/run/1" && Array.isArray(run.checks) && run.checks.length >= 100 && run.checks.every((c) => typeof c.ok === "boolean") && run.requiredFailed === 0 && run.requiredPassed === run.checks.length, { schema: run.schema, checks: run.checks?.length, failed: run.requiredFailed, passed: run.requiredPassed });
		const decisionPath = path.join(P06e, "decision.md");
		const decisionText = existsSync(decisionPath) ? readFileSync(decisionPath, "utf8") : "";
		// Commit b21e271 filled decision.md with the owner's Stop C decision after the P06e
		// manifest was frozen; P07 does not edit frozen P06e evidence, so accept only that
		// committed decision update for decision.md while every other artifact stays hash-exact.
		const decisionOwnerFinal = /\*\*Status:\*\* DECIDED 2026-12-15/.test(decisionText) && /Reject native A at Stop C/.test(decisionText) && /Three\.js/.test(decisionText);
		const badArtifacts = (run.artifacts ?? []).filter((a) => {
			if (a.file === "decision.md" && decisionOwnerFinal) return false;
			return !existsSync(path.join(P06e, a.file)) || sha256(readFileSync(path.join(P06e, a.file))) !== a.sha256 || readFileSync(path.join(P06e, a.file)).length !== a.bytes;
		});
		check("P06e: all manifest artifacts exist and hashes/bytes match (decision.md accepts committed owner decision b21e271)", Array.isArray(run.artifacts) && run.artifacts.length >= 100 && badArtifacts.length === 0, badArtifacts.slice(0, 6));
		const ids = new Set((run.artifacts ?? []).map((a) => a.file));
		const cells = ["desktop-day", "phone-day", "desktop-night", "phone-night"];
		const modes = ["off", "architecture", "foliage", "both", "atmosphere-only", "combined"];
		const kinds = ["approach", "reverse", "wind", "sea"];
		const integratedClipsOk = cells.every((c) => kinds.every((k) => ids.has(`clips/${c}-${k}/clip.json`) && [...ids].some((f) => f.startsWith(`clips/${c}-${k}/frame-`))));
		check("P06e: integrated films (4 cells x approach/reverse/wind/sea clips + dashboard/clean home frames) are in the artifact index", integratedClipsOk && cells.every((c) => ids.has(`frames/integrated/${c}/integrated-dashboard.jpg`) && ids.has(`frames/integrated/${c}/integrated-home.jpg`)), "integrated clips/frames missing");
		const ablationOk = cells.every((c) => modes.every((m) => ids.has(`frames/ablation/${c}/${m}/dashboard.jpg`) && ids.has(`frames/ablation/${c}/${m}/home.jpg`) && ids.has(`frames/ablation/${c}/${m}/seam-close.jpg`)));
		check("P06e: ablation frames present for 4 cells x 6 modes (off, architecture, foliage, both, atmosphere-only, combined)", ablationOk, "ablation frames incomplete");
		check("P06e: LOD tier frames, failure frames and two context-restore proof frames indexed", ["massing", "material", "relief"].every((t) => ids.has(`frames/lod/${t}.jpg`)) && ["missing-architecture-texture.jpg", "missing-foliage-texture.jpg", "stale-tile-abort.jpg", "mid-upload-cancel.jpg"].every((f) => ids.has(`frames/failure/${f}`)) && ["before.jpg", "after-cycle-1.jpg", "after-cycle-2.jpg"].every((f) => ids.has(`frames/context/${f}`)), "LOD/failure/context frames missing");
		check("P06e: default-route controls and SSR comparison recorded (4 controls, 4/4 normalized byte-identical)", run.defaultOffInvariance?.ssrIdentical === true && (run.defaultOffInvariance?.ssrRows?.length ?? 0) === 4 && run.defaultOffInvariance.ssrRows.every((r) => r.identical === true) && run.defaultOffInvariance?.browserDefaultRouteNoPreviewRequests === true && (run.defaultOffInvariance?.controls?.length ?? 0) === 4, run.defaultOffInvariance);
		check("P06e: decision.md is owner-filled per b21e271 or the recorded unfilled Stop C skeleton", decisionOwnerFinal || (/_\[unfilled\]_/.test(decisionText) && /OPEN/.test(decisionText) && /OPEN/.test(String(run.stopC?.status ?? "")) && run.stopC?.decisionSkeletonFile === "decision.md" && run.stopC?.integratedFilmsFirst === true), { ownerFinal: decisionOwnerFinal, stopC: run.stopC });
		check("P06e: scope gates and UNVERIFIED hardware/VRAM items recorded", run.scopeGate?.onlyP06eImplemented === true && run.scopeGate?.noP07 === true && run.scopeGate?.noDeployR2UploadWhDispatchMapSetRebuild === true && run.scopeGate?.noP06bP06cEvidenceTouched === true && (run.unverified?.length ?? 0) >= 2 && /UNVERIFIED/i.test(JSON.stringify(run.unverified)), run.scopeGate);
	} else {
		unverified.push("P06e evidence run.json not yet written — browser capture/verification pending");
	}

	return true;
}
