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

SIZE = 512
SEAM_TARGET = 1.25
HEAL_RATIO = 1.15
HEAL_WIDTH = 48  # pixels at 512px; symmetric cross-fade band per edge

# Rec.709 luma weights applied to 8-bit RGB.
LUMA = np.array([0.2126, 0.7152, 0.0722], dtype=np.float64)

SHEETS = [
    # key, raw file, runtime file, kind, strength, webp quality, alpha step
    ("wall", "wall-plaster.png", "wall-detail.webp", "detail", 0.55, 82, 6),
    ("roof", "roof-concrete.png", "roof-detail.webp", "detail", 0.50, 82, 9),
    ("canopy", "canopy-foliage.png", "canopy-foliage.webp", "canopy", None, 82, 1),
    ("ground", "ground-sand.png", "ground-sand.webp", "opaque", None, 82, 1),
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


def make_detail(rgb512: np.ndarray, strength: float, alpha_step: int = 1) -> np.ndarray:
    """RGBA multiplicative detail overlay (black/white with alpha).

    `alpha_step` quantises the stored 8-bit alpha (to keep lossless WebP
    within the 256 KiB runtime budget); 1 keeps it unquantised. RGB always
    stays pure black (darken) or pure white (lighten).
    """
    lum = rec709_luma(rgb512)
    mean = float(lum.mean())
    ratio = lum / mean if mean > 0 else np.ones_like(lum)
    pert = np.clip((ratio - 1.0) * strength, -0.35, 0.35)
    raw_alpha = np.abs(pert) * 255.0
    if alpha_step > 1:
        raw_alpha = np.round(raw_alpha / alpha_step) * alpha_step
    alpha = np.clip(np.round(raw_alpha), 0, 255).astype(np.uint8)
    out = np.zeros((*pert.shape, 4), dtype=np.uint8)
    white = np.where(pert < 0.0, 0, 255).astype(np.uint8)
    out[..., 0] = white
    out[..., 1] = white
    out[..., 2] = white
    out[..., 3] = alpha
    return out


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
            rgba = make_detail(healed, strength, alpha_step)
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
