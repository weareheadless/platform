import { describe, expect, it } from "vitest";

import type { D1Database, D1PreparedStatement, D1Result, D1Value } from "@/lib/d1";
import type { MailMessage } from "@/lib/hub/abilities";
import {
  claim,
  deliverHubRun,
  parseHubEvent,
  runHubEvent,
  SENT_WRITE_ATTEMPTS,
  STALE_QUEUED_MS,
  UNCERTAIN_PERSISTENCE,
  type HubDeps,
} from "@/lib/hub/events";
import { ackRecipients, ruleFor, type Submission } from "@/lib/hub/rules";
import { sweepHubDeliveries } from "@/lib/hub/sweep";
import { seedCustomer, seedProfile, testDatabase } from "./fixtures/fake-d1";

/**
 * The hub trusts two ids and reads the submission back itself. These tests pin the event shape,
 * the message a submission becomes, and the idempotency: a repeated notification for the same
 * stored submission delivers exactly one email.
 *
 * The database is the migrated fake: the invariants here are SQL constraints (the UNIQUE claim,
 * the fenced UPDATE, the sweep's queries), so an in-memory map would prove nothing.
 */

type Sqlite = ReturnType<typeof testDatabase>["sqlite"];
type RunRow = { status: string; error: string | null; attempts: number };

/** A database with one account, one site and that site's stored submissions. */
function setup(): { database: D1Database; sqlite: Sqlite } {
  const { database, sqlite } = testDatabase();
  seedCustomer(sqlite, "cust-1");
  sqlite
    .prepare("INSERT INTO sites (id, customer_id, url, status) VALUES (?, ?, ?, ?)")
    .run("demo", "cust-1", "https://demo.example", "ready");
  return { database, sqlite };
}

function runRow(sqlite: Sqlite, ref = submission.id, ability = "mail.deliver"): RunRow | undefined {
  return sqlite
    .prepare("SELECT status, error, attempts FROM hub_runs WHERE site_id = 'demo' AND ref = ? AND ability = ?")
    .get(ref, ability) as RunRow | undefined;
}

type FaultMode = "fail" | "commit-then-fail" | null;

/**
 * A database whose sent-state update can fail, without touching any other statement.
 *
 * "fail" throws before the statement runs (the write did not happen); "commit-then-fail" runs it
 * and then throws, which is the lost response the handler must recognise. The counter is the
 * number of sent-write attempts, so a test can prove the bound.
 */
class FaultedD1 implements D1Database {
  writes = 0;
  constructor(
    private readonly inner: D1Database,
    private readonly plan: (write: number) => FaultMode,
  ) {}

  prepare(query: string): D1PreparedStatement {
    return new FaultedStatement(this.inner.prepare(query), this, query);
  }

  batch<T = Record<string, unknown>>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
    return this.inner.batch<T>(statements);
  }

  /** Called by the wrapper immediately before a sent-state update. */
  nextWrite(): FaultMode {
    this.writes += 1;
    return this.plan(this.writes);
  }
}

class FaultedStatement implements D1PreparedStatement {
  constructor(
    private readonly inner: D1PreparedStatement,
    private readonly owner: FaultedD1,
    private readonly query: string,
    private readonly values: D1Value[] = [],
  ) {}

  /** The terminal sent write is the only one that is repeated; a failed/skipped write is not. */
  private isSentWrite(): boolean {
    return /UPDATE hub_runs/.test(this.query) && this.values[1] === "sent";
  }

  bind(...values: D1Value[]): D1PreparedStatement {
    return new FaultedStatement(this.inner.bind(...values), this.owner, this.query, values);
  }

  first<T = Record<string, unknown>>(): Promise<T | null> {
    return this.inner.first<T>();
  }

  all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    return this.inner.all<T>();
  }

  async run(): Promise<D1Result> {
    if (!this.isSentWrite()) return this.inner.run();
    const mode = this.owner.nextWrite();
    if (mode === "fail") throw new Error("D1_ERROR: simulated write failure");
    if (mode === "commit-then-fail") {
      await this.inner.run();
      throw new Error("D1_ERROR: the response was lost");
    }
    return this.inner.run();
  }
}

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

