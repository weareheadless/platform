# P05 prep — existing sheets, concepts and gaps

Machine-readable source: [`asset-inventory.json`](asset-inventory.json). All hashes are full SHA-256 of file bytes; dimensions/format/mode were read with Pillow in read-only mode. Nothing here was generated, built, captured, uploaded or deployed by this prep.

## 1. Reference concepts (art direction only — never ship as textures)

| Path | Dims | Format/mode | Bytes | SHA-256 | Provenance / rights | Usable |
| --- | --- | --- | ---: | --- | --- | --- |
| `docs/evidence/ai-map/candidate-C-cinematic.png` | 1440×833 | PNG RGB | 2,396,888 | `fc871ca7f5284d878f0a0f698127f2adbd3cef9a5b71ccd7278b22c57a935e7f` | Approved C direction; AI edit of own control; registration gate fails (0/10 landmarks, 1.42% drift), never paint back onto map | **Reference only** (P00 frozen) |
| `docs/evidence/ai-map/raw/candidate-C-cinematic.png` | 1536×864 | PNG RGB | 3,001,186 | `b6449ea55aa3bed8cba2ba7e8364f2e171c7a4f51b2d95840e511908c0617c18` | Raw C study, same generation ledger | Reference only |
| `docs/art-direction/concepts/atlas-focus-unfolded.png` | 1536×864 | PNG RGB | 2,199,688 | `dc04adbccca6a6d0a9f65060e40b0c207a56f23c33f773b00876fd17217a9d1f` | Approved composition target; local untracked concept, P00 frozen; not geography/data | **Composition reference only** |
| `docs/art-direction/concepts/01-close-day.png` | 1536×864 | PNG RGB | 2,449,619 | `c7e4f5c1a17383d7984259c0e37ae20f34ac864d9a71fd58c088f2d22f019456` | Art-direction restyle of real capture | Reference only |
| `docs/art-direction/concepts/02-coast-day.png` | 1536×864 | PNG RGB | 2,411,331 | `26b7d63784b87dc5627e360bff788d9b52a2badc19818642e14b89fe149a7937` | Art-direction restyle of real capture | Reference only |
| `docs/art-direction/concepts/03-close-night.png` | 1536×864 | PNG RGB | 2,113,707 | `04c53c4a0c6c500823312c934fe7521877f83de49d73754df23fd9650b07b512` | Art-direction night frame; R9 remains control | Reference only |
| `docs/art-direction/concepts/04-listing-reveal.png` | 1536×864 | PNG RGB | 2,212,290 | `7a2dfd97c8fabffeb6fe2effd2b88beb18771d5494f5c59615d1c2c68499201c` | Art-direction reveal frame | Reference only |
| `docs/evidence/ai-map/candidate-A-enhanced.png` | 1440×833 | PNG RGB | 2,276,373 | `07e1d88c5c4e27f8eba510fe8d3bce268e182eb345f915500690bb284c3eff74` | Study A (not chosen); project-generated AI | Reference only |
| `docs/evidence/ai-map/raw/candidate-A-enhanced.png` | 1536×864 | PNG RGB | 2,834,877 | `ba09002e30b86786c27172d0097890aa54255c8b941a3eda3636b0556eccc4f4` | Raw A study | Reference only |
| `docs/evidence/ai-map/candidate-B-illustration.png` | 1440×833 | PNG RGB | 2,593,780 | `ee7d4141d07bdba659587a703dde3a07b9a0462be3e39ea7475c203776a2bf38` | Study B (not chosen); project-generated AI | Reference only |
| `docs/evidence/ai-map/raw/candidate-B-illustration.png` | 1536×864 | PNG RGB | 3,330,640 | `55bc0a9056c35b5de78bdf105839041ede31e974e144fbf72bc984fa0d005230` | Raw B study | Reference only |
| `docs/evidence/ai-map/sheet-candidates.jpg` | 1440×902 | JPEG RGB | 563,434 | `294202e1bcaaeea2c218b63c84479c747e9caf85622016d04710aa12964844a5` | A/B/C review sheet | Review evidence only |

