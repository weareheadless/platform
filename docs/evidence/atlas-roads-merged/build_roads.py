"""Build out/roads.pmtiles: the basemap's roads, with one-way carriageway pairs collapsed.

OSM maps a street through Aldea Zama (and elsewhere) as two parallel `oneway=yes` ways a few
metres apart, so the shipped tiles draw two ribbons where there is one road. No style can fix
that: the geometry has to be collapsed. This builder reads the shipped Protomaps tiles, finds
those pairs per tile, replaces each pair with one centreline, and writes z14/z15 tiles for the
map corridor in the same shape as the source (same source-layer "roads", same properties, plus
`merged: 1` on the collapsed features).

The algorithm is the one proved in merge_pairs.py:

  * exact twins — the same geometry twice in a tile (< 2 m apart, > 80 % overlap) — drop one;
  * carriageway pairs — two parts, both one-way, same name (both empty counts), 3-26 m apart
    at the tile's latitude, running against each other (direction dot < -0.55), overlapping
    at least 80 % of the shorter line — collapse to the median.

The merge resamples both parts every 2 tile units, matches each sample of the longer line to
the nearest sample of the shorter one with a cKDTree, averages where the distance is within
reach, lets unmatched ends follow their own line, and re-simplifies with Douglas-Peucker at
0.4 units.

    python3 build_roads.py                 # writes out/roads.pmtiles and out/stats.json
    python3 build_roads.py --no-write      # measure only, no archive

Reads sequentially through the whole source archive (72 k tiles, under a second); only z14 and
z15 inside the corridor bbox are decoded and rebuilt.
"""
import argparse
import gzip
import json
import math
import os
import sys
import time

import mapbox_vector_tile
import numpy as np
from pmtiles.reader import MmapSource, all_tiles
from pmtiles.tile import Compression, TileType, zxy_to_tileid
from pmtiles.writer import Writer
from scipy.spatial import cKDTree

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "heights"))
from common import XMAX, XMIN, YMAX, YMIN  # noqa: E402  the corridor bbox, same constants

BASEMAP = "/home/admin/costa-atlas-spikes/map3d/data/riviera-maya.pmtiles"
OUT = os.path.join(HERE, "out", "roads.pmtiles")
STATS = os.path.join(HERE, "out", "stats.json")

ZOOMS = (14, 15)
EXTENT = 4096

# The merge rule, in metres / tile units.
GAP_MIN_M = 3.0        # closer than this is the same carriageway (a twin), not a pair
GAP_MAX_M = 26.0       # wider than this is two different streets, never one road
DOT_MAX = -0.55        # cos of the angle between the two directions; must run against
OVERLAP_MIN = 0.80     # share of the shorter line that has a partner within reach
TWIN_M = 2.0           # an exact duplicate is under 2 m away ...
TWIN_OVERLAP = 0.80    # ... and covers 80 % of the shorter line
SAMPLE_STEP = 2.0      # resample stride, tile units
SIMPLIFY = 0.4         # Douglas-Peucker tolerance, tile units
MERGE_KINDS = ("major_road", "minor_road")
ONEWAY = ("yes", "-1")

PROPS = ("kind", "kind_detail", "name", "oneway", "min_zoom", "sort_rank")


def lonlat_to_tile(lon, lat, z):
    n = 2 ** z
    return (
        int((lon + 180.0) / 360.0 * n),
        int((1.0 - math.log(math.tan(math.radians(lat)) + 1 / math.cos(math.radians(lat))) / math.pi) / 2.0 * n),
    )


def tile_metres(z):
    """Metres per tile unit. uses the middle of the corridor, as the source tiles are local."""
    lat = (YMIN + YMAX) / 2.0
    return (40075016.686 * math.cos(math.radians(lat)) / (2 ** z)) / EXTENT


def parts(feature):
    """A feature's line parts, as lists of (x, y) in tile units."""
    geometry = feature.get("geometry") or {}
    kind, coords = geometry.get("type"), geometry.get("coordinates")
    if not coords:
        return []
    lines = [coords] if kind == "LineString" else list(coords) if kind == "MultiLineString" else []
    out = []
    for line in lines:
        pts = [tuple(p) for p in line if isinstance(p, (list, tuple)) and len(p) >= 2
               and all(isinstance(v, (int, float)) for v in p[:2])]
        if len(pts) >= 2:
            out.append(pts)
    return out


