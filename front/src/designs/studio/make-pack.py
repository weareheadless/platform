#!/usr/bin/env python3
"""Writes pack.json for the Studio design (run from site/: python3 src/designs/studio/make-pack.py).

The starter is the English copy of weareheadless.com, verbatim, from `content.en.json` (extracted
from the source site's `src/content/studio.ts`). The design's fixed chrome — the reel's eight
example sites, the section numbers — is mapped here.
"""
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
en = json.load(open(os.path.join(HERE, "content.en.json"), encoding="utf-8"))


def block(t, key, **fields):
    return {"_type": f"studio_{t}", "_version": 1, "_key": key, **fields}


def join(items):
    """A list inside a repeater row is a text field with one item per line."""
    return "\n".join(str(item) for item in items)


# The reel's example work, from the source site's StudioReel.tsx SLIDES.
REEL = [
    ("susi", "Susi MacDonald", "susimacdonald.com", "https://susimacdonald.com", "Riviera Maya real estate"),
    ("casamigo", "Casamigo", "casamigo.net", "https://casamigo.net", "Market intelligence"),
    ("inmersion", "Immersion Freediving", "inmersionfreediving.com", "https://inmersionfreediving.com", "Freediving school"),
    ("astridrincon", "Astrid Rincón", "astridrincon.com", "https://astridrincon.com", "Hair studio"),
    ("atelier", "Atelier de l'harmonie", "atelier-harmonie.com", "https://atelier-harmonie.com", "Artisan upholstery"),
    ("oceanicvibes", "Oceanic Vibes", "oceanicvibes.com", "https://oceanicvibes.com", "Freediving coaching"),
    ("alaguillotine", "À La Guillotine", "alaguillotine.com", "https://alaguillotine.com", "Satirical art installation"),
    ("superincompetence", "Superincompetence", "superincompetence.com", "https://superincompetence.com", "Adversarial assistant"),
]

hero = en["hero"]
services = en["services"]
migration = en["migration"]
engine = en["engine"]
queue = en["queue"]
live = en["live"]
offers = en["offers"]
programme = offers["programme"]
full = offers["full"]
addons = offers["addons"]
care = offers["care"]
process = en["process"]
contact = en["contact"]
page = en["enginePage"]

