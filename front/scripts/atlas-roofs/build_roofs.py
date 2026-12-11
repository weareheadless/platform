#!/usr/bin/env python3
"""Build a per-building detail archive for the Costa Atlas 3D map.

The heights archive (`out6/heights.pmtiles`) gives every house a footprint, a height, and two
per-footprint hashes (`roof`, `wall`). This builds a *second* archive of detail geometry that the
style draws on top of the building volumes, all of which fill-extrusion can honestly draw:

  roof-rim    a parapet ring on flat roofs: footprints inset 0.15 m, 0.30 m thick, 0.45 m above
              the roof cap. One ring per building, with the inner footprint as a hole.
  roof-step   a smaller upper volume inset 1.2-2.5 m, 1.6-2.6 m tall, on a deterministic share.
  roof-ridge  1 thin flat quad (0.25 m wide, 2 cm proud) along the long axis of shallow-slope
              roofs, on a deterministic share of long, narrow footprints.
  roof-gear   tinaco (octagonal water tank), stair bulkhead, A/C condenser, placed inside the
              parapet from the centroid hash.
  openings    window bands and one door per building, as thin slabs proud of the wall plane.

fill-extrusion cannot draw a pitched roof: it produces vertical walls and a horizontal cap. So
nothing here fakes a slope. The rim, the step, the ridge line and the roof gear are massing that
really exists on Riviera Maya roofs; the openings are boxes standing 0.30 m off the wall because
at z15 one extent unit is 0.28 m, and a 0.06 m offset would quantise away.

The important property of this archive: values are not new. Every feature carries the `roof` and
`wall` value of its building, taken from the heights archive's own tile (not recomputed), so a
rim is exactly the colour of the cap it sits on. Placement is deterministic from the same
centroid hash that assigns roof/wall (`heights/roofwall.py`), never random per tile, so a
building gets the same gear at every zoom and in every neighbouring tile.

Buildings whose roof the pitched-roof mesh already draws as planes are read from that mesh
(`pitched.py`, the shipped `roofmesh.bin`) and get no flat-roof furniture — no parapet ring, no
ridge quad, no stepped upper volume, no roof gear — because on a slope each of those is either
floating or a second roof. Windows and doors stay: they are on the wall, under the eave, which is
where the mesh draws nothing.

Geometry is generated in a local metric frame (true metres per degree at the building's own
latitude) and mapped back to lon/lat with the same scale, so detail rings are a similarity
transform of the footprint and align with it exactly.

Roof-layer heights are emitted as integers in centimetres *relative to the building's wall top*
(`W = max(height, 3)`), not absolute: a style can then compose them with whatever wall-height
expression it uses (the atlas workspace scales massing by zoom), and a rim always sits on the cap.
Openings are the exception and are anchored to the ground: a door must not slide up a wall when
the style scales massing.

  ROOFMESH_BIN=<...>/roofmesh.bin python3 build_roofs.py          # full build -> ./roofs.pmtiles
  python3 build_roofs.py --bbox=-87.48,20.19,-87.44,20.23 --out /tmp/test.pmtiles
  python3 build_roofs.py --check roofs.pmtiles

Reading the source tile: the archive stores features clipped per tile. Buildings that cross a
z15 tile edge are merged back (same edge-contact test as roofwall.py) so one building gets one
rim, not two fragments, and its `roof` value is the stored one, which is what makes the detail
match the caps exactly.
"""
import argparse
import collections
import gzip
import json
import math
import os
import sys
import time

import numpy as np
from shapely.geometry import LineString, Polygon, box as sbox
from shapely.ops import unary_union

HERE = os.path.dirname(os.path.abspath(__file__))
HEIGHTS = os.environ.get("HEIGHTS_DIR", "/home/admin/costa-atlas-spikes/heights")
sys.path.insert(0, HEIGHTS)
import roofwall as rw  # noqa: E402  (tile parsing, ring decode, contact merge, hash01)

SRC = os.path.join(HEIGHTS, "out6/heights.pmtiles")
OUT = os.path.join(HERE, "roofs.pmtiles")

EXTENT = 4096
Z_ZOOMS = (15,)             # detail zoom; 16+ is overzoomed from 15 by the engine

# ---------------------------------------------------------------- distributions (the budget)
# Every knob that decides *how many* buildings get an item lives here, so the README and the
# report can state the same numbers the build used.
#
# Two changes from the round that priced this archive (`docs/evidence/atlas-roofs`):
#
#  * a pitched building carries no flat-roof furniture. The roof mesh draws its planes, so a
#    parapet ring would float over the slopes, a ridge quad would be a second ridge, and a
#    stepped upper volume would be a second massing on a gable. `pitched.py` answers "is this
#    building's roof drawn as planes by `roofmesh.bin`" from the container's own geometry, so
#    the two archives cannot drift apart: the flag follows the mesh that ships.
#  * the flat-roof rim floor drops from 70 m2 to 40 m2 (the majority of the pixels at the near
#    passes are small houses), and the savings pay for windows and doors on far more buildings.
RIM_MIN_AREA = {15: 40.0}   # m^2; no z14 level (see README: at z14 a 0.3 m rim is sub-pixel)
RIM_MIN_HEIGHT = 2.5
STEP_SHARE = 0.20
STEP_MIN_AREA = 60.0
STEP_INSET = (1.2, 2.5)
STEP_RISE = (1.6, 2.6)
RIDGE_SHARE = 0.25          # the big flat roofs are the blank plates; the line divides them
RIDGE_MIN_AREA = 80.0
RIDGE_MIN_ASPECT = 1.35
GEAR_MIN_AREA = 45.0
TINACO_SHARE = 0.42
BULKHEAD_SHARE = 0.10
AC_SHARE = 0.14
OPEN_MIN_AREA = 100.0       # window bands
DOOR_MIN_AREA = 55.0        # one door per building; cheaper than a band, so it reaches further
OPEN_MIN_HEIGHT = 2.5
OPEN_FACADES = 1            # windows on the longest facade, byte budget
OPEN_FACADES_BIG = 2        # a building over OPEN_TWO_FACADE_AREA m2 gets its second facade too
OPEN_TWO_FACADE_AREA = 220.0
OPEN_MAX_FLOORS = 4         # cap the facade bands to keep the archive byte budget bounded
WINDOW_MAX_PER_FACADE = 4  # a 30 m hotel facade would otherwise carry 15 windows
WINDOW_MAX_SMALL = 3        # under OPEN_TWO_FACADE_AREA m2: three windows read at 1:1, six smear
OPEN_MARGIN = 0.9
WINDOW_W = 1.15
WINDOW_H = 1.15
WINDOW_PROUD = 0.30         # metres; = one extent unit at z15 (0.28 m), so it survives quantising
DOOR_W = 1.0
DOOR_H = 2.05
OPENING_BOTTOM = 0.9
OPENING_TOP_GAP = 1.0

