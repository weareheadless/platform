"""Writes pack.json (run from site/: python3 src/designs/meridian/make-pack.py)."""
import json, sys
sys.path.insert(0, "scripts")
from pack_photo import photo

def block(t, key, **fields):
    return {"_type": f"meridian_{t}", "_version": 1, "_key": key, **fields}

def text(*paragraphs):
    return [{"_type": "block", "_key": f"b{i}", "style": "normal", "children": [{"_type": "span", "_key": f"s{i}", "text": p}]} for i, p in enumerate(paragraphs)]

EMAIL = ""
PHONE = ""
ADDRESS = ""
HOURS = ""

services = [
    ("post-surgery", "Post-surgery rehabilitation", "From $85", "Guided recovery after joint replacement, ligament repair or fracture, in step with your surgeon.",
     "ohMu8-iQfmY", "Physiotherapist guiding a patient's wrist through a movement",
     ["We follow your surgeon's protocol and keep them informed, from the first gentle movements to full strength.", "Sessions in the clinic, with a home programme for the days in between."]),
    ("sports-massage", "Sports massage", "$70", "Deep tissue work to ease tight muscles and speed up recovery after training.",
     "J1trUf0Lj3Q", "Hands working into a calf muscle during a massage",
     ["Thirty or sixty minutes of focused work on the areas that carry the load.", "Useful before an event, after a hard block of training, or simply when everything feels tight."]),
    ("clinical-pilates", "Clinical Pilates", "$45 per class", "Small-group reformer classes, led by a physiotherapist, for strength and control.",
     "7UoAoaVVyRE", "Wooden Pilates reformers in a bright studio with plants",
     ["Classes of four people at most, so every exercise is adapted to you.", "A good next step after treatment, and a steady way to stay strong."]),
    ("sports-injury", "Sports injury rehabilitation", "From $85", "A staged return to running, lifting or play, tested at every step.",
     "pbUWW-CBoqY", "Physiotherapist examining a patient's bent knee on a treatment table",
     ["Sprains, strains, tendon pain and ligament injuries, managed from the first days to full training.", "We test strength and control before each step up, so you return with confidence, not guesswork."]),
    ("manual-therapy", "Manual therapy", "$80", "Hands-on joint mobilisation and soft-tissue work for back, neck and joint pain.",
     "ZzkNkbUxFMc", "Physiotherapist treating a patient's upper back with both hands",
     ["Mobilisation, soft-tissue release and gentle manipulation, chosen for what the assessment found.", "Each session ends with one or two exercises that keep the gain going between visits."]),
    ("initial-assessment", "Initial assessment", "From $95", "A 60-minute consultation and examination, with a clear diagnosis and treatment on the day.",
     "CexT3n-04iw", "Physiotherapist assessing the movement of a patient's arm and shoulder",
     ["We start with your history and what you want to get back to, then test movement, strength and the joints involved.", "You leave with a diagnosis in plain words, a first treatment and a plan with a realistic timeline."]),
]
products = []
for slug, title, price, summary, img, alt, body in services:
    products.append({"id": slug, "data": {"title": title, "summary": summary, "price": price, "image": photo(img, alt), "body": text(*body)}})

booking = dict(
    cta_label="Book an appointment", cta_url="",
    phone=PHONE, email=EMAIL, address=ADDRESS, hours=HOURS,
    note="Step-free entrance and a lift to the second floor.", anchor_id="book",
    form_enabled=True, form_heading="Request an appointment", form_button_label="Request", form_success="Thank you. We will confirm your appointment by email.",
)
questions = dict(eyebrow="Good to know", headline="Before your first visit", text="Something else on your mind? Call or write: we answer the same day.")

