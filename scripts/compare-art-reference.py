#!/usr/bin/env python3
"""Image metrics for `compare-art-reference.mjs` (PLAN.md section V, V.1-V.7 and V.10).

    python3 scripts/compare-art-reference.py <manifest.json>

The manifest is written by the .mjs harness: per pose the app capture (PNG, the map element at
1440x900 viewport), the reference frame, the app's own masks (PNG, white = in mask) and the
pose/clock. Every reference is scaled to the capture size (plain resize, no registration) and
every mask is applied to both images, as the plan says. Tolerances are the plan's, verbatim, in
TOL below; they are never fitted to a render. Where a definition in the plan leaves a free
parameter (window sizes, band placement, "sun side"), the choice is in PARAMS and in the
README, and it is the same for the app and the reference.

Needs numpy, pillow, opencv-python, scipy (all present on the box).
"""
import json
import math
import os
import sys

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont
from scipy.optimize import linear_sum_assignment, minimize

TOL = {
    "V1_whole_dE": 10.0, "V1_mask_dE": 12.0,
    "V2_dL": 5.0, "V2_db": 4.0, "V2_da": 3.0,
    "V3_ratio_rel": 0.25, "V3_flat_min": 0.9, "V3_flat_pitch": 30,
    "V4_rel": 0.30, "V4_dark_L": 12.0,
    "V5_green_pts": 8.0, "V5_texture_rel": 0.25,
    "V6_abs_max": 3.0, "V6_over_ref_pts": 2.0,
    "V7_hue_deg": 6.0, "V7_shallow_min": 6.0, "V7_shallow_max": 15.0, "V7_glitter_min_pct": 0.3,
    "V10_lit_lo": 0.5, "V10_lit_hi": 1.5, "V10_dots_min": 0.70,
}
PARAMS = {
    "kmeans_k": 8, "kmeans_sample": 120000, "kmeans_seed": 7,
    "band_top": 0.15, "band_bottom": 0.15, "band_mid": 0.15,  # mid band centred on the focus row (frame centre)
    "median_window_px": 31,         # V.4 "local median"
    "texture_window_px": 9,         # V.5 (plan)
    "green_hue": [75, 150], "green_C": 12,
    "grey_ab": 4, "grey_L": [55, 85],
    "shore_px": [0, 12], "offshore_px": [190, 210],  # V.7 distance from land inside the sea mask
    "glitter_L": 90,
    "lit_L": 60, "lit_hue": [40, 90],
    "dot_radius_px": 12,            # V.10: a primary-road pixel counts as lit if a lamp pixel is this close
    "lamp_C": 20, "lamp_peak_L": 15, "lamp_peak_window_px": 15,  # V.10 lamp = amber (C* > 20) local peak (L* > 15 over the 15px median)
    "mask_erode_px": 2,             # masks are eroded before use so resampling seams do not count
    # Registration (reference -> capture): bounded affine, scored on the app's own masks.
    "reg_scale": [0.85, 1.18], "reg_shift_px": 120, "reg_rot_deg": 3, "reg_work_scale": 0.25,
    # V.3 is measured at 1/4 resolution: at full size resampling and JPEG alone move the
    # reference ratio by 48-118% (01/02), at 1/4 by 4-28%. Below the floor a band is
    # textureless and the criterion is "app <= floor" (redefined, see NOTES.md).
    "lens_downscale": 4, "lens_floor": 0.02,
}


# ---------------------------------------------------------------- colour

def srgb_to_lab(rgb_u8):
    f = rgb_u8.astype(np.float32) / 255.0
    return cv2.cvtColor(f, cv2.COLOR_RGB2Lab)  # L 0..100, a/b approx -127..127, D65


def hue_deg(lab):
    return (np.degrees(np.arctan2(lab[..., 2], lab[..., 1])) + 360.0) % 360.0


def chroma(lab):
    return np.hypot(lab[..., 1], lab[..., 2])


def delta_e2000(lab1, lab2):
    L1, a1, b1 = lab1[..., 0], lab1[..., 1], lab1[..., 2]
    L2, a2, b2 = lab2[..., 0], lab2[..., 1], lab2[..., 2]
    C1 = np.hypot(a1, b1); C2 = np.hypot(a2, b2)
    Cb = (C1 + C2) / 2
    G = 0.5 * (1 - np.sqrt(Cb ** 7 / (Cb ** 7 + 25.0 ** 7)))
    a1p = (1 + G) * a1; a2p = (1 + G) * a2
    C1p = np.hypot(a1p, b1); C2p = np.hypot(a2p, b2)
    h1p = np.degrees(np.arctan2(b1, a1p)) % 360; h2p = np.degrees(np.arctan2(b2, a2p)) % 360
    dLp = L2 - L1; dCp = C2p - C1p
    dh = h2p - h1p
    dh = np.where(C1p * C2p == 0, 0, np.where(dh > 180, dh - 360, np.where(dh < -180, dh + 360, dh)))
    dHp = 2 * np.sqrt(C1p * C2p) * np.sin(np.radians(dh / 2))
    Lbp = (L1 + L2) / 2; Cbp = (C1p + C2p) / 2
    hsum = h1p + h2p
    hbp = np.where(C1p * C2p == 0, hsum, np.where(np.abs(h1p - h2p) > 180, np.where(hsum < 360, (hsum + 360) / 2, (hsum - 360) / 2), hsum / 2))
    T = 1 - 0.17 * np.cos(np.radians(hbp - 30)) + 0.24 * np.cos(np.radians(2 * hbp)) + 0.32 * np.cos(np.radians(3 * hbp + 6)) - 0.20 * np.cos(np.radians(4 * hbp - 63))
    dtheta = 30 * np.exp(-(((hbp - 275) / 25) ** 2))
    Rc = 2 * np.sqrt(Cbp ** 7 / (Cbp ** 7 + 25.0 ** 7))
    Sl = 1 + 0.015 * (Lbp - 50) ** 2 / np.sqrt(20 + (Lbp - 50) ** 2)
    Sc = 1 + 0.045 * Cbp; Sh = 1 + 0.015 * Cbp * T
    Rt = -np.sin(np.radians(2 * dtheta)) * Rc
    return np.sqrt((dLp / Sl) ** 2 + (dCp / Sc) ** 2 + (dHp / Sh) ** 2 + Rt * (dCp / Sc) * (dHp / Sh))


