# P07e — dynamic shared-world runtime evidence

- `report.md` — human-readable results, observed counts, screenshots, checks and limitations.
- `run.json` — machine-readable consolidated checks, stats, network and screenshot hashes.
- `frames/` — real headed Chromium screenshots (JPEG derivatives of full-page PNG captures at 1440×900 or phone 390×844 DPR2).
- `raw/` — raw per-stage snapshot JSON and run JSON from the capture harness.

Reproduce pure CPU/source contract checks:

```bash
node scripts/test-atlas-world.mjs
```

The default `?world=shared` runtime is dynamic (live heights buildings + bounded tree-archive foliage). Explicit diagnostic fixture mode remains at `?world=shared&worldFixture=/atlas-world-preview/block.json`. P07d evidence is unchanged.
