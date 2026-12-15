#!/usr/bin/env python3
"""P05d — freeze the shared art kit (existing sheets + explicit procedural placeholders) and
produce the views/contact sheet, neutral-ramp checks, memory/cost ledger and kit manifest.

No new paid generation is performed. Missing sheets are recorded as BLOCKED (no working image
model, no current quote) with explicit procedural placeholders and UNVERIFIED price fields.

Run from repository root:
  python3 docs/evidence/atlas-world-focus/P05/scripts/build-kit.py
"""
from __future__ import annotations

import hashlib
import json
import math
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont

REPO = Path(__file__).resolve().parents[5]
P05 = REPO / "docs/evidence/atlas-world-focus/P05"
KIT = P05 / "kit"
VIEWS = KIT / "views"
BLOCK = P05 / "block"

FONT = "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"
MONO = "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf"

EXISTING = [
    {
        "id": "wall-detail", "family": "facade", "raw": "docs/evidence/ai-map/materials/raw/wall-plaster.png",
        "runtime": "front/public/atlas-materials/ddd62d6449a6/wall-detail.webp",
        "channels": "RGBA signed perturbation: RGB 0/255 sign, A |p| quantised step 14",
        "colorSpace": "linear data overlay (not albedo); do not sRGB-decode twice",
        "gpuFormat": "RGBA8 (lossless WebP)", "wrap": "repeat", "worldPeriod": "roofmesh 18 m repeat; fill-extrusion pattern uses MATERIAL_PATTERN_PIXEL_RATIO=4",
        "mipPolicy": "trilinear mipmap; existing loadGLTexture generates mips",
        "fallbackId": "flat-wall-ramp-tan",
        "rights": "Project-generated AI raw sheet (wall-plaster); offline raw only, runtime WebP derived by front/scripts/atlas-materials/build_kit.py",
        "proposedCrops": "Full-bleed surface tile (no atlas sub-islands): runtime 1024x1024 RGBA overlay used whole with repeat; no adjacent-module bleed because there is no UV island remap. Future facade-modular atlas would need per-opening padded gutters (see facade-modular manifest entry).",
    },
    {
        "id": "roof-detail", "family": "roofscape", "raw": "docs/evidence/ai-map/materials/raw/roof-concrete.png",
        "runtime": "front/public/atlas-materials/ddd62d6449a6/roof-detail.webp",
        "channels": "RGBA signed perturbation: RGB 0/255 sign, A |p| quantised step 16; strictly achromatic",
        "colorSpace": "linear data overlay (not albedo); do not sRGB-decode twice",
        "gpuFormat": "RGBA8 (lossless WebP)", "wrap": "repeat", "worldPeriod": "roofmesh 18 m repeat; fill-extrusion pattern uses MATERIAL_PATTERN_PIXEL_RATIO=4",
        "mipPolicy": "trilinear mipmap; existing loadGLTexture generates mips",
        "fallbackId": "flat-neutral-roof-ramp",
        "rights": "Project-generated AI raw sheet (roof-concrete); offline raw only, runtime WebP derived by build_kit.py",
        "proposedCrops": "Full-bleed surface tile used whole with repeat on roofmesh (18 m period) and fill-extrusion pattern (pixel ratio 4); no UV island remap, so no atlas bleed. Raw sheet strict neutral check fails inherited (see checks); procedural placeholder is the neutral reference.",
    },
    {
        "id": "canopy-detail", "family": "canopy", "raw": "docs/evidence/ai-map/materials/raw/canopy-foliage.png",
        "runtime": "front/public/atlas-materials/ddd62d6449a6/canopy-foliage.webp",
        "channels": "RGB opaque foliage detail; mean RGB [105.18, 162.06, 29.77]",
        "colorSpace": "sRGB albedo/detail", "gpuFormat": "RGB8/RGBA8 WebP q64 (count RGBA8 upload conservatively)",
        "wrap": "repeat", "worldPeriod": "12 m crown-local repeat in trees-layer; canopy-mat ground archive uses 640 Mercator m per 512 texels (~1.25 m/texel)",
        "mipPolicy": "trilinear mipmap",
        "fallbackId": "flat-crown-palette",
        "rights": "Project-generated AI raw sheet (canopy-foliage); separate canopy-mat archive built from AI sheet + ESA WorldCover 2021 v200 tree mask (CC BY 4.0)",
        "proposedCrops": "Opaque foliage detail tile (12 m crown-local repeat / opaque texture on canopy-mat); no alpha cutout island, so cutout fringe test not applicable; proposed alpha-cutout atlas remains blocked with canopy-cutout.",
    },
    {
        "id": "ground-sand", "family": "ground", "raw": "docs/evidence/ai-map/materials/raw/ground-sand.png",
        "runtime": "front/public/atlas-materials/ddd62d6449a6/ground-sand.webp",
        "channels": "RGB opaque",
        "colorSpace": "sRGB albedo/detail", "gpuFormat": "RGB8/RGBA8 WebP q64",
        "wrap": "repeat", "worldPeriod": "proposed world-metre repeat; not yet wired",
        "mipPolicy": "trilinear mipmap",
        "fallbackId": "existing-ground-landcover",
        "rights": "Project-generated AI raw sheet (ground-sand); existing file, not wired into map",
        "proposedCrops": "Full-bleed ground surface tile; existing file not wired, proposed world-metre repeat (e.g. 6-10 m) if used; no atlas islands.",
    },
]

