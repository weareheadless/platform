# P05d — frozen shared art kit

**Kit id:** `atlas-world-kit-p05-frozen-1` (see `kit-manifest.json`, `checks.json`, `cost-ledger.json`, `contact-sheet.jpg` / `.png`, `views/`).

Frozen for **both** future paths (`native` and `three`) with one shared mesh fixture (`../block/mesh-sample.json`); neither candidate may be optimised with different art. Raw 1024 PNGs remain offline evidence only; only the four existing runtime WebPs are referenced by the app.

## Contents

- **Existing runtime sheets (4):** `wall-detail`, `roof-detail`, `canopy-detail`, `ground-sand` — real digests/dimensions/channels/bytes re-verified at freeze time. `ground-sand` is existing but not wired into the map.
- **Missing generated sheets (5) — BLOCKED, not generated:** `sea-water-planes`, `sky-cloud-density`, `facade-modular`, `roofscape-modular`, `canopy-cutout`. Each has an explicit labelled **procedural placeholder** (code path + evidence swatch only; `runtimeAsset: false`), proposed dimensions/channels/wrap/world period/GPU format/mip policy/fallback/prompt, and generation status `BLOCKED` because no working image model and no current quote are available. Exact price and worst-case bound are `UNVERIFIED`; zero paid calls/spend in P05.
- **Contact sheet + per-sheet views:** raw (resized) / runtime tiled 1×1 / 3×3 repeat / oblique-grazing / mip-reduced ladder; placeholder rows are explicitly labelled as placeholders, not assets. Seam ratios measured per sheet (`checks.json.sheetChecks`): runtime WebP cross-seam/interior mean absolute difference x/y — `wall-detail` 2.0585/0.2942 (existing signed detail overlay; x seam is a visible repeat edge, recorded honestly and unchanged), `roof-detail` 0.0569/0.6243, `canopy-detail` 0.2381/0.2343, `ground-sand` 0.5174/0.608. All four existing runtime sheets are full-bleed tiles with **no sub-island atlas remap**, so adjacent-module bleed is not applicable to them; proposed future atlas crops/gutters are listed in each manifest entry's `proposedCrops`. Signed-detail overlays (`wall-detail`, `roof-detail`) are achromatic black/white+alpha perturbation textures (`rgbPureBlackOrWhiteShare: 1.0`), not albedo or cutout images; alpha coverage 0.8975/0.9314 at 512². `canopy-detail` and `ground-sand` are opaque RGB. No alpha-cutout sheet exists yet, so cutout halo/fringe checks are explicitly `BLOCKED` with `canopy-cutout` (`constraintChecks.cutoutAlphaFringeCheck`).
- **Runtime ramp samples (honest inherited status):** `checks.json.constraintChecks.runtimeRampSamples` records Lab samples from the production ramps: `ROOF_HEX` L* 66.8–98.2 / max |a*| 0.71 / max |b*| 10.06; `ROOF_FLAT_HEX` L* 61.0–95.1 / |b*| 9.38; `RIM_HEX` L* 70.5–100 / |b*| 10.16 — all warm-neutral existing ramps (`FAIL_INHERITED_EXISTING` for strict L* 68–96 and |b*|<3, not modified in P05); `WALL_HEX` is warm tan (b* positive up to 36.6) and passes the wall rule. The strict neutral reference in P05 is explicitly the procedural placeholder swatch, not a claim that the inherited ramp is strictly neutral.

## Neutral roof / tan wall checks

- **Procedural neutral roof placeholder swatch:** `PASS` L* 68–96 (measured min/p50/max 68.12 / 82.76 / 95.84, 29 distinct rounded levels), |a*|,|b*| < 3 (max 0.0) — explicitly a placeholder, not a generated sheet and not wired.
- **Existing raw `roof-concrete.png` (offline only, not shipped):** `FAIL_INHERITED_EXISTING` — warm cast (mean b* ≈ +4), p1 L* ≈ 52 below 68, only ~21% pixels have |a*|,|b*| < 3. Not relaxed, not modified in P05; P06 must recalibrate or an owner-approved neutral roof sheet must be generated. Runtime `roof-detail.webp` is an achromatic signed perturbation overlay.
- **Walls:** raw `wall-plaster.png` is warm tan stucco (mean b* ≈ +6.8, a* ≈ 0) → `PASS` tan walls.
- **Lit roof pixel clusters** are measured from the P00 real control frame under the building mask and reported separately in `checks.json` (`constraintChecks.litRoofClusters`), never mixed into albedo checks.
- No new coloured/terracotta roofs; the existing archive's 0.4% terracotta tail predates P05 and is documented, not expanded. No pools/amenities/listing features are added; manual review + contact sheet recorded. No runtime inference.

## Cost ledger

`cost-ledger.json` records the prior 7/10 calls (3 candidate studies + 4 material round; 3 remaining under the old allowance), the fresh owner approval recorded in P04/P05 dispatch for the five missing sheets, provider availability `BLOCKED`, zero P05 calls/spend, historical old-rate range `$0.04–$0.15` per sheet as **estimate only**, and per-sheet `exactUnitPriceUsd: null`, `inputReferenceFeesUsd: null`, `exactQuoteStatus: UNVERIFIED`, `worstCaseLineUsd: null`, `status: BLOCKED`. The bound is unknown, so the paid-generation gate stops here pending a working model/quote.

## Memory / transfer ledger

Decoded bytes use the conservative rule `width*height*4 * 4/3` (RGBA8 full mip estimate), not only WebP/transfer bytes. Existing runtime WebPs total `251,936 B` transfer / `5,592,404 B` decoded estimate (4 × 512² sheets). Missing sheets are not generated so transfer bytes are `UNVERIFIED`; desktop RGBA8 decoded estimates sum to **`23,767,721 B`** (~22.7 MiB) for the five missing sheets and phone-sized estimates sum to `6,990,505 B` (~6.7 MiB). If all five loaded at once on desktop they would exceed the first-visible upgrade ceiling `1,048,576 B` (~22×) and approach the phone resident ceiling `24 MiB` above control; existing + missing combined decoded estimate is `29,360,125 B` desktop. P06/P07 must tier by distance/LOD, use mobile sizes/packed channels and measure actual upload; no runtime bytes are claimed for placeholders.

## Reproduction

```bash
python3 docs/evidence/atlas-world-focus/P05/scripts/build-kit.py
node scripts/test-atlas-world.mjs
```

`build-kit.py` reproduces identical content digests/views/checks across reruns (only `generatedUtc` changes). It performs no network call, no image generation and no spend.
