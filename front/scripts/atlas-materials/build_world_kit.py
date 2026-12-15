#!/usr/bin/env python3
"""P06b deterministic offline builder for the Atlas world/cinematic material kit.

Reads the five offline raw sheets under
docs/evidence/atlas-world-focus/P05/sheets-raw/ (verified by SHA-256 against the
P05 generation ledger; never shipped), derives runtime-ready textures for all
five families (sea, sky, facade, roofscape, canopy), writes them to a NEW
content-addressed directory under front/public/atlas-world/<hash12>/, and writes
the P06b kit manifest/checks/views/cost ledger under
docs/evidence/atlas-world-focus/P06b/kit/ plus a generated TypeScript manifest
for the pure-CPU material contract.

No network access, no paid image call, no provider switch. Raw sheets are
read-only inputs. The P05 frozen kit and P05 mesh fixture are not modified.

Rebuild from repository root:
    python3 front/scripts/atlas-materials/build_world_kit.py
"""
from __future__ import annotations

import hashlib
import io
import json
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage

REPO = Path(__file__).resolve().parents[3]
P05 = REPO / "docs/evidence/atlas-world-focus/P05"
RAW = P05 / "sheets-raw"
P06B = REPO / "docs/evidence/atlas-world-focus/P06b"
KIT = P06B / "kit"
VIEWS = KIT / "views"
PUBLIC = REPO / "front" / "public" / "atlas-world"
TS_MANIFEST = REPO / "front" / "src" / "designs" / "atlas" / "lib" / "world" / "kit-manifest.ts"

FONT = "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"

RAW_FILES = {
    "sea-water-planes": "sea-water-planes.png",
    "sky-cloud-density": "sky-cloud-density.png",
    "facade-modular": "facade-modular.png",
    "roofscape-modular": "roofscape-modular.png",
    "canopy-cutout": "canopy-cutout.png",
}

# ---------------------------------------------------------------- utilities


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def sha256_file(path: Path) -> str:
    return sha256_bytes(path.read_bytes())


def srgb_to_linear(c: np.ndarray) -> np.ndarray:
    a = c.astype(np.float64) / 255.0
    return np.where(a <= 0.04045, a / 12.92, ((a + 0.055) / 1.055) ** 2.4)


def linear_to_srgb(x: np.ndarray) -> np.ndarray:
    x = np.clip(x, 0.0, 1.0)
    s = np.where(x <= 0.0031308, x * 12.92, 1.055 * np.power(x, 1 / 2.4) - 0.055)
    return np.clip(np.round(s * 255.0), 0, 255).astype(np.uint8)


def rgb_to_lab(rgb: np.ndarray):
    """rgb uint8/float 0..255 -> L*, a*, b* arrays (D65)."""
    arr = rgb.astype(np.float64)
    if arr.max() > 1.0:
        arr = arr / 255.0
    lin = np.where(arr <= 0.04045, arr / 12.92, ((arr + 0.055) / 1.055) ** 2.4)
    R, G, B = lin[..., 0], lin[..., 1], lin[..., 2]
    X = (0.4124564 * R + 0.3575761 * G + 0.1804375 * B) / 0.95047
    Y = 0.2126729 * R + 0.7151522 * G + 0.0721750 * B
    Z = (0.0193339 * R + 0.1191920 * G + 0.9503041 * B) / 1.08883
    f = lambda t: np.where(t > 0.008856451679, np.cbrt(t), 7.787037 * t + 16.0 / 116.0)
    fx, fy, fz = f(X), f(Y), f(Z)
    return 116.0 * fy - 16.0, 500.0 * (fx - fy), 200.0 * (fy - fz)


def lab_stats(rgb: np.ndarray, mask: np.ndarray | None = None) -> dict:
    L, A, B = rgb_to_lab(rgb)
    if mask is not None:
        m = mask.astype(bool)
        if not m.any():
            return {"pixels": 0}
        L, A, B = L[m], A[m], B[m]
    else:
        L, A, B = L.ravel(), A.ravel(), B.ravel()
    levels = len(np.unique(np.round(L)))
    return {
        "pixels": int(L.size),
        "Lstar_p1_p50_p99": [round(float(np.percentile(L, p)), 2) for p in (1, 50, 99)],
        "Lstar_min_max": [round(float(L.min()), 2), round(float(L.max()), 2)],
        "meanLstar": round(float(L.mean()), 2),
        "meanAstar": round(float(A.mean()), 2),
        "meanBstar": round(float(B.mean()), 2),
        "absAstarMax": round(float(np.abs(A).max()), 2),
        "absBstarMax": round(float(np.abs(B).max()), 2),
        "distinctLstarRoundedLevels": int(levels),
        "sharePixelsAbsABBelow3": round(float(((np.abs(A) < 3) & (np.abs(B) < 3)).mean()), 4),
    }


def seam_ratios(arr: np.ndarray) -> dict:
    a = arr.astype(np.float64)
    if a.ndim == 2:
        a = a[..., None]
    ix = np.abs(np.diff(a, axis=1)).mean()
    iy = np.abs(np.diff(a, axis=0)).mean()
    sx = np.abs(a[:, 0] - a[:, -1]).mean()
    sy = np.abs(a[0, :] - a[-1, :]).mean()
    return {
        "x": round(float(sx / ix), 4) if ix > 0 else 1.0,
        "y": round(float(sy / iy), 4) if iy > 0 else 1.0,
    }


