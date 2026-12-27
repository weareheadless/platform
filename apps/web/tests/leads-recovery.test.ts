import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Leads recovery: a form message whose owner notification could not be sent must stay visible
 * until it is sent, and then stop being a problem.
 *
 * These run the real handler and the real sweep against the repository's migrations, so the
 * claim key, the attempt fence and the sweep's retry window are the shipped constraints. Only
 * the outside world is mocked: the site's stored submissions and the mail connector. A
 * delivery "refused" is the connector throwing, exactly what `deliverHubRun` records as a
 * failed run.
 */

const state = vi.hoisted(() => ({
  items: new Map<string, Array<{ id: string; createdAt: string; data: Record<string, unknown> }>>(),
}));

vi.mock("@/lib/env", () => ({
  requireSetting: async () => JSON.stringify({ kty: "EC", crv: "P-256", x: "x", y: "y" }),
  setting: async () => undefined,
}));

vi.mock("@platform/sites", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@platform/sites")>()),
  siteApi: async (siteId: string, _key: unknown, path: string) => {
    const stored = state.items.get(siteId) ?? [];
    const clean = path.split("?")[0]!;
    if (clean.includes("/submissions/")) {
      const id = decodeURIComponent(clean.slice(clean.lastIndexOf("/") + 1));
      return { item: stored.find((item) => item.id === id) };
    }
    return { items: stored };
  },
}));

import type { MailMessage } from "@/lib/hub/abilities";
import { runHubEvent, type HubDeps } from "@/lib/hub/events";
import type { Submission } from "@/lib/hub/rules";
import { sweepHubDeliveries, type HubSweepDeps } from "@/lib/hub/sweep";
import { readFailedOwnerNotifications, readInbox } from "@/lib/submissions";
import { readSiteById } from "@/lib/sites";
import { testDatabase } from "./fixtures/fake-d1";

const OWNER = "owner@example.com";
const VISITOR = "ada@example.com";
const T0 = new Date("2026-12-26T12:00:00Z");
const MINUTE = 60_000;
/** The second-precision UTC shape the tables store. */
const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

type Stored = { id: string; createdAt: string; data: Record<string, unknown> };
type Preview = { id?: string; data?: Record<string, unknown> };

let made: ReturnType<typeof testDatabase>;

function seedSite(id: string, customerId: string, customerName: string): void {
  made.sqlite
    .prepare("INSERT OR IGNORE INTO customers (id, name) VALUES (?, ?)")
    .run(customerId, customerName);
  made.sqlite
    .prepare(
      "INSERT INTO sites (id, customer_id, name, url, status, provider, hosting, created_at, updated_at) VALUES (?, ?, ?, ?, 'ready', 'emdash', 'platform', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')",
    )
    .run(id, customerId, customerName, `https://${id}.example`);
}

function seedRun(siteId: string, ref: string, status: "queued" | "sent" | "failed", ability = "mail.deliver", at = iso(T0.getTime()), error: string | null = null): void {
  made.sqlite
    .prepare(
      "INSERT INTO hub_runs (id, site_id, event_type, ref, ability, status, error, attempts, created_at, updated_at) VALUES (?, ?, 'form.submitted', ?, ?, ?, ?, 1, ?, ?)",
    )
    .run(`${siteId}:${ref}:${ability}`, siteId, ref, ability, status, error, at, at);
}

/** A submission as the site stores it: `fields` is a JSON string, as the booking page writes it. */
function store(siteId: string, id: string, createdAt: string, data: Record<string, unknown> = {}): void {
  const list = state.items.get(siteId) ?? [];
  list.push({
    id,
    createdAt,
    data: {
      form: "contact",
      page: "/contact",
      name: "Ada",
      email: VISITOR,
      message: "Please call me back.",
      fields: "{}",
      ...data,
    },
  });
  state.items.set(siteId, list);
}

