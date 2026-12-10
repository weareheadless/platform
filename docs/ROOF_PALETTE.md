# Roof palette from INEGI 20 cm orthophoto

What the 3D city look should paint its roofs, measured from licensed Mexican aerial imagery
instead of chosen by eye.

**One-line licence answer:** the source is INEGI's 20 cm orthophoto under the *Términos de
Libre Uso*, which allow commercial use as an input to other products provided the site shows
**“Fuente: INEGI, Ortoimágenes con 20 cm de resolución del proyecto Mapa topográfico en la
península de Yucatán (edición 2024)”** and states that the derived palette is not an INEGI
product.

**The finding that changes the plan:** of the ten listing towns, **only Cancún is covered** by
the published 20 cm product. Tulum, Playa del Carmen, Puerto Morelos, Puerto Aventuras,
Cozumel, Isla Mujeres, Holbox, Bacalar and Mahahual have no 20 cm imagery in the catalogue —
the nearest published sheet is 7–265 km away. The palette below is therefore a Cancún
measurement applied regionally as a stated stand-in, not a per-town measurement. That gap is
the most important limit in this document.

| Deliverable | Path |
|---|---|
| Palette | `.map-assets/roof-palette.json` → symlink to `docs/research/roof-palette.json` (8.6 KB) |
| Proof image | `docs/research/roof-palette-proof.png` |
| Raw per-roof measurements | `docs/research/roof-palette-samples.csv.gz` (14,100 rows, 334 KB) |
| Reproducible sampler | `docs/research/roof-palette-sample.py` (reads the two sheets + `heights.pmtiles`) |

---

## 1. The source, verified from the source

| | |
|---|---|
| Product | *Ortoimágenes con 20 cm de resolución del proyecto Mapa topográfico en la península de Yucatán* |
| Publisher | INEGI |
| Edition | 2024 (metadata "Modified: 2022-11") |
| Flights | 2020-08 to 2021-03 in Quintana Roo; the two sheets sampled were flown **2020-12-16** and **2021-01-26** |
| Resolution | **0.20 m** pixel, stated in the product metadata ("DIMENSIONES DEL PIXEL X,Y: 0.2 metros"), colour |
| Projection | Geographic, datum ITRF08 época 2010.0, GRS80 |
| Per-sheet size | 11739 × 17400 px (7 km² per the sheet metadata) and 14530 × 17400 px (~10 km²); 33–645 MB zipped |
| Licence | *Términos de Libre Uso de la Información del INEGI* — <https://www.inegi.org.mx/inegi/terminos.html> |

**There is no map service for this product.** It is not on the WMS/WMTS endpoints the
existing research note hoped for:

- `https://gaiamapas1.inegi.org.mx/mdmCache/service/wms` does expose a layer `MapaBaseOrtofoto`,
  but that is the **2005–2012 acervo**; requested over Tulum, Playa, Puerto Morelos and Cancún
  at z18–z20 it returns a flat, uniform 256×256 tile (1,652 bytes, `#e8eccb`) — no imagery.
- `https://gaia.inegi.org.mx/geoserver` (WMS/WCS) carries vector layers and CEM elevation, no
  ortho raster.
- `wms.inegi.org.mx` no longer resolves.

The product is published per sheet through the *Biblioteca digital de Mapas* catalogue:

1. Catalogue query (POST JSON): `https://www.inegi.org.mx/app/api/productos/interna_v2/mapas/lista/resultados`
   with `{"enti":"23","tema":"192","tam":100,"pag":N}` — `tema 192` is *Ortoimágenes*.
2. Record: `https://www.inegi.org.mx/app/api/productos/interna_v2/ficha/datos?upc=<upc>` —
   returns `coordenadas` (UL/LR corners), `fechavuelo`, `clave_carta`, `desc_municipio`.
3. Download: `https://www.inegi.org.mx/contenidos/productos/prod_serv/contenidos/espanol/bvinegi/productos/geografia/ortoimagenes/<upc>_t.zip`.

Each zip contains the GeoTIFF, a `.tfw`, and two metadata files that restate the flight date
and 0.2 m pixel size. The two sheets used here are `794551097328` (`f16d41b3b`, central
Cancún, flight 2020-12-16) and `794551097601` (`f16d41e1b`, south Cancún, flight 2021-01-26).

### Exact attribution the site must show

