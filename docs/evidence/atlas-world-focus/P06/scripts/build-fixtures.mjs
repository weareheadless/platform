#!/usr/bin/env node
/**
 * P06a — derive footprint input fixtures from the frozen P05 evidence (deterministic, no network).
 *
 *   node docs/evidence/atlas-world-focus/P06/scripts/build-fixtures.mjs
 *
 * Reads only P05 frozen files, reconstructs the wall-shell rings of the frozen mesh fixtures
 * back into lon/lat (inverse of the recorded projection), adds explicitly labelled synthetic
 * gable / two-shell / narrow-wing / unknown-height fixtures, and writes P06 footprint inputs
 * under docs/evidence/atlas-world-focus/P06/geometry/fixtures/.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../..");
const P05 = path.join(ROOT, "docs/evidence/atlas-world-focus/P05");
const P06 = path.join(ROOT, "docs/evidence/atlas-world-focus/P06");
const OUT = path.join(P06, "geometry/fixtures");

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));
const readBytes = (p) => readFileSync(p);
const round = (v, d = 9) => Number(v.toFixed(d));

const block = readJson(path.join(P05, "block/block.json"));
const meshSample = readJson(path.join(P05, "block/mesh-sample.json"));
const courtyard = readJson(path.join(P05, "block/fixtures.courtyard.json"));
const multipart = readJson(path.join(P05, "block/fixtures.multipart.json"));
const edgeFragments = readJson(path.join(P05, "block/edge-fragments.json"));
const kit = readJson(path.join(P05, "kit/kit-manifest.json"));

const sourceFiles = {
	"P05/block/block.json": path.join(P05, "block/block.json"),
	"P05/block/mesh-sample.json": path.join(P05, "block/mesh-sample.json"),
	"P05/block/fixtures.courtyard.json": path.join(P05, "block/fixtures.courtyard.json"),
	"P05/block/fixtures.multipart.json": path.join(P05, "block/fixtures.multipart.json"),
	"P05/block/fixtures.sloped-patch.json": path.join(P05, "block/fixtures.sloped-patch.json"),
	"P05/block/edge-fragments.json": path.join(P05, "block/edge-fragments.json"),
	"P05/kit/kit-manifest.json": path.join(P05, "kit/kit-manifest.json"),
};
const contentHashes = Object.fromEntries(Object.entries(sourceFiles).map(([k, p]) => [k, sha256(readBytes(p))]));

const origin = block.originLngLat;
const MX = 111320.0 * Math.cos((20.2 * Math.PI) / 180);
const MY = 110574.0;
const projection = {
	type: "local equirectangular ENU",
	metresPerDegreeLon: MX,
	metresPerDegreeLat: MY,
	latRef: 20.2,
	formula: "E=(lon-lon0)*111320*cos(latRef), N=(lat-lat0)*110574, U=metres above base",
};
const enuToLonLat = ([e, n]) => [round(origin[0] + e / MX, 10), round(origin[1] + n / MY, 10)];
const lonLatToEnu = ([lon, lat]) => [(lon - origin[0]) * MX, (lat - origin[1]) * MY];

function tileConventionFor(tileId) {
	const t = block.tiles.find((x) => x.tile === tileId);
	if (!t) throw new Error(`missing tile ${tileId}`);
	const [lon0, lat0, lon1, lat1] = t.bounds;
	const [z, x, y] = tileId.split("/").map(Number);
	return { tile: tileId, z, x, y, bounds: [lon0, lat0, lon1, lat1], extent: t.extent, yDown: true };
}
function encodeTile(conv, [lon, lat]) {
	const [lon0, lat0, lon1, lat1] = conv.bounds;
	return [round(((lon - lon0) / (lon1 - lon0)) * conv.extent, 9), round(((lat1 - lat) / (lat1 - lat0)) * conv.extent, 9)];
}

function signedArea(ring) {
	let s = 0;
	for (let i = 0; i < ring.length; i += 1) {
		const a = ring[i], b = ring[(i + 1) % ring.length];
		s += a[0] * b[1] - b[0] * a[1];
	}
	return s * 0.5;
}

/** Recover ordered wall-shell rings (ENU) from a P05 mesh fixture. */
function ringsFromFrozenMesh(fixture, featureId) {
	const P = fixture.positionsENU;
	const I = fixture.indices;
	const g = (fixture.groups || []).find((x) => x.material === "wall" && x.feature === featureId);
	if (!g) throw new Error(`no wall group for ${featureId}`);
	const edges = [];
	for (let k = g.firstIndex; k < g.firstIndex + g.count; k += 6) {
		const i0 = I[k], i1 = I[k + 1];
		const a = [P[i0 * 3], P[i0 * 3 + 1], P[i0 * 3 + 2]];
		const b = [P[i1 * 3], P[i1 * 3 + 1], P[i1 * 3 + 2]];
		if (Math.abs(a[2]) > 1e-4 || Math.abs(b[2]) > 1e-4) throw new Error(`wall quad does not start at base for ${featureId}`);
		edges.push([[a[0], a[1]], [b[0], b[1]]]);
	}
	const same = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-4;
	const rings = [];
	let ring = null;
	for (const [a, b] of edges) {
		if (!ring) { ring = [a]; }
		const last = ring[ring.length - 1];
		if (!same(last, a)) throw new Error(`discontinuous wall ring for ${featureId}: ${JSON.stringify(last)} vs ${JSON.stringify(a)}`);
		if (same(b, ring[0])) {
			rings.push(ring);
			ring = null;
		} else {
			ring.push(b);
		}
	}
	if (ring) throw new Error(`unclosed wall ring for ${featureId}`);
	return rings;
}

