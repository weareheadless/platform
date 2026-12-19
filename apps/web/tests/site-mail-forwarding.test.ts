import { beforeEach, describe, expect, it } from "vitest";

import type { D1Database } from "@/lib/d1";
import {
  destinationVerified,
  filterSafeRecipients,
  forwardToAddress,
  parseForwardingAddresses,
  readSiteMailForwarding,
  saveSiteMailForwarding,
  sweepMailForwarding,
  type DestinationAddress,
  type MailForwardingApi,
  type RoutingRule,
} from "@/lib/site-mail-forwarding";
import { seedCustomer, testDatabase } from "./fixtures/fake-d1";

/**
 * Site mail forwarding: the dashboard turns an owner's forward-to address into one Cloudflare
 * destination address and enabled forwarding rules, refuses zones where Email Routing is not
 * enabled, persists only identity on the existing provisioning row, and reads the live state back.
 * The hub's recipient guard drops a same-domain address that routes into a legacy Worker.
 */

type FakeApiState = {
  zones: Map<string, string>;
  routing: Map<string, { enabled: boolean; status?: string }>;
  destinations: DestinationAddress[];
  rules: Map<string, RoutingRule[]>;
  nextId: number;
};

function fakeApi(state: FakeApiState): MailForwardingApi & { calls: string[] } {
  const calls: string[] = [];
  const id = () => `id-${++state.nextId}`;
  return {
    calls,
    async findZone(domain) {
      calls.push(`findZone:${domain}`);
      const zone = state.zones.get(domain);
      return zone ? { id: zone, name: domain } : null;
    },
    async routing(zoneId) {
      calls.push(`routing:${zoneId}`);
      return state.routing.get(zoneId) ?? { enabled: false, status: "unconfigured" };
    },
    async listDestinations() {
      calls.push("listDestinations");
      return state.destinations.map((entry) => ({ ...entry }));
    },
    async createDestination(email) {
      calls.push(`createDestination:${email}`);
      const created: DestinationAddress = { id: id(), email, verified: null, status: "pending" };
      state.destinations.push(created);
      return { ...created };
    },
    async listRules(zoneId) {
      calls.push(`listRules:${zoneId}`);
      return (state.rules.get(zoneId) ?? []).map((rule) => ({ ...rule }));
    },
    async createRule(zoneId, rule) {
      calls.push(`createRule:${zoneId}:${rule.matchers[0]?.value}`);
      const created: RoutingRule = { id: id(), ...rule };
      state.rules.set(zoneId, [...(state.rules.get(zoneId) ?? []), created]);
      return created;
    },
    async updateRule(zoneId, ruleId, rule) {
      calls.push(`updateRule:${zoneId}:${ruleId}`);
      const rules = state.rules.get(zoneId) ?? [];
      const updated: RoutingRule = { id: ruleId, ...rule };
      state.rules.set(zoneId, rules.map((entry) => (entry.id === ruleId ? updated : entry)));
      return updated;
    },
    async deleteRule(zoneId, ruleId) {
      calls.push(`deleteRule:${zoneId}:${ruleId}`);
      state.rules.set(zoneId, (state.rules.get(zoneId) ?? []).filter((entry) => entry.id !== ruleId));
    },
  };
}

let database: D1Database;
let apiState: FakeApiState;
let api: ReturnType<typeof fakeApi>;

beforeEach(() => {
  const made = testDatabase();
  database = made.database;
  seedCustomer(made.sqlite, "cust-a");
  made.sqlite
    .prepare("INSERT INTO sites (id, customer_id, name, url, status, provider, domain, domain_status) VALUES ('site-a', 'cust-a', 'Fixture Site', 'https://site-a.weareheadless.site', 'ready', 'emdash', 'fixture.example', 'active')")
    .run();
  apiState = { zones: new Map([["fixture.example", "zone-1"]]), routing: new Map([["zone-1", { enabled: true, status: "ready" }]]), destinations: [], rules: new Map(), nextId: 0 };
  api = fakeApi(apiState);
});

