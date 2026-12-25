import { beforeEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => new Map<string, string>());
const state = vi.hoisted(() => ({
  database: null as unknown,
  domains: [] as Array<Record<string, unknown>>,
  kv: new Map<string, string>(),
  attachCalls: [] as Array<{ host: string; kv: string[] }>,
  failAttachHost: "" as string,
}));

vi.mock("@/lib/env", () => ({
  setting: async (name: string) => env.get(name),
  requireSetting: async (name: string) => {
    const value = env.get(name);
    if (!value) throw new Error(`${name} is not configured`);
    return value;
  },
  config: async () => Object.fromEntries(env),
}));
vi.mock("@/lib/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db")>()),
  db: async () => state.database,
}));
vi.mock("@clerk/nextjs/server", () => ({ clerkClient: async () => ({}) }));

import { POST } from "@/app/api/ops/site-domain-switch/route";
import { seedCustomer, testDatabase } from "./fixtures/fake-d1";

const ACCOUNT = "acct-fixture";
const KV_NS = "b1fc281f374d454fab86853a9da358ad";
const API = `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}`;

function envelope(result: unknown) {
  return new Response(JSON.stringify({ success: true, errors: [], messages: [], result }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

let sqlite: ReturnType<typeof testDatabase>["sqlite"];

beforeEach(() => {
  const made = testDatabase();
  sqlite = made.sqlite;
  state.database = made.database;
  state.kv.clear();
  state.attachCalls = [];
  state.failAttachHost = "";
  state.domains = [
    { id: "dom-apex", zone_id: "zone-1", zone_name: "switch.example", hostname: "switch.example", service: "legacy-worker", environment: "production", cert_id: "cert-1", previews_enabled: false, enabled: true },
    { id: "dom-www", zone_id: "zone-1", zone_name: "switch.example", hostname: "www.switch.example", service: "legacy-worker", environment: "production", cert_id: "cert-2", previews_enabled: false, enabled: true },
  ];
  env.clear();
  env.set("OPS_TOKEN", "ops-fixture-token");
  env.set("CLOUDFLARE_ACCOUNT_ID", ACCOUNT);
  env.set("CLOUDFLARE_SITES_TOKEN", "cf-sites-fixture-token");
  seedCustomer(sqlite, "cust-switch");
  sqlite
    .prepare(
      "INSERT INTO sites (id, customer_id, name, url, status, provider, hosting, domain, domain_id, domain_status) VALUES ('switch-site', 'cust-switch', 'Switch', 'https://switch-site.weareheadless.site', 'ready', 'emdash', 'platform', NULL, NULL, NULL)",
    )
    .run();

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const method = init?.method ?? "GET";
      const body = typeof init?.body === "string" ? init.body : undefined;
      if (url.origin !== "https://api.cloudflare.com") throw new Error(`unexpected fetch ${url}`);
      if (url.pathname === "/client/v4/zones") {
        const name = url.searchParams.get("name");
        return envelope(name === "switch.example" ? [{ id: "zone-1", name: "switch.example" }] : []);
      }
      if (url.pathname === `/client/v4/accounts/${ACCOUNT}/workers/domains`) {
        if (method === "GET") return envelope(state.domains);
        if (method === "PUT") {
          const parsed = JSON.parse(body ?? "{}") as Record<string, unknown>;
          state.attachCalls.push({ host: String(parsed.hostname), kv: [...state.kv.keys()] });
          if (state.failAttachHost === parsed.hostname) throw new Error("attach fixture failure");
          const record = {
            id: `dom-${state.domains.length + 1}`,
            environment: "production",
            cert_id: "cert-new",
            previews_enabled: false,
            enabled: true,
            ...parsed,
          };
          state.domains.push(record);
          return envelope(record);
        }
      }
      const one = new RegExp(`^/client/v4/accounts/${ACCOUNT}/workers/domains/([^/]+)$`).exec(url.pathname);
      if (one) {
        const record = state.domains.find((item) => item.id === one[1]);
        if (!record) return new Response(JSON.stringify({ success: false, errors: [{ code: 10000, message: "not found" }] }), { status: 404 });
        if (method === "PUT") {
          const parsed = JSON.parse(body ?? "{}") as Record<string, unknown>;
          Object.assign(record, parsed);
          return envelope(record);
        }
        if (method === "DELETE") {
          state.domains = state.domains.filter((item) => item.id !== one[1]);
          return envelope(null);
        }
      }
      const prefix = `/client/v4/accounts/${ACCOUNT}/storage/kv/namespaces/${KV_NS}/values/`;
      if (url.pathname.startsWith(prefix)) {
        const key = decodeURIComponent(url.pathname.slice(prefix.length));
        if (method === "PUT") {
          state.kv.set(key, body ?? "");
          return envelope(null);
        }
        if (method === "GET") {
          if (!state.kv.has(key)) return new Response(JSON.stringify({ success: false, errors: [{ code: 10009, message: "get: 'key not found'" }] }), { status: 404 });
          return new Response(state.kv.get(key), { status: 200 });
        }
        if (method === "DELETE") {
          state.kv.delete(key);
          return envelope(null);
        }
      }
      throw new Error(`unhandled Cloudflare call ${method} ${url.pathname}`);
    }),
  );
});

