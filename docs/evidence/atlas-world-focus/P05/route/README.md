# P05a — live route fixture and captures

The machine-readable fixture is `../fixture.json`, validated by `../fixture.schema.json` and `scripts/test-atlas-world.mjs`.

## Live journey (real inputs, not synthetic poses)

Each viewport/clock capture starts on the live region page (`/explore?focus=unfolded&t=…&date=2026-12-12`) and walks the real UI journey with dispatched DOM clicks/keyboard input, recording every input event and resulting camera/workspace pose:

1. **Region** — The coast overview (separate frame `frames/<capture>/coast.jpg`; phase `region`/`coast`).
2. **Enter Tulum** — click `[data-focus-entry]`; live map arrival settled; frame `city.jpg`, phase `city`.
3. **Approach Aldea Zama** — click the Aldea Zama entry link; frame `canopyHandover.jpg` (neighbourhood frame, canopy/trees layer present), phase `hood`.
4. **Select Muwan** — click the Muwan home link; frame `near-facade.jpg`, phase `home-muwan`. Known-area framing only; no rooftop is inferred or claimed.
5. **Next eligible home in existing journey order** — the spatial tour's immediate successor to Muwan is `dejavu` (price withdrawn / not eligible under P01 eligibility). The next eligible priced stop is **Baktun** (`$289,710` live single ask, source date stale/recorded honestly); selected by clicking its home link; frame `secondArea.jpg`, phase `home-baktun`. The panel's catalogue order differs (next priced list row would be Mareah); the substitution rule is recorded in `fixture.json.journey.substitution`.
6. **Reverse to the first selected home** — click Muwan again; frame `return.jpg`, phase `return-muwan`.
7. **Out to the coast** — click the region crumb; region frame `coast-out.jpg`, phase `coast-out`.

Both live home records (Muwan and Baktun) are verified against the P02 verified snapshot (`../P02/data/snapshot.json`, read-only) and live DOM/state; fields are in `fixture.json.journey.snapshotVerification`. The source Muwan ask check is in `../controls/muwan-source-check.json`: single published ask `MXN 2,887,500` (`price_from == price_to`, `isFrom=false`) rendered `$145,485` without "From"; no source change, audited single ask retained.

## Capture matrix

Four separate capture runs, serial, headed Chromium under Xvfb (one browser at a time):

| capture id | viewport | DPR | clock (America/Cancun) |
| --- | --- | --- | --- |
| `desktop-day` | 1440×900 | 1 | 12:30, 2026-12-12 |
| `phone-day` | 390×844 | 2 | 12:30, 2026-12-12 |
| `desktop-night` | 1440×900 | 1 | 21:00, 2026-12-12 |
| `phone-night` | 390×844 | 2 | 21:00, 2026-12-12 |

Each capture records metadata: build/branch/dirty, data hashes (`front/src/designs/atlas/map-assets.json`), live layer order (84 layers incl. 6 custom layers; recovered from internal `map.style._order` in same-build recapture session because serialized `getStyle().layers` omitted custom layers; see `layer-order-live.json`), clock/key, locale, units, active switches, viewport/DPR, cache state, device/GL renderer, seed policy, and the live snapshot verification. Poses record timestamp, live centre, zoom, unwrapped bearing, pitch, padding, camera lift (null where unused), selected scope, revision, visible dashboard rectangles and projected beacon bounds; events record timestamped clicks. Replay/diagnostic poses are labelled separately (`diagnosticOnly`/`diagnostic`).

## Named frames, crops and anchors

Per capture under `../frames/<capture>/`: `coast.jpg`, `city.jpg`, `canopyHandover.jpg`, `near-facade.jpg`, `sideBearing.jpg` (diagnostic block), `secondArea.jpg`, `return.jpg`, `coast-out.jpg`, plus diagnostic map/pose frames (`diagnostic-near-facade-map.jpg`, `diagnostic-side-bearing-map.jpg`, `diagnostic-p00-defect.jpg`).

World anchors and crops are in `fixture.json.anchors` with crop files under `../crops/desktop-day/`:
- **roof edge** — real block mesh fixture footprint centroid (`15/8422/14506#350`) at the diagnostic near-facade pose, labelled diagnostic only (never a Muwan rooftop).
- **recessed bay / near façade** — real block footprint near point at the same diagnostic pose; existing style/roofs detail, not an invented bay.
- **crown** — tallest mature canopy record in the frozen block (`trees.bin`, z14 tile `14/4211/7253`, 14.8 m).
- **shore point** / **sun path** — diagnostic coast world points at the P00 pose (known-area framing).

## Diagnostic clips (separate from listing views)

Under `../clips/` (real CDP screencast JPEG frames + `clip.json` per clip; the two clips whose first capture failed their required check were re-recorded on the same build/route/pose and merged transparently — see `../logs/route-finalization.log`, old clips preserved at `clips/turn30-attempt1/` and `clips/northCrossing-attempt1/`, details in `fixture.recapturedClips`):
- `turn30` — slow close-range Ctrl+left mouse drag around the projected live padded map centre; reached 51.46° (required ≥30°, asserted in capture/test).
- `northCrossing` — continuous 1° rAF bearing steps 348°→372° (signed `-12°→+12°`, 26 samples); crossing at wrapped 359°→0° and unwrapped continuity asserted.
- `p00Defect` — exact P00 pose z17 / pitch 85 / bearing 100.68; frame + dark-band analysis. (The P00 defect before/after reproduction on the unfocused P00 route is in `../controls/`.)
- `lowZoomShake` — low-zoom z12.4→15.8 animated zoom with fixed world-point projection samples, camera samples and tile data events; visual shimmer is `UNVERIFIED` on SwiftShader, trace retained for drift-vs-tile-swap analysis.

Output containment: `scripts/capture-atlas-world.mjs` refuses `--out` outside `docs/evidence/atlas-world-focus/P05` (and inside `prep/`); required failures exit nonzero; missing capabilities are recorded as `UNVERIFIED`.
