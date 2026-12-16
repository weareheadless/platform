#!/usr/bin/env node
/**
 * P07c deterministic evidence analysis (no browser, no network; reads saved frames/JSON only).
 *
 *   node scripts/analyze-atlas-world-p07c.mjs
 *
 * Computes seam A/parity/enhanced frame metrics, enhancement ablation diffs, builds the
 * contact sheet, verifies all P07c checks from capture.json, then writes:
 *   docs/evidence/atlas-world-focus/P07c/frames/contact/contact-sheet.jpg
 *   docs/evidence/atlas-world-focus/P07c/checks/visual-metrics.json
 *   docs/evidence/atlas-world-focus/P07c/run.json
 * Output is restricted to P07c. Any failed required check exits nonzero.
 */
import { createRequire } from "node:module";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

const sharp = createRequire("/home/admin/headless-platform/")("sharp");
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const P07c = path.join(ROOT, "docs", "evidence", "atlas-world-focus", "P07c");
const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
const shaFile = (p) => sha256(readFileSync(p));
const absP = (rel) => path.join(P07c, rel);
const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));
const r4 = (n) => Math.round(n * 10000) / 10000;
const r6 = (n) => Math.round(n * 1e6) / 1e6;

const CELLS = ["desktop-day", "phone-day", "desktop-night", "phone-night"];
const ENH_IDS = ["recesses", "roofscape", "foliage", "materials", "lighting"];
const ABLATION_EXPECT = [
	{ name: "recesses-wall", id: "recesses" },
	{ name: "roofscape-tanks", id: "roofscape" },
	{ name: "roofscape-shade", id: "roofscape" },
	{ name: "foliage-crown", id: "foliage" },
	{ name: "materials-wall", id: "materials" },
	{ name: "lighting-pair", id: "lighting" },
];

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
	let sum = 0, max = 0, changed = 0, strong = 0, changedSum = 0;
	let x0 = w, y0 = h, x1 = -1, y1 = -1;
	let sx0 = w, sy0 = h, sx1 = -1, sy1 = -1;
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
		if (m > 12) {
			strong += 1;
			if (x < sx0) sx0 = x; if (x > sx1) sx1 = x;
			if (y < sy0) sy0 = y; if (y > sy1) sy1 = y;
		}
	}
	const pixels = w * h;
	const bbox = (ax0, ay0, ax1, ay1, count) => count ? { x0: ax0, y0: ay0, x1: ax1, y1: ay1, width: ax1 - ax0 + 1, height: ay1 - ay0 + 1 } : null;
	return {
		sameDimensions: true, width: w, height: h, pixels,
		meanAbsDiff: r4(sum / (pixels * 3)), maxAbsDiff: max,
		changedPixels: changed, sharePixelsChanged: r4(changed / pixels),
		strongChangedPixels: strong, shareStrongChanged: r4(strong / pixels),
		meanAbsDiffChanged: changed ? r4(changedSum / (changed * 3)) : 0,
		diffBBox: bbox(x0, y0, x1, y1, changed),
		strongDiffBBox: bbox(sx0, sy0, sx1, sy1, strong),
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

function escapeXml(s) {
	return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

async function buildContactSheet(plan) {
	const W = 1420;
	const PAD = 14;
	const comps = [];
	let y = 14;
	const addText = (text, x, yy, size = 16, color = "#f3f0e8") => {
		const svg = `<svg width="${W}" height="${size + 10}" xmlns="http://www.w3.org/2000/svg"><text x="${x}" y="${size}" font-family="Helvetica, Arial, sans-serif" font-size="${size}" font-weight="600" fill="${color}">${escapeXml(text)}</text></svg>`;
		comps.push({ input: Buffer.from(svg), left: 0, top: yy });
	};
	const addTile = async (file, x, yy, w, label, labelSize = 12) => {
		if (typeof file !== "string" || !existsSync(file)) return 0;
		const meta = await sharp(file).metadata();
		const h = Math.max(1, Math.round(w * meta.height / meta.width));
		const buf = await sharp(file).resize({ width: w }).jpeg({ quality: 82 }).toBuffer();
		const labelH = 22;
		const bg = Buffer.from(`<svg width="${w}" height="${labelH}" xmlns="http://www.w3.org/2000/svg"><rect width="${w}" height="${labelH}" fill="#151515"/><text x="6" y="15" font-family="Helvetica, Arial, sans-serif" font-size="${labelSize}" fill="#f3f0e8">${escapeXml(label)}</text></svg>`);
		comps.push({ input: bg, left: x, top: yy });
		comps.push({ input: buf, left: x, top: yy + labelH });
		return h + labelH;
	};
	let totalH = 0;
	const sections = [];
	// Seam section: one row per cell with A native / B parity / B enhanced.
	addText("P07c — seam comparison: A native vs B parity vs B enhanced (reduced motion, matched pose/clock)", PAD, y, 20);
	y += 34;
	for (const row of plan.seam) {
		addText(row.title, PAD, y, 15, "#ffd27d");
		y += 24;
		const tileW = Math.floor((W - PAD * 2 - 12 * 2) / 3);
		let maxH = 0;
		for (let i = 0; i < row.tiles.length; i += 1) {
			const t = row.tiles[i];
			const x = PAD + i * (tileW + 12);
			const h = await addTile(absP(t.file), x, y, tileW, t.label);
			if (h > maxH) maxH = h;
		}
		y += maxH + 14;
		const tileH = Math.round(tileW * 0.6) + 22;
		totalH = Math.max(totalH, tileH);
	}
	y += 6;
	addText("Enhancement ablations — same live desktop DPR2 page, all-on except named enhancement off", PAD, y, 20);
	y += 34;
	for (let r = 0; r < plan.ablations.length; r += 2) {
		const pairRow = plan.ablations.slice(r, r + 2);
		const tileW = Math.floor((W - PAD * 2 - 12 * 3) / 4);
		let maxH = 0;
		let x = PAD;
		for (const pair of pairRow) {
			for (const t of pair.tiles) {
				const h = await addTile(absP(t.file), x, y, tileW, t.label, 11);
				if (h > maxH) maxH = h;
				x += tileW + 12;
			}
		}
		y += maxH + 14;
	}
	y += 6;
	addText("Diagnostics / controls — probes, context restore, normal-motion wind, failure fallback, reduced-motion freeze", PAD, y, 20);
	y += 34;
	const diagTileW = Math.floor((W - PAD * 2 - 12 * 4) / 5);
	let maxDiagH = 0;
	for (let i = 0; i < plan.diagnostics.length; i += 1) {
		const t = plan.diagnostics[i];
		const x = PAD + i * (diagTileW + 12);
		const h = await addTile(absP(t.file), x, y, diagTileW, t.label, 10);
		if (h > maxDiagH) maxDiagH = h;
	}
	y += maxDiagH + 14;
	const H = y;
	const base = sharp({ create: { width: W, height: H, channels: 3, background: { r: 17, g: 17, b: 17 } } });
	const outFile = path.join(P07c, "frames", "contact", "contact-sheet.jpg");
	await base.composite(comps).jpeg({ quality: 80 }).toFile(outFile);
	return { file: "frames/contact/contact-sheet.jpg", width: W, height: H, bytes: statSync(outFile).size, sha256: shaFile(outFile) };
}

async function main() {
	const capturePath = path.join(P07c, "capture.json");
	if (!existsSync(capturePath)) throw new Error("capture.json missing; run scripts/capture-atlas-world-p07c.mjs first");
	const cap = readJson(capturePath);
	mkdirSync(path.join(P07c, "checks"), { recursive: true });
	const checks = [];
	const addCheck = (id, ok, detail = "") => {
		checks.push({ id, ok: Boolean(ok), detail: ok ? "" : String(typeof detail === "string" ? detail : JSON.stringify(detail)).slice(0, 2000) });
		if (!ok) console.error(`FAIL ${id}: ${typeof detail === "string" ? detail : JSON.stringify(detail).slice(0, 1200)}`);
	};
	const metrics = {
		schema: "atlas-world-focus/P07c/metrics/1",
		generatedUtc: new Date().toISOString(),
		cells: {}, parityCauseSplit: {}, ablations: {}, diagnostics: null, contactSheet: null, checks: [],
	};
	const statsCache = {};
	const getStats = async (rel) => {
		if (!rel) return null;
		if (statsCache[rel]) return statsCache[rel];
		const f = absP(rel);
		if (!existsSync(f)) return null;
		statsCache[rel] = { file: rel, ...(await frameStats(f)) };
		return statsCache[rel];
	};

	addCheck("capture-harness", cap.schema === "atlas-world-focus/P07c/capture/1" && (cap.failures?.length ?? 1) === 0, cap.failures);
	addCheck("cells-present", Array.isArray(cap.cells) && cap.cells.length === 4 && CELLS.every((id) => cap.cells.some((c) => c.id === id)), (cap.cells ?? []).map((c) => c.id));
	addCheck("native-a-cells-present", Array.isArray(cap.nativeACells) && cap.nativeACells.length === 4 && CELLS.every((id) => cap.nativeACells.some((c) => c.id === id)), (cap.nativeACells ?? []).map((c) => c.id));

	const cellsById = new Map((cap.cells ?? []).map((c) => [c.id, c]));
	const nativeById = new Map((cap.nativeACells ?? []).map((c) => [c.id, c]));
	const auxById = new Map((cap.aCauseSplit ?? []).map((c) => [c.id, c]));
	const frames = [];
	let framingAllOk = true;
	let glAllOk = true;
	let sentAllOk = true;
	let parityAllOk = true;

	for (const id of CELLS) {
		const cell = cellsById.get(id);
		const isPhone = id.startsWith("phone-");
		const isNight = id.includes("night");
		if (!cell || cell.error) {
			addCheck(`cell-clean:${id}`, false, cell?.error ?? "missing cell");
			framingAllOk = false; glAllOk = false; sentAllOk = false; parityAllOk = false;
			continue;
		}
		addCheck(`cell-clean:${id}`, (cell.errors?.length ?? 0) === 0 && (cell.consoleErrors?.length ?? 0) === 0 && (cell.networkB?.badResponses?.length ?? 1) === 0 && (cell.networkB?.allAssetResponsesOk === true),
			{ errors: cell.errors, consoleErrors: cell.consoleErrors, badResponses: cell.networkB?.badResponses, assetsOk: cell.networkB?.allAssetResponsesOk });
		const f = cell.files ?? {};
		const frameKeys = ["dashboard", "bEnhanced", "bParity"];
		const frameStatsMap = {};
		let framesOk = true;
		for (const key of frameKeys) {
			const rec = f[key];
			const st = await getStats(rec?.file);
			frameStatsMap[key] = st;
			if (!rec || !st || st.sha256 !== rec.sha256 || st.bytes !== rec.bytes) framesOk = false;
			frames.push({
				id: `${id}-${key}`, cell: id, kind: key, file: rec?.file ?? null, bytes: st?.bytes ?? null, sha256: st?.sha256 ?? null,
				width: st?.width ?? null, height: st?.height ?? null, pose: key === "dashboard" ? "home" : "seam", probesHidden: key !== "dashboard", pageErrors: cell.errors?.length ?? 0,
			});
		}
		addCheck(`frames-exist:${id}`, framesOk, Object.fromEntries(frameKeys.map((k) => [k, f[k]?.file ?? null])));
		const nonBlank = (st) => Boolean(st && st.stdLuma > 2 && st.meanLuma > 2 && st.histogramEntropyBits > 0.5);
		addCheck(`frames-nonblank:${id}`, nonBlank(frameStatsMap.dashboard) && nonBlank(frameStatsMap.bEnhanced) && nonBlank(frameStatsMap.bParity),
			{ dashboard: frameStatsMap.dashboard, bEnhanced: frameStatsMap.bEnhanced, bParity: frameStatsMap.bParity });
		const expDash = isPhone ? [780, 1688] : [1440, 900];
		addCheck(`frame-dimensions:${id}`, frameStatsMap.dashboard?.width === expDash[0] && frameStatsMap.dashboard?.height === expDash[1] && frameStatsMap.bEnhanced?.width === expDash[0] && frameStatsMap.bParity?.width === expDash[0] && frameStatsMap.bEnhanced?.height >= 400,
			{ dashboard: [frameStatsMap.dashboard?.width, frameStatsMap.dashboard?.height], bEnhanced: [frameStatsMap.bEnhanced?.width, frameStatsMap.bEnhanced?.height], bParity: [frameStatsMap.bParity?.width, frameStatsMap.bParity?.height] });

		// Seam framing (phone must actually frame the seam block legibly on all three seam features).
		const fr = cell.framing;
		const framingOk = Boolean(fr?.bbox && fr?.mapBox &&
			fr.bbox.minX >= 8 && fr.bbox.minY >= 8 && fr.bbox.maxX <= fr.mapBox.width - 8 && fr.bbox.maxY <= fr.mapBox.height - 8 &&
			Array.isArray(fr.perFeature) && fr.perFeature.length === 3 &&
			fr.perFeature.every((p) => p.minX >= 0 && p.maxX <= fr.mapBox.width && p.minY >= 0 && p.maxY <= fr.mapBox.height && p.width >= 24 && p.height >= 24));
		if (!framingOk) framingAllOk = false;
		addCheck(`seam-framing:${id}`, framingOk, fr);
		const seamDiff = await diffFiles(absP(f.bParity.file), absP(f.bEnhanced.file));
		const aVsParity = await diffFiles(absP(nativeById.get(id)?.file?.file ?? ""), absP(f.bParity.file)).catch(() => ({ error: "missing native A frame" }));

		// Stats / renderer / GL contract.
		const sh = cell.statsB?.shared;
		const ws = cell.statsB?.world;
		const glOk = sh?.glState?.totalMismatches === 0 && sh?.glState?.constructorMismatches === 0 && sh?.glState?.passed === true &&
			sh?.glState?.boundaryFrames > 0 && sh?.glState?.lastPreDigest === sh?.glState?.lastPostDigest &&
			sh?.framebuffer?.checks > 0 && sh?.framebuffer?.failbacks === 0 && sh?.framebuffer?.lastBindingKind === "default" &&
			sh?.framebuffer?.matchedFrames === sh?.framebuffer?.checks && sh?.glError === 0;
		if (!glOk) glAllOk = false;
		addCheck(`gl-state-restore-cell:${id}`, glOk, { glState: sh?.glState, framebuffer: sh?.framebuffer, glError: sh?.glError });
		addCheck(`renderer-contract-cell:${id}`, sh?.ready === true && sh?.failed === false && sh?.renderer?.suppliedContext === true && sh?.renderer?.autoClear === false && sh?.renderer?.autoClearDisabled === true &&
			sh?.renderer?.rendererSizeMutations === 0 && sh?.renderer?.pixelRatioMutations === 0 && sh?.renderer?.animationLoopMutations === 0 && sh?.renderer?.shadowMapEnabled === false &&
			Object.values(sh?.forbiddenCalls ?? {}).every((v) => v === 0) && sh?.library?.version === "0.180.0" && sh?.library?.revision === "180" && sh?.library?.license === "MIT" &&
			(sh?.context?.sharedWithMap ?? true) === true,
			{ renderer: sh?.renderer, forbidden: sh?.forbiddenCalls, library: sh?.library, context: sh?.context });
		const sent = cell.sentinel;
		const sentOk = sent?.ok === true && sent?.label === "P07B-SENTINEL" && sent?.match?.match === true && sent?.match?.maxDelta === 0 &&
			JSON.stringify(sent?.match?.before) === "[255,0,255,255]" && JSON.stringify(sent?.match?.after) === "[255,0,255,255]" &&
			sent?.beforeRestoreMismatches === 0 && sent?.stateResetCalled === true && sent?.restoreCalled === true;
		if (!sentOk) sentAllOk = false;
		addCheck(`sentinel-before-after:${id}`, sentOk, sent);

		// Enhancement state stats: all five built and toggleable; per-enhancement costs recorded.
		const enh = sh?.enhancements;
		const enhOk = Array.isArray(enh?.built) && ENH_IDS.every((e) => enh.built.includes(e)) && ENH_IDS.every((e) => enh?.stats?.[e]?.built === true) &&
			enh?.list === (isNight ? "all" : "all") && (isNight ? true : ENH_IDS.every((e) => enh?.enabled?.[e] === true)) &&
			enh?.stats?.recesses?.bytes > 0 && enh?.stats?.roofscape?.bytes > 0 && enh?.stats?.foliage?.bytes > 0 &&
			enh?.stats?.materials?.detail?.shaderOnly === true && enh?.stats?.materials?.bytes === 0 && enh?.stats?.materials?.detail?.textureBytesAdded === 0 &&
			enh?.stats?.lighting?.detail?.shadowMap === false && enh?.stats?.lighting?.detail?.boxes > 0 && enh?.stats?.lighting?.bytes > 0 &&
			enh?.stats?.foliage?.detail?.trees > 0 && enh?.stats?.foliage?.detail?.broadleaf > 0 && enh?.stats?.foliage?.detail?.palm > 0 &&
			enh?.stats?.roofscape?.detail?.kinds?.tank > 0 && enh?.stats?.roofscape?.detail?.kinds?.shade > 0 &&
			ENH_IDS.every((e) => typeof enh.stats[e].aCanReproduce === "string" && enh.stats[e].aCanReproduce.length > 0);
		addCheck(`enhancements-built-toggled:${id}`, enhOk, enh);
		const parityStats = cell.statsBParity;
		const parityOk = cell.parityToggle?.ok === true && cell.parityToggle?.list === "none" &&
			ENH_IDS.every((e) => parityStats?.enhancements?.enabled?.[e] === false) && parityStats?.enhancements?.list === "none" &&
			parityStats?.geometry?.triangles > 0 && parityStats?.debug?.visibleMeshes?.foliageBaseline === true &&
			parityStats?.debug?.visibleMeshes?.trim === false && (isNight || parityStats?.debug?.visibleMeshes?.propsBase === true) &&
			(parityStats?.draws ?? 0) > 0 && (sh?.draws ?? 0) > (parityStats?.draws ?? 0) &&
			(sh?.triangles ?? 0) > (parityStats?.triangles ?? 0);
		if (!parityOk) parityAllOk = false;
		addCheck(`parity-toggle:${id}`, parityOk, { parityToggle: cell.parityToggle, parity: parityStats, enhanced: { draws: sh?.draws, triangles: sh?.triangles } });

		// Ownership mask and no native duplication.
		const ownership = ws?.ownership;
		const maskedOk = isNight
			? ownership?.masked === false && sh?.dayVisible === false && sh?.opacity === 0 && sh?.debug?.visibleMeshes?.facade === false && sh?.debug?.visibleMeshes?.roof === false && sh?.debug?.visibleMeshes?.trim === false && sh?.debug?.visibleMeshes?.propsBase === false
			: ownership?.masked === true && ownership?.keys?.reliable === true && Array.isArray(ownership?.keys?.keys) && ownership.keys.keys.length === 4 &&
				(ownership?.layers?.length ?? 0) === 4 && Array.isArray(ownership?.keys?.missing) && ownership.keys.missing.length === 0 &&
				ws?.coarseTreesDisabled === true && cell.statsB?.maskedNativeQuery?.matchingMaskedFeatures === 0;
		addCheck(`ownership-mask-night-r9:${id}`, maskedOk, { ownership, coarse: ws?.coarseTreesDisabled, maskedQuery: cell.statsB?.maskedNativeQuery, dayVisible: sh?.dayVisible, opacity: sh?.opacity, visible: sh?.debug?.visibleMeshes });
		if (!isNight) {
			addCheck(`masked-native-query-nonvacuous:${id}`, cell.statsB?.maskedNativeQuery?.matchingMaskedFeatures === 0 && (cell.statsB?.maskedNativeQuery?.maskedLayerFeatureCount ?? 0) > 0, cell.statsB?.maskedNativeQuery);
		}
		addCheck(`no-native-duplication-cell:${id}`, sh?.ready === true && sh?.failed === false && (ws?.fallbackEvents?.length ?? 0) === 0 &&
			Array.isArray(ws?.layerOrder) && ws.layerOrder.indexOf("atlas-world-shared") >= 0 &&
			(!isNight || ownership?.masked === false),
			{ layerOrder: ws?.layerOrder, fallback: ws?.fallbackEvents, ownership });
		addCheck(`night-r9-restores-native:${id}`, !isNight || (sh?.dayVisible === false && sh?.opacity === 0 && ownership?.masked === false && (ws?.layerOrder ?? []).includes("buildings-wall") && (ws?.layerOrder ?? []).includes("buildings")),
			{ dayVisible: sh?.dayVisible, opacity: sh?.opacity, ownership: ownership?.masked, layerOrder: ws?.layerOrder });

		// Network: shared lazy Three/adapter/kit/fixture/trees, native module absent.
		const net = cell.networkB;
		const perf = cell.perfB;
		const handoverMark = perf?.marks?.find((m) => m.name === "atlas:handover")?.startTime ?? null;
		const threeEntries = (perf?.entries ?? []).filter((e) => /three\.(module|core)\.min\.js/.test(e.name));
		const threeStart = threeEntries.length ? Math.min(...threeEntries.map((e) => e.startTime)) : null;
		const tl = sh?.timeline ?? {};
		// Lazy order proof from adapter timeline: adapter starts when handover reveals the map,
		// data (fixture/kit/tree archive) loads after adapter start, then Three imports, then ready.
		const timelineOrdered = Number.isFinite(tl.handoverTriggeredAt) && Number.isFinite(tl.adapterStartedAt) && Number.isFinite(tl.dataLoadedAt) && Number.isFinite(tl.threeImportedAt) && Number.isFinite(tl.readyAt) &&
			tl.handoverTriggeredAt > 0 && tl.adapterStartedAt >= tl.handoverTriggeredAt && tl.dataLoadedAt >= tl.adapterStartedAt && tl.threeImportedAt >= tl.dataLoadedAt && tl.readyAt >= tl.threeImportedAt;
		const threeResourceAfterHandover = threeStart == null || handoverMark == null ? null : threeStart >= handoverMark - 5;
		const afterGeography = timelineOrdered && threeResourceAfterHandover !== false;
		const netOk = net?.threeRequests === 2 && net?.adapterRequests > 0 && net?.nativeModuleRequests === 0 && net?.fixtureRequests > 0 && net?.kitTextureRequests > 0 && net?.treesArchiveRequests > 0 &&
			net?.allAssetResponsesOk === true && (net?.badResponses?.length ?? 1) === 0 && afterGeography;
		addCheck(`shared-lazy-network:${id}`, netOk, { network: net, handoverMark, threeStart, threeResourceAfterHandover, timeline: tl, timelineOrdered, afterGeography });

		const nativeCell = nativeById.get(id);
		const nativeReq = nativeCell?.network;
		const nativeOk = nativeCell && !nativeCell.error && nativeCell.state?.world?.mode === "both" &&
			nativeCell.state?.world?.architecture?.ready === true && nativeCell.state?.world?.foliage?.ready === true &&
			nativeCell.state?.world?.ownership?.masked === (isNight ? false : true) &&
			nativeReq?.threeRequests === 0 && nativeReq?.adapterRequests === 0 && nativeReq?.nativeModuleRequests > 0 &&
			(nativeCell.errors?.length ?? 0) === 0 && (nativeCell.consoleErrors?.length ?? 0) === 0;
		addCheck(`native-a-cell:${id}`, nativeOk, { state: nativeCell?.state, network: nativeReq, errors: nativeCell?.errors, console: nativeCell?.consoleErrors });
		const poseMatched = (() => {
			const a = nativeCell?.state?.pose, b = cell.poses?.seamActual;
			if (!a || !b) return false;
			const d = (x, y) => Math.abs((x ?? 0) - (y ?? 0));
			const lng = Array.isArray(a.center) ? a.center[0] : a.center?.lng, lat = Array.isArray(a.center) ? a.center[1] : a.center?.lat;
			const blng = Array.isArray(b.center) ? b.center[0] : b.center?.lng, blat = Array.isArray(b.center) ? b.center[1] : b.center?.lat;
			return d(lng, blng) < 1e-6 && d(lat, blat) < 1e-6 && d(a.zoom, b.zoom) < 1e-3 && d(a.pitch, b.pitch) < 1e-3 && d(a.bearing, b.bearing) < 1e-3;
		})();
		addCheck(`matched-pose-a-b:${id}`, poseMatched, { nativePose: nativeCell?.state?.pose, bPose: cell.poses?.seamActual });

		metrics.cells[id] = {
			clock: cell.clock, viewport: cell.viewport, dpr: cell.dpr, isPhone,
			framing: fr, pose: cell.poses,
			frames: Object.fromEntries(frameKeys.map((k) => [k, { ...f[k], ...frameStatsMap[k] }])),
			aVsBParity: aVsParity,
			bParityVsBEnhanced: seamDiff,
			bEnhancedStats: {
				ready: sh?.ready, failed: sh?.failed, frames: sh?.frames, draws: sh?.draws, triangles: sh?.triangles, vertices: sh?.vertices, glError: sh?.glError,
				dayVisible: sh?.dayVisible, opacity: sh?.opacity, renderTiming: sh?.renderTiming,
				glState: sh?.glState, framebuffer: sh?.framebuffer, renderer: sh?.renderer, library: sh?.library,
				geometry: sh?.geometry, foliage: sh?.foliage, textures: sh?.textures, enhancements: sh?.enhancements, enhancementTiming: sh?.enhancementTiming,
				ownership, coarseTreesDisabled: ws?.coarseTreesDisabled, fallbackEvents: ws?.fallbackEvents, layerOrder: ws?.layerOrder,
				maskedNativeQuery: cell.statsB?.maskedNativeQuery, ambient: cell.statsB?.ambient,
				context: sh?.context, forbiddenCalls: sh?.forbiddenCalls, timeline: sh?.timeline,
			},
			parityStats: parityStats,
			network: net, nativeControl: { state: nativeCell?.state, network: nativeReq },
			laziness: { handoverMark, threeStart, threeEntries, threeResourceAfterHandover, timeline: tl, timelineOrdered, afterGeography },
		};
	}

	addCheck("gl-state-restore", glAllOk, "one or more cells failed GL state restore");
	addCheck("sentinel-before-after", sentAllOk, "one or more cells failed sentinel before/after");
	addCheck("parity-toggle-all-cells", parityAllOk, "one or more cells failed parity toggle");
	addCheck("seam-framing-desktop-phone", framingAllOk, "seam block not framed legibly on desktop/phone");

	// ---- A vs B parity cause split (desktop day frames; labelled per-part toggles) ----
	const dd = cellsById.get("desktop-day");
	if (dd) {
		const f = dd.files;
		const cause = {};
		const auxArch = auxById.get("desktop-day-architecture");
		const auxFol = auxById.get("desktop-day-foliage");
		const aArchFile = auxArch?.file?.file ?? "frames/seam/desktop-day-a-architecture.jpg";
		const aFolFile = auxFol?.file?.file ?? "frames/seam/desktop-day-a-foliage.jpg";
		const pairs = [
			["combined:a-native-vs-b-parity", nativeById.get("desktop-day")?.file?.file, f.bParity?.file],
			["architecture-only:a-vs-b-parity", aArchFile, f.bParityArchitecture?.file],
			["foliage-only:a-vs-b-parity", aFolFile, f.bParityFoliage?.file],
			["enhanced:b-parity-vs-b-enhanced", f.bParity?.file, f.bEnhanced?.file],
			["b-parity-foliage-contribution", f.bParity?.file, f.bParityArchitecture?.file],
			["b-parity-architecture-contribution", f.bParity?.file, f.bParityFoliage?.file],
		];
		for (const [k, a, b] of pairs) {
			if (a && b && existsSync(absP(a)) && existsSync(absP(b))) cause[k] = await diffFiles(absP(a), absP(b));
			else cause[k] = { error: "missing frame", a, b };
		}
		metrics.parityCauseSplit = {
			frames: {
				aArchitecture: aArchFile,
				aFoliage: aFolFile,
				bParityArchitecture: f.bParityArchitecture?.file,
				bParityFoliage: f.bParityFoliage?.file,
			},
			note: "Labelled cause-split captures at the same pose/clock. B parity part contributions come from hiding B foliage or B architecture on the same live B parity page (full vs part-hidden). A-vs-B same-part frames are separate native pages/toggles: A ?world=architecture leaves the base coarse canopy enabled while B shared mode disables coarse trees and owns the canopy, and A ?world=foliage has native base buildings while B parity masks its replaced tuples, so architecture-only/foliage-only diffs include those ownership/tree-ownership and renderer/shading/AA/JPEG effects; they are not a pure exact pixel mask. The combined A-vs-B parity frame is the primary silhouette/occlusion comparison. Masked native tuples are separately proven by ownership keys + native filter + rendered masked matches 0 across >0 returned non-owned features.",
			metrics: cause,
		};
		const splitOk = ["combined:a-native-vs-b-parity", "architecture-only:a-vs-b-parity", "foliage-only:a-vs-b-parity", "enhanced:b-parity-vs-b-enhanced", "b-parity-foliage-contribution", "b-parity-architecture-contribution"].every((k) => cause[k]?.sameDimensions && cause[k].changedPixels > 0);
		addCheck("a-b-parity-cause-split", splitOk && (auxArch && auxFol && !auxArch.error && !auxFol.error && Boolean(f.bParityArchitecture && f.bParityFoliage)),
			{ cause, nativeArch: auxArch?.error ?? null, nativeFol: auxFol?.error ?? null });
	} else addCheck("a-b-parity-cause-split", false, "desktop-day missing");

	// ---- Ablations ----
	const ab = cap.ablations;
	if (!ab || ab.error) {
		addCheck("ablations-clean", false, ab?.error ?? "missing ablations");
	} else {
		addCheck("ablations-clean", (ab.errors?.length ?? 1) === 0 && (ab.consoleErrors?.length ?? 1) === 0 && (ab.pairs?.length ?? 0) === ABLATION_EXPECT.length,
			{ errors: ab.errors, console: ab.consoleErrors, pairs: ab.pairs?.map((p) => p.name) });
		const pairMap = new Map((ab.pairs ?? []).map((p) => [p.name, p]));
		for (const exp of ABLATION_EXPECT) {
			const pair = pairMap.get(exp.name);
			if (!pair) { addCheck(`ablation:${exp.name}`, false, "missing pair"); continue; }
			const onFile = pair.on?.file, offFile = pair.off?.file;
			const onSt = await getStats(onFile), offSt = await getStats(offFile);
			const diff = onSt && offSt ? await diffFiles(absP(onFile), absP(offFile)) : { error: "missing frame" };
			const toggleOk = pair.toggle?.ok === true && typeof pair.toggle?.list === "string" && pair.toggle.list !== "all" && !pair.toggle.list.split(",").includes(exp.id) && pair.toggle.list.length > 0;
			const statsOk = onSt && offSt && onSt.width === offSt.width && onSt.width >= 1200 && onSt.sha256 === pair.on.sha256 && offSt.sha256 === pair.off.sha256;
			const diffOk = diff.sameDimensions && diff.changedPixels > 0 && diff.strongChangedPixels > 0;
			addCheck(`ablation:${exp.name}`, toggleOk && statsOk && diffOk, { toggle: pair.toggle, on: onSt?.file, off: offSt?.file, diff });
			metrics.ablations[exp.name] = {
				enhancement: exp.id, pose: pair.pose, toggle: pair.toggle,
				on: { ...onSt, stats: { enabled: pair.on.stats?.enabled, list: pair.on.stats?.list, draws: pair.on.stats?.draws, triangles: pair.on.stats?.triangles, pace: pair.on.pace, renderTiming: pair.on.stats?.renderTiming } },
				off: { ...offSt, stats: { enabled: pair.off.stats?.enabled, list: pair.off.stats?.list, draws: pair.off.stats?.draws, triangles: pair.off.stats?.triangles, pace: pair.off.pace, renderTiming: pair.off.stats?.renderTiming } },
				diff,
			};
		}
		// Each named enhancement must be individually toggleable and observed in its ablation(s).
		const toggledIds = new Set((ab.pairs ?? []).map((p) => ABLATION_EXPECT.find((e) => e.name === p.name)?.id).filter(Boolean));
		addCheck("ablations-all-enhancements", ENH_IDS.every((id) => toggledIds.has(id)), [...toggledIds]);
		metrics.ablationsSummary = {
			note: "All ablations captured on one live desktop DPR2 reduced-motion B page (1000x700 viewport -> 2000x1266 map frames). on/off toggle via live API restores all-on between pairs. Live render pace is noisy on SwiftShader and is reported, not gated.",
			pairs: Object.fromEntries(Object.entries(metrics.ablations).map(([k, v]) => [k, {
				enhancement: v.enhancement, changedPixels: v.diff.changedPixels, sharePixelsChanged: v.diff.sharePixelsChanged,
				strongChangedPixels: v.diff.strongChangedPixels, shareStrongChanged: v.diff.shareStrongChanged,
				diffBBox: v.diff.diffBBox, strongDiffBBox: v.diff.strongDiffBBox,
				drawsOn: v.on.stats.draws, drawsOff: v.off.stats.draws,
				paceOnAvgMs: v.on.stats.pace?.avgMs, paceOffAvgMs: v.off.stats.pace?.avgMs,
			}])),
		};
	}

	// ---- Diagnostics ----
	const diag = cap.diagnostics;
	if (!diag || diag.error) {
		addCheck("diagnostics-clean", false, diag?.error ?? "missing diagnostics");
	} else {
		addCheck("diagnostics-clean", (diag.unexpectedPageErrors?.length ?? 1) === 0 && (diag.unexpectedPageErrors?.length ?? 0) === 0, { unexpected: diag.unexpectedPageErrors, console: diag.consoleErrors });
		const pq = diag.parityQuery;
		addCheck("worldEnh-none-parity", pq?.list === "none" && ENH_IDS.every((e) => pq?.enabled?.[e] === false) && pq?.geometry?.trimTriangles === 0 && pq?.foliage?.mode === "cutout-cards" && pq?.foliage?.trees > 0, pq);
		const freeze = diag.reducedFreeze;
		addCheck("reduced-motion-freeze", freeze?.identical === true && freeze?.frameHashes?.[0] === freeze?.frameHashes?.[1] && freeze?.ambient?.paused === "reduced-motion" && freeze?.ambient?.running === false && freeze?.ambient?.ticks === 0 && freeze?.ambient?.time === 0 && freeze?.ambient?.requests === 0, freeze);
		const probes = diag.probes ?? [];
		const probesOk = probes.length >= 4 && probes.every((p) => p.pass === true && p.visibleCount === 5 && p.maxVisibleErrorPx <= 1 && p.maxErrorPx <= 1 && p.dpr === 2 && p.canvas?.pixelRatio === 2) &&
			probes.some((p) => /resize/.test(p.id));
		addCheck("diagnostics-probes", probesOk, probes);
		const after = diag.afterRestore;
		const contextOk = diag.lost?.shared?.contextLost === true && diag.lost?.world?.ownership?.masked === false && diag.lost?.world?.coarseTreesDisabled === false &&
			diag.restored?.ok === true && after?.shared?.ready === true && after?.shared?.failed === false && after?.shared?.glState?.totalMismatches === 0 && after?.shared?.glState?.passed === true &&
			after?.shared?.framebuffer?.failbacks === 0 && after?.shared?.framebuffer?.lastBindingKind === "default" && after?.shared?.glError === 0 &&
			after?.shared?.context?.restoreCount >= 1 && after?.world?.ownership?.masked === true && after?.world?.coarseTreesDisabled === true &&
			after?.probes?.pass === true && ENH_IDS.every((e) => after?.shared?.enhancements?.[e] === true);
		addCheck("context-loss-restore", contextOk, { lost: diag.lost, restored: diag.restored, after });
		const td = diag.teardown;
		const teardownOk = td?.hasLayerAfter === false && td?.stats?.phase === "disposed" && td?.stats?.ready === false && td?.stats?.onRemoveCount >= 2 &&
			(td?.stats?.disposed?.total ?? 0) > 0 && (td?.stats?.disposed?.doubleDispose ?? 1) === 0 &&
			td?.world?.ownership?.masked === false && td?.world?.coarseTreesDisabled === false && td?.filterHasOwnershipKeys === false &&
			(td?.stats?.context?.restoreCount ?? 0) >= 1;
		addCheck("teardown-dispose", teardownOk, td);
		const knownRace = diag.knownMapLibreContextRaceErrors ?? [];
		addCheck("diagnostics-known-maplibre-context-race", Array.isArray(diag.unexpectedPageErrors) && diag.unexpectedPageErrors.length === 0, { known: knownRace, unexpected: diag.unexpectedPageErrors });
		metrics.diagnostics = {
			parityQuery: pq, probes, before: diag.before, lost: diag.lost, restored: diag.restored, afterRestore: after, teardown: td,
			reducedFreeze: freeze, knownMapLibreContextRaceErrors: knownRace, unexpectedPageErrors: diag.unexpectedPageErrors ?? [],
		};
	}
	const motion = cap.motion;
	const motionOk = Boolean(motion && !motion.error && motion.framesDiffer === true && motion.timeAdvanced === true && motion.paused == null &&
		motion.ambient0?.running === true && motion.ambient1?.running === true && (motion.ambient1?.time ?? 0) > (motion.ambient0?.time ?? 0) &&
		(motion.errors?.length ?? 1) === 0 && (motion.consoleErrors?.length ?? 1) === 0);
	addCheck("normal-motion-wind-control", motionOk, motion);
	const failure = cap.failure;
	const expected500 = (failure?.consoleErrors ?? []).filter((c) => /Failed to load resource.*500/.test(c.text) && /\/atlas-world-preview\/block\.json$/.test(c.url));
	const failureOk = Boolean(failure && !failure.error && failure.state?.hasLayer === false &&
		(failure.state?.world?.fallbackEvents?.length ?? 0) >= 1 && /500/.test(failure.state?.world?.fallbackEvents?.[0]?.reason ?? "") &&
		failure.state?.world?.ownership?.masked === false && failure.state?.world?.coarseTreesDisabled === false &&
		(failure.errors?.length ?? 1) === 0 && (failure.consoleErrors?.length ?? 1) === expected500.length &&
		failure.expected?.failedFixtureResponse === 1);
	addCheck("failure-fallback", failureOk, { state: failure?.state, errors: failure?.errors, console: failure?.consoleErrors, expected: failure?.expected });
	metrics.failure = { state: failure?.state, expected: failure?.expected, pageErrors: failure?.errors ?? [], expectedInjectedConsoleErrors: expected500, file: failure?.file ?? null };

	// ---- Default-off / native A controls + SSR 4/4 ----
	const dc = cap.defaultControl;
	const defaultRouteOk = Boolean(dc && !dc.error && dc.live === true && dc.useful === true && dc.state?.worldOn === false &&
		dc.network?.threeRequests === 0 && dc.network?.adapterRequests === 0 && dc.network?.nativeModuleRequests === 0 &&
		dc.network?.fixtureRequests === 0 && dc.network?.kitTextureRequests === 0 && (dc.errors?.length ?? 1) === 0 && (dc.consoleErrors?.length ?? 1) === 0 && (dc.network?.badResponses?.length ?? 1) === 0);
	addCheck("default-route-zero-three", defaultRouteOk, { live: dc?.live, useful: dc?.useful, worldOn: dc?.state?.worldOn, network: dc?.network, errors: dc?.errors, console: dc?.consoleErrors });
	const na = cap.nativeAControl;
	const nativeAOk = Boolean(na && !na.error && na.state?.world?.mode === "both" && na.state?.world?.architecture?.ready === true && na.state?.world?.architecture?.failed === false &&
		na.state?.world?.foliage?.ready === true && na.state?.world?.foliage?.failed === false && na.state?.world?.ownership?.masked === true && na.state?.world?.coarseTreesDisabled === true &&
		(na.state?.world?.fallbackEvents?.length ?? 1) === 0 && na.network?.threeRequests === 0 && na.network?.adapterRequests === 0 && na.network?.nativeModuleRequests > 0 &&
		(na.errors?.length ?? 1) === 0 && (na.consoleErrors?.length ?? 1) === 0 && (na.network?.badResponses?.length ?? 1) === 0);
	addCheck("native-a-control-zero-three", nativeAOk, { state: na?.state?.world, network: na?.network, errors: na?.errors, console: na?.consoleErrors });
	const ssr = cap.ssr;
	const routes = (ssr?.rows ?? []).map((r) => ({ route: r.route, status: r.status, controlStatus: r.controlStatus, identical: r.identical === true, sha256: r.sha256, bytes: r.bytes, controlSha256: r.controlSha256, controlNormalizedSha256: r.controlNormalizedSha256 }));
	const ssrOk = Boolean(ssr && ssr.allIdentical === true && routes.length === 4 && routes.every((r) => r.identical === true && r.status === 200 && r.controlStatus === 200));
	addCheck("default-ssr-4of4-identical-676068a", ssrOk, ssr?.rows?.map((r) => ({ route: r.route, identical: r.identical, status: r.status, controlStatus: r.controlStatus })));

	// ---- Contact sheet ----
	const contactSeam = CELLS.map((id) => {
		const c = cellsById.get(id);
		return {
			title: id,
			tiles: [
				{ file: nativeById.get(id)?.file?.file, label: `${id} — A native (?world=both)` },
				{ file: c?.files?.bParity?.file, label: `${id} — B parity (all enhancements off)` },
				{ file: c?.files?.bEnhanced?.file, label: `${id} — B enhanced (all on)` },
			],
		};
	});
	const contactAblations = ABLATION_EXPECT.map((e) => {
		const pair = (ab?.pairs ?? []).find((p) => p.name === e.name);
		return {
			name: e.name,
			tiles: [
				{ file: pair?.on?.file, label: `${e.name} — ${e.id} ON` },
				{ file: pair?.off?.file, label: `${e.name} — ${e.id} OFF` },
			],
		};
	});
	const contactDiagnostics = [
		{ file: diag?.files?.probes?.file, label: "probes (DPR2 pose)" },
		{ file: diag?.files?.restored?.file, label: "after context restore" },
		{ file: motion?.file, label: "normal-motion wind" },
		{ file: failure?.file?.file, label: "failure fallback (injected 500)" },
		{ file: "frames/diagnostics/reduced-freeze.jpg", label: "reduced-motion freeze" },
	];
	if (existsSync(path.join(P07c, "frames/contact"))) {
		metrics.contactSheet = await buildContactSheet({ seam: contactSeam, ablations: contactAblations, diagnostics: contactDiagnostics });
		addCheck("contact-sheet", existsSync(path.join(P07c, "frames/contact/contact-sheet.jpg")) && metrics.contactSheet.width >= 1200 && metrics.contactSheet.height >= 800, metrics.contactSheet);
	} else addCheck("contact-sheet", false, "contact dir missing");

	// ---- Source/itemized cost summary ----
	const dayStats = cellsById.get("desktop-day")?.statsB?.shared;
	metrics.enhancementCosts = {
		note: "Built once during shared scene build even when disabled; cpuMs/gpuMs are adapter-measured build/upload timings on SwiftShader (hardware GPU timings UNVERIFIED). Incremental bytes are new buffers/uniforms; materials/lighting reuse P06b textures. Live on/off ablations show whether each enhancement changes pixels and its live frame pace.",
		built: dayStats?.enhancements?.stats ?? null,
		timing: dayStats?.enhancementTiming ?? null,
		ablationDeltas: metrics.ablationsSummary?.pairs ?? null,
	};
	const allOk = checks.every((c) => c.ok);
	const unverified = (cap.unverified ?? []).concat([
		"A-vs-B cause-split frames are separate labelled captures (native architecture-only/foliage-only vs B parity) measured on JPEG screenshots; they show observed renderer/shading/silhouette differences plus rasterizer/AA/JPEG effects, not an exact per-pixel ground-truth mask.",
		"Live render pace timings in ablations are 3-frame averages on a shared SwiftShader CPU box and are noisy; they are reported, never used to claim hardware GPU or phone budgets.",
		"Injected HTTP 500 failure fallback intentionally produces one browser console resource-load error for /atlas-world-preview/block.json; page errors are zero and the world ownership/coarse-tree state is restored.",
	]);
	const network = {
		defaultRoute: { threeRequests: dc?.network?.threeRequests ?? null, adapterRequests: dc?.network?.adapterRequests ?? null, nativeModuleRequests: dc?.network?.nativeModuleRequests ?? null, fixtureRequests: dc?.network?.fixtureRequests ?? null, kitTextureRequests: dc?.network?.kitTextureRequests ?? null, treesArchiveRequests: dc?.network?.treesArchiveRequests ?? null, totalRequests: dc?.network?.totalRequests ?? null },
		nativeA: { threeRequests: na?.network?.threeRequests ?? null, adapterRequests: na?.network?.adapterRequests ?? null, nativeModuleRequests: na?.network?.nativeModuleRequests ?? null, fixtureRequests: na?.network?.fixtureRequests ?? null, kitTextureRequests: na?.network?.kitTextureRequests ?? null, totalRequests: na?.network?.totalRequests ?? null },
		sharedRoute: Object.fromEntries(CELLS.map((id) => [id, {
			threeRequests: metrics.cells[id]?.network?.threeRequests, adapterRequests: metrics.cells[id]?.network?.adapterRequests,
			nativeModuleRequests: metrics.cells[id]?.network?.nativeModuleRequests,
			fixtureRequests: metrics.cells[id]?.network?.fixtureRequests, kitTextureRequests: metrics.cells[id]?.network?.kitTextureRequests,
			treesArchiveRequests: metrics.cells[id]?.network?.treesArchiveRequests, threeUrls: metrics.cells[id]?.network?.threeUrls,
			laziness: metrics.cells[id]?.laziness,
		}])),
	};

	const summary = {
		passed: checks.filter((c) => c.ok).length, failed: checks.filter((c) => !c.ok).length, total: checks.length,
		ssrIdentical: ssrOk,
		framing: Object.fromEntries(CELLS.map((id) => [id, { bbox: metrics.cells[id]?.framing?.bbox ?? null, perFeature: metrics.cells[id]?.framing?.perFeature?.map((p) => [p.id, Math.round(p.width), Math.round(p.height)]) ?? null }])),
		aVsBParity: Object.fromEntries(CELLS.map((id) => [id, metrics.cells[id]?.aVsBParity?.sharePixelsChanged ?? null])),
		bEnhancedDelta: Object.fromEntries(CELLS.map((id) => [id, metrics.cells[id]?.bParityVsBEnhanced?.sharePixelsChanged ?? null])),
		ablationDeltas: metrics.ablationsSummary?.pairs ?? null,
		contactSheet: metrics.contactSheet,
		failures: checks.filter((c) => !c.ok),
	};
	mkdirSync(path.join(P07c, "logs"), { recursive: true });
	writeFileSync(path.join(P07c, "logs", "analyze-p07c.log"), JSON.stringify({ command: "node scripts/analyze-atlas-world-p07c.mjs", generatedUtc: metrics.generatedUtc, ...summary }, null, 2) + "\n");
	metrics.checks = checks;
	writeFileSync(path.join(P07c, "checks", "visual-metrics.json"), JSON.stringify(metrics, null, 2) + "\n");
	const artifactFiles = listFiles(P07c).filter((f) => f !== "run.json");
	const artifacts = artifactFiles.map((f) => ({ file: f, bytes: statSync(absP(f)).size, sha256: shaFile(absP(f)) }));
	const run = {
		schema: "atlas-world-focus/P07c/run/1",
		generatedUtc: new Date().toISOString(),
		branch: cap.build?.branch ?? null,
		head: cap.build?.head ?? null,
		base: cap.base ?? null,
		browser: cap.build?.browser ?? null,
		scope: "P07c shared Three.js B preview enhancements + phone seam framing + matched A/B evidence + diagnostics/ablations/contact sheet (no deploy/upload/R2/map-set rebuild/commit; no P07d lifecycle/Stop D claim)",
		checks, passed: checks.filter((c) => c.ok).length, failed: checks.filter((c) => !c.ok).length,
		defaultOffInvariance: { ssrIdentical: ssrOk, controlBase: ssr?.controlBase ?? null, controlPrefixNormalized: ssr?.controlPrefixNormalized ?? null, normalizationNote: ssr?.normalizationNote ?? null, routes },
		network,
		frames,
		contactSheet: metrics.contactSheet,
		enhancementCosts: metrics.enhancementCosts,
		ablations: metrics.ablationsSummary ?? null,
		parityCauseSplit: metrics.parityCauseSplit,
		cells: metrics.cells,
		diagnostics: metrics.diagnostics,
		failure: metrics.failure,
		motion: { reducedFreeze: metrics.diagnostics?.reducedFreeze ?? null, normal: motion ? { framesDiffer: motion.framesDiffer, timeAdvanced: motion.timeAdvanced, paused: motion.paused, ambient0: motion.ambient0, ambient1: motion.ambient1, file: motion.file } : null },
		captureFailures: cap.failures ?? [],
		unverified,
		stopD: "NOT_CLAIMED_P07C_ENHANCEMENTS_ONLY",
		artifacts,
	};
	writeFileSync(path.join(P07c, "run.json"), JSON.stringify(run, null, 2) + "\n");
	console.log(JSON.stringify(summary, null, 2));
	return allOk ? 0 : 1;
}

const code = await main().catch((e) => { console.error(String(e?.stack ?? e)); return 1; });
process.exit(code);
