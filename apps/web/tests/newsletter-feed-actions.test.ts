import { describe, expect, it } from "vitest";

import type { Item } from "@/lib/content";
import { assembleFeed } from "@/lib/feed";
import { loadMarketingWorkspace } from "@/lib/marketing-load";
import {
  claimNewsletterActions,
  performNewsletterPick,
  readNewsletterAction,
  readNewsletterActions,
  recordNewsletterActionResult,
  type NewsletterPickInput,
} from "@/lib/newsletter-actions";
import { newsletterPickCommandId } from "@/lib/newsletter-feed";
import { seedTenant, testDatabase } from "./fixtures/fake-d1";

const NOW = Date.parse("2026-12-30T12:00:00Z");
const CUSTOMER = "fixture-account";
const SITE = "fixture-site";
const PORTAL = "fixture-portal";
const GROUP = "newsletter-2026-12-28";
const UPDATED_A = "2026-12-28T14:01:10.345Z";
const UPDATED_B = "2026-12-28T14:02:16.260Z";

type Sqlite = ReturnType<typeof testDatabase>["sqlite"];

it("keeps the pending pair in Marketing behind 60 newer expired items", async () => {
  const { database, sqlite } = setup();
  for (let i = 0; i < 60; i++) {
    seedNewsletterItem(sqlite, { id: `expired-${i}`, letter: "a", externalId: `old-${i}`, updatedAt: UPDATED_A,
      state: "expired" });
  }
  sqlite.prepare("UPDATE items SET happened_at = ? WHERE state = 'expired'").run(UPDATED_B);
  const data = await loadMarketingWorkspace(database, { actorId: "viewer", canAccess: async () => false, canDecide: async () => false }, CUSTOMER, SITE, "delivery");
  expect(data.newsletters).toHaveLength(1);
  expect(data.newsletters![0]!.options).toHaveLength(2);
});

function seedNewsletterItem(
  sqlite: Sqlite,
  overrides: {
    id: string;
    letter: "a" | "b";
    externalId: string;
    updatedAt: string;
    state?: string;
    publishedAt?: string | null;
    title?: string;
    previewText?: string;
    customerId?: string;
    customerKey?: string;
  },
): void {
  const customerId = overrides.customerId ?? CUSTOMER;
  sqlite
    .prepare(
      `INSERT INTO items
        (id, customer_id, customer_key, lane_id, kind, state, title, body, action_url, reason, happened_at,
         notes, source, source_ref, observed_at, external_id, external_updated_at, group_key, preview_text, published_at)
       VALUES (?, ?, ?, 'newsletter', 'newsletter', ?, ?, ?, ?, ?, ?, '[]', 'mcp:newsletter', ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      overrides.id,
      customerId,
      overrides.customerKey ?? `hubspot_portal:${PORTAL}`,
      overrides.state ?? "needs_you",
      overrides.title ?? `Option ${overrides.letter.toUpperCase()} subject`,
      `Newsletter — December 28, 2026 · Option ${overrides.letter.toUpperCase()}`,
      `https://app.hubspot.com/email/${PORTAL}/edit/${overrides.externalId}/content`,
      "Composed in HubSpot and not sent.",
      "2026-12-28T14:01:00Z",
      overrides.state === "expired" ? overrides.id : `newsletter-2026-12-28-${overrides.letter}`,
      "2026-12-30T11:55:00Z",
      overrides.externalId,
      overrides.updatedAt,
      GROUP,
      overrides.previewText ?? `Preview ${overrides.letter.toUpperCase()}`,
      overrides.publishedAt ?? null,
    );
}

function setup() {
  const { database, sqlite } = testDatabase();
  seedTenant(sqlite, CUSTOMER, SITE);
  seedBindingPortal(sqlite, CUSTOMER, PORTAL);
  seedTenant(sqlite, "other-account", "other-site");
  seedBindingPortal(sqlite, "other-account", "other-portal");
  sqlite.prepare("INSERT INTO sites (id, customer_id, url, status) VALUES (?, ?, ?, 'ready')").run(SITE, CUSTOMER, "https://fixture-a.test");
  sqlite.prepare("INSERT INTO sites (id, customer_id, url, status) VALUES (?, ?, ?, 'ready')").run("other-site", "other-account", "https://fixture-b.test");
  seedNewsletterItem(sqlite, { id: "item-a", letter: "a", externalId: "draft-a", updatedAt: UPDATED_A });
  seedNewsletterItem(sqlite, { id: "item-b", letter: "b", externalId: "draft-b", updatedAt: UPDATED_B });
  return { database, sqlite };
}

