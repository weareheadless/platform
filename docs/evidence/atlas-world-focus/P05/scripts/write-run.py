#!/usr/bin/env python3
"""Assemble P05/run.json (machine-readable evidence index/manifest) from real saved outputs.

Reads (when present): fixture.json, controls/summary.json, controls/measure/measure.json,
clips/low-zoom-shake-analysis.json, block/block.json, block/mesh-sample.json,
kit/{kit-manifest,checks,cost-ledger}.json, logs/* and hashes every file under P05
(except run.json itself). No network/browser; deterministic except generatedUtc and
git status snapshot.
"""
import datetime
import hashlib
import json
import subprocess
from pathlib import Path

P05 = Path(__file__).resolve().parents[1]
ROOT = P05.parents[3]


def read_json(rel, default=None):
    p = P05 / rel
    return json.loads(p.read_text()) if p.exists() else default


def sha256_file(p):
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def file_entry(rel):
    p = P05 / rel
    return {"path": rel, "bytes": p.stat().st_size, "sha256": sha256_file(p)} if p.exists() else None


def root_file_entry(rel):
    p = ROOT / rel
    return {"path": rel, "bytes": p.stat().st_size, "sha256": sha256_file(p)} if p.exists() else None


def git(*args):
    return subprocess.check_output(["git", *args], cwd=ROOT, text=True).strip()


def log_info(rel):
    p = P05 / rel
    if not p.exists():
        return None
    text = p.read_text(errors="replace")
    exit_code = None
    for line in reversed(text.splitlines()):
        import re
        m = re.search(r"(?:^|\s)(?:[A-Za-z0-9_-]*_?exit|ROUTE_EXIT)=(\d+)\s*$", line)
        if m:
            exit_code = int(m.group(1))
            break
    return {"path": rel, "bytes": p.stat().st_size, "sha256": sha256_file(p), "exitCode": exit_code, "head": "\n".join(text.splitlines()[:12])}


fixture = read_json("fixture.json")
controls = read_json("controls/summary.json")
measure = read_json("controls/measure/measure.json")
shake = read_json("clips/low-zoom-shake-analysis.json")
block = read_json("block/block.json")
mesh = read_json("block/mesh-sample.json")
kit = read_json("kit/kit-manifest.json")
checks = read_json("kit/checks.json")
cost = read_json("kit/cost-ledger.json")

route = None
if fixture:
    route = {
        "fixture": file_entry("fixture.json"),
        "schema": file_entry("fixture.schema.json"),
        "generatedUtc": fixture.get("generatedUtc"),
        "base": fixture.get("base"),
        "build": fixture.get("metadata", {}).get("build"),
        "captures": [
            {
                "id": c.get("id"), "viewport": c.get("viewport"), "viewportSize": c.get("viewportSize"),
                "dpr": c.get("dpr"), "clock": c.get("clock"), "url": c.get("url"),
                "finalUrl": c.get("finalUrl"), "frames": c.get("frames"),
                "metadata": {
                    "locale": (c.get("metadata") or {}).get("locale"),
                    "units": (c.get("metadata") or {}).get("units"),
                    "timezone": (c.get("metadata") or {}).get("timezone"),
                    "dpr": (c.get("metadata") or {}).get("dpr"),
                    "viewport": (c.get("metadata") or {}).get("viewport"),
                    "switches": (c.get("metadata") or {}).get("switches"),
                },
                "defectAnalysis": c.get("defect", {}).get("analysis"),
                "errors": c.get("errors"),
            }
            for c in fixture.get("captures", [])
        ],
        "journey": {
            "homes": fixture.get("journey", {}).get("homes"),
            "selectionOrder": fixture.get("journey", {}).get("selectionOrder"),
            "substitution": fixture.get("journey", {}).get("substitution"),
            "snapshotVerification": fixture.get("journey", {}).get("snapshotVerification"),
            "phases": sorted({p.get("phase") for p in fixture.get("journey", {}).get("phases", []) if p.get("phase")}),
            "phaseCount": len(fixture.get("journey", {}).get("phases", [])),
        },
        "metadata": {
            "build": fixture.get("metadata", {}).get("build"),
            "dataHashes": fixture.get("metadata", {}).get("dataHashes"),
            "layerOrderCount": len(fixture.get("metadata", {}).get("layerOrder") or []),
            "customLayers": fixture.get("metadata", {}).get("customLayers"),
            "clock": fixture.get("metadata", {}).get("clock"),
            "locale": fixture.get("metadata", {}).get("locale"),
            "units": fixture.get("metadata", {}).get("units"),
            "switches": fixture.get("metadata", {}).get("switches"),
            "viewport": fixture.get("metadata", {}).get("viewport"),
            "dpr": fixture.get("metadata", {}).get("dpr"),
            "cache": fixture.get("metadata", {}).get("cache"),
            "device": fixture.get("metadata", {}).get("device"),
            "seed": fixture.get("metadata", {}).get("seed"),
            "timezone": fixture.get("metadata", {}).get("timezone"),
        },
        "events": len(fixture.get("events", [])),
        "eventsSample": (fixture.get("events") or [])[:12],
        "poses": len(fixture.get("poses", [])),
        "cameraPoses": len([p for p in fixture.get("poses", []) if p.get("scope") != "region"]),
        "frames": len(fixture.get("frames", [])),
        "anchors": {k: {"world": v.get("world"), "screen": v.get("screen"), "crop": v.get("crop"), "frame": v.get("frame"), "diagnosticOnly": v.get("diagnosticOnly")} for k, v in (fixture.get("anchors") or {}).items()},
        "clips": [
            {
                "name": c.get("name"), "file": c.get("file"), "frameCount": c.get("frameCount"),
                "result": {
                    k: v for k, v in (c.get("result") or {}).items()
                    if k not in ("samples", "tileSwaps", "tileSwaps")
                },
            }
            for c in fixture.get("clips", [])
        ],
        "recapturedClips": fixture.get("recapturedClips"),
        "layerOrderSource": fixture.get("metadata", {}).get("layerOrderSource"),
        "layerOrderLive": file_entry("route/layer-order-live.json"),
        "failures": fixture.get("failures"),
        "unverified": fixture.get("unverified"),
    }

