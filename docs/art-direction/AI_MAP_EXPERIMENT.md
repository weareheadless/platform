# Can offline AI art make Tulum feel less blocky?

**Decision to make:** which visual improvements from the [approved Unfolded
mockup](concepts/atlas-focus-unfolded.png) are worth bringing into the moving
map? First buy at most three art studies. Only after visual review, build one
small working example with the existing renderer. A beautiful still is evidence
of taste, not evidence that we can fly through it.

**Outcome (owner, 2026-12-14): C · Cinematic world is chosen.** C "fails" only
the framing/registration gate (0/10 landmarks within 1% width, focus 1.42%), so
its pixels are not a geographic surface. It is the visual/material target for
the one-block prototype; see [the decision record](../evidence/ai-map/DECISION.md)
and [cost estimate](../evidence/ai-map/COST_ESTIMATION.md).

Scope: one daytime view of Aldea Zama, one nearby block for motion, no deployment.
No inference in the browser or on a visitor's request. No town-wide generation,
model training, new map archives or paid infrastructure for this test.

## 1. Freeze the control — no AI spend

Use the [existing close view](../evidence/atlas-canopy-coast/app-01-close-day.jpg)
to check the framing. Capture the **current** map once for all three edits. From
the repository root with the local Atlas front and assets running:

```sh
node scripts/compare-art-reference.mjs http://localhost:4348 \
  --query "miniature=on&reveal=off" --poses 01 --skip-motion \
  --out docs/evidence/ai-map/control
```

Keep the unlabelled `.work/01-app.png`, masks and camera report together.
Check the image is complete, no WebGL loss, tiles settled, no dashboard, pin
or text baked in. Record commit, set and tree IDs, camera, clock, viewport,
pixel ratio and image checksum in `docs/evidence/ai-map/run.json`. Reject an
incomplete capture. If the local front is unavailable the archived JPEG can
serve for **art only**; recapture a matching runtime baseline for step 4.

Before editing, mark ten visible landmarks on a separate overlay: junctions,
distinctive roof corners distributed across the frame and the intended focus
point. Use the existing layer masks for inspection; they are not a depth map.
Prepare a simple local A/B wipe with synchronized zoom, full frame and 1:1
crops of roof edges, canopy and street. Test alignment with the control twice.

## 2. Make three independent edits — first spending gate

Get the configured provider's current quote including image inputs, size and
output. Show the owner the maximum total and get approval before spending.
If pricing is unknown, stop at the free preparation. One output per direction,
same model, resolution and aspect, no automatic retries or upscales. Log actual
charges, model version, prompt, settings and seed if available. Failed billed
attempts count. Never use a previous edit as the next input.

**Shared instruction** — edit the control only. Preserve the exact projection,
crop, street network, footprints, heights, roof silhouettes, tree distribution,
sun direction and daylight. Warm tan walls, varied neutral roofs, crisp distance,
gentle foreground. No new floors, pools, amenities, landmarks, lettering or UI.
Use our own render, not third-party aerial imagery. Keep the dashboard mockup
beside the review sheet as an art reference, not a source of geography.

| Output | Append to the shared instruction | What we learn |
| --- | --- | --- |
| A · Enhanced miniature | Keep the miniature construction. Add subtle plaster grain, parapet shadows, façade recesses and irregular leafy edges. | Are materials enough? |
| B · Architectural illustration | Use finely drawn edges, layered botanical marks, quiet tonal washes and warm reflected light. Avoid heavy outlines. | Does deliberate stylisation make simple shapes convincing? |
| C · Cinematic world | Aim for the mockup's luminous architectural realism, natural surface variation, rich foliage and soft contact shadows. Keep the same lens. | How much of the desired look depends on missing geometry? |

Use image editing first. If a provider cannot hold composition, record that
failure. A separately priced depth/edge-conditioned rerun is a later decision,
not an automatic fourth image.

## 3. Review before building

Show the original and A/B/C at identical scale, first bare, then beneath the
same transparent white dashboard overlay. Use the same crop or padding for
every image; no local warping to conceal drift. Mark missing anchors as failed.
Proposed structural gate: at least 9/10 within 1% of frame width, focus point
within 0.5%, no rerouted road, invented amenity or moved building. A failed
image can inspire a material but cannot be used as a geographic surface.

Ask the owner: **Which looks least blocky, still feels like Tulum, and lets
the property information lead?** Include “none”. Record the two most useful
visible differences and classify each as surface, silhouette, lighting or
camera. If none improves the view, stop. If the gain comes from balconies,
roof profiles or canopy shape, test geometry on one block rather than buying
more textures. If it comes from light, try the existing shaders first.

## 4. Prove the winning feature in motion — separate go/no-go

