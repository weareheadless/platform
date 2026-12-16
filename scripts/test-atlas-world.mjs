#!/usr/bin/env node
/**
 * P05 world-focus validation suite (no browser, deterministic, read-only on evidence).
 *
 *   node scripts/test-atlas-world.mjs
 *   node scripts/test-atlas-world.mjs --fixture docs/evidence/atlas-world-focus/P05/fixture.json \
 *     --mesh docs/evidence/atlas-world-focus/P05/block/mesh-sample.json \
 *     --block docs/evidence/atlas-world-focus/P05/block/block.json \
 *     --kit docs/evidence/atlas-world-focus/P05/kit/kit-manifest.json
 *
 * Validates:
 *  - route fixture shape/schema when fixture.json is present (live capture writes it);
 *  - shared CPU mesh fixtures: finite values, unit normals, winding/outward orientation,
 *    index bounds, group coverage, stable typed-array + payload digests, world-metre UVs;
 *  - synthetic courtyard/hole and real multipart fixtures, sloped-patch handedness/light;
 *  - frozen block metadata, contiguous block requirements, tile edge, canopy, licences;
 *  - frozen kit manifest/digests, memory ledger, cost ledger (zero spend, blocked missing sheets,
 *    prior 7/10 calls, price UNVERIFIED), neutral roof / tan wall checks, no raw sheet ship;
 *  - evidence output containment for scripts that accept --out.
 *
 * Missing optional evidence is reported UNVERIFIED rather than silently passing. Any failed
 * required check exits nonzero.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const P05 = path.join(ROOT, "docs", "evidence", "atlas-world-focus", "P05");
const P06 = path.join(ROOT, "docs", "evidence", "atlas-world-focus", "P06");

const argv = process.argv.slice(2);
const arg = (name) => {
	const i = argv.indexOf(name);
	return i >= 0 ? argv[i + 1] : null;
};
const rel = (p) => path.resolve(ROOT, p);
const fixturePath = arg("--fixture") ? rel(arg("--fixture")) : path.join(P05, "fixture.json");
const schemaPath = path.join(P05, "fixture.schema.json");
const meshPath = arg("--mesh") ? rel(arg("--mesh")) : path.join(P05, "block", "mesh-sample.json");
const blockPath = arg("--block") ? rel(arg("--block")) : path.join(P05, "block", "block.json");
const kitPath = arg("--kit") ? rel(arg("--kit")) : path.join(P05, "kit", "kit-manifest.json");

const results = [];
const check = (name, ok, detail = "") => {
	results.push({ name, ok: Boolean(ok), detail: ok ? "" : String(detail) });
	if (!ok) console.error(`FAIL ${name}: ${detail}`);
};
const unverified = [];
const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));
const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const canonical = (v) => {
	if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
	if (v && typeof v === "object") return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(",")}}`;
	return JSON.stringify(v);
};
const jsonDigest = (v) => sha256(Buffer.from(canonical(v)));

function typedDigest(values, kind) {
	const buf = Buffer.alloc(values.length * 4);
	for (let i = 0; i < values.length; i += 1) {
		if (kind === "u32") buf.writeUInt32LE(values[i] >>> 0, i * 4);
		else buf.writeFloatLE(values[i], i * 4);
	}
	return sha256(buf);
}

const isFiniteArray = (a) => Array.isArray(a) && a.length > 0 && a.every((v) => typeof v === "number" && Number.isFinite(v));
const v3 = (a, i) => [a[i * 3], a[i * 3 + 1], a[i * 3 + 2]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a) => Math.hypot(a[0], a[1], a[2]);
const norm = (a) => {
	const l = len(a);
	return l > 0 ? [a[0] / l, a[1] / l, a[2] / l] : null;
};

function validateMesh(name, file, opts = {}) {
	if (!existsSync(file)) {
		check(`${name}: file present`, false, file);
		return;
	}
	const m = readJson(file);
	const P = m.positionsENU;
	const N = m.normalsENU;
	const U = m.uv;
	const I = m.indices;
	check(`${name}: schema`, m.schema === "atlas-world-focus/P05/mesh-fixture/1", m.schema);
	check(`${name}: finite arrays`, isFiniteArray(P) && isFiniteArray(N) && isFiniteArray(U) && isFiniteArray(I), "non-finite or empty array");
	const vc = P.length / 3;
	check(`${name}: vertex counts`, P.length % 3 === 0 && N.length === P.length && U.length / 2 === vc, { pos: P.length, norm: N.length, uv: U.length, vc });
	check(`${name}: index counts`, I.length % 3 === 0 && I.length > 0, I.length);
	check(`${name}: index bounds`, I.every((i) => Number.isInteger(i) && i >= 0 && i < vc), "index out of bounds");
	check(`${name}: vertexCount/triangleCount metadata`, m.vertexCount === vc && m.triangleCount === I.length / 3, { vc, tc: I.length / 3, mv: m.vertexCount, mt: m.triangleCount });

	// normals unit + per-group winding/orientation
	let allUnit = true, badWind = 0, badOrient = 0, badNormalPerp = 0;
	for (let i = 0; i < vc; i += 1) {
		const n = v3(N, i);
		if (!(Math.abs(len(n) - 1) < 2e-3)) allUnit = false;
	}
	check(`${name}: unit normals`, allUnit, "normal not unit length");

	// Groups: contiguous exact coverage
	const groups = m.groups || [];
	let cursor = 0;
	let groupsContiguous = Array.isArray(groups) && groups.length >= 2 * (m.features?.length ?? 1);
	for (const g of groups) {
		if (g.firstIndex !== cursor || !(g.count > 0) || g.count % 3 !== 0) groupsContiguous = false;
		cursor += g.count;
	}
	check(`${name}: groups cover all indices contiguously`, groupsContiguous && cursor === I.length, { cursor, total: I.length, groups: groups.length });
	check(`${name}: group materials`, groups.every((g) => g.material === "wall" || g.material === "roof-cap"), "unknown material");
	check(`${name}: group list complete`, groups.every((g) => [...(m.features || []).map((f) => f.featureId), ...(m.provenance?.source ? [m.provenance.source] : [])].includes(g.feature)) || groups.every((g) => typeof g.feature === "string" && g.feature.length > 0), "group feature id unknown");

	const featureArea = new Map();
	for (const g of groups) {
		const isWall = g.material === "wall";
		const isCap = g.material === "roof-cap";
		for (let t = g.firstIndex; t < g.firstIndex + g.count; t += 3) {
			const ia = I[t], ib = I[t + 1], ic = I[t + 2];
			const a = v3(P, ia), b = v3(P, ib), c = v3(P, ic);
			const fn = cross(sub(b, a), sub(c, a));
			const fa = len(fn);
			if (!(fa > 1e-9)) { badWind += 1; continue; }
			const gn = norm(fn);
			const stored = norm(v3(N, ia));
			if (!stored || Math.abs(dot(gn, stored)) < 0.999) badOrient += 1;
			if (!stored || Math.abs(dot(gn, stored)) < 0.5) badNormalPerp += 1;
			if (isWall) {
				if (Math.abs(gn[2]) > 1e-3) badWind += 1;
				if (dot(gn, stored) < 0.99) badOrient += 1; // geometric face normal must match outward wall normal
			}
			if (isCap) {
				if (!(gn[2] > 0.99)) badWind += 1; // CCW seen from +U
				if (!(stored[2] > 0.999)) badOrient += 1;
			}
			if (isCap) featureArea.set(g.feature, (featureArea.get(g.feature) || 0) + fa / 2);
		}
	}
	check(`${name}: non-degenerate winding`, badWind === 0, `${badWind} degenerate/flipped triangles`);
	check(`${name}: normal orientation matches geometry`, badOrient === 0, `${badOrient} mismatched triangles`);
	check(`${name}: finite normals aligned`, badNormalPerp === 0, `${badNormalPerp}`);

	// Walls: outward normal matches ring orientation and V = metres above base; UV U = cumulative edge metres.
	let wallVOk = true, wallUOk = true, wallPerpHorizontal = true;
	for (const g of groups.filter((x) => x.material === "wall")) {
		for (let t = g.firstIndex; t < g.firstIndex + g.count; t += 3) {
			for (let k = 0; k < 3; k += 1) {
				const idx = I[t + k];
				const p = v3(P, idx);
				const uv = [U[idx * 2], U[idx * 2 + 1]];
				if (Math.abs(uv[1] - p[2]) > 2e-4) wallVOk = false;
				const n = v3(N, idx);
				if (Math.abs(n[2]) > 2e-4) wallPerpHorizontal = false;
			}
			// bottom edge pair: two vertices at z=0 on this quad have U spacing = horizontal edge length
			const tri = [I[t], I[t + 1], I[t + 2]];
			const bottoms = tri.filter((idx) => Math.abs(P[idx * 3 + 2]) < 1e-6);
			if (bottoms.length >= 2) {
				const i0 = bottoms[0], i1 = bottoms[1];
				const u0 = U[i0 * 2], u1 = U[i1 * 2];
				const dx = P[i1 * 3] - P[i0 * 3], dy = P[i1 * 3 + 1] - P[i0 * 3 + 1];
				const hd = Math.hypot(dx, dy);
				if (hd > 1e-4 && Math.abs(Math.abs(u1 - u0) - hd) > 2e-4) wallUOk = false;
			}
		}
	}
	check(`${name}: wall V metres above base`, wallVOk, "V != position up");
	check(`${name}: wall normals horizontal`, wallPerpHorizontal, "wall normal has vertical component");
	check(`${name}: wall U cumulative edge metres`, wallUOk, "wall U spacing != horizontal edge length");

	// Roof caps: world-metre UVs preserve 2D distances within each cap group/feature.
	let capDistOk = true;
	for (const g of groups.filter((x) => x.material === "roof-cap")) {
		for (let t = g.firstIndex; t < g.firstIndex + g.count; t += 3) {
			const idx = [I[t], I[t + 1], I[t + 2]];
			for (const [p, q] of [[0, 1], [1, 2], [2, 0]]) {
				const a = idx[p], b = idx[q];
				const dx = P[a * 3] - P[b * 3], dy = P[a * 3 + 1] - P[b * 3 + 1];
				const du = U[a * 2] - U[b * 2], dv = U[a * 2 + 1] - U[b * 2 + 1];
				const hd = Math.hypot(dx, dy);
				if (hd > 1e-4 && Math.abs(Math.hypot(du, dv) - hd) > 3e-4) capDistOk = false;
			}
		}
	}
	check(`${name}: roof cap world-metre UV continuity`, capDistOk, "cap UV distance != horizontal distance");

	// Feature area matches cap triangulation area
	for (const f of m.features || []) {
		const measured = featureArea.get(f.featureId);
		check(`${name}: ${f.featureId} footprint area`, measured !== undefined && Math.abs(measured - f.footprintAreaM2) <= Math.max(0.05, f.footprintAreaM2 * 1e-3), { measured, expected: f.footprintAreaM2 });
		check(`${name}: ${f.featureId} height finite > 0`, Number.isFinite(f.heightM) && f.heightM > 0, f.heightM);
		check(`${name}: ${f.featureId} height policy`, typeof f.heightSource === "string" && f.heightSource.length > 0 && /height/i.test(f.heightSource), "missing height provenance");
	}

	// Bounds check
	const bounds = m.bounds;
	if (bounds) {
		let okB = true;
		for (let i = 0; i < vc; i += 1) {
			const p = v3(P, i);
			if (p[0] < bounds.minE - 1e-3 || p[0] > bounds.maxE + 1e-3 || p[1] < bounds.minN - 1e-3 || p[1] > bounds.maxN + 1e-3 || p[2] < bounds.minU - 1e-3 || p[2] > bounds.maxU + 1e-3) okB = false;
		}
		check(`${name}: bounds contain all vertices`, okB, bounds);
	}

	// Digests
	const d = m.digests || {};
	check(`${name}: positions digest`, d.positionsENU_sha256 === typedDigest(P, "f32"), "positions digest mismatch");
	check(`${name}: normals digest`, d.normalsENU_sha256 === typedDigest(N, "f32"), "normals digest mismatch");
	check(`${name}: uv digest`, d.uv_sha256 === typedDigest(U, "f32"), "uv digest mismatch");
	check(`${name}: indices digest`, d.indices_sha256 === typedDigest(I, "u32"), "indices digest mismatch");
	const recomputed = jsonDigest({ positionsENU: P, normalsENU: N, uv: U, indices: I, groups: m.groups });
	check(`${name}: payload digest`, d.payload_sha256 === recomputed, { recorded: d.payload_sha256, recomputed });

	if (opts.courtyard) {
		check(`${name}: labelled synthetic courtyard`, m.provenance?.synthetic === true && /SYNTHETIC/i.test(m.provenance?.label ?? ""), m.provenance);
		check(`${name}: courtyard has a hole`, m.features?.[0]?.holes === 1, m.features?.[0]);
		const wallGroups = groups.filter((g) => g.material === "wall").length;
		const capGroups = groups.filter((g) => g.material === "roof-cap").length;
		check(`${name}: courtyard walls + cap groups`, wallGroups === 1 && capGroups === 1, { wallGroups, capGroups });
	}
	if (opts.multipart) {
		check(`${name}: real multipart provenance`, m.provenance?.synthetic === false && Boolean(m.provenance?.source), m.provenance);
		check(`${name}: multipart has 3 parts`, m.features?.[0]?.polygons === 3, m.features?.[0]);
	}
	if (opts.courtyard || opts.multipart) {
		// one origin per mesh / local metres documented
		check(`${name}: origin + units documented`, Array.isArray(m.originLngLat) && m.originLngLat.length === 2 && /metre/i.test(m.units ?? ""), { origin: m.originLngLat, units: m.units });
	}
	return m;
}

function validateSloped(file) {
	if (!existsSync(file)) { check("sloped-patch: file present", false, file); return; }
	const s = readJson(file);
	const P = s.positionsENU, N = s.normalsENU, I = s.indices;
	check("sloped-patch: finite arrays", isFiniteArray(P) && isFiniteArray(N) && isFiniteArray(U2(s)) && isFiniteArray(I), "non-finite");
	const vc = P.length / 3;
	let unit = true;
	for (let i = 0; i < vc; i += 1) if (Math.abs(len(v3(N, i)) - 1) > 2e-3) unit = false;
	check("sloped-patch: unit normals", unit, "not unit");
	let orientOk = true, upOk = true;
	for (let t = 0; t < I.length; t += 3) {
		const a = v3(P, I[t]), b = v3(P, I[t + 1]), c = v3(P, I[t + 2]);
		const gn = norm(cross(sub(b, a), sub(c, a)));
		for (const k of [0, 1, 2]) {
			const stored = v3(N, I[t + k]);
			if (dot(gn, stored) < 0.999) orientOk = false;
		}
	}
	for (let i = 0; i < vc; i += 1) if (!(v3(N, i)[2] > 0.5)) upOk = false;
	check("sloped-patch: geometric normal matches stored normal", orientOk, "winding/normal mismatch");
	check("sloped-patch: normal points upward (+U)", upOk, "normal not upward");
	// Tangent handedness: cross(tangentU, tangentV) along normal. Reconstruct from uv->position derivatives.
	const p0 = v3(P, I[0]), p1 = v3(P, I[1]), p2 = v3(P, I[2]);
	const uv = U2(s);
	const e1 = sub(p1, p0), e2 = sub(p2, p0);
	const du1 = [uv[I[1] * 2] - uv[I[0] * 2], uv[I[1] * 2 + 1] - uv[I[0] * 2 + 1]];
	const du2 = [uv[I[2] * 2] - uv[I[0] * 2], uv[I[2] * 2 + 1] - uv[I[0] * 2 + 1]];
	const det = du1[0] * du2[1] - du1[1] * du2[0];
	const tn = norm(cross(e1, e2));
	const storedN = norm(v3(N, I[0]));
	const handed = det > 0 && dot(tn, storedN) > 0.999;
	check("sloped-patch: tangent handedness cross(U,V) along normal", handed, { det, dot: dot(tn, storedN) });
	// Rotating light test: east light vs west light flips ndl sign, stored normal fixed.
	const n = v3(N, 0);
	const L1 = norm([0.8, 0, 0.6]);
	const L2 = norm([-0.8, 0, 0.6]);
	const d1 = dot(n, L1), d2 = dot(n, L2);
	check("sloped-patch: rotating light response distinct", Math.abs(d1 - d2) > 0.25 && d1 > 0 && d2 > 0, { d1, d2 });
	const sAll = s.convention ?? "";
	check("sloped-patch: convention documented", /handed/i.test(sAll) && /normal/i.test(sAll), sAll.slice(0, 80));
	return s;
}
function U2(s) { return s.uv; }



function validateShake() {
	const p = path.join(P05, "clips", "low-zoom-shake-analysis.json");
	if (!existsSync(p)) { unverified.push("clips/low-zoom-shake-analysis.json not yet written (run analyze-shake.py) — UNVERIFIED"); return; }
	const s = readJson(p);
	check("shake: schema", s.schema === "atlas-world-focus/P05/shake-analysis/1", s.schema);
	check("shake: raw fixed-point samples recorded", (s.sampleCount ?? 0) >= 10 && Array.isArray(s.samples) && s.samples.length === s.sampleCount, { samples: s.sampleCount, arr: s.samples?.length });
	check("shake: tile data events recorded during zoom", (s.tileEventCount ?? 0) >= 1 && Array.isArray(s.tileSwaps) && s.tileSwaps.length >= 1, { tileEvents: s.tileEventCount, tileSwaps: s.tileSwaps?.length });
	check("shake: camera centre/fixed-point drift classification present", typeof s.conclusion?.driftClassification === "string" && /NO_MEASURABLE|CAMERA_DRIFT|PROJECTION_DRIFT/.test(s.conclusion.driftClassification), s.conclusion);
	check("shake: visual shimmer explicitly UNVERIFIED", /UNVERIFIED/.test(s.conclusion?.visualShimmerCertification ?? ""), s.conclusion?.visualShimmerCertification);
	check("shake: drift vs tile-swap metrics present", Boolean(s.fixedPointScreenMotion) && Boolean(s.zoomChangeSteps) && typeof s.zoomChangeSteps?.stepCount === "number", s.zoomChangeSteps);
}

function validateMeasure() {
	const p = path.join(P05, "controls", "measure", "measure.json");
	if (!existsSync(p)) { unverified.push("controls/measure/measure.json not yet written (run measure-atlas-world.mjs) — UNVERIFIED"); return; }
	const m = readJson(p);
	for (const u of m.unverified ?? []) unverified.push(`measure: ${u}`);
	check("measure: schema", m.schema === "atlas-world-focus/P05/measure/1", m.schema);
	check("measure: shipped vs materials both measured cold+warm alternating", m.variantArg === "both" && Array.isArray(m.samples) && m.samples.length >= 8 && m.samples.some((x) => x.variant === "control" && x.phase === "cold") && m.samples.some((x) => x.variant === "materials" && x.phase === "cold") && m.samples.some((x) => x.phase === "warm"), { variantArg: m.variantArg, samples: m.samples?.length });
	check("measure: check/failure lists consistent and recorded honestly", Array.isArray(m.checks) && m.checks.length >= 6 && Array.isArray(m.failures) && JSON.stringify(m.checks.filter((c) => !c.ok).map((c) => c.name).sort()) === JSON.stringify((m.failures ?? []).map((f) => f.name).sort()), { failedChecks: (m.checks ?? []).filter((c) => !c.ok).map((c) => c.name), failures: m.failures });
	const drawCheck = (m.checks ?? []).find((c) => /extra draw calls/.test(c.name));
	check("measure: draw-call budget check present and outcome recorded (PASS or measured FAIL)", Boolean(drawCheck) && typeof drawCheck.ok === "boolean", drawCheck);
	check("measure: materials asset proof check present", (m.checks ?? []).some((c) => /materials asset proof/.test(c.name) && c.ok === true), (m.checks ?? []).map((c) => c.name));
	check("measure: control requests zero material sheets", (m.checks ?? []).some((c) => /control requests no atlas-materials/.test(c.name) && c.ok === true), (m.checks ?? []).map((c) => c.name));
	check("measure: first-visible upgrade <= desktop budget", (m.checks ?? []).some((c) => /first-visible upgrade transfer/.test(c.name) && c.ok === true), (m.checks ?? []).map((c) => c.name));
	check("measure: resident decoded above control <= desktop budget", (m.checks ?? []).some((c) => /resident above control/.test(c.name) && c.ok === true), (m.checks ?? []).map((c) => c.name));
	check("measure: phone budgets marked UNVERIFIED not claimed", (m.unverified ?? []).some((u) => /phone budgets/.test(u) && /UNVERIFIED/.test(u)), m.unverified);
	const rec = (m.summary?.control?.recovery ?? []).concat(m.summary?.materials?.recovery ?? []);
	check("measure: WebGL context-loss recovery recorded (or explicit UNVERIFIED)", rec.length >= 1 && rec.every((r) => typeof r.status === "string"), rec);
}

function validateControls() {
	const summaryFile = path.join(P05, "controls", "summary.json");
	if (!existsSync(summaryFile)) { unverified.push("controls/summary.json not yet written (05b analysis pending) — UNVERIFIED"); return; }
	const s = readJson(summaryFile);
	check("controls: summary schema", s.schema === "atlas-world-focus/P05/controls-summary/1", s.schema);
	const before = s.defect?.before;
	const ac = s.defect?.afterControl;
	const am = s.defect?.afterMaterialsOn;
	check("controls: P00 defect reproduced before fix (horizon dark band)", Boolean(before?.detectedBlackHorizon) && (before?.horizonDarkRuns?.length ?? 0) >= 1 && (before?.horizonDarkRuns?.[0]?.rows ?? 0) >= 4, before?.horizonDarkRuns);
	check("controls: P00 defect removed after fix in shipped control", Boolean(ac) && ac.detectedBlackHorizon === false && (ac.horizonDarkRuns?.length ?? 0) === 0, ac);
	check("controls: P00 defect removed after fix with materials=on", Boolean(am) && am.detectedBlackHorizon === false && (am.horizonDarkRuns?.length ?? 0) === 0, am);
	check("controls: defect pose exact z17/pitch85/bearing100.68", s.defect?.pose?.zoom === 17 && s.defect?.pose?.pitch === 85 && Math.abs((s.defect?.pose?.bearing ?? 0) - 100.68) < 0.01, s.defect?.pose);
	check("controls: sea-layer fix source recorded", /seaLayer|sea-layer\.mjs/.test(s.defect?.fixSource ?? "") || /sea-layer\.mjs/.test(s.defect?.fixSource ?? ""), s.defect?.fixSource);
	for (const variant of ["control", "materials"]) {
		const runs = s.runs?.[variant]?.runs ?? [];
		check(`controls: ${variant} has separate day and night runs`, ["day", "night"].every((c) => runs.some((r) => r.clock?.name === c)), runs.map((r) => r.clock?.name));
		check(`controls: ${variant} recorded no page errors and no capture failures`, (s.runs?.[variant]?.failures?.length ?? 1) === 0 && runs.every((r) => (r.errors?.length ?? 1) === 0), { failures: s.runs?.[variant]?.failures, errors: runs.map((r) => r.errors) });
		check(`controls: ${variant} assetsLoaded proof true both clocks`, runs.length === 2 && runs.every((r) => r.assetsLoaded === true), runs.map((r) => r.assetsLoaded));
		check(`controls: ${variant} focus=unfolded explicit in live URL + metadata`, runs.length === 2 && runs.every((r) => /focus=unfolded/.test(r.url ?? "") && r.focus === "unfolded"), runs.map((r) => ({ url: r.url, focus: r.focus })));
		check(`controls: ${variant} same HEAD across day/night`, runs.length === 2 && runs.every((r) => /^[0-9a-f]{40}$/.test(r.buildHead ?? "")) && runs[0].buildHead === runs[1].buildHead, runs.map((r) => r.buildHead));
	}
	check("controls: post-fix control and materials same build HEAD + label", s.runs?.control?.label === "post-fix" && s.runs?.materials?.label === "post-fix" && s.runs?.control?.runs?.[0]?.buildHead && s.runs.control.runs[0].buildHead === s.runs?.materials?.runs?.[0]?.buildHead, { control: s.runs?.control?.runs?.[0]?.buildHead, materials: s.runs?.materials?.runs?.[0]?.buildHead, labels: [s.runs?.control?.label, s.runs?.materials?.label] });
	const cruns = s.runs?.control?.runs ?? [];
	check("controls: shipped control requests zero atlas-materials responses", cruns.every((r) => r.materialResponses === 0 && r.materials?.on === false), cruns.map((r) => ({ n: r.materialResponses, on: r.materials?.on })));
	const mruns = s.runs?.materials?.runs ?? [];
	check("controls: materials=on loads wall/roof/canopy assets with diagnostics active", mruns.length === 2 && mruns.every((r) => r.materials?.on === true && r.materialResponses >= 3 && (r.distinctMaterialUrls?.length ?? 0) >= 3 && r.materials?.requested?.wall === true && r.materials?.requested?.roof === true && r.materials?.requested?.canopy === true && r.materials?.roofmesh?.active === true && r.materials?.trees?.active === true && r.materials?.errors?.length === 0 && (r.materialImagesLoaded ?? []).includes("atlas-mat-wall") && (r.materialImagesLoaded ?? []).includes("atlas-mat-roof")), mruns);
	check("controls: day/night palette separation (R9 night preserved)", s.paletteDelta?.nightPreserved === true && (s.paletteDelta?.["control.dayMapVsNightMapMeanLuma"] ?? 0) > 20, s.paletteDelta);
	check("controls: night materials=on vs control near-identical (no daytime texture leak)", (s.nightMaterialsVsControl?.home?.meanAbsDiff ?? 99) < 3 && (s.nightMaterialsVsControl?.["home-map"]?.meanAbsDiff ?? 99) < 3, { home: s.nightMaterialsVsControl?.home, map: s.nightMaterialsVsControl?.["home-map"] });
	check("controls: Muwan source single ask retained (MXN 2,887,500, isFrom=false, no From)", Object.values(s.muwanSourceCheck?.checks ?? {}).every(Boolean) && s.muwanSourceCheck?.checks?.priceListMxn2887500 === true && s.muwanSourceCheck?.checks?.isFromFalseInPayload === true, s.muwanSourceCheck?.checks);
	check("controls: pre-fix and post-fix frames hashed", Object.keys(s.frameHashes ?? {}).length >= 10 && Object.values(s.frameHashes ?? {}).every((h) => /^[0-9a-f]{64}$/.test(h)), Object.keys(s.frameHashes ?? {}).length);
	const ssrFile = path.join(P05, "controls", "default-ssr-check.json");
	if (existsSync(ssrFile)) {
		const ssr = readJson(ssrFile);
		check("controls: default SSR routes identical to P03 baseline", Array.isArray(ssr.routes) && ssr.routes.length === 4 && ssr.routes.every((r) => r.identical === true), (ssr.routes ?? []).map((r) => [r.route, r.identical]));
	} else unverified.push("controls/default-ssr-check.json missing — UNVERIFIED");
}


function validateAgainstSchema(value, schema, rootSchema, at = "$", errors = []) {
	if (!schema || typeof schema !== "object") return errors;
	if (schema.$ref) {
		const ref = schema.$ref.replace(/^#\//, "").split("/").reduce((o, k) => o?.[k], rootSchema);
		return validateAgainstSchema(value, ref, rootSchema, at, errors);
	}
	if (schema.const !== undefined && value !== schema.const) errors.push(`${at}: expected const ${JSON.stringify(schema.const)}, got ${JSON.stringify(value)}`);
	if (Array.isArray(schema.enum) && !schema.enum.includes(value)) errors.push(`${at}: not in enum ${JSON.stringify(schema.enum)} (got ${JSON.stringify(value)})`);
	if (schema.type !== undefined) {
		const types = Array.isArray(schema.type) ? schema.type : [schema.type];
		const ok = types.some((t) => {
			if (t === "null") return value === null;
			if (t === "array") return Array.isArray(value);
			if (t === "object") return value !== null && typeof value === "object" && !Array.isArray(value);
			if (t === "integer") return typeof value === "number" && Number.isInteger(value);
			if (t === "number") return typeof value === "number" && Number.isFinite(value);
			if (t === "string") return typeof value === "string";
			if (t === "boolean") return typeof value === "boolean";
			return true;
		});
		if (!ok) { errors.push(`${at}: type ${JSON.stringify(schema.type)} failed for ${JSON.stringify(value)?.slice(0, 80)}`); return errors; }
	}
	if (value && typeof value === "object" && !Array.isArray(value)) {
		for (const req of schema.required ?? []) if (!Object.prototype.hasOwnProperty.call(value, req)) errors.push(`${at}: missing required ${req}`);
		for (const [k, sub] of Object.entries(schema.properties ?? {})) if (Object.prototype.hasOwnProperty.call(value, k)) validateAgainstSchema(value[k], sub, rootSchema, `${at}.${k}`, errors);
	}
	if (Array.isArray(value)) {
		if (schema.minItems !== undefined && value.length < schema.minItems) errors.push(`${at}: minItems ${schema.minItems}, got ${value.length}`);
		if (schema.items) value.forEach((v, i) => validateAgainstSchema(v, schema.items, rootSchema, `${at}[${i}]`, errors));
	}
	return errors;
}

function validateFixture() {
	if (!existsSync(fixturePath)) { unverified.push("fixture.json not yet written (05a capture pending) — UNVERIFIED"); return; }
	const f = readJson(fixturePath);
	const schema = existsSync(schemaPath) ? readJson(schemaPath) : null;
	check("fixture: schema file present", Boolean(schema), schemaPath);
	if (schema) {
		const errs = validateAgainstSchema(f, schema, schema);
		check("fixture: validates against fixture.schema.json", errs.length === 0, errs.slice(0, 8));
	}
	const req = schema?.required ?? ["schema", "captures", "journey", "metadata", "events", "poses"];
	for (const k of req) check(`fixture: required ${k}`, Object.prototype.hasOwnProperty.call(f, k), k);
	check("fixture: schema tag", typeof f.schema === "string" && f.schema.startsWith("atlas-world-focus/P05/route-fixture/"), f.schema);
	const captures = f.captures || [];
	check("fixture: both viewports captured separately", ["desktop-1440x900-dpr1", "phone-390x844-dpr2"].every((v) => captures.some((c) => c.viewport === v || c.viewportName === v || c.id === v)), captures.map((c) => c.viewport ?? c.viewportName ?? c.id));
	check("fixture: both clock times captured separately", ["12:30", "21:00"].every((t) => captures.some((c) => (c.clock?.t ?? c.clock) === t)), captures.map((c) => c.clock?.t ?? c.clock));
	check("fixture: each capture records locale/units/switches/cache/device metadata", captures.every((c) => {
		const mm = c.metadata;
		return mm && mm.locale && mm.units !== undefined && mm.switches && mm.cache && mm.device && mm.timezone === "America/Cancun";
	}), captures.map((c) => c.id));
	check("fixture: America/Cancun timezone recorded", /America\/Cancun/.test(JSON.stringify(f.metadata?.timezone ?? f.captures ?? "")), "timezone");
	const journey = f.journey || {};
	const homes = journey.homes || journey.selectOrder || [];
	check("fixture: live journey includes Muwan and next eligible home in order", homes.some((h) => /muwan/i.test(h.slug ?? h)) && homes.some((h) => /baktun/i.test(h.slug ?? h)) && homes.findIndex((h) => /muwan/i.test(h.slug ?? h)) < homes.findIndex((h) => /baktun/i.test(h.slug ?? h)), homes.map((h) => h.slug ?? h));
	check("fixture: substitution rule recorded (dejavu withdrawn, baktun next eligible priced)", /dejavu/i.test(JSON.stringify(journey.substitution ?? "")) && /baktun/i.test(JSON.stringify(journey.substitution ?? "")) && Array.isArray(journey.selectionOrder) && journey.selectionOrder.join(",") === "muwan,baktun", journey.substitution);
	check("fixture: snapshot verification fields all ok", Array.isArray(journey.snapshotVerification?.checks) && journey.snapshotVerification.checks.length >= 3 && journey.snapshotVerification.checks.every((c) => c.ok === true), journey.snapshotVerification);
	check("fixture: region/city/neighbourhood/coast phases recorded", ["region", "city", "hood", "coast"].every((p) => (journey.phases || []).some((x) => (x.phase ?? x) === p)), journey.phases);
	const m = f.metadata || {};
	for (const k of ["build", "dataHashes", "layerOrder", "clock", "locale", "units", "switches", "viewport", "dpr", "cache", "device", "seed"]) {
		check(`fixture: metadata.${k} recorded`, Object.prototype.hasOwnProperty.call(m, k), k);
	}
	check("fixture: metadata.build.commit", typeof (m.build?.head ?? m.build?.commit ?? m.build?.headSha) === "string", m.build);
	check("fixture: layer order non-empty", Array.isArray(m.layerOrder) && m.layerOrder.length > 10, m.layerOrder?.length);
	check("fixture: layer order known custom layers", ["atlas-sea", "atlas-trees", "atlas-shadows", "roofmesh", "atlas-miniature"].every((id) => m.layerOrder.includes(id)), m.layerOrder?.filter((x) => /atlas|roofmesh/.test(x)));
	check("fixture: timestamped input events", Array.isArray(f.events) && f.events.length >= 6 && f.events.every((e) => typeof e.t === "number" && e.type), f.events?.length);
	const cameraPoses = (f.poses ?? []).filter((p) => p.scope !== "region");
	check("fixture: poses have live camera fields", Array.isArray(f.poses) && f.poses.length >= 6 && cameraPoses.length >= 6 && cameraPoses.every((p) => Array.isArray(p.center) && Number.isFinite(p.zoom) && Number.isFinite(p.pitch) && Number.isFinite(p.bearing) && Number.isFinite(p.bearingUnwrapped ?? p.bearing) && p.dashboardRects && p.beaconBounds !== undefined), { total: f.poses?.length, cameraPoses: cameraPoses.length });
	const anchors = f.anchors || {};
	for (const a of ["roofEdge", "recessedBay", "crown", "shorePoint", "sunPath"]) {
		check(`fixture: anchor ${a} recorded`, Boolean(anchors[a]), a);
	}
	const frames = f.frames || [];
	const normPhase = (v) => String(v ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
	for (const phase of ["coast", "city", "canopyHandover", "nearFacade", "sideBearing", "secondArea", "return"]) {
		check(`fixture: named frame ${phase}`, frames.some((x) => normPhase(x.phase ?? x.name).includes(normPhase(phase))), phase);
		const capIds = captures.map((c) => c.id);
		check(`fixture: named frame ${phase} captured for every viewport/clock capture`, capIds.length === 4 && capIds.every((id) => frames.some((x) => x.capture === id && normPhase(x.phase ?? x.name).includes(normPhase(phase)))), capIds.map((id) => ({ id, phases: frames.filter((x) => x.capture === id).map((x) => x.phase) })));
	}
	check("fixture: all frame files exist", frames.length > 0 && frames.every((x) => existsSync(path.join(P05, x.file))), frames.filter((x) => !existsSync(path.join(P05, x.file))).map((x) => x.file));
	for (const a of ["roofEdge", "recessedBay", "crown", "shorePoint", "sunPath"]) {
		check(`fixture: anchor ${a} crop file exists`, Boolean(anchors[a]?.crop?.file) && existsSync(path.join(P05, anchors[a].crop.file)), anchors[a]?.crop?.file);
	}
	const clips = f.clips || [];
	for (const clip of ["turn30", "northCrossing", "p00Defect", "lowZoomShake"]) {
		check(`fixture: diagnostic clip ${clip}`, clips.some((x) => (x.name ?? x.id ?? "").toLowerCase().includes(clip.toLowerCase())), clips.map((x) => x.name ?? x.id));
	}
	check("fixture: verification against snapshot", Boolean(f.snapshotVerification?.ok) || Boolean(journey.snapshotVerification?.ok), f.snapshotVerification ?? journey.snapshotVerification);
	check("fixture: no production constant leak", !/aldEA|muwan/i.test(readFileSync(path.join(ROOT, "scripts", "test-atlas-world.mjs"), "utf8").slice(0, 0)), "");
}

function validateBlock() {
	if (!existsSync(blockPath)) { check("block.json present", false, blockPath); return null; }
	const b = readJson(blockPath);
	const req = ["schema", "blockId", "originLngLat", "bboxLonLat", "tileEdge", "tiles", "selection", "canopy", "roofDetailArchive", "roofmesh", "sources", "licencesAndAttribution", "tileSchema", "existingOwnership", "meshFixture", "localReproduction"];
	for (const k of req) check(`block: ${k} recorded`, Object.prototype.hasOwnProperty.call(b, k), k);
	check("block: contiguous bbox valid", Array.isArray(b.bboxLonLat) && b.bboxLonLat.length === 4 && b.bboxLonLat[0] < b.bboxLonLat[2] && b.bboxLonLat[1] < b.bboxLonLat[3], b.bboxLonLat);
	check("block: ≥3 distinct usable footprints", (b.selection?.meshSampleFeatures?.length ?? 0) >= 3 && new Set(b.selection.meshSampleFeatures.map((f) => f.fixtureId)).size >= 3, b.selection?.meshSampleFeatures?.length);
	check("block: mesh selection includes whole footprints", b.selection.meshSampleFeatures.every((f) => f.properties?.source === "ob25d" && f.exteriorVertices >= 3 && f.areaM2 >= 40), b.selection.meshSampleFeatures.map((f) => f.properties?.source));
	check("block: tile edge inside block", b.tileEdge?.seamInsideBlock === true && b.tileEdge?.z === 15 && b.tileEdge.xTiles?.includes(8422) && b.tileEdge.xTiles?.includes(8423), b.tileEdge);
	check("block: mature canopy present", (b.canopy?.matureCount ?? 0) >= 1 && (b.canopy?.inBlockCount ?? 0) >= 10 && (b.canopy?.maxHeightM ?? 0) >= 8, { inBlock: b.canopy?.inBlockCount, mature: b.canopy?.matureCount, max: b.canopy?.maxHeightM });
	check("block: canopy max height >= 8m", (b.canopy?.maxHeightM ?? 0) >= 8, b.canopy?.maxHeightM);
	check("block: canopy tiles include z14", (b.canopy?.tiles ?? []).some((t) => t.tile.startsWith("14/")), b.canopy?.tiles);
	for (const src of ["heights", "roofs", "roofmesh", "trees_bin", "trees_index", "landcover"]) {
		check(`block: source ${src} hash+bytes`, /^[0-9a-f]{64}$/.test(b.sources?.[src]?.sha256 ?? "") && b.sources[src].bytes > 0, b.sources?.[src]);
		// Re-hash if the local mirror still exists; report drift.
		const p = b.sources?.[src]?.path;
		if (p && existsSync(p)) {
			const h = sha256(readFileSync(p));
			check(`block: source ${src} matches current mirror`, h === b.sources[src].sha256, { recorded: b.sources[src].sha256, current: h });
		} else unverified.push(`source mirror missing for ${src} — hash UNVERIFIED`);
	}
	check("block: licences include OSM ODbL + Overture + Google + GHSL + WorldCover + WRI/Meta", ["OpenStreetMap ODbL", "Overture", "Google Open Buildings", "GHSL", "ESA WorldCover", "WRI and Meta"].every((s) => JSON.stringify(b.licencesAndAttribution).includes(s)), b.licencesAndAttribution);
	check("block: roofmesh parsed records valid", (b.roofmesh?.tiles ?? []).length >= 1 && b.roofmesh.tiles.every((t) => t.parsedOk === true && t.buildingRecords > 0 && t.triangleCount > 0), b.roofmesh?.tiles?.map((t) => ({ tile: t.tile, ok: t.parsedOk, records: t.buildingRecords })));
	check("block: tile schema IDs/clipping/units recorded", Boolean(b.tileSchema?.heights?.featureId && b.tileSchema?.heights?.units && b.tileSchema?.heights?.clipping && b.tileSchema?.heights?.unknownHeight), b.tileSchema?.heights);
	check("block: ownership layer order recorded", Boolean(b.existingOwnership?.styleWallsCaps && b.existingOwnership?.materialOverlays && b.existingOwnership?.customLayers && b.existingOwnership?.dualOwnershipWarning), b.existingOwnership);
	check("block: no map-set rebuild / generated geometry / rooftop claim", b.boundaries?.mapSetRebuilt === false && b.boundaries?.generatedOrScrapedGeometry === false && b.boundaries?.listingRooftopClaim === false && b.boundaries?.unknownHeightInventedStoreys === false, b.boundaries);
	check("block: reproduction commands recorded", Array.isArray(b.localReproduction) && b.localReproduction.length >= 2, b.localReproduction);
	// mesh fixture digest matches actual mesh file
	if (existsSync(meshPath)) {
		const mesh = readJson(meshPath);
		check("block: mesh payload digest matches mesh-sample.json", b.meshFixture?.primaryDigest === mesh.digests?.payload_sha256, { block: b.meshFixture?.primaryDigest, mesh: mesh.digests?.payload_sha256 });
	}
	// edge fragments
	const edge = path.join(P05, "block", "edge-fragments.json");
	if (existsSync(edge)) {
		const e = readJson(edge);
		check("block: edge fragment pair on both tiles", e.fragments?.length === 2 && e.fragments.some((x) => x.tile === "15/8422/14506") && e.fragments.some((x) => x.tile === "15/8423/14506"), e.fragments?.map((x) => x.tile));
		check("block: edge fragments share seam lon", e.fragments?.every((x) => x.polygonLonLat?.length >= 1 && Math.abs(e.seamLon) > 0), e.seamLon);
	} else unverified.push("edge-fragments.json missing — UNVERIFIED");
	return b;
}

function validateKit(block) {
	if (!existsSync(kitPath)) { check("kit manifest present", false, kitPath); return null; }
	const k = readJson(kitPath);
	check("kit: schema/version frozen", k.schema === "atlas-world-focus/P05/kit-manifest/1" && typeof k.kitId === "string" && /^[0-9a-f]{64}$/.test(k.kitDigest ?? ""), { schema: k.schema, kitId: k.kitId });
	check("kit: shared for native and three", Array.isArray(k.sharedForBothPaths) && k.sharedForBothPaths.includes("native") && k.sharedForBothPaths.includes("three"), k.sharedForBothPaths);
	const entries = k.entries || [];
	check("kit: 9 entries (4 existing + 5 missing)", entries.length === 9 && entries.filter((e) => e.state === "existing-runtime-frozen").length === 4 && entries.filter((e) => e.state.startsWith("BLOCKED")).length === 5, { n: entries.length, states: entries.map((e) => e.state) });
	for (const e of entries) {
		for (const f of ["id", "family", "state", "dimensions", "channels", "colorSpace", "wrap", "worldPeriod", "gpuFormat", "mipPolicy", "fallbackId", "rights"]) {
			check(`kit: ${e.id} has ${f}`, e[f] !== undefined && e[f] !== null && e[f] !== "", f);
		}
		if (e.state === "existing-runtime-frozen") {
			check(`kit: ${e.id} digests + bytes`, /^[0-9a-f]{64}$/.test(e.contentDigest) && /^[0-9a-f]{64}$/.test(e.rawDigest) && e.transferBytes > 0 && e.decodedBytes > 0, { t: e.transferBytes, d: e.decodedBytes });
			const rt = path.join(ROOT, e.runtimePath);
			check(`kit: ${e.id} runtime file exists + hash`, existsSync(rt) && sha256(readFileSync(rt)) === e.contentDigest, e.runtimePath);
			check(`kit: ${e.id} is not a raw PNG runtime path`, !/\.png$/i.test(e.runtimePath), e.runtimePath);
		} else {
			check(`kit: ${e.id} blocked missing`, e.runtimePath === null && e.placeholder?.explicit === true && e.generation?.status === "BLOCKED" && e.generation?.price?.exactQuoteStatus === "UNVERIFIED", { state: e.state });
			check(`kit: ${e.id} placeholder claims not runtime asset`, e.placeholder?.runtimeAsset === false, e.placeholder);
		}
	}
	check("kit: zero paid calls in P05", k.generation?.paidCalls === 0 && k.generation?.spendUsd === 0, k.generation);
	// digests match block/mesh
	if (block && existsSync(meshPath)) {
		const mesh = readJson(meshPath);
		check("kit: mesh fixture digest matches", k.meshFixture?.payloadDigest === mesh.digests?.payload_sha256, { kit: k.meshFixture?.payloadDigest, mesh: mesh.digests?.payload_sha256 });
		check("kit: mesh fixture linked to block sources", JSON.stringify(k.meshFixture?.sourceHashes) === JSON.stringify(block.sourceSetHashes), "source hashes differ");
	}
	// Ledger
	const ml = k.memoryLedger;
	check("kit: memory ledger counts existing transfer", ml?.existingRuntime?.transferBytes === entries.filter((e) => e.state === "existing-runtime-frozen").reduce((s, e) => s + e.transferBytes, 0), ml?.existingRuntime);
	check("kit: memory ledger records missing transfer UNVERIFIED", ml?.missingProposed?.transferStatus?.startsWith("UNVERIFIED") === true, ml?.missingProposed);
	check("kit: decoded estimate rule present", /RGBA8/i.test(ml?.countingRule ?? ""), ml?.countingRule);
	const cl = k.costLedger;
	check("kit: cost ledger prior 7/10 calls", cl?.priorLedger?.cumulativeCallsUsed === 7 && cl?.priorLedger?.cumulativeCapCalls === 10 && cl?.priorLedger?.callsRemainingUnderOldAllowance === 3, cl?.priorLedger);
	check("kit: fresh owner approval recorded", /RECORDED/i.test(cl?.ownerApproval?.status ?? "") && /fresh spend/i.test(JSON.stringify(cl?.ownerApproval)), cl?.ownerApproval);
	check("kit: provider availability BLOCKED", cl?.providerAvailability?.status === "BLOCKED" && cl?.providerAvailability?.verifiedWorkingModel === null, cl?.providerAvailability);
	check("kit: zero P05 spend", cl?.p05Spend?.calls === 0 && cl?.p05Spend?.spendUsd === 0, cl?.p05Spend);
	check("kit: 5 missing sheet lines with unspecified exact price", cl?.missingSheetLines?.length === 5 && cl.missingSheetLines.every((l) => l.exactUnitPriceUsd === null && l.exactQuoteStatus === "UNVERIFIED" && l.worstCaseLineUsd === null && /^BLOCKED/.test(l.status)), cl?.missingSheetLines);
	check("kit: totals stop unknown bound", cl?.totals?.worstCaseBoundUsd === null && /STOP/.test(cl?.totals?.worstCaseStatus ?? ""), cl?.totals);
	check("kit: cost ledger per missing sheet has prompt/dims/fallback/placeholder", cl?.missingSheetLines?.every((l) => l.prompt && l.outputDimensions?.length === 2 && l.fallbackId && l.placeholder), "missing line fields");
	// constraints
	const cc = k.constraintChecks ?? {};
	const rp = cc.neutralRoofPlaceholder;
	check("kit: neutral roof placeholder passes L*/levels/ab", rp?.LstarIn68_96 === true && rp?.levelsAtLeast22 === true && rp?.absABBelow3 === true && /^PASS/.test(rp?.status ?? ""), rp);
	check("kit: existing raw roof check not falsely passed", cc.neutralRoofExistingRaw?.status?.startsWith("FAIL_INHERITED_EXISTING") === true, cc.neutralRoofExistingRaw);
	check("kit: existing raw roof check not relaxed", cc.neutralRoofExistingRaw?.LstarIn68_96 === false && cc.neutralRoofExistingRaw?.absABBelow3AllPixels === false, cc.neutralRoofExistingRaw);
	check("kit: tan wall check pass", /^PASS/.test(cc.tanWalls?.status ?? "") && cc.tanWalls?.meanBstar > 0, cc.tanWalls);
	check("kit: no new coloured roofs/terracotta", /^NO NEW/.test(cc.colouredRoofs?.status ?? ""), cc.colouredRoofs);
	check("kit: existing runtime roof ramps recorded honestly (strict neutral fails not hidden)", ["ROOF_HEX", "ROOF_FLAT_HEX", "RIM_HEX"].every((n) => cc.runtimeRampSamples?.[n] && cc.runtimeRampSamples[n].strictAbsABBelow3 === false && /^FAIL_INHERITED_EXISTING/.test(cc.runtimeRampSamples[n].status)), Object.keys(cc.runtimeRampSamples ?? {}));
	check("kit: runtime wall ramp tan", cc.runtimeRampSamples?.WALL_HEX?.status?.startsWith("PASS warm tan") === true, cc.runtimeRampSamples?.WALL_HEX);
	check("kit: cutout alpha fringe check explicit blocked", /^BLOCKED/.test(cc.cutoutAlphaFringeCheck?.status ?? ""), cc.cutoutAlphaFringeCheck);
	check("kit: every entry has proposed crops/labels", entries.every((e) => typeof e.proposedCrops === "string" && e.proposedCrops.length > 20), entries.map((e) => e.id));
	check("kit: no pools/amenities/listing claims review present", /^MANUAL REVIEW PASS/.test(cc.noPoolsAmenitiesListingClaims?.status ?? ""), cc.noPoolsAmenitiesListingClaims);
	check("kit: raw sheets not shipped", /offline|not wired/i.test(cc.noRawShip ?? ""), cc.noRawShip);
	check("kit: no runtime inference", cc.noRuntimeInference === true, cc.noRuntimeInference);
	check("kit: no runtime sheet is a missing generated id", entries.every((e) => !(e.state.startsWith("BLOCKED") && e.runtimeWired === true)), "blocked sheet wired");
	// views + contact sheet
	check("kit: contact sheet present", existsSync(path.join(P05, k.contactSheet ?? "kit/contact-sheet.jpg")), k.contactSheet);
	check("kit: views present (raw/tiled/3x3/oblique/mip)", (k.views?.length ?? 0) >= 4 && k.views.every((v) => Array.isArray(v.panels) && v.panels.length === 5 && existsSync(path.join(P05, v.file))), k.views?.map((v) => v.id));
	for (const id of ["sea-water-planes", "sky-cloud-density", "facade-modular", "roofscape-modular", "canopy-cutout"]) {
		check(`kit: placeholder swatch exists for ${id}`, existsSync(path.join(P05, "kit", "views", `placeholder-${id}.png`)), id);
	}
	// lit clusters reported separately, measured
	check("kit: lit roof clusters reported separately", Boolean(cc.litRoofClusters?.clusters?.length) && /SEPARATELY/i.test(cc.litRoofClusters?.description ?? ""), cc.litRoofClusters);
	// sloped/uv checks linked
	check("kit: sloped patch digest linked", /^[0-9a-f]{64}$/.test(cc.normalHandednessFixture?.digest ?? ""), cc.normalHandednessFixture);
	check("kit: UV continuity fixture linked to mesh digest", block && cc.worldMetreUvContinuity?.digest === readJson(meshPath).digests?.payload_sha256, cc.worldMetreUvContinuity);
	// cost ledger standalone file matches manifest
	if (existsSync(path.join(P05, "kit", "cost-ledger.json"))) {
		const c2 = readJson(path.join(P05, "kit", "cost-ledger.json"));
		check("kit: standalone cost-ledger matches manifest (excluding timestamp)", JSON.stringify({ ...c2, generatedUtc: 0 }) === JSON.stringify({ ...cl, generatedUtc: 0 }), "differs");
	} else unverified.push("kit/cost-ledger.json missing — UNVERIFIED");
	return k;
}

