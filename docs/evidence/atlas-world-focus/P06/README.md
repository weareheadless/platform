# P06a — projection and geometry proof

Evidence for **P06 step 06a only**: pure-CPU fixture validation, local-ENU projection, deterministic world geometry builder, geometry/projection test suite, and headed-Chromium clay/albedo diagnostic renders of the real frozen seam block. **Status: complete for 06a; missing generated art sheets remain BLOCKED.** No 06b–06e work, P07, Three.js install or renderer decision, paid image generation/spend, upload/R2 write, wh-dispatch, map-set rebuild or new geography generation occurred. No commit; left for lead review.

| Path | Contents |
| --- | --- |
| [`report.md`](report.md) | Full P06a report: scope, implementation, geometry proof, render proof, acceptance matrix, commands/exits, limitations/UNVERIFIED, file list |
| [`run.json`](run.json) | Machine-readable run manifest / evidence index (hashes, outcomes, checks, unverified/blocked items) |
| `geometry/fixture-index.json`, `geometry/fixtures/*.json` | 8 deterministic footprint input fixtures derived from frozen P05 evidence plus 5 explicitly labelled synthetic fixtures (index sha256 `8e2df901…de12d6`) |
| `renders/render.json`, `renders/*.jpg` | Render metadata, builder digest parity (browser = Node), camera poses, frame bytes/hashes, pixel/diagnostic color checks, 6 clay/albedo/ID JPEG frames |
| `scripts/build-fixtures.mjs` | Deterministic fixture generator reading P05 frozen inputs |
| `scripts/render-geometry.mjs` | Dev-only headed Chromium/Xvfb WebGL2 clay/albedo preview server; bundles the actual `mesh.ts`/`fixture.ts` with esbuild and compares browser payload digests to Node |
| `scripts/check-default-route.mjs` | Default-route SSR byte-identity and browser client-request isolation check |
| `checks/default-route-check.json` | Machine-readable default-route result |
| `logs/` | Acceptance command outputs (test suite, P04 suites, build, default SSR/route, CSS scope, whitespace, P00 refs, fixture reproducibility, render) |

Production/application code delivered in repository:

- `front/src/designs/atlas/lib/world/fixture.ts` — fixture validation, local-ENU projection, tile y-down decode/encode, ring decoding.
- `front/src/designs/atlas/lib/world/mesh.ts` — pure-CPU world geometry builder and validation/helpers.
- `scripts/test-atlas-world-geometry.mjs` — P06a checks; invoked from `scripts/test-atlas-world.mjs`.

Reproduction (from repository root, dev server on `http://127.0.0.1:4348` for default-route checks):

```bash
node docs/evidence/atlas-world-focus/P06/scripts/build-fixtures.mjs
node scripts/test-atlas-world.mjs
xvfb-run -a node docs/evidence/atlas-world-focus/P06/scripts/render-geometry.mjs
xvfb-run -a node docs/evidence/atlas-world-focus/P06/scripts/check-default-route.mjs
npm --prefix front run build
sha256sum -c docs/evidence/atlas-world-focus/P00/refs-sha256.txt
git diff --check
```
