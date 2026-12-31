/**
 * Fixture for the owner-preview spaces (Leads, Website, Analytics, Settings).
 *
 * Customer content lives here only. Totals, coverage, states and page records follow the
 * 30 December 2026 observation used by the WAH design (172 clicks / 15,304 impressions for
 * 3–30 Dec, clicks −27.1 % against the previous 28 days, site activity only 23–29 Dec, website
 * messages unreadable, 70 sessions on the buyer guide). Daily values are spread from those totals
 * for drawing only and are flagged `illustrative`: only the 28-day clicks, impressions and sessions
 * totals and the 28-day clicks comparison are recorded. Notification rows are flagged as samples.
 * Photography is the site's own, embedded in WAH.html.
 */
import type { SpacesData } from "../../src/components/owner-preview/Spaces";

const image = (name: string) => new URL(`./${name}`, import.meta.url).href;

const DAYS = 180;
const END = Date.UTC(2026, 11, 30);
const dates = Array.from({ length: DAYS }, (_, index) => new Date(END - (DAYS - 1 - index) * 86_400_000).toISOString().slice(0, 10));
const at = (iso: string) => dates.indexOf(iso);

/** Spreads an integer total over [from, to] with a calm weekly shape (largest remainder). */
function spread(series: (number | null)[], from: string, to: string, total: number, phase = 0) {
  const start = at(from);
  const end = at(to);
  const weights: number[] = [];
  for (let index = start; index <= end; index += 1) {
    const day = new Date(`${dates[index]}T00:00:00Z`).getUTCDay();
    const noise = (Math.sin((index + 1) * 12.9898 + phase * 78.233) * 43_758.5453) % 1;
    weights.push(1 + 0.45 * Math.abs(noise) - 0.2 + (day === 0 || day === 6 ? -0.18 : 0.06));
  }
  const sum = weights.reduce((a, b) => a + b, 0);
  const raw = weights.map((weight) => (weight / sum) * total);
  const floors = raw.map(Math.floor);
  let rest = total - floors.reduce((a, b) => a + b, 0);
  raw
    .map((value, index) => ({ index, frac: value - Math.floor(value) }))
    .sort((a, b) => b.frac - a.frac)
    .forEach(({ index }) => {
      if (rest > 0) {
        floors[index] = (floors[index] ?? 0) + 1;
        rest -= 1;
      }
    });
  floors.forEach((value, offset) => {
    series[start + offset] = value;
  });
}

const empty = () => Array.from({ length: DAYS }, () => null as number | null);
const clicks = empty();
const impressions = empty();
const sessions = empty();
const views = empty();
spread(clicks, "2026-11-05", "2026-12-02", 236, 1);
spread(clicks, "2026-12-03", "2026-12-30", 172, 3);
spread(impressions, "2026-11-05", "2026-12-02", 15_982, 2);
spread(impressions, "2026-12-03", "2026-12-30", 15_304, 4);
spread(sessions, "2026-12-23", "2026-12-29", 2_027, 5);
spread(views, "2026-12-23", "2026-12-29", 3_318, 6);

const GUIDE = "guide-beachfront-100k";