SEED_STEP = 0x51ED2701
SEED_STEP_INSET = 0x7F3A1C05
SEED_STEP_RISE = 0x3C6EF372
SEED_RIDGE = 0x2C1B3D77
SEED_TINACO = 0x1549AB21
SEED_BULK = 0x66D8C413
SEED_AC = 0x0B1E5F77
SEED_GEAR_X = 0x27D4EB2F

METRES_PER_DEG_LAT = 110705.0     # at 20 deg N
METRES_PER_DEG_LON = 104613.0     # 111320 * cos(20 deg)

LAYER_NAMES = ("roof-rim", "roof-step", "roof-ridge", "roof-gear", "openings")
# Each layer carries the tags its paint expression reads, and no others. Everything reads `kind`,
# `b` and `t`; anything whose height is relative to the wall top reads `h`; anything painted from
# the building's own roof ramp reads `roof`. `wall` is used by nothing — the gable ends are the
# mesh's triangles, not this archive — and openings are one fixed dark grey, so they carry no
# palette value at all. Dropping the dead tags is ~2 B per feature, which at this archive's
# 725k features is ~3 MB, and it changes not one pixel.
LAYER_KEYS = {
    "roof-rim": ("kind", "roof", "b", "t", "h"),
    "roof-step": ("kind", "roof", "b", "t", "h"),
    "roof-ridge": ("kind", "roof", "b", "t", "h"),
    "roof-gear": ("kind", "b", "t", "h"),
    "openings": ("kind", "b", "t"),
}
KEYS = ["kind", "roof", "wall", "b", "t", "h"]   # the superset, for readers and the check


# ---------------------------------------------------------------------------------------------
# protobuf / MVT writing. roofwall.py already has the varint and reading half; we add the writer.
# ---------------------------------------------------------------------------------------------

def zigzag(n):
    return (n << 1) if n >= 0 else ((-n << 1) - 1)


def encode_rings(rings):
    """Rings (last point implicit, tile integers) -> one MVT geometry field.

    MVT coordinates are cumulative across the whole geometry, not per ring: the MoveTo that
    starts a ring is the delta from the last point of the previous ring (from 0,0 for the
    first). Writing an absolute MoveTo here was the one bug that pushed detail rings kilometres
    off their building.
    """
    out = bytearray()
    px = py = 0
    for pts in rings:
        x0, y0 = pts[0]
        out += rw.put_varint((1 << 3) | 1)       # MoveTo, count 1
        out += rw.put_varint(zigzag(x0 - px)) + rw.put_varint(zigzag(y0 - py))
        px, py = x0, y0
        rest = pts[1:]
        if rest:
            out += rw.put_varint((len(rest) << 3) | 2)   # LineTo, count n
            for x, y in rest:
                out += rw.put_varint(zigzag(x - px)) + rw.put_varint(zigzag(y - py))
                px, py = x, y
    return bytes(out)


def signed_area(pts):
    s = 0
    for i in range(len(pts)):
        x1, y1 = pts[i]
        x2, y2 = pts[(i + 1) % len(pts)]
        s += x1 * y2 - x2 * y1
    return s


def new_int_value(n):
    if n < 0:
        return rw.put_uint(4, n & ((1 << 64) - 1))
    return rw.put_uint(5, n)


def new_string_value(s):
    return rw.put_bytes(1, s.encode("utf-8"))


def encode_feature(ftype, geometry, tags):
    out = bytearray()
    if tags:
        out += rw.put_bytes(2, b"".join(rw.put_varint(tag) for tag in tags))
    out += rw.put_uint(3, ftype)
    out += rw.put_bytes(4, geometry)
    return bytes(out)


def encode_layer(name, records):
    """records: list of (layer_type, geom_bytes, props dict keyed by tag name)."""
    keys = LAYER_KEYS[name]
    value_index = {}
    values = []
    feats = []
    for ftype, geom, props in records:
        props = [props[k] for k in keys]
        tags = []
        for ki, pv in enumerate(props):
            vk = pv if isinstance(pv, str) else int(pv)
            vi = value_index.get(vk)
            if vi is None:
                vi = len(values)
                value_index[vk] = vi
                values.append(new_string_value(vk) if isinstance(vk, str) else new_int_value(vk))
            tags.append(ki)
            tags.append(vi)
        feats.append(encode_feature(ftype, geom, tags))
    out = bytearray()
    out += rw.put_uint(15, 2)
    out += rw.put_bytes(1, name.encode("utf-8"))
    for f in feats:
        out += rw.put_bytes(2, f)
    for key in keys:
        out += rw.put_bytes(3, key.encode("utf-8"))
    for v in values:
        out += rw.put_bytes(4, v)
    out += rw.put_uint(5, EXTENT)
    return bytes(out)


# ---------------------------------------------------------------------------------------------
# Reading the heights archive: merged footprints, stored roof/wall values.
# ---------------------------------------------------------------------------------------------

class Building:
    __slots__ = ("poly", "local", "area", "h", "roof", "wall", "lon", "lat", "pitched",
                 "rim_yielded")

    def __init__(self, poly, h, roof, wall, lon, lat):
        self.poly = poly          # lon/lat polygon (largest part)
        self.local = None
        self.h = h
        self.roof = roof
        self.wall = wall
        self.lon = lon
        self.lat = lat
        self.area = 0.0
        self.pitched = False      # set from the mesh below (pitched.py): no flat-roof furniture
        self.rim_yielded = False  # the stepped volume took the roof plane, so no parapet ring


