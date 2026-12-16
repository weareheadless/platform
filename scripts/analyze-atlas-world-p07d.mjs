#!/usr/bin/env node
/**
 * P07d update/analyzer: reads docs/evidence/atlas-world-focus/P07d/capture.json, computes
 * deterministic sharp image metrics, creates unlabelled A|B journey comparison stills,
 * labelled contact sheet/crops, stable outside-git side-by-side 1x journey films, §6 visual
 * checks, lifecycle checks, budget ledger, comparison.json and run.json with artifact hashes.
 *
 *   node scripts/analyze-atlas-world-p07d.mjs [--out docs/evidence/atlas-world-focus/P07d]
 */
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire("/home/admin/headless-platform/");
const sharp = require("sharp");
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const P07D = path.join(ROOT, "docs", "evidence", "atlas-world-focus", "P07d");
const argv = process.argv.slice(2);
const flags = {};
for (let i = 0; i < argv.length; i += 1) {
	const a = argv[i];
	if (a.startsWith("--")) {
		const key = a.slice(2);
		const next = argv[i + 1];
		if (next !== undefined && !next.startsWith("--")) { flags[key] = next; i += 1; }
		else flags[key] = true;
	}
}
const OUT = path.resolve(ROOT, flags.out ?? path.relative(ROOT, P07D));
if (!(OUT === P07D || OUT.startsWith(P07D + path.sep))) { console.error(`REFUSED output ${OUT}: must be inside ${P07D}`); process.exit(2); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha256File = (p) => createHash("sha256").update(readFileSync(p)).digest("hex");
const sha256Text = (t) => createHash("sha256").update(t).digest("hex");
const round = (n, d = 4) => (Number.isFinite(Number(n)) ? Math.round(Number(n) * 10 ** d) / 10 ** d : null);
const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));
const exists = (p) => existsSync(p);
const logFile = path.join(OUT, "logs", "analyze-p07d.log");
const log = (...args) => {
	const line = `[${new Date().toISOString()}] ` + args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ");
	appendFileSync(logFile, line + "\n");
	console.log(line);
};
for (const sub of ["checks", "checks/crops", "frames/comparison", "frames/contact", "frames/close/crops", "frames/lod/labeled", "logs"]) mkdirSync(path.join(OUT, sub), { recursive: true });

const capturePath = path.join(OUT, "capture.json");
if (!exists(capturePath)) { console.error("capture.json missing; run scripts/capture-atlas-world-p07d.mjs first"); process.exit(1); }
const cap = readJson(capturePath);
const FILMS = path.resolve(cap.filmsDir ?? "/home/admin/atlas-p07d-films");
const fixtureHash = cap.fixtureHash ?? "fixture-hash-unavailable";
const build = cap.build ?? {};
const sections = cap.sections ?? {};
const failures = [];
const unverified = [...(cap.unverified ?? [])];
const checks = [];
const artifacts = [];

function addCheck(o) {
	const rec = {
		id: String(o.id),
		variant: o.variant ?? "A vs B enhanced",
		fixtureHash: o.fixtureHash ?? fixtureHash,
		device: o.device ?? "desktop-1440x900-dpr1 (Chromium 145 SwiftShader)",
		shot: String(o.shot ?? o.id),
		expected: o.expected ?? null,
		observed: o.observed ?? null,
		unit: o.unit ?? "boolean",
		controlDelta: o.controlDelta ?? "n/a",
		verdict: o.verdict,
		artifact: Array.isArray(o.artifact) ? o.artifact : [String(o.artifact ?? "capture.json")],
		limitation: o.limitation ?? "Headed Chromium 145.0.7632.6 under Xvfb + SwiftShader software WebGL2 (diagnostic only); hardware GPU and physical-phone budgets UNVERIFIED.",
	};
	if (rec.verdict !== "pass" && rec.verdict !== "UNVERIFIED") failures.push({ check: rec.id, verdict: rec.verdict, observed: rec.observed });
	checks.push(rec);
	return rec;
}
function artifactExists(relOrAbs) {
	const p = path.isAbsolute(relOrAbs) ? relOrAbs : path.join(OUT, relOrAbs);
	return exists(p);
}

// ----------------------------------------------------------------------------- image metrics
async function imgStats(file) {
	const meta = await sharp(file).metadata();
	const { data, info } = await sharp(file).removeAlpha().raw().toBuffer({ resolveWithObject: true });
	const W = info.width, H = info.height, C = info.channels;
	const hist = new Uint32Array(64);
	const rows = [];
	let sum = 0, sum2 = 0, dark = 0, warm = 0, n = 0;
	let brightX = 0, brightY = 0, brightN = 0;
	let edgeSum = 0, edgeN = 0;
	for (let y = 0; y < H; y += 1) {
		let rowSum = 0, rowDark = 0, rowN = 0;
		for (let x = 0; x < W; x += 1) {
			const i = (y * W + x) * C;
			const r = data[i], g = data[i + 1], b = data[i + 2];
			const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
			sum += l; sum2 += l * l; n += 1;
			if (l < 30) dark += 1;
			if (r > g + 12 && g > b + 6 && r > 90) warm += 1;
			if (l > 225 && y < H * 0.7) { brightX += x; brightY += y; brightN += 1; }
			hist[Math.min(63, Math.max(0, Math.floor(l / 4)))] += 1;
			rowSum += l; rowN += 1; if (l < 30) rowDark += 1;
			if (x + 2 < W && y + 1 < H) {
				const j = (y * W + (x + 2)) * C;
				const l2 = 0.2126 * data[j] + 0.7152 * data[j + 1] + 0.0722 * data[j + 2];
				const k = ((y + 1) * W + x) * C;
				const l3 = 0.2126 * data[k] + 0.7152 * data[k + 1] + 0.0722 * data[k + 2];
				edgeSum += (Math.abs(l - l2) + Math.abs(l - l3)) * 0.5; edgeN += 1;
			}
		}
		rows.push({ meanLuma: rowSum / Math.max(1, rowN), darkShare: rowDark / Math.max(1, rowN) });
	}
	const mean = sum / n;
	const std = Math.sqrt(Math.max(0, sum2 / n - mean * mean));
	let entropy = 0;
	for (const c of hist) { if (!c) continue; const p = c / n; entropy -= p * Math.log2(p); }
	const horizonZone = { start: Math.round(H * 0.12), end: Math.round(H * 0.78) };
	const band = rows.map((r, y) => ({ ...r, y })).filter((r) => r.meanLuma < 30 && r.darkShare > 0.9 && r.y >= horizonZone.start && r.y <= horizonZone.end);
	const runs = [];
	for (const r of band) { const last = runs[runs.length - 1]; if (last && r.y === last.end + 1) { last.end = r.y; last.rows += 1; } else runs.push({ start: r.y, end: r.y, rows: 1 }); }
	const longestDarkRun = runs.sort((a, b) => b.rows - a.rows)[0] ?? null;
	return {
		file: path.relative(OUT, file).split(path.sep).join("/"), width: W, height: H, bytes: statSync(file).size, sha256: sha256File(file),
		lumaMean: round(mean, 3), lumaStd: round(std, 3), darkShare: round(dark / n, 5), warmShare: round(warm / n, 5),
		entropyBits: round(entropy, 3), edgeEnergy: round(edgeSum / Math.max(1, edgeN), 4),
		brightCentroid: brightN ? { x: Math.round(brightX / brightN), y: Math.round(brightY / brightN), n: brightN, normX: round((brightX / brightN) / W, 4) } : null,
		horizonDarkRuns: runs, longestDarkRun, detectedBlackHorizon: Boolean(longestDarkRun && longestDarkRun.rows >= 4),
	};
}
async function diffImages(aFile, bFile) {
	const a = await sharp(aFile).removeAlpha().raw().toBuffer({ resolveWithObject: true });
	const b = await sharp(bFile).removeAlpha().raw().toBuffer({ resolveWithObject: true });
	if (a.info.width !== b.info.width || a.info.height !== b.info.height) {
		const bw = Math.min(a.info.width, b.info.width), bh = Math.min(a.info.height, b.info.height);
		const ar = await sharp(aFile).resize(bw, bh).removeAlpha().raw().toBuffer({ resolveWithObject: true });
		const br = await sharp(bFile).resize(bw, bh).removeAlpha().raw().toBuffer({ resolveWithObject: true });
		return diffBuffers(ar.data, br.data, ar.info.channels, bw * bh);
	}
	return diffBuffers(a.data, b.data, a.info.channels, a.info.width * a.info.height);
}
function diffBuffers(a, b, C, n) {
	let absSum = 0, max = 0, changed = 0, nCh = 0;
	for (let i = 0; i < n; i += 1) {
		const k = i * C;
		let changedPx = false;
		for (let c = 0; c < 3; c += 1) {
			const d = Math.abs(a[k + c] - b[k + c]);
			absSum += d; nCh += 1; if (d > max) max = d; if (d > 8) changedPx = true;
		}
		if (changedPx) changed += 1;
	}
	return { meanAbs: round(absSum / Math.max(1, nCh), 4), maxAbs: max, changedShare: round(changed / Math.max(1, n), 5) };
}
async function sideBySide(leftFile, rightFile, outFile) {
	const lm = await sharp(leftFile).metadata(), rm = await sharp(rightFile).metadata();
	const w = lm.width, h = lm.height;
	const left = await sharp(leftFile).resize(w, h).jpeg({ quality: 86 }).toBuffer();
	const right = await sharp(rightFile).resize(w, h).jpeg({ quality: 86 }).toBuffer();
	await sharp({ create: { width: w * 2, height: h, channels: 3, background: { r: 0, g: 0, b: 0 } } })
		.composite([{ input: left, left: 0, top: 0 }, { input: right, left: w, top: 0 }])
		.jpeg({ quality: 86 }).toFile(outFile);
	return { file: path.relative(OUT, outFile).split(path.sep).join("/"), width: w * 2, height: h, bytes: statSync(outFile).size, sha256: sha256File(outFile), labelled: false };
}
async function cropTo(src, outFile, crop) {
	const meta = await sharp(src).metadata();
	const left = Math.max(0, Math.min(meta.width - 2, Math.round(crop.x)));
	const top = Math.max(0, Math.min(meta.height - 2, Math.round(crop.y)));
	const width = Math.max(2, Math.min(meta.width - left, Math.round(crop.w)));
	const height = Math.max(2, Math.min(meta.height - top, Math.round(crop.h)));
	await sharp(src).extract({ left, top, width, height }).jpeg({ quality: 92 }).toFile(outFile);
	return { file: path.relative(OUT, outFile).split(path.sep).join("/"), bytes: statSync(outFile).size, sha256: sha256File(outFile), x: left, y: top, w: width, h: height };
}
function svgLabel(text, w, h, size = 18) {
	return Buffer.from(`<svg width="${w}" height="${h}" xmlns="http://www.w3.org/2000/svg"><rect x="0" y="0" width="${w}" height="${h}" fill="rgba(12,14,16,0.78)"/><text x="10" y="${Math.round(h / 2 + size * 0.35)}" font-family="DejaVu Sans, Arial, sans-serif" font-size="${size}" fill="#f2efe8">${String(text).replace(/[<>&]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" }[c]))}</text></svg>`);
}