The terms require the source named as *“Fuente: INEGI, nombre del producto”*, the end user told
that the work is a transformation and that INEGI did not make it, and no implication of INEGI
endorsement. The complete string:

> Fuente: INEGI, Ortoimágenes con 20 cm de resolución del proyecto Mapa topográfico en la
> península de Yucatán (edición 2024). Paleta derivada por Costa Atlas; transformación no
> realizada por INEGI.

The same string is in `source.attribution` in the palette JSON.

### Correction to `docs/research/stylised-3d-imagery.md`

That note says Quintana Roo coverage is "the 1:5,000 Yucatán-peninsula series (20 cm, 2020–2022
flights, 454 sheets)". The catalogue shows something narrower:

- **377** 20 cm sheets are published, not 454 (Cancún 88, Mérida 107, Palenque 99, Escárcega 83);
- the QRoo block is **Cancún municipality only** — 88 sheets, all `cancun_tm_fa_*`;
- flights are **2020-08 to 2021-03**, edition 2024 (the project window is 2020–2022).

The licence conclusion in that note stands. Its coverage assumption does not.

## 2. Coverage, town by town

Catalogue query: `tema=192`, `enti=23` (Quintana Roo) returns 406 records; 88 are the 20 cm
product and all 88 are in Benito Juárez (Cancún). Distance is from the town centre to the
nearest published sheet edge.

| Town | 20 cm coverage | Nearest sheet | Notes |
|---|---|---|---|
| Cancún | **yes**, 88 sheets | 0 km | sampled here |
| Puerto Morelos | no | 18.1 km | |
| Playa del Carmen | no | 43.3 km | |
| Puerto Aventuras | no | 61.4 km | |
| Tulum | no | 101.5 km | |
| Cozumel | no | 55.8 km | |
| Isla Mujeres | no | 7.1 km | the 7 km is open sea on Cancún sheets; the island itself is outside every sheet |
| Holbox | no | 47.8 km | |
| Bacalar | no | 233.1 km | nearest sheet is in the Escárcega block |
| Mahahual | no | 265.4 km | |

For completeness: every older INEGI orthophoto in the Quintana Roo catalogue is **black and
white** — 1:10,000 at 1 m (2004–2005 flights) and 1:20,000 at 1.5–2 m (1985–2005) — so none of
them can supply a colour palette, whatever their coverage. The high-resolution satellite
catalogue (`tema 187`) is GeoEye-1/WorldView (2011–2018), commercial imagery distributed by
INEGI; its terms were not tested and it was not used.

## 3. What was measured

**Sample:** 14,100 residential roofs, 9,968 in central Cancún and 4,132 in south Cancún.

Method, in order:

1. Footprints from `heights.pmtiles` z15 (Overture/OSM polygons with heights), filtered to
   **55–520 m²** and **2–14 m** to keep villas and low-rise apartments out of plazas, hotels and
   warehouses. Interiors eroded by 0.5 m so walls and eaves do not bleed in.
2. For each roof, the **90th percentile** of its interior pixels in each channel — the sunlit
   surface. Per-roof medians are pulled down by cast shadow and courtyards, and the sheet was
   flown in December/January when the sun is low.
3. The mosaic carries a strong **green-yellow veil**. Measured on the sunlit white-roof
   population (top decile) it is **Lab L\* 78.2, a\* −9.2, b\* +19.5**. It is removed as a
   white-patch illuminant before any colour is named. Raw, the white roofs read as pale olive;
   nobody would ship that.
4. The image is also underexposed: sunlit roof lightness runs only **L\* 21.2 (p2) to 82.8
   (p98)**. That range is mapped onto the map's roof band **L\* 68–97** by one monotone curve,
   so ordering and relative spacing survive but the absolute tone is a stated lift, not a
   measurement. Residual chroma is halved, then +3 a\*, +7 b\* warms the set to sit on the
   paper token `#f4ead7`.

### Measured prevalence