function seedBindingPortal(sqlite: Sqlite, customerId: string, portal: string): void {
  sqlite.prepare("INSERT INTO bindings (customer_id, system, value) VALUES (?, 'hubspot_portal', ?)").run(customerId, portal);
}

function input(chosen: "a" | "b" = "a", over: Partial<NewsletterPickInput> = {}): NewsletterPickInput & { commandId: string } {
  const chosenId = chosen === "a" ? "item-a" : "item-b";
  const chosenExternalId = chosen === "a" ? "draft-a" : "draft-b";
  const chosenUpdatedAt = chosen === "a" ? UPDATED_A : UPDATED_B;
  const otherItemId = chosen === "a" ? "item-b" : "item-a";
  const otherExternalId = chosen === "a" ? "draft-b" : "draft-a";
  const otherUpdatedAt = chosen === "a" ? UPDATED_B : UPDATED_A;
  return {
    commandId: newsletterPickCommandId({
      customerId: CUSTOMER,
      siteId: SITE,
      groupKey: GROUP,
      chosenItemId: chosenId,
      chosenExternalId,
      chosenUpdatedAt,
      otherItemId,
      otherExternalId,
      otherUpdatedAt,
    }),
    customerId: CUSTOMER,
    siteId: SITE,
    groupKey: GROUP,
    itemId: chosenId,
    expectedChosenExternalId: chosenExternalId,
    expectedChosenUpdatedAt: chosenUpdatedAt,
    expectedOtherItemId: otherItemId,
    expectedOtherExternalId: otherExternalId,
    expectedOtherUpdatedAt: otherUpdatedAt,
    actor: "owner@fixture.test",
    nowMs: NOW,
    ...over,
  };
}

function rows(sqlite: Sqlite) {
  return sqlite.prepare("SELECT id, status, result_code, item_id, other_item_id, applied_list_id, other_archived_at FROM newsletter_actions ORDER BY rowid").all() as {
    id: string;
    status: string;
    result_code: string | null;
    item_id: string;
    other_item_id: string;
    applied_list_id: string | null;
    other_archived_at: string | null;
  }[];
}

function feedItem(over: Partial<Item>): Item {
  return {
    id: "item-a",
    customerId: CUSTOMER,
    customerName: "Fixture account",
    laneId: "newsletter",
    kind: "newsletter",
    state: "needs_you",
    title: "Option A subject",
    body: "Newsletter — December 28, 2026 · Option A",
    mediaUrl: null,
    mediaKind: null,
    linkUrl: null,
    linkStatus: null,
    linkLocation: null,
    actionUrl: "https://app.hubspot.com/email/fixture-portal/edit/draft-a/content",
    reason: "Composed in HubSpot and not sent.",
    channel: "email",
    locale: null,
    happenedAt: "2026-12-28T14:01:00Z",
    notes: [],
    source: "mcp:newsletter",
    sourceRef: "newsletter-2026-12-28-a",
    externalId: "draft-a",
    externalUpdatedAt: UPDATED_A,
    groupKey: GROUP,
    previewText: "Preview A",
    publishedAt: null,
    ...over,
  };
}

function optionB(over: Partial<Item> = {}): Item {
  return feedItem({
    id: "item-b",
    title: "Option B subject",
    body: "Newsletter — December 28, 2026 · Option B",
    actionUrl: "https://app.hubspot.com/email/fixture-portal/edit/draft-b/content",
    sourceRef: "newsletter-2026-12-28-b",
    externalId: "draft-b",
    externalUpdatedAt: UPDATED_B,
    previewText: "Preview B",
    ...over,
  });
}

