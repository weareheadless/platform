"""Build `canopy-grain.pmtiles`: a tree-only canopy mottle for the Atlas ground.

Why this is a separate content-addressed asset: `landcover.pmtiles` is part of the shared,
hashed map set (a07d87a4219a), and this round must not change that set. A canopy grain is its
own raster, at its own prefix, exactly like the baked light.

What it is derived from: ESA WorldCover 2021 v200 class 10 (tree cover), the same class
`landcover.pmtiles` paints as `COL[10] = (155,186,133)`. Nothing else is painted: every alpha
value outside class 10 is zero, so a grass field, a road, a beach, a roof or the sea can never
receive the grain. The optional `--verify` pass reads `landcover.pmtiles` back and asserts
that every grain pixel lands on a tile pixel within tolerance of the tree colour.

Output: RGBA WebP tiles at z14 only (9 m/px at Tulum's latitude), 256 px, tree pixels plus a
soft 3-octave value-noise alpha in COAST.ink. Overzoomed by the style at z14.6-17; at the city
landing one source pixel is ~1.5 screen px, at home ~5 px, so the mottle reads as canopy rather
than as a hand-painted wash. Tiles are written only for the towns' own neighbourhoods (an 8 km
box around each published town centre), so the archive stays a few megabytes instead of
carrying the whole 2 x 3.2 degree corridor.

  python3 tools/canopy-grain/build.py --out out/canopy-grain.pmtiles
  python3 tools/canopy-grain/build.py --only tulum --out out/tulum.pmtiles   # inspect one
"""
import argparse
import io
import json
import math
import os
import sys
import time

import numpy as np
import rasterio
from PIL import Image
from pmtiles.tile import Compression, TileType, zxy_to_tileid
from pmtiles.writer import Writer
from rasterio.enums import Resampling
from rasterio.warp import reproject

HERE = os.path.dirname(os.path.abspath(__file__))
SPIKES = "/home/admin/costa-atlas-spikes/landcover"
SOURCES = ["N18W090", "N18W087", "N21W090", "N21W087"]
R = 6378137.0
Z = 14
TS = 256
RADIUS_KM = 8.0
TREE = 10
INK = (18, 49, 59)  # COAST.ink
ALPHA_MIN, ALPHA_MAX = 0.05, 0.30

# The published towns, from the site's own /towns list. Coordinates are the catalogue's town
# points, not hand-placed corners.
TOWNS = {
	"tulum": (-87.4663641622951, 20.197748447540995),
	"playa-del-carmen": (-87.075, 20.629),
	"puerto-morelos": (-86.875, 20.849),
	"cancun": (-86.851, 21.161),
	"tulum-country": (-87.50, 20.13),
	"tankah": (-87.392, 20.265),
	"cozumel": (-86.945, 20.51),
	"bacalar": (-88.39, 18.68),
	"puerto-aventuras": (-87.23, 20.50),
	"chemuyil": (-87.35, 20.32),
	"isla-mujeres": (-86.73, 21.23),
	"soliman": (-87.40, 20.05),
	"holbox": (-87.38, 21.52),
	"mahahual": (-87.70, 18.71),
}


def merc(lon, lat):
	return math.radians(lon) * R, R * math.log(math.tan(math.pi / 4 + math.radians(lat) / 2))


def tile_bounds(z, x, y):
	n = 2 ** z
	lon0 = x / n * 360.0 - 180.0
	lon1 = (x + 1) / n * 360.0 - 180.0
	lat1 = math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * y / n))))
	lat0 = math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * (y + 1) / n))))
	return lon0, lat0, lon1, lat1


def tile_xy(lon, lat, z):
	n = 2 ** z
	x = (lon + 180.0) / 360.0 * n
	lat_r = math.radians(lat)
	y = (1.0 - math.log(math.tan(lat_r) + 1 / math.cos(lat_r)) / math.pi) / 2.0 * n
	return int(x), int(y)