export const spacesData: SpacesData = {
  business: { name: "Susi MacDonald", domain: "susimacdonald.com" },
  asOf: "30 December 2026",
  provenance: "Design preview · Selected records from 30 December 2026 · Rows marked Illustrative are samples · No live actions",
  viewer: { role: "administrator" },
  connections: [
    {
      id: "website-messages",
      name: "Website messages",
      state: "unavailable",
      coverage: null,
      lastSync: null,
      summary: "Message text can’t be read from the website.",
      detail: "The platform cannot read form submissions from the site, so inquiries, their text and the page they came from are unknown here. Email notifications still arrive in the receiving mailbox.",
      feeds: ["leads", "analytics"],
      recovery: { label: "Reconnect website messages", requires: "administrator", effect: "Grants the platform read access to form submissions so Leads can show message text and, when recorded, the originating page." },
      events: [
        { at: "30 Dec, 06:00 UTC", text: "Read refused by the site. Only notification records available." },
        { at: "29 Dec, 06:00 UTC", text: "Read refused by the site." },
      ],
    },
    {
      id: "notifications",
      name: "Email notifications",
      state: "available",
      coverage: "Since 1 Dec",
      lastSync: "30 Dec, 07:12 UTC",
      summary: "Records that a notification email was sent, queued or failed.",
      detail: "Each record says a form was submitted and whether its notification email left. It does not include the message or prove the email was received.",
      feeds: ["leads"],
      recovery: null,
      events: [{ at: "21 Dec, 18:03 UTC", text: "One notification failed to send." }],
    },
    {
      id: "google-search",
      name: "Google Search",
      state: "available",
      coverage: "5 Nov – 30 Dec",
      lastSync: "30 Dec, 06:10 UTC",
      summary: "Clicks, impressions, queries and pages.",
      detail: "Search Console data is available for every day since 5 November, so 7- and 28-day comparisons are complete. The 90-day window is not.",
      feeds: ["analytics", "marketing"],
      recovery: null,
      events: [{ at: "30 Dec, 06:10 UTC", text: "Synced through 30 Dec." }],
    },
    {
      id: "google-analytics",
      name: "Google Analytics",
      state: "partial",
      coverage: "23–29 Dec",
      lastSync: "30 Dec, 06:12 UTC",
      summary: "Site activity recorded for 7 days only.",
      detail: "On-site sessions and page views exist only for 23–29 December. Any 28-day or longer comparison of visits would be unsupported, so none is shown.",
      feeds: ["analytics", "website"],
      recovery: { label: "Reconnect Google Analytics", requires: "administrator", effect: "Re-authorises the property. Days before the reconnection are not filled in automatically." },
      events: [
        { at: "30 Dec, 06:12 UTC", text: "Synced 23–29 Dec. 30 Dec not yet reported." },
        { at: "23 Dec, 09:40 UTC", text: "Property connected." },
      ],
    },
    {
      id: "business-profile",
      name: "Business profile",
      state: "available",
      coverage: null,
      lastSync: "29 Dec, 22:05 UTC",
      summary: "CrawlSEO reports the business profile synced.",
      detail: "Writers and reviews read the profile and the accepted customer story from here.",
      feeds: ["settings", "marketing"],
      recovery: null,
      events: [{ at: "29 Dec, 22:05 UTC", text: "Profile synced." }],
    },
  ],
  leads: {
    messagesConnectionId: "website-messages",
    notificationsConnectionId: "notifications",
    records: [
      { id: "n-1229", at: "29 Dec, 16:42", kind: "contact", notification: "sent", message: null, requested: null, originPageId: null, illustrative: true },
      { id: "n-1226", at: "26 Dec, 11:08", kind: "booking", notification: "sent", message: null, requested: null, originPageId: null, illustrative: true },
      { id: "n-1221", at: "21 Dec, 18:03", kind: "contact", notification: "failed", message: null, requested: null, originPageId: null, illustrative: true },
    ],
    whereToCheck: ["Check the receiving mailbox for booking requests and contact notifications.", "A failed notification means that email never left: check the site’s form inbox for 21 Dec."],
    example: {
      question: "Does the price include closing costs?",
      quote: "I’d like to stay below $100,000 in total.",
      note: "Proposed feature: display the originating page when the inquiry has a verified reference.",
      pageId: GUIDE,
    },
  },
  website: {
    liveAt: "19:41 UTC",
    language: "English",
    languages: ["EN", "ES"],
    brand: "Susi MacDonald",
    nav: ["Properties", "Buyer guides", "About", "Contact"],
    pagesWindow: "Last 90 captured days",
    guidePageId: GUIDE,
    pages: [
      {
        id: "home",
        path: "/",
        title: "Homepage",
        kind: "Home",
        sessions: 412,
        preview: {
          eyebrow: "Riviera Maya real estate",
          headline: "Buy what’s real, not what’s promised.",
          body: "For buyers from the US and Canada. Before you pay a deposit, I check the permits, the developer’s track record and the rent the place can really earn.",
          cta: "Book a free call →",
          image: image("site-hero.jpg"),
          imageAlt: "Riviera Maya property",
          sections: [
            { title: "Permits first", body: "Every listing is checked against its building and land-use permits before it is shown." },
            { title: "Track record", body: "What the developer delivered before, and when." },
            { title: "Real rent", body: "Occupancy and nightly rates from comparable units, not brochures." },
          ],
        },
        attribution: "Inquiry attribution is unknown.",
        findings: [],
        links: [],
      },
      {
        id: GUIDE,
        path: "/guides/beachfront-homes-under-100k",
        title: "Beachfront homes for sale under $100k in Mexico",
        kind: "Buyer guide",
        sessions: 70,
        preview: {
          eyebrow: "Buyer guide",
          headline: "Beachfront homes for sale under $100k in Mexico",
          body: "What a budget under $100,000 really buys near the coast, what it leaves out, and the checks to run before a deposit.",
          cta: "See the collection →",
          image: image("site-pool.jpg"),
          imageAlt: "Residential pool between stone buildings",
          sections: [
            { title: "Closing costs", body: "Budget for taxes, notary and trust fees on top of the price." },
            { title: "Where it’s possible", body: "Areas where sub-$100k units still exist, and why." },
            { title: "What to verify", body: "Title, permits and the developer’s delivered projects." },
          ],
        },
        attribution: "90 captured days. Inquiry attribution is unknown.",
        findings: [{ source: "Mobile check", at: "28 Dec", text: "The collection opens without a maximum price, so buyers see listings above their budget first.", approved: false }],
        links: [
          { label: "Search context · Riviera Maya property for sale", page: "marketing/opportunities" },
          { label: "Inspect the query in Analytics", page: "analytics/query/q-beachfront-100k" },
        ],
      },
      {
        id: "tulum-condos",
        path: "/properties/tulum",
        title: "Tulum condos",
        kind: "Collection",
        sessions: 38,
        preview: {
          eyebrow: "Properties · Tulum",
          headline: "Condos in Tulum, checked before you see them.",
          body: "Finished units with permits on file. Prices in US dollars; rents from comparable listings.",
          cta: "Ask about a unit →",
          image: image("site-interior.jpg"),
          imageAlt: "Furnished apartment living room",
          sections: [],
        },
        attribution: "Inquiry attribution is unknown.",
        findings: [],
        links: [{ label: "Research · Tulum tourism slowdown", page: "marketing/research" }],
      },
    ],
    releases: [
      { id: "r-1230", at: "30 Dec, 19:41 UTC", by: "the website’s build", summary: "Homepage reconstruction · English", linkedAssignment: null },
      { id: "r-1222", at: "22 Dec, 10:15 UTC", by: "the website’s build", summary: "Buyer guide copy update", linkedAssignment: null },
    ],
    editorNote: "In the live workspace this asks the webmaster to build a full preview of the site; nothing changes for visitors until you publish.",
  },
  analytics: {
    dates,
    search: { connectionId: "google-search", clicks, impressions },
    site: { connectionId: "google-analytics", sessions, views },
    queries: {
      "7": null,
      "28": [
        { id: "q-beachfront-100k", query: "beachfront homes for sale under $100k in mexico", clicks: 5, impressions: 75, position: 8.4, pageId: GUIDE, links: [{ label: "Explore search planning", page: "marketing/opportunities" }] },
        { id: "q-riviera-maya-property", query: "riviera maya property for sale", clicks: 14, impressions: 1_920, position: 14.2, pageId: "home", links: [{ label: "Search group · Riviera Maya property for sale", page: "marketing/opportunities" }] },
        { id: "q-susi-macdonald", query: "susi macdonald", clicks: 31, impressions: 96, position: 1.2, pageId: "home", links: [] },
        { id: "q-tulum-condos", query: "tulum condos for sale", clicks: 9, impressions: 2_405, position: 21.7, pageId: "tulum-condos", links: [{ label: "Research · Tulum tourism slowdown", page: "marketing/research" }] },
        { id: "q-closing-costs", query: "closing costs buying property mexico", clicks: 6, impressions: 640, position: 11.9, pageId: null, links: [] },
      ],
      "90": null,
    },
    pages: {
      window: "last 90 captured days",
      rows: [
        { path: "/", pageId: "home", sessions: 412, views: 655 },
        { path: "/guides/beachfront-homes-under-100k", pageId: GUIDE, sessions: 70, views: 104 },
        { path: "/properties/tulum", pageId: "tulum-condos", sessions: 38, views: 71 },
        { path: "/es/", pageId: null, sessions: 22, views: 30 },
      ],
    },
    devices: {
      "7": null,
      "28": [
        { label: "Mobile", value: 104 },
        { label: "Desktop", value: 61 },
        { label: "Tablet", value: 7 },
      ],
      "90": null,
    },
    countries: {
      "7": null,
      "28": [
        { label: "United States", value: 88 },
        { label: "Canada", value: 41 },
        { label: "Mexico", value: 29 },
        { label: "Other", value: 14 },
      ],
      "90": null,
    },
    outcomes: { leadsConnectionId: "website-messages", note: "Inquiries are counted from website messages." },
    illustrative: {
      note: "Daily values are spread from recorded totals so the charts can be drawn. Recorded: 28-day clicks, impressions and sessions, and the 28-day clicks comparison. Everything else is illustrative.",
      totals: { "28": ["clicks", "impressions", "sessions"] },
      comparisons: { "28": ["clicks"] },
    },
  },
  settings: {
    profile: {
      connectionId: "business-profile",
      syncedAt: "29 Dec, 22:05 UTC",
      fields: [
        { label: "What you offer", value: "Buyer representation and due diligence for Riviera Maya property" },
        { label: "Who it is for", value: "Buyers from the US and Canada" },
        { label: "Where you work", value: "Riviera Maya, Mexico" },
        { label: "How you sound", value: "Plain, careful, on the buyer’s side" },
        { label: "Who you compete with", value: null },
      ],
    },
    story: {
      currentId: "story-3",
      publishNote: "Saving publishes a new revision; review the audience order and wording first.",
      revisions: [
        {
          id: "story-3",
          number: 3,
          acceptedAt: "18 Dec",
          by: "Susi MacDonald",
          text: "Buyers from the US and Canada want a place on the Riviera Maya without being sold a promise. They have read about paused projects and irregular land. I check the permits, the developer’s track record and the rent a place can really earn before anyone pays a deposit, so they buy what is real.",
        },
        {
          id: "story-2",
          number: 2,
          acceptedAt: "2 Dec",
          by: "Susi MacDonald",
          text: "I help North American buyers find property on the Riviera Maya and avoid the developments that never finish.",
        },
      ],
    },
    services: [
      { id: "weekly-article", name: "Weekly market article", schedule: "Mondays at 07:30 Cancún", mode: "Draft only", lastAttempt: { at: "28 Dec", outcome: "failed", note: "Editorial could not produce the content. The summary gives no deeper cause." }, next: "4 Jan, 07:30 Cancún", page: "marketing/run" },
      { id: "website-checks", name: "Website checks", schedule: "Every few hours", mode: "Read only", lastAttempt: { at: "30 Dec, 19:45 UTC", outcome: "succeeded", note: "Live site matched the latest release." }, next: "Within a few hours", page: "website" },
    ],
  },
};
