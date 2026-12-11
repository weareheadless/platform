# Roof detail in the app: windows, doors, and more on the roofs

The pitched-roof mesh was accepted as it is (Tulum/Playa, additive hats, coast only, z13+). This
round is the other half of the same sentence — **windows and doors on walls, and more variety in
what sits on the roofs** — with the mesh on. The geometry is the spike's
(`/home/admin/costa-atlas-spikes/roofs`, `docs/evidence/atlas-roofs`), now built from this repo,
drawn by the coast style, and priced in the app.

**The look is not called good here.** The owner judges it from the sheets.

## Facade placement correction

The first live pass put window rows at fixed 2.9 m floor intervals starting at a 0.95 m sill,
which left short houses with one low row and taller buildings mostly blank above it — the owner's
"windows are too low". The builder now chooses `min(4, max(1, floor(height / 3 m)))` rows and
spreads their centres across the usable wall span, from about 0.9 m above grade to 1.0 m below the
top; the one-row case is centred on the wall. The 0.30 m proud slab, the one/two-facade rule, the
per-facade count, and the ground-anchored 0–2.05 m doors are unchanged. A window's top is now
written as `base + 115 cm` rather than rounding the sill and the top separately, so the stored
band is exactly 1.15 m and `verify_roofs.py` checks it without a tolerance.

| configured rows per eligible window building | 1 | 2 | 3 | 4 |
| --- | ---: | ---: | ---: | ---: |
| buildings | 77,397 | 48,407 | 10,183 | 4,854 |

Windows went from 213,041 to 223,988 (+10,947 quads); doors are untouched at 230,264.

**The rim and the step exclude each other, and the step wins.** Dropping the step whenever a rim
was emitted removed all 21,897 stepped volumes, because the rim floor (40 m²) sits below the step
floor (60 m²), so every step candidate also had a rim. The rule is now the other way round: a
stepped volume takes the roof plane and the parapet ring yields on that roof line (21,897 roofs),
which is what removes the "tray" reading — the two are never drawn together and a candidate never
losses both. Rims are on 126,399 buildings (32.5 %), steps 21,897 (5.6 %), ridges 14,178 (4.4 %),
gear 76,922 (19.9 %), openings 230,264 (59.1 %) of 389,522.

The rebuilt archive is 12,088,244 B, **462,306 B smaller** than the previous 12,550,550 B, z15
p95 46.7 KB (was 49.5 KB), max 111.2 KB. The regenerated 16-file asset set is `05cecf2c4f1a`.

Visual proof: `roofs-wall-close-2x.jpg` (z16.3 close pass, z17 native maximum and z19 diagnostic,
each with detail on/off) in this directory; raw sequential captures are kept outside the
repository in `/home/admin/atlas-live-check/roofs-windows/`. The desktop and phone sheets are from
the previous archive and were not recaptured in this pass.

**The one thing to read first.** The openings are on 59 % of buildings and they are on the walls
(`verify_roofs.py`: 149,118 of 149,118 within 0.5 m of the wall, all below the wall top). At the
app's own zoom range they are also **about one pixel wide**: 1.15 m is 0.6 CSS px at z16.3 and
1.03 px at the workspace's `maxZoom: 17`, so they read as a faint darkening of the wall, not as
windows. The z19 diagnostic still shows what the same geometry looks like when it is 4 px wide.
Coverage and geometry are solved; *legibility at the app's zooms is not*, and nothing in this
archive can solve it without either raising maxZoom or drawing windows larger than they are.

- asset: `roofs.pmtiles`, 12,088,244 B, in the shared immutable set (`set hash 05cecf2c4f1a`)
- builder: `front/scripts/atlas-roofs/build_roofs.py` (+ `pitched.py`, `verify_roofs.py`)
- style: `front/src/designs/atlas/lib/map-client.ts` — five layers over the volumes, coast only
- harnesses: `tools/` here (they run against the dev server with the real content env)
- stills: `/home/admin/atlas-live-check/roofs-windows/stills/` (not committed)

Nothing was deployed, uploaded or released. The set is served from the local farm
(`WH_DEV_ASSETS`).

## What changed

1. **`roofs.pmtiles` joins the shared set.** The app asks for `/atlas-map/05cecf2c4f1a/`; an older
   hash is a 404, not a silently different archive. `manifest.mjs --check` reproduces the hash from
   the farm's bytes (16 files, 80.4 MB).
2. **The five layers draw on top of the volumes** in the coast style — `roof-rim`, `roof-step`,
   `roof-ridge`, `roof-gear`, `roof-openings` — from z15 (rim, step, ridge), z15.5 (gear) and
   z16.2 (openings), with the archive's own `roof`/`wall` values so the detail is the colour of the
   cap or the wall it belongs to.