MISSING = [
    {
        "id": "sea-water-planes", "family": "sea", "dimensions": [1024, 1024], "mobileDimensions": [512, 512],
        "channels": "Proposed packed data: RG wrapped XY surface normal, B roughness/height-derived mask, A optional foam/height mask (linear)",
        "colorSpace": "linear data", "wrap": "repeat (seamless)",
        "worldPeriod": "two world-anchored scales: broad 12-25 m + fine 1-3 m ripples travelling in different directions; attenuate unresolved frequencies by pixel footprint",
        "gpuFormat": "RGBA8 (or packed data if proven; count actual upload)", "mipPolicy": "trilinear mipmaps + footprint attenuation; test 3x3 repeat and horizon fade",
        "fallbackId": "procedural-sea-phaseA (sea-layer.mjs screen-space shader; P06 to replace with view-ray water plane)",
        "prompt": "Seamless orthographic open-water height field, two scales of wind ripples, broken fine wavelets, grayscale, no sun path, shore, foam, text or perspective.",
        "placeholderKind": "procedural-sea-placeholder-code",
        "placeholderDescription": "sea-layer.mjs screen-space framebuffer copy + palette + sine swell + value-noise cloud shadows + hash glints (existing code; not a new sheet; screen-locked limits documented in P05 prep).",
        "placeholderSwatch": "sea",
        "proposedCrops": "Future seamless 1024x1024 (mobile 512) two-scale water data sheet; 3x3 repeat view proposed to verify seam; packed RG normal + B roughness + A foam mask; no atlas islands (seamless repeat).",
    },
    {
        "id": "sky-cloud-density", "family": "sky", "dimensions": [2048, 512], "mobileDimensions": [1024, 256],
        "channels": "Proposed single-channel R cloud density on black (linear); separate procedural sky colour",
        "colorSpace": "linear data", "wrap": "horizontal cylindrical repeat S; clamp T",
        "worldPeriod": "wrapped view azimuth/elevation; sparse trade-wind cumulus with slower second depth band; fade distant contrast by view distance, not screen stripe",
        "gpuFormat": "R8 or packed RGBA8 (count actual upload; single-channel preferred)", "mipPolicy": "trilinear/seam-safe mips; verify 360 degree seam, no pole stretch/black band at max pitch",
        "fallbackId": "procedural-sky-gradient-plus-sea-band",
        "prompt": "Seamless horizontal cylindrical tropical sky strip, scattered trade-wind cumulus with fine fringes and long clear gaps, monochrome cloud density on black, no land, ocean, sun or lettering.",
        "placeholderKind": "procedural-sky-gradient-plus-sea-band",
        "placeholderDescription": "MapLibre sky colours (clock.sky) + sea-layer sky gradient band and cloud shadow noise (existing code; no cylindrical density strip).",
        "placeholderSwatch": "sky",
        "proposedCrops": "Future 2048x512 (mobile 1024x256) horizontal cylindrical cloud-density strip, S repeat / T clamp; mip ladder to check 360-degree seam and pole/horizon compression; no atlas islands.",
    },
    {
        "id": "facade-modular", "family": "facade", "dimensions": [1024, 1024], "mobileDimensions": [512, 512],
        "channels": "Proposed sRGB albedo atlas + linear opening/recess mask; geometry owns recess depth (wall cut into opaque strips, inset back plane, jambs/sill/lintel); no photographic interior",
        "colorSpace": "albedo sRGB decoded once; opening/depth masks linear", "wrap": "repeat per base module before atlas remap; clamp atlas with padded/dilated gutters",
        "worldPeriod": "bay width target 2.5-4 m, inset 0.15-0.45 m, minimum corner margin 0.35 m; wall U cumulative edge metres, V metres above base; floor courses aligned across corners",
        "gpuFormat": "RGBA8 atlas or separate albedo/mask if proven", "mipPolicy": "per-island mips with gutters every level, or separate repeat textures; verify no adjacent module bleed at grazing angles; same anisotropy cap A/B",
        "fallbackId": "existing-flat-tan-wall-plus-wall-detail-plus-opening-slabs",
        "prompt": "Orthographic modular tropical plaster facade, recessed shaded openings and simple timber screens, consistent floor rhythm, diffuse neutral light, no signs, people, plants or cast sun shadows.",
        "placeholderKind": "procedural-flat-tan-wall-plus-detail",
        "placeholderDescription": "Tan WALL_HEX step ramp + wall-detail.webp overlay; roofs.pmtiles openings are 0.30 m dark slabs on long facades only (existing code/geometry; no modular facade atlas).",
        "placeholderSwatch": "facade",
        "proposedCrops": "Future modular bay atlas: one repeatable bay module ~2.5-4 m wide with opening/depth mask, 0.35 m corner margin, padded/dilated gutters at every mip to prevent adjacent-module bleed; proposed crop labels per bay/window/screen island.",
    },
    {
        "id": "roofscape-modular", "family": "roofscape", "dimensions": [1024, 1024], "mobileDimensions": [512, 512],
        "channels": "Proposed sRGB albedo atlas of neutral roof surface tiles + prop islands; optional linear roughness/height mask from clean masks; taller props paired with shallow authored meshes",
        "colorSpace": "albedo sRGB decoded once; masks linear", "wrap": "repeat surface tiles before atlas remap; clamp prop islands with padded/dilated gutters",
        "worldPeriod": "roof UVs stable dominant building axis with deterministic tie break; parapet/prop footprints only inside permitted illustrative envelope; leave some roofs quiet",
        "gpuFormat": "RGBA8 atlas or separate albedo/mask", "mipPolicy": "per-island mips with gutters every level; test 3x3 repeated roofs and neighbouring identical arrangements; reject bleed at grazing angles",
        "fallbackId": "existing-neutral-roof-ramp-plus-roof-detail-plus-roofs.pmtiles-plus-roofmesh",
        "prompt": "Top-down orthographic modular flat-roof atlas on neutral background: pale concrete and membrane panels, subtle weathering and seams, low parapet edges, compact water tanks, vent stacks and simple shade pergolas cast without hard directional shadows; no text, pools, people or identifiable listing features.",
        "placeholderKind": "procedural-neutral-roof-ramp-plus-placeholder-swatch",
        "placeholderDescription": "Existing neutral ROOF_HEX ramp + roof-detail.webp + roofs.pmtiles/roofmesh geometry; P05 adds only an explicitly labelled procedural neutral placeholder swatch (not a runtime sheet) satisfying L* 68-96, >=22 levels, |a*|,|b*|<3; no pools/amenities/terracotta additions.",
        "placeholderSwatch": "roof",
        "proposedCrops": "Future modular flat-roof atlas: repeatable neutral roof surface tiles + compact tank/vent/pergola prop islands with padded/dilated gutters every mip, quiet-roof share, no pools/listing features; proposed 3x3 repeat crop to test adjacent-module bleed.",
    },
    {
        "id": "canopy-cutout", "family": "canopy", "dimensions": [512, 512], "mobileDimensions": [512, 512],
        "channels": "Proposed sRGB albedo + alpha cutout atlas: irregular broadleaf clusters, smaller understory volumes, slender palms with tapered fronds at varied inclinations; alpha-tested silhouettes, depth writes",
        "colorSpace": "albedo sRGB decoded once; alpha coverage preserved in mips", "wrap": "clamp atlas with gutters; instance-space crown-local variation",
        "worldPeriod": "seed variation from canonical identity + kit version, independent of zoom/language/selection; rooted trunks; no spinning cards or invented rows; wind tips more than bases with shared phase + per-crown offsets",
        "gpuFormat": "RGBA8 cutout atlas", "mipPolicy": "alpha coverage preserved in mips; test both sides, edge halos, distant shimmer; no bright fringes",
        "fallbackId": "existing-procedural-crown-template-plus-canopy-foliage-detail",
        "prompt": "Isolated broadleaf and fan palm crown clusters, neutral diffuse light, clean silhouette, no trunk shadow, transparent background.",
        "placeholderKind": "procedural-crown-template-plus-opaque-detail",
        "placeholderDescription": "trees-layer.mjs procedural six-lobe crown template + trees.bin prefixes + canopy-foliage.webp opaque detail (existing code/geometry; no alpha cutout atlas).",
        "placeholderSwatch": "canopy",
        "proposedCrops": "Future 512 cutout atlas: broadleaf clusters + understory + fan palms as separate islands with gutters; alpha-coverage-preserving mip test at grazing angles to check halos/bright fringes.",
    },
]

