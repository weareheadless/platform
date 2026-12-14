# Atlas material kit

Approved generative-AI material source for the Atlas map prototype
(`?materials=on`). Four raw 1024x1024 RGB sheets live in `raw/`; the
deterministic offline builder turns them into a content-addressed set of
512x512 WebP runtime sheets.

- Kit hash: **`ddd62d6449a6`** (v2; v1 was `b1343acf10de`)
- Runtime directory: `front/public/atlas-materials/ddd62d6449a6/`
- Manifest: `front/src/designs/atlas/lib/materials-manifest.ts`
- Builder: `front/scripts/atlas-materials/build_kit.py`
- Total runtime bytes: **251,936 bytes (246.03 KiB)**, within the 256 KiB budget.
- Tiled previews: `prototype/kit-v2-preview.jpg`, `prototype/kit-v2-tile-preview.jpg`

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
| `wall` | `wall-detail.webp` | multiplicative wall detail overlay | RGBA | 61,916 | `wall-plaster.png` (217.568); `|p|` p95 0.2925, max 0.55 |
| `roof` | `roof-detail.webp` | neutral achromatic roof detail overlay | RGBA | 71,502 | `roof-concrete.png` (162.649); `|p|` p95 0.4141, max 0.55 |
| `canopy` | `canopy-foliage.webp` | dense tropical foliage | RGB opaque | 94,066 | `canopy-foliage.png` (82.817); saved mean RGB `[105.18, 162.06, 29.77]` |
| `ground` | `ground-sand.webp` | pale limestone sand (stored for a later ground round, not wired into the map yet) | RGB opaque | 24,452 | `ground-sand.png` (208.624) |

Total: 251,936 bytes. Runtime code fetches only the sheet(s) the map actually
requests from `/atlas-materials/ddd62d6449a6/<file>`; nothing is bundled or
loaded eagerly by the manifest.

The canopy sheet is also the texture source for the separate, content-addressed
ground archive `canopy-mat.pmtiles` (builder `tools/canopy-material/build.py`,
output `tools/canopy-material/out/canopy-mat.pmtiles`, fp `9a6eb0770083`,
10,694,373 bytes, 715 tiles at z13/z14). Its foliage repeats every 640 Web
Mercator metres per 512 texels, graded to mean RGB `[78,102,46]`, masked to the
ESA WorldCover tree class with a 3×3×2 box-feathered alpha (zero outside trees).
It is not part of the 256 KiB kit: the prototype fetches it only with
`?materials=on` from `/atlas-map/9a6eb0770083/canopy-mat.pmtiles`; upload the
archive to R2 `wh-atlas-map` before releasing any front that names it.

### Wall and roof detail overlays (RGBA)

Both detail sheets are derived from the raw source after a 512x512 downsample:

1. Luminance `L = 0.2126 R + 0.7152 G + 0.0722 B` (Rec.709, 0..255).
2. Mean luminance `Lmean`; deviation `dev = L / Lmean - 1`.
3. A deterministic tileable multi-octave weathering field `m` in `[-1, 1]`
   (periodic value-noise octaves at 170/73/34/15 px weights 0.42/0.30/0.18/0.10
   plus two stain octaves at 240/110 px weights 0.65/0.35, fixed seeds wall
   101/202, roof 303/404) is blended in:
   `p = clip(dev * rawGain + m * macroAmp, -0.55, 0.55)` with `rawGain = 2.2`,
   `macroAmp = 0.26` for wall and `rawGain = 1.25`, `macroAmp = 0.34` for roof.
4. If `p < 0`: RGB = `(0, 0, 0)` (darken), alpha = `|p| * 255`.
   Else RGB = `(255, 255, 255)` (lighten), alpha = `p * 255`.

The runtime alpha-blends the overlay over the existing flat wall colour, so it
darkens or lightens the palette without replacing it. Roof detail uses the same
algorithm and stays strictly achromatic, preserving the roof neutrals rule.
Alpha is quantised in the builder (wall step 14, roof step 16) and saved as
lossless WebP: RGB stays pure black/white and the file fits the 256 KiB budget.
`meanLum` in the manifest is the Rec.709 mean of the raw 1024x1024 source.

### Canopy and ground

`canopy-foliage.webp` is the downscaled raw foliage (512x512, opaque RGB) with
mean Rec.709 luminance normalised to 0.55 of full scale by a uniform scale with
clamping; natural green hue variation is preserved. `ground-sand.webp` is the
downscaled raw sand (512x512, opaque RGB) saved for a later ground round and not
yet wired into the map. Both are WebP quality 64 (`method=6`).

### Seam handling

Seam jump ratio = mean absolute last-vs-first row/column difference divided by
mean interior neighbour difference along the same axis (1.0 = statistically
indistinguishable from the interior). Measured on the raw 1024x1024 sheets:

| Sheet | Raw seam x (left/right) | Raw seam y (top/bottom) | Runtime output (x / y) |
| --- | ---: | ---: | ---: |
| wall (`wall-plaster.png` → `wall-detail.webp`) | 1.000 | 0.788 | 0.012 / 0.003 (alpha channel) |
| roof (`roof-concrete.png` → `roof-detail.webp`) | 0.825 | 0.881 | 0.009 / 0.009 (alpha channel) |
| canopy (`canopy-foliage.png` → `canopy-foliage.webp`) | 1.655 | 1.862 | 0.238 / 0.234 |
| ground (`ground-sand.png` → `ground-sand.webp`) | 0.935 | 1.074 | 0.517 / 0.608 |

All inputs are downsampled with bilinear filtering; if the resized image's seam
ratio exceeds 1.15, a symmetric wrap cross-fade (48 px band) smooths the wrap
seam before the sheet is produced. Canopy foliage is the one raw sheet whose
seam was clearly visible (1.66x/1.86x); all four outputs are verified after
the final WebP save and are well below the 1.25 limit. Detail-sheet seam ratios
are measured on the stored alpha channel (the visible perturbation); their RGB
channels are also seamless (0.000/0.000).

### Why v2

The first kit (`b1343acf10de`) kept the raw sheets' already low contrast: on the
map its day-on frame differed from day-off by only 2.72/255 mean, with global
colour, contrast and detail essentially unchanged, and the owner rejected it as
having no effect. v2 reuses the same four raw AI sheets (no new generation, no
additional spend) and amplifies their luminance deviation with a deterministic
tileable macro-weathering field so the wall/roof patterns read at the close pose
and the frame moves toward the C look; the canopy sheet is also the source of
the textured tree-class ground archive above. Shifting to a smaller quantisation
step and quality 64 for the opaque sheets keeps the kit at 246.03 KiB, still
inside the 256 KiB budget.

## Generation record

See `generation.json` (`schema: ai-map-materials-generation/1`): provider
`openrouter`, model `openai/gpt-5.4-image-2`, tool `openchamber_image`, 4 calls
(wall-plaster, roof-concrete, canopy-foliage, ground-sand), 0 retries,
estimated spend $0.16–$0.60 for this round at published rates (actual cost not
returned by the tool), cumulative experiment calls 7 of 10 allowed, and an
incremental approved cap of $1.50.