def tiles_in_bbox(by_zoom, z, bbox):
    if bbox is None:
        return by_zoom[z]
    lon0, lat0, lon1, lat1 = bbox
    out = []
    for zxy, data in by_zoom[z]:
        _l0, t0, _l1, t1 = rw.tile_bounds(z, zxy[1], zxy[2])
        if not (zxy[1] * (360.0 / 2 ** z) - 180 > lon1 or
                (zxy[1] + 1) * (360.0 / 2 ** z) - 180 < lon0 or t0 > lat1 or t1 < lat0):
            out.append((zxy, data))
    return out


def ring_sign(ring):
    """Signed area in tile coordinates (y down): exterior rings are positive."""
    s = 0
    for i in range(len(ring)):
        x1, y1 = ring[i]
        x2, y2 = ring[(i + 1) % len(ring)]
        s += x1 * y2 - x2 * y1
    return s


def fragments_to_polygons(rings, zxy):
    """Rings in tile integers -> shapely polygons in lon/lat.

    MVT polygons may hold several exterior rings (a multi-part building), and each exterior is
    followed by its holes. Grouping by winding is the only correct split: treating every ring
    after the first as a hole turns a two-part footprint into one distorted polygon.
    """
    if not rings:
        return []
    lon0, lat0, lon1, lat1 = rw.tile_bounds(*zxy)
    dlon, dlat = lon1 - lon0, lat1 - lat0

    def convert(ring):
        arr = np.asarray(ring, dtype=np.float64)
        lon = lon0 + arr[:, 0] / 4096.0 * dlon
        lat = lat1 - arr[:, 1] / 4096.0 * dlat
        return np.column_stack([lon, lat])

    polys = []
    ext = None
    holes = []
    for ring in rings:
        if len(ring) < 4:
            continue
        if ring_sign(ring) > 0:
            if ext is not None:
                polys.append((ext, holes))
            ext = convert(ring)
            holes = []
        elif ext is None:
            ext = convert(ring)          # malformed first ring: keep it as the exterior
        else:
            holes.append(convert(ring))
    if ext is not None:
        polys.append((ext, holes))
    out = []
    for e, h in polys:
        poly = Polygon(e, h)
        if not poly.is_valid:
            poly = poly.buffer(0)
        out.extend(parts_of(poly))
    return out


def load_buildings(by_zoom, z, bbox):
    """Decode a zoom, stitch fragments across tile edges, and return merged buildings.

    Mirrors roofwall.group_zoom's edge test (same contacts, same property agreement), but keeps
    the rings so the merged footprint can be rebuilt. The roof/wall value is taken from the
    archive's own tag, so it is identical to the cap the style already draws.
    """
    selected = tiles_in_bbox(by_zoom, z, bbox)
    order, groups, merged, orphans, heights = rw.group_zoom(selected, z)
    rings_by_index = [None] * len(order)
    props_by_index = [None] * len(order)
    pos = 0
    for zxy, data in selected:
        layers = rw.parse_tile(gzip.decompress(data))
        layer = next(l for l in layers if l.name == "buildings")
        for feature in layer.features:
            rings_by_index[pos] = rw.rings_of(feature.geometry)
            props = layer.props(feature)
            props_by_index[pos] = (float(props.get("height", 0.0)),
                                   int(props["roof"]), int(props["wall"]))
            pos += 1

    out = []
    skipped = 0
    for root, (sx, sy, n, members, minx, miny, maxx, maxy) in groups.items():
        if not members:
            continue
        if len(members) == 1:
            zxy, _fi = order[members[0]]
            polys = fragments_to_polygons(rings_by_index[members[0]], zxy)
        else:
            pieces = []
            for index in members:
                zxy, _fi = order[index]
                pieces.extend(fragments_to_polygons(rings_by_index[index], zxy))
            if not pieces:
                skipped += 1
                continue
            try:
                merged_poly = unary_union(pieces)
            except Exception:
                # Two clipped fragments with a malformed ring can still fail to union at the
                # shared edge. Keep the largest piece: a building gets one rim either way.
                merged_poly = max(pieces, key=lambda p: p.area)
            polys = parts_of(merged_poly)
        polys = [p for p in polys if not p.is_empty and p.area > 1e-12]
        if not polys:
            skipped += 1
            continue
        poly = max(polys, key=lambda p: p.area)
        if poly.geom_type != "Polygon":
            skipped += 1
            continue
        h, roof, wall = props_by_index[members[0]]
        out.append(Building(poly, h, roof, wall, sx / n, sy / n))
    return out, merged, skipped


# ---------------------------------------------------------------------------------------------
# Geometry helpers. Generation is in a local metric frame; emission is in lon/lat arrays.
# ---------------------------------------------------------------------------------------------

class Local:
    """lon/lat <-> metres for one building, exact at its own latitude."""

    def __init__(self, lon, lat):
        self.lon0 = lon
        self.lat0 = lat
        self.mx = METRES_PER_DEG_LON * math.cos(math.radians(lat)) / math.cos(math.radians(20.0))
        self.my = METRES_PER_DEG_LAT


def parts_of(geom):
    if geom is None or geom.is_empty:
        return []
    if geom.geom_type == "Polygon":
        return [geom]
    if geom.geom_type in ("MultiPolygon", "GeometryCollection"):
        return [g for g in geom.geoms if g.geom_type == "Polygon" and not g.is_empty]
    return []


def to_local(poly, loc):
    def conv(arr):
        arr = np.asarray(arr, dtype=np.float64)
        return np.column_stack([(arr[:, 0] - loc.lon0) * loc.mx, (arr[:, 1] - loc.lat0) * loc.my])
    ext = conv(poly.exterior.coords)
    holes = [conv(r.coords) for r in poly.interiors]
    p = Polygon(ext, holes)
    if not p.is_valid:
        p = p.buffer(0)
        if p.geom_type == "MultiPolygon":
            p = max(p.geoms, key=lambda g: g.area)
    return p