const blockBounds = block.bboxLonLat;

// ---------------------------------------------------------------------------
// 1. Seam-block real input (3 frozen whole footprints, tile coordinates)
// ---------------------------------------------------------------------------
const seamFeatures = meshSample.features.map((f) => {
	const ringsEnu = ringsFromFrozenMesh(meshSample, f.featureId);
	if (ringsEnu.length !== 1) throw new Error(`expected single shell for ${f.featureId}, got ${ringsEnu.length}`);
	const lonlat = ringsEnu[0].map(enuToLonLat);
	const conv = tileConventionFor(f.tile);
	const tileRing = lonlat.map((ll) => encodeTile(conv, ll));
	return {
		canonicalId: f.featureId,
		featureId: f.featureId,
		part: 0,
		tile: f.tile,
		tileConvention: conv,
		polygonsTile: [{ exterior: tileRing, holes: [] }],
		properties: f.properties,
		heightM: f.heightM,
		heightSource: f.heightSource,
		source: "P05 frozen mesh-sample.json wall shells (recovered via recorded projection inverse)",
		synthetic: false,
		label: `Real footprint ${f.featureId}; height ${f.heightM} m from archive`,
	};
});

const seamFixture = {
	schema: "atlas-world-focus/P06/footprint-fixture/1",
	fixtureId: "seam-block-real",
	description: "Three frozen real seam-block footprints from P05 mesh-sample.json, supplied as tile-coordinate rings (extent 4096, y down) to exercise recorded extent/axis decoding. No floor counts (material-only walls unless a fixture supplies a reliable count).",
	synthetic: false,
	originLngLat: origin,
	projection,
	kitVersion: kit.kitId,
	blockKey: block.blockId,
	boundsLonLat: blockBounds,
	contentHashes,
	features: seamFeatures,
};

// ---------------------------------------------------------------------------
// 2. Courtyard fixture (explicitly synthetic P05 fixture, flat rings to exercise containment)
// ---------------------------------------------------------------------------
const courtFeat = courtyard.features[0];
const courtRings = ringsFromFrozenMesh(courtyard, courtFeat.featureId).map((r) => r.map(enuToLonLat));
const courtyardRingsFromFrozen = courtRings.map((r) => {
	const enu = r.map(lonLatToEnu);
	return { area: Math.abs(signedArea(enu)), ring: r };
});
const courtyardFixture = {
	schema: "atlas-world-focus/P06/footprint-fixture/1",
	fixtureId: "courtyard",
	description: "P05 synthetic 20x20 m footprint with 8x8 m courtyard hole (area 336 m2, height 6 m), supplied as flat lon/lat rings so shells/holes are associated by containment. floorCount=2 is a P06 labelled preview/test parameter to exercise recessed openings; omitting it gives material-only walls.",
	synthetic: true,
	originLngLat: origin,
	projection,
	kitVersion: kit.kitId,
	boundsLonLat: blockBounds,
	contentHashes,
	features: [{
		canonicalId: courtFeat.featureId,
		featureId: courtFeat.featureId,
		part: 0,
		properties: courtFeat.properties,
		heightM: courtFeat.heightM,
		heightSource: courtFeat.heightSource,
		floorCount: 2,
		ringsLonLat: courtyardRingsFromFrozen.map((x) => x.ring),
		synthetic: true,
		label: "SYNTHETIC courtyard fixture from P05; floorCount=2 for P06 recess proof",
	}],
};