| Band (map vocabulary) | Share | Roofs | Sunlit L\* p10 / p50 / p90 | Raw pixel (p50) | Cast removed, lifted | Palette |
|---|---|---|---|---|---|---|
| white / membrane | **29.4%** | 4,142 | 69.1 / 73.0 / 81.4 | `#a5bb8a` | `#e3ebe6` | `#efe9d9` |
| pale / stucco | **28.3%** | 3,990 | 56.7 / 62.2 / 66.8 | `#8d9c72` | `#d7dcda` | `#e2dacd` |
| light grey / concrete | **18.3%** | 2,578 | 43.7 / 49.0 / 54.1 | `#6d7959` | `#c6cacc` | `#d2c8bf` |
| mid grey / concrete | **16.4%** | 2,308 | 31.3 / 36.5 / 41.2 | `#4c5a41` | `#b5babf` | `#c1b8b3` |
| shade / metal | **7.3%** | 1,031 | 16.4 / 25.0 / 28.9 | `#343d33` | `#a7aaba` | `#b3a7ad` |
| terracotta / warm | **0.4%** | 51 | L\* 60.1 | `#a98e6b` | — | `#a88a83` |

The raw column is the literal measured colour and looks green because the mosaic does; it is
kept in the JSON (`raw_rgb_p50`) and in the CSV so the measurement can be audited without
trusting the correction.

**Roofs form a continuous lightness ramp, not five materials.** The bands are fixed cuts of that
ramp at palette L\* 90 / 84 / 78 / 72 (measured L\* 67.9 / 55.2 / 42.4 / 29.7 after inverting the
lift), and their shares are what falls in each cut. After cast removal residual chroma is 5–18
across the bands, mostly under 10 — the dark band is bluer (shade), the pale bands greener
(vegetation around and between roofs). Calling a band "membrane" or "concrete" is a reading of
its lightness in the map's own vocabulary, not a classifier output. The one genuinely chromatic
group is the warm tail: **51 roofs, 0.4%** (0.8–0.9% if the warm rule is run on uncorrected
pixels).

### Raw measurements

`docs/research/roof-palette-samples.csv.gz` — one row per roof: sheet, polygon id, lon/lat,
area, height, height source, interior pixel count, per-channel median and p90. Gzipped, so it
can be re-derived and re-weighted without touching imagery again. The sampler that produced it
is `docs/research/roof-palette-sample.py`.

## 4. The palette file

`.map-assets/roof-palette.json` — 8.6 KB, deterministic, no timestamps beyond the access date.
The file lives in `docs/research/roof-palette.json` so it can be reviewed and committed; the
`.map-assets` path is a symlink to it. (`/home/admin/hp-atlas-living/.map-assets` is in
`.gitignore` by design — it is the local design-proof directory, not a committed asset root.)
It contains:

- `source` — product, catalogue/download endpoints, both sheets with flight dates, resolution,
  datum, access date, licence and the exact attribution string.
- `method` — filters, the p90 choice, the transfer-function caveat, the cast, the exposure lift,
  the chroma treatment and the band cuts.
- `measurement` — the table above plus the terracotta row, with raw, neutral and palette values,
  and two lighter/darker variants per band taken from its measured p10/p90.
- `region.tone_slots` — eight entries, tone 0–7, matching the archive's `tone` property. Weights
  are the measured shares rounded to eighths: white 2, pale 2, light 2, mid 1, shade 1.
- `region.accent` — the terracotta colour and its 0.4% share. It cannot occupy an eighth slot;
  use it only as a separate accent rule, and accept that doing so overstates clay roofs in
  Cancún about thirty-five-fold.
- `coverage` — the town table above, machine-readable.

**Where the build reads assets.** The map's shared asset set is `/home/admin/hp-atlas/.map-assets`,
published by `front/scripts/atlas-map/manifest.mjs`, and the roof colours today are the `ROOF`
array hard-coded in `front/src/designs/atlas/lib/map-client.ts`. Nothing reads
`.map-assets/roof-palette.json` yet: this is an artifact for the style round, not a wired asset.
If it should ship with the map set, move it into the manifest's `DIRS` in a separate change —
the set hash changes and the front must be released after it.

**Lightness note.** The palette is already lifted to the map's band: the measured white roofs sit
at L\* 73, the palette's white slot at L\* 92, and the current style's `ROOF` runs to L\* 97. If
the map should read brighter still, apply one uniform gain to every slot; do not rescale bands
individually, or the measured shares stop meaning what they say.

## 5. Measurement vs inference

Measured:

- the product exists, its flights, 0.2 m pixel, its terms and its per-sheet geography;
- which towns have published 20 cm coverage (and which do not);
- sunlit roof lightness distribution, 14,100 roofs, L\* 21.2–82.8 (p2–p98), and the 0.4% warm
  tail with its raw colour;
