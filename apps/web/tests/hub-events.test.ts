import { describe, expect, it } from "vitest";

import type { D1Database } from "@/lib/d1";
import type { MailMessage } from "@/lib/hub/abilities";
import { claim, parseHubEvent, runHubEvent, type HubDeps } from "@/lib/hub/events";
import { ackRecipients, ruleFor, type Submission } from "@/lib/hub/rules";

/**
 * The hub trusts two ids and reads the submission back itself. These tests pin the event shape,
 * the message a submission becomes, and the idempotency: a repeated notification for the same
 * stored submission delivers exactly one email.
 */

/** The minimum of D1 the handler touches, in memory. */
class FakeD1 {
  sites = new Map<string, { id: string; customer_id: string }>([["demo", { id: "demo", customer_id: "cust-1" }]]);
  customers = new Map<string, string>([["cust-1", "Demo Studio"]]);
  language: string | null = null;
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
      if (sql.includes("business_profiles")) return this.language ? { language: this.language } : null;
      if (sql.includes("COUNT(*)")) return { count: [...this.runs.values()].filter((row) => row.site_id === binds[0] && row.ability === "mail.deliver:ack" && row.status === "sent" && row.updated_at > String(binds[1])).length };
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
    const rule = ruleFor("form.submitted", "mail.deliver")!;
    expect(rule.ability).toBe("mail.deliver");
    const ability = rule.build({ siteId: "demo", siteTitle: "Demo Studio", submission, recipients: ["owner@example.com"], language: "en" });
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
    expect(ruleFor("something.else", "mail.deliver")).toBeNull();
  });

  it("attaches a tentative booking only to the owner email", () => {
    const owner = ruleFor("form.submitted", "mail.deliver")!.build({
      siteId: "demo", siteTitle: "Demo Studio", submission: { ...submission, fields: { date: "2027-04-05", time: "14:30", phone: "123" } },
      recipients: ["owner@example.com"], language: "en",
    });
    if (owner.version !== 2) throw new Error("expected a booking delivery");
    expect(owner).toMatchObject({ version: 2, subject: "Booking request from Ada for 2027-04-05 14:30 — Demo Studio" });
    expect(owner.text).toContain("Requested: 2027-04-05 14:30");
    expect(owner.text).toContain("phone: 123");
    expect(owner.text).not.toContain("date:");
    expect(owner.text).not.toContain("time:");
    expect(owner.attachments).toHaveLength(1);
    expect(owner.attachments?.[0]).toMatchObject({ filename: "booking.ics", type: "text/calendar; charset=utf-8; method=PUBLISH" });
    const calendar = atob(owner.attachments![0]!.content);
    expect(calendar).toContain("DTSTART:20270405T143000");
    expect(calendar).not.toContain("booking.ics");
    expect(calendar).not.toContain("Reply to this email");
    const ack = ruleFor("form.submitted", "mail.deliver:ack")!.build({
      siteId: "demo", siteTitle: "Demo Studio", submission: { ...submission, fields: { date: "2027-04-05" } },
      recipients: ["ada@example.com"], language: "en",
    });
    expect(ack.version).toBe(1);
    expect(ack).not.toHaveProperty("attachments");
  });

  it("builds exact, private English and Spanish acknowledgements", () => {
    const rule = ruleFor("form.submitted", "mail.deliver:ack")!;
    const privateSubmission = { ...submission, name: "PRIVATE_NAME", message: "PRIVATE_MESSAGE", page: "PRIVATE_PAGE", fields: { hidden: "PRIVATE_FIELD" } };
    const en = rule.build({ siteId: "demo", siteTitle: "Studio", submission: privateSubmission, recipients: ["ada@example.com"], language: "en" });
    expect(en).toMatchObject({ subject: "We received your message — Studio", fromName: "Studio via weareheadless", to: ["ada@example.com"] });
    expect(en.text).toBe("Hello,\n\nThank you for writing to Studio. Your message arrived, and we will answer you at this address.\n\nThis is an automatic confirmation, so there is no need to reply to it.\n\n— Studio");
    expect(en).not.toHaveProperty("replyTo");
    for (const secret of ["PRIVATE_NAME", "PRIVATE_MESSAGE", "PRIVATE_PAGE", "PRIVATE_FIELD"]) expect(en.text).not.toContain(secret);
    const es = rule.build({ siteId: "demo", siteTitle: "Studio", submission: privateSubmission, recipients: ["ada@example.com"], language: "es" });
    expect(es.subject).toBe("Recibimos tu mensaje — Studio");
    expect(es.text).toBe("Hola:\n\nGracias por escribir a Studio. Tu mensaje llegó y te responderemos a esta dirección.\n\nEste es un aviso automático; no hace falta que lo respondas.\n\n— Studio");
  });

  it("skips invalid or owner-address acknowledgements", () => {
    expect(ackRecipients({ ...submission, email: "not-an-email" }, ["owner@example.com"])).toEqual({ skip: "invalid email" });
    expect(ackRecipients({ ...submission, email: ` ${"a".repeat(250)}@example.com ` }, [])).toEqual({ skip: "invalid email" });
    expect(ackRecipients({ ...submission, email: " OWNER@example.com " }, ["owner@example.com"])).toEqual({ skip: "owner address" });
  });
});

