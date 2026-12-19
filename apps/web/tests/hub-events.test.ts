import { describe, expect, it } from "vitest";

import type { D1Database } from "@/lib/d1";
import type { MailMessage } from "@/lib/hub/abilities";
import { parseHubEvent, runHubEvent, type HubDeps } from "@/lib/hub/events";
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
  runs = new Map<string, string>();

  prepare(sql: string) {
    const run = async (binds: unknown[]) => {
      if (sql.includes("INSERT INTO hub_runs")) {
        const key = binds.slice(1, 5).join("|");
        if (this.runs.has(key)) return { success: true, results: [], meta: { changes: 0 } };
        this.runs.set(key, "queued");
        return { success: true, results: [], meta: { changes: 1 } };
      }
      if (sql.includes("UPDATE hub_runs")) return { success: true, results: [], meta: { changes: 1 } };
      return { success: true, results: [], meta: { changes: 0 } };
    };
    const first = async (binds: unknown[]) => {
      if (sql.includes("FROM sites")) return this.sites.get(String(binds[0])) ?? null;
      if (sql.includes("FROM customers")) {
        const name = this.customers.get(String(binds[0]));
        return name ? { name } : null;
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
});