home = [
    block(
        "hero", "hero",
        eyebrow=hero["eyebrow"], title_a=hero["titleA"], title_b=hero["titleB"], title_c=hero["titleC"],
        lede=hero["lede"], cta=hero["cta"], cta_url="#contact", cta2=hero["cta2"], cta2_url="#offers",
        reel_label=hero["reel"]["label"], reel_live=hero["reel"]["live"], reel_browse=hero["reel"]["browse"],
        reel_next=hero["reel"]["next"], reel_pause=hero["reel"]["pause"], reel_play=hero["reel"]["play"],
        reel_endpoint="https://api.helloada.app/v1/public/portfolio",
        reel_slides=[
            {"key": key, "name": name, "domain": domain, "url": url, "note": note}
            for key, name, domain, url, note in REEL
        ],
        anchor_id="top",
    ),
    block("strip", "strip", items=[{"text": item} for item in en["strip"]]),
    block(
        "services", "services", number="01", eyebrow=services["eyebrow"],
        title_a=services["titleA"], title_b=services["titleB"], lede=services["lede"],
        items=[
            {"n": s["n"], "icon": s["icon"], "tag": s["tag"], "title": s["title"], "body": s["body"], "chips": join(s["items"])}
            for s in services["items"]
        ],
        anchor_id="services",
    ),
    block(
        "migration", "migration", number="02", eyebrow=migration["eyebrow"],
        title_a=migration["titleA"], title_b=migration["titleB"], lede=migration["lede"],
        lanes=[
            {"icon": lane["icon"], "tag": lane["tag"], "title": lane["title"], "body": lane["body"], "keeps": join(lane["keeps"])}
            for lane in migration["lanes"]
        ],
        compare_before=migration["compare"]["before"], compare_after=migration["compare"]["after"],
        compare_rows=[{"label": r["label"], "before": r["before"], "after": r["after"]} for r in migration["compare"]["rows"]],
        note=migration["note"], anchor_id="migrations",
    ),
    block(
        "engine", "engine", number="03", eyebrow=engine["eyebrow"],
        title_a=engine["titleA"], title_b=engine["titleB"], lede=engine["lede"],
        steps=[{"n": s["n"], "icon": s["icon"], "title": s["title"], "body": s["body"]} for s in engine["steps"]],
        source=engine["source"],
        method_title=engine["method"]["title"], method_note=engine["method"]["note"],
        method_steps=[{"n": s["n"], "title": s["title"], "body": s["body"]} for s in engine["method"]["steps"]],
        queue_eyebrow=queue["eyebrow"], queue_title_a=queue["titleA"], queue_title_b=queue["titleB"],
        queue_body=queue["body"], queue_note=queue["note"], queue_kicker=queue["kicker"],
        queue_proposal=queue["proposal"], queue_why=queue["why"], queue_evidence=join(queue["evidence"]),
        queue_approve=queue["approve"], queue_decline=queue["decline"], queue_approved=queue["approved"],
        queue_approved_note=queue["approvedNote"], queue_declined=queue["declined"],
        queue_declined_note=queue["declinedNote"], queue_pipeline=join(queue["pipeline"]), queue_replay=queue["replay"],
        anchor_id="engine",
    ),
    block(
        "live", "live", number="04", eyebrow=live["eyebrow"],
        title_a=live["titleA"], title_b=live["titleB"], lede=live["lede"], note=live["note"],
        endpoint="https://api.helloada.app/v1/public/portfolio",
        label_sites=live["labels"]["sites"], label_health=live["labels"]["health"], label_speed=live["labels"]["speed"],
        label_growth=live["labels"]["growth"], label_fixes=live["labels"]["fixes"], label_fixes_note=live["labels"]["fixesNote"],
        label_growth_window=live["labels"]["growthWindow"], label_since_launch=live["labels"]["sinceLaunch"],
        label_updated=live["labels"]["updated"], label_daily=live["labels"]["daily"], label_live=live["labels"]["live"],
        label_new_site=live["labels"]["newSite"], label_first_window=live["labels"]["firstWindow"],
        label_no_growth=live["labels"]["noGrowth"], label_see_plans=live["labels"]["seePlans"],
        label_percent_only=live["labels"]["percentOnly"], anchor_id="live",
    ),
    block(
        "offers", "offers", number="05", eyebrow=offers["eyebrow"],
        title_a=offers["titleA"], title_b=offers["titleB"], lede=offers["lede"],
        programme_kicker=programme["kicker"], programme_name=programme["name"], programme_price=programme["price"],
        programme_currency=programme["currency"], programme_period=programme["period"], programme_headline=programme["headline"],
        programme_body=programme["body"], programme_items=join(programme["items"]), programme_cta=programme["cta"],
        programme_slash_label=programme["slash"]["label"], programme_slash_value=programme["slash"]["value"],
        programme_facts=[{"label": f["label"], "value": f["value"]} for f in programme["facts"]],
        items=[
            {"name": o["name"], "price": o["price"], "currency": o["currency"], "period": o["period"], "summary": o["summary"], "items": join(o["items"])}
            for o in offers["items"]
        ],
        full_badge=full["badge"], full_name=full["name"], full_price=full["price"], full_currency=full["currency"],
        full_period=full["period"], full_summary=full["summary"], full_items=join(full["items"]),
        addons_title=addons["title"], addons_note=addons["note"],
        addon_rows=[{"name": a["name"], "price": a["price"], "currency": a["currency"], "period": a["period"], "summary": a["summary"]} for a in addons["rows"]],
        care_name=care["name"], care_price=care["price"], care_currency=care["currency"], care_period=care["period"], care_summary=care["summary"],
        note=offers["note"], anchor_id="offers",
    ),
    block(
        "process", "process", number="06", eyebrow=process["eyebrow"],
        title_a=process["titleA"], title_b=process["titleB"],
        steps=[{"n": s["n"], "title": s["title"], "body": s["body"]} for s in process["steps"]],
        invoice=process["invoice"], anchor_id="process",
    ),
    block(
        "contact", "contact", eyebrow=contact["eyebrow"], title_a=contact["titleA"], title_b=contact["titleB"],
        lede=contact["lede"], email=contact["cta"], subject=contact["ctaSubject"], note=contact["note"], anchor_id="contact",
    ),
]

