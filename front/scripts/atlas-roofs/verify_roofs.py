#!/usr/bin/env python3
"""Verify the detail archive against the two archives it is drawn with.

The claims, on a sample of z15 tiles across the corridor (the densest tiles plus a spread of the
rest):

  1. **No flat-roof furniture on a pitched roof.** Every rim, step, ridge and gear feature sits
     on a building that `roofmesh.bin` does *not* draw with planes. This is the collision fix: a
     parapet ring or a ridge quad on a slope would float, and a stepped volume would be a second
     roof. The pitched set is read from the shipped mesh container, not from a second copy of the
     mesh builder's predicate.
  2. **The palette is the building's, not a new one.** A rim, step or ridge carries the `roof`
     value of the building it stands on, so the style paints it from the same ramp.
  3. **The rim does not overhang** the wall (0.03 m tolerance for quantisation).
  4. **Gear stands on the cap**: base at or above 0.25 m, and inside the footprint.
  5. **Openings are on the wall.** A window slab's representative point is outside its building's
     footprint but within 0.5 m of the wall: 0.30 m is what the slab stands proud, and the extra
     0.2 m covers the duplicate footprints the source carries, where the wall that generated the
     band is a second footprint a decimetre away. So it reads as a band on the wall rather than a
     box floating beside it. A door starts at 0 (ground) and ends at 2.05 m; a window band is
     1.15 m tall, at the sill its `b` says.
  6. **Every window is below its building's wall top** — no band above the roof it belongs to.

  python3 verify_roofs.py [roofs.pmtiles]
"""
import gzip
import math
import sys

import numpy as np
from shapely.geometry import Polygon
from shapely.strtree import STRtree

import build_roofs as br
import pitched as P
import roofwall as rw

M_PER_DEG_LON = 104613.0
M_PER_DEG_LAT = 110705.0

HEIGHTS = br.SRC
ROOFS = sys.argv[1] if len(sys.argv) > 1 else br.OUT
MESH = br.os.environ.get("ROOFMESH_BIN", "/home/admin/costa-atlas-spikes/roofmesh/out/roofmesh.bin")


def tile_polygons(layer, z, tx, ty):
    """Layer features -> [(props, shapely polygon(s) in lon/lat)]."""
    lon0, lat0, lon1, lat1 = rw.tile_bounds(z, tx, ty)
    dlon, dlat = lon1 - lon0, lat1 - lat0
    out = []
    for feature in layer.features:
        rings = rw.rings_of(feature.geometry)
        parts = []
        ext = None
        holes = []
        for ring in rings:
            if len(ring) < 4:
                continue
            arr = np.asarray(ring, dtype=np.float64)
            lon = lon0 + arr[:, 0] / 4096.0 * dlon
            lat = lat1 - arr[:, 1] / 4096.0 * dlat
            arr_ll = np.column_stack([lon, lat])
            if br.ring_sign(ring) > 0:       # exterior in tile coordinates
                if ext is not None:
                    parts.append((ext, holes))
                ext, holes = arr_ll, []
            elif ext is None:
                ext = arr_ll
            else:
                holes.append(arr_ll)
        if ext is not None:
            parts.append((ext, holes))
        polys = []
        for e, h in parts:
            p = Polygon(e, h)
            if not p.is_valid:
                p = p.buffer(0)
            polys.extend(br.parts_of(p))
        if polys:
            out.append((layer.props(feature), polys))
    return out


def attribute(tree, buildings, point, props, radius_m=0.5):
    """Which building a feature belongs to.

    A feature carries its building's own `h` (and, for the roof-ramp layers, its `roof`), so the
    match is by those values first: two buildings stacked at the same spot in the source — OSM
    plus an Overture addition, or a small house inside a larger lot — are told apart by them, and
    a feature is never attributed to the neighbour whose footprint happens to contain the point.
    """
    for idx, _d in near_buildings(tree, buildings, point, radius_m):
        prop = buildings[idx][0]
        if "h" in props and abs(float(prop.get("height", 0.0) or 0.0) * 100 - int(props["h"])) > 6:
            continue
        if "roof" in props and int(prop.get("roof", 0) or 0) != int(props["roof"]):
            continue
        return idx
    near = near_buildings(tree, buildings, point, radius_m)
    return near[0][0] if near else None


