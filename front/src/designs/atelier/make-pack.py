"""Writes pack.json (run from site/: python3 src/designs/atelier/make-pack.py)."""
import json, sys
sys.path.insert(0, "scripts")
from pack_photo import photo

def block(t, key, **fields):
    return {"_type": f"atelier_{t}", "_version": 1, "_key": key, **fields}

products = [
    ("dune-vase", "Dune vase", "$148", None, "Bestseller", "Hand-thrown in raw stoneware and left unglazed, so it keeps the texture of the clay.", "zeGT9j4ltRA", "Three unglazed stoneware vases on a plinth", "O4sAutEMPNM", "Unglazed vases in soft daylight"),
    ("tidal-bowls", "Tidal bowls, set of two", "$86", None, "New", "Speckled white glaze over a dark body, made to stack.", "bglO-u4GEfI", "Two speckled white bowls stacked on a table", "YA2E3d7a9Wo", "Speckled bowls and a wide plate"),
    ("linen-plate", "Linen dinner plate", "$54", None, None, "A wide, matte plate with a softly uneven rim.", "Il-2oYb9HPs", "Matte cream plate with dried flowers", "UMtUTbxLmL0", "Close-up of a cream plate rim on linen"),
    ("ember-vase", "Ember vase", "$190", "$220", "Last pieces", "A tall bud vase in iron-red glaze, one of a kind.", "_MRt6nQ_WKw", "Rust-red vase and a dark jug against a white brick wall", None, None),
    ("fresco-bowl", "Fresco serving bowl", "$128", None, None, "Terracotta outside, painted grasses inside.", "BglOYG835og", "Terracotta bowl with painted grasses inside", None, None),
    ("salt-cups", "Salt cups, set of four", "$72", None, "New", "Small, speckled cups for espresso, sake or a single flower.", "NLcLjLNUJbY", "White speckled bottle vase and two small cups", None, None),
]
collection_products = []
for slug, title, price, compare, badge, summary, img, alt, img2, alt2 in products:
    data = {"title": title, "summary": summary, "price": price, "image": photo(img, alt)}
    if compare: data["compare_at"] = compare
    if badge: data["badge"] = badge
    if img2: data["image_2"] = photo(img2, alt2)
    data["body"] = [{"_type": "block", "_key": "b1", "style": "normal", "children": [{"_type": "span", "_key": "s1", "text": summary + " Every piece is thrown, trimmed and fired by hand, so no two are quite the same. Food safe and dishwasher safe."}]}]
    collection_products.append({"id": slug, "data": data})

