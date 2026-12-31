import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { recordMarketingFact, type MarketingFactChange } from "@/lib/marketing-facts";
import { acceptedHistory, acceptedRevision, materializedFacts, reviewFacts } from "@/lib/marketing-review-facts";
import { seedBinding, seedCustomer, testDatabase } from "./fixtures/fake-d1";

const customerId = "review-business";
const siteId = "review-site";
const sibling = "review-sibling";
const owner = { actorId: "review-owner", organizationId: "review-org", designationId: "review-grant" };
const viewer = { actorId: owner.actorId, canAccess: async () => true, canDecide: async () => true };
let fixture: ReturnType<typeof testDatabase>;

const write = (retryId: string, overrides: Partial<MarketingFactChange> = {}) =>
  recordMarketingFact(fixture.database, viewer, {
    customerId, siteId: null, factId: "hours", baseRevision: 0, retryId, value: "Open today.",
    question: null, at: "2026-12-31T10:00:00Z", ...overrides,
  }, owner);

async function snapshots() {
  const row = await fixture.database.prepare(`SELECT ${acceptedHistory("?1")} AS history, ${materializedFacts("?1")} AS current`)
    .bind(customerId).first<{ history: string; current: string }>();
  if (!row) throw new Error("Missing snapshot");
  return row;
}

async function read(selected = siteId) {
  const { history, current } = await snapshots();
  return reviewFacts(history, current, customerId, selected);
}

function seedQuestion() {
  fixture.sqlite.prepare(`INSERT INTO marketing_facts (customer_id, site_id, fact_id, revision, question_id, question_revision)
    VALUES (?, ?, 'capacity', 0, 'question-1', 2)`).run(customerId, siteId);
}

beforeEach(() => {
  fixture = testDatabase();
  const { sqlite } = fixture;
  seedCustomer(sqlite, customerId);
  seedBinding(sqlite, customerId, "clerk_org", owner.organizationId);
  for (const id of [siteId, sibling]) {
    sqlite.prepare("INSERT INTO sites (id, customer_id, status, url) VALUES (?, ?, 'ready', ?)").run(id, customerId, `https://${id}.invalid`);
  }
  sqlite.prepare(`INSERT INTO marketing_owner_designations
    (id, customer_id, organization_id, user_id, designated_by, designated_at) VALUES (?, ?, ?, ?, 'admin', '2025-01-01T00:00:00Z')`)
    .run(owner.designationId, customerId, owner.organizationId, owner.actorId);
});

afterEach(() => fixture.sqlite.close());