function request(body: Record<string, unknown>, token = "ops-fixture-token") {
  return new Request("https://app.weareheadless.com/api/ops/site-domain-switch", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

const SWITCH = {
  customerId: "cust-switch",
  siteId: "switch-site",
  hostnames: ["switch.example", "www.switch.example"],
  propagationMs: 0,
};

describe("POST /api/ops/site-domain-switch", () => {
  it("plans with dryRun without writing, moves in place, and rolls back from the recorded state", async () => {
    const denied = await POST(request({ ...SWITCH, dryRun: true }, "wrong"));
    expect(denied.status).toBe(403);
    const anonymous = await POST(request({ ...SWITCH, dryRun: true }, ""));
    expect(anonymous.status).toBe(403);

    const plan = await POST(request({ ...SWITCH, dryRun: true }));
    expect(plan.status).toBe(200);
    const planned = (await plan.json()) as { dryRun: boolean; mode: string };
    expect(planned.dryRun).toBe(true);
    expect(planned.mode).toBe("switch");
    expect(state.domains.every((item) => item.service === "legacy-worker")).toBe(true);
    expect(state.kv.size).toBe(0);

    const switched = await POST(request(SWITCH));
    expect(switched.status).toBe(200);
    const switchBody = (await switched.json()) as { mode: string; domains: Array<{ action: string; record: { id: string; service: string } }> };
    expect(switchBody.mode).toBe("switch");
    expect(switchBody.domains.map((entry) => entry.record.id)).toEqual(["dom-apex", "dom-www"]);
    expect(state.domains.map((item) => ({ id: item.id, service: item.service }))).toEqual([
      { id: "dom-apex", service: "wh-dispatch" },
      { id: "dom-www", service: "wh-dispatch" },
    ]);
    expect(state.kv.get("switch.example")).toBe("switch-site");
    expect(state.kv.get("www.switch.example")).toBe("switch-site");
    expect(state.kv.get("canonical:switch-site")).toBe("switch.example");
    expect(state.kv.has("ops:domain-switch:switch-site")).toBe(true);
    expect(sqlite.prepare("SELECT domain, domain_id, domain_status FROM sites WHERE id = 'switch-site'").get()).toEqual({
      domain: "switch.example",
      domain_id: null,
      domain_status: "active",
    });
    const pending = sqlite.prepare("SELECT step, state FROM tenant_provisioning WHERE customer_id = 'cust-switch' AND step = 'crawlseo_site:switch-site'").get();
    expect(pending).toEqual({ step: "crawlseo_site:switch-site", state: "pending" });

    const rollbackPlan = await POST(request({ customerId: "cust-switch", siteId: "switch-site", rollback: true, dryRun: true }));
    expect(rollbackPlan.status).toBe(200);
    expect(((await rollbackPlan.json()) as { dryRun: boolean }).dryRun).toBe(true);
    expect(state.domains.every((item) => item.service === "wh-dispatch")).toBe(true);

    const rolled = await POST(request({ customerId: "cust-switch", siteId: "switch-site", rollback: true }));
    expect(rolled.status).toBe(200);
    expect(state.domains.map((item) => ({ id: item.id, service: item.service }))).toEqual([
      { id: "dom-apex", service: "legacy-worker" },
      { id: "dom-www", service: "legacy-worker" },
    ]);
    expect(state.kv.has("switch.example")).toBe(false);
    expect(state.kv.has("www.switch.example")).toBe(false);
    expect(state.kv.has("canonical:switch-site")).toBe(false);
    expect(state.kv.has("ops:domain-switch:switch-site")).toBe(false);
    expect(sqlite.prepare("SELECT domain, domain_id, domain_status FROM sites WHERE id = 'switch-site'").get()).toEqual({
      domain: null,
      domain_id: null,
      domain_status: null,
    });
  });

  it("refuses a host already mapped to another site and a missing Custom Domain", async () => {
    state.kv.set("switch.example", "other-site");
    const conflict = await POST(request(SWITCH));
    expect(conflict.status).toBe(409);
    expect(((await conflict.json()) as { error: string }).error).toBe("host_mapped_to_other_site");
    expect(state.domains.every((item) => item.service === "legacy-worker")).toBe(true);

    state.kv.delete("switch.example");
    state.domains = state.domains.filter((item) => item.hostname !== "www.switch.example");
    const missing = await POST(request(SWITCH));
    expect(missing.status).toBe(409);
    expect(((await missing.json()) as { error: string }).error).toBe("custom_domain_missing");
  });

  it("attaches hostnames in their account zone after writing KV and updates the site", async () => {
    state.domains = [];
    const answer = await POST(request(SWITCH));
    expect(answer.status).toBe(200);
    const result = await answer.json() as { legacyService: string | null; domains: Array<{ action: string }> };
    expect(result.legacyService).toBeNull();
    expect(result.domains.map((item) => item.action)).toEqual(["attached", "attached"]);
    expect(state.attachCalls.map((call) => call.host)).toEqual(SWITCH.hostnames);
    expect(state.attachCalls.every((call) => call.kv.includes("switch.example") && call.kv.includes("www.switch.example") && call.kv.includes("canonical:switch-site"))).toBe(true);
    expect(state.domains.every((item) => item.service === "wh-dispatch")).toBe(true);
    expect(sqlite.prepare("SELECT domain, domain_status FROM sites WHERE id = 'switch-site'").get()).toEqual({ domain: "switch.example", domain_status: "active" });
  });

  it("plans an attach without writes", async () => {
    state.domains = [];
    const answer = await POST(request({ ...SWITCH, dryRun: true }));
    expect(answer.status).toBe(200);
    const plan = await answer.json() as { legacyService: string | null; customDomains: unknown[]; changes: { customDomains: string[] } };
    expect(plan.legacyService).toBeNull();
    expect(plan.customDomains).toEqual([]);
    expect(plan.changes.customDomains).toEqual([
      "switch.example: attach → wh-dispatch (zone switch.example)",
      "www.switch.example: attach → wh-dispatch (zone switch.example)",
    ]);
    expect(state.kv.size).toBe(0);
    expect(state.attachCalls).toEqual([]);
  });

  it("detaches an earlier attach on partial failure and restores KV", async () => {
    state.domains = [];
    state.kv.set("unrelated", "preserved");
    state.failAttachHost = "www.switch.example";
    const answer = await POST(request(SWITCH));
    expect(answer.status).toBe(502);
    expect(await answer.json()).toMatchObject({ error: "switch_failed" });
    expect(state.domains).toEqual([]);
    expect(state.kv.get("unrelated")).toBe("preserved");
    expect(state.kv.has("switch.example")).toBe(false);
    expect(state.kv.has("www.switch.example")).toBe(false);
    expect(state.kv.has("canonical:switch-site")).toBe(false);
  });

  it("refuses missing zones and mixed existing/missing domains", async () => {
    state.domains = [];
    const missingZone = await POST(request({ ...SWITCH, hostnames: ["fresh.not-in-account.example"], canonical: "fresh.not-in-account.example" }));
    expect(missingZone.status).toBe(409);
    expect(await missingZone.json()).toMatchObject({ error: "zone_missing" });
    state.domains = [{ id: "dom-apex", zone_id: "zone-1", zone_name: "switch.example", hostname: "switch.example", service: "legacy-worker", environment: "production", previews_enabled: false, enabled: true }];
    const mixed = await POST(request(SWITCH));
    expect(mixed.status).toBe(409);
    expect(await mixed.json()).toMatchObject({ error: "custom_domain_missing" });
  });

  it("rolls back an attach record by detaching both dispatch domains", async () => {
    state.domains = [];
    expect((await POST(request(SWITCH))).status).toBe(200);
    const rolled = await POST(request({ customerId: "cust-switch", siteId: "switch-site", rollback: true }));
    expect(rolled.status).toBe(200);
    expect((await rolled.json() as { domains: Array<{ action: string }> }).domains.map((item) => item.action)).toEqual(["detached", "detached"]);
    expect(state.domains).toEqual([]);
    expect(state.kv.has("switch.example")).toBe(false);
    expect(state.kv.has("ops:domain-switch:switch-site")).toBe(false);
  });

  it("keeps the switch record when rollback fails", async () => {
    expect((await POST(request(SWITCH))).status).toBe(200);
    const originalFetch = globalThis.fetch;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (init?.method === "PUT" && url.pathname.endsWith("/workers/domains/dom-apex")) {
        throw new Error("rollback fixture failure");
      }
      return originalFetch(input, init);
    }));
    const rolled = await POST(request({ customerId: "cust-switch", siteId: "switch-site", rollback: true }));
    expect(rolled.status).toBe(502);
    expect(state.kv.has("ops:domain-switch:switch-site")).toBe(true);
  });
});