controls_summary = None
if controls:
    controls_summary = {
        "summary": file_entry("controls/summary.json"),
        "defect": {
            "pose": controls.get("defect", {}).get("pose"),
            "before": {k: controls["defect"]["before"].get(k) for k in ("file", "width", "height", "meanLuma", "horizonDarkRuns", "detectedBlackHorizon")},
            "afterControl": {k: controls["defect"]["afterControl"].get(k) for k in ("file", "width", "height", "meanLuma", "horizonDarkRuns", "detectedBlackHorizon")},
            "afterMaterialsOn": {k: controls["defect"]["afterMaterialsOn"].get(k) for k in ("file", "width", "height", "meanLuma", "horizonDarkRuns", "detectedBlackHorizon")},
            "fixSource": controls["defect"].get("fixSource"),
            "conclusion": controls["defect"].get("conclusion"),
        },
        "runs": controls.get("runs"),
        "paletteDelta": controls.get("paletteDelta"),
        "nightMaterialsVsControl": controls.get("nightMaterialsVsControl"),
        "muwanSourceCheck": controls.get("muwanSourceCheck"),
        "frameHashes": controls.get("frameHashes"),
    }

shake_summary = None
if shake:
    shake_summary = {
        "analysis": file_entry("clips/low-zoom-shake-analysis.json"),
        "source": shake.get("source"),
        "sampleCount": shake.get("sampleCount"),
        "tileEventCount": shake.get("tileEventCount"),
        "tileEventStateCounts": shake.get("tileEventStateCounts"),
        "zoomRange": shake.get("zoomRange"),
        "centerAndCameraSpan": shake.get("centerAndCameraSpan"),
        "fixedPointScreenMotion": shake.get("fixedPointScreenMotion"),
        "zoomChangeSteps": {k: v for k, v in (shake.get("zoomChangeSteps") or {}).items() if k != "note"},
        "conclusion": shake.get("conclusion"),
    }

measure_summary = None
if measure:
    measure_summary = {
        "file": file_entry("controls/measure/measure.json"),
        "schema": measure.get("schema"),
        "rounds": measure.get("rounds"),
        "variantArg": measure.get("variantArg"),
        "budgets": measure.get("budgets"),
        "summary": measure.get("summary"),
        "checks": measure.get("checks"),
        "failures": measure.get("failures"),
        "unverified": measure.get("unverified"),
    }

