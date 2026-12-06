"""Writes pack.json (run from site/: python3 src/designs/hearth/make-pack.py)."""
import json, sys
sys.path.insert(0, "scripts")
from pack_photo import photo

def block(t, key, **fields):
    return {"_type": f"hearth_{t}", "_version": 1, "_key": key, **fields}

def body(text):
    return [{"_type": "block", "_key": "b1", "style": "normal", "children": [{"_type": "span", "_key": "s1", "text": text}]}]

ADDRESS = "14 Linden Street\nCorner of Mill Lane"
HOURS = "Tuesday to Friday: 7am – 6pm\nSaturday & Sunday: 8am – 4pm\nMonday: closed"
PHONE = "+1 555 0142"
EMAIL = "hello@example.com"

products = [
    ("country-sourdough", "Country sourdough", "$9", None, "Daily", "Our house loaf: a 36-hour ferment, a dark blistered crust and a soft, open crumb.", "-ee84xVMlOA", "A round sourdough loaf with a dark scored crust on a board"),
    ("butter-croissant", "Butter croissant", "$4.20", None, None, "Rolled by hand over three days, with cultured butter. Crisp outside, honeycomb inside.", "a4xoMVKzbak", "A golden croissant on a round cork coaster"),
    ("pain-au-chocolat", "Pain au chocolat", "$4.80", None, None, "The croissant dough again, folded around two bars of dark chocolate.", "t7jTtJ9iyUE", "A pain au chocolat beside a croissant"),
    ("almond-croissant", "Almond croissant", "$5.20", None, "Weekends", "Yesterday's croissant, filled with almond cream and baked again until it shatters.", "123wTsGP4LU", "Almond croissants cooling on a wire rack"),
    ("flat-white", "Flat white", "$4.50", None, None, "A double shot of our seasonal espresso with silky milk. Oat milk at no extra cost.", "T3fFz5W0Foc", "A flat white with latte art on a saucer"),
    ("baguette-tradition", "Baguette tradition", "$3.80", None, None, "Long-fermented, baked three times a day, so there is always a warm one.", "USg-3Z9T4uY", "Two scored loaves on a wooden table"),
    ("seeded-rye", "Seeded rye", "$8.50", None, None, "Dense, dark and nutty, with sunflower, flax and pumpkin seeds. Keeps for a week.", "HJ3tXZpY1Qw", "Seeded loaves with a floured crust, close up"),
]
collection_products = []
for slug, title, price, compare, badge, summary, img, alt in products:
    data = {"title": title, "summary": summary, "price": price, "image": photo(img, alt)}
    if compare: data["compare_at"] = compare
    if badge: data["badge"] = badge
    data["body"] = body(summary + " Baked here every morning; ask at the counter what came out of the oven last.")
    collection_products.append({"id": slug, "data": data})

visit_block = lambda key, **extra: block("visit", key, eyebrow="Visit us", headline="Come in, the oven's on",
    text="Pull up a stool by the window or take a warm loaf home. Cake orders need two days' notice.",
    address=ADDRESS, hours=HOURS, phone=PHONE, email=EMAIL,
    image=photo("GGq1li58aJI", "A bakery storefront with chairs stacked outside the window"), anchor_id="visit", **extra)