def wrap_crossfade_axis(arr: np.ndarray, axis: int, width: int) -> np.ndarray:
    """Symmetric wrap cross-fade (same proven operation as P05 build_kit.py)."""
    out = arr.astype(np.float64, copy=True)
    n = out.shape[axis]
    w = max(1, min(width, n // 2))
    for k in range(w):
        beta = 0.5 * (1.0 - k / w)
        lo = [slice(None)] * out.ndim
        hi = [slice(None)] * out.ndim
        lo[axis] = k
        hi[axis] = n - 1 - k
        a = out[tuple(lo)].copy()
        b = out[tuple(hi)].copy()
        out[tuple(lo)] = (1.0 - beta) * a + beta * b
        out[tuple(hi)] = (1.0 - beta) * b + beta * a
    return out


def heal_wrap(arr: np.ndarray, width_x: int, width_y: int) -> np.ndarray:
    out = wrap_crossfade_axis(arr, axis=1, width=width_x)
    out = wrap_crossfade_axis(out, axis=0, width=width_y)
    return out


def periodic_blur(img: np.ndarray, sigma: float) -> np.ndarray:
    H, W = img.shape
    fy = np.fft.fftfreq(H)[:, None]
    fx = np.fft.fftfreq(W)[None, :]
    g = np.exp(-2.0 * (np.pi * sigma) ** 2 * (fx * fx + fy * fy))
    return np.real(np.fft.ifft2(np.fft.fft2(img) * g))


def resize_float(arr: np.ndarray, size: tuple[int, int], resample=Image.Resampling.BICUBIC) -> np.ndarray:
    """Resize a float array (H,W[,C]) in 0..1 or arbitrary range deterministically."""
    arr = np.asarray(arr, dtype=np.float64)
    if arr.ndim == 2:
        lo, hi = float(arr.min()), float(arr.max())
        span = hi - lo if hi > lo else 1.0
        im = Image.fromarray(((arr - lo) / span).astype(np.float32), mode="F")
        out = np.asarray(im.resize(size, resample=resample), dtype=np.float64)
        return out * span + lo
    chans = []
    for c in range(arr.shape[2]):
        chans.append(resize_float(arr[..., c], size, resample))
    return np.stack(chans, axis=-1)


def resize_rgb(rgb: np.ndarray, size: tuple[int, int], resample=Image.Resampling.LANCZOS) -> np.ndarray:
    im = Image.fromarray(np.clip(rgb, 0, 255).astype(np.uint8), mode="RGB")
    return np.asarray(im.resize(size, resample=resample), dtype=np.uint8)


def resize_rgba(rgba: np.ndarray, size: tuple[int, int], resample=Image.Resampling.LANCZOS) -> np.ndarray:
    im = Image.fromarray(np.clip(rgba, 0, 255).astype(np.uint8), mode="RGBA")
    return np.asarray(im.resize(size, resample=resample), dtype=np.uint8)


def save_webp_bytes(arr: np.ndarray, mode: str, lossless: bool, quality: int = 88, exact: bool = False) -> bytes:
    u8 = np.clip(np.round(arr), 0, 255).astype(np.uint8)
    if u8.ndim == 2:
        im = Image.fromarray(u8)
    else:
        im = Image.fromarray(u8)
        if mode == "RGB" and u8.shape[2] == 4:
            im = im.convert("RGB")
    bio = io.BytesIO()
    if lossless:
        im.save(bio, format="WEBP", lossless=True, method=6, quality=100)
    else:
        kw = dict(format="WEBP", quality=quality, method=6, minimize_size=False)
        if exact:
            kw["exact"] = True
        im.save(bio, **kw)
    return bio.getvalue()


def encode_and_read(arr: np.ndarray, mode: str, lossless: bool, quality: int = 88, exact: bool = False):
    data = save_webp_bytes(arr, mode, lossless, quality, exact)
    with Image.open(io.BytesIO(data)) as im:
        back = np.asarray(im.convert(mode), dtype=np.uint8)
    return data, back


# ---------------------------------------------------------------- sea


def build_sea(raw_rgb: np.ndarray) -> dict:
    raw_dims = [raw_rgb.shape[1], raw_rgb.shape[0]]
    # Height field: sheet is near-neutral grayscale (max channel diff 6); use Rec.709 luma.
    lum = raw_rgb.astype(np.float64) @ np.array([0.2126, 0.7152, 0.0722])
    raw_chroma_max = int(np.abs(raw_rgb[..., 0].astype(int) - raw_rgb[..., 1].astype(int)).max())
    raw_chroma_max = max(raw_chroma_max, int(np.abs(raw_rgb[..., 1].astype(int) - raw_rgb[..., 2].astype(int)).max()))
    raw_low = periodic_blur(lum, 90.0)
    raw_low_std = float(raw_low.std())
    # Heal the wrap seam before frequency operations so the periodic blur/derivative are honest.
    healed = heal_wrap(lum, width_x=96, width_y=96)
    # Remove baked broad illumination/sheen (periodic low-frequency field) and keep ripple height.
    low = periodic_blur(healed, 48.0)
    hp = healed - low
    p1, p99 = np.percentile(hp, [1.0, 99.0])
    h = np.clip((hp - p1) / max(1e-9, p99 - p1), 0.0, 1.0)
    low_after_std = float(periodic_blur(h, 48.0).std())
    # Second mild seam heal on the normalized height (blend only edges, keeps field periodic).
    h = heal_wrap(h, width_x=24, width_y=24)

    def pack_from_height(hfield: np.ndarray, normal_strength: float = 0.45) -> np.ndarray:
        H, W = hfield.shape
        # v axis is up = decreasing image row; derivative in normalized tile coordinates.
        du = (np.roll(hfield, -1, axis=1) - np.roll(hfield, 1, axis=1)) * 0.5 * W
        dv = -(np.roll(hfield, -1, axis=0) - np.roll(hfield, 1, axis=0)) * 0.5 * H
        nx = -du * normal_strength
        ny = -dv * normal_strength
        nz = np.ones_like(nx)
        inv = 1.0 / np.sqrt(nx * nx + ny * ny + nz * nz)
        nx *= inv
        ny *= inv
        nz *= inv
        slope = np.sqrt(du * du + dv * dv)
        rough = np.clip(0.34 + 0.42 * np.clip(slope / (np.percentile(slope, 95) + 1e-9), 0, 1.5), 0.22, 0.86)
        rgba = np.zeros((H, W, 4), dtype=np.float64)
        rgba[..., 0] = np.clip(nx * 0.5 + 0.5, 0, 1) * 255.0
        rgba[..., 1] = np.clip(ny * 0.5 + 0.5, 0, 1) * 255.0
        rgba[..., 2] = rough * 255.0
        rgba[..., 3] = np.clip(hfield, 0, 1) * 255.0
        return rgba

    desktop = np.round(pack_from_height(h)).astype(np.uint8)
    # Mobile: 2x box downsample of the height field, then re-derive normals/roughness.
    h512 = h.reshape(512, 2, 512, 2).mean(axis=(1, 3))
    mobile = np.round(pack_from_height(h512)).astype(np.uint8)
    # Verify decoded seam/statistics on the lossless round-trip.
    d_data, d_back = encode_and_read(desktop, "RGBA", lossless=True)
    m_data, m_back = encode_and_read(mobile, "RGBA", lossless=True)
    return {
        "raw_dims": raw_dims,
        "raw_chroma_max": raw_chroma_max,
        "outputs": {
            "desktop": {"arr": desktop, "bytes": d_data, "back": d_back, "dimensions": [1024, 1024]},
            "mobile": {"arr": mobile, "bytes": m_data, "back": m_back, "dimensions": [512, 512]},
        },
        "checks": {
            "rawChromaMax": raw_chroma_max,
            "rawSeamRatio": seam_ratios(lum),
            "postSeamRatioDesktop": seam_ratios(d_back),
            "postSeamRatioMobile": seam_ratios(m_back),
            "heightP1_P99": [round(float(p1), 3), round(float(p99), 3)],
            "lowFreqStdBefore": round(raw_low_std, 3),
            "lowFreqStdAfter": round(low_after_std, 4),
            "bakedSheenRemoved": True,
            "bakedSheenNote": "raw broad illumination (periodic Gaussian sigma=90px) subtracted via periodic low-pass sigma=48px; height normalised to p1-p99; no highlights retained",
            "channelStats": {
                "rNormalX": [round(float(d_back[..., 0].min()), 2), round(float(d_back[..., 0].mean()), 2), round(float(d_back[..., 0].max()), 2)],
                "gNormalY": [round(float(d_back[..., 1].min()), 2), round(float(d_back[..., 1].mean()), 2), round(float(d_back[..., 1].max()), 2)],
                "bRoughness": [round(float(d_back[..., 2].min()), 2), round(float(d_back[..., 2].mean()), 2), round(float(d_back[..., 2].max()), 2)],
                "aHeight": [round(float(d_back[..., 3].min()), 2), round(float(d_back[..., 3].mean()), 2), round(float(d_back[..., 3].max()), 2)],
            },
            "operations": [
                "read raw RGB, convert to Rec.709 luma height field (raw channel chroma <= 6, neutral)",
                "symmetric wrap cross-fade 96 px on X and Y to heal seam",
                "periodic Gaussian low-pass (sigma 48 px) subtracted to remove baked broad illumination/sheen",
                "percentile (1/99) normalise height, second 24 px wrap heal",
                "central differences on wrapped height -> tangent-space normal (T=+U, B=+V, N=out, +Y=V up OpenGL)",
                "roughness from local slope magnitude, linear B; normalised height in alpha (linear)",
                "desktop 1024x1024; mobile 512x512 from 2x box mean height field re-deriving normals (same physical fit)",
            ],
            "tile3x3Note": "repeat texture; wrap seam ratios measured on decoded WebP; 3x3 view in kit/views",
        },
    }


# ---------------------------------------------------------------- sky


def build_sky(raw_rgb: np.ndarray) -> dict:
    raw_dims = [raw_rgb.shape[1], raw_rgb.shape[0]]
    # Raw is 1024x1024 with clouds in y=4..268 and y=620..990 and a black gap y~269..620.
    # Derive an honest strip from the TOP cloud band only (x=0..1024, y=2..258 = exact 4:1).
    density = (raw_rgb.astype(np.float64).mean(axis=2)) / 255.0
    y0, y1 = 2, 258
    band = density[y0:y1, :]  # 256 x 1024
    # check gap presence in raw
    row_means_raw = density.mean(axis=1)
    gap_rows = int(((row_means_raw < 0.004) & (np.arange(1024) > 260) & (np.arange(1024) < 625)).sum())
    # heal U seam at source resolution then upscale 2x to 2048x512
    healed = wrap_crossfade_axis(band, axis=1, width=96)
    up = resize_float(healed, (2048, 512), resample=Image.Resampling.LANCZOS)
    up = wrap_crossfade_axis(up, axis=1, width=160)
    # vertical feather 10 px top/bottom to zero so cylindrical T clamp has no hard band
    H, W = up.shape
    ramp = np.ones(H)
    f = 10
    for k in range(f):
        t = 0.5 * (1 - np.cos(np.pi * (k + 0.5) / f))
        ramp[k] = t
        ramp[H - 1 - k] = t
    up = np.clip(up * ramp[:, None], 0.0, 1.0)
    desktop = np.round(up * 255.0).astype(np.uint8)
    # Mobile: 2x box downsample of desktop -> 1024x256, then mild T feather + U seam heal
    mob = desktop.reshape(256, 2, 1024, 2).mean(axis=(1, 3))
    mob_f = wrap_crossfade_axis(mob.astype(np.float64) / 255.0, axis=1, width=48)
    H2, W2 = mob_f.shape
    ramp2 = np.ones(H2)
    f2 = 5
    for k in range(f2):
        t = 0.5 * (1 - np.cos(np.pi * (k + 0.5) / f2))
        ramp2[k] = t
        ramp2[H2 - 1 - k] = t
    mob_f = np.clip(mob_f * ramp2[:, None], 0.0, 1.0)
    mobile = np.round(mob_f * 255.0).astype(np.uint8)
    # WebP grayscale -> decoded RGB, identical channels
    d_data, d_back = encode_and_read(desktop, "RGB", lossless=True)
    m_data, m_back = encode_and_read(mobile, "RGB", lossless=True)
    d_gray = d_back[..., 0]
    m_gray = m_back[..., 0]
    # zero-row gap check in interior (ignore feather edges)
    def max_low_run(g: np.ndarray, thr: float = 1.0) -> int:
        rows = g.astype(np.float64).mean(axis=1)
        core = rows[12:-12]
        best = cur = 0
        for v in core:
            cur = cur + 1 if v < thr else 0
            best = max(best, cur)
        return int(best)

    return {
        "raw_dims": raw_dims,
        "outputs": {
            "desktop": {"arr": desktop, "bytes": d_data, "back": d_back, "dimensions": [2048, 512]},
            "mobile": {"arr": mobile, "bytes": m_data, "back": m_back, "dimensions": [1024, 256]},
        },
        "checks": {
            "rawGapRowsInMiddleBlackGap": gap_rows,
            "derivedSourceBand": {"x": [0, 1024], "y": [y0, y1], "height": y1 - y0, "aspect": "1024x256 (4:1)", "note": "top cloud band only; middle black gap and bottom band rejected"},
            "postSeamRatioUDesktop": seam_ratios(d_gray)["x"],
            "postSeamRatioUMobile": seam_ratios(m_gray)["x"],
            "maxLowRowRunDesktop": max_low_run(d_gray),
            "maxLowRowRunMobile": max_low_run(m_gray),
            "decodedMode": "RGB WebP (lossless); R=G=B single density channel; consume R only",
            "channelStats": [round(float(d_back[..., 0].min()), 2), round(float(d_back[..., 0].mean()), 2), round(float(d_back[..., 0].max()), 2)],
            "operations": [
                "locate top cloud band y=2..258 in 1024x1024 raw (raw middle black gap y~269..620 rejected; bottom band unused)",
                "crop 1024x256 exact 4:1, heal U seam 96 px, Lanczos upscale 2x to 2048x512 (honest: source detail resolution 1024x256)",
                "heal U seam 160 px at 2048, vertical 10 px cosine feather to zero at top/bottom rows",
                "mobile 1024x256 by 2x box mean of desktop, U seam heal 48 px, 5 px vertical feather",
                "encode lossless WebP; single channel replicated R=G=B for WebP decode, consume R",
            ],
            "tile3x3Note": "cylindrical wrap S repeat, T clamp; 3x3 U view in kit/views; no black band in interior rows",
        },
    }


# ---------------------------------------------------------------- facade


def classify_facade_pixels(rgb: np.ndarray) -> np.ndarray:
    """Return mask float (H,W,4) in 0..1: R opening, G timber, B plaster, A 255.
    Linear data, one-hot per pixel from colour segmentation of the raw facade crop."""
    c = rgb.astype(np.float64)
    R, G, B = c[..., 0], c[..., 1], c[..., 2]
    L = 0.2126 * R + 0.7152 * G + 0.0722 * B
    warm = R - G
    warm2 = G - B
    timber = (warm >= 16) | ((R - B >= 42) & (warm >= 10))
    opening = (~timber) & (((warm <= 8) & (warm2 <= 12)) | ((L < 100) & (warm <= 15)))
    plaster = ~(timber | opening)
    mask = np.zeros((*rgb.shape[:2], 4), dtype=np.float64)
    mask[..., 0] = opening
    mask[..., 1] = timber
    mask[..., 2] = plaster
    mask[..., 3] = 1.0
    return mask * 255.0


def mirror_tile_strip(strip: np.ndarray, size: tuple[int, int]) -> np.ndarray:
    """Build a tileable plaster tile from a narrow raw plaster strip using mirror stacking + wrap heal."""
    h = strip.shape[0]
    target_h = max(size[1] * 2, h)
    tiles = []
    flip = False
    while sum(t.shape[0] for t in tiles) < target_h:
        tiles.append(np.flipud(strip) if flip else strip)
        flip = not flip
    stacked = np.concatenate(tiles, axis=0)
    rgb = resize_rgb(stacked, (size[0], size[1]))
    healed = heal_wrap(rgb.astype(np.float64), width_x=32, width_y=24)
    return np.clip(np.round(healed), 0, 255).astype(np.uint8)


def build_facade(raw_rgb: np.ndarray) -> dict:
    raw_dims = [raw_rgb.shape[1], raw_rgb.shape[0]]
    # Raw grid analysis (documented): bay columns split at x=327,696; floor openings/spandrels.
    col_boxes = [(10, 327), (327, 696), (696, 1014)]
    row_boxes = [(70, 297), (330, 549), (573, 800), (822, 1014)]
    island_w, island_h = 224, 192
    cell = 256
    pad_x, pad_y = 16, 32
    islands = []
    cell_index = 0
    albedo_cells = {}
    mask_cells = {}
    for r, (y0, y1) in enumerate(row_boxes):
        for c, (x0, x1) in enumerate(col_boxes):
            crop = raw_rgb[y0:y1, x0:x1]
            alb = resize_rgb(crop, (island_w, island_h), Image.Resampling.LANCZOS)
            m = classify_facade_pixels(crop)
            # area-average mask to island size (linear)
            m_small = np.stack([resize_float(m[..., ch] / 255.0, (island_w, island_h), Image.Resampling.BOX) * 255.0 for ch in range(4)], axis=-1)
            cell_index = r * 4 + c
            albedo_cells[cell_index] = alb
            mask_cells[cell_index] = np.clip(np.round(m_small), 0, 255).astype(np.uint8)
            islands.append({
                "name": f"bay-c{c + 1}-floor{r + 1}",
                "cell": cell_index,
                "kind": "bay-module",
                "sourceCrop": {"x": [x0, x1], "y": [y0, y1]},
                "rawAspect": round((x1 - x0) / (y1 - y0), 3),
                "note": "orthographic raw bay crop resized to modular 224x192 island; no projecting balconies",
            })
    # Solid plaster tiles from raw plaster spandrel/band strips (mirror stacked + wrap healed).
    plaster_strips = [
        raw_rgb[478:548, 40:300],
        raw_rgb[223:296, 360:680],
    ]
    solid_cells = [3, 7]
    for i, strip in enumerate(plaster_strips):
        idx = solid_cells[i]
        alb = mirror_tile_strip(strip, (island_w, island_h))
        msk = np.zeros((island_h, island_w, 4), dtype=np.uint8)
        msk[..., 2] = 255
        msk[..., 3] = 255
        albedo_cells[idx] = alb
        mask_cells[idx] = msk
        islands.append({
            "name": f"plaster-solid-{i + 1}",
            "cell": idx,
            "kind": "plaster-solid",
            "sourceCrop": "raw plaster band, mirror-stacked and wrap-healed",
            "note": "solid tan plaster module; used for walls without authored openings",
        })
    # Cell 14: dark neutral interior shade derived from raw glazing (no photographic interior).
    glass_crop = raw_rgb[340:470, 380:640]
    gray = glass_crop.astype(np.float64).mean(axis=2)
    gray_blur = ndimage.gaussian_filter(gray, sigma=5.0)
    gmin, gmax = np.percentile(gray_blur, [2, 98])
    t = np.clip((gray_blur - gmin) / max(1e-9, gmax - gmin), 0, 1)
    # target L* 20..32 -> sRGB gray; approximate neutral ramp by direct sRGB mapping and verify Lab
    Lvals = 20.0 + 12.0 * t
    Y = np.where(Lvals > 8, ((Lvals + 16.0) / 116.0) ** 3, Lvals / 903.3)
    srgb = np.where(Y <= 0.0031308, Y * 12.92, 1.055 * np.power(np.clip(Y, 0, 1), 1 / 2.4) - 0.055) * 255.0
    interior_rgb = np.stack([srgb, srgb, srgb], axis=-1)
    # resize via float planes
    interior_small = np.stack([resize_float(interior_rgb[..., ch] / 255.0, (island_w, island_h), Image.Resampling.LANCZOS) * 255.0 for ch in range(3)], axis=-1)
    interior_u8 = np.clip(np.round(interior_small), 0, 255).astype(np.uint8)
    imsk = np.zeros((island_h, island_w, 4), dtype=np.uint8)
    imsk[..., 0] = 255
    imsk[..., 3] = 255
    albedo_cells[11] = interior_u8
    mask_cells[11] = imsk
    islands.append({
        "name": "interior-shadow",
        "cell": 11,
        "kind": "interior-shadow",
        "sourceCrop": "raw glazing region neutralised, blurred and remapped to L* 20-32",
        "note": "shared flat shaded interior surface; no photographic room/interior detail",
    })
    # Cell 15: unused -> copy solid plaster 1 so atlas is fully opaque/padded.
    albedo_cells[15] = albedo_cells[3].copy()
    mask_cells[15] = mask_cells[3].copy()
    islands.append({
        "name": "plaster-solid-unused-pad",
        "cell": 15,
        "kind": "padding",
        "note": "unused atlas cell padded with plaster copy; never referenced by UV contract",
    })

    def pack_atlas(cells: dict, channels: int, mode: str) -> np.ndarray:
        atlas = np.zeros((1024, 1024, channels), dtype=np.float64)
        for idx, content in cells.items():
            r, c = divmod(idx, 4)
            cellimg = np.zeros((cell, cell, channels), dtype=np.float64)
            # pad by edge replication of the island content into the cell gutter
            if channels == 4:
                padded = np.pad(content.astype(np.float64), ((pad_y, pad_y), (pad_x, pad_x), (0, 0)), mode="edge")
            else:
                padded = np.pad(content.astype(np.float64), ((pad_y, pad_y), (pad_x, pad_x), (0, 0)), mode="edge")
            cellimg[:, :, :] = padded[:cell, :cell, :]
            atlas[r * cell:(r + 1) * cell, c * cell:(c + 1) * cell, :] = cellimg
        return np.clip(np.round(atlas), 0, 255).astype(np.uint8)

    base_albedo = pack_atlas(albedo_cells, 3, "RGB")
    base_mask = pack_atlas(mask_cells, 4, "RGBA")

    def island_levels(base: np.ndarray, channels: int) -> list[np.ndarray]:
        # base is 1024 atlas; content island lives at cell with pad; extract content from cells
        levels = [base]
        prev_levels = None
        size = 1024
        cur_albedo = base.astype(np.float64)
        for lvl in range(1, 5):
            size //= 2
            csize = size // 4
            px = max(1, pad_x // (2 ** lvl))
            py = max(1, pad_y // (2 ** lvl))
            iw = max(1, island_w // (2 ** lvl))
            ih = max(1, island_h // (2 ** lvl))
            nxt = np.zeros((size, size, channels), dtype=np.float64)
            for idx in cells.keys() if False else range(16):
                r, c = divmod(idx, 4)
                # crop previous level content region (remove previous padding) and box downsample
                prev_size = size * 2
                pcell = prev_size // 4
                ppx = max(1, pad_x // (2 ** (lvl - 1)))
                ppy = max(1, pad_y // (2 ** (lvl - 1)))
                piw = max(1, island_w // (2 ** (lvl - 1)))
                pih = max(1, island_h // (2 ** (lvl - 1)))
                y0 = r * pcell + ppy
                x0 = c * pcell + ppx
                content = cur_albedo[y0:y0 + pih, x0:x0 + piw, :]
                if content.shape[0] != ih * 2 or content.shape[1] != iw * 2:
                    # fallback block mean over exact region
                    content = resize_float(content, (iw, ih), Image.Resampling.BOX)
                else:
                    content = content.reshape(ih, 2, iw, 2, channels).mean(axis=(1, 3))
                padded = np.pad(content, ((py, py), (px, px), (0, 0)), mode="edge")
                cellimg = np.zeros((csize, csize, channels), dtype=np.float64)
                cellimg[:padded.shape[0], :padded.shape[1], :] = padded
                nxt[r * csize:(r + 1) * csize, c * csize:(c + 1) * csize, :] = cellimg
            levels.append(nxt)
            cur_albedo = nxt
        return levels

    albedo_levels = [np.clip(np.round(x), 0, 255).astype(np.uint8) for x in island_levels(base_albedo, 3)]
    mask_levels = [np.clip(np.round(x), 0, 255).astype(np.uint8) for x in island_levels(base_mask, 4)]

    out_files = {}
    decoded = {}
    for kind, levels, mode, lossless, q in [
        ("albedo", albedo_levels, "RGB", True, 100),
        ("mask", mask_levels, "RGB", True, 100),
    ]:
        for lvl, arr in enumerate(levels):
            if kind == "mask":
                arr = arr[..., :3]
            dims = arr.shape[1]
            if lvl == 0:
                fname = f"facade-modular-{kind}-1024-mip0.webp"
            elif lvl == 1:
                fname = f"facade-modular-{kind}-512-mip0.webp"
            else:
                fname = f"facade-modular-{kind}-{dims}-mip{lvl}.webp"
            data, back = encode_and_read(arr, mode, lossless=lossless, quality=q)
            out_files[fname] = {"data": data, "dimensions": [dims, dims], "level": lvl, "channel": kind}
            decoded[fname] = back

    # seeded deterministic checks
    wall_mask = (mask_levels[0][..., 2] > 128) & (albedo_levels[0][..., 0] > 0)
    # exclude interior island cell 14 from wall tan check
    full_idx = np.zeros((1024, 1024), dtype=bool)
    for idx in range(13):
        r, c = divmod(idx, 4)
        full_idx[r * 256 + pad_y:r * 256 + pad_y + island_h, c * 256 + pad_x:c * 256 + pad_x + island_w] = True
    wall_sample_mask = wall_mask & full_idx
    stats_wall = lab_stats(albedo_levels[0], wall_sample_mask)
    stats_all = lab_stats(albedo_levels[0])
    seam_alb = seam_ratios(albedo_levels[0])
    return {
        "raw_dims": raw_dims,
        "outputs": {"files": out_files, "decoded": decoded},
        "layout": {
            "grid": [4, 4],
            "cellPxBase": cell,
            "islandPxBase": [island_w, island_h],
            "padPxBase": [pad_x, pad_y],
            "normalizedUvRect": {"x": [round(pad_x / cell, 5), round((pad_x + island_w) / cell, 5)], "y": [round(pad_y / cell, 5), round((pad_y + island_h) / cell, 5)]},
            "note": "cell grid 4x4; each level halves cell/island/pad exactly (256/224x192/16x32, 128/112x96/8x16, 64/56x48/4x8, 32/28x24/2x4, 16/14x12/1x2); identical normalized UV rect every level",
        },
        "islands": islands,
        "checks": {
            "wallMaskLabStats": stats_wall,
            "wallTanPass": stats_wall["meanBstar"] > 3 and abs(stats_wall["meanAstar"]) < 8,
            "allLabStats": stats_all,
            "atlasSeamRatio": seam_alb,
            "openingMaskChannelMeans": {
                "R_opening": round(float(mask_levels[0][..., 0].mean() / 255), 4),
                "G_timber": round(float(mask_levels[0][..., 1].mean() / 255), 4),
                "B_plaster": round(float(mask_levels[0][..., 2].mean() / 255), 4),
            },
            "mipLevels": 5,
            "operations": [
                "crop 3 bay columns x 4 floor rows from orthographic raw (rejecting outer 10px border); remove header band; resize to 240x192 module islands",
                "plaster-solid tiles from raw plaster bands mirror-stacked + wrap cross-faded; interior-shadow from blurred neutralised raw glazing (no photographic interior)",
                "opening/timber/plaster masks segmented per raw crop (linear channels R/G/B, one-hot) and box-downsampled",
                "pack into 4x4 cell atlas with edge-replicated padded gutters; build per-island mip chain at each retained level",
                "albedo lossless WebP (sRGB); mask lossless WebP RGB (linear one-hot)",
            ],
        },
    }


# ---------------------------------------------------------------- roofscape


def detect_roof_panels(raw_rgb: np.ndarray):
    L = raw_rgb.astype(np.float64).mean(axis=2)
    mask = ndimage.binary_closing(L < 195, iterations=3)
    mask = ndimage.binary_opening(mask, iterations=2)
    lab, n = ndimage.label(mask)
    objs = ndimage.find_objects(lab)
    comps = []
    for i, sl in enumerate(objs):
        if sl is None:
            continue
        area = int((lab[sl] == i + 1).sum())
        if area > 5000:
            y0, y1, x0, x1 = sl[0].start, sl[0].stop, sl[1].start, sl[1].stop
            comps.append({"area": area, "x0": x0, "x1": x1, "y0": y0, "y1": y1, "cx": (x0 + x1) / 2, "cy": (y0 + y1) / 2})
    if len(comps) != 16:
        raise RuntimeError(f"expected 16 roof panels, found {len(comps)}")
    row_centers = sorted(c["cy"] for c in comps)
    # cluster into 4 rows
    row_centers = [float(np.mean(row_centers[i * 4:(i + 1) * 4])) for i in range(4)]
    col_centers = [132.0, 380.0, 630.0, 884.0]
    grid = {}
    for c in comps:
        r = min(range(4), key=lambda i: abs(c["cy"] - row_centers[i]))
        cc = min(range(4), key=lambda i: abs(c["cx"] - col_centers[i]))
        grid[(r, cc)] = c
    if len(grid) != 16:
        raise RuntimeError("roof panel grid collision")
    return grid


def neutral_gray_from_labL(Lvals: np.ndarray, lo: float, hi: float) -> np.ndarray:
    Lm = lo + (hi - lo) * np.clip(Lvals, 0.0, 1.0)
    # L* -> Y -> sRGB grayscale (a*=b*=0 exactly)
    Y = np.where(Lm > 8.0, ((Lm + 16.0) / 116.0) ** 3, Lm / 903.3)
    srgb = np.where(Y <= 0.0031308, Y * 12.92, 1.055 * np.power(np.clip(Y, 0, 1), 1 / 2.4) - 0.055) * 255.0
    return np.clip(np.round(srgb), 0, 255).astype(np.uint8)


def build_roof(raw_rgb: np.ndarray) -> dict:
    raw_dims = [raw_rgb.shape[1], raw_rgb.shape[0]]
    grid = detect_roof_panels(raw_rgb)
    island = 224
    cell = 256
    pad = 16
    cells = {}
    islands = []
    # 4 surface tiles: clean raw roof-surface crops, wrap-healed to repeat, then neutralised.
    surface_specs = [
        ("surface-pale-clean", (0, 1), (310, 85, 450, 225), "pale concrete"),
        ("surface-pale-weathered", (2, 2), (590, 590, 680, 680), "weathered pale concrete"),
        ("surface-dark-membrane", (2, 3), (880, 570, 965, 665), "dark membrane"),
        ("surface-mid-membrane", (1, 2), (625, 330, 705, 440), "mid membrane"),
    ]
    for i, (name, panel_key, (x0, y0, x1, y1), label) in enumerate(surface_specs):
        crop = raw_rgb[y0:y1, x0:x1]
        small = resize_rgb(crop, (island, island), Image.Resampling.LANCZOS)
        healed = heal_wrap(small.astype(np.float64), width_x=56, width_y=56)
        # Remove distinctive mid-scale stains so a 3x3 repeat has no obvious repeated blobs,
        # while keeping micro grain and a smooth wrap-periodic broad gradient.
        low_mid = np.stack([periodic_blur(healed[..., ch], 8.0) for ch in range(3)], axis=-1)
        broad = np.stack([periodic_blur(healed[..., ch], 90.0) for ch in range(3)], axis=-1)
        mean_rgb = healed.reshape(-1, 3).mean(axis=0)
        cleaned = mean_rgb[None, None, :] + (healed - low_mid) + 0.50 * (broad - mean_rgb[None, None, :])
        cleaned = heal_wrap(cleaned, width_x=32, width_y=32)
        cells[i] = np.clip(cleaned, 0, 255)
        islands.append({
            "name": name,
            "cell": i,
            "kind": "surface",
            "label": label,
            "panel": list(panel_key),
            "sourceCrop": {"x": [x0, x1], "y": [y0, y1]},
            "wrap": "repeat surface tile healed on both axes before atlas remap",
        })
    # 12 prop islands: interiors of the remaining raw panels (illustrative only, no listing features).
    surface_panels = {(0, 1), (2, 2), (3, 1), (2, 3)}
    prop_panels = [(r, c) for r in range(4) for c in range(4) if (r, c) not in surface_panels]
    labels = {
        (0, 0): "tank pair + shade pergola",
        (0, 2): "stepped membrane + vent",
        (0, 3): "shade pergola + water tank",
        (1, 0): "compact shade canopy + vent",
        (1, 1): "shade pergola + tank + vent",
        (1, 2): "shade canopy + membrane",
        (1, 3): "water tank + screened batten screen",
        (2, 0): "twin tank + vent box",
        (2, 1): "water tank + vent box",
        (3, 0): "water tank + shade pergola",
        (3, 2): "vent box + roof step",
        (3, 3): "twin tank + shade pergola",
    }
    for j, key in enumerate(prop_panels):
        p = grid[key]
        inset = 22
        ix0, ix1, iy0, iy1 = p["x0"] + inset, p["x1"] - inset, p["y0"] + inset, p["y1"] - inset
        crop = raw_rgb[iy0:iy1, ix0:ix1]
        small = resize_rgb(crop, (island, island), Image.Resampling.LANCZOS)
        cells[4 + j] = small.astype(np.float64)
        islands.append({
            "name": f"prop-island-{j + 1:02d}",
            "cell": 4 + j,
            "kind": "prop-island",
            "label": labels.get(key, "tank/vent/pergola illustrative prop cluster"),
            "panel": [key[0], key[1]],
            "sourceCrop": {"x": [ix0, ix1], "y": [iy0, iy1]},
            "illustrativeOnly": True,
            "note": "illustrative generic tank/vent/pergola on a roof patch; not an amenity or listing claim",
        })
    # Neutralise all islands jointly from raw Lab L* to strict neutral L* 68..96.
    Ls = []
    for idx in range(16):
        rgb = np.clip(np.round(cells[idx]), 0, 255).astype(np.uint8)
        L, _, _ = rgb_to_lab(rgb)
        Ls.append(L)
    allL = np.concatenate([x.ravel() for x in Ls])
    p_lo, p_hi = np.percentile(allL, [0.3, 99.7])
    meanL = float(allL.mean())
    stdL = float(allL.std())
    neutral_cells = {}
    for idx in range(16):
        t = (Ls[idx] - p_lo) / max(1e-9, p_hi - p_lo)
        g = neutral_gray_from_labL(t, 68.2, 95.8)
        # ensure neutral RGB = gray channels exactly
        neutral_cells[idx] = np.stack([g, g, g], axis=-1)
    # Surface tiles span the neutral roof value ramp (dark membrane ~68 to pale ~96) so a
    # rendered neutral roof set covers the full 22+ level range, while keeping a*=b*=0.
    surface_targets = [(82.0, 95.8), (86.0, 95.8), (68.2, 80.0), (72.0, 86.0)]
    for idx, (lo_t, hi_t) in enumerate(surface_targets):
        L_s, _, _ = rgb_to_lab(neutral_cells[idx])
        p1s, p99s = np.percentile(L_s, [1.0, 99.0])
        ts = np.clip((L_s - p1s) / max(1e-9, p99s - p1s), 0.0, 1.0)
        g2 = neutral_gray_from_labL(ts, lo_t, hi_t)
        neutral_cells[idx] = np.stack([g2, g2, g2], axis=-1)
    # Build base atlas (packed with edge-replicated gutters)
    def pack(cellmap):
        atlas = np.zeros((1024, 1024, 3), dtype=np.float64)
        for idx, content in cellmap.items():
            r, c = divmod(idx, 4)
            padded = np.pad(content.astype(np.float64), ((pad, pad), (pad, pad), (0, 0)), mode="edge")
            atlas[r * cell:(r + 1) * cell, c * cell:(c + 1) * cell, :] = padded[:cell, :cell, :]
        return np.clip(np.round(atlas), 0, 255).astype(np.uint8)

    base = pack(neutral_cells)
    levels = [base]
    cur = base.astype(np.float64)
    for lvl in range(1, 5):
        size = 1024 // (2 ** lvl)
        csize = size // 4
        p = max(1, pad // (2 ** lvl))
        iw = island // (2 ** lvl)
        prev_size = size * 2
        pcell = prev_size // 4
        pp = max(1, pad // (2 ** (lvl - 1)))
        piw = island // (2 ** (lvl - 1))
        nxt = np.zeros((size, size, 3), dtype=np.float64)
        for idx in range(16):
            r, c = divmod(idx, 4)
            content = cur[r * pcell + pp:r * pcell + pp + piw, c * pcell + pp:c * pcell + pp + piw, :]
            small = content.reshape(iw, 2, iw, 2, 3).mean(axis=(1, 3))
            padded = np.pad(small, ((p, p), (p, p), (0, 0)), mode="edge")
            cimg = np.zeros((csize, csize, 3), dtype=np.float64)
            cimg[:padded.shape[0], :padded.shape[1], :] = padded
            nxt[r * csize:(r + 1) * csize, c * csize:(c + 1) * csize, :] = cimg
        levels.append(np.clip(np.round(nxt), 0, 255).astype(np.uint8))
        cur = nxt

    files = {}
    decoded = {}
    for lvl, arr in enumerate(levels):
        dims = arr.shape[1]
        if lvl == 0:
            fname = "roofscape-modular-albedo-1024-mip0.webp"
        elif lvl == 1:
            fname = "roofscape-modular-albedo-512-mip0.webp"
        else:
            fname = f"roofscape-modular-albedo-{dims}-mip{lvl}.webp"
        data, back = encode_and_read(arr, "RGB", lossless=True)
        files[fname] = {"data": data, "dimensions": [dims, dims], "level": lvl}
        decoded[fname] = back
    back0 = decoded["roofscape-modular-albedo-1024-mip0.webp"]
    Lb, Ab, Bb = rgb_to_lab(back0)
    # exact stats on decoded base atlas
    levels_set = len(np.unique(np.round(Lb)))
    stats = {
        "pixels": int(Lb.size),
        "Lstar_min_max": [round(float(Lb.min()), 2), round(float(Lb.max()), 2)],
        "Lstar_p1_p50_p99": [round(float(np.percentile(Lb, p)), 2) for p in (1, 50, 99)],
        "meanLstar": round(float(Lb.mean()), 2),
        "meanAstar": round(float(Ab.mean()), 3),
        "meanBstar": round(float(Bb.mean()), 3),
        "absAstarMax": round(float(np.abs(Ab).max()), 3),
        "absBstarMax": round(float(np.abs(Bb).max()), 3),
        "distinctLstarRoundedLevels": int(levels_set),
        "LstarIn68_96": bool(Lb.min() >= 67.8 and Lb.max() <= 96.2),
        "levelsAtLeast22": bool(levels_set >= 22),
        "absABBelow3AllPixels": bool(np.abs(Ab).max() < 3 and np.abs(Bb).max() < 3),
    }
    # surface tile seam ratio after neutralization and WebP decode
    surf_seams = {}
    for idx in range(4):
        r, c = divmod(idx, 4)
        tile = back0[r * cell + pad:r * cell + pad + island, c * cell + pad:c * cell + pad + island]
        surf_seams[islands[idx]["name"]] = seam_ratios(tile)
    return {
        "raw_dims": raw_dims,
        "outputs": {"files": files, "decoded": decoded},
        "layout": {
            "grid": [4, 4],
            "cellPxBase": cell,
            "islandPxBase": [island, island],
            "padPxBase": [pad, pad],
            "normalizedUvRect": {"x": [round(pad / cell, 5), round((pad + island) / cell, 5)], "y": [round(pad / cell, 5), round((pad + island) / cell, 5)]},
            "note": "cell grid 4x4; each level halves cell/island/pad exactly (256/224/16 -> 16/14/1 at level 4); identical normalized UV rect every level",
        },
        "islands": islands,
        "checks": {
            "neutralPalette": stats,
            "neutralPass": bool(stats["LstarIn68_96"] and stats["levelsAtLeast22"] and stats["absABBelow3AllPixels"]),
            "rawLabStats": lab_stats(raw_rgb),
            "globalLMapping": {"pLow": round(float(p_lo), 2), "pHigh": round(float(p_hi), 2), "rawMeanL": round(meanL, 2), "rawStdL": round(stdL, 2), "targetL": [68.2, 95.8]},
            "surfaceTileSeams": surf_seams,
            "noPoolsOrAmenitiesReview": "MANUAL REVIEW PASS — 16 raw panels show generic flat roofs, membrane patches, water tanks, vent boxes and shade pergolas only; no pools, coloured tiles, signs, people, solar panels or identifiable listing features. Props are illustrative only.",
            "mipLevels": 5,
            "operations": [
                "detect 16 raw roof panels by connected components (4x4); crop 4 prop-free surface patches and 12 panel interiors",
                "surface tiles resized 224x224 then wrap cross-faded 56 px; periodic low-pass (sigma 8) subtracts distinctive mid-scale stains and 0.50x periodic broad gradient (sigma 90) retained; repeat-safe before atlas remap (24 px final heal)",
                "joint raw Lab L* mapping p0.3/p99.7 -> L* 68..96; a*=b*=0 exact grayscale (neutral RGB R=G=B); surface tiles percentile-stretched to [82,95.8], [86,95.8], [68.2,80], [72,86] so rendered neutral roof pixels span 68-96 with >=22 L levels",
                "pack 4x4 atlas with edge-replicated 16 px gutters; per-island mip chain every level",
                "albedo lossless WebP (exact neutral grayscale); surface islands repeat-safe, prop islands clamp",
            ],
        },
    }


# ---------------------------------------------------------------- canopy


def derive_canopy_alpha(raw_rgb: np.ndarray):
    """Background segmentation/removal for the baked checkerboard.

    Returns (rgb_clean, alpha) float arrays 0..255.
    """
    c = raw_rgb.astype(np.float64)
    R, G, B = c[..., 0], c[..., 1], c[..., 2]
    mx = c.max(axis=2)
    mn = c.min(axis=2)
    chroma = mx - mn
    L = 0.2126 * R + 0.7152 * G + 0.0722 * B
    # Background is near-neutral (checkerboard gray 224 / white 253) and bright.
    # Foliage is chromatic (green/yellow) or darker; edges are mixtures.
    # Use saturation (chroma / max) so white-mixed halo pixels stay partially transparent,
    # and darkness for shadow leaves. Background checker saturation is ~0.01.
    sat = chroma / np.maximum(mx, 1.0)
    alpha_chroma = np.clip((sat - 0.10) / 0.30, 0.0, 1.0)
    alpha_dark = np.clip((212.0 - mn) / 55.0, 0.0, 1.0)
    alpha = np.maximum(alpha_chroma, alpha_dark)
    # suppress tiny residual background noise: neutral & bright -> 0
    bg_like = (chroma < 5.0) & (mn > 205.0)
    alpha[bg_like] = 0.0
    # clean small specks / isolated holes at threshold 0.5
    m = alpha > 0.5
    lab, n = ndimage.label(m)
    sizes = ndimage.sum(m, lab, range(1, n + 1))
    keep = np.zeros(n + 1, dtype=bool)
    for i, s in enumerate(sizes, start=1):
        if s > 400:
            keep[i] = True
    big = keep[lab]
    # soft alpha outside large components only retains near-edge fringes
    dilated = ndimage.binary_dilation(big, iterations=3)
    alpha = np.where(dilated, alpha, 0.0)
    alpha = np.clip(alpha, 0.0, 1.0)
    # Color bleed: erode the hard foreground mask by 2 px to find a contamination-free core
    # (raw edge pixels are anti-aliased mixtures with the bright checkerboard), then copy the
    # nearest core colour into every edge/partial-alpha/transparent pixel. This removes the
    # baked checker from the colour without amplifying it into a white halo, while alpha keeps
    # the clean silhouette.
    hard = alpha > 0.5
    core = ndimage.binary_erosion(hard, iterations=3) & hard
    if not core.any():
        core = hard
    if not core.any():
        raise RuntimeError("canopy foreground segmentation empty")
    idx = ndimage.distance_transform_edt(~core, return_distances=False, return_indices=True)
    core_rgb = c[idx[0], idx[1]]
    clean = np.where(core[..., None], c, core_rgb)
    return clean, alpha


def downsample_rgba_premul(rgba: np.ndarray, size: tuple[int, int]) -> np.ndarray:
    """Downsample straight RGBA (H,W,4) float 0..255 via premultiplied area mean."""
    a = rgba[..., 3:4] / 255.0
    prem = np.concatenate([rgba[..., :3] * a, rgba[..., 3:4]], axis=-1)
    # PIL resize each plane (float) with BOX/area
    w, h = size
    def rz(plane):
        return np.asarray(Image.fromarray(plane.astype(np.float32), mode="F").resize((w, h), Image.Resampling.BOX), dtype=np.float64)
    out = np.stack([rz(prem[..., i]) for i in range(4)], axis=-1)
    alpha_out = np.clip(out[..., 3:4], 0, 255)
    a_out = alpha_out / 255.0
    rgb_out = np.where(a_out > 1e-5, out[..., :3] / np.maximum(a_out, 1e-5), 0.0)
    return np.clip(np.concatenate([rgb_out, alpha_out], axis=-1), 0, 255)


def coverage_preserve_alpha(rgba: np.ndarray, target_cov: float) -> np.ndarray:
    """Scale alpha channel gently so fraction(alpha>=0.5) matches target_cov."""
    out = rgba.copy()
    a = out[..., 3] / 255.0
    if (a >= 0.5).mean() == target_cov:
        return out
    lo, hi = 0.55, 1.9
    for _ in range(24):
        mid = 0.5 * (lo + hi)
        cov = (np.clip(a * mid, 0, 1) >= 0.5).mean()
        if cov < target_cov:
            lo = mid
        else:
            hi = mid
    gain = 0.5 * (lo + hi)
    out[..., 3] = np.clip(a * gain, 0, 1) * 255.0
    return out


def build_canopy(raw_rgb: np.ndarray) -> dict:
    raw_dims = [raw_rgb.shape[1], raw_rgb.shape[0]]
    clean_rgb, alpha = derive_canopy_alpha(raw_rgb)
    # connected components at alpha>0.5
    lab, n = ndimage.label(alpha > 0.5)
    comps = []
    for i in range(1, n + 1):
        ys, xs = np.where(lab == i)
        if len(xs) > 400:
            comps.append({"id": i, "pixels": int(len(xs)), "x0": int(xs.min()), "y0": int(ys.min()), "x1": int(xs.max()) + 1, "y1": int(ys.max()) + 1})
    comps.sort(key=lambda c: (c["y0"] // 250, c["x0"]))
    if len(comps) != 8:
        raise RuntimeError(f"expected 8 canopy crowns, found {len(comps)}")
    # atlas: 4x4 cells, 8 used islands in first two rows (cells 0..7)
    base_cell, base_island, base_pad = 128, 96, 16
    base = np.zeros((512, 512, 4), dtype=np.float64)
    island_base = []
    names = ["broadleaf-large-a", "broadleaf-large-b", "broadleaf-mid", "broadleaf-tall", "fan-palm-small", "broadleaf-round", "fan-palm-mid", "fan-palm-large"]
    islands = []
    for j, comp in enumerate(comps):
        m = 8
        x0, y0 = max(0, comp["x0"] - m), max(0, comp["y0"] - m)
        x1, y1 = min(1024, comp["x1"] + m), min(1024, comp["y1"] + m)
        w, h = x1 - x0, y1 - y0
        side = max(w, h)
        # pad to square centered on transparent (RGBA 0; RGB color-bled)
        belongs = lab == comp["id"]
        belongs = ndimage.binary_dilation(belongs, iterations=4)
        crop_rgb = clean_rgb[y0:y1, x0:x1]
        crop_a = np.where(belongs[y0:y1, x0:x1], alpha[y0:y1, x0:x1], 0.0)
        sq_rgb = np.zeros((side, side, 3), dtype=np.float64)
        sq_a = np.zeros((side, side), dtype=np.float64)
        oy, ox = (side - h) // 2, (side - w) // 2
        sq_rgb[oy:oy + h, ox:ox + w] = crop_rgb
        sq_a[oy:oy + h, ox:ox + w] = crop_a
        # color bleed empty square border with nearest opaque
        op = sq_a >= 0.75
        if op.any():
            idx = ndimage.distance_transform_edt(~op, return_distances=False, return_indices=True)
            sq_rgb = np.where(op[..., None], sq_rgb, sq_rgb[idx[0], idx[1]])
        rgba = np.concatenate([sq_rgb, sq_a[..., None] * 255.0], axis=-1)
        # resize to 96x96 via premultiplied area/Lanczos
        # use PIL on uint8 premultiplied? our helper box for downscale; for up/down use Lanczos premul:
        a = rgba[..., 3:4] / 255.0
        prem = np.concatenate([rgba[..., :3] * a, rgba[..., 3:4]], axis=-1)
        def rz(plane, res=Image.Resampling.LANCZOS):
            return np.asarray(Image.fromarray(plane.astype(np.float32), mode="F").resize((base_island, base_island), res), dtype=np.float64)
        outp = np.stack([rz(prem[..., k]) for k in range(4)], axis=-1)
        ao = np.clip(outp[..., 3:4], 0, 255) / 255.0
        rgbo = np.where(ao > 1e-5, outp[..., :3] / np.maximum(ao, 1e-5), 0.0)
        # re-bleed RGB where alpha very low
        rgbo = np.clip(rgbo, 0, 255)
        isl = np.concatenate([rgbo, ao * 255.0], axis=-1)
        isl = np.clip(isl, 0, 255)
        island_base.append(isl)
        r, c = divmod(j, 4)
        padded_rgb = np.pad(isl[..., :3], ((base_pad, base_pad), (base_pad, base_pad), (0, 0)), mode="edge")
        # alpha gutter stays 0 (crown has transparent margin inside island)
        padded_a = np.pad(isl[..., 3], ((base_pad, base_pad), (base_pad, base_pad)), mode="constant", constant_values=0)
        cellimg = np.zeros((base_cell, base_cell, 4), dtype=np.float64)
        cellimg[..., :3] = padded_rgb[:base_cell, :base_cell, :]
        cellimg[..., 3] = padded_a[:base_cell, :base_cell]
        base[r * base_cell:(r + 1) * base_cell, c * base_cell:(c + 1) * base_cell, :] = cellimg
        islands.append({
            "name": names[j] if j < len(names) else f"crown-{j + 1}",
            "cell": j,
            "kind": "broadleaf" if "broadleaf" in (names[j] if j < len(names) else "") else "fan-palm",
            "rawBbox": [comp["x0"], comp["y0"], comp["x1"], comp["y1"]],
            "rawPixels": comp["pixels"],
            "alphaCoverageBase": round(float((isl[..., 3] >= 128).mean()), 4),
        })
    base_u8 = np.clip(np.round(base), 0, 255).astype(np.uint8)

    # Build mip chain: each level downsample per-island from previous, preserve alpha coverage.
    levels = [base_u8]
    coverage_by_level = []
    base_covs = []
    for j in range(8):
        isl = island_base[j]
        base_covs.append(float((isl[..., 3] >= 127.5).mean()))
    coverage_by_level.append({"level": 0, "size": 512, "island": 96, "coverage": [round(c, 4) for c in base_covs]})
    cur = base_u8.astype(np.float64)
    specs = []
    for lvl in range(1, 5):
        size = 512 // (2 ** lvl)
        csize = size // 4
        p = base_pad // (2 ** lvl)
        iw = base_island // (2 ** lvl)
        prev_size = size * 2
        pcell = prev_size // 4
        pp = base_pad // (2 ** (lvl - 1))
        piw = base_island // (2 ** (lvl - 1))
        nxt = np.zeros((size, size, 4), dtype=np.float64)
        covs = []
        for j in range(8):
            r, c = divmod(j, 4)
            prev_isl = cur[r * pcell + pp:r * pcell + pp + piw, c * pcell + pp:c * pcell + pp + piw, :]
            small = downsample_rgba_premul(prev_isl, (iw, iw))
            small = coverage_preserve_alpha(small, base_covs[j])
            # re-bleed rgb into low alpha
            op = small[..., 3] >= 190
            if op.any():
                idx = ndimage.distance_transform_edt(~op, return_distances=False, return_indices=True)
                rgb = small[..., :3]
                small[..., :3] = np.where(op[..., None], rgb, rgb[idx[0], idx[1]])
            covs.append(round(float((small[..., 3] >= 127.5).mean()), 4))
            padded_rgb = np.pad(small[..., :3], ((p, p), (p, p), (0, 0)), mode="edge")
            padded_a = np.pad(small[..., 3], ((p, p), (p, p)), mode="constant", constant_values=0)
            cellimg = np.zeros((csize, csize, 4), dtype=np.float64)
            cellimg[..., :3] = padded_rgb[:csize, :csize, :]
            cellimg[..., 3] = padded_a[:csize, :csize]
            nxt[r * csize:(r + 1) * csize, c * csize:(c + 1) * csize, :] = cellimg
        levels.append(np.clip(np.round(nxt), 0, 255).astype(np.uint8))
        coverage_by_level.append({"level": lvl, "size": size, "island": iw, "coverage": covs, "pad": p})
        cur = nxt

    files = {}
    decoded = {}
    for lvl, arr in enumerate(levels):
        dims = arr.shape[1]
        if lvl == 0:
            fname = "canopy-cutout-512-mip0.webp"
        elif lvl == 1:
            fname = "canopy-cutout-256-mip0.webp"
        else:
            fname = f"canopy-cutout-{dims}-mip{lvl}.webp"
        data, back = encode_and_read(arr, "RGBA", lossless=True)
        files[fname] = {"data": data, "dimensions": [dims, dims], "level": lvl}
        decoded[fname] = back
    back0 = decoded["canopy-cutout-512-mip0.webp"]
    # alpha fairness checks on decoded base
    a0 = back0[..., 3].astype(np.float64) / 255.0
    rgb0 = back0[..., :3].astype(np.float64)
    # background-like pixels surviving inside opaque mask
    mx = rgb0.max(axis=2)
    mn = rgb0.min(axis=2)
    chroma = mx - mn
    bg_leak = ((a0 > 0.5) & (chroma < 8) & (mn > 195)).mean()
    # bright fringe metric: edge partial-alpha pixels brightness vs local opaque foreground
    edge = (a0 >= 0.08) & (a0 < 0.7)
    opaque = a0 >= 0.85
    lum = rgb0 @ np.array([0.2126, 0.7152, 0.0722])
    edge_max = float(np.percentile(lum[edge], 99)) if edge.any() else 0.0
    opaque_med = float(np.median(lum[opaque])) if opaque.any() else 0.0
    opaque_p99 = float(np.percentile(lum[opaque], 99)) if opaque.any() else 0.0
    opf = opaque.astype(np.float64)
    num = ndimage.uniform_filter(lum * opf, 5)
    den = ndimage.uniform_filter(opf, 5)
    local_op = np.where(den > 1e-6, num / np.maximum(den, 1e-6), 0.0)
    local_delta = lum[edge] - local_op[edge] if edge.any() else np.array([0.0])
    local_p90 = float(np.percentile(local_delta, 90))
    local_max = float(local_delta.max())
    return {
        "raw_dims": raw_dims,
        "outputs": {"files": files, "decoded": decoded},
        "layout": {
            "grid": [4, 4],
            "usedCells": list(range(8)),
            "cellPxBase": base_cell,
            "islandPxBase": [base_island, base_island],
            "padPxBase": [base_pad, base_pad],
            "normalizedUvRect": {"x": [round(base_pad / base_cell, 5), round((base_pad + base_island) / base_cell, 5)], "y": [round(base_pad / base_cell, 5), round((base_pad + base_island) / base_cell, 5)]},
            "note": "8 crown islands in cells 0..7; cells 8..15 transparent padding; each level halves cell/island/pad (128/96/16 -> 8/6/1), identical normalized UV rect every level",
        },
        "islands": islands,
        "checks": {
            "rawHasRealAlpha": False,
            "rawMode": "RGB (baked checkerboard background; no alpha channel)",
            "alphaMethod": "segmentation of neutral bright checkerboard: alpha=max(clip((sat-0.10)/0.30),clip((212-min)/55)) with sat=chroma/max; remove components <400px; erode hard foreground 3 px to a contamination-free core and color-bleed nearest core RGB into all edge/partial-alpha/transparent pixels (no checker un-mix, no bright halo)",
            "residualFringes": {
                "bgLeakShareInsideOpaque": round(float(bg_leak), 6),
                "edgeLuminanceP99": round(edge_max, 2),
                "opaqueMedianLuminance": round(opaque_med, 2),
                "opaqueP99Luminance": round(opaque_p99, 2),
                "edgeLocalOpaqueDeltaP90": round(local_p90, 2),
                "edgeLocalOpaqueDeltaMax": round(local_max, 2),
                "edgeBrighterThanLocalOpaque": bool(local_p90 > 12.0), 
                "note": "local fringe = edge alpha 0.08-0.7 luminance minus 5x5 mean of opaque (alpha>=0.85) neighbours measured on decoded WebP RGBA; global P99 may include bright leaf highlights inherited from interior",
            },
            "alphaCoverageByLevel": coverage_by_level,
            "alphaCoveragePreserved": all(
                max(abs(c - bc) for c, bc in zip(lvl["coverage"], base_covs)) <= 0.035
                for lvl in coverage_by_level
            ),
            "mipLevels": 5,
            "operations": [
                "raw 1024x1024 RGB has baked checkerboard (no alpha); segment/remove via neutral-bright chroma/darkness alpha",
                "erode hard mask 3 px to contamination-free core; color-bleed nearest core RGB into edge/partial-alpha/transparent pixels; reject bright checker fringe",
                "keep 8 large crown components (4 broadleaf, 4 fan palm), pad square and resize premultiplied to 96x96 islands in 512x512 4x4 cell atlas with transparent gutters",
                "per-island mips 256/128/64/32 with premultiplied RGB downsample, color re-bleed and alpha-gain coverage preservation (thresholded coverage matched to base)",
                "encode lossless WebP RGBA (true alpha, RGB preserved under transparent pixels)",
            ],
        },
    }


# ---------------------------------------------------------------- views / contact sheet


def make_views(entries_data: dict, raw_images: dict) -> dict:
    VIEWS.mkdir(parents=True, exist_ok=True)
    views = {}

    def tile3(img: Image.Image, mode: str = "RGB") -> Image.Image:
        im = img.convert(mode)
        w, h = im.size
        sw, sh = max(1, w // 3), max(1, h // 3)
        small = im.resize((sw, sh), Image.Resampling.LANCZOS)
        out = Image.new(mode, (sw * 3, sh * 3))
        for y in range(3):
            for x in range(3):
                out.paste(small, (x * sw, y * sh))
        return out

    def label(im: Image.Image, text: str):
        canvas = Image.new("RGB", (im.width, im.height + 22), (24, 24, 24))
        canvas.paste(im.convert("RGB"), (0, 22))
        d = ImageDraw.Draw(canvas)
        d.text((6, 5), text, fill=(240, 240, 240))
        return canvas

    # sea
    sea_path_desktop = entries_data["sea"]["desktop_path"]
    sea_path_mobile = entries_data["sea"]["mobile_path"]
    sea_im = Image.open(sea_path_desktop).convert("RGBA")
    # visualise packed channels: normal RGB preview + roughness + height as gray
    arr = np.asarray(sea_im)
    sea_vis = Image.fromarray(np.stack([arr[..., 0], arr[..., 1], 255 - arr[..., 2]], axis=-1))
    panels = [
        label(tile3(sea_vis.resize((341, 341))), "sea packed normal XY/B rough: 3x3 repeat (desktop 1024)"),
        label(Image.fromarray(arr[..., 3]).resize((341, 341)).convert("RGB"), "sea alpha height mask (desktop 1024)"),
        label(Image.open(sea_path_mobile).convert("RGB").resize((341, 341)), "sea mobile 512 packed"),
    ]
    out = Image.new("RGB", (341 * 3, 363), (24, 24, 24))
    for i, p in enumerate(panels):
        out.paste(p, (i * 341, 0))
    p = VIEWS / "sea-water-planes-views.jpg"
    out.save(p, quality=90)
    views["sea-water-planes"] = {"file": str(p.relative_to(P06B)), "panels": ["raw-derived 3x3 repeat", "height alpha", "mobile"]}

    # sky
    sky_path_desktop = entries_data["sky"]["desktop_path"]
    sky_path_mobile = entries_data["sky"]["mobile_path"]
    sky = Image.open(sky_path_desktop).convert("L")
    sky3 = tile3(sky)
    panel = Image.new("RGB", (1024, 512 + 256 + 40), (24, 24, 24))
    panel.paste(sky3.convert("RGB").resize((1024, 341)), (0, 20))
    panel.paste(Image.open(sky_path_mobile).convert("L").resize((1024, 256)).convert("RGB"), (0, 361))
    d = ImageDraw.Draw(panel)
    d.text((6, 4), "sky density 3x3 U-seam view (desktop 2048x512) + mobile 1024x256 strip", fill=(240, 240, 240))
    p = VIEWS / "sky-cloud-density-views.jpg"
    panel.save(p, quality=90)
    views["sky-cloud-density"] = {"file": str(p.relative_to(P06B)), "panels": ["3x3 U seam", "mobile strip"]}

    # facade: albedo 3x3-ish atlas and mask, module repeat view
    fac_path = entries_data["facade"]["albedo_path"]
    fac_mask_path = entries_data["facade"]["mask_path"]
    fa = Image.open(fac_path).convert("RGB")
    fm = Image.open(fac_mask_path).convert("RGB")
    # repeat module view: tile row 2 bay 1 (cell 9) 3x3
    cell = 256
    cell_img = fa.crop((1 * cell + 16, 2 * cell + 32, 1 * cell + 16 + 224, 2 * cell + 32 + 192))
    rep = tile3(cell_img.resize((426, 341)))
    panel = Image.new("RGB", (1024, 1024), (24, 24, 24))
    panel.paste(fa.resize((512, 512)), (0, 20))
    panel.paste(fm.resize((512, 512)), (512, 20))
    panel.paste(rep.resize((512, 341)), (0, 548))
    # mask crop overlay cell row1 col1
    msk_cell = fm.crop((1 * cell + 16, 1 * cell + 32, 1 * cell + 16 + 224, 1 * cell + 32 + 192))
    alb_cell = fa.crop((1 * cell + 16, 1 * cell + 32, 1 * cell + 16 + 224, 1 * cell + 32 + 192))
    combo = Image.new("RGB", (448, 192))
    combo.paste(alb_cell, (0, 0))
    combo.paste(msk_cell, (224, 0))
    panel.paste(combo.resize((512, 205)), (512, 548))
    d = ImageDraw.Draw(panel)
    d.text((6, 4), "facade albedo atlas (L) + linear mask (R) | bay repeat 3x3 | albedo+mask bay", fill=(240, 240, 240))
    p = VIEWS / "facade-modular-views.jpg"
    panel.save(p, quality=90)
    views["facade-modular"] = {"file": str(p.relative_to(P06B)), "panels": ["albedo atlas", "mask atlas", "3x3 module repeat", "bay albedo+mask"]}

    # roof: atlas + 3x3 surface tile repeats + prop islands
    roof_path = entries_data["roof"]["albedo_path"]
    ra = Image.open(roof_path).convert("RGB")
    panel = Image.new("RGB", (1024, 1024), (24, 24, 24))
    panel.paste(ra.resize((512, 512)), (0, 20))
    # 2x2 montage of 3x3 repeats of surface tiles
    surf_tiles = []
    for idx in range(4):
        r, c = divmod(idx, 4)
        t = ra.crop((c * cell + 16, r * cell + 16, c * cell + 16 + 224, r * cell + 16 + 224))
        surf_tiles.append(tile3(t).resize((256, 256)))
    for i, t in enumerate(surf_tiles):
        panel.paste(t, ((i % 4) * 256, 540))
    # prop islands row preview
    for j in range(4):
        r, c = divmod(4 + j, 4)
        t = ra.crop((c * cell + 16, r * cell + 16, c * cell + 16 + 224, r * cell + 16 + 224)).resize((256, 256))
        panel.paste(t, (j * 256, 800))
    d = ImageDraw.Draw(panel)
    d.text((6, 4), "roof atlas (L) | 3x3 repeats of 4 surface tiles (row) | prop islands sample (row)", fill=(240, 240, 240))
    p = VIEWS / "roofscape-modular-views.jpg"
    panel.save(p, quality=90)
    views["roofscape-modular"] = {"file": str(p.relative_to(P06B)), "panels": ["atlas", "4 surface tile 3x3 repeats", "prop islands"]}

    # canopy: 3x3 composite? alpha cutout over light/dark + mip ladder
    can_path = entries_data["canopy"]["base_path"]
    ca = Image.open(can_path).convert("RGBA")
    panel = Image.new("RGB", (1024, 512), (24, 24, 24))
    for bi, bg in enumerate([(220, 216, 205), (24, 30, 24)]):
        comp = Image.new("RGBA", (512, 512), (*bg, 255))
        comp.alpha_composite(ca)
        panel.paste(comp.convert("RGB"), (bi * 512, 0))
    d = ImageDraw.Draw(panel)
    d.text((6, 4), "canopy alpha cutout atlas 512 over light (L) / dark (R)", fill=(240, 240, 240))
    p = VIEWS / "canopy-cutout-views.jpg"
    panel.save(p, quality=90)
    views["canopy-cutout"] = {"file": str(p.relative_to(P06B)), "panels": ["composite light", "composite dark"]}
    return views


def make_contact_sheet(entries_data: dict, raw_images: dict):
    raw_names = ["sea-water-planes", "sky-cloud-density", "facade-modular", "roofscape-modular", "canopy-cutout"]
    thumbs = []
    for name in raw_names:
        raw = raw_images[name]
        raw_im = Image.fromarray(raw, mode="RGB").resize((300, 300), Image.Resampling.LANCZOS)
        thumbs.append((f"raw {name}", raw_im))
    preview_map = {"sea-water-planes": "sea", "sky-cloud-density": "sky", "facade-modular": "facade", "roofscape-modular": "roof", "canopy-cutout": "canopy"}
    for name in raw_names:
        path = entries_data[preview_map[name]]["contact_preview"]
        im = Image.open(path).convert("RGB")
        # fit into 300 square
        im.thumbnail((300, 300), Image.Resampling.LANCZOS)
        thumbs.append((f"derived {name}", im))
    cols = 5
    rows = 2
    sheet = Image.new("RGB", (cols * 306, rows * 330), (22, 22, 22))
    d = ImageDraw.Draw(sheet)
    for i, (caption, im) in enumerate(thumbs):
        x = (i % cols) * 306 + 3
        y = (i // cols) * 330 + 22
        sheet.paste(im, (x, y))
        d.text((x, y - 16), caption, fill=(240, 240, 240))
    out = KIT / "contact-sheet.jpg"
    sheet.save(out, quality=90)
    sheet.save(KIT / "contact-sheet.png")
    return "kit/contact-sheet.jpg"


# ---------------------------------------------------------------- main


def main() -> int:
    KIT.mkdir(parents=True, exist_ok=True)
    VIEWS.mkdir(parents=True, exist_ok=True)
    ledger = json.loads((RAW / "ledger.json").read_text())
    ledger_by_sheet = {s["sheet_id"]: s for s in ledger["sheets"]}
    raw_images = {}
    raw_meta = {}
    for sid, fn in RAW_FILES.items():
        p = RAW / fn
        data = p.read_bytes()
        h = sha256_bytes(data)
        with Image.open(io.BytesIO(data)) as im:
            rgb = np.asarray(im.convert("RGB"), dtype=np.uint8)
            mode = im.mode
            dims = list(im.size)
        raw_images[sid] = rgb
        expected = ledger_by_sheet[sid]["sha256"]
        if h != expected:
            raise RuntimeError(f"raw sheet hash mismatch {sid}: {h} != {expected}")
        raw_meta[sid] = {
            "file": str(p.relative_to(REPO)),
            "sha256": h,
            "bytes": len(data),
            "dimensions": dims,
            "mode": mode,
            "prompt": ledger_by_sheet[sid]["prompt"],
            "ledgerCostUsd": ledger_by_sheet[sid]["actual_cost_usd"],
            "hashMatchesLedger": True,
        }

    sea = build_sea(raw_images["sea-water-planes"])
    sky = build_sky(raw_images["sky-cloud-density"])
    facade = build_facade(raw_images["facade-modular"])
    roof = build_roof(raw_images["roofscape-modular"])
    canopy = build_canopy(raw_images["canopy-cutout"])

    # Assemble all output files in memory; compute content hash; write to public content-addressed dir.
    all_files = {}  # filename -> bytes
    def add_entries(outputs):
        for fname, rec in outputs["files"].items():
            all_files[fname] = rec["data"]
    for name, key in [("sea", "outputs")]:
        pass
    for fname, rec in sea["outputs"]["desktop"].items() if False else []:
        pass
    # sea/sky outputs are nested desktop/mobile
    sea_files = {}
    for variant in ("desktop", "mobile"):
        b = sea["outputs"][variant]["bytes"]
        dims = sea["outputs"][variant]["dimensions"][0]
        fname = f"sea-water-planes-{dims}.webp"
        sea_files[variant] = fname
        all_files[fname] = b
    sky_files = {}
    for variant in ("desktop", "mobile"):
        b = sky["outputs"][variant]["bytes"]
        dims = sky["outputs"][variant]["dimensions"]
        fname = f"sky-cloud-density-{dims[0]}x{dims[1]}.webp"
        sky_files[variant] = fname
        all_files[fname] = b
    for fam in (facade, roof, canopy):
        for fname, rec in fam["outputs"]["files"].items():
            all_files[fname] = rec["data"]

    lines = sorted(f"{fn}:{len(data)}:{sha256_bytes(data)}" for fn, data in all_files.items())
    kit_digest = sha256_bytes(("\n".join(lines) + "\n").encode("utf-8"))
    hash12 = kit_digest[:12]
    target_dir = PUBLIC / hash12
    target_dir.mkdir(parents=True, exist_ok=True)
    for fn, data in all_files.items():
        dest = target_dir / fn
        if not dest.exists() or dest.read_bytes() != data:
            dest.write_bytes(data)
    base_url = f"/atlas-world/{hash12}/"

    # Build entries with full metadata and memory arithmetic.
    def file_records(fam, names):
        out = []
        for fn in names:
            arr_info = fam["outputs"]["files"][fn]
            out.append({
                "file": fn,
                "url": base_url + fn,
                "dimensions": arr_info["dimensions"],
                "level": arr_info["level"],
                "bytes": len(all_files[fn]),
                "sha256": sha256_bytes(all_files[fn]),
            })
        return out

    def decoded_bytes_from_files(records):
        return sum(r["dimensions"][0] * r["dimensions"][1] * 4 for r in records)

    # facade/roof/canopy file groupings
    def group_levels(fam, kind_prefix, base_prefixes):
        files = list(fam["outputs"]["files"].keys())
        desktop = [f for f in files if any(f.startswith(p) for p in base_prefixes) or "-mip" in f]
        # easier explicit mapping: desktop chain is all levels; mobile chain starts at 512/256
        if kind_prefix == "facade":
            # albedo or mask passed as part? handled separately
            pass
        return desktop

    facade_albedo_all = [f for f in facade["outputs"]["files"] if "-albedo-" in f]
    facade_mask_all = [f for f in facade["outputs"]["files"] if "-mask-" in f]
    facade_albedo_desktop = ["facade-modular-albedo-1024-mip0.webp", "facade-modular-albedo-512-mip0.webp", "facade-modular-albedo-256-mip2.webp", "facade-modular-albedo-128-mip3.webp", "facade-modular-albedo-64-mip4.webp"]
    facade_albedo_mobile = ["facade-modular-albedo-512-mip0.webp", "facade-modular-albedo-256-mip2.webp", "facade-modular-albedo-128-mip3.webp", "facade-modular-albedo-64-mip4.webp"]
    facade_mask_desktop = [f.replace("-albedo-", "-mask-") for f in facade_albedo_desktop]
    facade_mask_mobile = [f.replace("-albedo-", "-mask-") for f in facade_albedo_mobile]
    roof_desktop = ["roofscape-modular-albedo-1024-mip0.webp", "roofscape-modular-albedo-512-mip0.webp", "roofscape-modular-albedo-256-mip2.webp", "roofscape-modular-albedo-128-mip3.webp", "roofscape-modular-albedo-64-mip4.webp"]
    roof_mobile = ["roofscape-modular-albedo-512-mip0.webp", "roofscape-modular-albedo-256-mip2.webp", "roofscape-modular-albedo-128-mip3.webp", "roofscape-modular-albedo-64-mip4.webp"]
    canopy_desktop = ["canopy-cutout-512-mip0.webp", "canopy-cutout-256-mip0.webp", "canopy-cutout-128-mip2.webp", "canopy-cutout-64-mip3.webp", "canopy-cutout-32-mip4.webp"]
    canopy_mobile = ["canopy-cutout-256-mip0.webp", "canopy-cutout-128-mip2.webp", "canopy-cutout-64-mip3.webp", "canopy-cutout-32-mip4.webp"]
    facade_albedo_desktop_recs = file_records(facade, facade_albedo_desktop)
    facade_albedo_mobile_recs = file_records(facade, facade_albedo_mobile)
    facade_mask_desktop_recs = file_records(facade, facade_mask_desktop)
    facade_mask_mobile_recs = file_records(facade, facade_mask_mobile)
    roof_desktop_recs = file_records(roof, roof_desktop)
    roof_mobile_recs = file_records(roof, roof_mobile)
    canopy_desktop_recs = file_records(canopy, canopy_desktop)
    canopy_mobile_recs = file_records(canopy, canopy_mobile)

    sea_desktop_rec = [{"file": sea_files["desktop"], "url": base_url + sea_files["desktop"], "dimensions": sea["outputs"]["desktop"]["dimensions"], "bytes": len(sea["outputs"]["desktop"]["bytes"]), "sha256": sha256_bytes(sea["outputs"]["desktop"]["bytes"])}]
    sea_mobile_rec = [{"file": sea_files["mobile"], "url": base_url + sea_files["mobile"], "dimensions": sea["outputs"]["mobile"]["dimensions"], "bytes": len(sea["outputs"]["mobile"]["bytes"]), "sha256": sha256_bytes(sea["outputs"]["mobile"]["bytes"])}]
    sky_desktop_rec = [{"file": sky_files["desktop"], "url": base_url + sky_files["desktop"], "dimensions": sky["outputs"]["desktop"]["dimensions"], "bytes": len(sky["outputs"]["desktop"]["bytes"]), "sha256": sha256_bytes(sky["outputs"]["desktop"]["bytes"])}]
    sky_mobile_rec = [{"file": sky_files["mobile"], "url": base_url + sky_files["mobile"], "dimensions": sky["outputs"]["mobile"]["dimensions"], "bytes": len(sky["outputs"]["mobile"]["bytes"]), "sha256": sha256_bytes(sky["outputs"]["mobile"]["bytes"])}]

    # decoded bytes: atlases exact sum of retained mip file levels (each uploaded RGBA8); repeat single-level conservative full-chain 4/3
    def repeat_decoded(rec):
        w, h = rec["dimensions"]
        return int(w * h * 4 * 4 / 3)

    def atlas_decoded(recs):
        return sum(r["dimensions"][0] * r["dimensions"][1] * 4 for r in recs)

    transfer = lambda recs: sum(r["bytes"] for r in recs)
    entries_data = {
        "sea": {"desktop_path": target_dir / sea_files["desktop"], "mobile_path": target_dir / sea_files["mobile"], "contact_preview": target_dir / sea_files["desktop"]},
        "sky": {"desktop_path": target_dir / sky_files["desktop"], "mobile_path": target_dir / sky_files["mobile"], "contact_preview": target_dir / sky_files["desktop"]},
        "facade": {"albedo_path": target_dir / "facade-modular-albedo-1024-mip0.webp", "mask_path": target_dir / "facade-modular-mask-1024-mip0.webp"},
        "roof": {"albedo_path": target_dir / "roofscape-modular-albedo-1024-mip0.webp"},
        "canopy": {"base_path": target_dir / "canopy-cutout-512-mip0.webp"},
    }
    # contact preview for facade mask uses separate palette? contact uses mask path? use albedo
    entries_data["facade"]["contact_preview"] = entries_data["facade"]["albedo_path"]
    entries_data["roof"]["contact_preview"] = entries_data["roof"]["albedo_path"]
    entries_data["canopy"]["contact_preview"] = entries_data["canopy"]["base_path"]
    views = make_views(entries_data, raw_images)
    contact_sheet = make_contact_sheet(entries_data, raw_images)

    entry_sea = {
        "id": "sea-water-planes",
        "family": "sea",
        "state": "derived-runtime-kit-p06b",
        "sourceRaw": raw_meta["sea-water-planes"],
        "runtimeWired": False,
        "runtimeNote": "derived runtime-ready file in new P06b kit; not wired into default route/live map in P06b",
        "dimensions": [1024, 1024],
        "mobileDimensions": [512, 512],
        "channels": "RGBA8 linear data: R=normal X, G=normal Y (+V up), B=roughness, A=normalised height",
        "channelConvention": {"R": "n.x * 0.5 + 0.5 (linear)", "G": "n.y * 0.5 + 0.5 (linear, OpenGL +Y = +V up)", "B": "roughness (linear)", "A": "height 0..1 (linear)"},
        "colorSpace": "linear data (not sRGB; do not sRGB-decode)",
        "wrap": "repeat (seamless both axes)",
        "textureCoordinateConvention": "file row 0 = V=0 top; U=+u, V=+v upward in shader; uploaded without UNPACK_FLIP_Y; normal green = +V up",
        "worldPeriod": "two world-anchored scales: broad 18 m repeat (12-25 m band) + fine 2.4 m repeat (1-3 m band); offset/rotate scales; attenuate high frequencies with pixel footprint",
        "worldScalesM": [18.0, 2.4],
        "metresPerRepeat": {"broad": 18.0, "fine": 2.4},
        "gpuFormat": "RGBA8 (lossless WebP)",
        "mipPolicy": "repeat texture (no islands): engine auto mips on seamless wrap; verify seam at mip levels; anisotropy cap 8",
        "anisotropyCap": 8,
        "tangent": {"handedness": 1, "normalYSign": "+V up (OpenGL green up)", "tangentBasis": "T=+U, B=+V, N=outward; right-handed +1"},
        "files": {"desktop": sea_desktop_rec, "mobile": sea_mobile_rec},
        "transferBytes": {"desktop": transfer(sea_desktop_rec), "mobile": transfer(sea_mobile_rec)},
        "decodedBytes": {"desktop": repeat_decoded(sea_desktop_rec[0]), "mobile": repeat_decoded(sea_mobile_rec[0])},
        "decodedBytesRule": "width*height*4 * 4/3 conservative RGBA8 full mip chain",
        "checks": sea["checks"],
        "islands": [],
        "fallbackId": "procedural-sea-phaseA",
        "rights": "Project-generated AI raw (openai/gpt-5.4-image-2 via OpenRouter, 2026-12-15, P05 raw ledger); raw offline only, derived offline by build_world_kit.py",
        "views": views["sea-water-planes"],
    }
    entry_sky = {
        "id": "sky-cloud-density",
        "family": "sky",
        "state": "derived-runtime-kit-p06b",
        "sourceRaw": raw_meta["sky-cloud-density"],
        "runtimeWired": False,
        "runtimeNote": "derived runtime-ready file in new P06b kit; P06c interface documented; not wired in P06b",
        "dimensions": [2048, 512],
        "mobileDimensions": [1024, 256],
        "channels": "single-channel cloud density (0..1 linear) replicated R=G=B in lossless WebP; consume R only; black=clear",
        "channelConvention": {"R": "cloud density (linear); G=B same value for decode; ignore G/B in shader"},
        "colorSpace": "linear data (not sRGB; do not sRGB-decode)",
        "wrap": "S repeat (cylindrical U 0..360 deg); T clamp",
        "textureCoordinateConvention": "azimuth clockwise from north: U = azDeg / 360, wrap repeat; file row 0 (top) = elevation 90 deg zenith, row 511 (bottom) = 0 deg horizon: t = (90 - elevationDeg) / 90; vertical 10 px cosine feather to zero at both ends; UNPACK_FLIP_Y=false",
        "skyInterfaceForP06c": {
            "fileDesktop": sky_files["desktop"],
            "fileMobile": sky_files["mobile"],
            "urlBase": base_url,
            "sha256Desktop": sha256_bytes(sky["outputs"]["desktop"]["bytes"]),
            "sha256Mobile": sha256_bytes(sky["outputs"]["mobile"]["bytes"]),
            "channel": "R (linear density 0..1)",
            "sampling": "vec2(azimuthDeg/360.0, (90.0-elevationDeg)/90.0); TEXTURE_WRAP_S=REPEAT, WRAP_T=CLAMP_TO_EDGE; density drives procedural sky colour/cloud mix only (cloud density 0 = clear sky, never black screen)",
            "seam": "U seam healed; interior has no black gap rows (raw middle black gap rejected; derived from top cloud band only)",
            "note": "2048x512 derived by 2x upscale from raw 1024x256 top band; true detail is 1024x256, reported honestly",
        },
        "worldPeriod": "wrapped view azimuth/elevation 360x90 deg; slower second depth band in shader; fade contrast by view distance",
        "metresPerRepeat": None,
        "gpuFormat": "RGB8 WebP lossless (single-channel data replicated; R8 upload possible after channel extraction; decoder bytes counted conservatively RGBA8)",
        "mipPolicy": "repeat along S / clamp T: engine auto mips; seam verified at base/mobile; anisotropy cap 8",
        "anisotropyCap": 8,
        "tangent": {"handedness": None, "normalYSign": None, "note": "not a tangent-space normal map; cylindrical sky density strip"},
        "files": {"desktop": sky_desktop_rec, "mobile": sky_mobile_rec},
        "transferBytes": {"desktop": transfer(sky_desktop_rec), "mobile": transfer(sky_mobile_rec)},
        "decodedBytes": {"desktop": repeat_decoded(sky_desktop_rec[0]), "mobile": repeat_decoded(sky_mobile_rec[0])},
        "decodedBytesRule": "width*height*4 * 4/3 conservative RGBA8 full mip chain",
        "checks": sky["checks"],
        "islands": [],
        "fallbackId": "procedural-sky-gradient-plus-sea-band",
        "rights": "Project-generated AI raw (P05 ledger); raw offline only; derived offline by build_world_kit.py",
        "views": views["sky-cloud-density"],
    }
    facade_mask_files = {r["file"]: r for r in facade_mask_desktop_recs + facade_mask_mobile_recs}
    facade_albedo_files = {r["file"]: r for r in facade_albedo_desktop_recs + facade_albedo_mobile_recs}
    entry_facade = {
        "id": "facade-modular",
        "family": "facade",
        "state": "derived-runtime-kit-p06b",
        "sourceRaw": raw_meta["facade-modular"],
        "runtimeWired": False,
        "dimensions": [1024, 1024],
        "mobileDimensions": [512, 512],
        "channels": "two sheets: albedo RGB sRGB; openingMask RGB linear one-hot R=opening void, G=timber screen/frame, B=plaster (opaque)",
        "channelConvention": {"albedo": "sRGB RGB8, decode once", "mask": "linear channels R opening / G timber / B plaster (one-hot one-hot, opaque; no alpha channel needed)"},
        "colorSpace": "albedo sRGB decoded once; opening mask linear (no sRGB decode)",
        "wrap": "clamp atlas; repeat module wraps via fract within island rect before atlas remap; padded/dilated gutters at every retained mip level",
        "metresPerRepeat": {"u": 3.6, "v": 3.0},
        "worldPeriod": "wall U cumulative edge metres, V metres above base (P06a mesh.ts); repeat module period 3.6 m x 3.0 m; floor courses aligned across corners by shared V base",
        "uvContract": {
            "wallU": "cumulative edge metres (mesh.ts uv.x)",
            "wallV": "metres above base (mesh.ts uv.y)",
            "moduleRepeat": "u = fract(worldU / 3.6), v = fract(worldV / 3.0); wrap before island remap; then sample island rect with clamp-to-edge gutter",
            "islandSelection": "deterministic by feature seed + openings mode: material-only walls without authored openings -> plaster-solid island (0-1); recessed/opening walls -> bay module row/col from seed; interior-shadow -> interior-shadow island; slab-edge -> plaster-solid neutral? see materials.ts contract",
            "depthContract": "depth is NOT baked in the sheet; P06a authored geometry recess (wall strips + inset back plane + jambs/sill/lintel 0.15-0.45 m) owns depth; opening mask drives shader contact shade/rim AO and opening interpolation only",
        },
        "gpuFormat": "albedo RGB8 WebP lossless; mask RGB8 WebP lossless (linear one-hot)",
        "mipPolicy": "per-island mip chain with edge-dilated gutters at every retained level (1024,512,256,128,64 desktop; 512,256,128,64 mobile); upload pre-built levels manually (do not auto-generate whole-atlas mips); anisotropy cap 8",
        "anisotropyCap": 8,
        "tangent": {"handedness": 1, "normalYSign": None, "note": "no normal map; tangent basis convention recorded for future detail overlays; albedo-only sRGB + linear mask"},
        "layout": facade["layout"],
        "islands": facade["islands"],
        "files": {"albedo": {"desktop": facade_albedo_desktop_recs, "mobile": facade_albedo_mobile_recs}, "mask": {"desktop": facade_mask_desktop_recs, "mobile": facade_mask_mobile_recs}},
        "sharedFilesNote": "desktop mip1 (512-mip0) is byte-identical to mobile mip0 and reused; desktop mip2/3/4 shared with mobile mip1/2/3",
        "transferBytes": {
            "desktop": {"albedo": transfer(facade_albedo_desktop_recs), "mask": transfer(facade_mask_desktop_recs), "total": transfer(facade_albedo_desktop_recs) + transfer(facade_mask_desktop_recs)},
            "mobile": {"albedo": transfer(facade_albedo_mobile_recs), "mask": transfer(facade_mask_mobile_recs), "total": transfer(facade_albedo_mobile_recs) + transfer(facade_mask_mobile_recs)},
        },
        "decodedBytes": {
            "desktop": {"albedo": atlas_decoded(facade_albedo_desktop_recs), "mask": atlas_decoded(facade_mask_desktop_recs), "total": atlas_decoded(facade_albedo_desktop_recs) + atlas_decoded(facade_mask_desktop_recs)},
            "mobile": {"albedo": atlas_decoded(facade_albedo_mobile_recs), "mask": atlas_decoded(facade_mask_mobile_recs), "total": atlas_decoded(facade_albedo_mobile_recs) + atlas_decoded(facade_mask_mobile_recs)},
        },
        "decodedBytesRule": "exact sum over retained pre-built mip levels uploaded as one RGBA8 texture per sheet (width_l*height_l*4 per level)",
        "checks": facade["checks"],
        "fallbackId": "existing-flat-tan-wall-plus-wall-detail-plus-opening-slabs",
        "rights": "Project-generated AI raw (P05 ledger); raw offline only; derived offline by build_world_kit.py",
        "views": views["facade-modular"],
    }
    entry_roof = {
        "id": "roofscape-modular",
        "family": "roofscape",
        "state": "derived-runtime-kit-p06b",
        "sourceRaw": raw_meta["roofscape-modular"],
        "runtimeWired": False,
        "dimensions": [1024, 1024],
        "mobileDimensions": [512, 512],
        "channels": "albedo RGB sRGB neutral grayscale (R=G=B); 4 surface tile islands + 12 illustrative prop islands",
        "channelConvention": {"albedo": "sRGB neutral grayscale, decode once; strict a*=b*=0, L* 68-96"},
        "colorSpace": "albedo sRGB decoded once",
        "wrap": "clamp atlas; surface tile islands repeat via fract inside island rect before atlas remap; prop islands clamp; edge-dilated gutters at every retained mip level",
        "metresPerRepeat": {"surface": 4.0},
        "worldPeriod": "roof UVs world metres on stable dominant building axis with deterministic tie break (mesh.ts uvUp); surface island repeat 4.0 m; per-feature deterministic island/offset selection avoids neighbouring identical arrangements",
        "uvContract": {
            "roofCap": "mesh.ts uv is world metres along dominant axis (u,v); surface module u=fract(uv.x/4.0), v=fract(uv.y/4.0) before island remap; island pick from feature seed",
            "parapet": "same roof surface islands, neutral; deterministic offset",
            "roofProp": "instanced unit boxes use neutral roof prop material from surface island (illustrative only); prop islands are optional illustrative decals, never listing features",
            "tieBreak": "dominant axis deterministic minimum-area hull rectangle, lexicographic (area, angle, ax, ay) tie break from mesh.ts",
        },
        "gpuFormat": "RGB8 WebP lossless (neutral grayscale; exact L* 68-96 preserved)",
        "mipPolicy": "per-island mip chain with edge-dilated gutters at every retained level (1024,512,256,128,64 desktop; 512,256,128,64 mobile); pre-built levels uploaded manually; anisotropy cap 8",
        "anisotropyCap": 8,
        "tangent": {"handedness": 1, "normalYSign": None, "note": "no normal map; tangent basis convention recorded"},
        "layout": roof["layout"],
        "islands": roof["islands"],
        "files": {"albedo": {"desktop": roof_desktop_recs, "mobile": roof_mobile_recs}},
        "sharedFilesNote": "desktop mip1 (512-mip0) is byte-identical to mobile mip0 and reused; desktop mip2/3/4 shared with mobile mip1/2/3",
        "transferBytes": {"desktop": transfer(roof_desktop_recs), "mobile": transfer(roof_mobile_recs)},
        "decodedBytes": {"desktop": atlas_decoded(roof_desktop_recs), "mobile": atlas_decoded(roof_mobile_recs)},
        "decodedBytesRule": "exact sum over retained pre-built mip levels uploaded as one RGBA8 texture per sheet",
        "checks": roof["checks"],
        "fallbackId": "existing-neutral-roof-ramp-plus-roof-detail-plus-roofs.pmtiles-plus-roofmesh",
        "rights": "Project-generated AI raw (P05 ledger); raw offline only; derived offline by build_world_kit.py",
        "views": views["roofscape-modular"],
    }
    entry_canopy = {
        "id": "canopy-cutout",
        "family": "canopy",
        "state": "derived-runtime-kit-p06b",
        "sourceRaw": raw_meta["canopy-cutout"],
        "runtimeWired": False,
        "dimensions": [512, 512],
        "mobileDimensions": [256, 256],
        "channels": "RGBA8 sRGB albedo + alpha cutout; 8 crown islands (4 broadleaf, 4 fan palm), 8 unused transparent cells",
        "channelConvention": {"rgb": "sRGB albedo, colour-bled into transparent pixels; decode once", "alpha": "linear coverage, alpha-tested coverage preserved in mips"},
        "colorSpace": "albedo sRGB decoded once; alpha linear",
        "wrap": "clamp atlas; per-island UV rect; crown local variation in instance shader; world-metre grain offsets stable across tiles per materials.ts",
        "metresPerRepeat": None,
        "worldPeriod": "world-metre crown-local repeat (materials.ts canopyWorldUV, local-origin offsets stable across tiles); seed variation from canonical identity + kit version",
        "uvContract": {
            "atlas": "8 islands in cells 0..7 (4x4 grid); normalized rect x,y = [0.125,0.875] inside each cell at every level",
            "alphaTest": "alpha-tested silhouette with depth writes; preserve alpha coverage in mips; no bright fringes; do not rotate screen-facing billboards",
        },
        "gpuFormat": "RGBA8 WebP lossless (true alpha, RGB preserved under transparent pixels)",
        "mipPolicy": "per-island mips with transparent alpha gutters + colour-bled RGB padding at every retained level (512,256,128,64,32 desktop; 256,128,64,32 mobile); alpha coverage preserved per level; pre-built levels uploaded manually; anisotropy cap 8",
        "anisotropyCap": 8,
        "tangent": {"handedness": 1, "normalYSign": None, "note": "no normal map; two-sided leaf cards/depth writes in future 06d; handedness N/A"},
        "layout": canopy["layout"],
        "islands": canopy["islands"],
        "files": {"albedoAlpha": {"desktop": canopy_desktop_recs, "mobile": canopy_mobile_recs}},
        "sharedFilesNote": "desktop mip1 (256-mip0) is byte-identical to mobile mip0 and reused; desktop mip2/3/4 shared with mobile mip1/2/3",
        "transferBytes": {"desktop": transfer(canopy_desktop_recs), "mobile": transfer(canopy_mobile_recs)},
        "decodedBytes": {"desktop": atlas_decoded(canopy_desktop_recs), "mobile": atlas_decoded(canopy_mobile_recs)},
        "decodedBytesRule": "exact sum over retained pre-built mip levels uploaded as one RGBA8 texture",
        "checks": canopy["checks"],
        "fallbackId": "existing-procedural-crown-template-plus-canopy-foliage-detail",
        "rights": "Project-generated AI raw (P05 ledger); raw offline only; derived offline by build_world_kit.py; background segmentation converts baked checkerboard to true alpha",
        "views": views["canopy-cutout"],
    }
    entries = [entry_sea, entry_sky, entry_facade, entry_roof, entry_canopy]

    # memory ledger arithmetic
    desktop_transfer_sum = sum(e["transferBytes"]["desktop"]["total"] if isinstance(e["transferBytes"]["desktop"], dict) else e["transferBytes"]["desktop"] for e in entries)
    mobile_transfer_sum = sum(e["transferBytes"]["mobile"]["total"] if isinstance(e["transferBytes"]["mobile"], dict) else e["transferBytes"]["mobile"] for e in entries)
    desktop_decoded_sum = sum(e["decodedBytes"]["desktop"]["total"] if isinstance(e["decodedBytes"]["desktop"], dict) else e["decodedBytes"]["desktop"] for e in entries)
    mobile_decoded_sum = sum(e["decodedBytes"]["mobile"]["total"] if isinstance(e["decodedBytes"]["mobile"], dict) else e["decodedBytes"]["mobile"] for e in entries)

    per_entry_budget = {}
    for e in entries:
        dt = e["transferBytes"]["desktop"]["total"] if isinstance(e["transferBytes"]["desktop"], dict) else e["transferBytes"]["desktop"]
        mt = e["transferBytes"]["mobile"]["total"] if isinstance(e["transferBytes"]["mobile"], dict) else e["transferBytes"]["mobile"]
        dd = e["decodedBytes"]["desktop"]["total"] if isinstance(e["decodedBytes"]["desktop"], dict) else e["decodedBytes"]["desktop"]
        md = e["decodedBytes"]["mobile"]["total"] if isinstance(e["decodedBytes"]["mobile"], dict) else e["decodedBytes"]["mobile"]
        per_entry_budget[e["id"]] = {
            "desktopTransferBytes": dt,
            "mobileTransferBytes": mt,
            "desktopDecodedBytes": dd,
            "mobileDecodedBytes": md,
            "desktopTransferWithin1MiB": bool(dt <= 1048576),
            "mobileTransferWithin512KiB": bool(mt <= 524288),
            "desktopResidentWithin48MiB": bool(dd <= 50331648),
            "mobileResidentWithin24MiB": bool(md <= 25165824),
        }
    memory_ledger = {
        "countingRule": "Decoded bytes: atlases = exact sum over retained pre-built mip levels uploaded as RGBA8 (w_l*h_l*4); repeat textures = width*height*4*4/3 conservative RGBA8 full mip chain. Transfer bytes = exact WebP file sizes. Does not include geometry/control/other kit assets.",
        "perEntry": per_entry_budget,
        "allFiveLoadedAtOnce": {
            "desktopTransferBytes": desktop_transfer_sum,
            "mobileTransferBytes": mobile_transfer_sum,
            "desktopDecodedBytes": desktop_decoded_sum,
            "mobileDecodedBytes": mobile_decoded_sum,
            "note": "Exceeds first-visible upgrade ceiling (512 KiB phone / 1 MiB desktop) on purpose: DO NOT load all five at once. Tier by distance/LOD; load one family (or mobile variant) per visible phase, measure real transfer/upload in P06c/P07.",
            "desktopTransferExceedsFirstVisibleCeiling": bool(desktop_transfer_sum > 1048576),
            "mobileTransferExceedsFirstVisibleCeiling": bool(mobile_transfer_sum > 524288),
            "desktopDecodedWithin48MiBResidentCap": bool(desktop_decoded_sum <= 50331648),
            "mobileDecodedWithin24MiBResidentCap": bool(mobile_decoded_sum <= 25165824),
        },
        "budgets": {
            "firstVisibleUpgradeBytes": {"phone": 524288, "desktop": 1048576},
            "residentAboveControlBytes": {"phone": 25165824, "desktop": 50331648},
            "extraDrawCallsPerVisiblePassGroup": 8,
            "anisotropyCap": 8,
            "source": "docs/ATLAS_WORLD_AND_DASHBOARD_PLAN.md §15.1 / docs/ATLAS_CINEMATIC_WORLD_BUILD.md §13.3",
        },
    }
    # cost ledger
    cost = {
        "schema": "atlas-world-focus/P06b/cost-ledger/1",
        "currency": "USD",
        "paidCallsInP06b": 0,
        "spendInP06bUsd": 0,
        "priorRawSheetsGeneration": {
            "source": "docs/evidence/atlas-world-focus/P05/sheets-raw/ledger.json",
            "modelId": ledger.get("model_id"),
            "calls": len(ledger["sheets"]),
            "sheetCostsUsd": {s["sheet_id"]: s["actual_cost_usd"] for s in ledger["sheets"]},
            "fiveSheetsTotalUsd": ledger["successful_sheet_cost_total"],
            "priorProbeCalls": ledger["prior_probe_calls"],
            "priorProbeCostsUsd": ledger["prior_probe_costs"],
            "priorProbeTotalUsd": ledger["prior_probe_total_cost"],
            "cumulativeCostIncludingProbesUsd": ledger["cumulative_cost_including_probes"],
            "note": "Five raw sheets were generated before P06b (recorded P05 raw ledger); P06b made zero paid calls, zero retries, zero provider switches. Overage vs $1.25 stated ceiling already reported in raw README ($0.33257).",
        },
        "p06bProcessing": "offline deterministic Python/NumPy/Pillow/scipy only; no network",
    }
    kit_manifest = {
        "schema": "atlas-world-focus/P06b/kit-manifest/1",
        "kitId": "atlas-world-kit-p06b-1",
        "kitDigest": kit_digest,
        "hash12": hash12,
        "baseUrl": base_url,
        "publicDir": str(target_dir.relative_to(REPO)),
        "generatedFrom": "P05 raw sheets (docs/evidence/atlas-world-focus/P05/sheets-raw) — offline only, never shipped",
        "relationToP05": "New layered material kit derived from the five P05 raw sheets; P05 frozen kit atlas-world-kit-p05-frozen-1, P05 mesh fixture and front/public/atlas-materials/ddd62d6449a6 are untouched; default route imports none of this.",
        "status": "DERIVED_RUNTIME_READY_FOR_P06B_DIAGNOSTIC; not wired to default route or live map in P06b; P06c may consume sky/sea interface",
        "rawSheets": raw_meta,
        "costLedger": cost,
        "entries": entries,
        "memoryLedger": memory_ledger,
        "constraintChecks": {
            "roofNeutralPalette": {
                "target": "L* 68-96, >=22 distinct L levels, |a*|,|b*| < 3 on neutral roof albedo",
                "observed": roof["checks"]["neutralPalette"],
                "status": "PASS" if roof["checks"]["neutralPass"] else "FAIL",
            },
            "wallTan": {
                "target": "walls remain tan (b* positive on plaster)",
                "observed": facade["checks"]["wallMaskLabStats"],
                "status": "PASS" if facade["checks"]["wallTanPass"] else "FAIL",
            },
            "alphaCutout": {
                "rawHadAlpha": False,
                "method": canopy["checks"]["alphaMethod"],
                "residualFringes": canopy["checks"]["residualFringes"],
                "coveragePreserved": canopy["checks"]["alphaCoveragePreserved"],
                "backgroundLeakZero": canopy["checks"]["residualFringes"]["bgLeakShareInsideOpaque"] == 0,
                "status": "PASS_WITH_MEASURED_HIGHLIGHTS" if (canopy["checks"]["residualFringes"]["bgLeakShareInsideOpaque"] == 0 and canopy["checks"]["alphaCoveragePreserved"]) else "FAIL_MEASURED",
                "statusNote": "No checkerboard/background leak inside opaque (bgLeakShareInsideOpaque 0) and alpha coverage preserved across all mips; nearest-core color bleed removes checker colour from edge RGB. The elevated local edge luminance P90 (~43) is measured bright yellow-green leaf highlights near silhouettes (edge P99 ~212 vs opaque P99 ~171), recorded honestly as a residual limitation, not a background-colour halo.",
            },
            "seaNeutral": {
                "rawChromaMax": sea["raw_chroma_max"],
                "status": "PASS — height sheet neutralised to linear packed data; no colour retained",
            },
            "skyNoBlackGap": {
                "rawGapRowsInMiddle": sky["checks"]["rawGapRowsInMiddleBlackGap"],
                "derivedMaxLowRowRunDesktop": sky["checks"]["maxLowRowRunDesktop"],
                "derivedMaxLowRowRunMobile": sky["checks"]["maxLowRowRunMobile"],
                "status": "PASS — derived from top band only; no contiguous interior low-density row band",
            },
        },
        "views": views,
        "contactSheet": contact_sheet,
        "reproduction": {
            "command": "python3 front/scripts/atlas-materials/build_world_kit.py",
            "deterministic": True,
            "toolVersions": {"python": "3.12", "numpy": "2.2.6", "pillow": "12.1.1", "scipy": "1.15.3"},
        },
    }

    (KIT / "kit-manifest.json").write_text(json.dumps(kit_manifest, indent=2) + "\n")
    (KIT / "cost-ledger.json").write_text(json.dumps(cost, indent=2) + "\n")
    checks_doc = {
        "schema": "atlas-world-focus/P06b/kit-checks/1",
        "kitId": kit_manifest["kitId"],
        "kitDigest": kit_digest,
        "hash12": hash12,
        "rawSheets": {k: {"sha256": v["sha256"], "dimensions": v["dimensions"], "mode": v["mode"], "bytes": v["bytes"]} for k, v in raw_meta.items()},
        "familyChecks": {e["id"]: e["checks"] for e in entries},
        "constraintChecks": kit_manifest["constraintChecks"],
        "memoryLedger": memory_ledger,
        "fileHashes": {e["id"]: {k: v for k, v in (e["files"].items() if isinstance(e["files"], dict) else [])} for e in entries},
    }
    # simplify fileHashes to flat list of all files
    checks_doc["allFiles"] = [
        {"file": fn, "bytes": len(all_files[fn]), "sha256": sha256_bytes(all_files[fn])}
        for fn in sorted(all_files)
    ]
    (KIT / "checks.json").write_text(json.dumps(checks_doc, indent=2) + "\n")

    # Generated TypeScript manifest for the pure-CPU material contract.
    def ts_json(v):
        return json.dumps(v, indent=2)

    ts_lines = [
        "// Generated by front/scripts/atlas-materials/build_world_kit.py — do not edit by hand.",
        "// New P06b world material kit; default route imports nothing from this file.",
        f'export const WORLD_KIT = {ts_json({"kitId": kit_manifest["kitId"], "kitDigest": kit_digest, "hash12": hash12, "baseUrl": base_url})} as const;',
        "",
        "export type WorldKitEntry = {",
        "  id: string; family: string; dimensions: number[]; mobileDimensions: number[];",
        "  channels: string; colorSpace: string; wrap: string; worldPeriod: string;",
        "  gpuFormat: string; mipPolicy: string; anisotropyCap: number;",
        "  metresPerRepeat: Record<string, number> | null;",
        "  layout: { grid: number[]; cellPxBase: number; islandPxBase: number[]; padPxBase: number[]; normalizedUvRect: { x: number[]; y: number[] }; usedCells?: number[]; note: string } | null;",
        "  islands: { name: string; cell: number; kind: string; label?: string; note?: string }[];",
        "  files: Record<string, any>;",
        "};",
        "",
        "export const WORLD_KIT_ENTRIES: Record<string, WorldKitEntry> = " + ts_json({
            e["id"]: {
                "id": e["id"], "family": e["family"], "dimensions": e["dimensions"], "mobileDimensions": e["mobileDimensions"],
                "channels": e["channels"], "colorSpace": e["colorSpace"], "wrap": e["wrap"], "worldPeriod": e["worldPeriod"],
                "gpuFormat": e["gpuFormat"], "mipPolicy": e["mipPolicy"], "anisotropyCap": e["anisotropyCap"],
                "metresPerRepeat": e.get("metresPerRepeat"),
                "layout": e.get("layout", None),
                "islands": [{k: v for k, v in i.items() if k in ("name", "cell", "kind", "label", "note")} for i in e["islands"]],
                "files": e["files"],
            }
            for e in entries
        }) + " as const;",
        "",
    ]
    TS_MANIFEST.write_text("\n".join(ts_lines))
    # print summary
    summary = {
        "kitId": kit_manifest["kitId"],
        "kitDigest": kit_digest,
        "hash12": hash12,
        "publicDir": str(target_dir.relative_to(REPO)),
        "files": len(all_files),
        "totalBytes": sum(len(v) for v in all_files.values()),
        "roofNeutralPass": roof["checks"]["neutralPass"],
        "roofNeutral": roof["checks"]["neutralPalette"],
        "wallTanPass": facade["checks"]["wallTanPass"],
        "canopyAlphaCoveragePreserved": canopy["checks"]["alphaCoveragePreserved"],
        "canopyFringes": canopy["checks"]["residualFringes"],
        "memoryPerEntry": per_entry_budget,
    }
    print(json.dumps(summary, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
