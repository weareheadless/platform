# Riviera Maya rooftop realism — before/after Chromium stills

Local software-Chromium (SwiftShader) comparison of the V4 world roof kit + building parapet
revision on the real Tulum scene. The package served by the page selects the two sides; the
camera poses, listing seed (`hygge`), viewports and UI states are identical within each pair,
so the visible change is the rooftop/parapet generation. No deploy/upload/push and no
`front/src` listing code edits (only the generated world package manifest/report changed).

| Side | World package | City base version | Roof kit (build) | Instances | Roof triangles | Batch JSON raw / gzip |
| --- | --- | --- | --- | --- | --- | --- |
| before (`ff70d4549e70`) | `ff70d4549e70` | `0fc42594c33085123442fb65` | 1.0.0 (`47f67db8f2f43b2f`) | 12,465 (7,831 buildings, 237 pools) | 585,185 | 551,249 B / 223,253 B |
| after (`d3e367077074`) | `d3e367077074` | `1b5e30d4a519ee2ccfd88d26` | 1.2.0 (`f7411e5cf5587d7e`) | 87,486 = 87,317 roof on 21,404 buildings + 169 beach palapas | 1,286,318 (1,280,910 roof + 5,408 beach) | 3,662,561 B / 1,370,367 B |

Deltas against `ff70d4549e70`: roof-kit instances **+75,021 (+601.9 %)**; roof-kit triangles
**+701,133 (+119.8 %)**; batch JSON raw **+3,111,312 B (+564.4 %)**, batch JSON gzip
**+1,147,114 B (+513.8 %)**. Coverage is 88.1 % of buildings decorated (vs 32.2 % before),
so the triangle/batch totals rise while per-decorated-building cost stays light
(~59.8 roof-kit triangles per decorated roof vs ~74.7 before). Whole world package raw bytes
**36,662,509 → 40,194,942 (+3,532,433 B, +9.6 %)**; gzip **35,511,900 → 39,012,241
(+3,500,341 B, +9.9 %)**. That package delta is the +234,898 building-mesh triangles for
parapet lips (+2.35 MB gzipped geometry) plus the denser roof batches embedded in the same
tiles (+1.26 MB gzipped batches); all non-roof geometry, canopy, buildings palette, sea,
lighting and density are unchanged. Claim text is byte-identical and `verify-fit` reports
0 claim-isolation violations:
`Generic artistic urban decoration generated deterministically from building ids. Not verified property features, not listing data, not attached to any listing.`

## Parapet lip (every flat roof)

Baked into the city building mesh only for roof perimeters; the neutral archive roof paint
remains the roof deck base. Every one of the **24,288 building roofs** and **940 stepped
upper volumes** gets a **0.30 m high, 0.42 m wide** raised lip: the existing wall/rim is
raised to deck + 0.30 m and a slightly darker roof-derived top band (`roofCol × 0.86`, from
the same archive roof ramp) slopes inward to the original deck height. Band outer/inset rings
are shared vertices and the roof cap is triangulated on the inset ring, keeping the added
geometry to ~2 triangles per footprint edge (building mesh 829,681 → 1,064,579 triangles,
+234,898; city total 7,342,517 → 7,577,415). Each sector reports
`parapetLipRoofs`/`parapetLipStepCaps`; `verify_dist` checks all 56 tiles
(24,288 + 940 = 100 % coverage) and `roofs.json`/`verify-fit` prove no prop overlaps the lip
(min clearance 0.418 m, 0 violations).

## Deterministic roof rules (one coherent composition per building)

`classifyBuilding`/`layoutBuilding` use only the building id (hashed with
`unit(id + "|roof-kit|1|key")`), footprint/height and offline site context (`work/coast-field.png`,
`work/ocean.json` and `work/roads.json`); never listing data, pins, selection, camera/view,
snapshot or tenant config. Beach/hotel classification and beach umbrella placement read the
**rendered vector coastline** from `city/work/ocean.json` — the same ring that builds the
sea mesh — instead of the coarser coast-field raster, so beach umbrellas sit on the rendered
sand strip (15.1–26.9 m landward of the vector shore, 169/169 on land). Prototypes are 30
shared low-poly meshes (sum 928 tris, down from 1,022 for 24; heavy shade/tinaco prototypes
were simplified while the new bento-style props stay light: `service:box` 12 tris,
`ac:roof:unit` 12, `tinaco:roof:*` 15, `lounger:deck` 10, `planter:long` 12, `pergola` 22,
`malla4` 18 / `malla3` 15, `palapa` 40, `palapa:roof:*` 42, `pool:round` 42, `palapa:umbrella`
32).

