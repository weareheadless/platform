#!/usr/bin/env python3
"""Score the settled stills with the instrument's own metric code (no browser).

    python3 docs/evidence/atlas-sea/offline-report.py

The frames are the ones `capture-sea.mjs` / `probe-sea.mjs` shot (same page, same `.ca-map`
frame, same hidden UI, same camera and clock as the compare harness); the masks, poses and
reference frames are the compare run's. Only the app image differs, so the numbers are the
instrument's own V.1-V.7 on live frames, immune to the WebGL-context loss the instrument's
Chromium hits on this box (see the README).
"""
import json
import os
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.abspath(os.path.join(HERE, "..", "..", ".."))
BASE = json.load(open(os.path.join(HERE, "compare-look", ".work", "manifest.json")))

RUNS = {
	"look": {
		"app": {"01-close-day": os.path.join(HERE, "01-close-look.png"), "02-coast-day": os.path.join(HERE, "02-coast-look.png")},
		"query": "miniature=on",
		"out": os.path.join(HERE, "report-look"),
	},
	"colour": {
		"app": {"01-close-day": os.path.join(HERE, "probe", "colour-01.png"), "02-coast-day": os.path.join(HERE, "probe", "colour-02.png")},
		"query": "miniature=off",
		"out": os.path.join(HERE, "report-colour"),
	},
}


def run(tag, cfg):
	man = json.loads(json.dumps(BASE))
	man["out"] = cfg["out"]
	man["query"] = cfg["query"]
	man["command"] = f"python3 docs/evidence/atlas-sea/offline-report.py  # {tag}: {cfg['query']}, app frames from capture-sea/probe-sea"
	man["generated"] = man.get("generated")
	for pose in man["poses"]:
		pose["app"] = cfg["app"][pose["name"]]
	os.makedirs(cfg["out"], exist_ok=True)
	path = os.path.join(cfg["out"], "manifest.json")
	json.dump(man, open(path, "w"), indent=1)
	print(f"[{tag}] {path}")
	subprocess.run([sys.executable, os.path.join(REPO, "scripts", "compare-art-reference.py"), path], check=True)


for tag, cfg in RUNS.items():
	run(tag, cfg)