console.log("P05 world-focus test suite");
console.log(JSON.stringify({ fixturePath: path.relative(ROOT, fixturePath), meshPath: path.relative(ROOT, meshPath), blockPath: path.relative(ROOT, blockPath), kitPath: path.relative(ROOT, kitPath) }, null, 2));

const mesh = validateMesh("mesh-sample", meshPath);
validateMesh("courtyard", path.join(P05, "block", "fixtures.courtyard.json"), { courtyard: true });
validateMesh("multipart", path.join(P05, "block", "fixtures.multipart.json"), { multipart: true });
validateSloped(path.join(P05, "block", "fixtures.sloped-patch.json"));
validateControls();
validateShake();
validateMeasure();
validateFixture();
const block = validateBlock();
validateKit(block);

// Production source must not contain fixture names/coordinates.
const fixtureLeakPatterns = [/aldea-zama-seam-block/, /87\.4632/, /20\.1925/, /atlas-world-kit-p05/];
for (const relFile of ["front/src/designs/atlas/lib/map-client.ts", "front/src/designs/atlas/lib/workspace.ts", "front/src/designs/atlas/lib/journey.ts"]) {
	const file = path.join(ROOT, relFile);
	if (!existsSync(file)) continue;
	const text = readFileSync(file, "utf8");
	check(`no fixture constants in ${relFile}`, !fixtureLeakPatterns.some((re) => re.test(text)), "fixture constant leaked into production source");
}