- the mosaic's green-yellow cast (L\* 78.2, a\* −9.2, b\* +19.5 on the white patch).

Inferred, stated, not measured:

- naming a lightness band "membrane", "stucco", "concrete" or "metal";
- reading the file's 8-bit values as sRGB (no ICC or gamma tag is present; if the file is linear,
  absolute L\* rises about 9 points and the cut points move, but the ordering does not);
- the exposure lift from measured L\* 21–83 to the map band 68–97;
- the band cuts at palette L\* 90 / 84 / 78 / 72;
- halving chroma and adding +3 a\*, +7 b\* to sit on the site's paper ground;
- applying Cancún's distribution to the other nine towns;
- that a 12.5%-granularity tone set can stand in for shares of 29/28/18/16/7%.

## 6. Limits

- **Vintage.** Flights are December 2020 – January 2021. Cancún has built a great deal since;
  those roofs are not in the sample.
- **Coverage.** Nine of ten towns have no 20 cm coverage. The region palette is Cancún's. Tulum
  and Playa almost certainly carry more clay and thatch than this palette can express, and that
  difference is **not** modelled here — inventing it would have been the designer's guess the
  brief ruled out.
- **Roof vs ground.** Overture/OSM polygons include courtyards, water tanks, awnings, carports
  and neighbouring shade. The 0.5 m erosion and the p90 reduce this but do not remove it; the
  pale bands' green tinge is partly vegetation between roofs.
- **Sun and cast.** One winter flight pair, low sun, long shadows, a producer-noted radiometric
  mismatch between mosaicked images. A summer flight would read warmer and brighter.
- **Transfer function.** The GeoTIFF has no colour profile and no gamma tag, and the producer
  describes it as "datos binarios crudos". The palette assumes the stored values are sRGB. This
  is the single largest uncertainty in the absolute colours, though not in the ordering.
- **Terracotta.** 0.4% in Cancún is a real measurement, not a statement about the coast.

## 7. Why no imagery crop is shipped

The terms permit copying, adapting and commercially exploiting the information with attribution,
so a crop is arguably permitted. It is not shipped because a PNG crop would strip the product's
metadata (the terms say copies must not alter or suppress metadata), and because the palette
does not need pixels to be useful. `docs/research/roof-palette-proof.png` is drawn entirely
from computed values: prevalence bar, the raw → cast-removed → palette transform, the eight tone
slots with variants, and a deterministic block drawn at the measured weights on the map's own
paper colour.

## 8. Could not verify

- Whether INEGI has flown Tulum/Playa and simply not published the sheets. The SIIV flight index
  (`/app/geo2/siiv/`) exists but its query endpoints are session-bound; the catalogue is the
  only public statement of what is released, and it says Cancún only.
- The GeoTIFF's true transfer function (no tag; see above).
- Whether "454 sheets" in the earlier note is a planned total; 377 are published today.
- Any roof material in the nine uncovered towns, from any licensed source at roof scale. The
  only colour alternative is Sentinel-2 at 10 m, where a 100 m² roof is one pixel.

## 9. What shipped in the style

The palette is now inline in `front/src/designs/atlas/lib/map-client.ts` (`ROOF`, `roofColor`)
and paints both the flat roofs and the volume tops. It changed no tile and no asset set.

- **The eight tone families, assigned to the five measured bands.** The archive's `tone` is a
  hash family, not a lightness, and the families are not equally frequent (z14, every stored
  tile: 4.3, 11.5, 16.0, 16.5, 16.7, 19.1, 10.0, 6.0 %). A straight tone-to-slot lookup would
  have drawn 16% white and 36% pale. The style assigns each family to a band so the drawn mix
  is the measured one — 30% white, 28% pale, 19% light, 16% mid, 6% shade — with one
  p10/base/p90 variant per family for variation inside it.
- **No terracotta.** 0.4% is below the 12.5% floor of an eight-way family, and the archive has
  no second per-building key that is independent of height. Painting a family warm would
  overstate clay about thirty-fold, which is the postcard this palette replaces. The accent
  stays in `region.accent` for a future archive that carries a per-building key.
- **The wall grade is kept.** Each roof colour interpolates to the wall's old clay
  (`#c9a878`) at 80 m, so a tower still reads as a wall; the vertical gradient and the 0.56
  light still separate roof from wall.
