#!/usr/bin/env python3
"""Deterministic offline builder for the Atlas material kit.

Reads the four approved generative-AI raw material sheets from
docs/evidence/ai-map/materials/raw/ and writes 512x512 seamless WebP runtime
sheets into front/public/atlas-materials/<kitHash>/ plus the TypeScript
manifest front/src/designs/atlas/lib/materials-manifest.ts.

Rebuild (from repository root):
    python3 front/scripts/atlas-materials/build_kit.py

Idempotent: unchanged inputs produce byte-identical outputs and the same hash.
"""

from __future__ import annotations

import hashlib
import io
import json
import re
import shutil
import sys
import tempfile
from pathlib import Path

import numpy as np
from PIL import Image

REPO = Path(__file__).resolve().parents[3]
RAW_DIR = REPO / "docs" / "evidence" / "ai-map" / "materials" / "raw"
PUBLIC_ROOT = REPO / "front" / "public" / "atlas-materials"
MANIFEST_PATH = REPO / "front" / "src" / "designs" / "atlas" / "lib" / "materials-manifest.ts"
PREVIEW_DIR = REPO / "docs" / "evidence" / "ai-map" / "materials" / "prototype"
PREVIEW_PATH = PREVIEW_DIR / "kit-v2-preview.jpg"
TILE_PREVIEW_PATH = PREVIEW_DIR / "kit-v2-tile-preview.jpg"

SIZE = 512
SEAM_TARGET = 1.25
HEAL_RATIO = 1.15
HEAL_WIDTH = 48  # pixels at 512px; symmetric cross-fade band per edge

# Rec.709 luma weights applied to 8-bit RGB.
LUMA = np.array([0.2126, 0.7152, 0.0722], dtype=np.float64)

SHEETS = [
    # key, raw file, runtime file, kind, strength, webp quality, alpha step
    # R10 materials v2: the raw sheets are very smooth, so the builder combines the
    # raw luminance ratio with a deterministic tileable multi-octave weathering
    # field and stores signed perturbation as black/white RGBA (clipped +-0.55).
    ("wall", "wall-plaster.png", "wall-detail.webp", "detail", 0.55, 82, 14),
    ("roof", "roof-concrete.png", "roof-detail.webp", "detail", 0.55, 82, 16),
    ("canopy", "canopy-foliage.png", "canopy-foliage.webp", "canopy", None, 64, 1),
    ("ground", "ground-sand.png", "ground-sand.webp", "opaque", None, 64, 1),
]


def rec709_luma(rgb: np.ndarray) -> np.ndarray:
    return rgb[..., :3].astype(np.float64) @ LUMA


def seam_ratios(arr: np.ndarray) -> dict[str, float]:
    """Return left/right (x) and top/bottom (y) wrap-seam jump ratios.

    Ratio = mean |last-first edge difference| / mean |interior neighbour
    difference| along the same axis. 1.0 means the seam is statistically
    indistinguishable from the interior.
    """
    a = arr.astype(np.float64)
    if a.ndim == 2:
        a = a[..., None]
    interior_x = np.abs(np.diff(a, axis=1)).mean()
    interior_y = np.abs(np.diff(a, axis=0)).mean()
    seam_x = np.abs(a[:, 0] - a[:, -1]).mean()
    seam_y = np.abs(a[0, :] - a[-1, :]).mean()
    return {
        "x": float(seam_x / interior_x) if interior_x > 0 else 1.0,
        "y": float(seam_y / interior_y) if interior_y > 0 else 1.0,
    }


def wrap_crossfade_axis(arr: np.ndarray, axis: int, width: int) -> np.ndarray:
    """Symmetric cross-fade across the wrap seam along one axis.

    The seam-adjacent pair (index 0 / index n-1) is averaged equally (so the
    seam jump becomes zero) and the blend weight tapers to zero over `width`
    pixels into the interior, leaving the rest of the tile untouched.
    """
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


def heal_seam(rgb: np.ndarray, width: int = HEAL_WIDTH) -> np.ndarray:
    out = wrap_crossfade_axis(rgb, axis=1, width=width)
    out = wrap_crossfade_axis(out, axis=0, width=width)
    return out