def poly_arrays(geom):
    """shapely polygon(s) -> [(exterior ndarray, [hole ndarrays])] in the same frame."""
    out = []
    for p in parts_of(geom):
        out.append((np.asarray(p.exterior.coords), [np.asarray(r.coords) for r in p.interiors]))
    return out


def arrays_to_lonlat(parts, loc):
    out = []
    for ext, holes in parts:
        e = np.column_stack([ext[:, 0] / loc.mx + loc.lon0, ext[:, 1] / loc.my + loc.lat0])
        h = [np.column_stack([a[:, 0] / loc.mx + loc.lon0, a[:, 1] / loc.my + loc.lat0])
             for a in holes]
        out.append((e, h))
    return out


def arrays_bbox(parts):
    xmin = ymin = math.inf
    xmax = ymax = -math.inf
    for ext, holes in parts:
        xmin = min(xmin, float(ext[:, 0].min()))
        xmax = max(xmax, float(ext[:, 0].max()))
        ymin = min(ymin, float(ext[:, 1].min()))
        ymax = max(ymax, float(ext[:, 1].max()))
    return xmin, ymin, xmax, ymax


def arrays_to_shapely(parts):
    geoms = [Polygon(ext, holes) for ext, holes in parts]
    return geoms[0] if len(geoms) == 1 else unary_union(geoms)


def longest_axis(poly):
    rect = poly.minimum_rotated_rectangle
    if rect.geom_type != "Polygon":
        return 1.0, 1.0, (1.0, 0.0), (0.0, 1.0), poly.centroid
    c = list(rect.exterior.coords)[:4]
    edges = [(c[i], c[(i + 1) % 4]) for i in range(4)]
    edges.sort(key=lambda e: math.hypot(e[1][0] - e[0][0], e[1][1] - e[0][1]))
    short, long_ = edges[0], edges[-1]
    L = math.hypot(long_[1][0] - long_[0][0], long_[1][1] - long_[0][1])
    W = math.hypot(short[1][0] - short[0][0], short[1][1] - short[0][1])
    u = ((long_[1][0] - long_[0][0]) / L, (long_[1][1] - long_[0][1]) / L) if L else (1.0, 0.0)
    v = (-u[1], u[0])
    return L, W, u, v, rect.centroid


def oriented_box(center, u, v, w, d, sign=1):
    cx, cy = center
    ux, uy = (u[0], u[1]) if sign > 0 else (-u[0], -u[1])
    vx, vy = (v[0], v[1]) if sign > 0 else (-v[0], -v[1])
    pts = []
    for su, sv in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
        pts.append((cx + ux * w / 2 * su + vx * d / 2 * sv,
                    cy + uy * w / 2 * su + vy * d / 2 * sv))
    return Polygon(pts)


def gear_candidates(surface, u, v):
    c = surface.representative_point()
    pts = [(c.x, c.y)]
    for du, dv in ((1.9, 0), (-1.9, 0), (0, 1.5), (0, -1.5),
                   (1.9, 1.5), (-1.9, 1.5), (1.9, -1.5), (-1.9, -1.5),
                   (3.2, 0), (-3.2, 0), (0, 2.7), (0, -2.7)):
        pts.append((c.x + u[0] * du + v[0] * dv, c.y + u[1] * du + v[1] * dv))
    return pts