describe("forwarding address parsing", () => {
  it("always includes hello@domain and accepts local parts or full addresses on that domain", () => {
    expect(parseForwardingAddresses("Fixture.Example", "info, sales@fixture.example, hello@fixture.example")).toEqual([
      "hello@fixture.example",
      "info@fixture.example",
      "sales@fixture.example",
    ]);
  });

  it("refuses an address on another domain, an invalid address or too many addresses", () => {
    expect(() => parseForwardingAddresses("fixture.example", "someone@else.example")).toThrow(/must be on fixture\.example/);
    expect(() => parseForwardingAddresses("fixture.example", "bad..dots")).toThrow(/not a valid/);
    expect(() => parseForwardingAddresses("fixture.example", Array.from({ length: 25 }, (_, index) => `a${index}`).join(","))).toThrow(/at most 20/);
  });
});

function legacyHelloRule(): RoutingRule {
  return {
    id: "legacy",
    name: "HelloAda hello@fixture.example",
    enabled: true,
    matchers: [{ type: "literal", field: "to", value: "hello@fixture.example" }],
    actions: [{ type: "worker", value: ["legacy-worker"] }],
  };
}

describe("saving site mail forwarding", () => {
  it("creates the destination but leaves the existing rule alone until Cloudflare reports it verified", async () => {
    apiState.rules.set("zone-1", [legacyHelloRule()]);
    const saved = await saveSiteMailForwarding(database, "cust-a", "site-a", { forwardTo: "Owner@Example.com", extraAddresses: "info" }, { api });
    expect(saved).toMatchObject({
      forwardTo: "owner@example.com",
      addresses: ["hello@fixture.example", "info@fixture.example"],
      status: "pending",
      waitingFor: "owner@example.com",
    });
    expect(apiState.destinations).toEqual([expect.objectContaining({ email: "owner@example.com", verified: null, status: "pending" })]);
    // The live legacy rule is not touched while the destination is unverified (mail would drop).
    expect(api.calls.some((call) => call.startsWith("updateRule:") || call.startsWith("createRule:"))).toBe(false);
    expect(apiState.rules.get("zone-1")!.find((rule) => rule.id === "legacy")).toEqual(legacyHelloRule());

    // The settings read says waiting for the owner to confirm.
    const waiting = await readSiteMailForwarding(database, "cust-a", "site-a", { api });
    expect(waiting).toMatchObject({ status: "pending", waitingFor: "owner@example.com", error: null });
    expect(apiState.rules.get("zone-1")!.find((rule) => rule.id === "legacy")).toEqual(legacyHelloRule());

    // Once Cloudflare reports the destination verified, the next settings page load swaps the rule.
    apiState.destinations[0] = { ...apiState.destinations[0]!, verified: "2026-12-18T10:00:00Z", status: "verified" };
    const active = await readSiteMailForwarding(database, "cust-a", "site-a", { api });
    expect(active).toMatchObject({ status: "active", waitingFor: null, error: null, state: "done" });
    const rules = apiState.rules.get("zone-1")!;
    expect(rules.find((rule) => rule.id === "legacy")).toMatchObject({
      name: "Site mail hello@fixture.example",
      enabled: true,
      actions: [{ type: "forward", value: ["owner@example.com"] }],
    });
    expect(rules.find((rule) => rule.name === "Site mail info@fixture.example")?.actions).toEqual([{ type: "forward", value: ["owner@example.com"] }]);
  });

  it("swaps on the scheduled pass while unverified passes touch nothing", async () => {
    apiState.rules.set("zone-1", [legacyHelloRule()]);
    await saveSiteMailForwarding(database, "cust-a", "site-a", { forwardTo: "owner@example.com" }, { api });
    const waiting = await sweepMailForwarding(database, { api });
    expect(waiting).toEqual({ checked: 1, activated: 0, pending: 1 });
    expect(apiState.rules.get("zone-1")!.find((rule) => rule.id === "legacy")).toEqual(legacyHelloRule());
    const rowPending = await database.prepare("SELECT state FROM tenant_provisioning WHERE step = ?1").bind("mail_forward:site-a").first<{ state: string }>();
    expect(rowPending?.state).toBe("pending");

    apiState.destinations[0] = { ...apiState.destinations[0]!, verified: "2026-12-18T10:00:00Z", status: "verified" };
    const swapped = await sweepMailForwarding(database, { api });
    expect(swapped).toEqual({ checked: 1, activated: 1, pending: 0 });
    expect(apiState.rules.get("zone-1")!.find((rule) => rule.id === "legacy")).toMatchObject({
      name: "Site mail hello@fixture.example",
      actions: [{ type: "forward", value: ["owner@example.com"] }],
    });
    const rowDone = await database.prepare("SELECT state FROM tenant_provisioning WHERE step = ?1").bind("mail_forward:site-a").first<{ state: string }>();
    expect(rowDone?.state).toBe("done");
    // A second pass has no pending rows and makes no Cloudflare call.
    const callsBefore = api.calls.length;
    expect(await sweepMailForwarding(database, { api })).toEqual({ checked: 0, activated: 0, pending: 0 });
    expect(api.calls.length).toBe(callsBefore);
  });

  it("with a verified destination creates and updates rules immediately and cleans up removed addresses", async () => {
    apiState.destinations.push({ id: "dest-1", email: "owner@example.com", verified: "2026-12-18T09:00:00Z", status: "verified" });
    const saved = await saveSiteMailForwarding(database, "cust-a", "site-a", { forwardTo: "owner@example.com", extraAddresses: "info" }, { api });
    expect(saved).toMatchObject({ status: "active", waitingFor: null });
    expect(apiState.destinations).toHaveLength(1);
    let names = apiState.rules.get("zone-1")!.map((rule) => rule.name).sort();
    expect(names).toEqual(["Site mail hello@fixture.example", "Site mail info@fixture.example"]);

    await saveSiteMailForwarding(database, "cust-a", "site-a", { forwardTo: "owner@example.com", extraAddresses: "sales" }, { api });
    names = apiState.rules.get("zone-1")!.map((rule) => rule.name).sort();
    expect(names).toEqual(["Site mail hello@fixture.example", "Site mail sales@fixture.example"]);
  });

  it("keeps forwarding to the old verified destination while a new forward-to waits for verification", async () => {
    apiState.destinations.push({ id: "dest-old", email: "old@example.com", verified: "2026-12-01T09:00:00Z", status: "verified" });
    await saveSiteMailForwarding(database, "cust-a", "site-a", { forwardTo: "old@example.com" }, { api });
    expect(apiState.rules.get("zone-1")!.find((rule) => rule.name === "Site mail hello@fixture.example")?.actions).toEqual([
      { type: "forward", value: ["old@example.com"] },
    ]);

    const changed = await saveSiteMailForwarding(database, "cust-a", "site-a", { forwardTo: "new@example.com" }, { api });
    expect(changed).toMatchObject({ status: "pending", waitingFor: "new@example.com" });
    expect(apiState.rules.get("zone-1")!.find((rule) => rule.name === "Site mail hello@fixture.example")?.actions).toEqual([
      { type: "forward", value: ["old@example.com"] },
    ]);

    const fresh = apiState.destinations.find((entry) => entry.email === "new@example.com")!;
    fresh.verified = "2026-12-18T11:00:00Z";
    fresh.status = "verified";
    await sweepMailForwarding(database, { api });
    expect(apiState.rules.get("zone-1")!.find((rule) => rule.name === "Site mail hello@fixture.example")?.actions).toEqual([
      { type: "forward", value: ["new@example.com"] },
    ]);
  });

  it("refuses a zone whose Email Routing is not enabled without writing a record", async () => {
    apiState.routing.set("zone-1", { enabled: false, status: "unconfigured" });
    await expect(saveSiteMailForwarding(database, "cust-a", "site-a", { forwardTo: "owner@example.com" }, { api })).rejects.toThrow(
      /Email Routing is not enabled on fixture\.example/,
    );
    expect(apiState.destinations).toEqual([]);
    const row = (await database.prepare("SELECT 1 AS present FROM tenant_provisioning WHERE step = ?1").bind("mail_forward:site-a").first<{ present: number }>()) ?? null;
    expect(row).toBeNull();
  });

  it("refuses a site with no domain and an invalid forward-to", async () => {
    await database.prepare("UPDATE sites SET domain = NULL, domain_status = NULL WHERE id = 'site-a'").run();
    await expect(saveSiteMailForwarding(database, "cust-a", "site-a", { forwardTo: "owner@example.com" }, { api })).rejects.toThrow(/Connect a domain/);
    await database.prepare("UPDATE sites SET domain = 'fixture.example', domain_status = 'active' WHERE id = 'site-a'").run();
    await expect(saveSiteMailForwarding(database, "cust-a", "site-a", { forwardTo: "nope" }, { api })).rejects.toThrow(/valid email/);
    await expect(saveSiteMailForwarding(database, "cust-a", "site-a", { forwardTo: "hello@fixture.example" }, { api })).rejects.toThrow(/cannot be one of/);
  });
});