| Archetype / rule | Result (after) |
| --- | --- |
| `house-plain` (default; service-only) | 13,385 = 10,294 service-corner (seeded `serviceBox` 0.90) + 3,091 plain; grouped corner: access box (12 tris, 2.3 × 1.76 × 1.85 m, dark door) + 1–2 tinacos (15 tris each) beside it, optional AC; corner seating falls back inward/near the box when footprint edges taper, so props stay in one corner |
| `house-terrace` (about one third of houses) | 6,167 = **31.5 %** of the 19,552 house-classified roofs (area ≥30 m², usable min side ≥2.9 m, h ≤14 m, seeded 0.48); planter along an edge + malla/pergola shade + 2 loungers; **4,342 / 6,167 (70.4 %)** carry the full malla/pergola + planter + couple loungers, 5,805 carry shade + planter + at least one lounger |
| `condo` / apartment (3+ storeys or large footprint) | `round(height/3) >= 3` OR footprint area ≥150 m²; pool-feasible thresholds area ≥58 m², usable min side ≥4.2 m, long side ≥5.4 m, ratio ≥0.58, aspect ≤3.2, seeded 0.88. 4,381 condo pool-deck roofs (plus 31 hotel beach pools = **4,412 decorative pools**: round 2,653, lap 1,140, plunge 619); edge pool + deck loungers + one palapa/pergola/malla + edge planters. 3,908 / 4,412 pools (**88.6 %**) carry the full pool + lounger(s) + shade + planter composition; 4,090 have loungers, 4,331 shade, 4,267 planters |
| `hotel-beach` low coastal | `palapa-roof` on low (≤9.6 m) buildings within 380 m of the rendered vector shore: **251** thatched palapa roofs placed (115 square, 104 standard, 32 deep), covering the roof; 31 other coastal hotels get `beach-pool`; **169 beach `palapa:umbrella`** placed on the rendered sand strip (see beach audit below) |
| `commercial-service` | 73 roadside/large commercial roofs, box + 2–3 tinacos + 2–3 AC units, utility-only |

Service totals: **15,823 service boxes**, **21,649 tinacos** (roof prototypes: 13,376 beige +
8,273 dark), **2,636 AC units** (`ac:roof:unit`, 12 tris), **18,624 loungers**, **13,689
planters**, **10,233 shade items** (palapa 1,675, pergola 504, malla4 2,335, malla3 5,719),
**251 palapa roofs**, **169 beach umbrellas**. 13,779 roofs carry access box + ≥1 tinaco
(64.4 % of the 21,404 decorated roofs, 56.7 % of all 24,288 flat roofs); 3,748 carry two or
more tinacos. Grouping is deterministic (tiered corner/L-arm candidates around one corner;
compact shade/planter/lounger fallbacks anchor to the same terrace cluster — no random
scatter). Kinds: deck 18,624, garden 13,689, shade 10,233, utility 40,108, pool 4,412,
thatch 251, beach 169.

## Still pairs

`before/` and `after/` each hold **16 PNGs** at the same poses:

- `desktop-city.png`, `desktop-neighbourhood.png`, `desktop-listing.png`
- `desktop-close-32m.png` (free pose, 32 m AGL, pitch −34°)
- `desktop-wide-3600m.png` (free pose, 3600 m AGL, pitch −32°)
- `desktop-amenity-close.png` (new: free pose at 32 m AGL centred on the composed condo
  pool-deck roof at central Tulum `(-180.8, -289.3)`, camera north of the roof at
  `(-180.8, 32, -325.237)`, heading 180°, pitch −24° so the roof at ~16 m is centred)
- `desktop-beach-palapas.png` (new: free pose at 50 m AGL over the sand strip near
  `(2880, 50, -1150)`, heading 355°, pitch −30° looking along the beach: beach palapa
  umbrellas on the rendered sand strip, sea to the right, hotel strip to the left)
