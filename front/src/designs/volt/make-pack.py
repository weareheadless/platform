"""Writes pack.json (run from site/: python3 src/designs/volt/make-pack.py)."""
import json, sys
sys.path.insert(0, "scripts")
from pack_photo import photo

def block(t, key, **fields):
    return {"_type": f"volt_{t}", "_version": 1, "_key": key, **fields}

products = [
    ("ember-runner", "Ember Runner", "$165", None, "Drop", "A light knit runner with a visible air unit and a heel in hot orange.", "J2-wAQDckus", "White and orange running sneaker floating on a grey background", "LG88A2XgIXY", "The Ember Runner from the side"),
    ("arc-lo-citrus", "Arc Lo Citrus", "$125", None, "Drop", "Suede low-top in tangerine and pine, with a padded collar.", "7k4TGXsQCPY", "Orange and green suede low-top sneakers on colour blocks", None, None),
    ("heatwave-air", "Heatwave Air", "$189", None, "New", "A sculpted sole in gradient orange, cushioned from heel to toe.", "FV_l-dv4OaA", "A pair of orange sneakers held up against a yellow wall", None, None),
    ("night-shift", "Night Shift", "$175", None, None, "Black ripstop upper over an acid-green bubble sole.", "uG49kAMpCCA", "Black sneaker with a neon green sole held in the air", None, None),
    ("court-lo", "Court Lo", "$110", None, None, "Clean leather court shoe for every day, every outfit.", "XZ3EmAlWuz0", "White leather low-top sneaker on a light grey background", "JM-qKEd1GMI", "Two white court sneakers on a lilac background"),
    ("dune-trainer", "Dune Trainer", "$135", None, None, "Sand suede and white leather on a gum-free cupsole.", "t4g1gctAaKk", "Sand and white sneaker on an orange background", "q7lul0zB0Lg", "The Dune Trainer balanced on smooth stones"),
    ("deckhand-skate", "Deckhand Skate", "$78", "$95", "Last pairs", "Burgundy canvas skate shoe with a vulcanised sole.", "a-QH9MAAVNI", "Burgundy canvas skate shoe on a yellow background", None, None),
]
collection_products = []
for slug, title, price, compare, badge, summary, img, alt, img2, alt2 in products:
    data = {"title": title, "summary": summary, "price": price, "image": photo(img, alt)}
    if compare: data["compare_at"] = compare
    if badge: data["badge"] = badge
    if img2: data["image_2"] = photo(img2, alt2)
    data["body"] = [{"_type": "block", "_key": "b1", "style": "normal", "children": [{"_type": "span", "_key": "s1", "text": summary + " Released in a numbered run and never restocked. True to size; if you are between sizes, go half a size up."}]}]
    collection_products.append({"id": slug, "data": data})

