# Regional entry still

`front/src/designs/atlas/fixtures/region-overview-*.webp` is the living atlas entry's only
new image: a 1600 × 900 still of the published coast at the camera the live map starts from
(`REGION_VIEW` in `front/src/designs/atlas/lib/region.ts`).

It is rendered from the project's existing licensed map data with the workspace's coast style,
not drawn or traced:

- Protomaps basemap extracted from OpenStreetMap (© OpenStreetMap contributors, ODbL)
- ESA WorldCover 10 m 2021 v200 (CC BY 4.0) for the land cover
- the same `maplibre-atlas.js`, glyph and sprite set the live map uses

`overview.mjs` reproduces it against the local preview. The still is not a town plate, and the
plate set is not modified by this prototype. The image is static, ~44 KB at 1600 px and ~19 KB
at 960 px (WebP, quality 80).
