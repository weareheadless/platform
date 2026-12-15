# P05 prep — proposed shared art kit and missing-asset shortlist

**Status:** proposal only. Nothing was generated, processed, built, frozen, paid for, uploaded or deployed. Machine-readable proposal: [`art-kit-manifest.proposed.json`](art-kit-manifest.proposed.json); inventory: [`asset-inventory.md`](asset-inventory.md).

## 1. Visible art gaps from P00/P02/P03 evidence and reference controls

| Gap | Evidence | Existing placeholder / limit |
| --- | --- | --- |
| Blocky, flat architecture; no recessed bay, stepped silhouette or thin slab edge; identical boxes | P02 clean desktop/phone frames over real P00 baseline; C/Unfolded refs; `ATLAS_CINEMATIC_WORLD_BUILD.md` §§1–2; P00 control metrics V2.a −4.67 FAIL, V2.b 17.61 FAIL, V3 0.142/0.225 FAIL | Flat tan `WALL_HEX` + `wall-detail.webp`; `roof-openings` are 0.30 m dark slabs on 10.4% of buildings, not recesses |
| Roofscape has no varied membrane/weathering/parapet/gear surface atlas; roofs repeat as plates | P02 frames; `docs/ATLAS_CINEMATIC_WORLD_BUILD.md` §2 05d; §14 priority 4 | Neutral `ROOF_HEX` + `roof-detail.webp`; `roofs.pmtiles` shallow massing; `roofmesh.bin` pitched planes; no prop-island atlas |
| Sea is a screen treatment, not world-anchored moving water; sun path/glints can read screen-locked | P02 frames; P00 V2/V3 failures; `sea-layer.mjs` header says screen-space copy; §13.2 requires view-ray water plane | `sea-layer.mjs` framebuffer copy + sine swell + value-noise cloud shadows + hash glints; `?materials=on` C palette |
| Sky reads as a flat/hazy band; no layered cloud depth; black horizon at pitch 85 is a separate reproduced bug | P00 `defects/roof-up-z17-p85-b100.68.jpg`; P02 follow-up; §6c | MapLibre sky colors + sea-layer gradient; no cylindrical cloud density strip. **Fix black horizon independently before art tuning** |
| Canopy reads as repeated round crowns / flat green texture; no irregular broadleaf/palm silhouette families | P02 frames; P00 V5 green 83.66 FAIL; §6d | `trees-layer.mjs` procedural six-lobe crown template + opaque `canopy-foliage.webp`; `trees.bin` prefix thinning + fill crowns; no alpha cutout atlas |
| Wall/roof sheets only change surface grain, not parallax/occlusion; v1 was rejected as invisible | `docs/evidence/ai-map/materials/prototype/README.md`; v2 day off→on 27.10/255 mean diff but silhouette still blocky; owner art review pending | Existing kit `ddd62d6449a6` is the surface control, not the final art kit |

These are art-direction gaps only; dashboard motion remains gated by P04/Stop B.

## 2. Proposed kit contents (existing first, placeholders explicit, missing marked)

Target shared kit for both `native` and `three` paths; do not give one candidate different art.

| Logical ID | Family | State | Proposed runtime output | Rights/provenance |
| --- | --- | --- | --- | --- |
| `wall-detail` | façade | Existing | 512² RGBA signed overlay, 61,916 B | Project-generated AI raw; offline raw only |
| `roof-detail` | roofscape | Existing | 512² RGBA neutral overlay, 71,502 B | Same |
| `canopy-detail` | canopy | Existing | 512² RGB opaque foliage, 94,066 B; separate canopy-mat archive 10.69 MB | Project-generated AI + ESA WorldCover CC BY 4.0 for canopy-mat |
| `ground-sand` | ground | Existing, not wired | 512² RGB sand, 24,452 B | Project-generated AI |
| `sea-water-planes` | sea | **Missing** | Proposed 1024² desktop / 512² mobile packed normal+roughness; smooth wrap, two world scales 12–25 m + 1–3 m | New paid generation requires owner approval; fallback procedural sea shader |
| `sky-cloud-density` | sky | **Missing** | Proposed 2048×512 desktop / 1024×256 mobile single-channel cloud density strip, cylindrical wrap | New paid generation requires owner approval; fallback procedural gradient |
| `facade-modular` | façade | **Missing** | Proposed 1024² desktop / 512² mobile modular plaster façade + opening mask/depth by authored geometry, padded gutters | New paid generation requires owner approval; fallback flat tan wall + detail + slabs |
| `roofscape-modular` | roofscape | **Missing** | Proposed 1024² desktop / 512² mobile top-down flat-roof atlas with surface tiles + prop islands, 2–3 variants, neutral ramp | New paid generation requires owner approval; fallback ramp + detail + roofs.pmtiles/roofmesh |
| `canopy-cutout` | canopy | **Missing** | Proposed 512² RGBA cutout atlas: broadleaf clusters, understory, fan palms/tapered fronds | New paid generation requires owner approval; fallback procedural crown + opaque detail |