home = [
    block("hero", "hero",
        slides=[
            {"image": photo("tSkPbVkiCqY", "Two stoneware vases in warm late sun"), "eyebrow": "New collection", "headline": "Objects shaped by hand", "text": "Small-batch ceramics, thrown and fired in our studio."},
            {"image": photo("-cfd9px-GV8", "Three speckled vases on linen in soft light"), "eyebrow": "The glazes", "headline": "Every glaze, a slow fire", "text": "Ash, iron and salt, layered over days."},
            {"image": photo("8QlAj5tHDdc", "A white vase beside a fold of linen"), "eyebrow": "For the table", "headline": "Made to be used daily", "text": "Pieces for long dinners and quiet mornings."},
        ],
        cta_label="Shop the collection", cta_url="/shop", secondary_label="Our story", secondary_url="/#story"),
    block("marquee", "marquee", items=[{"text": "Thrown by hand"}, {"text": "Fired slowly"}, {"text": "Small batches"}, {"text": "Made to last"}, {"text": "Free returns"}]),
    block("products", "featured", eyebrow="The collection", headline="Pieces for the everyday table", text="Each one is made in a batch of a few dozen, then never again.", limit=4, link_label="Shop all", link_url="/shop", anchor_id="shop"),
    block("story", "story", eyebrow="The studio", headline="Clay, fire and a great deal of patience",
        body="Every piece starts as a block of local clay on the wheel. It is trimmed by hand, dried for a week and fired twice.\n\nWe make in small batches, so glazes shift from one firing to the next. That is the point: no two pieces are quite alike.",
        image=photo("iUbsw_VOkbM", "Hands shaping a bowl on a spinning potter's wheel"), image_small=photo("BshM9VkzGw8", "Trimming tool carving rings into a clay pot"),
        signature="The studio", cta_label="Visit the studio", cta_url="/#contact", anchor_id="story"),
    block("lookbook", "lookbook", eyebrow="Lookbook", headline="At home with our pieces",
        items=[
            {"image": photo("Uo2W75MB8uU", "Black, rust and blue vases on a ribbed stand"), "caption": "Colour, used sparingly"},
            {"image": photo("R0qthXq3jec", "A long shelf of mixed ceramic vases"), "caption": "A season of firings"},
            {"image": photo("5w9g3iCGSbY", "Bright orange and blue sculptural vases"), "caption": "Shapes that hold a room"},
            {"image": photo("Vrztewqmi4Q", "A cream plate and two brown bowls on white linen"), "caption": "The everyday set"},
            {"image": photo("ypi0l7vP0Vw", "Many small glazed bowls on a pink surface"), "caption": "Glaze tests"},
            {"image": photo("X2TRduCQgOQ", "Celadon bowls on white marble"), "caption": "Celadon, from above"},
        ]),
    block("promises", "promises", items=[
        {"title": "Wrapped by hand", "text": "Every order is packed in recycled paper and wool."},
        {"title": "Free returns", "text": "Change your mind within 30 days."},
        {"title": "Made to last", "text": "Food safe, oven safe and dishwasher safe."},
    ]),
    block("journal", "journal", eyebrow="Journal", headline="Notes from the studio", limit=3),
    block("questions", "questions", eyebrow="Good to know", headline="Questions, answered", text="Anything else? Write to us, we answer within a day."),
    block("contact", "contact", eyebrow="Visit or write", headline="Come and see the kiln", text="The studio shop is open on weekends. Or write to us about a piece, a commission or a wholesale order.",
        email="", address="", hours="",
        cta_label="Write to us", cta_url="", image=photo("T24w1_pxkqg", "Clay trimmings around a bowl on the wheel"),
        form_enabled=True, form_heading="Send a message", form_button_label="Send", form_success="Thank you. We will reply within a day.",
        anchor_id="contact"),
]
shop = [
    block("shop", "shop", eyebrow="Shop", headline="The collection", text="Thrown, glazed and fired by hand, in small batches."),
    block("promises", "promises", items=[
        {"title": "Wrapped by hand", "text": "Packed in recycled paper and wool."},
        {"title": "Free returns", "text": "Change your mind within 30 days."},
        {"title": "Secure checkout", "text": "Pay safely by card through Stripe."},
    ]),
    block("contact", "contact", eyebrow="Questions about a piece?", headline="We are happy to help", email="", cta_label="Write to us", cta_url="",
        form_enabled=True, form_heading="Send a message", form_button_label="Send", form_success="Thank you. We will reply within a day.", anchor_id="contact"),
]
faqs = [
    ("how-long-shipping", "How long does shipping take?", "Orders leave the studio within three working days, wrapped by hand. Delivery usually takes two to five days."),
    ("dishwasher", "Can I put the pieces in the dishwasher?", "Yes. Everything glazed is food safe, oven safe and dishwasher safe. Unglazed vases are for flowers and display."),
    ("returns", "Can I return a piece?", "Yes, within 30 days, unused and in its packaging. Write to us and we send you a label."),
    ("commissions", "Do you take commissions?", "We take a few each season, for restaurants and private tables. Write to us with what you have in mind."),
]
pack = {
    "theme": {"motion": "none"},
    "tagline": "Small-batch ceramics, thrown and fired by hand.",
    "menus": [
        {"name": "primary", "label": "Primary", "items": [
            {"type": "custom", "label": "Shop", "url": "/shop"},
            {"type": "custom", "label": "Story", "url": "/#story"},
            {"type": "custom", "label": "Visit", "url": "/#contact"},
            {"type": "custom", "label": "Shop the collection", "url": "/shop", "cssClasses": "button"},
        ]},
        {"name": "footer_product", "label": "Shop", "items": [
            {"type": "custom", "label": "All pieces", "url": "/shop"},
            {"type": "custom", "label": "New", "url": "/shop"},
        ]},
        {"name": "footer_company", "label": "Studio", "items": [
            {"type": "custom", "label": "Our story", "url": "/#story"},
            {"type": "custom", "label": "Visit", "url": "/#contact"},
        ]},
        {"name": "footer_support", "label": "Help", "items": [
            {"type": "custom", "label": "Questions", "url": "/#questions"},
            {"type": "custom", "label": "Contact", "url": "/#contact"},
        ]},
    ],
    "pages": [
        {"id": "home", "data": {"title": "Home", "content": home}},
        {"id": "shop", "data": {"title": "Shop", "content": shop}},
    ],
    "collections": {
        "products": collection_products,
        "faqs": [{"id": s, "data": {"title": q, "answer": a}} for s, q, a in faqs],
    },
}
json.dump(pack, open("src/designs/atelier/pack.json", "w"), indent="\t", ensure_ascii=False)
print("pack.json:", len(home), "home sections,", len(shop), "shop sections,", len(collection_products), "products")