describe("hub recipient guard", () => {
  it("drops a same-domain address whose rule routes to a legacy Worker, keeping other recipients", async () => {
    apiState.rules.set("zone-1", [
      {
        id: "legacy",
        name: "HelloAda hello@fixture.example",
        enabled: true,
        matchers: [{ type: "literal", field: "to", value: "hello@fixture.example" }],
        actions: [{ type: "worker", value: ["legacy-worker"] }],
      },
    ]);
    const safe = await filterSafeRecipients(["owner@example.com", "hello@fixture.example"], "fixture.example", { api });
    expect(safe).toEqual(["owner@example.com"]);
  });

  it("keeps a same-domain address that is not routed to a Worker and fails closed when rules cannot be read", async () => {
    const kept = await filterSafeRecipients(["hello@fixture.example"], "fixture.example", { api });
    expect(kept).toEqual(["hello@fixture.example"]);

    const broken: MailForwardingApi = {
      ...api,
      findZone: async () => {
        throw new Error("Cloudflare unavailable");
      },
    };
    const dropped = await filterSafeRecipients(["hello@fixture.example", "owner@example.com"], "fixture.example", { api: broken });
    expect(dropped).toEqual(["owner@example.com"]);
  });

  it("returns the forward-to owner address only for a record the platform accepted", async () => {
    await saveSiteMailForwarding(database, "cust-a", "site-a", { forwardTo: "owner@example.com" }, { api });
    await expect(forwardToAddress(database, "site-a")).resolves.toBe("owner@example.com");
    await database.prepare("UPDATE tenant_provisioning SET state = 'failed' WHERE step = 'mail_forward:site-a'").run();
    await expect(forwardToAddress(database, "site-a")).resolves.toBeNull();
  });

  it("reads the site domain from the database when guarding recipients", async () => {
    const { safeRecipientsForSite } = await import("@/lib/site-mail-forwarding");
    apiState.rules.set("zone-1", [
      {
        id: "legacy",
        name: "HelloAda hello@fixture.example",
        enabled: true,
        matchers: [{ type: "literal", field: "to", value: "hello@fixture.example" }],
        actions: [{ type: "worker", value: ["legacy-worker"] }],
      },
    ]);
    await expect(safeRecipientsForSite("site-a", ["hello@fixture.example", "owner@example.com"], { api, database })).resolves.toEqual(["owner@example.com"]);
  });
});

describe("Cloudflare state details", () => {
  it("treats verified status or a verified timestamp as verified", () => {
    expect(destinationVerified({ id: "1", email: "a@b.example", verified: null, status: "verified" })).toBe(true);
    expect(destinationVerified({ id: "1", email: "a@b.example", verified: "2026-12-18T00:00:00Z", status: "pending" })).toBe(true);
    expect(destinationVerified({ id: "1", email: "a@b.example", verified: null, status: "pending" })).toBe(false);
  });

  it("refuses to touch another customer's site", async () => {
    seedCustomer((database as unknown as { sqlite: Parameters<typeof seedCustomer>[0] }).sqlite, "cust-b");
    await expect(saveSiteMailForwarding(database, "cust-b", "site-a", { forwardTo: "owner@example.com" }, { api })).rejects.toThrow(/not found/);
  });
});