block_summary = None
if block:
    block_summary = {
        "block": file_entry("block/block.json"),
        "blockId": block.get("blockId"),
        "originLngLat": block.get("originLngLat"),
        "bboxLonLat": block.get("bboxLonLat"),
        "tiles": block.get("tiles"),
        "tileEdge": block.get("tileEdge"),
        "selection": {"counts": {k: v for k, v in block.get("selection", {}).items() if not isinstance(v, (list, dict))}, "meshSampleFeatureIds": block.get("selection", {}).get("meshSampleFeatureIds"), "meshSampleFeatures": block.get("selection", {}).get("meshSampleFeatures")},
        "canopy": {k: v for k, v in block.get("canopy", {}).items() if k != "topMatureTrees"},
        "sources": block.get("sources"),
        "licencesAndAttribution": block.get("licencesAndAttribution"),
        "boundaries": block.get("boundaries"),
        "existingOwnership": block.get("existingOwnership"),
        "meshFixture": block.get("meshFixture"),
        "mesh": {
            "file": file_entry("block/mesh-sample.json"),
            "digests": mesh.get("digests"),
            "vertexCount": mesh.get("vertexCount"),
            "triangleCount": mesh.get("triangleCount"),
            "groups": mesh.get("groups"),
        },
        "fixtures": {n: file_entry(f"block/fixtures.{n}.json") for n in ("courtyard", "multipart", "sloped-patch")},
        "edgeFragments": file_entry("block/edge-fragments.json"),
        "localReproduction": block.get("localReproduction"),
    }

kit_summary = None
if kit:
    kit_summary = {
        "manifest": file_entry("kit/kit-manifest.json"),
        "checks": file_entry("kit/checks.json"),
        "costLedger": file_entry("kit/cost-ledger.json"),
        "contactSheet": file_entry(kit.get("contactSheet", "kit/contact-sheet.jpg")),
        "kitId": kit.get("kitId"),
        "kitDigest": kit.get("kitDigest"),
        "sharedForBothPaths": kit.get("sharedForBothPaths"),
        "generation": kit.get("generation"),
        "entries": [
            {k: e.get(k) for k in ("id", "family", "state", "contentDigest", "rawDigest", "dimensions", "channels", "colorSpace", "wrap", "worldPeriod", "gpuFormat", "mipPolicy", "fallbackId", "rights", "transferBytes", "decodedBytes", "runtimeWired", "runtimePath")}
            | ({"placeholder": e.get("placeholder"), "generation": e.get("generation")} if e.get("state", "").startswith("BLOCKED") else {})
            for e in kit.get("entries", [])
        ],
        "meshFixture": kit.get("meshFixture"),
        "memoryLedger": kit.get("memoryLedger"),
        "costLedgerData": kit.get("costLedger"),
        "constraintChecks": {
            "neutralRoofPlaceholder": checks.get("constraintChecks", {}).get("neutralRoofPlaceholder") if checks else None,
            "neutralRoofExistingRaw": checks.get("constraintChecks", {}).get("neutralRoofExistingRaw") if checks else None,
            "tanWalls": checks.get("constraintChecks", {}).get("tanWalls") if checks else None,
            "colouredRoofs": checks.get("constraintChecks", {}).get("colouredRoofs") if checks else None,
            "noPoolsAmenitiesListingClaims": checks.get("constraintChecks", {}).get("noPoolsAmenitiesListingClaims") if checks else None,
            "noRawShip": checks.get("constraintChecks", {}).get("noRawShip") if checks else None,
            "noRuntimeInference": checks.get("constraintChecks", {}).get("noRuntimeInference") if checks else None,
            "normalHandednessFixture": checks.get("constraintChecks", {}).get("normalHandednessFixture") if checks else None,
            "worldMetreUvContinuity": checks.get("constraintChecks", {}).get("worldMetreUvContinuity") if checks else None,
            "cutoutAlphaFringeCheck": checks.get("constraintChecks", {}).get("cutoutAlphaFringeCheck") if checks else None,
            "runtimeRampSamples": {k: {kk: vv for kk, vv in v.items() if kk in ("LstarRange", "maxAbsAstar", "maxAbsBstar", "strictAbsABBelow3", "status")} for k, v in (checks.get("constraintChecks", {}).get("runtimeRampSamples") or {}).items()} if checks else None,
            "litRoofClusters": checks.get("constraintChecks", {}).get("litRoofClusters") if checks else None,
        } if checks else None,
        "sheetChecks": checks.get("sheetChecks") if checks else None,
        "costLedgerSummary": {
            "priorLedger": (cost or kit.get("costLedger", {})).get("priorLedger"),
            "ownerApproval": (cost or kit.get("costLedger", {})).get("ownerApproval"),
            "providerAvailability": (cost or kit.get("costLedger", {})).get("providerAvailability"),
            "p05Spend": (cost or kit.get("costLedger", {})).get("p05Spend"),
            "totals": (cost or kit.get("costLedger", {})).get("totals"),
            "missingSheetLines": (cost or kit.get("costLedger", {})).get("missingSheetLines"),
        },
    }