3. **The mesh collision is resolved per building, from the mesh.** A building whose roof
   `roofmesh.bin` draws as planes gets no parapet ring, no ridge quad, no stepped volume and no
   gear. The pitched set is read back out of the shipped container (`pitched.py`) and matched to
   the detail archive by the building's own height, roof and wall values — see *The collision*.
4. **Coverage rebalanced**: rim floor 70 → 40 m² (flat buildings only), ridge share 10 → 25 %,
   gear floor 55 → 45 m² with higher shares, window bands from 100 m² and doors from 55 m² (a door
   is one quad, so it reaches further than a band); two facades above 220 m², a band per floor up
   to the second.
5. **Dead tags dropped**: each layer carries only the tags its paint reads. `wall` was used by
   nothing, and openings carry no palette value at all — ~3 MB of the archive for no visible
   change.

## Heights: how the detail stays on its building

`roofs.pmtiles` stores `b` and `t` in centimetres per feature. For the rim, step, ridge and gear
they are **relative to the building's wall top** `W = max(height, 3)`; for the openings they are
**metres above the building's floor**. The style composes each with the same `RISE` table the
volumes use:

```
rim / step / ridge / gear :  fill-extrusion-base = wallTopAtZoom + b/100
                             fill-extrusion-height = wallTopAtZoom + t/100
openings                  :  fill-extrusion-base = b/100      (0 for a door)
                             fill-extrusion-height = t/100    (2.05 for a door)
```

Every stop of the interpolation is written out, because `zoom` may only be the input of a
top-level `interpolate` — the same reason the roof cap writes its table per stop. So a parapet
sits on the cap at z15, at z16.6 (where the massing is 1.3×) and at z17.4 (1×), and a door stays a
door on the ground while the wall above it is exaggerated.

## The collision: a pitched roof gets none of the flat-roof furniture

`roofmesh.bin` holds one record per pitched building, and that record carries the building's own
`height`, `roof` and `wall`. `pitched.py` reads those records back (z15, full LOD), takes the
convex hull of each record's `dz = 0` vertices — a pitched building is convex by construction, so
that hull is its footprint clipped to the tile — and answers "is this building's roof drawn as
planes" for the detail builder. Nothing is re-derived from the mesh builder's predicate: the two
assets cannot drift, because the signal *is* the shipped mesh.

Matching is by `height`, `roof` **and** `wall` (all three are the source archive's own values, in
both containers), then by footprint overlap: if a pitched hull of the same building covers more
than 5 % of the footprint, the roof over that footprint is planes whatever its centroid says. The
roof value is what makes it honest where the source carries two buildings stacked at the same
spot — OSM plus an Overture addition, or a small house drawn inside a larger flat lot: a small
pitched house does not take the flat building's parapet away, and the flat building's rim is not
counted as a collision.

The result, from `verify_roofs.py` on 80 z15 tiles (the 40 densest plus a spread), 233,915
features:

| claim | result |
| --- | --- |
| rim / step / ridge / gear over a pitched hull | **0** of 59,393 |
| rim/step/ridge carries its building's `roof` value | 59,393 / 59,393 |
| rim inside its building (0.03 m tolerance) | 47,880 / 47,880 |
| gear base at or above the cap | 29,489 / 29,489 |
| openings on the wall (≤ 0.5 m: 0.30 m proud + duplicate footsteps) | 145,033 / 145,033 |
| openings below the wall top | 145,033 / 145,033 |

`verify_roofs.py` exits 0. The inherited 0.5 "metre" tolerances in that script were degrees (it
compared every feature with buildings 50 km away); that is fixed, and it is why the numbers here
differ from the spike's.

## Coverage