Build one local, reversible A/B switch, default off. Change one feature at a
time. For a surface win, start with one small seamless material sheet, neutral
lighting, no baked shadows or perspective. Use a hand-made stand-in first;
quote any new AI asset separately. Check the actual layer supports stable UVs
before building an atlas. If it does not, prototype one bounded custom mesh,
not a renderer rewrite. Anchor detail to world coordinates, use mipmaps and
vary repeats deterministically. Preserve the neutral roof range and night
lighting. Never project the generated still onto the ground or claim that
invented details depict a listing.

Reuse the existing flight and [motion checks](../ATLAS_FLIGHT_DIRECTION.md).
Record matched continuous passes: approach, low oblique crossing, sideways
reveal, reverse, early and late listing changes. Include the block boundary
and a neighbouring view not used to generate the art. Inspect for swimming,
repetition, seams, popping, pin drift, black horizon and ground shake. Record
existing defects in the control separately. Repeat at night and with the
dashboard open. Keep the original map usable if the optional asset fails.

## 5. Cost and performance decision

Proposed limits for the spike, not measured results. Alternate control and
candidate on the same desktop and physical phone, five cold runs each and
three warm flight replays per device. Keep cache policy, network, camera and
clock fixed. Run one browser at a time. Report paired deltas and ranges;
repeat noisy results before declaring a pass.

- Full opening on every visit, useful map within 3.5 s; no new blocking
  request or AI call. If the control already misses, report it and withhold
  release approval. Load optional detail only after the useful map.
- Target ≤256 KiB extra transferred for the block, ≤4 MiB extra GPU texture
  storage including mipmaps, ≤1 additional draw per frame. Measure decoded
  allocation separately from file size.
- Median paired p95 frame-time regression ≤5% during flight; report dropped
  frames and long stalls. No new idle repaint loop, hidden-tab work or
  reduced-motion regression. No phone pass based on desktop emulation.
- Record billed generation, human cleanup time, reusable versus unique assets
  and incremental transfer per visit. Estimate wider coverage from **unique**
  sheets plus any per-block work, not the price of one attractive screenshot.

Deliver the comparison sheet, landmark overlay, cost ledger, paired flight
clips and measurements under `docs/evidence/ai-map/`. Recommend **reuse,
revise or stop**. Extend only after the owner accepts the moving result and
the measured cost. A style win with a performance failure stays a reference.

## 6. Prototype status — 2026-12-14

The one-block A/B prototype is built and local, default off (`?materials=on` on
the coast model look). Four raw 1024² sheets cost four of the ten approved
image calls (wall plaster, concrete roof, canopy foliage, limestone sand).
The deterministic offline builder (`front/scripts/atlas-materials/build_kit.py`)
turns them into four seamless 512² WebP sheets in a content-addressed kit
`front/public/atlas-materials/ddd62d6449a6/` (246.0 KiB total; wall, roof and
canopy requested by the prototype, v2 since 2026-12-14).

v1 (`b1343acf10de`) kept the raw sheets' low contrast and moved the day frame
by only 2.72/255 mean; the owner rejected it as invisible. v2 rebuilds the wall
and roof detail from the same raw sheets with a deterministic tileable
weathering field under the same 256 KiB budget (no new generation or spend),
and adds the C cinematic day calibration (`clock.mjs` `CINEMATIC_DAY`: warm
tint, lower exposure, deeper contrast, richer sea/canopy, stronger shadows,
roof value scale) behind the same flag; night stays on the shipped R9 palette.
The flag also adds a textured tree-class ground layer from the separate
`canopy-mat.pmtiles` archive (AI foliage sheet masked to WorldCover tree cover,
`9a6eb0770083`, 10.7 MB; not part of the kit).

At runtime the flag adds two translucent `fill-extrusion-pattern` overlays on
the existing walls and roof caps, textures the existing pitched-roof mesh and
canopy shaders with world-/crown-anchored UVs, and adds the canopy material
raster layer. Geometry, layer order and the live day/night clock are unchanged;
the flag off issues zero material/canopy-mat requests and compiles the original
shaders. Evidence, paired frames and measurements:
[materials/prototype](../evidence/ai-map/materials/prototype/README.md).

Measured v2 (close pose, day): off→on mean PNG diff 27.10/255; full-frame
luminance 113.3→89.8 (C 92.5), std 44.8→45.9 (C 49.0), buildings mean RGB
`(120.0, 104.0, 80.0)` vs C `(118.2, 101.0, 72.0)`, sea `(91.4, 128.9, 145.7)`
vs C `(92.0, 133.8, 141.1)`; night mean luminance unchanged at 41.9. Off
requests none; on transfers 434,706 B on dev (kit + canopy-mat ranges).

Next gate: owner visual verdict on the paired day/night frames, then motion,
phone and cost checks (section 5) before any default-on or wider material set.
