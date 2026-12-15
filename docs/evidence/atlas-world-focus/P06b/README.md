# P06b — material production and light contract

Derived runtime material kit for the five P05 raw sheets (sea, sky, facade, roofscape, canopy) with source hashes, crops/conventions, mip/gutter rules, measurements, memory/cost ledgers, pure-CPU material+light contract, raw-WebGL2 diagnostic renders, deterministic tests, and default-route isolation evidence.

**Status:** diagnostic/derived-runtime ready, **not wired to the default route or live map**. P06a `mesh.ts` was not modified. No deploy, upload/R2 write, wh-dispatch, map-set rebuild, paid image call, provider switch, Three.js install/decision, P06c integration, P06d/e or P07 work was done.

- Machine-readable summary: [`run.json`](run.json)
- Full verification narrative: [`report.md`](report.md)
- Kit manifest: [`kit/kit-manifest.json`](kit/kit-manifest.json) — kit `atlas-world-kit-p06b-1`, digest `bebe1761b8cd2567991bc49d2e18feae3045047d5630a6282ac1f1bc810c5d1f`, hash12 `bebe1761b8cd`
- Derived runtime directory: `front/public/atlas-world/bebe1761b8cd/` (24 lossless/lossy WebP files, 6,197,520 bytes; P05 `front/public/atlas-materials/ddd62d6449a6/` untouched)
- Contact sheets: [`kit/contact-sheet.jpg`](kit/contact-sheet.jpg), [`renders/contact-sheet.jpg`](renders/contact-sheet.jpg)
- Views: [`kit/views/`](kit/views/) (sea, sky, facade, roofscape, canopy)
- Render proof: [`renders/render.json`](renders/render.json) + 15 JPEG frames in `renders/`
- Checks: [`checks.json`](kit/checks.json), [`cost-ledger.json`](kit/cost-ledger.json), [`checks/default-route-check.json`](checks/default-route-check.json)
- Logs: [`logs/`](logs/)

## Re-run

```bash
python3 front/scripts/atlas-materials/build_world_kit.py
node scripts/test-atlas-world.mjs
xvfb-run -a node docs/evidence/atlas-world-focus/P06b/scripts/render-materials.mjs
xvfb-run -a node docs/evidence/atlas-world-focus/P06b/scripts/check-default-route.mjs
```

The builder uses only local Python/NumPy/Pillow/scipy, verifies the P05 raw ledger SHA-256 for every sheet, makes zero network calls, and is deterministic. Raw sheets remain offline evidence under `docs/evidence/atlas-world-focus/P05/sheets-raw/` and are never shipped.

## Headline limits (not hidden)

- **Sea transfer exceeds the proposed first-visible ceilings**: desktop `3,659,272 B` vs `1 MiB`, mobile `946,042 B` vs `512 KiB` (decoded `5,592,405 B` / `1,398,101 B`, within resident caps). Loading all five families at once also exceeds first-visible ceilings (`5,155,292 B` desktop / `1,399,156 B` mobile); the ledger warns **DO NOT load all five at once** and requires distance/LOD tiering in P06c/P07.
- **Sky detail** is honestly upscaled from the raw top cloud band `1024×256` (to `2048×512` desktop / `1024×256` mobile); the raw middle black gap is rejected and no interior low-density row runs remain.
- **Canopy residual edge highlights** are reported as `PASS_WITH_MEASURED_HIGHLIGHTS`: background leak inside opaque is `0`, alpha coverage is preserved across all mips, but local edge luminance P90 is ~`43.5` due to bright yellow-green leaf highlights near silhouettes (recorded as a measured limitation, not a checkerboard halo).
- Phone budgets and GPU driver VRAM were not measured on real hardware (UNVERIFIED); SwiftShader render pixels are diagnostic evidence only.
