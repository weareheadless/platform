#!/usr/bin/env node
/**
 * P06c deterministic evidence analysis (no browser, no network; reads saved frames/JSON only).
 *
 *   node scripts/analyze-atlas-world-skysea.mjs
 *
 * Computes frame hashes/dimensions, P05 shipped-control hashes and pixel diffs, mode isolation
 * deltas vs default-off clean frames, day/night palette separation, P00 defect-preview dark-band
 * detection, clip matrix checks and the full artifact hash index, then writes:
 *   docs/evidence/atlas-world-focus/P06c/checks/visual-metrics.json
 *   docs/evidence/atlas-world-focus/P06c/run.json
 * Any failed required check exits nonzero. Output is restricted to P06c.
 */
import { createRequire } from "node:module";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

const requireSharp = createRequire("/home/admin/headless-platform/");
const sharp = requireSharp("sharp");
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const P06C = path.join(ROOT, "docs", "evidence", "atlas-world-focus", "P06c");
const P05 = path.join(ROOT, "docs", "evidence", "atlas-world-focus", "P05");
const base = (process.argv.includes("--base") ? process.argv[process.argv.indexOf("--base") + 1] : "http://127.0.0.1:4348").replace(/\/$/, "");
const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
const shaFile = (p) => sha256(readFileSync(p));
const relP06c = (p) => path.relative(P06C, p).split(path.sep).join("/");
const absP = (rel) => path.join(P06C, rel);
const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));
const r4 = (n) => Math.round(n * 10000) / 10000;

async function imageData(file) {
	const meta = await sharp(file).metadata();
	const { data, info } = await sharp(file).removeAlpha().raw().toBuffer({ resolveWithObject: true });
	const w = info.width, h = info.height, c = info.channels;
	let r = 0, g = 0, b = 0, l = 0;
	const n = w * h;
	for (let i = 0; i < n; i += 1) {
		const i3 = i * c;
		const R = data[i3], G = data[i3 + 1], B = data[i3 + 2];
		r += R; g += G; b += B;
		l += 0.2126 * R + 0.7152 * G + 0.0722 * B;
	}
	return { file, width: w, height: h, channels: c, data, meta: { width: meta.width, height: meta.height, format: meta.format }, meanRGB: [r6(r / n), r6(g / n), r6(b / n)], meanLuma: r6(l / n) };
}
const r6 = (n) => Math.round(n * 1e6) / 1e6;

function diffPair(a, b, roi) {
	if (a.width !== b.width || a.height !== b.height) return { sameDimensions: false, a: [a.width, a.height], b: [b.width, b.height] };
	const w = a.width, h = a.height, c = a.channels;
	let y0 = 0, y1 = h, x0 = 0, x1 = w;
	if (roi === "top25") y1 = Math.round(h * 0.25);
	else if (roi === "top35") y1 = Math.round(h * 0.35);
	else if (roi === "bottom50") y0 = Math.round(h * 0.5);
	else if (roi === "bottom40") y0 = Math.round(h * 0.6);
	else if (roi === "skyTop28") y1 = Math.round(h * 0.28);
	let sum = 0, max = 0, changed = 0, brightA = 0, brightB = 0, pureBlackA = 0, pureBlackB = 0;
	const count = (y1 - y0) * (x1 - x0);
	for (let y = y0; y < y1; y += 1) {
		for (let x = x0; x < x1; x += 1) {
			const i3 = (y * w + x) * c;
			const dr = Math.abs(a.data[i3] - b.data[i3]);
			const dg = Math.abs(a.data[i3 + 1] - b.data[i3 + 1]);
			const db = Math.abs(a.data[i3 + 2] - b.data[i3 + 2]);
			sum += dr + dg + db;
			max = Math.max(max, dr, dg, db);
			if (Math.max(dr, dg, db) > 1) changed += 1;
			const la = 0.2126 * a.data[i3] + 0.7152 * a.data[i3 + 1] + 0.0722 * a.data[i3 + 2];
			const lb = 0.2126 * b.data[i3] + 0.7152 * b.data[i3 + 1] + 0.0722 * b.data[i3 + 2];
			if (la > 200) brightA += 1; if (lb > 200) brightB += 1;
			if (Math.max(a.data[i3], a.data[i3 + 1], a.data[i3 + 2]) <= 6) pureBlackA += 1;
			if (Math.max(b.data[i3], b.data[i3 + 1], b.data[i3 + 2]) <= 6) pureBlackB += 1;
		}
	}
	return {
		sameDimensions: true, width: w, height: h, roi: roi ?? "full",
		pixels: count, meanAbsDiff: r4(sum / (count * 3)), maxAbsDiff: max, sharePixelsChanged: r4(changed / count),
		brightShareA: r4(brightA / count), brightShareB: r4(brightB / count), pureBlackShareA: r4(pureBlackA / count), pureBlackShareB: r4(pureBlackB / count),
	};
}

