# P05c — frozen real block (read-only archive fixture)

**Block:** `aldea-zama-seam-block` — one contiguous ~0.36 km × 0.30 km rectangle in Aldea Zama, Tulum, deliberately straddling the z15 tile seam between `15/8422/14506` and `15/8423/14506` (seam longitude `-87.462158203125` runs N–S inside the block).

- Origin (local ENU metres): `[-87.4632, 20.1925]`, bbox `[-87.4632, 20.1925, -87.4598, 20.1952]`.
- No map-set rebuild, no generated/scraped geometry, no listing rooftop claim. Geometry comes only from the existing authorised mirror/spike assets.
- Unknown height never invents storeys: the selected mesh sample includes only features with an archive `height` (metres) and records its provenance (`heightSource`).

## Files

| File | Purpose |
| --- | --- |
| `block.json` | Origin/bounds, tile z/x/y, feature IDs/parts, source hashes/sizes, licences/attribution, tile schema/units/IDs/clipping, existing roof/wall ownership, canopy summary (mature ≥ 8 m), tile-edge pair, reproduction commands, drift note. |
| `mesh-sample.json` | Primary shared CPU mesh sample: 3 real whole footprints with ≥ 4 vertices, archive heights, local ENU metres, flat outward walls, +U caps, UVs, groups, bounds, typed-array digests. Shared frozen payload for both future `native` and `three` paths. |
| `fixtures.courtyard.json` | **SYNTHETIC, explicitly labelled** 20 m × 20 m footprint with 8 m × 8 m courtyard hole, 6 m height; proves hole containment, interior wall winding/normals and cap triangulation (the tight block contains no real hole). |
| `fixtures.multipart.json` | Real 3-part MultiPolygon building record from the same z15 source tile `15/8423/14506` (outside the tight block extent, same archive/neighbourhood), labelled with source feature id; proves multipart shells and single-building grouping. |
| `fixtures.sloped-patch.json` | **SYNTHETIC** 10 m × 10 m sloped patch for normal handedness, tangent handedness and rotating-light checks. |
| `edge-fragments.json` | Real tile-edge clipped fragment pair (one fragment per tile at seam lon) plus witness union area, documenting per-tile MVT simplification mismatch. |

## Verified source facts at freeze time

- `heights.pmtiles` (`sha256 7f686497…595c`, 15,467,150 B): PMTiles v3, layer `buildings`, zooms 12–15 stored (style overzooms), MVT extent 4096 y-down, no per-feature id (`id` is 0). Properties `height` (metres), `source`, `tone`, `roof` 0–255, `wall` 0–255; `roof==255` is the existing ~0.4% terracotta tail.
- `roofs.pmtiles` (active street-assets copy, `sha256 e15afcf3…0324`, 12,088,244 B): layers `roof-rim`, `roof-step`, `roof-ridge`, `roof-gear`, `openings`; style gates z15 / z15.5 / z16.2. (The older spike copy differs; not used.)
- `roofmesh.bin` (`sha256 f2498d23…2f83`, 13,069,166 B): RMSH v2, 32-byte header, 48-byte index entries, zlib tile blocks; tile records parsed for both block tiles (`15/8422/14506`: 337 buildings / 2,384 triangles; `15/8423/14506`: 219 buildings / 1,600 triangles).
- `trees.bin` + `trees.index.json` (active pair `a462a1a40b5c`): 8-byte records `<HHBBBB x,y,h_dm,r_dm,seed,pad>`, z14 extent 8192; block on z14 tile `14/4211/7253` has 534 records inside, 301 mature (≥ 8.0 m), max height 14.8 m, max crown radius 4.5 m.
- `landcover.pmtiles` (`sha256 4e3e1e8e…7e23`): source hash recorded.

## Block contents

- 62 whole footprints fully inside the block + 12 clipped/touching features across the two z15 tiles (per-tile MVT clipping/simplification). The tile-edge pair documents that seam chords are not bit-identical between tiles; P06 must reconstruct split buildings from whole neighbouring evidence, never cap a tile cut as a wall.
- Shared mesh sample selection (deterministic): whole footprints, source `ob25d`, area 40–350 m², 4–12 exterior vertices, archive height present; sorted by rounded centroid then fixture id; one 4-vertex, one 5–6-vertex, one ≥ 8-vertex feature. IDs/centroids/areas are in `block.json`.

## Ownership (existing, recorded at freeze)

Style `styleFor` draws wall prism/bevel/cap and roof detail layers (`buildings-wall`, `buildings-bevel`, `buildings`, `roof-rim`, `roof-step`, `roof-ridge`, `roof-gear`, `roof-openings`); `roofmesh` is additive pitched planes above the cap. Material overlays: `atlas-mat-walls` above `buildings-wall` / before `buildings-bevel`; `atlas-mat-roofs` below `roof-rim`. Custom layers: `atlas-sea` before `buildings-flat`; `atlas-trees` before `buildings-flat`; `atlas-shadows` before `buildings-wall`; `roofmesh` before `places`; `atlas-beacon` near `places`; `atlas-miniature` near `places` when enabled. Road `--merged` twins are explicit layers after basemap roads (live order recorded in 05a `fixture.json`).

## Licences and attribution

- OpenStreetMap data: ODbL.
- Overture Maps `2026-11-18.0` buildings: CDLA-Permissive-2.0 (content per-source OSM/Microsoft/Google).
- Google Open Buildings 2.5D Temporal 2023: CC BY 4.0; GHSL ANBH 2018: CC BY 4.0.
- GlobalBuildingAtlas (CC BY-NC) excluded.
- Trees: High Resolution Canopy Height Maps by WRI and Meta (CC BY 4.0); CHM source imagery (c) 2016 Maxar; seeded procedural fill crowns share the record format.
- Land cover: ESA WorldCover 2021 v200 (CC BY 4.0).
- No scraped imagery or generated scenery used as geometry.

## Reproduction

```bash
python3 docs/evidence/atlas-world-focus/P05/scripts/build-block-fixture.py
node scripts/test-atlas-world.mjs
sha256sum /home/admin/.cache/opencode-tmp/opencode/street-assets/heights.pmtiles \
  /home/admin/.cache/opencode-tmp/opencode/street-assets/roofs.pmtiles \
  /home/admin/.cache/opencode-tmp/opencode/street-assets/roofmesh.bin \
  /home/admin/.cache/opencode-tmp/opencode/street-assets/landcover.pmtiles \
  /home/admin/.cache/opencode-tmp/opencode/street-assets/a462a1a40b5c/trees.bin \
  /home/admin/.cache/opencode-tmp/opencode/street-assets/a462a1a40b5c/trees.index.json
```

`build-block-fixture.py` is deterministic (the only timestamp is `generatedUtc`); the mesh digests are stable across reruns. `scripts/test-atlas-world.mjs` validates finite values, unit normals, wall/roof winding and normals, index bounds, contiguous full group coverage, footprint areas, local-ENU bounds, world-metre UV continuity, typed-array/payload digests and (on this machine) re-hashes the live mirrors for drift.
