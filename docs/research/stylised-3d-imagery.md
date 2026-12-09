# Stylised 3D city views from satellite imagery — feasibility

Research for the Costa Atlas map (`/map`, `front/src/designs/atlas/lib/map-client.ts`).
Question: can satellite imagery be licensed, fed to a vision model, and used to redraw
each town "grossly" into a deliberate, non-survey 3D artwork?

Verdict up front: **the licence is the deciding factor, and the two obvious sources
(Google, Esri) prohibit exactly the three things the idea needs — caching, tracing, and
training a model.** Three sources are clean: Sentinel-2, Landsat, INEGI 20 cm
orthoimagery. The vision step is worth a day, and not for geometry: **the map already
owns better geometry and better heights than any model would recover from a raster.**
Build the artwork from OSM footprints + Google Open Buildings 2.5D heights (both
already in the stack), parameterised — not traced — by open imagery.

---

## 1. Imagery sources and what the licences actually permit

| Source | Native res | Licence / terms | Commercial derivative art | Cache / re-host | Cost | Verdict |
|---|---|---|---|---|---|---|
| Esri World Imagery | 30–60 cm | ArcGIS Online subscription + Master Agreement | **No** — 3.2(b) allows only *static* representations "for visualization purposes"; 3.3(h) bans use of Data "to teach or train … AI/ML Systems" | **No** — "You may not … systematically harvest basemap tiles … redistribute basemap tiles … self-host any content hosted by Esri" | Subscription | **Reject** |
| Google Maps | 30–60 cm | Google Maps Platform ToS | **No** — 3.2.3(c) names the exact acts: "trace or digitize … building outlines", "create 3D building models", "use Google Maps Content to improve machine learning … models" | **No** — 3.2.3(a) "pre-fetch, index, store, reshare, or rehost"; (b) "will not cache" | Pay-per-1k | **Reject** |
| Mapbox Satellite | 30–50 cm | ToS + Product Terms (Oct 2026) | **No for us** — 1.6 permits tracing satellite to vectors *only* "(i) for non-commercial purposes or (ii) for OpenStreetMap"; 2.8.2 bars enhancing imagery | **No** — 1.9(v) "not export, download, cache or store"; 2.8.1 on-device cache 30 days max, no proxying/screenshots | Raster Tiles API: 750k tiles/mo free, then $0.25→$0.15 /1k | **Reject** |
| Nearmap | 5.5–7.5 cm | MSA + Product Terms | **No** — 2.5(r) bans "any machine learning products, including any open-source products, computer vision, large language models … in connection with the use of the Products"; 2.5(g) no public display | **No** — 2.5: no pre-fetch/cache/index; no database of imagery | Quote | **Reject** |
| Maxar / Vantor | 30–50 cm | Bespoke enterprise | Negotiable but expensive; no standard grant for derivative art | Per contract | Quote | Reject on cost |
| **Sentinel-2 L2A** | **10 m** (B2/3/4), 20 m, 60 m | Copernicus: "free, full and open access", explicitly incl. "(c) communication to the public; (d) adaptation, modification and combination" | **Yes** | **Yes** | €0 | **Use** |
| **Landsat 8/9** | 30 m, 15 m pan | US Government work, public domain | **Yes** | **Yes** | $0 | Use (coarse) |
| NASA GIBS (MODIS/VIIRS) | 250 m–1 km | Public domain | Yes | Yes | $0 | Too coarse |
| **INEGI orthoimagery (MX)** | **20 cm** colour, Yucatán 2020–22; 0.5 m/1 m elsewhere, 2001–11 | "Términos de Libre Uso": may "explotar comercialmente la información, utilizándola como insumo para generar otros productos o servicios"; must credit INEGI, must not imply endorsement | **Yes** | **Yes** (adapt and reorder permitted) | $0 (30–600 MB per sheet) | **Best aerial** |
| OpenAerialMap | varies | Per-image; mixed | Depends on image | Yes | $0 | **0 results** for Tulum bbox |
| Google Open Buildings 2.5D | 5 m raster → per-building height | CC BY 4.0 | **Yes** | Yes | $0 | **Already used** |

