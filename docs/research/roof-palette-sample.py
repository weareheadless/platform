#!/usr/bin/env python3
"""Re-derive the roof palette numbers in docs/ROOF_PALETTE.md.

Not part of the site build. Expects:
  - heights.pmtiles (Overture/OSM footprints + heights)
  - the two INEGI 20 cm sheets, unzipped:
      f16d41b3b/conjunto_de_datos/cancun_tm_fa_f16d41b3b.tif   (flight 2020-12-16)
      f16d41e1b/conjunto_de_datos/cancun_tm_fa_f16d41e1b.tif   (flight 2021-01-26)
    download: https://www.inegi.org.mx/contenidos/productos/prod_serv/contenidos/espanol/
              bvinegi/productos/geografia/ortoimagenes/<upc>_t.zip
              upc 794551097328 and 794551097601

Steps per roof: decode footprints from heights.pmtiles z15, keep 55-520 m2 and 2-14 m,
erode 0.5 m, take the per-channel 90th percentile of interior pixels (sunlit surface).
Then: white-patch cast removal (median Lab of the sunlit top decile), exposure lift of the
measured p2-p98 L* onto 68-97, chroma halved, +3 a* +7 b*. Bands are cut at palette
L* 90/84/78/72, which is what the shipped JSON reports.

Prints the shares and palette hexes to compare against docs/research/roof-palette.json.
"""
import gzip, math, sys
import numpy as np
import rasterio
from rasterio.features import geometry_mask
from shapely.geometry import Polygon
from pmtiles.reader import Reader, MmapSource
import mapbox_vector_tile

PMT = '/home/admin/hp-atlas/.map-assets/heights.pmtiles'
MX = 111320.0 * math.cos(math.radians(21.17))   # m per degree lon at Cancún
MY = 110574.0                                   # m per degree lat

M_SRGB = np.array([[0.4124, 0.3576, 0.1805],
                   [0.2126, 0.7152, 0.0722],
                   [0.0193, 0.1192, 0.9505]])
WHITE = np.array([0.95047, 1.0, 1.08883])

def srgb_to_lab(c):
    c = np.clip(c, 0, 1)
    lin = np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)
    xyz = lin @ M_SRGB.T / WHITE
    f = np.where(xyz > 0.008856, np.cbrt(xyz), 7.787 * xyz + 16 / 116)
    return np.stack([116 * f[:, 1] - 16, 500 * (f[:, 0] - f[:, 1]), 200 * (f[:, 1] - f[:, 2])], 1)

def lab_to_hex(lab_row):
    fy = (lab_row[0] + 16) / 116
    fx, fz = fy + lab_row[1] / 500, fy - lab_row[2] / 200
    f = np.array([fx, fy, fz])
    xyz = np.where(f ** 3 > 0.008856, f ** 3, (f - 16 / 116) / 7.787) * WHITE
    lin = xyz @ np.linalg.inv(M_SRGB).T
    lin = np.clip(lin, 0, 1)
    c = np.where(lin <= 0.0031308, lin * 12.92, 1.055 * np.power(lin, 1 / 2.4) - 0.055)
    return '#%02x%02x%02x' % tuple(int(round(v * 255)) for v in np.clip(c, 0, 1))

def lonlat_to_tile(lon, lat, z):
    n = 2 ** z
    return ((lon + 180) / 360 * n,
            (1 - math.log(math.tan(math.radians(lat)) + 1 / math.cos(math.radians(lat))) / math.pi) / 2 * n)

def ring(coords, z, tx, ty, ext):
    n = 2 ** z
    lon0 = tx / n * 360 - 180
    return [(lon0 + (px / ext) / n * 360,
             math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * ((ty + py / ext) / n))))))
            for px, py in coords]