// ---------------------------------------------------------------------------
// 3. Multipart fixture (real P05 3-part + 1 hole MultiPolygon, flat rings)
// ---------------------------------------------------------------------------
const multiFeat = multipart.features[0];
const multiRings = ringsFromFrozenMesh(multipart, multiFeat.featureId).map((r) => r.map(enuToLonLat));
const multipartFixture = {
	schema: "atlas-world-focus/P06/footprint-fixture/1",
	fixtureId: "multipart",
	description: "Real P05 3-part MultiPolygon building record (one courtyard hole, 2438.822 m2 footprint, 18.9 m height) supplied as flat lon/lat rings; shells/holes associated by containment. No floorCount: material-only walls.",
	synthetic: false,
	originLngLat: origin,
	projection,
	kitVersion: kit.kitId,
	tile: multipart.provenance.tile,
	contentHashes,
	features: [{
		canonicalId: multiFeat.featureId,
		featureId: multiFeat.featureId,
		part: 0,
		tile: multipart.provenance.tile,
		properties: multiFeat.properties,
		heightM: multiFeat.heightM,
		heightSource: multiFeat.heightSource,
		ringsLonLat: multiRings,
		source: "P05 frozen fixtures.multipart.json (real MultiPolygon footprint)",
		synthetic: false,
	}],
};

// ---------------------------------------------------------------------------
// 4. Edge-fragment pair (real P05 tile-edge fragments, tile coordinates)
// ---------------------------------------------------------------------------
const fragmentFeatures = edgeFragments.fragments.map((fr) => {
	const conv = tileConventionFor(fr.tile);
	const extLonLat = fr.polygonLonLat[0];
	const tileRing = extLonLat.map((ll) => encodeTile(conv, ll));
	return {
		canonicalId: fr.fixtureId,
		featureId: fr.fixtureId,
		part: 0,
		tile: fr.tile,
		tileConvention: conv,
		polygonsTile: [{ exterior: tileRing, holes: [] }],
		properties: edgeFragments.properties,
		heightM: edgeFragments.properties.height,
		heightSource: "archive height property (metres; source default)",
		source: "P05 frozen edge-fragments.json",
		synthetic: false,
		label: "Real tile-edge clipped fragment; builder must detect edge touch and defer rather than cap the seam",
	};
});
const edgeFixture = {
	schema: "atlas-world-focus/P06/footprint-fixture/1",
	fixtureId: "edge-fragments",
	description: "P05 real tile-edge clipped fragment pair at the z15 seam (lon -87.462158203125). Their canonical IDs differ and no authorised whole feature is supplied, so reliable reconstruction is impossible: builder must record gaps and emit no cap along the cut.",
	synthetic: false,
	originLngLat: origin,
	projection,
	kitVersion: kit.kitId,
	boundsLonLat: blockBounds,
	contentHashes,
	features: fragmentFeatures,
};

// ---------------------------------------------------------------------------
// 5. Synthetic gable fixture (ridge direction preserved)
// ---------------------------------------------------------------------------
function rectLonLat(centerE, centerN, widthE, widthN) {
	const corners = [
		[centerE - widthE / 2, centerN - widthN / 2],
		[centerE + widthE / 2, centerN - widthN / 2],
		[centerE + widthE / 2, centerN + widthN / 2],
		[centerE - widthE / 2, centerN + widthN / 2],
	];
	return corners.map(enuToLonLat);
}
const gableFixture = {
	schema: "atlas-world-focus/P06/footprint-fixture/1",
	fixtureId: "gable",
	description: "SYNTHETIC 14 x 8 m building, eave 7.5 m, gable ridge 10.5 m at 20 degrees azimuth, 2 floors for recessed openings. Tests ridge direction, sloped upward normals, enclosed gable ends and projected-area match.",
	synthetic: true,
	originLngLat: origin,
	projection,
	kitVersion: kit.kitId,
	boundsLonLat: blockBounds,
	contentHashes,
	features: [{
		canonicalId: "synthetic:gable-20deg",
		featureId: "synthetic:gable-20deg",
		part: 0,
		properties: { synthetic: true, height: 7.5, source: "synthetic-test-fixture" },
		heightM: 7.5,
		heightSource: "SYNTHETIC fixture height",
		floorCount: 2,
		polygons: [{ exterior: rectLonLat(240, 120, 14, 8), holes: [] }],
		roof: { type: "gable", ridgeHeightM: 10.5, ridgeDirectionDeg: 20 },
		synthetic: true,
		label: "SYNTHETIC gable fixture",
	}],
};