Notes that matter:

- Esri and Google allow a *static* map image in a report. They do not allow a tile layer,
  a vector extract, or a model input. That is the whole idea.
- INEGI's terms are the strongest Mexico-specific grant found: commercial exploitation as
  an input to other products is named explicitly. Quintana Roo coverage is the 1:5,000
  Yucatán-peninsula series (20 cm, 2020–2022 flights, 454 sheets) plus 1:10,000 2001–2011.
- OAM returned zero scenes for the Tulum bbox — not usable for this corridor.

## 2. Is "a vision model looks at the imagery and redraws the city" workable?

**At 10 m (Sentinel-2)** a model reliably extracts: water, vegetation, sand, urban extent,
relative density, the road grid as texture. That is all. In the 4 km Tulum crop below the
grid and density gradient are obvious; individual buildings are 1–2 pixels, and Tulum's
stock is mostly 8–15 m footprints.

![Sentinel-2 L2A, 4 km around Tulum, 400×400 px at 10 m](tulum-sentinel2-4km.png)

**It cannot do:** footprints at 10 m, heights at any scale, anything in a courtyard, hut
vs tower, massing. At 20 cm (INEGI) footprints *are* resolvable and a segmentation model
could recover them — but OSM already has **110,742 footprints** here, better geometry than
segmentation would produce and with attributes.

Licensed-for-commercial segmentation exists (SAM/Apache-2.0, SegFormer/Mask2Former
weights, Google Open Buildings polygons CC BY 4.0, Microsoft footprints ODbL). Height
estimation is the hard part, and it is already solved and published: **Google Open
Buildings 2.5D Temporal, CC BY 4.0**, source of **70% of the heights in `heights.pmtiles`**
today.

**The derivative-work trap.** "Grossly redrawn" is not a licence. A work derived from
Google or Esri imagery is a derivative of it; more decisively, both contracts forbid the
*act* — caching, tracing, training — independently of how dissimilar the output looks. A
stylised skyline that nobody could match back to the source still breaches the terms that
produced it. **Safe: Sentinel-2, Landsat, NASA, INEGI, permissive OAM images, Google Open
Buildings, OSM. Unsafe: Google, Esri, Mapbox, Nearmap, Maxar.**

**Where AI earns its place:** sampling a palette and density field — "this block is
mangrove, that one sand, this one roof-metal", vegetation edge, how far the jungle presses
in. That is parameterisation, not geometry, and band arithmetic already does most of it
(the crop splits 52% vegetation / 1% water with no model).

## 3. The stylised-3D alternative, measured on their own stack

This is not speculative: `heights.pmtiles` already exists and the style already renders
`fill-extrusion` at z ≥ 13.6.

- **110,742 footprints**, 94.6% with a real height (70% Open Buildings 2.5D, 20% GHSL,
  4.3% OSM levels). Archive **2.57 MB**, 1,887 tiles z13–15.
- Per zoom: z13 169 tiles, z14 499, z15 1,219.
- Measured baseline tiles: basemap at Tulum (z12–15) = 16.2 / 19.1 / 34.5 / 48.9 KB.
  Dense Tulum z15 heights tile = 29.7 KB.
- Per-city at z13–15: Tulum ≈ 0.36 MB, Playa ≈ 0.72 MB, Cancún ≈ 0.09 MB (footprint share).
  Adding z16 roughly doubles a dense city, so **0.4–1.2 MB per city, z13–16**. The whole
  corridor stays under ~5 MB — range-served from R2 exactly like today.

Viability: yes. `fill-extrusion` is already wired; the work is a tile rebuild and a palette.
Two constraints: the basemap already carries a `buildings` layer (drop it from the extract
or style over it), and `fill-extrusion` has no roof shapes — a "vibe" pass needs colour and
height jitter plus per-block landuse, not real roofs.

Toolchain here: **no `tippecanoe`, no `planetiler`, no GDAL CLI**. `rasterio`, `shapely`,
`pyproj` and the `pmtiles` Python writer are present, and
`costa-atlas-spikes/heights/tiles.py` already builds MVT + PMTiles this way. Reuse it.

## 4. Recommendation

