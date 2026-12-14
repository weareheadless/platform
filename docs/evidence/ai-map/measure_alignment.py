#!/usr/bin/env python3
"""Measure candidate framing drift against the frozen control frame.

Uses SIFT matches + a robust full affine fit (control -> candidate), then reports
how far each landmark from review/landmarks.json moves under that global fit.
This is an automated framing check, not a substitute for visual inspection.
"""
import json
from pathlib import Path

import cv2
import numpy as np

HERE = Path(__file__).resolve().parent
CONTROL = HERE / "control/01-app.png"
LANDMARKS = HERE / "review/landmarks.json"
CANDS = {
    "A": "candidate-A-enhanced.png",
    "B": "candidate-B-illustration.png",
    "C": "candidate-C-cinematic.png",
}
W, H = 1440, 833
WIDTH_TOL = 0.01 * W
FOCUS_TOL = 0.005 * W

ctrl = cv2.imread(str(CONTROL), 0)
assert ctrl is not None and ctrl.shape == (H, W), ctrl.shape if ctrl is not None else "missing control"
sift = cv2.SIFT_create(nfeatures=4000)
k1, d1 = sift.detectAndCompute(ctrl, None)
pts = json.loads(LANDMARKS.read_text())["points"]
result = {
    "schema": "ai-map-alignment/1",
    "method": "SIFT matches + cv2.estimateAffine2D (RANSAC 2px); landmark displacement is the affine-mapped control point vs the same normalized coordinate in the candidate",
    "frame": {"width": W, "height": H},
    "normalization": "raw 1536x864 candidates scaled uniformly to 1481x833, then centered horizontally cropped 20px left / 21px right to 1440x833; same transform for A/B/C, no local warp",
    "thresholds": {"landmark_within_width_fraction": 0.01, "focus_within_width_fraction": 0.005, "min_landmarks_within": 9},
    "candidates": {},
}
for key, filename in CANDS.items():
    im = cv2.imread(str(HERE / filename), 0)
    assert im is not None and im.shape == (H, W), filename
    k2, d2 = sift.detectAndCompute(im, None)
    matches = [m for m, n in cv2.BFMatcher().knnMatch(d1, d2, k=2) if m.distance < 0.72 * n.distance]
    src = np.float32([k1[m.queryIdx].pt for m in matches])
    dst = np.float32([k2[m.trainIdx].pt for m in matches])
    M, inliers = cv2.estimateAffine2D(src, dst, method=cv2.RANSAC, ransacReprojThreshold=2.0)
    points_out = []
    for p in pts:
        x, y = p["x"] * W, p["y"] * H
        x2 = M[0, 0] * x + M[0, 1] * y + M[0, 2]
        y2 = M[1, 0] * x + M[1, 1] * y + M[1, 2]
        dist = float(np.hypot(x2 - x, y2 - y))
        points_out.append({
            "id": p["id"],
            "label": p["label"],
            "distance_px": round(dist, 2),
            "fraction_width": round(dist / W, 5),
            "within_1pct_width": bool(dist <= WIDTH_TOL),
        })
    within = sum(1 for p in points_out if p["within_1pct_width"])
    focus = next(p for p in points_out if p["id"] == "focus-centre")
    affine = {
        "sx": round(float(M[0, 0]), 5), "sy": round(float(M[1, 1]), 5),
        "shear_xy": round(float(M[0, 1]), 5), "shear_yx": round(float(M[1, 0]), 5),
        "tx": round(float(M[0, 2]), 2), "ty": round(float(M[1, 2]), 2),
    }
    result["candidates"][key] = {
        "file": filename,
        "matches": len(matches),
        "inliers": int(inliers.sum()),
        "affine": affine,
        "landmarks_within_1pct_width": within,
        "landmarks_total": len(points_out),
        "focus_within_0_5pct_width": bool(focus["distance_px"] <= FOCUS_TOL),
        "structural_gate_provisional": bool(within >= 9 and focus["distance_px"] <= FOCUS_TOL),
        "points": points_out,
    }
(HERE / "alignment.json").write_text(json.dumps(result, indent=2) + "\n")
print(json.dumps({k: {kk: vv for kk, vv in v.items() if kk != "points"} for k, v in result["candidates"].items()}, indent=2))
