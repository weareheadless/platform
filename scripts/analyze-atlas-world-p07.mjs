#!/usr/bin/env node
/**
 * P07 deterministic evidence analysis (no browser, no network; reads saved frames/JSON only).
 *
 *   node scripts/analyze-atlas-world-p07.mjs
 *
 * Computes frame metrics and B-on/off visibility diffs, verifies probe/GL/sentinel/context/
 * teardown/network/SSR checks from capture.json, then writes:
 *   docs/evidence/atlas-world-focus/P07/checks/visual-metrics.json
 *   docs/evidence/atlas-world-focus/P07/run.json
 * Output is restricted to P07. Any failed required check exits nonzero.
 */
import { createRequire } from "node:module";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

const requireSharp = createRequire("/home/admin/headless-platform/");
const sharp = requireSharp("sharp");
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const P07 = path.join(ROOT, "docs", "evidence", "atlas-world-focus", "P07");
const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
const shaFile = (p) => sha256(readFileSync(p));
const absP = (rel) => path.join(P07, rel);
const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));
const r4 = (n) => Math.round(n * 10000) / 10000;
const r6 = (n) => Math.round(n * 1e6) / 1e6;

const CELLS = ["desktop-day", "phone-day", "desktop-night", "phone-night"];

async function frameStats(file) {
	const meta = await sharp(file).metadata();
	const { data, info } = await sharp(file).removeAlpha().raw().toBuffer({ resolveWithObject: true });
	const w = info.width, h = info.height, c = info.channels, n = w * h;
	let sr = 0, sg = 0, sb = 0, sl = 0, sl2 = 0;
	const hist = new Array(32).fill(0);
	for (let i = 0; i < n; i += 1) {
		const i3 = i * c;
		const R = data[i3], G = data[i3 + 1], B = data[i3 + 2];
		const L = 0.2126 * R + 0.7152 * G + 0.0722 * B;
		sr += R; sg += G; sb += B; sl += L; sl2 += L * L;
		hist[Math.min(31, Math.floor(L / 8))] += 1;
	}
	const meanL = sl / n;
	const stdL = Math.sqrt(Math.max(0, sl2 / n - meanL * meanL));
	let entropy = 0;
	for (const count of hist) if (count > 0) { const p = count / n; entropy -= p * Math.log2(p); }
	return {
		width: w, height: h, channels: c, format: meta.format,
		bytes: statSync(file).size, sha256: shaFile(file),
		meanRGB: [r6(sr / n), r6(sg / n), r6(sb / n)], meanLuma: r6(meanL), stdLuma: r6(stdL), histogramEntropyBits: r4(entropy),
	};
}

async function diffFiles(fileA, fileB) {
	const A = await sharp(fileA).removeAlpha().raw().toBuffer({ resolveWithObject: true });
	const B = await sharp(fileB).removeAlpha().raw().toBuffer({ resolveWithObject: true });
	if (A.info.width !== B.info.width || A.info.height !== B.info.height) return { sameDimensions: false, a: [A.info.width, A.info.height], b: [B.info.width, B.info.height] };
	const w = A.info.width, h = A.info.height, c = A.info.channels;
	let sum = 0, max = 0, changed = 0, changedSum = 0;
	let x0 = w, y0 = h, x1 = -1, y1 = -1;
	for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) {
		const i3 = (y * w + x) * c;
		const dr = Math.abs(A.data[i3] - B.data[i3]);
		const dg = Math.abs(A.data[i3 + 1] - B.data[i3 + 1]);
		const db = Math.abs(A.data[i3 + 2] - B.data[i3 + 2]);
		const d = dr + dg + db;
		sum += d;
		const m = Math.max(dr, dg, db);
		if (m > max) max = m;
		if (m > 2) {
			changed += 1;
			changedSum += d;
			if (x < x0) x0 = x; if (x > x1) x1 = x;
			if (y < y0) y0 = y; if (y > y1) y1 = y;
		}
	}
	const pixels = w * h;
	return {
		sameDimensions: true, width: w, height: h, pixels,
		meanAbsDiff: r4(sum / (pixels * 3)), maxAbsDiff: max,
		changedPixels: changed, sharePixelsChanged: r4(changed / pixels),
		meanAbsDiffChanged: changed ? r4(changedSum / (changed * 3)) : 0,
		diffBBox: changed ? { x0, y0, x1, y1, width: x1 - x0 + 1, height: y1 - y0 + 1 } : null,
		unchangedShare: r4(1 - changed / pixels),
	};
}

