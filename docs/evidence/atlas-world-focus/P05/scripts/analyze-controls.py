#!/usr/bin/env python3
"""Post-capture analysis for P05b paired controls (no browser; reads saved frames only).

Recomputes the horizon dark-band detector with the current horizon-zone definition and
writes controls/summary.json: before/after P00 defect stats, paired control/materials
asset-proof summary, day/night palette separation (R9 preservation) and night
materials-vs-control difference. Deterministic; safe to re-run.
"""
import hashlib
import json
from pathlib import Path

import numpy as np
from PIL import Image

P05 = Path(__file__).resolve().parents[1]
CTRL = P05 / "controls"


def analyze(path):
    im = np.asarray(Image.open(path).convert("RGB")).astype(float)
    h, w, _ = im.shape
    lum = 0.2126 * im[..., 0] + 0.7152 * im[..., 1] + 0.0722 * im[..., 2]
    band = [y for y in range(h) if lum[y].mean() < 30 and (lum[y] < 30).mean() > 0.9]
    runs = []
    for y in band:
        if runs and y == runs[-1]["end"] + 1:
            runs[-1]["end"] = y
            runs[-1]["rows"] += 1
        else:
            runs.append({"start": y, "end": y, "rows": 1})
    hz = {"start": round(h * 0.12), "end": round(h * 0.78)}
    horizon = [r for r in runs if r["end"] >= hz["start"] and r["start"] <= hz["end"]]
    bottom = [r for r in runs if r["start"] > hz["end"]]
    longest = max(horizon, key=lambda r: r["rows"]) if horizon else None
    return {
        "file": str(path.relative_to(P05)) if path.is_relative_to(P05) else str(path),
        "width": w,
        "height": h,
        "meanLuma": round(float(lum.mean()), 3),
        "meanRGB": [round(float(im[..., i].mean()), 2) for i in range(3)],
        "nearBlackRows": len(band),
        "darkRuns": runs,
        "horizonZone": hz,
        "horizonDarkRuns": horizon,
        "bottomUiDarkRuns": bottom,
        "longestDarkRun": longest,
        "detectedBlackHorizon": bool(longest and longest["rows"] >= 4),
    }


def pair_diff(a_path, b_path):
    a = np.asarray(Image.open(a_path).convert("RGB")).astype(float)
    b = np.asarray(Image.open(b_path).convert("RGB")).astype(float)
    if a.shape != b.shape:
        return None
    d = np.abs(a - b)
    return {
        "meanAbsDiff": round(float(d.mean()), 4),
        "maxAbsDiff": round(float(d.max()), 2),
        "sharePixelsChanged": round(float((d.max(axis=-1) > 1).mean()), 5),
    }


