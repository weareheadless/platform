# P05 decision ledger — world-focus freeze and paid-generation gate

**Date:** 2026-12-15 (UTC) · **Scope:** P05 a–d only · **Branch:** `feat/first-light`

## Gate reached: fresh paid generation for the five missing art sheets — BLOCKED / UNVERIFIED

| Item | Status | Evidence |
| --- | --- | --- |
| Owner approval for fresh spend on 5 missing sheets | **RECORDED** in P04/P05 dispatch (2026-12-14) | `../P04/decision.md` + P05 task dispatch; repeated in `kit/cost-ledger.json.ownerApproval` |
| Prior ledger | 3 candidate-study calls + 4 material-round calls = **7/10** used; 3 remained under old allowance; fresh approval was required because 5 new sheets exceed it | `kit/cost-ledger.json.priorLedger`; `docs/evidence/ai-map/generation.json`, `docs/evidence/ai-map/materials/generation.json` |
| Working image model / provider availability | **BLOCKED / UNVERIFIED** — no working image model available in this environment; no generation, retry, provider switch or install attempted | `kit/cost-ledger.json.providerAvailability` |
| Exact quote / worst-case cost bound per sheet (calls × unit price + input/reference fees + retries) | **UNVERIFIED** — only an old-rate historical range `$0.04–$0.15` per sheet exists from the prior material round; actual usage cost was not returned by the tool; request/input fees and retry pricing unknown | `kit/cost-ledger.json.missingSheetLines`, `totals` |
| Paid calls / spend in P05 | **0 calls / $0 / 0 retries** | `kit/cost-ledger.json.p05Spend`; `kit-manifest.json.generation` |
| Missing sheets | `sea-water-planes`, `sky-cloud-density`, `facade-modular`, `roofscape-modular`, `canopy-cutout` — **BLOCKED, not generated**, explicit procedural placeholders only (`runtimeAsset: false`, not wired) | `kit/kit-manifest.json.entries`, `kit/contact-sheet.jpg`, `kit/README.md` |

**Decision:** STOP at the paid-generation gate. The worst-case bound is unknown, so no paid call may be made. The existing sheets (4) and explicit procedural placeholders (5) are frozen in kit `atlas-world-kit-p05-frozen-1`; zero image generation and zero spend occurred in P05. No approval is inferred from silence, tests or the earlier budget conversation.

**What is needed to unblock (owner/operator):** (1) confirm or provide a working image model/provider reachable from this environment, (2) supply an exact per-sheet price quote/unit price including input/reference fees and retry policy so the worst-case bound can be computed, and (3) confirm the budget; then a later authorised task may generate the five sheets and refresh this manifest/contact sheet. Until then, price and provider availability remain `UNVERIFIED`/`BLOCKED`.

## Other P05 gate outcomes

- **P00 black horizon:** reproduced on the current build at z17 / pitch 85 / bearing 100.68 on the default P00 route (rows 324–336, mean luma < 30) and fixed independently in `front/src/designs/atlas/lib/sea-layer.mjs` (fill pure-black MapLibre sky void above the sea horizon with the clock's own sky gradient before the non-water early return; no shader masking of other defects). Before/after frames and paired controls are refreshed post-fix in `controls/`; see `report.md`.
- **Library/renderer decision:** not taken; no Three.js install; shared kit + mesh fixture frozen for both `native` and `three` paths only.
- **Map-set rebuild / generated geometry / scraped imagery:** none; block fixture reads existing authorised archives only.
- **Upload / deploy / R2 write / commit / wh-dispatch / paid spend:** none in P05.
- **Low-zoom visual shake:** remains **UNVERIFIED** under SwiftShader stills; fixed-ground-point projection trace + tile data events recorded in `fixture.json.clips` (`lowZoomShake`) for hardware/GPU follow-up.
- **Missing art sheets exact price/provider:** **UNVERIFIED / BLOCKED** as above; no owner approval can be inferred for spend until quote/provider exist.