def periodic_noise(n: int, lattice: int, seed: int) -> np.ndarray:
    """Tileable smooth value noise: a lattice that wraps at the tile edge."""
    rng = np.random.default_rng(seed)
    grid = rng.random((lattice, lattice))
    y, x = np.mgrid[0:n, 0:n].astype(np.float64)
    fx, fy = x * lattice / n, y * lattice / n
    x0 = np.floor(fx).astype(np.int64) % lattice
    y0 = np.floor(fy).astype(np.int64) % lattice
    x1, y1 = (x0 + 1) % lattice, (y0 + 1) % lattice
    tx, ty = fx - np.floor(fx), fy - np.floor(fy)
    tx = tx * tx * (3.0 - 2.0 * tx)
    ty = ty * ty * (3.0 - 2.0 * ty)
    return (
        grid[y0, x0] * (1.0 - tx) * (1.0 - ty)
        + grid[y0, x1] * tx * (1.0 - ty)
        + grid[y1, x0] * (1.0 - tx) * ty
        + grid[y1, x1] * tx * ty
    )


DETAIL_CFG = {
    "wall": {"raw_gain": 2.2, "macro_amp": 0.26, "seed": 101, "stain_seed": 202},
    "roof": {"raw_gain": 1.25, "macro_amp": 0.34, "seed": 303, "stain_seed": 404},
}

OCTAVES = [(170.0, 0.42), (73.0, 0.30), (34.0, 0.18), (15.0, 0.10)]
STAIN = [(240.0, 0.65), (110.0, 0.35)]


def macro_field(n: int, seed: int, stain_seed: int) -> np.ndarray:
    """Deterministic periodic multi-octave weathering field in [-1, 1]."""
    octaves = np.zeros((n, n), dtype=np.float64)
    for i, (wavelength, weight) in enumerate(OCTAVES):
        lattice = max(1, int(round(n / wavelength)))
        octaves += weight * ((periodic_noise(n, lattice, seed + i * 101) - 0.5) * 2.0)
    stain = np.zeros((n, n), dtype=np.float64)
    for i, (wavelength, weight) in enumerate(STAIN):
        lattice = max(1, int(round(n / wavelength)))
        stain += weight * ((periodic_noise(n, lattice, stain_seed + i * 101) - 0.5) * 2.0)
    # Contrast-stretch the blend so the macro patches use the full [-1, 1]
    # range instead of clustering near zero (the raw octave blend has std ~0.2).
    return np.clip((0.75 * octaves + 0.45 * stain) * 4.0, -1.0, 1.0)


def make_detail(rgb512: np.ndarray, strength: float, alpha_step: int = 1, key: str = "wall") -> tuple[np.ndarray, dict]:
    """RGBA multiplicative detail overlay (black/white with alpha).

    Starts from the healed sheet's luminance ratio dev = lum/mean - 1, adds a
    deterministic tileable macro field m in [-1, 1], and stores the signed
    perturbation p = clip(dev*rawGain + m*macroAmp, -0.55, 0.55). RGB is pure
    black (p < 0) or pure white (p >= 0); alpha = |p|*255 quantised to
    `alpha_step` and clamped to 255.
    """
    lum = rec709_luma(rgb512)
    mean = float(lum.mean())
    dev = lum / mean - 1.0 if mean > 0 else np.zeros_like(lum)
    cfg = DETAIL_CFG[key]
    n = rgb512.shape[0]
    m = macro_field(n, cfg["seed"], cfg["stain_seed"])
    p = np.clip(dev * cfg["raw_gain"] + m * cfg["macro_amp"], -0.55, 0.55)
    raw_alpha = np.abs(p) * 255.0
    if alpha_step > 1:
        raw_alpha = np.round(raw_alpha / alpha_step) * alpha_step
    alpha = np.clip(np.round(raw_alpha), 0, 255).astype(np.uint8)
    out = np.zeros((*p.shape, 4), dtype=np.uint8)
    white = np.where(p < 0.0, 0, 255).astype(np.uint8)
    out[..., 0] = white
    out[..., 1] = white
    out[..., 2] = white
    out[..., 3] = alpha
    ap = np.abs(p)
    stats = {
        "absP_p5": round(float(np.percentile(ap, 5)), 4),
        "absP_p50": round(float(np.percentile(ap, 50)), 4),
        "absP_p95": round(float(np.percentile(ap, 95)), 4),
        "absP_max": round(float(ap.max()), 4),
    }
    return out, stats


