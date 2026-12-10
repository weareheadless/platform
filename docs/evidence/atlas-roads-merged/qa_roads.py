"""QA for the rebuilt roads: is a merged centreline still on a road, and not through a block?

Two checks over the z15 tiles of the corridor:

1. **On a road.** A merged centreline is the median of two source lines, so no point of it should
   be more than half the widest gap (~13 m) from a source line. Both sides are compared as
   sampled lines, not as vertices, because a straight rural road has no vertices in its middle.

2. **Not through a new block.** A false pair — two different one-way streets that happen to run
   parallel — collapses to a line through whatever block separates them. A merged line that
   crosses a building footprint *that no source road crosses* is evidence of that; a footprint
   the source road already runs over is bad OSM, not bad merging.

    python3 qa_roads.py
"""
import gzip
import math

import numpy as np
from pmtiles.reader import MmapSource, all_tiles
from scipy.spatial import cKDTree
from shapely.geometry import LineString, Polygon
from shapely.validation import make_valid

import mapbox_vector_tile

ROADS = "/home/admin/costa-atlas-spikes/roads/out/roads.pmtiles"
SOURCE = "/home/admin/costa-atlas-spikes/map3d/data/riviera-maya.pmtiles"
HEIGHTS = "/home/admin/costa-atlas-spikes/heights/out6/heights.pmtiles"
Z = 15
STEP = 10.0             # sample stride, tile units (2.8 m at z15)
OFF_ROAD_UNITS = 60.0   # beyond half the widest gap plus slack


def load_tiles(path, zoom=Z):
    out = {}
    with open(path, "rb") as f:
        for (z, x, y), raw in all_tiles(MmapSource(f)):
            if z == zoom:
                out[(x, y)] = raw
    return out


def decode(raw, layer):
    try:
        data = gzip.decompress(raw)
    except OSError:
        data = raw
    return mapbox_vector_tile.decode(data).get(layer, {}).get("features", [])


def lines(geometry):
    kind, coords = geometry["type"], geometry["coordinates"]
    if kind == "LineString":
        return [coords]
    if kind == "MultiLineString":
        return coords
    return []


def polygons(geometry):
    kind, coords = geometry["type"], geometry["coordinates"]
    polys = [coords] if kind == "Polygon" else coords if kind == "MultiPolygon" else []
    out = []
    for p in polys:
        if len(p[0]) < 3:
            continue
        poly = Polygon(p[0])
        out.append(poly if poly.is_valid else make_valid(poly))
    return [p for p in out if p.geom_type in ("Polygon", "MultiPolygon") and not p.is_empty]


def sample(line, step=STEP):
    out = []
    for a, b in zip(line, line[1:]):
        seg = math.dist(a, b)
        n = max(1, int(math.ceil(seg / step)))
        for i in range(n):
            t = i / n
            out.append((a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t))
    out.append(line[-1])
    return out


print("loading source + heights z15 tiles", flush=True)
source_cache = load_tiles(SOURCE)
height_cache = load_tiles(HEIGHTS)
print(f"source {len(source_cache)} tiles, heights {len(height_cache)} tiles", flush=True)

merged_checked = 0
source_block = 0
off_road = []
through_block = []
with open(ROADS, "rb") as f:
    for (z, x, y), raw in all_tiles(MmapSource(f)):
        if z != Z:
            continue
        try:
            feats = decode(raw, "roads")
        except (OSError, KeyError):
            continue
        merged = [ft for ft in feats if ft["properties"].get("merged") == 1]
        if not merged:
            continue
        src = decode(source_cache[(x, y)], "roads") if (x, y) in source_cache else []
        src_lines = [l for ft in src for l in lines(ft["geometry"])]
        src_pts = [p for l in src_lines for p in sample(l, 20.0)]
        if not src_pts:
            continue
        tree = cKDTree(np.asarray(src_pts, dtype=float))
        buildings = ([g for bf in decode(height_cache[(x, y)], "buildings") for g in polygons(bf["geometry"])]
                     if (x, y) in height_cache else [])
        src_shapes = [LineString(l) for l in src_lines if len(l) >= 2]
        for ft in merged:
            for line in lines(ft["geometry"]):
                if len(line) < 2:
                    continue
                merged_checked += 1
                probe = sample(line)
                dist, _ = tree.query(np.asarray(probe, dtype=float), k=1)
                if float(dist.max()) > OFF_ROAD_UNITS:
                    off_road.append({
                        "xy": (x, y), "name": ft["properties"].get("name"),
                        "max_units": round(float(dist.max()), 1),
                        "at": [round(v) for v in probe[int(np.argmax(dist))]],
                    })
                shape = LineString(line)
                for b in buildings:
                    try:
                        if shape.intersection(b).area <= 0 and shape.distance(b) > 0.2:
                            continue
                        if shape.intersection(b).length <= 0.5 and not shape.within(b):
                            continue
                    except Exception:
                        continue
                    if any(s.intersects(b) for s in src_shapes):
                        source_block += 1
                        break
                    through_block.append({
                        "xy": (x, y), "name": ft["properties"].get("name"),
                        "at": [round(v) for v in line[len(line) // 2]],
                    })
                    break

print(f"z{Z}: merged lines checked {merged_checked}")
print(f"off the source line by more than {OFF_ROAD_UNITS:g} units: {len(off_road)}", off_road[:8])
print(f"crossing a roof no source road crosses: {len(through_block)} (source roads already cross {source_block})", through_block[:10])
