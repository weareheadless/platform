"""Writes pack.json (run from site/: python3 src/designs/prism/make-pack.py)."""
import json, sys
sys.path.insert(0, "scripts")
from pack_photo import photo

def block(t, key, **fields):
    return {"_type": f"prism_{t}", "_version": 1, "_key": key, **fields}

def body(*paragraphs):
    return [{"_type": "block", "_key": f"b{i}", "style": "normal", "children": [{"_type": "span", "_key": f"s{i}", "text": text}]} for i, text in enumerate(paragraphs)]

services = [
    ("brand-identity", "Brand identity", "From $8,000", "Name, logo, type and colour, built into a system your team can use from day one.",
     "We start with what makes you different, then turn it into a mark, a type pairing, a palette and the rules that hold them together.",
     "You leave with a brand book, every file in every format, and templates for the things you make most often."),
    ("websites", "Websites", "From $12,000", "Designed and developed in one pass: fast, accessible and easy for you to edit.",
     "Design and code happen side by side, so what you approve is what ships. Every page loads fast, reads well on a phone and passes accessibility checks.",
     "You edit the words and photos yourself; we stay on call for anything bigger."),
    ("product-design", "Product design", "From $6,000 a month", "Interfaces for apps and software tools, from first flows to a design system engineers enjoy using.",
     "We join your team for a few months, map the flows that matter, and design screens your engineers can build without guessing.",
     "Everything lands in a shared design system, so the product stays consistent after we leave."),
    ("design-sprint", "Design sprint", "$4,500", "Five days to turn a loose idea into a clickable prototype tested with real people.",
     "Monday we frame the problem, Wednesday we decide, Friday five people try the prototype while you watch.",
     "You end the week with evidence, a prototype and a clear next step."),
]