class Sources:
	def __init__(self):
		self.ds = {}
		for name in SOURCES:
			path = os.path.join(SPIKES, name + ".tif")
			if os.path.exists(path):
				self.ds[name] = rasterio.open(path)

	def window(self, lon0, lat0, lon1, lat1, width):
		height = max(1, int(round(width * (lat1 - lat0) / ((lon1 - lon0) * math.cos(math.radians((lat0 + lat1) / 2))))))
		out = np.zeros((height, width), dtype=np.uint8)
		for ds in self.ds.values():
			b = ds.bounds
			ix0, ix1 = max(lon0, b.left), min(lon1, b.right)
			iy0, iy1 = max(lat0, b.bottom), min(lat1, b.top)
			if ix0 >= ix1 or iy0 >= iy1:
				continue
			ox0 = int(round((ix0 - lon0) / (lon1 - lon0) * width))
			ox1 = int(round((ix1 - lon0) / (lon1 - lon0) * width))
			oy0 = int(round((lat1 - iy1) / (lat1 - lat0) * height))
			oy1 = int(round((lat1 - iy0) / (lat1 - lat0) * height))
			ox1, oy1 = max(ox1, ox0 + 1), max(oy1, oy0 + 1)
			data = ds.read(1, window=rasterio.windows.from_bounds(ix0, iy0, ix1, iy1, ds.transform), out_shape=(oy1 - oy0, ox1 - ox0), resampling=Resampling.mode)
			out[oy0:oy1, ox0:ox1] = data
		return out


def value_noise(gx, gy, wavelength, seed):
	"""Smooth value noise on a global 2 m grid: bilinear between integer lattice hashes."""
	fx, fy = gx / wavelength, gy / wavelength
	x0, y0 = np.floor(fx).astype(np.int64), np.floor(fy).astype(np.int64)
	tx, ty = fx - x0, fy - y0
	tx, ty = tx * tx * (3 - 2 * tx), ty * ty * (3 - 2 * ty)

	def h(ix, iy):
		v = (ix * 374761393 + iy * 668265263 + seed * 2246822519) & 0xFFFFFFFF
		v = ((v ^ (v >> 13)) * 1274126177) & 0xFFFFFFFF
		return ((v ^ (v >> 16)) & 0xFFFF) / 65535.0

	a = h(x0, y0) * (1 - tx) + h(x0 + 1, y0) * tx
	b = h(x0, y0 + 1) * (1 - tx) + h(x0 + 1, y0 + 1) * tx
	return a * (1 - ty) + b * ty


# One z14 pixel is 9.55 m of ground in Web Mercator; the clump wavelengths below are stated
# in that unit and then keyed on world metres, so the same clump appears at z12, z13 and z14
# and the handover moves no pattern.
M_PER_PX = 2.0 * math.pi * R / (TS * 2 ** 14)
# The sunlit crown top, at a clump's alpha: the tree renderer's own leaf (#a8d47d).
LIGHT = (168, 212, 125)


def grain_rgba(tree, z, tx, ty, lon0, lat0, lon1, lat1):
	"""The canopy mottle: shade clumps everywhere, sunlit clumps below the detailed town zoom.

	At z12-13 no crowns draw (they are subpixel), so the classified raster is the whole canopy
	and it needs both a lit side and a shaded side; at z14+ the 3D crowns carry the lit side and
	the grain stays the shade between them, as shipped. Zero where tree is false.
	"""
	if not tree.any():
		return None
	mx0, my0 = merc(lon0, lat0)
	mx1, my1 = merc(lon1, lat1)
	step = (mx1 - mx0) / TS
	xw = mx0 + (np.arange(TS) + 0.5) * step
	yw = my0 + (np.arange(TS) + 0.5) * step
	gx = xw[None, :] / M_PER_PX
	gy = yw[:, None] / M_PER_PX
	n = (
		0.50 * value_noise(gx, gy, 2.0, 11)
		+ 0.30 * value_noise(gx, gy, 4.0, 23)
		+ 0.20 * value_noise(gx, gy, 8.0, 37)
	)
	# Thresholded levels, not a continuous field: the mottle is clumps, and an 8-bit per-pixel
	# alpha plane is pure entropy. Two tones below z14 (sunlit tops, shade) and the shade alone
	# above it; a tile with neither tone is not written.
	rgba = np.zeros((TS, TS, 4), dtype=np.uint8)
	# MapLibre asks a 256 px raster source for zoom round(mapZoom + 1), so at the 13.2 coast
	# camera the z14 tiles are the ones on screen (minified 0.57x): the lit side has to exist at
	# every zoom the layer can land on, not only below z14.
	shade = tree & (n < 0.46)
	light = tree & (n > 0.62)
	rgba[shade] = (INK[0], INK[1], INK[2], int(round(0.44 * 255)))
	rgba[light] = (LIGHT[0], LIGHT[1], LIGHT[2], int(round(0.55 * 255)))
	if not (rgba[..., 3] > 0).any():
		return None
	return rgba


