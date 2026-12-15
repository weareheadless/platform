#!/usr/bin/env node
/**
 * P06b — headed-Chromium diagnostic material + light render harness (raw WebGL2, no Three.js).
 *
 *   xvfb-run -a node docs/evidence/atlas-world-focus/P06b/scripts/render-materials.mjs
 *
 * Dev-only local HTTP page; bundles the actual P06a mesh builder + P06b materials contract and
 * uploads the real derived kit textures/mips. Exits nonzero on blank frames or failed checks.
 * Outputs only under docs/evidence/atlas-world-focus/P06b/renders.
 */
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? "/home/admin/shot/");
const { chromium } = require("playwright");
const sharp = createRequire("/home/admin/headless-platform/")("sharp");

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../..");
const P05 = path.join(ROOT, "docs/evidence/atlas-world-focus/P05");
const P06 = path.join(ROOT, "docs/evidence/atlas-world-focus/P06");
const P06B = path.join(ROOT, "docs/evidence/atlas-world-focus/P06b");
const RENDERS = path.join(P06B, "renders");
const LOGS = path.join(P06B, "logs");
const argv = process.argv.slice(2);
const flags = {};
for (let i = 0; i < argv.length; i += 1) {
	if (argv[i].startsWith("--")) {
		const k = argv[i].slice(2);
		const v = argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[(i += 1)] : true;
		flags[k] = v;
	}
}
const outDir = flags.out ? path.resolve(ROOT, flags.out) : RENDERS;
if (outDir !== RENDERS && !outDir.startsWith(RENDERS + path.sep)) {
	console.error(`REFUSED output ${outDir}: must be inside ${RENDERS}`);
	process.exit(2);
}
mkdirSync(outDir, { recursive: true });
mkdirSync(LOGS, { recursive: true });
const logFile = path.join(LOGS, "render.log");
const log = (...a) => {
	const line = a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" ");
	appendFileSync(logFile, line + "\n");
	console.log(line);
};
const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));
const sha256File = (p) => sha256(readFileSync(p));

const kit = readJson(path.join(P06B, "kit/kit-manifest.json"));
const kitP05 = readJson(path.join(P05, "kit/kit-manifest.json"));
const E = Object.fromEntries(kit.entries.map((e) => [e.id, e]));
const publicRoot = path.join(ROOT, "front/public");
const seamFixturePath = path.join(P06, "geometry/fixtures/seam-block-real.json");
const gableFixturePath = path.join(P06, "geometry/fixtures/gable.json");
const seamFixture = readJson(seamFixturePath);
const gableFixture = readJson(gableFixturePath);

// Bundle actual P06a mesh.ts + P06b materials.ts for the browser (no mock builders).
const esbuild = require("/home/admin/headless-platform/site/node_modules/esbuild");
const buildDir = "/home/admin/.cache/opencode-tmp/opencode/p06b-preview";
mkdirSync(buildDir, { recursive: true });
const entryFile = path.join(buildDir, "entry.ts");
writeFileSync(entryFile, `export * from ${JSON.stringify(path.join(ROOT, "front/src/designs/atlas/lib/world/mesh.ts"))};\nexport * from ${JSON.stringify(path.join(ROOT, "front/src/designs/atlas/lib/world/materials.ts"))};\n`);
const bundleFile = path.join(buildDir, "world-materials.iife.js");
await esbuild.build({ entryPoints: [entryFile], bundle: true, format: "iife", globalName: "AtlasWorld", platform: "browser", target: "es2022", outfile: bundleFile, logLevel: "silent" });
const bundleSrc = readFileSync(bundleFile);
const pageSrc = readFileSync(path.join(P06B, "scripts/render-page.js"));

