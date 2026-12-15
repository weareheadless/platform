# P06c — opt-in sea/sky preview behind `?atmosphere`

Evidence for **P06 step 06c only**: an opt-in, reversible preview of the world-anchored sea and
wrapped cloud sky integrated into the existing `seaLayer` (no new pass, no Three.js, no renderer
decision). **Status: complete for P06c; runtime 06b sheets remain unwired (null placeholders,
procedural fallback exercised); work left uncommitted for lead review.**

No paid image generation/spend/provider switch, upload/R2 write, wh-dispatch, map-set rebuild,
deploy, P07, 06b asset authoring, 06a/06d/06e work or Three.js install occurred.

| Path | Contents |
| --- | --- |
| [`report.md`](report.md) | Full P06c report: implementation, acceptance matrix, measured checks, P05 diffs, commands/exits, defects/UNVERIFIED, file list |
| [`run.json`](run.json) | Machine-readable run manifest: checks, full artifact hash index, P05 control diffs, SSR isolation, clips, UNVERIFIED/failures |
| [`capture.json`](capture.json) | Raw capture manifest from the headed Chromium/Xvfb harness (per-cell stats, poses, requests, errors, controls, clips, SSR) |
| [`asset-contract.md`](asset-contract.md) | Exact 06b sea/sky sheet contract (paths, channels, colour space, wrap, orientation, metres per repeat, mip policy, hashes TBD, fallback/failure policy) |
| `checks/visual-metrics.json` | Deterministic image metrics: per-frame hashes/dimensions/luma, P05 diffs, mode isolation, sharpness/blur ratio, sky pure-black, palette, clips |
| `frames/<desktop\|phone>-<day\|night>/<mode>-<home\|coast>.jpg` | Clean map stills (DOM overlays hidden, no instrumentation overlays): `desktop-day`, `phone-day`, `desktop-night`, `phone-night` × `water`, `sky`, `both` at the live Muwan home pose and at the diagnostic coast/sea pose |
| `sweep/<capture>-<north\|away-sun\|pitch85>-<mode>.jpg` | Clean sweep stills for north, away-from-sun and pitch-85 for every capture cell and mode |
| `clips/sweep-{water,sky,both}/clip.json` + `frame-*.jpg` | Real CDP screencast clips of the live easeTo sweep through north → away-from-sun → pitch-85° for water-only, sky-only and combined; `clip.json` holds motion trace summary and pass flags |
| `controls/{day,night}-home.jpg`, `-home-map.jpg`, `-home-clean.jpg`, `-{coast,north,away-sun,pitch85}-clean.jpg`, `day-defect-preview.jpg` | Default-off shipped-route controls (full page, map with UI, clean map poses) and the P00 defect pose with `?atmosphere=on` preserving the P05 void fill |
| `logs/` | Capture/analysis/test/build/P04/whitespace command outputs |
| `../` companion scripts | `scripts/capture-atlas-world-skysea.mjs`, `scripts/analyze-atlas-world-skysea.mjs`, `scripts/test-atlas-world-skysea.mjs`, test hook in `scripts/test-atlas-world.mjs` |
| Production code | `front/src/designs/atlas/lib/skysea.mjs`, `skysea-assets.mjs` (+ `.d.mts`), preview path in `sea-layer.mjs` (+ `.d.mts`), `?atmosphere` wiring in `map-client.ts` |

## The preview door

`?atmosphere=on|1|both` (combined), `?atmosphere=water` (world water only) and `?atmosphere=sky`
(wrapped cloud sky only) enable the preview only on the model look coast route. Absent, `off` or
any unknown value is OFF and runs the shipped shader path unchanged. The shipped legacy `FRAG`
program is left byte-for-byte untouched and the default route compiles/draws only it. The preview
is reversible by removing the query flag; it adds no persistent state, asset request or persistence
when off.

## Reproduction (from repository root, dev server on `http://127.0.0.1:4348`)

```bash
xvfb-run -a node scripts/capture-atlas-world-skysea.mjs --base http://127.0.0.1:4348
node scripts/analyze-atlas-world-skysea.mjs
node scripts/test-atlas-world.mjs
for t in test-atlas-focus-motion test-atlas-focus-view test-atlas-arrival test-atlas-discovery-state test-atlas-discovery-view test-atlas-focus test-atlas-journey test-atlas-workspace-state; do node scripts/$t.mjs; done
npm --prefix front run build
git diff --check
```

Capture is headed Chromium 145.0.7632.6 under Xvfb + SwiftShader, **one browser at a time**,
desktop `1440×900` DPR1 and phone `390×844` DPR2, locale `en-US`, timezone `America/Cancun`, date
`2026-12-12`, clocks `t=12:30` (day) and `t=21:00` (night). Capture refuses output outside
`docs/evidence/atlas-world-focus/P06c`; analysis is deterministic, no browser, no network.
