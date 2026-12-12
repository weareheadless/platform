"""Bake `baked-light.pmtiles`: cast shadow + ambient occlusion from the heights archive.

One sun, the one the workspace map already draws: `light.position: [1.3, 140, 30]` in
`front/src/designs/atlas/lib/map-client.ts` is azimuth 140 deg clockwise from north
(south-east) and polar 30 deg, i.e. 60 deg above the horizon. MapLibre packs that as
x = r cos(A+90) sin(p), y = r sin(A+90) sin(p), z = r cos(p); the azimuth sweep in
tools/azimuth-sweep.mjs confirms a south wall peaks at A=180, so A is the sun's compass
bearing. Cast shadow therefore runs to azimuth 320 (north-west) with length h/tan(60)
times the style's own height exaggeration at that zoom.

Method, per 256 px tile:
  1. rasterise the archive's footprints (z15 decode, heights as metres) into a heightfield
     at 2x the tile's pixel size, padded by the longest shadow plus the AO radius;
  2. rotate that field so the shadow direction is +x, sweep it once: the shadow height at a
     cell is max over upwind cells of (h - distance * tan(elev)); a cell is shaded when that
     exceeds its own height;
  3. ambient occlusion from the same field: 8 azimuths, horizon angle out to 45 m, sky
     visibility = 1 - mean(sin(horizon));
  4. rotate back, combine the two as one straight-alpha ink layer, blur 1 px, WebP.

Tiles are written only where the result has shade; ocean, jungle and every zoom that cannot
show a 3 m shadow (z11-12 at 300+ m/px) simply carry no tile.

  python3 bake_light.py                 # writes out/baked-light.pmtiles
  python3 bake_light.py --zoom 15 --tile 8422 14505 --probe   # one tile to out/probe-*.png
"""
import argparse
import io
import math
import os
import pickle
import time

import numpy as np
import rasterio.features
from PIL import Image, ImageFilter
from pmtiles.tile import Compression, TileType, zxy_to_tileid
from pmtiles.writer import Writer
from rasterio.enums import MergeAlg
from rasterio.transform import Affine
from scipy.ndimage import map_coordinates
from shapely.strtree import STRtree

import feet

HERE = os.path.dirname(os.path.abspath(__file__))
WORLD = 40075016.686
HALF = WORLD / 2
R = 6378137.0

AZIMUTH = 140.0            # deg clockwise from north, from the map's light.position
ELEVATION = 35.0           # deg above horizon: look C. shadow = h / tan(35) = 1.43 h
SHADOW_AZ = (AZIMUTH + 180.0) % 360.0
TAN_ELEV = math.tan(math.radians(ELEVATION))
SX, SY = math.sin(math.radians(SHADOW_AZ)), math.cos(math.radians(SHADOW_AZ))   # east, north
PX, PY = -SY, SX            # perpendicular, in the rotation frame

AO_RADIUS = 16.0
AO_STEPS = 8
AO_GAIN = 1.6
AO_MAX = 0.52
SHADOW_MAX = 0.54
ALPHA_CAP = 0.78
INK = (18, 49, 59)          # COAST.ink: the colour of the map's own shadow pass

ZMIN, ZMAX = 11, 15
TS = 256
LOSSLESS_LIMIT = 9000       # bytes; above this a tile goes q90 (alpha stays lossless)
# WebP codes the alpha plane losslessly even in lossy mode, so the byte cost of this layer is
# the entropy of the alpha, not the colour. Alpha is quantised to a dozen shade steps and the
# tile is blurred before that: a shade layer is a soft field, and 12 steps over a 46% ceiling
# are 3.8% apart, invisible next to the volumes, and a tenth of the bytes of 256 steps.
SHADE_LEVELS = 12
BLUR = 0.9

# The style's drawn height multiplier (fill-extrusion-height). The ground shadow is cast by
# the volume the map actually draws, not by the measured height alone: without it a 6 m
# house at z15, drawn 2.1x tall, floats on a shadow two thirds its own length.
EXAGGERATION = [(14.0, 2.6), (15.5, 1.9), (16.6, 1.3), (17.4, 1.0)]


def exaggeration(z):
    xs = [p[0] for p in EXAGGERATION]
    ys = [p[1] for p in EXAGGERATION]
    return float(np.interp(z, xs, ys))