function listFiles(dir, root = dir) {
	const out = [];
	for (const ent of readdirSync(dir, { withFileTypes: true })) {
		const p = path.join(dir, ent.name);
		if (ent.isDirectory()) out.push(...listFiles(p, root));
		else out.push(path.relative(root, p).split(path.sep).join("/"));
	}
	return out.sort();
}

async function main() {
	const capturePath = path.join(P07, "capture.json");
	if (!existsSync(capturePath)) throw new Error("capture.json missing; run scripts/capture-atlas-world-p07.mjs first");
	const cap = readJson(capturePath);
	mkdirSync(path.join(P07, "checks"), { recursive: true });
	const checks = [];
	const addCheck = (id, ok, detail = "") => {
		checks.push({ id, ok: Boolean(ok), detail: ok ? "" : String(typeof detail === "string" ? detail : JSON.stringify(detail)).slice(0, 1600) });
		if (!ok) console.error(`FAIL ${id}: ${typeof detail === "string" ? detail : JSON.stringify(detail).slice(0, 1000)}`);
	};
	const metrics = { schema: "atlas-world-focus/P07/metrics/1", generatedUtc: new Date().toISOString(), cells: {}, probes: [], checks: [] };
	const statsCache = {};
	const getStats = async (rel) => {
		if (!rel) return null;
		if (statsCache[rel]) return statsCache[rel];
		const f = absP(rel);
		if (!existsSync(f)) return null;
		statsCache[rel] = { file: rel, ...(await frameStats(f)) };
		return statsCache[rel];
	};

	addCheck("capture-harness", cap.schema === "atlas-world-focus/P07/capture/1" && (cap.failures?.length ?? 1) === 0, cap.failures);
	addCheck("cells-present", Array.isArray(cap.cells) && cap.cells.length === 4 && CELLS.every((id) => cap.cells.some((c) => c.id === id)), (cap.cells ?? []).map((c) => c.id));

	const frames = [];
	const cellsById = new Map((cap.cells ?? []).map((c) => [c.id, c]));
	let framesOk = true;
	let allGlOk = true;
	let allSentOk = true;
	for (const id of CELLS) {
		const cell = cellsById.get(id);
		const isPhone = id.startsWith("phone-");
		const isNight = id.includes("night");
		if (!cell || cell.error) { addCheck(`cell-clean:${id}`, false, cell?.error ?? "missing"); framesOk = false; continue; }
		addCheck(`cell-clean:${id}`, (cell.errors?.length ?? 0) === 0 && (cell.consoleErrors?.length ?? 0) === 0 && (cell.network?.badResponses?.length ?? 1) === 0, { errors: cell.errors, consoleErrors: cell.consoleErrors, badResponses: cell.network?.badResponses });
		const dash = cell.files?.dashboard;
		const seam = cell.files?.seam;
		const off = cell.files?.seamBOff;
		const dashSt = await getStats(dash?.file);
		const seamSt = await getStats(seam?.file);
		const offSt = await getStats(off?.file);
		const frameOk = Boolean(dashSt && seamSt && offSt && dashSt.sha256 === dash.sha256 && seamSt.sha256 === seam.sha256);
		if (!frameOk) framesOk = false;
		addCheck(`frames-exist:${id}`, frameOk, { dash: dash?.file, seam: seam?.file, off: off?.file });
		const nonBlank = (st) => Boolean(st && st.stdLuma > 2 && st.meanLuma > 2 && st.histogramEntropyBits > 0.5);
		addCheck(`frames-nonblank:${id}`, nonBlank(dashSt) && nonBlank(seamSt), { dash: dashSt, seam: seamSt });
		addCheck(`frame-size:${id}`, dashSt?.width === (isPhone ? 780 : 1440) && seamSt?.width === (isPhone ? 780 : 1440) && dashSt?.height === (isPhone ? 1688 : 900) && seamSt?.height >= 700, { dash: [dashSt?.width, dashSt?.height], seam: [seamSt?.width, seamSt?.height] });
		const diff = await diffFiles(absP(seam.file), absP(off.file));
		const minShare = isNight ? 0.002 : 0.005;
		const diffOk = diff.sameDimensions && diff.sharePixelsChanged > minShare && diff.meanAbsDiff > 0.02;
		addCheck(`b-visible-on-off:${id}`, diffOk, diff);
		metrics.cells[id] = {
			clock: cell.clock, viewport: cell.viewport, dpr: cell.dpr,
			frames: { dashboard: { ...dash, ...dashSt }, seam: { ...seam, ...seamSt } },
			bOnOffDiff: diff,
			bOffFrame: { ...off, ...offSt },
			detailGainStdLuma: r4((seamSt?.stdLuma ?? 0) - (offSt?.stdLuma ?? 0)),
			shared: {
				ready: cell.stats?.shared?.ready, failed: cell.stats?.shared?.failed, error: cell.stats?.shared?.error,
				phase: cell.stats?.shared?.phase, frames: cell.stats?.shared?.frames, draws: cell.stats?.shared?.draws,
				triangles: cell.stats?.shared?.triangles, vertices: cell.stats?.shared?.vertices,
				glError: cell.stats?.shared?.glError, dayVisible: cell.stats?.shared?.dayVisible, opacity: cell.stats?.shared?.opacity,
				glState: cell.stats?.shared?.glState, framebuffer: cell.stats?.shared?.framebuffer,
				camera: cell.stats?.shared?.camera, projection: cell.stats?.shared?.projection,
				renderer: cell.stats?.shared?.renderer, library: cell.stats?.shared?.library,
				geometry: cell.stats?.shared?.geometry, foliage: cell.stats?.shared?.foliage, textures: cell.stats?.shared?.textures,
				ownership: cell.stats?.world?.ownership, coarseTreesDisabled: cell.stats?.world?.coarseTreesDisabled,
				fallbackEvents: cell.stats?.world?.fallbackEvents, context: cell.stats?.world?.context,
				orderRestored: cell.stats?.world?.orderRestored,
				timeline: cell.stats?.shared?.timeline, forbiddenCalls: cell.stats?.shared?.forbiddenCalls,
				disposed: cell.stats?.shared?.disposed, contextShared: cell.stats?.shared?.context,
				trees: cell.stats?.treesStats, maskedNativeQuery: cell.stats?.maskedNativeQuery,
			},
			sentinel: cell.sentinel,
			network: cell.network,
			perf: cell.perf,
		};
		for (const kind of ["dashboard", "seam"]) {
			const rec = kind === "dashboard" ? dash : seam;
			frames.push({ id: `${id}-${kind}`, cell: id, pose: kind, file: rec.file, bytes: rec.bytes, sha256: rec.sha256, probesHidden: true, pageErrors: (cell.errors?.length ?? 0), width: (kind === "dashboard" ? dashSt : seamSt)?.width, height: (kind === "dashboard" ? dashSt : seamSt)?.height });
		}
		// Per-cell GL/sentinel/draw/ownership checks.
		const sh = cell.stats?.shared;
		const ws = cell.stats?.world;
		const glOk = sh?.glState?.totalMismatches === 0 && sh?.glState?.constructorMismatches === 0 && sh?.glState?.passed === true &&
			sh?.glState?.boundaryFrames > 0 && sh?.glState?.lastPreDigest && sh?.glState?.lastPreDigest === sh?.glState?.lastPostDigest &&
			sh?.framebuffer?.checks > 0 && sh?.framebuffer?.failbacks === 0 && sh?.framebuffer?.lastBindingKind === "default" &&
			sh?.framebuffer?.matchedFrames === sh?.framebuffer?.checks && sh?.glError === 0;
		if (!glOk) allGlOk = false;
		addCheck(`gl-state-restore-cell:${id}`, glOk, { glState: sh?.glState, framebuffer: sh?.framebuffer, glError: sh?.glError });
		addCheck(`renderer-contract-cell:${id}`, sh?.renderer?.suppliedContext === true && sh?.renderer?.autoClear === false && sh?.renderer?.autoClearDisabled === true && sh?.renderer?.rendererSizeMutations === 0 && sh?.renderer?.pixelRatioMutations === 0 && sh?.renderer?.animationLoopMutations === 0 && sh?.renderer?.shadowMapEnabled === false && Object.values(sh?.forbiddenCalls ?? {}).every((v) => v === 0) && sh?.library?.version === "0.180.0" && sh?.library?.revision === "180" && sh?.library?.license === "MIT", { renderer: sh?.renderer, library: sh?.library, forbidden: sh?.forbiddenCalls });
		const sent = cell.sentinel;
		const sentOk = sent?.ok === true && sent?.label === "P07B-SENTINEL" && sent?.match?.match === true && sent?.match?.maxDelta === 0 &&
			JSON.stringify(sent?.match?.before) === "[255,0,255,255]" && JSON.stringify(sent?.match?.after) === "[255,0,255,255]" &&
			sent?.beforeRestoreMismatches === 0 && sent?.stateResetCalled === true && sent?.restoreCalled === true;
		if (!sentOk) allSentOk = false;
		addCheck(`sentinel-before-after:${id}`, sentOk, sent);
		addCheck(`draws-and-night-ownership:${id}`, isNight
			? sh?.dayVisible === false && sh?.draws >= 1 && sh?.draws < 3 && ws?.ownership?.masked === false && ws?.coarseTreesDisabled === true
			: sh?.dayVisible === true && sh?.draws >= 3 && sh?.draws <= 4 && ws?.ownership?.masked === true && ws?.ownership?.layers?.length >= 1 && ws?.ownership?.keys?.reliable === true && ws?.coarseTreesDisabled === true,
			{ dayVisible: sh?.dayVisible, draws: sh?.draws, triangles: sh?.triangles, ownership: ws?.ownership, coarse: ws?.coarseTreesDisabled });
		addCheck(`no-native-duplication-cell:${id}`, sh?.ready === true && sh?.failed === false && (ws?.fallbackEvents?.length ?? 0) === 0 && (cell.stats?.maskedNativeQuery?.matchingMaskedFeatures ?? 1) === 0 && Array.isArray(ws?.layerOrder) && ws.layerOrder.indexOf("atlas-world-shared") >= 0 && ws.layerOrder.indexOf("atlas-world-shared") < ws.layerOrder.indexOf("buildings-flat"), { maskedNativeQuery: cell.stats?.maskedNativeQuery, layerOrder: ws?.layerOrder, fallback: ws?.fallbackEvents });
		// Network: three after useful geography, fixture/kit/tree loaded, all 200.
		const net = cell.network;
		const perf = cell.perf;
		const handoverMark = perf?.marks?.find((m) => m.name === "atlas:handover")?.startTime ?? null;
		const threeEntries = (perf?.entries ?? []).filter((e) => /three\.(module|core)\.min\.js/.test(e.name));
		const threeStart = threeEntries.length ? Math.min(...threeEntries.map((e) => e.startTime)) : null;
		const tl = sh?.timeline ?? {};
		const afterGeography = handoverMark != null && threeStart != null && threeStart >= handoverMark - 5 && tl.dataLoadedAt >= handoverMark && tl.threeImportedAt >= tl.dataLoadedAt && tl.readyAt >= tl.threeImportedAt;
		metrics.cells[id].laziness = { handoverMark, threeStart, threeResourceEntries: threeEntries, timeline: tl, afterGeography };
		const assetResponsesOk = (() => {
			const rs = net?.assetResponses ?? [];
			const preview = rs.filter((r) => (r.kinds ?? []).some((k) => k === "fixture" || k === "kitTexture"));
			const trees = rs.filter((r) => (r.kinds ?? []).includes("treesArchive"));
			return preview.length === (net?.fixtureRequests ?? 0) + (net?.kitTextureRequests ?? 0) && preview.every((r) => r.status === 200) &&
				trees.length > 0 && trees.every((r) => r.status === 200 || r.status === 206) && (net?.badResponses?.length ?? 1) === 0;
		})();
		addCheck(`shared-lazy-three:${id}`, net?.threeRequests > 0 && net?.adapterRequests > 0 && net?.fixtureRequests > 0 && net?.kitTextureRequests > 0 && net?.treesArchiveRequests > 0 && assetResponsesOk && (net?.badResponses?.length ?? 0) === 0 && net?.nativeModuleRequests === 0 && afterGeography, { network: net, assetResponsesOk, lazy: metrics.cells[id].laziness });
	}
	addCheck("gl-state-restore", allGlOk, "one or more cells had GL state mismatch");
	addCheck("sentinel-before-after", allSentOk, "one or more cells failed sentinel before/after proof");
	addCheck("frames-desktop-phone-day-night", framesOk && frames.length >= 8 && CELLS.every((id) => ["dashboard", "seam"].every((k) => frames.some((f) => f.id === `${id}-${k}` && f.probesHidden === true && f.pageErrors === 0))), frames.map((f) => f.id));

	// ---- Matrix probes (DPR1 + DPR2, bearings/pitches/resize) ----
	const matrixProbes = [];
	const allProbeRecs = [];
	for (const cell of cap.cells ?? []) for (const p of cell.probes ?? []) allProbeRecs.push({ cell: cell.id, ...p });
	for (const p of cap.diagnostics?.probes ?? []) allProbeRecs.push({ cell: cap.diagnostics.id, ...p });
	for (const p of allProbeRecs) {
		const rec = {
			id: p.id, cell: p.cell, dpr: p.dpr, pixelRatio: p.canvas?.pixelRatio ?? null, canvas: p.canvas, viewport: p.viewport,
			zoom: p.zoom, pitch: p.pitch, bearing: p.bearing, visibleCount: p.visibleCount, pass: p.pass, limitPx: p.limitPx,
			maxVisibleErrorPx: p.maxVisibleErrorPx, maxErrorPx: p.maxErrorPx,
			probes: (p.probes ?? []).map((r) => ({ id: r.id, kind: r.kind, expectedKind: r.expectedKind, local: r.local, visible: r.visible, expectedVisible: r.expectedVisible, errorPx: r.errorPx, deltaPx: r.deltaPx, tileA: r.tileA, tileB: r.tileB })),
		};
		matrixProbes.push(rec);
	}
	metrics.probes = matrixProbes;
	const probeKinds = new Set(matrixProbes.flatMap((p) => p.probes.filter((r) => r.visible).map((r) => r.id)));
	const probeOk = matrixProbes.length >= 8 &&
		matrixProbes.every((p) => p.pass === true && p.visibleCount === 5 && p.maxVisibleErrorPx != null && p.maxVisibleErrorPx <= 1 && p.maxErrorPx <= 1) &&
		["origin", "east", "north", "raised", "seam"].every((id) => probeKinds.has(id)) &&
		matrixProbes.some((p) => p.dpr === 1) && matrixProbes.some((p) => p.dpr === 2) &&
		matrixProbes.some((p) => p.pixelRatio === 1) && matrixProbes.some((p) => p.pixelRatio === 2) &&
		new Set(matrixProbes.map((p) => p.bearing)).size >= 3 && new Set(matrixProbes.map((p) => p.pitch)).size >= 3 &&
		matrixProbes.some((p) => /resize/.test(p.id)) && matrixProbes.some((p) => /b\d/.test(p.id));
	const maxObservedProbeError = Math.max(...matrixProbes.map((p) => p.maxVisibleErrorPx ?? Infinity));
	addCheck("matrix-probes", probeOk, { count: matrixProbes.length, maxObservedProbeError, ids: matrixProbes.map((p) => [p.id, p.dpr, p.pixelRatio, p.maxVisibleErrorPx]) });
	metrics.maxObservedProbeErrorPx = maxObservedProbeError;

	// ---- Diagnostics DPR2: probes, context loss/restore, teardown ----
	const diag = cap.diagnostics;
	if (!diag || diag.error) {
		addCheck("diagnostics-clean", false, diag?.error ?? "missing diagnostics");
	} else {
		addCheck("diagnostics-clean", (diag.unexpectedPageErrors?.length ?? 1) === 0 && (diag.consoleErrors?.length ?? 0) === 0, { unexpected: diag.unexpectedPageErrors, console: diag.consoleErrors });
		addCheck("diagnostics-known-maplibre-context-race", (diag.knownMapLibreContextRaceErrors?.length ?? 0) >= 1, diag.knownMapLibreContextRaceErrors);
		addCheck("context-loss-restore", diag.lost?.shared?.contextLost === true && diag.lost?.world?.ownership?.masked === false && diag.lost?.world?.coarseTreesDisabled === false && diag.restored?.ok === true &&
			diag.afterRestore?.shared?.ready === true && diag.afterRestore?.shared?.glState?.totalMismatches === 0 && diag.afterRestore?.shared?.framebuffer?.failbacks === 0 && diag.afterRestore?.shared?.glError === 0 &&
			diag.afterRestore?.world?.ownership?.masked === true && diag.afterRestore?.world?.coarseTreesDisabled === true && diag.afterRestore?.probes?.pass === true,
			{ lost: diag.lost, restored: diag.restored, after: diag.afterRestore });
		const td = diag.teardown;
		const teardownOk = td?.hasLayerAfter === false && td?.stats?.phase === "disposed" && td?.stats?.ready === false && td?.stats?.onRemoveCount >= 1 &&
			(td?.stats?.disposed?.total ?? 0) > 0 && (td?.stats?.disposed?.doubleDispose ?? 1) === 0 &&
			td?.world?.ownership?.masked === false && td?.world?.coarseTreesDisabled === false && td?.filterHasOwnershipKeys === false &&
			(td?.stats?.context?.restoreCount ?? 0) >= 1;
		addCheck("teardown-dispose", teardownOk, td);
		metrics.diagnostics = { probes: diag.probes, before: diag.before, lost: diag.lost, restored: diag.restored, afterRestore: diag.afterRestore, teardown: diag.teardown, knownMapLibreContextRaceErrors: diag.knownMapLibreContextRaceErrors, unexpectedPageErrors: diag.unexpectedPageErrors };
	}

	// ---- Default-off / native A network isolation ----
	const dc = cap.defaultControl;
	const defaultRouteOk = Boolean(dc && !dc.error && dc.live === true && dc.useful === true && dc.state?.worldOn === false && dc.state?.atmosphere?.on === false &&
		dc.network?.threeRequests === 0 && dc.network?.adapterRequests === 0 && dc.network?.nativeModuleRequests === 0 &&
		dc.network?.fixtureRequests === 0 && dc.network?.kitTextureRequests === 0 && (dc.errors?.length ?? 1) === 0 && (dc.consoleErrors?.length ?? 1) === 0 && (dc.network?.badResponses?.length ?? 1) === 0);
	addCheck("default-route-zero-three", defaultRouteOk, { live: dc?.live, useful: dc?.useful, worldOn: dc?.state?.worldOn, atmosphere: dc?.state?.atmosphere, network: dc?.network, errors: dc?.errors, console: dc?.consoleErrors });
	const na = cap.nativeAControl;
	const nativeAOk = Boolean(na && !na.error && na.state?.world?.mode === "both" && na.state?.world?.architecture?.ready === true && na.state?.world?.architecture?.failed === false &&
		na.state?.world?.foliage?.ready === true && na.state?.world?.foliage?.failed === false && na.state?.world?.ownership?.masked === true && na.state?.world?.coarseTreesDisabled === true &&
		(na.state?.world?.fallbackEvents?.length ?? 1) === 0 && na.network?.threeRequests === 0 && na.network?.adapterRequests === 0 && na.network?.nativeModuleRequests > 0 &&
		(na.errors?.length ?? 1) === 0 && (na.consoleErrors?.length ?? 1) === 0 && (na.network?.badResponses?.length ?? 1) === 0);
	addCheck("native-a-zero-three", nativeAOk, { state: na?.state?.world, network: na?.network, errors: na?.errors, console: na?.consoleErrors });
	const sharedNetOk = CELLS.every((id) => {
		const c = cellsById.get(id);
		const m = metrics.cells[id]?.laziness;
		const n = c?.network;
		const rs = n?.assetResponses ?? [];
		const preview = rs.filter((r) => (r.kinds ?? []).some((k) => k === "fixture" || k === "kitTexture"));
		const trees = rs.filter((r) => (r.kinds ?? []).includes("treesArchive"));
		const assetsOk = preview.length === (n?.fixtureRequests ?? 0) + (n?.kitTextureRequests ?? 0) && preview.every((r) => r.status === 200) &&
			trees.length > 0 && trees.every((r) => r.status === 200 || r.status === 206) && (n?.badResponses?.length ?? 1) === 0;
		return Boolean(c && m?.afterGeography && n?.threeRequests > 0 && n?.adapterRequests > 0 && assetsOk);
	});
	addCheck("shared-route-three-after-geography", sharedNetOk, CELLS.map((id) => [id, metrics.cells[id]?.laziness]));

	// ---- SSR 4/4 vs committed-HEAD control ----
	const ssr = cap.ssr;
	const routes = (ssr?.rows ?? []).map((r) => ({
		route: r.route, status: r.status, controlStatus: r.controlStatus, identical: r.identical === true,
		sha256: r.sha256, bytes: r.bytes, controlSha256: r.controlSha256, controlNormalizedSha256: r.controlNormalizedSha256,
	}));
	const ssrOk = Boolean(ssr && ssr.allIdentical === true && routes.length === 4 && routes.every((r) => r.identical === true && r.status === 200 && r.controlStatus === 200));
	addCheck("default-ssr-4of4", ssrOk, ssr?.rows?.map((r) => ({ route: r.route, identical: r.identical, status: r.status, controlStatus: r.controlStatus })));

	// ---- Framebuffer policy (deterministic contract + live default-target observation) ----
	const fbLiveOk = CELLS.every((id) => metrics.cells[id]?.shared?.framebuffer?.checks > 0 && metrics.cells[id]?.shared?.framebuffer?.failbacks === 0 && metrics.cells[id]?.shared?.framebuffer?.lastBindingKind === "default" && metrics.cells[id]?.shared?.framebuffer?.lastAllowed === true && metrics.cells[id]?.shared?.framebuffer?.reachedThreeRenderTarget === undefined) &&
		diag?.afterRestore?.shared?.framebuffer?.failbacks === 0;
	addCheck("framebuffer-policy", fbLiveOk && diag?.afterRestore?.shared?.framebuffer?.lastBindingKind === "default", { cells: CELLS.map((id) => metrics.cells[id]?.shared?.framebuffer), diag: diag?.afterRestore?.shared?.framebuffer });

	const requiredOk = checks.every((c) => c.ok);
	const unverified = [
		"GPU/hardware and phone-device performance, FPS and driver VRAM are UNVERIFIED: all browser measurements are headed Chromium 145 + SwiftShader software WebGL2 on a shared Linux box.",
		"Phone viewport 390x844 DPR2 is a Chromium device emulation (mobile touch flags, MapLibre phone tier, canvas pixelRatio 1.5); physical phone hardware/budgets remain UNVERIFIED.",
		"Active non-default framebuffer fail-back is verified by pure policy/unit checks and source contract; the live MapLibre pass always targets the default framebuffer so that branch was not triggered live.",
		"Only P07a/P07b preview B lane evidence is recorded here (default-off ?world=shared|three); no P07c/P07d matched comparison or Stop D claim is made.",
		"The seam-close diagnostic pose calls map.setMaxZoom(22) beyond committed style maxZoom 17; it is a labelled harness diagnostic only.",
	];
	const network = {
		defaultRoute: {
			threeRequests: dc?.network?.threeRequests ?? null, adapterRequests: dc?.network?.adapterRequests ?? null, nativeModuleRequests: dc?.network?.nativeModuleRequests ?? null,
			fixtureRequests: dc?.network?.fixtureRequests ?? null, kitTextureRequests: dc?.network?.kitTextureRequests ?? null, treesArchiveRequests: dc?.network?.treesArchiveRequests ?? null,
			totalRequests: dc?.network?.totalRequests ?? null, assignment: dc?.network?.threeUrls ?? [],
		},
		nativeA: {
			threeRequests: na?.network?.threeRequests ?? null, adapterRequests: na?.network?.adapterRequests ?? null, nativeModuleRequests: na?.network?.nativeModuleRequests ?? null,
			fixtureRequests: na?.network?.fixtureRequests ?? null, kitTextureRequests: na?.network?.kitTextureRequests ?? null, treesArchiveRequests: na?.network?.treesArchiveRequests ?? null,
			totalRequests: na?.network?.totalRequests ?? null,
		},
		sharedRoute: {
			threeRequests: metrics.cells["desktop-day"]?.network?.threeRequests ?? 0,
			adapterRequests: metrics.cells["desktop-day"]?.network?.adapterRequests ?? 0,
			threeRequestsAfterUsefulGeography: sharedNetOk,
			cells: Object.fromEntries(CELLS.map((id) => [id, {
				threeRequests: metrics.cells[id]?.network?.threeRequests, adapterRequests: metrics.cells[id]?.network?.adapterRequests,
				fixtureRequests: metrics.cells[id]?.network?.fixtureRequests, kitTextureRequests: metrics.cells[id]?.network?.kitTextureRequests,
				treesArchiveRequests: metrics.cells[id]?.network?.treesArchiveRequests,
				threeUrls: metrics.cells[id]?.network?.threeUrls,
				laziness: metrics.cells[id]?.laziness,
			}])),
		},
	};

	// ---- Artifacts + run.json ----
	metrics.checks = checks;
	writeFileSync(path.join(P07, "checks", "visual-metrics.json"), JSON.stringify(metrics, null, 2) + "\n");
	const artifactFiles = listFiles(P07).filter((f) => f !== "run.json");
	const artifacts = artifactFiles.map((f) => ({ file: f, bytes: statSync(absP(f)).size, sha256: shaFile(absP(f)) }));
	const run = {
		schema: "atlas-world-focus/P07/run/1",
		generatedUtc: new Date().toISOString(),
		branch: cap.build?.branch ?? null,
		head: cap.build?.head ?? null,
		base: cap.base ?? null,
		browser: cap.build?.browser ?? null,
		scope: "P07a dependency pin + default-off preview door + P07b lazy shared-context Three.js B preview (only; no P07c/P07d, no commit/deploy/R2 spend)",
		checks,
		passed: checks.filter((c) => c.ok).length,
		failed: checks.filter((c) => !c.ok).length,
		matrixProbes,
		maxObservedProbeErrorPx: maxObservedProbeError,
		defaultOffInvariance: { ssrIdentical: ssrOk, controlBase: ssr?.controlBase ?? null, controlPrefixNormalized: ssr?.controlPrefixNormalized ?? null, normalizationNote: ssr?.normalizationNote ?? null, routes },
		network,
		frames,
		cells: metrics.cells,
		diagnostics: metrics.diagnostics ?? null,
		captureFailures: cap.failures ?? [],
		unverified,
		stopD: "NOT_CLAIMED_P07B_ONLY",
		artifacts,
	};
	writeFileSync(path.join(P07, "run.json"), JSON.stringify(run, null, 2) + "\n");
	console.log(JSON.stringify({
		passed: run.passed, failed: run.failed, total: checks.length,
		maxObservedProbeErrorPx: maxObservedProbeError,
		ssrIdentical: ssrOk,
		frameDiff: Object.fromEntries(CELLS.map((id) => [id, metrics.cells[id]?.bOnOffDiff?.sharePixelsChanged ?? null])),
		failures: checks.filter((c) => !c.ok),
	}, null, 2));
	return requiredOk ? 0 : 1;
}

const code = await main().catch((e) => { console.error(String(e?.stack ?? e)); return 1; });
process.exit(code);