/** The submission the hub reads back, in the shape `deliverHubRun` expects. */
function submissionFor(siteId: string, id: string): Submission | null {
  const item = (state.items.get(siteId) ?? []).find((candidate) => candidate.id === id);
  if (!item) return null;
  let fields: Record<string, string> = {};
  try {
    const parsed = JSON.parse(String(item.data.fields ?? "{}")) as Record<string, unknown>;
    fields = Object.fromEntries(Object.entries(parsed).map(([key, value]) => [key, String(value)]));
  } catch {
    fields = {};
  }
  return {
    id,
    form: String(item.data.form ?? ""),
    page: String(item.data.page ?? ""),
    name: String(item.data.name ?? ""),
    email: String(item.data.email ?? ""),
    message: String(item.data.message ?? ""),
    fields,
  };
}

/**
 * The hub's outside world with a switch for the connector: `broken` receives each message and
 * answers whether this delivery is refused. A refusal fails the run, as the connector would.
 */
function hubDeps(sent: MailMessage[], broken: (message: MailMessage) => boolean = () => false): HubDeps {
  return {
    readSubmission: async (siteId, id) => submissionFor(siteId, id),
    ownerEmails: async () => [OWNER],
    deliver: async (message) => {
      if (broken(message)) throw new Error("the mail connector refused the message");
      sent.push(message);
      return { messageId: `m-${sent.length}` };
    },
  };
}

function sweepDeps(
  sent: MailMessage[],
  broken: (message: MailMessage) => boolean = () => false,
  readPreviews: (siteId: string) => Promise<Preview[]> = async () => [],
): HubSweepDeps {
  return { ...hubDeps(sent, broken), readPreviews };
}

const ownerMail = (sent: MailMessage[]) => sent.filter((mail) => mail.to.includes(OWNER));
const visitorMail = (sent: MailMessage[]) => sent.filter((mail) => mail.to.includes(VISITOR));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(T0);
  made = testDatabase();
  state.items = new Map();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("a failed owner notification", () => {
  it("is counted on Today and listed in the failed inbox, with the message the visitor sent", async () => {
    seedSite("site-a", "cust-a", "Studio A");
    const booking = JSON.stringify({ booking_id: "intro", preferred_date: "2027-01-12", preferred_time: "09:30" });
    store("site-a", "sub-book", "2026-12-26T11:59:00Z", { message: "A first line\nA second line.", fields: booking });

    const sent: MailMessage[] = [];
    const result = await runHubEvent(
      made.database,
      { v: 1, site: "site-a", submission: "sub-book" },
      hubDeps(sent, (mail) => mail.to.includes(OWNER)),
    );

    expect(result).toMatchObject({ ok: false, status: "failed" });
    // The acknowledgement is a different ability and still went out; only the owner's mail failed.
    expect(ownerMail(sent)).toHaveLength(0);
    expect(visitorMail(sent)).toHaveLength(1);

    const site = (await readSiteById(made.database, "site-a"))!;
    expect(await readFailedOwnerNotifications(made.database, site)).toBe(1);

    const failurePage = await readInbox(made.database, site, 1);
    expect(failurePage.available).toBe(true);
    expect(failurePage.messages).toMatchObject([
      {
        ref: "sub-book",
        status: "failed",
        error: null,
        from: "Ada",
        email: VISITOR,
        line: "A first line",
        message: "A first line\nA second line.",
        booking: { date: "2027-01-12", time: "09:30" },
        preview: true,
      },
    ]);
    // The connector's raw error is ours, never the owner's.
    expect(JSON.stringify(failurePage.messages)).not.toContain("connector refused");
  });
});