/** Claim and deliver one run, the two steps the sweep performs. */
async function deliverOnce(database: D1Database, deps: HubDeps = makeDeps().deps, ref = submission.id) {
  const key = { siteId: "demo", eventType: "form.submitted" as const, ref, ability: "mail.deliver" };
  const runId = await claim(database, key);
  if (!runId) throw new Error("the run was not claimed");
  const result = await deliverHubRun(database, { id: "demo", customer_id: "cust-1" }, key, runId, deps);
  return { runId, result };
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
    expect(owner.attachments?.[0]).toMatchObject({ filename: "booking.ics", type: "text/calendar; charset=utf-8" });
    const calendar = atob(owner.attachments![0]!.content);
    expect(calendar).toContain("DTSTART:20270405T143000");
    expect(calendar).toContain("ATTENDEE;RSVP=FALSE:mailto:ada@example.com");
    expect(calendar).toContain("STATUS:TENTATIVE");
    expect(calendar).not.toContain("METHOD:");
    expect(calendar).not.toContain("ORGANIZER");
    expect(calendar).not.toContain("booking.ics");
    expect(calendar).not.toContain("Reply to this email");
    const ack = ruleFor("form.submitted", "mail.deliver:ack")!.build({
      siteId: "demo", siteTitle: "Demo Studio", submission: { ...submission, fields: { date: "2027-04-05" } },
      recipients: ["ada@example.com"], language: "en",
    });
    expect(ack.version).toBe(1);
    expect(ack).not.toHaveProperty("attachments");
  });

  it("keeps unrelated booking fields but drops the date and time already shown", () => {
    const owner = ruleFor("form.submitted", "mail.deliver")!.build({
      siteId: "demo", siteTitle: "Demo Studio",
      submission: { ...submission, fields: { booking_id: "intro", preferred_date: "2027-04-05", preferred_time: "14:30", guests: "2" } },
      recipients: ["owner@example.com"], language: "en",
    });
    if (owner.version !== 2) throw new Error("expected a booking delivery");
    expect(owner.text).toContain("Requested: 2027-04-05 14:30");
    expect(owner.text).not.toContain("preferred_date:");
    expect(owner.text).not.toContain("preferred_time:");
    expect(owner.text).toContain("booking_id: intro");
    expect(owner.text).toContain("guests: 2");

    const dateOnly = ruleFor("form.submitted", "mail.deliver")!.build({
      siteId: "demo", siteTitle: "Demo Studio",
      submission: { ...submission, fields: { preferred_date: "2027-04-05", preferred_time: "25:00" } },
      recipients: ["owner@example.com"], language: "en",
    });
    if (dateOnly.version !== 2) throw new Error("expected a booking delivery");
    expect(dateOnly.text).not.toContain("preferred_date:");
    // The time was not shown as a booking time, so it stays visible as collected data.
    expect(dateOnly.text).toContain("preferred_time: 25:00");
  });

  it("uses a valid plus-address as the attendee and Reply-To, and refuses any other visitor", () => {
    const build = (email: string) => ruleFor("form.submitted", "mail.deliver")!.build({
      siteId: "demo", siteTitle: "Demo Studio", submission: { ...submission, email, fields: { date: "2027-04-05", time: "14:30" } },
      recipients: ["owner@example.com"], language: "en",
    });
    const valid = build(" ada+booking@example.co.uk ");
    if (valid.version !== 2) throw new Error("expected a booking delivery");
    expect(valid.replyTo).toBe("ada+booking@example.co.uk");
    const calendar = atob(valid.attachments![0]!.content);
    expect(calendar).toContain("ATTENDEE;RSVP=FALSE:mailto:ada+booking@example.co.uk\r\n");

    for (const email of [
      "bad",
      "ada@example.com\r\nATTENDEE;RSVP=TRUE:mailto:evil@example.com",
      "ada@example.com\nReply-To: evil@example.com",
      "evil@example.com;RSVP=TRUE",
      "evil@example.com?subject=hi",
      "a@b.c",
      "evil@example.com,other@example.com",
    ]) {
      const attacked = build(email);
      expect(ackRecipients({ ...submission, email }, [])).toEqual({ skip: "invalid email" });
      expect(attacked.text).not.toContain("Reply to this email");
      expect(attacked).not.toHaveProperty("replyTo");
      if (attacked.version !== 2) throw new Error("expected a booking delivery");
      const attackedCalendar = atob(attacked.attachments![0]!.content);
      expect(attackedCalendar.split("\r\n").filter((line) => line.startsWith("ATTENDEE"))).toEqual([]);
      expect(attackedCalendar).not.toContain("\r\nBcc:");
      expect(attackedCalendar).not.toContain("\r\nReply-To:");
    }
    expect(build("bad")).not.toHaveProperty("replyTo");
  });

  it("keeps visitor and business names on a single header line", () => {
    for (const ability of ["mail.deliver", "mail.deliver:ack"]) {
      const mail = ruleFor("form.submitted", ability)!.build({
        siteId: "demo", siteTitle: "Demo\nStudio", recipients: ["fixture@example.org"], language: "en",
        submission: { ...submission, name: "Ada\r\nBcc: example" },
      });
      expect(mail.subject).not.toMatch(/[\r\n]/);
      expect(mail.fromName).toBe("Demo Studio via weareheadless");
    }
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
    const { database } = setup();
    const { deps, delivered } = makeDeps({ readSubmission: async () => ({ ...submission, fields }) });
    await runHubEvent(database, { v: 1, site: "demo", submission: submission.id }, deps);
    expect(delivered).toHaveLength(2);
    expect(delivered[0]?.attachments).toHaveLength(1);
    expect(delivered[1]).not.toHaveProperty("attachments");
  });

  it("delivers to the owner and visitor, then treats a repeated notification as a duplicate", async () => {
    const { database } = setup();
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
    const { database } = setup();
    const { deps: d, delivered } = makeDeps({ ownerEmails: async () => [] });
    const result = await runHubEvent(database, { v: 1, site: "demo", submission: "01HX" }, d);
    expect(result.ok).toBe(false);
    expect(result.status).toBe("failed");
    expect(result.error).toMatch(/verified owner email/);
    expect(delivered).toHaveLength(1);
    expect(delivered[0]!.to).toEqual(["ada@example.com"]);
  });

  it("skips invalid visitor email while keeping owner delivery sent", async () => {
    const { database, sqlite } = setup();
    const { deps: d, delivered } = makeDeps({ readSubmission: async () => ({ ...submission, email: "bad" }) });
    const result = await runHubEvent(database, { v: 1, site: "demo", submission: "01HX" }, d);
    expect(result.status).toBe("sent");
    expect(delivered).toHaveLength(1);
    expect(runRow(sqlite, "01HX", "mail.deliver:ack")).toMatchObject({ status: "skipped", error: "invalid email" });
  });

  it("skips visitor email equal to an owner, rate-limits after 20 sent acks, and ignores ack failures", async () => {
    const sameOwner = setup();
    const sameOwnerDeps = makeDeps({ readSubmission: async () => ({ ...submission, email: "OWNER@example.com" }), ownerEmails: async () => ["owner@example.com"] });
    await runHubEvent(sameOwner.database, { v: 1, site: "demo", submission: "a" }, sameOwnerDeps.deps);
    expect(runRow(sameOwner.sqlite, "a", "mail.deliver:ack")?.error).toBe("owner address");
    expect(sameOwnerDeps.delivered).toHaveLength(1);

    const limited = setup();
    const insertAck = limited.sqlite.prepare(
      "INSERT INTO hub_runs (id, site_id, event_type, ref, ability, status, attempts, updated_at) VALUES (?, 'demo', 'form.submitted', ?, 'mail.deliver:ack', 'sent', 1, ?)",
    );
    const recent = new Date().toISOString();
    for (let i = 0; i < 20; i++) insertAck.run(`prior${i}`, `prior${i}`, recent);
    const limitedResult = await runHubEvent(limited.database, { v: 1, site: "demo", submission: "new" }, makeDeps().deps);
    expect(limitedResult.status).toBe("sent");
    expect(runRow(limited.sqlite, "new", "mail.deliver:ack")?.error).toBe("ack rate limit");

    const failedAck = setup();
    const sent: MailMessage[] = [];
    const result = await runHubEvent(failedAck.database, { v: 1, site: "demo", submission: "fail" }, {
      ...makeDeps().deps,
      deliver: async (message) => { if (message.to[0] === "ada@example.com") throw new Error("visitor mail down"); sent.push(message); return { messageId: "ok" }; },
    });
    expect(result).toMatchObject({ ok: true, status: "sent" });
    expect(runRow(failedAck.sqlite, "fail", "mail.deliver")?.status).toBe("sent");
    expect(runRow(failedAck.sqlite, "fail", "mail.deliver:ack")).toMatchObject({ status: "failed", error: "visitor mail down" });
    expect(sent).toHaveLength(1);
  });

  it("uses the Spanish business profile language for the acknowledgement", async () => {
    const { database, sqlite } = setup();
    seedProfile(sqlite, "cust-1");
    sqlite.prepare("UPDATE business_profiles SET language = 'es-MX' WHERE customer_id = 'cust-1'").run();
    const { deps: d, delivered } = makeDeps();
    await runHubEvent(database, { v: 1, site: "demo", submission: "es" }, d);
    expect(delivered[1]?.subject).toMatch(/^(Recibimos tu mensaje)/);
  });

  it("falls back to the site's forward-to owner address when the account has no Clerk organisation", async () => {
    const { database } = setup();
    const { deps: d, delivered } = makeDeps({
      ownerEmails: async () => [],
      forwardToRecipient: async (siteId) => (siteId === "demo" ? "owner@studio.example" : null),
    });
    const result = await runHubEvent(database, { v: 1, site: "demo", submission: "01HX" }, d);
    expect(result).toMatchObject({ ok: true, status: "sent" });
    expect(delivered).toHaveLength(2);
    expect(delivered[0]!.to).toEqual(["owner@studio.example"]);
  });

  it("prefers verified organisation admins over the site's forward-to address", async () => {
    const { database } = setup();
    const { deps: d, delivered } = makeDeps({ forwardToRecipient: async () => "owner@studio.example" });
    const result = await runHubEvent(database, { v: 1, site: "demo", submission: "01HX" }, d);
    expect(result).toMatchObject({ ok: true, status: "sent" });
    expect(delivered[0]!.to).toEqual(["owner@example.com"]);
  });

  it("drops a recipient that the safe-recipient guard refuses", async () => {
    const { database } = setup();
    const { deps: d, delivered } = makeDeps({
      ownerEmails: async () => [],
      forwardToRecipient: async () => "hello@studio.example",
      safeRecipients: async () => [],
    });
    const result = await runHubEvent(database, { v: 1, site: "demo", submission: "01HX" }, d);
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/verified owner email/);
    expect(delivered).toHaveLength(0);
  });

  it("fails the run when the site does not have the submission", async () => {
    const { database } = setup();
    const { deps: d } = makeDeps({ readSubmission: async () => null });
    const result = await runHubEvent(database, { v: 1, site: "demo", submission: "01HX" }, d);
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/not found/);
  });

  it("refuses an unknown site without reading or sending anything", async () => {
    const { database } = setup();
    const { deps: d, delivered } = makeDeps();
    const result = await runHubEvent(database, { v: 1, site: "nope", submission: "01HX" }, d);
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/unknown site/);
    expect(delivered).toHaveLength(0);
  });

  it("retries failed notifications twice, but never beyond attempt three", async () => {
    const { database } = setup();
    const { deps: d, delivered } = makeDeps({ deliver: async (message) => { delivered.push(message); if (delivered.length === 1) throw new Error("mail down"); return { messageId: "m" }; } });
    expect((await runHubEvent(database, { v: 1, site: "demo", submission: "01HX" }, d)).status).toBe("failed");
    expect((await runHubEvent(database, { v: 1, site: "demo", submission: "01HX" }, d)).status).toBe("sent");
    expect((await runHubEvent(database, { v: 1, site: "demo", submission: "01HX" }, d)).duplicate).toBe(true);
    expect(delivered).toHaveLength(3);
  });

  it("reclaims only stale queued runs; fresh queued and sent runs remain duplicates", async () => {
    const { database, sqlite } = setup();
    const now = Date.parse("2026-12-26T12:00:00Z");
    const insert = sqlite.prepare(
      "INSERT INTO hub_runs (id, site_id, event_type, ref, ability, status, attempts, updated_at) VALUES (?, 'demo', 'form.submitted', ?, 'mail.deliver', ?, 1, ?)",
    );
    for (const [ref, status, updated] of [
      ["fresh", "queued", "2026-12-26T11:59:00.000Z"],
      ["stale", "queued", "2026-12-26T11:44:59.000Z"],
      ["sent", "sent", "2026-12-26T11:00:00.000Z"],
    ] as const) {
      insert.run(ref, ref, status, updated);
    }
    expect(await claim(database, { siteId: "demo", eventType: "form.submitted", ref: "fresh", ability: "mail.deliver" }, now)).toBeNull();
    expect(await claim(database, { siteId: "demo", eventType: "form.submitted", ref: "stale", ability: "mail.deliver" }, now)).toBe("stale");
    expect(await claim(database, { siteId: "demo", eventType: "form.submitted", ref: "sent", ability: "mail.deliver" }, now)).toBeNull();
  });

  it("does not reclaim a failed run at the attempt cap", async () => {
    const { database, sqlite } = setup();
    sqlite
      .prepare(
        "INSERT INTO hub_runs (id, site_id, event_type, ref, ability, status, attempts, updated_at, error) VALUES ('capped', 'demo', 'form.submitted', 'capped', 'mail.deliver', 'failed', 3, ? , 'failure')",
      )
      .run("2026-12-26T11:00:00.000Z");
    expect(await claim(database, {
      siteId: "demo", eventType: "form.submitted", ref: "capped", ability: "mail.deliver",
    }, Date.parse("2026-12-26T12:00:00Z"))).toBeNull();
  });
});