home = [
    block("hero", "hero", eyebrow="Physiotherapy & rehabilitation", headline="Move well again, with a clear plan",
        text="Assessment, hands-on treatment and guided exercise for pain, injury and recovery after surgery.",
        cta_label="Book an appointment", cta_url="#book", phone=PHONE,
        note="Same-week appointments, early mornings and Saturdays.",
        image=photo("0B7ijYKaKcE", "Sunlit stone staircase in a quiet white building")),
    block("facts", "facts", eyebrow="The practice",
        statement="A calm, unhurried clinic where every visit starts by listening and ends with a plan you understand.",
        items=[
            {"value": "60", "unit": "min", "label": "for a first assessment"},
            {"value": "15", "unit": "years", "label": "in practice"},
            {"value": "6", "unit": "days", "label": "open every week"},
            {"value": "3", "unit": "rooms", "label": "and a Pilates studio"},
        ]),
    block("services", "services", eyebrow="Services", headline="Treatment built around how you move",
        text="Every plan begins with an assessment. From there, hands-on care and exercise in the proportion your body needs.",
        limit=6, cta_label="Book this", cta_url="#book", anchor_id="services"),
    block("approach", "approach", eyebrow="Your first visit", headline="What happens when you come in",
        text="Sixty minutes, one physiotherapist, and no rush.",
        image=photo("a1IhqqW8JQE", "Bright rehabilitation studio with Pilates reformers and plants"),
        steps=[
            {"title": "A proper conversation", "text": "Your history, your work and what you want to get back to."},
            {"title": "A thorough assessment", "text": "Movement, strength and joint tests show where the problem starts."},
            {"title": "Treatment on day one", "text": "Most people leave their first visit with less pain and a clear diagnosis."},
            {"title": "A plan you can follow", "text": "A few simple exercises, sent to your phone, and a realistic timeline."},
        ], anchor_id="approach"),
    block("questions", "questions", **questions, link_label="Contact the clinic", link_url="/contact", anchor_id="questions"),
    block("booking", "booking", eyebrow="Book a visit", headline="Book your first assessment",
        text="Choose a time online, or call and we will find one with you. Appointments start at 7am on weekdays.", **booking),
]
contact = [
    block("page_hero", "hero", eyebrow="Contact", headline="Book a visit or ask a question",
        text="Call, write or come by the clinic. If you are not sure which appointment you need, ask: we will tell you honestly.",
        image=photo("mISkLiMzypI", "Warm hallway with framed prints and a lamp")),
    block("booking", "booking", eyebrow="Appointments", headline="Choose a time that suits you",
        text="First assessments last sixty minutes; follow-up visits thirty to forty-five.", **booking),
    block("questions", "questions", **questions, anchor_id="questions"),
]
faqs = [
    ("first-visit", "What happens at my first visit?", "We talk about your history and goals, assess how you move, and explain what we find. Most people have their first treatment the same day.\n\nWear comfortable clothes you can move in, and bring any scans or letters from your doctor."),
    ("insurance", "Can I use my insurance, and how do I pay?", "Most private health insurers cover physiotherapy. We give you a detailed receipt to claim, and can bill some insurers directly: ask when you book.\n\nWe accept card and contactless payment at the end of each visit."),
    ("cancellations", "What if I need to cancel?", "Let us know at least 24 hours before and there is nothing to pay. Later cancellations and missed appointments are charged in full."),
    ("parking", "Is there parking?", "There is free parking for patients behind the building, and two bus stops within a three-minute walk. The entrance is step-free with a lift."),
]
pack = {
    "theme": {"motion": "none"},
    "tagline": "Physiotherapy and rehabilitation, with a clear plan from the first visit.",
    "menus": [
        {"name": "primary", "label": "Primary", "items": [
            {"type": "custom", "label": "Services", "url": "/#services"},
            {"type": "custom", "label": "First visit", "url": "/#approach"},
            {"type": "custom", "label": "Questions", "url": "/#questions"},
            {"type": "custom", "label": "Contact", "url": "/contact"},
            {"type": "custom", "label": "Book an appointment", "url": "/contact#book", "cssClasses": "button"},
        ]},
        {"name": "footer_product", "label": "Services", "items": [
            {"type": "custom", "label": "Initial assessment", "url": "/products/initial-assessment"},
            {"type": "custom", "label": "Manual therapy", "url": "/products/manual-therapy"},
            {"type": "custom", "label": "Clinical Pilates", "url": "/products/clinical-pilates"},
            {"type": "custom", "label": "All services", "url": "/#services"},
        ]},
        {"name": "footer_company", "label": "Clinic", "items": [
            {"type": "custom", "label": "Your first visit", "url": "/#approach"},
            {"type": "custom", "label": "Contact", "url": "/contact"},
        ]},
        {"name": "footer_support", "label": "Help", "items": [
            {"type": "custom", "label": "Questions", "url": "/#questions"},
            {"type": "custom", "label": "Book an appointment", "url": "/contact#book"},
        ]},
    ],
    "pages": [
        {"id": "home", "data": {"title": "Home", "content": home}},
        {"id": "contact", "data": {"title": "Contact", "content": contact}},
    ],
    "collections": {
        "products": products,
        "faqs": [{"id": s, "data": {"title": q, "answer": a}} for s, q, a in faqs],
    },
}
json.dump(pack, open("src/designs/meridian/pack.json", "w"), indent="\t", ensure_ascii=False)
print("pack.json:", len(home), "home sections,", len(contact), "contact sections,", len(products), "services")
