import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The leads join: one site's hub rows and that site's stored messages.
 *
 * The reads are real SQL against the repository's migrations, so the site scoping, the newest-
 * first window and the failure count are the constraints the app ships, not a fake's idea of
 * them. The site API is the only thing mocked: it stands in for the provider's submissions
 * collection, keyed by site id so a read of one site cannot see another's messages.
 */

const state = vi.hoisted(() => ({
  submissions: new Map<string, unknown[]>(),
  calls: [] as string[],
}));

vi.mock("@/lib/env", () => ({ requireSetting: async () => JSON.stringify({ kty: "EC", crv: "P-256", x: "x", y: "y" }), setting: async () => undefined }));
vi.mock("@platform/sites", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@platform/sites")>()),
  siteApi: async (siteId: string, _key: unknown, path: string) => {
    state.calls.push(siteId);
    if (siteId === "offline") throw new Error("offline");
    if (path.includes("submissions/")) return { item: state.submissions.get(siteId)?.find(item => (item as { id: string }).id === path.split("/").pop()) };
    return { items: state.submissions.get(siteId) ?? [] };
  },
}));

import { readFailedOwnerNotifications, readFeedMessages, canReadSubmissions, readInbox } from "@/lib/submissions";
import { readSiteById } from "@/lib/sites";
import { testDatabase } from "./fixtures/fake-d1";

let made: ReturnType<typeof testDatabase>;

function seedSite(id: string, customerId: string, overrides: Partial<{ status: string; provider: string }> = {}): void {
  made.sqlite
    .prepare("INSERT OR IGNORE INTO customers (id, name) VALUES (?, ?)")
    .run(customerId, customerId);
  made.sqlite
    .prepare(
      "INSERT INTO sites (id, customer_id, name, url, status, provider, hosting, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'platform', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')",
    )
    .run(id, customerId, id, `https://${id}.example`, overrides.status ?? "ready", overrides.provider ?? "emdash");
}

function seedRun(siteId: string, ref: string, status: "queued" | "sent" | "failed", ability = "mail.deliver", at = "2026-12-05T10:00:00Z", error: string | null = null): void {
  made.sqlite
    .prepare(
      "INSERT INTO hub_runs (id, site_id, event_type, ref, ability, status, error, attempts, created_at, updated_at) VALUES (?, ?, 'form.submitted', ?, ?, ?, ?, 1, ?, ?)",
    )
    .run(`${siteId}:${ref}:${ability}`, siteId, ref, ability, status, error, at, at);
}

/** A submission as the site stores it: fields is a JSON string, as the booking page writes it. */
function submission(id: string, createdAt: string, data: Record<string, unknown>): unknown {
  return { id, createdAt, data: { form: "booking", page: "/booking/intro", ...data } };
}

beforeEach(() => {
  made = testDatabase();
  state.submissions = new Map();
  state.calls = [];
  seedSite("site-a", "cust-a");
  seedSite("site-b", "cust-b");
});