describe("recording an accepted delivery", () => {
  it("retries a transient sent-write failure instead of marking the accepted message failed", async () => {
    const { database, sqlite } = setup();
    const faulty = new FaultedD1(database, (write) => (write === 1 ? "fail" : null));
    const { deps, delivered } = makeDeps();
    const { result } = await deliverOnce(faulty, deps);
    expect(result).toMatchObject({ ok: true, status: "sent" });
    expect(faulty.writes).toBe(2);
    // The provider took the message once; only the bookkeeping write was repeated.
    expect(delivered).toHaveLength(1);
    expect(runRow(sqlite)).toMatchObject({ status: "sent", attempts: 1, error: null });
  });

  it("treats a lost response after a committed update as sent", async () => {
    const { database, sqlite } = setup();
    // The first attempt commits and then reports an error: the row is sent even though the call threw.
    const faulty = new FaultedD1(database, (write) => (write === 1 ? "commit-then-fail" : null));
    const { deps, delivered } = makeDeps();
    const { result } = await deliverOnce(faulty, deps);
    expect(result).toMatchObject({ ok: true, status: "sent" });
    expect(faulty.writes).toBe(1);
    expect(delivered).toHaveLength(1);
    expect(runRow(sqlite)).toMatchObject({ status: "sent", attempts: 1 });
  });

  it("stops after three sent-write attempts and reports uncertain persistence, never failed", async () => {
    const { database, sqlite } = setup();
    const faulty = new FaultedD1(database, () => "fail");
    const { deps, delivered } = makeDeps();
    const { result } = await deliverOnce(faulty, deps);
    expect(result.ok).toBe(false);
    expect(result.status).toBe("uncertain");
    expect(result.error).toBe(UNCERTAIN_PERSISTENCE);
    expect(faulty.writes).toBe(SENT_WRITE_ATTEMPTS);
    expect(delivered).toHaveLength(1);
    // Accepted mail is never written as failed: the row stays claimed, so the sweep's stale
    // recovery — not an immediate resend — decides when it may be tried again.
    expect(runRow(sqlite)).toMatchObject({ status: "queued", attempts: 1, error: null });
    // The wording is ours alone: it cannot carry a visitor, an address or a provider message.
    for (const secret of ["ada@example.com", "owner@example.com", "Ada", "commissions", "D1_ERROR"]) {
      expect(result.error).not.toContain(secret);
    }
  });

  it("does not resend an accepted message on the next notification", async () => {
    const { database } = setup();
    const faulty = new FaultedD1(database, () => "fail");
    const { deps, delivered } = makeDeps();
    await deliverOnce(faulty, deps);
    const again = await runHubEvent(database, { v: 1, site: "demo", submission: "01HX" }, deps);
    expect(again).toMatchObject({ ok: true, duplicate: true });
    // The visitor acknowledgement is a separate ability and still runs; the owner is not mailed twice.
    expect(delivered.filter((message) => message.to[0] === "owner@example.com")).toHaveLength(1);
  });

  it("leaves a rejected delivery failed, retryable and without any sent write", async () => {
    const { database, sqlite } = setup();
    const faulty = new FaultedD1(database, () => "fail");
    const { deps, delivered } = makeDeps({
      deliver: async (message) => { delivered.push(message); throw new Error("provider refused the message"); },
    });
    const { result } = await deliverOnce(faulty, deps);
    expect(result).toMatchObject({ ok: false, status: "failed" });
    expect(result.error).toMatch(/provider refused/);
    // A refusal is not bookkeeping: the sent-write loop is never entered.
    expect(faulty.writes).toBe(0);
    expect(runRow(sqlite)).toMatchObject({ status: "failed", attempts: 1 });
    expect(delivered).toHaveLength(1);
  });
});

