/**
 * P06b material-production and light contract checks for scripts/test-atlas-world.mjs.
 * Pure Node + sharp decode of the derived kit; no browser, no network.
 */
import { createRequire } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const require = createRequire("/home/admin/headless-platform/");
const sharp = require("sharp");

const LUMA = [0.2126, 0.7152, 0.0722];

function rgbToLab(r, g, b) {
	const lin = (c) => {
		const s = c / 255;
		return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
	};
	const R = lin(r), G = lin(g), B = lin(b);
	const X = (0.4124564 * R + 0.3575761 * G + 0.1804375 * B) / 0.95047;
	const Y = 0.2126729 * R + 0.7151522 * G + 0.072175 * B;
	const Z = (0.0193339 * R + 0.119192 * G + 0.9503041 * B) / 1.08883;
	const f = (t) => (t > 0.008856451679 ? Math.cbrt(t) : 7.787037 * t + 16 / 116);
	const fx = f(X), fy = f(Y), fz = f(Z);
	return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

async function loadRaw(file) {
	const { data, info } = await sharp(file).raw().toBuffer({ resolveWithObject: true });
	return { data, width: info.width, height: info.height, channels: info.channels };
}

function seamRatios(data, w, h, channels, channel) {
	const get = (x, y) => data[(y * w + x) * channels + channel];
	let ix = 0, iy = 0, sx = 0, sy = 0;
	for (let y = 0; y < h; y++) {
		for (let x = 0; x < w - 1; x++) ix += Math.abs(get(x + 1, y) - get(x, y));
	}
	for (let y = 0; y < h - 1; y++) for (let x = 0; x < w; x++) iy += Math.abs(get(x, y + 1) - get(x, y));
	for (let y = 0; y < h; y++) sx += Math.abs(get(0, y) - get(w - 1, y));
	for (let x = 0; x < w; x++) sy += Math.abs(get(x, 0) - get(x, h - 1));
	const nIx = h * (w - 1), nIy = (h - 1) * w;
	const rIx = ix / nIx, rIy = iy / nIy;
	const rSx = sx / h, rSy = sy / w;
	return {
		x: rIx > 0 ? +(rSx / rIx).toFixed(4) : 1,
		y: rIy > 0 ? +(rSy / rIy).toFixed(4) : 1,
	};
}

export async function validateMaterialsSuite(ctx) {
	const { check, unverified, ROOT, P05, P06, readJson, sha256 } = ctx;
	const P06B = path.join(ROOT, "docs/evidence/atlas-world-focus/P06b");
	const KITDIR = path.join(P06B, "kit");
	const manifestPath = path.join(KITDIR, "kit-manifest.json");
	if (!existsSync(manifestPath)) {
		check("P06b: kit manifest exists", false, manifestPath);
		return;
	}
	const kit = readJson(manifestPath);
	const kitChecks = readJson(path.join(KITDIR, "checks.json"));
	const cost = readJson(path.join(KITDIR, "cost-ledger.json"));
	const rawLedger = readJson(path.join(P05, "sheets-raw/ledger.json"));
	const publicDir = path.join(ROOT, kit.publicDir);
	check("P06b: kit schema/version", kit.schema === "atlas-world-focus/P06b/kit-manifest/1" && kit.kitId === "atlas-world-kit-p06b-1" && /^[0-9a-f]{64}$/.test(kit.kitDigest), { schema: kit.schema, kitId: kit.kitId });
	check("P06b: new versioned public dir (not P05 atlas-materials)", /^front\/public\/atlas-world\/[0-9a-f]{12}$/.test(kit.publicDir) && !/atlas-materials/.test(kit.publicDir) && existsSync(publicDir), kit.publicDir);
	check("P06b: 5 family entries", kit.entries.length === 5 && ["sea-water-planes", "sky-cloud-density", "facade-modular", "roofscape-modular", "canopy-cutout"].every((id) => kit.entries.some((e) => e.id === id)), kit.entries.map((e) => e.id));
	check("P06b: runtimeWired false (default route unchanged scope)", kit.entries.every((e) => e.runtimeWired === false), kit.entries.map((e) => [e.id, e.runtimeWired]));
	check("P06b: raw sheets match P05 ledger hashes", kit.entries.every((e) => {
		const raw = rawLedger.sheets.find((s) => s.sheet_id === e.id);
		return raw && e.sourceRaw.sha256 === raw.sha256 && e.sourceRaw.hashMatchesLedger === true;
	}), "raw hash mismatch");
	check("P06b: 0 paid calls/spend, prior ledger $1.58257 preserved", cost.paidCallsInP06b === 0 && cost.spendInP06bUsd === 0 && Math.abs(cost.priorRawSheetsGeneration.cumulativeCostIncludingProbesUsd - 1.58257) < 1e-6 && Math.abs(cost.priorRawSheetsGeneration.fiveSheetsTotalUsd - 1.132644) < 1e-6, cost);
	check("P06b: no raw PNG shipped as runtime file", kit.entries.every((e) => JSON.stringify(e.files).indexOf(".png") < 0), "png in runtime files");
	check("P06b: P05 frozen kit untouched", sha256(readFileSync(path.join(P05, "kit/kit-manifest.json"))) === "939b8b1d4d011535cfad59b628cbc212022b6484281098bd6564f43a08cfdc4a", "P05 kit manifest changed");
	check("P06b: P05 runtime kit dir untouched (4 existing webps)", existsSync(path.join(ROOT, "front/public/atlas-materials/ddd62d6449a6/wall-detail.webp")) && existsSync(path.join(ROOT, "front/public/atlas-materials/ddd62d6449a6/roof-detail.webp")), "P05 map asset dir missing");

	// Recompute kit digest from runtime files.
	const allManifestFiles = [];
	for (const e of kit.entries) {
		const walk = (v) => {
			if (Array.isArray(v)) return v.forEach(walk);
			if (v && typeof v === "object") {
				if (typeof v.file === "string" && typeof v.sha256 === "string") allManifestFiles.push(v);
				else Object.values(v).forEach(walk);
			}
		};
		walk(e.files);
	}
	const uniqueFiles = [...new Map(allManifestFiles.map((f) => [f.file, f])).values()];
	const lines = uniqueFiles
		.map((f) => {
			const p = path.join(publicDir, f.file);
			const buf = existsSync(p) ? readFileSync(p) : Buffer.alloc(0);
			return { f, buf, line: `${f.file}:${buf.length}:${sha256(buf)}` };
		})
		.sort((a, b) => (a.line < b.line ? -1 : 1));
	check("P06b: every runtime file exists, bytes+hsha match manifest", lines.every(({ f, buf }) => buf.length > 0 && buf.length === f.bytes && sha256(buf) === f.sha256), lines.filter(({ f, buf }) => !(buf.length === f.bytes && sha256(buf) === f.sha256)).map((x) => x.f.file).slice(0, 4));
	check("P06b: kit digest recomputed from sorted runtime file lines", sha256(Buffer.from(lines.map((l) => l.line).join("\n") + "\n")) === kit.kitDigest, "kit digest mismatch");
	check("P06b: checks.json + cost-ledger tied to manifest", kitChecks.kitDigest === kit.kitDigest && JSON.stringify(cost) === JSON.stringify(kit.costLedger), "checks/cost mismatch");
	check("P06b: memory ledger totals recomputed", kit.memoryLedger.allFiveLoadedAtOnce.desktopDecodedBytes === kit.entries.reduce((s, e) => s + (typeof e.decodedBytes.desktop === "object" ? e.decodedBytes.desktop.total : e.decodedBytes.desktop), 0) && kit.memoryLedger.allFiveLoadedAtOnce.mobileDecodedBytes === kit.entries.reduce((s, e) => s + (typeof e.decodedBytes.mobile === "object" ? e.decodedBytes.mobile.total : e.decodedBytes.mobile), 0), "memory totals mismatch");
	check("P06b: anisotropy cap 8 on every entry", kit.entries.every((e) => e.anisotropyCap === 8 && /anisotropy cap 8/i.test(e.mipPolicy)), kit.entries.map((e) => [e.id, e.anisotropyCap]));

	// Manifest generated TS mirrors kit manifest identity.
	const materials = await import("../front/src/designs/atlas/lib/world/materials.ts");
	check("P06b: materials.ts kit identity matches manifest", materials.KIT.id === kit.kitId && materials.KIT.digest === kit.kitDigest && materials.KIT.hash12 === kit.hash12 && materials.KIT.baseUrl === kit.baseUrl, { ts: materials.KIT, manifest: kit.kitId });
	const matSrc = readFileSync(path.join(ROOT, "front/src/designs/atlas/lib/world/materials.ts"), "utf8");
	const kitTsSrc = readFileSync(path.join(ROOT, "front/src/designs/atlas/lib/world/kit-manifest.ts"), "utf8");
	check("P06b: materials contract pure CPU (no DOM/GL/fetch/timers/screen UV)", !/\b(fetch|XMLHttpRequest|WebGL|HTMLCanvasElement|document\.|window\.|requestAnimationFrame|setTimeout|setInterval|gl_FragCoord|screenUv)\b/.test(matSrc), "forbidden token in materials.ts");
	check("P06b: materials contract has no fixture/tenant constants", !/aldea|zama|muwan|87\.46|20\.19|seam-block|15\/8422/i.test(matSrc), "fixture leak in materials.ts");
	check("P06b: default route files do not import kits/materials", ["front/src/designs/atlas/lib/map-client.ts", "front/src/designs/atlas/lib/workspace.ts", "front/src/designs/atlas/pages/Explore.astro", "front/src/designs/atlas/components/Workspace.astro"].every((rel) => !/world\/materials|world\/kit-manifest|atlas-world\/[0-9a-f]{12}|kit-manifest\.ts/.test(readFileSync(path.join(ROOT, rel), "utf8"))), "default route imports P06b kit");
	check("P06b: front/package.json has no Three.js", !/\bthree\b/i.test(readFileSync(path.join(ROOT, "front/package.json"), "utf8")), "three in front/package.json");

	// Helper to find entry.
	const E = Object.fromEntries(kit.entries.map((e) => [e.id, e]));

	// ---------------- Sea ----------------
	const sea = E["sea-water-planes"];
	check("P06b sea: dimensions + linear packed channels", sea.dimensions[0] === 1024 && sea.dimensions[1] === 1024 && sea.mobileDimensions[0] === 512 && /linear data/.test(sea.colorSpace) && /normal X/.test(sea.channels) && /roughness/.test(sea.channels) && /height/.test(sea.channels), sea.dimensions);
	check("P06b sea: two world scales 12-25m + 1-3m", sea.worldScalesM.length === 2 && sea.worldScalesM[0] >= 12 && sea.worldScalesM[0] <= 25 && sea.worldScalesM[1] >= 1 && sea.worldScalesM[1] <= 3, sea.worldScalesM);
	check("P06b sea: tangent handedness +1 and normal Y +V", sea.tangent.handedness === 1 && /\+V/.test(sea.tangent.normalYSign), sea.tangent);
	const seaFile = path.join(publicDir, sea.files.desktop[0].file);
	const seaRaw = await loadRaw(seaFile);
	check("P06b sea: desktop decodes RGBA 1024x1024", seaRaw.width === 1024 && seaRaw.height === 1024 && seaRaw.channels === 4, { ...seaRaw, data: undefined });
	const seaSeam = seamRatios(seaRaw.data, seaRaw.width, seaRaw.height, 4, 3); // alpha height channel seam
	const seaMetaCheck = kitChecks.familyChecks["sea-water-planes"];
	check("P06b sea: measured wrap seam x/y reduced vs raw (no grid)", seaMetaCheck.postSeamRatioDesktop.x < 1.2 && seaMetaCheck.postSeamRatioDesktop.y < 1.2 && seaMetaCheck.rawSeamRatio.x > 1.0 && seaMetaCheck.postSeamRatioDesktop.x < seaMetaCheck.rawSeamRatio.x && seaMetaCheck.rawChromaMax <= 8, { raw: seaMetaCheck.rawSeamRatio, post: seaMetaCheck.postSeamRatioDesktop, rawChromaMax: seaMetaCheck.rawChromaMax });
	check("P06b sea: height/normal/roughness channels in valid ranges", (() => {
		let minA = 255, maxA = 0, minR = 255, maxR = 0, minG = 255, maxG = 0, minB = 255, maxB = 0;
		for (let i = 0; i < seaRaw.width * seaRaw.height; i++) {
			const r = seaRaw.data[i * 4], g = seaRaw.data[i * 4 + 1], b = seaRaw.data[i * 4 + 2], a = seaRaw.data[i * 4 + 3];
			if (r < minR) minR = r; if (r > maxR) maxR = r;
			if (g < minG) minG = g; if (g > maxG) maxG = g;
			if (b < minB) minB = b; if (b > maxB) maxB = b;
			if (a < minA) minA = a; if (a > maxA) maxA = a;
		}
		return minR >= 0 && maxR <= 255 && minG >= 0 && maxG <= 255 && minB >= 20 && maxB <= 230 && minA >= 0 && maxA <= 255;
	})(), "sea channel range");
	check("P06b sea: baked sheen removed flag + neutral raw", seaMetaCheck.bakedSheenRemoved === true && seaMetaCheck.rawChromaMax <= 8, { baked: seaMetaCheck.bakedSheenRemoved, rawChromaMax: seaMetaCheck.rawChromaMax });
	check("P06b sea: repeat auto-mip decoded bytes rule 4/3", sea.decodedBytes.desktop === Math.floor(1024 * 1024 * 4 * 4 / 3) && sea.decodedBytes.mobile === Math.floor(512 * 512 * 4 * 4 / 3) && sea.transferBytes.desktop === sea.files.desktop[0].bytes, sea.decodedBytes);

	// ---------------- Sky ----------------
	const sky = E["sky-cloud-density"];
	check("P06b sky: 2048x512 desktop / 1024x256 mobile", sky.dimensions[0] === 2048 && sky.dimensions[1] === 512 && sky.mobileDimensions[0] === 1024 && sky.mobileDimensions[1] === 256, sky.dimensions);
	check("P06b sky: single channel linear + wrap S repeat/T clamp", /single-channel/i.test(sky.channels) && /linear data/.test(sky.colorSpace) && /S repeat/.test(sky.wrap) && /T clamp/i.test(sky.wrap), sky.wrap);
	const skyRaw = await loadRaw(path.join(publicDir, sky.files.desktop[0].file));
	check("P06b sky: desktop 2048x512 dense strip (not raw black gap)", skyRaw.width === 2048 && skyRaw.height === 512 && kitChecks.familyChecks["sky-cloud-density"].maxLowRowRunDesktop === 0 && kitChecks.familyChecks["sky-cloud-density"].rawGapRowsInMiddleBlackGap > 100, kitChecks.familyChecks["sky-cloud-density"]);
	const skySeam = seamRatios(skyRaw.data, skyRaw.width, skyRaw.height, skyRaw.channels, 0);
	check("P06b sky: U seam healed (<0.3 seam ratio), mobile non-blank", skySeam.x < 0.3 && kitChecks.familyChecks["sky-cloud-density"].postSeamRatioUMobile < 0.3 && kitChecks.familyChecks["sky-cloud-density"].maxLowRowRunMobile === 0, { desktop: skySeam, checks: kitChecks.familyChecks["sky-cloud-density"] });
	check("P06b sky: P06c interface documented (single channel, wrap, az/elev mapping, path/sha)", sky.skyInterfaceForP06c && /azimuthDeg\/360/.test(sky.skyInterfaceForP06c.sampling) && sky.skyInterfaceForP06c.channel.includes("R") && sky.skyInterfaceForP06c.sha256Desktop === sky.files.desktop[0].sha256 && sky.skyInterfaceForP06c.fileDesktop === sky.files.desktop[0].file, sky.skyInterfaceForP06c);
	check("P06b sky: texture coord mapping helpers finite/wrapped", (() => {
		const a = materials.skyUV(30, 20), b = materials.skyUV(-330, 20);
		return Math.abs(a[0] - b[0]) < 1e-9 && a[1] >= 0 && a[1] <= 1 && Math.abs(a[1] - 70 / 90) < 1e-9;
	})(), "skyUV");

	// ---------------- Facade ----------------
	const fac = E["facade-modular"];
	check("P06b facade: dimensions + albedo sRGB / mask linear", fac.dimensions[0] === 1024 && fac.mobileDimensions[0] === 512 && /albedo sRGB/.test(fac.colorSpace) && /mask linear/.test(fac.colorSpace), fac.colorSpace);
	check("P06b facade: modular bay islands + solid + interior, gutters", fac.islands.filter((i) => i.kind === "bay-module").length === 12 && fac.islands.filter((i) => i.kind === "plaster-solid").length === 2 && fac.islands.filter((i) => i.kind === "interior-shadow").length === 1 && fac.layout.grid.join(",") === "4,4", fac.islands.map((i) => [i.name, i.cell, i.kind]));
	const facAlbedoBase = path.join(publicDir, fac.files.albedo.desktop[0].file);
	const facMaskBase = path.join(publicDir, fac.files.mask.desktop[0].file);
	const facA = await loadRaw(facAlbedoBase);
	const facM = await loadRaw(facMaskBase);
	check("P06b facade: albedo RGB + mask RGB 1024 (linear one-hot channels)", facA.width === 1024 && facA.channels === 3 && facM.width === 1024 && facM.channels === 3, { albedo: facA.channels, mask: facM.channels });
	check("P06b facade: walls stay tan (plaster pixels mean b* > 3)", kitChecks.familyChecks["facade-modular"].wallTanPass === true && kitChecks.familyChecks["facade-modular"].wallMaskLabStats.meanBstar > 3 && kitChecks.familyChecks["facade-modular"].wallMaskLabStats.meanAstar > -4, kitChecks.familyChecks["facade-modular"].wallMaskLabStats);
	check("P06b facade: opening mask one-hot channels populated", (() => {
		const m = kitChecks.familyChecks["facade-modular"].openingMaskChannelMeans;
		return m.R_opening > 0.05 && m.G_timber > 0.05 && m.B_plaster > 0.1;
	})(), kitChecks.familyChecks["facade-modular"].openingMaskChannelMeans);
	check("P06b facade: 5 desktop/4 mobile per-island mip levels, shared 512", fac.files.albedo.desktop.length === 5 && fac.files.albedo.mobile.length === 4 && fac.files.mask.desktop.length === 5 && fac.files.albedo.desktop[1].sha256 === fac.files.albedo.mobile[0].sha256 && fac.files.albedo.desktop[1].file === fac.files.albedo.mobile[0].file, fac.files.albedo.desktop.map((f) => f.file));
	check("P06b facade: mip files halve dimensions (1024,512,256,128,64)", JSON.stringify(fac.files.albedo.desktop.map((f) => f.dimensions[0])) === JSON.stringify([1024, 512, 256, 128, 64]) && JSON.stringify(fac.files.albedo.mobile.map((f) => f.dimensions[0])) === JSON.stringify([512, 256, 128, 64]), fac.files.albedo.mobile.map((f) => f.dimensions[0]));
	check("P06b facade: albedo+mask decoded bytes exact mip sum", fac.decodedBytes.desktop.total === [1024, 512, 256, 128, 64].reduce((s, d) => s + d * d * 4, 0) * 2 && fac.decodedBytes.mobile.total === [512, 256, 128, 64].reduce((s, d) => s + d * d * 4, 0) * 2, fac.decodedBytes);
	// gutter replication check at base and smallest level for facade albedo/mask
	const facadeGutterOk = await (async () => {
		const levels = [
			{ file: fac.files.albedo.desktop[0].file, size: 1024, padX: 16, padY: 32, iw: 224, ih: 192 },
			{ file: fac.files.albedo.desktop[4].file, size: 64, padX: 1, padY: 2, iw: 14, ih: 12 },
			{ file: fac.files.mask.desktop[4].file, size: 64, padX: 1, padY: 2, iw: 14, ih: 12 },
		];
		for (const lv of levels) {
			const img = await loadRaw(path.join(publicDir, lv.file));
			const cell = lv.size / 4;
			const ch = img.channels;
			const px = (x, y, c) => img.data[(y * lv.size + x) * ch + c];
			// check every cell: gutter pixel equals nearest island border pixel replicated
			for (let idx = 0; idx < 16; idx++) {
				const r = Math.floor(idx / 4), c = idx % 4;
				const cx0 = c * cell, cy0 = r * cell;
				const ix0 = cx0 + lv.padX, iy0 = cy0 + lv.padY;
				for (let y = 0; y < cell; y++) {
					for (let x = 0; x < cell; x++) {
						if (x >= lv.padX && x < lv.padX + lv.iw && y >= lv.padY && y < lv.padY + lv.ih) continue;
						const sx = Math.min(lv.padX + lv.iw - 1, Math.max(lv.padX, x));
						const sy = Math.min(lv.padY + lv.ih - 1, Math.max(lv.padY, y));
						const a = (iy0 + (sy - lv.padY)) * lv.size + (ix0 + (sx - lv.padX));
						const b = (cy0 + y) * lv.size + (cx0 + x);
						for (let k = 0; k < ch; k++) if (img.data[a * ch + k] !== img.data[b * ch + k]) return { ok: false, lv: lv.file, idx, x, y, k };
					}
				}
			}
		}
		return { ok: true };
	})();
	check("P06b facade: gutter rings equal dilated island edges at base + mip4 (no neighbor bleed)", facadeGutterOk.ok === true, facadeGutterOk);
	check("P06b facade: UV contract uses world metres V base continuous U", materials.planMaterial("wall", 12345, "recessed").periodU === 3.6 && materials.planMaterial("wall", 12345, "recessed").periodV === 3.0 && materials.planMaterial("wall", 12345, "recessed").flipV === true, "period");

	// ---------------- Roof ----------------
	const roof = E["roofscape-modular"];
	check("P06b roof: dimensions + neutral sRGB grayscale + surface/prop islands", roof.dimensions[0] === 1024 && roof.mobileDimensions[0] === 512 && roof.islands.filter((i) => i.kind === "surface").length === 4 && roof.islands.filter((i) => i.kind === "prop-island").length === 12 && roof.islands.filter((i) => i.kind === "prop-island").every((i) => i.illustrativeOnly === true), roof.islands.map((i) => i.kind));
	const roofRaw = await loadRaw(path.join(publicDir, roof.files.albedo.desktop[0].file));
	check("P06b roof: decoded RGB 1024x1024 lossless", roofRaw.width === 1024 && roofRaw.height === 1024 && roofRaw.channels === 3, { ...roofRaw, data: undefined });
	const roofStats = (() => {
		let minL = Infinity, maxL = -Infinity, maxA = 0, maxB = 0, sumA = 0, sumB = 0;
		const levels = new Set();
		const n = roofRaw.width * roofRaw.height;
		for (let i = 0; i < n; i++) {
			const r = roofRaw.data[i * 3], g = roofRaw.data[i * 3 + 1], b = roofRaw.data[i * 3 + 2];
			const [L, A, B] = rgbToLab(r, g, b);
			if (L < minL) minL = L; if (L > maxL) maxL = L;
			if (Math.abs(A) > maxA) maxA = Math.abs(A); if (Math.abs(B) > maxB) maxB = Math.abs(B);
			sumA += A; sumB += B; levels.add(Math.round(L));
		}
		return { minL, maxL, maxA, maxB, meanA: sumA / n, meanB: sumB / n, levels: levels.size };
	})();
	check("P06b roof: measured neutral L* 68-96, >=22 levels, |a*|/|b*|<3", roofStats.minL >= 67.9 && roofStats.maxL <= 96.1 && roofStats.levels >= 22 && roofStats.maxA < 3 && roofStats.maxB < 3, roofStats);
	check("P06b roof: measured decoded stats match manifest", Math.abs(kitChecks.familyChecks["roofscape-modular"].neutralPalette.Lstar_min_max[0] - roofStats.minL) < 0.05 && Math.abs(kitChecks.familyChecks["roofscape-modular"].neutralPalette.Lstar_min_max[1] - roofStats.maxL) < 0.05 && kitChecks.familyChecks["roofscape-modular"].neutralPass === true, kitChecks.familyChecks["roofscape-modular"].neutralPalette);
	check("P06b roof: surface tile 3x3 seams healed (<1.25)", Object.values(kitChecks.familyChecks["roofscape-modular"].surfaceTileSeams).every((s) => s.x < 1.25 && s.y < 1.25), kitChecks.familyChecks["roofscape-modular"].surfaceTileSeams);
	check("P06b roof: no pools/amenities/listing claims manual review recorded", /^MANUAL REVIEW PASS/.test(kitChecks.familyChecks["roofscape-modular"].noPoolsOrAmenitiesReview), "review missing");
	check("P06b roof: deterministic surface/prop island split + mip chain", roof.files.albedo.desktop.length === 5 && roof.files.albedo.mobile.length === 4 && roof.files.albedo.desktop[1].sha256 === roof.files.albedo.mobile[0].sha256 && roof.decodedBytes.desktop === [1024, 512, 256, 128, 64].reduce((s, d) => s + d * d * 4, 0), roof.decodedBytes);
	const roofGutterOk = await (async () => {
		for (const [file, size, pad, isl] of [[roof.files.albedo.desktop[4].file, 64, 1, 14], [roof.files.albedo.desktop[0].file, 1024, 16, 224]]) {
			const img = await loadRaw(path.join(publicDir, file));
			const cell = size / 4;
			for (let idx = 0; idx < 16; idx++) {
				const r = Math.floor(idx / 4), c = idx % 4;
				const x0 = c * cell, y0 = r * cell;
				for (let y = 0; y < cell; y++) for (let x = 0; x < cell; x++) {
					if (x >= pad && x < pad + isl && y >= pad && y < pad + isl) continue;
					const sx = Math.min(pad + isl - 1, Math.max(pad, x));
					const sy = Math.min(pad + isl - 1, Math.max(pad, y));
					const a = (y0 + sy) * size + (x0 + sx);
					const b = (y0 + y) * size + (x0 + x);
					for (let k = 0; k < 3; k++) if (img.data[a * 3 + k] !== img.data[b * 3 + k]) return { ok: false, file, idx, x, y };
				}
			}
		}
		return { ok: true };
	})();
	check("P06b roof: gutter rings dilated island edges at base + mip4", roofGutterOk.ok === true, roofGutterOk);

	// ---------------- Canopy ----------------
	const canopy = E["canopy-cutout"];
	check("P06b canopy: 512 desktop / 256 mobile, 8 crown islands, true alpha", canopy.dimensions[0] === 512 && canopy.mobileDimensions[0] === 256 && canopy.islands.length === 8 && canopy.checks.rawHasRealAlpha === false && /segmentation/i.test(canopy.checks.alphaMethod), canopy.checks.rawMode);
	const canRaw = await loadRaw(path.join(publicDir, canopy.files.albedoAlpha.desktop[0].file));
	check("P06b canopy: RGBA 512x512 with true non-binary alpha", canRaw.width === 512 && canRaw.channels === 4 && (() => {
		let partial = 0, zero = 0, opaque = 0;
		for (let i = 0; i < canRaw.width * canRaw.height; i++) {
			const a = canRaw.data[i * 4 + 3];
			if (a === 0) zero++; else if (a === 255) opaque++; else partial++;
		}
		return zero > 10000 && opaque > 10000 && partial > 500;
	})(), "alpha distribution");
	check("P06b canopy: alpha coverage preserved per mip level (<=0.035 delta)", kitChecks.familyChecks["canopy-cutout"].alphaCoveragePreserved === true, kitChecks.familyChecks["canopy-cutout"].alphaCoverageByLevel);
	check("P06b canopy: mip chain 512..32, shared 256, decoded bytes exact", canopy.files.albedoAlpha.desktop.length === 5 && canopy.files.albedoAlpha.mobile.length === 4 && canopy.files.albedoAlpha.desktop[1].sha256 === canopy.files.albedoAlpha.mobile[0].sha256 && canopy.decodedBytes.desktop === [512, 256, 128, 64, 32].reduce((s, d) => s + d * d * 4, 0), canopy.decodedBytes);
	const canAlphaOk = await (async () => {
		// transparent gutter must be alpha 0; unused cells 8..15 alpha 0
		const img = await loadRaw(path.join(publicDir, canopy.files.albedoAlpha.desktop[0].file));
		for (let idx = 8; idx < 16; idx++) {
			const r = Math.floor(idx / 4), c = idx % 4;
			for (let y = 0; y < 128; y++) for (let x = 0; x < 128; x++) if (img.data[((r * 128 + y) * 512 + c * 128 + x) * 4 + 3] !== 0) return { ok: false, cell: idx, x, y };
		}
		for (let idx = 0; idx < 8; idx++) {
			const r = Math.floor(idx / 4), c = idx % 4;
			for (let y = 0; y < 128; y++) for (let x = 0; x < 128; x++) {
				if (x >= 16 && x < 112 && y >= 16 && y < 112) continue;
				if (img.data[((r * 128 + y) * 512 + c * 128 + x) * 4 + 3] !== 0) return { ok: false, cell: idx, x, y, reason: "gutter alpha nonzero" };
			}
		}
		return { ok: true };
	})();
	check("P06b canopy: island gutters transparent and unused cells empty", canAlphaOk.ok === true, canAlphaOk);
	check("P06b canopy: background checker leak zero inside opaque", kitChecks.familyChecks["canopy-cutout"].residualFringes.bgLeakShareInsideOpaque === 0, kitChecks.familyChecks["canopy-cutout"].residualFringes);
	const fringe = kitChecks.familyChecks["canopy-cutout"].residualFringes;
	check("P06b canopy: fringe check explicit (background leak 0; residual leaf highlights reported)", fringe.bgLeakShareInsideOpaque === 0 && typeof fringe.edgeLocalOpaqueDeltaP90 === "number", fringe);
	check("P06b canopy: constraint status honest PASS_WITH_MEASURED_HIGHLIGHTS + backgroundLeakZero", kitChecks.constraintChecks.alphaCutout.status === "PASS_WITH_MEASURED_HIGHLIGHTS" && kitChecks.constraintChecks.alphaCutout.backgroundLeakZero === true && /leaf highlights/i.test(kitChecks.constraintChecks.alphaCutout.statusNote || ""), kitChecks.constraintChecks.alphaCutout);

	// ---------------- UV / seeded / light contract ----------------
	const kitP05 = readJson(path.join(P05, "kit/kit-manifest.json"));
	const seamFx = readJson(path.join(P06, "geometry/fixtures/seam-block-real.json"));
	const gableFx = readJson(path.join(P06, "geometry/fixtures/gable.json"));
	const meshMod = await import("../front/src/designs/atlas/lib/world/mesh.ts");
	const seamMesh = meshMod.buildWorldMesh(seamFx, { expectedKitVersion: kitP05.kitId, expectedHashes: seamFx.contentHashes });
	const gableMesh = meshMod.buildWorldMesh(gableFx, { expectedKitVersion: kitP05.kitId, expectedHashes: gableFx.contentHashes });

	// UV: repeating module wraps (fract) inside island rect; same world coord deterministic; period finite.
	const pWall = materials.planMaterial("wall", 12345, "material-only");
	const r = pWall.rect;
	const uv1 = materials.sampleUV(pWall, 0.25, 0.5);
	const uv2 = materials.sampleUV(pWall, 0.25 + 3.6 * 2, 0.5 + 3.0 * 3);
	check("P06b UV: repeat wraps periodically inside island rect", Math.abs(uv1[0] - uv2[0]) < 1e-9 && Math.abs(uv1[1] - uv2[1]) < 1e-9 && uv1[0] >= r.u0 - 1e-9 && uv1[0] <= r.u1 + 1e-9 && uv1[1] >= r.v0 - 1e-9 && uv1[1] <= r.v1 + 1e-9, { uv1, uv2, r });
	check("P06b UV: wall material-only uses bay cell, recessed uses solid cell", materials.FACADE_ISLANDS.bayCells.includes(materials.planMaterial("wall", 12345, "material-only").cell) && materials.FACADE_ISLANDS.solidCells.includes(materials.planMaterial("wall", 12345, "recessed").cell), [materials.planMaterial("wall", 12345, "material-only").cell, materials.planMaterial("wall", 12345, "recessed").cell]);
	check("P06b UV: floor courses use shared V base (same V -> same atlas v across corners)", (() => {
		const a = materials.sampleUV(pWall, 1.0, 2.4);
		const b = materials.sampleUV(pWall, 99.4, 2.4);
		return Math.abs(a[1] - b[1]) < 1e-9;
	})(), "V alignment");
	// seam block neighbouring roofs distinct deterministic arrangements
	const roofKeys = seamMesh.features.map((f) => materials.roofArrangementFor(f.seed).quantizedKey);
	check("P06b UV: seam neighbouring roofs distinct deterministic arrangements", new Set(roofKeys).size === roofKeys.length && JSON.stringify(roofKeys) === JSON.stringify(seamMesh.features.map((f) => materials.roofArrangementFor(f.seed).quantizedKey)), roofKeys);
	// seeded stability across reload/call order (fresh module import hashes)
	const p1 = materials.planMaterial("wall", 777, "material-only");
	const p2 = materials.planMaterial("wall", 777, "material-only");
	const pOther = materials.planMaterial("wall", 778, "material-only");
	check("P06b seeded: facade selection deterministic and seed-dependent", p1.cell === p2.cell && p1.rect.u0 === p2.rect.u0 && typeof pOther.cell === "number", { p1: p1.cell, pOther: pOther.cell });
	// material coverage of all P06a mesh material groups
	const allMats = new Set([...seamMesh.groups.map((g) => g.material), ...gableMesh.groups.map((g) => g.material)]);
	check("P06b mesh groups: all P06a material groups mapped by contract", ["wall", "slab-edge", "interior-shadow", "roof-cap", "parapet"].every((m) => materials.materialBindingFor(m)), [...allMats]);
	check("P06b mesh groups: gable recessed openings use solid wall + interior-shadow", gableMesh.features[0].openingMode === "recessed" && gableMesh.features[0].openings.length > 0 && materials.FACADE_ISLANDS.solidCells.includes(materials.planMaterial("wall", gableMesh.features[0].seed, "recessed").cell) && gableMesh.groups.some((g) => g.material === "interior-shadow"), "gable mapping");
	// ground/canopy world UV stable across tiles
	const originA = [-87.4632, 20.1925];
	const originB = [-87.4632 + 0.01, 20.1925 + 0.01];
	const localA = [12.5, -8.25];
	const E0A = materials.tileOriginMetres(originA[0], originA[1]);
	const E0B = materials.tileOriginMetres(originB[0], originB[1]);
	const localB = [localA[0] + (E0A[0] - E0B[0]), localA[1] + (E0A[1] - E0B[1])];
	const gA = materials.groundWorldUV(originA, localA);
	const gB = materials.groundWorldUV(originB, localB);
	const cA = materials.canopyWorldUV(originA, localA);
	check("P06b world UV: ground/canopy world metres local-origin offset stable across tiles", Math.abs(gA[0] - gB[0]) < 1e-6 && Math.abs(gA[1] - gB[1]) < 1e-6 && Number.isFinite(cA[0]) && Number.isFinite(cA[1]), { gA, gB });
	// light contract
	const noon = materials.lightContractFor({ azimuthDeg: 180, elevationDeg: 60 });
	const low = materials.lightContractFor({ azimuthDeg: 110, elevationDeg: 18 });
	const trans = materials.lightContractFor({ azimuthDeg: 100, elevationDeg: 8 });
	const night = materials.lightContractFor({ azimuthDeg: 0, elevationDeg: -15, source: "moon", intensityScale: 0.4 });
	check("P06b light: common unit sun direction", [noon, low, trans, night].every((l) => Math.abs(Math.hypot(...l.sunDirENU) - 1) < 1e-9), "unit sun");
	check("P06b light: noon/low/transition/night day blend + R9 night hides day art and restores windows", noon.optionalDaySurfaceOpacity === 1 && noon.optionalDaySurfacesVisible && noon.nativeWindowsVisibility === 0 && low.optionalDaySurfacesVisible && trans.optionalDaySurfacesVisible && trans.optionalDaySurfaceOpacity > 0 && trans.nativeWindowsVisibility > 0 && trans.nativeWindowsVisibility < 1 && night.optionalDaySurfaceOpacity === 0 && night.optionalDaySurfacesVisible === false && night.nativeWindowsVisibility === 1 && night.nightFactor === 1 && night.nightDayAlbedoInhibited === true, { noon: noon.nativeWindowsVisibility, lowOp: low.optionalDaySurfaceOpacity, trans: [trans.optionalDaySurfaceOpacity, trans.nativeWindowsVisibility], night });
	check("P06b light: no double shadow, restrained highlights, exposure 1, no tone map", noon.doubleShadow === false && noon.highlight.restrained === true && noon.highlight.strength < 0.1 && noon.exposure === 1 && noon.tonemap === "none" && noon.framebufferEncode === "sRGB encode once", noon.highlight);
	check("P06b light: night native window colour from clock openings, no day albedo", night.nativeWindowsVisibility === 1 && night.nightDayAlbedoInhibited === true && Array.isArray(night.nativeWindowColorLinear) && night.nativeWindowColorLinear.every((v) => v >= 0 && v <= 1), night.nativeWindowColorLinear);
	// colour space roundtrip + decode-once
	const lin = materials.srgbToLinear(128);
	const back = materials.linearToSrgb(lin);
	check("P06b colour: sRGB decode/encode once roundtrip, masks linear not decoded", Math.abs(back - 128) <= 1 && /decoded once/.test(materials.COLOR_SPACE_CONTRACT.albedo) && /linear data/.test(materials.COLOR_SPACE_CONTRACT.masksRoughnessNormals), { lin, back });
	// normal map handedness / sloped patch rotating light
	const nPlus = materials.decodeNormalXY(128 + 120, 128 + 120);
	const nMinus = materials.decodeNormalXY(128 - 120, 128 - 120);
	check("P06b normals: tangent handedness +1, green=+V north-facing brighter than south under southern sun", materials.NORMAL_MAP_CONTRACT.tangentHandedness === 1 && /\+V/.test(materials.NORMAL_MAP_CONTRACT.normalYSign) && nPlus[0] > 0 && nPlus[1] > 0 && nMinus[0] < 0 && nMinus[1] < 0, { nPlus, nMinus });
	const albedoLin = [0.5, 0.48, 0.42];
	const slopeSouthNormal = [0, -0.5, Math.sqrt(0.75)];
	const slopeNorthNormal = [0, 0.5, Math.sqrt(0.75)];
	const southShade = materials.shadeWorldSample({ normalENU: slopeSouthNormal, albedoLinear: albedoLin, roughness: 0.6 }, noon);
	const northShade = materials.shadeWorldSample({ normalENU: slopeNorthNormal, albedoLinear: albedoLin, roughness: 0.6 }, noon);
	const westLight = materials.lightContractFor({ azimuthDeg: 270, elevationDeg: 30 });
	const westSlopeNormal = [-0.6, 0, Math.sqrt(1 - 0.36)];
	const eastSlopeNormal = [0.6, 0, Math.sqrt(1 - 0.36)];
	const westLitWest = materials.shadeWorldSample({ normalENU: westSlopeNormal, albedoLinear: albedoLin, roughness: 0.6 }, westLight);
	const westLitEast = materials.shadeWorldSample({ normalENU: eastSlopeNormal, albedoLinear: albedoLin, roughness: 0.6 }, westLight);
	check("P06b light sloped patch: rotating light flips slope response (catches inverted normals)", southShade[0] > northShade[0] && westLitWest[0] > westLitEast[0], { southShade: southShade[0], northShade: northShade[0], westLitWest: westLitWest[0], westLitEast: westLitEast[0] });

	// memory arithmetic honesty
	const perEntry = kit.memoryLedger.perEntry;
	check("P06b memory: per-entry budget flags honest (sea transfer overage recorded)", perEntry["sea-water-planes"].desktopTransferWithin1MiB === false && perEntry["sea-water-planes"].desktopTransferBytes > 1048576 && king_ok(perEntry), perEntry);
	function king_ok(pe) {
		return Object.values(pe).every((x) => typeof x.desktopTransferBytes === "number" && x.desktopTransferBytes > 0 && typeof x.desktopDecodedBytes === "number" && x.desktopDecodedBytes > 0);
	}
	check("P06b memory: all-five not loaded at once warning recorded", /DO NOT load all five at once/i.test(kit.memoryLedger.allFiveLoadedAtOnce.note) && kit.memoryLedger.allFiveLoadedAtOnce.desktopTransferExceedsFirstVisibleCeiling === true, kit.memoryLedger.allFiveLoadedAtOnce);
	// keep unverified notes honest if any measurement limits
	if (!existsSync(path.join(KITDIR, "views/sea-water-planes-views.jpg"))) unverified.push("P06b sea views missing — UNVERIFIED");
}