describe("owner newsletter pick command", () => {
  it("a double press is one durable command with one row and one stable id", async () => {
    const { database, sqlite } = setup();
    const request = input("a");
    const first = await performNewsletterPick(database, request);
    const second = await performNewsletterPick(database, request);
    expect(first).toMatchObject({ code: "pick_queued", status: "pending", commandId: request.commandId });
    expect(second).toMatchObject({ code: "pick_in_progress", status: "pending", commandId: request.commandId });
    expect(rows(sqlite)).toHaveLength(1);
    expect(rows(sqlite)[0]).toMatchObject({
      id: request.commandId,
      status: "pending",
      item_id: "item-a",
      other_item_id: "item-b",
    });
  });

  it("a stale draft is refused before any command row exists", async () => {
    const { database, sqlite } = setup();
    const stale = await performNewsletterPick(database, input("a", { expectedChosenUpdatedAt: "2026-12-28T13:00:00.000Z" }));
    expect(stale).toMatchObject({ ok: false, code: "stale_artifact", status: "failed" });
    expect(rows(sqlite)).toHaveLength(0);

    sqlite.prepare("UPDATE items SET external_updated_at = ? WHERE id = 'item-b'").run("2026-12-29T09:00:00.000Z");
    const staleOther = await performNewsletterPick(database, input("a"));
    expect(staleOther).toMatchObject({ ok: false, code: "stale_artifact" });
    expect(rows(sqlite)).toHaveLength(0);
  });

  it("a wrong customer or site is refused and nothing is written", async () => {
    const { database, sqlite } = setup();
    const wrongCustomer = await performNewsletterPick(
      database,
      input("a", { customerId: "other-account", siteId: "other-site" }),
    );
    expect(wrongCustomer).toMatchObject({ ok: false, code: "wrong_customer" });
    const wrongSite = await performNewsletterPick(database, input("a", { siteId: "other-site" }));
    expect(wrongSite).toMatchObject({ ok: false, code: "wrong_site" });
    const mismatch = await performNewsletterPick(database, input("a", { commandId: "na_wrong" }));
    expect(mismatch).toMatchObject({ ok: false, code: "command_mismatch" });
    expect(rows(sqlite)).toHaveLength(0);
  });

  it("the collector claims only its portal, and a settled command keeps one result and refuses a different pick", async () => {
    const { database, sqlite } = setup();
    const request = input("a");
    await performNewsletterPick(database, request);
    expect(await claimNewsletterActions(database, "other-portal", { nowMs: NOW })).toHaveLength(0);
    const claimed = await claimNewsletterActions(database, PORTAL, { nowMs: NOW });
    expect(claimed).toHaveLength(1);
    expect(claimed[0]).toMatchObject({
      id: request.commandId,
      chosenExternalId: "draft-a",
      chosenExpectedUpdatedAt: UPDATED_A,
      otherExternalId: "draft-b",
      otherExpectedUpdatedAt: UPDATED_B,
      status: "sending",
    });
    // A second collector run while the lease is live claims nothing.
    expect(await claimNewsletterActions(database, PORTAL, { nowMs: NOW + 30_000 })).toHaveLength(0);

    const settled = await recordNewsletterActionResult(
      database,
      {
        id: request.commandId,
        status: "succeeded",
        code: "picked_ready",
        state: "DRAFT",
        resultUpdatedAt: "2026-12-30T12:01:00.000Z",
        appliedListId: "list-1",
        otherArchivedAt: "2026-12-30T12:02:00.000Z",
      },
      { nowMs: NOW + 60_000 },
    );
    expect(settled).toMatchObject({ ok: true, status: "succeeded" });

    const replay = await performNewsletterPick(database, { ...request, nowMs: NOW + 120_000 });
    expect(replay).toMatchObject({ ok: true, code: "picked_ready", status: "succeeded" });
    expect(rows(sqlite)).toHaveLength(1);
    expect((await readNewsletterAction(database, request.commandId))?.appliedListId).toBe("list-1");

    const otherPick = await performNewsletterPick(database, input("b", { nowMs: NOW + 180_000 }));
    expect(otherPick).toMatchObject({ ok: false, code: "already_chosen" });
    expect(rows(sqlite)).toHaveLength(1);
    expect(await readNewsletterActions(database, CUSTOMER)).toHaveLength(1);
  });

  it("an uncertain result is reclaimed for a readback, never treated as success", async () => {
    const { database } = setup();
    const request = input("a");
    await performNewsletterPick(database, request);
    await claimNewsletterActions(database, PORTAL, { nowMs: NOW });
    await recordNewsletterActionResult(
      database,
      { id: request.commandId, status: "uncertain", code: "uncertain", detail: "lost answer" },
      { nowMs: NOW + 10_000 },
    );
    expect((await readNewsletterAction(database, request.commandId))?.status).toBe("uncertain");
    const reclaimed = await claimNewsletterActions(database, PORTAL, { nowMs: NOW + 20_000 });
    expect(reclaimed).toHaveLength(1);
    expect(reclaimed[0]?.id).toBe(request.commandId);
  });
});