def feet_world(lon, lat):
    """lon/lat -> web-mercator metres (y north). Same frame as feet.world_xy."""
    return (R * math.radians(lon), R * math.log(math.tan(math.pi / 4 + math.radians(lat) / 2)))


def tile_merc(z, tx, ty):
    size = WORLD / 2 ** z
    x0 = tx * size - HALF
    y1 = HALF - ty * size
    return x0, y1 - size, x0 + size, y1


def tile_lat(z, ty):
    size = WORLD / 2 ** z
    yc = HALF - (ty + 0.5) * size
    return math.degrees(math.atan(math.sinh(yc / R)))


def shift2(a, di, dj, fill=0.0):
    """a[i+di, j+dj] = a[i, j] (zeros outside). Positive di moves content down (south)."""
    out = np.full_like(a, fill)
    h, w = a.shape
    src = a[max(0, -di):h - max(0, di), max(0, -dj):w - max(0, dj)]
    out[max(0, di):h - max(0, -di), max(0, dj):w - max(0, -dj)] = src
    return out


def heightfield(feats, x0, y1, cell, w, h):
    """Max-height raster of (geom, height) in world mercator, north-up, row 0 at y1."""
    if not feats:
        return np.zeros((h, w), dtype=np.float32)
    shapes = [(g, float(hh)) for g, hh in sorted(feats, key=lambda f: f[1])]
    out = rasterio.features.rasterize(
        shapes,
        out_shape=(h, w),
        transform=Affine(cell, 0, x0, 0, -cell, y1),
        fill=0.0,
        dtype="float32",
        merge_alg=MergeAlg.replace,
    )
    return out


def rotate_to_shadow(H, x0, y1, cell):
    """Resample the padded north-up field into a frame whose +row axis is the shadow direction."""
    h, w = H.shape
    xs = np.array([x0, x0 + w * cell, x0, x0 + w * cell])
    ys = np.array([y1, y1, y1 - h * cell, y1 - h * cell])
    us = xs * SX + ys * SY
    vs = xs * PX + ys * PY
    umin, umax = us.min(), us.max()
    vmin, vmax = vs.min(), vs.max()
    nrows = int(math.ceil((umax - umin) / cell)) + 1
    ncols = int(math.ceil((vmax - vmin) / cell)) + 1
    u = umin + (np.arange(nrows) + 0.5) * cell
    v = vmax - (np.arange(ncols) + 0.5) * cell
    U, V = np.meshgrid(u, v, indexing="ij")
    X = U * SX + V * PX
    Y = U * SY + V * PY
    cols = (X - x0) / cell - 0.5      # column in the north-up field
    rows = (y1 - Y) / cell - 0.5
    out = map_coordinates(H, [rows, cols], order=1, mode="constant", cval=0.0)
    return np.ascontiguousarray(out, dtype=np.float32), umin, vmax, nrows, ncols


def sweep_shadow(Hk, cell_ground, max_hk):
    """Shadow strength (0-1) in the rotated frame. Row index grows downwind.

    Hk carries the *drawn* height (measured x the style's zoom exaggeration), so the shadow
    is the one the extruded volume actually throws at this zoom.
    """
    length_g = max_hk / TAN_ELEV
    steps = max(1, int(math.ceil(length_g / cell_ground)))
    S = Hk.copy()
    for k in range(1, steps + 1):
        drop = k * cell_ground * TAN_ELEV
        cand = Hk - drop
        S[k:, :] = np.maximum(S[k:, :], cand[:-k, :])
    mask = np.clip((S - Hk) / 0.6, 0.0, 1.0)
    return mask.astype(np.float32)


def ambient(Hr, cell_ground):
    """Sky visibility occlusion, 0-1, in the same rotated frame."""
    occ = np.zeros_like(Hr)
    step_m = AO_RADIUS / AO_STEPS
    for k in range(8):
        theta = k * math.pi / 4.0
        di_ = math.cos(theta)
        dj_ = math.sin(theta)
        best = np.zeros_like(Hr)
        for s in range(1, AO_STEPS + 1):
            dist = s * step_m
            di = int(round(s * step_m / cell_ground * di_))
            dj = int(round(s * step_m / cell_ground * dj_))
            if di == 0 and dj == 0:
                continue
            d = math.hypot(di, dj) * cell_ground
            nb = shift2(Hr, di, dj)
            dh = nb - Hr
            ang = dh / np.sqrt(dh * dh + d * d)
            best = np.maximum(best, ang)
        occ += np.clip(best, 0.0, 1.0)
    return np.clip(occ / 8.0 * AO_GAIN, 0.0, 1.0).astype(np.float32)


