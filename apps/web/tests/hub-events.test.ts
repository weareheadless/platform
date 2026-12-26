import { describe, expect, it } from "vitest";

import type { D1Database } from "@/lib/d1";
import type { MailMessage } from "@/lib/hub/abilities";
import { claim, parseHubEvent, runHubEvent, type HubDeps } from "@/lib/hub/events";
import { ruleFor, type Submission } from "@/lib/hub/rules";

/**
 * The hub trusts two ids and reads the submission back itself. These tests pin the event shape,
 * the message a submission becomes, and the idempotency: a repeated notification for the same
 * stored submission delivers exactly one email.
 */

/** The minimum of D1 the handler touches, in memory. */
class FakeD1 {
  sites = new Map<string, { id: string; customer_id: string }>([["demo", { id: "demo", customer_id: "cust-1" }]]);
  customers = new Map<string, string>([["cust-1", "Demo Studio"]]);
  runs = new Map<string, { id: string; site_id: string; event_type: string; ref: string; ability: string; status: string; attempts: number; updated_at: string; error: string | null }>();

  prepare(sql: string) {
    const run = async (binds: unknown[]) => {
      if (sql.includes("INSERT INTO hub_runs")) {
        const key = binds.slice(1, 5).join("|");
        if (this.runs.has(key)) return { success: true, results: [], meta: { changes: 0 } };
        this.runs.set(key, { id: String(binds[0]), site_id: String(binds[1]), event_type: String(binds[2]), ref: String(binds[3]), ability: String(binds[4]), status: "queued", attempts: 1, updated_at: String(binds[5]), error: null });
        return { success: true, results: [], meta: { changes: 1 } };
      }
      if (sql.includes("UPDATE hub_runs") && sql.includes("attempts=attempts+1")) {
        const row = [...this.runs.values()].find((candidate) => candidate.id === binds[0]);
        if (!row || row.attempts >= 3 || !(row.status === "failed" || (row.status === "queued" && row.updated_at < String(binds[2])))) return { success: true, results: [], meta: { changes: 0 } };
        row.status = "queued"; row.attempts++; row.error = null; row.updated_at = String(binds[1]);
        return { success: true, results: [], meta: { changes: 1 } };
      }
      if (sql.includes("UPDATE hub_runs")) {
        const row = [...this.runs.values()].find((candidate) => candidate.id === binds[0]);
        if (row) { row.status = String(binds[1]); row.error = binds[2] === null ? null : String(binds[2]); row.updated_at = String(binds[3]); }
        return { success: true, results: [], meta: { changes: row ? 1 : 0 } };
      }
      return { success: true, results: [], meta: { changes: 0 } };
    };
    const first = async (binds: unknown[]) => {
      if (sql.includes("FROM sites")) return this.sites.get(String(binds[0])) ?? null;
      if (sql.includes("FROM customers")) {
        const name = this.customers.get(String(binds[0]));
        return name ? { name } : null;
      }
      if (sql.includes("FROM hub_runs")) {
        const row = [...this.runs.values()].find((candidate) => candidate.site_id === binds[0] && candidate.event_type === binds[1] && candidate.ref === binds[2] && candidate.ability === binds[3]);
        return row ?? null;
      }
      return null;
    };
    return {
      bind: (...binds: unknown[]) => ({ first: () => first(binds), run: () => run(binds), all: async () => ({ success: true, results: [], meta: {} }) }),
    };
  }
}

const db = () => new FakeD1() as unknown as D1Database;

const submission: Submission = {
  id: "01HX",
  form: "atelier_contact",
  page: "/contact",
  name: "Ada",
  email: "ada@example.com",
  message: "Do you take commissions?",
  fields: { phone: "+33 6 00 00 00 00" },
};

