# P05 — world-focus freeze, controls, block/mesh fixture and shared art kit

Evidence and machine-readable manifests for P05 a–d. **Status: STOP at the paid-generation gate (blocked).** No paid image generation, spend, upload, deploy, commit, map-set rebuild, Three.js install or renderer decision occurred.

| Path | Contents |
| --- | --- |
| [`report.md`](report.md) | Full P05 report: scope, 05a–05d results, acceptance matrix, commands/exits, limits and file list |
| [`decision.md`](decision.md) | Paid-generation gate ledger: fresh owner approval recorded; provider/quote blocked; zero spend; exact price UNVERIFIED |
| [`run.json`](run.json) | Machine-readable run manifest / evidence index (hashes, outcomes, checks, unverified items) |
| [`fixture.json`](fixture.json) + [`fixture.schema.json`](fixture.schema.json) | 05a live route fixture (desktop/phone × day/night), poses, events, metadata, homes, frames, anchors, clips |
| [`route/README.md`](route/README.md), `frames/`, `crops/`, `clips/` | 05a named frames, anchor crops, diagnostic clips |
| [`controls/README.md`](controls/README.md) + `controls/{control,materials,pre-fix,measure,summary.json,...}` | 05b paired controls, P00 black-horizon before/after, Muwan source check; `controls/measure/measure.json` paired transfer/draw-call/recovery measurement (draw-call budget measured FAIL +47 recorded); shake trace analysis under `clips/` |
| [`block/`](block/README.md) | 05c frozen real block, shared CPU mesh sample, courtyard/multipart/sloped fixtures, edge fragments |
| [`kit/`](kit/README.md) | 05d frozen shared art kit manifest, contact sheet/views, checks, memory/cost ledgers, placeholders |
| `scripts/` | Evidence reproduction helpers (`build-block-fixture.py`, `build-kit.py`, `analyze-controls.py`, `analyze-shake.py`) |
| [`prep/`](prep/README.md) | P05 prep inputs, left untouched |

Harnesses (new in repository `scripts/`): `scripts/capture-atlas-world.mjs`, `scripts/test-atlas-world.mjs`, `scripts/measure-atlas-world.mjs`.
