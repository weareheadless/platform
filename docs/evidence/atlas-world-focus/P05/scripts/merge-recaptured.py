#!/usr/bin/env python3
"""Merge re-recorded P05a diagnostic clips (turn30, northCrossing) and live map layer order
into P05/fixture.json. Old clips are preserved under clips/*-attempt1 by the caller.

Both recaptured clips are real headed Chromium/CDP recordings on the same build/route/viewport/
clock; the merge only replaces their entries, clears the two corresponding failures, and
restores the custom layers omitted by serialized map.getStyle().layers using the live internal
map.style._order recorded in route/layer-order-live.json.
"""
import json
from pathlib import Path

P05 = Path(__file__).resolve().parents[1]
fx = json.loads((P05 / "fixture.json").read_text())
live = json.loads((P05 / "route" / "layer-order-live.json").read_text())
rec = []
for name, reason in [
    ("turn30", "First route capture centred the drag on the canvas midpoint rather than the focus-padded live map centre and reached only 9.15 deg; re-recorded with centered Ctrl+left drag rotation around the projected live map centre."),
    ("northCrossing", "First route capture produced only 2 move samples and did not observe the crossing; re-recorded with explicit continuous rAF bearing steps 348 -> 372 (wrapped through 000) and raw samples."),
]:
    clip_path = P05 / "clips" / name / "clip.json"
    clip = json.loads(clip_path.read_text())
    clip["file"] = f"clips/{name}/clip.json"
    old = next((c for c in fx.get("clips", []) if c.get("name") == name), None)
    old_clip_file = P05 / "clips" / f"{name}-attempt1" / "clip.json"
    old_result = (json.loads(old_clip_file.read_text()).get("result") or {}) if old_clip_file.exists() else ((old or {}).get("result") or {})
    fx["clips"] = [clip if c.get("name") == name else c for c in fx.get("clips", [])]
    if not any(c.get("name") == name for c in fx["clips"]):
        fx["clips"].append(clip)
    before = len(fx.get("failures", []))
    fx["failures"] = [f for f in fx.get("failures", []) if f.get("clip") != name]
    rec.append({
        "name": name,
        "reason": reason,
        "previousResult": {k: old_result.get(k) for k in ("startBearing", "endBearing", "deltaDeg", "absDeltaDeg", "method", "crossedNorth", "unwrappedContinuous", "sampleCount") if k in old_result},
        "previousClipPreservedAt": f"clips/{name}-attempt1",
        "newResult": {k: v for k, v in (clip.get("result") or {}).items() if k not in ("samples", "tileSwaps")},
        "recapturedUtc": clip.get("recapturedUtc"),
    })

fx["metadata"]["layerOrder"] = live["layerOrder"]
fx["metadata"]["customLayers"] = live["customLayers"]
fx["metadata"]["layerOrderSource"] = {
    "source": live["source"],
    "file": "route/layer-order-live.json",
    "recordedUtc": live["recordedUtc"],
    "orderLength": live["orderLength"],
    "note": "MapLibre serialized getStyle().layers omits custom layers even when active (custom layer stats were live); live map.style._order recorded on the same build/route in the recapture session and merged here. Harness collectMeta fixed to read style._order for future runs.",
}
for c in fx.get("captures", []):
    if isinstance(c.get("metadata"), dict):
        c["metadata"]["layerOrder"] = live["layerOrder"]
        c["metadata"]["customLayers"] = live["customLayers"]
        c["metadata"]["layerOrderRecoveredFromLiveSession"] = True
existing_rec = [e for e in fx.get("recapturedClips", []) if e.get("name") not in {r["name"] for r in rec}]
fx["recapturedClips"] = existing_rec + rec
(P05 / "fixture.json").write_text(json.dumps(fx, indent=2) + "\n")
print(json.dumps({
    "clips": [(c.get("name"), (c.get("result") or {}).get("absDeltaDeg"), (c.get("result") or {}).get("crossedNorth"), (c.get("result") or {}).get("unwrappedContinuous"), c.get("frameCount")) for c in fx["clips"]],
    "failures": fx.get("failures"),
    "customLayers": fx["metadata"]["customLayers"],
    "layerOrderCount": len(fx["metadata"]["layerOrder"]),
}, indent=2))
