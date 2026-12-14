# Atlas material kit

Approved generative-AI material source for the Atlas map prototype
(`?materials=on`). Four raw 1024x1024 RGB sheets live in `raw/`; the
deterministic offline builder turns them into a content-addressed set of
512x512 WebP runtime sheets.

- Kit hash: **`b1343acf10de`**
- Runtime directory: `front/public/atlas-materials/b1343acf10de/`
- Manifest: `front/src/designs/atlas/lib/materials-manifest.ts`
- Builder: `front/scripts/atlas-materials/build_kit.py`
- Total runtime bytes: **253,592 bytes (247.65 KiB)**, within the 256 KiB budget.

## Rebuild

From the repository root:

```sh
python3 front/scripts/atlas-materials/build_kit.py
```

The script is deterministic and idempotent: it reads only the four raw PNGs,
writes the four runtime sheets to a temporary directory, hashes them, copies
them into `front/public/atlas-materials/<kitHash>/`, removes stale 12-hex hash
directories it previously created under that folder if the hash changes, and
rewrites the TypeScript manifest. Running it twice yields the same hash and
byte-identical files. It prints a JSON report with hashes, sizes and seam
ratios, and exits non-zero if the 256 KiB budget or the 1.25 seam limit is
missed.

The hash is the first 12 hex chars of `sha256` over the sorted list of
`"<filename>:<size>:<sha256(content)>"` lines (one per runtime sheet).

## Runtime sheets

| Key | Runtime file | Role | Mode | Bytes | Raw source (Rec.709 mean lum) |
| --- | --- | --- | --- | ---: | --- |
| `wall` | `wall-detail.webp` | multiplicative wall detail overlay | RGBA | 29,696 | `wall-plaster.png` (217.568) |
| `roof` | `roof-detail.webp` | neutral achromatic roof detail overlay | RGBA | 53,026 | `roof-concrete.png` (162.649) |
| `canopy` | `canopy-foliage.webp` | dense tropical foliage | RGB opaque | 125,188 | `canopy-foliage.png` (82.817); saved mean RGB `[105.23, 162.1, 29.42]`, mean lum ≈ 140.43 (0.55 normalised) |
| `ground` | `ground-sand.webp` | pale limestone sand (stored for a later ground round, not wired into the map yet) | RGB opaque | 45,682 | `ground-sand.png` (208.624) |

Total: 253,592 bytes. Runtime code fetches only the sheet(s) the map actually
requests from `/atlas-materials/b1343acf10de/<file>`; nothing is bundled or
loaded eagerly by the manifest.

### Wall and roof detail overlays (RGBA)

Both detail sheets are derived from the raw source after a 512x512 downsample:

1. Luminance `L = 0.2126 R + 0.7152 G + 0.0722 B` (Rec.709, 0..255).
2. Mean luminance `Lmean`; ratio `m = L / Lmean`.
3. Perturbation `p = clamp((m - 1) * strength, -0.35, 0.35)`, with
   `strength = 0.55` for wall and `0.50` for roof.
4. If `p < 0`: RGB = `(0, 0, 0)` (darken), alpha = `|p| * 255`.
   Else RGB = `(255, 255, 255)` (lighten), alpha = `p * 255`.

The runtime alpha-blends the overlay over the existing flat wall colour, so it
darkens or lightens the palette without replacing it. Roof detail uses the same
algorithm and stays strictly achromatic, preserving the roof neutrals rule.
Alpha is quantised in the builder (wall step 6, roof step 9, i.e. ≤ ~0.035
blend-weight resolution) and saved as lossless WebP: RGB stays pure black/white
and the file fits the 256 KiB budget. `meanLum` in the manifest is the Rec.709
mean of the raw 1024x1024 source.

### Canopy and ground

`canopy-foliage.webp` is the downscaled raw foliage (512x512, opaque RGB) with
mean Rec.709 luminance normalised to 0.55 of full scale (≈ 140.25/255) by a
uniform scale with clamping; natural green hue variation is
preserved. `ground-sand.webp` is the downscaled raw sand (512x512, opaque RGB)
saved for a later ground round and not yet wired into the map. Both are WebP
quality 82 (`method=6`).

### Seam handling

Seam jump ratio = mean absolute last-vs-first row/column difference divided by
mean interior neighbour difference along the same axis (1.0 = statistically
indistinguishable from the interior). Measured on the raw 1024x1024 sheets:

| Sheet | Raw seam x (left/right) | Raw seam y (top/bottom) | After output (x / y) |
| --- | ---: | ---: | ---: |
| wall (`wall-plaster.png` → `wall-detail.webp`) | 1.000 | 0.788 | 0.000 / 0.000 (alpha channel) |
| roof (`roof-concrete.png` → `roof-detail.webp`) | 0.825 | 0.881 | 0.000 / 0.000 (alpha channel) |
| canopy (`canopy-foliage.png` → `canopy-foliage.webp`) | 1.655 | 1.862 | 0.167 / 0.188 |
| ground (`ground-sand.png` → `ground-sand.webp`) | 0.935 | 1.074 | 0.370 / 0.401 |

All inputs are downsampled with bilinear filtering; if the resized image's seam
ratio exceeds 1.15, a symmetric wrap cross-fade (48 px band) smooths the wrap
seam before the sheet is produced. Canopy foliage is the one raw sheet whose
seam was clearly visible (1.66x/1.86x); all four outputs are verified after
the final WebP save and are well below the 1.25 limit. Detail-sheet seam ratios
are measured on the stored alpha channel (the visible perturbation); their RGB
channels are also seamless (0.000/0.000).

## Generation record

See `generation.json` (`schema: ai-map-materials-generation/1`): provider
`openrouter`, model `openai/gpt-5.4-image-2`, tool `openchamber_image`, 4 calls
(wall-plaster, roof-concrete, canopy-foliage, ground-sand), 0 retries,
estimated spend $0.16–$0.60 for this round at published rates (actual cost not
returned by the tool), cumulative experiment calls 7 of 10 allowed, and an
incremental approved cap of $1.50.
