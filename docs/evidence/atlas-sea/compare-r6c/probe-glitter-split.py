#!/usr/bin/env python3
"""Report the share of all sea glitter pixels that fall on the anti-sun half of the frame.

Usage: python3 probe-glitter-split.py APP_IMAGE SEA_MASK sun-left|sun-right
The mask is the instrument's app sea mask; glitter is its own L* > 90 threshold.

The instrument's V7.glitter_pct counts every sea pixel above L* 90, and the surf line is
whiter than that threshold, so its number is partly foam. This probe reports both: "raw"
(the instrument's own definition, shore included) and "glints" (14 px or more inside the
sea mask, which leaves the surf/shelf band out). The anti-sun share is only meaningful on
the second: foam runs the whole width of the coast and is not glitter.
"""
import importlib.util
import sys

import cv2
import numpy as np

spec = importlib.util.spec_from_file_location("compare_art", "/home/admin/hp-atlas-living-light/scripts/compare-art-reference.py")
compare = importlib.util.module_from_spec(spec)
spec.loader.exec_module(compare)

if len(sys.argv) != 4 or sys.argv[3] not in {"sun-left", "sun-right"}:
    raise SystemExit(__doc__)

image_path, mask_path, sun_half = sys.argv[1:]
image = compare.load_rgb(image_path)
height, width = image.shape[:2]
sea = compare.load_mask(mask_path, (width, height))
L = compare.srgb_to_lab(image)[..., 0]
xs = np.arange(width)[None, :]
sun = xs >= width / 2 if sun_half == "sun-right" else xs < width / 2
dist = cv2.distanceTransform(sea.astype(np.uint8), cv2.DIST_L2, 5)


def report(name, mask):
    glitter = mask & (L > compare.PARAMS["glitter_L"])
    total = int(glitter.sum())
    anti = int((glitter & ~sun).sum())
    sunside = mask & sun
    return {
        "set": name,
        "glitter_pixels_all_sea": total,
        "glitter_pixels_anti_sun": anti,
        "anti_sun_share_pct": round(100 * anti / total, 4) if total else None,
        "sun_side_share_pct": round(100 * float(glitter[sunside].sum()) / max(1, int(sunside.sum())), 4),
    }


print({
    "app": image_path,
    "sea_mask": mask_path,
    "sun_half": sun_half.removeprefix("sun-"),
    "raw": report("sea mask", sea),
    "glints": report("14 px inside the sea", sea & (dist > 14)),
})