// ---------------------------------------------------------------------------
// 6. Synthetic two-shell fixture + narrow wing fixture
// ---------------------------------------------------------------------------
const twoShellFixture = {
	schema: "atlas-world-focus/P06/footprint-fixture/1",
	fixtureId: "two-shells",
	description: "SYNTHETIC building record with two disjoint exterior shells (8x9 m and 7x7 m), one building, 6.5 m height, 2 floors. Tests all shells preserved and grouped under one feature.",
	synthetic: true,
	originLngLat: origin,
	projection,
	kitVersion: kit.kitId,
	boundsLonLat: blockBounds,
	contentHashes,
	features: [{
		canonicalId: "synthetic:two-shells",
		featureId: "synthetic:two-shells",
		part: 0,
		properties: { synthetic: true, height: 6.5, source: "synthetic-test-fixture" },
		heightM: 6.5,
		heightSource: "SYNTHETIC fixture height",
		floorCount: 2,
		ringsLonLat: [rectLonLat(210, 160, 8, 9), rectLonLat(225, 160, 7, 7)],
		synthetic: true,
		label: "SYNTHETIC two-shell fixture",
	}],
};

const narrowWingFixture = {
	schema: "atlas-world-focus/P06/footprint-fixture/1",
	fixtureId: "narrow-wing",
	description: "SYNTHETIC narrow wing footprint 16 x 1.2 m, height 4.2 m, 1 floor, exterior ring supplied reversed (CW) to test reversed-ring normalisation and narrow triangulation.",
	synthetic: true,
	originLngLat: origin,
	projection,
	kitVersion: kit.kitId,
	boundsLonLat: blockBounds,
	contentHashes,
	features: [{
		canonicalId: "synthetic:narrow-wing",
		featureId: "synthetic:narrow-wing",
		part: 0,
		properties: { synthetic: true, height: 4.2, source: "synthetic-test-fixture" },
		heightM: 4.2,
		heightSource: "SYNTHETIC fixture height",
		floorCount: 1,
		ringsLonLat: [rectLonLat(205, 245, 16, 1.2).reverse()],
		synthetic: true,
		label: "SYNTHETIC narrow wing fixture (reversed exterior ring)",
	}],
};

// ---------------------------------------------------------------------------
// 7. Unknown-height fixture (derived from real seam footprint, height removed)
// ---------------------------------------------------------------------------
const srcForUnknown = seamFeatures[0];
const unknownFixture = {
	schema: "atlas-world-focus/P06/footprint-fixture/1",
	fixtureId: "unknown-height",
	description: "Unknown-height fixture derived from the frozen real seam footprint 15/8422/14506#350 with height removed. Labelled synthetic-derived; builder must emit no walls/caps and no invented storeys; gap reason unknown-height.",
	synthetic: true,
	originLngLat: origin,
	projection,
	kitVersion: kit.kitId,
	boundsLonLat: blockBounds,
	contentHashes,
	features: [{
		canonicalId: "synthetic:unknown-height-derived",
		featureId: "synthetic:unknown-height-derived",
		part: 0,
		tile: srcForUnknown.tile,
		tileConvention: srcForUnknown.tileConvention,
		polygonsTile: srcForUnknown.polygonsTile,
		properties: { source: "derived from P05 seam footprint; height intentionally unknown" },
		heightM: null,
		heightSource: "unknown (height removed for P06 test; no storey invented)",
		source: "derived from P05 mesh-sample.json #350",
		synthetic: true,
		label: "SYNTHETIC-DERIVED unknown-height fixture",
	}],
};

mkdirSync(OUT, { recursive: true });
const fixtures = {
	"seam-block-real.json": seamFixture,
	"courtyard.json": courtyardFixture,
	"multipart.json": multipartFixture,
	"edge-fragments.json": edgeFixture,
	"gable.json": gableFixture,
	"two-shells.json": twoShellFixture,
	"narrow-wing.json": narrowWingFixture,
	"unknown-height.json": unknownFixture,
};
const indexEntries = [];
for (const [name, data] of Object.entries(fixtures)) {
	const text = JSON.stringify(data, null, 2) + "\n";
	const file = path.join(OUT, name);
	writeFileSync(file, text);
	const buf = Buffer.from(text);
	indexEntries.push({ fixtureId: data.fixtureId, file: name, bytes: buf.length, sha256: sha256(buf), synthetic: data.synthetic });
}
const index = {
	schema: "atlas-world-focus/P06/geometry-fixture-index/1",
	derivedFrom: Object.fromEntries(Object.entries(sourceFiles).map(([k, p]) => [k, { sha256: contentHashes[k], bytes: readBytes(p).length }])),
	projection: { originLngLat: origin, ...projection },
	kitVersion: kit.kitId,
	fixtures: indexEntries,
	reproduction: "node docs/evidence/atlas-world-focus/P06/scripts/build-fixtures.mjs",
};
const indexText = JSON.stringify(index, null, 2) + "\n";
writeFileSync(path.join(P06, "geometry/fixture-index.json"), indexText);
console.log(JSON.stringify({ out: path.relative(ROOT, OUT), count: indexEntries.length, indexSha256: sha256(Buffer.from(indexText)) }, null, 2));