describe("newsletter card state", () => {
  function entriesFor(items: Item[], actions: Parameters<typeof assembleFeed>[0]["newsletterActions"] = []) {
    return assembleFeed({
      customerId: CUSTOMER,
      siteId: SITE,
      items,
      opportunities: [],
      briefs: [],
      research: [],
      ratings: [],
      messages: [],
      publishes: [],
      newsletterActions: actions,
    }).filter((entry) => entry.newsletter);
  }

  it("groups one week's two options on one card with both subjects, previews and stable pick buttons", () => {
    const [entry] = entriesFor([feedItem({}), optionB()]);
    expect(entry?.newsletter?.options).toHaveLength(2);
    expect(entry?.newsletter?.canPick).toBe(true);
    expect(entry?.newsletter?.options.map((option) => option.subject)).toEqual(["Option A subject", "Option B subject"]);
    expect(entry?.newsletter?.options.map((option) => option.previewText)).toEqual(["Preview A", "Preview B"]);
    expect(entry?.newsletter?.options[0]?.commandId).toMatch(/^na_/);
    expect(entry?.newsletter?.options[1]?.commandId).toMatch(/^na_/);
    expect(entry?.newsletter?.options[0]?.commandId).not.toBe(entry?.newsletter?.options[1]?.commandId);
  });

  it("shows sent only when HubSpot's readback reports published with a publish date, never from the command alone", () => {
    const succeeded = {
      id: "na_1",
      customerId: CUSTOMER,
      siteId: SITE,
      itemId: "item-a",
      groupKey: GROUP,
      action: "pick" as const,
      portal: PORTAL,
      chosenExternalId: "draft-a",
      chosenExpectedUpdatedAt: UPDATED_A,
      otherItemId: "item-b",
      otherExternalId: "draft-b",
      otherExpectedUpdatedAt: UPDATED_B,
      actor: "owner@fixture.test",
      status: "succeeded" as const,
      resultCode: "picked_ready",
      resultDetail: null,
      resultState: "PUBLISHED",
      resultUpdatedAt: "2026-12-30T12:01:00Z",
      appliedListId: "list-1",
      otherArchivedAt: "2026-12-30T12:02:00Z",
      createdAt: "2026-12-30T12:00:00Z",
      updatedAt: "2026-12-30T12:02:00Z",
      finishedAt: "2026-12-30T12:02:00Z",
    };
    const [ready] = entriesFor([feedItem({}), optionB()], [succeeded]);
    expect(ready?.newsletter?.ready).toBe(true);
    expect(ready?.newsletter?.sent).toBe(false);
    expect(ready?.newsletter?.canPick).toBe(false);

    const [noDate] = entriesFor(
      [feedItem({ id: "item-a", state: "published", publishedAt: null }), optionB()],
      [succeeded],
    );
    expect(noDate?.newsletter?.sent).toBe(false);

    const [draftState] = entriesFor(
      [feedItem({ id: "item-a", state: "needs_you", publishedAt: "2026-12-30T13:00:00Z" }), optionB()],
      [succeeded],
    );
    expect(draftState?.newsletter?.sent).toBe(false);

    const [sent] = entriesFor(
      [feedItem({ id: "item-a", state: "published", publishedAt: "2026-12-30T13:00:00Z" }), optionB()],
      [succeeded],
    );
    expect(sent?.newsletter?.sent).toBe(true);
    expect(sent?.newsletter?.sentAt).toBe("2026-12-30T13:00:00Z");
    expect(sent?.newsletter?.ready).toBe(false);
  });
});
