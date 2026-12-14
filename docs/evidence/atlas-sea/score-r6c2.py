#!/usr/bin/env python3
"""Score the probe frames with the instrument's own scorer, on the instrument's own masks.

    python3 docs/evidence/atlas-sea/score-r6c2.py

Uses the manifest and per-pose masks from the instrument's last scored run
(`compare-r6c/.work`), whose cameras are the same two poses; only the app image changes. That
keeps the reference registration identical to the scored run, so a difference is the app, not a
new registration. Not the official evidence: `compare-r6c/report.json` is.
"""
import json
import os
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.abspath(os.path.join(HERE, "..", "..", ".."))
SRC = os.path.join(HERE, "compare-r6c", ".work", "manifest.json")
OUT = os.path.join(HERE, "compare-r6c2")
shots = os.path.join(OUT, "01-app.png"), os.path.join(OUT, "02-app.png")

man = json.load(open(SRC))
man["out"] = OUT
man["command"] = "python3 docs/evidence/atlas-sea/score-r6c2.py"
for pose, app in zip(man["poses"], shots):
    pose["app"] = app
    pose["seconds"] = None
man["functional"]["step_seconds"] = {}
os.makedirs(OUT, exist_ok=True)
path = os.path.join(OUT, "manifest.json")
json.dump(man, open(path, "w"), indent=1)
print(path)
sys.exit(subprocess.run([sys.executable, os.path.join(REPO, "scripts", "compare-art-reference.py"), path]).returncode)