home = [
    block("hero", "hero", eyebrow="Neighbourhood bakery & café",
        headline="Bread worth", headline_accent="getting up for",
        text="Sourdough, croissants and good coffee, baked on Linden Street since 2009. Come early for the warm ones.",
        image=photo("kU7TkW9FIJY", "Round sourdough loaves dusted with flour on a jute cloth"),
        hours_line="Open Tuesday to Sunday from 7am", sticker="Baked fresh this morning",
        cta_label="See what's baking", cta_url="/#menu", secondary_label="Call to order", secondary_url="tel:+15550142"),
    block("ribbon", "ribbon", text="Fresh every morning ✦ Open Tuesday to Sunday", sticker_1="Since 2009", sticker_2="Hot from the oven"),
    block("deck", "deck", eyebrow="Out of the oven", headline="Today, on the counter", text="A few favourites from the shelves. The full menu changes a little every season.",
        limit=5, link_label="See the whole menu", link_url="/visit#menu", anchor_id="menu"),
    block("story", "story", eyebrow="Who bakes it", headline="Flour, water, salt and a very early alarm",
        body="We light the oven at four. The sourdough has been rising since the day before yesterday, and the croissant dough has been folded six times.\n\nWe are a family bakery, and the neighbours keep us honest: the same loaf, every day, as good as we can make it.",
        image=photo("2uiZDQYTHBM", "Hands shaping a ball of dough on a floured table"), image_small=photo("SEb14_nBjc4", "Flour being sprinkled over baguettes"),
        signature="Mara & the early shift",
        facts=[{"value": "4am", "label": "the oven goes on"}, {"value": "36 h", "label": "for every sourdough"}, {"value": "2009", "label": "on Linden Street"}],
        anchor_id="story"),
    block("snapshots", "snapshots", eyebrow="Around the bakery", headline="A little look inside",
        items=[
            {"image": photo("BxsGyQwjwaw", "Shelves of loaves with chalk labels and prices"), "caption": "The bread wall"},
            {"image": photo("sqkXyyj4WdE", "A tray of freshly baked croissants"), "caption": "First tray, 6:40am"},
            {"image": photo("q7hlaoiKsQo", "A latte with a heart on a dark wooden table"), "caption": "Coffee, made slowly"},
            {"image": photo("UVNguozJOPE", "Loaves cooling on metal racks"), "caption": "Cooling racks"},
            {"image": photo("H3jp35HOi6Q", "A bakery counter piled with bread and pastries"), "caption": "The counter at 8"},
        ]),
    block("banner", "banner", eyebrow="Birthdays, weddings, Sunday lunch", headline="Order a cake, a tart or a big box of pastries",
        text="Tell us the day and how many people. We need two days' notice and will call you back to confirm.\n\nCakes & tarts\nFrom $28\nTwo days' notice",
        cta_label="Call to order", cta_url="tel:+15550142", sticker="Made to order",
),
    visit_block("visit"),
]
visit = [
    block("page_hero", "hero", eyebrow="Visit & menu", headline="Come say", headline_accent="hello",
        text="Everything we bake, what it costs and when we're open. If you need something special, give us a call.",
        image=photo("H3jp35HOi6Q", "A bakery counter piled with bread and pastries"),
        cta_label="Get directions", cta_url="/visit#visit"),
    block("menu", "menu", eyebrow="The menu", headline="Baked here, every morning", text="Prices for one. Most things sell out by early afternoon.",
        note="Our kitchen handles wheat, rye, nuts, eggs, milk and sesame. Ask us about any allergy; we're happy to help.", anchor_id="menu"),
    visit_block("visit"),
    block("questions", "questions", eyebrow="Good to know", headline="Questions, answered", text="Anything else? Call us, or ask at the counter.", anchor_id="questions"),
]
faqs = [
    ("opening-hours", "When are you open?", "Tuesday to Friday from 7am to 6pm, Saturday and Sunday from 8am to 4pm. We're closed on Mondays to rest the ovens (and ourselves)."),
    ("orders", "Can I order a cake or a big batch?", "Yes. Call us or come by at least two days ahead and tell us the day, the size and any wishes. We call back to confirm."),
    ("allergies", "Do you have gluten-free or nut-free options?", "We bake with wheat, rye and nuts in one small kitchen, so we can't promise anything is free from them. Ask us and we'll tell you exactly what's in each bake."),
    ("delivery", "Do you deliver?", "Not yet. Orders can be picked up at the counter, and we'll keep them aside for you until closing time."),
]
pack = {
    "theme": {"motion": "none"},
    "tagline": "A neighbourhood bakery and café. Sourdough, pastries and good coffee, every morning.",
    "menus": [
        {"name": "primary", "label": "Primary", "items": [
            {"type": "custom", "label": "Menu", "url": "/visit#menu"},
            {"type": "custom", "label": "Our story", "url": "/#story"},
            {"type": "custom", "label": "Visit", "url": "/visit"},
            {"type": "custom", "label": "Find us", "url": "/visit#visit", "cssClasses": "button"},
        ]},
        {"name": "footer_product", "label": "Bakery", "items": [
            {"type": "custom", "label": "The menu", "url": "/visit#menu"},
            {"type": "custom", "label": "Cake orders", "url": "/#visit"},
        ]},
        {"name": "footer_company", "label": "About", "items": [
            {"type": "custom", "label": "Our story", "url": "/#story"},
            {"type": "custom", "label": "Visit us", "url": "/visit"},
        ]},
        {"name": "footer_support", "label": "Help", "items": [
            {"type": "custom", "label": "Questions", "url": "/visit#questions"},
            {"type": "custom", "label": "Call us", "url": "tel:+15550142"},
        ]},
    ],
    "pages": [
        {"id": "home", "data": {"title": "Home", "content": home}},
        {"id": "visit", "data": {"title": "Visit", "content": visit}},
    ],
    "collections": {
        "products": collection_products,
        "faqs": [{"id": s, "data": {"title": q, "answer": a}} for s, q, a in faqs],
    },
}
json.dump(pack, open("src/designs/hearth/pack.json", "w"), indent="\t", ensure_ascii=False)
print("pack.json:", len(home), "home sections,", len(visit), "visit sections,", len(collection_products), "products")