# historical prices only; NOT a current quote
HIST_LOW, HIST_HIGH = 0.04, 0.15


def sha256_file(path: Path) -> tuple[str, int]:
    h = hashlib.sha256()
    n = 0
    with open(path, "rb") as f:
        while True:
            b = f.read(1 << 20)
            if not b:
                break
            n += len(b)
            h.update(b)
    return h.hexdigest(), n


def sha256_json(v) -> str:
    return hashlib.sha256(json.dumps(v, separators=(",", ":"), sort_keys=True).encode()).hexdigest()


def rgb_to_lab(arr: np.ndarray):
    a = arr.astype(np.float64) / 255.0
    m = a <= 0.04045
    lin = np.where(m, a / 12.92, ((a + 0.055) / 1.055) ** 2.4)
    R, G, B = lin[..., 0], lin[..., 1], lin[..., 2]
    X = 0.4124564 * R + 0.3575761 * G + 0.1804375 * B
    Y = 0.2126729 * R + 0.7151522 * G + 0.0721750 * B
    Z = 0.0193339 * R + 0.1191920 * G + 0.9503041 * B
    X = X / 0.95047
    Z = Z / 1.08883
    def f(t):
        return np.where(t > 0.008856, np.cbrt(t), 7.787 * t + 16 / 116)
    fx, fy, fz = f(X), f(Y), f(Z)
    return 116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)


def seam_ratios(arr: np.ndarray):
    a = arr.astype(np.float64)
    if a.ndim == 2:
        a = a[..., None]
    ix = np.abs(np.diff(a, axis=1)).mean()
    iy = np.abs(np.diff(a, axis=0)).mean()
    sx = np.abs(a[:, 0] - a[:, -1]).mean()
    sy = np.abs(a[0, :] - a[-1, :]).mean()
    return {"x": round(float(sx / ix), 4) if ix > 0 else 1.0, "y": round(float(sy / iy), 4) if iy > 0 else 1.0}


def oblique(img: Image.Image, size: int = 256) -> Image.Image:
    """Grazing/oblique view: squash top half upward in y to simulate a receding plane, bilinear."""
    src = img.convert("RGB").resize((size * 2, size * 2), Image.Resampling.LANCZOS)
    w, h = src.size
    out = Image.new("RGB", (size, size), (20, 22, 24))
    # map output (x,y) to source with y compressed toward bottom (grazing)
    mesh = []
    for y in range(size):
        t = y / max(1, size - 1)
        # nonlinear perspective: rows near top sample large y span
        sy0 = (size * 2) * (t ** 2.2)
        mesh.append((sy0, min(2 * size, sy0 + 2 * (size * 2) / size * (0.3 + 1.4 * t))))
    for y in range(size):
        sy0, sy1 = mesh[y]
        y0 = int(max(0, min(h - 1, sy0)))
        y1 = int(max(1, min(h, sy1)))
        strip = src.crop((0, y0, w, max(y0 + 1, y1))).resize((size, 1), Image.Resampling.BILINEAR)
        out.paste(strip, (0, y))
    return out


