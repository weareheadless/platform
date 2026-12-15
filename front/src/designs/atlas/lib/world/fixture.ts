/**
 * P06 world geometry boundary: fixture validation and source-coordinate decoding.
 *
 * Pure CPU, no DOM, no network, no GL. A fixture is a plain serialisable object that
 * carries the recorded tile convention (extent + axis) and local ENU projection.
 * Nothing here knows about a particular block, tenant, listing or art kit version;
 * those arrive as data and are validated against the caller's expectations.
 */

export type Vec2 = [number, number];
export type Vec3 = [number, number, number];

export type TileConvention = {
	tile?: string;
	z?: number;
	x?: number;
	y?: number;
	/** [lon0, lat0, lon1, lat1] */
	bounds: [number, number, number, number];
	/** MVT tile extent in tile units (typically 4096). */
	extent: number;
	/** True for MVT's y-down tile coordinates. */
	yDown: boolean;
};

export type ProjectionFields = {
	type?: string;
	metresPerDegreeLon: number;
	metresPerDegreeLat: number;
	latRef?: number;
};

export type Projection = {
	originLngLat: [number, number];
	metresPerDegreeLon: number;
	metresPerDegreeLat: number;
	latRef: number | null;
};

export type RoofSpec = {
	type: "flat" | "gable";
	/** Absolute ridge elevation in metres above the feature's base (gable only). */
	ridgeHeightM?: number;
	/** Ridge direction as a local ENU [E, N] vector. */
	ridgeAxis?: [number, number];
	/** Ridge azimuth in degrees from east, counter-clockwise in ENU. */
	ridgeDirectionDeg?: number;
};

export type PolygonInput = {
	exterior: Vec2[];
	holes?: Vec2[][];
};

export type FootprintFeatureInput = {
	/** Stable canonical identity. Dedupe key is canonicalId + part, never draw order. */
	canonicalId?: string;
	featureId?: string;
	part?: number;
	tile?: string | null;
	tileConvention?: TileConvention;
	/** Rings in lon/lat degrees. */
	polygons?: PolygonInput[];
	/** Rings in the recorded tile convention (extent units, recorded axis). */
	polygonsTile?: PolygonInput[];
	/** GeoJSON-like single polygon: [exterior, ...holes] in lon/lat. */
	polygonLonLat?: Vec2[][];
	/** Flat ring list in lon/lat; shells/holes are associated by containment. */
	ringsLonLat?: Vec2[][];
	/** Flat ring list in tile coordinates; shells/holes are associated by containment. */
	ringsTile?: Vec2[][];
	clipped?: boolean;
	properties?: Record<string, unknown>;
	/** Explicit archive height in metres above base. Null/undefined means unknown. */
	heightM?: number | null;
	heightSource?: string;
	/** Reliable floor count; absent/null means ambiguous (material-only treatment). */
	floorCount?: number | null;
	/** Surveyed ground/base elevation of the feature in metres. Default 0. */
	baseM?: number;
	roof?: RoofSpec;
	source?: string;
	synthetic?: boolean;
	label?: string;
};

export type WorldFixtureInput = {
	schema?: string;
	originLngLat: [number, number];
	projection?: ProjectionFields;
	kitVersion?: string;
	revision?: string;
	blockKey?: string;
	boundsLonLat?: [number, number, number, number];
	contentHashes?: Record<string, string>;
	features: FootprintFeatureInput[];
};

export type DecodedRing = {
	enu: Vec2[];
	lonlat: Vec2[];
	/** True when any vertex lies on a tile boundary under its recorded convention. */
	touchesTileEdge: boolean;
};

export type DecodedPolygon = {
	exterior: DecodedRing;
	holes: DecodedRing[];
};

export type DecodedFeature = {
	/** Explicit polygon grouping from the source record, or null for a flat ring list. */
	polygons: DecodedPolygon[] | null;
	/** Flat ring list (shells/holes not yet paired) when the record is flat. */
	rings: DecodedRing[] | null;
	touchesTileEdge: boolean;
};

const isFiniteNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isFiniteVec2 = (p: unknown): p is Vec2 => Array.isArray(p) && p.length === 2 && isFiniteNumber(p[0]) && isFiniteNumber(p[1]);

