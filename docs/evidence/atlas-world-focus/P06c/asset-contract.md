# P06c runtime contract for the 06b sea/sky sheets

P06c integrates the preview **before** runtime sheets are wired. `front/src/designs/atlas/lib/skysea-assets.mjs`
exports `SKYSEA_ASSETS = { sea: null, sky: null }`; a null entry issues no network request and the
shader samples its procedural fallback behind the same uniform interface:

- `u_hasWaterTex` + `u_waterTex`: packed water sheet (`texture(u_waterTex, …)`) else two-scale
  world-anchored directional procedural wave field (`grad_broad`, `grad_fine`).
- `u_hasSkyTex` + `u_skyTex`: single-channel cloud density strip (`texture(u_skyTex, …).r`) else
  wrapped periodic-noise sparse cloud field (`cloudBand` with two depth bands, sun-facing edge
  light and view-distance fade).

The machine-readable source of truth is `SKYSEA_ASSET_CONTRACT` in
`front/src/designs/atlas/lib/skysea-assets.mjs` (schema `atlas-world-focus/P06c/skysea-asset-contract/1`).

## Sea sheet — `sea-water-planes`

| Field | Contract |
| --- | --- |
| Runtime path | `/atlas-world/<kitHash>/sea-water-planes-{1024,512}.webp` (desktop `sea-water-planes-1024.webp`, phone `sea-water-planes-512.webp`) |
| Source path | `front/public/atlas-world/<kitHash>/sea-water-planes-{1024,512}.webp` |
| Dimensions | desktop 1024×1024, phone 512×512 |
| Channels | RGBA8 packed linear data: **R** normal X (0.5 = 0, linear 0..1 → −1..1), **G** normal Y (0.5 = 0, +V up), **B** roughness / height-derived mask 0..1 (1 = rough/matte), **A** optional foam/height mask reserved (must not add shore foam outside existing shallow lines) |
| Colour space | linear data; no sRGB decode (`colorSpaceConversion: "none"`), framebuffer byte/255, no second tone map |
| Wrap | repeat S and T (seamless tile both axes) |
| World scale | authored repeat periods broad **18.0 m** (12–25 m band) and fine **2.4 m** (1–3 m band); shader samples the one tileable sheet at both world-anchored scales with different travel headings; fine scale attenuated by pixel footprint |
| GPU format | RGBA8 packed data (desktop 1024² ≈ 5.59 MB full mip incl. 4/3; phone 512² ≈ 1.40 MB) |
| Mip policy | trilinear mipmaps generated on upload + explicit per-scale pixel-footprint attenuation; anisotropy cap 8; no baked highlights, sun path, shore, foam, text or perspective |
| Upload | `UNPACK_PREMULTIPLY_ALPHA_WEBGL false`, `UNPACK_FLIP_Y_WEBGL false`; normal green = +V up |
| Hashes | TBD by 06b (`contentSha256`, `bytes`, `decodedBytes` fields in `SKYSEA_ASSET_CONTRACT.sea.hashes`) |
| P06c placeholder | null; procedural two-scale fallback in `skysea.mjs` / `sea-layer.mjs`; zero requests in evidence |

## Sky strip — `sky-cloud-density`

| Field | Contract |
| --- | --- |
| Runtime path | `/atlas-world/<kitHash>/sky-cloud-density-{2048x512,1024x256}.webp` (desktop `sky-cloud-density-2048x512.webp`, phone `sky-cloud-density-1024x256.webp`) |
| Source path | `front/public/atlas-world/<kitHash>/sky-cloud-density-{2048x512,1024x256}.webp` |
| Dimensions | desktop 2048×512, phone 1024×256 |
| Channels | single-channel **R** cloud density 0..1 linear on black (sparse trade-wind cumulus, long clear gaps); G/B/A zero or replicated density, shader reads `.r` only; R8 preferred, RGBA8 accepted |
| Colour space | linear data; no sRGB decode (`colorSpaceConversion: "none"`), framebuffer byte/255, cloud density 0 = clear sky, never black screen |
| Wrap | S horizontal cylindrical repeat; T clamp (`REPEAT` S, `CLAMP_TO_EDGE` T) |
| Orientation | image top row = zenith/high elevation, bottom row = horizon; P06b convention is U = azimuth/360 clockwise from north (U=0 north, U=1 wraps at 360°) and image `t = (90°−elevation)/90°` without flip; P06c loader sets `UNPACK_FLIP_Y_WEBGL true` for this strip so shader T=0 is horizon and T=1 is zenith, S=0 north increasing clockwise/east with wrap at 360° |
| World mapping | wrapped view azimuth/elevation: band 1 at `(S=u, T=elev/(π/2))` drift 0.0005 s⁻¹; slower second depth band at `(S=u·0.5+0.37, T=v·0.5+0.22)` drift 0.00015 s⁻¹; contrast fades by view distance to a 2400 m cloud layer (fade 32000 m), not by horizontal screen stripes; sun-facing edge light uses the live sun direction |
| GPU format | single-channel R8 preferred (desktop 2048×512 ≈ 1.40 MB full mip at 1 B/px; phone 1024×256 ≈ 0.35 MB); lossless WebP with R=G=B replicated density or RGBA8 decodes honestly |
| Mip policy | seam-safe trilinear mipmaps on upload; verify 360° seam continuity, no pole stretch or black band at max pitch; anisotropy cap 8; no baked sun, land, ocean or lettering |
| Upload | `UNPACK_FLIP_Y_WEBGL true` for this strip only, `UNPACK_PREMULTIPLY_ALPHA_WEBGL false` |
| Hashes | TBD by 06b (`contentSha256`, `bytes`, `decodedBytes` fields in `SKYSEA_ASSET_CONTRACT.sky.hashes`) |
| P06c placeholder | null; procedural wrapped sparse cloud field + slower second band + sun-facing edge light in `skysea.mjs` / `sea-layer.mjs`; zero requests in evidence |

## Handshake notes

- **Scope:** P06c does not generate sheets, run paid image calls, switch providers, rebuild the map
  set, upload to R2 or wire 06b kit files into the runtime. The P06b kit is committed at `811e247`
  under `front/public/atlas-world/bebe1761b8cd/` (manifest digest `bebe1761b8cd…0c5d1f`), with
  derived sea/sky sheets present there; P06c did not edit those files and intentionally kept every
  `SKYSEA_ASSETS` entry `null` (fallback path exercised in live evidence; texture sampling path
  covered by deterministic shader/interface checks and contract assertions). Content hashes stay
  `TBD by 06b` until the 06b handshake fills measured values in `SKYSEA_ASSETS`.
- **Failure policy:** if 06b later fills a non-null entry and fetch/decode fails, `loadSkySeaTextures`
  records an error in `sea.stats().assets.errors`, the sheet stays `null` and the shader falls back to
  the procedural path for that sheet only without disabling the preview or map.
- **Tests:** `node scripts/test-atlas-world.mjs` checks the contract fields (paths, channels, colour
  space, wrap, periods, mip policy, TBD hashes, null placeholders, no network request for null entries,
  and both fallback and texture branches in the preview shader). `hashes` remain TBD until the 06b
  handshake fills measured values in `SKYSEA_ASSETS`.