describe("after the owner's mail is delivered", () => {
  it("clears the failure and sends one calendar booking for the requested date and time", async () => {
    seedSite("site-a", "cust-a", "Studio A");
    const booking = JSON.stringify({ booking_id: "intro", preferred_date: "2027-01-12", preferred_time: "09:30" });
    store("site-a", "sub-book", "2026-12-26T11:59:00Z", {
      form: "booking",
      page: "/booking/intro",
      message: "A first line\nA second line.",
      fields: booking,
    });

    const sent: MailMessage[] = [];
    let refuseOwner = true;
    const broken = (mail: MailMessage) => refuseOwner && mail.to.includes(OWNER);

    await runHubEvent(made.database, { v: 1, site: "site-a", submission: "sub-book" }, hubDeps(sent, broken));
    const site = (await readSiteById(made.database, "site-a"))!;
    expect(await readFailedOwnerNotifications(made.database, site)).toBe(1);

    refuseOwner = false;
    const recovered = await sweepHubDeliveries(
      made.database,
      T0.getTime() + 6 * MINUTE,
      sweepDeps(sent, broken),
    );
    expect(recovered.retried).toBe(1);

    const owners = ownerMail(sent);
    expect(owners).toHaveLength(1);
    const mail = owners[0]!;
    expect(mail.to).toEqual([OWNER]);
    expect(mail.subject).toBe("Booking request from Ada for 2027-01-12 09:30 — Studio A");
    expect(mail.attachments).toHaveLength(1);
    expect(mail.attachments![0]).toMatchObject({
      filename: "booking.ics",
      type: "text/calendar; charset=utf-8",
    });
    const calendar = atob(mail.attachments![0]!.content);
    expect(calendar).toContain("UID:site-a-sub-book@weareheadless.com");
    expect(calendar).toContain("DTSTART:20270112T093000");
    expect(calendar).toContain("DTEND:20270112T103000");
    expect(calendar).toContain(`ATTENDEE;RSVP=FALSE:mailto:${VISITOR}`);
    expect(calendar).not.toContain("METHOD:");

    expect(await readFailedOwnerNotifications(made.database, site)).toBe(0);
    expect((await readInbox(made.database, site, 1)).messages).toEqual([]);
    expect((await readInbox(made.database, site)).messages).toMatchObject([
      { ref: "sub-book", status: "sent", booking: { date: "2027-01-12", time: "09:30" }, preview: true },
    ]);

    // A later sweep has nothing to retry, so the owner's inbox gains no second email.
    await sweepHubDeliveries(made.database, T0.getTime() + 12 * MINUTE, sweepDeps(sent));
    expect(ownerMail(sent)).toHaveLength(1);

    expect(
      made.sqlite
        .prepare("SELECT status, attempts FROM hub_runs WHERE site_id = ? AND ref = ? AND ability = 'mail.deliver'")
        .get("site-a", "sub-book"),
    ).toMatchObject({ status: "sent", attempts: 2 });
  });

  it("acknowledges the visitor exactly once however many sweeps run", async () => {
    seedSite("site-a", "cust-a", "Studio A");
    store("site-a", "sub-book", "2026-12-26T11:59:00Z");

    const sent: MailMessage[] = [];
    let refuseAll = true;
    const broken = () => refuseAll;
    await runHubEvent(made.database, { v: 1, site: "site-a", submission: "sub-book" }, hubDeps(sent, broken));
    expect(ownerMail(sent)).toHaveLength(0);
    expect(visitorMail(sent)).toHaveLength(0);

    refuseAll = false;
    const at = (minutes: number) => T0.getTime() + minutes * MINUTE;
    for (const minutes of [6, 12, 18]) {
      const result = await sweepHubDeliveries(made.database, at(minutes), sweepDeps(sent, broken));
      expect(result.retried).toBe(minutes === 6 ? 2 : 0);
    }

    expect(ownerMail(sent)).toHaveLength(1);
    expect(visitorMail(sent)).toHaveLength(1);
    expect(visitorMail(sent)[0]?.subject).toBe("We received your message — Studio A");

    expect(
      made.sqlite
        .prepare("SELECT ability, status, attempts FROM hub_runs WHERE site_id = ? AND ref = ? ORDER BY ability")
        .all("site-a", "sub-book"),
    ).toEqual([
      { ability: "mail.deliver", status: "sent", attempts: 2 },
      { ability: "mail.deliver:ack", status: "sent", attempts: 2 },
    ]);
  });
});

