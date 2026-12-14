"""Build `canopy-mat.pmtiles`: an AI canopy material painted over ESA WorldCover tree class.

A content-addressed raster PMTiles archive at z13-z14 for the towns' neighbourhoods:
the tileable AI foliage sheet (docs/evidence/ai-map/materials/raw/canopy-foliage.png) is
seam-healed, colour-graded to deep tropical jungle and projected in Web Mercator metres
(one 512-texel repeat = 640 Mercator metres, 1.25 m/texel). Each zoom samples a periodic
prefiltered texture (Gaussian blur matched to the zoom's footprint) so minified tiles do
not alias. The tree mask comes from ESA WorldCover 2021 v200 class 10 via the same
Sources + render_tree reprojection as tools/canopy-grain/build.py; alpha is a two-pass 3x3
box feathered 0.92 mask, zeroed outside tree so no other class can ever be painted.

  python3 tools/canopy-material/build.py --out out/canopy-mat.pmtiles \\
      --verify /home/admin/costa-atlas-spikes/landcover/out/landcover.pmtiles
"""
import argparse
import hashlib
import io
import json
import math
import os
import shutil
import sys
import time

import numpy as np
import rasterio
from PIL import Image, ImageFilter
from pmtiles.tile import Compression, TileType, zxy_to_tileid
from pmtiles.writer import Writer
from rasterio.enums import Resampling
from rasterio.warp import reproject

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(HERE))
RAW_TEXTURE = os.path.join(REPO, "docs", "evidence", "ai-map", "materials", "raw", "canopy-foliage.png")
SPIKES = "/home/admin/costa-atlas-spikes/landcover"
SOURCES = ["N18W090", "N18W087", "N21W090", "N21W087"]
R = 6378137.0
Z = 14
TS = 256
RADIUS_KM = 8.0
TREE = 10

# The published towns, from the site's own /towns list (same list as canopy-grain).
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

# Texture: 512 texels repeating over 640 Web Mercator metres.
TEX_SIZE = 512
PERIOD_M = 640.0
TEX_M_PER_PX = PERIOD_M / TEX_SIZE  # 1.25 m/texel
GRADE_MULT = np.array([0.72, 0.62, 1.55], dtype=np.float64)
GRADE_MEAN = np.array([78.0, 102.0, 46.0], dtype=np.float64)
GRADE_CONTRAST = 1.12

# Seam healing (copied from front/scripts/atlas-materials/build_kit.py).
SEAM_TARGET = 1.25
HEAL_RATIO = 1.15
HEAL_WIDTH = 48

PREVIEW_BG = (0x46, 0x4c, 0x2c)  # #464c2c
STREET_ASSETS = "/home/admin/.cache/opencode-tmp/opencode/street-assets"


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


# --- foliage texture ---------------------------------------------------------

def seam_ratios(arr: np.ndarray) -> dict[str, float]:
	"""Left/right (x) and top/bottom (y) wrap-seam jump ratios (from build_kit.py)."""
	a = arr.astype(np.float64)
	if a.ndim == 2:
		a = a[..., None]
	interior_x = np.abs(np.diff(a, axis=1)).mean()
	interior_y = np.abs(np.diff(a, axis=0)).mean()
	seam_x = np.abs(a[:, 0] - a[:, -1]).mean()
	seam_y = np.abs(a[0, :] - a[-1, :]).mean()
	return {
		"x": float(seam_x / interior_x) if interior_x > 0 else 1.0,
		"y": float(seam_y / interior_y) if interior_y > 0 else 1.0,
	}