function makeDeps(overrides: Partial<HubDeps> = {}): { deps: HubDeps; delivered: MailMessage[] } {
  const delivered: MailMessage[] = [];
  const base: HubDeps = {
    readSubmission: async () => submission,
    ownerEmails: async () => ["owner@example.com"],
    deliver: async (message) => {
      delivered.push(message);
      return { messageId: "m-1" };
    },
  };
  return { deps: { ...base, ...overrides }, delivered };
}

describe("the hub event body", () => {
  it("accepts only the two ids at version 1", () => {
    expect(parseHubEvent({ v: 1, site: "demo", submission: "01HX" })).toEqual({ v: 1, site: "demo", submission: "01HX" });
  });

  it("refuses a wrong version, a missing id or a non-object", () => {
    expect(() => parseHubEvent({ v: 2, site: "demo", submission: "01HX" })).toThrow(/version/);
    expect(() => parseHubEvent({ v: 1, submission: "01HX" })).toThrow(/site/);
    expect(() => parseHubEvent({ v: 1, site: "demo" })).toThrow(/submission/);
    expect(() => parseHubEvent("nope")).toThrow(/object/);
    expect(() => parseHubEvent(null)).toThrow(/object/);
  });
});

describe("the built-in form.submitted rule", () => {
  it("builds a mail.deliver v1 ability for the owner", () => {
    const rule = ruleFor("form.submitted")!;
    expect(rule.ability).toBe("mail.deliver");
    const ability = rule.build({ siteId: "demo", siteTitle: "Demo Studio", submission, recipients: ["owner@example.com"] });
    expect(ability).toMatchObject({
      ability: "mail.deliver",
      version: 1,
      to: ["owner@example.com"],
      replyTo: "ada@example.com",
      fromName: "Demo Studio via weareheadless",
    });
    expect(ability.subject).toContain("Ada");
    expect(ability.text).toContain("Page: /contact");
    expect(ability.text).toContain("Do you take commissions?");
    expect(ability.text).toContain("phone: +33 6 00 00 00 00");
    expect(ability.text).toContain("Reply to this email to answer Ada.");
  });

  it("has no rule for an event it does not know", () => {
    expect(ruleFor("something.else")).toBeNull();
  });
});