def footprints(bounds, z=15):
    r = Reader(MmapSource(open(PMT, 'rb')))
    x0, y0 = lonlat_to_tile(bounds.left, bounds.top, z)
    x1, y1 = lonlat_to_tile(bounds.right, bounds.bottom, z)
    for tx in range(int(x0), int(x1) + 1):
        for ty in range(int(y0), int(y1) + 1):
            data = r.get(z, tx, ty)
            if not data:
                continue
            lyr = mapbox_vector_tile.decode(gzip.decompress(data)).get('buildings')
            if not lyr:
                continue
            for f in lyr['features']:
                g = f['geometry']
                polys = [g['coordinates']] if g['type'] == 'Polygon' else g['coordinates']
                for poly in polys:
                    p = Polygon(ring(poly[0], z, tx, ty, lyr['extent']))
                    if not p.is_valid:
                        p = p.buffer(0)
                    if not p.is_empty:
                        yield p, f['properties'].get('height')

def sample(sheet):
    out = []
    with rasterio.open(sheet) as ds:
        inv = ~ds.transform
        for p, h in footprints(ds.bounds):
            if h is None or not (2.0 <= h <= 14.0):
                continue
            if not 55 <= p.area * MX * MY <= 520:
                continue
            q = p.buffer(-0.5 / MX, join_style=2)
            if q.is_empty:
                continue
            minx, miny, maxx, maxy = q.bounds
            c0, r0 = inv * (minx, maxy)
            c1, r1 = inv * (maxx, miny)
            c0, c1 = int(max(0, min(c0, c1))), int(min(ds.width, max(c0, c1) + 1))
            r0, r1 = int(max(0, min(r0, r1))), int(min(ds.height, max(r0, r1) + 1))
            if c1 - c0 < 4 or r1 - r0 < 4:
                continue
            win = rasterio.windows.Window(c0, r0, c1 - c0, r1 - r0)
            arr = ds.read(window=win)
            if arr.shape[0] < 3:
                continue
            mask = geometry_mask([q], out_shape=(arr.shape[1], arr.shape[2]),
                                 transform=ds.window_transform(win), invert=True)
            if mask.sum() < 200:
                continue
            px = np.transpose(arr[:, mask], (1, 0)).astype(np.float32)
            out.append(np.percentile(px, 90, axis=0) / 255.0)
    return np.array(out)

def main():
    raw = np.vstack([sample(s) for s in sys.argv[1:]])
    L = srgb_to_lab(raw)
    cast = np.median(L[L[:, 0] >= np.percentile(L[:, 0], 90)], axis=0)
    Lc = L.copy()
    Lc[:, 1] -= cast[1]
    Lc[:, 2] -= cast[2]
    C = np.hypot(Lc[:, 1], Lc[:, 2])
    H = np.degrees(np.arctan2(Lc[:, 2], Lc[:, 1])) % 360
    p2, p98 = np.percentile(Lc[:, 0], [2, 98])
    warm = (H >= 0) & (H <= 70) & (C >= 10)
    print(f"cast L*{cast[0]:.1f} a*{cast[1]:.1f} b*{cast[2]:.1f}  L p2/p98 {p2:.1f}/{p98:.1f}  N {len(raw)}")

    def palette_hex(lab_row):
        y = np.array(lab_row, dtype=float)
        y[0] = 68 + (y[0] - p2) * (97 - 68) / (p98 - p2)
        y[1] = y[1] * 0.5 + 3
        y[2] = y[2] * 0.5 + 7
        return lab_to_hex(y)

    for key, lo, hi in [('white', 90, 200), ('pale', 84, 90), ('light', 78, 84),
                        ('mid', 72, 78), ('dark', 0, 72)]:
        mlo = p2 + (lo - 68) * (p98 - p2) / 29
        mhi = p2 + (hi - 68) * (p98 - p2) / 29
        m = (Lc[:, 0] >= mlo) & ((Lc[:, 0] < mhi) if hi < 200 else True) & ~warm
        print(f"{key:6s} {m.mean()*100:5.1f}% n={m.sum():5d} palette {palette_hex(np.median(Lc[m], axis=0))}")
    print(f"warm   {warm.mean()*100:5.1f}% n={warm.sum():5d} raw "
          f"#{''.join(f'{int(round(x*255)):02x}' for x in np.median(raw[warm], axis=0))}")

if __name__ == '__main__':
    main()