def resample(pts, step):
    """One point every `step` units along the line, plus the true first and last point."""
    out = [pts[0]]
    acc = 0.0
    a = pts[0]
    for b in pts[1:]:
        seg = math.dist(a, b)
        while seg > 0 and acc + seg >= step:
            t = (step - acc) / seg
            a = (a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)
            out.append(a)
            seg = math.dist(a, b)
            acc = 0.0
        acc += seg
        a = b
    if out[-1] != pts[-1]:
        out.append(pts[-1])
    return out


def direction(pts):
    dx, dy = pts[-1][0] - pts[0][0], pts[-1][1] - pts[0][1]
    n = math.hypot(dx, dy) or 1.0
    return dx / n, dy / n


def name_of(props):
    return (props.get("name") or "").strip().lower()


def nearest_distance(a, b):
    """Minimum distance between two sampled lines, in tile units."""
    tree = cKDTree(np.asarray(b, dtype=float))
    d, _ = tree.query(np.asarray(a, dtype=float), k=1)
    return float(d.min())


def overlap_frac(a, b, reach):
    """Share of the shorter line that has a sample of the other within `reach` units."""
    short, long_ = (a, b) if len(a) <= len(b) else (b, a)
    tree = cKDTree(np.asarray(long_, dtype=float))
    d, _ = tree.query(np.asarray(short, dtype=float), k=1)
    return float((d <= reach).mean())


def merge_pair(a, b, reach):
    """The median centreline: each sample of the longer line matched to the shorter one."""
    ra, rb = resample(a, SAMPLE_STEP), resample(b, SAMPLE_STEP)
    long_, short = (ra, rb) if len(ra) >= len(rb) else (rb, ra)
    tree = cKDTree(np.asarray(short, dtype=float))
    d, idx = tree.query(np.asarray(long_, dtype=float), k=1)
    merged = []
    for p, dd, j in zip(long_, d, idx):
        if dd <= reach:
            q = short[int(j)]
            merged.append(((p[0] + q[0]) / 2.0, (p[1] + q[1]) / 2.0))
        else:
            merged.append(p)
    return merged


def simplify(pts, tol):
    """Douglas-Peucker, iterative so a long merged line cannot hit the recursion limit."""
    if len(pts) < 3:
        return pts
    keep = [False] * len(pts)
    keep[0] = keep[-1] = True
    stack = [(0, len(pts) - 1)]
    while stack:
        a, b = stack.pop()
        if b <= a + 1:
            continue
        x1, y1 = pts[a]
        x2, y2 = pts[b]
        dx, dy = x2 - x1, y2 - y1
        n = math.hypot(dx, dy) or 1e-9
        best_i, best_d = -1, tol
        for i in range(a + 1, b):
            px, py = pts[i]
            d = abs(dy * px - dx * py + x2 * y1 - y2 * x1) / n
            if d > best_d:
                best_i, best_d = i, d
        if best_i > 0:
            keep[best_i] = True
            stack.append((a, best_i))
            stack.append((best_i, b))
    return [p for p, k in zip(pts, keep) if k]


def neighbours(pool, reach):
    """Every part pair whose sampled points come within `reach` units of each other.

    Queried every fourth sample and reduced in numpy: at 2-unit sampling a pair runs parallel
    for hundreds of units, so a stride of 8 units cannot miss one, and the naive per-point set
    union over every hit is what made this the slow part of the build.
    """
    if len(pool) < 2:
        return set()
    allpts = np.vstack([p["pts"] for p in pool])
    owner = np.repeat(np.arange(len(pool)), [len(p["pts"]) for p in pool])
    tree = cKDTree(allpts)
    pairs = set()
    for i, p in enumerate(pool):
        probe = np.asarray(p["pts"], dtype=float)[::4]
        hits = tree.query_ball_point(probe, r=reach)
        hits = [h for h in hits if h]
        if not hits:
            continue
        for j in np.unique(owner[np.concatenate(hits)]):
            j = int(j)
            if j != i:
                pairs.add((i, j) if i < j else (j, i))
    return pairs