def detail_items(b, params):
    """Return [(layer, kind, db_cm, dt_cm, [(exterior, holes)])] in local metres."""
    items = []
    area = b.area
    poly = b.local
    placed = []

    # ---- A. parapet rim ----------------------------------------------------------------
    # Flat roofs only: on a building whose roof the mesh draws as planes, a ring 0.45 m above
    # the cap would hang over the slope, and its inner edge would be above nothing.
    if (not b.pitched) and b.h >= RIM_MIN_HEIGHT and area >= params["rim_min"]:
        outer = poly.buffer(-0.15, join_style=2, quad_segs=1)
        inner = outer.buffer(-0.30, join_style=2, quad_segs=1)
        if not inner.is_empty:
            rim = outer.difference(inner)
            parts = [p for p in poly_arrays(rim) if Polygon(p[0], p[1]).area > 0.3]
            if parts:
                # b = 25: base sits on the roof cap (W + 0.25). t = 70: 0.45 m above it.
                items.append(("roof-rim", "rim", 25, 70, parts))

    # ---- C. stepped upper volume -------------------------------------------------------
    # A ring 0.45 m above the cap with an inner box rising out of it reads as a tray at close
    # range, so the two exclude each other, as the step already does with the ridge line. The
    # step takes the roof plane — a second storey is the stronger read from distance — and the
    # rim yields, rather than the step disappearing from every roof that has a parapet.
    stepped = False
    step_poly = None
    step_rise_cm = 0
    if (not b.pitched) and area >= STEP_MIN_AREA and rw.hash01(b.lon, b.lat, SEED_STEP) < STEP_SHARE:
        inset = STEP_INSET[0] + (STEP_INSET[1] - STEP_INSET[0]) * rw.hash01(
            b.lon, b.lat, SEED_STEP_INSET)
        up = poly.buffer(-inset, join_style=2, quad_segs=1)
        if (not up.is_empty) and up.area >= max(12.0, 0.22 * area):
            rise = STEP_RISE[0] + (STEP_RISE[1] - STEP_RISE[0]) * rw.hash01(
                b.lon, b.lat, SEED_STEP_RISE)
            step_rise_cm = int(round(rise * 100))
            parts = [p for p in poly_arrays(up) if Polygon(p[0], p[1]).area > 8]
            if parts:
                rim_i = next((i for i, it in enumerate(items) if it[0] == "roof-rim"), None)
                if rim_i is not None:
                    items.pop(rim_i)
                    b.rim_yielded = True
                items.append(("roof-step", "step", 0, step_rise_cm, parts))
                stepped = True
                step_poly = up

    # ---- B. ridge line -----------------------------------------------------------------
    if (not b.pitched) and (not stepped) and area >= RIDGE_MIN_AREA and \
            rw.hash01(b.lon, b.lat, SEED_RIDGE) < RIDGE_SHARE:
        L, Wd, u, v, c = longest_axis(poly)
        if Wd > 0 and L / Wd >= RIDGE_MIN_ASPECT and L >= 8.0:
            half = 0.42 * L
            line = LineString([(c.x - u[0] * half, c.y - u[1] * half),
                               (c.x + u[0] * half, c.y + u[1] * half)])
            band = line.buffer(0.125, cap_style=2, join_style=2)
            band = band.intersection(poly.buffer(-0.55, join_style=2, quad_segs=1))
            parts = [p for p in poly_arrays(band) if Polygon(p[0], p[1]).area > 1.0]
            if parts:
                items.append(("roof-ridge", "ridge", 27, 29, parts))

    # ---- D. rooftop gear ---------------------------------------------------------------
    if (not b.pitched) and area >= GEAR_MIN_AREA:
        if stepped and step_poly is not None:
            surface = step_poly.buffer(-0.55, join_style=2, quad_segs=1)
            base_cm = step_rise_cm
        else:
            surface = poly.buffer(-1.00, join_style=2, quad_segs=1)
            base_cm = 25
        if (not surface.is_empty) and surface.area > 1.5:
            L, Wd, u, v, c = longest_axis(surface)
            cands = gear_candidates(surface, u, v)
            wants = []
            if rw.hash01(b.lon, b.lat, SEED_BULK) < BULKHEAD_SHARE:
                wants.append(("bulkhead", 2.2, 2.4, 240))
            if rw.hash01(b.lon, b.lat, SEED_TINACO) < TINACO_SHARE:
                wants.append(("tinaco", 1.1, 1.1, 110))
            if rw.hash01(b.lon, b.lat, SEED_AC) < AC_SHARE:
                wants.append(("ac", 0.9, 0.7, 80))
            for kind, w, d, tall in wants:
                for (px, py) in cands:
                    if kind == "tinaco":
                        cand = Polygon([(px + math.cos(a * math.pi / 4) * 0.55,
                                         py + math.sin(a * math.pi / 4) * 0.55)
                                        for a in range(8)])
                    else:
                        # deterministic quarter-turn from the position, so gear is not all
                        # aligned with the roof's long axis
                        sign = 1 if rw.hash01(px * 1e-3, py * 1e-3, SEED_GEAR_X) > 0.5 else -1
                        cand = oriented_box((px, py), u, v, w, d, sign)
                    if not surface.contains(cand):
                        continue
                    if any(cand.buffer(0.10).intersects(q) for q in placed):
                        continue
                    placed.append(cand)
                    # The tank's little frame is not modelled (no thin poles): the tank is
                    # 1.10 m tall from the cap, so it reads as sitting on the roof, not floating.
                    items.append(("roof-gear", kind, base_cm, base_cm + tall, poly_arrays(cand)))
                    break

    return items