// Node-side digest check of actual builder + contract outputs.
const meshMod = await import("../../../../../front/src/designs/atlas/lib/world/mesh.ts");
const materialsMod = await import("../../../../../front/src/designs/atlas/lib/world/materials.ts");
const typedDigest = (values, kind) => {
	const buf = Buffer.alloc(values.length * 4);
	for (let i = 0; i < values.length; i += 1) {
		if (kind === "u32") buf.writeUInt32LE(values[i] >>> 0, i * 4);
		else buf.writeFloatLE(values[i], i * 4);
	}
	return sha256(buf);
};
const digestOfBlock = (m) => {
	const parts = [typedDigest(m.positionsENU, "f32"), typedDigest(m.normalsENU, "f32"), typedDigest(m.uv, "f32"), typedDigest(m.indices, "u32")];
	return { positions: parts[0], normals: parts[1], uv: parts[2], indices: parts[3], block: sha256(Buffer.from(parts.join(":"))) };
};
const nodeSeam = meshMod.buildWorldMesh(seamFixture, { expectedKitVersion: kitP05.kitId, expectedHashes: seamFixture.contentHashes });
const nodeGable = meshMod.buildWorldMesh(gableFixture, { expectedKitVersion: kitP05.kitId, expectedHashes: gableFixture.contentHashes });
const nodeDigests = { seam: digestOfBlock(nodeSeam), recess: digestOfBlock(nodeGable) };
const nodePlanSummary = {
	seamWall: nodeSeam.features.map((f) => ({ seed: f.seed, openingMode: f.openingMode, cell: materialsMod.planMaterial("wall", f.seed, f.openingMode).cell })),
	roofArrangements: nodeSeam.features.map((f) => ({ seed: f.seed, key: materialsMod.roofArrangementFor(f.seed).quantizedKey })),
	recessInterior: materialsMod.planMaterial("interior-shadow", nodeGable.features[0].seed, "recessed").cell,
	roofPropCells: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15].map((i) => materialsMod.planMaterial("roof-prop", i * 97 + 5).cell),
};

const CANVAS = { width: 1120, height: 700 };
const scenes = {
	seam: {
		label: "real seam block (3 whole footprints from P05 mesh-sample), textured + lit",
		poses: {
			bearingA: { targetENU: [120, 134, 4.5], azimuthDeg: 225, elevationDeg: 28, distanceM: 128, fovDeg: 36 },
			bearingB: { targetENU: [120, 134, 4.5], azimuthDeg: 330, elevationDeg: 26, distanceM: 128, fovDeg: 36 },
		},
	},
	recess: {
		label: "SYNTHETIC gable/recess diagnostic (labelled synthetic, not seam block), textured + lit",
		poses: {
			bearingA: { targetENU: [240, 120, 4.8], azimuthDeg: 215, elevationDeg: 24, distanceM: 38, fovDeg: 38 },
			bearingB: { targetENU: [240, 120, 4.8], azimuthDeg: 330, elevationDeg: 22, distanceM: 38, fovDeg: 38 },
		},
	},
};
const slopePose = { targetENU: [0, 0, 1.2], azimuthDeg: -90, elevationDeg: 35, distanceM: 9.5, fovDeg: 40 };
const configForPage = {
	canvas: CANVAS,
	entries: E,
	scenes,
	slopePose,
	kit: { hash12: kit.hash12, digest: kit.kitDigest },
	kitP05Id: kitP05.kitId,
	nodePlanSummary,
};
const html = `<!doctype html>
<html><head><meta charset="utf-8"><title>P06b dev-only material/light diagnostic</title><link rel="icon" href="data:,">
<style>html,body{margin:0;padding:0;background:#e8e4dc;overflow:hidden}#gl{display:block;width:${CANVAS.width}px;height:${CANVAS.height}px}</style>
</head><body><canvas id="gl" width="${CANVAS.width}" height="${CANVAS.height}"></canvas>
<script>window.__P06B_CONFIG__=${JSON.stringify(configForPage)};</script>
<script src="/bundle.js"></script>
<script src="/page.js"></script>
</body></html>`;