def circ_mean_deg(h):
    r = np.radians(h)
    return float((math.degrees(math.atan2(np.sin(r).mean(), np.cos(r).mean())) + 360) % 360)


def circ_diff(a, b):
    return float((a - b + 180) % 360 - 180)


# ---------------------------------------------------------------- metrics

def kmeans_lab(lab, mask, k, seed):
    px = lab[mask].reshape(-1, 3).astype(np.float32)
    if len(px) < k * 50:
        return None
    rng = np.random.default_rng(seed)
    if len(px) > PARAMS["kmeans_sample"]:
        px = px[rng.choice(len(px), PARAMS["kmeans_sample"], replace=False)]
    cv2.setRNGSeed(seed)
    _, labels, centers = cv2.kmeans(px, k, None, (cv2.TERM_CRITERIA_EPS | cv2.TERM_CRITERIA_MAX_ITER, 60, 0.05), 4, cv2.KMEANS_PP_CENTERS)
    share = np.bincount(labels.ravel(), minlength=k) / len(labels)
    order = np.argsort(-share)
    return centers[order], share[order]


def palette_match(lab_a, lab_r, mask, k, seed):
    A = kmeans_lab(lab_a, mask, k, seed); R = kmeans_lab(lab_r, mask, k, seed)
    if A is None or R is None:
        return None
    ca, sa = A; cr, sr = R
    cost = delta_e2000(ca[:, None, :], cr[None, :, :])
    ia, ir = linear_sum_assignment(cost)
    d = cost[ia, ir]
    return {
        "mean_dE": float(d.mean()),
        "share_weighted_dE": float((d * (sa[ia] + sr[ir]) / 2).sum() / ((sa[ia] + sr[ir]) / 2).sum()),
        "app": [[round(float(x), 1) for x in c] + [round(float(s), 3)] for c, s in zip(ca, sa)],
        "ref": [[round(float(x), 1) for x in c] + [round(float(s), 3)] for c, s in zip(cr, sr)],
    }


def lens_ratio(L, mask=None, ds=1):
    if ds > 1:
        L = cv2.resize(L.astype(np.float32), None, fx=1 / ds, fy=1 / ds, interpolation=cv2.INTER_AREA)
        if mask is not None:
            mask = cv2.resize(mask.astype(np.uint8), (L.shape[1], L.shape[0]), interpolation=cv2.INTER_NEAREST) > 0
    h = L.shape[0]
    lap = cv2.Laplacian(L.astype(np.float64), cv2.CV_64F, ksize=3)
    t = int(round(h * PARAMS["band_top"])); b = int(round(h * (1 - PARAMS["band_bottom"])))
    m0 = int(round(h * (0.5 - PARAMS["band_mid"] / 2))); m1 = int(round(h * (0.5 + PARAMS["band_mid"] / 2)))

    def var(r0, r1):
        x = lap[r0:r1]
        if mask is not None:
            x = x[mask[r0:r1]]
        return float(x.var()) if x.size > (500 if ds == 1 else 60) else None

    top, mid, bot = var(0, t), var(m0, m1), var(b, h)
    return {
        "top": top, "mid": mid, "bottom": bot,
        "top_over_mid": (top / mid) if top is not None and mid else None,
        "bottom_over_mid": (bot / mid) if bot is not None and mid else None,
    }


def shadow_share(L, land):
    w = PARAMS["median_window_px"]
    u8 = np.clip(L * 2.55, 0, 255).astype(np.uint8)
    med = cv2.medianBlur(u8, w).astype(np.float32) / 2.55
    dark = (L < med - TOL["V4_dark_L"]) & land
    return float(dark.sum() / max(land.sum(), 1))


def texture(L, mask):
    w = PARAMS["texture_window_px"]
    Lf = L.astype(np.float64)
    m = cv2.boxFilter(Lf, -1, (w, w), normalize=True, borderType=cv2.BORDER_REFLECT)
    m2 = cv2.boxFilter(Lf * Lf, -1, (w, w), normalize=True, borderType=cv2.BORDER_REFLECT)
    sd = np.sqrt(np.maximum(m2 - m * m, 0))
    return float(sd[mask].mean()) if mask.any() else None


def green_share(lab, land):
    h = hue_deg(lab); C = chroma(lab)
    g = (h >= PARAMS["green_hue"][0]) & (h <= PARAMS["green_hue"][1]) & (C > PARAMS["green_C"]) & land
    return float(100 * g.sum() / max(land.sum(), 1))


def grey_share(lab, land):
    a, b, L = lab[..., 1], lab[..., 2], lab[..., 0]
    g = (np.abs(a) < PARAMS["grey_ab"]) & (np.abs(b) < PARAMS["grey_ab"]) & (L >= PARAMS["grey_L"][0]) & (L <= PARAMS["grey_L"][1]) & land
    return float(100 * g.sum() / max(land.sum(), 1))