def normalise_canopy(rgb512: np.ndarray) -> np.ndarray:
    """Normalise mean Rec.709 luminance to 0.55 (0..255 scale), keep hue."""
    target = 0.55 * 255.0
    rgb = rgb512.astype(np.float64)
    for _ in range(3):
        lum_mean = float(rec709_luma(rgb).mean())
        if lum_mean <= 0:
            break
        rgb = np.clip(rgb * (target / lum_mean), 0.0, 255.0)
    return np.round(rgb).astype(np.uint8)


def save_webp(path: Path, image: Image.Image, quality: int) -> None:
    if image.mode == "RGBA":
        # Lossless preserves the pure black/white RGB channels of the detail
        # overlay without ringing; libwebp's alpha cleanup discards RGB where
        # alpha is zero and the pre-quantised alpha keeps the file small.
        image.save(path, format="WEBP", lossless=True, method=6, quality=quality)
    else:
        image.save(path, format="WEBP", quality=quality, method=6, minimize_size=False)


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def build(temp_dir: Path) -> dict:
    metadata: dict[str, dict] = {}
    raw_info: dict[str, dict] = {}
    outputs: dict[str, bytes] = {}

    for key, raw_name, out_name, kind, strength, quality, alpha_step in SHEETS:
        raw_path = RAW_DIR / raw_name
        if not raw_path.exists():
            raise FileNotFoundError(f"Missing raw sheet: {raw_path}")
        with Image.open(raw_path) as im:
            raw_rgb_im = im.convert("RGB")
            raw_arr = np.asarray(raw_rgb_im, dtype=np.uint8)
        raw_sha = sha256_bytes(raw_path.read_bytes())
        raw_mean_lum = float(rec709_luma(raw_arr).mean())
        raw_seam = seam_ratios(raw_arr)

        # Downscale to 512x512 RGB. LANCZOS is deterministic for fixed input
        # and Pillow version; metadata is stripped by the WebP save.
        small = raw_rgb_im.resize((SIZE, SIZE), Image.Resampling.BILINEAR)
        small_arr = np.asarray(small, dtype=np.uint8)
        pre_seam = seam_ratios(small_arr)

        healed = small_arr
        healed_flag = False
        if max(pre_seam["x"], pre_seam["y"]) > HEAL_RATIO:
            healed_f = heal_seam(small_arr.astype(np.float64))
            healed = np.round(healed_f).astype(np.uint8)
            healed_flag = True
        work_seam = seam_ratios(healed)

        out_path = temp_dir / out_name
        if kind == "detail":
            assert strength is not None
            rgba, detail_stats = make_detail(healed, strength, alpha_step, key)
            save_webp(out_path, Image.fromarray(rgba, mode="RGBA"), quality)
            # Seam measured on the stored alpha channel (the visible
            # perturbation) after the lossless WebP round-trip.
            with Image.open(out_path) as saved:
                saved_rgba = np.asarray(saved.convert("RGBA"), dtype=np.uint8)
            post_seam = seam_ratios(saved_rgba[..., 3])
        elif kind == "canopy":
            rgb = normalise_canopy(healed)
            save_webp(out_path, Image.fromarray(rgb, mode="RGB"), quality)
            with Image.open(out_path) as saved:
                saved_rgb = np.asarray(saved.convert("RGB"), dtype=np.uint8)
            post_seam = seam_ratios(saved_rgb)
        else:  # opaque
            save_webp(out_path, Image.fromarray(healed, mode="RGB"), quality)
            with Image.open(out_path) as saved:
                saved_rgb = np.asarray(saved.convert("RGB"), dtype=np.uint8)
            post_seam = seam_ratios(saved_rgb)

        data = out_path.read_bytes()
        outputs[out_name] = data
        with Image.open(out_path) as saved:
            dims = list(saved.size)
            mode = saved.mode

        metadata[key] = {
            "file": out_name,
            "bytes": len(data),
            "sha256": sha256_bytes(data),
            "dimensions": dims,
            "mode": mode,
            "meanLum_raw": round(raw_mean_lum, 3),
            "meanLum": raw_mean_lum,
            "raw_seam": raw_seam,
            "resized_seam": pre_seam,
            "healed": healed_flag,
            "work_seam": work_seam,
            "post_seam": post_seam,
        }
        raw_info[key] = {
            "raw_file": raw_name,
            "raw_sha256": raw_sha,
            "raw_dimensions": [raw_arr.shape[1], raw_arr.shape[0]],
            "raw_mean_lum": round(raw_mean_lum, 3),
        }

        if kind == "detail":
            metadata[key]["detailStats"] = detail_stats

        # Extra metadata reused by manifest/README.
        if kind == "canopy":
            mean_rgb = [round(float(v), 2) for v in saved_rgb.reshape(-1, 3).mean(axis=0)]
            metadata[key]["meanRGB"] = mean_rgb
            metadata[key]["meanLum_saved"] = round(float(rec709_luma(saved_rgb).mean()), 3)

    # Content-addressed hash over sorted "filename:size:sha256" entries.
    lines = sorted(
        f"{name}:{len(data)}:{sha256_bytes(data)}" for name, data in outputs.items()
    )
    digest = sha256_bytes(("\n".join(lines) + "\n").encode("utf-8"))
    kit_hash = digest[:12]
    return {
        "hash": kit_hash,
        "hash_input": lines,
        "outputs": outputs,
        "metadata": metadata,
        "raw_info": raw_info,
    }