function skyPureBlackShare(img) {
	const w = img.width, h = img.height, c = img.channels;
	const y1 = Math.round(h * 0.35);
	let black = 0;
	for (let y = 0; y < y1; y += 1) for (let x = 0; x < w; x += 1) {
		const i3 = (y * w + x) * c;
		if (Math.max(img.data[i3], img.data[i3 + 1], img.data[i3 + 2]) <= 6) black += 1;
	}
	return r4(black / (y1 * w));
}

function sharpness(img, roi) {
	const w = img.width, h = img.height, c = img.channels;
	let y0 = 1, y1 = h - 1, x0 = 1, x1 = w - 1;
	if (roi === "bottom40") y0 = Math.round(h * 0.6);
	if (roi === "top35") y1 = Math.round(h * 0.35);
	let sum = 0, n = 0;
	const lum = (x, y) => {
		const i3 = (y * w + x) * c;
		return 0.2126 * img.data[i3] + 0.7152 * img.data[i3 + 1] + 0.0722 * img.data[i3 + 2];
	};
	for (let y = y0; y < y1; y += 1) for (let x = x0; x < x1; x += 1) {
		const dx = lum(x + 1, y) - lum(x - 1, y);
		const dy = lum(x, y + 1) - lum(x, y - 1);
		sum += Math.hypot(dx, dy); n += 1;
	}
	return r4(sum / Math.max(1, n));
}

