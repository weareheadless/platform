/**
 * Marketing preview fixture (platform #50). Customer wording lives only here.
 *
 * `production` is the 30 Dec 2026 operational state from the WAH design records: a grouped
 * newsletter choice, the failed weekly article, collected research and no strategy review.
 * `review` is the experimental director review from the agency prototype (decision 002):
 * a recorded analysis isolated for design review, not a live or trusted review.
 */
import type { MarketingData } from "../../src/components/owner-preview/Marketing";

export const marketingData: MarketingData = {
  "production": {
    "dateLine": "Wednesday · 30 December 2026",
    "scope": "Across the business",
    "decision": {
      "id": "newsletter-2026-12-28",
      "source": "Newsletter / 28 Dec",
      "headline": "Two newsletter drafts are ready. Choose one to keep.",
      "safety": "Neither has been sent. Sending happens separately in HubSpot.",
      "primary": {
        "label": "Compare drafts",
        "to": "marketing/drafts"
      },
      "question": "Which angle fits your readers?",
      "intro": "Two drafts, one decision. Review the actual drafts in HubSpot.",
      "options": [
        {
          "key": "A",
          "author": "Waye",
          "title": "Tulum’s 48% correction is not the number to buy on",
          "angle": "Prices, rents and neighborhood differences.",
          "effect": "Subscribers would be set as recipients of draft A. Draft B would be archived. Nothing would be sent."
        },
        {
          "key": "B",
          "author": "Tringulo",
          "title": "In Tulum, the discount is not the whole price",
          "angle": "Paused sites, irregular settlements and what to verify.",
          "effect": "Subscribers would be set as recipients of draft B. Draft A would be archived. Nothing would be sent."
        }
      ],
      "consequence": "Choosing changes both drafts. Sending remains a separate step in HubSpot.",
      "contextLink": {
        "label": "Review business context",
        "to": "settings"
      }
    },
    "failure": {
      "id": "weekly-article-2026-12-28",
      "source": "Work / Article",
      "headline": "Weekly article failed on 28 Dec.",
      "title": "Weekly market article.",
      "attempt": "28 Dec · Preparation failed",
      "cause": "Editorial could not produce the content. The summary gives no deeper cause.",
      "schedule": "Schedule active · next attempt 4 Jan, 07:30 Cancún · draft only",
      "scheduleState": "Active · Monday at 07:30 Cancún · draft only",
      "nextAttempt": "4 January · 07:30 Cancún",
      "guidance": "Draft only. Check for saved output before requesting another attempt.",
      "primary": {
        "label": "Inspect failed run",
        "to": "marketing/run"
      },
      "links": [
        {
          "label": "Review service settings",
          "to": "settings"
        },
        {
          "label": "Back to the brief",
          "to": "marketing"
        }
      ],
      "nextActor": null
    },
    "research": {
      "headline": "Market research collected 29 Dec · No strategy review connected.",
      "collected": "29 Dec",
      "collectionNote": "A market research collection is recorded on 29 Dec. These records don’t list which sources it holds.",
      "reviewState": "No strategy review is connected, so no assessment of this research can be shown here.",
      "reviewedNote": "The experimental review records no reference to these research items. Its evidence is listed with each specialist report.",
      "primary": {
        "label": "Inspect sources",
        "to": "marketing/research"
      },
      "items": [
        {
          "sourceDate": "27 Dec",
          "outlet": "Vallarta Daily",
          "headline": "Tulum tourism slowdown",
          "effect": "One news source. Its effect on buyer inquiries is unknown. No draft or decision is attributed to this headline.",
          "collection": null
        }
      ],
      "links": [
        {
          "label": "Review business notes",
          "to": "marketing/notes"
        },
        {
          "label": "Review state",
          "to": "marketing/strategy"
        }
      ],
      "reviewedLinks": [
        {
          "label": "Specialist reports in the experimental review",
          "to": "marketing/investigations"
        },
        {
          "label": "Review business notes",
          "to": "marketing/notes"
        }
      ]
    },
    "status": [
      {
        "label": "Owner decisions",
        "value": "1 choice",
        "note": "2 newsletter drafts",
        "to": "marketing/drafts"
      },
      {
        "label": "Analysis",
        "value": "No review connected",
        "note": "Research collected 29 Dec",
        "to": "marketing/investigations"
      },
      {
        "label": "Delivery",
        "value": "1 failed attempt",
        "note": "No strategy link recorded",
        "to": "marketing/delivery"
      },
      {
        "label": "Measured outcomes",
        "value": null,
        "note": "No accepted proposal recorded",
        "to": "marketing/results"
      }
    ],
    "search": {
      "title": "Riviera Maya property for sale.",
      "scope": "Open group · 7 pages",
      "board": {
        "open": 15,
        "ready": 5,
        "unit": "search tasks",
        "source": "Search planning board"
      },
      "firstTask": {
        "question": "Can buyers reach the pages?",
        "detail": "The first recorded task checks access through Google and internal links. Its queue position does not establish monthly priority."
      },
      "links": [
        {
          "label": "View website pages",
          "to": "website"
        },
        {
          "label": "Inspect search activity",
          "to": "analytics"
        }
      ]
    },
    "notes": {
      "title": "Business notes.",
      "scope": "Business-wide",
      "body": "Only business administrators can save notes. Team replies are disconnected. A note gives context and grants no approval.",
      "link": {
        "label": "Back to the brief",
        "to": "marketing"
      }
    },
    "work": [
      {
        "id": "weekly-article-2026-12-28",
        "kind": "attempt",
        "kindLabel": "Attempt · Weekly article",
        "title": "28 Dec · Preparation failed",
        "state": "Failed",
        "tone": "fail",
        "linked": "No linked marketing decision verified.",
        "to": "marketing/run"
      },
      {
        "id": "weekly-article-schedule",
        "kind": "schedule",
        "kindLabel": "Schedule · Weekly article",
        "title": "Next attempt 4 January · 07:30 Cancún",
        "state": "Active · draft only",
        "tone": "ok",
        "linked": "Recurring service. No review assignment recorded.",
        "to": "settings"
      },
      {
        "id": "newsletter-2026-12-28",
        "kind": "draft",
        "kindLabel": "Drafts · Newsletter",
        "title": "Two drafts, one choice",
        "state": "Awaiting your choice · unsent",
        "tone": "wait",
        "linked": "Sending happens separately in HubSpot.",
        "to": "marketing/drafts"
      },
      {
        "id": "site-release-19-41",
        "kind": "release",
        "kindLabel": "Release · Website",
        "title": "Live at 19:41 UTC",
        "state": "Released",
        "tone": "ok",
        "linked": "Released by the website’s build. No linked marketing assignment verified.",
        "to": "website"
      },
      {
        "id": "search-riviera-maya",
        "kind": "search",
        "kindLabel": "Search plan",
        "title": "Riviera Maya property for sale · 7 pages",
        "state": "15 open · 5 ready",
        "tone": "plain",
        "linked": "Board tasks are their own unit; queue position is not priority.",
        "to": "marketing/search"
      }
    ],
    "counts": [
      {
        "label": "Feed items",
        "value": 19,
        "unit": "need attention",
        "source": "Today feed"
      },
      {
        "label": "Content items",
        "value": 38,
        "unit": "await review",
        "source": "Content queue"
      },
      {
        "label": "Search tasks",
        "value": 15,
        "unit": "open · 5 ready",
        "source": "Search planning board"
      },
      {
        "label": "Verified deliveries",
        "value": null,
        "unit": "from a strategy",
        "source": "No review connected"
      }
    ],
    "reviewGap": {
      "state": "No strategy review connected",
      "lastKnown": null,
      "missing": "A current director review bound to this site, with specialist findings and proposals.",
      "nextStep": null,
      "profileWhere": {
        "label": "Business profile and customer story in Settings",
        "to": "settings"
      }
    },
    "measurementGap": "No accepted proposal or verified delivery is recorded here, so measurement can’t start from this view. Search and site traffic are in Analytics, without any claim about cause.",
    "resultsLinks": [
      {
        "label": "Search clicks and site visits in Analytics",
        "to": "analytics"
      },
      {
        "label": "Website messages are unavailable · check lead coverage",
        "to": "leads"
      },
      {
        "label": "Check sources",
        "to": "settings/connections"
      }
    ],
    "briefLinks": [
      {
        "label": "Everything on Today",
        "to": "today"
      },
      {
        "label": "Connection status",
        "to": "settings/connections"
      }
    ],
    "quiet": "Nothing needs you on 30 December 2026.",
    "assessmentGap": "No review is connected, so no specialist assessment can be shown. That doesn’t establish that none exists. Collected sources are not findings.",
    "proposalGap": "No review is connected, so no director proposals or questions can be shown here.",
    "deliveryNote": "No record links any of this work to a strategy decision. Each count below is a different unit."
  },
  "review": {
    "banner": "Experimental review · not live · no actions",
    "label": "Director’s strategy · Evidence through 30 Dec",
    "dated": "Director · 30 Dec 2026",
    "objective": "Bring in buyers who can act on a realistic total budget.",
    "rationale": "A buyer comparing two asking prices needs to see what cash each would take. That gives you a useful introduction where people already ask about moving. Hospital searches give us little reason to expect a purchase.",
    "reviewed": "I compared the accepted story, site, search examples, competing results, recorded work and last review. The under-$200K page was already rebuilt. No current team decisions or measured sales outcomes were supplied. Search examples cannot tell us who became a buyer.",
    "audience": "US and Canadian buyers weighing a Riviera Maya condo before paying a deposit.",
    "channels": [
      "English-language relocation communities",
      "Buyer guide",
      "Personal search"
    ],
    "offer": "A personal shortlist with costs and availability checked, followed by a free call.",
    "continuity": "Keep the existing price guide, land enquiries and personal search. Test one introduction before investing in a social series. Leave the rental page for tenants.",
    "measure": "Count new briefs with a ceiling, area and timing, then verified matches and calls held by source.",
    "measureTitle": "From buyer briefs to calls",
    "window": "Four weeks for referrals; review matches after six.",
    "path": [
      {
        "label": "Investigations",
        "value": "8 specialists",
        "note": "12 findings recorded",
        "to": "marketing/investigations"
      },
      {
        "label": "Opportunities",
        "value": "2 proposals",
        "note": "1 needs verification",
        "to": "marketing/opportunities"
      },
      {
        "label": "Delivery",
        "value": "None recorded",
        "note": "No approval recorded",
        "to": "marketing/delivery"
      },
      {
        "label": "Results",
        "value": "Not measured",
        "note": "Measurement plan only",
        "to": "marketing/results"
      }
    ],
    "trailTitle": "The evidence behind the relocation idea",
    "trail": [
      {
        "label": "01 / Competitor research",
        "text": "A Riviera Maya ownership FAQ query has a specialized real-estate guide at position 2, a second real-estate site at 5 and a Facebook post at 7.",
        "to": "marketing/investigations/competitor-research",
        "link": "Inspect the research"
      },
      {
        "label": "02 / Director’s reasoning",
        "text": "A buyer abroad can miss closing costs or recurring fees. A worked example gives them a reason to bring you their own figures.",
        "to": "marketing/strategy",
        "link": "Read the strategy"
      }
    ],
    "featured": "relocation-cost-example",
    "featuredLabel": "03 / Proposed test · No start recorded",
    "aside": {
      "label": "Analytics / Why traffic alone fell short",
      "title": "Hospital searches",
      "text": "A non-property guide is attracting measurable search exposure and may be a useful discovery route, but the supplied records do not show that readers continue into property enquiries.",
      "to": "marketing/investigations/analytics",
      "link": "Inspect the analysis"
    },
    "specialistsNote": "Open a report to see the observations, implications and limits. Source overlap alone does not imply agreement.",
    "specialists": [
      {
        "id": "competitor-research",
        "role": "Competitor research",
        "glyph": "M3 20V11H7V20ZM10 20V5H14V20ZM17 20V8H21V20Z",
        "sourceRefs": 6,
        "assessment": "The stored organic observations provide a useful but narrow competitive snapshot across Riviera Maya ownership, foreign-buyer research and Tulum listings. A few rows show conventional real-estate competitors and other results include social/video platforms. The capture is not a complete SERP history, and positions alone do not show traffic, lead quality, or whether the listed firms serve the same buyer and inventory.",
        "findings": [
          {
            "observation": "For Tulum property-for-sale searches, several direct property/listing sites occupy early captured positions: mycasa.mx at 2, tulumrealestate.org at 5 and tulumlandandproperty.com at 6. The foreign-buyer land query also surfaces informational real-estate content and a video result.",
            "implication": "The business is likely competing both with listing inventory sites and with educational pages that answer cross-border purchase questions; those are different ways to earn a prospective buyer's attention.",
            "uncertainty": "These are isolated captured queries and ranks. They do not show persistent visibility, specific geography/device conditions, or whether Susi's pages overlap in intent and inventory.",
            "refs": 3,
            "evidence": "Search results",
            "sharedWith": []
          },
          {
            "observation": "A Riviera Maya ownership FAQ query has a specialized real-estate guide at position 2, a second real-estate site at 5 and a Facebook post at 7.",
            "implication": "Buyer education on ownership and fideicomiso is already represented by both specialist publishers and community/social content, making trust and practical completeness plausible differentiators rather than simply having another general listing page.",
            "uncertainty": "The captured result labels do not reveal content quality, legal accuracy, click share or whether the observed results persist.",
            "refs": 3,
            "evidence": "Search results",
            "sharedWith": [
              "relocation-cost-example"
            ]
          }
        ]
      },
      {
        "id": "market-research",
        "role": "Market research",
        "glyph": "M2 12H22M12 2C5 9 5 15 12 22C19 15 19 9 12 2M12 2A10 10 0 1 0 12 22A10 10 0 1 0 12 2",
        "sourceRefs": 7,
        "assessment": "Susi MacDonald's site serves international property buyers looking across the Riviera Maya. This is a strong buyer-market fit for decision support around total cost, legal process and rental reality. The frozen source includes large search and research histories; it does not make the current query sample a clean demand estimate, and the market evidence should not be converted into promises about yields or legal outcomes.",
        "findings": [
          {
            "observation": "Captured searches include persistent interest in hospitals and local services, property in Playa del Carmen and Puerto Aventuras, and beachfront homes under $100,000. The site has pages for multiple destinations and buyer intents, but the low-budget beachfront query conflicts with the price realities acknowledged in the captured brief and should not be treated as a product that exists.",
            "implication": "Help buyers turn broad aspirations into feasible, costed searches: state what is available at a budget, distinguish beachfront from nearby, and surface closing costs, fees, permits and rental restrictions before an offer. This is an opportunity to serve and qualify international demand rather than repeat an unrealistic headline.",
            "uncertainty": "Query capture shows searches, not verified buyer budgets, purchasable inventory, conversion, or a representative market price. Available page material cannot establish a specific property's title, permits, earnings or legal safety.",
            "refs": 5,
            "evidence": "Search records, Website pages",
            "sharedWith": [
              "relocation-cost-example"
            ]
          },
          {
            "observation": "The site frames a personal search around asking price, availability, estimated closing costs and ongoing fees, and describes pre-deposit checks of permits, developer history and realistic rent. That is a distinct service proposition in a market where a listing's headline price does not represent its full ownership cost.",
            "implication": "Make the pre-deposit check and costed shortlist the central buyer-market offer, with a clear explanation of what is checked, what requires a licensed legal professional, and what remains uncertain. The buying process itself can differentiate the service more credibly than a generalized investment-return claim.",
            "uncertainty": "These are statements in captured site copy, not an independent audit of service delivery or proof that the checks predict a safe transaction. Rental estimates remain sensitive to occupancy, costs and property rules.",
            "refs": 3,
            "evidence": "Website pages",
            "sharedWith": [
              "relocation-cost-example"
            ]
          }
        ]
      },
      {
        "id": "analytics",
        "role": "Analytics",
        "glyph": "M2 13H7L10 4L14 20L17 13H22",
        "sourceRefs": 3,
        "assessment": "This site has broad history (58 GA4 snapshots, 15,019 current and 42,838 earlier search rows, and 1,635 current page records). A particularly visible informational query cluster concerns hospitals, while the site itself serves international property buyers. These are separate intents; search visibility should not be read as real-estate lead demand. Extensive counts can include repeated daily observations, so they are not unique-query counts.",
        "findings": [
          {
            "observation": "The observed query ‘hospital near me’ repeatedly sends impressions to a long-form hospitals-in-Cancún-and-Riviera-Maya guide; the current examples show positions around the first page and zero clicks.",
            "implication": "A non-property guide is attracting measurable search exposure and may be a useful discovery route, but the supplied records do not show that readers continue into property enquiries.",
            "uncertainty": "The citations represent a few daily rows, not a deduplicated time-series or user journey. Search data alone cannot establish the page's contribution to brokerage revenue.",
            "refs": 3,
            "evidence": "Search records, Website pages",
            "sharedWith": [
              "relocation-cost-example"
            ]
          }
        ]
      },
      {
        "id": "seo-ai-search",
        "role": "SEO & AI search",
        "glyph": "M16 16L22 22M10 2A8 8 0 1 0 10 18A8 8 0 1 0 10 2",
        "sourceRefs": 1,
        "assessment": "The snapshot contains 15,019 current and 42,838 earlier search rows. The visible sample mixes non-property intent (notably “hospital near me”) with property searches; repeated rows and date/device/country segmentation must not be treated as distinct demand.",
        "findings": [
          {
            "observation": "A current “hospital near me” row has 40 impressions, zero clicks and average position 8.8; a current “tulum real estate” row has 15 impressions and average position 52.8.",
            "implication": "Search visibility is materially different across these query examples, but the high-volume non-property query should not be conflated with property acquisition intent.",
            "uncertainty": "These are individual query/page/device/country records, not deduplicated query totals. The full set and exact tenant/business context should be consulted before interpreting the hospital query as relevant.",
            "refs": 1,
            "evidence": "Search records",
            "sharedWith": []
          }
        ]
      },
      {
        "id": "website-experience",
        "role": "Website experience",
        "glyph": "M2 4H22V20H2ZM2 9H22M6 6.5H7",
        "sourceRefs": 3,
        "assessment": "Coverage: sampled homepage, about, contact and bilingual about pages from a 1,635-page crawl. Large portions of the property and journal inventory were not reviewed, so findings focus on top-level customer journey and trust cues.",
        "findings": [
          {
            "observation": "The homepage speaks directly to US/Canadian buyers, offers a personal search across eight towns, shows neighborhood listings, and foregrounds deposit risk and a registry check. It describes checking permits, developer track records, rents, availability and costs before a deposit.",
            "implication": "This is an advisor-led risk-reduction and property-discovery service; the promise is personal diligence, not simply a listing directory. The site can help buyers move from broad browsing to a tailored search.",
            "uncertainty": "The crawl records claims and visible interface, not whether registry checks are comprehensive, current, or actually completed for each client.",
            "refs": 1,
            "evidence": "Website pages",
            "sharedWith": [
              "relocation-cost-example"
            ]
          },
          {
            "observation": "The contact page collects intent (buy/sell/invest/rent/explore), rough budget, preferred contact data and a question, and offers WhatsApp, email and a no-obligation call. The about page supplies licensing, languages, local tenure and professional-network context.",
            "implication": "The conversion path is structured qualification plus direct human consultation, with credibility aimed at cross-border buyers navigating an unfamiliar market.",
            "uncertainty": "No lead response, appointment, conversion, or form-validation evidence is present in the inspected pages.",
            "refs": 2,
            "evidence": "Website pages",
            "sharedWith": []
          }
        ]
      },
      {
        "id": "brand-messaging",
        "role": "Brand & messaging",
        "glyph": "M12 2L15 9L22 12L15 15L12 22L9 15L2 12L9 9Z",
        "sourceRefs": 2,
        "assessment": "Strong owner-confirmed story and unusually specific proof. The central customer is an international buyer who wants to avoid a financially or legally costly surprise before deposit; secondary motives include rental realism and total-budget fit. Evidence reviewed includes the confirmed brand script and public homepage metadata, not independently verified transactions.",
        "findings": [
          {
            "observation": "The owner-confirmed one-liner positions Susi around straight answers on total cost, rental reality and legal risk, delivered through a costed search and pre-deposit checks. The script explicitly names the villain as hidden total cost, sales projections and unverified permits.",
            "implication": "The SB7 guide is the advisor who understands cross-border uncertainty and offers a clear plan before the buyer commits: send budget/areas, receive costed shortlist, review it on a free call, then check permits and independent legal review before deposit. The transformation is from anxious guessing to a considered, evidence-aware offer.",
            "uncertainty": "The specific checks and service process are owner statements, not an audit of completed cases. Avoid implying that Susi herself provides legal advice; the script assigns title, fideicomiso and contract review to an independent lawyer and notary.",
            "refs": 2,
            "evidence": "Website pages",
            "sharedWith": [
              "relocation-cost-example"
            ]
          }
        ]
      },
      {
        "id": "copywriting",
        "role": "Copywriting",
        "glyph": "M3 21L4 16L17 3L21 7L8 20ZM14 6L18 10",
        "sourceRefs": 2,
        "assessment": "Representative homepage and about-page review only; this unusually large frozen crawl is not exhaustively evaluated. Commercial direction is plausible but actual lead quality and page-level conversion evidence are unavailable.",
        "findings": [
          {
            "observation": "The homepage positions Susi MacDonald in Riviera Maya real estate and the about page makes the individual advisor a visible part of the offer.",
            "implication": "Copywriting can make personal guidance more concrete by explaining who is helped, which buying/selling decision is made easier, and what happens after first contact; this can strengthen trust before a high-consideration inquiry.",
            "uncertainty": "The sample does not establish the strongest customer segment, transaction outcomes, or proof available; do not invent credentials, results or guarantees.",
            "refs": 2,
            "evidence": "Website pages",
            "sharedWith": [
              "relocation-cost-example"
            ]
          }
        ]
      },
      {
        "id": "social-media",
        "role": "Social media",
        "glyph": "M3 4H21V17H10L4 21V17H3ZM7 9H17M7 13H12",
        "sourceRefs": 2,
        "assessment": "This is a high-trust, high-consideration personal real-estate service with several concrete enquiry paths. Social is best treated as a confidence-building and lead-qualification layer, not as a substitute for property search or professional due diligence. No social account, audience, or attributed lead data is in the frozen set.",
        "findings": [
          {
            "observation": "The home page explicitly serves international buyers and presents a broad buying, renting and journal journey; the owner-confirmed audience includes US and Canadian buyers, expats and investors.",
            "implication": "Build bilingual, people-led explainers around the buying journey (costs, process, town comparisons and how to start a search), each with a low-friction call to book a free call or send a property brief. A recognizable advisor voice can make a distant transaction feel approachable.",
            "uncertainty": "The home page and audience brief do not reveal preferred platforms, language mix by audience, reach, or whether social leads become qualified clients.",
            "refs": 1,
            "evidence": "Website pages",
            "sharedWith": [
              "relocation-cost-example"
            ]
          },
          {
            "observation": "A research finding reports that the sampled rentals page is tenant-oriented while the stated audience includes investors, leaving rental-investment questions unresolved.",
            "implication": "Social can test investor-facing rental-cost and management explainers, clearly separating gross rent from net-yield uncertainty, and route interested viewers to a dedicated investor conversation rather than implying a guaranteed return.",
            "uncertainty": "The finding is based on sampled pages and destination-guide evidence; it does not establish that social is the right channel or that the claimed content gap converts.",
            "refs": 1,
            "evidence": "findings",
            "sharedWith": []
          }
        ]
      }
    ],
    "proposals": [
      {
        "id": "relocation-cost-example",
        "number": "01",
        "state": "Proposed",
        "approval": "No approval recorded",
        "title": "Show a relocation group what two similar condo prices leave out",
        "observation": "Your homepage offers cost checks. In the captured Riviera Maya ownership results, a Facebook discussion appeared alongside property guides.",
        "case": "A buyer abroad can miss closing costs or recurring fees. A worked example gives them a reason to bring you their own figures.",
        "rationale": "Give one relocation group a practical comparison before committing to regular posts.",
        "disposition": "Change",
        "evidence": {
          "count": 2,
          "kinds": "Site page · Search result",
          "specialists": [
            "competitor-research",
            "market-research",
            "analytics",
            "website-experience",
            "brand-messaging",
            "copywriting",
            "social-media"
          ]
        },
        "change": "Our writer would prepare one English comparison of two illustrative condos, separating cash at closing from monthly costs. With moderator permission, our community lead would share it in one relocation group and link to your personal search.",
        "ownerRole": "Before sharing, check the assumptions and how many new searches you can take. No client details needed.",
        "uncertainty": "One search result says little about group reach. Label estimates clearly and leave legal conclusions to independent counsel.",
        "measure": "Repeat if a new group referral produces a costed match and a call worth your time. Record the source when the buyer enquires.",
        "hold": null,
        "delivery": "No approval, assigned job or verified delivery recorded.",
        "measurement": "No verified delivery recorded, so the review window hasn’t started."
      },
      {
        "id": "inland-100k-ceiling",
        "number": "02",
        "state": "Needs verification",
        "approval": "No approval recorded",
        "title": "Keep the $100,000 ceiling when readers choose inland condos",
        "observation": "The beachfront guide describes inland alternatives. Your under-$200K collection has a maximum price box and says it filters by starting price.",
        "case": "Readers willing to move inland could browse within their asking-price limit. Those with a fixed total still need your help with costs.",
        "rationale": "Keep the previous browsing test conditional on a genuine choice at that price.",
        "disposition": "Continue",
        "evidence": {
          "count": 2,
          "kinds": "Site page · Site page",
          "specialists": []
        },
        "change": "Our web team would check the link first. If it drops the limit and units exist, test a clearly labelled inland option capped at $100,000 starting price beside the personal search. Keep the land and wider choices.",
        "ownerRole": "Confirm available units before testing and flag when the last qualifying one goes.",
        "uncertainty": "The saved page cannot show the live filter state. Skip if it already works or results would be empty.",
        "measure": "Keep it if more guide visits lead to verified budget matches without losing direct shortlist requests.",
        "hold": {
          "condition": "Which inland condos, if any, have units currently available at or below US$100,000 before costs?",
          "reason": "An advertised starting price alone could send readers to unavailable units.",
          "delivered": "Recorded in the review. Not delivered to you as a question."
        },
        "delivery": "No approval, assigned job or verified delivery recorded.",
        "measurement": "No verified delivery recorded, so the review window hasn’t started."
      }
    ],
    "deliveryTitle": "No delivery is recorded for either proposal.",
    "deliveryText": "This review records no approval, assigned job or verified delivery for either idea.",
    "separateActivity": {
      "title": "Separate business activity · 28 Dec",
      "text": "The weekly article attempt failed. No evidence links that job to either proposal.",
      "to": "marketing/run"
    },
    "footer": "Private design prototype · Recorded experimental analysis · Source categories and counts only · No messages, approvals or publication."
  }
};