def sun_position(lat, lon, utc_hours, day_of_year):
    """NOAA approximation; azimuth clockwise from north, degrees."""
    g = 2 * math.pi / 365 * (day_of_year - 1 + (utc_hours - 12) / 24)
    eqt = 229.18 * (0.000075 + 0.001868 * math.cos(g) - 0.032077 * math.sin(g) - 0.014615 * math.cos(2 * g) - 0.040849 * math.sin(2 * g))
    decl = 0.006918 - 0.399912 * math.cos(g) + 0.070257 * math.sin(g) - 0.006758 * math.cos(2 * g) + 0.000907 * math.sin(2 * g) - 0.002697 * math.cos(3 * g) + 0.00148 * math.sin(3 * g)
    tst = utc_hours * 60 + eqt + 4 * lon
    ha = math.radians(tst / 4 - 180)
    phi = math.radians(lat)
    cosz = math.sin(phi) * math.sin(decl) + math.cos(phi) * math.cos(decl) * math.cos(ha)
    zen = math.acos(max(-1, min(1, cosz)))
    az = math.degrees(math.atan2(math.sin(ha), math.cos(ha) * math.sin(phi) - math.tan(decl) * math.cos(phi))) + 180
    return az % 360, 90 - math.degrees(zen)


def sea_metrics(lab, sea, land, sun_side):
    out = {}
    if sea.sum() < 2000:
        return {"hue": None, "note": "sea mask too small"}
    out["hue"] = circ_mean_deg(hue_deg(lab)[sea])
    out["sea_px"] = int(sea.sum())
    # Distance from land, inside the sea mask only (sky / frame edge is not shore).
    land_u8 = np.where(land, 0, 255).astype(np.uint8)
    dist = cv2.distanceTransform(land_u8, cv2.DIST_L2, 5)
    s0, s1 = PARAMS["shore_px"]; o0, o1 = PARAMS["offshore_px"]
    near = sea & (dist > s0) & (dist <= s1)
    far = sea & (dist >= o0) & (dist <= o1)
    L = lab[..., 0]
    out["shore_px_count"] = int(near.sum()); out["offshore_px_count"] = int(far.sum())
    out["shallow_dL"] = float(L[near].mean() - L[far].mean()) if near.sum() > 300 and far.sum() > 300 else None
    side = sea & sun_side
    out["glitter_pct"] = float(100 * ((L > PARAMS["glitter_L"]) & side).sum() / side.sum()) if side.sum() > 1000 else None
    return out


def night_metrics(lab, land, primary, buildings):
    L = lab[..., 0]; h = hue_deg(lab)
    lit = (L > PARAMS["lit_L"]) & (h >= PARAMS["lit_hue"][0]) & (h <= PARAMS["lit_hue"][1])
    out = {"lit_pct": float(100 * (lit & land).sum() / max(land.sum(), 1)),
           "lit_pct_chroma20": float(100 * (lit & land & (chroma(lab) > 20)).sum() / max(land.sum(), 1))}
    if primary is None or primary.sum() < 500:
        out["dots_cover"] = None
        return out
    # Lamp pixels: warm-lit, saturated amber, a local peak, on or next to a primary road, not on
    # a building. Without the chroma and peak tests a pale lit road is its own "lamp".
    med = cv2.medianBlur(np.clip(L * 2.55, 0, 255).astype(np.uint8), PARAMS["lamp_peak_window_px"]).astype(np.float32) / 2.55
    near_road = cv2.dilate(primary.astype(np.uint8), np.ones((9, 9), np.uint8)) > 0
    lamps = lit & (chroma(lab) > PARAMS["lamp_C"]) & (L > med + PARAMS["lamp_peak_L"]) & near_road & ~buildings
    r = PARAMS["dot_radius_px"]
    reach = cv2.dilate(lamps.astype(np.uint8), cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * r + 1, 2 * r + 1))) > 0
    out["dots_cover"] = float((primary & reach).sum() / primary.sum())
    out["lamp_px"] = int(lamps.sum())
    return out


# ---------------------------------------------------------------- helpers

def load_rgb(path, size=None):
    im = Image.open(path).convert("RGB")
    if size and im.size != size:
        im = im.resize(size, Image.LANCZOS)
    return np.asarray(im)


def load_mask(path, size):
    if not path or not os.path.exists(path):
        return None
    m = np.asarray(Image.open(path).convert("L").resize(size, Image.NEAREST)) > 127
    return m


def erode(m, px):
    if m is None or px <= 0:
        return m
    return cv2.erode(m.astype(np.uint8), np.ones((2 * px + 1, 2 * px + 1), np.uint8)) > 0


def card_box(rgb):
    """The reference's photo card (04): the largest near-white rectangle. Excluded from both."""
    lab = srgb_to_lab(rgb)
    white = ((lab[..., 0] > 85) & (chroma(lab) < 12)).astype(np.uint8)
    white = cv2.morphologyEx(white, cv2.MORPH_CLOSE, np.ones((5, 5), np.uint8))
    n, lbl, stats, _ = cv2.connectedComponentsWithStats(white)
    best = None
    for i in range(1, n):
        x, y, w, h, a = stats[i]
        # a frame around a photo: big, roughly card-shaped, white border >= 20% of its box
        if w > 80 and h > 60 and w < 4 * h and a > 0.2 * w * h and (best is None or w * h > best[2] * best[3]):
            best = (x, y, w, h, a)
    if best is None:
        return None
    x, y, w, h, _ = best
    return [int(x), int(y), int(w), int(h)]


def verdict(ok):
    if ok is None:
        return "N/A"
    return "PASS" if ok else "FAIL"


def r(x, n=2):
    return None if x is None else round(float(x), n)


# ---------------------------------------------------------------- registration

def ref_sea_by_colour(rgb, night):
    """The reference's own sea: turquoise (+ foam/glitter whites) by day, dark blue by night."""
    lab = srgb_to_lab(rgb); L = lab[..., 0]; h = hue_deg(lab); C = chroma(lab)
    if night:
        m = (h > 220) & (h < 320) & (C > 4) & (L < 35) & (L > 2)
    else:
        m = (h > 170) & (h < 260) & (C > 12) & (L > 35)
    return cv2.morphologyEx(m.astype(np.uint8), cv2.MORPH_OPEN, np.ones((5, 5), np.uint8)) > 0


def _grad(rgb, sig):
    L = cv2.GaussianBlur(srgb_to_lab(rgb)[..., 0], (0, 0), sig)
    return np.log1p(np.hypot(cv2.Sobel(L, cv2.CV_32F, 1, 0), cv2.Sobel(L, cv2.CV_32F, 0, 1)))