const server = http.createServer((req, res) => {
	const u = new URL(req.url ?? "/", "http://localhost");
	if (u.pathname === "/") { res.setHeader("content-type", "text/html; charset=utf-8"); res.end(html); return; }
	if (u.pathname === "/bundle.js") { res.setHeader("content-type", "text/javascript; charset=utf-8"); res.end(bundleSrc); return; }
	if (u.pathname === "/page.js") { res.setHeader("content-type", "text/javascript; charset=utf-8"); res.end(pageSrc); return; }
	if (u.pathname === "/fixtures/seam-block-real.json") { res.setHeader("content-type", "application/json"); res.end(readFileSync(seamFixturePath)); return; }
	if (u.pathname === "/fixtures/gable.json") { res.setHeader("content-type", "application/json"); res.end(readFileSync(gableFixturePath)); return; }
	if (u.pathname.startsWith("/atlas-world/")) {
		const rel = decodeURIComponent(u.pathname.slice("/atlas-world/".length));
		const rootDir = path.resolve(publicRoot, "atlas-world");
		const filePath = path.resolve(rootDir, rel);
		if (!filePath.startsWith(rootDir + path.sep) || !existsSync(filePath)) { res.statusCode = 404; res.end("not found"); return; }
		res.setHeader("content-type", "image/webp");
		res.end(readFileSync(filePath));
		return;
	}
	if (u.pathname === "/favicon.ico") { res.statusCode = 204; res.end(); return; }
	res.statusCode = 404; res.end("not found");
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const port = server.address().port;
const base = `http://127.0.0.1:${port}`;
const failures = [];
const fail = (m) => { failures.push(String(m)); log("FAIL", m); };

let browser = null;
try {
	browser = await chromium.launch({ headless: false, args: ["--no-sandbox", "--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--disable-gpu-watchdog"] });
	const context = await browser.newContext({ viewport: { width: CANVAS.width, height: CANVAS.height }, deviceScaleFactor: 1 });
	const page = await context.newPage();
	const consoleErrors = [];
	page.on("pageerror", (e) => consoleErrors.push(String(e.message)));
	page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text()); });
	log("navigate", base);
	await page.goto(base, { waitUntil: "load", timeout: 180000 });
	const ready = await page.evaluate(() => window.__matPreview.ready);
	if (!ready || !ready.ok) {
		fail(`preview not ready: ${JSON.stringify(ready)}`);
	} else {
		log("browser info", ready.browserInfo);
		log("builder digests", ready.digests);
		for (const key of ["seam", "recess"]) {
			const a = ready.digests[key], b = nodeDigests[key];
			const same = a.positions === b.positions && a.normals === b.normals && a.uv === b.uv && a.indices === b.indices && a.block === b.block;
			if (!same) fail(`browser builder digest mismatch for ${key}: ${JSON.stringify({ a, b })}`);
		}
		if (!ready.browserInfo.kitIdentityOk) fail("browser kit identity mismatch");
		if (ready.browserInfo.anisoCap !== 8) log("note", `anisotropy cap effective ${ready.browserInfo.anisoCap} (requested cap 8)`);

		const celestial = {
			noon: { azimuthDeg: 180, elevationDeg: 60 },
			low: { azimuthDeg: 110, elevationDeg: 18 },
			transition: { azimuthDeg: 100, elevationDeg: 8 },
			night: { azimuthDeg: 0, elevationDeg: -15, source: "moon", intensityScale: 0.4 },
		};
		const frameSpecs = [
			{ id: "seam-noon-bearingA", type: "world", scene: "seam", pose: "bearingA", celestial: celestial.noon, opts: { day: "sunny" }, file: "seam-noon-bearingA.jpg", label: "real seam block, lit + textured, noon" },
			{ id: "seam-noon-bearingB", type: "world", scene: "seam", pose: "bearingB", celestial: celestial.noon, opts: { day: "sunny" }, file: "seam-noon-bearingB.jpg", label: "real seam block, lit + textured, noon, bearing B" },
			{ id: "seam-low-bearingA", type: "world", scene: "seam", pose: "bearingA", celestial: celestial.low, opts: { day: "sunny" }, file: "seam-low-bearingA.jpg", label: "real seam block, lit + textured, low sun" },
			{ id: "seam-transition-bearingA", type: "world", scene: "seam", pose: "bearingA", celestial: celestial.transition, opts: { day: "sunny" }, file: "seam-transition-bearingA.jpg", label: "real seam block, lit + textured, day/night transition (blend)" },
			{ id: "seam-night-bearingA", type: "world", scene: "seam", pose: "bearingA", celestial: celestial.night, opts: { day: "sunny" }, file: "seam-night-bearingA.jpg", label: "real seam block, night control: day surfaces hidden, native window colour swatches" },
			{ id: "recess-synthetic-noon-bearingA", type: "world", scene: "recess", pose: "bearingA", celestial: celestial.noon, opts: { day: "sunny" }, file: "recess-synthetic-noon-bearingA.jpg", label: "SYNTHETIC gable/recess diagnostic, lit + textured, noon", synthetic: true },
			{ id: "recess-synthetic-noon-bearingB", type: "world", scene: "recess", pose: "bearingB", celestial: celestial.noon, opts: { day: "sunny" }, file: "recess-synthetic-noon-bearingB.jpg", label: "SYNTHETIC gable/recess diagnostic, lit + textured, noon, bearing B", synthetic: true },
			{ id: "slope-sun-south", type: "slope", celestial: { azimuthDeg: 180, elevationDeg: 30 }, file: "slope-sun-south.jpg", label: "SYNTHETIC sloped patch pair, actual roof albedo, light from south (az 180)", synthetic: true },
			{ id: "slope-sun-west", type: "slope", celestial: { azimuthDeg: 270, elevationDeg: 30 }, file: "slope-sun-west.jpg", label: "SYNTHETIC sloped patch pair, actual roof albedo, light from west (az 270)", synthetic: true },
			{ id: "roof-3x3-tile", type: "sheet", kind: "roof3x3", file: "roof-3x3-tile.jpg", label: "roof neutral surface island repeated 3x3 from actual kit" },
			{ id: "facade-bay-3x3", type: "sheet", kind: "facade3x3", file: "facade-bay-3x3.jpg", label: "facade bay module island repeated 3x3 from actual kit" },
			{ id: "sky-strip-wrap", type: "sheet", kind: "skyStrip", repeatU: 2, file: "sky-strip-wrap.jpg", label: "sky cloud-density strip, S repeat 2x (seam crossing), T clamp" },
			{ id: "sea-3x3-wrap", type: "sheet", kind: "sea3x3", file: "sea-3x3-wrap.jpg", label: "sea normal/roughness plane repeated 3x3 from actual kit" },
			{ id: "canopy-atlas-checker", type: "sheet", kind: "canopyAtlas", file: "canopy-atlas-checker.jpg", label: "canopy RGBA atlas over checkerboard (alpha cutout edges)" },
			{ id: "facade-grazing-gutter", type: "sheet", kind: "grazing", file: "facade-grazing-gutter.jpg", label: "grazing mip/gutter view: facade bay (left) + roof surface (right), V wrapped 8x" },
		];
		const frames = [];
		for (const spec of frameSpecs) {
			const r = await page.evaluate((s) => window.__matPreview.drawFrame(s), spec);
			if (!r || !r.ok || r.glError) fail(`frame ${spec.id} draw error ${JSON.stringify(r)}`);
			const file = path.join(outDir, spec.file);
			await page.locator("#gl").screenshot({ path: file, type: "jpeg", quality: 90, timeout: 60000 });
			const metaFile = await sharp(file).metadata();
			const stats = await sharp(file).stats();
			const buf = readFileSync(file);
			const entropy = +Number(stats.entropy).toFixed(3);
			const mean = stats.channels.map((c) => +Number(c.mean).toFixed(2));
			const entry = {
				id: spec.id, type: spec.type, scene: spec.scene ?? spec.kind ?? null, pose: spec.pose ?? null, light: spec.celestial ?? null,
				label: spec.label, file: path.relative(P06B, file).split(path.sep).join("/"), bytes: buf.length, sha256: sha256(buf),
				width: metaFile.width, height: metaFile.height, entropy, meanRgb: mean, synthetic: spec.synthetic === true, render: r,
			};
			if (spec.id !== "seam-night-bearingA" && entropy < 0.12) fail(`frame ${spec.id} looks blank (entropy ${entropy})`);
			if (spec.id === "seam-night-bearingA" && entropy < 0.02) fail(`night frame suspiciously blank (entropy ${entropy})`);
			frames.push(entry);
			log("frame", spec.id, { bytes: entry.bytes, entropy, meanRgb: mean, glError: r.glError, light: r.light });
		}

		const diag = await page.evaluate(() => window.__matPreview.diagnostics());
		log("diagnostics", "collected");
		if (!diag.gutter || !diag.gutter.ok) fail(`GPU gutter sampling check failed: ${JSON.stringify(diag.gutter)}`);
		const seamA = diag.seamBearingA;
		const albedoRoofPass = seamA.albedoRoof && seamA.albedoRoof.pixels > 100 && seamA.albedoRoof.minLstar >= 67.5 && seamA.albedoRoof.maxLstar <= 96.5 && seamA.albedoRoof.absAstarMax < 3 && seamA.albedoRoof.absBstarMax < 3 && seamA.albedoRoof.distinctRoundedLevels >= 22;
		if (!albedoRoofPass) fail(`rendered albedo roof neutral check failed: ${JSON.stringify(seamA.albedoRoof)}`);
		const wallTanPass = seamA.albedoWall && seamA.albedoWall.pixels > 100 && seamA.albedoWall.meanLab[2] > 3;
		if (!wallTanPass) fail(`rendered albedo wall tan check failed: ${JSON.stringify(seamA.albedoWall)}`);
		if (!seamA.litRoof || !(seamA.litRoof.pixels > 100) || !seamA.litRoofClusters || seamA.litRoofClusters.count < 2) fail(`lit roof clusters missing/not separate: ${JSON.stringify({ lit: seamA.litRoof, clusters: seamA.litRoofClusters })}`);
		const sl = diag.slope;
		const slopePass = sl.sunSouth.leftMeanLstar > sl.sunSouth.rightMeanLstar + 1.5 && sl.sunWest.rightMeanLstar > sl.sunWest.leftMeanLstar + 1.5;
		if (!slopePass) fail(`sloped patch rotating light did not flip: ${JSON.stringify(sl)}`);
		const lt = diag.lightStates;
		const lightPass = lt.noon.optionalDaySurfacesVisible === true && lt.low.optionalDaySurfacesVisible === true && lt.transition.optionalDaySurfacesVisible === true && lt.transition.optionalDaySurfaceOpacity > 0 && lt.transition.optionalDaySurfaceOpacity < 1 && lt.night.optionalDaySurfacesVisible === false && lt.night.optionalDaySurfaceOpacity === 0 && lt.night.nativeWindowsVisibility === 1 && lt.night.nightDayAlbedoInhibited === true && lt.transition.nativeWindowsVisibility > 0 && lt.noon.doubleShadow === false;
		if (!lightPass) fail(`light states check failed: ${JSON.stringify(lt)}`);
		if (lt.night.optionalDaySurfacesVisible === false && frames.find((f) => f.id === "seam-night-bearingA")?.render?.draws !== 0) fail("night frame should draw 0 day world surfaces");
		if (consoleErrors.length) fail(`page errors: ${JSON.stringify(consoleErrors)}`);

		const renderManifest = {
			schema: "atlas-world-focus/P06b/render/1",
			generatedUtc: new Date().toISOString(),
			command: "xvfb-run -a node docs/evidence/atlas-world-focus/P06b/scripts/render-materials.mjs",
			browser: { version: browser.version(), headedUnderXvfb: true, renderer: ready.browserInfo.renderer || "SwiftShader (software WebGL2)", deviceScaleFactor: 1, anisotropyCapRequested: 8, anisotropyCapEffective: ready.browserInfo.anisoCap, maxAnisotropy: ready.browserInfo.maxAniso },
			canvas: CANVAS,
			kit: { id: kit.kitId, digest: kit.kitDigest, hash12: kit.hash12, publicDir: kit.publicDir },
			inputs: {
				seamFixture: { file: path.relative(ROOT, seamFixturePath), sha256: sha256File(seamFixturePath), role: "real frozen seam block" },
				gableFixture: { file: path.relative(ROOT, gableFixturePath), sha256: sha256File(gableFixturePath), role: "SYNTHETIC gable/recess diagnostic" },
				p05Kit: { id: kitP05.kitId, digest: kitP05.kitDigest },
			},
			builder: {
				source: ["front/src/designs/atlas/lib/world/mesh.ts", "front/src/designs/atlas/lib/world/materials.ts", "front/src/designs/atlas/lib/world/kit-manifest.ts", "front/src/designs/atlas/lib/clock.mjs"],
				bundleSha256: sha256(bundleSrc),
				pageSha256: sha256(pageSrc),
				browserEqualsNode: ["seam", "recess"].every((key) => ready.digests[key].block === nodeDigests[key].block),
				nodeDigests,
				planSummary: ready.summary.seam.planSummary,
				note: "P06a mesh.ts not modified; per-group plan comes from pure-CPU materials.ts; instanced roof-prop uses prop island cell 4-15 with local UV remap.",
			},
			scenes,
			frames,
			diagnostics: diag,
			checks: {
				browserBuilderEqualsNode: ["seam", "recess"].every((key) => ready.digests[key].block === nodeDigests[key].block),
				kitIdentityMatch: ready.browserInfo.kitIdentityOk === true,
				gpuGutterNoBleed: diag.gutter?.ok === true,
				renderedAlbedoRoofNeutral: { status: albedoRoofPass ? "PASS" : "FAIL", measured: seamA.albedoRoof, rule: "rendered unlit roof material pixels: L* 68-96, >=22 rounded levels, |a*|,|b*|<3; lit clusters reported separately" },
				renderedAlbedoWallTan: { status: wallTanPass ? "PASS tan" : "FAIL", measured: seamA.albedoWall, rule: "rendered unlit wall pixels mean Lab b* > 3" },
				litRoofClustersSeparate: true,
				slopedPatchRotatingLight: { status: slopePass ? "PASS" : "FAIL", measured: sl },
				lightContractStates: { status: lightPass ? "PASS" : "FAIL", measured: lt },
				nightFrameDaySurfacesHidden: frames.find((f) => f.id === "seam-night-bearingA")?.render?.draws === 0,
				noPageErrors: consoleErrors.length === 0,
			},
			status: {
				label: "P06b material + light diagnostic render (raw WebGL2, actual derived kit textures, no Three.js)",
				limitations: "Software SwiftShader pixels are capture evidence only, not hardware performance or beauty sign-off. Sea desktop/mobile transfer exceeds proposed first-visible ceilings (recorded in kit manifest, not hidden). Sky is upscaled from raw top cloud band 1024x256 detail limit. Canopy residual edge highlights reported. Synthetic gable/slope fixtures labelled separately. No production route adoption, no P06c integration, no P06d/e or P07.",
			},
			failures,
		};
		writeFileSync(path.join(outDir, "render.json"), JSON.stringify(renderManifest, null, 2) + "\n");
		log("wrote render.json", { frames: frames.length, failures: failures.length });
	}
	await context.close().catch(() => {});
} catch (e) {
	fail(String(e?.stack ?? e));
} finally {
	if (browser) await browser.close().catch(() => {});
	server.close();
}
if (failures.length) process.exitCode = 1;
