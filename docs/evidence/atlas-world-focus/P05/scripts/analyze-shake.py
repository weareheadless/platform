#!/usr/bin/env python3
"""P05b low-zoom shake trace analysis (no browser).

Reads the real lowZoomShake trace (raw samples + tile data events) from
docs/evidence/atlas-world-focus/P05/clips/lowZoomShake/clip.json (or fixture.json fallback),
separates camera/model drift from projected fixed-ground-point steps, and correlates
projection steps with tile-add/load events. Writes clips/low-zoom-shake-analysis.json.

Visual shimmer remains UNVERIFIED on SwiftShader stills; this script only reports the
measured trace, never certifies motion.
"""
import json
from pathlib import Path

P05 = Path(__file__).resolve().parents[1]


def load_clip():
    cj = P05 / "clips" / "lowZoomShake" / "clip.json"
    if cj.exists():
        c = json.loads(cj.read_text())
        if isinstance(c.get("result"), dict) and "samples" in c["result"]:
            return c["result"], str(cj.relative_to(P05))
    fx = P05 / "fixture.json"
    if fx.exists():
        f = json.loads(fx.read_text())
        for clip in f.get("clips", []):
            if clip.get("name") == "lowZoomShake":
                return clip.get("result", {}), "fixture.json"
    raise SystemExit("lowZoomShake trace not found (run route capture first)")


res, source = load_clip()
samples = res.get("samples") or []
tiles = res.get("tileSwaps") or []
if not samples:
    raise SystemExit("lowZoomShake trace has no raw samples; re-capture with the updated harness")

# Camera model state (should hold center/pitch/bearing fixed while only zoom eases).
centers = [s["center"] for s in samples if isinstance(s.get("center"), list)]
lngs = [c[0] for c in centers]
lats = [c[1] for c in centers]
zooms = [s["zoom"] for s in samples]
pitches = [s["pitch"] for s in samples]
bearings = [s["bearing"] for s in samples]
xs = [s["fixedScreen"][0] for s in samples]
ys = [s["fixedScreen"][1] for s in samples]

t0 = samples[0]["t"]
tile_times = [e["t"] for e in tiles if isinstance(e.get("t"), (int, float))]
tile_states = {}
for e in tiles:
    st = str(e.get("state"))
    tile_states[st] = tile_states.get(st, 0) + 1

# Step analysis on adjacent samples where zoom changed (easing frames).
steps = []
for i in range(1, len(samples)):
    a, b = samples[i - 1], samples[i]
    dz = abs(b["zoom"] - a["zoom"])
    if dz < 0.002:
        continue
    step = ((b["fixedScreen"][0] - a["fixedScreen"][0]) ** 2 + (b["fixedScreen"][1] - a["fixedScreen"][1]) ** 2) ** 0.5
    # Tile event near the interval [a.t - 100ms, b.t + 100ms].
    win_lo = min(a["t"], b["t"]) - 100
    win_hi = max(a["t"], b["t"]) + 100
    near = any(win_lo <= tt <= win_hi for tt in tile_times)
    steps.append({
        "i": i, "ta": a["t"], "tb": b["t"], "zoomFrom": a["zoom"], "zoomTo": b["zoom"],
        "dz": round(dz, 5), "stepPx": round(step, 4), "tileEventNearWindow": near,
    })

near_steps = [s for s in steps if s["tileEventNearWindow"]]
far_steps = [s for s in steps if not s["tileEventNearWindow"]]


def agg(arr, key):
    if not arr:
        return None
    vals = [x[key] for x in arr]
    return {"n": len(vals), "mean": round(sum(vals) / len(vals), 4), "max": round(max(vals), 4), "sum": round(sum(vals), 4)}


