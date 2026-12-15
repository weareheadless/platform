# P06e — projected-size LOD, residency/caps/eviction, failure recovery and Stop C package

Evidence for **P06 step 06e only** in the existing Atlas A map (default-off preview behind
`?world=architecture|foliage|both` and `?atmosphere=on`; default route unchanged):

- **Projected-size LOD** — per-building projected CSS extent from transformed bounds (near-plane
  clipped before dividing by W, CSS viewport — not DPR or zoom alone). Tiers: massing below 8 px,
  material from 8 px, relief from 48 px; exit hysteresis at 6.8 / 40.8 px. The previous valid tier
  stays the only opaque owner until the next tier is resident; never two opaque owners.
- **Shared residency, memory ledger and caps** — immutable shared resource keys with per-view
  revision tokens, reference counts, pre-allocation byte checks (all RGBA8 mip levels, array
  slices, vertex/index/instance buffers, temporary upgrade overlap), eviction of invisible
  unreferenced resources first, and lower-detail fallback with a logged reason when the visible
  set cannot fit. Mobile 512 KiB first-visible / 24 MiB resident; desktop 1 MiB / 48 MiB, with the
  measured P06b/P06d desktop architecture combined first-visible overage recorded explicitly.
- **Failure injection and recovery** — missing architecture/canopy textures, a held stale tile
  response after the view left, mid-upload cancellation of a pending texture layer, and two WebGL
  context loss/restore cycles. Fallback detaches world layers, restores original layer ordering,
  coarse `atlas-trees`, native building filters and the current selection; no broken half-state.
- **Stop C review package** — integrated films first (desktop + phone, day + night, dashboard and
  clean home, real CDP screencast approach / reverse / wind / sea clips), then ablation frames
  (`off`, `architecture`, `foliage`, `both`, `atmosphere-only`, `combined`), LOD tier transitions,
  failure/fallback frames, context-restore proof, default-off controls and SSR comparison.
- **Default route untouched** — no `world`/`atmosphere` flags means no world module import, no
  preview requests and byte-identical default SSR against the committed-HEAD control serving the
  same live content (see `run.json.defaultOffInvariance`).

**Status:** evidence complete; committed after lead review. Stop C is
**OPEN** — `decision.md` is an unfilled skeleton, not a verdict or approval. No Three.js/P07, no
deploy/upload/R2/wh-dispatch/map-set rebuild, no paid generation/spend, no P06b/P06c evidence
changes, no committed P05/P06 frozen-file changes.

| Path | Contents |
| --- | --- |
| [`report.md`](report.md) | Full P06e report: LOD/projection, residency/caps/eviction, failure/context recovery, observed metrics, commands/exits, lead review notes/defects/UNVERIFIED, file list |
| [`decision.md`](decision.md) | **Unfilled** Stop C owner-decision skeleton (OPEN, awaiting owner art review) |
| [`run.json`](run.json) | Machine-readable manifest (`atlas-world-focus/P06e/run/1`): required checks, observed measurements, artifact hash index, default-off invariance, UNVERIFIED |
| [`capture.json`](capture.json) | Raw headed Chromium/Xvfb capture manifest: per-cell poses/stats, requests/responses, clips, LOD trace, failure injection, context cycles, controls, SSR comparison |
| [`checks/visual-metrics.json`](checks/visual-metrics.json) | Deterministic image analysis: frame dimensions/hashes/luma/entropy, clip diffs, ablation mode diffs, LOD trace, failure/context state, controls, caps |
| `frames/integrated/<cell>/` | Integrated dashboard + clean home frames for desktop/phone × day/night with both world + atmosphere |
| `clips/<cell>-<kind>/` | CDP screencast `clip.json` + `frame-*.jpg` for approach, reverse (dashboard visible, real camera easeTo) and wind, sea (clean map, real ambient/sea motion) |
| `frames/ablation/<cell>/<mode>/` | Dashboard, clean home and harness diagnostic seam-close frames for 4 cells × 6 modes; desktop-day also has a sea pose |
| `frames/lod/` | Massing / material / relief tier frames at the seam block |
| `frames/failure/` | Missing architecture texture, missing foliage texture, stale tile/abort and mid-upload cancellation frames |
| `frames/context/` | Context-loss/restore proof: before and after cycle 1 / cycle 2 |
| `controls/` | Default-route controls (no `world`/`atmosphere`/`enhance`) desktop + phone day/night, dashboard and clean frames |
| `logs/` | Capture, supplemental draw measurement, analysis, deterministic test suite, 8 P04 suites, front build, SSR/default-route rechecks and `git diff --check` logs |

## Capture notes

- Headed Chromium 145 under Xvfb with SwiftShader, **one browser at a time**; phone frames use
  390×844 DPR 2 and are checked for non-blank luma/entropy (never accepted as blank WebGL frames).
- Preview/ablation frames use the existing `&enhance=none` harness door so SwiftShader software
  capture completes; shipped default-route controls and default SSR run with no `enhance`
  parameter and are untouched.
- The seam-close view is a harness-only diagnostic that calls `map.setMaxZoom(22)` (labelled
  `diagnosticBeyondCommittedMaxZoom`); the shipped style keeps `maxZoom: 17`, and the approach /
  reverse clips stay within committed maxZoom 17.
- All captures are software-rendered diagnostics, not hardware GPU/mobile performance or driver
  VRAM measurements (UNVERIFIED; see `report.md`).