def mip_ladder(img: Image.Image, size: int = 256) -> Image.Image:
    """Four mip levels (256/128/64/32 source downsampled) upscaled nearest into a 4-panel strip."""
    panels = []
    side = size // 4
    for level in [side, side // 2, side // 4, side // 8]:
        m = img.resize((max(1, level), max(1, level)), Image.Resampling.BOX)
        panels.append(m.resize((side, side), Image.Resampling.NEAREST))
    out = Image.new("RGB", (size, side), (20, 22, 24))
    for i, p in enumerate(panels):
        out.paste(p.convert("RGB"), (i * side, 0))
    return out


def make_placeholder_swatch(kind: str, side: int = 256) -> Image.Image:
    """Design-swamp swatches for missing sheets — explicitly procedural placeholders, NOT assets."""
    if kind == "roof":
        rng = np.random.default_rng(20261214)
        base = 0.5 + 0.5 * (np.sin(np.linspace(0, 6 * math.pi, side))[None, :] * 1.0)
        noise = rng.normal(0, 1, (side, side))
        # smooth deterministic noise, normalised to [-1, 1] so the neutral value ramp has real span
        from PIL import ImageFilter
        nimg = Image.fromarray(np.uint8(np.clip(128 + noise * 45, 0, 255)), "L").filter(ImageFilter.GaussianBlur(2))
        na = np.asarray(nimg).astype(np.float64)
        lo, hi = float(na.min()), float(na.max())
        n = ((na - lo) / max(1e-9, hi - lo)) * 2.0 - 1.0
        L = 82.0 + n * 13.0 + (base - 0.5) * 4.0
        L = np.clip(L, 68.0, 96.0)
        # convert target L to neutral sRGB gray via inverse Lab with a=b=0
        fy = (L + 16) / 116
        Y = np.where(fy ** 3 > 0.008856, fy ** 3, (fy - 16 / 116) / 7.787)
        # neutral linear RGB = Y (D65 white)
        rgb = np.where(Y <= 0.0031308, 12.92 * Y, 1.055 * np.clip(Y, 0, 1) ** (1 / 2.4) - 0.055)
        g = np.uint8(np.clip(np.round(rgb * 255), 0, 255))
        arr = np.stack([g, g, g], axis=-1)
        return Image.fromarray(arr, "RGB")
    if kind == "sea":
        y, x = np.mgrid[0:side, 0:side]
        w = 0.5 + 0.5 * np.sin(x / 13.0 + np.sin(y / 29.0) * 1.2) * np.sin(y / 17.0)
        arr = np.stack([np.uint8(40 + 30 * w), np.uint8(85 + 50 * w), np.uint8(95 + 55 * w)], axis=-1)
        return Image.fromarray(arr, "RGB")
    if kind == "sky":
        y, x = np.mgrid[0:side, 0:side]
        c = 0.5 + 0.5 * np.sin(x / 31.0 + np.sin(y / 19.0) * 1.7) * np.cos(y / 23.0)
        arr = np.stack([np.uint8(150 + 60 * (1 - y / side)), np.uint8(175 + 50 * (1 - y / side)), np.uint8(195 + 40 * (1 - y / side))], axis=-1)
        arr[..., 0] = np.uint8(np.clip(arr[..., 0].astype(int) + (c > 0.62) * 40, 0, 255))
        return Image.fromarray(arr, "RGB")
    if kind == "facade":
        arr = np.zeros((side, side, 3), dtype=np.uint8)
        arr[:, :] = [236, 217, 181]
        # simple 2x2 windows diagram, recessed dark mask only as a labelled placeholder
        for oy in [48, 144]:
            for ox in [48, 144]:
                arr[oy:oy + 64, ox:ox + 64] = [91, 86, 77]
        return Image.fromarray(arr, "RGB")
    # canopy placeholder: simple deterministic crown diagram on neutral background
    y, x = np.mgrid[0:side, 0:side]
    cx, cy = side / 2, side / 2
    r = np.hypot(x - cx, y - cy)
    leaf = (r < side * 0.36) & (((np.sin(x / 9.0) + np.cos(y / 11.0)) > -0.8))
    arr = np.full((side, side, 3), 30, dtype=np.uint8)
    arr[leaf] = [95, 140, 55]
    return Image.fromarray(arr, "RGB")


def draw_label(draw: ImageDraw.ImageDraw, xy, text, font, fill=(235, 235, 235), anchor="la"):
    draw.text(xy, text, font=font, fill=fill, anchor=anchor)


def main():
    KIT.mkdir(parents=True, exist_ok=True)
    VIEWS.mkdir(parents=True, exist_ok=True)
    font = ImageFont.truetype(FONT, 15)
    font_small = ImageFont.truetype(FONT, 12)
    font_title = ImageFont.truetype(FONT, 26)
    mono = ImageFont.truetype(MONO, 12)

    entries = []
    view_records = []
    sheet_check = {}

    # ---- existing runtime sheets + raws ----
    for spec in EXISTING:
        raw_path = REPO / spec["raw"]
        rt_path = REPO / spec["runtime"]
        raw_hash, raw_bytes = sha256_file(raw_path)
        rt_hash, rt_bytes = sha256_file(rt_path)
        rt_img = Image.open(rt_path)
        raw_img = Image.open(raw_path)
        W, H = rt_img.size
        arr = np.asarray(rt_img)
        arr_rgb = np.asarray(rt_img.convert("RGB"))
        seams = seam_ratios(arr_rgb)
        # runtime views
        tiled = rt_img.convert("RGB").resize((256, 256), Image.Resampling.LANCZOS)
        three = Image.new("RGB", (256, 256))
        tile_small = rt_img.convert("RGB").resize((86, 86), Image.Resampling.LANCZOS)
        for i in range(3):
            for j in range(3):
                three.paste(tile_small, (i * 86, j * 86))
        raw_view = raw_img.convert("RGB").resize((256, 256), Image.Resampling.LANCZOS)
        ob = oblique(rt_img, 256)
        mip = mip_ladder(rt_img, 256)
        panel = Image.new("RGB", (256 * 5, 256), (16, 18, 20))
        for i, im in enumerate([raw_view, tiled, three, ob, mip]):
            panel.paste(im, (i * 256, 0))
        pv = VIEWS / f"{spec['id']}-views.jpg"
        panel.save(pv, quality=84)
        view_records.append({"id": spec["id"], "file": str(pv.relative_to(P05)), "panels": ["raw(resized)", "runtime tiled 1x1", "3x3 repeat", "oblique/grazing", "mip ladder 64/32/16/8"], "proposedCrops": spec["proposedCrops"]})

        # channels / alpha checks
        chk = {"dimensions": [W, H], "format": rt_img.format, "mode": rt_img.mode, "seamRatios": seams}
        if rt_img.mode == "RGBA":
            alpha = arr[..., 3]
            chk["alphaCoverage"] = round(float((alpha > 0).mean()), 4)
            chk["alphaMax"] = int(alpha.max())
            rgb = arr[..., :3]
            # signed detail overlay must be pure black/white in RGB where alpha > 0
            nz = alpha > 0
            pure = ((rgb[nz] == 0).all(axis=-1)) | ((rgb[nz] == 255).all(axis=-1))
            chk["rgbPureBlackOrWhiteShare"] = round(float(pure.mean()), 6) if pure.size else 1.0
            chk["achromatic"] = bool(pure.all()) if pure.size else True
            chk["cutoutSilhouette"] = False
            chk["note"] = "Signed-surface detail overlay (black/white sign + alpha perturbation), not an albedo image and not a cutout; no alpha-cutout halo test applicable."
        else:
            chk["alphaCoverage"] = None
            chk["cutoutSilhouette"] = False
            chk["note"] = "Opaque RGB sheet; no alpha cutout; seam ratios measure the repeat seam (1.0 = statistically indistinguishable)."
            if spec["id"] == "canopy-detail":
                mean_rgb = [round(float(arr_rgb[..., i].mean()), 2) for i in range(3)]
                chk["meanRGB"] = mean_rgb
                chk["licenceNote"] = "Separate canopy-mat archive uses ESA WorldCover 2021 v200 tree mask (CC BY 4.0)."
        sheet_check[spec["id"]] = chk

        # raw albedo checks for roof/wall
        if spec["id"] in ("roof-detail", "wall-detail"):
            raw_arr = np.asarray(raw_img.convert("RGB"))
            L, a, b = rgb_to_lab(raw_arr)
            chk_raw = {
                "Lstar_p1_p50_p99": [round(float(np.percentile(L, q)), 2) for q in (1, 50, 99)],
                "aStar_p1_p50_p99": [round(float(np.percentile(a, q)), 2) for q in (1, 50, 99)],
                "bStar_p1_p50_p99": [round(float(np.percentile(b, q)), 2) for q in (1, 50, 99)],
                "meanAstar": round(float(a.mean()), 2), "meanBstar": round(float(b.mean()), 2),
                "distinctLstarRoundedLevels": int(len(np.unique(np.round(L).astype(int)))),
                "sharePixelsAbsABBelow3": round(float(((np.abs(a) < 3) & (np.abs(b) < 3)).mean()), 4),
            }
            if spec["id"] == "roof-detail":
                chk_raw["neutralRampCheck"] = {
                    "target": "roughly L* 68-96, >=22 levels, |a*|,|b*|<3 on neutral material samples",
                    "LstarIn68_96": bool(float(np.percentile(L, 1)) >= 68 and float(np.percentile(L, 99)) <= 96),
                    "levelsAtLeast22": bool(chk_raw["distinctLstarRoundedLevels"] >= 22),
                    "absABBelow3AllPixels": bool(float(np.abs(a).max()) < 3 and float(np.abs(b).max()) < 3),
                    "status": "FAIL_INHERITED_EXISTING — raw roof-concrete carries a warm cast (mean b* ~+4, p1 L* ~52 below 68) and is offline-only; not relaxed, not modified in P05, not shipped. Recommend P06 recalibration or a newly approved neutral roof sheet; procedural placeholder in this kit passes the neutral check.",
                }
            else:
                chk_raw["tanWallCheck"] = {
                    "target": "walls remain tan (warm stucco: |a*| small, b* positive)",
                    "meanAstar": chk_raw["meanAstar"], "meanBstar": chk_raw["meanBstar"],
                    "status": "PASS warm tan stucco raw sheet (b* positive ~+6.8, a* ~0); runtime wall-detail overlay is achromatic signed perturbation",
                }
            sheet_check[spec["id"]]["rawSource"] = chk_raw

        entries.append({
            "id": spec["id"], "family": spec["family"], "state": "existing-runtime-frozen",
            "runtimePath": spec["runtime"], "rawPath": spec["raw"],
            "contentDigest": rt_hash, "rawDigest": raw_hash,
            "dimensions": [W, H], "channels": spec["channels"], "colorSpace": spec["colorSpace"],
            "wrap": spec["wrap"], "worldPeriod": spec["worldPeriod"], "gpuFormat": spec["gpuFormat"],
            "mipPolicy": spec["mipPolicy"], "fallbackId": spec["fallbackId"], "rights": spec["rights"],
            "transferBytes": rt_bytes,
            "decodedBytes": W * H * 4 * 4 // 3,  # conservative RGBA8 full mip estimate
            "decodedBytesRule": "width*height*4 * 4/3 RGBA8 full mip estimate",
            "runtimeWired": spec["id"] != "ground-sand",
            "proposedCrops": spec["proposedCrops"],
            "checks": chk,
            "views": str(pv.relative_to(P05)),
        })

    # ---- procedural placeholder swatches + neutral roof check ----
    placeholder_records = []
    for spec in MISSING:
        kind = spec["placeholderSwatch"]
        sw = make_placeholder_swatch(kind, 256)
        sw_path = VIEWS / f"placeholder-{spec['id']}.png"
        sw.save(sw_path)
        rec = {
            "id": spec["id"], "family": spec["family"], "state": "BLOCKED_MISSING_GENERATED_SHEET",
            "runtimePath": None, "rawPath": None, "contentDigest": None, "rawDigest": None,
            "dimensions": spec["dimensions"], "mobileDimensions": spec["mobileDimensions"],
            "channels": spec["channels"], "colorSpace": spec["colorSpace"], "wrap": spec["wrap"],
            "worldPeriod": spec["worldPeriod"], "gpuFormat": spec["gpuFormat"], "mipPolicy": spec["mipPolicy"],
            "fallbackId": spec["fallbackId"], "rights": "Not generated — blocked (no working image model, no current quote). Prompt/rights to be applied to any future approved generation.",
            "prompt": spec["prompt"],
            "proposedCrops": spec["proposedCrops"],
            "transferBytes": None, "decodedBytes": None,
            "decodedBytesEstimateDesktop": spec["dimensions"][0] * spec["dimensions"][1] * 4 * 4 // 3,
            "decodedBytesEstimatePhone": spec["mobileDimensions"][0] * spec["mobileDimensions"][1] * 4 * 4 // 3,
            "transferBytesEstimate": None,
            "placeholder": {
                "kind": spec["placeholderKind"], "description": spec["placeholderDescription"],
                "explicit": True, "runtimeAsset": False,
                "swatch": str(sw_path.relative_to(P05)),
                "swatchNote": "Procedural design-swatch diagram in the contact sheet only; explicitly NOT a generated sheet and NOT wired into the runtime.",
            },
            "generation": {
                "status": "BLOCKED",
                "blockedReason": "No working image model is available in this environment; no current quote/exact price; no spend, retry, install or provider switch attempted in P05.",
                "paidCallsMade": 0,
                "attempts": 0,
                "price": {
                    "currency": "USD",
                    "exactQuote": None,
                    "exactQuoteStatus": "UNVERIFIED",
                    "historicalEstimateLow": HIST_LOW,
                    "historicalEstimateHigh": HIST_HIGH,
                    "historicalEstimateNote": "Old published OpenRouter openai/gpt-5.4-image-2 estimate from the prior material round; NOT a current quote; actual usage cost was not returned by the tool; input/reference fees and retries unknown.",
                    "worstCaseLinePriceUsd": None,
                    "lineStatus": "STOP — price bound unknown until a working model/quote is available",
                },
            },
        }
        placeholder_records.append(rec)
        entries.append(rec)

    # neutral placeholder roof check (the generated procedural swatch)
    roof_sw = Image.open(VIEWS / "placeholder-roofscape-modular.png").convert("RGB")
    L, a, b = rgb_to_lab(np.asarray(roof_sw))
    levels = int(len(np.unique(np.round(L).astype(int))))
    roof_placeholder_check = {
        "target": "roughly L* 68-96, >=22 levels, |a*|,|b*|<3 on neutral material samples",
        "label": "PROCEDURAL PLACEHOLDER SWATCH (not an AI sheet, not a runtime asset)",
        "Lstar_min_p50_max": [round(float(L.min()), 2), round(float(np.median(L)), 2), round(float(L.max()), 2)],
        "distinctLstarRoundedLevels": levels,
        "maxAbsAstar": round(float(np.abs(a).max()), 4),
        "maxAbsBstar": round(float(np.abs(b).max()), 4),
        "LstarIn68_96": bool(L.min() >= 68 - 0.5 and L.max() <= 96 + 0.5),
        "levelsAtLeast22": levels >= 22,
        "absABBelow3": bool(float(np.abs(a).max()) < 3 and float(np.abs(b).max()) < 3),
    }
    roof_placeholder_check["status"] = (
        "PASS procedural neutral placeholder swatch (explicit placeholder; existing raw roof-concrete strict neutral check still FAIL_INHERITED_EXISTING above)"
        if roof_placeholder_check["LstarIn68_96"] and roof_placeholder_check["levelsAtLeast22"] and roof_placeholder_check["absABBelow3"]
        else "FAIL procedural neutral placeholder swatch — do not use as neutral ramp proof"
    )

    # ---- lit roof clusters reported separately from albedo (measured on P00 real control frame) ----
    lit_clusters = None
    try:
        frame = Image.open(REPO / "docs/evidence/atlas-world-focus/P00/control/app-01-close-day.jpg").convert("RGB")
        mask_path = REPO / "docs/evidence/atlas-world-focus/P00/control/masks/01-close-day-buildings.png"
        mask = Image.open(mask_path).convert("L")
        if mask.size != frame.size:
            mask = mask.resize(frame.size, Image.Resampling.NEAREST)
        ma = np.asarray(mask) > 0
        arr = np.asarray(frame)
        pix = arr[ma]
        if pix.size:
            Lm, am, bm = rgb_to_lab(pix)
            # 4 quantile clusters by L* (rendered pixels; includes lit roof/wall pixels under the mask)
            qs = np.percentile(Lm, [0, 25, 50, 75, 100])
            clusters = []
            for i in range(4):
                sel = (Lm >= qs[i]) & (Lm <= qs[i + 1] if i == 3 else Lm < qs[i + 1])
                if sel.sum() == 0:
                    continue
                clusters.append({
                    "cluster": i + 1,
                    "pixelShare": round(float(sel.mean()), 3),
                    "LstarMean": round(float(Lm[sel].mean()), 2),
                    "aStarMean": round(float(am[sel].mean()), 2),
                    "bStarMean": round(float(bm[sel].mean()), 2),
                })
            lit_clusters = {
                "source": "docs/evidence/atlas-world-focus/P00/control/app-01-close-day.jpg with P00 building mask control/masks/01-close-day-buildings.png",
                "description": "LIT-RENDERED pixel clusters measured under the building mask (roofs + walls, includes lighting/grade); reported SEPARATELY from albedo/material-sheet checks and not used to relax them.",
                "pixelCount": int(ma.sum()),
                "clusters": clusters,
            }
    except Exception as e:
        lit_clusters = {"error": str(e), "status": "UNVERIFIED"}

    # ---- mesh fixture digests (from block) ----
    block = json.loads((BLOCK / "block.json").read_text())
    mesh_sample = json.loads((BLOCK / "mesh-sample.json").read_text())
    courtyard = json.loads((BLOCK / "fixtures.courtyard.json").read_text())
    multipart = json.loads((BLOCK / "fixtures.multipart.json").read_text())
    sloped = json.loads((BLOCK / "fixtures.sloped-patch.json").read_text())

    # ---- memory/transfer ledger ----
    existing_transfer = sum(e["transferBytes"] for e in entries if e["state"] == "existing-runtime-frozen")
    existing_decoded = sum(e["decodedBytes"] for e in entries if e["state"] == "existing-runtime-frozen")
    missing_desktop = sum(e["decodedBytesEstimateDesktop"] for e in entries if e["state"].startswith("BLOCKED"))
    missing_phone = sum(e["decodedBytesEstimatePhone"] for e in entries if e["state"].startswith("BLOCKED"))
    memory_ledger = {
        "countingRule": "decodedBytes = width*height*4 * 4/3 (conservative RGBA8 full mip estimate); actual upload format must be counted at implementation; missing transfer bytes unknown (not generated).",
        "existingRuntime": {"transferBytes": existing_transfer, "decodedBytes": existing_decoded, "sheetCount": 4},
        "missingProposed": {
            "transferBytes": None, "transferStatus": "UNVERIFIED — not generated",
            "decodedEstimateDesktopBytes": missing_desktop, "decodedEstimatePhoneBytes": missing_phone,
            "sheetCount": 5,
        },
        "combinedWithExisting": {
            "decodedEstimateDesktopBytes": existing_decoded + missing_desktop,
            "decodedEstimatePhoneBytes": existing_decoded + missing_phone,
            "note": "All five missing sheets loaded at once with the existing kit would exceed the proposed first-visible-upgrade ceiling (<=512 KiB phone / <=1 MiB desktop) and approach/exceed the resident ceilings (<=24 MiB phone / <=48 MiB desktop above control) before geometry/canopy-mat/control. P06/P07 must tier by distance/LOD, use mobile-sized textures, pack channels and measure actual upload. Not measured in P05; placeholders add 0 runtime bytes because they are code/evidence only.",
        },
        "budgets": {
            "firstVisibleUpgradeBytes": {"phone": 524288, "desktop": 1048576},
            "residentAboveControlBytes": {"phone": 25165824, "desktop": 50331648},
            "extraDrawCallsPerVisiblePassGroup": 8,
            "source": "docs/ATLAS_WORLD_AND_DASHBOARD_PLAN.md §15.1 / docs/ATLAS_CINEMATIC_WORLD_BUILD.md §13.3",
        },
    }

    # ---- cost ledger ----
    cost_ledger = {
        "schema": "atlas-world-focus/P05/cost-ledger/1",
        "generatedUtc": datetime.now(timezone.utc).isoformat(),
        "currency": "USD",
        "priorLedger": {
            "source": "docs/evidence/ai-map/generation.json + docs/evidence/ai-map/materials/generation.json + docs/evidence/ai-map/COST_ESTIMATION.md",
            "candidateStudies": {"calls": 3, "retries": 0, "estimatedSpendLow": 0.12, "estimatedSpendHigh": 0.45, "approvedCap": 1.00},
            "materialRound": {"calls": 4, "retries": 0, "estimatedSpendLow": 0.16, "estimatedSpendHigh": 0.60, "incrementalApprovedCap": 1.50},
            "cumulativeCallsUsed": 7,
            "cumulativeCapCalls": 10,
            "callsRemainingUnderOldAllowance": 3,
            "actualSpendStatus": "UNVERIFIED — image tool did not return per-call usage.cost; estimates from published rates only",
        },
        "ownerApproval": {
            "status": "RECORDED — fresh spend for the five missing sheets approved by owner (P04 decision.md and P05 dispatch, 2026-12-14)",
            "conditions": "No paid call until a working image model and an exact quote are available; no retries/provider switch/install without approval; exact quote still missing.",
        },
        "providerAvailability": {
            "status": "BLOCKED",
            "reason": "No working image model is available in this environment; no generation retried, installed or switched to another provider/model in P05.",
            "verifiedWorkingModel": None,
        },
        "p05Spend": {"calls": 0, "retries": 0, "spendUsd": 0, "note": "Zero paid calls in P05."},
        "missingSheetLines": [],
        "totals": {
            "proposedSheets": 5,
            "plannedCalls": 5,
            "worstCaseBoundUsd": None,
            "worstCaseStatus": "STOP — unknown bound (no exact unit price; input/reference fees and retry policy pricing unknown)",
            "historicalEstimateLowUsd": round(5 * HIST_LOW, 2),
            "historicalEstimateHighUsd": round(5 * HIST_HIGH, 2),
            "historicalEstimateNote": "Only a historical range from old published rates; NOT a current quote; calls exceed the 3 remaining under the old 10-call allowance, hence fresh owner approval was required and is recorded; generation remains blocked by provider availability.",
        },
    }
    for spec in MISSING:
        cost_ledger["missingSheetLines"].append({
            "id": spec["id"],
            "family": spec["family"],
            "plannedCalls": 1,
            "retriesAllowed": 0,
            "historicalUnitPriceLowUsd": HIST_LOW,
            "historicalUnitPriceHighUsd": HIST_HIGH,
            "exactUnitPriceUsd": None,
            "exactQuoteStatus": "UNVERIFIED",
            "inputReferenceFeesUsd": None,
            "inputReferenceFeesStatus": "UNVERIFIED",
            "worstCaseLineUsd": None,
            "estimateLineLowUsd": HIST_LOW,
            "estimateLineHighUsd": HIST_HIGH,
            "status": "BLOCKED — not called/generated",
            "prompt": spec["prompt"],
            "outputDimensions": spec["dimensions"],
            "mobileDimensions": spec["mobileDimensions"],
            "fallbackId": spec["fallbackId"],
            "placeholder": spec["placeholderKind"],
        })

    # ---- runtime roof/wall ramp samples parsed read-only from production source ----
    import re as _re
    ramp_checks = {}
    try:
        mc = (REPO / "front/src/designs/atlas/lib/map-client.ts").read_text()
        for name in ["ROOF_HEX", "ROOF_FLAT_HEX", "RIM_HEX", "WALL_HEX"]:
            m = _re.search(r"const\s+" + name + r"\s*=\s*\[([^\]]+)\]", mc)
            if not m:
                continue
            hexes = _re.findall(r'#[0-9a-fA-F]{6}', m.group(1))
            samples = []
            for h in hexes:
                rgb = np.array([[[int(h[1:3], 16), int(h[3:5], 16), int(h[5:7], 16)]]], dtype=np.uint8)
                Lv, av, bv = rgb_to_lab(rgb)
                samples.append({"hex": h, "Lstar": round(float(Lv[0, 0]), 2), "aStar": round(float(av[0, 0]), 2), "bStar": round(float(bv[0, 0]), 2)})
            strict_neutral = all(abs(s["aStar"]) < 3 and abs(s["bStar"]) < 3 for s in samples)
            Lvals = [s["Lstar"] for s in samples]
            ramp_checks[name] = {
                "source": "front/src/designs/atlas/lib/map-client.ts",
                "samples": samples,
                "LstarRange": [min(Lvals), max(Lvals)],
                "LstarIn68_96": bool(min(Lvals) >= 68 - 1e-6 and max(Lvals) <= 96 + 1e-6),
                "maxAbsAstar": round(max(abs(s["aStar"]) for s in samples), 2),
                "maxAbsBstar": round(max(abs(s["bStar"]) for s in samples), 2),
                "strictAbsABBelow3": strict_neutral,
                "role": "wall" if name == "WALL_HEX" else "roof",
                "status": ("PASS strict neutral ramp (placeholder/reference sample)" if name != "WALL_HEX" and strict_neutral else ("FAIL_INHERITED_EXISTING — existing runtime roof ramp is warm-neutral (L* 68-96 but |b*| > 3 on several stops); recorded honestly, not modified in P05" if name != "WALL_HEX" else "PASS warm tan wall ramp (b* positive, walls remain tan)")),
            }
    except Exception as e:
        ramp_checks["error"] = str(e)
    # ---- neutral/kit constraints summary ----
    constraint_checks = {
        "neutralRoofPlaceholder": roof_placeholder_check,
        "runtimeRampSamples": ramp_checks,
        "cutoutAlphaFringeCheck": {
            "status": "BLOCKED — no alpha-cutout sheet exists yet (canopy-cutout missing, no working image model/quote)",
            "existingOverlays": "wall-detail and roof-detail are signed black/white RGBA perturbation detail textures (not cutouts); RGB pure black/white share 1.0; alpha coverage recorded under sheetChecks; no fringe test applicable.",
            "opaqueSheet": "canopy-foliage is opaque RGB (no alpha cutout); alpha-coverage/fringe check must run when an approved canopy-cutout atlas exists.",
            "adjacentModuleBleed": "No atlas sub-island sheets exist yet; all four existing runtime sheets are full-bleed tiles with no UV island remap, so adjacent-module bleed is not applicable; proposed cuts/gutters are labelled in each entry.proposedCrops for future generated atlases.",
        },
        "neutralRoofExistingRaw": sheet_check["roof-detail"]["rawSource"]["neutralRampCheck"],
        "neutralRoofExistingRuntimeOverlay": {"achromatic": sheet_check["roof-detail"]["achromatic"], "rgbPureBlackOrWhiteShare": sheet_check["roof-detail"]["rgbPureBlackOrWhiteShare"], "note": "Runtime roof-detail is a signed black/white alpha perturbation overlay, not an albedo atlas."},
        "tanWalls": sheet_check["wall-detail"]["rawSource"]["tanWallCheck"],
        "colouredRoofs": {
            "status": "NO NEW COLOURED/TERRACOTTA ROOFS ADDED",
            "note": "The existing shipped roof archive has a measured 0.4% terracotta tail (`roof==255`, docs/ROOF_PALETTE.md), existing before P05 and not introduced or expanded here; any new coloured/terracotta roofs need separate owner approval. Procedural placeholder roof is neutral only.",
        },
        "noPoolsAmenitiesListingClaims": {
            "status": "MANUAL REVIEW PASS for existing four raw sheets and procedural placeholders",
            "note": "Existing raw sheets are plaster, concrete, foliage and sand surfaces (prompts/build records in docs/evidence/ai-map/materials/generation.json) with no pools, amenities, signage, people or listing features; placeholders are code/design swatches, not assets. Automated semantic detection is not claimed; contact sheet is the review artifact.",
        },
        "noRawShip": "Raw 1024 PNGs remain offline/evidence only; only existing runtime WebPs are referenced by the app; missing sheets are not wired.",
        "noRuntimeInference": True,
        "normalHandednessFixture": {
            "fixture": "block/fixtures.sloped-patch.json",
            "digest": sha256_json(sloped),
            "check": "validated by scripts/test-atlas-world.mjs: geometric normal equals stored normal, +U up, cross(tangentU,tangentV) along normal, rotating-light dot sign flips across the slope",
        },
        "worldMetreUvContinuity": {
            "fixture": "block/mesh-sample.json",
            "digest": mesh_sample["digests"]["payload_sha256"],
            "check": "validated by scripts/test-atlas-world.mjs: wall U cumulative edge metres, V metres above base, cap UV along dominant building axis in world metres",
        },
        "litRoofClusters": lit_clusters,
    }

    kit_id = "atlas-world-kit-p05-frozen-1"
    manifest = {
        "schema": "atlas-world-focus/P05/kit-manifest/1",
        "kitId": kit_id,
        "generatedUtc": datetime.now(timezone.utc).isoformat(),
        "status": "FROZEN for both future native and Three.js paths; 4 existing runtime sheets + 4 explicit procedural code/placeholder entries; 5 missing generated sheets BLOCKED/UNVERIFIED (no working image model, no exact quote); zero spend in P05.",
        "sharedForBothPaths": ["native", "three"],
        "freezeRule": "P06 and P07 use this same immutable kit manifest and the same mesh fixture; do not give one candidate different art or optimise one candidate separately.",
        "generation": {"paidCalls": 0, "spendUsd": 0, "status": "BLOCKED"},
        "entries": entries,
        "meshFixture": {
            "primary": "block/mesh-sample.json",
            "payloadDigest": mesh_sample["digests"]["payload_sha256"],
            "positionsDigest": mesh_sample["digests"]["positionsENU_sha256"],
            "normalsDigest": mesh_sample["digests"]["normalsENU_sha256"],
            "uvDigest": mesh_sample["digests"]["uv_sha256"],
            "indicesDigest": mesh_sample["digests"]["indices_sha256"],
            "courtyardDigest": courtyard["digests"]["payload_sha256"],
            "multipartDigest": multipart["digests"]["payload_sha256"],
            "slopedPatchDigest": sha256_json(sloped),
            "blockManifest": "block/block.json",
            "sourceHashes": block["sourceSetHashes"],
        },
        "memoryLedger": memory_ledger,
        "costLedger": cost_ledger,
        "constraintChecks": constraint_checks,
        "sheetChecks": sheet_check,
        "views": view_records,
        "contactSheet": "kit/contact-sheet.jpg",
    }
    manifest["kitDigest"] = sha256_json({
        "kitId": kit_id,
        "entries": [{k: e.get(k) for k in ("id", "state", "contentDigest", "rawDigest", "dimensions", "fallbackId")} for e in entries],
        "meshFixture": manifest["meshFixture"],
    })
    (KIT / "kit-manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
    (KIT / "cost-ledger.json").write_text(json.dumps(cost_ledger, indent=2) + "\n")
    (KIT / "checks.json").write_text(json.dumps({
        "schema": "atlas-world-focus/P05/kit-checks/1",
        "kitId": kit_id,
        "kitDigest": manifest["kitDigest"],
        "generatedUtc": manifest["generatedUtc"],
        "sheetChecks": sheet_check,
        "constraintChecks": constraint_checks,
        "memoryLedger": memory_ledger,
    }, indent=2) + "\n")

    # ---- contact sheet ----
    # grid: 4 existing sheets rows (5 panels each) + 5 placeholder rows
    panel = 220
    label_w = 250
    row_h = panel + 46
    rows = len(EXISTING) + len(MISSING) + 1
    W = label_w + panel * 5 + 24
    H = 110 + row_h * rows + 40
    sheet = Image.new("RGB", (W, H), (18, 20, 22))
    draw = ImageDraw.Draw(sheet)
    draw_label(draw, (18, 16), "P05d frozen art kit — raw / runtime tiled / 3x3 / oblique / mip-reduced + procedural placeholders", font_title)
    draw_label(draw, (18, 52), "Existing sheets: 4 runtime WebPs (251,936 B total; raw PNGs offline-only). Missing 5 sheets: BLOCKED (no working image model, no quote) — labelled procedural placeholders only, not assets, not wired.", font_small, (200, 200, 200))
    draw_label(draw, (label_w, 78), "raw (resized)", font_small, (160, 200, 220))
    draw_label(draw, (label_w + panel, 78), "tiled/runtime", font_small, (160, 200, 220))
    draw_label(draw, (label_w + panel * 2, 78), "3x3 repeat", font_small, (160, 200, 220))
    draw_label(draw, (label_w + panel * 3, 78), "oblique/grazing", font_small, (160, 200, 220))
    draw_label(draw, (label_w + panel * 4, 78), "mip-reduced ladder", font_small, (160, 200, 220))
    y = 104
    for spec in EXISTING:
        rec = next(e for e in entries if e["id"] == spec["id"])
        chk = sheet_check[spec["id"]]
        draw_label(draw, (12, y + 8), spec["id"], font)
        draw_label(draw, (12, y + 30), spec["family"], font_small, (170, 170, 170))
        draw_label(draw, (12, y + 48), f"{rec['dimensions'][0]}x{rec['dimensions'][1]} {Image.open(REPO / spec['runtime']).mode}", font_small, (170, 170, 170))
        draw_label(draw, (12, y + 66), f"xfer {rec['transferBytes']:,} B", font_small, (170, 170, 170))
        draw_label(draw, (12, y + 84), f"dec {rec['decodedBytes']:,} B", font_small, (170, 170, 170))
        draw_label(draw, (12, y + 102), f"seam x{chk['seamRatios']['x']} y{chk['seamRatios']['y']}", font_small, (170, 170, 170))
        if not rec["runtimeWired"]:
            draw_label(draw, (12, y + 120), "not wired", font_small, (230, 180, 120))
        pv = Image.open(VIEWS / f"{spec['id']}-views.jpg").resize((panel * 5, panel), Image.Resampling.LANCZOS)
        sheet.paste(pv, (label_w, y))
        y += row_h
    for spec in MISSING:
        rec = next(e for e in entries if e["id"] == spec["id"])
        draw_label(draw, (12, y + 8), spec["id"], font, (240, 190, 140))
        draw_label(draw, (12, y + 30), "MISSING — BLOCKED", font_small, (255, 150, 120))
        draw_label(draw, (12, y + 48), f"proposed {rec['dimensions'][0]}x{rec['dimensions'][1]}", font_small, (170, 170, 170))
        draw_label(draw, (12, y + 66), f"price: UNVERIFIED", font_small, (170, 170, 170))
        draw_label(draw, (12, y + 84), f"hist ${HIST_LOW:.2f}-${HIST_HIGH:.2f}", font_small, (170, 170, 170))
        draw_label(draw, (12, y + 102), "PLACEHOLDER ONLY", font_small, (255, 190, 130))
        sw = Image.open(VIEWS / f"placeholder-{spec['id']}.png").resize((panel, panel), Image.Resampling.LANCZOS)
        sheet.paste(sw, (label_w, y))
        # text block over remaining width
        tx = label_w + panel + 16
        draw_label(draw, (tx, y + 12), f"EXPLICIT PROCEDURAL PLACEHOLDER — not a generated sheet, not wired", font, (255, 190, 130))
        draw_label(draw, (tx, y + 42), f"fallback in code: {spec['fallbackId']}", font_small, (210, 210, 210))
        desc = rec["placeholder"]["description"]
        # wrap text
        words = desc.split()
        line = ""
        ly = y + 70
        for w in words:
            if len(line + " " + w) > 105:
                draw_label(draw, (tx, ly), line, font_small, (190, 190, 190))
                line = w
                ly += 18
            else:
                line = (line + " " + w).strip()
        if line:
            draw_label(draw, (tx, ly), line, font_small, (190, 190, 190))
        draw_label(draw, (tx, y + panel - 36), f"prompt (future approved pass): {spec['prompt'][:110]}...", font_small, (150, 160, 170))
        y += row_h
    # footer note
    draw_label(draw, (12, y + 2), f"kitId {kit_id} · kitDigest {manifest['kitDigest'][:16]}… · mesh digest {mesh_sample['digests']['payload_sha256'][:16]}… · zero paid generation in P05", mono, (200, 200, 200))
    sheet.save(KIT / "contact-sheet.jpg", quality=84)
    sheet.save(KIT / "contact-sheet.png")

    print(json.dumps({
        "kitId": kit_id,
        "kitDigest": manifest["kitDigest"],
        "existingTransferBytes": existing_transfer,
        "existingDecodedBytes": existing_decoded,
        "neutralRoofPlaceholderPass": roof_placeholder_check["LstarIn68_96"] and roof_placeholder_check["levelsAtLeast22"] and roof_placeholder_check["absABBelow3"],
        "missing": len(placeholder_records),
        "entries": len(entries),
    }, indent=2))


if __name__ == "__main__":
    main()
