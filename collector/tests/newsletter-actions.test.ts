import { describe, expect, it } from "vitest";

import {
  applyNewsletterAction,
  subscriberListsFromEmails,
  type HubspotAnswer,
  type HubspotEmailBody,
  type NewsletterAction,
  type NewsletterActionClient,
} from "../src/newsletter-actions";

const ACTION: NewsletterAction = {
  id: "na_fixture",
  customerId: "fixture-account",
  siteId: "fixture-site",
  groupKey: "newsletter-2026-12-28",
  portal: "fixture-portal",
  chosenItemId: "item-a",
  chosenExternalId: "draft-a",
  chosenExpectedUpdatedAt: "2026-12-28T14:01:10.345Z",
  otherItemId: "item-b",
  otherExternalId: "draft-b",
  otherExpectedUpdatedAt: "2026-12-28T14:02:16.260Z",
  status: "sending",
};

class FakeHubspot implements NewsletterActionClient {
  emails = new Map<string, HubspotEmailBody>();
  calls: { method: "get" | "update" | "delete" | "list"; id?: string; payload?: Record<string, unknown> }[] = [];
  failsUpdateStatus: number | null = null;
  archiveMakesNotFound = true;

  constructor() {
    this.emails.set("draft-a", {
      id: "draft-a",
      state: "DRAFT",
      isPublished: false,
      updatedAt: ACTION.chosenExpectedUpdatedAt,
      to: { contactIds: { include: ["c1"] }, contactLists: { include: [], exclude: [] } },
    });
    this.emails.set("draft-b", {
      id: "draft-b",
      state: "DRAFT",
      isPublished: false,
      updatedAt: ACTION.otherExpectedUpdatedAt,
      to: { contactLists: { include: [], exclude: [] } },
    });
    this.emails.set("sent-1", {
      id: "sent-1",
      state: "PUBLISHED",
      isPublished: true,
      publishedAt: "2026-12-24T14:30:49Z",
      to: { contactLists: { include: ["list-old"] } },
    });
    this.emails.set("sent-2", {
      id: "sent-2",
      state: "PUBLISHED",
      isPublished: true,
      publishedAt: "2026-12-22T22:35:23Z",
      to: { contactLists: { include: ["list-older"] } },
    });
  }

  async getEmail(id: string): Promise<HubspotAnswer> {
    this.calls.push({ method: "get", id });
    const email = this.emails.get(id);
    return email ? { ok: true, status: 200, body: email } : { ok: false, status: 404 };
  }

  async updateEmail(id: string, payload: Record<string, unknown>): Promise<HubspotAnswer> {
    this.calls.push({ method: "update", id, payload });
    if (this.failsUpdateStatus) return { ok: false, status: this.failsUpdateStatus };
    const email = this.emails.get(id);
    if (!email) return { ok: false, status: 404 };
    const to = payload.to as HubspotEmailBody["to"];
    this.emails.set(id, {
      ...email,
      ...payload,
      to,
      updatedAt: "2026-12-30T12:00:00.000Z",
    } as HubspotEmailBody);
    return { ok: true, status: 200, body: this.emails.get(id) };
  }

  async deleteEmail(id: string): Promise<HubspotAnswer> {
    this.calls.push({ method: "delete", id });
    const email = this.emails.get(id);
    if (!email) return { ok: true, status: 204 };
    if (this.archiveMakesNotFound) this.emails.delete(id);
    else this.emails.set(id, { ...email, archived: true });
    return { ok: true, status: 204 };
  }

  async listEmails(): Promise<HubspotAnswer> {
    this.calls.push({ method: "list" });
    return { ok: true, status: 200, body: { results: [...this.emails.values()] } };
  }
}