home = [
    block("hero", "hero", number="00", eyebrow="Drop 07 · Spring", headline="Own the street",
        highlight="street",
        text="Small-run sneakers designed in the city and released in numbered drops.",
        image=photo("36MiHf2KKr8", "Two white leather sneakers on a bright orange background"),
        image_label="Shot in the studio", side_text="Spring 2027 · Vol. 07", sticker="New drop",
        cta_label="Shop the drop", cta_url="/shop", secondary_label="How drops work", secondary_url="/#drops",
        drop_label="Next drop in", drop_date="2027-03-05 18:00"),
    block("ticker", "ticker", items=[{"text": "Numbered drops"}, {"text": "Free returns"}, {"text": "Ships in 48h"}, {"text": "Designed in-house"}, {"text": "Free size swaps"}]),
    block("rail", "rail", number="01", eyebrow="Drop 07", headline="Fresh off the line", text="Seven silhouettes, one run each. When a size is gone, it is gone.",
        outline_text="Drop 07", limit=7, link_label="Shop all", link_url="/shop", anchor_id="drop"),
    block("feature", "feature", number="02", eyebrow="How drops work", headline="Small runs. No restocks.",
        body="Every model is made once, in a numbered run. We announce the date here, open the drop at 6pm, and close it when the last pair is gone.\n\nNo bots, no raffles: one pair per size per customer.",
        image=photo("8SThzS8lye0", "Someone lacing white sneakers on an asphalt street"),
        image_small=photo("Xc-Da7mzw7A", "Close-up of white laces and a numbered tongue label"),
        specs=[{"label": "Run size", "value": "300 pairs"}, {"label": "Release", "value": "First Friday, 6pm"}, {"label": "Limit", "value": "One per size"}, {"label": "Restocks", "value": "Never"}],
        cta_label="Get the next drop", cta_url="/#contact", anchor_id="drops"),
    block("index", "index", number="03", eyebrow="The full line", headline="Every pair, one list", limit=7, link_label="Shop all", link_url="/shop"),
    block("perks", "perks", items=[
        {"title": "Free shipping", "text": "On every order over $100, tracked to your door."},
        {"title": "30-day returns", "text": "Unworn and boxed? Send it back, free."},
        {"title": "Free size swaps", "text": "Wrong size? We swap it while stock lasts."},
        {"title": "Secure checkout", "text": "Pay by card or wallet, through Stripe."},
    ]),
    block("questions", "questions", number="04", eyebrow="Help", headline="Before you cop", text="Still unsure? Write to us, we answer within a day.", anchor_id="questions"),
    block("contact", "contact", number="05", eyebrow="Drop alerts", headline="Never miss a drop",
        text="Write to us for sizing help, wholesale, or to get on the list for the next release.",
        email="", address="", hours="",
        cta_label="Join the drop list", cta_url="/#questions",
        form_enabled=True, form_heading="Ask us anything", form_button_label="Send", form_success="Thank you. We will reply within a day.",
        image=photo("K4L-tHqCYnA", "Young man in a black tee against a red wall"), anchor_id="contact"),
]
shop = [
    block("shop", "shop", number="01", eyebrow="Drop 07 · Shop", headline="The lineup", text="Every pair in the current run. Filter by drop, new or last pairs."),
    block("perks", "perks", items=[
        {"title": "Free shipping", "text": "On every order over $100."},
        {"title": "30-day returns", "text": "Unworn and boxed, free."},
        {"title": "Secure checkout", "text": "Pay safely through Stripe."},
    ]),
    block("questions", "questions", number="02", eyebrow="Help", headline="Sizing, stock, swaps", text="The things people ask before ordering."),
    block("contact", "contact", number="03", eyebrow="Need a hand?", headline="Ask us anything", text="Sizing, stock or a pair you cannot find: write and we answer within a day.",
        email="", cta_label="Write to us", cta_url="/#contact",
        form_enabled=True, form_heading="Ask us anything", form_button_label="Send", form_success="Thank you. We will reply within a day.", anchor_id="contact"),
]
faqs = [
    ("shipping", "How fast do you ship?", "Orders leave the store within 48 hours, tracked. Shipping is free on orders over $100."),
    ("returns", "Can I return a pair?", "Yes, within 30 days, unworn and in the original box. Write to us and we send you a free label."),
    ("sizing", "How do your sizes run?", "True to size. If you are between sizes, go half a size up. Wrong size? We swap it for free while stock lasts."),
    ("restock", "Will a sold-out pair come back?", "No. Every model is made once, in a numbered run. Join the drop list so you hear about the next one first."),
]
pack = {
    "theme": {"motion": "none"},
    "tagline": "Small-run sneakers, released in numbered drops.",
    "menus": [
        {"name": "primary", "label": "Primary", "items": [
            {"type": "custom", "label": "Shop", "url": "/shop"},
            {"type": "custom", "label": "The drop", "url": "/#drop"},
            {"type": "custom", "label": "Help", "url": "/#questions"},
            {"type": "custom", "label": "Visit", "url": "/#contact"},
            {"type": "custom", "label": "Shop the drop", "url": "/shop", "cssClasses": "button"},
        ]},
        {"name": "footer_product", "label": "Shop", "items": [
            {"type": "custom", "label": "All pairs", "url": "/shop"},
            {"type": "custom", "label": "Current drop", "url": "/#drop"},
        ]},
        {"name": "footer_company", "label": "Kerbside", "items": [
            {"type": "custom", "label": "How drops work", "url": "/#drops"},
            {"type": "custom", "label": "Visit the store", "url": "/#contact"},
        ]},
        {"name": "footer_support", "label": "Help", "items": [
            {"type": "custom", "label": "Shipping and returns", "url": "/#questions"},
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
json.dump(pack, open("src/designs/volt/pack.json", "w"), indent="\t", ensure_ascii=False)
print("pack.json:", len(home), "home sections,", len(shop), "shop sections,", len(collection_products), "products")