export function validateTileConvention(t: unknown, label: string, errors: string[]): t is TileConvention {
	if (!t || typeof t !== "object") {
		errors.push(`${label}: tile convention missing`);
		return false;
	}
	const c = t as Partial<TileConvention>;
	if (!Array.isArray(c.bounds) || c.bounds.length !== 4 || !c.bounds.every(isFiniteNumber) || !(c.bounds[0] < c.bounds[2]) || !(c.bounds[1] < c.bounds[3])) {
		errors.push(`${label}: tile bounds [lon0,lat0,lon1,lat1] invalid`);
	}
	if (!isFiniteNumber(c.extent) || !(c.extent > 0) || Math.floor(c.extent) !== c.extent) errors.push(`${label}: tile extent must be a positive integer`);
	if (typeof c.yDown !== "boolean") errors.push(`${label}: tile axis convention yDown must be boolean`);
	if (c.tile !== undefined && typeof c.tile !== "string") errors.push(`${label}: tile id must be string`);
	for (const k of ["z", "x", "y"] as const) if (c[k] !== undefined && (!Number.isInteger(c[k]) || (c[k] as number) < 0)) errors.push(`${label}: tile ${k} invalid`);
	return errors.length === 0;
}

export function projectionOf(fixture: Pick<WorldFixtureInput, "originLngLat" | "projection">): Projection {
	const origin = fixture.originLngLat;
	const p = fixture.projection;
	if (!Array.isArray(origin) || origin.length !== 2 || !isFiniteNumber(origin[0]) || !isFiniteNumber(origin[1])) {
		throw new Error("projection: originLngLat must be [lon, lat] finite");
	}
	if (!p || !isFiniteNumber(p.metresPerDegreeLon) || !isFiniteNumber(p.metresPerDegreeLat) || !(p.metresPerDegreeLon > 0) || !(p.metresPerDegreeLat > 0)) {
		throw new Error("projection: recorded metresPerDegreeLon/metresPerDegreeLat must be positive finite numbers");
	}
	if (p.latRef !== undefined && !isFiniteNumber(p.latRef)) throw new Error("projection: latRef must be finite when present");
	return {
		originLngLat: [origin[0], origin[1]],
		metresPerDegreeLon: p.metresPerDegreeLon,
		metresPerDegreeLat: p.metresPerDegreeLat,
		latRef: p.latRef ?? null,
	};
}

export function lonLatToENU(proj: Projection, lon: number, lat: number): Vec2 {
	if (!isFiniteNumber(lon) || !isFiniteNumber(lat)) throw new Error("coordinate: non-finite lon/lat");
	return [(lon - proj.originLngLat[0]) * proj.metresPerDegreeLon, (lat - proj.originLngLat[1]) * proj.metresPerDegreeLat];
}

export function enuToLonLat(proj: Projection, e: number, n: number): Vec2 {
	if (!isFiniteNumber(e) || !isFiniteNumber(n)) throw new Error("coordinate: non-finite local ENU");
	return [proj.originLngLat[0] + e / proj.metresPerDegreeLon, proj.originLngLat[1] + n / proj.metresPerDegreeLat];
}

/**
 * Decode one MVT-style tile point using the recorded extent, bounds and y-axis convention.
 * yDown=true follows MVT (y grows south); yDown=false follows GeoJSON-style north-up tiles.
 */
export function decodeTilePoint(t: TileConvention, x: number, y: number): Vec2 {
	if (!isFiniteNumber(x) || !isFiniteNumber(y)) throw new Error("tile decode: non-finite tile coordinate");
	if (!(t.extent > 0) || !isFiniteNumber(t.extent)) throw new Error("tile decode: recorded extent invalid");
	if (!Array.isArray(t.bounds) || t.bounds.length !== 4 || !t.bounds.every(isFiniteNumber)) throw new Error("tile decode: recorded bounds invalid");
	const [lon0, lat0, lon1, lat1] = t.bounds;
	if (!(lon0 < lon1) || !(lat0 < lat1)) throw new Error("tile decode: recorded bounds must be ordered lon0<lon1, lat0<lat1");
	const lon = lon0 + (x / t.extent) * (lon1 - lon0);
	const lat = t.yDown ? lat1 - (y / t.extent) * (lat1 - lat0) : lat0 + (y / t.extent) * (lat1 - lat0);
	return [lon, lat];
}

