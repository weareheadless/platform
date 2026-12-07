#!/usr/bin/env python3
"""Write Atlas' starter pack (pack.json) — the theme, menus and tagline a site gets when the
design is applied. It has no pages: Atlas owns its routes in the front, and its content is the
catalogue's collections, not starter entries.

    python3 make-pack.py

Kept in the folder with pack.json, like every design (front/src/designs/README.md).
"""
import json
from pathlib import Path

HERE = Path(__file__).resolve().parent

PACK = {
    "theme": {"design": "atlas", "motion": "calm"},
    "tagline": "Every listing, measured.",
    "menus": [
        {
            "name": "primary",
            "label": "Index",
            "items": [
                {"type": "custom", "label": "Listings", "url": "/listings"},
                {"type": "custom", "label": "Towns", "url": "/towns"},
                {"type": "custom", "label": "Pulse", "url": "/pulse"},
                {"type": "custom", "label": "Method", "url": "/method"},
            ],
        },
        {
            "name": "footer_product",
            "label": "Index",
            "items": [
                {"type": "custom", "label": "Listings", "url": "/listings"},
                {"type": "custom", "label": "Towns", "url": "/towns"},
                {"type": "custom", "label": "Pulse", "url": "/pulse"},
            ],
        },
        {
            "name": "footer_company",
            "label": "Data",
            "items": [
                {"type": "custom", "label": "What is measured", "url": "/method#what"},
                {"type": "custom", "label": "Freshness", "url": "/method#freshness"},
                {"type": "custom", "label": "Currency", "url": "/method#currency"},
                {"type": "custom", "label": "Sources", "url": "/method#sources"},
            ],
        },
        {
            "name": "footer_support",
            "label": "Method",
            "items": [
                {"type": "custom", "label": "How this works", "url": "/method"},
                {"type": "custom", "label": "What is around", "url": "/method#around"},
            ],
        },
    ],
    "pages": [],
    "collections": {},
}

(HERE / "pack.json").write_text(json.dumps(PACK, indent="\t", ensure_ascii=False) + "\n", encoding="utf-8")
print("wrote pack.json")