harnesses = {
    "capture": root_file_entry("scripts/capture-atlas-world.mjs"),
    "test": root_file_entry("scripts/test-atlas-world.mjs"),
    "measure": root_file_entry("scripts/measure-atlas-world.mjs"),
    "containment": [log_info("logs/containment-capture.log"), log_info("logs/containment-measure.log"), log_info("logs/containment-prep.log")],
    "evidenceScripts": [file_entry(f"scripts/{n}") for n in sorted(p.name for p in (P05 / "scripts").glob("*") if p.is_file())],
}

log_names = [
    "p00-refs-check.log", "suites-p04.log", "front-build.log", "default-ssr-check.log",
    "css-scope-check.log", "git-diff-check.log", "test-atlas-world.log", "measure-run.log",
    "capture-route.log", "route-finalization.log", "recapture-diagnostics.log", "merge-recaptured.log",
    "reproducibility.log", "controls-analyze.log", "shake-analyze.log", "containment-capture.log",
    "containment-measure.log", "containment-prep.log", "capture-route-attempt1.log", "capture-route-attempt2.log", "capture-route-attempt3.log",
    "capture-route-attempt1.log", "capture-route-attempt2.log", "capture-route-attempt3.log",
]
acceptance_logs = {n: log_info(f"logs/{n}") for n in log_names if (P05 / "logs" / n).exists()}

test_summary = None
tp = P05 / "logs" / "test-atlas-world.log"
if tp.exists():
    text = tp.read_text(errors="replace")
    marker = text.rfind('{\n  "fixture"')
    if marker >= 0:
        try:
            test_summary, _ = json.JSONDecoder().raw_decode(text[marker:])
        except Exception:
            test_summary = None

decision_path = P05 / "decision.md"
decision = {
    "file": file_entry("decision.md"),
    "status": "STOP — paid-generation gate reached and BLOCKED (no working image model/provider/quote; exact price/worst-case bound UNVERIFIED; zero paid calls/spend in P05)",
    "ownerApproval": (cost or {}).get("ownerApproval"),
    "providerAvailability": (cost or {}).get("providerAvailability"),
    "missingSheets": [e.get("id") for e in (kit or {}).get("entries", []) if e.get("state", "").startswith("BLOCKED")],
}

status = git("status", "--porcelain")
dirty_paths = [l for l in status.splitlines() if l.strip()]
preexisting = [
    "M docs/ATLAS_IMMERSIVE_EXPERIENCE_PLAN.md",
    "M docs/ATLAS_LIVING_COAST_IMPLEMENTATION_PLAN.md",
    "M docs/art-direction/PLAN.md",
    "?? docs/ATLAS_CINEMATIC_WORLD_BUILD.md",
    "?? docs/ATLAS_WORLD_AND_DASHBOARD_PLAN.md",
    "?? docs/art-direction/concepts/atlas-focus-unfolded.png",
    "?? docs/evidence/atlas-world-focus/P00/",
    "?? docs/evidence/atlas-world-focus/P02/",
]

unverified = []
if fixture:
    unverified.extend(fixture.get("unverified") or [])
if controls:
    unverified.append("Low-zoom visual shimmer certification remains UNVERIFIED on SwiftShader stills/screencast; trace analysis is recorded in clips/low-zoom-shake-analysis.json (no shader masking).")
if fixture:
    unverified.append("P00 black-horizon defect does not reproduce under focus=unfolded dashboard padding; reproduced/fixed on the original default P00 route in controls/pre-fix + controls/{control,materials}/frames/day-defect.jpg.")
