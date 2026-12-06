import json
A = {"slug": "anchor_id", "label": "Section ID (lowercase, for links like /#shop)", "type": "string", "validation": {"pattern": "^(?:$|[a-z][a-z0-9_-]*)$"}}
N = {"slug": "number", "label": "Section number (e.g. 02)", "type": "string"}
def s(slug, label, t="string", **kw): return {"slug": slug, "label": label, "type": t, **kw}
def block(name, label, desc, fields):
    return {"slug": f"volt_{name}", "label": f"Volt · {label}", "description": desc, "icon": "sparkle", "versions": [{"version": 1, "fields": [N] + fields + [A]}]}
blocks = [
    block("hero", "Hero", "The opening: a restrained condensed headline beside a tall photo on a warm paper field, a small spinning stamp, and an optional countdown to the next drop.", [
        s("eyebrow", "Small label (e.g. Drop 07 / Spring)"),
        s("headline", "Headline (2 to 5 short words)", required=True),
        s("highlight", "One word of the headline to underline in the accent colour"),
        s("text", "One sentence", "text"),
        s("image", "Photo (a product on a plain colour background works best)", "image", required=True),
        s("image_label", "Small caption on the photo (e.g. Shot in the studio)"),
        s("side_text", "Vertical note beside the photo (e.g. Spring 2027 · Vol. 07)"),
        s("sticker", "Stamp text (1 to 3 words, e.g. New drop)"),
        s("cta_label", "Button text"), s("cta_url", "Button link"),
        s("secondary_label", "Second link text"), s("secondary_url", "Second link"),
        s("drop_label", "Countdown label (e.g. Next drop in)"),
        s("drop_date", "Countdown date (YYYY-MM-DD HH:MM, leave empty for none)"),
    ]),
    block("ticker", "Ticker", "Two crossing tape strips of short words that run faster when visitors scroll.", [
        {"slug": "items", "label": "Words", "type": "repeater", "required": True, "validation": {"minItems": 3, "maxItems": 10, "subFields": [s("text", "Text (1 to 4 words)", required=True)]}},
    ]),
    block("rail", "Product rail", "Products from the Products & services collection slide sideways while visitors scroll down, over a giant outlined word moving at another speed.", [
        s("eyebrow", "Small label"), s("headline", "Headline (2 to 6 words)"), s("text", "One sentence", "text"),
        s("outline_text", "Giant background word (1 or 2 words)"),
        s("limit", "How many products (6 to 8 looks best)", "integer"),
        s("link_label", "Link to the shop (e.g. Shop all)"), s("link_url", "Shop link (e.g. /shop)"),
    ]),
    block("index", "Product index", "Products as a big typographic list; on a computer the product photo follows the cursor, on phones it becomes a swipeable row.", [
        s("eyebrow", "Small label"), s("headline", "Headline (2 to 6 words)"),
        s("limit", "How many products (5 to 8)", "integer"),
        s("link_label", "Link to the shop"), s("link_url", "Shop link"),
    ]),
    block("feature", "Feature", "One product or idea up close: a large photo, a short text and a spec sheet.", [
        s("eyebrow", "Small label"), s("headline", "Headline (3 to 7 words)", required=True),
        s("body", "Text (one or two short paragraphs, blank line between)", "text"),
        s("image", "Large photo", "image", required=True), s("image_small", "Small photo (a detail)", "image"),
        {"slug": "specs", "label": "Spec sheet", "type": "repeater", "validation": {"minItems": 0, "maxItems": 6, "subFields": [s("label", "Label (1 to 3 words)", required=True), s("value", "Value (short)", required=True)]}},
        s("cta_label", "Button text"), s("cta_url", "Button link"),
    ]),
    block("perks", "Perks", "Three or four short promises (shipping, returns, sizing…) on a full-width ink band.", [
        {"slug": "items", "label": "Perks", "type": "repeater", "required": True, "validation": {"minItems": 2, "maxItems": 4, "subFields": [s("title", "Title (2 to 4 words)", required=True), s("text", "One short sentence", "text")]}},
    ]),
    block("questions", "Questions", "Questions and answers from the Questions collection, beside a sticky title.", [
        s("eyebrow", "Small label"), s("headline", "Headline"), s("text", "One sentence", "text"),
    ]),
    block("contact", "Contact", "A loud closing block in the accent colour with every way to reach the business.", [
        s("eyebrow", "Small label"), s("headline", "Headline (2 to 5 words)", required=True), s("text", "One or two sentences", "text"),
        s("email", "Email"), s("phone", "Phone"), s("address", "Address", "text"), s("hours", "Opening hours", "text"),
        s("cta_label", "Button text"), s("cta_url", "Button link"), s("image", "Photo (optional, shown as a tilted card)", "image"),
    ]),
    block("shop", "Shop", "The whole catalogue from Products & services, with a count and filters by badge.", [
        s("eyebrow", "Small label"), s("headline", "Headline (1 to 4 words)", required=True), s("text", "One sentence", "text"),
    ]),
]
json.dump(blocks, open("blocks.json", "w"), indent="\t", ensure_ascii=False)
print("ok", len(blocks))