def merge_tile(feats, metres, stats):
    """One tile's roads layer -> the rebuilt features, plus what the merge did."""
    out = []
    pool = []        # mergeable line parts
    feature_parts = []  # per source feature: list of pool indexes
    for f in feats:
        props = f.get("properties") or {}
        lines = parts(f)
        if props.get("kind") not in MERGE_KINDS or not lines:
            out.append(f)
            continue
        indexes = []
        for pts in lines:
            pool.append({"props": props, "geom": pts, "used": False, "dropped": False})
            indexes.append(len(pool) - 1)
        feature_parts.append((f, props, indexes))

    stats["parts"] += len(pool)
    if len(pool) < 2:
        out.extend(f for f, _, _ in feature_parts)
        return out
    # Only a tile with two parts can pair anything, so the resampling is paid here and not for
    # the thousands of tiles that carry a single road.
    for p in pool:
        p["pts"] = resample(p["geom"], SAMPLE_STEP)

    reach_pair = GAP_MAX_M / metres
    reach_twin = TWIN_M / metres

    # 1. exact twins: the same line twice. Only when the names agree too, so a real
    #    parallel pair with different names is never thrown away by this step.
    twins = 0
    for i, j in sorted(neighbours(pool, reach_twin)):
        if i >= j:
            continue
        A, B = pool[i], pool[j]
        if A["used"] or B["used"] or A["dropped"] or B["dropped"]:
            continue
        if name_of(A["props"]) != name_of(B["props"]):
            continue
        if nearest_distance(A["pts"], B["pts"]) > reach_twin:
            continue
        if overlap_frac(A["pts"], B["pts"], reach_twin) <= TWIN_OVERLAP:
            continue
        B["dropped"] = True
        twins += 1
    stats["twins"] += twins

    # 2. carriageway pairs: both parts one-way, same name, running against each other.
    candidates = []
    for i, j in neighbours(pool, reach_pair):
        A, B = pool[i], pool[j]
        if A["used"] or B["used"] or A["dropped"] or B["dropped"]:
            continue
        if A["props"].get("oneway") not in ONEWAY or B["props"].get("oneway") not in ONEWAY:
            continue
        if name_of(A["props"]) != name_of(B["props"]):
            continue
        d = nearest_distance(A["pts"], B["pts"])
        gap = d * metres
        if gap < GAP_MIN_M or gap > GAP_MAX_M:
            continue
        da, db = direction(A["pts"]), direction(B["pts"])
        if da[0] * db[0] + da[1] * db[1] > DOT_MAX:
            continue
        ov = overlap_frac(A["pts"], B["pts"], max(d * 1.6, 8.0 / metres))
        if ov < OVERLAP_MIN:
            continue
        candidates.append((gap, i, j, ov))
    candidates.sort()

    merged = []
    for gap, i, j, ov in candidates:
        A, B = pool[i], pool[j]
        if A["used"] or B["used"] or A["dropped"] or B["dropped"]:
            continue
        pts = simplify(merge_pair(A["geom"], B["geom"], reach_pair), SIMPLIFY)
        A["used"] = B["used"] = True
        props = dict(A["props"])
        props["merged"] = 1
        merged.append({"geometry": {"type": "LineString", "coordinates": pts[:]}, "properties": props})
        stats["pairs"] += 1
        stats["gaps"].append(gap)
    stats["merged_features"] += len(merged)

    # 3. everything else passes through: a feature whose parts all survive is untouched.
    for f, props, indexes in feature_parts:
        survivors = [pool[k]["geom"] for k in indexes
                     if not pool[k]["used"] and not pool[k]["dropped"]]
        if len(survivors) == len(indexes):
            out.append(f)
        elif survivors:
            geometry = ({"type": "LineString", "coordinates": survivors[0]} if len(survivors) == 1
                        else {"type": "MultiLineString", "coordinates": survivors})
            out.append({"geometry": geometry, "properties": props})
    out.extend(merged)
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=OUT)
    ap.add_argument("--no-write", action="store_true")
    a = ap.parse_args()

    per_zoom = {z: {"tiles": 0, "source_features": 0, "out_features": 0, "parts": 0,
                    "pairs": 0, "twins": 0, "merged_features": 0, "gaps": []} for z in ZOOMS}
    tiles = {z: [] for z in ZOOMS}

    t0 = time.time()
    with open(BASEMAP, "rb") as f:
        for (z, x, y), raw in all_tiles(MmapSource(f)):
            if z not in ZOOMS:
                continue
            lon0, lat1 = x / 2 ** z * 360 - 180, math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * y / 2 ** z))))
            lon1, lat0 = (x + 1) / 2 ** z * 360 - 180, math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * (y + 1) / 2 ** z))))
            if lon1 < XMIN or lon0 > XMAX or lat1 < YMIN or lat0 > YMAX:
                continue
            try:
                decoded = mapbox_vector_tile.decode(gzip.decompress(raw))
            except OSError:
                decoded = mapbox_vector_tile.decode(raw)
            layer = decoded.get("roads")
            if not layer or not layer.get("features"):
                continue
            st = per_zoom[z]
            st["tiles"] += 1
            st["source_features"] += len(layer["features"])
            out = merge_tile(layer["features"], tile_metres(z), st)
            if not out:
                continue
            st["out_features"] += len(out)
            tiles[z].append((x, y, mapbox_vector_tile.encode(
                [{"name": "roads", "features": out}], default_options={"extents": EXTENT})))

    build_seconds = round(time.time() - t0, 1)
    print(f"read + merged in {build_seconds}s", flush=True)

    archive_bytes = 0
    tile_bytes = {z: [] for z in ZOOMS}
    if not a.no_write:
        os.makedirs(os.path.dirname(a.out), exist_ok=True)
        with open(a.out, "wb") as f:
            writer = Writer(f)
            for z in ZOOMS:
                for x, y, raw in sorted(tiles[z], key=lambda t: zxy_to_tileid(z, t[0], t[1])):
                    tile = gzip.compress(raw, 6)
                    writer.write_tile(zxy_to_tileid(z, x, y), tile)
                    tile_bytes[z].append(len(tile))
            metadata = {
                "name": "Riviera Maya roads (carriageway pairs collapsed)",
                "description": "The shipped basemap's roads layer, z14-z15, with one-way "
                               "carriageway pairs replaced by one centreline (`merged: 1`).",
                "attribution": "© OpenStreetMap · Protomaps",
                "layers": {"roads": {"fields": {k: "String" for k in PROPS}
                                     | {"min_zoom": "Number", "sort_rank": "Number", "merged": "Number"}}},
            }
            writer.finalize({
                "tile_compression": Compression.GZIP, "tile_type": TileType.MVT, "clustered": True,
                "min_lon_e7": int(XMIN * 1e7), "min_lat_e7": int(YMIN * 1e7),
                "max_lon_e7": int(XMAX * 1e7), "max_lat_e7": int(YMAX * 1e7),
                "center_zoom": 14,
                "center_lon_e7": int((XMIN + XMAX) / 2 * 1e7),
                "center_lat_e7": int((YMIN + YMAX) / 2 * 1e7),
            }, metadata)
        archive_bytes = os.path.getsize(a.out)

    result = {
        "source": BASEMAP,
        "archive_bytes": archive_bytes,
        "bbox": [XMIN, YMIN, XMAX, YMAX],
        "zooms": list(ZOOMS),
        "rule": {"gap_m": [GAP_MIN_M, GAP_MAX_M], "dot_max": DOT_MAX, "overlap_min": OVERLAP_MIN,
                 "twin_m": TWIN_M, "sample_step_units": SAMPLE_STEP, "simplify_units": SIMPLIFY},
        "build_seconds": build_seconds,
        "per_zoom": {},
    }
    for z in ZOOMS:
        st = per_zoom[z]
        gaps = st.pop("gaps")
        result["per_zoom"][str(z)] = {
            **st,
            "tiles_written": len(tile_bytes[z]),
            "tile_p95_bytes": int(sorted(tile_bytes[z])[int(0.95 * (len(tile_bytes[z]) - 1))]) if tile_bytes[z] else 0,
            "tile_max_bytes": max(tile_bytes[z]) if tile_bytes[z] else 0,
            "gap_m_p50": round(float(np.median(gaps)), 1) if gaps else None,
            "gap_m_p95": round(float(np.percentile(gaps, 95)), 1) if gaps else None,
        }
    os.makedirs(os.path.dirname(STATS), exist_ok=True)
    json.dump(result, open(STATS, "w"), indent=2)
    print(json.dumps(result, indent=2))
    if archive_bytes:
        print(f"wrote {a.out} ({archive_bytes:,} bytes)")


if __name__ == "__main__":
    main()
