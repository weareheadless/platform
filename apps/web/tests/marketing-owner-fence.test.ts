import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { D1Database, D1PreparedStatement, D1Value } from "@/lib/d1";
import { confirmMarketingMessage, postMarketingMessage, withdrawMarketingFact } from "@/lib/marketing-conversation";
import type { MarketingOwnerFence } from "@/lib/marketing-owner";
import { seedBinding, seedCustomer, testDatabase } from "./fixtures/fake-d1";

/**
 * Every owner conversation write is fenced in D1 on the exact designation it was authorised by.
 * The wrapper below changes the grant or the binding after the request's own checks and just
 * before the write runs, so these tests prove the fence is in the write, not only in a pre-check.
 */

const business = "fixture-business";
const org = "org_fixture_business";
const owner = "user_owner";
const grant = "grant-current";
const authority: MarketingOwnerFence = { actorId: owner, organizationId: org, designationId: grant };

let fixture: ReturnType<typeof testDatabase>;
/** Runs once, immediately before the first statement whose SQL matches `pattern`. */
let beforeWrite: { pattern: RegExp; change: () => void } | null;

function racing(database: D1Database): D1Database {
  const trigger = (sql: string) => {
    if (beforeWrite && beforeWrite.pattern.test(sql)) {
      const { change } = beforeWrite;
      beforeWrite = null;
      change();
    }
  };
  const wrap = (sql: string, statement: D1PreparedStatement): D1PreparedStatement => ({
    bind: (...values: D1Value[]) => wrap(sql, statement.bind(...values)),
    first: async <T>() => { trigger(sql); return statement.first<T>(); },
    all: async <T>() => { trigger(sql); return statement.all<T>(); },
    run: async () => { trigger(sql); return statement.run(); },
  });
  return { prepare: (sql) => wrap(sql, database.prepare(sql)), batch: (statements) => database.batch(statements) };
}

const revoke = () => fixture.sqlite.prepare(`UPDATE marketing_owner_designations SET revoked_by = 'user_admin',
  revoked_at = '2026-12-31T00:00:00Z' WHERE id = ?`).run(grant);
const replace = () => {
  revoke();
  fixture.sqlite.prepare(`INSERT INTO marketing_owner_designations (id, customer_id, organization_id, user_id, designated_by, designated_at)
    VALUES ('grant-next', ?, ?, ?, 'user_admin', '2026-12-31T00:00:00Z')`).run(business, org, owner);
};
const rebind = () => fixture.sqlite.prepare("UPDATE bindings SET value = 'org_moved' WHERE customer_id = ? AND system = 'clerk_org'")
  .run(business);
const secondBinding = () => seedBinding(fixture.sqlite, business, "clerk_org", "org_extra");

const count = (table: string) => (fixture.sqlite.prepare(`SELECT COUNT(*) AS total FROM ${table}`).get() as { total: number }).total;

beforeEach(() => {
  fixture = testDatabase();
  beforeWrite = null;
  seedCustomer(fixture.sqlite, business);
  seedBinding(fixture.sqlite, business, "clerk_org", org);
  fixture.sqlite.prepare(`INSERT INTO marketing_owner_designations (id, customer_id, organization_id, user_id, designated_by, designated_at)
    VALUES (?, ?, ?, ?, 'user_admin', '2026-12-01T00:00:00Z')`).run(grant, business, org, owner);
});

afterEach(() => fixture.sqlite.close());

const message = (retryId: string) => ({ retryId, siteId: null, replyTo: null, body: "We are booked through January" });

describe("owner writes are fenced on the exact designation", () => {
  it("accepts the current owner's message, confirmation and withdrawal", async () => {
    const database = racing(fixture.database);
    await expect(postMarketingMessage(database, business, authority, message("m1"))).resolves.toBe("saved");
    await expect(confirmMarketingMessage(database, business, authority, "m1", "fact")).resolves.toBe("accepted");
    await expect(withdrawMarketingFact(database, business, authority, {
      retryId: "w1", siteId: null, factId: "message-m1", baseRevision: 1, kind: "fact",
    })).resolves.toBe("accepted");
  });

  for (const [name, change] of [["revoked", revoke], ["replaced", replace], ["rebound", rebind], ["ambiguously bound", secondBinding]] as const) {
    it(`writes no message when the grant is ${name} just before the write`, async () => {
      beforeWrite = { pattern: /INSERT INTO marketing_messages/, change };
      await expect(postMarketingMessage(racing(fixture.database), business, authority, message("m1"))).resolves.toBe("refused");
      expect(count("marketing_messages")).toBe(0);
    });

    it(`records no fact when the grant is ${name} just before the write`, async () => {
      await postMarketingMessage(fixture.database, business, authority, message("m1"));
      beforeWrite = { pattern: /INSERT INTO marketing_facts /, change };
      await expect(confirmMarketingMessage(racing(fixture.database), business, authority, "m1", "fact")).resolves.toBe("refused");
      expect(count("marketing_fact_events")).toBe(0);
      expect(fixture.sqlite.prepare("SELECT COUNT(*) AS total FROM marketing_facts WHERE value IS NOT NULL").get()).toEqual({ total: 0 });
    });

    it(`records no withdrawal when the grant is ${name} just before the write`, async () => {
      await postMarketingMessage(fixture.database, business, authority, message("m1"));
      await confirmMarketingMessage(fixture.database, business, authority, "m1", "fact");
      beforeWrite = { pattern: /INSERT INTO marketing_fact_events/, change };
      await expect(withdrawMarketingFact(racing(fixture.database), business, authority, {
        retryId: "w1", siteId: null, factId: "message-m1", baseRevision: 1, kind: "fact",
      })).resolves.toBe("refused");
      expect(count("marketing_fact_events")).toBe(1);
      expect(fixture.sqlite.prepare("SELECT revision, value FROM marketing_facts").get())
        .toEqual({ revision: 1, value: "We are booked through January" });
    });
  }

  it("refuses a stale owner outright, including a replay of their own earlier command", async () => {
    await postMarketingMessage(fixture.database, business, authority, message("m1"));
    await confirmMarketingMessage(fixture.database, business, authority, "m1", "fact");
    replace();
    // The same person under the new grant is a different authority; the old grant is spent.
    await expect(postMarketingMessage(fixture.database, business, authority, message("m1"))).resolves.toBe("refused");
    await expect(postMarketingMessage(fixture.database, business, authority, message("m2"))).resolves.toBe("refused");
    await expect(confirmMarketingMessage(fixture.database, business, authority, "m1", "fact")).resolves.toBe("refused");
    await expect(withdrawMarketingFact(fixture.database, business, authority, {
      retryId: "w1", siteId: null, factId: "message-m1", baseRevision: 1, kind: "fact",
    })).resolves.toBe("refused");
    const next = { ...authority, designationId: "grant-next" };
    await expect(postMarketingMessage(fixture.database, business, next, message("m2"))).resolves.toBe("saved");
    expect(count("marketing_messages")).toBe(2);
  });

  it("refuses an authority naming another person or organisation than its grant", async () => {
    await expect(postMarketingMessage(fixture.database, business, { ...authority, actorId: "user_other" }, message("m1")))
      .resolves.toBe("refused");
    await expect(postMarketingMessage(fixture.database, business, { ...authority, organizationId: "org_other" }, message("m1")))
      .resolves.toBe("refused");
    expect(count("marketing_messages")).toBe(0);
  });
});