def bake_tile(z, tx, ty, geoms, heights, tree, probe=False):
    X0, Y0, X1, Y1 = tile_merc(z, tx, ty)
    size = X1 - X0
    lat = tile_lat(z, ty)
    coslat = math.cos(math.radians(lat))
    ss = 2 if z >= 13 else 1
    cell = size / TS / ss                 # mercator metres per fine cell
    cell_g = cell * coslat                # ground metres
    k = exaggeration(z)

    # Padded window: the longest shadow this tile can hold, the AO march, and a cell of slack.
    from shapely.geometry import box
    q = tree.query(box(X0 - 260, Y0 - 260, X1 + 260, Y1 + 260))
    feats = [(geoms[i], heights[i]) for i in q]
    if not feats:
        return None
    max_h = max(h for _, h in feats)
    pad_g = max_h / TAN_ELEV * k + AO_RADIUS + 4 * cell_g
    # An integer number of cells, so neighbouring tiles sample the same lattice: a fractional
    # pad gives each tile a different sub-pixel phase and a faint seam at every tile edge.
    pad = math.ceil(pad_g / coslat / cell) * cell
    x0, y1 = X0 - pad, Y1 + pad
    w = int(math.ceil((size + 2 * pad) / cell)) + 1
    h = w
    H = heightfield(feats, x0, y1, cell, w, h)
    if not H.any():
        return None

    Hr, umin, vmax, nrows, ncols = rotate_to_shadow(H, x0, y1, cell)
    # The style draws max(height, 3) x the zoom exaggeration: same rule here.
    Hk = np.where(Hr > 0, np.maximum(Hr, 3.0), 0.0) * k
    shadow = sweep_shadow(Hk, cell_g, float(Hk.max()))
    # Ambient occlusion is a ground quantity: a roof sees sky, and the extrusion shades its
    # own walls. Keeping it off the footprints also stops it tinting the semi-transparent
    # flat roofs below z14.6.
    ao = ambient(Hk, cell_g) * (Hk <= 0.5)
    a = 1.0 - (1.0 - shadow * SHADOW_MAX) * (1.0 - ao * AO_MAX)
    alpha = np.clip(a, 0.0, ALPHA_CAP)

    # Back to the tile's own 256 grid. The pixel -> rotated-cell mapping is affine.
    cell_t = size / TS
    o = 0.5
    Xw = X0 + o * cell_t
    Yw = Y1 - o * cell_t
    u00 = Xw * SX + Yw * SY
    v00 = Xw * PX + Yw * PY
    row0 = (u00 - umin) / cell - 0.5
    col0 = (vmax - v00) / cell - 0.5
    dcol_dpx, dcol_dpy = -cell_t * PX / cell, cell_t * PY / cell
    drow_dpx, drow_dpy = cell_t * SX / cell, -cell_t * SY / cell
    def aff_for(p):
        # sample a canvas p pixels larger on every side, so the blur reads across the edge
        return (dcol_dpx, dcol_dpy, col0 - (dcol_dpx + dcol_dpy) * p,
                drow_dpx, drow_dpy, row0 - (drow_dpx + drow_dpy) * p)

    def back(field, p=0):
        im = Image.fromarray((np.clip(field, 0, 1) * 255.0).astype(np.uint8), mode="L")
        return np.asarray(im.transform((TS + 2 * p, TS + 2 * p), Image.AFFINE, aff_for(p),
                                       resample=Image.BILINEAR))[p:p + TS, p:p + TS]

    PAD_PX = 2
    img = Image.fromarray((alpha * 255.0).astype(np.uint8), mode="L").transform(
        (TS + 2 * PAD_PX, TS + 2 * PAD_PX), Image.AFFINE, aff_for(PAD_PX), resample=Image.BILINEAR)
    img = img.filter(ImageFilter.GaussianBlur(BLUR)).crop((PAD_PX, PAD_PX, PAD_PX + TS, PAD_PX + TS))
    a8 = np.asarray(img, dtype=np.uint8)
    a8 = (np.round(a8.astype(np.float32) / 255.0 * (SHADE_LEVELS - 1)) / (SHADE_LEVELS - 1) * 255.0).astype(np.uint8)
    if probe:
        return a8, feats, H, back(shadow), back(ao), back(Hk / 50.0)
    if int(a8.max()) < 3:
        return None
    rgba = np.empty((TS, TS, 4), dtype=np.uint8)
    rgba[..., 0], rgba[..., 1], rgba[..., 2] = INK
    rgba[..., 3] = a8
    return rgba