/** Encode a lon/lat back into the recorded tile convention (used by fixtures/tests). */
export function encodeTilePoint(t: TileConvention, lon: number, lat: number): Vec2 {
	if (!isFiniteNumber(lon) || !isFiniteNumber(lat)) throw new Error("tile encode: non-finite lon/lat");
	if (!(t.extent > 0) || !isFiniteNumber(t.extent)) throw new Error("tile encode: recorded extent invalid");
	const [lon0, lat0, lon1, lat1] = t.bounds;
	if (!(lon0 < lon1) || !(lat0 < lat1)) throw new Error("tile encode: recorded bounds invalid");
	const x = ((lon - lon0) / (lon1 - lon0)) * t.extent;
	const y = t.yDown ? ((lat1 - lat) / (lat1 - lat0)) * t.extent : ((lat - lat0) / (lat1 - lat0)) * t.extent;
	return [x, y];
}

export function canonicalFeatureKey(feature: Pick<FootprintFeatureInput, "canonicalId" | "featureId" | "part" | "tile">): string {
	const id = typeof feature.canonicalId === "string" && feature.canonicalId.trim() ? feature.canonicalId.trim() : "";
	if (!id) throw new Error("fixture: feature is missing a stable canonicalId");
	const part = feature.part ?? 0;
	if (!Number.isInteger(part) || part < 0) throw new Error(`fixture: feature ${id} has invalid part ${String(feature.part)}`);
	return `${id}|${part}`;
}

function ringLooksOnTileEdge(pts: Vec2[], t: TileConvention): boolean {
	const scale = t.extent;
	const eps = Math.max(1e-7, scale * 1e-9);
	return pts.some(([x, y]) => Math.abs(x) <= eps || Math.abs(x - scale) <= eps || Math.abs(y) <= eps || Math.abs(y - scale) <= eps);
}

function decodeRing(points: Vec2[], proj: Projection, tile: TileConvention | null, tileCoords: boolean): DecodedRing {
	if (!Array.isArray(points)) throw new Error("ring: must be an array of coordinates");
	if (points.length < 3) throw new Error("ring: fewer than 3 coordinates");
	const lonlat: Vec2[] = [];
	const enu: Vec2[] = [];
	let touches = false;
	for (const p of points) {
		if (!isFiniteVec2(p)) throw new Error("ring: non-finite coordinate");
		if (tileCoords) {
			if (!tile) throw new Error("ring: tile coordinates require a recorded tileConvention");
			const ll = decodeTilePoint(tile, p[0], p[1]);
			lonlat.push(ll);
			enu.push(lonLatToENU(proj, ll[0], ll[1]));
		} else {
			lonlat.push([p[0], p[1]]);
			enu.push(lonLatToENU(proj, p[0], p[1]));
		}
	}
	if (tile) touches = ringLooksOnTileEdge(points, tile) || ringLooksOnTileEdge(
		lonlat.map(([lon, lat]) => encodeTilePoint(tile, lon, lat)),
		tile,
	);
	return { enu, lonlat, touchesTileEdge: touches };
}

/**
 * Decode a feature's footprint rings into local ENU and lon/lat, preserving the source's
 * polygon grouping when present and returning a flat list when the record has one.
 * Throws on non-finite coordinates or a missing recorded tile convention.
 */
export function decodeFeatureRings(feature: FootprintFeatureInput, proj: Projection): DecodedFeature {
	const tile = feature.tileConvention ?? null;
	if (feature.polygons) {
		const polygons: DecodedPolygon[] = feature.polygons.map((poly) => {
			const exterior = decodeRing(poly.exterior, proj, tile, false);
			const holes = (poly.holes ?? []).map((h) => decodeRing(h, proj, tile, false));
			return { exterior, holes };
		});
		return { polygons, rings: null, touchesTileEdge: polygons.some((p) => p.exterior.touchesTileEdge || p.holes.some((h) => h.touchesTileEdge)) };
	}
	if (feature.polygonsTile) {
		if (!tile) throw new Error("feature has polygonsTile without tileConvention");
		const polygons: DecodedPolygon[] = feature.polygonsTile.map((poly) => {
			const exterior = decodeRing(poly.exterior, proj, tile, true);
			const holes = (poly.holes ?? []).map((h) => decodeRing(h, proj, tile, true));
			return { exterior, holes };
		});
		return { polygons, rings: null, touchesTileEdge: polygons.some((p) => p.exterior.touchesTileEdge || p.holes.some((h) => h.touchesTileEdge)) };
	}
	if (feature.polygonLonLat) {
		const rings = feature.polygonLonLat.map((r) => decodeRing(r, proj, tile, false));
		if (!rings.length) throw new Error("feature polygonLonLat is empty");
		const polygons: DecodedPolygon[] = [{ exterior: rings[0], holes: rings.slice(1) }];
		return { polygons, rings: null, touchesTileEdge: rings.some((r) => r.touchesTileEdge) };
	}
	if (feature.ringsLonLat) {
		const rings = feature.ringsLonLat.map((r) => decodeRing(r, proj, tile, false));
		return { polygons: null, rings, touchesTileEdge: rings.some((r) => r.touchesTileEdge) };
	}
	if (feature.ringsTile) {
		if (!tile) throw new Error("feature has ringsTile without tileConvention");
		const rings = feature.ringsTile.map((r) => decodeRing(r, proj, tile, true));
		return { polygons: null, rings, touchesTileEdge: rings.some((r) => r.touchesTileEdge) };
	}
	throw new Error("feature has no footprint rings (polygons, polygonsTile, polygonLonLat, ringsLonLat or ringsTile)");
}