- `desktop-palapa-roofs.png` (new: free pose at 60 m AGL over `(2870, 60, -1130)`, heading
  340°, pitch −28° looking inland across the low hotel strip: thatched palapa roofs on low
  buildings)
- `phone-city.png`, `phone-neighbourhood.png`, `phone-listing.png` (Browse tab 60 % sheet,
  listing ring state; Browse tab collapsed for free poses)
- `phone-close-32m.png`, `phone-wide-3600m.png`, `phone-amenity-close.png`,
  `phone-beach-palapas.png`, `phone-palapa-roofs.png`

Viewports: desktop 1440×900; phone 390×844 (`isMobile`, `hasTouch`, reduced motion,
deviceScaleFactor 1). `before/capture.json` and `after/capture.json` record each pose,
package hash, manifest claim and errors (0). The selected real listing seed is `hygge`; no
props or labels were attached to the listing pin/ring, panel, facts or compare surfaces.

Capture command (one Chromium at a time; swap package manifest for `before`, restore
`after`):
`PLAYWRIGHT_REQUIRE_FROM=/home/admin/shot/ node scripts/capture-atlas-roofs-archetypes.mjs http://127.0.0.1:4349 before docs/evidence/atlas-roofs-archetypes`
(`before` package `ff70d4549e70`; `after` package `d3e367077074`).

## Proof runs (final package)

- `verify_dist.mjs`: pass — 56 tiles, 24,288 buildings, 940 step caps (100 % parapet stats),
  39 non-empty embedded roof sectors, 87,486 embedded instances, 0 separate batch requests,
  roads all-up, windows unchanged (150,125 openings / 300,250 tris), key cells accurate
  (24,288 buildings), `errors: []`.
- `verify-fit.mjs`: pass, 0 errors — layout determinism mismatches 0 (24,288 buildings,
  4,944 single-building/listing-like samples); export mismatches 0 / 87,486 checked; fit
  violations 0 (min clearance 0.418 m, 192,234 pair checks, 175,450 canopy checks, 3,351
  step-cap checks); beach audit 169/169 on land, 15.1–26.9 m landward of the vector shore,
  ≥10.1 m from roads, min pair gap 3.4 m, 0 violations; claim isolation 0 violations;
  batch bytes 3,662,561 raw / 1,370,367 gzip; max sector 335,038 triangles; frustum
  estimates desktop city 7,827 inst / 121,595 tris, neighbourhood 1,648 / 26,073, listing
  752 / 11,965; phone city 2,102 / 32,769, neighbourhood 703 / 11,023, listing 377 / 5,885;
  merged draws remain at most 2 per visible sector with items (1 solid + 1 water).
- `test-kit.mjs`: 27/27 passed; `test-sample-node.mjs`: 22/22 passed;
  `test-atlas-world-v4-metrics.mjs`: 29 assertions passed; `test-atlas-world-v4-opening.mjs`:
  203 (Node); `test-atlas-world-v4-recovery.mjs`: 62; `test-atlas-world-v4-lifecycle.mjs`:
  48; `verify-atlas-w2-ssr.mjs`: 61/61.
- Browser suites (run sequentially, one Chromium at a time, after captures):
  `verify-atlas-w3-opening.mjs` **74/74 passed** in the clean isolated re-run (the first
  combined pass logged 73/74 with one hidden-tab clock-resume timing flake under software GL;
  isolated re-run passed 74/74, log `opening-rerun.log`); `verify-atlas-browse-compare.mjs`
  **152/154 passed** with the two existing unrelated media-fixture / compare-header photo
  assertions failing (`desktop compare header photo is 128×80` and `phone Detail shows the
  real listing photo (media fixture) when published`, identical on the old package and not
  touched by roof work); `verify-atlas-w4-home.mjs` **213/213 passed**. Logs:
  `/home/admin/.cache/opencode-tmp/atlas-roofs-work/suites-final2.log` and `opening-rerun.log`.
- Pin placement analyzer against `front/public/_front/atlas-world-v4/d3e367077074`: 145
  listings, 131 placed, 0 in sea, 0 over 1 km, mean/max error 0 m.