**Cheapest convincing path (1–2 days):** skip the raster→art pipeline. Do a **massing pass
over data already owned**, and use open imagery only to choose colours.

1. **Palette, day 1.** One Tulum Sentinel-2 scene (or the INEGI 20 cm sheet) → 5 classes
   (water, sand, mangrove, lawn, urban) → mean RGB per class → palette JSON. No tracing.
2. **Massing, day 1.** Rebuild `heights.pmtiles` at z13.2–16: area-capped heights (already
   gated at 22 m for Tulum), a seeded ±10–15% jitter for hand-drawn irregularity, invented
   pitched-roof bands for small footprints, per-block landuse fill from OSM.
3. **Style, day 2.** Extrusion palette from step 1, coarse block shading, pitch 55–65°,
   render with `scripts/atlas-plates/render.mjs` and compare with today's plate.

**Prototype first:** Tulum only, one 1600×1000 plate at z13.7, side by side with the
current one.

**How to judge it:** the silhouette reads *low, dense, jungle-edged* rather than generic;
no invented tower above the 22 m cap; coast and sand band unchanged; the Sentinel-2
thumbnail matches the *pattern* (density gradient, vegetation edge), never the geometry;
and at 45–65° pitch nobody mistakes it for a flat vector map.

**Risks.**
- *Editorial:* the site promises "Riviera Maya, measured." A deliberately inaccurate view
  contradicts it unless captioned as illustration and carrying no prices or pins up close.
  Biggest non-technical risk.
- *Licence leakage:* one dev pulling Google tiles "as reference" contaminates the set.
  Allow only INEGI/Sentinel-2 paths.
- *Determinism:* unseeded jitter breaks the plate content-hash contract.

## 5. Smallest legal experiment

Sentinel-2 L2A, one 4 km tile of Tulum — **done**. Fetch via STAC, crop with `rasterio`
over HTTP range requests (no 100 MB download), save PNG, sample class colours. €0, no key.
Use it as palette and density reference only, never as geometry.

## What I actually tested

| Command / call | Result |
|---|---|
| Esri `World_Imagery/MapServer/tile/15/17744/14565` | **200**, `image/jpeg`, 2,521 B, valid 256×256 JPEG |
| Google `mt1.google.com/vt?lyrs=s` | **404** (no key) |
| Mapbox `v4/mapbox.satellite/...` | **401** `application/json` (no token) |
| Element84 STAC `/v1/search` sentinel-2-l2a, Tulum bbox | **200**, `application/geo+json`, **174 scenes** matched |
| `sentinel-cogs…/TCI.tif` range 0–1023 | **206**, `image/tiff; profile=cloud-optimized`, real `II*` header |
| rasterio open + 4 km crop @ 10 m | **200 OK**, 3×400×400 uint8, band means 80.7/83.4/65.1 |
| Same crop → PNG | 376 KB, 52% vegetation / 1% water by band arithmetic; town grid visible |
| NASA GIBS WMTS MODIS | **200**, `image/jpeg`, 10,267 B, valid 256×256 |
| OpenAerialMap `/meta?bbox=Tulum` | **200**, **0 results** |
| `inegi.org.mx/inegi/terminos.html` + `terminos_info.pdf` | **200**; "explotar comercialmente … como insumo para generar otros productos o servicios" |
| `pmtiles` reader on `heights.pmtiles` | z13–15, 2,569,609 B, 1,887 tiles |
| `pmtiles` reader on `riviera-maya.pmtiles` | z0–15, 24,899,240 B; layers incl. `buildings`, `landuse`, `water` |
| Tulum basemap tile bytes z12/13/14/15 | 16,161 / 19,141 / 34,522 / 48,915 B |
| Tulum heights z15 tile | 29,673 B (dense centre); 697–1,259 B outside |
| `which` gdal/tippecanoe/planetiler/pmtiles | all **MISSING**; rasterio/shapely/pyproj/pmtiles Python **OK** |
| Google Open Buildings 2.5D licence page | **200**, links `creativecommons.org/licenses/by/4.0/` |
| Nearmap Website ToS / Product Terms | 2.5(r) bans ML/CV in connection with Products |