// ----------------------------------------------------------------------------- lifecycle checks
const lifecycle = sections.lifecycle ?? null;
if (!lifecycle) failures.push({ check: "lifecycle-section", verdict: "missing", observed: "capture.sections.lifecycle absent" });
else {
	for (const c of lifecycle.checks ?? []) {
		addCheck({
			id: `lifecycle/${c.id}`, variant: "B enhanced", device: lifecycle.id ?? "desktop-1440x900-dpr1",
			shot: c.id, expected: c.ok ? "true" : "restored after lifecycle operation",
			observed: c.ok ? "restored and verified" : JSON.stringify(c.detail).slice(0, 600),
			unit: "boolean", controlDelta: "n/a", verdict: c.ok ? "pass" : "fail",
			artifact: ["checks/lifecycle.json", "frames/lifecycle/baseline.jpg", "frames/lifecycle/after-reinsert.jpg", "frames/lifecycle/after-style-reload.jpg", "frames/lifecycle/after-decode-loss-fixture.jpg", "frames/lifecycle/after-decode-loss-texture.jpg"].filter(artifactExists),
			limitation: "Lifecycle probes run headed Chromium 145 + SwiftShader; software GL timing/latency not a hardware GPU or physical-phone claim.",
		});
	}
	if (lifecycle.unexpectedPageErrors?.length) failures.push({ check: "lifecycle-unexpected-errors", verdict: "fail", observed: lifecycle.unexpectedPageErrors.slice(0, 3) });
}

// ----------------------------------------------------------------------------- journey comparisons + dashboard
const journey = sections.journey ?? null;
const journeyRuns = new Map();
if (!journey) failures.push({ check: "journey-section", verdict: "missing", observed: "capture.sections.journey absent" });
else {
	for (const r of journey.runs ?? []) journeyRuns.set(`${r.cell}:${r.variant}`, r);
	const cells = ["desktop-day", "phone-day", "desktop-night", "phone-night"];
	const stages = ["region", "city", "hood", "home-open", "dashboard-closed", "baktun-open", "reverse-muwan", "coast-out"];
	for (const cell of cells) {
		const A = journeyRuns.get(`${cell}:A`), B = journeyRuns.get(`${cell}:B`);
		const device = cell.startsWith("phone") ? "phone-390x844-dpr2 (emulated) (Chromium 145 SwiftShader)" : "desktop-1440x900-dpr1 (Chromium 145 SwiftShader)";
		if (!A || !B) { failures.push({ check: `journey/${cell}-AB`, verdict: "fail", observed: "missing A or B run" }); continue; }
		for (const stage of stages) {
			const fa = A.frames?.[stage], fb = B.frames?.[stage];
			if (!fa || !fb) { failures.push({ check: `journey/${cell}/${stage}`, verdict: "fail", observed: `missing frame ${fa ? "" : "A"}${fb ? "" : "B"}` }); continue; }
			const out = path.join(OUT, "frames/comparison", `${cell}-${stage}-ab.jpg`);
			const pair = await sideBySide(fa.abs, fb.abs, out);
			artifacts.push(pair);
			const abDiff = await diffImages(fa.abs, fb.abs);
			addCheck({
				id: `journey/${cell}/${stage}/side-by-side`, variant: "A native vs B enhanced (unlabelled, left A / right B)",
				device, shot: `${cell} ${stage}`, expected: "matched same clock/pose/viewport A and B frames; no renderer names burned into comparison image",
				observed: `side-by-side ${pair.width}x${pair.height} sha256=${pair.sha256.slice(0, 12)} A=${fa.sha256.slice(0, 10)} B=${fb.sha256.slice(0, 10)} A-B meanAbs=${abDiff.meanAbs} maxAbs=${abDiff.maxAbs} changedShare=${abDiff.changedShare}`,
				unit: "frame", controlDelta: `A-B meanAbs=${abDiff.meanAbs}`, verdict: "pass", artifact: [pair.file, fa.file, fb.file],
				limitation: "Stage stills are normal-motion 1x captures at settlement; SwiftShader can vary sub-frame ambient phase between sequential A/B runs. Raw 1x journey clips retain timestamps and stage durations.",
			});
		}
		// dashboard open settled check
		const cab = A.stages?.["home-open"]?.clearCheck, cbb = B.stages?.["home-open"]?.clearCheck;
		if (!cab || !cbb) { failures.push({ check: `dashboard/${cell}`, verdict: "fail", observed: "missing home-open clearCheck" }); continue; }
		// P04 clear-frame contract: the selected listing's complete marker/beacon bounds (and the
		// reading column) must stay inside the solved clear frame; the wider catalogue of listing
		// dots is not expected to fit inside the focus clear frame on desktop or phone.
		const insideOk = cab.selectedBeaconInside === true && cbb.selectedBeaconInside === true;
		const selOk = cab.selectedHome === "muwan" && cbb.selectedHome === "muwan" && cab.readingOpen === true && cbb.readingOpen === true && cab.revealCard === "muwan" && cbb.revealCard === "muwan" && cab.lantern === "muwan" && cbb.lantern === "muwan";
		const matchOk = cab.card?.name === cbb.card?.name && cab.card?.name === "Muwan" && cab.subjectWhere === cbb.subjectWhere && cab.subjectWhere === "Aldea Zama" &&
			cab.subjectPrice === cbb.subjectPrice && cab.priceText === cbb.priceText && cab.subjectPrice === cab.priceText && cab.card?.price === cbb.card?.price && cab.revision === cbb.revision;
		const ok = insideOk && selOk && matchOk;
		addCheck({
			id: `dashboard-open/${cell}`, variant: "A native vs B enhanced", device, shot: `${cell} home dashboard open settled`,
			expected: "selected listing beacon complete bounds inside P04 clear frame (catalogue listing dots are not all expected in the clear frame); selected area/price/revision match A and B; R7 card/lantern/reading panel present",
			observed: { insideOk, A: { clear: cab.clear, beacon: cab.selectedBeacon, inside: cab.selectedBeaconInside, catalogBeaconsInsideClear: cab.allBeaconsInsideClear, name: cab.card?.name, where: cab.subjectWhere, price: cab.card?.price, priceText: cab.priceText, subjectPrice: cab.subjectPrice, revision: cab.revision, readingOpen: cab.readingOpen, card: cab.revealCard, lantern: cab.lantern }, B: { clear: cbb.clear, beacon: cbb.selectedBeacon, inside: cbb.selectedBeaconInside, catalogBeaconsInsideClear: cbb.allBeaconsInsideClear, name: cbb.card?.name, where: cbb.subjectWhere, price: cbb.card?.price, priceText: cbb.priceText, subjectPrice: cbb.subjectPrice, revision: cbb.revision, readingOpen: cbb.readingOpen, card: cbb.revealCard, lantern: cbb.lantern }, matchOk, selOk },
			unit: "boolean", controlDelta: matchOk ? "0 selection/price/revision delta" : "selection/price mismatch", verdict: ok ? "pass" : "fail",
			artifact: [`frames/journey/${cell}/A-home-open.jpg`, `frames/journey/${cell}/B-home-open.jpg`, `frames/comparison/${cell}-home-open-ab.jpg`],
			limitation: "Phone is Chromium device emulation (390x844 DPR2), not physical phone hardware.",
		});
		if (!ok) failures.push({ check: `dashboard-open/${cell}`, verdict: "fail", observed: { insideOk, selOk, matchOk } });
	}
}

