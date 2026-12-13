#!/usr/bin/env python3
"""Measure the V.7 numbers on captured frames with the app's own masks from a compare run.

    python3 docs/evidence/atlas-sea/measure-sea.py <01.png> <02.png> <maskDir>

`maskDir` holds `<pose>-<group>.png` from `scripts/compare-art-reference.mjs`, e.g.
docs/evidence/atlas-ground/compare-r6b/masks. The metric code is the instrument's own, imported
from scripts/compare-art-reference.py, so a probe number and the report number agree.
"""
import importlib.util
import json
import os
import sys

import numpy as np

spec = importlib.util.spec_from_file_location("car", os.path.join(os.path.dirname(__file__), "..", "..", "..", "scripts", "compare-art-reference.py"))
car = importlib.util.module_from_spec(spec)
spec.loader.exec_module(car)

# The pose's sun is to the right of the frame at both bearings (the instrument's own test).
SUN_RIGHT = True


def load_mask(path, size):
	return car.erode(car.load_mask(path, size), car.PARAMS["mask_erode_px"])


def measure_pose(png, mask_dir, pose):
	rgb = car.load_rgb(png)
	H, W = rgb.shape[:2]
	lab = car.srgb_to_lab(rgb)
	names = {"01": "01-close-day", "02": "02-coast-day"}
	stem = names[pose]
	sea = load_mask(os.path.join(mask_dir, f"{stem}-sea.png"), (W, H))
	ground = load_mask(os.path.join(mask_dir, f"{stem}-ground.png"), (W, H))
	sea_m = sea & ground
	land = ground & ~sea
	xs = np.arange(W)[None, :].repeat(H, 0)
	sun_side = (xs >= W / 2) if SUN_RIGHT else (xs < W / 2)
	out = car.sea_metrics(lab, sea_m, land, sun_side)
	return {
		"hue": round(out["hue"], 2) if out.get("hue") is not None else None,
		"L": round(float(lab[..., 0][sea_m].mean()), 2) if sea_m.any() else None,
		"shallow_dL": round(out["shallow_dL"], 2) if out.get("shallow_dL") is not None else None,
		"glitter_pct": round(out["glitter_pct"], 3) if out.get("glitter_pct") is not None else None,
		"sea_px": out.get("sea_px"),
		"shore_px": out.get("shore_px_count"),
		"offshore_px": out.get("offshore_px_count"),
	}


def main():
	png01, png02, mask_dir = sys.argv[1:4]
	out = {}
	for pose, png in (("01", png01), ("02", png02)):
		if png and os.path.exists(png):
			out[pose] = measure_pose(png, mask_dir, pose)
	print(json.dumps(out, indent=1))


if __name__ == "__main__":
	main()