describe("Marketing review facts", () => {
  it("preserves matching keys in distinct scopes and orders by latest accepted event", async () => {
    expect(await write("business-hours", { kind: "fact" })).toBe("accepted");
    expect(await write("site-hours", { siteId, value: "At this site.", kind: "constraint" })).toBe("accepted");
    expect(await write("sibling-hours", { siteId: sibling, value: "At the sibling." })).toBe("accepted");
    expect(await write("business-hours-updated", { baseRevision: 1, value: "Now open until 8." })).toBe("accepted");
    expect(await write("business-hours-stale", { baseRevision: 1, value: "Never accepted." })).toBe("retained_stale");
    fixture.sqlite.prepare("UPDATE marketing_fact_events SET projected_revision = 99 WHERE retry_id = 'business-hours-updated'").run();
    const { history } = await snapshots();
    expect(acceptedRevision(history, customerId)).toBe(4);
    expect(await read()).toEqual({ contextRevision: 4, facts: [
      { scope: "site", factId: "hours", revision: 1, value: "At this site.", kind: "constraint" },
      { scope: "business", factId: "hours", revision: 2, value: "Now open until 8." },
    ] });
    expect(await read(sibling)).toEqual({ contextRevision: 4, facts: [
      { scope: "site", factId: "hours", revision: 1, value: "At the sibling." },
      { scope: "business", factId: "hours", revision: 2, value: "Now open until 8." },
    ] });
  });

  it("never resurrects a withdrawn fact from its older event or a stale write", async () => {
    expect(await write("business-hours")).toBe("accepted");
    expect(await write("site-hours", { siteId })).toBe("accepted");
    expect(await write("withdraw-site", { siteId, baseRevision: 1, value: null })).toBe("accepted");
    expect(await write("stale-site", { siteId, baseRevision: 1 })).toBe("retained_stale");
    expect(await read()).toEqual({ contextRevision: 3, facts: [
      { scope: "business", factId: "hours", revision: 1, value: "Open today." },
    ] });
    fixture.sqlite.prepare("DELETE FROM marketing_facts WHERE site_id = ?").run(siteId);
    expect(await read()).toBeNull();
  });

  it("allows a valueless pending question and exposes only its accepted answer", async () => {
    expect(await read()).toEqual({ contextRevision: 0, facts: [] });
    seedQuestion();
    const answer = { siteId, factId: "capacity", value: "Serve six.", kind: "goal" as const };
    expect(await write("wrong-question", { ...answer, question: { id: "question-1", revision: 1 } })).toBe("retained_stale");
    expect(await read()).toEqual({ contextRevision: 0, facts: [] });
    expect(await write("right-question", {
      ...answer, question: { id: "question-1", revision: 2 }, sourceId: "owner-reply",
    })).toBe("accepted");
    expect(await read()).toEqual({ contextRevision: 1, facts: [
      { scope: "site", factId: "capacity", revision: 1, value: "Serve six.", kind: "goal" },
    ] });
  });

  it.each([
    "revision = 2",
    "revision = 1.5",
    "value = 'not accepted'",
    "value = NULL",
    "last_event = 'a-stale-retry'",
    "last_event = NULL",
    "question_revision = 1",
  ])("rejects disagreement in a sibling record: %s", async (mutation) => {
    expect(await write("a-sibling-retry", { siteId: sibling })).toBe("accepted");
    expect(await write("a-stale-retry", { siteId: sibling })).toBe("retained_stale");
    fixture.sqlite.prepare(`UPDATE marketing_facts SET ${mutation} WHERE site_id = ?`).run(sibling);
    expect(await read()).toBeNull();
  });

  it.each([
    "value = 'ghost value'",
    "revision = 1",
    "last_event = 'ghost-retry'",
    "question_id = NULL, question_revision = NULL",
  ])("rejects a non-ledger row that is not an empty pending question: %s", async (mutation) => {
    seedQuestion();
    fixture.sqlite.prepare(`UPDATE marketing_facts SET ${mutation}`).run();
    expect(await read()).toBeNull();
  });

  it.each([
    "context_revision = 3",
    "fact_revision = 2",
    "actor_id = 'bad actor'",
    "payload_json = json_set(payload_json, '$.customerId', 'another-business')",
    "payload_json = json_set(payload_json, '$.value', ' padded ')",
  ])("shares the fail-closed ledger validator with origin: %s", async (mutation) => {
    expect(await write("business-hours")).toBe("accepted");
    expect(await write("sibling-hours", { siteId: sibling })).toBe("accepted");
    fixture.sqlite.prepare(`UPDATE marketing_fact_events SET ${mutation} WHERE retry_id = 'sibling-hours'`).run();
    const { history, current } = await snapshots();
    expect(acceptedRevision(history, customerId)).toBeNull();
    expect(reviewFacts(history, current, customerId, siteId)).toBeNull();
  });

  it("rejects malformed or duplicate records and reads only the chosen business", async () => {
    const foreign = "foreign-business";
    seedCustomer(fixture.sqlite, foreign);
    fixture.sqlite.prepare(`INSERT INTO marketing_facts (customer_id, site_id, fact_id, revision, value)
      VALUES (?, '', 'hours', 1, 'foreign value')`).run(foreign);
    expect(await write("business-hours")).toBe("accepted");
    const { history, current } = await snapshots();
    expect(reviewFacts(history, current, customerId, siteId)).toEqual({ contextRevision: 1, facts: [
      { scope: "business", factId: "hours", revision: 1, value: "Open today." },
    ] });
    const [record] = JSON.parse(current);
    for (const invalid of ["invalid", "{}", "[]", JSON.stringify([record, record]), JSON.stringify([[foreign, ...record.slice(1)]])]) {
      expect(reviewFacts(history, invalid, customerId, siteId)).toBeNull();
    }
  });
});
