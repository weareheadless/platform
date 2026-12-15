#!/usr/bin/env node
/**
 * P06d deterministic evidence analysis (no browser, no network; reads saved frames/JSON only).
 *
 *   node scripts/analyze-atlas-world-native.mjs
 *
 * Computes frame dimensions/hash/luma/entropy, non-blank checks, ablation mode-isolation
 * diffs, day/night separation, night architecture-hide/restore stats, native mask query proof,
 * per-frame draw-call deltas, preview kit request proof, per-tier transfer/decoded-memory stats,
 * clip motion checks and the reduced-motion freeze proof, then writes:
 *   docs/evidence/atlas-world-focus/P06d/checks/visual-metrics.json
 *   docs/evidence/atlas-world-focus/P06d/run.json
 * Any failed required check exits nonzero. Output is restricted to P06d.
 */
import { createRequire } from "node:module";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

const requireSharp = createRequire("/home/admin/headless-platform/");
const sharp = requireSharp("sharp");
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const P06D = path.join(ROOT, "docs", "evidence", "atlas-world-focus", "P06d");
const base = (process.argv.includes("--base") ? process.argv[process.argv.indexOf("--base") + 1] : "http://127.0.0.1:4348").replace(/\/$/, "");
const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
const shaFile = (p) => sha256(readFileSync(p));
const relP06d = (p) => path.relative(P06D, p).split(path.sep).join("/");
const absP = (rel) => path.join(P06D, rel);
const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));
const r4 = (n) => Math.round(n * 10000) / 10000;
const r6 = (n) => Math.round(n * 1e6) / 1e6;
const MATRIX_CELLS = ["desktop-day", "phone-day", "desktop-night", "phone-night"];
const MODES = ["off", "architecture", "foliage", "both"];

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
	const capturePath = path.join(P06D, "capture.json");
	if (!existsSync(capturePath)) throw new Error("capture.json missing; run scripts/capture-atlas-world-native.mjs first");
	const cap = readJson(capturePath);
	mkdirSync(path.join(P06D, "checks"), { recursive: true });
	const checks = [];
	const check = (name, ok, detail = "") => { checks.push({ name, ok: Boolean(ok), detail: ok ? "" : String(typeof detail === "string" ? detail : JSON.stringify(detail)).slice(0, 1800) }); if (!ok) console.error(`FAIL ${name}: ${typeof detail === "string" ? detail : JSON.stringify(detail).slice(0, 1000)}`); };
	const normalCells = cap.cells.filter((c) => !c.reducedMotion);
	const reducedCells = cap.cells.filter((c) => c.reducedMotion);
	const cellOf = (id, mode) => normalCells.find((c) => c.id === id && c.mode === mode);
	const metrics = {};
	const statsCache = {};
	const getStats = async (rel) => {
		if (statsCache[rel]) return statsCache[rel];
		const f = absP(rel);
		if (!existsSync(f)) return null;
		statsCache[rel] = { file: rel, ...(await frameStats(f)) };
		return statsCache[rel];
	};

	// 0. Capture harness ran cleanly and matrix is complete.
	check("capture harness failures zero", (cap.failures?.length ?? 1) === 0, cap.failures);
	check("capture matrix has 16 ablation cells + reduced cell + 4 controls", normalCells.length === 16 && reducedCells.length >= 1 && cap.controls.length === 4, { normal: normalCells.length, reduced: reducedCells.length, controls: cap.controls.length });
	for (const id of MATRIX_CELLS) {
		for (const mode of MODES) {
			const cell = cellOf(id, mode);
			check(`cell exists clean: ${id}/${mode}`, Boolean(cell) && !cell.error && (cell.errors?.length ?? 0) === 0, cell?.error ?? cell?.errors ?? "missing");
		}
	}

	// 1. Frame matrix metrics + non-blank checks (desktop + DPR2 phone WebGL frames).
	const matrix = {};
	for (const id of MATRIX_CELLS) {
		for (const mode of MODES) {
			const cell = cellOf(id, mode);
			if (!cell) continue;
			const files = {
				dashboard: cell.files.dashboard?.file ?? `frames/${id}/${mode}/${mode}-dashboard.jpg`,
				home: cell.files.home?.file ?? `frames/${id}/${mode}/${mode}-home.jpg`,
				seam: cell.files.seam?.file ?? `views/seam-${id}-${mode}.jpg`,
				seamClose: cell.files.seamClose?.file ?? `views/seam-close-${id}-${mode}.jpg`,
				sea: cell.files.sea?.file ?? `views/sea-${id}-${mode}.jpg`,
			};
			const rows = {};
			for (const [pose, rel] of Object.entries(files)) {
				const st = await getStats(rel);
				rows[pose] = st;
				check(`frame exists: ${rel}`, Boolean(st), rel);
				if (st) {
					check(`frame not blank: ${rel}`, st.stdLuma > 2.0 && st.meanLuma > 2.0 && st.histogramEntropyBits > 0.5, { meanLuma: st.meanLuma, stdLuma: st.stdLuma, entropy: st.histogramEntropyBits });
					const isPhone = id.startsWith("phone-");
					const wantW = isPhone ? 780 : 1440;
					const dimsOk = pose === "dashboard" ? (isPhone ? st.width === 780 && st.height === 1688 : st.width === 1440 && st.height === 900) : (st.width === wantW && st.height >= 250 && st.height <= (isPhone ? 1688 : 900));
					check(`frame dimensions match viewport/dpr: ${rel}`, dimsOk, { width: st.width, height: st.height, pose });
				}
			}
			matrix[`${id}/${mode}`] = rows;
		}
	}

	// 2. Architecture / foliage runtime stats, ownership, night hide/restore, native mask query.
	const runtimeChecks = [];
	for (const id of MATRIX_CELLS) {
		const night = id.includes("night");
		for (const mode of MODES) {
			const cell = cellOf(id, mode);
			if (!cell?.poses?.home) continue;
			const w = cell.poses.home.world;
			const stats = w?.stats;
			if (mode === "off") {
				check(`world off in mode=off cell: ${id}`, w?.on === false, w);
				continue;
			}
			check(`world on/mode echoed: ${id}/${mode}`, w?.on === true && w?.mode === mode && w?.tier === (id.startsWith("phone-") ? "mobile" : "desktop"), { on: w?.on, mode: w?.mode, tier: w?.tier });
			const wantA = mode === "architecture" || mode === "both";
			const wantF = mode === "foliage" || mode === "both";
			const a = stats?.architecture, f = stats?.foliage, own = stats?.ownership;
			if (wantA) {
				const nightHidden = night && a?.dayVisible === false;
				const glOk = nightHidden ? (a?.glError === null || a?.glError === 0) : a?.glError === 0;
				check(`architecture ready/no GL error: ${id}/${mode}`, a?.ready === true && a?.failed === false && glOk && (nightHidden ? a?.triangles === 0 : a?.triangles === 108), { ready: a?.ready, failed: a?.failed, glError: a?.glError, triangles: a?.triangles, error: a?.error, nightHidden });
				check(`architecture ownership reliable 3 keys/missing 0/masked layers: ${id}/${mode}`, own?.keys?.reliable === true && own?.keys?.keys?.length === 3 && own?.keys?.missing?.length === 0 && Array.isArray(own?.layers) && own.layers.every((l) => ["buildings-wall", "buildings-bevel", "buildings", "buildings-flat", "atlas-mat-walls", "atlas-mat-roofs"].includes(l)), { keys: own?.keys, layers: own?.layers });
				check(`architecture light no double shadow: ${id}/${mode}`, a?.light?.doubleShadow === false && a?.light?.dayElevationDeg !== undefined && typeof a?.light?.nightFactor === "number", a?.light);
				if (night) {
					check(`night architecture draws 0 hides day surfaces and restores native windows/ownership: ${id}/${mode}`, a?.draws === 0 && a?.dayVisible === false && a?.opacity === 0 && a?.light?.optionalDaySurfacesVisible === false && a?.light?.optionalDaySurfaceOpacity === 0 && a?.light?.nativeWindowsVisibility >= 0.99 && a?.light?.nightFactor > 0.99 && a?.light?.nightDayAlbedoInhibited === true && own?.masked === false, { draws: a?.draws, dayVisible: a?.dayVisible, opacity: a?.opacity, light: a?.light, masked: own?.masked });
				} else {
					check(`day architecture draws 2, opacity 1, masks native seam layers: ${id}/${mode}`, a?.draws === 2 && a?.opacity === 1 && a?.dayVisible === true && a?.light?.optionalDaySurfacesVisible === true && own?.masked === true, { draws: a?.draws, opacity: a?.opacity, masked: own?.masked });
				}
				check(`architecture textures loaded per tier: ${id}/${mode}`, Object.values(a?.textures ?? {}).every((t) => t && t.bytes > 0 && t.levels >= 4 && t.width > 0) && Object.keys(a?.textures ?? {}).length === 3, a?.textures);
			} else {
				check(`architecture absent in foliage-only: ${id}/${mode}`, !a || a.ready === false || a.draws === 0, a);
			}
			if (wantF) {
				check(`foliage ready/no failures/GL error: ${id}/${mode}`, f?.ready === true && f?.failed === false && f?.failures === 0 && f?.glError === 0, { ready: f?.ready, failed: f?.failed, failures: f?.failures, glError: f?.glError, error: f?.error });
				check(`foliage draws 4 instanced+contact passes: ${id}/${mode}`, f?.draws === 4 && f?.instances > 0 && f?.triangles > 0, { draws: f?.draws, instances: f?.instances, triangles: f?.triangles });
				check(`foliage texture tier loaded: ${id}/${mode}`, f?.texture && f.texture.bytes > 0 && f.texture.levels >= 4 && f.texture.width > 0 && f.texture.files?.length >= 4, f?.texture);
				check(`foliage swaps coarse tree layer only when native ready: ${id}/${mode}`, stats?.coarseTreesDisabled === true, { coarseTreesDisabled: stats?.coarseTreesDisabled, pending: f?.pending });
				if (!night) {
					check(`foliage broadleaf+palm families present: ${id}/${mode}`, f?.familyBroadleaf > 0 && f?.familyPalm > 0, { broadleaf: f?.familyBroadleaf, palm: f?.familyPalm });
				}
			} else {
				check(`foliage absent in architecture-only: ${id}/${mode}`, !f || f.ready === false || f.draws === 0, f);
			}
			check(`no GL error in home pose: ${id}/${mode}`, cell.poses.home.glError === 0, cell.poses.home.glError);
			runtimeChecks.push({ cell: id, mode, architecture: wantA ? { draws: a?.draws, triangles: a?.triangles, opacity: a?.opacity, dayVisible: a?.dayVisible, masked: own?.masked, light: a?.light, bytes: a?.bytes, decodedBytes: a?.decodedBytes } : null, foliage: wantF ? { draws: f?.draws, instances: f?.instances, triangles: f?.triangles, families: { broadleaf: f?.familyBroadleaf, palm: f?.familyPalm }, textureBytes: f?.texture?.bytes, textureDecodedBytes: f?.texture?.decodedBytes, bytes: f?.bytes, coarseTreesDisabled: stats?.coarseTreesDisabled } : null });
		}
	}

	// Native feature query proof at seam close.
	let maskOff = null, maskArch = null, maskBoth = null, maskArchNight = null;
	for (const id of MATRIX_CELLS) {
		const off = cellOf(id, "off")?.nativeMaskQuery;
		const arch = cellOf(id, "architecture")?.nativeMaskQuery;
		const both = cellOf(id, "both")?.nativeMaskQuery;
		if (id === "desktop-day") { maskOff = off; maskArch = arch; maskBoth = both; }
		if (id === "desktop-night") maskArchNight = arch;
		check(`native seam mask query recorded: ${id}`, Boolean(off && arch && both), { off: off?.features, arch: arch?.features, both: both?.features });
		if (id.includes("day")) {
			check(`day architecture masks seam tuples in live query, keeps neighbours: ${id}`, arch && arch.masked === true && arch.matchingOwnershipFeatures === 0 && both && both.matchingOwnershipFeatures === 0 && off && off.features > arch.features, { off, arch, both });
		} else {
			check(`night query restores native seam features (mask lifted): ${id}`, arch && arch.masked === false && arch.matchingOwnershipFeatures > 0, { arch });
		}
	}
	const maskProof = {
		desktopDayOff: maskOff, desktopDayArchitecture: maskArch, desktopDayBoth: maskBoth, desktopNightArchitecture: maskArchNight,
		note: "queryRenderedFeatures over the whole canvas at the seam-close pose on buildings-wall/bevel/buildings/buildings-flat; day architecture/both remove the 3 replaced property tuples while non-replaced features remain, night restores them.",
	};

	// 3. Ownership gaps recorded in stats.
	let gaps = cellOf("desktop-day", "architecture")?.poses?.home?.world?.gaps ?? null;
	if (!gaps) {
		const D = await import("../front/src/designs/atlas/lib/world/diagnostics.ts");
		gaps = D.WORLD_OWNERSHIP_GAPS;
	}
	check("ownership gaps recorded (roof-detail no per-feature id/unrelated tuples)", Boolean(gaps?.roofDetail?.layers?.includes("roof-rim")) && /no per-feature id/i.test(gaps?.roofDetail?.reason ?? "") && /unrelated/i.test(gaps?.roofDetail?.reason ?? "") && gaps?.roofMesh?.seamHits === 0, gaps);

	// 4. Mode isolation + day/night palette + architecture hide proof via image diffs.
	const modeIsolation = [];
	const homeLuma = {};
	for (const id of MATRIX_CELLS) {
		for (const mode of MODES) {
			homeLuma[`${id}/${mode}`] = matrix[`${id}/${mode}`]?.home?.meanLuma ?? null;
		}
		for (const pose of ["seamClose", "seam", "home", "sea"]) {
			const offCell = cellOf(id, "off");
			if (!offCell) continue;
			const offRel = offCell.files?.[pose]?.file ?? (pose === "home" ? `frames/${id}/off/off-home.jpg` : pose === "seam" ? `views/seam-${id}-off.jpg` : pose === "seamClose" ? `views/seam-close-${id}-off.jpg` : `views/sea-${id}-off.jpg`);
			for (const mode of ["architecture", "foliage", "both"]) {
				const cell = cellOf(id, mode);
				if (!cell) continue;
				const rel = cell.files?.[pose]?.file ?? (pose === "home" ? `frames/${id}/${mode}/${mode}-home.jpg` : pose === "seam" ? `views/seam-${id}-${mode}.jpg` : pose === "seamClose" ? `views/seam-close-${id}-${mode}.jpg` : `views/sea-${id}-${mode}.jpg`);
				const offFile = absP(offRel), file = absP(rel);
				if (!existsSync(offFile) || !existsSync(file)) continue;
				const diff = await diffFiles(offFile, file);
				modeIsolation.push({ cell: id, pose, mode, off: offRel, file: rel, ...diff });
			}
		}
	}
	const isoAt = (cell, pose, mode) => modeIsolation.find((m) => m.cell === cell && m.pose === pose && m.mode === mode);
	for (const id of MATRIX_CELLS) {
		const day = !id.includes("night");
		const arch = isoAt(id, "seamClose", "architecture");
		const both = isoAt(id, "seamClose", "both");
		const foliage = isoAt(id, "seamClose", "foliage");
		check(`seam-close ablation diffs recorded: ${id}`, Boolean(arch && both && foliage), id);
		if (day) {
			check(`day architecture changes seam block visibly: ${id}`, arch && arch.meanAbsDiff > 0.25 && arch.sharePixelsChanged > 0.01, arch);
			check(`day foliage changes canopy visibly: ${id}`, foliage && foliage.meanAbsDiff > 0.05 && foliage.sharePixelsChanged > 0.001, foliage);
			check(`day both changes seam block + canopy: ${id}`, both && both.meanAbsDiff > 0.25, both);
		} else {
			check(`night architecture hides day surfaces and matches native off closely: ${id}`, arch && arch.meanAbsDiff < 0.5 && (arch.meanAbsDiff * 5 < (isoAt("desktop-day", "seamClose", "architecture")?.meanAbsDiff ?? 1) || arch.meanAbsDiff < 0.25), arch);
			check(`night foliage remains moonlit/visible: ${id}`, foliage && foliage.meanAbsDiff > 0.02, foliage);
		}
		check(`day/night luma separation: ${id}`, (() => {
			if (!id.startsWith("desktop-")) return true;
			const d = homeLuma[`desktop-day/${"both"}`], n = homeLuma[`desktop-night/${"both"}`];
			return typeof d === "number" && typeof n === "number" && n < d * 0.75;
		})(), { day: homeLuma["desktop-day/both"], night: homeLuma["desktop-night/both"] });
	}
	const palette = {
		desktop: { dayHomeLuma: homeLuma["desktop-day/both"], nightHomeLuma: homeLuma["desktop-night/both"], delta: (homeLuma["desktop-day/both"] ?? 0) - (homeLuma["desktop-night/both"] ?? 0) },
		phone: { dayHomeLuma: homeLuma["phone-day/both"], nightHomeLuma: homeLuma["phone-night/both"], delta: (homeLuma["phone-day/both"] ?? 0) - (homeLuma["phone-night/both"] ?? 0) },
	};
	check("night darker than day at home on desktop and phone", palette.desktop.nightHomeLuma < palette.desktop.dayHomeLuma * 0.75 && palette.phone.nightHomeLuma < palette.phone.dayHomeLuma * 0.75, palette);

	// 5. Clips: frame hashes, stationary camera, motion trace, visible frame delta; reduced freeze proof.
	const clipSummary = [];
	for (const id of MATRIX_CELLS) {
		for (const mode of MODES) {
			const cell = cellOf(id, mode);
			const rel = `clips/${id}-${mode}/clip.json`;
			const file = absP(rel);
			const exists = existsSync(file);
			check(`clip json exists: ${id}/${mode}`, exists, rel);
			if (!exists) continue;
			const rec = readJson(file);
			const framesOk = Array.isArray(rec.frames) && rec.frames.length >= 5 && rec.frames.every((f) => existsSync(absP(f.file)) && shaFile(absP(f.file)) === f.sha256);
			const first = rec.frames?.[0]?.file, last = rec.frames?.[rec.frames.length - 1]?.file;
			let frameDiff = null;
			if (first && last && existsSync(absP(first)) && existsSync(absP(last))) frameDiff = await diffFiles(absP(first), absP(last));
			const needsWind = mode === "foliage" || mode === "both";
			check(`clip frames/hashes (>=5): ${id}/${mode}`, framesOk, { frames: rec.frames?.length, pass: rec.pass });
			check(`clip stationary camera + moving sea/sky + canopy wind: ${id}/${mode}`, rec.stationaryCamera === true && rec.pass?.hasFrames === true && rec.pass?.stationaryCamera === true && rec.pass?.motionObserved === true && (!needsWind || rec.pass?.windTimeAdvanced === true) && rec.trace?.cameraMoved === false && rec.trace?.driverAdvance > 0.15 && rec.trace?.seaFramesAdvance > 0 && (!needsWind || rec.trace?.foliageTimeAdvance > 0.15), { pass: rec.pass, trace: rec.trace });
			check(`clip visible frame change (not static/blank): ${id}/${mode}`, frameDiff && frameDiff.sameDimensions && frameDiff.maxAbsDiff >= 2 && frameDiff.sharePixelsChanged > 0.0005, frameDiff);
			clipSummary.push({ name: rec.name, cell: id, mode, file: rel, frameCount: rec.frameCount, framesBytes: rec.frames.reduce((s, f) => s + f.bytes, 0), stationaryCamera: rec.stationaryCamera, trace: rec.trace, firstLastDiff: frameDiff, pass: rec.pass });
		}
	}
	const reduced = reducedCells[0] ?? null;
	let freeze = null;
	if (reduced) {
		const f0 = reduced.files?.freezeT0?.file, f1 = reduced.files?.freezeT1?.file;
		const exists = f0 && f1 && existsSync(absP(f0)) && existsSync(absP(f1));
		const diff = exists ? await diffFiles(absP(f0), absP(f1)) : null;
		const st0 = await getStats(f0), st1 = await getStats(f1);
		freeze = {
			cell: reduced.id, mode: reduced.mode, reducedMotion: reduced.reducedMotion,
			files: { t0: f0, t1: f1 }, framesEqualHash: st0?.sha256 === st1?.sha256,
			frameDiff: diff, freezeStats: reduced.freeze ?? null,
			foliageStable: reduced.poses?.freezeT0?.world?.stats?.foliage?.foregroundReducedMotionStable ?? null,
			driverPause: reduced.poses?.freezeT0?.miniature?.driver?.paused ?? null,
		};
		check("reduced-motion cell recorded", Boolean(reduced) && !reduced.error && (reduced.errors?.length ?? 0) === 0, reduced?.error ?? reduced?.errors);
		check("reduced-motion freeze frames byte-identical over 2s", Boolean(st0 && st1 && st0.sha256 === st1.sha256) && reduced.freeze?.framesEqual === true, { t0: st0?.sha256, t1: st1?.sha256, freeze: reduced.freeze });
		check("reduced-motion ambient driver paused and clock frozen", reduced.freeze?.driverPaused === "reduced-motion" && reduced.freeze?.driverTimeT0 === reduced.freeze?.driverTimeT1 && reduced.freeze?.foliageTimeT0 === reduced.freeze?.foliageTimeT1 && reduced.freeze?.reducedMotion === true, reduced.freeze);
	} else check("reduced-motion cell present", false, "missing");

	// 6. Draw calls: real per-frame GL draw call delta against off in the same cell.
	const drawCall = {};
	for (const mode of MODES) {
		const perCell = [];
		for (const id of MATRIX_CELLS) {
			const cell = cellOf(id, mode);
			const off = cellOf(id, "off");
			if (!cell?.drawCalls || !off?.drawCalls) continue;
			const delta = +(cell.drawCalls.median - off.drawCalls.median).toFixed(3);
			perCell.push({ cell: id, mode, median: cell.drawCalls.median, mean: cell.drawCalls.mean, min: cell.drawCalls.min, max: cell.drawCalls.max, frames: cell.drawCalls.frames, offMedian: off.drawCalls.median, deltaFromOff: delta, layerDrawCalls: { architecture: cell.poses?.home?.world?.stats?.architecture?.draws ?? null, foliage: cell.poses?.home?.world?.stats?.foliage?.draws ?? null } });
		}
		const deltas = perCell.map((x) => x.deltaFromOff).sort((a, b) => a - b);
		const med = deltas.length ? deltas[Math.floor(deltas.length / 2)] : null;
		const summary = {
			mode, deltaFromOff: mode === "off" ? 0 : med, minDeltaFromOff: deltas.length ? deltas[0] : null, maxDeltaFromOff: deltas.length ? deltas[deltas.length - 1] : null,
			cells: perCell, expectedPreviewLayerDraws: mode === "off" ? 0 : mode === "architecture" ? 2 : mode === "foliage" ? 4 : 6,
		};
		drawCall[mode] = summary;
		check(`draw-call delta within +8 budget: ${mode}`, perCell.length === 4 && Number.isFinite(summary.deltaFromOff) && summary.deltaFromOff <= 8 && summary.maxDeltaFromOff <= 8, summary);
	}
	check("draw-call real per-frame samples present across modes", MODES.every((m) => drawCall[m]?.cells?.length === 4 && drawCall[m].cells.every((c) => c.frames >= 4 && Number.isFinite(c.deltaFromOff))), Object.fromEntries(MODES.map((m) => [m, drawCall[m]?.cells?.map((c) => c.deltaFromOff)])));

	// 7. Network / kit sheet request proof.
	const netMatrix = {};
	const kitResponses = [];
	const defaultPreviewRequests = [];
	for (const id of MATRIX_CELLS) {
		for (const mode of MODES) {
			const cell = cellOf(id, mode);
			if (!cell) continue;
			const counts = cell.requests?.previewCounts ?? {};
			netMatrix[`${id}/${mode}`] = { counts, previewRequests: cell.requests?.previewRequests ?? [], archiveRequests: cell.requests?.archiveRequests ?? [], responses: cell.assetResponses ?? [] };
			const expect = {
				off: { sea: 1, sky: 1, facade: 0, roof: 0, canopy: 0, fixture: 0 },
				architecture: { sea: 1, sky: 1, facade: 1, roof: 1, canopy: 0, fixture: 1 },
				foliage: { sea: 1, sky: 1, facade: 0, roof: 0, canopy: 1, fixture: 0 },
				both: { sea: 1, sky: 1, facade: 1, roof: 1, canopy: 1, fixture: 1 },
			}[mode];
			const okCounts = Object.entries(expect).every(([k, want]) => want === 0 ? (counts[k] ?? 0) === 0 : (counts[k] ?? 0) >= 1);
			check(`preview request families match mode: ${id}/${mode}`, okCounts, counts);
			const previewResp = (cell.assetResponses ?? []).filter((r) => r.family !== "treesArchive");
			check(`preview asset responses all 200: ${id}/${mode}`, previewResp.length > 0 && previewResp.every((r) => r.status === 200), previewResp.filter((r) => r.status !== 200));
			for (const r of previewResp) kitResponses.push({ cell: id, mode, ...r });
		}
	}
	for (const ctl of cap.controls) {
		const previewOnly = (ctl.assetRequests ?? []).filter((r) => r.family !== "treesArchive");
		defaultPreviewRequests.push(...previewOnly);
	}
	// Verify requested kit files exist on disk with matching response bytes.
	const kitDiskMismatches = [];
	for (const r of kitResponses) {
		if (!r.url.startsWith("/atlas-world/")) continue;
		const p = path.join(ROOT, "front/public", r.url.replace(/^\//, ""));
		if (!existsSync(p)) { kitDiskMismatches.push({ url: r.url, reason: "missing on disk" }); continue; }
		const diskBytes = statSync(p).size;
		if (Number.isFinite(r.bytes) && r.bytes !== diskBytes) kitDiskMismatches.push({ url: r.url, responseBytes: r.bytes, diskBytes });
	}
	const uniqueKitFiles = [...new Set(kitResponses.filter((r) => r.url.startsWith("/atlas-world/")).map((r) => r.url))].sort();
	const previewSheetsRequestedWhenOn = uniqueKitFiles.some((u) => /sea-water-planes-/.test(u)) && uniqueKitFiles.some((u) => /sky-cloud-density-/.test(u)) && uniqueKitFiles.some((u) => /facade-modular-/.test(u)) && uniqueKitFiles.some((u) => /roofscape-modular-/.test(u)) && uniqueKitFiles.some((u) => /canopy-cutout-/.test(u)) && netMatrix["desktop-day/off"] && Object.keys(netMatrix["desktop-day/off"].counts).length > 0;
	const network = {
		previewSheetsRequestedWhenOn: Boolean(previewSheetsRequestedWhenOn),
		defaultOffRequests: defaultPreviewRequests.length,
		uniqueKitFiles,
		kitResponses: { count: kitResponses.length, allStatus200: kitResponses.every((r) => r.status === 200), bytesByFamily: kitResponses.reduce((acc, r) => { acc[r.family] = (acc[r.family] ?? 0) + (Number.isFinite(r.bytes) ? r.bytes : 0); return acc; }, {}), diskMismatches: kitDiskMismatches },
		defaultRoute: cap.controls.map((c) => ({ id: c.id, totalRequests: c.requests?.total ?? null, previewRequests: (c.assetRequests ?? []).filter((r) => r.family !== "treesArchive").length, archiveRequests: (c.existingArchiveRequests ?? []).length })),
		matrix: Object.fromEntries(Object.entries(netMatrix).map(([k, v]) => [k, { counts: v.counts, previewRequests: v.previewRequests.length, archiveRequests: v.archiveRequests.length, responseStatuses: v.responses.filter((r) => r.family !== "treesArchive").map((r) => ({ family: r.family, url: r.url, status: r.status, bytes: r.bytes })) }])),
	};
	check("preview kit sheets requested only with preview flags on", network.previewSheetsRequestedWhenOn && network.defaultOffRequests === 0 && kitDiskMismatches.length === 0, { uniqueKitFiles: uniqueKitFiles.length, defaultPreviewRequests: defaultPreviewRequests.length, mismatches: kitDiskMismatches.slice(0, 4) });

	// 8. Per-tier transfer/decoded memory stats from live layer stats.
	const tierOf = (tier) => {
		const pick = (mode) => cellOf(`${tier}-day`, mode)?.poses?.home?.world?.stats ?? null;
		return { architecture: pick("architecture"), foliage: pick("foliage"), both: pick("both") };
	};
	const tierStats = { desktop: tierOf("desktop"), mobile: tierOf("phone") };
	const tierSummary = {};
	for (const tier of ["desktop", "mobile"]) {
		const arch = tierStats[tier].architecture?.architecture;
		const fol = tierStats[tier].foliage?.foliage;
		const both = tierStats[tier].both;
		tierSummary[tier] = {
			architecture: arch ? { draws: arch.draws, triangles: arch.triangles, bytes: arch.bytes, decodedBytes: arch.decodedBytes, geometryBytes: arch.geometryBytes, textures: arch.textures, textureFiles: arch.textureFiles } : null,
			foliage: fol ? { draws: fol.draws, instances: fol.instances, textureBytes: fol.texture?.bytes, textureDecodedBytes: fol.texture?.decodedBytes, textureLevels: fol.texture?.levels, bytes: fol.bytes, indexBytes: fol.indexBytes, requestedBytes: fol.requestedBytes, geometryBytes: fol.geometryBytes } : null,
			both: both ? { architectureBytes: both.architecture?.bytes, architectureDecodedBytes: both.architecture?.decodedBytes, foliageBytes: both.foliage?.bytes, foliageDecodedBytes: both.foliage?.decodedBytes, foliageTextureBytes: both.foliage?.texture?.bytes, foliageTextureDecodedBytes: both.foliage?.texture?.decodedBytes } : null,
		};
	}
	tierSummary.note = "decodedBytes is the conservative decoded RGBA8 + mip chain estimate, not driver VRAM; transfer bytes are the exact P06b kit tier files summed in layer stats/planning; foliage.bytes additionally counts tree-archive tile bytes fetched at the live pose.";
	check("per-tier transfer/decoded stats recorded and mobile smaller than desktop", Boolean(tierSummary.desktop?.architecture && tierSummary.mobile?.architecture && tierSummary.desktop?.foliage && tierSummary.mobile?.foliage && tierSummary.desktop.architecture.bytes > tierSummary.mobile.architecture.bytes && tierSummary.desktop.foliage.textureBytes > tierSummary.mobile.foliage.textureBytes && tierSummary.desktop.architecture.decodedBytes > tierSummary.mobile.architecture.decodedBytes), tierSummary);

	// 9. Default-off invariance (SSR + browser controls).
	const ssr = cap.ssr ?? { rows: [], allIdentical: false, p05BaselineAllIdentical: false };
	const controlsOk = cap.controls.length === 4 && cap.controls.every((c) => !c.error && (c.errors?.length ?? 0) === 0 && c.poses?.defaultHome?.world?.on === false && c.poses?.defaultHome?.atmosphere?.on === false && c.poses?.defaultHome?.sea?.preview === false && (c.assetRequests ?? []).filter((r) => r.family !== "treesArchive").length === 0);
	for (const ctl of cap.controls) {
		const relDash = ctl.files?.dashboard?.file, relClean = ctl.files?.home?.file;
		const stDash = relDash ? await getStats(relDash) : null;
		const stClean = relClean ? await getStats(relClean) : null;
		check(`default control frames non-blank: ${ctl.id}`, Boolean(stDash && stClean && stDash.stdLuma > 2 && stClean.stdLuma > 2), { dash: stDash?.file, clean: stClean?.file });
	}
	const defaultOffInvariance = {
		ssrIdentical: ssr.allIdentical === true,
		ssrRows: ssr.rows,
		ssrControlBase: ssr.controlBase ?? null,
		ssrNormalizationNote: ssr.normalizationNote ?? null,
		p05BaselineAllIdentical: ssr.p05BaselineAllIdentical ?? null,
		p05BaselineNote: "Historical P05/P03 baseline hashes were captured against earlier remote dev-fixture content; working-tree SSR is byte-identical to the committed-HEAD control dev server serving the same live content on all 4 routes after only dev origin/worktree-path normalisation. The root route still matches the historical baseline; city routes differ because the live remote content changed.",
		browserDefaultRouteWorldOff: cap.controls.every((c) => c.poses?.defaultHome?.world?.on === false),
		browserDefaultRouteAtmosphereOff: cap.controls.every((c) => c.poses?.defaultHome?.atmosphere?.on === false),
		browserDefaultRouteSeaPreviewOff: cap.controls.every((c) => c.poses?.defaultHome?.sea?.preview === false),
		browserDefaultRouteNoPreviewRequests: defaultPreviewRequests.length === 0,
		browserDefaultRouteClean: controlsOk,
		controls: cap.controls.map((c) => ({ id: c.id, viewportName: c.viewportName, clock: c.clock, url: c.defaultUrl, previewRequests: (c.assetRequests ?? []).filter((r) => r.family !== "treesArchive").length, archiveRequests: (c.existingArchiveRequests ?? []).length, errors: c.errors ?? [], files: c.files })),
	};
	check("default SSR 4/4 byte-identical to committed-HEAD control", defaultOffInvariance.ssrIdentical === true, ssr.rows);
	check("default-route browser controls world/atmosphere off + zero preview requests + clean", controlsOk === true, { count: cap.controls.length, controls: defaultOffInvariance.controls.map((c) => ({ id: c.id, preview: c.previewRequests, errors: c.errors })) });

	// 10. Write visual metrics JSON, artifacts index, run.json.
	const requiredFailures = checks.filter((c) => !c.ok);
	const visual = {
		schema: "atlas-world-focus/P06d/visual-metrics/1",
		generatedUtc: new Date().toISOString(),
		source: "deterministic sharp raw-RGB analysis of saved P06d frames/clips; no browser, no network",
		matrix,
		modeIsolation,
		palette,
		runtimeChecks,
		nativeMaskQuery: maskProof,
		drawCalls: drawCall,
		network: { uniqueKitFiles, kitResponsesCount: network.kitResponses.count, bytesByFamily: network.kitResponses.bytesByFamily, defaultRoute: network.defaultRoute },
		tiers: tierSummary,
		clips: clipSummary,
		reducedMotion: freeze,
	};
	const visualPath = path.join(P06D, "checks", "visual-metrics.json");
	writeFileSync(visualPath, JSON.stringify(visual, null, 2) + "\n");

	const artifactFiles = listFiles(P06D).filter((rel) => rel !== "run.json" && !rel.startsWith("_smoke"));
	const artifacts = artifactFiles.map((rel) => {
		const file = absP(rel);
		return { file: rel, bytes: statSync(file).size, sha256: shaFile(file), kind: /\.(jpg|jpeg|png)$/i.test(rel) ? "image" : /\.json$/.test(rel) ? "json" : /\.log$/.test(rel) ? "log" : /\.md$/.test(rel) ? "markdown" : "other" };
	});
	const commands = {
		capture: `xvfb-run -a node scripts/capture-atlas-world-native.mjs --base ${base} --ssr-control ${ssr.controlBase ?? "(committed-HEAD dev server)"} --ssr-control-prefix ${ssr.controlPrefixNormalized ?? "(none)"}`,
		analyze: "node scripts/analyze-atlas-world-native.mjs",
		tests: "node scripts/test-atlas-world.mjs",
		build: "npm --prefix front run build",
		whitespace: "git diff --check",
	};
	const run = {
		schema: "atlas-world-focus/P06d/run/1",
		step: "P06d",
		status: requiredFailures.length === 0 ? "PASS (evidence complete; artefacts uncommitted)" : "FAIL",
		generatedUtc: new Date().toISOString(),
		base,
		build: cap.build,
		mapAssetManifest: cap.mapAssetManifest,
		scopeGate: {
			onlyP06dImplemented: true,
			defaultRouteUntouched: true,
			noThreeJsInstallOrRendererDecision: true,
			noP07: true,
			noDeployR2UploadWhDispatchMapSetRebuild: true,
			noPaidGenerationOrProviderSwitch: true,
			note: "P06d only: default-off reversible live preview of native world A architecture (P06b kit ceiling/seam block, P06b light/contact shading, night hide/restore) and foliage (canopy-cutout alpha-tested silhouettes), wired P06b sea/sky sheets behind atmosphere, evidence and deterministic tests; work uncommitted for lead review.",
		},
		commands,
		checks,
		requiredPassed: checks.length - requiredFailures.length,
		requiredFailed: requiredFailures.length,
		artifacts,
		defaultOffInvariance,
		drawCalls: drawCall,
		network,
		tiers: tierSummary,
		ablation: { matrix, modeIsolation: { seamCloseHighlights: modeIsolation.filter((m) => m.pose === "seamClose"), rows: modeIsolation.length }, palette, runtimeChecks },
		reducedMotion: freeze,
		clips: clipSummary,
		gaps,
		ownershipMaskQuery: maskProof,
		visualMetricsFile: "checks/visual-metrics.json",
		unverified: [
			...(cap.unverified ?? []),
			"Hardware/GPU frame-time, real-device mobile FPS and driver VRAM were not measured; SwiftShader software WebGL2 captures prove raster behaviour only. decodedBytes is a conservative RGBA8/mip estimate.",
			"P06d is not Stop C or art sign-off; P06e/P07 remain out of scope.",
			"Native roof-detail archive layers stay on at seam features (recorded ownership gap: no per-feature id and property tuples match unrelated buildings); the architecture layer does not hide whole layers.",
		],
		failures: requiredFailures,
	};
	writeFileSync(path.join(P06D, "run.json"), JSON.stringify(run, null, 2) + "\n");
	console.log(JSON.stringify({ status: run.status, checks: checks.length, failed: requiredFailures.length, artifacts: artifacts.length, visualMetrics: relP06d(visualPath), drawDeltas: Object.fromEntries(MODES.map((m) => [m, drawCall[m]?.deltaFromOff])), failures: requiredFailures.slice(0, 8).map((c) => ({ name: c.name, detail: c.detail })) }, null, 2));
	if (requiredFailures.length) process.exitCode = 1;
}

main().catch((e) => { console.error(String(e?.stack ?? e)); process.exitCode = 1; });