def write_manifest(result: dict) -> str:
    h = result["hash"]
    base = f"/atlas-materials/{h}/"
    meta = result["metadata"]
    lines = [
        "// Generated by front/scripts/atlas-materials/build_kit.py — do not edit by hand.",
        "// Runtime sheets live in front/public" + base + " and are fetched on demand.",
        "export const MATERIAL_KIT = {",
        f'  hash: "{h}",',
        f'  base: "{base}",',
        "  sheets: {",
    ]
    for key in ("wall", "roof", "canopy", "ground"):
        m = meta[key]
        file = m["file"]
        url = f"{base}{file}"
        lines.append(f"    {key}: {{")
        lines.append(f'      file: "{file}",')
        lines.append(f'      url: "{url}",')
        lines.append(f"      width: {m['dimensions'][0]},")
        lines.append(f"      height: {m['dimensions'][1]},")
        lines.append(f"      bytes: {m['bytes']},")
        if key == "canopy":
            mr, mg, mb = m["meanRGB"]
            lines.append(f"      meanRGB: [{mr}, {mg}, {mb}],")
            lines.append("      format: \"rgb-opaque\",")
            lines.append("      note: \"opaque RGB runtime sheet, natural green hue variation, mean luminance normalised to 0.55\",")
        else:
            lines.append(f"      meanLum: {m['meanLum_raw']},")
        lines.append("    },")
    lines.append("  },")
    lines.append("} as const;")
    lines.append("")
    return "\n".join(lines)


def composite_over(rgba: np.ndarray, swatch_rgb: tuple[int, int, int]) -> Image.Image:
    arr = rgba.astype(np.float64)
    alpha = arr[..., 3:4] / 255.0
    base = np.array(swatch_rgb, dtype=np.float64)
    rgb = arr[..., :3] * alpha + base * (1.0 - alpha)
    return Image.fromarray(np.clip(np.round(rgb), 0, 255).astype(np.uint8), mode="RGB")


def tile_2x2(image: Image.Image) -> Image.Image:
    w, h = image.size
    out = Image.new("RGB", (w * 2, h * 2))
    for ty in range(2):
        for tx in range(2):
            out.paste(image, (tx * w, ty * h))
    return out


