# P05 prep — freeze the experiment before changing pixels

**Prep only, 2026-12-14.** Strictly read-only / evidence-only lane under this new directory. No application source, test, package file, P04 evidence, pre-existing dirty doc/asset or local spike was modified. No browser preview server, build, image generation, install, spend, upload, commit or deploy was run. **No P05 task (05a–05d) was started, captured, built or generated; no asset is claimed as produced or frozen.**

- Checkout: branch `feat/first-light`, HEAD `80943a49a9505000a2cb622c3c64a1ac5d23f0e8` (P03 commit).
- Blocker on entry: **P04 interrupted/uncommitted; no Stop B verdict/decision; current P04 dirty files cannot be relied on.**
- References verified: `sha256sum -c docs/evidence/atlas-world-focus/P00/refs-sha256.txt` → both OK (exit 0).

## Files in this prep

| File | Contents |
| --- | --- |
| [`asset-inventory.md`](asset-inventory.md) / [`asset-inventory.json`](asset-inventory.json) | Exact inventory of reference concepts, raw/runtime material sheets and derived archives: paths, dimensions, formats, bytes, full SHA-256, rights/provenance and usable vs missing status |
| [`art-kit-proposal.md`](art-kit-proposal.md) / [`art-kit-manifest.proposed.json`](art-kit-manifest.proposed.json) | Largest visible art gaps from P00/P02/P03 and references; proposed shared art kit manifest for sea, sky, façade, roofscape and canopy; existing-sheet-first plan; prompts/procedural placeholders; memory/price ledger; zero claimed generated assets |
| [`P05_TASKS.md`](P05_TASKS.md) | Implementation-ready P05 task list and acceptance checks mapped to 05a–05d; read-only input paths; proposed new P05 evidence/schema files; fixture requirements; owner approval gates |
| [`checks.md`](checks.md) | Read-only commands and checks run for this prep and their results |

## Preview summary

- **Usable existing kit:** kit `ddd62d6449a6` (246.03 KiB total) — `wall-detail.webp` (512² RGBA, 61,916 B), `roof-detail.webp` (512² RGBA, 71,502 B), `canopy-foliage.webp` (512² RGB, 94,066 B), `ground-sand.webp` (512² RGB, 24,452 B, not wired); four 1024² raw AI sheets offline-only; derived canopy archive `9a6eb0770083` (10,694,373 B) from foliage sheet + ESA WorldCover CC BY 4.0.
- **Missing art (not generated):** sea water height/normal sheet; cylindrical sky cloud-density strip; modular recessed-openings façade atlas; modular roofscape atlas; alpha cutout broadleaf/palm canopy atlas. Existing procedural placeholders are explicitly named in the proposal.
- **Key blockers:** Stop B/P04 verdict missing; P00 black horizon at pitch 85 must be fixed independently before art tuning; old generation ledger has 7/10 calls used (3 remaining) while 5 missing sheets are proposed — fresh owner approval and quote required before any paid work; provider/model availability and exact pricing unverified; low-zoom shake remains unconfirmed.
- **Constraints preserved:** neutral roof value ramp, tan walls, no pools/invented amenities/listing features, no terracotta or coloured roofs without owner decision, no runtime inference, no library decision/Three.js install, no map-set rebuild, no ship of raw sheets or reference concepts.

## Exact paths for next step

- Start gate: `docs/evidence/atlas-world-focus/P04/decision.md` (Stop B; not present yet) and reviewed P04 commit/build hash.
- Real P05 evidence (to be created only after gate): `docs/evidence/atlas-world-focus/P05/{fixture.json,fixture.schema.json,route/,clips/,frames/,controls/,block/,kit/,decision.md,run.json}`.
- Read-only source/spike inputs: see [`P05_TASKS.md`](P05_TASKS.md) §6; local spikes `/home/admin/costa-atlas-spikes/{roofmesh,heights,roofs,trees,landcover}` and asset mirrors `/home/admin/.cache/opencode-tmp/opencode/street-assets`, `/home/admin/hp-atlas/.map-assets`.
