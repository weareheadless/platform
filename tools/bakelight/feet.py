"""Load every footprint in the heights archive as world-Mercator polygons with a height.

The archive is the same bytes the map draws (`heights.pmtiles`, z12-15, MVT, extent 4096).
We decode the z15 level because it carries every footprint the encoder kept (area floor 0)
at the finest simplification (0.25 m), which is what a 2 m ground shadow needs.
"""
import gzip
import math

import mapbox_vector_tile
from pmtiles.reader import MmapSource, Reader, all_tiles
from shapely.geometry import Polygon, MultiPolygon
from shapely.strtree import STRtree

R = 6378137.0
WORLD = 2 * math.pi * R  # 40075016.686
HALF = WORLD / 2
ARCHIVE = "/home/admin/costa-atlas-spikes/heights/out5/heights.pmtiles"


def tile_xy(lon, lat, z):
    n = 2 ** z
    x = (lon + 180.0) / 360.0 * n
    lat_r = math.radians(lat)
    y = (1.0 - math.log(math.tan(lat_r) + 1 / math.cos(lat_r)) / math.pi) / 2.0 * n
    return int(x), int(y)


def load(zoom=15, archive=ARCHIVE):
    """[(Polygon in world mercator metres, height_m)] plus the header."""
    f = open(archive, "rb")
    src = MmapSource(f)
    reader = Reader(src)
    header = reader.header()
    assert header["max_zoom"] >= zoom
    n = 2 ** zoom
    geoms, heights = [], []
    for (z, tx, ty), raw in all_tiles(src):
        if z != zoom or not raw:
            continue
        mvt = mapbox_vector_tile.decode(gzip.decompress(raw))
        layer = mvt.get("buildings")
        if not layer:
            continue
        extent = layer.get("extent", 4096)
        for f in layer["features"]:
            g = f["geometry"]
            if g["type"] not in ("Polygon", "MultiPolygon"):
                continue
            rings = g["coordinates"] if g["type"] == "MultiPolygon" else [g["coordinates"]]
            polys = []
            for poly in rings:
                outer = [world_xy(tx, ty, n, extent, px, py) for px, py in poly[0]]
                if len(outer) < 3:
                    continue
                polys.append(Polygon(outer))
            if not polys:
                continue
            geom = polys[0] if len(polys) == 1 else MultiPolygon([(p.exterior.coords, []) for p in polys])
            h = f["properties"].get("height")
            if h is None:
                continue
            geoms.append(geom)
            heights.append(float(h))
    return geoms, heights, header


def world_xy(tx, ty, n, extent, px, py):
    """MVT pixel (y up inside the tile) -> world web-mercator metres (y north)."""
    X = (tx + px / extent) / n * WORLD - HALF
    Y = HALF - (ty + 1.0 - py / extent) / n * WORLD
    return X, Y
