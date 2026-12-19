import { describe, expect, it } from "vitest";

import type { WorkBrief } from "@platform/contracts/brief";

import type { Item } from "@/lib/content";
import type { OpportunityRow } from "@/lib/crawlseo";
import type { D1Database } from "@/lib/d1";
import {
  assembleFeed,
  fallbackStory,
  feedCounts,
  feedFacts,
  filterFeed,
  viewFeed,
  weeklyStory,
  type FeedEntry,
  type FeedInput,
} from "@/lib/feed";
import type { ResearchFinding } from "@/lib/research";
import type { PublishEvent } from "@/lib/site-publish";
import type { PendingChange } from "@/lib/site-pending";
import type { FeedMessage } from "@/lib/submissions";

/**
 * The feed is one stream, so its two hard parts are assembly (every source becomes an entry
 * with a preview and a why) and order (decisions pinned by impact, the rest by time). These
 * tests pin both, the filter membership, and the weekly story's cache and fallback.
 */

const item = (over: Partial<Item>): Item => ({
  id: "i1",
  customerId: "acme",
  customerName: "Acme",
  laneId: "newsletter",
  kind: "newsletter",
  state: "needs_you",
  title: "November newsletter",
  body: null,
  mediaUrl: null,
  mediaKind: null,
  linkUrl: null,
  linkStatus: null,
  linkLocation: null,
  actionUrl: "https://hubspot.example/draft",
  reason: null,
  channel: null,
  locale: null,
  happenedAt: "2026-12-05T09:00:00Z",
  notes: [],
  ...over,
});

const opportunity: OpportunityRow = {
  id: "opp-1",
  title: "Add a page about delivery",
  status: "detected",
  type: "O3_content_gap",
  pageUrl: "https://acme.com/delivery",
  newPage: false,
  action: "Write a delivery page with prices and areas.",
  successMeasure: "More clicks to the delivery page.",
  decisionReady: true,
};

const brief: WorkBrief = {
  schemaVersion: "1.0",
  opportunityId: "opp-1",
  title: "Add a page about delivery",
  summary: null,
  status: "detected",
  pageUrl: "https://acme.com/delivery",
  newPage: false,
  queries: ["delivery playa del carmen"],
  action: "Write a delivery page with prices and areas.",
  successMeasure: "More clicks to the delivery page.",
  rationale: null,
  targetPages: ["https://acme.com/delivery"],
  pageQueries: [{ query: "delivery playa del carmen", impressions: 1000, clicks: 12, position: 14 }],
  pageQueryCount: 1,
  pageQueryWindowDays: 28,
  executions: [],
};

const research: ResearchFinding = {
  id: "find-1",
  runId: "run-1",
  type: "CONCERN",
  theme: "Delivery times worry people",
  primaryQuery: "delivery playa del carmen",
  summary: "Several people asked how long delivery takes. Nobody answers it on the site.",
  confidence: 72,
  sentiment: "negative",
  urgency: "high",
  suggestedActionKind: "FAQ",
  sources: [{ provider: "reddit", url: "https://reddit.example/1", title: null, excerpt: null }],
  createdAt: "2026-12-03T08:00:00Z",
};

const message: FeedMessage = {
  ref: "sub-1",
  from: "Ada",
  line: "Do you deliver to Tulum?",
  form: "contact",
  page: "/contact",
  at: "2026-12-06T07:00:00Z",
  status: "sent",
  error: null,
  preview: true,
};

const publish: PublishEvent = {
  id: "pub-1",
  collection: "pages",
  entry_id: "home",
  title: "Home",
  action: "publish",
  live_before: null,
  reverses: null,
  author: "owner@acme.com",
  created_at: "2026-12-02T10:00:00Z",
};

function input(): FeedInput {
  return {
    customerId: "acme",
    siteId: "acme-site",
    items: [
      item({ id: "news", laneId: "newsletter", kind: "newsletter", state: "needs_you", happenedAt: "2026-12-05T09:00:00Z" }),
      item({ id: "art", laneId: "articles", kind: "article", state: "needs_you", title: "Five questions", linkUrl: "https://acme.com/blog/five", happenedAt: "2026-12-06T08:00:00Z" }),
      item({ id: "post", laneId: "social", kind: "social_post", state: "published", title: "A post", happenedAt: "2026-12-04T12:00:00Z" }),
    ],
    opportunities: [opportunity],
    briefs: [{ opportunity, brief }],
    research: [research],
    ratings: [{ findingId: "find-1", rating: "relevant", reason: null, updatedAt: "2026-12-06T00:00:00Z" }],
    messages: [message],
    publishes: [publish],
  };
}

