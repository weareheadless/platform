import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { FeedView } from "../src/components/feed";
import type { Item } from "../src/lib/content";
import { assembleFeed, type FeedEntry } from "../src/lib/feed";
import type { NewsletterPickRow } from "../src/lib/newsletter-feed";

vi.mock("@/app/c/[customerId]/site/[siteId]/feed-actions", () => ({
  rateFindingAction: vi.fn(),
  writeFindingAction: vi.fn(),
  writeTopicAction: vi.fn(),
}));
vi.mock("@/app/c/[customerId]/site/[siteId]/editorial-actions", () => ({
  runEditorialFeedAction: vi.fn(),
}));
vi.mock("@/app/c/[customerId]/site/[siteId]/newsletter-actions", () => ({
  runNewsletterFeedAction: vi.fn(),
}));
vi.mock("@/components/advanced-toggle", () => ({ AdvancedToggle: () => <button>Advanced data</button> }));
vi.mock("next/link", () => ({
  default: ({ children, ...props }: React.ComponentProps<"a">) => <a {...props}>{children}</a>,
}));
vi.mock("next/navigation", () => ({ usePathname: () => "/c/fixture-account/site/fixture-site" }));

const GROUP = "newsletter-2026-12-28";
const UPDATED_A = "2026-12-28T14:01:10.345Z";
const UPDATED_B = "2026-12-28T14:02:16.260Z";

const option = (letter: "a" | "b", over: Partial<Item> = {}): Item => ({
  id: `item-${letter}`,
  customerId: "fixture-account",
  customerName: "Fixture account",
  laneId: "newsletter",
  kind: "newsletter",
  state: "needs_you",
  title: letter === "a" ? "The discount and the defect" : "The discount is not the whole price",
  body: `Newsletter — December 28, 2026 · Option ${letter.toUpperCase()}`,
  mediaUrl: null,
  mediaKind: null,
  linkUrl: null,
  linkStatus: null,
  linkLocation: null,
  actionUrl: `https://app.hubspot.com/email/fixture-portal/edit/draft-${letter}/content`,
  reason: "Composed in HubSpot and not sent.",
  channel: "email",
  locale: null,
  happenedAt: "2026-12-28T14:01:00Z",
  notes: [],
  source: "mcp:newsletter",
  sourceRef: `newsletter-2026-12-28-${letter}`,
  externalId: `draft-${letter}`,
  externalUpdatedAt: letter === "a" ? UPDATED_A : UPDATED_B,
  groupKey: GROUP,
  previewText: letter === "a" ? "What I would verify before an offer." : "How the rent line moved.",
  publishedAt: null,
  ...over,
});

function pickRow(over: Partial<NewsletterPickRow> = {}): NewsletterPickRow {
  return {
    id: "na_fixture",
    customerId: "fixture-account",
    siteId: "fixture-site",
    itemId: "item-a",
    groupKey: GROUP,
    action: "pick",
    portal: "fixture-portal",
    chosenExternalId: "draft-a",
    chosenExpectedUpdatedAt: UPDATED_A,
    otherItemId: "item-b",
    otherExternalId: "draft-b",
    otherExpectedUpdatedAt: UPDATED_B,
    actor: "owner@fixture.test",
    status: "succeeded",
    resultCode: "picked_ready",
    resultDetail: null,
    resultState: "DRAFT",
    resultUpdatedAt: "2026-12-30T12:01:00Z",
    appliedListId: "list-1",
    otherArchivedAt: "2026-12-30T12:02:00Z",
    createdAt: "2026-12-30T12:00:00Z",
    updatedAt: "2026-12-30T12:02:00Z",
    finishedAt: "2026-12-30T12:02:00Z",
    ...over,
  };
}

function entries(items: Item[], actions: NewsletterPickRow[] = []): FeedEntry[] {
  return assembleFeed({
    customerId: "fixture-account",
    siteId: "fixture-site",
    items,
    opportunities: [],
    briefs: [],
    research: [],
    ratings: [],
    messages: [],
    publishes: [],
    newsletterActions: actions,
  });
}

function render(entriesToRender: FeedEntry[], newsletterNotice?: { groupKey: string; code: string; state?: string | null } | null) {
  return renderToStaticMarkup(
    <FeedView
      customerId="fixture-account"
      siteId="fixture-site"
      basePath="/c/fixture-account/site/fixture-site"
      filter="needs"
      pinned={entriesToRender}
      stream={[]}
      needsCount={entriesToRender.length}
      matters={{ matters: [], ignored: [] }}
      advanced={false}
      researchNotConfigured={false}
      crawlseoError={null}
      briefsSkipped={0}
      items={[]}
      publishedTotal={0}
      board={null}
      pulse={null}
      newsletterNotice={newsletterNotice}
    />,
  );
}

describe("newsletter card in the feed", () => {
  beforeEach(() => {
    vi.stubGlobal("React", React);
  });

  it("shows both options with subject, preview text and Use this one bound to each exact draft version", () => {
    const html = render(entries([option("a"), option("b")]));
    expect(html).toContain("The discount and the defect");
    expect(html).toContain("The discount is not the whole price");
    expect(html).toContain("What I would verify before an offer.");
    expect(html).toContain("How the rent line moved.");
    expect(html).toContain("Open draft in HubSpot");
    expect(html.match(/Use this one/g)).toHaveLength(2);
    expect(html).toContain('name="expectedChosenExternalId" value="draft-a"');
    expect(html).toContain(`name="expectedChosenUpdatedAt" value="${UPDATED_A}"`);
    expect(html).toContain('name="expectedChosenExternalId" value="draft-b"');
    expect(html).toContain(`name="expectedChosenUpdatedAt" value="${UPDATED_B}"`);
    expect(html).toContain("It goes out when you press Send in HubSpot.");
    expect(html).not.toContain("We send it to your subscribers");
  });

  it("after the pick is applied, shows one Send it in HubSpot button on the chosen draft and marks the other not chosen", () => {
    const html = render(entries([option("a"), option("b")], [pickRow()]));
    expect(html).toContain("Chosen");
    expect(html).toContain("Not chosen · archived");
    expect(html).toContain("Send it in HubSpot");
    expect(html).toContain('href="https://app.hubspot.com/email/fixture-portal/edit/draft-a/content"');
    expect(html).toContain("It goes out when you press Send in HubSpot.");
    expect(html).not.toContain("Use this one");
    expect(html).not.toContain(">Sent<");
  });

  it("shows Sent with HubSpot's publish date only from the readback, with no send button", () => {
    const html = render(
      entries(
        [
          option("a", { state: "published", publishedAt: "2026-12-30T13:00:00Z" }),
          option("b"),
        ],
        [pickRow()],
      ),
    );
    expect(html).toContain("Sent");
    expect(html).toContain("HubSpot published it");
    expect(html).not.toContain("Send it in HubSpot");
    expect(html).not.toContain("Use this one");
  });

  it("shows a stale-draft refusal in plain words and keeps the pick available", () => {
    const failed = pickRow({ status: "failed", resultCode: "stale_artifact", finishedAt: "2026-12-30T12:02:00Z" });
    const html = render(entries([option("a"), option("b")], [failed]));
    expect(html).toContain("changed in HubSpot since you looked at it");
    expect(html.match(/Use this one/g)).toHaveLength(2);
    expect(html).not.toContain("Send it in HubSpot");
  });
});