def opening_items(b, params):
    """Window bands on the longest facade (two on a big building) and one door.

    The two items have their own floors: a door is one quad and a window band is one quad per
    window, so a small house can afford the door that reads at street level without paying for
    a band that would be a smear at z16.
    """
    want_windows = b.area >= params["open_min"]
    want_door = b.area >= DOOR_MIN_AREA
    if b.h < OPEN_MIN_HEIGHT or not (want_windows or want_door):
        return []
    poly = b.local
    coords = list(poly.exterior.coords)[:-1]
    if len(coords) < 3:
        return []
    n = len(coords)
    facades = []
    for i in range(n):
        p1 = coords[i]
        p2 = coords[(i + 1) % n]
        dx, dy = p2[0] - p1[0], p2[1] - p1[1]
        L = math.hypot(dx, dy)
        if L < 3.5:
            continue
        ux, uy = dx / L, dy / L
        nx, ny = uy, -ux            # outward for a CCW exterior ring in the metric frame
        facades.append((L, p1, (ux, uy), (nx, ny)))
    if not facades:
        return []
    facades.sort(key=lambda f: -f[0])

    out = []
    floors = []
    band_count = min(OPEN_MAX_FLOORS, max(1, int(b.h // 3.0)))
    low = OPENING_BOTTOM + WINDOW_H / 2
    high = b.h - OPENING_TOP_GAP - WINDOW_H / 2
    if band_count == 1:
        center = b.h / 2
        sill = center - WINDOW_H / 2
        floors.append((sill, sill + WINDOW_H, 0))
    elif high >= low:
        for f in range(band_count):
            center = low + (high - low) * f / (band_count - 1)
            sill = center - WINDOW_H / 2
            floors.append((sill, sill + WINDOW_H, f))
    def quad(p1, u, nrm, c, width):
        a = (p1[0] + u[0] * (c - width / 2), p1[1] + u[1] * (c - width / 2))
        bb = (p1[0] + u[0] * (c + width / 2), p1[1] + u[1] * (c + width / 2))
        pts = np.array([a, bb,
                        (bb[0] + nrm[0] * WINDOW_PROUD, bb[1] + nrm[1] * WINDOW_PROUD),
                        (a[0] + nrm[0] * WINDOW_PROUD, a[1] + nrm[1] * WINDOW_PROUD)])
        return (np.vstack([pts, pts[:1]]), [])

    # A big building gets its two longest facades, so a camera looking at either of the two
    # faces it can see finds windows; a house keeps one, which is what the byte budget pays for.
    big = b.area >= OPEN_TWO_FACADE_AREA
    per_floor = {fl: [] for _s, _t, fl in floors}
    for L, p1, u, nrm in (facades[:OPEN_FACADES_BIG if big else OPEN_FACADES]
                          if want_windows and floors else []):
        usable = L - 2 * OPEN_MARGIN
        if usable < WINDOW_W:
            continue
        count = min(WINDOW_MAX_PER_FACADE if big else WINDOW_MAX_SMALL,
                    max(1, int(usable // 1.8)))
        while count > 1 and count * WINDOW_W > usable:
            count -= 1
        spacing = usable / count
        for i in range(count):
            c = OPEN_MARGIN + spacing * (i + 0.5)
            for sill, top, fl in floors:
                per_floor[fl].append(quad(p1, u, nrm, c, WINDOW_W))

    # Openings are anchored to the ground, not to the wall top: a door stays a door when a
    # style scales massing with zoom. `b`/`t` here are centimetres above the building's floor.
    for sill, top, fl in floors:
        if per_floor[fl]:
            base_cm = int(round(sill * 100))
            out.append(("openings", "window", base_cm,
                        base_cm + int(round(WINDOW_H * 100)), per_floor[fl]))

    if want_door:
        L, p1, u, nrm = facades[0]
        out.append(("openings", "door", 0, int(round(DOOR_H * 100)),
                    [quad(p1, u, nrm, 0.4 * L, DOOR_W)]))
    return out


# ---------------------------------------------------------------------------------------------
# Quantising to tile coordinates and packing.
# ---------------------------------------------------------------------------------------------

def tile_range(bbox, z):
    n = 2 ** z

    def tx(lon):
        return int(math.floor((lon + 180.0) / 360.0 * n))

    def ty(lat):
        lat = max(min(lat, 85.0), -85.0)
        return int(math.floor((1.0 - math.log(math.tan(math.radians(lat)) +
                                              1 / math.cos(math.radians(lat))) / math.pi) / 2.0 * n))
    return tx(bbox[0]), ty(bbox[3]), tx(bbox[2]), ty(bbox[1])


def quantise_parts(parts, z, tx, ty, extent=EXTENT):
    """All rings of one feature in this tile's integer grid (multi-ring geometry)."""
    lon0, lat0, lon1, lat1 = rw.tile_bounds(z, tx, ty)
    sx = extent / (lon1 - lon0)
    sy = extent / (lat1 - lat0)
    rings = []
    for ext, holes in parts:
        for ri, arr in enumerate([ext] + holes):
            ix = np.rint((arr[:, 0] - lon0) * sx).astype(np.int64)
            iy = np.rint((lat1 - arr[:, 1]) * sy).astype(np.int64)
            pts = []
            last = None
            for x, y in zip(ix.tolist(), iy.tolist()):
                if last == (x, y):
                    continue
                pts.append((x, y))
                last = (x, y)
            if len(pts) > 1 and pts[0] == pts[-1]:
                pts.pop()
            if len(pts) < 3:
                if ri == 0:
                    break          # degenerate exterior: drop the whole part
                continue
            area2 = signed_area(pts)
            if (area2 > 0) != (ri == 0):
                pts.reverse()
            rings.append(pts)
    if not rings:
        return b""
    return encode_rings(rings)


def emit(buckets, b, z, layer, kind, db, dt, parts):
    """Clip one item's lon/lat parts to the tiles it touches, one feature per tile."""
    if not parts:
        return 0
    xmin, ymin, xmax, ymax = arrays_bbox(parts)
    tx0, ty0, tx1, ty1 = tile_range((xmin, ymin, xmax, ymax), z)
    written = 0
    for tx in range(tx0, tx1 + 1):
        for ty in range(ty0, ty1 + 1):
            lon0, lat0, lon1, lat1 = rw.tile_bounds(z, tx, ty)
            if xmax < lon0 or xmin > lon1 or ymax < lat0 or ymin > lat1:
                continue
            if xmin >= lon0 and xmax <= lon1 and ymin >= lat0 and ymax <= lat1:
                if os.environ.get("ROOFS_DEBUG"):
                    sx = EXTENT / (lon1 - lon0)
                    sy = EXTENT / (lat1 - lat0)
                    for ext, _h in parts:
                        qx = (ext[:, 0] - lon0) * sx
                        qy = (lat1 - ext[:, 1]) * sy
                        if qx.min() < -1 or qy.min() < -1 or qx.max() > EXTENT + 1 or qy.max() > EXTENT + 1:
                            print("OUTSIDE", layer, kind, "tile", z, tx, ty, "bbox",
                                  (xmin, ymin, xmax, ymax), "tile bounds", (lon0, lat0, lon1, lat1),
                                  "q", (qx.min(), qy.min(), qx.max(), qy.max()), flush=True)
                geom = quantise_parts(parts, z, tx, ty)
            else:
                clipped = arrays_to_shapely(parts).intersection(
                    sbox(lon0, lat0, lon1, lat1))
                geom = quantise_parts(poly_arrays(clipped), z, tx, ty)
            if geom:
                tags = {"kind": kind, "roof": b.roof, "b": db, "t": dt,
                        "h": int(round(b.h * 100))}
                buckets[(z, tx, ty)].append((layer, 3, geom,
                                             {k: tags[k] for k in LAYER_KEYS[layer]}))
                written += 1
    return written


# ---------------------------------------------------------------------------------------------
# Build
# ---------------------------------------------------------------------------------------------

def build(args):
    t0 = time.time()
    # RIM_MIN_AREA is per zoom (there is one detail zoom, 15); the emission loop below applies
    # the floor for that zoom.
    params = {"rim_min": RIM_MIN_AREA[max(Z_ZOOMS)], "open_min": OPEN_MIN_AREA}
    bbox = tuple(float(v) for v in args.bbox.split(",")) if args.bbox else None
    if bbox and len(bbox) != 4:
        raise SystemExit("--bbox needs lon0,lat0,lon1,lat1")

    with open(SRC, "rb") as handle:
        get_bytes = rw.MmapSource(handle)
        header = rw.Reader(get_bytes).header()
        by_zoom = collections.defaultdict(list)
        for zxy, data in rw.all_tiles(get_bytes):
            if zxy[0] in Z_ZOOMS:
                by_zoom[zxy[0]].append((zxy, data))
    print(f"source {SRC}: " + ", ".join(f"z{z} {len(by_zoom[z])} tiles" for z in Z_ZOOMS),
          flush=True)

    buildings, merged, skipped = load_buildings(by_zoom, 15, bbox)
    if args.limit:
        buildings = buildings[:args.limit]
    print(f"buildings {len(buildings)} (merged fragments {merged}, skipped {skipped})", flush=True)

    buckets = collections.defaultdict(list)   # (z,tx,ty) -> records
    counts = collections.Counter()            # (layer, kind) -> items placed
    # Coverage is counted per building, not per feature: a building has a rim or it does not.
    coverage = collections.Counter()
    pitched_index = None
    if args.mesh:
        import pitched as P
        pitched_index = P.Pitched(args.mesh)
        print(f"mesh {args.mesh}: {pitched_index.records} pitched "
              f"z15 records in {len(pitched_index.hulls)} tiles "
              f"({time.time() - t0:.0f}s)", flush=True)
    tgen = time.time()

    for n, b in enumerate(buildings):
        loc = Local(b.lon, b.lat)
        local = to_local(b.poly, loc)
        if local.is_empty or local.area < 8.0:
            continue
        b.local = local
        b.area = local.area
        b.pitched = bool(pitched_index and
                         pitched_index.is_pitched(b.lon, b.lat, b.h, b.roof, b.wall, b.poly))
        coverage["buildings"] += 1
        coverage["pitched" if b.pitched else "flat"] += 1
        items = detail_items(b, params)
        items += opening_items(b, params)
        if b.h >= OPEN_MIN_HEIGHT and b.area >= params["open_min"]:
            coverage[f"window_bands_{min(OPEN_MAX_FLOORS, max(1, int(b.h // 3.0)))}"] += 1
        # Roofs where the stepped volume took the plane and the parapet ring yielded: the
        # building keeps a real second storey instead of a tray-like lip plus an inner box.
        if getattr(b, "rim_yielded", False):
            coverage["rim-yielded-to-step"] += 1

        got = set()
        for layer, kind, db, dt, parts_m in items:
            counts[(layer, kind)] += 1
            parts_ll = arrays_to_lonlat(parts_m, loc)
            if layer in ("roof-rim", "roof-step", "roof-ridge", "roof-gear", "openings"):
                got.add(layer)
            for z in Z_ZOOMS:
                # Zoom gating: every layer ships at z15 and is overzoomed above it. The z14
                # level was cut from the budget (a 0.3 m rim is sub-pixel at z14).
                if layer in ("roof-rim", "roof-step") and b.area < RIM_MIN_AREA[z]:
                    got.discard(layer)
                    continue
                if layer in ("roof-gear", "roof-ridge", "openings") and z == 14:
                    continue
                if emit(buckets, b, z, layer, kind, db, dt, parts_ll):
                    pass
        for layer in got:
            coverage[layer] += 1
        if (n + 1) % 20000 == 0:
            print(f"  generated {n + 1}/{len(buildings)} buildings ({time.time() - tgen:.1f}s)",
                  flush=True)
    gen_seconds = time.time() - tgen
    total_records = sum(len(v) for v in buckets.values())
    print(f"generated in {gen_seconds:.1f}s; {total_records} feature records", flush=True)

    # ---- write the archive, tiles in tileid order -----------------------------------------
    from pmtiles.writer import Writer
    from pmtiles.tile import zxy_to_tileid, Compression, TileType
    zoom_stats = {}
    layer_bytes = collections.Counter()
    with open(args.out, "wb") as fh:
        writer = Writer(fh)
        written = 0
        for (z, tx, ty) in sorted(buckets, key=lambda k: zxy_to_tileid(*k)):
            records = buckets[(z, tx, ty)]
            by_layer = collections.OrderedDict()
            for layer, ftype, geom, props in records:
                by_layer.setdefault(layer, []).append((ftype, geom, props))
            parts = []
            for name, recs in by_layer.items():
                encoded = encode_layer(name, recs)
                # A tile is a sequence of layer messages: field 3, wire 2, length-delimited.
                parts.append(rw.put_bytes(3, encoded))
                layer_bytes[(z, name)] += len(gzip.compress(encoded, 6))
            tile = b"".join(parts)
            data = gzip.compress(tile, 6)
            writer.write_tile(zxy_to_tileid(z, tx, ty), data)
            written += 1
            st = zoom_stats.setdefault(z, {"tiles": 0, "features": 0, "bytes": [],
                                           "layers": collections.Counter()})
            st["tiles"] += 1
            st["features"] += len(records)
            st["bytes"].append(len(data))
            for layer, _f, _g, _p in records:
                st["layers"][layer] += 1
        metadata = {
            "name": "Riviera Maya roof detail",
            "description": "Parapet rims, stepped upper volumes, ridge lines, rooftop gear and "
                           "wall openings for the Costa Atlas buildings archive; roof/wall values "
                           "inherited from out6/heights.pmtiles",
            "attribution": "OSM ODbL 1.0; Google Open Buildings 2.5D CC BY 4.0; GHSL CC BY 4.0; "
                           "Overture Maps",
            "layers": {name: {"fields": {k: ("String" if k == "kind" else "Number")
                                         for k in LAYER_KEYS[name]}}
                       for name in LAYER_NAMES},
        }
        writer.finalize({
            "tile_compression": Compression.GZIP, "tile_type": TileType.MVT, "clustered": True,
            "min_lon_e7": header["min_lon_e7"], "min_lat_e7": header["min_lat_e7"],
            "max_lon_e7": header["max_lon_e7"], "max_lat_e7": header["max_lat_e7"],
            "center_zoom": 15, "center_lon_e7": header["center_lon_e7"],
            "center_lat_e7": header["center_lat_e7"],
            "min_zoom": min(Z_ZOOMS), "max_zoom": max(Z_ZOOMS),
        }, metadata)
    size = os.path.getsize(args.out)

    summary = {"archive": args.out, "bytes": size, "features": total_records,
               "build_seconds": round(time.time() - t0, 1),
               "generate_seconds": round(gen_seconds, 1), "zooms": {}}
    for z in sorted(zoom_stats):
        sizes = sorted(zoom_stats[z]["bytes"])
        summary["zooms"][z] = {
            "tiles": zoom_stats[z]["tiles"], "features": zoom_stats[z]["features"],
            "layers": {name: zoom_stats[z]["layers"][name]
                       for name in LAYER_NAMES if zoom_stats[z]["layers"][name]},
            "layer_bytes": {name: layer_bytes[(z, name)]
                            for name in LAYER_NAMES if layer_bytes[(z, name)]},
            "bytes_total": sum(sizes),
            "tile_bytes_p50": sizes[int(0.50 * (len(sizes) - 1))],
            "tile_bytes_p95": sizes[int(0.95 * (len(sizes) - 1))],
            "tile_bytes_p99": sizes[int(0.99 * (len(sizes) - 1))],
            "tile_bytes_max": max(sizes),
        }
    summary["item_counts"] = {f"{layer}/{kind}": v for (layer, kind), v in sorted(counts.items())}
    # Shares of the buildings this run saw: the answer to "how much of the town has detail".
    total = max(1, coverage["buildings"])
    summary["coverage"] = {
        "buildings": coverage["buildings"],
        "pitched": coverage["pitched"],
        "pitched_share": round(coverage["pitched"] / total, 4),
        "flat": coverage["flat"],
        "flat_share": round(coverage["flat"] / total, 4),
        "roof-rim": coverage["roof-rim"],
        "roof-rim_share": round(coverage["roof-rim"] / total, 4),
        "roof-step": coverage["roof-step"],
        "roof-step_share": round(coverage["roof-step"] / total, 4),
        "roof-ridge": coverage["roof-ridge"],
        "roof-ridge_share": round(coverage["roof-ridge"] / total, 4),
        "roof-gear": coverage["roof-gear"],
        "roof-gear_share": round(coverage["roof-gear"] / total, 4),
        "openings": coverage["openings"],
        "openings_share": round(coverage["openings"] / total, 4),
        "window_band_buildings": {
            str(n): coverage[f"window_bands_{n}"] for n in range(1, OPEN_MAX_FLOORS + 1)
        },
        "rim-yielded-to-step": coverage["rim-yielded-to-step"],
    }
    summary["distributions"] = {
        "rim_min_area": RIM_MIN_AREA, "rim_min_height": RIM_MIN_HEIGHT,
        "step_share": STEP_SHARE, "step_min_area": STEP_MIN_AREA,
        "step_inset_m": list(STEP_INSET), "step_rise_m": list(STEP_RISE),
        "ridge_share": RIDGE_SHARE, "ridge_min_area": RIDGE_MIN_AREA,
        "ridge_min_aspect": RIDGE_MIN_ASPECT,
        "gear_min_area": GEAR_MIN_AREA, "tinaco_share": TINACO_SHARE,
        "bulkhead_share": BULKHEAD_SHARE, "ac_share": AC_SHARE,
        "open_min_area": OPEN_MIN_AREA, "door_min_area": DOOR_MIN_AREA,
        "open_min_height": OPEN_MIN_HEIGHT,
        "open_facades": OPEN_FACADES, "open_facades_big": OPEN_FACADES_BIG,
        "open_two_facade_area": OPEN_TWO_FACADE_AREA, "open_max_floors": OPEN_MAX_FLOORS,
        "window_max_per_facade": WINDOW_MAX_PER_FACADE,
        "window_max_small": WINDOW_MAX_SMALL,
        "window_w_m": WINDOW_W, "window_h_m": WINDOW_H,
        "window_proud_m": WINDOW_PROUD, "door_w_m": DOOR_W, "door_h_m": DOOR_H,
    }
    report = args.report or os.path.join(os.path.dirname(os.path.abspath(args.out)),
                                         "build_report.json")
    with open(report, "w") as fh:
        json.dump(summary, fh, indent=2)
    print(json.dumps(summary, indent=2), flush=True)
    return 0


# ---------------------------------------------------------------------------------------------
# Check
# ---------------------------------------------------------------------------------------------

def check(path):
    from pmtiles.reader import Reader, MmapSource, all_tiles
    failures = []
    with open(path, "rb") as fh:
        src = MmapSource(fh)
        header = Reader(src).header()
        md = Reader(src).metadata()
        tiles = {zxy: data for zxy, data in all_tiles(src)}
    print(f"{path}: {len(tiles)} tiles, z{header['min_zoom']}-{header['max_zoom']}, "
          f"{os.path.getsize(path)} bytes")
    print(f"metadata layers {sorted(md['layers'])}")
    counts = collections.Counter()
    zoom_counts = collections.Counter()
    kinds = collections.defaultdict(collections.Counter)
    for (z, tx, ty), data in tiles.items():
        layers = rw.parse_tile(gzip.decompress(data))
        for layer in layers:
            for feature in layer.features:
                props = layer.props(feature)
                counts[layer.name] += 1
                zoom_counts[(z, layer.name)] += 1
                kinds[layer.name][props.get("kind", "?")] += 1
                if "roof" in LAYER_KEYS[layer.name]:
                    if "roof" not in props:
                        failures.append(f"{layer.name}: missing roof tag")
                    elif not (0 <= int(props["roof"]) <= 255):
                        failures.append(f"{layer.name}: roof out of range {props['roof']}")
    for z in sorted({k[0] for k in zoom_counts}):
        print(f"z{z}: " + ", ".join(f"{name} {zoom_counts[(z, name)]}" for name in LAYER_NAMES
                                    if zoom_counts[(z, name)]))
    for name in LAYER_NAMES:
        print(f"{name}: {counts[name]} features, kinds {dict(kinds[name])}")
    print("FAIL" if failures else "PASS")
    return 1 if failures else 0


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--out", default=OUT)
    ap.add_argument("--bbox", help="lon0,lat0,lon1,lat1 to restrict the build (testing)")
    ap.add_argument("--limit", type=int, help="only the first N buildings (testing)")
    ap.add_argument("--report", help="build_report.json path (default: beside --out)")
    ap.add_argument("--mesh", default=os.environ.get("ROOFMESH_BIN"),
                    help="roofmesh.bin; a building it draws with pitched planes gets no "
                         "flat-roof furniture (default: $ROOFMESH_BIN)")
    ap.add_argument("--check", metavar="ARCHIVE", help="verify a built archive")
    args = ap.parse_args()
    if args.check:
        raise SystemExit(check(args.check))
    raise SystemExit(build(args))


if __name__ == "__main__":
    main()
