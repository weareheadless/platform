/**
 * The shared, immutable base for the Atlas map's own assets.
 *
 * The tiles, the MapLibre bundle, the glyphs and the sprites are identical for every page and
 * every site that uses this design, so they are not part of a site's build: the pack names one
 * content-addressed path, and the site's own Worker serves it from the bucket bound as
 * `ATLAS_MAP` (compose/atlas.mjs, shipped with the engine release). The binding is shell
 * configuration — one bucket, the same path, no per-site flag — and the route is the site's, so
 * a platform deploy of the shared dispatcher cannot drop it. The hash
 * in the path comes from `map-assets.json`, which `front/scripts/atlas-map/manifest.mjs`
 * writes from the files themselves, so a changed file is a new path and a cached page can
 * never mix two versions of the set. Everything under the base is served
 * `Cache-Control: public, max-age=31536000, immutable` and PMTiles are range-served.
 *
 * A POI layer is not part of the set: it is a site's own data, so it stays at
 * `/atlas-map/poi/<town>.json` outside the hashed base.
 */
import manifest from "../map-assets.json";

/** The set's content hash: 12 hex characters over every file's name, size and SHA-256. */
export const MAP_ASSET_HASH: string = manifest.hash;

/** `/atlas-map/<set-hash>/` — the immutable base every map asset is read from. */
export const MAP_BASE = `${manifest.base}${MAP_ASSET_HASH}/`;

/** A file in the set, by its path inside the base (`basemap.pmtiles`, `glyphs/0-255.pbf`). */
export const mapAsset = (path: string) => `${MAP_BASE}${path}`;
