/**
 * Illustrative Today fixture for the owner workspace design review (platform #50). Modelled on the
 * records observed on 30 Dec 2026: one grouped newsletter choice, a failed weekly article, a
 * leads-coverage gap, research collected with no strategy review, and partial analytics. Not a
 * customer record; nothing here is sent anywhere.
 */
import type { TodayData } from "@/components/owner-preview/Today";

export const todayData: TodayData = {
  date: "Wednesday · 30 December 2026",
  headline: "Your morning brief.",
  summary: "Records as of 08:00 Cancún time.",
  decision: {
    id: "newsletter-2026-w52",
    revision: "r2",
    source: "Newsletter",
    observed: "28 Dec",
    title: "Two newsletter drafts are ready. Choose one to keep.",
    body: "Both cover this week’s Tulum price correction, from different angles.",
    options: [
      {
        id: "draft-a",
        label: "A · Prices",
        subject: "Tulum’s 48% correction is not the number to buy on",
        angle: "Prices, rents, neighbourhoods.",
        effect: "Draft A is kept, ready to send in HubSpot. Draft B is archived.",
      },
      {
        id: "draft-b",
        label: "B · Verify",
        subject: "In Tulum, the discount is not the whole price",
        angle: "Paused builds, land, checks.",
        effect: "Draft B is kept, ready to send in HubSpot. Draft A is archived.",
      },
    ],
    boundary: "Neither has been sent. Sending happens separately in HubSpot.",
    action: { label: "Compare drafts", to: "marketing/drafts" },
  },
  alerts: [
    {
      id: "job-weekly-article",
      revision: "attempt-2026-12-28",
      kind: "failure",
      title: "Weekly article failed on 28 Dec",
      detail: "Editorial could not produce this content. Check for saved work before retrying.",
      meta: "Schedule active · next attempt 4 Jan, 07:30 Cancún · draft only",
      action: { label: "Inspect failed run", to: "marketing/run" },
      snoozeUntil: "4 Jan, 07:30",
    },
    {
      id: "coverage-leads",
      revision: "2026-12-30",
      kind: "coverage",
      title: "Website inquiries are missing from this view",
      detail: "Only email notification records can be read. An empty list here does not mean nobody wrote.",
      action: { label: "Check connection", to: "settings/connections" },
      optional: true,
    },
    {
      id: "review-research",
      revision: "2026-12-29",
      kind: "review",
      title: "Market research collected 29 Dec · No strategy review connected",
      detail: "Sources were gathered. This view cannot confirm whether anyone has assessed them.",
      action: { label: "Inspect sources", to: "marketing/research" },
      optional: true,
    },
    {
      id: "coverage-analytics",
      revision: "2026-12-30",
      kind: "coverage",
      title: "Site visits only cover 23–29 Dec",
      detail: "Search data covers the month; visit comparisons cannot show growth yet.",
      action: { label: "Open analytics", to: "analytics" },
      optional: true,
    },
  ],
  status: [
    { label: "Owner decisions", value: "1 choice", to: "marketing/drafts" },
    { label: "Analysis", value: "No review connected", to: "marketing/research" },
    { label: "Delivery", value: "1 failed attempt", to: "marketing/run" },
    { label: "Measured outcomes", value: null, to: "analytics" },
  ],
  recent: [
    {
      id: "release-home",
      revision: "2026-12-29T19:41Z",
      when: "29 Dec",
      title: "Homepage released",
      detail: "Built by the website’s release at 19:41 UTC.",
      to: "website",
      optional: true,
    },
    {
      id: "research-tourism",
      revision: "2026-12-27",
      when: "27 Dec",
      title: "Research collected: tourism slowdown",
      detail: "One news source. Effect on inquiries unknown.",
      to: "marketing/research",
      optional: true,
    },
    {
      id: "guide-landing",
      revision: "2026-12-30",
      when: "3–30 Dec",
      title: "Buyer guide reached 70 sessions",
      detail: "Inquiry attribution is unknown.",
      to: "website/guide",
      optional: true,
    },
  ],
  quiet: "Nothing is waiting on you as of 30 Dec, 08:00. The next scheduled work is 4 Jan.",
};
