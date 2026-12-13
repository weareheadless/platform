#!/usr/bin/env python3
"""Verify the fill-to-fill 5 m spacing claim on a built tree archive pair.

    python3 check-spacing.py <build-dir-with-trees.fill.bin-and-index>

The archive holds the surveyed base plus the fill, in tiles whose index offsets are
**byte** offsets (`o`) and record counts (`n`). A record is a fill placement only if
it is absent from the whole surveyed archive (`trees.real.bin`), which is the same
trees.bin the fill pass started from. Prints the number of placements and every
placement-to-placement pair under 5 m, with the closest distance. Read-only.
"""
import json, math, sys
import numpy as np
from scipy.spatial import cKDTree

Z14, EXTENT, R = 14, 8192, 6378137.0
SIZE = 2 * math.pi * R / 2 ** Z14
UNIT = SIZE / EXTENT


def main(build):
    idx = json.load(open(f"{build}/trees.fill.index.json"))["tiles"]
    fill = np.fromfile(f"{build}/trees.fill.bin", dtype="<u8")
    real = np.sort(np.fromfile(f"{build}/trees.real.bin", dtype="<u8"))

    chunks, n_new = [], 0
    for key, span in idx.items():
        n = span["n"]
        if not n:
            continue
        o = span["o"] // 8
        recs = fill[o:o + n]
        pos = np.searchsorted(real, recs)
        pos = np.minimum(pos, len(real) - 1)
        new = recs[real[pos] != recs]
        if not len(new):
            continue
        n_new += len(new)
        tx, ty = map(int, key.split("/")[1:])
        ox = -math.pi * R + tx * SIZE
        y1 = math.pi * R - ty * SIZE
        x = ox + (new & 0xFFFF).astype(np.float64) * UNIT
        y = y1 - ((new >> 16) & 0xFFFF).astype(np.float64) * UNIT
        chunks.append(np.column_stack((x, y)))

    pts = np.vstack(chunks)
    tree = cKDTree(pts)
    pairs = tree.query_pairs(5.0, output_type="ndarray")
    d = np.sort(np.hypot(*(pts[pairs[:, 0]] - pts[pairs[:, 1]]).T)) if len(pairs) else np.array([])

    print(f"fill placements: {n_new:,}")
    print(f"placement pairs < 5 m: {len(pairs)}")
    if len(d):
        print(f"closest: {d[0]:.3f} m; all: {', '.join(f'{v:.3f}' for v in d)}")
    thin = d[d < 5.0]
    print(f"short of 5 m by at most {5.0 - thin.min():.3f} m" if len(thin) else "no pair short of 5 m")


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1] if len(sys.argv) > 1 else "/home/admin/costa-atlas-spikes/trees"))