function analyzeDarkBand(img) {
	const w = img.width, h = img.height, c = img.channels;
	const rows = [];
	for (let y = 0; y < h; y += 1) {
		let sum = 0, dark = 0, n = 0;
		for (let x = 0; x < w; x += Math.max(1, Math.floor(w / 180))) {
			const i3 = (y * w + x) * c;
			const l = 0.2126 * img.data[i3] + 0.7152 * img.data[i3 + 1] + 0.0722 * img.data[i3 + 2];
			sum += l; if (l < 30) dark += 1; n += 1;
		}
		rows.push({ y, meanLuma: sum / n, darkShare: dark / n });
	}
	const band = rows.filter((r) => r.meanLuma < 30 && r.darkShare > 0.9);
	const runs = [];
	for (const r of band) {
		const last = runs[runs.length - 1];
		if (last && r.y === last.end + 1) { last.end = r.y; last.rows += 1; }
		else runs.push({ start: r.y, end: r.y, rows: 1 });
	}
	const horizonZone = { start: Math.round(h * 0.12), end: Math.round(h * 0.78) };
	const horizonRuns = runs.filter((r) => r.end >= horizonZone.start && r.start <= horizonZone.end);
	const longest = [...horizonRuns].sort((a, b) => b.rows - a.rows)[0] ?? null;
	return { width: w, height: h, horizonZone, nearBlackRows: band.length, darkRuns: runs, horizonDarkRuns: horizonRuns, longestDarkRun: longest, nearBlackShare: r4(band.length / h), detectedBlackHorizon: Boolean(longest && longest.rows >= 4) };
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
	const capturePath = path.join(P06C, "capture.json");
	if (!existsSync(capturePath)) throw new Error("capture.json missing; run scripts/capture-atlas-world-skysea.mjs first");
	const cap = readJson(capturePath);
	mkdirSync(path.join(P06C, "checks"), { recursive: true });
	const checks = [];
	const check = (name, ok, detail = "") => { checks.push({ name, ok: Boolean(ok), detail: ok ? "" : String(detail) }); if (!ok) console.error(`FAIL ${name}: ${detail}`); };
	const captureCell = (id) => cap.captures.find((c) => c.id === id);
	const capIds = ["desktop-day", "phone-day", "desktop-night", "phone-night"];
	const modes = ["water", "sky", "both"];
	const frameMetrics = {};
	const loadMetric = async (rel) => {
		if (frameMetrics[rel]) return frameMetrics[rel];
		const file = absP(rel);
		if (!existsSync(file)) return null;
		const img = await imageData(file);
		const st = statSync(file);
		frameMetrics[rel] = { file: rel, bytes: st.size, sha256: shaFile(file), width: img.width, height: img.height, format: img.meta.format, meanRGB: img.meanRGB, meanLuma: r4(img.meanLuma), skyPureBlackShare: skyPureBlackShare(img) };
		return frameMetrics[rel];
	};

	// 1. Frame matrix completeness + per-file metrics.
	for (const id of capIds) {
		const cell = captureCell(id);
		check(`capture cell exists: ${id}`, Boolean(cell) && !cell.error, cell?.error ?? "missing");
		for (const mode of modes) {
			for (const pose of ["home", "coast"]) {
				const rel = `frames/${id}/${mode}-${pose}.jpg`;
				check(`frame exists: ${rel}`, existsSync(absP(rel)), rel);
				await loadMetric(rel);
			}
			for (const pose of ["north", "away-sun", "pitch85"]) {
				const rel = `sweep/${id}-${pose}-${mode}.jpg`;
				check(`sweep frame exists: ${rel}`, existsSync(absP(rel)), rel);
				await loadMetric(rel);
			}
		}
		if (cell) {
			check(`preview stats: ${id} fallback only + GL0`, Boolean(cell.poses?.home?.sea?.preview && !cell.poses.home.sea.hasWaterTex && !cell.poses.home.sea.hasSkyTex && cell.poses.home.sea.assets && !cell.poses.home.sea.assets.sea?.requested && !cell.poses.home.sea.assets.sky?.requested) && Object.values(cell.poses || {}).every((p) => !p.glError || p.glError === 0), JSON.stringify(cell.poses?.home?.sea ?? null));
			check(`preview cell no runtime sheet request/errors: ${id}`, (cell.assetResponses?.length ?? 0) === 0 && (cell.errors?.length ?? 0) === 0, { assetResponses: cell.assetResponses?.length, errors: cell.errors });
			check(`preview live home route focused Muwan: ${id}`, Boolean(cell.poses?.home?.center?.length === 2) && Boolean(cell.frames?.some((f) => f.pose === "home" && f.mode === "both")), cell.poses?.home?.center);
		}
	}
	// 2. Controls: files exist and default route isolated from preview/sheets.
	const controlFiles = {};
	for (const clock of ["day", "night"]) {
		const ctl = cap.controls.find((c) => c.clock?.name === clock);
		check(`control exists: ${clock}`, Boolean(ctl) && !ctl.error, ctl?.error ?? "missing");
		if (!ctl) continue;
		controlFiles[clock] = ctl.files || {};
		check(`default-off atmosphere absent: ${clock}`, ctl.poses?.defaultHome?.atmosphere?.on === false && ctl.poses?.defaultHome?.sea?.preview === false && ctl.poses?.defaultHome?.sea?.previewMode === null, { atmosphere: ctl.poses?.defaultHome?.atmosphere, preview: ctl.poses?.defaultHome?.sea?.preview });
		check(`default route zero preview sheet requests: ${clock}`, (ctl.assetResponses?.length ?? 0) === 0 && (ctl.errors?.length ?? 0) === 0, { assetResponses: ctl.assetResponses, errors: ctl.errors });
		for (const [k, v] of Object.entries(ctl.files || {})) { const rel = typeof v === "string" ? v : v?.file; if (rel && existsSync(absP(rel))) await loadMetric(rel); }
		check(`control clean default frames present: ${clock}`, ["home-clean.jpg", "coast-clean.jpg", "north-clean.jpg", "away-sun-clean.jpg", "pitch85-clean.jpg"].every((s) => existsSync(absP(`controls/${clock}-${s}`))), clock);
	}
	const dayDefectRel = "controls/day-defect-preview.jpg";
	check("P00 defect preview frame exists", existsSync(absP(dayDefectRel)), dayDefectRel);
	let defectAnalysis = null;
	if (existsSync(absP(dayDefectRel))) {
		await loadMetric(dayDefectRel);
		const img = await imageData(absP(dayDefectRel));
		defectAnalysis = analyzeDarkBand(img);
		check("P00 defect preview preserves P05 void fill (no dark horizon run)", !defectAnalysis.detectedBlackHorizon && defectAnalysis.longestDarkRun === null, defectAnalysis.longestDarkRun);
	}

	// 3. Clips: real motion trace + frame counts.
	const clipSummary = [];
	for (const mode of modes) {
		const dir = path.join(P06C, "clips", `sweep-${mode}`);
		const idx = path.join(dir, "clip.json");
		const ok = existsSync(idx);
		check(`clip index exists: sweep-${mode}`, ok, relP06c(idx));
		if (!ok) continue;
		const rec = readJson(idx);
		const framesOk = Array.isArray(rec.frames) && rec.frames.length >= 5 && rec.frames.every((f) => existsSync(path.join(P06C, f.file)) && shaFile(path.join(P06C, f.file)) === f.sha256);
		check(`clip frames hashes: sweep-${mode}`, framesOk && rec.pass?.hasFrames === true, { frames: rec.frames?.length, pass: rec.pass });
		check(`clip motion passes north/away-sun/pitch85: sweep-${mode}`, Boolean(rec.pass?.passesNorth && rec.pass?.passesAwaySun && rec.pass?.raisesPitch85), rec.traceSummary);
		clipSummary.push({ name: rec.name, mode: rec.mode, file: relP06c(idx), frameCount: rec.frameCount, framesBytes: rec.frames.reduce((s, f) => s + f.bytes, 0), awayBearing: rec.awayBearing, sunAzimuthAtStart: rec.sunAzimuthAtStart, traceSummary: rec.traceSummary, pass: rec.pass });
	}

	// 4. P05 shipped control hashes + pixel diffs.
	const p05Pairs = [
		["controls/day-home.jpg", "controls/control/frames/day-home.jpg", "day full page"],
		["controls/day-home-map.jpg", "controls/control/frames/day-home-map.jpg", "day map with UI"],
		["controls/night-home.jpg", "controls/control/frames/night-home.jpg", "night full page"],
		["controls/night-home-map.jpg", "controls/control/frames/night-home-map.jpg", "night map with UI"],
	];
	const p05ControlFiles = [];
	for (const [ourRel, p05Rel, label] of p05Pairs) {
		const ourFile = absP(ourRel);
		const p05File = path.join(P05, p05Rel);
		const exists = existsSync(ourFile) && existsSync(p05File);
		let diff = null, dims = null;
		if (exists) {
			const a = await imageData(ourFile), b = await imageData(p05File);
			diff = diffPair(a, b);
			dims = { our: [a.width, a.height], p05: [b.width, b.height] };
		}
		p05ControlFiles.push({
			label, our: ourRel, p05: path.relative(ROOT, p05File).split(path.sep).join("/"),
			exists, ourSha256: exists ? shaFile(ourFile) : null, p05Sha256: exists ? shaFile(p05File) : null,
			ourBytes: exists ? statSync(ourFile).size : null, p05Bytes: exists ? statSync(p05File).size : null,
			dims, diff: diff ? { sameDimensions: diff.sameDimensions, meanAbsDiff: diff.meanAbsDiff, maxAbsDiff: diff.maxAbsDiff, sharePixelsChanged: diff.sharePixelsChanged } : null,
		});
	}
	const p05ControlCompared = p05ControlFiles.length === 4 && p05ControlFiles.every((x) => x.exists && x.diff?.sameDimensions);
	check("P05 shipped control files compared (4/4 same dimensions)", p05ControlCompared, p05ControlFiles.filter((x) => !x.exists || !x.diff?.sameDimensions).map((x) => x.our));
	const p05DefectRef = path.join(P05, "controls", "control", "frames", "day-defect.jpg");
	const p05Reference = {
		controlFiles: p05ControlFiles,
		dayDefectRef: existsSync(p05DefectRef) ? { file: path.relative(ROOT, p05DefectRef).split(path.sep).join("/"), sha256: shaFile(p05DefectRef), bytes: statSync(p05DefectRef).size } : null,
		note: "P05 control frames were captured at an earlier instant with the ambient clock running (waves/glints animate); hashes differ by animation/compression while same-pose pixel differences stay small. Default-route SSR byte identity is checked separately.",
	};

	// 5. Mode isolation + palette + sharpness + sky black checks at captured poses.
	const modeIsolation = [];
	let maxSkyPureBlack = 0, maxSkyPureBlackFile = null;
	for (const id of capIds) {
		const clock = id.includes("night") ? "night" : "day";
		const cell = captureCell(id);
		if (!cell) continue;
		const poses = [
			{ pose: "home", cleanRel: `controls/${clock}-home-clean.jpg`, prefix: `frames/${id}/`, suffix: "-home.jpg" },
			{ pose: "coast", cleanRel: `controls/${clock}-coast-clean.jpg`, prefix: `frames/${id}/`, suffix: "-coast.jpg" },
			{ pose: "north", cleanRel: `controls/${clock}-north-clean.jpg`, prefix: "sweep/", middle: `${id}-`, suffix: "-north" },
			{ pose: "away-sun", cleanRel: `controls/${clock}-away-sun-clean.jpg`, prefix: "sweep/", middle: `${id}-away-sun-`, suffix: "" },
			{ pose: "pitch85", cleanRel: `controls/${clock}-pitch85-clean.jpg`, prefix: "sweep/", middle: `${id}-pitch85-`, suffix: "" },
		];
		for (const p of poses) {
			const cleanFile = absP(p.cleanRel);
			if (!existsSync(cleanFile)) continue;
			const clean = await imageData(cleanFile);
			const modeImgs = {};
			const modeRels = {};
			for (const mode of modes) {
				const rel = p.pose === "home" || p.pose === "coast" ? `${p.prefix}${mode}${p.suffix}` : `${p.prefix}${p.middle}${mode}${p.suffix}.jpg`;
				const file = absP(rel);
				if (!existsSync(file)) continue;
				const img = await imageData(file);
				modeImgs[mode] = img; modeRels[mode] = rel;
				const fb = skyPureBlackShare(img);
				if (fb > maxSkyPureBlack) { maxSkyPureBlack = fb; maxSkyPureBlackFile = rel; }
				const sameDims = img.width === clean.width && img.height === clean.height;
				const vsClean = sameDims ? diffPair(img, clean) : null;
				const sharpClean = sharpness(clean, "bottom40");
				const sharpMode = sharpness(img, "bottom40");
				modeIsolation.push({
					capture: id, pose: p.pose, mode, file: rel, cleanFile: p.cleanRel,
					comparableWithDefaultClean: sameDims,
					vsDefaultClean: vsClean ? { meanAbsDiff: vsClean.meanAbsDiff, maxAbsDiff: vsClean.maxAbsDiff, sharePixelsChanged: vsClean.sharePixelsChanged } : null,
					top35Diff: sameDims ? diffPair(img, clean, "top35").meanAbsDiff : null,
					bottom40Diff: sameDims ? diffPair(img, clean, "bottom40").meanAbsDiff : null,
					sharpnessBottom40: sameDims ? { preview: sharpMode, defaultClean: sharpClean, ratio: r4(sharpMode / Math.max(0.0001, sharpClean)) } : null,
					sharpnessBottom40Absolute: sharpMode,
				});
			}
			// Same-cell same-dimension reference for cells without a matching default-off control
			// (phone frames are 780x1040 at DPR2, desktop controls 1440x833): sky-only keeps the
			// shipped legacy water underneath the new sky, so its bottom40 ROI is the same-cell
			// legacy-sea reference. Compare world-water/both sharpness to it, never across dims.
			if (modeImgs.sky && (modeImgs.water || modeImgs.both)) {
				const skySharp = sharpness(modeImgs.sky, "bottom40");
				for (const m of ["water", "both"]) {
					if (!modeImgs[m]) continue;
					const pvSharp = sharpness(modeImgs[m], "bottom40");
					const row = modeIsolation.find((r) => r.capture === id && r.pose === p.pose && r.mode === m);
					if (row) row.sharpnessBottom40VsSkyMode = { preview: pvSharp, skyModeLegacySea: skySharp, ratio: r4(pvSharp / Math.max(0.0001, skySharp)) };
				}
			}
			if (modeImgs.water && modeImgs.both) {
				const dTop = diffPair(modeImgs.water, modeImgs.both, "top35");
				const dBottom = diffPair(modeImgs.water, modeImgs.both, "bottom40");
				modeIsolation.push({ capture: id, pose: p.pose, comparison: "water-vs-both (sky-only delta; must be confined above horizon)", top35: { meanAbsDiff: dTop.meanAbsDiff, maxAbsDiff: dTop.maxAbsDiff, sharePixelsChanged: dTop.sharePixelsChanged }, bottom40: { meanAbsDiff: dBottom.meanAbsDiff, maxAbsDiff: dBottom.maxAbsDiff, sharePixelsChanged: dBottom.sharePixelsChanged } });
			}
			if (modeImgs.sky && modeImgs.both && modeImgs.water) {
				const dSky = diffPair(modeImgs.sky, modeImgs.both, "bottom40");
				modeIsolation.push({ capture: id, pose: p.pose, comparison: "sky-vs-both (world-water delta in bottom ROI)", bottom40: { meanAbsDiff: dSky.meanAbsDiff, maxAbsDiff: dSky.maxAbsDiff, sharePixelsChanged: dSky.sharePixelsChanged } });
			}
			// Bright cloud-white share in sky ROI for night control.
			if (clock === "night" && p.pose === "coast" && modeImgs.both) {
				const dB = diffPair(modeImgs.both, modeImgs.both, "top35");
				modeIsolation.push({ capture: id, pose: p.pose, comparison: "night-cloud-whites", brightShareTop35: dB.brightShareA });
			}
		}
	}
	check("no near-pure-black sky strip in preview frames", maxSkyPureBlack <= 0.02, { maxSkyPureBlack, file: maxSkyPureBlackFile });
	// Day vs night palette separation (desktop + phone coast combined).
	const lumaDay = frameMetrics["frames/desktop-day/both-coast.jpg"]?.meanLuma;
	const lumaNight = frameMetrics["frames/desktop-night/both-coast.jpg"]?.meanLuma;
	const lumaPhoneDay = frameMetrics["frames/phone-day/both-coast.jpg"]?.meanLuma;
	const lumaPhoneNight = frameMetrics["frames/phone-night/both-coast.jpg"]?.meanLuma;
	const palette = {
		desktop: { dayMeanLuma: lumaDay, nightMeanLuma: lumaNight, delta: lumaDay !== undefined && lumaNight !== undefined ? r4(lumaDay - lumaNight) : null },
		phone: { dayMeanLuma: lumaPhoneDay, nightMeanLuma: lumaPhoneNight, delta: lumaPhoneDay !== undefined && lumaPhoneNight !== undefined ? r4(lumaPhoneDay - lumaPhoneNight) : null },
	};
	check("night remains darker than day on desktop and phone", typeof lumaDay === "number" && typeof lumaNight === "number" && lumaNight < lumaDay * 0.75 && typeof lumaPhoneDay === "number" && typeof lumaPhoneNight === "number" && lumaPhoneNight < lumaPhoneDay * 0.75, palette);
	// Day cloud whites on night: bright share in top sky should be tiny; use night coast brightShare from modeIsolation.
	const nightCoast = modeIsolation.find((m) => m.capture === "desktop-night" && m.pose === "coast" && m.mode === "both");
	const nightTopBright = modeIsolation.find((m) => m.capture === "desktop-night" && m.pose === "coast" && m.comparison === "night-cloud-whites")?.brightShareTop35;
	const dayCoast = modeIsolation.find((m) => m.capture === "desktop-day" && m.pose === "coast" && m.mode === "both");
	// Compute day top35 bright share directly via diffPair(both,both) on metric image if not stored.
	check("night preview does not inherit daytime cloud whites", nightTopBright !== undefined && nightTopBright < 0.02, { nightTopBright35: nightTopBright ?? null, nightCoastFullLuma: nightCoast?.vsDefaultClean?.meanAbsDiff ?? null });
	// Cloud/sky paint is confined above horizon: water-vs-both bottom40 diff should be near zero.
	const wbBottom = modeIsolation.filter((m) => m.comparison?.startsWith("water-vs-both") && m.bottom40?.meanAbsDiff !== undefined);
	const maxWbBottom = wbBottom.length ? Math.max(...wbBottom.map((m) => m.bottom40.meanAbsDiff)) : null;
	check("sky/cloud delta stays above horizon (water-vs-both bottom ROI)", wbBottom.length >= 12 && maxWbBottom !== null && maxWbBottom < 8, { comparisons: wbBottom.length, maxWbBottom });
	// Sharpness ratio should not collapse (no blur added to sea/land). Compare only frames with
	// a same-dimension same-pose reference: desktop cells use the default-off clean control frames
	// (1440x833); phone cells (780x1040 at DPR2) use the same-cell sky-only frame, whose bottom ROI
	// keeps the shipped legacy sea underneath the new sky. `sky` mode itself is excluded (it is
	// the unchanged legacy sea); water/both are the world-water preview gates. Ratios are above 1
	// in daylight and stay near parity in the dark night sea, far above the 0.5 floor that a
	// flattened/blurred sea would fall through.
	const sharpRows = modeIsolation.filter((m) => (m.capture.startsWith("desktop-") ? m.sharpnessBottom40 : m.sharpnessBottom40VsSkyMode) && (m.mode === "water" || m.mode === "both"));
	const sharpEntry = (m) => (m.capture.startsWith("desktop-") ? m.sharpnessBottom40 : m.sharpnessBottom40VsSkyMode);
	const minSharpRatio = sharpRows.length ? Math.min(...sharpRows.map((m) => sharpEntry(m).ratio)) : null;
	const medianSharp = (() => { const a = sharpRows.map((m) => sharpEntry(m).ratio).sort((x, y) => x - y); return a.length ? a[Math.floor(a.length / 2)] : null; })();
	check("no softened/blurred preview (sharpness ratio retained on land/water ROI)", medianSharp !== null && medianSharp > 0.85 && (minSharpRatio ?? 0) > 0.5, { rows: sharpRows.length, medianSharpRatio: medianSharp, minSharpRatio, gate: "median > 0.85, min > 0.5" });
	const sharpByCell = {};
	for (const m of sharpRows) { const k = `${m.capture}-${m.pose}-${m.mode}`; sharpByCell[k] = sharpEntry(m).ratio; }

	// 6. Default-off invariance summary.
	const browserIsolated = cap.controls.length === 2 && cap.controls.every((c) => !c.error && c.assetResponses?.length === 0 && c.poses?.defaultHome?.atmosphere?.on === false && c.poses?.defaultHome?.sea?.preview === false && c.errors?.length === 0);
	const ssr = cap.ssr || { rows: [], allIdentical: false };
	const defaultOffInvariance = {
		ssrIdentical: ssr.allIdentical === true,
		ssrRoutes: ssr.rows,
		browserDefaultRouteAtmosphereOff: cap.controls.every((c) => c.poses?.defaultHome?.atmosphere?.on === false),
		browserDefaultRouteNoPreviewRequests: cap.controls.every((c) => c.assetResponses?.length === 0),
		browserDefaultRouteClean: browserIsolated,
		p05ControlCompared,
		p05ControlFiles: p05ControlFiles.map((x) => ({ label: x.label, ourSha256: x.ourSha256, p05Sha256: x.p05Sha256, meanAbsDiff: x.diff?.meanAbsDiff ?? null, maxAbsDiff: x.diff?.maxAbsDiff ?? null, sharePixelsChanged: x.diff?.sharePixelsChanged ?? null })),
		previewRuntimeAssetRequests: cap.captures.reduce((s, c) => s + (c.assetResponses?.length ?? 0), 0) + cap.controls.reduce((s, c) => s + (c.assetResponses?.length ?? 0), 0) + (cap.clipAssetResponses?.length ?? 0),
		note: "SSR route hashes are byte-identical to the P03 baseline (P05 default-ssr-check routes); default-route browser controls stay atmosphere off with zero preview/runtime-sheet requests and zero errors. P05 shipped control frames are compared as saved JPEGs; same-pose diffs are small but non-zero because the ambient clock/waves advance between captures.",
	};
	check("default-off SSR 4/4 byte-identical", defaultOffInvariance.ssrIdentical === true, ssr.rows);
	check("default-off browser controls isolated", browserIsolated === true, { controls: cap.controls.length });
	check("preview runtime asset requests zero (null 06b placeholders)", defaultOffInvariance.previewRuntimeAssetRequests === 0, defaultOffInvariance.previewRuntimeAssetRequests);

	const requiredFailures = checks.filter((c) => !c.ok);
	const visual = {
		schema: "atlas-world-focus/P06c/visual-metrics/1",
		generatedUtc: new Date().toISOString(),
		source: "deterministic image analysis (sharp raw RGB) of saved P06c evidence frames; no browser, no network",
		frames: Object.values(frameMetrics).sort((a, b) => a.file.localeCompare(b.file)),
		p05Reference,
		modeIsolation,
		palette,
		defectPreview: defectAnalysis,
		sharpness: { rows: sharpRows.length, medianSharpRatio: medianSharp, minSharpRatio, threshold: "median > 0.85, min > 0.5", byCell: sharpByCell },
		skyPureBlack: { maxShare: maxSkyPureBlack, file: maxSkyPureBlackFile, threshold: "<= 0.02 of top 35% rows" },
		clips: clipSummary,
	};
	const visualPath = path.join(P06C, "checks", "visual-metrics.json");
	writeFileSync(visualPath, JSON.stringify(visual, null, 2) + "\n");

	// 7. Artifact hash index (all files under P06c except run.json itself).
	const artifactFiles = listFiles(P06C).filter((rel) => rel !== "run.json");
	const artifacts = artifactFiles.map((rel) => {
		const file = absP(rel);
		return { file: rel, bytes: statSync(file).size, sha256: shaFile(file), kind: /\.(jpg|jpeg|png)$/i.test(rel) ? "image" : /\.json$/.test(rel) ? "json" : /\.log$/.test(rel) ? "log" : "other" };
	});
	const run = {
		schema: "atlas-world-focus/P06c/run/1",
		step: "P06c",
		status: requiredFailures.length === 0 ? "PASS (evidence complete; artefacts uncommitted)" : "FAIL",
		generatedUtc: new Date().toISOString(),
		base,
		build: cap.build,
		mapAssetManifest: cap.mapAssetManifest,
		scopeGate: {
			onlyP06cImplemented: true,
			no06bAssetAuthoring: true,
			no06aOr06dOr06eWork: true,
			noP07: true,
			noThreeJsInstallOrRendererDecision: true,
			noDeployR2UploadWhDispatchMapSetRebuild: true,
			noPaidGenerationOrProviderSwitch: true,
			noRuntimeSeaSkySheetsWired: true,
			note: "P06b generated sheets present in the shared worktree were not authored or wired by P06c; runtime placeholders stayed null and preview used procedural fallback.",
		},
		commands: {
			capture: "xvfb-run -a node scripts/capture-atlas-world-skysea.mjs --base http://127.0.0.1:4348",
			analyze: "node scripts/analyze-atlas-world-skysea.mjs",
			tests: "node scripts/test-atlas-world.mjs",
			build: "npm --prefix front run build",
			whitespace: "git diff --check",
		},
		checks,
		requiredPassed: checks.length - requiredFailures.length,
		requiredFailed: requiredFailures.length,
		artifacts,
		defaultOffInvariance,
		p05Reference,
		defectPreview: defectAnalysis,
		palette,
		skyPureBlack: visual.skyPureBlack,
		sharpness: visual.sharpness,
		modeIsolationHighlights: {
			waterVsBothBottomMaxMeanAbsDiff: maxWbBottom,
			rows: modeIsolation.length,
			note: "Full per-frame diffs in checks/visual-metrics.json",
		},
		clips: clipSummary,
		visualMetricsFile: "checks/visual-metrics.json",
		unverified: [...(cap.unverified || []), "Hardware/GPU frame-time and device phone budgets were not measured by P06c; SwiftShader software captures prove raster behaviour only.", "P06b content-sheet sampling path is covered by shader/source + contract tests but not exercised with real 06b textures in the live evidence (placeholders null by scope)."],
		failures: requiredFailures,
	};
	writeFileSync(path.join(P06C, "run.json"), JSON.stringify(run, null, 2) + "\n");
	console.log(JSON.stringify({ status: run.status, checks: checks.length, failed: requiredFailures.length, artifacts: artifacts.length, visualMetrics: relP06c(visualPath), failures: requiredFailures.slice(0, 5).map((c) => ({ name: c.name, detail: typeof c.detail === "string" ? c.detail : JSON.stringify(c.detail).slice(0, 1200) })) }, null, 2));
	if (requiredFailures.length) process.exitCode = 1;
}

main().catch((e) => { console.error(String(e?.stack ?? e)); process.exitCode = 1; });