describe("assembling the feed", () => {
  it("turns every source into one entry, each with a preview", () => {
    const entries = assembleFeed(input());
    expect(entries).toHaveLength(8);
    const bySource = (source: FeedEntry["source"]) => entries.filter((entry) => entry.source === source).length;
    expect(bySource("item")).toBe(4); // 3 items + 1 opportunity
    expect(bySource("numbers")).toBe(1);
    expect(bySource("research")).toBe(1);
    expect(bySource("message")).toBe(1);
    expect(bySource("publish")).toBe(1);
    for (const entry of entries) {
      expect(entry.preview.kind).toBeTruthy();
      expect(entry.title.length).toBeGreaterThan(0);
    }
    const researchEntry = entries.find((entry) => entry.source === "research")!;
    expect(researchEntry.rating).toMatchObject({ findingId: "find-1", rating: "relevant" });
    // What was researched is checkable: the search behind it and the page it was read from.
    expect(researchEntry.preview.query).toBe("delivery playa del carmen");
    expect(researchEntry.preview.sources).toEqual([{ title: null, url: "https://reddit.example/1", provider: "reddit" }]);
  });

  it("never presents a mis-scaled confidence as a measured percentage", () => {
    // One scheduled run stored `1` for findings it considered certain. "1% confidence" would be a
    // fabricated metric; the sources are still shown because they were really read.
    const certain = { ...research, id: "find-2", confidence: 1 };
    const entry = assembleFeed({ ...input(), research: [certain] }).find((candidate) => candidate.source === "research")!;
    expect(entry.why).not.toContain("1%");
    expect(entry.proof?.some((proof) => proof.label === "confidence")).toBe(false);
    expect(entry.proof?.some((proof) => proof.label === "source")).toBe(true);
  });

  it("gives an opportunity a why with the measured number when the brief has it", () => {
    const entry = assembleFeed(input()).find((e) => e.id === "opportunity:opp-1")!;
    expect(entry.why).toContain("1,000");
    expect(entry.why).toContain("#14");
  });

  it("keeps a decision measured when its brief was not read this render", () => {
    // Today reads briefs for the three decisions it shows; the rows behind them come from the
    // board with their strongest query already attached, so a trim must not blank the proof.
    const measured: OpportunityRow = {
      ...opportunity,
      evidenceClass: "measured",
      evidence: { query: "delivery playa del carmen", impressions: 390, clicks: 4, position: 29, windowDays: 28 },
    };
    const entries = assembleFeed({ ...input(), opportunities: [measured], briefs: [] });
    const entry = entries.find((candidate) => candidate.id === "opportunity:opp-1")!;
    expect(entry.why).toContain("390");
    expect(entry.why).toContain("#29");
    expect(entry.proof?.map((chip) => chip.value)).toEqual(["390", "4", "#29"]);
  });
});

describe("ordering the feed", () => {
  it("pins decisions by impact, then shows the rest newest first", () => {
    const { pinned, stream } = viewFeed(assembleFeed(input()), "all");
    expect(pinned.map((entry) => entry.id)).toEqual(["item:news", "item:art", "opportunity:opp-1"]);
    // Newest first: the message (12-06), then the published post, research, publish; numbers has no date.
    expect(stream.map((entry) => entry.source)).toEqual(["message", "item", "research", "publish", "numbers"]);
    expect(stream.at(-1)!.source).toBe("numbers");
  });
});

describe("filtering the feed", () => {
  it("counts each filter and shows exactly its members", () => {
    const entries = assembleFeed(input());
    const counts = feedCounts(entries);
    expect(counts).toMatchObject({ all: 8, needs: 3, published: 2, research: 1, messages: 1, numbers: 1 });
    expect(filterFeed(entries, "research").every((entry) => entry.source === "research")).toBe(true);
    expect(filterFeed(entries, "published").map((entry) => entry.source)).toEqual(["item", "publish"]);
    expect(filterFeed(entries, "needs")).toHaveLength(3);
  });
});