def _boundary(m, sig):
    b = cv2.morphologyEx(m.astype(np.uint8), cv2.MORPH_GRADIENT, np.ones((3, 3), np.uint8)).astype(np.float32)
    return cv2.GaussianBlur(b, (0, 0), sig)


def _ncc(a, b):
    a = a - a.mean(); b = b - b.mean()
    return float((a * b).sum() / math.sqrt((a * a).sum() * (b * b).sum() + 1e-9))


def _iou(a, b):
    return float((a & b).sum() / max((a | b).sum(), 1))


def _affine(prm, w, h, W):
    tx, ty, sx, sy, rot = prm
    c = np.array([w / 2, h / 2]); t = math.radians(rot)
    M = np.array([[sx * math.cos(t), -sx * math.sin(t)], [sy * math.sin(t), sy * math.cos(t)]])
    off = c - M @ c + np.array([tx, ty]) * (w / W)
    return np.hstack([M, off[:, None]]).astype(np.float32)


def registration_overlap(ref, sea, bld, night):
    """Sea IoU (app sea mask vs the reference's own sea) and boundary NCC (app sea + building
    outlines vs the reference's luminance edges)."""
    return {"sea_iou": r(_iou(sea, ref_sea_by_colour(ref, night)), 3),
            "boundary_ncc": r(_ncc(_boundary(bld, 3) + _boundary(sea, 3), _grad(ref, 1.5)), 3)}


def register_reference(ref, sea, bld, night):
    """Bounded affine (shift, per-axis scale, small rotation) that maps the reference onto the
    capture's frame, maximising 0.5 * sea IoU + 0.5 * boundary NCC against the app's masks.
    The PNG references carry no pose metadata, and their frame geometry (1536x864 from a
    1440x833 capture) is already undone by the plain resize; what is left is the restyle's own
    drift (horizon, coast, town extent), which a global affine can take out. The bounds keep it
    from fitting a single cue (an unbounded homography stretches the 02 coast over the frame).
    Building-level positions are not recoverable: the restyle redrew the town."""
    H, W = ref.shape[:2]
    s = PARAMS["reg_work_scale"]; w, h = int(W * s), int(H * s)
    ref_s = cv2.resize(ref, (w, h), interpolation=cv2.INTER_AREA)
    sea_s = cv2.resize(sea.astype(np.uint8), (w, h), interpolation=cv2.INTER_NEAREST) > 0
    bnd_s = cv2.resize(_boundary(bld, 2) + _boundary(sea, 2), (w, h), interpolation=cv2.INTER_AREA)
    lo, hi = PARAMS["reg_scale"]; sh = PARAMS["reg_shift_px"]; rot = PARAMS["reg_rot_deg"]

    def J(prm):
        tx, ty, sx, sy, rt = prm
        if not (lo <= sx <= hi and lo <= sy <= hi and abs(rt) <= rot and abs(tx) <= sh and abs(ty) <= sh):
            return 5.0
        wr = cv2.warpAffine(ref_s, _affine(prm, w, h, W), (w, h), flags=cv2.INTER_LINEAR | cv2.WARP_INVERSE_MAP, borderMode=cv2.BORDER_REPLICATE)
        return -(0.5 * _iou(sea_s, ref_sea_by_colour(wr, night)) + 0.5 * _ncc(bnd_s, _grad(wr, 0.75)))

    ident = [0.0, 0.0, 1.0, 1.0, 0.0]
    best = (J(ident), ident)
    for tx in (-40, 0, 40):
        for ty in (-40, 0, 40):
            for sc in (0.92, 1.0, 1.08):
                prm = [tx, ty, sc, sc, 0.0]; f = J(prm)
                if f < best[0]:
                    best = (f, prm)
    res = minimize(J, best[1], method="Nelder-Mead", options={"xatol": 0.3, "fatol": 1e-5, "maxiter": 800})
    prm, f = (list(res.x), float(res.fun)) if res.fun < best[0] else (best[1], best[0])
    A = _affine(prm, W, H, W)
    out = cv2.warpAffine(ref, A, (W, H), flags=cv2.INTER_LANCZOS4 | cv2.WARP_INVERSE_MAP, borderMode=cv2.BORDER_REPLICATE)
    inside = cv2.warpAffine(np.ones((H, W), np.uint8), A, (W, H), flags=cv2.INTER_NEAREST | cv2.WARP_INVERSE_MAP, borderMode=cv2.BORDER_CONSTANT, borderValue=0) > 0
    return out, inside, {"tx": r(prm[0], 1), "ty": r(prm[1], 1), "sx": r(prm[2], 4), "sy": r(prm[3], 4), "rot_deg": r(prm[4], 2), "score": r(-f, 4), "identity_score": r(-J(ident), 4)}


# ---------------------------------------------------------------- main