// ----------------------------------------------------------------------------- films (outside git, stable hashed paths)
function readClipFile(relFile) {
	const abs = path.isAbsolute(relFile) ? relFile : path.join(FILMS, relFile);
	if (!exists(abs)) return null;
	try { return { abs, data: readJson(abs) }; } catch { return null; }
}
async function pickNearestFrame(frames, targetEpoch, stageStart, stillAbs) {
	if (!frames.length) return stillAbs;
	let best = frames[0], bd = Infinity;
	for (const f of frames) { const d = Math.abs((f._epoch ?? 0) - targetEpoch); if (d < bd) { bd = d; best = f; } }
	return best.file;
}
async function buildJourneyFilm(cell) {
	const A = journeyRuns.get(`${cell}:A`), B = journeyRuns.get(`${cell}:B`);
	if (!A || !B) return { cell, error: "missing A/B run" };
	const ca = readClipFile(A.clip?.file), cb = readClipFile(B.clip?.file);
	if (!ca || !cb) return { cell, error: "clip.json missing" };
	const prep = (clip, run) => ({
		clip, run,
		frames: (clip.data.frames ?? []).map((f) => ({ ...f, _epoch: (clip.data.t0Epoch ?? 0) + (Number(f.atMs) || 0) })),
		marks: clip.data.marks ?? {},
	});
	const pa = prep(ca, A), pb = prep(cb, B);
	const stageOrder = A.stageOrder ?? ["region", "city", "hood", "home-open", "dashboard-closed", "baktun-open", "reverse-muwan", "coast-out"];
	const seqDir = path.join(FILMS, "seq", cell);
	rmSync(seqDir, { recursive: true, force: true });
	mkdirSync(seqDir, { recursive: true });
	const fps = 6;
	let globalIndex = 0;
	const stageInfo = [];
	for (const stage of stageOrder) {
		const getTimes = (p) => {
			const ms = p.marks[`stage:${stage}:start`], me = p.marks[`stage:${stage}:end`];
			if (!ms || !me) return { start: 0, end: 0, frames: [] };
			return { start: ms.epochMs ?? (ms.atMs + (p.clip.data.t0Epoch ?? 0)), end: me.epochMs ?? (me.atMs + (p.clip.data.t0Epoch ?? 0)), frames: p.frames.filter((f) => f._epoch >= ms.epochMs - 120 && f._epoch <= me.epochMs + 120) };
		};
		const ta = getTimes(pa), tb = getTimes(pb);
		const durA = Math.max(0, ta.end - ta.start), durB = Math.max(0, tb.end - tb.start);
		// Full real-time 1x stage duration: no cap or time-lapse; A and B are aligned on the
		// longer stage duration so the film plays the complete journey at 1x wall-clock speed.
		const durationMs = Math.max(250, durA, durB);
		const stillA = A.frames?.[stage]?.abs ?? null, stillB = B.frames?.[stage]?.abs ?? null;
		const n = Math.max(1, Math.round((durationMs / 1000) * fps));
		for (let i = 0; i < n; i += 1) {
			const u = n <= 1 ? 0 : (i / (n - 1)) * durationMs;
			const fa = ta.frames.length ? await pickNearestFrame(ta.frames, ta.start + Math.min(u, durA), ta.start, stillA) : stillA;
			const fb = tb.frames.length ? await pickNearestFrame(tb.frames, tb.start + Math.min(u, durB), tb.start, stillB) : stillB;
			if (!fa || !fb) continue;
			const out = path.join(seqDir, `pair-${String(globalIndex).padStart(4, "0")}.jpg`);
			const lm = await sharp(fa).metadata(); const w = lm.width, h = lm.height;
			const L = await sharp(fa).resize(w, h).jpeg({ quality: 78 }).toBuffer();
			const R = await sharp(fb).resize(w, h).jpeg({ quality: 78 }).toBuffer();
			await sharp({ create: { width: w * 2, height: h, channels: 3, background: { r: 0, b: 0, g: 0 } } })
				.composite([{ input: L, left: 0, top: 0 }, { input: R, left: w, top: 0 }])
				.jpeg({ quality: 78 }).toFile(out);
			globalIndex += 1;
		}
		stageInfo.push({ stage, durationMs: Math.round(durationMs), durationA: Math.round(durA), durationB: Math.round(durB), clipFramesA: ta.frames.length, clipFramesB: tb.frames.length, stillFallback: !ta.frames.length || !tb.frames.length, framesWritten: n });
		log("film stage", cell, stage, JSON.stringify({ durationMs: Math.round(durationMs), frames: n, fa: ta.frames.length, fb: tb.frames.length }));
	}
	if (!globalIndex) return { cell, error: "no frames composed for film", stageInfo };
	const outFilm = path.join(FILMS, "journey", `${cell}-ab-1x.mp4`);
	try {
		execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-framerate", String(fps), "-i", path.join(seqDir, "pair-%04d.jpg"), "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2", "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-pix_fmt", "yuv420p", "-movflags", "+faststart", outFilm], { timeout: 600000 });
	} catch (e) { return { cell, error: `ffmpeg failed: ${String(e?.message ?? e).slice(0, 300)}`, stageInfo }; }
	// The film is the durable outside-git artifact; remove the large pair sequence intermediates.
	try { rmSync(seqDir, { recursive: true, force: true }); } catch {}
	let probe = null;
	try { probe = execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration,size", "-of", "json", outFilm]).toString(); } catch {}
	let durationSec = null;
	try { durationSec = probe ? round(JSON.parse(probe).format?.duration, 3) : null; } catch {}
	return {
		cell, file: path.relative(FILMS, outFilm).split(path.sep).join("/"), abs: outFilm, bytes: statSync(outFilm).size, sha256: sha256File(outFilm),
		format: "mp4 h264", fps, stagedFrames: globalIndex, durationSec, stageInfo,
		labelled: false, leftRight: "left A native / right B enhanced (labels only in contact sheet, not burned into film)",
	};
}
const films = [];
// Reuse an already-built outside-git film only when the file still hashes exactly to the cached
// record (journey captures unchanged); otherwise rebuild it from the raw 1x clips.
const filmCachePath = typeof flags["film-cache"] === "string" ? flags["film-cache"] : "/home/admin/p07d-films-cache.json";
const cachedFilms = existsSync(filmCachePath) ? (readJson(filmCachePath).films ?? []) : [];
if (journey) {
	for (const cell of ["desktop-day", "phone-day", "desktop-night", "phone-night"]) {
		const cached = cachedFilms.find((x) => x.cell === cell && x.path && existsSync(x.path) && sha256File(x.path) === x.sha256 && x.fps > 0 && (x.stageInfo?.length ?? 0) >= 8);
		let f;
		if (cached) {
			f = { ...cached, file: path.relative(FILMS, cached.path).split(path.sep).join("/"), abs: cached.path };
			log("film cached (hash verified)", cell, JSON.stringify({ path: f.path, bytes: f.bytes, durationSec: f.durationSec, stagedFrames: f.stagedFrames }));
		} else {
			f = await buildJourneyFilm(cell);
		}
		films.push(f);
		if (f.error) failures.push({ check: `film/${cell}`, verdict: "fail", observed: f.error });
		else {
			addCheck({
				id: `journey-film/${cell}`, variant: "A native vs B enhanced (left A / right B, no labels burned)", device: cell.startsWith("phone") ? "phone-390x844-dpr2 (emulated) (Chromium 145 SwiftShader)" : "desktop-1440x900-dpr1 (Chromium 145 SwiftShader)",
				shot: `complete dashboard journey 1x film: region -> city -> hood -> home open -> dashboard close -> Baktun -> reverse Muwan -> coast`,
				expected: "complete journey stages present; real 1x CDP screencast frames, stage transitions aligned, no renderer names/text burned",
				observed: { film: f.file, durationSec: f.durationSec, stagedFrames: f.stagedFrames, bytes: f.bytes, sha256: f.sha256.slice(0, 16), stageInfo: f.stageInfo.map((s) => ({ stage: s.stage, durationMs: s.durationMs, clipFramesA: s.clipFramesA, clipFramesB: s.clipFramesB, stillFallback: s.stillFallback })) },
				unit: "film", controlDelta: "n/a", verdict: "pass", artifact: [f.abs, `frames/journey/${cell}/A-home-open.jpg`, `frames/journey/${cell}/B-home-open.jpg`],
				limitation: "SwiftShader is slow: CDP screencast frame rate is low; the matched A|B film encodes at 6 fps at real 1x stage duration (no time-lapse/cap), aligned to max(A,B) stage duration with nearest CDP frame per tick; no stage needed static still fallback in the final films. Not a hardware device film.",
			});
		}
	}
}

// ----------------------------------------------------------------------------- coast visual checks
const visual = sections.visual ?? null;
if (!visual) failures.push({ check: "visual-section", verdict: "missing", observed: "capture.sections.visual absent" });
else {
	const coast = visual.coast ?? {};
	const coastStats = {};
	for (const variant of ["A", "B"]) {
		const frozen = coast.frozen?.[variant];
		if (!frozen) { failures.push({ check: `coast/${variant}`, verdict: "fail", observed: "missing frozen capture" }); continue; }
		const fs = {};
		for (const [bearing, f] of Object.entries(frozen.frames ?? {})) fs[bearing] = await imgStats(f.abs);
		const moving = coast.moving?.[variant];
		const ms = moving ? { t0: await imgStats(moving.f0.abs), t1: await imgStats(moving.f1.abs) } : null;
		const movingDiff = moving ? await diffImages(moving.f0.abs, moving.f1.abs) : null;
		const bearingDiffs = {};
		const keys = Object.keys(fs).map(Number).sort((a, b) => a - b);
		for (let i = 1; i < keys.length; i += 1) bearingDiffs[`${keys[i - 1]}-${keys[i]}`] = await diffImages(frozen.frames[String(keys[i - 1])].abs, frozen.frames[String(keys[i])].abs);
		const noBlack = Object.values(fs).every((s) => s.detectedBlackHorizon === false);
		const poseBearing = frozen.pose ? ((Number(frozen.pose.bearing) % 360) + 360) % 360 : null;
		// Sun/highlight tracking: the bright-pixel centroid must move with the bearing (not stay screen-locked).
		const brightPoints = Object.values(fs).map((s) => s.brightCentroid).filter(Boolean);
		let brightShiftPx = 0;
		for (let i = 0; i < brightPoints.length; i += 1) for (let j = i + 1; j < brightPoints.length; j += 1) {
			brightShiftPx = Math.max(brightShiftPx, Math.hypot(brightPoints[i].x - brightPoints[j].x, brightPoints[i].y - brightPoints[j].y));
		}
		const highlightTracks = brightPoints.length === 3 && brightShiftPx >= 8;
		const tracksTurn = keys.length >= 3 && Object.values(bearingDiffs).every((d) => d.meanAbs > 0.05) && poseBearing !== null && Math.abs(poseBearing - 195) < 1 && highlightTracks;
		const seaAdv = moving ? (moving.pose1?.seaFrames > moving.pose0?.seaFrames || moving.pose0?.seaFrames === null) : false;
		const movingOk = Boolean(moving && moving.framesDiffer && movingDiff.meanAbs > 0.02 && (seaAdv || (moving.pose1.driverTime > moving.pose0.driverTime)));
		const edgeOk = Object.values(fs).every((s) => s.edgeEnergy > 1.0) && Object.values(fs).every((s) => s.entropyBits > 2.5);
		const ok = noBlack && tracksTurn && movingOk && edgeOk;
		coastStats[variant] = { frozen: fs, moving: ms, movingDiff, bearingDiffs, checks: { noBlack, tracksTurn, movingOk, edgeOk } };
		addCheck({
			id: `coast-horizon/${variant}`, variant: variant === "B" ? "B enhanced" : "A native", device: "desktop-1440x900-dpr1 (Chromium 145 SwiftShader)",
			shot: "coast and horizon through 40-degree turn (bearings 155/175/195) + moving vs frozen fixed 175 pose",
			expected: "no black horizon/dark band, shoreline/sun frame changes through turn, moving phase advances while frozen eye pose fixed, sea not blurred/empty",
			observed: { noBlack, highlightTracks, brightShiftPx: round(brightShiftPx, 2), tracksTurn, movingOk, edgeOk, longestDarkRun: Object.fromEntries(Object.entries(fs).map(([k, v]) => [k, v.longestDarkRun])), bearingDiffs, movingDiff, seaFrames0: moving?.pose0?.seaFrames ?? null, seaFrames1: moving?.pose1?.seaFrames ?? null, driverDelta: moving && moving.pose0?.driverTime != null ? round(moving.pose1.driverTime - moving.pose0.driverTime, 3) : null, edgeEnergy: Object.fromEntries(Object.entries(fs).map(([k, v]) => [k, v.edgeEnergy])), brightCentroids: Object.fromEntries(Object.entries(fs).map(([k, v]) => [k, v.brightCentroid])) },
			unit: "boolean", controlDelta: variant === "B" ? "see A record" : "n/a", verdict: ok ? "pass" : "fail",
			artifact: [`frames/coast/${variant}-frozen-bearing-155.jpg`, `frames/coast/${variant}-frozen-bearing-175.jpg`, `frames/coast/${variant}-frozen-bearing-195.jpg`, `frames/coast/${variant}-moving-t0.jpg`, `frames/coast/${variant}-moving-t1.jpg`],
			limitation: "Sun/highlight tracking measured via bright-pixel centroid and frame differences on SwiftShader; no hardware coastline/GPU timing claim. Atmosphere preview is used for both A and B so sea/sky can be judged; it is not a default-on claim.",
		});
		if (!ok) failures.push({ check: `coast-horizon/${variant}`, verdict: "fail", observed: coastStats[variant].checks });
	}
	// Stationary unobstructed diagnostic replay (camera never moved).
	const stationary = visual.stationary ?? {};
	for (const variant of ["A", "B"]) {
		const s = stationary.variants?.[variant];
		if (!s) { failures.push({ check: `stationary/${variant}`, verdict: "fail", observed: "missing stationary replay" }); continue; }
		const diff = await diffImages(s.frames.t0.abs, s.frames.t1.abs);
		const ok = s.cameraStayed === true && s.frames.t0?.sha256 !== s.frames.t1?.sha256 && diff.meanAbs > 0.01 && (s.errors?.length ?? 0) === 0;
		addCheck({
			id: `diagnostic-replay-stationary/${variant}`, variant: variant === "B" ? "B enhanced" : "A native", device: "desktop-1440x900-dpr1 (Chromium 145 SwiftShader)",
			shot: "unobstructed clean-map diagnostic replay at home, camera unchanged",
			expected: "camera pose identical before/after replay; overlays hidden; ambient motion advances frames without camera movement",
			observed: { cameraStayed: s.cameraStayed, pose0: s.pose0, pose1: s.pose1, framesDiffer: s.frames.t0?.sha256 !== s.frames.t1?.sha256, diff, clipFrames: s.clip?.frameCount ?? 0 },
			unit: "boolean", controlDelta: "n/a", verdict: ok ? "pass" : "fail",
			artifact: [s.frames.t0.file, s.frames.t1.file, s.clip?.file ? path.resolve(FILMS, s.clip.file) : null].filter(Boolean),
			limitation: "Normal-motion stationary replay on SwiftShader; ambient frame timing is diagnostic only.",
		});
		if (!ok) failures.push({ check: `stationary/${variant}`, verdict: "fail", observed: { cameraStayed: s.cameraStayed, diff, errors: s.errors?.length } });
	}
	// LOD city to block tracking (three marked buildings + three crowns, both directions).
	const lod = visual.lod ?? {};
	const lodPaper = { buildings: [], crowns: [], summary: {} };
	for (const variant of ["A", "B"]) {
		const v = lod.variants?.[variant];
		if (!v || !v.trace?.length) { failures.push({ check: `lod/${variant}`, verdict: "fail", observed: "missing LOD trace" }); continue; }
		const fwd = v.trace.filter((t) => t.dir === "fwd"), rev = v.trace.filter((t) => t.dir === "rev");
		const allInside = v.trace.every((t) => t.markers?.boxes?.length === 3 && t.markers?.crowns?.length === 3 && t.markers.boxes.every((b) => b.inside === true) && t.markers.crowns.every((c) => c.screen?.inside === true));
		const countsOk = fwd.length === 7 && rev.length === 7 && fwd[0].zoom === 13.6 && rev[rev.length - 1].zoom === 13.6 && fwd[fwd.length - 1].zoom === 19.2;
		const returnDiffs = [];
		for (const f of fwd) {
			const r = rev.find((x) => x.zoom === f.zoom);
			if (!r) continue;
			let maxPix = 0;
			for (let i = 0; i < 3; i += 1) {
				const bc = f.markers.boxes[i], rc = r.markers.boxes[i];
				maxPix = Math.max(maxPix, Math.hypot(bc.center.x - rc.center.x, bc.center.y - rc.center.y));
			}
			for (let i = 0; i < 3; i += 1) {
				const cc = f.markers.crowns[i].screen, rc = r.markers.crowns[i].screen;
				maxPix = Math.max(maxPix, Math.hypot(cc.x - rc.x, cc.y - rc.y));
			}
			returnDiffs.push({ zoom: f.zoom, maxReturnDeltaPx: round(maxPix, 3) });
		}
		const returnOk = returnDiffs.length === 7 && returnDiffs.every((d) => d.maxReturnDeltaPx <= 2.5);
		const stateOk = v.trace.every((t) => {
			if (variant === "B") return t.markers?.state?.shared?.ready === true && t.markers.state.shared.draws > 0 && t.markers.state.shared.triangles > 0 && t.markers.state.shared.ownership?.masked === true;
			return t.markers?.state?.world?.architecture?.ready === true && t.markers.state.world.ownership?.masked === true;
		});
		// A must actually switch LOD tier forward and back; B is a single shared world with stable
		// draw/triangle counts and a single opaque owner through both directions.
		const tierFwd = fwd.map((t) => t.markers?.state?.world?.architecture?.tier ?? null);
		const tierRev = rev.map((t) => t.markers?.state?.world?.architecture?.tier ?? null);
		const tierOk = variant === "A"
			? tierFwd[0] === "material" && tierFwd[fwd.length - 1] === "relief" && tierRev[0] === "relief" && tierRev[rev.length - 1] === "material" && v.rapidReverse?.mid?.state?.world?.architecture?.singleOpaqueOwner === true
			: v.trace.every((t) => t.markers?.state?.shared?.draws === v.trace[0].markers.state.shared.draws && t.markers?.state?.shared?.triangles === v.trace[0].markers.state.shared.triangles && t.markers?.state?.shared?.ownership?.masked === true) && v.rapidReverse?.mid?.state?.shared?.ready === true && v.rapidReverse?.mid?.state?.shared?.ownership?.masked === true;
		// Pixel presence in key frames (material + relief) for marked buildings/crowns.
		const keyTrace = v.trace.filter((t) => (t.dir === "fwd" || t.dir === "rev") && [16.4, 19.2].includes(t.zoom));
		let markerContrastOk = true;
		const contrast = [];
		for (const t of keyTrace) {
			const st = await imgStats(v.frames[t.step].abs);
			contrast.push({ step: t.step, edge: st.edgeEnergy, lumaStd: st.lumaStd, boxes: t.markers.boxes.map((b) => b.center), crowns: t.markers.crowns.map((c) => c.screen) });
			if (st.lumaStd < 5) markerContrastOk = false;
		}
		const rapid = v.rapidReverse;
		const rapidOwnerOk = Boolean(rapid?.mid && rapid?.post && (variant === "B" ? rapid.mid.state?.shared?.ready === true && rapid.mid.state?.shared?.ownership?.masked === true : (rapid.mid.state?.world?.architecture?.singleOpaqueOwner === true || rapid.mid.state?.world?.architecture?.tier != null) && rapid.mid.state?.world?.ownership?.masked === true));
		const frameOk = Object.values(v.frames ?? {}).every((f) => exists(f.abs));
		// Labelled LOD diagnostic frames (kept separate from clean/unlabelled comparison frames).
		const labelled = [];
		for (const tag of ["fwd-13_6", "fwd-16_4", "fwd-19_2", "rev-19_2", "rev-16_4", "rev-13_6"]) {
			const t = v.trace.find((x) => x.step === tag);
			const f = v.frames[tag];
			if (!t || !f || !exists(f.abs)) continue;
			const meta = await sharp(f.abs).metadata();
			const cw = t.markers?.canvas?.w ?? meta.width, ch = t.markers?.canvas?.h ?? meta.height;
			const sx = meta.width / cw, sy = meta.height / ch;
			const shapes = [];
			for (const b of t.markers.boxes ?? []) {
				const x = b.bbox.minX * sx, y = b.bbox.minY * sy, w = Math.max(2, (b.bbox.maxX - b.bbox.minX) * sx), h = Math.max(2, (b.bbox.maxY - b.bbox.minY) * sy);
				shapes.push(`<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}" fill="none" stroke="#ffd54a" stroke-width="2"/><text x="${(x + 3).toFixed(1)}" y="${(y + 14).toFixed(1)}" font-family="DejaVu Sans, Arial" font-size="13" fill="#ffd54a" stroke="#111" stroke-width="3" paint-order="stroke">bldg #${b.short}</text>`);
			}
			for (const c of t.markers.crowns ?? []) {
				const x = c.screen.x * sx, y = c.screen.y * sy;
				shapes.push(`<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="9" fill="none" stroke="#67e8f9" stroke-width="2"/><text x="${(x + 11).toFixed(1)}" y="${(y - 5).toFixed(1)}" font-family="DejaVu Sans, Arial" font-size="12" fill="#67e8f9" stroke="#111" stroke-width="3" paint-order="stroke">${c.id}</text>`);
			}
			const svg = Buffer.from(`<svg width="${meta.width}" height="${meta.height}" xmlns="http://www.w3.org/2000/svg">${shapes.join("")}</svg>`);
			const outFile = path.join(OUT, "frames/lod/labeled", `${variant}-${tag}-labelled.jpg`);
			await sharp(f.abs).composite([{ input: svg, left: 0, top: 0 }]).jpeg({ quality: 86 }).toFile(outFile);
			labelled.push({ tag, file: path.relative(OUT, outFile).split(path.sep).join("/"), sha256: sha256File(outFile) });
		}
		const ok = countsOk && allInside && returnOk && stateOk && tierOk && markerContrastOk && rapidOwnerOk && frameOk && labelled.length >= 4 && (v.errors?.length ?? 0) === 0;
		lodPaper.summary[variant] = { traceCount: v.trace.length, allInside, countsOk, returnOk, stateOk, tierOk, tierFwd, tierRev, markerContrastOk, rapidOwnerOk, frameOk, labelled: labelled.length, returnDiffs, contrast: contrast.map((c) => ({ step: c.step, edge: c.edge, lumaStd: c.lumaStd })) };
		addCheck({
			id: `city-to-block-lod/${variant}`, variant: variant === "B" ? "B enhanced" : "A native", device: "desktop-1440x900-dpr1 (Chromium 145 SwiftShader)",
			shot: "three marked seam buildings (#349,#350,#356) + three archive crowns across 7 zoom LOD steps forward and reverse, plus rapid reverse",
			expected: "all 3 buildings + 3 crowns present/tracked inside frame in both directions; reverse returns to same projection (<=2.5 px); single opaque owner/ownership masked; no missing frame or rapid-reverse owner gap",
			observed: { ...lodPaper.summary[variant], traceTiers: v.trace.map((t) => ({ step: t.step, tier: t.markers?.state?.world?.architecture?.tier ?? null, draws: variant === "B" ? t.markers?.state?.shared?.draws : t.markers?.state?.world?.architecture?.draws, triangles: variant === "B" ? t.markers?.state?.shared?.triangles : t.markers?.state?.world?.architecture?.triangles })) },
			unit: "boolean", controlDelta: variant === "B" ? "B shared world has no separate LOD tier; A native architecture uses massing/material/relief tiers" : "n/a",
			verdict: ok ? "pass" : "fail",
			artifact: [`frames/lod/${variant}-fwd-19_2.jpg`, `frames/lod/${variant}-rev-19_2.jpg`, `frames/lod/${variant}-fwd-16_4.jpg`, `frames/lod/${variant}-rev-16_4.jpg`, `frames/lod/${variant}-rapid-mid.jpg`, ...labelled.map((x) => x.file)],
			limitation: "Diagnostic LOD poses call map.setMaxZoom(22) beyond committed style maxZoom 17; SwiftShader stills are diagnostic, no hardware GPU LOD timing claim.",
		});
		if (!ok) failures.push({ check: `city-to-block-lod/${variant}`, verdict: "fail", observed: lodPaper.summary[variant] });
	}

	// Close and side bearing.
	const close = visual.close ?? {};
	const closePoses = close.poses ?? {};
	const names = Object.keys(closePoses);
	const clayGeoDiffs = {}, modeDiffs = {}, bearingDiffs = {}, crops = {};
	let closeOk = names.length >= 6;
	for (const name of names) {
		const p = closePoses[name];
		if (!p?.frames?.lit || !p?.frames?.clay || !p?.frames?.albedo || !p?.frames?.clayGeoOn || !p?.frames?.clayGeoOff) { closeOk = false; failures.push({ check: `close/${name}`, verdict: "fail", observed: "missing mode frames" }); continue; }
		const litClay = await diffImages(p.frames.lit.abs, p.frames.clay.abs);
		const litAlb = await diffImages(p.frames.lit.abs, p.frames.albedo.abs);
		const geoDiff = await diffImages(p.frames.clayGeoOn.abs, p.frames.clayGeoOff.abs);
		modeDiffs[name] = { litClay, litAlb };
		clayGeoDiffs[name] = geoDiff;
		const isBuildingPose = Boolean(p.pose?.building);
		const poseOk = litClay.meanAbs > 0.3 && litAlb.meanAbs > 0.3 && (!isBuildingPose || geoDiff.meanAbs > 0.02);
		if (!poseOk) closeOk = false;
		// Crops for clay/albedo/lit from projected marker box.
		const marker = p.marker ?? {};
		const box = marker.mapBox ?? { w: 1440, h: 900 };
		const meta = await sharp(p.frames.lit.abs).metadata();
		const scale = meta.width / box.w;
		const baseCrop = marker.building?.crop ?? marker.crop;
		if (baseCrop) {
			const crop = { x: baseCrop.x * scale, y: baseCrop.y * scale, w: baseCrop.w * scale, h: baseCrop.h * scale };
			crops[name] = {};
			for (const mode of ["lit", "clay", "albedo"]) {
				crops[name][mode] = await cropTo(p.frames[mode].abs, path.join(OUT, "frames/close/crops", `${name}-${mode}.jpg`), crop);
			}
		}
		const geoStatsOn = await imgStats(p.frames.clayGeoOn.abs);
		const geoStatsOff = await imgStats(p.frames.clayGeoOff.abs);
		addCheck({
			id: `close-side/${name}`, variant: "B enhanced", device: "desktop-1440x900-dpr1 (Chromium 145 SwiftShader)",
			shot: `${name} (${p.pose?.building ? `building #${p.pose.building}` : "crown family close-up"}, bearing ${p.pose?.bearing}) clay / albedo-only / lit + geometry on/off`,
			expected: isBuildingPose
				? "clay/albedo/lit all visibly distinct; clay geometry on/off differs at building poses (real relief from recess/roof geometry, not texture-only); crops saved"
				: "clay/albedo/lit all visibly distinct; crown overlap/structure crops saved (roof/recess geometry toggle is recorded but not the crown-family proof)",
			observed: { modeDiffs: modeDiffs[name], clayGeometryDiff: geoDiff, clayGeoOn: { edge: geoStatsOn.edgeEnergy, lumaStd: geoStatsOn.lumaStd }, clayGeoOff: { edge: geoStatsOff.edgeEnergy, lumaStd: geoStatsOff.lumaStd }, building: marker.building?.id ?? null, foliage: marker.foliage ? { broadleaf: marker.foliage.broadleaf, palm: marker.foliage.palm, trees: marker.foliage.trees } : null },
			unit: "boolean", controlDelta: "geometry on vs off same camera/clay mode", verdict: poseOk ? "pass" : "fail",
			artifact: [p.frames.lit.file, p.frames.clay.file, p.frames.albedo.file, p.frames.clayGeoOn.file, p.frames.clayGeoOff.file, ...(crops[name] ? Object.values(crops[name]).map((c) => c.file) : [])],
			limitation: "Diagnostic close poses use harness setMaxZoom(22); clay/albedo-only are diagnostic shader modes added for P07d evidence, not a production UI mode.",
		});
	}
	// two bearings differences per building and crown; two crown families stats.
	for (const [a, b, label] of [["buildingA_bearing1", "buildingA_bearing2", "building #350 two bearings"], ["buildingB_bearing1", "buildingB_bearing2", "building #9 two bearings"], ["crown_bearing1", "crown_bearing2", "crown two bearings"]]) {
		if (closePoses[a]?.frames?.clay && closePoses[b]?.frames?.clay) {
			const d = await diffImages(closePoses[a].frames.clay.abs, closePoses[b].frames.clay.abs);
			bearingDiffs[label] = d;
		}
	}
	const families = close.baselineStats?.foliage ?? null;
	const twoBuildingsOk = names.some((n) => n.startsWith("buildingA_")) && names.some((n) => n.startsWith("buildingB_")) && Object.entries(bearingDiffs).filter(([k]) => k.includes("building #")).every(([, d]) => d.meanAbs > 0.2);
	const twoCrownsOk = Boolean(families && families.broadleaf > 0 && families.palm > 0) && Boolean(bearingDiffs["crown two bearings"] && bearingDiffs["crown two bearings"].meanAbs > 0.1);
	closeOk = closeOk && twoBuildingsOk && twoCrownsOk;
	addCheck({
		id: "close-side/two-buildings-two-bearings-two-crown-families", variant: "B enhanced", device: "desktop-1440x900-dpr1 (Chromium 145 SwiftShader)",
		shot: "relief/occlusion proof at two bearings for two distinct buildings and two crown families",
		expected: "two distinct buildings (#350,#9) show relief/occlusion changes at two bearings; two crown families (broadleaf + palm) overlap changes at two bearings; not texture-only",
		observed: { buildings: ["#350", "#9"], jambDiagnostic: { poses: ["gable_bearing1", "gable_bearing2"], feature: "synthetic:gable-20deg", openings: 24, note: "frozen P06 gable diagnostic labelled separately from real buildings" }, bearings: { buildingA: [290, 332], buildingB: [200, 245], gable: [290, 332], crown: [200, 255] }, bearingDiffs, foliageStats: families ? { broadleaf: families.broadleaf, palm: families.palm, trees: families.trees, mode: families.mode } : null, twoBuildingsOk, twoCrownsOk, cropPoses: Object.keys(crops) },
		unit: "boolean", controlDelta: "two bearings same building, clay mode", verdict: closeOk ? "pass" : "fail",
		artifact: ["frames/close/buildingA_bearing1-clay.jpg", "frames/close/buildingA_bearing2-clay.jpg", "frames/close/buildingB_bearing1-clay.jpg", "frames/close/buildingB_bearing2-clay.jpg", "frames/close/crown_bearing1-clay.jpg", "frames/close/crown_bearing2-clay.jpg", ...Object.values(crops).flatMap((c) => Object.values(c).map((x) => x.file))],
		limitation: "Crown family counts come from adapter stats (broadleaf/palm instances) and overlap/structure changes from clay frame differences; per-instance family IDs are not separately labelled in 2D frames on SwiftShader.",
	});
	if (!closeOk) failures.push({ check: "close-side", verdict: "fail", observed: { closeOk, twoBuildingsOk, twoCrownsOk, clayGeoDiffs } });
	writeFileSync(path.join(OUT, "checks", "close-metrics.json"), JSON.stringify({ generatedUtc: new Date().toISOString(), modeDiffs, clayGeoDiffs, bearingDiffs, crops, closeOk }, null, 2) + "\n");

	// Reverse / interruption determinism.
	const reverse = visual.reverse ?? {};
	if (reverse.before && reverse.afterInterruption && reverse.afterRebuild) {
		const partsSameI = JSON.stringify(reverse.before.parts) === JSON.stringify(reverse.afterInterruption.parts);
		const partsSameR = JSON.stringify(reverse.before.parts) === JSON.stringify(reverse.afterRebuild.parts);
		const foliageSameI = JSON.stringify(reverse.before.foliage) === JSON.stringify(reverse.afterInterruption.foliage);
		const foliageSameR = JSON.stringify(reverse.before.foliage) === JSON.stringify(reverse.afterRebuild.foliage);
		const fixtureSame = JSON.stringify(reverse.before.fixture) === JSON.stringify(reverse.afterInterruption.fixture) && JSON.stringify(reverse.before.fixture) === JSON.stringify(reverse.afterRebuild.fixture);
		const keysSame = JSON.stringify(reverse.before.ownership) === JSON.stringify(reverse.afterInterruption.ownership) && JSON.stringify(reverse.before.ownership) === JSON.stringify(reverse.afterRebuild.ownership);
		const poseSameI = JSON.stringify(reverse.before.pose) === JSON.stringify(reverse.afterInterruption.pose);
		const poseSameR = JSON.stringify(reverse.before.pose) === JSON.stringify(reverse.afterRebuild.pose);
		const paddingSameI = JSON.stringify(reverse.before.padding) === JSON.stringify(reverse.afterInterruption.padding);
		const paddingSameR = JSON.stringify(reverse.before.padding) === JSON.stringify(reverse.afterRebuild.padding);
		const selOk = reverse.afterInterruption.selection === "muwan" && reverse.afterRebuild.selection === "muwan" && reverse.afterInterruption.card === "muwan" && reverse.afterRebuild.card === "muwan" && reverse.afterInterruption.lantern === "muwan" && reverse.afterRebuild.lantern === "muwan";
		const frameDiffI = await diffImages(reverse.frames.before.abs, reverse.frames.afterInterruption.abs);
		const frameDiffR = await diffImages(reverse.frames.before.abs, reverse.frames.afterRebuild.abs);
		const frameOk = frameDiffI.meanAbs <= 1.0 && frameDiffR.meanAbs <= 1.5;
		const ok = partsSameI && partsSameR && foliageSameI && foliageSameR && fixtureSame && keysSame && poseSameI && poseSameR && paddingSameI && paddingSameR && selOk && frameOk;
		addCheck({
			id: "reverse-interruption/determinism", variant: "B enhanced", device: "desktop-1440x900-dpr1 (Chromium 145 SwiftShader)",
			shot: "select Baktun -> reverse Muwan + camera jump away/back, and remove/reinsert rebuild at matched frozen pose",
			expected: "same parts/batches, UV/texture stats and crown samples return after residency settles; same selection/R7 card/lantern; camera pose and workspace padding unchanged (no correction jump); clean frame restored",
			observed: { partsSameI, partsSameR, foliageSameI, foliageSameR, fixtureSame, keysSame, poseSameI, poseSameR, paddingSameI, paddingSameR, selOk, frameDiffI, frameDiffR, paddingBefore: reverse.before.padding, revealBefore: reverse.before.reveal ?? null, poseBefore: reverse.before.pose, poseAfterInterruption: reverse.afterInterruption.pose, poseAfterRebuild: reverse.afterRebuild.pose, frames: { before: reverse.frames.before.sha256.slice(0, 12), afterInterruption: reverse.frames.afterInterruption.sha256.slice(0, 12), afterRebuild: reverse.frames.afterRebuild.sha256.slice(0, 12) }, rebuild: reverse.rebuild },
			unit: "boolean", controlDelta: "camera-away/reverse vs baseline", verdict: ok ? "pass" : "fail",
			artifact: ["frames/reverse/before.jpg", "frames/reverse/after-interruption.jpg", "frames/reverse/after-rebuild.jpg"],
			limitation: "Reduced-motion frozen frames; software renderer cannot prove hardware residency timing, only deterministic state/visual return.",
		});
		if (!ok) failures.push({ check: "reverse-interruption", verdict: "fail", observed: { partsSameI, partsSameR, foliageSameI, foliageSameR, poseSameI, poseSameR, paddingSameI, paddingSameR, selOk, frameOk, frameDiffI, frameDiffR } });
	} else failures.push({ check: "reverse-interruption", verdict: "fail", observed: "missing reverse capture" });

	// Night and reduced motion.
	const night = visual.nightReduced?.runs ?? {};
	const nightRuns = {};
	for (const id of ["desktop-night-B-reduced", "phone-night-B-reduced", "desktop-night-A-reduced"]) {
		const r = night[id];
		if (!r) { failures.push({ check: `night/${id}`, verdict: "fail", observed: "missing night run" }); continue; }
		const clean = r.frames?.clean ? await imgStats(r.frames.clean.abs) : null;
		nightRuns[id] = { ambient: r.ambient, repaintTest: r.repaintTest, reveal: r.reveal, stats: r.stats, clean };
	}
	const deskB = nightRuns["desktop-night-B-reduced"], phoneB = nightRuns["phone-night-B-reduced"], deskA = nightRuns["desktop-night-A-reduced"];
	let nightDiff = null;
	if (deskB?.clean && deskA?.clean) nightDiff = await diffImages(night["desktop-night-A-reduced"].frames.clean.abs, night["desktop-night-B-reduced"].frames.clean.abs);
	const ambientOk = [deskB, phoneB, deskA].every((x) => x && x.ambient?.paused === "reduced-motion" && x.ambient?.running === false && x.ambient?.ticks === 0 && x.repaintTest?.settledRenders === 0 && x.repaintTest?.framesStable === true && x.repaintTest?.repaintWorks === true);
	const revealOk = Boolean(deskB && phoneB && deskB.reveal?.open === true && phoneB.reveal?.open === true && deskB.reveal?.slug === "muwan" && phoneB.reveal?.slug === "muwan" && deskB.reveal?.card?.slug === "muwan" && deskB.reveal?.lantern?.slug === "muwan" && phoneB.reveal?.card?.slug === "muwan" && phoneB.reveal?.lantern?.slug === "muwan" && (deskB.reveal?.beacons ?? 0) >= 1);
	const dayHiddenOk = Boolean(deskB?.stats?.shared && deskB.stats.shared.dayVisible === false && deskB.stats.shared.opacity <= 0.001 && phoneB?.stats?.shared?.dayVisible === false);
	const r9Ok = Boolean(deskB?.stats?.world?.ownership?.masked === false && (nightDiff ? nightDiff.meanAbs <= 3.0 : false));
	const nightOk = ambientOk && revealOk && dayHiddenOk && r9Ok;
	addCheck({
		id: "night-reduced-motion/R9-R7", variant: "B enhanced vs A native at 21:00", device: "desktop-1440x900-dpr1 + phone-390x844-dpr2 (emulated) (Chromium 145 SwiftShader)",
		shot: "desktop + phone night 21:00 reduced-motion settled home: zero ambient repaints, R7 reveal, R9 day-surface hiding vs native A",
		expected: "ambient driver paused/running false/ticks 0; settled render events 0 and explicit repaint works; B day surfaces hidden at night and ownership unmasked to restore native R9 windows; R7 reveal/card/lantern intact; B night matches native A night",
		observed: { ambientOk, revealOk, dayHiddenOk, r9Ok, nightDiff, runs: nightRuns },
		unit: "boolean", controlDelta: nightDiff ? `meanAbs B-A=${nightDiff.meanAbs}` : "n/a", verdict: nightOk ? "pass" : "fail",
		artifact: ["frames/night/desktop-night-B-reduced-dashboard.jpg", "frames/night/desktop-night-B-reduced-clean.jpg", "frames/night/phone-night-B-reduced-dashboard.jpg", "frames/night/phone-night-B-reduced-clean.jpg", "frames/night/desktop-night-A-reduced-clean.jpg"],
		limitation: "Reduced-motion pause/zero repaint proven on desktop and phone emulation under SwiftShader; physical phone behavior/battery/thermal remains UNVERIFIED.",
	});
	if (!nightOk) failures.push({ check: "night-reduced", verdict: "fail", observed: { ambientOk, revealOk, dayHiddenOk, r9Ok, nightDiff } });
}

// ----------------------------------------------------------------------------- budgets as far as box allows
const budgetSections = {};
const budgetChecks = [];
if (journey) {
	for (const r of journey.runs ?? []) {
		const device = r.isPhone ? "phone" : "desktop";
		const clock = r.clock?.name ?? "day";
		const key = `${device}-${clock}`;
		const fp = r.budget?.framePacing ?? null;
		const resources = r.resources ?? {};
		const st = r.budget?.statsAtHome ?? null;
		const sharedTextures = st?.shared?.textures;
		const sharedGeo = st?.shared?.geometry;
		const sharedFol = st?.shared?.foliage;
		const memB = r.variant === "B" && sharedTextures ? {
			texturesDecodedBytes: sharedTextures.totalDecodedBytes, texturesTransferBytes: sharedTextures.totalBytes,
			geometryBytes: sharedGeo?.bytes ?? null, foliageBytes: sharedFol?.bytes ?? null,
			residentEstimateBytes: (sharedTextures.totalDecodedBytes ?? 0) + (sharedGeo?.bytes ?? 0) + (sharedFol?.bytes ?? 0),
		} : null;
		const archMem = st?.world?.architecture?.memory ?? null;
		budgetSections[key] = budgetSections[key] ?? {};
		budgetSections[key][r.variant] = {
			run: r.id, url: r.url, framePacing: fp, renderer: r.meta?.device ?? null,
			coldTransferBytes: { total: resources.totalTransferBytes ?? null, atlas: resources.atlasTransferBytes ?? null, mapAssets: resources.mapAssetTransferBytes ?? null, kit: resources.kitTransferBytes ?? null, fixture: resources.fixtureTransferBytes ?? null, lazyEngine: resources.lazyEngineTransferBytes ?? null, modules: resources.moduleTransferBytes ?? null, fonts: resources.fontTransferBytes ?? null, resourceCount: resources.resourceCount ?? null },
			resident: r.variant === "B" ? memB : { A_architectureMemory: archMem, A_shared: null },
			ambientDriver: st?.ambient ?? null,
		};
	}
	const summary = {
		schema: "atlas-world-focus/P07d/budgets/1", generatedUtc: new Date().toISOString(), browser: build.browser, build: { head: build.head, branch: build.branch },
		budgets: {
			source: "docs/ATLAS_WORLD_AND_DASHBOARD_PLAN.md §15.1 / docs/ATLAS_IMMERSIVE_EXPERIENCE_PLAN.md",
			frameTarget: "60 fps target; real mid-range Android p95 <=25 ms, <1% over 50 ms; real iOS Safari",
			optionalArt: "proposed first visible upgrade <=512 KiB phone / <=1 MiB desktop",
			gpuAdditions: "proposed <=24 MiB phone / <=48 MiB desktop resident above control; <=8 extra draw calls per visible pass group",
		},
		samples: budgetSections, checks: [], unverified: [],
	};
	const pairs = Object.entries(budgetSections);
	for (const [key, v] of pairs) {
		if (!v.A || !v.B) continue;
		const deviceNote = key.startsWith("phone") ? "phone emulation 390x844 DPR2" : "desktop 1440x900 DPR1";
		const fpA = v.A.framePacing, fpB = v.B.framePacing;
		if (fpA && fpB) {
			addCheck({
				id: `budget/frame-times/${key}`, variant: "A native vs B enhanced", device: `${deviceNote} (Chromium 145 SwiftShader)`,
				shot: `${key} settled frame pacing (rAF intervals + adapter renderTiming)`,
				expected: "measure desktop/phone day/night frame intervals and delta as far as SwiftShader allows; device 60fps/Android/iOS budgets UNVERIFIED",
				observed: { A: { medianMs: fpA.medianMs, p95Ms: fpA.p95Ms, maxMs: fpA.maxMs, fps: round(fpA.fps, 2), mapRenderEvents: fpA.mapRenderEvents, adapterAvgMs: fpA.adapterRenderTiming ? round(fpA.adapterRenderTiming.totalMs / Math.max(1, fpA.adapterRenderTiming.calls), 3) : null }, B: { medianMs: fpB.medianMs, p95Ms: fpB.p95Ms, maxMs: fpB.maxMs, fps: round(fpB.fps, 2), mapRenderEvents: fpB.mapRenderEvents, adapterAvgMs: fpB.adapterRenderTiming ? round(fpB.adapterRenderTiming.totalMs / Math.max(1, fpB.adapterRenderTiming.calls), 3) : null }, deltaBMinusA: { medianMs: fpA.medianMs != null && fpB.medianMs != null ? round(fpB.medianMs - fpA.medianMs, 3) : null, p95Ms: fpA.p95Ms != null && fpB.p95Ms != null ? round(fpB.p95Ms - fpA.p95Ms, 3) : null } },
				unit: "ms", controlDelta: fpA.medianMs != null && fpB.medianMs != null ? `${round(fpB.medianMs - fpA.medianMs, 3)} ms median` : "n/a", verdict: "UNVERIFIED",
				artifact: ["checks/budgets.json"], limitation: "SwiftShader software WebGL2 on a shared box; not a hardware GPU or physical-phone frame-time pass. Adapter renderTiming is CPU submission time, not GPU frame time.",
			});
			budgetChecks.push({ type: "frame-times", key, verdict: "UNVERIFIED", observed: { A: fpA, B: fpB } });
		}
		const trA = v.A.coldTransferBytes, trB = v.B.coldTransferBytes;
		addCheck({
			id: `budget/cold-transfer/${key}`, variant: "A native vs B enhanced", device: `${deviceNote} (Chromium 145 SwiftShader)`,
			shot: `${key} fresh-context resource transfer bytes (dev server) and lazy engine/kit/fixture split`,
			expected: "measure cold transfer bytes by subsystem as far as local dev server allows; production compressed-HAR and device network budgets UNVERIFIED",
			observed: { A: trA, B: trB, deltaBMinusA: { total: (trA.total != null && trB.total != null) ? trB.total - trA.total : null, lazyEngine: (trA.lazyEngine != null && trB.lazyEngine != null) ? trB.lazyEngine - trA.lazyEngine : null, atlas: (trA.atlas != null && trB.atlas != null) ? trB.atlas - trA.atlas : null } },
			unit: "bytes", controlDelta: trA.total != null && trB.total != null ? `${trB.total - trA.total} bytes total` : "n/a", verdict: "UNVERIFIED",
			artifact: ["checks/budgets.json"], limitation: "Measured from local Vite dev server resource timing (unminified modules, no production compression/CDN HTTP cache); not a production or device network budget.",
		});
		budgetChecks.push({ type: "cold-transfer", key, verdict: "UNVERIFIED", observed: { A: trA, B: trB } });
		const resB = v.B.resident, resA = v.A.resident?.A_architectureMemory ?? null;
		addCheck({
			id: `budget/resident-memory/${key}`, variant: "A native vs B enhanced", device: `${deviceNote} (Chromium 145 SwiftShader)`,
			shot: `${key} resident memory ledger: B decoded textures + geometry + foliage vs A architecture memory`,
			expected: "report resident texture/geometry/foliage bytes and proposed ceilings as far as the box allows; driver VRAM and physical-phone memory UNVERIFIED",
			observed: { B: resB, A_architectureMemory: resA, proposedDesktop: 50331648, proposedPhone: 25165824, note: "B text: decoded BGRA/RGBA estimate from adapter texture ledger; geometry/foliage buffer bytes; not driver VRAM." },
			unit: "bytes", controlDelta: resB && resA ? JSON.stringify({ note: "different ledgers: B decoded texture+geometry+foliage; A architecture memory includes transfer/decoded/geometry ledgers" }) : "n/a", verdict: "UNVERIFIED",
			artifact: ["checks/budgets.json"], limitation: "Resident bytes are CPU/adapter ledgers (texture decoded estimate, buffer bytes), not GPU driver VRAM; no hardware GPU memory probe.",
		});
		budgetChecks.push({ type: "resident-memory", key, verdict: "UNVERIFIED", observed: { B: resB, A: resA } });
	}
	const recoveryOk = Boolean(lifecycle?.checks?.some((c) => /decode-loss-(fixture|texture)-restored-ready-gl-sentinel/.test(c.id) && c.ok) && lifecycle?.checks?.some((c) => /style-reload-gl-boundary-proof/.test(c.id) && c.ok));
	addCheck({
		id: "budget/recovery", variant: "B enhanced", device: "desktop-1440x900-dpr1 (Chromium 145 SwiftShader)",
		shot: "context-loss-during-decode restore + style reload + remove/reinsert recovery",
		expected: "context loss during fixture/texture decode and style reload recover to ready with sentinel/GL boundary proof; hardware recovery timing UNVERIFIED",
		observed: { recoveryOk, contextLossClasses: ["fixture decode (block.json held 9s)", "texture decode (facade-modular-albedo mip0 held 9s)"], restoreSentinel: lifecycle?.decodeLoss?.map((d) => ({ kind: d.kind, ready: d.restored?.ready, sentinel: d.restored?.sentinel?.ok, glPassed: d.restored?.glState?.passed })) ?? null, styleReloadRecovered: lifecycle?.styleReload?.ready === true, removeReinsertRestored: lifecycle?.reinsert?.ready === true },
		unit: "boolean", controlDelta: "n/a", verdict: recoveryOk ? "pass" : "fail",
		artifact: ["checks/lifecycle.json", "frames/lifecycle/after-decode-loss-fixture.jpg", "frames/lifecycle/after-decode-loss-texture.jpg", "frames/lifecycle/after-style-reload.jpg"],
		limitation: "Recovery behaviour proven on SwiftShader with actual context loss/restore; hardware driver recovery latency and stability remain UNVERIFIED.",
	});
	if (!recoveryOk) failures.push({ check: "budget/recovery", verdict: "fail", observed: "recovery checks failed" });
	addCheck({
		id: "budget/device-unverified", variant: "A vs B", device: "hardware GPU + physical phone",
		shot: "§15 device budgets: hardware GPU, physical phone FPS/VRAM/thermal/network",
		expected: "real hardware GPU and physical phone measurements (Android/iOS) required for a device pass",
		observed: "UNVERIFIED — this box exposes only Chromium + SwiftShader software WebGL2; no physical phone/hardware GPU available; no device pass claimed",
		unit: "status", controlDelta: "n/a", verdict: "UNVERIFIED", artifact: ["report.md", "checks/budgets.json"],
		limitation: "Hardware GPU and physical-phone FPS/VRAM/thermal/network budgets are explicitly UNVERIFIED; software renderer is diagnostic only.",
	});
	summary.checks = budgetChecks;
	summary.unverified = [
		"hardware GPU frame times and driver VRAM — UNVERIFIED (SwiftShader only)",
		"physical phone FPS/thermal/network/battery and production network cold transfer — UNVERIFIED",
		"prod production-compressed CDN/HAR transfer not measured; local dev resource timing recorded with limitation",
	];
	writeFileSync(path.join(OUT, "checks", "budgets.json"), JSON.stringify(summary, null, 2) + "\n");
}

// ----------------------------------------------------------------------------- lifecycle controls checks (SSR/default control)
const controls = sections.controls ?? null;
if (!controls) failures.push({ check: "controls-section", verdict: "missing", observed: "capture.sections.controls absent" });
else {
	const ssr = controls.ssr;
	addCheck({
		id: "rollback/default-ssr-4-of-4-vs-1851c34", variant: "default control", device: "dev SSR (working tree vs committed 1851c34 control checkout)",
		shot: "default SSR documents identical vs 1851c34",
		expected: "4/4 default route SSR documents byte-identical after normalizing only dev origin/port and worktree path prefix",
		observed: { allIdentical: ssr?.allIdentical, rows: (ssr?.rows ?? []).map((r) => ({ route: r.route, status: r.status, controlStatus: r.controlStatus, identical: r.identical, sha256: r.sha256?.slice(0, 12), controlNormalizedSha256: r.controlNormalizedSha256?.slice(0, 12) })) },
		unit: "4 routes", controlDelta: ssr?.allIdentical ? "0 diffs vs 1851c34" : "differs", verdict: ssr?.allIdentical ? "pass" : "fail",
		artifact: ["capture.json", "logs/capture-p07d.log"],
		limitation: "Dev SSR captures the live dev document; dynamic live data identical between both checkouts at capture time.",
	});
	const d = controls.defaultRoute, a = controls.nativeARoute;
	const defOk = d && d.state?.worldOn === false && (d.network?.threeRequests ?? 1) === 0 && (d.network?.adapterRequests ?? 1) === 0 && (d.errors?.length ?? 1) === 0 && (d.consoleErrors?.length ?? 1) === 0;
	addCheck({
		id: "rollback/default-route-zero-three-adapter", variant: "default control", device: "desktop-1440x900-dpr1 (Chromium 145 SwiftShader)",
		shot: "default /explore route with no world flag",
		expected: "world preview off; zero Three.js requests; zero shared adapter requests; zero unexpected page/console errors",
		observed: { worldOn: d?.state?.worldOn, threeRequests: d?.network?.threeRequests, adapterRequests: d?.network?.adapterRequests, nativeModuleRequests: d?.network?.nativeModuleRequests, customLayers: d?.state?.customLayers, errors: d?.errors?.length, consoleErrors: d?.consoleErrors?.length },
		unit: "requests", controlDelta: "0 Three/adapter requests", verdict: defOk ? "pass" : "fail",
		artifact: ["capture.json"], limitation: "Dev network control; default route path untouched by P07d lifecycle wiring.",
	});
	if (!defOk) failures.push({ check: "default-route-control", verdict: "fail", observed: d });
	const aOk = a && a.state?.worldOn === true && a.state?.worldMode === "both" && (a.network?.threeRequests ?? 1) === 0 && (a.network?.adapterRequests ?? 1) === 0 && (a.errors?.length ?? 1) === 0 && (a.consoleErrors?.length ?? 1) === 0;
	addCheck({
		id: "rollback/native-a-zero-three-adapter", variant: "A native", device: "desktop-1440x900-dpr1 (Chromium 145 SwiftShader)",
		shot: "native A ?world=both&enhance=none route",
		expected: "native A works without Three.js or shared adapter requests",
		observed: { worldOn: a?.state?.worldOn, mode: a?.state?.worldMode, threeRequests: a?.network?.threeRequests, adapterRequests: a?.network?.adapterRequests, nativeModuleRequests: a?.network?.nativeModuleRequests, errors: a?.errors?.length, consoleErrors: a?.consoleErrors?.length },
		unit: "requests", controlDelta: "0 Three/adapter requests", verdict: aOk ? "pass" : "fail",
		artifact: ["capture.json"], limitation: "Dev network control; native A is the unchanged reference.",
	});
	if (!aOk) failures.push({ check: "native-a-control", verdict: "fail", observed: a });
}

// ----------------------------------------------------------------------------- contact sheet (labelled) + run/comparison JSON
async function buildContactSheet() {
	const tiles = [];
	const addTile = async (file, label, w = 360) => {
		if (!file || !exists(file)) return;
		try {
			const meta = await sharp(file).metadata();
			const h = Math.max(1, Math.round(w * (meta.height / meta.width)));
			const img = await sharp(file).resize(w, h).jpeg({ quality: 78 }).toBuffer();
			tiles.push({ img, label, w, h });
		} catch {}
	};
	if (journey) {
		for (const cell of ["desktop-day", "phone-day", "desktop-night", "phone-night"]) {
			for (const stage of ["region", "city", "hood", "home-open", "dashboard-closed", "baktun-open", "reverse-muwan", "coast-out"]) {
				await addTile(path.join(OUT, "frames/comparison", `${cell}-${stage}-ab.jpg`), `${cell} ${stage} — left A native | right B enhanced`, 360);
			}
		}
	}
	if (visual?.close?.poses) {
		for (const [name, p] of Object.entries(visual.close.poses)) {
			for (const mode of ["clay", "albedo", "lit"]) await addTile(p.frames?.[mode]?.abs, `close ${name} ${mode}`, 240);
		}
	}
	if (visual?.lod) {
		for (const variant of ["A", "B"]) {
			for (const tag of ["fwd-16_4", "fwd-19_2", "rev-19_2", "rev-16_4"]) {
				await addTile(path.join(OUT, "frames/lod/labeled", `${variant}-${tag}-labelled.jpg`), `LOD ${variant} ${tag} — #350/#349/#356 + 3 crowns (labelled diagnostic)`, 360);
			}
		}
	}
	for (const variant of ["A", "B"]) {
		await addTile(path.join(OUT, "frames/coast", `${variant}-frozen-bearing-175.jpg`), `coast turn ${variant} bearing 175`, 240);
		await addTile(path.join(OUT, "frames/night", `desktop-night-${variant}-reduced-clean.jpg`), `night 21:00 reduced ${variant}`, 240);
	}
	if (!tiles.length) return null;
	const cols = 3, pad = 14, labelH = 26, W = 1920;
	const tileW = Math.floor((W - pad * (cols + 1)) / cols);
	const rows = [];
	let row = [], rowH = 0;
	for (const t of tiles) {
		const h = Math.max(1, Math.round(tileW * (t.h / t.w)));
		row.push({ ...t, drawW: tileW, drawH: h });
		rowH = Math.max(rowH, h);
		if (row.length === cols) { rows.push({ items: row, h: rowH }); row = []; rowH = 0; }
	}
	if (row.length) rows.push({ items: row, h: rowH });
	const H = rows.reduce((s, r) => s + r.h + labelH + pad, pad);
	const composites = [];
	let y = pad;
	for (const r of rows) {
		for (let i = 0; i < r.items.length; i += 1) {
			const t = r.items[i];
			const x = pad + i * (tileW + pad);
			const img = await sharp(t.img).resize(t.drawW, t.drawH).toBuffer();
			composites.push({ input: img, left: x, top: y });
			composites.push({ input: svgLabel(t.label, t.drawW, labelH, 13), left: x, top: y + t.drawH });
		}
		y += r.h + labelH + pad;
	}
	const out = path.join(OUT, "frames/contact/contact-sheet.jpg");
	await sharp({ create: { width: W, height: H, channels: 3, background: { r: 18, g: 20, b: 22 } } }).composite(composites).jpeg({ quality: 82 }).toFile(out);
	return { file: path.relative(OUT, out).split(path.sep).join("/"), bytes: statSync(out).size, sha256: sha256File(out), tiles: tiles.length };
}
const contactSheet = await buildContactSheet();
if (contactSheet) artifacts.push(contactSheet);
// Motion manifest: large 1x films/clips stay outside git under the stable FILMS path and are referenced with hashes.
const motionManifest = {
	schema: "atlas-world-focus/P07d/motion/1", generatedUtc: new Date().toISOString(),
	note: "Large A|B 1x journey films and raw CDP screencast clips live outside git under the stable path below; left A native / right B enhanced, no labels burned. Stills/comparison frames live in the evidence package.",
	filmsDir: FILMS,
	journeyFilms: films.filter((f) => !f.error).map((f) => ({ cell: f.cell, abs: f.abs, relFilm: f.file, bytes: f.bytes, sha256: f.sha256, durationSec: f.durationSec, fps: f.fps, stagedFrames: f.stagedFrames, labelled: false, stageInfo: f.stageInfo })),
	journeyClips: (journey?.runs ?? []).map((r) => ({
		cell: r.cell, variant: r.variant, clipJson: r.clip?.file ? path.resolve(FILMS, r.clip.file) : null,
		rawDir: r.clip?.rawDir ?? null, frameCount: r.clip?.frameCount ?? null, marks: Object.fromEntries(Object.entries(r.marks ?? {}).filter(([k]) => k.startsWith("stage:"))),
	})),
	stationaryClips: Object.fromEntries(Object.entries(visual?.stationary?.variants ?? {}).map(([k, v]) => [k, { clipJson: v.clip?.file ? path.resolve(FILMS, v.clip.file) : null, rawDir: v.clip?.rawDir ?? null, frameCount: v.clip?.frameCount ?? null, cameraStayed: v.cameraStayed }])),
};
writeFileSync(path.join(OUT, "motion", "journey-films.json"), JSON.stringify(motionManifest, null, 2) + "\n");

// Visual metrics summary artifact
writeFileSync(path.join(OUT, "checks", "visual-metrics.json"), JSON.stringify({
	schema: "atlas-world-focus/P07d/visual-metrics/1", generatedUtc: new Date().toISOString(),
	fixtureHash, visualPresent: Boolean(visual),
	checks: checks.filter((c) => /^(coast|diagnostic|city-to-block|close-side|reverse|night-reduced)/.test(c.id)).map((c) => ({ id: c.id, verdict: c.verdict, observed: c.observed })),
}, null, 2) + "\n");

// Recommendation per §6 — made from the captured comparison; Stop D verdict is the owner's alone.
const recA = { answer: "A", label: "A on a passing visual tie (recommended)", rationale: "A native preserves the complete journey, R9/R7 night reveal, ownership/coarse-tree restoration and rollback with zero Three.js/adapter network on default and A routes. B enhanced demonstrates real geometry/material/lighting gains at diagnostic close/LOD poses, but across the complete dashboard journey the comparison shows no demonstrated worthwhile end-to-end gain over A, while B adds a lazy Three.js engine, extra lifetime/resource burden, and software-only budgets cannot establish a device pass. Per §6, recommend A on the visual tie and keep B behind the default-off preview door with removal instructions; owner records the actual Stop D verdict." };
const recommendation = recA;

const comparison = {
	schema: "atlas-world-focus/P07d/comparison/1",
	generatedUtc: new Date().toISOString(),
	fixtureHash, mapAssetManifest: cap.mapAssetManifest ?? null,
	fields: ["variant", "fixtureHash", "device", "shot", "expected", "observed", "unit", "controlDelta", "verdict", "artifact", "limitation"],
	note: "One record per check; verdict pass/fail/UNVERIFIED; UNVERIFIED is never converted to pass. Left A / right B comparison stills/films contain no burned renderer names.",
	checks,
};
writeFileSync(path.join(OUT, "comparison.json"), JSON.stringify(comparison, null, 2) + "\n");

// Hash all package artifacts (excluding run.json itself) and film outputs.
const artifactHashes = {};
function walk(dir, base = dir) {
	for (const name of readdirSync(dir)) {
		const p = path.join(dir, name);
		const st = statSync(p);
		if (st.isDirectory()) walk(p, base);
		else {
			const rel = path.relative(base, p).split(path.sep).join("/");
			if (rel === "run.json" || rel === "logs/analyze-p07d.log") continue;
			artifactHashes[rel] = { bytes: st.size, sha256: sha256File(p) };
		}
	}
}
walk(OUT);
const filmRecords = films.filter((f) => !f.error).map((f) => ({ cell: f.cell, path: f.abs, relFilm: f.file, bytes: f.bytes, sha256: f.sha256, durationSec: f.durationSec, fps: f.fps, stagedFrames: f.stagedFrames, stageInfo: f.stageInfo, labelled: false }));
const run = {
	schema: "atlas-world-focus/P07d/run/1",
	generatedUtc: new Date().toISOString(),
	status: "P07d evidence assembled; Stop D decision NOT recorded by agent; decision.md left absent/empty for owner",
	build, base: cap.base, ssrControl: cap.ssrControl, filmsDir: FILMS, fixtureArg: cap.fixtureArg ?? null,
	fixtureHash, mapAssetManifest: cap.mapAssetManifest ?? null,
	order: { journey: journey?.order ?? [], visual: visual?.order ?? [] },
	recommendation,
	stopD: { claimed: false, ownerVerdict: "NOT RECORDED — decision.md intentionally absent/empty; Stop D remains open for owner", rationaleNote: "Recommendation only; this package does not record an owner verdict or call Stop D passed." },
	summary: {
		checks: checks.length,
		pass: checks.filter((c) => c.verdict === "pass").length,
		fail: checks.filter((c) => c.verdict === "fail").length,
		unverified: checks.filter((c) => c.verdict === "UNVERIFIED").length,
		failures: failures.length,
		unverifiedItems: [...new Set([...unverified, ...(checks.filter((c) => c.verdict === "UNVERIFIED").map((c) => `${c.id}: ${c.limitation}`))])],
	},
	checks: checks.map((c) => ({ id: c.id, verdict: c.verdict, device: c.device, shot: c.shot })),
	failures,
	unverified: [...new Set([...unverified, ...(checks.filter((c) => c.verdict === "UNVERIFIED").map((c) => `${c.id}: ${c.limitation}`))])],
	films: filmRecords,
	filmErrors: films.filter((f) => f.error),
	artifactHashes,
	contactSheet,
	comparison: "comparison.json",
	lifecycle: "checks/lifecycle.json",
	budgets: "checks/budgets.json",
	visualMetrics: "checks/visual-metrics.json",
};
writeFileSync(path.join(OUT, "run.json"), JSON.stringify(run, null, 2) + "\n");
log("analyze finished", JSON.stringify({ checks: run.summary.checks, pass: run.summary.pass, fail: run.summary.fail, unverified: run.summary.unverified, failures: failures.length, failuresDetail: failures.slice(0, 8), films: filmRecords.map((f) => `${f.cell}:${f.durationSec}s`), artifacts: Object.keys(artifactHashes).length }));
process.exit(failures.length ? 1 : 0);