describe("readFeedMessages", () => {
  it("distinguishes an offline site from an empty inbox", async () => {
    seedSite("offline", "cust-a");
    expect(await readInbox(made.database, (await readSiteById(made.database, "offline"))!)).toEqual({
      messages: [],
      available: false,
      // Unreadable site: no page, so no cursor into one.
      nextCursor: null,
    });
  });
  it("reads only the site it was given, and no other site's messages", async () => {
    seedRun("site-a", "sub-a1", "sent");
    state.submissions.set("site-a", [submission("sub-a1", "2026-12-05T09:59:00Z", { name: "Ada", email: "ada@example.com", message: "Do you deliver to Tulum?" })]);

    // Another account's message, newer, in both records.
    seedRun("site-b", "sub-b1", "sent", "mail.deliver", "2026-12-06T10:00:00Z");
    state.submissions.set("site-b", [submission("sub-b1", "2026-12-06T09:59:00Z", { name: "Bob", email: "bob@elsewhere.example", message: "Secret" })]);

    const messages = await readFeedMessages(made.database, (await readSiteById(made.database, "site-a"))!);

    expect(messages.map((message) => message.ref)).toEqual(["sub-a1"]);
    expect(messages[0]!.from).toBe("Ada");
    expect(state.calls).toEqual(["site-a"]);
    expect(JSON.stringify(messages)).not.toContain("elsewhere.example");
  });

  it("carries the requested slot, the visitor's address and the whole message", async () => {
    seedRun("site-a", "sub-book", "sent");
    state.submissions.set("site-a", [
      submission("sub-book", "2026-12-07T08:00:00Z", {
        name: "Ada",
        email: "ada@example.com",
        message: "A first line\nAnd a second line, with the notes.",
        fields: JSON.stringify({ booking_id: "intro", preferred_date: "2027-01-12", preferred_time: "09:30" }),
      }),
    ]);

    const [message] = await readFeedMessages(made.database, (await readSiteById(made.database, "site-a"))!);

    expect(message!.booking).toEqual({ date: "2027-01-12", time: "09:30" });
    expect(message!.email).toBe("ada@example.com");
    expect(message!.message).toBe("A first line\nAnd a second line, with the notes.");
    expect(message!.line).toBe("A first line");
    // The arrival time, not the notification time.
    expect(message!.at).toBe("2026-12-07T08:00:00Z");
  });

  it("treats an impossible date as no booking rather than an error", async () => {
    seedRun("site-a", "sub-bad", "sent");
    state.submissions.set("site-a", [
      submission("sub-bad", "2026-12-07T08:00:00Z", { name: "Ada", message: "Notes", fields: JSON.stringify({ booking_id: "intro", preferred_date: "2027-13-01", preferred_time: "09:30" }) }),
    ]);

    const [message] = await readFeedMessages(made.database, (await readSiteById(made.database, "site-a"))!);

    expect(message!.booking).toBeNull();
  });

  it("shows a delivered notification as sent, never as an inbox delivery", async () => {
    seedRun("site-a", "sub-sent", "sent");
    state.submissions.set("site-a", [submission("sub-sent", "2026-12-07T08:00:00Z", { name: "Ada", email: "ada@example.com", message: "Hello" })]);

    const [message] = await readFeedMessages(made.database, (await readSiteById(made.database, "site-a"))!);

    expect(message!.status).toBe("sent");
  });

  it("marks a stored message with no hub row as received, not as a missing notification", async () => {
    // Fewer than a full window, so the join covers every stored message.
    seedRun("site-a", "sub-older", "sent", "mail.deliver", "2026-12-06T10:00:00Z");
    state.submissions.set("site-a", [
      submission("sub-older", "2026-12-06T09:59:00Z", { name: "Ada", message: "Older" }),
      submission("sub-new", "2026-12-07T09:59:00Z", { name: "Ada", email: "ada@example.com", message: "Newer" }),
    ]);

    const messages = await readFeedMessages(made.database, (await readSiteById(made.database, "site-a"))!);

    expect(messages[0]!.ref).toBe("sub-new");
    expect(messages[0]!.status).toBe("received");
    expect(messages[1]!.status).toBe("sent");
  });

  it("retains an older first-page message with no notification record at any age", async () => {
    // A full window of hub rows, all newer than this stored message.
    for (let index = 0; index < 30; index += 1) {
      seedRun("site-a", `sub-${index}`, "sent", "mail.deliver", `2026-12-07T${String(10 + Math.floor(index / 10)).padStart(2, "0")}:${String(index % 10).padStart(2, "0")}:00Z`);
    }
    state.submissions.set("site-a", [
      submission("sub-ancient", "2026-01-01T00:00:00Z", { name: "Ada", message: "From last year" }),
    ]);

    const messages = await readFeedMessages(made.database, (await readSiteById(made.database, "site-a"))!);

    expect(messages.find(message => message.ref === "sub-ancient")?.status).toBe("received");
    expect(messages).toHaveLength(31);
  });

  it("still reports the hub rows when the site's words cannot be read", async () => {
    seedSite("site-w", "cust-w", { provider: "worker" });
    seedRun("site-w", "sub-w", "sent");
    state.submissions.set("site-w", [submission("sub-w", "2026-12-07T08:00:00Z", { name: "Ada", email: "ada@example.com", message: "Not readable" })]);

    const site = (await readSiteById(made.database, "site-w"))!;
    const messages = await readFeedMessages(made.database, site);

    expect(canReadSubmissions(site)).toBe(false);
    expect(state.calls).toEqual([]);
    expect(messages).toHaveLength(1);
    expect(messages[0]!.from).toBe("A visitor");
    expect(messages[0]!.email).toBeNull();
    expect(messages[0]!.message).toBe("");
    expect(messages[0]!.preview).toBe(false);
  });
});

describe("readFailedOwnerNotifications", () => {
  it("counts the owner's failed emails however old, and never the visitor's acknowledgement", async () => {
    // 31 newer rows push this failure out of the feed's window.
    for (let index = 0; index < 31; index += 1) {
      seedRun("site-a", `sub-${index}`, "sent", "mail.deliver", `2026-12-07T10:${String(index).padStart(2, "0")}:00Z`);
    }
    seedRun("site-a", "sub-old-failure", "failed", "mail.deliver", "2026-01-01T00:00:00Z", "connector refused the address");
    seedRun("site-a", "sub-ack", "failed", "mail.deliver:ack", "2026-12-07T10:31:00Z");
    seedRun("site-b", "sub-b", "failed", "mail.deliver", "2026-12-07T10:32:00Z");

    const count = await readFailedOwnerNotifications(made.database, (await readSiteById(made.database, "site-a"))!);

    expect(count).toBe(1);
    state.submissions.set("site-a", [submission("sub-old-failure", "2026-01-01T00:00:00Z", { message: "Old request" })]);
    const inbox = await readInbox(made.database, (await readSiteById(made.database, "site-a"))!, 1);
    expect(inbox.messages).toMatchObject([{ message: "Old request", status: "failed", error: null }]);
  });

  it("is zero for a site whose emails went out", async () => {
    seedRun("site-a", "sub-sent", "sent");
    expect(await readFailedOwnerNotifications(made.database, (await readSiteById(made.database, "site-a"))!)).toBe(0);
  });
});

describe("canReadSubmissions", () => {
  it("is true only for a ready site served by the CMS", async () => {
    expect(canReadSubmissions((await readSiteById(made.database, "site-a"))!)).toBe(true);
    seedSite("site-wix", "cust-a", { provider: "wix" });
    expect(canReadSubmissions((await readSiteById(made.database, "site-wix"))!)).toBe(false);
  });
});