**Explicit procedural placeholders in code (not assets):** `sea-layer.mjs` (sea/sky), `map-client.ts` (wall/roof ramps, sky colors, landcover), `trees-layer.mjs` (crown/trunk/contact geometry), `roofmesh-layer.mjs` (pitched roofs), `tools/canopy-material` (canopy ground archive). These let P06 test geometry/lighting before any paid art.

## 3. Prompts for missing sheets (verbatim from plan §14, no generation performed)

1. **Sea:** “Seamless orthographic open-water height field, two scales of wind ripples, broken fine wavelets, grayscale, no sun path, shore, foam, text or perspective.” Start 1024²; derive wrapped gradients and normalise; pack XY normals + roughness; test 512² mobile/1024² desktop; reject baked highlights or obvious grid in 3×3.
2. **Sky:** “Seamless horizontal cylindrical tropical sky strip, scattered trade-wind cumulus with fine fringes and long clear gaps, monochrome cloud density on black, no land, ocean, sun or lettering.” Start 2048×512; single-channel density, separate procedural sky colour; test 1024×256 mobile; verify 360° seam, no pole stretch/black band at max pitch.
3. **Façade:** “Orthographic modular tropical plaster façade, recessed shaded openings and simple timber screens, consistent floor rhythm, diffuse neutral light, no signs, people, plants or cast sun shadows.” Start 1024²; padded gutters; separate albedo, opening masks, depth by authored geometry; reject perspective, projecting balconies, photo interiors.
4. **Roofscape:** “Top-down orthographic modular flat-roof atlas on neutral background: pale concrete and membrane panels, subtle weathering and seams, low parapet edges, compact water tanks, vent stacks and simple shade pergolas cast without hard directional shadows; no text, pools, people or identifiable listing features.” Start 1024², 2–3 distinct variants only if modules stay clean; split surface tiles/prop islands with gutters; neutral ramp; reject baked light/shadow, perspective, fake solar panels, amenities, coloured tiles without owner approval.
5. **Canopy:** “Isolated broadleaf and fan palm crown clusters, neutral diffuse light, clean silhouette, no trunk shadow, transparent background.” 512² cutout atlas plus existing sand/leaf detail; preserve alpha coverage in mips; reject bright fringes/spinning silhouettes.

## 4. Rules, budgets and paid-work gate

- **Roof/wall rules:** retain neutral roof value ramp (roughly L* 68–96, ≥22 levels, |a*|,|b*| < 3 on neutral material samples); walls tan; no pools, invented amenities or asserted listing features; no terracotta/coloured roofs without separate owner decision; report lit roof clusters separately from albedo.
- **Colour/mip rules:** albedo sRGB decoded once; masks/roughness/normals linear; world-metre UVs, never screen UVs; per-island mips with gutters or separate repeats; test 3×3 repeats, grazing angles, sloped normal patch under rotating light, night blend/R9.
- **Memory (conservative RGBA8 full-mip estimate):** existing four 512² sheets ≈ 5.33 MiB decoded, 251,936 B transfer. Proposed missing five ≈ 22.67 MiB desktop / 6.67 MiB phone decoded; combined with existing ≈ 28.0 MiB desktop / 12.0 MiB phone before geometry/canopy-mat/control. §15 ceilings are ≤24 MiB phone / ≤48 MiB desktop resident above control and ≤512 KiB phone / ≤1 MiB desktop first visible upgrade. **Do not load all five at once**; tier by distance/LOD, size mobile variants, pack channels, measure in P06/P07.
- **Price gap (UNVERIFIED):** prior material round estimates $0.04–$0.15 per generated sheet at old published OpenRouter `openai/gpt-5.4-image-2` rates (actual not returned; not a current quote). Five proposed sheets estimate $0.20–$0.75 for one call each, excluding retries/input/reference fees and unknown provider/model availability. Prior experiment recorded **7 of 10 calls used, 3 remaining**, so five missing sheets exceed the remaining allowance; **fresh owner approval and a fresh quote are required before any paid call**. Log calls, failures, model/version, prompts, rights, date, price basis, hash, cumulative spend and remaining cap.
- **Frozen output needed in P05d:** contact sheet of raw/tiled/oblique/mip-reduced views, proposed crops, dimensions, rights, transfer, decoded memory, price per missing sheet; one versioned kit + mesh fixture shared by both paths; no new paid generation until approved.