Full provenance records: `docs/evidence/ai-map/generation.json`, `docs/evidence/ai-map/materials/generation.json`, `docs/evidence/ai-map/DECISION.md`, `docs/evidence/ai-map/COST_ESTIMATION.md`.

## 2. Existing material/texture sheets

| Path | Dims | Format/mode | Bytes | SHA-256 | Role / provenance | Usable vs missing |
| --- | --- | --- | ---: | --- | --- | --- |
| `docs/evidence/ai-map/materials/raw/wall-plaster.png` | 1024×1024 | PNG RGB | 2,130,668 | `91cbacc3eaeed0ec64a104c21c18512016e94fdc3055f3975f6c7353ccb5c670` | Raw lime plaster sheet; AI round 4 calls, 0 retries; cumulative 7/10, est. $0.16–$0.60 actual unknown, cap $1.50; keep offline | **Usable offline source** — no openings/screens |
| `docs/evidence/ai-map/materials/raw/roof-concrete.png` | 1024×1024 | PNG RGB | 2,540,031 | `06c7419108935307af2ae2f5cce67a9773a79e450f07f3abe813939caec89472` | Raw neutral concrete/membrane sheet; same ledger | **Usable offline source** — no roofscape props/islands |
| `docs/evidence/ai-map/materials/raw/canopy-foliage.png` | 1024×1024 | PNG RGB | 2,544,917 | `bbba48c4a8cf2c4d63239d74b996c6c4b25a78faf0ca85a44652760c52db9caf` | Raw opaque tropical foliage; same ledger; seam ratios 1.655/1.862 | **Usable offline source** — opaque, no alpha cutout |
| `docs/evidence/ai-map/materials/raw/ground-sand.png` | 1024×1024 | PNG RGB | 2,603,705 | `9c8f09de728476b52823eedbfe3574b91e65e3edc5d4e89cd03db75ff35c19ee` | Raw pale limestone sand; same ledger | Usable offline source; **not wired** |
| `front/public/atlas-materials/ddd62d6449a6/wall-detail.webp` | 512×512 | WebP RGBA | 61,916 | `9da1b22c84b82a71a54e5f60ec9ad95b7b9cf9aea9f09e9d5c3edc79c39d60e2` | Runtime signed wall detail overlay (black/white RGB + alpha), kit `ddd62d6449a6` | **Usable runtime** (`?materials=on`), surface detail only |
| `front/public/atlas-materials/ddd62d6449a6/roof-detail.webp` | 512×512 | WebP RGBA | 71,502 | `2cc302c1acc9d09319d4ccb6a416df99f5cfec2afed9cf493d354aa746099f2e` | Runtime neutral achromatic roof detail overlay | **Usable runtime** (`?materials=on`), surface detail only |
| `front/public/atlas-materials/ddd62d6449a6/canopy-foliage.webp` | 512×512 | WebP RGB | 94,066 | `d0653687be7ea27e57d9c3ae9373fc12c47be1edaba386e015c631f82a800fbd` | Runtime opaque foliage sheet, mean RGB [105.18,162.06,29.77] | **Usable runtime**, opaque only |
| `front/public/atlas-materials/ddd62d6449a6/ground-sand.webp` | 512×512 | WebP RGB | 24,452 | `e212df715201a420eeb8c80073f54e3add87cb874c8f3c371aa40e9ebcd98c4e` | Runtime sand sheet stored for later ground round | **Usable file, not wired** |

Kit total runtime bytes: **251,936 B (246.03 KiB)**; all four raw files are offline-only and must not ship. Kit hash = `ddd62d6449a6`.

### Derived material archive and previews

