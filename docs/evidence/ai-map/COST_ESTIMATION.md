# AI map experiment — reuse plan and prototype cost estimate

Updated 2026-12-14. All amounts are USD estimates from published OpenRouter rates, not an invoice.
The image calls were made through the OpenChamber image tool, which does not return a
per-call `usage.cost`; reconcile the final exact charge in the provider console.

## 1. What the experiment cost

| Item | Value |
| --- | --- |
| Model | `openai/gpt-5.4-image-2` (OpenRouter) |
| Published rates | $8/M prompt tokens · $15/M text output tokens · $30/M image output tokens |
| Provider example | 4,175 completion tokens = $0.04 (source reference tokens extra) |
| Calls made | **3** — one control edit each for A, B, C |
| Retries | 0 |
| Approved cap | **$1.00** for three calls |
| Estimated spend | **$0.12–$0.45** total ($0.04–$0.15 per edit); within the cap |
| Outputs kept | 3 raw 1536×864 PNGs (`raw/`) + 3 normalized 1440×833 PNGs |

The hard approval gate is already respected: three calls, no automatic retry, no upscaling.
Any further paid call needs a fresh approval.

## 2. Reuse rule for the prototype

**Generate once at authoring time; never redraw every house and never infer at runtime.**

- **Runtime inference: $0.** Visitors download ordinary cached assets; no AI API, queue or GPU
  is in the browsing path.
- **One winning study, reused.** The chosen A/B/C frame is the art-direction source. The
  prototype uses patches/material swatches extracted from it (plaster, roof, canopy, street/sand),
  cleaned and tiled locally, rather than generating a new image per block or building.
- **Shared material kit.** 4–8 small tileable sheets (512–1024 px, KTX2/WebP/PNG as the
  renderer supports) reused across every footprint and town. Existing geometry stays; the kit
  changes surface response, not layout. No per-building generation.
- **No extra AI calls planned.** Optional 2–3 clean seamless-sheet calls are a fallback only if
  crops from the winning frame cannot be made tileable; estimated **$0.08–$0.45** for three,
  subject to separate approval and a $0.50 cap. Not part of this approval.
- **Cache and budget.** Content-address the kit beside the existing assets; one download per
  visit at most. Target for the prototype block: **≤ 256 KiB new transfer**, **≤ 4 MiB GPU
  texture storage including mipmaps**, **≤ 1 extra draw per frame**. These are limits to prove,
  not measured results.

## 3. Prototype cost estimate

| Cost line | Estimate | Notes |
| --- | --- | --- |
| AI image generation (experiment) | $0.12–$0.45 (cap $1) | 3 calls already made; no retries |
| Extra AI generation for prototype | $0 planned; optional ≤ $0.50 | Only if swatches from the winning study cannot be tiled cleanly |
| Visitor/runtime AI | **$0** | No inference in browser or request path |
| New paid infrastructure | **$0** | Existing R2 bucket, Worker/asset delivery and browser renderer |
| Asset storage | Negligible (< 2 MiB) | Shared across all visits; within existing storage |
| New transfer per visit (prototype block) | Budget ≤ 256 KiB | Must be measured; original kit reused |
| Engineering effort (not cash) | Roughly 2–4 focused days | Material extraction/tiling, UV hookup, A/B switch, motion and phone checks |

**Total cash to reach a one-block prototype: under the $1.00 already-approved AI cap,
expected about $0.12–$0.45, with $0 new infrastructure charge and $0 runtime AI.**

## 4. Why not redraw the town

The current map already has 393,212 building footprints across 14 towns, plus 7.18 M trees.

| Approach | One-off estimate | Runtime cost | Verdict |
| --- | --- | --- | --- |
| Generate an image per building | 393,212 × $0.04–$0.15 = **$15,728–$58,982** | $0 if cached | Rejected: huge, inconsistent, changes footprints/height |
| Generate an image per town view | 14 towns × $0.04–$0.15 = $0.56–$2.10 for one view each | $0 | Not a moving map; would not follow free camera |
| Shared material kit from the winning study | **$0 extra** (crops) or $0.16–$1.20 for 4–8 new sheets | **$0** | Chosen: one kit reused everywhere |

The cost stays flat as towns and homes grow because the number of generated images no longer
scales with the number of buildings. Geometry detail (balconies, roof profiles) is ordinary
code/asset work, not image-generation spend.

## 5. What could change this estimate

- Needing unique per-building geometry or custom window maps would add engineering days,
  not AI calls.
- Baked sunlight in a texture would multiply assets for day/night; the prototype should keep
  neutral material albedo and let the existing lighting/clock do the work.
- Seams or repetition visible in motion could require hand cleanup or the optional clean-sheet
  calls (≤ $0.50, separate approval).
- Exceeding 256 KiB or the frame-time budget on a real phone means shrinking the atlas/crops,
  not adding more generated art.

## Evidence

`quote.json` (unit rates and gate), `generation.json` (three calls, normalization, checksums),
`alignment.json` + `measure_alignment.py` (framing check), `sheet-candidates.jpg`, `raw/`.