engine_page = [
    block(
        "engine_hero", "hero", eyebrow=page["eyebrow"], title_a=page["titleA"], title_b=page["titleB"],
        lede=page["lede"], note=page["note"], nav_on_this_page=page["nav"]["onThisPage"], nav_back=page["nav"]["back"],
        sections=[{"id": s["id"], "label": s["label"]} for s in page["sections"]], anchor_id="top",
    ),
    block(
        "engine_chain", "chain", eyebrow=page["chain"]["eyebrow"], title_a=page["chain"]["titleA"], title_b=page["chain"]["titleB"],
        lede=page["chain"]["lede"], steps=[{"n": s["n"], "title": s["title"], "body": s["body"]} for s in page["chain"]["steps"]],
        anchor_id="chain",
    ),
    block(
        "engine_evidence", "evidence", eyebrow=page["evidence"]["eyebrow"], title_a=page["evidence"]["titleA"],
        title_b=page["evidence"]["titleB"], lede=page["evidence"]["lede"],
        legs=[{"tag": l["tag"], "title": l["title"], "body": l["body"], "items": join(l["items"])} for l in page["evidence"]["legs"]],
        missing_title=page["evidence"]["missing"]["title"], missing_body=page["evidence"]["missing"]["body"],
        honesty_title=page["evidence"]["honesty"]["title"], honesty_body=page["evidence"]["honesty"]["body"],
        anchor_id="evidence",
    ),
    block(
        "engine_detectors", "detectors", eyebrow=page["detectors"]["eyebrow"], title_a=page["detectors"]["titleA"],
        title_b=page["detectors"]["titleB"], lede=page["detectors"]["lede"],
        column_code=page["detectors"]["columns"]["code"], column_name=page["detectors"]["columns"]["name"],
        column_fires=page["detectors"]["columns"]["fires"], column_play=page["detectors"]["columns"]["play"],
        footnote=page["detectors"]["footnote"], anchor_id="detectors",
    ),
    block(
        "engine_score", "score", eyebrow=page["score"]["eyebrow"], title_a=page["score"]["titleA"],
        title_b=page["score"]["titleB"], lede=page["score"]["lede"], formula=page["score"]["formula"],
        formula_note=page["score"]["formulaNote"],
        terms=[{"label": t["label"], "body": t["body"]} for t in page["score"]["terms"]],
        ceilings_title=page["score"]["ceilings"]["title"], ceilings_items=join(page["score"]["ceilings"]["items"]),
        anchor_id="score",
    ),
    block(
        "engine_worked", "worked", eyebrow=page["worked"]["eyebrow"], title_a=page["worked"]["titleA"],
        title_b=page["worked"]["titleB"], lede=page["worked"]["lede"], input_title=page["worked"]["inputTitle"],
        step_title=page["worked"]["stepTitle"], result_title=page["worked"]["resultTitle"], anchor_id="worked",
    ),
    block(
        "engine_honest", "honest", eyebrow=page["honest"]["eyebrow"], title_a=page["honest"]["titleA"],
        title_b=page["honest"]["titleB"], lede=page["honest"]["lede"],
        items=[{"title": i["title"], "body": i["body"]} for i in page["honest"]["items"]], anchor_id="honest",
    ),
    block(
        "engine_roadmap", "roadmap", eyebrow=page["roadmap"]["eyebrow"], title_a=page["roadmap"]["titleA"],
        title_b=page["roadmap"]["titleB"], lede=page["roadmap"]["lede"], lead=page["roadmap"]["lead"],
        lead_body=page["roadmap"]["leadBody"], column_capability=page["roadmap"]["columns"]["capability"],
        column_adds=page["roadmap"]["columns"]["adds"], column_from=page["roadmap"]["columns"]["from"],
        rows=[{"capability": r["capability"], "adds": r["adds"], "from": r["from"]} for r in page["roadmap"]["rows"]],
        parked_title=page["roadmap"]["parkedTitle"], parked_body=page["roadmap"]["parkedBody"],
        closing=page["roadmap"]["closing"], anchor_id="roadmap",
    ),
    block(
        "engine_cta", "cta", eyebrow=page["cta"]["eyebrow"], title=page["cta"]["title"],
        body=page["cta"]["body"], button=page["cta"]["button"],
    ),
]

pack = {
    "theme": {"motion": "none", "wordmark": "weare*headless*.com"},
    "tagline": en["footer"]["tagline"],
    "menus": [
        {"name": "primary", "label": "Primary", "items": [
            {"type": "custom", "label": en["nav"]["services"], "url": "/#services"},
            {"type": "custom", "label": en["nav"]["migrations"], "url": "/#migrations"},
            {"type": "custom", "label": en["nav"]["engine"], "url": "/engine"},
            {"type": "custom", "label": en["nav"]["offers"], "url": "/#offers"},
            {"type": "custom", "label": en["nav"]["process"], "url": "/#process"},
            {"type": "custom", "label": en["nav"]["cta"], "url": "/#contact", "cssClasses": "button"},
        ]},
        {"name": "footer_product", "label": "Services", "items": []},
        {"name": "footer_company", "label": "Studio", "items": []},
        {"name": "footer_support", "label": "Help", "items": []},
    ],
    "pages": [
        {"id": "home", "data": {"title": "Home", "content": home}},
        {"id": "engine", "data": {"title": "How the engine finds an opportunity", "content": engine_page}},
    ],
    "collections": {},
}

json.dump(pack, open(os.path.join(HERE, "pack.json"), "w"), indent="\t", ensure_ascii=False)
print("pack.json:", len(home), "home sections,", len(engine_page), "engine sections")