describe("the week's facts and the plain fallback", () => {
  it("counts what happened and writes one sentence", () => {
    const facts = feedFacts(assembleFeed(input()));
    expect(facts).toMatchObject({ published: 2, needsYou: 3, messages: 1, research: 1, biggestMove: null });
    expect(fallbackStory(facts)).toBe("This week: 2 things went out, 1 message came in and 3 things are waiting for you.");
  });

  it("says so plainly when nothing happened", () => {
    expect(fallbackStory({ published: 0, needsYou: 0, messages: 0, research: 0, biggestMove: null })).toBe(
      "A quiet week: nothing went out, and nothing is waiting on you.",
    );
  });
});

/** The minimum of D1 the story touches, in memory. */
class StoryD1 {
  rows = new Map<string, string>();
  prepare(sql: string) {
    const binds: unknown[] = [];
    const statement = {
      bind: (...values: unknown[]) => {
        binds.push(...values);
        return statement;
      },
      first: async () => {
        if (sql.includes("FROM feed_stories")) {
          const text = this.rows.get(`${binds[0]}|${binds[1]}`);
          return text ? { text } : null;
        }
        return null;
      },
      run: async () => {
        if (sql.includes("INSERT INTO feed_stories")) {
          const key = `${binds[0]}|${binds[1]}`;
          if (!this.rows.has(key)) this.rows.set(key, String(binds[2]));
          return { success: true, results: [], meta: { changes: 1 } };
        }
        return { success: true, results: [], meta: { changes: 0 } };
      },
      all: async () => ({ success: true, results: [], meta: {} }),
    };
    return statement;
  }
}

describe("the weekly story", () => {
  const facts = feedFacts(assembleFeed(input()));

  it("generates once, caches it, and serves the cache after", async () => {
    const database = new StoryD1() as unknown as D1Database;
    const first = await weeklyStory(database, "acme-site", facts, async () => "A strong week for delivery.");
    expect(first).toMatchObject({ text: "A strong week for delivery.", generated: true, cached: false });
    const second = await weeklyStory(database, "acme-site", facts, async () => "This should not be used.");
    expect(second).toMatchObject({ text: "A strong week for delivery.", cached: true });
  });

  it("falls back to the plain sentence when the model fails, and does not cache the fallback", async () => {
    const store = new StoryD1();
    const database = store as unknown as D1Database;
    const failed = await weeklyStory(database, "acme-site", facts, async () => {
      throw new Error("no model");
    });
    expect(failed).toMatchObject({ generated: false, cached: false });
    expect(failed.text).toBe(fallbackStory(facts));
    expect(store.rows.size).toBe(0);

    const empty = await weeklyStory(database, "acme-site", facts, async () => "   ");
    expect(empty.text).toBe(fallbackStory(facts));
  });
});


describe("pending content drafts", () => {
  it("puts an agent content draft in Needs you with preview and CMS links, separate from any code release", () => {
    const pending = {
      id: "pending-1",
      site_id: "acme-site",
      customer_id: "acme",
      message: "Update the opening hours",
      calls: [
        {
          tool: "publish_draft",
          args: { collection: "pages", id: "home" },
          swaps: [],
          expect: { live_revision: "live-1", draft_revision: "draft-1" },
        },
      ],
      status: "pending",
      author: "webmaster",
      created_at: "2026-12-06T09:00:00Z",
      applied_at: null,
    } as PendingChange;
    const entries = assembleFeed({ ...input(), pending });
    const entry = entries.find((candidate) => candidate.id === "pending:pending-1")!;
    expect(entry).toMatchObject({ source: "pending", needsYou: true });
    expect(entry.why).toContain("draft");
    expect(entry.what).toContain("CMS only");
    expect(entry.actions).toEqual([
      expect.objectContaining({
        label: "Review and publish",
        href: "/c/acme/preview/pending-1",
        variant: "primary",
      }),
      expect.objectContaining({
        label: "Edit in CMS",
        href: "/c/acme/site/acme-site/cms",
        variant: "quiet",
      }),
    ]);
    const ordered = viewFeed(entries, "all");
    expect(ordered.pinned.some((candidate) => candidate.id === "pending:pending-1")).toBe(true);
    expect(filterFeed(entries, "needs").some((candidate) => candidate.id === "pending:pending-1")).toBe(true);
  });
});
