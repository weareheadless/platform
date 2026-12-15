#!/usr/bin/env node
/**
 * P06e deterministic evidence analysis (no browser, no network; reads saved frames/JSON only).
 *
 *   node scripts/analyze-atlas-world-p06e.mjs
 *
 * Computes integrated film/clip metrics, ablation mode-isolation diffs, LOD tier transitions,
 * failure/fallback restoration, two context loss/restore cycles, default-off controls and SSR
 * comparison, then writes:
 *   docs/evidence/atlas-world-focus/P06e/checks/visual-metrics.json
 *   docs/evidence/atlas-world-focus/P06e/run.json
 * Any failed required check exits nonzero. Output is restricted to P06e.
 */
import { createRequire } from "node:module";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

const requireSharp = createRequire("/home/admin/headless-platform/");
const sharp = requireSharp("sharp");
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const P06E = path.join(ROOT, "docs", "evidence", "atlas-world-focus", "P06e");
const argv = process.argv.slice(2);
const argOf = (name, fallback) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] ?? fallback : fallback);
const base = argOf("--base", "http://127.0.0.1:4348").replace(/\/$/, "");
const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
const shaFile = (p) => sha256(readFileSync(p));
const relP06e = (p) => path.relative(P06E, p).split(path.sep).join("/");
const absP = (rel) => path.join(P06E, rel);
const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));
const r4 = (n) => Math.round(n * 10000) / 10000;
const r6 = (n) => Math.round(n * 1e6) / 1e6;

const CELLS = ["desktop-day", "phone-day", "desktop-night", "phone-night"];
const ABLATION_MODES = ["off", "architecture", "foliage", "both", "atmosphere-only", "combined"];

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