def wrap_crossfade_axis(arr: np.ndarray, axis: int, width: int) -> np.ndarray:
	"""Symmetric cross-fade across the wrap seam along one axis (from build_kit.py)."""
	out = arr.astype(np.float64, copy=True)
	n = out.shape[axis]
	w = max(1, min(width, n // 2))
	for k in range(w):
		beta = 0.5 * (1.0 - k / w)
		lo = [slice(None)] * out.ndim
		hi = [slice(None)] * out.ndim
		lo[axis] = k
		hi[axis] = n - 1 - k
		a = out[tuple(lo)].copy()
		b = out[tuple(hi)].copy()
		out[tuple(lo)] = (1.0 - beta) * a + beta * b
		out[tuple(hi)] = (1.0 - beta) * b + beta * a
	return out


def heal_seam(rgb: np.ndarray, width: int = HEAL_WIDTH) -> np.ndarray:
	out = wrap_crossfade_axis(rgb, axis=1, width=width)
	out = wrap_crossfade_axis(out, axis=0, width=width)
	return out


def build_foliage_texture(out_dir):
	"""Resize, seam-heal and colour-grade the raw foliage sheet to 512x512 uint8 RGB."""
	with Image.open(RAW_TEXTURE) as im:
		small = im.convert("RGB").resize((TEX_SIZE, TEX_SIZE), Image.Resampling.LANCZOS)
	rgb = np.asarray(small, dtype=np.float64)
	resized_seam = seam_ratios(rgb)
	healed = False
	if max(resized_seam.values()) > HEAL_RATIO:
		rgb = heal_seam(rgb)
		healed = True
	post_seam = seam_ratios(np.round(rgb))
	if max(post_seam.values()) > SEAM_TARGET:
		raise RuntimeError(f"post-heal seam ratio above {SEAM_TARGET}: {post_seam}")
	# Grade toward deep cinematic tropical jungle.
	rgb = rgb * GRADE_MULT[None, None, :]
	mean = rgb.reshape(-1, 3).mean(axis=0)
	rgb = rgb * (GRADE_MEAN / np.maximum(mean, 1e-9))[None, None, :]
	mean = rgb.reshape(-1, 3).mean(axis=0)
	rgb = mean[None, None, :] + (rgb - mean[None, None, :]) * GRADE_CONTRAST
	rgb = np.clip(np.round(rgb), 0, 255).astype(np.uint8)
	out_path = os.path.join(out_dir, "foliage-texture.png")
	Image.fromarray(rgb, "RGB").save(out_path)
	final_mean = rgb.reshape(-1, 3).mean(axis=0)
	info = {
		"path": out_path,
		"resized_seam": resized_seam,
		"healed": healed,
		"post_seam": post_seam,
		"mean_rgb": [round(float(v), 2) for v in final_mean],
	}
	return rgb, info


def prefilter(texture, sigma):
	"""Periodic Gaussian prefilter: tile 3x3, blur, crop the centre."""
	tiled = Image.fromarray(np.tile(texture, (3, 3, 1)), "RGB")
	blurred = tiled.filter(ImageFilter.GaussianBlur(radius=sigma))
	center = blurred.crop((TEX_SIZE, TEX_SIZE, TEX_SIZE * 2, TEX_SIZE * 2))
	return np.asarray(center, dtype=np.float32)


def sample_periodic(tex, xw, yw):
	"""Bilinear sample a 512 wrap-periodic texture at Mercator coords (xw cols, yw rows)."""
	u = ((xw / PERIOD_M) % 1.0) * TEX_SIZE
	v = ((yw / PERIOD_M) % 1.0) * TEX_SIZE
	u0 = np.floor(u).astype(np.int64)
	v0 = np.floor(v).astype(np.int64)
	tx = (u - u0).astype(np.float32)
	ty = (v - v0).astype(np.float32)
	u0 %= TEX_SIZE
	v0 %= TEX_SIZE
	u1 = (u0 + 1) % TEX_SIZE
	v1 = (v0 + 1) % TEX_SIZE
	rows0 = tex[v0]  # (nrows, TEX_SIZE, 3)
	rows1 = tex[v1]
	a = rows0[:, u0, :]  # (nrows, ncols, 3)
	b = rows0[:, u1, :]
	c = rows1[:, u0, :]
	d = rows1[:, u1, :]
	tx = tx[None, :, None]
	ty = ty[:, None, None]
	out = (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty
	return np.clip(np.round(out), 0, 255).astype(np.uint8)


def box3(a):
	p = np.pad(a, 1, mode="edge")
	return (
		p[:-2, :-2] + p[:-2, 1:-1] + p[:-2, 2:]
		+ p[1:-1, :-2] + p[1:-1, 1:-1] + p[1:-1, 2:]
		+ p[2:, :-2] + p[2:, 1:-1] + p[2:, 2:]
	) / 9.0


def canopy_tile(tree, tex, z, lon0, lat0, lon1, lat1):
	"""RGBA tile: periodic foliage texture with feathered tree-only alpha."""
	if not tree.any():
		return None
	mx0, my0 = merc(lon0, lat0)
	mx1, my1 = merc(lon1, lat1)
	step = (mx1 - mx0) / TS
	xw = mx0 + (np.arange(TS) + 0.5) * step
	yw = my1 - (np.arange(TS) + 0.5) * step
	rgb = sample_periodic(tex, xw, yw)
	blurred = box3(box3(tree.astype(np.float32)))
	alpha = np.clip(np.round(255.0 * 0.92 * blurred), 0, 255).astype(np.uint8)
	alpha[~tree] = 0
	if int(alpha.max()) < 10:
		return None
	rgb = rgb.copy()
	rgb[alpha == 0] = 0
	rgba = np.zeros((TS, TS, 4), dtype=np.uint8)
	rgba[..., :3] = rgb
	rgba[..., 3] = alpha
	return rgba


def zoom_sigma(z):
	"""Prefilter sigma in texels: pixel footprint in metres / 1.25 / 2.2."""
	footprint_m = 2.0 * math.pi * R / (TS * 2 ** z)
	footprint_texels = footprint_m / TEX_M_PER_PX
	return footprint_texels / 2.2, footprint_m, footprint_texels


def main():
	ap = argparse.ArgumentParser()
	ap.add_argument("--out", default=os.path.join(HERE, "out", "canopy-mat.pmtiles"))
	ap.add_argument("--only", action="append", default=None)
	ap.add_argument("--zooms", default="13,14")
	ap.add_argument("--quality", type=int, default=78)
	ap.add_argument("--verify", default=None)
	ap.add_argument("--no-copy", action="store_true")
	a = ap.parse_args()

	started = time.time()
	towns = {k: v for k, v in TOWNS.items() if not a.only or k in a.only}
	out = a.out
	out_dir = os.path.dirname(out) or "."
	os.makedirs(out_dir, exist_ok=True)

	texture, tex_info = build_foliage_texture(out_dir)
	print("texture:", json.dumps(tex_info), flush=True)
	zooms = sorted(int(v) for v in str(a.zooms).split(",") if v.strip())
	prefiltered = {}
	sigmas = {}
	for zz in zooms:
		sigma, footprint_m, footprint_texels = zoom_sigma(zz)
		sigmas[str(zz)] = {"sigma": round(sigma, 3), "footprint_m": round(footprint_m, 3), "footprint_texels": round(footprint_texels, 3)}
		prefiltered[zz] = prefilter(texture, sigma)
	print("prefilter:", json.dumps(sigmas), flush=True)

	src = Sources()
	radius = RADIUS_KM * 1000.0
	keys_by_zoom = {}
	for zz in zooms:
		keys = set()
		for slug, (lng, lat) in towns.items():
			x, y = merc(lng, lat)
			n = 2 ** zz
			x0, y0 = tile_xy(lng, lat, zz)
			r = radius / (2 * math.pi * R / n)
			for tx in range(int(x0 - r), int(x0 + r) + 1):
				for ty in range(int(y0 - r * 1.25), int(y0 + r * 1.25) + 1):
					cx = (tx + 0.5) * (2 * math.pi * R / n) - math.pi * R
					cy = math.pi * R - (ty + 0.5) * (2 * math.pi * R / n)
					if abs(cx - x) > radius * 1.6 or abs(cy - y) > radius * 1.6:
						continue
					keys.add((tx, ty))
		keys_by_zoom[zz] = sorted(keys, key=lambda p: zxy_to_tileid(zz, *p))
		print(f"z{zz}: {len(keys_by_zoom[zz])} candidate tiles", flush=True)
	print(f"{len(towns)} towns, {sum(len(v) for v in keys_by_zoom.values())} candidate tiles", flush=True)

	counts = {}
	sizes = []
	alpha_mismatch = 0
	alpha_checked = 0
	written = []
	t0 = time.time()
	with open(out, "wb") as f:
		w = Writer(f)
		for zz in zooms:
			tex = prefiltered[zz]
			for tx, ty in keys_by_zoom[zz]:
				lon0, lat0, lon1, lat1 = tile_bounds(zz, tx, ty)
				cls = src.window(lon0, lat0, lon1, lat1, TS * 2)
				tree = render_tree(cls, lon0, lat0, lon1, lat1, zz, tx, ty)
				rgba = canopy_tile(tree, tex, zz, lon0, lat0, lon1, lat1)
				if rgba is None:
					continue
				buf = io.BytesIO()
				Image.fromarray(rgba, "RGBA").save(buf, format="WEBP", quality=a.quality, method=4)
				data = buf.getvalue()
				# WebP roundtrip alpha check on this tile.
				got = np.asarray(Image.open(io.BytesIO(data)).convert("RGBA"))
				alpha_checked += int(rgba[..., 3].size)
				alpha_mismatch += int((got[..., 3] != rgba[..., 3]).sum())
				w.write_tile(zxy_to_tileid(zz, tx, ty), data)
				counts[str(zz)] = counts.get(str(zz), 0) + 1
				sizes.append(len(data))
				written.append((zz, tx, ty))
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
				"name": "Riviera Maya AI canopy material",
				"description": "Texture-rich AI foliage material projected in Web Mercator metres, "
				"painted only on ESA WorldCover class 10 (tree) with feathered tile edges.",
				"attribution": "AI-generated tileable canopy material applied to ESA WorldCover 2021 v200 tree class (CC BY 4.0)",
			},
		)
	tile_seconds = time.time() - t0
	total = os.path.getsize(out)
	archive_sha = hashlib.sha256(open(out, "rb").read()).hexdigest()
	fp = archive_sha[:12]
	copy_path = None
	if not a.no_copy:
		dest_dir = os.path.join(STREET_ASSETS, fp)
		os.makedirs(dest_dir, exist_ok=True)
		copy_path = os.path.join(dest_dir, "canopy-mat.pmtiles")
		shutil.copyfile(out, copy_path)
	preview_path = None
	if written:
		preview_path = write_preview(written, out_dir, out)
	summary = {
		"archive": out,
		"archive_bytes": total,
		"sha256": archive_sha,
		"fp": fp,
		"tiles": sum(counts.values()),
		"tile_counts": counts,
		"median_bytes": int(np.median(sizes)) if sizes else 0,
		"p95_bytes": int(sorted(sizes)[int(0.95 * (len(sizes) - 1))]) if sizes else 0,
		"max_bytes": max(sizes) if sizes else 0,
		"sum_bytes": sum(sizes),
		"quality": a.quality,
		"alpha_roundtrip": {"pixels_checked": alpha_checked, "mismatches": alpha_mismatch},
		"zoom_sigmas": sigmas,
		"texture_period_m": PERIOD_M,
		"texture_m_per_px": TEX_M_PER_PX,
		"seconds": round(time.time() - started, 1),
		"tile_loop_seconds": round(tile_seconds, 1),
		"zooms": zooms,
		"radius_km": RADIUS_KM,
		"towns": sorted(towns),
		"asset_copy": copy_path,
		"preview": preview_path,
	}
	print(json.dumps(summary, indent=2))
	if a.verify:
		summary["verify"] = verify(out, a.verify)
		print(json.dumps(summary["verify"], indent=2))
	return summary


def write_preview(written, out_dir, archive_path):
	"""Decode the z14 tile with trees nearest Tulum centre; composite over #464c2c, 3x nearest."""
	from pmtiles.reader import MmapSource, Reader

	lon, lat = TOWNS["tulum"]
	x, y = merc(lon, lat)
	n = 2 ** 14
	tile_m = 2 * math.pi * R / n
	z14 = [(tx, ty) for (zz, tx, ty) in written if zz == 14]
	if not z14:
		return None
	best = min(
		z14,
		key=lambda p: (
			((p[0] + 0.5) * tile_m - math.pi * R - x) ** 2
			+ (math.pi * R - (p[1] + 0.5) * tile_m - y) ** 2
		),
	)
	reader = Reader(MmapSource(open(archive_path, "rb")))
	raw = reader.get(14, *best)
	tile = np.asarray(Image.open(io.BytesIO(raw)).convert("RGBA"), dtype=np.float64)
	bg = np.array(PREVIEW_BG, dtype=np.float64)
	alpha = tile[..., 3:4] / 255.0
	comp = tile[..., :3] * alpha + bg[None, None, :] * (1.0 - alpha)
	img = Image.fromarray(np.clip(np.round(comp), 0, 255).astype(np.uint8), "RGB")
	img = img.resize((TS * 3, TS * 3), Image.Resampling.NEAREST)
	path = os.path.join(out_dir, "preview-tile.png")
	img.save(path)
	return {"path": path, "z": 14, "x": best[0], "y": best[1]}


def verify(grain_path, landcover_path):
	"""Read the material tiles and landcover z13 back; every alpha>0 pixel must sit on tree."""
	from pmtiles.reader import MmapSource, Reader, all_tiles

	lc = Reader(MmapSource(open(landcover_path, "rb")))
	checked = bad = 0
	lc_cache = {}
	for (z, tx, ty), raw in all_tiles(MmapSource(open(grain_path, "rb"))):
		if not raw:
			continue
		a = np.asarray(Image.open(io.BytesIO(raw)).convert("RGBA"))[..., 3]
		mask = a > 0
		if not mask.any():
			continue
		scale = 2.0 ** (13 - z)
		lx0 = int(math.floor(tx * scale))
		ly0 = int(math.floor(ty * scale))
		key = (lx0, ly0)
		if key not in lc_cache:
			raw_lc = lc.get(13, lx0, ly0)
			lc_cache[key] = np.asarray(Image.open(io.BytesIO(raw_lc)).convert("RGB")) if raw_lc else None
		img = lc_cache[key]
		if img is None:
			continue
		py, px = np.nonzero(mask)
		lx = ((tx * scale - lx0) * TS + (px + 0.5) * scale).astype(np.int64)
		ly = ((ty * scale - ly0) * TS + (py + 0.5) * scale).astype(np.int64)
		ok = (lx >= 0) & (lx < TS) & (ly >= 0) & (ly < TS)
		r = img[ly[ok], lx[ok], 0].astype(np.int16)
		g = img[ly[ok], lx[ok], 1].astype(np.int16)
		b = img[ly[ok], lx[ok], 2].astype(np.int16)
		not_tree = (np.abs(r - 70) > 8) | (np.abs(g - 76) > 8) | (np.abs(b - 44) > 8)
		bad += int(not_tree.sum())
		checked += int(ok.sum())
	return {"pixels_checked": checked, "not_tree": bad}


if __name__ == "__main__":
	main()