describe("the sweep after an uncertain persistence", () => {
  it("does not resend an uncertain run before it is stale, then retries it at least once", async () => {
    const { database, sqlite } = setup();
    const now = Date.parse("2026-12-26T12:00:00Z");
    const { deps, delivered } = makeDeps();
    const key = { siteId: "demo", eventType: "form.submitted" as const, ref: "01HX", ability: "mail.deliver" };
    const runId = await claim(database, key, now);
    if (!runId) throw new Error("the run was not claimed");
    // The provider accepts, but no sent write can be recorded.
    const faulty = new FaultedD1(database, () => "fail");
    const unsure = await deliverHubRun(faulty, { id: "demo", customer_id: "cust-1" }, key, runId, deps);
    expect(unsure).toMatchObject({ ok: false, status: "uncertain", error: UNCERTAIN_PERSISTENCE });
    expect(delivered).toHaveLength(1);
    expect(runRow(sqlite)).toMatchObject({ status: "queued", attempts: 1, error: null });

    // Inside the stale window the sweep neither reclaims it nor sends again.
    const sweepDeps = { ...deps, readPreviews: async () => [] };
    const fresh = await sweepHubDeliveries(database, now + 60_000, sweepDeps);
    expect(fresh.retried).toBe(0);
    expect(delivered).toHaveLength(1);

    // After the stale window the run is an interrupted delivery like any other, so it may be
    // sent a second time. That is the limit of this fix: it does not turn death into exactly-once.
    const later = await sweepHubDeliveries(database, now + STALE_QUEUED_MS + 60_000, sweepDeps);
    expect(later.retried).toBe(1);
    expect(delivered).toHaveLength(2);
    expect(runRow(sqlite)).toMatchObject({ status: "sent", attempts: 2 });
  });
});
