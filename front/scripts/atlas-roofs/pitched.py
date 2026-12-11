#!/usr/bin/env python3
"""Which buildings the shipped roof mesh draws with pitched planes, read back from the mesh.

The detail archive must not put flat-roof furniture on a building whose roof the app already
draws as sloping planes: a parapet ring would hang over the slope, a ridge quad would be a
second ridge, and a stepped upper volume would be a second massing on a gable. The honest
per-building signal is the mesh itself (`roofmesh.bin`), not a second copy of the mesh builder's
predicate, so the two assets cannot drift apart: whichever buildings the shipped container has,
those are the buildings that lose their flat-roof detail.

The container holds one record per pitched building per z15 tile: the eave ring at dz = 0, the
roof planes above it, and the building's own height/roof/wall values. A pitched building is
convex by construction (the mesh builder rejects a concave footprint), so the convex hull of a
record's dz = 0 vertices is that building's footprint, clipped to the tile. Matching a detail
archive building is then "the point is inside a pitched hull of the same height".

  python3 pitched.py [roofmesh.bin]      # counts, no join
"""
import math
import struct
import sys
import zlib
from collections import defaultdict

from shapely.geometry import MultiPoint, Point, Polygon
from shapely.prepared import prep
from shapely.strtree import STRtree

MAGIC = 0x48534D52  # 'RMSH'


def tile_bounds(z, x, y):
    n = 2 ** z
    lon0 = x / n * 360.0 - 180.0
    lon1 = (x + 1) / n * 360.0 - 180.0
    lat1 = math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * y / n))))
    lat0 = math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * (y + 1) / n))))
    return lon0, lat0, lon1, lat1


def load(path, zoom=15):
    """{(z,x,y): (STRtree, [prepared hull], [height_cm], [roof], [wall])} per pitched building."""
    with open(path, "rb") as fh:
        buf = fh.read()
    magic, version, _header_bytes, count, index_offset, entry_bytes, _lods = struct.unpack_from(
        "<IHHIIHH", buf, 0)
    if magic != MAGIC or version != 2 or entry_bytes != 48:
        raise SystemExit(f"unexpected mesh container: magic {magic:#x} version {version}")
    out = {}
    for i in range(count):
        o = index_offset + i * entry_bytes
        z, lod = buf[o], buf[o + 1]
        if z != zoom or lod != 0:
            continue
        x, y = struct.unpack_from("<II", buf, o + 4)
        off, length = struct.unpack_from("<II", buf, o + 12)
        block = zlib.decompress(buf[off:off + length])
        _vc, icount, index_bytes, _lod, nbuild = struct.unpack_from("<HHBBH", block, 0)
        p = 8
        lon0, lat0, lon1, lat1 = tile_bounds(z, x, y)
        spanx, spany = lon1 - lon0, lat1 - lat0
        geoms, heights, roofs, walls = [], [], [], []
        for _b in range(nbuild):
            nv = block[p]
            h_cm = struct.unpack_from("<H", block, p + 1)[0]
            roof_value = block[p + 3]
            wall_value = block[p + 4]
            p += 9
            ring = []
            for _v in range(nv):
                vx, vy, dz = struct.unpack_from("<HHB", block, p)
                p += 5
                # The container's local y origin is the tile's south edge: the builder writes
                # `qy = (lat - lat0) / spany * 65535` and the layer decodes `lat0 + y * spany`.
                if dz == 0:
                    ring.append((lon0 + vx / 65535.0 * spanx, lat0 + vy / 65535.0 * spany))
            if len(ring) >= 3:
                hull = MultiPoint(ring).convex_hull
                if isinstance(hull, Polygon) and hull.area > 0:
                    geoms.append(hull)
                    heights.append(h_cm)
                    roofs.append(roof_value)
                    walls.append(wall_value)
        p += icount * index_bytes
        if p > len(block):
            raise SystemExit(f"block overrun in {z}/{x}/{y}")
        if geoms:
            out[(z, x, y)] = (STRtree(geoms), [prep(g) for g in geoms], heights, roofs, walls)
    return out


def tile_of(lon, lat, z=15):
    n = 2 ** z
    x = int(math.floor((lon + 180.0) / 360.0 * n))
    lat = max(min(lat, 85.0), -85.0)
    y = int(math.floor((1.0 - math.log(math.tan(math.radians(lat))
                                      + 1.0 / math.cos(math.radians(lat))) / math.pi) / 2.0 * n))
    return z, x, y


class Pitched:
    """`is_pitched(lon, lat, height, poly)` against the mesh's own z15 footprints."""

    def __init__(self, path, zoom=15):
        self.zoom = zoom
        self.hulls = load(path, zoom)
        self.records = sum(len(v[2]) for v in self.hulls.values())  # one per pitched building
        self.checked = 0
        self.hits = 0
        self.overlap_hits = 0

    def _tiles(self, x0, y0, x1, y1):
        for tx in range(x0, x1 + 1):
            for ty in range(y0, y1 + 1):
                entry = self.hulls.get((self.zoom, tx, ty))
                if entry is not None:
                    yield entry

    def is_pitched(self, lon, lat, height, roof=None, wall=None, poly=None, share=0.05):
        """A building is pitched when the mesh draws the roof over its footprint with planes.

        The centroid is the fast path: a convex building's centroid is inside its own clipped
        hull. The footprint test keeps the answer honest where the mesh and the detail builder
        merged a building's clipped fragments slightly differently — if a third of the footprint
        (of either polygon) lies under a pitched hull of the same height, the roof over that
        building is planes, whatever its centroid says. A touch along a shared wall has no
        overlap area, so this only fires on the stacked duplicate footprints the source archive
        carries; the cost of being wrong is a parapet not drawn, the other way a parapet hanging
        in the air.
        """
        self.checked += 1
        z, tx, ty = tile_of(lon, lat, self.zoom)
        point = Point(lon, lat)
        for tree, prepared, heights, roofs, walls in self._tiles(tx, ty, tx, ty):
            for index in tree.query(point):
                if abs(heights[index] / 100.0 - height) > 0.06:
                    continue
                if roof is not None and roofs[index] != roof:
                    continue
                if wall is not None and walls[index] != wall:
                    continue
                if prepared[index].contains(point):
                    self.hits += 1
                    return True
        if poly is None or poly.is_empty:
            return False
        minx, miny, maxx, maxy = poly.bounds
        x0, y0 = tile_of(minx, maxy, self.zoom)[1:]
        x1, y1 = tile_of(maxx, miny, self.zoom)[1:]
        for tree, _prepared, heights, roofs, walls in self._tiles(x0, y0, x1, y1):
            for index in tree.query(poly):
                if abs(heights[index] / 100.0 - height) > 0.06:
                    continue
                if roof is not None and roofs[index] != roof:
                    continue
                if wall is not None and walls[index] != wall:
                    continue
                hull = tree.geometries[index]
                if hull.intersection(poly).area > share * min(hull.area, poly.area):
                    self.overlap_hits += 1
                    return True
        return False


if __name__ == "__main__":
    path = sys.argv[1] if len(sys.argv) > 1 else "roofmesh.bin"
    p = Pitched(path)
    print(f"z15 tiles with pitched buildings: {len(p.hulls)}; pitched records: {p.records}")