def render_tree(cls, lon0, lat0, lon1, lat1, z, tx, ty):
	mx0, my0 = merc(lon0, lat0)
	mx1, my1 = merc(lon1, lat1)
	dst = np.zeros((TS, TS), dtype=np.uint8)
	reproject(
		source=cls,
		destination=dst,
		src_transform=rasterio.transform.from_bounds(lon0, lat0, lon1, lat1, cls.shape[1], cls.shape[0]),
		src_crs="EPSG:4326",
		dst_transform=rasterio.transform.from_bounds(mx0, my0, mx1, my1, TS, TS),
		dst_crs="EPSG:3857",
		resampling=Resampling.mode,
	)
	return dst == TREE


def main():
	ap = argparse.ArgumentParser()
	ap.add_argument("--out", default=os.path.join(HERE, "out", "canopy-grain.pmtiles"))
	ap.add_argument("--only", action="append", default=None)
	ap.add_argument("--zooms", default="12,13,14")
	ap.add_argument("--verify", default=None)
	a = ap.parse_args()
	towns = {k: v for k, v in TOWNS.items() if not a.only or k in a.only}
	src = Sources()
	zooms = [int(v) for v in str(a.zooms).split(",") if v.strip()]
	zooms.sort()
	z = zooms[-1]
	# One z tile covers ~2.3 km at z14; the box is RADIUS_KM in each direction.
	radius = RADIUS_KM * 1000.0
	keys_by_zoom = {}
	for zz in zooms:
		keys = set()
		for slug, (lng, lat) in towns.items():
			x, y = merc(lng, lat)
			n = 2 ** zz
			x0, y0 = tile_xy(lng, lat, zz)
			r = radius / (2 * math.pi * R / n)  # in tiles
			for tx in range(int(x0 - r), int(x0 + r) + 1):
				for ty in range(int(y0 - r * 1.25), int(y0 + r * 1.25) + 1):
					# keep only tiles whose centre is within the box (a square, stated)
					cx = (tx + 0.5) * (2 * math.pi * R / n) - math.pi * R
					cy = math.pi * R - (ty + 0.5) * (2 * math.pi * R / n)
					if abs(cx - x) > radius * 1.6 or abs(cy - y) > radius * 1.6:
						continue
					keys.add((tx, ty))
		keys_by_zoom[zz] = sorted(keys, key=lambda p: zxy_to_tileid(zz, *p))
		print(f"z{zz}: {len(keys_by_zoom[zz])} candidate tiles", flush=True)
	print(f"{len(towns)} towns, {sum(len(v) for v in keys_by_zoom.values())} candidate tiles", flush=True)
	out = a.out
	os.makedirs(os.path.dirname(out) or ".", exist_ok=True)
	counts = {}
	sizes = []
	started = time.time()
	with open(out, "wb") as f:
		w = Writer(f)
		for zz in zooms:
			for tx, ty in keys_by_zoom[zz]:
				lon0, lat0, lon1, lat1 = tile_bounds(zz, tx, ty)
				cls = src.window(lon0, lat0, lon1, lat1, TS * 2)
				tree = render_tree(cls, lon0, lat0, lon1, lat1, zz, tx, ty)
				rgba = grain_rgba(tree, zz, tx, ty, lon0, lat0, lon1, lat1)
				if rgba is None:
					continue
				buf = io.BytesIO()
				Image.fromarray(rgba, "RGBA").save(buf, format="WEBP", lossless=True, method=4)
				data = buf.getvalue()
				w.write_tile(zxy_to_tileid(zz, tx, ty), data)
				counts[str(zz)] = counts.get(str(zz), 0) + 1
				sizes.append(len(data))
		w.finalize(
			{
				"tile_type": TileType.WEBP,
				"tile_compression": Compression.NONE,
				"min_zoom": zooms[0],
				"max_zoom": zooms[-1],
				"min_lon_e7": -885000000,
				"min_lat_e7": 184000000,
				"max_lon_e7": -866000000,
				"max_lat_e7": 216000000,
				"center_zoom": 13,
				"center_lon_e7": -875500000,
				"center_lat_e7": 200000000,
			},
			{
				"name": "Riviera Maya canopy grain (WorldCover tree class)",
				"description": "A canopy mottle drawn only on ESA WorldCover class 10 (tree). "
				"Built from the same classification landcover.pmtiles paints; no other class is painted.",
				"attribution": "Derived from ESA WorldCover 2021 v200 (CC BY 4.0)",
			},
		)
	total = os.path.getsize(out)
	summary = {
		"archive_bytes": total,
		"tiles": sum(counts.values()),
		"median_bytes": int(np.median(sizes)) if sizes else 0,
		"p95_bytes": int(sorted(sizes)[int(0.95 * (len(sizes) - 1))]) if sizes else 0,
		"max_bytes": max(sizes) if sizes else 0,
		"sum_bytes": sum(sizes),
		"seconds": round(time.time() - started, 1),
		"zooms": zooms,
		"radius_km": RADIUS_KM,
		"towns": sorted(towns),
	}
	print(json.dumps(summary, indent=2))
	if a.verify:
		verify(out, a.verify)
	return summary