describe("subscriber list from previous sends", () => {
  it("takes the latest published send's list, ignoring drafts and the week's own drafts", () => {
    const list = subscriberListsFromEmails(
      [
        { id: "d1", state: "DRAFT", to: { contactLists: { include: ["wrong"] } } },
        { id: "s1", state: "PUBLISHED", publishedAt: "2026-12-22T22:35:23Z", to: { contactLists: { include: ["old"] } } },
        { id: "s2", state: "PUBLISHED", publishedAt: "2026-12-24T14:30:49Z", to: { contactLists: { include: ["target"] } } },
      ],
      ["draft-a", "draft-b"],
    );
    expect(list).toEqual(["target"]);
  });

  it("returns nothing when no earlier send names a list, never a guessed list id", () => {
    expect(subscriberListsFromEmails([{ id: "d", state: "DRAFT", to: { contactLists: { include: ["x"] } } }], [])).toEqual([]);
  });
});

describe("applying one owner newsletter pick", () => {
  it("sets the list the previous sends used on the chosen draft, archives the other and reads both back", async () => {
    const hubspot = new FakeHubspot();
    const result = await applyNewsletterAction(ACTION, hubspot, { now: () => new Date("2026-12-30T12:01:00Z") });
    expect(result).toMatchObject({
      id: "na_fixture",
      status: "succeeded",
      code: "picked_ready",
      state: "DRAFT",
      appliedListId: "list-old",
      resultUpdatedAt: "2026-12-30T12:00:00.000Z",
      otherArchivedAt: "2026-12-30T12:01:00.000Z",
    });
    const patch = hubspot.calls.find((call) => call.method === "update");
    expect((patch?.payload?.to as { contactLists: { include: string[] } }).contactLists.include).toEqual(["list-old"]);
    expect(hubspot.emails.has("draft-b")).toBe(false);
    expect((hubspot.emails.get("draft-a")?.to as { contactLists: { include: string[] } }).contactLists.include).toEqual(["list-old"]);
  });

  it("refuses the exact-artifact mismatch before changing either draft", async () => {
    const hubspot = new FakeHubspot();
    const changed = { ...hubspot.emails.get("draft-a")!, updatedAt: "2026-12-30T11:59:00.000Z" };
    hubspot.emails.set("draft-a", changed);
    const result = await applyNewsletterAction(ACTION, hubspot);
    expect(result).toMatchObject({ status: "failed", code: "stale_artifact" });
    expect(hubspot.calls.some((call) => call.method === "update" || call.method === "delete")).toBe(false);
    expect(hubspot.emails.has("draft-b")).toBe(true);
  });

  it("a retried pull after the update's answer was lost reads the applied list back and finishes the archive without a second update", async () => {
    const hubspot = new FakeHubspot();
    await applyNewsletterAction(ACTION, hubspot, { now: () => new Date("2026-12-30T12:01:00Z") });
    // Put the other draft back as if the request died just after the update and before the archive.
    hubspot.emails.set("draft-b", {
      id: "draft-b",
      state: "DRAFT",
      updatedAt: ACTION.otherExpectedUpdatedAt,
      to: { contactLists: { include: [], exclude: [] } },
    });
    const updatesBefore = hubspot.calls.filter((call) => call.method === "update").length;
    const retry = await applyNewsletterAction(ACTION, hubspot, { now: () => new Date("2026-12-30T12:06:00Z") });
    expect(retry).toMatchObject({ status: "succeeded", code: "already_picked" });
    expect(hubspot.calls.filter((call) => call.method === "update")).toHaveLength(updatesBefore);
    expect(hubspot.emails.has("draft-b")).toBe(false);
  });

  it("reports uncertain on a 5xx update so the next pull can read it back, never claims success", async () => {
    const hubspot = new FakeHubspot();
    hubspot.failsUpdateStatus = 503;
    const result = await applyNewsletterAction(ACTION, hubspot);
    expect(result).toMatchObject({ status: "uncertain", code: "uncertain" });
    expect((hubspot.emails.get("draft-a")?.to as { contactLists: { include: string[] } }).contactLists.include).toEqual([]);
  });

  it("fails with no_subscriber_list when no previous send names a list", async () => {
    const hubspot = new FakeHubspot();
    hubspot.emails.delete("sent-1");
    hubspot.emails.delete("sent-2");
    const result = await applyNewsletterAction(ACTION, hubspot);
    expect(result).toMatchObject({ status: "failed", code: "no_subscriber_list" });
    expect(hubspot.calls.some((call) => call.method === "update" || call.method === "delete")).toBe(false);
  });
});
