# Stop C decision — owner reviewed

**Status:** DECIDED 2026-12-15 — owner rejected native A at Stop C and authorised the matched
Three.js comparison B with the Three.js dependency.

**Review order (required):** integrated films first (desktop + phone, day + night, dashboard and
clean home, real CDP screencast approach / reverse / wind / sea clips), then the ablation frames
(`off`, `architecture`, `foliage`, `both`, `atmosphere-only`, `combined`), LOD tier transitions,
failure/fallback frames and the two context loss/restore proof cycles.

**Evidence package:** `docs/evidence/atlas-world-focus/P06e/README.md`, `report.md`,
`run.json`, `capture.json`, `checks/visual-metrics.json`.

## What is being reviewed

- Native world A (P06b/P06d kit + P06e projected-size LOD, residency/caps/eviction and failure
  recovery) in the existing Atlas map, default-off behind `?world=...` / `?atmosphere=on`.
- Not reviewed here: P07 / Three.js shared-context comparison B; native success does not cancel B,
  and native failure is not permission to silently change the scene.

## Questions for the owner

1. Does the integrated map read as a living place (water/sky motion, foliage wind, architecture
   and dashboard integration) at the reviewed poses and viewports?
2. Which defects remain unacceptable versus acceptable for the next step? (See
   `report.md` §defects and the lead notes: sparse foliage coverage at the seam versus the coarse
   canopy, flat textured architecture walls at 1:1, near-black night sea, unmasked roof-detail
   archive layers.)
3. Should the work (a) stop/ship as preview, (b) request a named fix list before another review,
   or (c) proceed to prepare the matched B comparison with owner consent? (No option is chosen
   in this skeleton.)

## Owner decision (to be completed by the owner)

- Decision: **Reject native A at Stop C; proceed to the matched Three.js B comparison.** Three.js
  dependency approved for the trial. Owner: "yes go, we need to try the generated textures for the
  living world, right now it still looks like minecraft."
- Conditions / defects accepted or required: Native A fails the cinematic C bar — it reads as a
  blocky Minecraft-like scene; generated textures/roofs are not visibly carrying the living world.
  B must show the generated textures in a living world (depth, silhouettes, roofs, vegetation,
  water/sky) on the same assets, dashboard and poses, not a colour-only or box-only change.
- Follow-up owner / date: owner / 2026-12-15 (remains at Stop D for renderer selection).
- Signature or recorded message reference: owner chat message in lead session ses_dad3ebbb0ffefbRZx46pUSfLuj, 2026-12-15.

## Not decided by this file

- No adoption of A or B, deployment, upload, R2, wh-dispatch, map-set rebuild or spend is
  authorised here; P07 is authorised only as the matched comparison trial, with renderer
  selection still at Stop D.
- Hardware GPU/phone frame timings and driver VRAM remain UNVERIFIED (SwiftShader diagnostics
  only).