max_step = max(steps, key=lambda s: s["stepPx"]) if steps else None
total_step = sum(s["stepPx"] for s in steps)
near_step = sum(s["stepPx"] for s in near_steps)
center_drift = {
    "lngSpanDeg": round(max(lngs) - min(lngs), 9),
    "latSpanDeg": round(max(lats) - min(lats), 9),
    "pitchSpanDeg": round(max(pitches) - min(pitches), 5),
    "bearingSpanDeg": round(max(bearings) - min(bearings), 5),
    "centerMoved": bool((max(lngs) - min(lngs)) > 1e-7 or (max(lats) - min(lats)) > 1e-7),
}
fixed_point_motion = {
    "screenXMin": round(min(xs), 3), "screenXMax": round(max(xs), 3),
    "screenYMin": round(min(ys), 3), "screenYMax": round(max(ys), 3),
    "spanXPx": round(max(xs) - min(xs), 3), "spanYPx": round(max(ys) - min(ys), 3),
    "maxStepPx": round(max_step["stepPx"], 4) if max_step else None,
    "maxStepAt": max_step,
    "totalAccumulatedStepPx": round(total_step, 4),
}

if center_drift["centerMoved"]:
    drift_class = "CAMERA_DRIFT_OBSERVED — live centre changed during the interval; inspect raw samples"
elif fixed_point_motion["spanXPx"] > 2.0 or fixed_point_motion["spanYPx"] > 2.0:
    drift_class = "PROJECTION_DRIFT — centre fixed but fixed-ground-point screen projection moved > 2 px"
else:
    drift_class = "NO_MEASURABLE_CAMERA_OR_PROJECTION_DRIFT — live centre fixed; fixed ground point moved <= 2 px while zoom eased"

if near_steps and far_steps:
    ratio = (agg(near_steps, "stepPx")["mean"] or 0) / max(1e-9, agg(far_steps, "stepPx")["mean"] or 1e-9)
else:
    ratio = None

out = {
    "schema": "atlas-world-focus/P05/shake-analysis/1",
    "source": source,
    "description": res.get("description"),
    "fixedPointWorld": res.get("fixedPointWorld"),
    "sampleCount": len(samples),
    "tileEventCount": res.get("tileEventCount"),
    "tileSwapsRecorded": len(tiles),
    "tileSwapsTruncated": bool(res.get("tileSwapsTruncated")),
    "tileEventStateCounts": tile_states,
    "elapsedSampleMs": samples[-1]["t"] - samples[0]["t"] if samples else None,
    "zoomRange": {"from": min(zooms), "to": max(zooms), "delta": round(max(zooms) - min(zooms), 4)},
    "centerAndCameraSpan": center_drift,
    "fixedPointScreenMotion": fixed_point_motion,
    "zoomChangeSteps": {
        "stepCount": len(steps),
        "overall": agg(steps, "stepPx"),
        "duringTileEventWindow": agg(near_steps, "stepPx"),
        "outsideTileEventWindow": agg(far_steps, "stepPx"),
        "meanStepRatioNearOrFar": round(ratio, 3) if ratio is not None else None,
        "shareOfAccumulatedStepNearTileWindows": round(near_step / total_step, 4) if total_step > 0 else None,
        "note": "Tile-event window = +/-100 ms around map 'data' events (tile add/load); steps compare fixed ground point map.project() motion between adjacent samples with zoom change.",
    },
    "conclusion": {
        "driftClassification": drift_class,
        "cameraCenterPinned": not center_drift["centerMoved"],
        "fixedPointStable": bool(fixed_point_motion["spanXPx"] <= 2.0 and fixed_point_motion["spanYPx"] <= 2.0),
        "tileEventsOccurDuringZoom": bool(tile_times),
        "visualShimmerCertification": "UNVERIFIED — SwiftShader stills/screencast cannot certify 60 fps real-hardware visual shimmer; trace is retained for GPU/hardware follow-up, no shader masking added",
    },
    "samples": samples,
    "tileSwaps": tiles,
}
dest = P05 / "clips" / "low-zoom-shake-analysis.json"
dest.write_text(json.dumps(out, indent=2) + "\n")
print(json.dumps({
    "sampleCount": out["sampleCount"], "tileEventCount": out["tileEventCount"],
    "centerAndCameraSpan": center_drift, "fixedPointScreenMotion": {k: v for k, v in fixed_point_motion.items() if k != "maxStepAt"},
    "zoomChangeSteps": {k: v for k, v in out["zoomChangeSteps"].items() if k != "note"},
    "conclusion": out["conclusion"],
}, indent=2))