describe("delivering a stored submission", () => {
  it("delivers once and treats a repeated notification as a duplicate", async () => {
    const database = db();
    const { deps: d, delivered } = makeDeps();
    const first = await runHubEvent(database, { v: 1, site: "demo", submission: "01HX" }, d);
    expect(first).toMatchObject({ ok: true, status: "sent" });
    const second = await runHubEvent(database, { v: 1, site: "demo", submission: "01HX" }, d);
    expect(second).toMatchObject({ ok: true, duplicate: true });
    expect(delivered).toHaveLength(1);
    expect(delivered[0]!.to).toEqual(["owner@example.com"]);
  });

  it("fails the run, and does not deliver, when there is no verified owner email", async () => {
    const { deps: d, delivered } = makeDeps({ ownerEmails: async () => [] });
    const result = await runHubEvent(db(), { v: 1, site: "demo", submission: "01HX" }, d);
    expect(result.ok).toBe(false);
    expect(result.status).toBe("failed");
    expect(result.error).toMatch(/verified owner email/);
    expect(delivered).toHaveLength(0);
  });

  it("falls back to the site's forward-to owner address when the account has no Clerk organisation", async () => {
    const { deps: d, delivered } = makeDeps({
      ownerEmails: async () => [],
      forwardToRecipient: async (siteId) => (siteId === "demo" ? "owner@studio.example" : null),
    });
    const result = await runHubEvent(db(), { v: 1, site: "demo", submission: "01HX" }, d);
    expect(result).toMatchObject({ ok: true, status: "sent" });
    expect(delivered).toHaveLength(1);
    expect(delivered[0]!.to).toEqual(["owner@studio.example"]);
  });

  it("prefers verified organisation admins over the site's forward-to address", async () => {
    const { deps: d, delivered } = makeDeps({ forwardToRecipient: async () => "owner@studio.example" });
    const result = await runHubEvent(db(), { v: 1, site: "demo", submission: "01HX" }, d);
    expect(result).toMatchObject({ ok: true, status: "sent" });
    expect(delivered[0]!.to).toEqual(["owner@example.com"]);
  });

  it("drops a recipient that the safe-recipient guard refuses", async () => {
    const { deps: d, delivered } = makeDeps({
      ownerEmails: async () => [],
      forwardToRecipient: async () => "hello@studio.example",
      safeRecipients: async () => [],
    });
    const result = await runHubEvent(db(), { v: 1, site: "demo", submission: "01HX" }, d);
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/verified owner email/);
    expect(delivered).toHaveLength(0);
  });

  it("fails the run when the site does not have the submission", async () => {
    const { deps: d } = makeDeps({ readSubmission: async () => null });
    const result = await runHubEvent(db(), { v: 1, site: "demo", submission: "01HX" }, d);
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/not found/);
  });

  it("refuses an unknown site without reading or sending anything", async () => {
    const { deps: d, delivered } = makeDeps();
    const result = await runHubEvent(db(), { v: 1, site: "nope", submission: "01HX" }, d);
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/unknown site/);
    expect(delivered).toHaveLength(0);
  });

  it("retries failed notifications twice, but never beyond attempt three", async () => {
    const database = db();
    const { deps: d, delivered } = makeDeps({ deliver: async (message) => { delivered.push(message); if (delivered.length === 1) throw new Error("mail down"); return { messageId: "m" }; } });
    expect((await runHubEvent(database, { v: 1, site: "demo", submission: "01HX" }, d)).status).toBe("failed");
    expect((await runHubEvent(database, { v: 1, site: "demo", submission: "01HX" }, d)).status).toBe("sent");
    expect((await runHubEvent(database, { v: 1, site: "demo", submission: "01HX" }, d)).duplicate).toBe(true);
    expect(delivered).toHaveLength(2);
  });

  it("reclaims only stale queued runs; fresh queued and sent runs remain duplicates", async () => {
    const database = new FakeD1();
    const now = Date.parse("2026-12-26T12:00:00Z");
    for (const [ref, status, updated] of [
      ["fresh", "queued", "2026-12-26T11:59:00.000Z"],
      ["stale", "queued", "2026-12-26T11:44:59.000Z"],
      ["sent", "sent", "2026-12-26T11:00:00.000Z"],
    ] as const) {
      database.runs.set(`demo|form.submitted|${ref}|mail.deliver`, {
        id: ref, site_id: "demo", event_type: "form.submitted", ref, ability: "mail.deliver", status, attempts: 1, updated_at: updated, error: null,
      });
    }
    expect(await claim(database as unknown as D1Database, { siteId: "demo", eventType: "form.submitted", ref: "fresh", ability: "mail.deliver" }, now)).toBeNull();
    expect(await claim(database as unknown as D1Database, { siteId: "demo", eventType: "form.submitted", ref: "stale", ability: "mail.deliver" }, now)).toBe("stale");
    expect(await claim(database as unknown as D1Database, { siteId: "demo", eventType: "form.submitted", ref: "sent", ability: "mail.deliver" }, now)).toBeNull();
  });

  it("does not reclaim a failed run at the attempt cap", async () => {
    const database = new FakeD1();
    database.runs.set("demo|form.submitted|capped|mail.deliver", {
      id: "capped", site_id: "demo", event_type: "form.submitted", ref: "capped", ability: "mail.deliver",
      status: "failed", attempts: 3, updated_at: "2026-12-26T11:00:00.000Z", error: "failure",
    });
    expect(await claim(database as unknown as D1Database, {
      siteId: "demo", eventType: "form.submitted", ref: "capped", ability: "mail.deliver",
    }, Date.parse("2026-12-26T12:00:00Z"))).toBeNull();
  });
});