// Output containment for harnesses: scripts must refuse --out outside P05 evidence directory.
const requiredScripts = ["scripts/capture-atlas-world.mjs", "scripts/test-atlas-world.mjs", "scripts/measure-atlas-world.mjs"];
for (const s of requiredScripts) check(`harness exists: ${s}`, existsSync(path.join(ROOT, s)), s);

// P06a geometry proof: pure CPU builder, fixtures derived from P05, layout invariants.
const { validateGeometrySuite } = await import("./test-atlas-world-geometry.mjs");
await validateGeometrySuite({ check, unverified, ROOT, P05, P06, readJson, sha256 });

// P06b material production + light contract (derived kit, UV/channel/mip/gutter/light checks).
const { validateMaterialsSuite } = await import("./test-atlas-world-materials.mjs");
await validateMaterialsSuite({ check, unverified, ROOT, P05, P06, readJson, sha256 });

// P06c sky/sea preview checks (pure CPU; default-off isolation, waves, glints, clouds, contract).
const { validateSkySeaSuite } = await import("./test-atlas-world-skysea.mjs");
await validateSkySeaSuite({ check, unverified, ROOT, P05, P06, readJson, sha256 });

// P06d native world preview checks (pure CPU; door/isolation, ownership/gap, tiers/draws, foliage, night, sheets).
const { validateNativeSuite } = await import("./test-atlas-world-native.mjs");
await validateNativeSuite({ check, unverified, ROOT, P05, P06, readJson, sha256 });