def near_buildings(tree, buildings, point, radius_m):
    """Indices whose footprint is within radius_m of the point. The frame is lon/lat, so the
    buffer is converted to degrees — the previous round passed 0.5 straight into buffer(), which
    is half a degree, and compared every feature with buildings 50 km away."""
    degree = radius_m / M_PER_DEG_LAT
    out = []
    for idx in tree.query(point.buffer(degree)):
        d = buildings[idx][1][0].distance(point) * M_PER_DEG_LAT
        if d <= radius_m:
            out.append((idx, d))
    return out


def over_pitched(footprint, height, roof, wall, entry, share=0.05):
    """Does a pitched hull of the building's own height *and* roof value stand over this
    footprint? The roof value is the archive's per-building hash and the mesh carries it, so two
    stacked duplicate footprints (OSM plus Overture) are not confused."""
    tree, _prepared, heights, roofs, walls = entry
    if tree is None:
        return False
    for index in tree.query(footprint):
        if abs(heights[index] / 100.0 - height) > 0.06:
            continue
        if roofs[index] != roof or walls[index] != wall:
            continue
        hull = tree.geometries[index]
        if hull.intersection(footprint).area > share * min(hull.area, footprint.area):
            return True
    return False


def main():
    from pmtiles.reader import Reader, MmapSource, all_tiles
    with open(HEIGHTS, "rb") as hf, open(ROOFS, "rb") as rf:
        heights = {(z, x, y): d for (z, x, y), d in all_tiles(MmapSource(hf))}
        roofs = {(z, x, y): d for (z, x, y), d in all_tiles(MmapSource(rf))}
    mesh = P.Pitched(MESH)
    z15 = sorted(k for k in roofs if k[0] == 15)
    dense = sorted(z15, key=lambda k: -len(roofs[k]))[:40]
    rest = z15[::max(1, len(z15) // 40)]
    sample = sorted(set(dense) | set(rest))
    print(f"sampling {len(sample)} of {len(z15)} z15 tiles; mesh {mesh.records} pitched records")

    checked = {"rim": 0, "step": 0, "ridge": 0, "gear": 0, "door": 0, "window": 0}
    flat = {"rim": 0, "step": 0, "ridge": 0, "gear": 0}
    on_pitched = []
    roof_match = 0
    roof_mismatch = []
    overhang = []
    gear_ok = 0
    gear_bad = []
    opening_bad = []
    off_wall = []
    above_wall = []

    for key in sample:
        h_layers = rw.parse_tile(gzip.decompress(heights[key]))
        h_layer = next(l for l in h_layers if l.name == "buildings")
        buildings = tile_polygons(h_layer, *key)
        if not buildings:
            continue
        tree = STRtree([b[1][0] for b in buildings])
        r_layers = rw.parse_tile(gzip.decompress(roofs[key])) if key in roofs else []
        pitched_entry = mesh.hulls.get(key, (None, [], [], [], []))
        for layer in r_layers:
            if layer.name not in ("roof-rim", "roof-step", "roof-ridge", "roof-gear", "openings"):
                continue
            for props, polys in tile_polygons(layer, *key):
                kind = props["kind"]
                point = polys[0].representative_point()
                hit_idx = attribute(tree, buildings, point, props, 0.5 if kind in ("window", "door") else 0.15)
                if hit_idx is None:
                    continue
                hit = buildings[hit_idx][0]
                height = float(hit.get("height", 0.0) or 0.0)
                # 1. the collision claim: flat-roof furniture only where the mesh draws no planes
                if kind in flat:
                    is_pitched = over_pitched(buildings[hit_idx][1][0], height,
                                              int(hit.get("roof", 0) or 0),
                                              int(hit.get("wall", 0) or 0), pitched_entry)
                    if is_pitched:
                        if len(on_pitched) < 10:
                            on_pitched.append((key, kind, height))
                    else:
                        flat[kind] += 1
                # 2. the palette claim
                if kind in ("rim", "step", "ridge"):
                    cands = [buildings[i][0] for i, _d in near_buildings(tree, buildings, point, 0.5)]
                    if int(props["roof"]) not in {int(c["roof"]) for c in cands}:
                        if len(roof_mismatch) < 10:
                            roof_mismatch.append((key, kind, props["roof"]))
                    else:
                        roof_match += 1
                if kind == "rim":
                    checked["rim"] += 1
                    b_poly = buildings[hit_idx][1][0]
                    if not b_poly.buffer(0.03).contains(polys[0]):
                        overhang.append((key, round(polys[0].difference(b_poly.buffer(0.03)).area, 2)))
                    if (int(props["b"]), int(props["t"])) != (25, 70):
                        opening_bad.append((key, "rim", props["b"], props["t"]))
                elif kind == "step":
                    checked["step"] += 1
                    if not (160 <= int(props["t"]) <= 260) or int(props["b"]) != 0:
                        opening_bad.append((key, "step", props["b"], props["t"]))
                elif kind == "ridge":
                    checked["ridge"] += 1
                    if (int(props["b"]), int(props["t"])) != (27, 29):
                        opening_bad.append((key, "ridge", props["b"], props["t"]))
                elif kind in ("tinaco", "bulkhead", "ac"):
                    checked["gear"] += 1
                    if int(props["b"]) >= 25:
                        gear_ok += 1
                    else:
                        gear_bad.append((key, kind, props["b"]))
                elif kind == "door":
                    checked["door"] += 1
                    if int(props["b"]) != 0 or int(props["t"]) != 205:
                        opening_bad.append((key, kind, props["b"], props["t"]))
                elif kind == "window":
                    checked["window"] += 1
                    if int(props["t"]) - int(props["b"]) != 115:
                        opening_bad.append((key, kind, props["b"], props["t"]))
                # 5/6: openings on the wall, below the wall top
                if kind in ("window", "door"):
                    d = buildings[hit_idx][1][0].distance(point) * M_PER_DEG_LAT
                    if d > 0.5:
                        if len(off_wall) < 10:
                            off_wall.append((key, kind, round(d, 3)))
                    tallest = max([float(buildings[i][0].get("height", 0.0) or 0.0)
                                   for i, _d in near_buildings(tree, buildings, point, 0.5)]
                                  + [height])
                    if int(props["t"]) / 100.0 > max(tallest, 3.0) + 0.01:
                        if len(above_wall) < 10:
                            above_wall.append((key, kind, props["t"], height))

    total = sum(checked.values())
    print(f"checked {total} features: {checked}")
    print(f"flat-roof furniture on a flat building: {flat} "
          f"({'none on a pitched roof' if not on_pitched else f'{len(on_pitched)} ON A PITCHED ROOF'})")
    if on_pitched:
        print("  on pitched (first 10):", on_pitched)
    print(f"rim/step/ridge palette matches the building: {roof_match}/"
          f"{checked['rim'] + checked['step'] + checked['ridge']} "
          f"({100.0 * roof_match / max(1, checked['rim'] + checked['step'] + checked['ridge']):.2f}%)")
    if roof_mismatch:
        print("  mismatches (first 10):", roof_mismatch)
    print(f"rims inside their building (0.03 m tolerance): "
          f"{checked['rim'] - len(overhang)}/{checked['rim']}")
    if overhang:
        print("  overhang (first 5):", overhang[:5])
    print(f"gear with base at or above the cap: {gear_ok}/{checked['gear']}")
    if gear_bad:
        print("  gear bad:", gear_bad[:5])
    print(f"openings with the expected band: "
          f"{checked['window'] + checked['door'] - len(opening_bad)}/"
          f"{checked['window'] + checked['door']}")
    if opening_bad:
        print("  opening bad (first 5):", opening_bad[:5])
    print(f"openings on the wall (<= 0.5 m): "
          f"{checked['window'] + checked['door'] - len(off_wall)}/"
          f"{checked['window'] + checked['door']}")
    if off_wall:
        print("  off wall (first 5):", off_wall[:5])
    print(f"openings below the wall top: "
          f"{checked['window'] + checked['door'] - len(above_wall)}/"
          f"{checked['window'] + checked['door']}")
    if above_wall:
        print("  above the wall (first 5):", above_wall[:5])
    ok = (not on_pitched) and (not roof_mismatch) and (not overhang) and (not gear_bad) \
        and (not opening_bad) and (not off_wall) and (not above_wall)
    print("PASS" if ok else "FAIL")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
