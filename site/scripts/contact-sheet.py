#!/usr/bin/env python3
"""Turn the last photo searches into one labelled image, to choose photos by looking at them.

    python3 scripts/contact-sheet.py <out.jpg> <id> [<id> ...]     (ids from photos.mjs search)

Reads .photo-cache.json (written by photos.mjs search); downloads small previews (Unsplash's
CDN, not the API, so it costs no API request).
"""
import io, json, sys, urllib.request
from PIL import Image, ImageDraw

out, ids = sys.argv[1], sys.argv[2:]
cache = json.load(open(__file__.rsplit("/", 2)[0] + "/.photo-cache.json"))
W, H, cols = 300, 220, 4
rows = (len(ids) + cols - 1) // cols
sheet = Image.new("RGB", (cols * W, rows * (H + 22)), "white")
draw = ImageDraw.Draw(sheet)
for n, pid in enumerate(ids):
    photo = cache[pid]
    url = photo["urls"]["raw"] + ("&" if "?" in photo["urls"]["raw"] else "?") + f"w={W*2}&h={H*2}&fit=crop&q=50&auto=format&fm=jpg"
    img = Image.open(io.BytesIO(urllib.request.urlopen(url, timeout=30).read())).convert("RGB").resize((W - 6, H - 6))
    x, y = (n % cols) * W, (n // cols) * (H + 22)
    sheet.paste(img, (x + 3, y + 3))
    draw.text((x + 6, y + H + 2), f"{n+1}. {pid}", fill="black")
sheet.save(out, quality=70)
print(out)
