# W3 opening / interruption — renderer strand (client/world-v4 + source package)

Date: 18 Dec 2026. **Local only, uncommitted**; no deploy/upload/commit/spend/restart. Owned files: `front/vendor/atlas-world-v4/` source + `PIN.json`, `front/scripts/atlas-world-v4/build.mjs`, `front/src/designs/atlas/client/world-v4/*`, generated same-site package. Page-owner files (`lib/explore-client.ts`, pages, SEO/404/enquiry/responsive strands) were not edited; early hooks are in [PAGE_OWNER_HOOKS.md](PAGE_OWNER_HOOKS.md). W1/W2 evidence is untouched; the running preview stack `:4348/:4349/:4390` was only read via GET and serves the new package `b199755fed0a` without restart.

## What landed

- **One finite ground-led shot** (`locations.mjs` `makeOpeningShot`, 15.6 s) implementing `docs/ATLAS_FLIGHT_DIRECTION.md`:
  - high/shallow start (2200 m desktop / 2500 m phone, pitch −15°), ground travel from the first second (1403 m / 1556 m camera xz in first second), low pitch through approach;
  - descent over the first five seconds (450 m desktop / 520 m phone at 5 s), max zoom rate **1.065 / 1.073 level/s** (briefly near roof; slower at start 0.20 than middle 0.68), never a multi-level drop in 1.5 s;
  - broad shallow approach curve (24°, modest) into a **roof-height steep-pitch close pass** (56 m desktop / 68 m phone, pitch −46°/−46.5°), **slow shallow orbit** (~2.4 s, heading change **32°**, radius 54.1/64.5 m with <6% spread, heading speed never stops), then **climb-out** (4.8 s, real ground speed from 15 m/s through peak ~268 m/s, **32° further heading change**, centre travels 60+ m, gentle final deceleration to zero at the exact resting frame).
  - C1 continuous spline through interior waypoints (Catmull-Rom tangents; no interior stop; climb-out composite carries x/z/pitch seam velocity and only heading/altitude reverse with zero derivative, so the camera keeps moving through the hand-off). Endpoint velocity 0; no idle camera loop.
  - Designed for city/neighbourhood rest frames and deep-link rest poses; phone profile has its own altitude/target/close-pass values.
- **Warm/cold:** full identical shot on every normal visit; no cache flag shortens/skips it. `restore`/`camera` is the explicit return signal and skips the opening. Page owner must pass `restore` only for detail/Back return, not plain warm revisit (documented in hooks).
- **Immediate control & interruption:** pointer/wheel/key/touch, `skipOpening()`, `restoreCamera()`, `update({ camera })`, reset/tour stop or bypass the opening at the current pose, suppress construction animation and never replay. `opening:"off"` starts at the rest frame.
- **Redirects:** `setView`/`update({view})`/`select(frame)`/`update({selection,view,frameSelection:true})` during the shot redirect the remaining curve from current **pose + velocity** (exact pose/velocity continuity at the seam; adaptive duration up to remaining shot time; finite end on new target). Early (1.5 s) and late (10.0 s) desktop/phone redirects tested.
- **Reduced motion:** immediate resting composition, no travel/sway; reduced-motion change mid-shot snaps to destination; sector assembly suppressed.
- **Hidden tab:** render frame/first paint/ambient/opening guarded; visibility hidden cancels the render loop, pauses the opening clock; visible resumes from the same pose/time with no skip; zero hidden frames by guard.
- **Network stall/gate:** at 6.0 s (~243 m broad view) the shot checks priority scenery; waits at the coherent broader gate pose while loading; permanent failure/stall holds gate pose, emits `opening-held`, exposes existing Retry notice and never flies into missing scenery; readiness before stall resumes and still finishes on rest. Retry does not replay the opening/reveal.
- **Real-coordinate opening pins:** optional `pins` option (real lng/lat via manifest frame or explicit anchor; invalid/no-coordinate dropped), projected from real world anchors, rise as altitude becomes readable during approach, stay anchored at close pass, fade out at rest; selected approximate ring unchanged at listing rest. No synthetic pins.
- **Hooks & events** (additive): `opening`, `pins` options; `skipOpening()`, `replayOpening()`, `getOpening()`; `WorldV4State.opening`; events `opening-start`, `opening-phase`, `opening-redirect`, `opening-interrupted`, `opening-held`, `opening-end`. See hooks file.