describe("delivering a stored submission", () => {
  it.each<Record<string, string>>([
    { date: "2027-04-05", time: "14:30" },
    { booking_id: "intro", preferred_date: "2027-04-05", preferred_time: "14:30" },
  ])("attaches the booking only to the owner's email: %j", async (fields) => {
    const { deps, delivered } = makeDeps({ readSubmission: async () => ({ ...submission, fields }) });
    await runHubEvent(db(), { v: 1, site: "demo", submission: submission.id }, deps);
    expect(delivered).toHaveLength(2);
    expect(delivered[0]?.attachments).toHaveLength(1);
    expect(delivered[1]).not.toHaveProperty("attachments");
  });

  it("delivers to the owner and visitor, then treats a repeated notification as a duplicate", async () => {
    const database = db();
    const { deps: d, delivered } = makeDeps();
    const first = await runHubEvent(database, { v: 1, site: "demo", submission: "01HX" }, d);
    expect(first).toMatchObject({ ok: true, status: "sent" });
    const second = await runHubEvent(database, { v: 1, site: "demo", submission: "01HX" }, d);
    expect(second).toMatchObject({ ok: true, duplicate: true });
    expect(delivered).toHaveLength(2);
    expect(delivered[0]!.to).toEqual(["owner@example.com"]);
    expect(delivered[1]!.to).toEqual(["ada@example.com"]);
  });

  it("fails the run, and does not deliver, when there is no verified owner email", async () => {
    const { deps: d, delivered } = makeDeps({ ownerEmails: async () => [] });
    const result = await runHubEvent(db(), { v: 1, site: "demo", submission: "01HX" }, d);
    expect(result.ok).toBe(false);
    expect(result.status).toBe("failed");
    expect(result.error).toMatch(/verified owner email/);
    expect(delivered).toHaveLength(1);
    expect(delivered[0]!.to).toEqual(["ada@example.com"]);
  });

  it("skips invalid visitor email while keeping owner delivery sent", async () => {
    const database = new FakeD1();
    const { deps: d, delivered } = makeDeps({ readSubmission: async () => ({ ...submission, email: "bad" }) });
    const result = await runHubEvent(database as unknown as D1Database, { v: 1, site: "demo", submission: "01HX" }, d);
    expect(result.status).toBe("sent");
    expect(delivered).toHaveLength(1);
    expect([...database.runs.values()].find((r) => r.ability === "mail.deliver:ack")).toMatchObject({ status: "skipped", error: "invalid email" });
  });

  it("skips visitor email equal to an owner, rate-limits after 20 sent acks, and ignores ack failures", async () => {
    const sameOwner = new FakeD1();
    const sameOwnerDeps = makeDeps({ readSubmission: async () => ({ ...submission, email: "OWNER@example.com" }), ownerEmails: async () => ["owner@example.com"] });
    await runHubEvent(sameOwner as unknown as D1Database, { v: 1, site: "demo", submission: "a" }, sameOwnerDeps.deps);
    expect([...sameOwner.runs.values()].find((r) => r.ability === "mail.deliver:ack")?.error).toBe("owner address");
    expect(sameOwnerDeps.delivered).toHaveLength(1);
    const limited = new FakeD1();
    for (let i = 0; i < 20; i++) limited.runs.set(`prior${i}`, { id: `prior${i}`, site_id: "demo", event_type: "form.submitted", ref: `prior${i}`, ability: "mail.deliver:ack", status: "sent", attempts: 1, updated_at: new Date().toISOString(), error: null });
    const limitedResult = await runHubEvent(limited as unknown as D1Database, { v: 1, site: "demo", submission: "new" }, makeDeps().deps);
    expect(limitedResult.status).toBe("sent");
    expect([...limited.runs.values()].find((r) => r.ref === "new" && r.ability === "mail.deliver:ack")?.error).toBe("ack rate limit");
    const failedAck = new FakeD1();
    const sent: MailMessage[] = [];
    const result = await runHubEvent(failedAck as unknown as D1Database, { v: 1, site: "demo", submission: "fail" }, {
      ...makeDeps().deps,
      deliver: async (message) => { if (message.to[0] === "ada@example.com") throw new Error("visitor mail down"); sent.push(message); return { messageId: "ok" }; },
    });
    expect(result).toMatchObject({ ok: true, status: "sent" });
    expect([...failedAck.runs.values()].find((r) => r.ability === "mail.deliver")?.status).toBe("sent");
    expect([...failedAck.runs.values()].find((r) => r.ability === "mail.deliver:ack")).toMatchObject({ status: "failed", error: "visitor mail down" });
    expect(sent).toHaveLength(1);
  });

  it("uses the Spanish business profile language for the acknowledgement", async () => {
    const database = new FakeD1();
    database.language = "es-MX";
    const { deps: d, delivered } = makeDeps();
    await runHubEvent(database as unknown as D1Database, { v: 1, site: "demo", submission: "es" }, d);
    expect(delivered[1]?.subject).toBe("Recibimos tu mensaje — Demo Studio");
  });

  it("falls back to the site's forward-to owner address when the account has no Clerk organisation", async () => {
    const { deps: d, delivered } = makeDeps({
      ownerEmails: async () => [],
      forwardToRecipient: async (siteId) => (siteId === "demo" ? "owner@studio.example" : null),
    });
    const result = await runHubEvent(db(), { v: 1, site: "demo", submission: "01HX" }, d);
    expect(result).toMatchObject({ ok: true, status: "sent" });
    expect(delivered).toHaveLength(2);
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
    expect(delivered).toHaveLength(3);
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