| Path | Dims / format | Bytes | SHA-256 | Provenance / rights | Usable |
| --- | --- | ---: | --- | --- | --- |
| `tools/canopy-material/out/canopy-mat.pmtiles` | PMTiles, 715 tiles (z13 167, z14 548) | 10,694,373 | `9a6eb0770083911140199310b0b7b4654b043b0e8b84f825343fca2aecb0404d` | AI foliage sheet masked to ESA WorldCover 2021 v200 tree class (CC BY 4.0); fp `9a6eb0770083`; separate archive, upload before naming | **Usable runtime archive** (`?materials=on` ground), not a kit sheet |
| `tools/canopy-material/out/foliage-texture.png` | 512×512 PNG RGB | 690,245 | `f4a5d4faf67c906e492f19f532bd57c2966530fcc232dfcab2a9bc905fd67a4f` | Graded tileable foliage intermediate | Usable offline/intermediate |
| `tools/canopy-material/out/preview-tile.png` | 768×768 PNG RGB | 183,015 | `cfa9817c0f20b3d48ab334f792495416f7925c8090c73b5bdd08eda725341a7f` | z14 preview tile | Preview only |
| `docs/evidence/ai-map/materials/prototype/kit-v2-preview.jpg` | 1024×1024 JPEG RGB | 433,069 | `cebb70dd8d98cf46a54692153c9fc3ce479646adcac2f82d8b79a7ac67d4a857` | 2×2 tiled four-sheet preview | Preview reference |
| `docs/evidence/ai-map/materials/prototype/kit-v2-tile-preview.jpg` | 2048×1024 JPEG RGB | 517,572 | `066b5ef8d84270981210eba5880e3df2f1ddbd0cf75d06c8c12e9ec6c58cff95` | Full-res wall/roof tiled preview | Preview reference |

### Not material sheets (control/evidence only)

Prototype frames (`docs/evidence/ai-map/materials/prototype/**/*.png/*.jpg`), P00/P02/P03 frames, masks and captures are evidence/controls, not buildable art kit assets. P00 masks live at `docs/evidence/atlas-world-focus/P00/control/masks/` and `docs/evidence/ai-map/control/masks/`; they are read-only comparison inputs.

## 3. What is actually missing (zero claimed generated assets)

| Family | Existing placeholder | Missing asset (proposed; not generated) | Rights / license note |
| --- | --- | --- | --- |
| Sea | `sea-layer.mjs` screen-space copy, colour mask, sine swell, noise cloud shadows, hash glints | Seamless orthographic water height/normal sheet, two ripple scales; 512² mobile / 1024² desktop; packed XY normal + roughness | New generation needs owner approval and provider quote; existing placeholder is project code |
| Sky | MapLibre sky colors + `sea-layer.mjs` sky gradient/cloud shadow noise | Seamless cylindrical cloud-density strip, 2048×512 desktop / 1024×256 mobile, single channel on black | New generation needs owner approval |
| Façade | Flat tan wall ramp + `wall-detail.webp` overlay + `roof-openings` slabs | Modular tropical plaster façade atlas with recessed openings, timber screens, floor rhythm, opening masks/depth; 1024² | New generation needs owner approval; existing wall sheet project-generated |
| Roofscape | Neutral ramp + `roof-detail.webp` + `roofs.pmtiles` geometry + `roofmesh.bin` pitched planes | Top-down modular flat-roof atlas: concrete/membrane panels, weathering/seams, low parapets, compact tanks/vents/pergolas; 1024², 2–3 variants | New generation needs owner approval; neutral ramp/no pools/no amenities rule |
| Canopy | `trees-layer.mjs` procedural six-lobe crown template + `canopy-foliage.webp` detail + `trees.bin` prefixes | Isolated broadleaf/fan-palm crown/frond alpha cutout atlas, 512², cleaned silhouette, preserved alpha mips | New generation needs owner approval; existing canopy sheet project-generated + WorldCover mask attribution |

No sea, sky, façade-atlas, roofscape-atlas or cutout-canopy sheet exists in the repository or local mirror inspected. See [`art-kit-proposal.md`](art-kit-proposal.md) and [`art-kit-manifest.proposed.json`](art-kit-manifest.proposed.json) for the proposed kit entries, prompts/placeholders, budgets and price caveats.