## Focused proofs (no Chromium)

| Command | Result | Log/evidence |
| --- | --- | --- |
| `node scripts/test-atlas-world-v4-opening.mjs --report docs/evidence/.../opening-telemetry.json` | **189 assertions passed**; 60 fps samples desktop + phone from shipped package `b199755fed0a`; shot constraints, velocity continuity, warm/cold, reduced motion, hidden pause, stall gate/hold/resume, interrupt/context-loss, early/late redirect pose+velocity, pin rise/projection | [opening-test.log](opening-test.log), [opening-telemetry.json](opening-telemetry.json) |
| `node scripts/test-atlas-world-v4-recovery.mjs` | **62 assertions passed** (jsdom hooks/events/options/restore/destroy + generated runtime source contract) | `../recovery/recovery-tests.log` |
| `node scripts/test-atlas-world-v4-lifecycle.mjs` / `-metrics.mjs` | **48 / 29 assertions passed** (existing W2 renderer checks) | `../recovery/lifecycle-48.log`, `metrics-29.log` |
| `node front/scripts/atlas-world-v4/build.mjs --check` | ok, package **`b199755fed0a`**, 137 files, 36,647,861 raw bytes / 35,507,798 gzip bytes, source pin SHA-256 `90cf964d…` | `../recovery/package-check.log` |
| read-only `curl` preview `:4348` `/explore?town=tulum`, new package manifest, dev index module | SSR 200; new package manifest 200; updated index module 200 (no restart) | — |
| `node scripts/verify-atlas-w2-ssr.mjs http://127.0.0.1:4348` | **61/61 passed** regression (no browser) | `../recovery/w2-ssr-regression.log` |

Telemetry summaries: desktop max zoom rate 1.065 level/s; phone 1.073; early redirect duration 9.45 s with max 29.4 m/frame (matches incoming ~1287/1155 m/s approach velocity); late redirect duration 5.6 s with max 1.4 m/frame; hidden pose identical before/resume resumes at 2.166 s elapsed; stall gate pose alt 243 m; reduced motion rest pose equals city rest exactly; shots end exactly on rest pose (diff 0).

## Gaps / not claimed

- **No Chromium and no WebGL run in this strand.** The complete real-time desktop/390 px film and actual rendered frames were not recorded (explicit instruction: No Chromium). Telemetry is 60 fps sampling of the shipped package's actual flight/controller code in Node, not a pixel proof; W3/W4 real-time film + software-rendering disclosure still needed by the page/owner strand (or W4). Controller/runtime integration in a live WebGL canvas (pins in DOM, stall gate against real tile failure, hidden-tab rendersDuringHidden, context-loss restore) is proven by generated-source contract + pure controller jsdom tests, not by a live browser run.
- **Page wiring pending:** `lib/explore-client.ts` still passes `restore: pose ?? restoredPose()` on every engagement and does not pass `pins` or `opening`; page owner must apply [PAGE_OWNER_HOOKS.md](PAGE_OWNER_HOOKS.md) so warm revisits don't suppress the opening and real listing pins are supplied. No page-owned file was edited.
- **Full front build not run** in this strand (page owner concurrent edits); `front/public/_front/atlas-world-v4/b199755fed0a/` and generated manifest/report are built and verified. Existing W2 screenshots/journey evidence references the old package hash and was not regenerated.
- **No real phone/iOS/W4 acceptance, deploy, commit or upload.** W1/W2 docs/evidence untouched; other W3 strands (SEO/404s/enquiry/responsive) are in sibling folders.