389,522 buildings at z15 (the archive's own count). The mesh draws 172,691 of them (44.3 %) with
pitched planes; 216,831 (55.7 %) are flat and carry this round's roof furniture.

| layer | buildings | share of all | share of flat | previous round |
| --- | --- | --- | --- | --- |
| `roof-rim` | 148,296 | 38.1 % | 68.4 % | 51.0 % (70 m² floor) |
| `roof-step` | 21,897 | 5.6 % | 10.1 % | 9.3 % |
| `roof-ridge` | 14,178 | 3.6 % | 6.5 % | 2.4 % |
| `roof-gear` | 76,922 | 19.8 % | 35.5 % | 30.0 % |
| `openings` | 230,264 | **59.1 %** | — | 10.4 % |

Openings are counted once per building: 230,264 doors and 213,041 window bands (a band is one
feature per floor with one quad per window). Gear by kind: tinaco 58,757, A/C 19,776, bulkhead
13,217.

The rim share of *all* buildings falls (51 % → 38 %) while its share of *flat* buildings rises
(68 %): the 44 % of the town the mesh roofs no longer gets a floating parapet, and the 40 m² floor
puts a rim on small houses the previous round left plain.

## Bytes

Built from `out6/heights.pmtiles` and `roofmesh.bin` in 410 s (310 s generating).

| | previous | this round |
| --- | --- | --- |
| archive | 12,317,719 B | **12,550,550 B** |
| features | 486,380 | 725,115 |
| z15 tile payload p50 | 966 B | 903 B |
| z15 tile payload p95 | 51,870 B | **49,477 B** |
| z15 tile payload p99 | 88,755 B | 91,829 B |
| z15 tile payload max | 111,526 B | 117,778 B |

By layer: rim 5.45 MB (43 %), openings 4.99 MB (40 %, was 16 %), gear 1.18 MB (9 %), step 0.73 MB
(6 %), ridge 0.35 MB (3 %). The file itself is 12,550,550 B,
`sha256 4e466963afa06331cf6de07c7189f2d607d6792bf4531d91f7ac018125051b95`, and it is what the
manifest's `roofs.pmtiles` entry hashes into set `9b7d10e61269`.

**There is no z16 level** — the source declares `maxzoom 15` exactly as `heights` does, so a z16
or z17 camera fetches z15 blocks and overzooms them. So there is no z16 p95 to report: the block a
z16 viewport pays is a z15 block, and its worst case is the z15 max, **117,778 B**. What a z16
viewport actually costs in practice was measured on the wire (below): 9 to 10 range requests and
13.6 KB (Tulum, blocks already resident) to 553 KB (Playa, first visit to that block).

## What one frame costs

1440 × 900, `api.roofDetail.setVisible(false)` for the "off" column; median of five painted
frames, counted at `drawElements`/`drawArrays` with the same instrument the mesh round used.

| pose | added draws | added triangles | frame triangles on / off | share added |
| --- | --- | --- | --- | --- |
| z15.8 Tulum, pitch 52 | 70 | 394,983 | 1,346,897 / 951,914 | +41 % |
| z16.3 Tulum, pitch 60 | 79 | 707,127 | 1,652,405 / 945,278 | +75 % |
| z17.5 Tulum, pitch 55 | 38 | 601,254 | 1,431,258 / 830,004 | +72 % |
| z16.3 Playa, pitch 60 | 98 | 1,253,282 | 2,380,868 / 1,127,586 | +111 % |
| z17.5 Playa, pitch 55 | 52 | 811,652 | 1,550,271 / 738,619 | +110 % |
| 390 × 700, z15.8 Tulum | 42 | 332,218 | 1,156,488 / 824,270 | +40 % |
| 390 × 700, z16.3 Tulum | 54 | 620,269 | 1,460,899 / 840,630 | +74 % |
| 390 × 700, z16.3 Playa | 33 | 531,572 | 972,840 / 441,268 | +120 % |

The triangles are the honest cost of `fill-extrusion`: a parapet is a ring polygon, so the engine
triangulates its outer wall, its inner wall and both annular caps — the inner wall and the bottom
cap are never visible. Roughly half of the 1.25 M triangles at Playa are faces nobody can see. A
rim drawn as four boxes would cut that and add draw calls; this round did not change the spike's
geometry, and the number is here so the trade can be made on evidence.

## Cold opening shot, with and without the detail

Three runs each, fresh context, `/explore` → click Tulum, bytes from CDP `encodedDataLength`; the
"without" runs abort every `roofs.pmtiles` request.

| | with detail | without detail |
| --- | --- | --- |
| `roofs.pmtiles` bytes | **543,156 / 761,956 / 571,213 B** (41, 41, 44 range requests) | 0 |
| `roofmesh.bin` bytes | 684,727 / 638,632 / 683,622 | 623,813 / 635,450 / 631,568 |
| intent → handover | 1,687 / 1,487 / 1,374 ms (**p75 1,687 ms**) | 1,667 / 1,603 / 1,374 ms (p75 1,667 ms) |
| intent → city settled | 24,846 / 24,503 / 24,451 ms | 24,607 / 24,878 / 24,667 ms |
| page total | 6.27 / 6.36 / 6.33 MB | 6.60 / 6.61 / 6.65 MB |

The cold budget is intent → handover ≤ 3,500 ms: **met with 1.8 s to spare.** The detail adds
about **0.25 MB p50 (571 KB) of archive fetched during the opening shot** and, at this sample,
nothing measurable at handover (with 1,374–1,687 ms, without 1,374–1,667 ms; the spread between
runs is larger than the difference). The mesh-only round measured p75 1,437 ms; with both the
mesh and the detail the p75 here is 1,687 ms on three runs — inside the budget, and not something
I would call a free addition.

Per pose, on a fresh page (camera jump after the landing, wire bytes for the two archives):

| pose | `roofs.pmtiles` | `heights.pmtiles` |
| --- | --- | --- |
| z15.8 Tulum | 0 — the `?city=tulum` landing pose is **z15.35**, so its 19 z15 blocks (503,336 B) are already resident before the jump | 0 |
| z16.3 Tulum | 9 requests, 13,625 B | 8,750 B |
| z17.5 Tulum | 4 requests, 267,736 B | 63,156 B |
| z16.3 Playa | 10 requests, 552,778 B | 308,380 B |
| z17.5 Playa | 5 requests, 348,714 B | 182,473 B |

z17.5 is not "more than z16.3": a tighter camera asks for fewer z15 blocks, and which blocks were
already resident depends on the landing frame. Measured directly: the `?city=tulum` landing sits at
z15.35 and pulls 19 z15 blocks of `roofs.pmtiles` (503,336 B) before any camera move — that is the
bulk of what a cold opening shot fetches, and it is why the handover figures above scatter by more
than the detail's own cost.

## Idle

`__atlasRenders` at z15.8, pitch 52, detail drawn: **223 before, 223 after 4 s** (delta 0), mesh
`stats()` unchanged (`fetched 70`, `drawn 30`). The detail is style layers, so it does no per-frame
work; only the mesh requests a repaint when a tile lands.

## Suites

From the repo root, against `http://127.0.0.1:4341`:

| suite | exit |
| --- | --- |
| `node scripts/test-atlas-arrival.mjs` | 0 |
| `node scripts/test-atlas-journey.mjs` | 0 |
| `xvfb-run -a node scripts/verify-atlas-workspace.mjs http://127.0.0.1:4341` | 0 |

## Sheets

| file | what |
| --- | --- |
| `roofs-desktop-on-off.jpg` | z15.8 / z16.3 / z17.5 Tulum and z16.3 / z17.5 Playa, detail on vs hidden, same camera and tiles |
| `roofs-phone-on-off.jpg` | 390 wide, 700 px clip (a full-height headless phone shot drops the canvas) |
| `roofs-wall-close-2x.jpg` | the app's max zoom (17) and a z19 diagnostic frame, 1:1 of a deviceScaleFactor 2 still |
| `roofs-z15.8-crop-1to1.jpg` | the z15.8 descent frame, 720 × 450 crop of each side at 1:1 — the pose the last round called invisible |

Full-resolution stills, `measure.json` and `close.json` are in
`/home/admin/atlas-live-check/roofs-app/`.

## What still reads badly

- **The windows are one pixel.** `maxZoom: 17` means one CSS pixel is 1.1 m, so a 1.15 m window
  is ~1 px (0.6 at z16.3). At 2× device pixels that is 2 px of a still, and the 1:1 crop in
  `roofs-wall-close-2x.jpg` shows exactly that: a dark tick on the wall, not a window. The z19
  diagnostic frame — maxZoom raised in the page for that shot only — shows the geometry the archive
  really carries, and is not a view the owner can reach. Making windows read needs the workspace's
  zoom range to change (z18.5–19 would put them at 2–4 CSS px), not more geometry.
- **Only the longest facade carries windows** on buildings under 220 m² (two above). From half the
  bearings the wall in front of the camera is the one without them.
- **A parapet ring and a stepped volume on the same building read as a tray** at close range: the
  step rises out of the ring. At the app's max zoom (4–8 px) it is invisible; in the z19 still it
  is the clearest thing in the frame. One line in the builder (make step exclusive with rim, as
  ridge already is) fixes it; this round did not take it because the app cannot show it.
- **Doors sit at 40 % along the longest facade**, which is not the street; a door on the back of a
  house is a dark patch nobody asked for.
- **The pitched 44 % of the town still has no wall detail beyond windows** — no rim, no gear — so
  the roofscape is now two kinds of roof, and at z15–16.3 a pitched roof with windows on its wall
  and nothing on its cap reads as the plainer of the two.
- **Rims and steps are the same colour as the cap** by design, so they read through their thin
  shadow and the difference in silhouette, not as a light/dark edge.
- **Ridge lines at 2 cm proud** are below the depth of a z15 tile's own shading at distance; they
  read as a faint seam where they read at all.
- Small houses under 40 m² still get no rim, and they are a large share of the pixels at z15.8.
