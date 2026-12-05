"""Image field values for pack.json from .photo-cache.json (filled by photos.mjs search).

    from pack_photo import photo; photo("tSkPbVkiCqY", "Two stoneware vases in late sun")
"""
import json, os
_cache = json.load(open(os.path.join(os.path.dirname(__file__), "..", ".photo-cache.json")))

def photo(pid, alt):
    if pid not in _cache:
        # Contact sheets print in a font where I and l look alike.
        norm = lambda k: k.replace("I", "l")
        pid = next(k for k in _cache if norm(k) == norm(pid))
    p = _cache[pid]
    raw = p["urls"]["raw"]
    sep = "&" if "?" in raw else "?"
    return {
        "provider": "unsplash", "id": p["id"],
        "previewUrl": f"{raw}{sep}w=400&q=60&auto=format&fit=max",
        "filename": f"unsplash-{p['id']}.jpg", "mimeType": "image/jpeg",
        "width": p["width"], "height": p["height"], "alt": alt,
        "caption": f"Photo by {p['user']['name']} on Unsplash",
        "dominantColor": p.get("color"),
        "meta": {"raw": raw, "photographer": p["user"]["name"], "photographerUrl": p["user"]["links"]["html"], "photoUrl": p["links"]["html"]},
    }