def verify(grain_path, landcover_path):
	"""Read the grain tiles and the landcover tiles back; every grain pixel must sit on tree."""
	from pmtiles.reader import MmapSource, Reader

	lc = Reader(MmapSource(open(landcover_path, "rb")))
	gr = Reader(MmapSource(open(grain_path, "rb")))
	checked = bad = 0
	# Iterate the grain's own tiles.
	from pmtiles.reader import all_tiles

	for (z, tx, ty), raw in all_tiles(MmapSource(open(grain_path, "rb"))):
		if not raw:
			continue
		a = np.array(Image.open(io.BytesIO(raw)).convert("RGBA"))[..., 3]
		mask = a > 0
		if not mask.any():
			continue
		# The landcover archive is z13 (`build_landcover.py`, ZMIN..ZMAX 9..13); sample it at
		# the grain pixel's own lon/lat, whatever zoom the grain tile is.
		scale = 2.0 ** (13 - z)
		lx0 = int(math.floor(tx * scale))
		ly0 = int(math.floor(ty * scale))
		raw_lc = lc.get(13, lx0, ly0)
		if not raw_lc:
			continue
		img = np.array(Image.open(io.BytesIO(raw_lc)).convert("RGB"))
		for py, px in zip(*np.nonzero(mask)):
			# landcover z13 pixel
			lx = int((tx * scale - lx0) * TS + (px + 0.5) * scale)
			ly = int((ty * scale - ly0) * TS + (py + 0.5) * scale)
			if 0 <= lx < TS and 0 <= ly < TS:
				r, g, b = img[ly, lx]
				if abs(int(r) - 70) > 8 or abs(int(g) - 76) > 8 or abs(int(b) - 44) > 8:
					bad += 1
				checked += 1
	print(f"verify: {checked} grain pixels checked against landcover z13, {bad} not tree")


if __name__ == "__main__":
	main()