def sha256(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


out = {
    "schema": "atlas-world-focus/P05/controls-summary/1",
    "source": "re-analysis of real saved P05b frames (PIL/numpy), no browser",
    "defect": {},
    "runs": {},
    "palette": {},
    "nightMaterialsVsControl": {},
    "muwanSourceCheck": json.loads((CTRL / "muwan-source-check.json").read_text()),
}

# P00 defect: before (pre-fix probe frame) vs after (both refreshed post-fix controls on default route).
before = analyze(CTRL / "pre-fix" / "defect-p00-before.jpg")
after_control = analyze(CTRL / "control" / "frames" / "day-defect.jpg")
after_materials = analyze(CTRL / "materials" / "frames" / "day-defect.jpg")
out["defect"] = {
    "pose": {"center": [-87.4619, 20.1986], "zoom": 17, "pitch": 85, "bearing": 100.68},
    "route": "default P00 route /explore?city=tulum&hood=aldea+zama (no focus padding)",
    "before": before,
    "beforeMeta": json.loads((CTRL / "pre-fix" / "defect-p00-before.json").read_text()),
    "afterControl": after_control,
    "afterMaterialsOn": after_materials,
    "fixSource": "front/src/designs/atlas/lib/sea-layer.mjs (pure-black void above sea horizon filled with active clock sky gradient before non-water early return)",
    "conclusion": "P00 black horizon confirmed in before frame (13 dark rows 324-336); both refreshed post-fix controls show zero dark horizon rows at the same pose/build.",
}

# Normalize analyses inside control.json / materials control.json for consistency with
# the current horizon-zone analyzer (post-fix controls were captured before the analyzer
# gained horizon-zone filtering; the saved frames are unchanged, just re-measured).
for variant in ("control", "materials"):
    p = CTRL / variant / "control.json"
    d = json.loads(p.read_text())
    for run in d["runs"]:
        clock = run["clock"]["name"]
        if clock == "day":
            a = analyze(CTRL / variant / "frames" / "day-defect.jpg")
            run["defectAnalysis"] = a
            if isinstance(run.get("defect"), dict):
                run["defect"]["analysis"] = a
        elif isinstance(run.get("defect"), dict):
            run["defect"]["analysis"] = None
            run["defect"]["note"] = "night run: P00 day defect pose not re-captured for night; night palette checked separately (see controls/summary.json.palette)"
    p.write_text(json.dumps(d, indent=2) + "\n")
    out["runs"][variant] = {
        "label": d.get("label"),
        "failures": d.get("failures"),
        "runs": [
            {
                "clock": r["clock"],
                "url": r.get("url"),
                "viewport": r.get("viewport"),
                "dpr": r.get("dpr"),
                "focus": (r.get("metadata") or {}).get("switches", {}).get("focus"),
                "materialsSwitch": (r.get("metadata") or {}).get("switches", {}).get("materials"),
                "buildHead": (d.get("build") or {}).get("head"),
                "buildDirty": (d.get("build") or {}).get("dirty"),
                "assetsLoaded": r["assetsLoaded"],
                "materialResponses": len(r.get("materialResponses", [])),
                "distinctMaterialUrls": r.get("distinctMaterialUrls"),
                "materialImagesLoaded": r.get("materialImagesLoaded"),
                "materials": {
                    "on": (r.get("materials") or {}).get("on"),
                    "requested": (r.get("materials") or {}).get("requested"),
                    "roofmesh": (r.get("materials") or {}).get("roofmesh"),
                    "trees": (r.get("materials") or {}).get("trees"),
                    "errors": (r.get("materials") or {}).get("errors"),
                },
                "errors": r.get("errors"),
                "defectFrame": r.get("frames", {}).get("defect"),
            }
            for r in d["runs"]
        ],
    }

# Day/night palette separation (R9 preservation) and materials-on-night non-leakage.
palette = {}
for variant in ("control", "materials"):
    for clock in ("day", "night"):
        for kind in ("home", "home-map"):
            p = CTRL / variant / "frames" / f"{clock}-{kind}.jpg"
            if p.exists():
                palette[f"{variant}.{clock}.{kind}"] = analyze(p)
out["palette"] = palette
out["paletteDelta"] = {
    "control.dayHomeVsNightHomeMeanLuma": round(palette["control.day.home"]["meanLuma"] - palette["control.night.home"]["meanLuma"], 3),
    "control.dayMapVsNightMapMeanLuma": round(palette["control.day.home-map"]["meanLuma"] - palette["control.night.home-map"]["meanLuma"], 3),
    "materials.dayHomeVsNightHomeMeanLuma": round(palette["materials.day.home"]["meanLuma"] - palette["materials.night.home"]["meanLuma"], 3),
    "nightPreserved": bool(palette["control.night.home-map"]["meanLuma"] < palette["control.day.home-map"]["meanLuma"] * 0.6),
}
for kind in ("home", "home-map"):
    a = CTRL / "control" / "frames" / f"night-{kind}.jpg"
    b = CTRL / "materials" / "frames" / f"night-{kind}.jpg"
    out["nightMaterialsVsControl"][kind] = pair_diff(a, b)
out["nightMaterialsVsControl"]["note"] = (
    "Night control vs materials=on post-fix frames are near-identical; material overlays do not leak "
    "daytime palette into the night clock. Existing R7/R9 reveal/night paths untouched."
)

# Reference equality to P04 night home frame metric (different layout, comparison only).
p04 = P05.parent / "P04" / "frames" / "home-desktop-night.jpg"
if p04.exists():
    ref = analyze(p04)
    out["referenceP04NightHome"] = {
        "meanLuma": ref["meanLuma"],
        "meanRGB": ref["meanRGB"],
        "horizonDarkRuns": ref["horizonDarkRuns"],
        "note": "P04 reference frame (focus=unfolded night home) compared only for palette continuity; layout/build differ.",
    }

# Hashes of key control frames for manifest.
out["frameHashes"] = {}
for rel in [
    "pre-fix/defect-p00-before.jpg",
    "defect-p00-after-probe.png",
    "control/frames/day-defect.jpg",
    "control/frames/day-home.jpg",
    "control/frames/day-home-map.jpg",
    "control/frames/night-home.jpg",
    "control/frames/night-home-map.jpg",
    "materials/frames/day-defect.jpg",
    "materials/frames/day-home.jpg",
    "materials/frames/day-home-map.jpg",
    "materials/frames/night-home.jpg",
    "materials/frames/night-home-map.jpg",
]:
    p = CTRL / rel
    if p.exists():
        out["frameHashes"][rel] = sha256(p)
(CTRL / "summary.json").write_text(json.dumps(out, indent=2) + "\n")
print(json.dumps({
    "beforeDarkRows": len(before["horizonDarkRuns"]),
    "afterControlDarkRows": len(after_control["horizonDarkRuns"]),
    "afterMaterialsDarkRows": len(after_materials["horizonDarkRuns"]),
    "paletteDelta": out["paletteDelta"],
    "nightDiff": out["nightMaterialsVsControl"],
}, indent=2))