home = [
    block("hero", "hero",
        eyebrow="Booking projects for spring",
        headline="We design and build what comes next",
        text="A small studio for brands, products and websites. Strategy, design and code from one team, so nothing gets lost between them.",
        cta_label="Start a project", cta_url="/contact",
        secondary_label="How we work", secondary_url="/#process",
        tags=[{"text": "Brand identity"}, {"text": "Product design"}, {"text": "Websites"}, {"text": "Motion"}],
        image=photo("SS7y9ZtOYvc", "Mirrored glass rings catching coloured light on black")),
    block("marquee", "tools", label="Tools", items=[{"text": t} for t in ["Figma", "Astro", "React", "TypeScript", "Blender", "After Effects", "Framer", "WebGL"]]),
    block("services", "services", eyebrow="Services", headline="Four ways to work with us",
        text="Fixed scopes, clear prices, one team from the first call to launch.", limit=4, link_label="Details", anchor_id="services"),
    block("about", "studio", eyebrow="The studio", headline="A small team, on purpose",
        body="We are designers and developers who sit at the same table. The person who draws your homepage is the person who builds it.\n\nWe take on a handful of projects at a time, so you always talk to the people doing the work.",
        image=photo("OVbeSXRk_9E", "A dark desk with a monitor, keyboard and a plant in low light"),
        stats=[
            {"value": "4", "label": "People in the studio"},
            {"value": "48", "suffix": "h", "label": "To a first reply"},
            {"value": "6", "suffix": "wk", "label": "A typical website"},
            {"value": "1", "label": "Team, brief to launch"},
        ], anchor_id="studio"),
    block("process", "process", eyebrow="Process", headline="From first call to launch",
        text="Four steps, the same on every project. You always know what happens this week.",
        steps=[
            {"title": "Discover", "text": "A workshop with your team to understand the business, the audience and what success looks like.", "meta": "Week 1"},
            {"title": "Define", "text": "We turn what we heard into a direction: structure, tone and a first visual route for you to react to.", "meta": "Week 2"},
            {"title": "Design and build", "text": "Design and code move together in weekly reviews. You see real pages early, not static pictures.", "meta": "Weeks 3 to 6"},
            {"title": "Launch and grow", "text": "We launch, measure and refine. Then you take the keys, and we stay a message away.", "meta": "Ongoing"},
        ], anchor_id="process"),
    block("work", "work", eyebrow="Work and notes", headline="Recent work", limit=3, link_label="All posts", anchor_id="work"),
    block("questions", "questions", eyebrow="Good to know", headline="Questions, answered",
        text="Anything else? Write to us; we reply within two working days.", anchor_id="questions"),
    block("contact", "contact", eyebrow="Start a project", headline="Tell us what you are building",
        text="A short call is the fastest way to see if we are a fit. No preparation needed: bring the idea, we bring the questions.",
        cta_label="Book a call", cta_url="mailto:hello@example.com?subject=Book%20a%20call",
        email="hello@example.com", address="Remote studio\nWorking with teams worldwide", hours="Monday to Thursday\n9am to 5pm",
        anchor_id="contact"),
]
contact = [
    block("page_hero", "hero", eyebrow="Contact", headline="Let's build something precise",
        text="Tell us about the project, the timing and the budget you have in mind. We reply within two working days."),
    block("contact", "contact", eyebrow="Book a call", headline="Twenty minutes, no slides",
        text="Pick a time that suits you, or write to us if you prefer. Either way you talk to the people who will do the work.",
        cta_label="Book a call", cta_url="mailto:hello@example.com?subject=Book%20a%20call",
        email="hello@example.com", address="Remote studio\nWorking with teams worldwide", hours="Monday to Thursday\n9am to 5pm",
        anchor_id="contact"),
    block("questions", "questions", eyebrow="Before you write", headline="Questions, answered", anchor_id="questions"),
]
faqs = [
    ("process", "What does working with you look like?",
     "Every project follows the same four steps: discover, define, design and build, launch. You get a weekly review and a shared board, so you always know what is happening and what we need from you."),
    ("timelines", "How long does a project take?",
     "A design sprint takes one week. A brand identity takes four to six weeks, a website six to ten. We agree on dates before we start and hold to them."),
    ("pricing", "How do you price your work?",
     "Most projects have a fixed price for a fixed scope, agreed up front. Ongoing product work is a monthly retainer you can pause or stop with a month's notice."),
    ("tools", "Which tools do you use?",
     "We design in Figma and build with modern web tools such as Astro and React. You own every file and every line of code at the end."),
]
pack = {
    "theme": {"motion": "none"},
    "tagline": "Brands, products and websites, designed and built by one small team.",
    "menus": [
        {"name": "primary", "label": "Primary", "items": [
            {"type": "custom", "label": "Services", "url": "/#services"},
            {"type": "custom", "label": "Process", "url": "/#process"},
            {"type": "custom", "label": "Studio", "url": "/#studio"},
            {"type": "custom", "label": "Contact", "url": "/contact"},
            {"type": "custom", "label": "Start a project", "url": "/contact", "cssClasses": "button"},
        ]},
        {"name": "footer_product", "label": "Services", "items": [
            {"type": "custom", "label": title, "url": f"/products/{slug}"} for slug, title, *_ in services
        ]},
        {"name": "footer_company", "label": "Studio", "items": [
            {"type": "custom", "label": "About", "url": "/#studio"},
            {"type": "custom", "label": "Process", "url": "/#process"},
            {"type": "custom", "label": "Contact", "url": "/contact"},
        ]},
        {"name": "footer_support", "label": "Help", "items": [
            {"type": "custom", "label": "Questions", "url": "/contact#questions"},
            {"type": "custom", "label": "Email us", "url": "mailto:hello@example.com"},
        ]},
    ],
    "pages": [
        {"id": "home", "data": {"title": "Home", "content": home}},
        {"id": "contact", "data": {"title": "Contact", "content": contact}},
    ],
    "collections": {
        "products": [{"id": slug, "data": {"title": title, "price": price, "summary": summary, "body": body(p1, p2)}} for slug, title, price, summary, p1, p2 in services],
        "faqs": [{"id": s, "data": {"title": q, "answer": a}} for s, q, a in faqs],
    },
}
json.dump(pack, open("src/designs/prism/pack.json", "w"), indent="\t", ensure_ascii=False)
print("pack.json:", len(home), "home sections,", len(contact), "contact sections,", len(services), "services")