def encode(rgba):
    im = Image.fromarray(rgba, mode="RGBA")
    buf = io.BytesIO()
    im.save(buf, format="WEBP", lossless=True, method=4, quality=100)
    lossless = buf.getvalue()
    if len(lossless) <= LOSSLESS_LIMIT:
        return lossless, "lossless"
    buf = io.BytesIO()
    im.save(buf, format="WEBP", lossless=False, quality=90, alpha_quality=100, method=4)
    return buf.getvalue(), "q90"


def candidates(z, bboxes):
    """Tiles at this zoom that can hold shade.

    Every tile a footprint bbox touches, plus the tiles its shadow can reach: the shadow runs
    north-west, so a footprint on a tile edge shades the tile to its west and the tile to its
    north. Without those the shade is cut off along every tile edge at the edge of a town.
    """
    n = 2 ** z
    size = WORLD / n
    xs0 = np.floor((bboxes[:, 0] + HALF) / size).astype(np.int32)
    xs1 = np.floor((bboxes[:, 2] + HALF) / size).astype(np.int32)
    ys0 = np.floor((HALF - bboxes[:, 3]) / size).astype(np.int32)
    ys1 = np.floor((HALF - bboxes[:, 1]) / size).astype(np.int32)
    out = set()
    for a, b, c, d in zip(xs0, xs1, ys0, ys1):
        for x in range(max(0, a), min(n - 1, b) + 1):
            for y in range(max(0, c), min(n - 1, d) + 1):
                out.add((int(x), int(y)))
    if z >= 14:
        out |= {(x - 1, y) for x, y in out if x > 0}
        out |= {(x, y - 1) for x, y in out if y > 0}
        out |= {(x - 1, y - 1) for x, y in out if x > 0 and y > 0}
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=os.path.join(HERE, "out", "baked-light.pmtiles"))
    ap.add_argument("--zooms", default="11,12,13,14,15")
    ap.add_argument("--probe", action="store_true")
    ap.add_argument("--tile", nargs=2, type=int)
    ap.add_argument("--zoom", type=int)
    # The prototype's sun and window. The shipped bake stays the default when these are absent.
    ap.add_argument("--azimuth", type=float, default=None, help="sun compass bearing, degrees")
    ap.add_argument("--elevation", type=float, default=None, help="sun height, degrees")
    ap.add_argument("--bbox", default=None, help="minlon,minlat,maxlon,maxlat: bake only the tiles over this window")
    ap.add_argument("--name", default="Riviera Maya baked light (cast shadow + ambient occlusion)")
    ap.add_argument("--first-light", action="store_true", help="stronger ink and longer shade for the 20 deg prototype")
    a = ap.parse_args()

    global AZIMUTH, ELEVATION, SHADOW_AZ, TAN_ELEV, ZMIN, ZMAX, AO_MAX, SHADOW_MAX, ALPHA_CAP, INK
    if a.azimuth is not None:
        AZIMUTH = a.azimuth
    if a.elevation is not None:
        ELEVATION = a.elevation
    SHADOW_AZ = (AZIMUTH + 180.0) % 360.0
    TAN_ELEV = math.tan(math.radians(ELEVATION))
    zoom_list = [int(s) for s in a.zooms.split(",")]
    ZMIN, ZMAX = min(zoom_list), max(zoom_list)
    if a.first_light:
        # The prototype's ink is deeper and its shade is allowed to reach further than the shipped
        # 35 deg bake; the shipped defaults above are untouched.
        AO_MAX, SHADOW_MAX, ALPHA_CAP, INK = 0.46, 0.66, 0.88, (10, 36, 50)

    cached = os.path.join(HERE, "out", "feet15.pkl")
    if os.path.exists(cached):
        geoms, heights = pickle.load(open(cached, "rb"))
    else:
        geoms, heights, _ = feet.load(15)
        pickle.dump((geoms, heights), open(cached, "wb"))
    print(f"{len(geoms)} footprints, max height {max(heights):.0f} m", flush=True)
    tree = STRtree(geoms)
    bboxes = np.array([g.bounds for g in geoms], dtype=np.float64)

    window = None
    if a.bbox:
        lo0, la0, lo1, la1 = [float(v) for v in a.bbox.split(",")]
        window = (lo0, la0, lo1, la1)
        # A shadow is cast by a footprint outside the window too: keep the footprints whose bbox
        # reaches the window plus the longest shadow of the window's tallest building.
        x0, y0 = feet_world(lo0, la0)
        x1, y1 = feet_world(lo1, la1)
        reach = max(heights) / TAN_ELEV * 2.6 + 64.0
        keep = (bboxes[:, 2] >= x0 - reach) & (bboxes[:, 0] <= x1 + reach) & (bboxes[:, 3] >= y0 - reach) & (bboxes[:, 1] <= y1 + reach)
        bboxes = bboxes[keep]
        print(f"window {window}: {len(bboxes)} footprints within reach", flush=True)

    if a.probe:
        z, (tx, ty) = a.zoom, a.tile
        out = bake_tile(z, tx, ty, geoms, heights, tree, probe=True)
        a8, feats, H, sh8, ao8, hk8 = out
        Image.fromarray(a8).save(os.path.join(HERE, f"out/probe-{z}-{tx}-{ty}-alpha.png"))
        Image.fromarray(sh8).save(os.path.join(HERE, f"out/probe-{z}-{tx}-{ty}-shadow.png"))
        Image.fromarray(ao8).save(os.path.join(HERE, f"out/probe-{z}-{tx}-{ty}-ao.png"))
        Image.fromarray(hk8).save(os.path.join(HERE, f"out/probe-{z}-{tx}-{ty}-hk.png"))
        Image.fromarray(np.clip(H / max(1.0, H.max()) * 255, 0, 255).astype(np.uint8)).save(
            os.path.join(HERE, f"out/probe-{z}-{tx}-{ty}-height.png"))
        print("feats", len(feats), "alpha max", a8.max(), "mean", a8.mean().round(2))
        return

    os.makedirs(os.path.dirname(a.out), exist_ok=True)
    t0 = time.time()
    stats, sizes = {}, {}
    with open(a.out, "wb") as f:
        w = Writer(f)
        for z in zoom_list:
            todo = sorted(candidates(z, bboxes), key=lambda p: zxy_to_tileid(z, *p))
            n = 0
            tz = time.time()
            for tx, ty in todo:
                rgba = bake_tile(z, tx, ty, geoms, heights, tree)
                if rgba is None:
                    continue
                data, kind = encode(rgba)
                w.write_tile(zxy_to_tileid(z, tx, ty), data)
                sizes.setdefault(str(z), []).append(len(data))
                n += 1
            stats[str(z)] = {"candidates": len(todo), "tiles": n, "seconds": round(time.time() - tz, 1)}
            print(f"z{z}: {n}/{len(todo)} tiles  {time.time() - t0:.0f}s", flush=True)
        header = {
            "tile_type": TileType.WEBP,
            "tile_compression": Compression.NONE,
            "min_zoom": ZMIN,
            "max_zoom": ZMAX,
            "min_lon_e7": -885000000,
            "min_lat_e7": 184000000,
            "max_lon_e7": -866000000,
            "max_lat_e7": 216000000,
            "center_zoom": 14,
            "center_lon_e7": -875500000,
            "center_lat_e7": 200000000,
        }
        w.finalize(header, {
            "name": a.name,
            "description": "Shadow and street-canyon occlusion baked from heights.pmtiles; "
                           f"one sun, azimuth {AZIMUTH:.0f} deg, {ELEVATION:.0f} deg above the horizon",
            "attribution": "Derived from OpenStreetMap (ODbL), Google Open Buildings 2.5D, "
                           "GHSL and Overture Maps building footprints",
        })
    total = os.path.getsize(a.out)
    summary = {z: {"count": len(v), "p95_bytes": int(sorted(v)[int(0.95 * (len(v) - 1))]),
                   "max_bytes": max(v), "sum_bytes": sum(v)} for z, v in sizes.items()}
    import json
    report = {"archive_bytes": total, "tile_counts": stats, "tile_bytes": summary,
              "sun": {"azimuth_deg": AZIMUTH, "elevation_deg": ELEVATION},
              "elapsed_seconds": round(time.time() - t0, 1)}
    json.dump(report, open(os.path.join(HERE, "out", "tile_stats.json"), "w"), indent=2)
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
