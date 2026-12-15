# P06d — default-off live preview of native world A, foliage and wired sea/sky

Evidence for **P06 step 06d only**: a default-off, reversible live preview in the existing Atlas A
map (`?world=architecture|foliage|both|on|1`, gated with `?atmosphere` for the sea/sky preview):

- **Architecture ablation** — the clay-tested P06b seam block (3 frozen real footprints from P05,
  108 triangles, roof props folded into the batch) sampling the committed P06b facade/roof sheets
  with P06b light/contact shading; night hides day surfaces (0 draws) and restores the native lit
  windows; ownership masking removes only the replaced native building property tuples and is
  restored on night/error/fallback. The recorded roof-detail ownership gap is in `run.json.gaps`.
- **Foliage ablation** — canopy-cutout RGBA alpha-tested silhouettes with depth writes and a soft
  contact pass, deterministic broadleaf/palm/understory variation, rooted trunks, shared-phase wind
  tips that freeze with motion off, reusing the tree archive/prefix loader and thinning/culling
  helpers. The coarse `atlas-trees` layer is swapped only after native foliage is ready and
  restored on fallback.
- **Wired sea/sky** — the committed P06b `sea-water-planes` and `sky-cloud-density` desktop/mobile
  tiers feed the P06c preview texture branches with procedural fallback on missing/error.
- **Default route untouched** — no `world`/`atmosphere` flags means no preview requests, no world
  module import, no preview shader, and byte-identical default SSR against the committed HEAD
  control serving the same live content (see `run.json.defaultOffInvariance`; historical P05
  baseline drift from the live dev fixture is recorded separately).

**Status:** evidence complete for P06d; work left **uncommitted** for lead review. No Three.js/P07,
no deploy/upload/R2/wh-dispatch/map-set rebuild, no paid generation/spend, no P06e or P07 work.

| Path | Contents |
| --- | --- |
| [`report.md`](report.md) | Full P06d report: implementation, ablation matrix, real draw-call deltas, tier bytes/memory, network sheet proof, SSR/default-off invariance, commands/exits, defects/UNVERIFIED, file list |
| [`run.json`](run.json) | Machine-readable manifest (`atlas-world-focus/P06d/run/1`): required checks, observed measurements, full artifact hash index, default-off invariance, gaps, UNVERIFIED |
| [`capture.json`](capture.json) | Raw headed Chromium/Xvfb capture manifest: per-cell poses/stats, requests/responses, clips, reduced-motion freeze, controls, SSR comparison |
| [`checks/visual-metrics.json`](checks/visual-metrics.json) | Deterministic image analysis: frame dimensions/hashes/luma/entropy, ablation mode diffs, runtime stats, native mask query, draw calls, network, tiers, clips |
| `frames/<cell>/<mode>/` | Full-page dashboard frames (`*-dashboard.jpg`), clean home frames (`*-home.jpg`) for `desktop-day`, `phone-day`, `desktop-night`, `phone-night` × `off`, `architecture`, `foliage`, `both`; reduced-motion pair under `frames/desktop-day/reduced-both/` |
| `views/` | Seam-block pose at committed maxZoom 17 (`seam-*.jpg`), clearly-labelled harness diagnostic seam close-up (`seam-close-*.jpg`), water/sky diagnostic pose (`sea-*.jpg`) |
| `clips/<cell>-<mode>/` | CDP screencast `clip.json` + `frame-*.jpg` with camera stationary, dashboard visible, moving sea/sky and canopy wind |
| `controls/` | Default-route controls (no `world`/`atmosphere`/`enhance`) desktop + phone day/night, dashboard and clean frames |
| `logs/` | Capture, analysis, deterministic test suite, 8 P04 suites, front build and `git diff --check` logs |

## Capture notes

- Headed Chromium 145 under Xvfb with SwiftShader, **one browser at a time**; phone frames are
  checked for non-blank entropy/luma and are never accepted as blank WebGL frames.
- Ablation preview cells use the existing `&enhance=none` URL door (no supersampling/grain) so
  software SwiftShader capture completes; shipped default-route controls run with no `enhance`
  parameter, and default SSR is untouched. Draw-call/request/ownership/night/restore findings are
  independent of the pixel ratio.
- The seam-close view is a harness-only diagnostic that calls `map.setMaxZoom(22)`; the shipped
  style keeps `maxZoom: 17`, shown by the committed-range `seam-*.jpg` views.