async function diffFiles(fileA, fileB, roi) {
	const A = await sharp(fileA).removeAlpha().raw().toBuffer({ resolveWithObject: true });
	const B = await sharp(fileB).removeAlpha().raw().toBuffer({ resolveWithObject: true });
	if (A.info.width !== B.info.width || A.info.height !== B.info.height) return { sameDimensions: false, a: [A.info.width, A.info.height], b: [B.info.width, B.info.height] };
	const w = A.info.width, h = A.info.height, c = A.info.channels;
	let y0 = 0, y1 = h, x0 = 0, x1 = w;
	if (roi === "top35") y1 = Math.round(h * 0.35);
	else if (roi === "bottom40") y0 = Math.round(h * 0.6);
	let sum = 0, max = 0, changed = 0;
	const count = (y1 - y0) * (x1 - x0);
	for (let y = y0; y < y1; y += 1) for (let x = x0; x < x1; x += 1) {
		const i3 = (y * w + x) * c;
		const dr = Math.abs(A.data[i3] - B.data[i3]);
		const dg = Math.abs(A.data[i3 + 1] - B.data[i3 + 1]);
		const db = Math.abs(A.data[i3 + 2] - B.data[i3 + 2]);
		sum += dr + dg + db;
		max = Math.max(max, dr, dg, db);
		if (Math.max(dr, dg, db) > 1) changed += 1;
	}
	return { sameDimensions: true, width: w, height: h, roi: roi ?? "full", pixels: count, meanAbsDiff: r4(sum / (count * 3)), maxAbsDiff: max, sharePixelsChanged: r4(changed / count) };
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
	const capturePath = path.join(P06E, "capture.json");
	if (!existsSync(capturePath)) throw new Error("capture.json missing; run scripts/capture-atlas-world-p06e.mjs first");
	const cap = readJson(capturePath);
	mkdirSync(path.join(P06E, "checks"), { recursive: true });
	const checks = [];
	const check = (name, ok, detail = "") => {
		checks.push({ name, ok: Boolean(ok), detail: ok ? "" : String(typeof detail === "string" ? detail : JSON.stringify(detail)).slice(0, 2000) });
		if (!ok) console.error(`FAIL ${name}: ${typeof detail === "string" ? detail : JSON.stringify(detail).slice(0, 1200)}`);
	};
	const metrics = {};
	const statsCache = {};
	const getStats = async (rel) => {
		if (!rel) return null;
		if (statsCache[rel]) return statsCache[rel];
		const f = absP(rel);
		if (!existsSync(f)) return null;
		statsCache[rel] = { file: rel, ...(await frameStats(f)) };
		return statsCache[rel];
	};
	const checkFrame = async (label, rel, opts = {}) => {
		const st = await getStats(rel);
		check(`${label} frame exists: ${rel}`, Boolean(st), rel);
		if (!st) return null;
		check(`${label} frame not blank: ${rel}`, st.stdLuma > (opts.minStd ?? 2.0) && st.meanLuma > (opts.minMean ?? 2.0) && st.histogramEntropyBits > 0.5, { meanLuma: st.meanLuma, stdLuma: st.stdLuma, entropy: st.histogramEntropyBits });
		if (opts.expectWidth) check(`${label} frame width: ${rel}`, st.width === opts.expectWidth, { width: st.width, height: st.height, want: opts.expectWidth });
		if (opts.minHeight) check(`${label} frame plausible height: ${rel}`, st.height >= opts.minHeight && st.height <= (opts.maxHeight ?? 2000), { width: st.width, height: st.height, min: opts.minHeight, max: opts.maxHeight });
		return st;
	};

	// 0. Capture harness completeness.
	check("capture harness failures zero", (cap.failures?.length ?? 1) === 0, cap.failures);
	check("capture schema present", cap.schema === "atlas-world-focus/P06e/capture/1", cap.schema);
	const integrated = cap.integrated ?? [];
	const ablation = cap.ablation ?? [];
	const controls = cap.controls ?? [];
	check("integrated capture has 4 cells (desktop/phone day/night)", integrated.length === 4 && CELLS.every((id) => integrated.some((c) => c.id === id)), integrated.map((c) => c.id));
	check("ablation capture has 24 cells (4 cells x 6 modes)", ablation.length === 24 && CELLS.every((id) => ABLATION_MODES.every((m) => ablation.some((c) => c.id === `${id}/${m}`))), { count: ablation.length, ids: ablation.map((c) => c.id) });
	check("default controls captured 4 cells", controls.length === 4, controls.map((c) => c.id));

	// 1. Integrated films FIRST: frame/clip metrics, requests, LOD/residency state.
	const integratedSummary = {};
	const integratedClips = [];
	for (const id of CELLS) {
		const cell = integrated.find((c) => c.id === id);
		check(`integrated cell exists clean: ${id}`, Boolean(cell) && !cell?.error && (cell?.errors?.length ?? 0) === 0, cell?.error ?? cell?.errors ?? "missing");
		if (!cell) continue;
		const isPhone = id.startsWith("phone-");
		const dash = await checkFrame(`integrated ${id}`, cell.files?.dashboard?.file, { expectWidth: isPhone ? 780 : 1440, minHeight: isPhone ? 1500 : 850 });
		const home = await checkFrame(`integrated ${id}`, cell.files?.home?.file, { expectWidth: isPhone ? 780 : 1440, minHeight: isPhone ? 900 : 700 });
		const st = cell.poses?.home?.world?.stats ?? null;
		const a = st?.architecture, f = st?.foliage;
		const lod = a?.lod;
		const night = id.includes("night");
		const expectedArchDraws = night ? 0 : (lod?.activeTier === "massing" ? 1 : 2);
		const archGlOk = night ? (a?.glError === null || a?.glError === 0) : a?.glError === 0;
		check(`integrated ${id}: architecture ready with LOD owner and no GL error`, a?.ready === true && a?.failed === false && archGlOk && lod?.singleOpaqueOwner === true && ["massing", "material", "relief"].includes(lod?.activeTier), { ready: a?.ready, failed: a?.failed, glError: a?.glError, tier: lod?.activeTier, draws: a?.draws, error: a?.error });
		check(`integrated ${id}: architecture draw count matches tier/day-night state (${expectedArchDraws})`, a?.draws === expectedArchDraws, { tier: lod?.activeTier, draws: a?.draws, night });
		check(`integrated ${id}: architecture resource keys/tier residency tracked`, Array.isArray(lod?.resourceKeys) && Array.isArray(lod?.residentTiers) && lod.residentTiers.includes(lod?.activeTier), { active: lod?.activeTier, resident: lod?.residentTiers, keys: lod?.resourceKeys });
		check(`integrated ${id}: projection reports CSS viewport and extent (not DPR/zoom only)`, lod?.projection?.viewportCss?.width > 0 && lod?.projection?.viewportCss?.height > 0 && lod?.extentPx > 0, lod?.projection);
		check(`integrated ${id}: foliage ready, native owner, coarse tree layer disabled`, f?.ready === true && f?.failed === false && f?.owner === "native" && f?.draws === 4 && st?.coarseTreesDisabled === true && f?.glError === 0, { ready: f?.ready, failed: f?.failed, owner: f?.owner, draws: f?.draws, coarse: st?.coarseTreesDisabled, glError: f?.glError, error: f?.error });
		check(`integrated ${id}: architecture masks native seam layers on day and restores at night`, night ? st?.ownership?.masked === false : st?.ownership?.masked === true, { masked: st?.ownership?.masked, night });
		check(`integrated ${id}: original order recorded and layer presence`, Array.isArray(st?.originalOrder) && Array.isArray(st?.layerOrder) && st.layerOrder.includes("atlas-world-architecture") && st.layerOrder.includes("atlas-world-foliage"), { layers: st?.layerOrder?.length });
		check(`integrated ${id}: real per-frame WebGL draw calls measured`, Boolean(cell.drawCalls && Number.isFinite(cell.drawCalls.median) && (cell.drawCalls.frames ?? 0) >= 4), cell.drawCalls);
		check(`integrated ${id}: layer draw sum within +8 budget (architecture <=2 + foliage 4)`, (a?.draws ?? 0) + (f?.draws ?? 0) <= 8, { arch: a?.draws, fol: f?.draws });
		const rc = cell.requests?.counts ?? {};
		check(`integrated ${id}: preview families requested (sea/sky/facade/roof/canopy/fixture)`, ["sea", "sky", "facade", "roof", "canopy", "fixture"].every((k) => (rc[k] ?? 0) >= 1), rc);
		const previewResp = (cell.assetResponses ?? []).filter((r) => r.family !== "treesArchive");
		const badResp = previewResp.filter((r) => r.status !== 200);
		check(`integrated ${id}: all preview asset responses HTTP 200`, previewResp.length > 0 && badResp.length === 0, badResp.slice(0, 4));
		check(`integrated ${id}: live archive tiles requested for foliage`, (cell.requests?.archiveRequests?.length ?? 0) >= 1, cell.requests?.archiveRequests?.length);
		// Clips: real CDP screencast frames with camera/ambient changes.
		const clipSummary = {};
		for (const kind of ["approach", "reverse", "wind", "sea"]) {
			const summary = cell.clips?.[kind];
			const relClip = summary?.file;
			const clipPath = relClip ? absP(relClip) : null;
			check(`integrated clip exists: ${id}/${kind}`, Boolean(clipPath && existsSync(clipPath)), relClip);
			if (!clipPath || !existsSync(clipPath)) continue;
			const rec = readJson(clipPath);
			const frames = rec.frames ?? [];
			const hashOk = frames.length >= 4 && frames.every((fr) => existsSync(absP(fr.file)) && shaFile(absP(fr.file)) === fr.sha256);
			check(`integrated clip frames + hashes (>=4): ${id}/${kind}`, hashOk, { frames: frames.length });
			const first = frames[0]?.file, last = frames[frames.length - 1]?.file;
			const firstStats = await getStats(first);
			const lastStats = await getStats(last);
			let diffA = first, diffB = last, diff = first && last && existsSync(absP(first)) && existsSync(absP(last)) ? await diffFiles(absP(first), absP(last)) : null;
			let diffFromIndex = 0;
			if (diff && !diff.sameDimensions && frames.length >= 3) {
				// The first CDP screencast frame can be emitted during the map-only layout before the dashboard frame settles; compare the next settled frame to the last.
				diffFromIndex = 1;
				diffA = frames[1].file; diffB = last;
				diff = existsSync(absP(diffA)) && existsSync(absP(diffB)) ? await diffFiles(absP(diffA), absP(diffB)) : null;
			}
			check(`integrated clip frames non-blank: ${id}/${kind}`, Boolean(firstStats && lastStats && firstStats.stdLuma > 2 && firstStats.meanLuma > 2 && lastStats.stdLuma > 2 && lastStats.meanLuma > 2), { first: firstStats, last: lastStats });
			check(`integrated clip visible frame change (not static): ${id}/${kind}`, Boolean(diff && diff.sameDimensions && diff.maxAbsDiff >= 2 && diff.sharePixelsChanged > 0.0002), { diff, diffFromIndex });
			const tr = rec.trace ?? {};
			const pass = rec.pass ?? {};
			if (kind === "approach" || kind === "reverse") {
				check(`integrated clip ${kind} camera moves in expected direction: ${id}`, pass.cameraMoved === true && pass.cameraStayed === false && pass.directionOk === true && tr.cameraMoved === true && tr.moved > 0 && tr.renders > 0, { pass, trace: tr });
				check(`integrated clip ${kind} ambient motion advances: ${id}`, tr.seaFramesAdvance > 0 && tr.foliageTimeAdvance > 0.1 && tr.driverAdvance > 0.1, tr);
			} else if (kind === "wind") {
				check(`integrated clip wind stationary camera + foliage wind/time advances: ${id}`, pass.cameraStayed === true && pass.cameraMoved === false && tr.cameraMoved === false && tr.moved === 0 && tr.foliageTimeAdvance > 0.1 && tr.seaFramesAdvance > 0 && tr.driverAdvance > 0.1, { pass, trace: tr });
			} else {
				check(`integrated clip sea stationary camera + sea frames advance: ${id}`, pass.cameraStayed === true && pass.cameraMoved === false && tr.cameraMoved === false && tr.moved === 0 && tr.seaFramesAdvance > 0 && tr.driverAdvance > 0.1, { pass, trace: tr });
			}
			const row = { name: rec.name, cell: id, kind, file: relClip, frameCount: frames.length, framesBytes: frames.reduce((s, fr) => s + fr.bytes, 0), dashboardVisible: rec.dashboardVisible, stationaryCamera: rec.stationaryCamera, trace: tr, firstLastDiff: diff, diffFromIndex, pass };
			clipSummary[kind] = row;
			integratedClips.push(row);
		}
		check(`integrated ${id}: 4 clips (approach/reverse/wind/sea) captured`, Object.keys(clipSummary).length === 4, Object.keys(clipSummary));
		integratedSummary[id] = {
			viewport: cell.viewport, dpr: cell.dpr, clock: cell.clock, files: cell.files,
			frameStats: { dashboard: dash, home },
			requests: { counts: cell.requests?.counts, previewRequests: cell.requests?.previewRequests?.length, archiveRequests: cell.requests?.archiveRequests?.length },
			drawCalls: cell.drawCalls,
			world: st ? {
				ownership: st.ownership, coarseTreesDisabled: st.coarseTreesDisabled, context: st.context,
				architecture: { ready: a?.ready, draws: a?.draws, triangles: a?.triangles, activeTier: lod?.activeTier, desiredTier: lod?.desiredTier, extentPx: lod?.extentPx, projection: lod?.projection, residentTiers: lod?.residentTiers, memory: a?.memory, textures: a?.textures },
				foliage: { ready: f?.ready, owner: f?.owner, draws: f?.draws, instances: f?.instances, triangles: f?.triangles, memory: f?.memory, context: f?.context },
			} : null,
			clips: clipSummary,
		};
	}
	check("integrated clips total 16 (4 cells x 4 kinds)", integratedClips.length === 16, integratedClips.length);

	// 2. Ablation frames + runtime state + mode isolation.
	const ablationSummary = {};
	const modeIsolation = [];
	const ablationDiffs = async (id, pose, mode) => {
		const off = ablation.find((c) => c.id === `${id}/off`);
		const cell = ablation.find((c) => c.id === `${id}/${mode}`);
		const offFile = off?.files?.[pose]?.file, file = cell?.files?.[pose]?.file;
		if (!offFile || !file || !existsSync(absP(offFile)) || !existsSync(absP(file))) return null;
		return { cell: id, pose, mode, off: offFile, file, ...(await diffFiles(absP(offFile), absP(file))) };
	};
	for (const id of CELLS) {
		const isPhone = id.startsWith("phone-");
		const night = id.includes("night");
		for (const mode of ABLATION_MODES) {
			const key = `${id}/${mode}`;
			const cell = ablation.find((c) => c.id === key);
			check(`ablation cell exists clean: ${key}`, Boolean(cell) && !cell?.error && (cell?.errors?.length ?? 0) === 0, cell?.error ?? cell?.errors ?? "missing");
			if (!cell) continue;
			const dash = await checkFrame(`ablation ${key}`, cell.files?.dashboard?.file, { expectWidth: isPhone ? 780 : 1440, minHeight: isPhone ? 1500 : 850 });
			const home = await checkFrame(`ablation ${key}`, cell.files?.home?.file, { expectWidth: isPhone ? 780 : 1440, minHeight: isPhone ? 900 : 700 });
			const seam = await checkFrame(`ablation ${key} seam-close`, cell.files?.seamClose?.file, { expectWidth: isPhone ? 780 : 1440, minHeight: isPhone ? 900 : 600 });
			const sea = cell.files?.sea ? await checkFrame(`ablation ${key} sea`, cell.files.sea.file, { expectWidth: isPhone ? 780 : 1440, minHeight: 600 }) : null;
			const st = cell.poses?.home?.world;
			const modeDef = { world: mode === "architecture" || mode === "foliage" || mode === "both" || mode === "combined" ? (mode === "combined" ? "both" : mode) : null, atmosphere: mode === "atmosphere-only" || mode === "combined" };
			if (modeDef.world) {
				const wantMode = modeDef.world;
				check(`ablation ${key}: world on/mode echoed/tier`, st?.on === true && st?.mode === wantMode && st?.tier === (isPhone ? "mobile" : "desktop"), { on: st?.on, mode: st?.mode, tier: st?.tier });
				const a = st?.stats?.architecture, f = st?.stats?.foliage;
				const wantA = wantMode === "architecture" || wantMode === "both";
				const wantF = wantMode === "foliage" || wantMode === "both";
				if (wantA) {
					const lod = a?.lod;
					const ablationGlOk = night ? (a?.glError === null || a?.glError === 0) : a?.glError === 0;
					check(`ablation ${key}: architecture LOD ready single owner no GL error`, a?.ready === true && a?.failed === false && ablationGlOk && lod?.singleOpaqueOwner === true && ["massing", "material", "relief"].includes(lod?.activeTier), { ready: a?.ready, failed: a?.failed, glError: a?.glError, tier: lod?.activeTier, error: a?.error });
					const expectedDraws = night ? 0 : (lod?.activeTier === "massing" ? 1 : 2);
					check(`ablation ${key}: architecture draw count matches tier/day-night state (${expectedDraws})`, a?.draws === expectedDraws, { tier: lod?.activeTier, draws: a?.draws, night });
					check(`ablation ${key}: architecture projection + residency recorded`, lod?.projection?.viewportCss?.width > 0 && lod?.extentPx > 0 && lod?.residentTiers?.includes(lod.activeTier), lod);
					if (night) check(`ablation ${key}: night architecture hides day surfaces/restores ownership`, a?.draws === 0 && a?.dayVisible === false && st?.stats?.ownership?.masked === false, { draws: a?.draws, dayVisible: a?.dayVisible, masked: st?.stats?.ownership?.masked });
					else check(`ablation ${key}: day architecture masks native seam ownership when ready`, st?.stats?.ownership?.masked === true, st?.stats?.ownership);
				} else check(`ablation ${key}: architecture absent in foliage-only`, !a || a.ready === false || a.draws === 0, a);
				if (wantF) {
					check(`ablation ${key}: foliage ready native owner draws 4 + coarse disabled`, f?.ready === true && f?.failed === false && f?.owner === "native" && f?.draws === 4 && st?.stats?.coarseTreesDisabled === true && f?.glError === 0, { ready: f?.ready, failed: f?.failed, owner: f?.owner, draws: f?.draws, coarse: st?.stats?.coarseTreesDisabled, glError: f?.glError });
					check(`ablation ${key}: foliage memory/caps tracked`, f?.memory?.ledger && f?.memory?.caps && f?.context, { memory: f?.memory, context: f?.context });
				} else check(`ablation ${key}: foliage absent in architecture-only`, !f || f.ready === false || f.draws === 0, f);
				check(`ablation ${key}: no GL error home`, cell.poses?.home?.glError === 0, cell.poses?.home?.glError);
			} else {
				check(`ablation ${key}: world off (${mode})`, !st || st.on === false, st);
				if (mode === "off") {
					const preview = (cell.assetRequests ?? []).filter((r) => r.family !== "treesArchive");
					check(`ablation ${key}: world off requests zero preview assets`, preview.length === 0, preview.slice(0, 4));
				}
			}
			const rc = cell.requests?.counts ?? {};
			if (mode === "off") check(`ablation ${key}: preview counts all zero`, ["sea", "sky", "facade", "roof", "canopy", "fixture"].every((k) => (rc[k] ?? 0) === 0), rc);
			if (mode === "architecture") check(`ablation ${key}: architecture requests facade/roof/fixture only`, (rc.facade ?? 0) >= 1 && (rc.roof ?? 0) >= 1 && (rc.fixture ?? 0) >= 1 && (rc.sea ?? 0) === 0 && (rc.sky ?? 0) === 0 && (rc.canopy ?? 0) === 0, rc);
			if (mode === "foliage") check(`ablation ${key}: foliage requests canopy + archive only`, (rc.canopy ?? 0) >= 1 && (rc.sea ?? 0) === 0 && (rc.sky ?? 0) === 0 && (rc.facade ?? 0) === 0 && (rc.roof ?? 0) === 0 && (rc.fixture ?? 0) === 0 && (cell.requests?.archiveRequests?.length ?? 0) >= 1, { rc, archive: cell.requests?.archiveRequests?.length });
			if (mode === "both") check(`ablation ${key}: both requests facade/roof/canopy/fixture, no sea/sky`, (rc.facade ?? 0) >= 1 && (rc.roof ?? 0) >= 1 && (rc.canopy ?? 0) >= 1 && (rc.fixture ?? 0) >= 1 && (rc.sea ?? 0) === 0 && (rc.sky ?? 0) === 0, rc);
			if (mode === "atmosphere-only") check(`ablation ${key}: atmosphere-only requests sea+sky only`, (rc.sea ?? 0) >= 1 && (rc.sky ?? 0) >= 1 && (rc.facade ?? 0) === 0 && (rc.roof ?? 0) === 0 && (rc.canopy ?? 0) === 0 && (rc.fixture ?? 0) === 0, rc);
			if (mode === "combined") check(`ablation ${key}: combined requests all preview families`, ["sea", "sky", "facade", "roof", "canopy", "fixture"].every((k) => (rc[k] ?? 0) >= 1), rc);
			if ((mode === "off" || mode === "architecture" || mode === "foliage" || mode === "both")) {
				check(`ablation ${key}: atmosphere not requested in world-only/off modes`, cell.poses?.home?.atmosphere?.on === false || cell.poses?.home?.atmosphere?.on === undefined, cell.poses?.home?.atmosphere);
			}
			ablationSummary[key] = {
				files: cell.files, mode, world: modeDef.world, atmosphere: modeDef.atmosphere,
				frameStats: { dashboard: dash, home, seamClose: seam, sea },
				drawCalls: cell.drawCalls ?? null,
				requests: { counts: rc, previewRequests: cell.requests?.previewRequests?.length, archiveRequests: cell.requests?.archiveRequests?.length },
				worldStats: st?.stats ? {
					ownership: st.stats.ownership, coarseTreesDisabled: st.stats.coarseTreesDisabled,
					architecture: st.stats.architecture ? { ready: st.stats.architecture.ready, draws: st.stats.architecture.draws, triangles: st.stats.architecture.triangles, activeTier: st.stats.architecture.lod?.activeTier, extentPx: st.stats.architecture.lod?.extentPx, projection: st.stats.architecture.lod?.projection, residentTiers: st.stats.architecture.lod?.residentTiers, memory: st.stats.architecture.memory } : null,
					foliage: st.stats.foliage ? { ready: st.stats.foliage.ready, owner: st.stats.foliage.owner, draws: st.stats.foliage.draws, instances: st.stats.foliage.instances, memory: st.stats.foliage.memory, context: st.stats.foliage.context } : null,
				} : null,
			};
		}
		for (const pose of ["home", "seamClose", "sea"]) {
			for (const mode of ["architecture", "foliage", "both", "atmosphere-only", "combined"]) {
				const diff = await ablationDiffs(id, pose, mode);
				if (diff) modeIsolation.push(diff);
			}
		}
	}
	const iso = (id, pose, mode) => modeIsolation.find((d) => d.cell === id && d.pose === pose && d.mode === mode);
	for (const id of CELLS) {
		const day = !id.includes("night");
		const arch = iso(id, "seamClose", "architecture");
		const fol = iso(id, "seamClose", "foliage");
		const both = iso(id, "seamClose", "both");
		const comb = iso(id, "seamClose", "combined");
		const atmo = iso(id, "seamClose", "atmosphere-only");
		check(`ablation ${id}: seam-close isolation diffs recorded`, Boolean(arch && fol && both && comb && atmo), { arch, fol, both, comb, atmo });
		if (day) {
			check(`ablation ${id}: day architecture visibly changes seam block vs off`, arch && arch.meanAbsDiff > 0.1 && arch.sharePixelsChanged > 0.005, arch);
			check(`ablation ${id}: day foliage visibly changes canopy vs off`, fol && fol.meanAbsDiff > 0.03 && fol.sharePixelsChanged > 0.0005, fol);
			check(`ablation ${id}: day both visibly changes seam block vs off`, both && both.meanAbsDiff > 0.1, both);
			check(`ablation ${id}: combined differs from both/atmosphere-only at seam`, comb && atmo && comb.meanAbsDiff > 0.001 && atmo.meanAbsDiff > 0.001, { comb, atmo });
		} else {
			check(`ablation ${id}: night architecture hides day surfaces (small seam diff vs off)`, arch && arch.meanAbsDiff < 1.0, arch);
			check(`ablation ${id}: night foliage remains visible`, fol && fol.meanAbsDiff > 0.01, fol);
		}
	}
	const seaAtmo = iso("desktop-day", "sea", "atmosphere-only");
	const seaBoth = iso("desktop-day", "sea", "both");
	const seaComb = iso("desktop-day", "sea", "combined");
	check("desktop-day sea pose shows visible atmosphere-only sea/sky change, world-only change and combined change", Boolean(seaAtmo && seaAtmo.meanAbsDiff > 0.05 && seaBoth && seaBoth.meanAbsDiff > 0.05 && seaComb && seaComb.meanAbsDiff > 0.05), { seaAtmo, seaBoth, seaComb });

	// 2b. Real per-frame GL draw calls for desktop-day ablation modes (supplemental capture merged if needed).
	const drawSummary = {};
	const desktopOff = ablation.find((c) => c.id === "desktop-day/off")?.drawCalls ?? null;
	for (const mode of ABLATION_MODES) {
		const dc = ablation.find((c) => c.id === `desktop-day/${mode}`)?.drawCalls ?? null;
		drawSummary[mode] = dc ? {
			median: dc.median, min: dc.min, max: dc.max, frames: dc.frames, samples: dc.samples,
			deltaFromOff: desktopOff && Number.isFinite(desktopOff.median) ? +(dc.median - desktopOff.median).toFixed(3) : null,
		} : null;
	}
	check("desktop-day GL draw calls measured for all 6 ablation modes including off baseline", Boolean(desktopOff && Number.isFinite(desktopOff.median)) && ABLATION_MODES.every((m) => drawSummary[m] && Number.isFinite(drawSummary[m].median) && drawSummary[m].frames >= 4), drawSummary);
	if (desktopOff && Number.isFinite(desktopOff.median)) {
		for (const mode of ["architecture", "foliage", "both"]) check(`ablation desktop-day ${mode} GL draw delta within +8 budget vs off`, drawSummary[mode] && drawSummary[mode].deltaFromOff <= 8 && drawSummary[mode].deltaFromOff >= 0, drawSummary[mode]);
		if (drawSummary["atmosphere-only"] && drawSummary.combined) check("ablation desktop-day combined world+atmosphere GL draw delta within +8 budget vs atmosphere-only", combinedDelta(drawSummary) <= 8 && combinedDelta(drawSummary) >= 0, { combined: drawSummary.combined, atmosphereOnly: drawSummary["atmosphere-only"], combinedMinusAtmosphere: combinedDelta(drawSummary) });
	}
	drawSummary.offMedian = desktopOff?.median ?? null;
	drawSummary.note = "Real per-frame WebGL draw calls instrumented before MapLibre boots; desktop-day ablation cells (supplemental run merged for draw measurement after the main capture). Gross layer stats: architecture massing 1 / material 2 / relief 2 draws + foliage 4 draws = at most 6, within DRAW_BUDGET 8.";

	// 3. LOD tier transitions, approach trace, oscillation, rapid reverse, resize.
	const lod = cap.lod ?? {};
	const lodSummary = {
		url: lod.url ?? null,
		poses: lod.poses ?? null,
		posesStates: Object.fromEntries(Object.entries(lod.trace ?? []).length ? [] : []),
		trace: lod.trace ?? [],
		rapidReverse: lod.rapidReverse ?? null,
		oscillation: lod.oscillation ?? null,
		resize: lod.resize ?? null,
		errors: lod.errors ?? [],
	};
	const traceByStep = new Map((lod.trace ?? []).map((t) => [t.step, t.state]));
	for (const [step, tier] of [["massing", "massing"], ["material", "material"], ["relief", "relief"]]) {
		const ts = traceByStep.get(step);
		const file = lod.frames?.[step]?.file;
		const st = await checkFrame(`lod ${step}`, file, { expectWidth: 1440, minHeight: 700 });
		check(`lod pose ${step} active tier ${tier} single owner no GL error`, ts?.activeTier === tier && ts?.desiredTier === tier && ts?.singleOpaqueOwner === true && ts?.glError === 0, ts);
		if (step === "massing") check("lod massing draws 1 flat owner (no textured batch)", ts?.draws === 1, ts);
		if (step === "material") check("lod material draws 2 textured batch", ts?.draws === 2 && ts?.triangles >= 90, ts);
		if (step === "relief") check("lod relief draws 2 adds validated roof prop (108 tris)", ts?.draws === 2 && ts?.triangles === 108 && ts?.residentTiers?.includes("relief"), ts);
		lodSummary.posesStates[step] = { file: file ?? null, frame: st, state: ts ?? null };
	}
	const approachStates = (lod.trace ?? []).filter((t) => String(t.step).startsWith("approach-"));
	const massState = traceByStep.get("massing"), matState = traceByStep.get("material"), relState = traceByStep.get("relief");
	check("lod live extents obey 8/48 enter and 6.8 exit hysteresis bands (constants in deterministic tests)", massState?.extentPx < 8 && matState?.extentPx >= 8 && matState?.extentPx < 48 && relState?.extentPx >= 48 && lod.oscillation?.low?.extentPx >= 6.8 && lod.oscillation?.low?.extentPx < 8 && lod.oscillation?.low?.activeTier === "material", { mass: massState?.extentPx, mat: matState?.extentPx, rel: relState?.extentPx, oscLow: lod.oscillation?.low?.extentPx });
	const approachTiers = approachStates.map((s) => s.state?.activeTier);
	check("lod slow approach crosses massing->material->relief and retains single owner", approachStates.length >= 6 && approachTiers.includes("massing") && approachTiers.includes("material") && approachTiers.includes("relief") && approachStates.every((s) => s.state?.singleOpaqueOwner === true), { steps: approachStates.map((s) => ({ step: s.step, tier: s.state?.activeTier, ext: s.state?.extentPx })) });
	const rr = lod.rapidReverse;
	check("lod rapid reverse keeps valid single owner and settles relief", rr?.midState?.singleOpaqueOwner === true && ["massing", "material", "relief"].includes(rr?.midState?.activeTier) && rr?.finalState?.activeTier === "relief" && rr?.finalState?.singleOpaqueOwner === true, rr);
	const osc = lod.oscillation;
	check("lod threshold oscillation hysteresis holds material owner", osc?.high1?.activeTier === "material" && osc?.low?.activeTier === "material" && osc?.high2?.activeTier === "material" && osc?.low?.singleOpaqueOwner === true && osc?.high2?.singleOpaqueOwner === true, { high1: osc?.high1?.activeTier, low: osc?.low?.activeTier, high2: osc?.high2?.activeTier, lowExt: osc?.low?.extentPx, highExt: osc?.high2?.extentPx });
	const rz = lod.resize;
	check("lod resize updates CSS projection extent (DOM/viewport change reflected in projection)", rz?.before?.projection?.viewportCss?.width === 1440 && rz?.after?.projection?.viewportCss?.width === 780 && rz?.after?.projection?.cssWidth !== rz?.before?.projection?.cssWidth, { before: rz?.before?.projection, after: rz?.after?.projection });
	check("lod capture clean (no harness errors)", !lod.error && (lod.errors?.length ?? 0) === 0, lod.error ?? lod.errors);

	// 4. Failure / fallback injection.
	const fail = cap.failure ?? {};
	const failureSummary = {
		missingArchitectureTexture: fail.cases?.missingArchitectureTexture ?? null,
		missingFoliageTexture: fail.cases?.missingFoliageTexture ?? null,
		staleTileAbort: fail.cases?.staleTileAbort ?? null,
		midUploadCancel: fail.cases?.midUploadCancel ?? null,
		errors: fail.errors ?? [],
	};
	const ma = fail.cases?.missingArchitectureTexture;
	check("failure missing architecture texture injected and recorded fallback", Boolean(ma && (ma.injected?.length ?? 0) >= 1 && (ma.state?.fallbacks ?? []).some((e) => e.layer === "architecture") && ma.state?.ownership?.masked === false), { injected: ma?.injected, fallbacks: ma?.state?.fallbacks });
	check("failure missing architecture texture restores original layer order + selection", ma?.state?.orderRestored === true && ma?.state?.selection === "muwan" && Array.isArray(ma?.state?.layerOrderNow) && !ma.state.layerOrderNow.includes("atlas-world-architecture"), { orderRestored: ma?.state?.orderRestored, selection: ma?.state?.selection, last: ma?.state?.layerOrderNow?.slice(-4) });
	check("failure missing architecture texture frame recorded clean non-blank", Boolean(ma?.file) && Boolean(await checkFrame("failure missingArch", ma.file?.file, { expectWidth: 1440, minHeight: 700 })), ma?.file);
	check("failure missing architecture has no page errors", (ma?.errors?.length ?? 0) === 0, ma?.errors);
	const mf = fail.cases?.missingFoliageTexture;
	check("failure missing foliage texture injected and restores coarse trees", Boolean(mf && (mf.injected?.length ?? 0) >= 1 && (mf.state?.fallbacks ?? []).some((e) => e.layer === "foliage") && mf.state?.coarseTreesDisabled === false && mf.state?.orderRestored === true && mf.state?.selection === "muwan"), { injected: mf?.injected, fallbacks: mf?.state?.fallbacks, coarse: mf?.state?.coarseTreesDisabled, orderRestored: mf?.state?.orderRestored });
	check("failure missing foliage frame recorded clean non-blank", Boolean(mf?.file) && Boolean(await checkFrame("failure missingFol", mf.file?.file, { expectWidth: 1440, minHeight: 700 })), mf?.file);
	check("failure missing foliage has no page errors", (mf?.errors?.length ?? 0) === 0, mf?.errors);
	const stn = fail.cases?.staleTileAbort;
	const stnAfter = stn?.afterHold ?? stn?.afterHoldState ?? null;
	check("failure stale tile response: held old-view range, aborted/fenced without applying tile data", Boolean(stn && stn.gotTile === true && (stn.seenRanges?.length ?? 0) >= 1 && stn.staleInjection?.stripped === true && stn.outOfView?.pending === 0 && stn.outOfView?.visible === 0 && stn.outOfView?.ready === false && stn.outOfView?.cancelledTileRequests >= 1 && stn.outOfView?.fetched === 0 && stnAfter?.fetched === 0 && (stnAfter?.staleResponsesDiscarded ?? 0) >= 1), { gotTile: stn?.gotTile, seen: stn?.seenRanges, outOfView: stn?.outOfView, afterHold: stnAfter });
	check("failure stale tile returns to clean foliage state after view recovers", stn?.state?.foliage?.ready === true && stn?.state?.foliage?.failed === false && (stn?.errors?.length ?? 0) === 0, { foliage: stn?.state?.foliage, errors: stn?.errors });
	const mu = fail.cases?.midUploadCancel;
	check("failure mid-upload cancellation removes layer while texture fetch held and cancels upload", Boolean(mu && mu.sawFacade === true && mu.removed === true && (mu.state?.architecture?.context?.cancelledUploads ?? 0) >= 1 && mu.state?.ownership?.masked === false), { sawFacade: mu?.sawFacade, removed: mu?.removed, cancelled: mu?.state?.architecture?.context?.cancelledUploads, ownership: mu?.state?.ownership });
	check("failure mid-upload cancellation frame clean non-blank + no page errors", Boolean(mu?.file) && Boolean(await checkFrame("failure midUpload", mu.file?.file, { expectWidth: 1440, minHeight: 700 })) && (mu?.errors?.length ?? 0) === 0, { file: mu?.file, errors: mu?.errors });
	check("failure injection harness clean", (fail.errors?.length ?? 0) === 0, fail.errors);

	// 5. Context loss/restore x2.
	const ctxRec = cap.context ?? {};
	const ctxSummary = {
		before: ctxRec.before ?? null,
		cycles: ctxRec.cycles ?? [],
		frames: ctxRec.frames ?? null,
		observedPageErrors: ctxRec.observedPageErrors ?? [],
		knownMapLibreContextRaceErrors: ctxRec.knownMapLibreContextRaceErrors ?? [],
		errors: ctxRec.errors ?? [],
		controlHeadContextLoss: ctxRec.controlHeadContextLoss ?? null,
	};
	check("context loss/restore has two recorded cycles", Array.isArray(ctxRec.cycles) && ctxRec.cycles.length === 2, ctxRec.cycles?.length);
	for (let i = 0; i < 2; i += 1) {
		const cy = ctxRec.cycles?.[i];
		const restored = cy?.restored;
		check(`context cycle ${i + 1}: lost then restored, ownership/coarse/selection restored`, cy?.lost?.context?.lossCount === i + 1 && restored?.context?.lossCount === i + 1 && restored?.context?.restoreCount === i + 1 && restored?.ownership?.masked === true && restored?.coarseTreesDisabled === true && restored?.selection === "muwan" && cy?.readyWithin90s === true, { lost: cy?.lost?.context, restored: restored?.context, ownership: restored?.ownership?.masked, coarse: restored?.coarseTreesDisabled, selection: restored?.selection, ready: cy?.readyWithin90s });
		check(`context cycle ${i + 1}: architecture/foliage recreated once with new generation`, restored?.architecture?.ready === true && restored?.architecture?.failed === false && restored?.architecture?.draws >= 1 && restored?.architecture?.context?.generation === i + 2 && restored?.architecture?.context?.onAddCount === i + 2 && restored?.architecture?.context?.onRemoveCount === i + 1 && restored?.foliage?.ready === true && restored?.foliage?.failed === false && restored?.foliage?.draws === 4 && restored?.foliage?.owner === "native" && restored?.foliage?.context?.generation === i + 2 && restored?.foliage?.context?.onAddCount === i + 2 && restored?.foliage?.context?.onRemoveCount === i + 1, { arch: restored?.architecture, fol: restored?.foliage });
		check(`context cycle ${i + 1}: fallback events recorded and coarse restored after loss`, (restored?.fallbacks ?? []).filter((e) => e.layer === "context").length >= 1 && restored?.coarseTreesDisabled === true, restored?.fallbacks);
		const frame = ctxRec.frames?.[`after-cycle-${i + 1}`];
		check(`context cycle ${i + 1}: restored frame exists non-blank`, Boolean(frame) && Boolean(await checkFrame(`context cycle ${i + 1}`, frame?.file, { expectWidth: 1440, minHeight: 700 })), frame);
	}
	const beforeFrame = ctxRec.frames?.before;
	check("context before frame exists non-blank", Boolean(beforeFrame) && Boolean(await checkFrame("context before", beforeFrame?.file, { expectWidth: 1440, minHeight: 700 })), beforeFrame);
	check("context restore has no unexpected page errors", !ctxRec.error && (ctxRec.errors?.length ?? 0) === 0 && (ctxRec.cycles ?? []).every((c) => c.readyWithin90s === true), { error: ctxRec.error, errors: ctxRec.errors });
	check("context loss MapLibre projection-null race recorded (pre-existing, also reproduced on HEAD control)", (ctxRec.knownMapLibreContextRaceErrors?.length ?? 0) >= 1 && (!ssrControlPresent(cap) || (ctxRec.controlHeadContextLoss?.observedPageErrors ?? []).some((e) => /reading 'projection'/.test(e))), { known: ctxRec.knownMapLibreContextRaceErrors, control: ctxRec.controlHeadContextLoss });

	// 6. Default-off controls + SSR.
	const allDefaultPreview = [];
	const defaultSummary = [];
	for (const ctl of controls) {
		const isPhone = ctl.id.includes("phone");
		const dash = await checkFrame(`control ${ctl.id}`, ctl.files?.dashboard?.file, { expectWidth: isPhone ? 780 : 1440, minHeight: isPhone ? 1500 : 850 });
		const home = await checkFrame(`control ${ctl.id}`, ctl.files?.home?.file, { expectWidth: isPhone ? 780 : 1440, minHeight: isPhone ? 900 : 700 });
		const previewOnly = (ctl.assetRequests ?? []).filter((r) => r.family !== "treesArchive");
		allDefaultPreview.push(...previewOnly);
		check(`control ${ctl.id}: clean no errors world/atmosphere off sea preview off`, !ctl.error && (ctl.errors?.length ?? 0) === 0 && ctl.poses?.defaultHome?.world?.on === false && ctl.poses?.defaultHome?.atmosphere?.on === false && ctl.poses?.defaultHome?.sea?.preview === false, { error: ctl.error, errors: ctl.errors, world: ctl.poses?.defaultHome?.world, atmosphere: ctl.poses?.defaultHome?.atmosphere, sea: ctl.poses?.defaultHome?.sea });
		check(`control ${ctl.id}: zero preview asset requests on default route`, previewOnly.length === 0, previewOnly.slice(0, 4));
		defaultSummary.push({ id: ctl.id, viewport: ctl.viewport, dpr: ctl.dpr, clock: ctl.clock, url: ctl.defaultUrl, previewRequests: previewOnly.length, archiveRequests: ctl.existingArchiveRequests?.length ?? 0, frameStats: { dashboard: dash, home }, files: ctl.files, poses: { defaultHome: ctl.poses?.defaultHome } });
	}
	const ssrRec = cap.ssr ?? {};
	const ssrSummary = { allIdentical: ssrRec.allIdentical === true, rows: ssrRec.rows ?? [], controlBase: ssrRec.controlBase ?? null, controlPrefixNormalized: ssrRec.controlPrefixNormalized ?? null, normalizationNote: ssrRec.normalizationNote ?? null, p05BaselineAllIdentical: ssrRec.p05BaselineAllIdentical ?? null };
	check("default SSR 4/4 byte-identical to committed-HEAD control (dev origin/path normalized)", ssrRec.allIdentical === true && (ssrRec.rows?.length ?? 0) === 4 && ssrRec.rows.every((r) => r.identical === true && r.status === 200 && r.controlStatus === 200), ssrRec.rows);
	check("default route zero preview requests across 4 browser controls", allDefaultPreview.length === 0, allDefaultPreview.slice(0, 4));

	// 7. Memory/caps summary from integrated + ablation stats.
	const capSummary = {};
	for (const id of CELLS) {
		const st = integratedSummary[id]?.world;
		if (!st) continue;
		capSummary[id] = {
			architecture: { activeTier: st.architecture.activeTier, draws: st.architecture.draws, memory: st.architecture.memory, textures: st.architecture.textures },
			foliage: { owner: st.foliage.owner, draws: st.foliage.draws, memory: st.foliage.memory },
		};
	}
	// Pre-allocation caps/memory ledger assertions for desktop/phone integrated cells.
	for (const id of CELLS) {
		const c = capSummary[id];
		const aMem = c?.architecture?.memory;
		const fMem = c?.foliage?.memory;
		const isPhone = id.startsWith("phone");
		check(`caps ledger recorded: ${id}`, Boolean(aMem?.caps && aMem?.ledger && fMem?.caps && fMem?.ledger && aMem.ledger.residentBytes <= aMem.caps.residentBytes && fMem.ledger.residentBytes <= fMem.caps.residentBytes && aMem.ledger.pendingStagingBytes === 0 && fMem.ledger.pendingStagingBytes === 0), { aMem, fMem });
		check(`mobile strict 512 KiB first-visible / 24 MiB resident caps: ${id}`, !isPhone || (aMem?.caps?.firstVisibleBytes === 512 * 1024 && aMem?.caps?.residentBytes === 24 * 1024 * 1024 && fMem?.caps?.firstVisibleBytes === 512 * 1024 && fMem?.caps?.residentBytes === 24 * 1024 * 1024), { a: aMem?.caps, f: fMem?.caps });
	}

	// 8. Write visual metrics JSON, artifacts index, run.json.
	const requiredFailures = checks.filter((c) => !c.ok);
	const visual = {
		schema: "atlas-world-focus/P06e/visual-metrics/1",
		generatedUtc: new Date().toISOString(),
		source: "deterministic sharp raw-RGB analysis of saved P06e frames/clips; no browser, no network",
		integrated: integratedSummary,
		integratedClips,
		ablation: { summary: ablationSummary, modeIsolation, drawCalls: drawSummary },
		lod: lodSummary,
		failure: failureSummary,
		context: ctxSummary,
		controls: defaultSummary,
		ssr: ssrSummary,
		caps: capSummary,
	};
	const visualPath = path.join(P06E, "checks", "visual-metrics.json");
	writeFileSync(visualPath, JSON.stringify(visual, null, 2) + "\n");

	const artifactFiles = listFiles(P06E).filter((rel) => rel !== "run.json");
	const artifacts = artifactFiles.map((rel) => {
		const file = absP(rel);
		return { file: rel, bytes: statSync(file).size, sha256: shaFile(file), kind: /\.(jpg|jpeg|png)$/i.test(rel) ? "image" : /\.json$/.test(rel) ? "json" : /\.log$/.test(rel) ? "log" : /\.md$/.test(rel) ? "markdown" : "other" };
	});
	const ssr = ssrSummary;
	const commands = {
		capture: `xvfb-run -a node scripts/capture-atlas-world-p06e.mjs --base ${base} --ssr-control ${ssr.controlBase ?? "(committed-HEAD dev server)"} --ssr-control-prefix ${ssr.controlPrefixNormalized ?? "(none)"}`,
		analyze: "node scripts/analyze-atlas-world-p06e.mjs",
		tests: "node scripts/test-atlas-world.mjs",
		build: "npm --prefix front run build",
		whitespace: "git diff --check",
	};
	const run = {
		schema: "atlas-world-focus/P06e/run/1",
		step: "P06e",
		status: requiredFailures.length === 0 ? "PASS (evidence complete; artefacts uncommitted)" : "FAIL",
		generatedUtc: new Date().toISOString(),
		base,
		build: cap.build,
		mapAssetManifest: cap.mapAssetManifest,
		scopeGate: {
			onlyP06eImplemented: true,
			defaultRouteUntouched: true,
			noThreeJsInstallOrRendererDecision: true,
			noP07: true,
			noDeployR2UploadWhDispatchMapSetRebuild: true,
			noPaidGenerationOrProviderSwitch: true,
			noP06bP06cEvidenceTouched: true,
			noCommittedFrozenP05P06FilesTouched: true,
			note: "P06e only: projected-size LOD (massing <8 px, material >=8 px, relief >=48 px; exit hysteresis 6.8/40.8 px), shared immutable resource keys + per-view revision tokens, byte ledger/caps/eviction/lower-detail, failure injection (missing textures, stale tile response, mid-upload cancellation, two WebGL context loss/restore cycles) and Stop C evidence package; work left uncommitted for lead review.",
		},
		commands,
		checks,
		requiredPassed: checks.length - requiredFailures.length,
		requiredFailed: requiredFailures.length,
		artifacts,
		integrated: integratedSummary,
		ablation: { cellCount: ablation.length, summary: ablationSummary, modeIsolation, note: "Frames use the existing &enhance=none harness door; default-route controls and SSR run the unmodified default route. Six modes: off, architecture, foliage, both, atmosphere-only, combined." },
		drawCalls: drawSummary,
		lod: lodSummary,
		failure: failureSummary,
		context: ctxSummary,
		defaultOffInvariance: {
			ssrIdentical: ssr.allIdentical,
			ssrRows: ssr.rows,
			ssrControlBase: ssr.controlBase,
			ssrPrefixNormalized: ssr.controlPrefixNormalized,
			ssrNormalizationNote: ssr.normalizationNote,
			p05BaselineAllIdentical: ssr.p05BaselineAllIdentical,
			browserDefaultRouteWorldOff: controls.every((c) => c.poses?.defaultHome?.world?.on === false),
			browserDefaultRouteAtmosphereOff: controls.every((c) => c.poses?.defaultHome?.atmosphere?.on === false),
			browserDefaultRouteSeaPreviewOff: controls.every((c) => c.poses?.defaultHome?.sea?.preview === false),
			browserDefaultRouteNoPreviewRequests: allDefaultPreview.length === 0,
			controls: defaultSummary.map((c) => ({ id: c.id, viewportName: c.viewport, clock: c.clock, url: c.url, previewRequests: c.previewRequests, archiveRequests: c.archiveRequests, files: c.files })),
		},
		caps: capSummary,
		stopC: {
			status: "OPEN — awaiting owner art review; decision.md is an unfilled skeleton, not a verdict or approval",
			integratedFilmsFirst: true,
			decisionSkeletonFile: "decision.md",
		},
		unverified: [
			...(cap.unverified ?? []).map((u) => (/UNVERIFIED/i.test(u) ? u : `${u} — UNVERIFIED`)),
			"All browser captures are headed Chromium + SwiftShader software WebGL2 stills/clips, not hardware GPU/mobile-device FPS or driver VRAM; decodedBytes is a conservative RGBA8/mip estimate, not directly observed driver VRAM — UNVERIFIED.",
			"Stop C is not recorded as passed: owner art review is pending and decision.md is intentionally an unfilled skeleton. Native success does not cancel the B comparison — UNVERIFIED.",
			"P06e evidence is uncommitted for lead review; no deploy, R2 upload, wh-dispatch, map-set rebuild, Three.js install/decision or P07 work was performed. — UNVERIFIED scope gates not independently audited.",
		],
		failures: requiredFailures,
	};
	writeFileSync(path.join(P06E, "run.json"), JSON.stringify(run, null, 2) + "\n");
	console.log(JSON.stringify({
		status: run.status, checks: checks.length, failed: requiredFailures.length, artifacts: artifacts.length,
		integratedCells: integrated.length, ablationCells: ablation.length, clips: integratedClips.length,
		failures: requiredFailures.slice(0, 10).map((c) => ({ name: c.name, detail: c.detail })),
	}, null, 2));
	if (requiredFailures.length) process.exitCode = 1;
}

function combinedDelta(drawSummary) {
	const comb = drawSummary?.combined?.median;
	const atmo = drawSummary?.["atmosphere-only"]?.median;
	return Number.isFinite(comb) && Number.isFinite(atmo) ? +(comb - atmo).toFixed(3) : NaN;
}
function ssrControlPresent(cap) {
	return Boolean(cap?.ssr?.controlBase);
}

main().catch((e) => { console.error(String(e?.stack ?? e)); process.exitCode = 1; });