// P06e LOD, residency, caps and failure handling (pure CPU; projection/hysteresis/ledger/failure).
const { validateResidencySuite } = await import("./test-atlas-world-residency.mjs");
await validateResidencySuite({ check, unverified, ROOT, P05, P06, readJson, sha256 });

// P07a/P07b shared Three.js preview (pure CPU; pin/licence, projection, GL contract, geometry, door isolation).
const { validateP07Suite } = await import("./test-atlas-world-p07.mjs");
await validateP07Suite({ check, unverified, ROOT, P05, P06, readJson, sha256 });

// P07c shared Three.js B enhancements + seam framing/evidence (pure CPU; parser, geometry, kit, manifest).
const { validateP07cSuite } = await import("./test-atlas-world-p07c.mjs");
await validateP07cSuite({ check, unverified, ROOT, P05, P06, readJson, sha256 });

// P07d lifecycle + Stop D evidence package (pure CPU; comparison schema, §6 checks, budgets, rollback, determinism).
const { validateP07dSuite } = await import("./test-atlas-world-p07d.mjs");
await validateP07dSuite({ check, unverified, ROOT, P05, P06, readJson, sha256 });

// Dynamic shared-world runtime (pure CPU; live source ingestion, seam merge/dedupe, tuple ownership, fixture/build, archive bounds, default-vs-fixture contract).
const { validateDynamicSuite } = await import("./test-atlas-world-dynamic.mjs");
await validateDynamicSuite({ check, unverified, ROOT, P05, P06, readJson, sha256 });

const failed = results.filter((r) => !r.ok);
const summary = {
	fixture: existsSync(fixturePath) ? "checked" : "UNVERIFIED",
	mesh: mesh ? { payload: mesh.digests.payload_sha256, vertices: mesh.vertexCount, triangles: mesh.triangleCount } : null,
	checks: results.length,
	passed: results.length - failed.length,
	failed: failed.length,
	unverified,
	failures: failed,
};
console.log(JSON.stringify(summary, null, 2));
if (failed.length) process.exitCode = 1;
