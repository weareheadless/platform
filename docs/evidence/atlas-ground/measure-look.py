#!/usr/bin/env python3
"""R6: V2 (L*, a*, b*) at both day poses on the LOOK pass — the page as it ships, miniature ON.

    python3 docs/evidence/atlas-ground/measure-look.py <evidenceDir>

The masks and the registration are the colour pass's (`compare-after/masks`, produced by
`scripts/compare-art-reference.mjs` at the same two cameras): the miniature layer is a
screen-space grade, it moves no geometry, so the land mask of the sharp frame is the look
frame's land mask pixel for pixel. The reference is registered exactly as the palette round's
report did it (same bounded affine fit, same masks), so a V2 number here and a V2 number there
are the same measurement on a differently graded frame.

Writes `<evidenceDir>/look-v2.json` and prints one line per pose and channel.
"""
import importlib.util
import json
import os
import sys

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.abspath(os.path.join(HERE, "..", "..", ".."))
spec = importlib.util.spec_from_file_location("car", os.path.join(REPO, "scripts", "compare-art-reference.py"))
car = importlib.util.module_from_spec(spec)
spec.loader.exec_module(car)

evidence = os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else HERE)
masks_dir = os.path.join(evidence, "compare-after", "masks")
e = car.PARAMS["mask_erode_px"]
POSES = ["01-close-day", "02-coast-day"]
REF = {p: os.path.join(REPO, "docs/art-direction/concepts", f"{p}.png") for p in POSES}
SHOT = {p: os.path.join(evidence, f"after-{p.replace('-day', '')}-look.jpg") for p in POSES}
# the colour pass's own frames, to show the two passes side by side
SHARP = {p: os.path.join(evidence, "compare-after", f"app-{p}.jpg") for p in POSES}

out = {"query": "default page (miniature on)", "poses": {}}
for p in POSES:
    app = car.load_rgb(SHOT[p])
    H, W = app.shape[:2]
    ref = car.load_rgb(REF[p], (W, H))
    ground = car.load_mask(os.path.join(masks_dir, f"{p}-ground.png"), (W, H))
    sea = car.load_mask(os.path.join(masks_dir, f"{p}-sea.png"), (W, H))
    bld = car.load_mask(os.path.join(masks_dir, f"{p}-buildings.png"), (W, H))
    sea_g = sea & ground
    bld_g = bld & ~sea_g
    ref_r, inside, prm = car.register_reference(ref, sea_g, bld_g, False)
    lab_look = car.srgb_to_lab(app)
    lab_sharp = car.srgb_to_lab(car.load_rgb(SHARP[p]))
    lab_ref = car.srgb_to_lab(ref_r)
    land = car.erode(ground & ~sea, e) & inside
    row = {"camera": None, "register": prm, "look": {}, "sharp": {}, "ref": {}}
    for name, lab in (("look", lab_look), ("sharp", lab_sharp), ("ref", lab_ref)):
        mean = lab[land].mean(0)
        row[name] = {"L": round(float(mean[0]), 2), "a": round(float(mean[1]), 2), "b": round(float(mean[2]), 2)}
    row["land_px"] = int(land.sum())
    out["poses"][p] = row
    dl = row["look"]["L"] - row["ref"]["L"]
    da = row["look"]["a"] - row["ref"]["a"]
    db = row["look"]["b"] - row["ref"]["b"]
    print(f"{p}: look L* {row['look']['L']:6.2f} a* {row['look']['a']:6.2f} b* {row['look']['b']:6.2f}  "
          f"ref L* {row['ref']['L']:6.2f} a* {row['ref']['a']:6.2f} b* {row['ref']['b']:6.2f}  "
          f"d L {dl:+.2f} a {da:+.2f} b {db:+.2f}   (sharp L* {row['sharp']['L']:6.2f} a* {row['sharp']['a']:6.2f} b* {row['sharp']['b']:6.2f})")

json.dump(out, open(os.path.join(evidence, "look-v2.json"), "w"), indent=1)