export type FixtureValidationOptions = {
	expectedKitVersion?: string;
	expectedSchema?: string;
	expectedHashes?: Record<string, string>;
	/** When true (default), non-clipped features must lie inside boundsLonLat when present. */
	enforceBounds?: boolean;
};

/** Validate kit version, content hashes, tile units/conventions, stable IDs and bounds. */
export function validateWorldFixture(fixture: WorldFixtureInput, opts: FixtureValidationOptions = {}): string[] {
	const errors: string[] = [];
	if (!fixture || typeof fixture !== "object") return ["fixture: not an object"];
	if (fixture.schema !== undefined && typeof fixture.schema !== "string") errors.push("fixture: schema must be string");
	if (opts.expectedSchema !== undefined && fixture.schema !== opts.expectedSchema) errors.push(`fixture: schema ${JSON.stringify(fixture.schema)} != expected ${JSON.stringify(opts.expectedSchema)}`);
	if (opts.expectedKitVersion !== undefined && fixture.kitVersion !== opts.expectedKitVersion) errors.push(`fixture: kitVersion ${JSON.stringify(fixture.kitVersion)} != expected ${JSON.stringify(opts.expectedKitVersion)}`);
	if (fixture.kitVersion !== undefined && (typeof fixture.kitVersion !== "string" || !fixture.kitVersion.trim())) errors.push("fixture: kitVersion must be a non-empty string");
	if (!Array.isArray(fixture.originLngLat) || fixture.originLngLat.length !== 2 || !fixture.originLngLat.every(isFiniteNumber)) errors.push("fixture: originLngLat invalid");
	if (!fixture.projection || !isFiniteNumber(fixture.projection.metresPerDegreeLon) || !isFiniteNumber(fixture.projection.metresPerDegreeLat) || !(fixture.projection.metresPerDegreeLon > 0) || !(fixture.projection.metresPerDegreeLat > 0)) {
		errors.push("fixture: recorded projection invalid");
	}
	if (fixture.projection?.latRef !== undefined && !isFiniteNumber(fixture.projection.latRef)) errors.push("fixture: projection.latRef must be finite");
	if (fixture.contentHashes !== undefined) {
		if (!fixture.contentHashes || typeof fixture.contentHashes !== "object" || Array.isArray(fixture.contentHashes)) errors.push("fixture: contentHashes must be an object");
		else {
			for (const [k, v] of Object.entries(fixture.contentHashes)) {
				if (!/^[0-9a-f]{64}$/.test(String(v))) errors.push(`fixture: contentHashes.${k} is not a sha256 hex digest`);
				if (opts.expectedHashes && Object.prototype.hasOwnProperty.call(opts.expectedHashes, k) && opts.expectedHashes[k] !== v) errors.push(`fixture: contentHashes.${k} mismatch`);
			}
			if (opts.expectedHashes) for (const [k, v] of Object.entries(opts.expectedHashes)) {
				if (fixture.contentHashes?.[k] !== v) errors.push(`fixture: contentHashes.${k} missing or mismatch`);
			}
		}
	} else if (opts.expectedHashes && Object.keys(opts.expectedHashes).length) {
		errors.push("fixture: expectedHashes supplied but fixture has no contentHashes");
	}
	if (fixture.boundsLonLat !== undefined) {
		const b = fixture.boundsLonLat;
		if (!Array.isArray(b) || b.length !== 4 || !b.every(isFiniteNumber) || !(b[0] < b[2]) || !(b[1] < b[3])) errors.push("fixture: boundsLonLat invalid");
	}
	if (!Array.isArray(fixture.features) || fixture.features.length === 0) {
		errors.push("fixture: features must be a non-empty array");
		return errors;
	}
	for (let i = 0; i < fixture.features.length; i += 1) {
		const f = fixture.features[i];
		const label = `feature[${i}]`;
		if (!f || typeof f !== "object") { errors.push(`${label}: not an object`); continue; }
		if (typeof f.canonicalId !== "string" || !f.canonicalId.trim()) errors.push(`${label}: missing stable canonicalId`);
		else {
			let key = "";
			try { key = canonicalFeatureKey(f); } catch (e) { errors.push(`${label}: ${(e as Error).message}`); }
			// Duplicate canonical+part is allowed on purpose (deduped by the builder), but the
			// ID itself must be stable and non-empty.
			if (key && !key.includes("|")) errors.push(`${label}: canonical key invalid`);
		}
		if (f.part !== undefined && (!Number.isInteger(f.part) || f.part < 0)) errors.push(`${label}: part must be a non-negative integer`);
		if (f.heightM !== undefined && f.heightM !== null && (!isFiniteNumber(f.heightM) || f.heightM <= 0)) errors.push(`${label}: heightM must be positive finite or null/unknown`);
		if (f.heightSource !== undefined && typeof f.heightSource !== "string") errors.push(`${label}: heightSource must be string`);
		if (f.floorCount !== undefined && f.floorCount !== null && (!Number.isInteger(f.floorCount) || f.floorCount < 1)) errors.push(`${label}: floorCount must be positive integer or null`);
		if (f.baseM !== undefined && !isFiniteNumber(f.baseM)) errors.push(`${label}: baseM must be finite`);
		if (f.tileConvention !== undefined) validateTileConvention(f.tileConvention, `${label}.tileConvention`, errors);
		if ((f.polygonsTile || f.ringsTile) && !f.tileConvention) errors.push(`${label}: tile coordinates require tileConvention`);
		if (f.roof !== undefined) {
			if (!f.roof || (f.roof.type !== "flat" && f.roof.type !== "gable")) errors.push(`${label}: roof.type must be flat or gable`);
			if (f.roof?.type === "gable") {
				if (!isFiniteNumber(f.roof.ridgeHeightM) || f.roof.ridgeHeightM <= 0) errors.push(`${label}: gable roof needs positive ridgeHeightM`);
				if (isFiniteNumber(f.heightM) && isFiniteNumber(f.roof.ridgeHeightM) && !(f.roof.ridgeHeightM > f.heightM)) errors.push(`${label}: gable ridgeHeightM must exceed eave heightM`);
				if (f.roof.ridgeAxis !== undefined && (!Array.isArray(f.roof.ridgeAxis) || f.roof.ridgeAxis.length !== 2 || !f.roof.ridgeAxis.every(isFiniteNumber) || Math.hypot(f.roof.ridgeAxis[0], f.roof.ridgeAxis[1]) < 1e-9)) errors.push(`${label}: ridgeAxis invalid`);
				if (f.roof.ridgeDirectionDeg !== undefined && !isFiniteNumber(f.roof.ridgeDirectionDeg)) errors.push(`${label}: ridgeDirectionDeg invalid`);
			}
		}
		// Validate coordinate finiteness using the recorded projection.
		try {
			const proj = projectionOf(fixture);
			const dec = decodeFeatureRings(f, proj);
			const rings = dec.polygons ? dec.polygons.flatMap((p) => [p.exterior, ...p.holes]) : dec.rings ?? [];
			if (!rings.length) errors.push(`${label}: no rings decoded`);
			for (const ring of rings) {
				for (const [lon, lat] of ring.lonlat) {
					if (!isFiniteNumber(lon) || !isFiniteNumber(lat)) errors.push(`${label}: decoded non-finite lon/lat`);
				}
			}
			if (fixture.boundsLonLat && opts.enforceBounds !== false && !f.clipped) {
				const [lon0, lat0, lon1, lat1] = fixture.boundsLonLat;
				const tol = 1e-7;
				for (const ring of rings) {
					for (const [lon, lat] of ring.lonlat) {
						if (lon < lon0 - tol || lon > lon1 + tol || lat < lat0 - tol || lat > lat1 + tol) {
							errors.push(`${label}: lon/lat outside fixture boundsLonLat`);
							break;
						}
					}
				}
			}
		} catch (e) {
			errors.push(`${label}: ${(e as Error).message}`);
		}
	}
	return errors;
}
