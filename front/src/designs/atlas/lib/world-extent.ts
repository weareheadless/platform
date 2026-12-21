// Costa Atlas — packaged world extent.
//
// `Explore` can show 145 listings but the 3D world only models part of the coast. A listing
// whose published coordinates fall outside the packaged region has no pin and no camera
// destination: a pin at a clamped coordinate would be a lie about where the home is, and the
// camera would travel to an empty corner of the box. Those listings stay fully browsable and
// say "Outside the 3D area" instead.
//
// The extent is the package's own `region` box (part of the scene tree the runtime draws), not
// the camera clamp (narrower — it would wrongly keep a home at the box edge) and not the plate
// (also keeps one). Origin and metres-per-degree come from the same `sectors.json`
// coordinateFrame the world build uses, so this cannot drift from the pins it gates.
//
// Frame: x metres east of `originLonLat`, z metres SOUTH of it. so `z = (lat0 - lat) * m_lat`.

import { WORLD_V4_MANIFEST } from "../client/world-v4/manifest.generated.ts";

const FRAME = WORLD_V4_MANIFEST.coordinateFrame;
const REGION = WORLD_V4_MANIFEST.region;
const LON0 = FRAME.originLonLat[0];
const LAT0 = FRAME.originLonLat[1];
const M_LON = FRAME.mPerDeg.m_lon;
const M_LAT = FRAME.mPerDeg.m_lat;
const MIN_X = REGION[0];
const MIN_Z = REGION[1];
const MAX_X = REGION[2];
const MAX_Z = REGION[3];

export function worldPoint(lng: number, lat: number): { x: number; z: number } {
	return { x: (lng - LON0) * M_LON, z: (LAT0 - lat) * M_LAT };
}

/** True only for a real coordinate pair inside the modelled region. */
export function inWorldExtent(lng: number | null | undefined, lat: number | null | undefined): boolean {
	if (typeof lng !== "number" || typeof lat !== "number" || !Number.isFinite(lng) || !Number.isFinite(lat)) return false;
	const { x, z } = worldPoint(lng, lat);
	return x >= MIN_X && x <= MAX_X && z >= MIN_Z && z <= MAX_Z;
}

/** The extent box for tests and diagnostics, in metres in the world frame. */
export const WORLD_EXTENT = { minX: MIN_X, minZ: MIN_Z, maxX: MAX_X, maxZ: MAX_Z } as const;
