/**
 * P06a geometry checks for scripts/test-atlas-world.mjs (pure CPU, deterministic, no browser).
 * Loaded by the P05/P06 test suite; also usable as a focused helper by the P06 render harness.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const MATERIAL_TAN_WALL_B_MIN = 3;

export async function validateGeometrySuite(ctx) {
	const { check, unverified, ROOT, P05, P06, readJson, sha256 } = ctx;
	const meshMod = await import("../front/src/designs/atlas/lib/world/mesh.ts");
	const fixtureMod = await import("../front/src/designs/atlas/lib/world/fixture.ts");
	const M = meshMod;
	const F = fixtureMod;

	const block = readJson(path.join(P05, "block/block.json"));
	const kit = readJson(path.join(P05, "kit/kit-manifest.json"));
	const meshSample = readJson(path.join(P05, "block/mesh-sample.json"));
	const p05Courtyard = readJson(path.join(P05, "block/fixtures.courtyard.json"));
	const p05Multipart = readJson(path.join(P05, "block/fixtures.multipart.json"));
	const p05Sloped = readJson(path.join(P05, "block/fixtures.sloped-patch.json"));
	const p05Edge = readJson(path.join(P05, "block/edge-fragments.json"));
	const index = readJson(path.join(P06, "geometry/fixture-index.json"));
	const geoDir = path.join(P06, "geometry/fixtures");
	const fixture = (id) => readJson(path.join(geoDir, `${id}.json`));
	const fixtures = {
		seam: fixture("seam-block-real"),
		courtyard: fixture("courtyard"),
		multipart: fixture("multipart"),
		edge: fixture("edge-fragments"),
		gable: fixture("gable"),
		twoShells: fixture("two-shells"),
		narrowWing: fixture("narrow-wing"),
		unknown: fixture("unknown-height"),
	};
	const schema = "atlas-world-focus/P06/footprint-fixture/1";

	// ------------------------------------------------------------------
	// 1. Production module boundary: pure CPU, no fixture constants, no GL/requests
	// ------------------------------------------------------------------
	const meshSrc = readFileSync(path.join(ROOT, "front/src/designs/atlas/lib/world/mesh.ts"), "utf8");
	const fixtureSrc = readFileSync(path.join(ROOT, "front/src/designs/atlas/lib/world/fixture.ts"), "utf8");
	const worldSrc = `${meshSrc}\n${fixtureSrc}`;
	const forbiddenFixturePatterns = [/aldea/i, /zama/i, /muwan/i, /87\.46/, /20\.19/, /atlas-world-kit-p05/, /15\/8422/, /15\/8423/, /seam-block/];
	check("P06a: mesh.ts has no fixture/tenant constants", !forbiddenFixturePatterns.some((re) => re.test(meshSrc)), forbiddenFixturePatterns.filter((re) => re.test(meshSrc)).map(String));
	check("P06a: fixture.ts has no fixture/tenant constants", !forbiddenFixturePatterns.some((re) => re.test(fixtureSrc)), forbiddenFixturePatterns.filter((re) => re.test(fixtureSrc)).map(String));
	check("P06a: mesh.ts pure CPU (no GL/DOM/fetch)", !/\b(fetch|XMLHttpRequest|WebGL|WebGL2RenderingContext|HTMLCanvasElement|document\.|window\.|three|requestAnimationFrame)\b/.test(meshSrc), "GL/DOM/request token in mesh.ts");
	check("P06a: fixture.ts pure CPU (no GL/DOM/fetch)", !/\b(fetch|XMLHttpRequest|WebGL|HTMLCanvasElement|document\.|window\.|three|requestAnimationFrame)\b/.test(fixtureSrc), "GL/DOM/request token in fixture.ts");
	for (const relFile of ["front/src/designs/atlas/lib/map-client.ts", "front/src/designs/atlas/lib/workspace.ts", "front/src/designs/atlas/lib/journey.ts", "front/src/designs/atlas/pages/Explore.astro", "front/src/designs/atlas/components/Workspace.astro"]) {
		const p = path.join(ROOT, relFile);
		if (!existsSync(p)) continue;
		const text = readFileSync(p, "utf8");
		check(`P06a: default route module does not import world builder (${relFile.split("/").pop()})`, !/lib\/world\/|world\/mesh|world\/fixture/.test(text), "world builder imported by default route");
	}
	check("P06a: package.json has no Three.js dependency added", !/\bthree\b/i.test(readFileSync(path.join(ROOT, "front/package.json"), "utf8")), "three in front/package.json");

	// ------------------------------------------------------------------
	// 2. Fixture index / metadata validation / tile decoding
	// ------------------------------------------------------------------
	check("P06a: fixture index schema + 8 fixtures", index.schema === "atlas-world-focus/P06/geometry-fixture-index/1" && index.fixtures.length === 8, index.fixtures?.length);
	for (const entry of index.fixtures) {
		const file = path.join(geoDir, entry.file);
		if (!existsSync(file)) { check(`P06a: fixture file ${entry.file} exists`, false, file); continue; }
		const buf = readFileSync(file);
		check(`P06a: fixture ${entry.fixtureId} bytes/hash match index`, buf.length === entry.bytes && sha256(buf) === entry.sha256, { bytes: buf.length, expected: entry.bytes });
	}
	for (const [relSrc, info] of Object.entries(index.derivedFrom)) {
		const p = path.join(ROOT, "docs/evidence/atlas-world-focus/P05", relSrc.replace(/^P05\//, ""));
		const actual = sha256(readFileSync(p));
		check(`P06a: fixture source hash current (${relSrc})`, actual === info.sha256, { recorded: info.sha256, actual });
	}
	for (const [name, fx] of Object.entries(fixtures)) {
		const errs = F.validateWorldFixture(fx, { expectedKitVersion: kit.kitId, expectedSchema: schema, expectedHashes: fx.contentHashes });
		check(`P06a: fixture ${name} validates (kit, hashes, tile units, IDs, bounds)`, errs.length === 0, errs.slice(0, 4));
	}
	// decode recorded extent + y-down axis convention
	const t15 = fixtures.seam.features[0].tileConvention;
	const tl = t15.bounds;
	const ll00 = F.decodeTilePoint(t15, 0, 0);
	const ll10 = F.decodeTilePoint(t15, t15.extent, 0);
	const ll01 = F.decodeTilePoint(t15, 0, t15.extent);
	check("P06a: tile y-down decode maps origin to NW corner", Math.abs(ll00[0] - tl[0]) < 1e-12 && Math.abs(ll00[1] - tl[3]) < 1e-12, ll00);
	check("P06a: tile decode maps x=extent to east edge", Math.abs(ll10[0] - tl[2]) < 1e-12 && Math.abs(ll10[1] - tl[3]) < 1e-12, ll10);
	check("P06a: tile y-down decode maps y=extent to south edge", Math.abs(ll01[0] - tl[0]) < 1e-12 && Math.abs(ll01[1] - tl[1]) < 1e-12, ll01);
	const tUpConvention = { ...t15, yDown: false };
	const llUp = F.decodeTilePoint(tUpConvention, 0, tUpConvention.extent);
	check("P06a: tile yDown=false maps y increasing north", Math.abs(llUp[1] - tl[3]) < 1e-12, llUp);
	const enc = F.encodeTilePoint(t15, -87.4625, 20.194);
	const dec = F.decodeTilePoint(t15, enc[0], enc[1]);
	check("P06a: tile encode/decode round-trip", Math.hypot(dec[0] + 87.4625, dec[1] - 20.194) < 1e-10, { enc, dec });
	// negative validation cases
	const cloneFx = (fx) => JSON.parse(JSON.stringify(fx));
	const badKit = cloneFx(fixtures.courtyard);
	check("P06a: validation rejects kit version mismatch", F.validateWorldFixture(badKit, { expectedKitVersion: "other-kit" }).some((e) => /kitVersion/.test(e)), "");
	const badHash = cloneFx(fixtures.courtyard);
	badHash.features[0].heightM = 7;
	const badHashErrs = F.validateWorldFixture(badHash, { expectedHashes: { "P05/block/block.json": "0".repeat(64) } });
	check("P06a: validation rejects content hash mismatch", badHashErrs.some((e) => /contentHashes/.test(e)), badHashErrs.slice(0, 2));
	const badTile = cloneFx(fixtures.seam);
	badTile.features[0].tileConvention = { ...badTile.features[0].tileConvention, extent: 0, yDown: "yes" };
	check("P06a: validation rejects invalid tile units/axis", F.validateWorldFixture(badTile).some((e) => /extent|yDown/.test(e)), "");
	const badId = cloneFx(fixtures.courtyard);
	delete badId.features[0].canonicalId;
	check("P06a: validation rejects missing stable canonicalId", F.validateWorldFixture(badId).some((e) => /canonicalId/.test(e)), "");
	const badBounds = cloneFx(fixtures.courtyard);
	badBounds.boundsLonLat = [0, 0, 0.0001, 0.0001];
	check("P06a: validation rejects feature outside boundsLonLat", F.validateWorldFixture(badBounds).some((e) => /boundsLonLat/.test(e)), "");
	const badGable = cloneFx(fixtures.gable);
	badGable.features[0].roof.ridgeHeightM = 5;
	check("P06a: validation rejects gable ridge below eave", F.validateWorldFixture(badGable).some((e) => /ridgeHeightM/.test(e)), "");
	const badFinite = cloneFx(fixtures.courtyard);
	badFinite.features[0].ringsLonLat[0][0] = [Number.NaN, 20];
	check("P06a: validation rejects non-finite coordinates", F.validateWorldFixture(badFinite).length > 0, "");
	check("P06a: builder throws invalid-fixture on bad metadata", (() => { try { M.buildWorldMesh(badTile); return false; } catch (e) { return e.code === "invalid-fixture"; } })(), "expected GeometryError invalid-fixture");

	// ------------------------------------------------------------------
	// 3. Helpers for footprint/geometry proof
	// ------------------------------------------------------------------
	const pointOnSegT = (p, a, b, eps = 1e-3) => {
		const ab = [b[0] - a[0], b[1] - a[1]];
		const ap = [p[0] - a[0], p[1] - a[1]];
		const l = Math.hypot(ab[0], ab[1]);
		if (l < 1e-9) return Math.hypot(ap[0], ap[1]) <= eps;
		if (Math.abs(ab[0] * ap[1] - ab[1] * ap[0]) / l > eps) return false;
		const t = (ap[0] * ab[0] + ap[1] * ab[1]) / (l * l);
		return t >= -eps && t <= 1 + eps;
	};
	const onRingBoundary = (p, ring) => ring.some((a, i) => pointOnSegT(p, a, ring[(i + 1) % ring.length]));
	const footprintPolygons = (fx, canonicalId) => {
		const proj = F.projectionOf(fx);
		const feat = fx.features.find((f) => f.canonicalId === canonicalId);
		const dec = F.decodeFeatureRings(feat, proj);
		const cleaned = [];
		if (dec.polygons) {
			for (const p of dec.polygons) {
				try {
					cleaned.push({ ring: M.cleanRing(p.exterior.enu), hint: "exterior" });
					for (const h of p.holes) cleaned.push({ ring: M.cleanRing(h.enu), hint: "hole" });
				} catch { /* deferred features tested separately */ }
			}
		} else if (dec.rings) {
			for (const r of dec.rings) { try { cleaned.push({ ring: M.cleanRing(r.enu), hint: null }); } catch { /* ignore */ } }
		}
		const n = cleaned.length;
		const contains = cleaned.map(() => new Array(n).fill(false));
		for (let i = 0; i < n; i += 1) for (let j = 0; j < n; j += 1) if (i !== j && Math.abs(M.signedArea2(cleaned[i].ring)) > Math.abs(M.signedArea2(cleaned[j].ring)) && cleaned[j].ring.every((p) => M.pointInRing(p, cleaned[i].ring))) contains[i][j] = true;
		const depth = cleaned.map((_, j) => contains.reduce((s, row, i) => s + (i !== j && row[j] ? 1 : 0), 0));
		const exts = [], holes = [];
		for (let i = 0; i < n; i += 1) {
			const isExt = cleaned[i].hint ? cleaned[i].hint === "exterior" : depth[i] % 2 === 0;
			if (isExt) exts.push({ idx: i, ring: M.orientRing(cleaned[i].ring, true) });
			else holes.push({ idx: i, ring: M.orientRing(cleaned[i].ring, false) });
		}
		const polys = exts.map((e) => ({ exterior: e.ring, holes: [] }));
		for (const h of holes) {
			let best = -1, bestArea = Infinity;
			for (let e = 0; e < exts.length; e += 1) {
				if (!h.ring.every((p) => M.pointInRing(p, exts[e].ring))) continue;
				const a = Math.abs(M.signedArea2(exts[e].ring));
				if (a < bestArea) { bestArea = a; best = e; }
			}
			if (best >= 0) polys[best].holes.push(h.ring);
		}
		return polys;
	};
	const inOrOnPolys = (p, polys) => {
		for (const poly of polys) {
			if (onRingBoundary(p, poly.exterior) || poly.holes.some((h) => onRingBoundary(p, h))) return true;
			if (M.pointInRing(p, poly.exterior) && !poly.holes.some((h) => M.pointInRing(p, h))) return true;
		}
		return false;
	};
	const onPolysBoundary = (p, polys) => polys.some((poly) => onRingBoundary(p, poly.exterior) || poly.holes.some((h) => onRingBoundary(p, h)));
	const segSegDist2 = (a, b, c, d) => {
		const inter = () => {
			const o = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
			const o1 = o(a, b, c), o2 = o(a, b, d), o3 = o(c, d, a), o4 = o(c, d, b);
			const sg = (x) => (Math.abs(x) < 1e-9 ? 0 : x > 0 ? 1 : -1);
			return sg(o1) * sg(o2) < 0 && sg(o3) * sg(o4) < 0;
		};
		if (inter()) return 0;
		const pd = (p, x, y) => {
			const dx = y[0] - x[0], dy = y[1] - x[1], l2 = dx * dx + dy * dy;
			if (l2 < 1e-12) return Math.hypot(p[0] - x[0], p[1] - x[1]);
			let t = ((p[0] - x[0]) * dx + (p[1] - x[1]) * dy) / l2; t = Math.max(0, Math.min(1, t));
			return Math.hypot(p[0] - (x[0] + dx * t), p[1] - (x[1] + dy * t));
		};
		return Math.min(pd(a, c, d), pd(b, c, d), pd(c, a, b), pd(d, a, b));
	};
	const rectCorners = (cx, cy, sx, sy) => [[cx - sx / 2, cy - sy / 2], [cx + sx / 2, cy - sy / 2], [cx + sx / 2, cy + sy / 2], [cx - sx / 2, cy + sy / 2]];

	const typedDigest = (values, kind) => {
		const buf = Buffer.alloc(values.length * 4);
		for (let i = 0; i < values.length; i += 1) {
			if (kind === "u32") buf.writeUInt32LE(values[i] >>> 0, i * 4);
			else buf.writeFloatLE(values[i], i * 4);
		}
		return sha256(buf);
	};
	const typedBlockDigest = (m) => {
		const h = sha256;
		const parts = [typedDigest(m.positionsENU, "f32"), typedDigest(m.normalsENU, "f32"), typedDigest(m.uv, "f32"), typedDigest(m.indices, "u32")];
		return h(Buffer.from(parts.join(":")));
	};

	const triArea3 = (t) => {
		const a = t.v[0].p, b = t.v[1].p, c = t.v[2].p;
		const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
		const ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
		const cr = [ab[1] * ac[2] - ab[2] * ac[1], ab[2] * ac[0] - ab[0] * ac[2], ab[0] * ac[1] - ab[1] * ac[0]];
		return 0.5 * Math.hypot(cr[0], cr[1], cr[2]);
	};
	function triangleList(m) {
		const out = [];
		const P = m.positionsENU, N = m.normalsENU, I = m.indices;
		for (const g of m.groups) {
			for (let t = g.firstIndex; t < g.firstIndex + g.count; t += 3) {
				const v = [0, 1, 2].map((k) => {
					const idx = I[t + k];
					return { p: [P[idx * 3], P[idx * 3 + 1], P[idx * 3 + 2]], n: [N[idx * 3], N[idx * 3 + 1], N[idx * 3 + 2]] };
				});
				out.push({ material: g.material, feature: g.feature, v });
			}
		}
		return out;
	}

	const baseFixture = (features, extra = {}) => ({
		schema,
		fixtureId: "synthetic-test",
		originLngLat: fixtures.courtyard.originLngLat,
		projection: fixtures.courtyard.projection,
		kitVersion: kit.kitId,
		features,
		...extra,
	});
	const proj = F.projectionOf(fixtures.courtyard);
	const localToLonLat = (e, n) => F.enuToLonLat(proj, e, n);
	const rectLonLat = (cx, cy, w, h) => rectCorners(cx, cy, w, h).map(([e, n]) => localToLonLat(e, n));
	const idForFamily = (family, heightM) => {
		for (let i = 0; i < 2000; i += 1) {
			const id = `synthetic:p06-${family}-${i}`;
			if (M.visualFamilyFor(id, 0, kit.kitId, heightM) === family) return id;
		}
		throw new Error(`no id for family ${family}`);
	};

	// ------------------------------------------------------------------
	// 4. Frozen real seam block + courtyard/multipart/sloped fixture validation
	// ------------------------------------------------------------------
	const seamMesh = M.buildWorldMesh(fixtures.seam, { expectedKitVersion: kit.kitId, expectedHashes: fixtures.seam.contentHashes });
	check("P06a: seam block builds 3 real whole footprints, 0 gaps", seamMesh.features.length === 3 && seamMesh.gaps.length === 0 && seamMesh.features.every((f) => f.status === "built"), { feats: seamMesh.features.length, gaps: seamMesh.gaps });
	const p05Areas = new Map(meshSample.features.map((f) => [f.featureId, f.footprintAreaM2]));
	const p05Heights = new Map(meshSample.features.map((f) => [f.featureId, f.heightM]));
	for (const f of seamMesh.features) {
		check(`P06a: seam ${f.canonicalId} footprint area matches P05`, Math.abs(f.footprintAreaM2 - p05Areas.get(f.canonicalId)) < 0.05, { built: f.footprintAreaM2, p05: p05Areas.get(f.canonicalId) });
		check(`P06a: seam ${f.canonicalId} height matches P05`, f.heightM === p05Heights.get(f.canonicalId), { built: f.heightM, p05: p05Heights.get(f.canonicalId) });
	}
	const seamBounds = meshSample.bounds;
	check("P06a: seam local-ENU bounds match P05 fixture", ["minE", "maxE", "minN", "maxN", "minU", "maxU"].every((k) => Math.abs(seamMesh.bounds[k] - seamBounds[k]) < 0.05), { built: seamMesh.bounds, p05: seamBounds });

	const courtMesh = M.buildWorldMesh(fixtures.courtyard);
	check("P06a: courtyard builds 1 shell + 1 hole", courtMesh.features.length === 1 && courtMesh.features[0].polygons === 1 && courtMesh.features[0].holes === 1 && courtMesh.gaps.length === 0, courtMesh.features[0]);
	const courtF = courtMesh.features[0];
	check("P06a: courtyard footprint + cap area = 336 m2 (hole subtracted)", Math.abs(courtF.footprintAreaM2 - 336) < 0.05 && Math.abs(courtF.triangulatedAreaM2 - 336) < 0.05 && Math.abs(courtF.roofProjectedAreaM2 - 336) < 0.05, { f: courtF.footprintAreaM2, t: courtF.triangulatedAreaM2, r: courtF.roofProjectedAreaM2 });
	check("P06a: courtyard local bounds match P05 fixture", ["minE", "maxE", "minN", "maxN", "minU", "maxU"].every((k) => Math.abs(courtMesh.bounds[k] - p05Courtyard.bounds[k]) < 0.05), { built: courtMesh.bounds, p05: p05Courtyard.bounds });
	check("P06a: courtyard interior wall normals point into the hole", (() => {
		const holeCenter = [50, 50];
		const tris = triangleList(courtMesh).filter((t) => t.material === "wall" && t.v.every((v) => Math.abs(v.p[0] - 50) < 4.5 && Math.abs(v.p[1] - 50) < 4.5));
		return tris.length > 0 && tris.every((t) => {
			const cx = (t.v[0].p[0] + t.v[1].p[0] + t.v[2].p[0]) / 3, cy = (t.v[0].p[1] + t.v[1].p[1] + t.v[2].p[1]) / 3;
			return (holeCenter[0] - cx) * t.v[0].n[0] + (holeCenter[1] - cy) * t.v[0].n[1] > 0;
		});
	})(), "hole wall normal is not toward courtyard");

	const multiMesh = M.buildWorldMesh(fixtures.multipart);
	const multiF = multiMesh.features[0];
	check("P06a: multipart keeps 3 shells + 1 hole in one feature", multiMesh.features.length === 1 && multiF.polygons === 3 && multiF.holes === 1 && multiF.shells === 3 && multiMesh.gaps.length === 0, { p: multiF.polygons, h: multiF.holes });
	check("P06a: multipart footprint area matches P05 2438.822 m2", Math.abs(multiF.footprintAreaM2 - 2438.822) < 0.1 && Math.abs(multiF.triangulatedAreaM2 - multiF.footprintAreaM2) < 0.05 && Math.abs(multiF.roofProjectedAreaM2 - multiF.footprintAreaM2) < 0.05, { built: multiF.footprintAreaM2, p05: 2438.822 });
	check("P06a: multipart local bounds match P05 fixture", ["minE", "maxE", "minN", "maxN", "minU", "maxU"].every((k) => Math.abs(multiMesh.bounds[k] - p05Multipart.bounds[k]) < 0.08), { built: multiMesh.bounds, p05: p05Multipart.bounds });

	// P05 sloped patch normal handedness / rotating light
	{
		const P = p05Sloped.positionsENU, N = p05Sloped.normalsENU, I = p05Sloped.indices;
		let ok = true;
		for (let t = 0; t < I.length; t += 3) {
			const p0 = [P[I[t] * 3], P[I[t] * 3 + 1], P[I[t] * 3 + 2]];
			const p1 = [P[I[t + 1] * 3], P[I[t + 1] * 3 + 1], P[I[t + 1] * 3 + 2]];
			const p2 = [P[I[t + 2] * 3], P[I[t + 2] * 3 + 1], P[I[t + 2] * 3 + 2]];
			const n = M.triangleNormal(p0, p1, p2);
			if (!n || Math.abs(n[0] * p05Sloped.expectedNormal[0] + n[1] * p05Sloped.expectedNormal[1] + n[2] * p05Sloped.expectedNormal[2] - 1) > 1e-4) ok = false;
		}
		check("P06a: sloped-patch triangleNormal matches P05 expected normal", ok, "normal mismatch");
		const p0 = [P[I[0] * 3], P[I[0] * 3 + 1], P[I[0] * 3 + 2]];
		const p1 = [P[I[1] * 3], P[I[1] * 3 + 1], P[I[1] * 3 + 2]];
		const p2 = [P[I[2] * 3], P[I[2] * 3 + 1], P[I[2] * 3 + 2]];
		const uv = p05Sloped.uv;
		const basis = M.surfaceTangentBasis(p0, p1, p2, [uv[I[0] * 2], uv[I[0] * 2 + 1]], [uv[I[1] * 2], uv[I[1] * 2 + 1]], [uv[I[2] * 2], uv[I[2] * 2 + 1]]);
		check("P06a: sloped-patch tangent handedness cross(Tu,Tv) along normal", basis.handednessSign > 0.99, basis.handednessSign);
		const n = p05Sloped.expectedNormal;
		const dE = n[0] * 0.8 + n[2] * 0.6, dW = n[0] * -0.8 + n[2] * 0.6;
		check("P06a: sloped-patch rotating light flips response", dE > 0 && dW > 0 && Math.abs(dE - dW) > 0.25, { dE, dW });
	}

	// ------------------------------------------------------------------
	// 5. Ring cleaning, degenerate rejection, holes, reversed rings, two shells, narrow wing
	// ------------------------------------------------------------------
	{
		const dupSquare = [[0, 0], [10, 0], [10, 0], [10, 10], [0, 10], [0, 0]];
		const cleaned = M.cleanRing(dupSquare);
		check("P06a: cleanRing removes closing + consecutive duplicates", cleaned.length === 4, cleaned.length);
		for (const [name, ring] of [
			["zero-area", [[0, 0], [5, 0], [10, 0]]],
			["two-points", [[0, 0], [10, 0]]],
			["non-finite", [[0, 0], [10, NaN], [10, 10]]],
			["self-intersecting", [[0, 0], [10, 10], [10, 0], [0, 10]]],
		]) {
			let code = null;
			try { M.cleanRing(ring); } catch (e) { code = e.code; }
			check(`P06a: cleanRing rejects ${name} ring`, Boolean(code), code);
		}
		const degenerate = baseFixture([
			{ canonicalId: "synthetic:valid-box", featureId: "synthetic:valid-box", part: 0, properties: { height: 5 }, heightM: 5, polygons: [{ exterior: rectLonLat(100, 100, 10, 8) }] },
			{ canonicalId: "synthetic:degenerate", featureId: "synthetic:degenerate", part: 0, properties: { height: 5 }, heightM: 5, polygons: [{ exterior: rectLonLat(150, 100, 10, 8).slice(0, 1).map(() => [100, 100]) }] },
		]);
		// construct collinear ring explicitly in lonlat
		const a = localToLonLat(120, 100), b = localToLonLat(130, 100), c = localToLonLat(140, 100);
		degenerate.features[1].polygons = [{ exterior: [a, b, c, a] }];
		const degMesh = M.buildWorldMesh(degenerate);
		check("P06a: degenerate exterior rejected with gap; valid feature still built", degMesh.features.some((f) => f.canonicalId === "synthetic:valid-box" && f.status === "built") && degMesh.features.some((f) => f.canonicalId === "synthetic:degenerate" && f.status === "deferred") && degMesh.gaps.some((g) => g.canonicalId === "synthetic:degenerate" && /degenerate-ring/.test(g.reason)), degMesh.gaps);
		const nonContained = baseFixture([{
			canonicalId: "synthetic:orphan-hole", featureId: "synthetic:orphan-hole", part: 0, properties: { height: 4 }, heightM: 4,
			polygons: [{ exterior: rectLonLat(100, 100, 10, 10), holes: [rectLonLat(130, 100, 3, 3)] }],
		}]);
		const orphanMesh = M.buildWorldMesh(nonContained);
		check("P06a: non-contained hole rejected, shell preserved, gap recorded", orphanMesh.features[0].polygons === 1 && orphanMesh.features[0].holes === 0 && Math.abs(orphanMesh.features[0].footprintAreaM2 - 100) < 0.05 && orphanMesh.gaps.some((g) => g.reason === "hole-not-contained"), { meta: orphanMesh.features[0], gaps: orphanMesh.gaps });
		const reversedCourt = JSON.parse(JSON.stringify(fixtures.courtyard));
		reversedCourt.features[0].ringsLonLat = reversedCourt.features[0].ringsLonLat.map((r) => r.slice().reverse());
		const revMesh = M.buildWorldMesh(reversedCourt);
		check("P06a: reversed exterior + hole normalized to identical geometry", typedBlockDigest(revMesh) === typedBlockDigest(courtMesh) && revMesh.features[0].holes === 1, "digest differs");
		const wingMesh = M.buildWorldMesh(fixtures.narrowWing);
		check("P06a: narrow wing (16x1.2m, reversed input) area 19.2 m2, finite built", wingMesh.features[0].status === "built" && Math.abs(wingMesh.features[0].footprintAreaM2 - 19.2) < 0.01 && Math.abs(wingMesh.features[0].triangulatedAreaM2 - 19.2) < 0.01, wingMesh.features[0]);
		const twoMesh = M.buildWorldMesh(fixtures.twoShells);
		check("P06a: two disjoint shells preserved as one feature, area 121 m2", twoMesh.features[0].polygons === 2 && twoMesh.features[0].shells === 2 && Math.abs(twoMesh.features[0].footprintAreaM2 - 121) < 0.05, twoMesh.features[0]);
		const gableMesh = M.buildWorldMesh(fixtures.gable);
		const gf = gableMesh.features[0];
		check("P06a: gable roof projected area = footprint 112 m2, ridge max z = 10.5", gf.roofType === "gable" && Math.abs(gf.roofProjectedAreaM2 - 112) < 0.05 && Math.abs(gableMesh.bounds.maxU - 10.5) < 0.02, { r: gf.roofProjectedAreaM2, maxU: gableMesh.bounds.maxU });
		const gableTris = triangleList(gableMesh).filter((t) => t.material === "roof-cap");
		check("P06a: gable roof normals point upward and vary across ridge", gableTris.length >= 4 && gableTris.every((t) => t.v[0].n[2] > 0.05) && new Set(gableTris.map((t) => t.v[0].n.map((n) => n.toFixed(3)).join(","))).size >= 2, gableTris.map((t) => t.v[0].n));
		const ridgeZ = gableMesh.bounds.maxU;
		const ridgeAxis = [Math.cos((20 * Math.PI) / 180), Math.sin((20 * Math.PI) / 180)];
		const ridgePerp = [-ridgeAxis[1], ridgeAxis[0]];
		check("P06a: gable ridge line preserves 20-degree ridge direction", (() => {
			const gablePos = gableMesh.positionsENU;
			const nearRidge = [];
			for (let i = 0; i < gablePos.length; i += 3) if (Math.abs(gablePos[i + 2] - ridgeZ) < 0.02) nearRidge.push([gablePos[i], gablePos[i + 1]]);
			return nearRidge.length >= 2 && nearRidge.every((p) => Math.abs((p[0] - 240) * ridgePerp[0] + (p[1] - 120) * ridgePerp[1]) < 0.1);
		})(), "ridge points off expected line");
		check("P06a: gable infill walls close above eave", triangleList(gableMesh).some((t) => t.material === "wall" && t.v.some((v) => v.p[2] > 7.5 + 0.05)), "no gable-end wall above eave");
	}

	// ------------------------------------------------------------------
	// 6. Clipped fragments: detection, no capped cut, whole replacement, neighbour merge
	// ------------------------------------------------------------------
	{
		const edgeMesh = M.buildWorldMesh(fixtures.edge);
		check("P06a: edge-fragment pair deferred (no unreliable reconstruction)", edgeMesh.features.length === 2 && edgeMesh.features.every((f) => f.status === "deferred" && f.clipStatus === "deferred") && edgeMesh.gaps.length === 2 && edgeMesh.gaps.every((g) => g.reason === "clipped-fragment-unreliable"), edgeMesh.gaps);
		check("P06a: edge-fragment pair emits no wall/cap across seam", edgeMesh.triangleCount === 0 && edgeMesh.vertexCount === 0 && edgeMesh.groups.length === 0, { tris: edgeMesh.triangleCount });
		// whole authorised feature replaces clipped fragment with same canonical key
		const seamLon = block.tileEdge.seamLon;
		const fullRing = [[seamLon - 0.00005, 20.19430], [seamLon + 0.00005, 20.19430], [seamLon + 0.00005, 20.19440], [seamLon - 0.00005, 20.19440]];
		const clippedRec = {
			canonicalId: "synthetic:split-whole", featureId: "fragment", part: 0,
			tile: "15/8422/14506", tileConvention: fixtures.seam.features[0].tileConvention,
			polygonsTile: [{ exterior: [[seamLon - 0.00005, 20.19430], [seamLon, 20.19430], [seamLon, 20.19440], [seamLon - 0.00005, 20.19440]].map(([lon, lat]) => F.encodeTilePoint(fixtures.seam.features[0].tileConvention, lon, lat)) }],
			properties: { height: 5 }, heightM: 5,
		};
		const wholeRec = { ...clippedRec, featureId: "whole", tileConvention: undefined, tile: undefined, polygons: [{ exterior: fullRing }], polygonsTile: undefined };
		const wholeMesh = M.buildWorldMesh(baseFixture([clippedRec, wholeRec]));
		check("P06a: authorised whole feature replaces clipped fragment", wholeMesh.features.length === 1 && wholeMesh.features[0].status === "built" && wholeMesh.features[0].clipStatus === "whole" && wholeMesh.gaps.some((g) => g.reason === "clipped-fragment-replaced-by-whole") && wholeMesh.triangleCount > 0, { feats: wholeMesh.features, gaps: wholeMesh.gaps });
		// stable neighbouring pair with matching seam endpoints reconstructs
		const t2 = fixtures.seam.features[0].tileConvention;
		const t3 = fixtures.seam.features.find((f) => f.tile === "15/8423/14506").tileConvention;
		const enc2 = (t, [lon, lat]) => F.encodeTilePoint(t, lon, lat);
		const leftRing = [[seamLon - 0.00005, 20.19430], [seamLon, 20.19430], [seamLon, 20.19440], [seamLon - 0.00005, 20.19440]].map((p) => enc2(t2, p));
		const rightRing = [[seamLon, 20.19430], [seamLon + 0.00005, 20.19430], [seamLon + 0.00005, 20.19440], [seamLon, 20.19440]].map((p) => enc2(t3, p));
		const recLeft = { canonicalId: "synthetic:reconstruct", featureId: "frag-left", part: 0, tile: "15/8422/14506", tileConvention: t2, polygonsTile: [{ exterior: leftRing }], properties: { height: 5 }, heightM: 5 };
		const recRight = { canonicalId: "synthetic:reconstruct", featureId: "frag-right", part: 0, tile: "15/8423/14506", tileConvention: t3, polygonsTile: [{ exterior: rightRing }], properties: { height: 5 }, heightM: 5 };
		const mergedMesh = M.buildWorldMesh(baseFixture([recLeft, recRight]));
		check("P06a: stable neighbour pair reconstructs from matching seam (no seam wall)", mergedMesh.features.length === 1 && mergedMesh.features[0].clipStatus === "reconstructed-from-neighbours" && mergedMesh.features[0].status === "built" && mergedMesh.gaps.length === 0 && mergedMesh.features[0].footprintAreaM2 > 100, { f: mergedMesh.features, gaps: mergedMesh.gaps });
		const mergedTris = triangleList(mergedMesh).filter((t) => t.material === "wall");
		const seamX = (seamLon - block.originLngLat[0]) * MX_DEG;
		check("P06a: reconstructed shell has no wall face along the internal seam", mergedTris.length > 0 && !mergedTris.some((t) => t.v.every((v) => Math.abs(v.p[0] - seamX) < 1e-3)), "wall along seam");
		// mismatching seam endpoints are deferred, never capped
		const recRightBad = JSON.parse(JSON.stringify(recRight));
		recRightBad.polygonsTile[0].exterior[0][1] += 2;
		recRightBad.polygonsTile[0].exterior[3][1] += 2;
		const badMerge = M.buildWorldMesh(baseFixture([recLeft, recRightBad]));
		check("P06a: mismatching seam pair deferred with gaps and no geometry", badMerge.features.every((f) => f.status === "deferred") && badMerge.gaps.length === 2 && badMerge.triangleCount === 0, { gaps: badMerge.gaps, tris: badMerge.triangleCount });
	}

	// ------------------------------------------------------------------
	// 7. Canonical dedupe independent of draw order; sorted output; local ENU
	// ------------------------------------------------------------------
	{
		const shuffled = JSON.parse(JSON.stringify(fixtures.seam));
		shuffled.features = shuffled.features.slice().reverse().map((f) => ({
			...f,
			polygonsTile: f.polygonsTile.map((p) => ({ ...p, exterior: p.exterior.slice().reverse() })),
		}));
		const shufMesh = M.buildWorldMesh(shuffled);
		check("P06a: draw order / ring reversal does not change geometry payload digest", typedBlockDigest(shufMesh) === typedBlockDigest(seamMesh), "digest changed");
		check("P06a: features emitted in canonical sorted order", seamMesh.features.map((f) => `${f.canonicalId}|${f.part}`).join(",") === seamMesh.features.slice().sort((a, b) => a.canonicalId.localeCompare(b.canonicalId) || a.part - b.part).map((f) => `${f.canonicalId}|${f.part}`).join(","), seamMesh.features.map((f) => f.canonicalId));
		const dupFx = JSON.parse(JSON.stringify(fixtures.seam));
		dupFx.features = [...dupFx.features, ...JSON.parse(JSON.stringify(dupFx.features)).map((f) => ({ ...f, featureId: `${f.featureId}-copy` }))];
		const dupMesh = M.buildWorldMesh(dupFx);
		check("P06a: duplicate canonical feature+part deduped independent of draw order", typedBlockDigest(dupMesh) === typedBlockDigest(seamMesh) && dupMesh.features.every((f) => f.duplicateCount === 2), dupMesh.features.map((f) => f.duplicateCount));
		const partFx = JSON.parse(JSON.stringify(fixtures.seam));
		const extraPart = JSON.parse(JSON.stringify(partFx.features[0]));
		extraPart.part = 1;
		partFx.features.push(extraPart);
		const partMesh = M.buildWorldMesh(partFx);
		check("P06a: different part is preserved as a separate feature", partMesh.features.length === 4 && partMesh.features.filter((f) => f.part === 1).length === 1, partMesh.features.map((f) => `${f.canonicalId}|${f.part}`));
		const localFixture = baseFixture([{
			canonicalId: "synthetic:local-enu", featureId: "synthetic:local-enu", part: 0, properties: { height: 6 }, heightM: 6, baseM: 1.5,
			polygons: [{ exterior: rectLonLat(50, 60, 12, 8) }],
		}]);
		const localMesh = M.buildWorldMesh(localFixture);
		check("P06a: local ENU metres about recorded origin + survey base", Math.abs(localMesh.bounds.minE - 44) < 1e-3 && Math.abs(localMesh.bounds.maxE - 56) < 1e-3 && Math.abs(localMesh.bounds.minN - 56) < 1e-3 && Math.abs(localMesh.bounds.maxN - 64) < 1e-3 && Math.abs(localMesh.bounds.minU - 1.5) < 1e-3 && Math.abs(localMesh.bounds.maxU - 7.5) < 1e-3, localMesh.bounds);
	}

	// ------------------------------------------------------------------
	// 8. Universal mesh invariants across every built fixture
	// ------------------------------------------------------------------
	const builtFixtures = { seam: seamMesh, courtyard: courtMesh, multipart: multiMesh, gable: M.buildWorldMesh(fixtures.gable), twoShells: M.buildWorldMesh(fixtures.twoShells), narrowWing: M.buildWorldMesh(fixtures.narrowWing) };
	for (const [name, m] of Object.entries(builtFixtures)) {
		const rep = M.validateBlockMesh(m);
		check(`P06a: ${name} validateBlockMesh (finite, unit normals, index bounds, groups/batches, instance strides)`, rep.ok, rep.errors.slice(0, 3));
		const tris = triangleList(m);
		let badNormal = 0, badWallVert = 0, badCapUp = 0, badParapet = 0, badHull = 0;
		for (const t of tris) {
			const n = M.triangleNormal(t.v[0].p, t.v[1].p, t.v[2].p);
			const sn = t.v[0].n;
			if (!n || Math.abs(n[0] * sn[0] + n[1] * sn[1] + n[2] * sn[2] - 1) > 2e-3) badNormal += 1;
			if (t.material === "wall" && Math.abs(sn[2]) > 1e-3) badWallVert += 1;
			if (t.material === "roof-cap" && !(sn[2] > 0.01)) badCapUp += 1;
			for (const v of t.v) if (t.material === "parapet" && Math.abs(v.n[2]) > 1e-3) badParapet += 1;
		}
		check(`P06a: ${name} triangle winding matches stored unit normals`, badNormal === 0, badNormal);
		check(`P06a: ${name} wall normals horizontal; roof-cap upward; parapet faces vertical`, badWallVert === 0 && badCapUp === 0 && badParapet === 0, { badWallVert, badCapUp, badParapet });
		// Coincident triangle check (duplicate shells / z-fighting faces).
		const seen = new Set();
		let coincident = 0;
		for (const t of tris) {
			const key = t.v.map((v) => v.p.map((c) => Math.round(c * 1000)).join(",")).sort().join("|") + ":" + t.material;
			if (seen.has(key)) coincident += 1;
			seen.add(key);
		}
		check(`P06a: ${name} has no coincident shells/triangles`, coincident === 0, coincident);
		// Every vertex inside/on its footprint hull (no footprint enlargement).
		for (const feat of m.features) {
			if (feat.status !== "built") continue;
			const polys = footprintPolygons(m === builtFixtures.seam ? fixtures.seam : fixtures[name === "twoShells" ? "twoShells" : name === "narrowWing" ? "narrowWing" : name === "courtyard" ? "courtyard" : name === "multipart" ? "multipart" : name === "gable" ? "gable" : null], feat.canonicalId);
			for (const g of m.groups.filter((g) => g.feature === feat.canonicalId)) {
				for (let t = g.firstIndex; t < g.firstIndex + g.count; t += 3) {
					for (let k = 0; k < 3; k += 1) {
						const idx = m.indices[t + k];
						const p = [m.positionsENU[idx * 3], m.positionsENU[idx * 3 + 1]];
						if (!inOrOnPolys(p, polys)) badHull += 1;
					}
				}
			}
		}
		check(`P06a: ${name} geometry stays within footprint hull (no enlargement)`, badHull === 0, badHull);
		// Wall outward orientation vs footprint solid.
		let badOut = 0;
		for (const t of tris.filter((x) => x.material === "wall")) {
			const cx = (t.v[0].p[0] + t.v[1].p[0] + t.v[2].p[0]) / 3;
			const cy = (t.v[0].p[1] + t.v[1].p[1] + t.v[2].p[1]) / 3;
			const n = t.v[0].n;
			const polys = footprintPolygons(
				m === builtFixtures.seam ? fixtures.seam : fixtures[name === "twoShells" ? "twoShells" : name === "narrowWing" ? "narrowWing" : name === "courtyard" ? "courtyard" : name === "multipart" ? "multipart" : "gable"],
				t.feature,
			);
			const inside = inOrOnPolys([cx - n[0] * 0.02, cy - n[1] * 0.02], polys);
			const outside = !inOrOnPolys([cx + n[0] * 0.02, cy + n[1] * 0.02], polys);
			if (!inside || !outside) badOut += 1;
		}
		check(`P06a: ${name} wall normals face outward from solid footprint`, badOut === 0, badOut);
		for (const f of m.features) {
			if (f.status !== "built") continue;
			check(`P06a: ${name} ${f.canonicalId} cap/roof projected area = footprint`, Math.abs(f.triangulatedAreaM2 - f.footprintAreaM2) < Math.max(1e-3, f.footprintAreaM2 * 1e-4) && Math.abs(f.roofProjectedAreaM2 - f.footprintAreaM2) < Math.max(1e-3, f.footprintAreaM2 * 1e-4), { f: f.footprintAreaM2, t: f.triangulatedAreaM2, r: f.roofProjectedAreaM2 });
			check(`P06a: ${name} ${f.canonicalId} groups bounded by material (not per window)`, m.groups.filter((g) => g.feature === f.canonicalId).length <= M.MATERIAL_ORDER.length, m.groups.filter((g) => g.feature === f.canonicalId).length);
		}
		// batches contiguous and each material appears in one batch
		const mats = m.batches.map((b) => b.material);
		check(`P06a: ${name} material batches contiguous/unique`, new Set(mats).size === mats.length && m.batches.every((b, i) => i === 0 || m.batches[i - 1].firstIndex + m.batches[i - 1].count === b.firstIndex), m.batches);
		check(`P06a: ${name} feature ids in groups exist`, m.groups.every((g) => m.features.some((f) => f.canonicalId === g.feature)), "unknown group feature");
	}

	// ------------------------------------------------------------------
	// 9. Genuine recessed openings, terrace, slab edges, material-only fallback
	// ------------------------------------------------------------------
	{
		const concreteId = idForFamily("concrete", 9);
		const boxFeature = (id, over = {}) => ({
			canonicalId: id, featureId: id, part: 0, properties: { height: 9 }, heightM: 9, floorCount: 3,
			polygons: [{ exterior: rectLonLat(100, 100, 14, 8) }],
			...over,
		});
		const boxFx = baseFixture([boxFeature(concreteId)]);
		const boxMesh = M.buildWorldMesh(boxFx);
		const bf = boxMesh.features[0];
		check("P06a: concrete box builds recessed openings with reliable floors", bf.family === "concrete" && bf.openingMode === "recessed" && bf.openings.length > 0 && boxMesh.gaps.length === 0, { fam: bf.family, mode: bf.openingMode, n: bf.openings.length });
		const ops = bf.openings;
		const P = M.ART_PARAMETERS;
		let badRange = 0, badMargin = 0, badPier = 0, badFloor = 0, badV = 0;
		for (const o of ops) {
			if (!(o.insetM >= P.insetMinM - 1e-9 && o.insetM <= P.insetMaxM + 1e-9)) badRange += 1;
			if (!(o.bayWidthM >= P.bayMinM - 1e-6 && o.bayWidthM <= P.bayMaxM + 1e-6)) badRange += 1;
			if (!(o.u0M >= P.cornerMarginM - 1e-6 && o.edgeLengthM - o.u1M >= P.cornerMarginM - 1e-6)) badMargin += 1;
			if (!(o.widthM >= P.minOpeningWidthM - 1e-6 && o.widthM > 0 && o.heightM >= P.minOpeningHeightM - 1e-6)) badRange += 1;
			if (!(o.floor >= 0 && o.floor < bf.floorCount && o.v0M >= 0 && o.v1M <= bf.heightM + 1e-6)) badV += 1;
		}
		// group by ring/edge/floor and check whole bays + pier gaps
		const byEdge = new Map();
		for (const o of ops) {
			const k = `${o.ringKind}:${o.edgeIndex}`;
			if (!byEdge.has(k)) byEdge.set(k, []);
			byEdge.get(k).push(o);
		}
		for (const [, list] of byEdge) {
			const baysPerFloor = new Map();
			for (const o of list) {
				if (!baysPerFloor.has(o.floor)) baysPerFloor.set(o.floor, []);
				baysPerFloor.get(o.floor).push(o);
			}
			if (baysPerFloor.size !== bf.floorCount) badFloor += 1;
			for (const [, floorOps] of baysPerFloor) {
				floorOps.sort((a, b) => a.u0M - b.u0M);
				for (let i = 0; i < floorOps.length; i += 1) {
					if (i > 0 && floorOps[i].u0M - floorOps[i - 1].u1M < P.minPierM - 1e-6) badPier += 1;
					if (floorOps[i].bay !== i) badFloor += 1;
					if (Math.abs(floorOps[i].bayWidthM - floorOps[0].bayWidthM) > 1e-6) badFloor += 1;
				}
				// whole bays fit: equal bay count on each floor of an edge
				const bays = floorOps.length;
				const usable = list[0].edgeLengthM - 2 * P.cornerMarginM;
				if (Math.abs(usable / bays - floorOps[0].bayWidthM) > 1e-4) badFloor += 1;
			}
		}
		check("P06a: opening parameters inside starting-art bounds (bay 2.5-4m, inset 0.15-0.45m, margin >=0.35m)", badRange === 0 && badMargin === 0, { badRange, badMargin });
		check("P06a: openings keep intact piers/corners >=0.35m and whole bays per edge/floor", badPier === 0 && badFloor === 0, { badPier, badFloor });
		check("P06a: openings honour floors and stay within wall height", badV === 0, badV);

		const tris = triangleList(boxMesh);
		// Front wall face area equals perimeter*height minus opening areas.
		const extRing = rectLonLat(100, 100, 14, 8).map((ll) => F.lonLatToENU(proj, ll[0], ll[1]));
		const perimeter = extRing.reduce((s, a, i) => s + Math.hypot(extRing[(i + 1) % extRing.length][0] - a[0], extRing[(i + 1) % extRing.length][1] - a[1]), 0);
		const openingArea = ops.reduce((s, o) => s + o.widthM * o.heightM, 0);
		const frontArea = tris.filter((t) => (t.material === "wall" || t.material === "slab-edge") && Math.abs(t.v[0].n[2]) < 1e-3).reduce((s, t) => s + triArea3(t), 0);
		check("P06a: wall face cut into opaque strips around openings (area balance)", Math.abs(frontArea - (perimeter * 9 - openingArea)) < 0.05, { frontArea, expected: perimeter * 9 - openingArea });

		// Per-opening back plane / jambs / sill / lintel geometry.
		let backOk = 0, sidesOk = 0, wallOverHole = 0;
		for (const o of ops) {
			const s = o.edgeStartENU, e = o.edgeEndENU;
			const len = Math.hypot(e[0] - s[0], e[1] - s[1]);
			const t = [(e[0] - s[0]) / len, (e[1] - s[1]) / len];
			const n = o.normalENU;
			const signedDist = (p) => (p[0] - s[0]) * n[0] + (p[1] - s[1]) * n[1];
			const uvOf = (p) => [(p[0] - s[0]) * t[0] + (p[1] - s[1]) * t[1], p[2]];
			// no opaque wall/slab triangle covering the opening centre on the front plane
			const uc = (o.u0M + o.u1M) / 2, vc = (o.v0M + o.v1M) / 2;
			const covering = tris.filter((tri) => {
				if (tri.material !== "wall" && tri.material !== "slab-edge") return false;
				if (Math.abs(tri.v[0].n[0] * n[0] + tri.v[0].n[1] * n[1] - 1) > 1e-3) return false;
				if (tri.v.some((v) => Math.abs(signedDist(v.p)) > 1e-4)) return false;
				const a = uvOf(tri.v[0].p), b = uvOf(tri.v[1].p), c = uvOf(tri.v[2].p);
				const area2 = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
				const s1 = ((b[0] - a[0]) * (vc - a[1]) - (b[1] - a[1]) * (uc - a[0])) * Math.sign(area2);
				const s2 = ((c[0] - b[0]) * (vc - b[1]) - (c[1] - b[1]) * (uc - b[0])) * Math.sign(area2);
				const s3 = ((a[0] - c[0]) * (vc - c[1]) - (a[1] - c[1]) * (uc - c[0])) * Math.sign(area2);
				return s1 >= -1e-7 && s2 >= -1e-7 && s3 >= -1e-7;
			});
			if (covering.length) wallOverHole += 1;
			const ish = tris.filter((tri) => tri.material === "interior-shadow");
			const inOpening = (tri) => tri.v.every((v) => {
				const [u, vv] = uvOf(v.p);
				return u >= o.u0M - 1e-4 && u <= o.u1M + 1e-4 && vv >= o.v0M - 1e-4 && vv <= o.v1M + 1e-4 && signedDist(v.p) <= 1e-4 && signedDist(v.p) >= -o.insetM - 1e-4;
			});
			const backTris = ish.filter((tri) => inOpening(tri) && tri.v[0].n[0] * n[0] + tri.v[0].n[1] * n[1] > 0.999 && tri.v.every((v) => Math.abs(signedDist(v.p) + o.insetM) < 1e-4));
			const backArea = backTris.reduce((acc, tri) => acc + triArea3(tri), 0);
			if (Math.abs(backArea - o.widthM * o.heightM) < 0.02) backOk += 1;
			const sideMat = (tri) => (o.terrace && tri.material === "slab-edge" && tri.v[0].n[2] > 0.999 ? true : tri.material === "interior-shadow");
			const candidates = tris.filter((tri) => inOpening(tri) && sideMat(tri) && Math.abs(signedDist(tri.v[0].p)) <= o.insetM + 0.01);
			const findSide = (nx, ny, nz) => candidates.some((tri) => {
				if (tri.v[0].n[0] * nx + tri.v[0].n[1] * ny + tri.v[0].n[2] * nz < 0.999) return false;
				const ds = tri.v.map((v) => signedDist(v.p));
				return Math.min(...ds) < -o.insetM + 0.03 && Math.max(...ds) > -0.03;
			});
			const hasLeft = findSide(t[0], t[1], 0), hasRight = findSide(-t[0], -t[1], 0), hasSill = findSide(0, 0, 1), hasLintel = findSide(0, 0, -1);
			if (hasLeft && hasRight && hasSill && hasLintel) sidesOk += 1;
		}
		check("P06a: no wall face over any opening (opaque face cut out)", wallOverHole === 0, wallOverHole);
		check("P06a: recessed back plane at inset 0.15-0.45m matches every opening area", backOk === ops.length, { backOk, total: ops.length });
		check("P06a: recess jambs/sill/lintel connect front rim to inset back plane", sidesOk === ops.length, { sidesOk, total: ops.length });

		// Terrace + slab edges within hull for concrete.
		check("P06a: concrete family has inset terrace + thin slab-edge bands", ops.some((o) => o.terrace && o.insetM >= 0.3 && o.insetM <= P.insetMaxM) && (bf.materialTriangles["slab-edge"] ?? 0) > 0 && (bf.materialTriangles["interior-shadow"] ?? 0) > 0, { terrace: ops.filter((o) => o.terrace).length, mt: bf.materialTriangles });
		const terraceOps = ops.filter((o) => o.terrace);
		const nonTerraceOps = ops.filter((o) => !o.terrace && o.ringKind === "exterior");
		check("P06a: terrace recess is deeper than normal openings on same family", terraceOps.length > 0 && nonTerraceOps.length > 0 && terraceOps[0].insetM > Math.min(...nonTerraceOps.map((o) => o.insetM)), { t: terraceOps[0]?.insetM, n: nonTerraceOps[0]?.insetM });

		// Material-only fallback when floors ambiguous or missing.
		for (const [label, over] of [["missing floors", { floorCount: null }], ["ambiguous floor rhythm", { floorCount: 5 }]]) {
			const fb = M.buildWorldMesh(baseFixture([boxFeature(`${concreteId}-${label.replace(/\s+/g, "-")}`, over)]));
			const f = fb.features[0];
			check(`P06a: material-only fallback (${label})`, f.openingMode === "material-only" && f.openings.length === 0 && !f.materialTriangles["interior-shadow"] && !f.materialTriangles["slab-edge"], { mode: f.openingMode, mt: f.materialTriangles });
			const fTris = triangleList(fb);
			const front = fTris.filter((t) => (t.material === "wall" || t.material === "slab-edge") && Math.abs(t.v[0].n[2]) < 1e-3).reduce((s, t) => s + triArea3(t), 0);
			check(`P06a: material-only wall face intact (${label})`, Math.abs(front - perimeter * 9) < 0.05, { front, expected: perimeter * 9 });
		}

		// Family-specific rules
		const plasterId = idForFamily("plaster", 9);
		const quietId = idForFamily("quiet", 9);
		const plasterMesh = M.buildWorldMesh(baseFixture([boxFeature(plasterId)]));
		const pf = plasterMesh.features[0];
		check("P06a: plaster family uses deep reveals (inset >=0.35m), no slab bands/terrace", pf.family === "plaster" && pf.openingMode === "recessed" && pf.openings.length > 0 && pf.openings.every((o) => o.insetM >= 0.35 && o.insetM <= P.insetMaxM) && !pf.openings.some((o) => o.terrace) && !pf.materialTriangles["slab-edge"], pf.materialTriangles);
		const quietMesh = M.buildWorldMesh(baseFixture([boxFeature(quietId)]));
		const qf = quietMesh.features[0];
		check("P06a: quiet family stays material-only/quiet (no recess/slab/props/parapet)", qf.family === "quiet" && qf.openingMode === "material-only" && !qf.materialTriangles["interior-shadow"] && !qf.materialTriangles["slab-edge"] && qf.props.length === 0 && qf.parapet === false, qf);
	}

	// ------------------------------------------------------------------
	// 10. Seeded variation independent of zoom/locale/selection/order
	// ------------------------------------------------------------------
	{
		const id = idForFamily("plaster", 9);
		const fx = baseFixture([{ canonicalId: id, featureId: id, part: 0, properties: { height: 9 }, heightM: 9, floorCount: 3, polygons: [{ exterior: rectLonLat(100, 100, 14, 8) }] }]);
		const base = M.buildWorldMesh(fx);
		const variants = [
			["zoom 12", { zoom: 12 }], ["zoom 17", { zoom: 17 }], ["locale es", { locale: "es" }], ["locale en", { locale: "en" }],
			["selection other", { selection: "else" }], ["all context ignored", { zoom: 19, locale: "es", selection: "other" }],
		];
		for (const [label, opts] of variants) {
			const m = M.buildWorldMesh(fx, opts);
			check(`P06a: seeded output stable across ${label}`, typedBlockDigest(m) === typedBlockDigest(base) && m.features[0].seed === base.features[0].seed && m.features[0].family === base.features[0].family, label);
		}
		check("P06a: seeded output stable across reload", typedBlockDigest(M.buildWorldMesh(fx)) === typedBlockDigest(base), "reload differs");
		const otherKit = M.buildWorldMesh(fx, { kitVersion: `${kit.kitId}-testkit` });
		check("P06a: kit version changes feature seed/variation", otherKit.features[0].seed !== base.features[0].seed, { a: base.features[0].seed, b: otherKit.features[0].seed });
		const families = new Set();
		for (let i = 0; i < 40; i += 1) families.add(M.visualFamilyFor(`synthetic:vary-${i}`, 0, kit.kitId, 9));
		check("P06a: visual families cover all three compatible families deterministically", ["plaster", "concrete", "quiet"].every((f) => families.has(f)), [...families]);
		check("P06a: featureSeed separates part and canonical identity", M.featureSeed("a", 0, "k") !== M.featureSeed("a", 1, "k") && M.featureSeed("a", 0, "k") !== M.featureSeed("b", 0, "k"), "seed collision");
	}

	// ------------------------------------------------------------------
	// 11. Roof props: collision rules, sparsity, instance strides, neutral palette
	// ------------------------------------------------------------------
	{
		const deck = { exterior: [[0, 0], [20, 0], [20, 20], [0, 20]], holes: [] };
		const holeDeck = { exterior: [[0, 0], [20, 0], [20, 20], [0, 20]], holes: [[[9, 9], [9, 11], [11, 11], [11, 9]]] };
		const neighbor = { exterior: [[12, 0], [20, 0], [20, 20], [12, 20]], holes: [] };
		const ctxBase = { deckPoly: deck, neighbors: [], placed: [], roofType: "flat" };
		check("P06a: prop placement permits a fitting footprint", M.evaluatePropPlacement({ cx: 5, cy: 5, sx: 1, sy: 1 }, ctxBase).ok === true, M.evaluatePropPlacement({ cx: 5, cy: 5, sx: 1, sy: 1 }, ctxBase));
		const nearEdge = M.evaluatePropPlacement({ cx: 0.8, cy: 5, sx: 1, sy: 1 }, ctxBase);
		check("P06a: prop rejected outside setback envelope", !nearEdge.ok && nearEdge.reasons.includes("setback-or-hole"), nearEdge);
		const nearHole = M.evaluatePropPlacement({ cx: 8.2, cy: 10, sx: 1, sy: 1 }, { ...ctxBase, deckPoly: holeDeck });
		check("P06a: prop rejected inside hole/setback around hole", !nearHole.ok && nearHole.reasons.includes("setback-or-hole"), nearHole);
		const nearNeighbor = M.evaluatePropPlacement({ cx: 11.5, cy: 10, sx: 0.8, sy: 0.8 }, { ...ctxBase, neighbors: [neighbor] });
		check("P06a: prop rejected against neighbour footprint clearance", !nearNeighbor.ok && nearNeighbor.reasons.includes("neighbour"), nearNeighbor);
		const placed = [{ cx: 5, cy: 5, sx: 1, sy: 1 }];
		const nearProp = M.evaluatePropPlacement({ cx: 5.5, cy: 5, sx: 1, sy: 1 }, { ...ctxBase, placed });
		check("P06a: prop rejected against neighbouring prop clearance", !nearProp.ok && nearProp.reasons.includes("neighbouring-prop"), nearProp);
		const ridge = M.evaluatePropPlacement({ cx: 5, cy: 5, sx: 1, sy: 1 }, { ...ctxBase, roofType: "gable" });
		check("P06a: prop rejected on gable roof (ridge exclusion)", !ridge.ok && ridge.reasons.includes("ridge-exclusion"), ridge);
		// Builder-level props: sparsity, allowed kinds, inside hull/setback, transforms match metadata
		const sparseFeats = [];
		for (let i = 0; i < 30; i += 1) {
			const id = `synthetic:roof-${i}`;
			const cx = 40 + (i % 6) * 24, cy = 40 + Math.floor(i / 6) * 24;
			sparseFeats.push({ canonicalId: id, featureId: id, part: 0, properties: { height: 6 }, heightM: 6, floorCount: null, polygons: [{ exterior: rectLonLat(cx, cy, 9, 8) }] });
		}
		const sparseFx = baseFixture(sparseFeats);
		const sparseMesh = M.buildWorldMesh(sparseFx);
		const allProps = sparseMesh.features.flatMap((f) => f.props);
		const quietRoofs = sparseMesh.features.filter((f) => f.props.length === 0).length;
		check("P06a: roof props sparse (<=2/roof) and some roofs quiet", allProps.length <= sparseMesh.features.length * M.ART_PARAMETERS.maxPropsPerRoof && quietRoofs > 0 && allProps.length > 0, { props: allProps.length, quietRoofs, roofs: sparseMesh.features.length });
		check("P06a: prop kinds limited to vent/tank/shade (no pools/amenities)", allProps.every((p) => ["vent", "tank", "shade"].includes(p.kind)) && !/pool|amenity|palapa|listing/i.test(JSON.stringify(allProps)), [...new Set(allProps.map((p) => p.kind))]);
		const inst = sparseMesh.instances[0];
		check("P06a: prop instances have stride-16 transforms + seeds matching metadata", Boolean(inst) && inst.family === "roof-prop" && inst.transforms instanceof Float32Array && inst.seeds instanceof Uint32Array && inst.transforms.length === allProps.length * 16 && inst.seeds.length === allProps.length && allProps.every((p, i) => p.transformIndex === i && inst.seeds[i] === p.seed), { n: allProps.length, t: inst?.transforms?.length });
		check("P06a: prop transforms finite and encode metadata centre/size", sparseMesh.instanceMeta.every((p, i) => {
			const t = inst.transforms.slice(i * 16, i * 16 + 16);
			const baseZ = t[14];
			return t.every(Number.isFinite) && Math.abs(t[0] - p.sizeENU[0]) < 1e-4 && Math.abs(t[5] - p.sizeENU[1]) < 1e-4 && Math.abs(t[10] - p.sizeENU[2]) < 1e-4 && Math.abs(t[12] + p.sizeENU[0] / 2 - p.centerENU[0]) < 1e-4 && Math.abs(t[13] + p.sizeENU[1] / 2 - p.centerENU[1]) < 1e-4 && Math.abs(baseZ + p.sizeENU[2] / 2 - p.centerENU[2]) < 1e-4;
		}), "instance transform mismatch");
		let propViolations = 0;
		for (const f of sparseMesh.features) {
			if (!f.props.length) continue;
			const polys = footprintPolygons(sparseFx, f.canonicalId);
			for (const p of f.props) {
				const corners = rectCorners(p.centerENU[0], p.centerENU[1], p.sizeENU[0], p.sizeENU[1]);
				if (!corners.every((c) => inOrOnPolys(c, polys))) propViolations += 1;
				// min closed-rect distance to footprint boundary rings must respect setback (>=1.2m)
				for (const poly of polys) {
					const cEdges = corners.map((c, i) => [c, corners[(i + 1) % corners.length]]);
					for (const ring of [poly.exterior, ...poly.holes]) {
						for (let i = 0; i < ring.length; i += 1) {
							const a = ring[i], b = ring[(i + 1) % ring.length];
							for (const [p0, p1] of cEdges) if (segSegDist2(p0, p1, a, b) < M.ART_PARAMETERS.propSetbackM - 1e-3) propViolations += 1;
						}
					}
				}
			}
		}
		check("P06a: placed prop footprints inside envelope with full setback from outer/holes", propViolations === 0, propViolations);
		check("P06a: gable fixture emits zero roof props", M.buildWorldMesh(fixtures.gable).instanceMeta.length === 0 && M.buildWorldMesh(fixtures.gable).features[0].props.length === 0, "gable prop present");
		// seam block props finite/in hull
		check("P06a: seam block prop transforms validate", seamMesh.instanceMeta.length >= 1 && M.validateBlockMesh(seamMesh).ok, seamMesh.instanceMeta.length);
		// neutral roof ramp + tan walls
		const hexToRgb = (hex) => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
		const toLinear = (c) => { const s = c / 255; return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); };
		const rgbToLab = (rgb) => {
			const r = toLinear(rgb[0]), g = toLinear(rgb[1]), b = toLinear(rgb[2]);
			const X = (0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047;
			const Y = (0.2126729 * r + 0.7151522 * g + 0.072175 * b) / 1.0;
			const Z = (0.0193339 * r + 0.119192 * g + 0.9503041 * b) / 1.08883;
			const f = (t) => (t > 0.008856451679 ? Math.cbrt(t) : 7.787037 * t + 16 / 116);
			const fx2 = f(X), fy = f(Y), fz = f(Z);
			return [116 * fy - 16, 500 * (fx2 - fy), 200 * (fy - fz)];
		};
		const labs = M.NEUTRAL_ROOF_RAMP.map((h) => rgbToLab(hexToRgb(h)));
		check("P06a: neutral roof ramp >=22 levels, L* 68-96, |a*|,|b*| < 3", M.NEUTRAL_ROOF_RAMP.length >= 22 && new Set(M.NEUTRAL_ROOF_RAMP).size >= 22 && labs.every(([L, a, b]) => L >= 67.8 && L <= 96.2 && Math.abs(a) < 3 && Math.abs(b) < 3), { n: M.NEUTRAL_ROOF_RAMP.length, L: [Math.min(...labs.map((x) => x[0])), Math.max(...labs.map((x) => x[0]))] });
		for (const m of ["roof-cap", "parapet", "roof-prop"]) {
			const lab = rgbToLab(hexToRgb(M.MATERIAL_ALBEDO[m]));
			check(`P06a: albedo ${m} neutral (|a*|,|b*| < 3, L* in 68-96)`, lab[0] >= 67.8 && lab[0] <= 96.2 && Math.abs(lab[1]) < 3 && Math.abs(lab[2]) < 3, lab);
		}
		const wallLab = rgbToLab(hexToRgb(M.MATERIAL_ALBEDO.wall));
		const wallTans = M.WALL_TAN_RAMP.map((h) => rgbToLab(hexToRgb(h)));
		check("P06a: wall albedo/ramp remains tan (b* positive)", wallLab[2] > MATERIAL_TAN_WALL_B_MIN && wallTans.some((l) => l[2] > MATERIAL_TAN_WALL_B_MIN), { wall: wallLab, rampMaxB: Math.max(...wallTans.map((l) => l[2])) });
	}

	// ------------------------------------------------------------------
	// 12. Payload digests of typed arrays, unknown height, deterministic failures
	// ------------------------------------------------------------------
	{
		const d1 = { p: typedDigest(seamMesh.positionsENU, "f32"), n: typedDigest(seamMesh.normalsENU, "f32"), u: typedDigest(seamMesh.uv, "f32"), i: typedDigest(seamMesh.indices, "u32"), block: typedBlockDigest(seamMesh) };
		const seam2 = M.buildWorldMesh(fixtures.seam);
		const d2 = { p: typedDigest(seam2.positionsENU, "f32"), n: typedDigest(seam2.normalsENU, "f32"), u: typedDigest(seam2.uv, "f32"), i: typedDigest(seam2.indices, "u32"), block: typedBlockDigest(seam2) };
		check("P06a: typed-array payload digests stable across reload", JSON.stringify(d1) === JSON.stringify(d2) && /^[0-9a-f]{64}$/.test(d1.block), d1);
		check("P06a: payload arrays are typed (Float32 positions/normals/uv, Uint32 indices)", seamMesh.positionsENU instanceof Float32Array && seamMesh.normalsENU instanceof Float32Array && seamMesh.uv instanceof Float32Array && seamMesh.indices instanceof Uint32Array, "wrong constructor");
		const noParapet = M.buildWorldMesh(fixtures.seam, { parapets: false });
		check("P06a: typed digest changes when geometry changes (parapets off)", typedBlockDigest(noParapet) !== d1.block && noParapet.triangleCount !== seamMesh.triangleCount, { on: seamMesh.triangleCount, off: noParapet.triangleCount });
		const noProps = M.buildWorldMesh(fixtures.seam, { props: false });
		check("P06a: props toggle changes instance count without altering shell digest when no props geometry", noProps.instanceMeta.length === 0 && seamMesh.instanceMeta.length > 0 && typedBlockDigest(noProps) === d1.block, { inst: seamMesh.instanceMeta.length });

		const unknownMesh = M.buildWorldMesh(fixtures.unknown);
		const uf = unknownMesh.features[0];
		check("P06a: unknown height stays unknown — no geometry, no invented storeys, gap recorded", unknownMesh.features.length === 1 && uf.status === "deferred" && uf.heightStatus === "unknown" && uf.heightM === null && uf.openingMode === "deferred" && unknownMesh.gaps.some((g) => g.reason === "unknown-height") && unknownMesh.triangleCount === 0 && unknownMesh.vertexCount === 0 && unknownMesh.instanceMeta.length === 0, { f: uf, gaps: unknownMesh.gaps, tris: unknownMesh.triangleCount });
		check("P06a: unknown height material metadata has no triangle groups", Object.keys(uf.materialTriangles).length === 0 && unknownMesh.groups.length === 0, uf.materialTriangles);
		const unknownClone = JSON.parse(JSON.stringify(fixtures.unknown));
		delete unknownClone.features[0].heightM;
		delete unknownClone.features[0].properties.height;
		const unk2 = M.buildWorldMesh(unknownClone);
		check("P06a: undefined height is unknown too (no default storey count)", unk2.features[0].heightStatus === "unknown" && unk2.gaps.some((g) => g.reason === "unknown-height") && unk2.triangleCount === 0, unk2.gaps);

		// seed + fixture evidence hashes are deterministic for reproducibility
		check("P06a: fixture index lists synthetic + real provenance", index.fixtures.filter((f) => f.synthetic).length >= 5 && index.fixtures.filter((f) => !f.synthetic).length >= 3, index.fixtures.map((f) => [f.fixtureId, f.synthetic]));
	}

	// ------------------------------------------------------------------
	// 13. Render evidence (when present): metadata/hashes/digests match current builder
	// ------------------------------------------------------------------
	const renderPath = path.join(P06, "renders/render.json");
	if (existsSync(renderPath)) {
		const r = readJson(renderPath);
		check("P06a: render evidence schema + real builder digests", r.schema === "atlas-world-focus/P06/render/1" && r.builder && r.builder.seamPayloadDigest && r.builder.seamPayloadDigest.block === typedBlockDigest(seamMesh) && r.builder.seamPayloadDigest.positions === typedDigest(seamMesh.positionsENU, "f32") && r.builder.seamPayloadDigest.normals === typedDigest(seamMesh.normalsENU, "f32") && r.builder.seamPayloadDigest.uv === typedDigest(seamMesh.uv, "f32") && r.builder.seamPayloadDigest.indices === typedDigest(seamMesh.indices, "u32"), r.builder);
		check("P06a: render evidence has two bearings + clay/albedo frames with current hashes", Array.isArray(r.frames) && r.frames.length >= 4 && r.frames.every((f) => existsSync(path.join(P06, f.file)) && sha256(readFileSync(path.join(P06, f.file))) === f.sha256) && r.frames.some((f) => /bearingA/i.test(f.id) && /clay/i.test(f.id)) && r.frames.some((f) => /bearingB/i.test(f.id) && /clay/i.test(f.id)) && r.frames.some((f) => /albedo/i.test(f.id)), r.frames?.map((f) => f.id));
		check("P06a: render evidence declarations honest (clay/untextured, missing sheets blocked, lit separate)", /clay/i.test(r.status?.label ?? "") && /untextured/i.test(r.status?.limitations ?? "") && /BLOCKED/.test(JSON.stringify(r.blockedArtSheets ?? "")) && r.colorChecks?.litRoofClustersSeparate === true && r.colorChecks?.albedoRoof?.status === "PASS", { status: r.status, color: r.colorChecks });
	} else {
		unverified.push("P06 render evidence not yet generated — UNVERIFIED");
	}
	return { seamMesh, courtMesh, multiMesh, typedDigest, typedBlockDigest };
}

// Local constants used only by the synthetic clipped-seam test.
const MX_DEG = 111320.0 * Math.cos((20.2 * Math.PI) / 180);
