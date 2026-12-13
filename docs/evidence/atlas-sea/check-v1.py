#!/usr/bin/env python3
"""Fast V.1 proxy for one captured pose, with the instrument's own code.

    python3 docs/evidence/atlas-sea/check-v1.py <app.png> <pose 01|02> <maskDir> <ref.png> <tx> <ty> <sx> <sy> <rot>

The reference is scaled to the capture size and registered with the affine params a compare run
already fitted (they do not depend on the app's colours, only on the masks), then the same
palette match runs over the whole frame, the sea and the ground. Numbers agree with
`report.json` to ~0.05; it is for choosing a palette before spending a compare on it.
"""
import importlib.util
import json
import os
import sys

import numpy as np

spec = importlib.util.spec_from_file_location("car", os.path.join(os.path.dirname(__file__), "..", "..", "..", "scripts", "compare-art-reference.py"))
car = importlib.util.module_from_spec(spec)
spec.loader.exec_module(car)

app_png, pose, mask_dir, ref_png = sys.argv[1:5]
tx, ty, sx, sy, rot = [float(v) for v in sys.argv[5:10]]
stem = {"01": "01-close-day", "02": "02-coast-day"}[pose]

app = car.load_rgb(app_png)
H, W = app.shape[:2]
ref = car.load_rgb(ref_png, (W, H))
A = car._affine([tx, ty, sx, sy, rot], W, H, W)
ref = car.cv2.warpAffine(ref, A, (W, H), flags=car.cv2.INTER_LANCZOS4 | car.cv2.WARP_INVERSE_MAP, borderMode=car.cv2.BORDER_REPLICATE)
inside = car.cv2.warpAffine(np.ones((H, W), np.uint8), A, (W, H), flags=car.cv2.INTER_NEAREST | car.cv2.WARP_INVERSE_MAP, borderMode=car.cv2.BORDER_CONSTANT, borderValue=0) > 0

sea = car.load_mask(os.path.join(mask_dir, f"{stem}-sea.png"), (W, H)) & car.load_mask(os.path.join(mask_dir, f"{stem}-ground.png"), (W, H))
ground = car.load_mask(os.path.join(mask_dir, f"{stem}-ground.png"), (W, H))
e = car.PARAMS["mask_erode_px"]
valid = inside
sea_m = car.erode(sea, e) & valid
land = car.erode(ground & ~sea, e) & valid
ground_only = car.erode(land, e)

lab_a = car.srgb_to_lab(app)
lab_r = car.srgb_to_lab(ref)
out = {}
for name, mask in [("whole", valid), ("sea", sea_m), ("ground", ground_only)]:
    pm = car.palette_match(lab_a, lab_r, mask, car.PARAMS["kmeans_k"], car.PARAMS["kmeans_seed"])
    out[f"V1.{name}"] = {"dE": round(pm["mean_dE"], 2), "sw": round(pm["share_weighted_dE"], 2)}
out["app_sea_L"] = round(float(lab_a[..., 0][sea_m].mean()), 1)
print(json.dumps(out, indent=1))