def write_previews(result: dict) -> None:
    """Write deterministic 2x2 tiled visual previews of the runtime kit."""
    outputs = result["outputs"]
    images = {}
    for name in ("wall-detail.webp", "roof-detail.webp", "canopy-foliage.webp", "ground-sand.webp"):
        with Image.open(io.BytesIO(outputs[name])) as im:
            images[name] = im.convert("RGBA")

    panels = [
        composite_over(np.asarray(images["wall-detail.webp"], dtype=np.uint8), (0xD9, 0xC0, 0x9A)),
        composite_over(np.asarray(images["roof-detail.webp"], dtype=np.uint8), (0x8E, 0x8B, 0x85)),
        images["canopy-foliage.webp"].convert("RGB"),
        images["ground-sand.webp"].convert("RGB"),
    ]
    # Four panels, each sheet tiled 2x2 (half-scale) so every seam is visible.
    panel_size = 512
    preview = Image.new("RGB", (panel_size * 2, panel_size * 2))
    for i, panel in enumerate(panels):
        small = panel.resize((panel_size // 2, panel_size // 2), Image.Resampling.LANCZOS)
        tiled = tile_2x2(small).resize((panel_size, panel_size), Image.Resampling.NEAREST)
        preview.paste(tiled, ((i % 2) * panel_size, (i // 2) * panel_size))
    PREVIEW_DIR.mkdir(parents=True, exist_ok=True)
    preview.save(PREVIEW_PATH, format="JPEG", quality=90, subsampling=0)

    # Full-resolution 2x2 tile previews of wall and roof over their swatches.
    wall_tile = tile_2x2(panels[0])
    roof_tile = tile_2x2(panels[1])
    combined = Image.new("RGB", (wall_tile.width + roof_tile.width, wall_tile.height))
    combined.paste(wall_tile, (0, 0))
    combined.paste(roof_tile, (wall_tile.width, 0))
    combined.save(TILE_PREVIEW_PATH, format="JPEG", quality=90, subsampling=0)


def main() -> int:
    with tempfile.TemporaryDirectory(prefix="atlas-materials-") as td:
        tmp = Path(td)
        result = build(tmp)
        h = result["hash"]
        target = PUBLIC_ROOT / h

        # Copy processed runtime files into the content-addressed directory.
        target.mkdir(parents=True, exist_ok=True)
        for name, data in result["outputs"].items():
            dest = target / name
            if not dest.exists() or dest.read_bytes() != data:
                dest.write_bytes(data)

        # Remove stale hashed directories previously created here.
        removed = []
        if PUBLIC_ROOT.exists():
            for child in PUBLIC_ROOT.iterdir():
                if (
                    child.is_dir()
                    and re.fullmatch(r"[0-9a-f]{12}", child.name)
                    and child.name != h
                ):
                    shutil.rmtree(child)
                    removed.append(child.name)

        manifest = write_manifest(result)
        MANIFEST_PATH.parent.mkdir(parents=True, exist_ok=True)
        MANIFEST_PATH.write_text(manifest, encoding="utf-8")
        write_previews(result)

    total_bytes = sum(m["bytes"] for m in result["metadata"].values())
    report = {
        "kitHash": h,
        "hashInput": result["hash_input"],
        "totalRuntimeBytes": total_bytes,
        "totalRuntimeKiB": round(total_bytes / 1024.0, 2),
        "budgetKiB": 256,
        "budgetOk": total_bytes <= 256 * 1024,
        "staleDirsRemoved": removed,
        "sheets": {},
    }
    for key in ("wall", "roof", "canopy", "ground"):
        m = result["metadata"][key]
        r = result["raw_info"][key]
        report["sheets"][key] = {
            "rawFile": r["raw_file"],
            "runtimeFile": m["file"],
            "dimensions": m["dimensions"],
            "mode": m["mode"],
            "bytes": m["bytes"],
            "sha256": m["sha256"],
            "rawSha256": r["raw_sha256"],
            "rawMeanLum": r["raw_mean_lum"],
            "seamBeforeRaw": {k: round(v, 3) for k, v in m["raw_seam"].items()},
            "seamAfterResize": {k: round(v, 3) for k, v in m["resized_seam"].items()},
            "healed": m["healed"],
            "seamAfter": {k: round(v, 3) for k, v in m["post_seam"].items()},
            "seamOk": max(m["post_seam"].values()) <= SEAM_TARGET,
        }
        if key in ("wall", "roof"):
            report["sheets"][key]["detailStats"] = m["detailStats"]
        if key == "canopy":
            report["sheets"][key]["meanRGB"] = m["meanRGB"]
            report["sheets"][key]["meanLumSaved"] = m["meanLum_saved"]

    print(json.dumps(report, indent=2))

    ok = report["budgetOk"] and all(s["seamOk"] for s in report["sheets"].values())
    if not report["budgetOk"]:
        print("ERROR: runtime kit exceeds 256 KiB", file=sys.stderr)
    for key, s in report["sheets"].items():
        if not s["seamOk"]:
            print(f"ERROR: {key} seam ratio exceeds {SEAM_TARGET}", file=sys.stderr)
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