describe("a stored message whose notification never ran", () => {
  it("recovers an interruption after owner delivery without sending the owner another email", async () => {
    seedSite("site-a", "cust-a", "Studio A");
    store("site-a", "sub-ack", "2026-12-26T11:57:00Z", {
      received_at: iso(T0.getTime() - 3 * MINUTE),
    });
    const sent: MailMessage[] = [];
    const deps = sweepDeps(sent, () => false, async siteId => state.items.get(siteId) ?? []);
    await runHubEvent(made.database, { v: 1, site: "site-a", submission: "sub-ack" }, deps);
    // Recreate the durable state at the interruption: only the owner send has finished.
    made.sqlite.prepare("DELETE FROM hub_runs WHERE ability = 'mail.deliver:ack'").run();
    sent.length = 0;
    await sweepHubDeliveries(made.database, T0.getTime(), deps);
    await sweepHubDeliveries(made.database, T0.getTime() + MINUTE, deps);
    expect(ownerMail(sent)).toHaveLength(0);
    expect(visitorMail(sent)).toHaveLength(1);
  });

  it("is recovered by the sweep and then stops being missing", async () => {
    seedSite("site-a", "cust-a", "Studio A");
    store("site-a", "sub-miss", "2026-12-26T11:57:00Z", {
      received_at: iso(T0.getTime() - 3 * MINUTE),
    });

    const sent: MailMessage[] = [];
    const previews = async (siteId: string) => state.items.get(siteId) ?? [];

    const recovered = await sweepHubDeliveries(
      made.database,
      T0.getTime(),
      sweepDeps(sent, () => false, previews),
    );
    expect(recovered.missing).toBe(1);
    expect(ownerMail(sent)).toHaveLength(1);
    expect(ownerMail(sent)[0]?.subject).toBe("New message from Ada — Studio A");

    const site = (await readSiteById(made.database, "site-a"))!;
    expect(await readFailedOwnerNotifications(made.database, site)).toBe(0);
    expect((await readInbox(made.database, site)).messages).toMatchObject([
      { ref: "sub-miss", status: "sent", preview: true, message: "Please call me back." },
    ]);

    const again = await sweepHubDeliveries(
      made.database,
      T0.getTime() + 2 * MINUTE,
      sweepDeps(sent, () => false, previews),
    );
    expect(again.missing).toBe(0);
    expect(ownerMail(sent)).toHaveLength(1);
  });
});

describe("failures on one site", () => {
  it("do not reach another site's Today count or failed inbox", async () => {
    seedSite("site-a", "cust-a", "Studio A");
    seedSite("site-b", "cust-b", "Studio B");
    store("site-a", "sub-a", "2026-12-26T11:00:00Z", { message: "Site A only" });
    store("site-b", "sub-b", "2026-12-26T11:30:00Z", { message: "Site B only" });

    seedRun("site-a", "sub-a", "failed", "mail.deliver", iso(T0.getTime() - 60 * MINUTE), "the address was refused");
    seedRun("site-b", "sub-b", "sent", "mail.deliver", iso(T0.getTime() - 30 * MINUTE));

    const siteA = (await readSiteById(made.database, "site-a"))!;
    const siteB = (await readSiteById(made.database, "site-b"))!;

    expect(await readFailedOwnerNotifications(made.database, siteA)).toBe(1);
    expect(await readFailedOwnerNotifications(made.database, siteB)).toBe(0);

    const failuresA = await readInbox(made.database, siteA, 1);
    expect(failuresA.messages.map((message) => message.ref)).toEqual(["sub-a"]);
    expect(failuresA.messages[0]).toMatchObject({ status: "failed", error: null });
    expect((await readInbox(made.database, siteB, 1)).messages).toEqual([]);

    const inboxA = await readInbox(made.database, siteA);
    expect(inboxA.messages.map((message) => message.ref)).toEqual(["sub-a"]);
    expect(JSON.stringify(inboxA)).not.toContain("Site B only");

    const inboxB = await readInbox(made.database, siteB);
    expect(inboxB.messages).toMatchObject([{ ref: "sub-b", status: "sent", message: "Site B only" }]);
  });
});