if measure:
    unverified.extend(measure.get("unverified") or [])
if kit:
    unverified.extend([
        "Five missing art sheets (sea-water-planes, sky-cloud-density, facade-modular, roofscape-modular, canopy-cutout) are BLOCKED: no working image model/provider and no exact quote; explicit procedural placeholders only (runtimeAsset:false); transfer bytes and exact price/worst-case bound UNVERIFIED; zero paid calls/spend.",
        "WebGL hardware/driver resident VRAM not measured (decoded RGBA8 estimate only); phone performance budgets not measured in desktop-only measure run — UNVERIFIED.",
        "Inherited existing runtime roof ramps (ROOF_HEX/ROOF_FLAT_HEX/RIM_HEX) fail strict neutral |b*|<3 and are recorded FAIL_INHERITED_EXISTING; not modified in P05. Existing raw roof-concrete offline sheet fails strict neutral; not shipped.",
    ])

# Evidence index (skip prep/ to keep the untouched prep directory separately indexed; include everything else except run.json).
index = []
for p in sorted(P05.rglob("*")):
    if not p.is_file():
        continue
    rel = str(p.relative_to(P05))
    if rel in ("run.json",) or rel.startswith("prep/"):
        continue
    if p.name.endswith(".pyc") or "__pycache__" in p.parts:
        continue
    index.append({"path": rel, "bytes": p.stat().st_size, "sha256": sha256_file(p)})

run = {
    "schema": "atlas-world-focus/P05/run/1",
    "generatedUtc": datetime.datetime.now(datetime.timezone.utc).isoformat().replace("+00:00", "Z"),
    "scope": "P05 a-d only for Atlas world focus: live route fixture/evidence (05a), paired controls + P00 black-horizon fix + Muwan source check + shake trace (05b), frozen real block/mesh fixture (05c), frozen shared art kit + cost/memory ledger + paid-generation gate (05d). No commit, deploy, upload, R2 write, wh-dispatch, Three.js install, renderer decision, map-set rebuild, paid spend or image generation.",
    "checkout": {
        "branch": git("rev-parse", "--abbrev-ref", "HEAD"),
        "head": git("rev-parse", "HEAD"),
        "workingTreeNote": "Uncommitted P05 work left on feat/first-light; only sea-layer.mjs modified in application source plus new scripts and P05 evidence (pre-existing dirty docs/P00/P02 untouched).",
        "preexistingDirtyUntouched": preexisting,
        "dirtyPathsAtFinish": dirty_paths,
    },
    "codeChanges": {
        "modified": ["front/src/designs/atlas/lib/sea-layer.mjs"],
        "created": [
            "scripts/capture-atlas-world.mjs",
            "scripts/test-atlas-world.mjs",
            "scripts/measure-atlas-world.mjs",
            "docs/evidence/atlas-world-focus/P05/** (all files listed in evidenceIndex; prep/ untouched)",
        ],
        "fixSummary": "sea-layer.mjs early-return branch when u_skyGain > 0.5 fills only pure-black void pixels above the sea horizon with active clock u_skyHorizon/u_skyTop; land/town/bright/night untouched; no other source change.",
    },
    "decision": decision,
    "route": route,
    "controls": controls_summary,
    "shakeAnalysis": shake_summary,
    "measure": measure_summary,
    "block": block_summary,
    "kit": kit_summary,
    "harnesses": harnesses,
    "acceptanceLogs": acceptance_logs,
    "testSuite": test_summary,
    "defaultSsrIsolation": read_json("controls/default-ssr-check.json"),
    "unverified": unverified,
    "evidenceIndex": index,
}

dest = P05 / "run.json"
dest.write_text(json.dumps(run, indent=2) + "\n")
print(json.dumps({
    "run": str(dest.relative_to(ROOT)),
    "bytes": dest.stat().st_size,
    "sha256": sha256_file(dest),
    "evidenceFiles": len(index),
    "routeCaptures": len(route["captures"]) if route else 0,
    "routeFailures": len(route["failures"]) if route else None,
    "measureFailures": len(measure.get("failures") or []) if measure else None,
    "test": {"checks": (test_summary or {}).get("checks"), "failed": (test_summary or {}).get("failed"), "unverified": (test_summary or {}).get("unverified")},
}, indent=2))