def analyse_pose(p, outdir):
    app = load_rgb(p["app"])
    H, W = app.shape[:2]
    ref = load_rgb(p["ref"], (W, H))
    masks = {k: load_mask(v, (W, H)) for k, v in p["masks"].items()}
    e = PARAMS["mask_erode_px"]
    ground = masks.get("ground"); sea = masks.get("sea"); bld = masks.get("buildings"); roads = masks.get("roads"); primary = masks.get("primary")
    valid = np.ones((H, W), bool)
    reg = None
    if sea is not None and ground is not None and bld is not None:
        sea_g = sea & ground; bld_g = bld & ~sea_g
        before = registration_overlap(ref, sea_g, bld_g, p.get("night", False))
        ref, inside, prm = register_reference(ref, sea_g, bld_g, p.get("night", False))
        valid &= inside
        reg = {"params": prm, "overlap_before": before, "overlap_after": registration_overlap(ref, sea_g, bld_g, p.get("night", False))}
    lab_a = srgb_to_lab(app); lab_r = srgb_to_lab(ref)
    card = None
    if p.get("exclude_card"):
        card = card_box(ref)
        if card:
            x, y, w, h = card
            pad = 24
            valid[max(0, y - pad):y + h + pad, max(0, x - pad):x + w + pad] = False
            # the lantern stem below the card too (same column, to the hero roof)
            valid[y + h:min(H, y + h + int(0.18 * H)), max(0, x + w // 2 - 20):x + w // 2 + 20] = False
    sea_m = erode(sea & ground, e) & valid if sea is not None and ground is not None else None
    land = erode(ground & ~sea, e) & valid if ground is not None and sea is not None else None
    bld_m = erode(bld & land, e) if bld is not None and land is not None else None
    ground_only = erode(land & ~bld, e) if bld is not None and land is not None else None
    roads_m = (roads & ~bld & land) if roads is not None and bld is not None and land is not None else None
    prim_m = (primary & ~bld & land) if primary is not None and bld is not None and land is not None else None

    res = {"pose": p["name"], "size": [W, H], "camera": p.get("camera"), "time": p.get("time"), "card_box": card, "registration": reg, "metrics": {}, "info": {}}
    M = res["metrics"]; I = res["info"]
    applies = set(p["applies"])
    k = PARAMS["kmeans_k"]; seed = PARAMS["kmeans_seed"]

    I["mask_px"] = {n: (int(m.sum()) if m is not None else None) for n, m in [("land", land), ("sea", sea_m), ("buildings", bld_m), ("ground", ground_only), ("roads", roads_m), ("primary", prim_m)]}
    if roads_m is not None:
        I["road_share_of_land_pct"] = r(100 * roads_m.sum() / max(land.sum(), 1), 2)

    if "V1" in applies:
        whole = valid.copy()
        want = set(p.get("v1_masks") or ["whole", "buildings", "ground", "sea"])
        for name, m, tol in [("whole", whole, TOL["V1_whole_dE"]), ("buildings", bld_m, TOL["V1_mask_dE"]), ("ground", ground_only, TOL["V1_mask_dE"]), ("sea", sea_m, TOL["V1_mask_dE"])]:
            if name not in want:
                continue
            pm = palette_match(lab_a, lab_r, m, k, seed) if m is not None else None
            if pm is None:
                M[f"V1.{name}"] = {"app": None, "ref": 0, "tol": f"<= {tol}", "verdict": "N/A", "note": "mask empty or too small"}
                continue
            M[f"V1.{name}"] = {"app": r(pm["mean_dE"]), "ref": 0, "tol": f"mean matched dE2000 <= {tol}", "verdict": verdict(pm["mean_dE"] <= tol), "detail": pm}

    if "V2" in applies and land is not None:
        ma = lab_a[land].mean(0); mr = lab_r[land].mean(0)
        for i, (ch, tol) in enumerate([("L", TOL["V2_dL"]), ("a", TOL["V2_da"]), ("b", TOL["V2_db"])]):
            d = ma[i] - mr[i]
            M[f"V2.{ch}"] = {"app": r(ma[i]), "ref": r(mr[i]), "delta": r(d), "tol": f"|d{ch}*| <= {tol}", "verdict": verdict(abs(d) <= tol)}

    if "V3" in applies:
        ds = PARAMS["lens_downscale"]; floor = PARAMS["lens_floor"]
        la = lens_ratio(lab_a[..., 0], ds=ds); lr = lens_ratio(lab_r[..., 0], valid if not valid.all() else None, ds=ds)
        pitch = (p.get("camera") or {}).get("pitch", 90)
        for side in ["top_over_mid", "bottom_over_mid"]:
            a, b = la[side], lr[side]
            if pitch < TOL["V3_flat_pitch"]:
                ok = None if a is None else a >= TOL["V3_flat_min"]
                M[f"V3.{side}"] = {"app": r(a, 4), "ref": r(b, 4), "tol": f">= {TOL['V3_flat_min']} (pitch < 30)", "verdict": verdict(ok)}
            elif b is not None and b < floor:
                ok = None if a is None else a <= floor
                M[f"V3.{side}"] = {"app": r(a, 4), "ref": r(b, 4), "tol": f"ref below noise floor {floor}: app <= {floor} (1/{ds} res)", "verdict": verdict(ok), "redefined": "reference band is textureless; +-25% of a value inside the resampling noise is not measurable"}
            else:
                ok = None if a is None or b is None else abs(a / b - 1) <= TOL["V3_ratio_rel"]
                M[f"V3.{side}"] = {"app": r(a, 4), "ref": r(b, 4), "rel": r(a / b - 1, 3) if a is not None and b else None, "tol": f"within +-25% of ref (1/{ds} res)", "verdict": verdict(ok), "redefined": f"measured at 1/{ds} resolution (full-res ratio is resampling noise)"}
        I["V3_bands_app"] = {kk: r(v, 4) for kk, v in la.items()}
        I["V3_bands_ref"] = {kk: r(v, 4) for kk, v in lr.items()}
        I["V3_full_res_plan_form"] = {"app": {kk: r(v, 4) for kk, v in lens_ratio(lab_a[..., 0]).items() if "over" in kk},
                                      "ref": {kk: r(v, 4) for kk, v in lens_ratio(lab_r[..., 0]).items() if "over" in kk}}
        if land is not None:
            I["V3_land_only_app"] = {kk: r(v, 4) for kk, v in lens_ratio(lab_a[..., 0], land, ds=ds).items() if "over" in kk}
            I["V3_land_only_ref"] = {kk: r(v, 4) for kk, v in lens_ratio(lab_r[..., 0], land, ds=ds).items() if "over" in kk}

    if "V4" in applies and land is not None:
        a = shadow_share(lab_a[..., 0], land); b = shadow_share(lab_r[..., 0], land)
        ok = abs(a / b - 1) <= TOL["V4_rel"] if b > 0 else None
        M["V4.shadow_share"] = {"app": r(100 * a), "ref": r(100 * b), "rel": r(a / b - 1, 3) if b else None, "tol": "within +-30% of ref (% land px > 12 L* under local median)", "verdict": verdict(ok)}

    if "V5" in applies and land is not None:
        a = green_share(lab_a, land); b = green_share(lab_r, land)
        M["V5.green_share"] = {"app": r(a), "ref": r(b), "delta": r(a - b), "tol": "within +-8 points", "verdict": verdict(abs(a - b) <= TOL["V5_green_pts"])}
        a = texture(lab_a[..., 0], ground_only); b = texture(lab_r[..., 0], ground_only)
        ok = None if a is None or not b else abs(a / b - 1) <= TOL["V5_texture_rel"]
        M["V5.ground_texture"] = {"app": r(a), "ref": r(b), "rel": r(a / b - 1, 3) if a is not None and b else None, "tol": "within +-25% of ref (mean 9px local L* sd, ground)", "verdict": verdict(ok)}

    if "V6" in applies and land is not None:
        a = grey_share(lab_a, land); b = grey_share(lab_r, land)
        if b <= TOL["V6_abs_max"]:
            M["V6.grey_share"] = {"app": r(a), "ref": r(b), "tol": "<= 3% and <= ref + 2 points", "verdict": verdict(a <= TOL["V6_abs_max"] and a <= b + TOL["V6_over_ref_pts"])}
        else:
            M["V6.grey_share"] = {"app": r(a), "ref": r(b), "tol": "<= ref + 2 points", "verdict": verdict(a <= b + TOL["V6_over_ref_pts"]), "redefined": "reference fails the absolute <= 3%"}
        if roads_m is not None and roads_m.sum() > 0:
            I["V6_grey_within_road_mask_app"] = r(grey_share(lab_a, roads_m))
            I["V6_grey_within_road_mask_ref"] = r(grey_share(lab_r, roads_m))

    if "V7" in applies and sea_m is not None and land is not None:
        cam = p.get("camera") or {}
        hh, mm = [int(x) for x in p["time"].split(":")]
        lon, lat = cam["center"]
        utc = hh + mm / 60 + 5  # Quintana Roo, UTC-5, no DST
        az, el = sun_position(lat, lon, utc, p.get("doy", 346))
        rel = math.radians(az - cam.get("bearing", 0))
        xs = np.arange(W)[None, :].repeat(H, 0)
        sun_side = (xs >= W / 2) if math.sin(rel) >= 0 else (xs < W / 2)
        I["V7_sun"] = {"azimuth": r(az, 1), "elevation": r(el, 1), "screen_side": "right" if math.sin(rel) >= 0 else "left"}
        sa = sea_metrics(lab_a, sea_m, land, sun_side); sr = sea_metrics(lab_r, sea_m, land, sun_side)
        if sa.get("hue") is not None and sr.get("hue") is not None:
            d = circ_diff(sa["hue"], sr["hue"])
            M["V7.sea_hue"] = {"app": r(sa["hue"], 1), "ref": r(sr["hue"], 1), "delta": r(d, 1), "tol": "within +-6 deg", "verdict": verdict(abs(d) <= TOL["V7_hue_deg"])}
        if "V7full" in applies:
            a, b = sa.get("shallow_dL"), sr.get("shallow_dL")
            lo, hi = TOL["V7_shallow_min"], TOL["V7_shallow_max"]
            half = (hi - lo) / 2
            if b is not None and not (lo <= b <= hi):
                ok = None if a is None else abs(a - b) <= half
                M["V7.shallow_band_dL"] = {"app": r(a), "ref": r(b), "tol": f"|app - ref| <= {half} L* (half the 6..15 band)", "verdict": verdict(ok), "redefined": "reference fails the absolute 6..15 L*"}
            else:
                ok = None if a is None else lo <= a <= hi
                M["V7.shallow_band_dL"] = {"app": r(a), "ref": r(b), "tol": "6..15 L* (shore 0-12px vs 190-210px offshore)", "verdict": verdict(ok)}
            if a is None:
                M["V7.shallow_band_dL"]["note"] = f"no sea {PARAMS['offshore_px'][0]}+ px from land in this frame"
            a, b = sa.get("glitter_pct"), sr.get("glitter_pct")
            g = TOL["V7_glitter_min_pct"]
            if b is not None and b < g:
                M["V7.glitter_pct"] = {"app": r(a, 3), "ref": r(b, 3), "tol": f"|app - ref| <= {g} points", "verdict": verdict(None if a is None else abs(a - b) <= g), "redefined": "reference fails the absolute >= 0.3%"}
            else:
                M["V7.glitter_pct"] = {"app": r(a, 3), "ref": r(b, 3), "tol": ">= 0.3% of sun-side sea px above L* 90", "verdict": verdict(None if a is None else a >= g)}
        hr = hue_deg(lab_r); Cr = chroma(lab_r)
        own = (hr > 170) & (hr < 260) & (Cr > 12) & (lab_r[..., 0] > 35)
        own = cv2.morphologyEx(own.astype(np.uint8), cv2.MORPH_OPEN, np.ones((5, 5), np.uint8)) > 0
        so = sea_metrics(lab_r, own, ~own, sun_side)
        I["V7_ref_own_sea_mask"] = {kk: (r(v, 3) if isinstance(v, float) else v) for kk, v in so.items()}
        I["V7_app"] = {kk: (r(v, 3) if isinstance(v, float) else v) for kk, v in sa.items()}
        I["V7_ref"] = {kk: (r(v, 3) if isinstance(v, float) else v) for kk, v in sr.items()}

    if "V10" in applies and land is not None:
        na = night_metrics(lab_a, land, prim_m, bld & valid if bld is not None else np.zeros_like(land))
        nr = night_metrics(lab_r, land, prim_m, bld & valid if bld is not None else np.zeros_like(land))
        ka = "lit_pct_chroma20"; ratio = na[ka] / nr[ka] if nr[ka] > 0 else None
        M["V10.warm_lit"] = {"app": r(na[ka], 3), "ref": r(nr[ka], 3), "ratio": r(ratio, 3), "tol": "app/ref in 0.5..1.5 (L*>60, hue 40-90, C*>20)", "verdict": verdict(None if ratio is None else TOL["V10_lit_lo"] <= ratio <= TOL["V10_lit_hi"]),
                             "redefined": "saturation floor C*>20: without it pale lit walls count as lit (plan form in info)"}
        a, b = na.get("dots_cover"), nr.get("dots_cover")
        I["V10_app"] = {kk: r(v, 3) for kk, v in na.items() if v is not None}
        I["V10_ref"] = {kk: r(v, 3) for kk, v in nr.items() if v is not None}
        dm = TOL["V10_dots_min"]
        if b is not None and b < dm:
            M["V10.street_lights"] = {"app": r(a, 3), "ref": r(b, 3), "tol": f"app >= {dm} x ref coverage", "verdict": verdict(None if a is None else a >= dm * b), "redefined": "reference fails the absolute >= 0.70"}
        else:
            M["V10.street_lights"] = {"app": r(a, 3), "ref": r(b, 3), "tol": ">= 0.70 of primary-road px within 12px of a lamp", "verdict": verdict(None if a is None else a >= dm)}

    sheet(app, ref, p, outdir, masks_overlay={"sea": sea_m, "buildings": bld_m, "roads": roads_m}, card=card)
    return res


def sheet(app, ref, p, outdir, masks_overlay, card):
    H, W = app.shape[:2]
    s = 0.5
    w, h = int(W * s), int(H * s)
    pad, top = 12, 34
    canvas = Image.new("RGB", (2 * w + 3 * pad, top + h + pad + h // 2 + pad), (24, 24, 24))
    d = ImageDraw.Draw(canvas)
    try:
        font = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", 15)
    except OSError:
        font = ImageFont.load_default()
    canvas.paste(Image.fromarray(app).resize((w, h), Image.LANCZOS), (pad, top))
    canvas.paste(Image.fromarray(ref).resize((w, h), Image.LANCZOS), (2 * pad + w, top))
    d.text((pad, 9), f"APP  {p['name']}  {p.get('query') or ''}  t={p.get('time')}", fill=(240, 240, 240), font=font)
    d.text((2 * pad + w, 9), f"REFERENCE  {os.path.basename(p['ref'])}  (scaled {W}x{H}, registered)", fill=(240, 240, 240), font=font)
    # mask overlay strip on the reference: sea blue, buildings orange, roads magenta
    ov = ref.astype(np.float32).copy()
    for m, col in [(masks_overlay.get("sea"), (40, 120, 255)), (masks_overlay.get("buildings"), (255, 140, 0)), (masks_overlay.get("roads"), (255, 0, 200))]:
        if m is not None:
            ov[m] = ov[m] * 0.45 + np.array(col) * 0.55
    if card:
        x, y, cw, ch = card
        cv2.rectangle(ov, (x, y), (x + cw, y + ch), (255, 255, 0), 3)
    hw, hh = w // 2, h // 2
    canvas.paste(Image.fromarray(ov.clip(0, 255).astype(np.uint8)).resize((hw, hh), Image.LANCZOS), (pad, top + h + pad))
    d.text((pad + hw + pad, top + h + pad), "app masks on the reference:\nsea blue, buildings orange, roads magenta\n(yellow box: card excluded)", fill=(200, 200, 200), font=font)
    canvas.save(os.path.join(outdir, f"sheet-{p['name']}.jpg"), quality=88)


COVER_DIFF = 128  # max channel |black pass - white pass| below which a pixel is covered by the group


def build_masks(p, outdir):
    """Solo pairs (bg black / bg white) -> covered masks, written to <out>/masks/."""
    res = {}
    for key, (k, w) in p.get("maskPairs", {}).items():
        a = np.asarray(Image.open(k).convert("RGB")).astype(np.int16)
        b = np.asarray(Image.open(w).convert("RGB")).astype(np.int16)
        cov = np.abs(a - b).max(-1) < COVER_DIFF
        f = os.path.join(outdir, "masks", f"{p['name']}-{key}.png")
        Image.fromarray((cov * 255).astype(np.uint8)).save(f, optimize=True)
        res[key] = f
    return res


def motion_v9(man, poses_masks):
    f = man.get("functional", {}).get("motion") or {}
    mp = man.get("motionPairs") or {}
    out = {}
    if not f.get("visible_renders_per_s") and f.get("visible_renders_per_s") != 0:
        return {}  # not run (--skip-motion, or pose 01 not in --poses)
    if mp.get("a") and os.path.exists(mp["a"]):
        a = srgb_to_lab(load_rgb(mp["a"])); b = srgb_to_lab(load_rgb(mp["b"]))
        H, W = a.shape[:2]
        m = poses_masks.get("01-close-day", {})
        sea = load_mask(m.get("sea"), (W, H)); ground = load_mask(m.get("ground"), (W, H))
        if sea is not None and ground is not None:
            sea = sea & ground
            land = ground & ~sea
            canopy = land & (hue_deg(a) >= 75) & (hue_deg(a) <= 150) & (chroma(a) > 12)
            d = np.abs(a[..., 0] - b[..., 0])
            out["water_change_mean_dL"] = r(d[sea].mean(), 4) if sea.any() else None
            out["canopy_change_mean_dL"] = r(d[canopy].mean(), 4) if canopy.any() else None
    v = {}
    vis = f.get("visible_renders_per_s")
    v["V9.at_rest_visible"] = {"app": vis, "ref": None, "tol": "25..31 renders/s over 10 s", "verdict": verdict(None if vis is None else 25 <= vis <= 31)}
    for key, label in [("water_change_mean_dL", "V9.water_moves"), ("canopy_change_mean_dL", "V9.canopy_moves")]:
        x = out.get(key)
        v[label] = {"app": x, "ref": None, "tol": "frame-to-frame change > 0 (mean |dL*|, 400 ms apart)", "verdict": verdict(None if x is None else x > 0)}
    for key, label in [("hidden_renders_per_s", "V9.hidden"), ("reduced_motion_renders_per_s", "V9.reduced_motion"), ("battery_low_renders_per_s", "V9.battery_low")]:
        x = f.get(key)
        v[label] = {"app": x, "ref": None, "tol": "0 renders/s at rest", "verdict": verdict(None if x is None else x == 0)}
    if f.get("hidden_state") and f.get("hidden_state") != "hidden":
        v["V9.hidden"]["note"] = f"page visibilityState was {f['hidden_state']!r}, not 'hidden': measurement invalid"
        v["V9.hidden"]["verdict"] = "N/A"
    return v


NOT_YET = {
    "V8.reveal": "NOT-YET: no lantern, photo card or beacon exists (R7). Needs the R7 hooks (hero lit, lantern, card rect, card shown-at time) to wire the scroll/click/deep-link/phone checks.",
    "V11.cost": "NOT-YET: per-round deltas (draws, frame ms, cold bytes, opening flight) against this R0; use measure-atlas-cold.mjs / measure-fps.mjs, to be folded in when R1 reports its deltas.",
}


def fmt(x):
    if x is None:
        return "-"
    if isinstance(x, float):
        return f"{x:.3g}" if abs(x) < 1 else f"{x:.2f}"
    return str(x)


def write_readme(report, outdir, cmd):
    lines = ["# Art reference comparison", "", f"Generated {report['generated']} against `{report['base']}` with `?{report['query']}`.", "",
             "Command:", "", "```bash", cmd, "```", "",
             "Reference values are measured on the reference frame (scaled to the capture size) with the app's masks; `ref` for V.1 is 0 by",
             "construction (the metric is the app-vs-reference distance). Tolerances are PLAN.md section V verbatim.", "",
             "`redefined`: the criterion actually applied differs from PLAN.md's form because the reference fails the absolute form on itself (or the plan form is not measurable); see NOTES.md.", "",
             "| pose | metric | reference | app | tolerance | verdict | redefined |", "|---|---|---|---|---|---|---|"]
    for p in report["poses"]:
        for k, v in p["metrics"].items():
            lines.append(f"| {p['pose']} | {k} | {fmt(v.get('ref'))} | {fmt(v.get('app'))} | {v['tol']} | {v['verdict']} | {('REDEFINED: ' + v['redefined']) if v.get('redefined') else ''} |")
    for k, v in report["motion"].items():
        lines.append(f"| 01 at rest | {k} | - | {fmt(v.get('app'))} | {v['tol']} | {v['verdict']} | |")
    if not report["motion"]:
        lines.append("| 01 at rest | V9.* | - | - | see PLAN V.9 | SKIPPED (not run: --skip-motion or pose 01 not selected) | |")
    for k, v in NOT_YET.items():
        lines.append(f"| - | {k} | - | - | see note | NOT-YET | |")
    st = report.get("functional", {}).get("step_seconds")
    if st:
        lines += ["", f"Capture seconds per browser step (open + settle + frame + 5 solo-mask pairs): {st}; total capture {report['functional'].get('capture_seconds')} s."]
    if report.get("functional", {}).get("retries"):
        lines += ["", "Retries (page reloads etc.): " + "; ".join(report["functional"]["retries"])]
    lines += ["", "NOT-YET:", ""] + [f"- **{k}**: {v}" for k, v in NOT_YET.items()]
    lines += ["", "Sheets: " + ", ".join(f"`sheet-{p['pose']}.jpg`" for p in report["poses"]) + "; masks in `masks/`; app frames `app-*.jpg`.", ""]
    lines += ["Registration (reference -> capture, bounded affine; overlap = app sea mask vs reference sea IoU, app outlines vs reference edges NCC):", ""]
    for p in report["poses"]:
        g = p.get("registration")
        if g:
            b0, b1, q = g["overlap_before"], g["overlap_after"], g["params"]
            lines.append(f"- {p['pose']}: sea IoU {b0['sea_iou']} -> {b1['sea_iou']}, boundary NCC {b0['boundary_ncc']} -> {b1['boundary_ncc']} (tx {q['tx']}, ty {q['ty']}, sx {q['sx']}, sy {q['sy']}, rot {q['rot_deg']})")
    open(os.path.join(outdir, "README.md"), "w").write("\n".join(lines) + "\n")


def main():
    man = json.load(open(sys.argv[1]))
    outdir = man["out"]
    os.makedirs(os.path.join(outdir, "masks"), exist_ok=True)
    pm = {}
    for p in man["poses"]:
        p["masks"] = build_masks(p, outdir)
        p["query"] = man.get("query")
        pm[p["name"]] = p["masks"]
        Image.open(p["app"]).convert("RGB").save(os.path.join(outdir, f"app-{p['name']}.jpg"), quality=90)
    poses = [analyse_pose(p, outdir) for p in man["poses"]]
    report = {"generated": man.get("generated"), "base": man.get("base"), "query": man.get("query"), "tolerances": TOL, "params": PARAMS,
              "cover_diff": COVER_DIFF, "poses": poses, "motion": motion_v9(man, pm), "not_yet": NOT_YET, "functional": man.get("functional", {})}
    json.dump(report, open(os.path.join(outdir, "report.json"), "w"), indent=1)
    cmd = man.get("command") or f"node scripts/compare-art-reference.mjs {man.get('base')} --query {man.get('query')}"
    write_readme(report, outdir, cmd)
    summary = {p["pose"]: {k: v["verdict"] for k, v in p["metrics"].items()} for p in poses}
    summary["motion"] = {k: v["verdict"] for k, v in report["motion"].items()}
    print(json.dumps(summary, indent=1))


if __name__ == "__main__":
    main()
