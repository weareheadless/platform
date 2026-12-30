import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { FeedView } from "../src/components/feed";
import type { Item } from "../src/lib/content";
import type { EditorialApprovalRow } from "../src/lib/editorial-feed";
import { assembleFeed, type FeedEntry } from "../src/lib/feed";

vi.mock("@/app/c/[customerId]/site/[siteId]/feed-actions", () => ({
  rateFindingAction: vi.fn(),
  writeFindingAction: vi.fn(),
  writeTopicAction: vi.fn(),
}));
vi.mock("@/app/c/[customerId]/site/[siteId]/editorial-actions", () => ({
  runEditorialFeedAction: vi.fn(),
}));
vi.mock("@/components/advanced-toggle", () => ({ AdvancedToggle: () => <button>Advanced data</button> }));
vi.mock("next/link", () => ({
  default: ({ children, ...props }: React.ComponentProps<"a">) => <a {...props}>{children}</a>,
}));
vi.mock("next/navigation", () => ({ usePathname: () => "/c/fixture-account/site/fixture-site" }));

const item = (over: Partial<Item>): Item => ({
  id: "item-held",
  customerId: "fixture-account",
  customerName: "Fixture account",
  laneId: "social",
  kind: "social_post",
  state: "needs_you",
  title: "A held social post",
  body: "The caption the gate held.",
  mediaUrl: null,
  mediaKind: null,
  linkUrl: null,
  linkStatus: null,
  linkLocation: null,
  actionUrl: null,
  reason: "The editorial gate held it: FACT_UNSUPPORTED: a cover line states 89%",
  channel: "facebook_page",
  locale: "en",
  happenedAt: "2026-12-20T10:00:00Z",
  notes: [],
  source: "editorial:social",
  sourceRef: "post-held",
  contentHash: "sha256:held",
  contentRevision: 1,
  ...over,
});

function entry(over: Partial<Item>, approvals: EditorialApprovalRow[] = []): FeedEntry {
  return assembleFeed({
    customerId: "fixture-account",
    siteId: "fixture-site",
    items: [item(over)],
    opportunities: [],
    briefs: [],
    research: [],
    ratings: [],
    messages: [],
    publishes: [],
    editorialApprovals: approvals,
  })[0]!;
}

function render(entries: FeedEntry[], actionNotice?: { itemId: string; code: string } | null) {
  return renderToStaticMarkup(
    <FeedView
      customerId="fixture-account"
      siteId="fixture-site"
      basePath="/c/fixture-account/site/fixture-site"
      filter="all"
      pinned={entries}
      stream={[]}
      needsCount={entries.length}
      matters={{ matters: [], ignored: [] }}
      advanced={false}
      researchNotConfigured={false}
      crawlseoError={null}
      briefsSkipped={0}
      items={[]}
      publishedTotal={0}
      board={null}
      pulse={null}
      actionNotice={actionNotice}
    />,
  );
}

describe("owner action controls on the feed", () => {
  beforeEach(() => {
    vi.stubGlobal("React", React);
  });

  it("offers Try again and Drop on a held post with the effect and a reason field", () => {
    const html = render([entry({ id: "item-held" })]);
    expect(html).toContain("Try again");
    expect(html).toContain("Editorial checks it again. Nothing goes out until it passes.");
    expect(html).toContain("Drop it");
    expect(html).toContain("Drops this post so it won&#x27;t go out. This can&#x27;t be undone.");
    expect(html).toContain('name="reason"');
    expect(html).toContain("required");
    expect(html).toContain("Why are you dropping it?");
    expect(html).not.toContain("Approve this version");
  });

  it("offers Approve this version bound to the exact hash and revision, and Drop, on an article awaiting approval", () => {
    const html = render([
      entry({
        id: "item-article",
        kind: "article",
        laneId: "articles",
        title: "An article waiting for approval",
        source: "editorial:article",
        sourceRef: "post-article",
        reason: "Written and verified; waiting for approval before it is published.",
        contentHash: "sha256:v1",
        contentRevision: 2,
      }),
    ]);
    expect(html).toContain("Approve this version");
    expect(html).toContain("Approves this exact version. It isn&#x27;t published yet.");
    expect(html).toContain('name="expectedHash" value="sha256:v1"');
    expect(html).toContain('name="expectedRevision" value="2"');
    expect(html).toContain("Drops this article so it won&#x27;t go out. This can&#x27;t be undone.");
    expect(html).not.toContain("Try again");
  });

  it("shows the approved state only for the exact artifact hash and locale the owner approved", () => {
    const article = {
      id: "item-article",
      kind: "article" as const,
      laneId: "articles",
      reason: "Written and verified; waiting for approval before it is published.",
      source: "editorial:article",
      sourceRef: "post-article",
      contentHash: "sha256:v1",
      contentRevision: 2,
    };
    const approved = render([
      entry(article, [
        { postId: "post-article", artifactHash: "sha256:v1", artifactRevision: 2, locale: "en", approvedAt: "2026-12-20T11:00:00Z" },
      ]),
    ]);
    expect(approved).toContain("Approved this exact version. It isn&#x27;t published yet.");
    expect(approved).not.toContain("Approve this version");

    const otherHash = render([
      entry(article, [
        { postId: "post-article", artifactHash: "sha256:old", artifactRevision: 1, locale: "en", approvedAt: "2026-12-19T11:00:00Z" },
      ]),
    ]);
    expect(otherHash).toContain("Approve this version");
    expect(otherHash).not.toContain("Approved this exact version.");
  });

  it("shows a refusal in plain words on the matching card and leaves other cards alone", () => {
    const held = entry({
      id: "item-article",
      kind: "article",
      laneId: "articles",
      reason: "Written and verified; waiting for approval before it is published.",
      source: "editorial:article",
      sourceRef: "post-article",
      contentHash: "sha256:v1",
      contentRevision: 2,
    });
    const other = entry({ id: "item-other", sourceRef: "post-other", title: "Another held post" });
    const html = render([held, other], { itemId: "item-article", code: "stale_artifact" });
    expect(html).toContain("This article changed since you looked at it. Look at the new version before approving.");
    expect(html.match(/This article changed since you looked at it/g)).toHaveLength(1);
    expect(html).toContain('role="status"');
  });

  it("opens the waiting row that carries the result so a refusal is visible without a second click", () => {
    const hero = entry({ id: "item-hero", title: "Hero article", kind: "article", laneId: "articles" });
    const held = entry({ id: "item-held", title: "Held post" });
    const html = render([hero, held], { itemId: "item-held", code: "not_held" });
    const rowStart = html.indexOf('<details class="decision-row"');
    expect(rowStart).toBeGreaterThan(-1);
    expect(html.slice(rowStart, rowStart + 80)).toContain("open");
    expect(html).toContain("This post isn&#x27;t held any more, so there&#x27;s nothing to try again.");
  });
});