- **Where it is shown.** The workspace only (`/explore`); `/`, `/map` and `/towns` keep the
  plain extrusion. The map credit names INEGI, and `/method` (EN and ES) states the Cancún
  measurement, the inference for the other towns, and that the palette is not an INEGI
  product.

## 10. Look C: values, not creams

The first style round used the file's `palette_hex` set (`#eae4d4` … `#b3a7ad`) and the warm
coast light, and the result was one beige surface: measured on the live home frame, the brightest
12% of the map was 222/208/186, a warm cream with 36 levels between R and B. The eight hexes
span Lab L 69.6-92.4 with b* 3.7-8.5 — eight creams inside 23 L levels, then the extrusion light
warms them again. It cannot read as a palette.

Look C paints the same measurement's **neutral** reading, solved against the coast light so the
rendered top faces are neutral, not the hex strings:

| band | hex on the volume | flat fill (unlit) |
|---|---|---|
| white | `#edf0ff` | `#e9e9e9` |
| pale | `#d4d4e2` | `#d4d4d4` |
| light grey | `#c0c0ce` | `#c0c0c0` |
| mid grey | `#adadbb` | `#adadad` |
| dark | `#9e9eac` | `#9e9e9e` |

Tone assignment is the one drawable ramp: tone 1/5 white, 2 pale, 3 light (3 dominates in
Tulum), 4 dark, 6 mid, 7 dark. At Tulum z15 the drawn shares are 28% white / 16% pale / 22%
light / 15% mid / 19% dark — the archive's seven unequal families cannot reproduce the measured
29/28/18/16/7 exactly, and this assignment favours separation at the dark tail. Terracotta
stays 0; the wall grade and the casing stay.

Rendered acceptance at the home camera (5-means in Lab on roof-like pixels) is in
`docs/evidence/atlas-looks/README.md`. In summary: with the **60°** volume light the palette
passes — L 91.3 / 83.5 / 77.1 / 66.2, |a*| 2.1-2.5, |b*| 1.4-2.7. With Look C's **35°** sun it
does not: white caps at L 80.7 (neutral) because a horizontal roof receives `sin 35°` instead of
`sin 60°`, and a neutral white above L ~80 is not reachable at 35° without a hex brighter than
255. The look keeps the 35° shadows; the shortfall is stated, not papered over.

## 10. What shipped after the per-footprint key (2026-12-10)

The limit in §1 and §4 — "the archive cannot hit 29/28/18/16/7 from eight unequal families, and
terracotta stays 0" — is gone. The archive now carries a per-footprint `roof` value 0-255
(`BUILDING_FOOTPRINTS.md`), drawn as a continuous ramp over `roof / 255` with six stops at the
measured cumulative shares (0.294, 0.577, 0.760, 0.924, 1.0) and a separate `case` for
`roof == 255`, which is the 0.4% terracotta tail. Walls are a second extrusion with their own
warm stucco ramp over `wall`; no house has a wall the colour of its roof.

| stop | position | hex on the volume | rendered top (measured) |
|---|---|---|---|
| white | 0 | `#f0f8ff` | L 84.6, b +3.2 |
| pale | 0.294 | `#e5ebf6` | L 81.1, b +1.4 |
| light | 0.577 | `#d4dae5` | L 76.3, b +1.2 |
| mid | 0.760 | `#c4cad4` | L 71.6, b +1.3 |
| dark | 0.924 | `#b4bac4` | L 65.6, b +1.3 |
| shade | 1.0 | `#a1a6b1` | L 59.8, b -0.5 |

Terracotta renders through `#dd7448` on the volume (≈ L 57, a +30, b +31) and `#c4643c` on the
flat fill. Walls: `#f4ead7`, `#e9d6b6`, `#dcc39c`, `#c9a170`, `#b07f52` between 0 and 1, weighted
so warm white and cream hold the first 45%.

The rendered ceiling is still look C's: with the paint forced to `#ffffff` the top face measures
L* 86.8 / b +6.5, so the ramp's top stop renders L 84.6 rather than the palette's 93. The 93-60
span is what the **unlit** flat fill draws (it is not lit, so it takes the palette's own values).
The hexes are cooler than the rendered result on purpose (renderings measured |a*| ≤ 0.5 and
|b*| ≤ 3.2 at every stop). Acceptance on rendered pixels is in
`docs/evidence/atlas-roofs-living/README.md`.
