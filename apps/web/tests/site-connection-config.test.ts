import { beforeEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => new Map<string, string>());
const state = vi.hoisted(() => ({ database: null as unknown, wixReadiness: vi.fn(), markVerified: vi.fn(async () => undefined) }));

vi.mock("@/lib/env", () => ({
  setting: async (name: string) => env.get(name),
  requireSetting: async (name: string) => {
    const value = env.get(name);
    if (!value) throw new Error(`${name} is not configured`);
    return value;
  },
}));
vi.mock("@/lib/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db")>()),
  db: async () => state.database,
}));
vi.mock("@clerk/nextjs/server", () => ({
  clerkClient: async () => ({
    organizations: { getOrganization: async ({ organizationId }: { organizationId: string }) => ({ name: `Fixture ${organizationId}` }) },
  }),
}));
vi.mock("@/lib/connectors/wix-headless", () => ({
  wixReadiness: state.wixReadiness,
  markVerified: state.markVerified,
}));

import { POST as saveConfig } from "@/app/api/ops/site-connection-config/route";
import { POST as connectSite } from "@/app/api/ops/site-connect/route";
import { cleanConnectionConfig, parseStoredConfig } from "@/lib/site-connection-config";
import { openSecretValue, sealSecretValue } from "@/lib/sealed-secrets";
import { seedCustomer, testDatabase } from "./fixtures/fake-d1";

const OPS = "ops-token-fixture";
const KEY = Buffer.from("00112233445566778899aabbccddeeff").toString("base64");
const CLIENT_SECRET = "wix-secret-fixture-never-echo";

let sqlite: ReturnType<typeof testDatabase>["sqlite"];

function jsonRequest(path: string, body: unknown, token: string | null = OPS): Request {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token !== null) headers.authorization = `Bearer ${token}`;
  return new Request(`https://platform.test${path}`, { method: "POST", headers, body: JSON.stringify(body) });
}

async function seedConnectedWixSite(): Promise<void> {
  sqlite
    .prepare("INSERT INTO sites (id, customer_id, name, url, status, provider, external_ref, created_at, updated_at) VALUES ('site-1', 'cust-1', 'Fixture Wix', 'https://www.site.fixture', 'ready', 'wix', NULL, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')")
    .run();
  sqlite
    .prepare(
      "INSERT INTO site_connections (site_id, provider, credential, secret_sealed, site_ref, status, connected_at) VALUES ('site-1', 'wix', 'headless-client', ?, 'client-1', 'active', '2026-12-01T00:00:00Z')",
    )
    .run(await sealSecretValue(JSON.stringify({ clientId: "client-1", clientSecret: CLIENT_SECRET })));
}

beforeEach(() => {
  const made = testDatabase();
  sqlite = made.sqlite;
  state.database = made.database;
  env.clear();
  env.set("OPS_TOKEN", OPS);
  env.set("SITE_TOKEN_KEY_STORE", KEY);
  seedCustomer(sqlite, "cust-1");
  state.wixReadiness.mockReset();
  state.markVerified.mockClear();
});

describe("POST /api/ops/site-connection-config", () => {
  it("refuses missing or wrong OPS_TOKEN", async () => {
    await seedConnectedWixSite();
    expect((await saveConfig(jsonRequest("/api/ops/site-connection-config", { siteId: "site-1", config: {} }, null))).status).toBe(403);
    expect((await saveConfig(jsonRequest("/api/ops/site-connection-config", { siteId: "site-1", config: {} }, "wrong"))).status).toBe(403);
  });

  it("validates the target site and connection", async () => {
    await seedConnectedWixSite();
    expect((await saveConfig(jsonRequest("/api/ops/site-connection-config", { config: {} }))).status).toBe(400);
    expect((await saveConfig(jsonRequest("/api/ops/site-connection-config", { siteId: "site-1" }))).status).toBe(400);
    expect((await saveConfig(jsonRequest("/api/ops/site-connection-config", { siteId: "missing", config: {} }))).status).toBe(404);
    sqlite.prepare("UPDATE site_connections SET status = 'revoked' WHERE site_id = 'site-1'").run();
    expect((await saveConfig(jsonRequest("/api/ops/site-connection-config", { siteId: "site-1", config: {} }))).status).toBe(404);
  });

  it("rejects secret-like keys without writing or echoing values", async () => {
    await seedConnectedWixSite();
    for (const payload of [
      { siteId: "site-1", config: { clientSecret: "leaked-value" } },
      { siteId: "site-1", config: { apiKey: "leaked-value" } },
      { siteId: "site-1", config: { token: "leaked-value" } },
      { siteId: "site-1", config: { publicKey: "pk", privateKey: "leaked-value" } },
    ]) {
      const response = await saveConfig(jsonRequest("/api/ops/site-connection-config", payload));
      expect(response.status).toBe(400);
      const text = await response.text();
      expect(text).not.toContain("leaked-value");
      expect(JSON.parse(text)).toMatchObject({ error: "secret_not_accepted" });
    }
    expect(sqlite.prepare("SELECT config_json FROM site_connections WHERE site_id = 'site-1'").get()).toEqual({ config_json: null });
  });

  it("stores non-secret identifiers and sets sites.external_ref from the Wix site id", async () => {
    await seedConnectedWixSite();
    const response = await saveConfig(
      jsonRequest("/api/ops/site-connection-config", {
        siteId: "site-1",
        config: {
          wixSiteId: "wix-meta-9",
          publicKey: "pub-1",
          instanceId: "inst-1",
          contactFormId: "form-1",
          cloudProvider: "wix",
          cmsSource: "wix",
          pageSwitch: true,
        },
      }),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      siteId: string;
      wixSiteId: string;
      config: Record<string, unknown>;
    };
    expect(body).toEqual({
      siteId: "site-1",
      wixSiteId: "wix-meta-9",
      config: { publicKey: "pub-1", instanceId: "inst-1", contactFormId: "form-1", cloudProvider: "wix", cmsSource: "wix", pageSwitch: true },
    });
    const stored = sqlite.prepare("SELECT config_json FROM site_connections WHERE site_id = 'site-1'").get() as { config_json: string };
    expect(JSON.parse(stored.config_json)).toEqual(body.config);
    expect(sqlite.prepare("SELECT external_ref FROM sites WHERE id = 'site-1'").get()).toEqual({ external_ref: "wix-meta-9" });

    // A subsequent update without a Wix site id keeps the existing external_ref.
    const next = await saveConfig(jsonRequest("/api/ops/site-connection-config", { siteId: "site-1", config: { contactFormId: "form-2" } }));
    expect(next.status).toBe(200);
    expect(await next.json()).toEqual({ siteId: "site-1", wixSiteId: "wix-meta-9", config: { contactFormId: "form-2" } });
    expect(sqlite.prepare("SELECT external_ref FROM sites WHERE id = 'site-1'").get()).toEqual({ external_ref: "wix-meta-9" });
  });
});

describe("non-secret config arrays (worker domains)", () => {
  it("accepts an array of non-empty strings and rejects other arrays", () => {
    const accepted = cleanConnectionConfig({
      workerScript: "alaguillotine",
      domains: ["alaguillotine.com", "fuckyouelon.net"],
    });
    expect(accepted).toEqual({
      ok: true,
      wixSiteId: null,
      config: { workerScript: "alaguillotine", domains: ["alaguillotine.com", "fuckyouelon.net"] },
    });
    for (const domains of [[], ["a.com", 2], ["a.com", ""], ["a.com", ["b.com"]], Array.from({ length: 21 }, (_, i) => `d${i}.com`)]) {
      const refused = cleanConnectionConfig({ domains });
      expect(refused.ok, JSON.stringify(domains)).toBe(false);
    }
    expect(parseStoredConfig(JSON.stringify({ domains: ["alaguillotine.com", "fuckyouelon.net"], token: "secret" }))).toEqual({
      wixSiteId: null,
      config: { domains: ["alaguillotine.com", "fuckyouelon.net"] },
    });
  });

  it("keeps stored domains through a later site-connection-config edit", async () => {
    await seedConnectedWixSite();
    sqlite
      .prepare("UPDATE site_connections SET provider = 'worker', config_json = ? WHERE site_id = 'site-1'")
      .run(JSON.stringify({ workerScript: "alaguillotine", domains: ["alaguillotine.com", "fuckyouelon.net"] }));

    const edit = await saveConfig(jsonRequest("/api/ops/site-connection-config", { siteId: "site-1", config: { branch: "main" } }));
    expect(edit.status).toBe(200);
    expect(await edit.json()).toEqual({
      siteId: "site-1",
      wixSiteId: null,
      config: { branch: "main", domains: ["alaguillotine.com", "fuckyouelon.net"] },
    });
    const stored = sqlite.prepare("SELECT config_json FROM site_connections WHERE site_id = 'site-1'").get() as { config_json: string };
    expect(JSON.parse(stored.config_json)).toEqual({ branch: "main", domains: ["alaguillotine.com", "fuckyouelon.net"] });

    const changed = await saveConfig(
      jsonRequest("/api/ops/site-connection-config", {
        siteId: "site-1",
        config: { domains: ["fuckyouelon.net"], workerScript: "alaguillotine" },
      }),
    );
    expect(changed.status).toBe(200);
    const changedBody = (await changed.json()) as { config: Record<string, unknown> };
    expect(changedBody.config.domains).toEqual(["fuckyouelon.net"]);

    const refused = await saveConfig(
      jsonRequest("/api/ops/site-connection-config", { siteId: "site-1", config: { domains: ["ok.com", 7] } }),
    );
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ error: "invalid_config" });
  });
});

describe("POST /api/ops/site-connect with non-secret identifiers", () => {
  it("refuses a wrong OPS token", async () => {
    const response = await connectSite(
      jsonRequest("/api/ops/site-connect", { customerId: "cust-1", url: "https://www.site.fixture", clientId: "c", clientSecret: "s" }, "wrong"),
    );
    expect(response.status).toBe(403);
  });

  it("accepts the Wix site id and extra config fields, setting external_ref and keeping only non-secrets in config_json", async () => {
    state.wixReadiness.mockResolvedValue({
      siteName: "Fixture Wix",
      liveStatus: 200,
      pages: 1,
      collections: [],
      posts: 0,
      liveTitle: "Fixture",
    });
    const response = await connectSite(
      jsonRequest("/api/ops/site-connect", {
        customerId: "cust-1",
        url: "https://www.site.fixture",
        clientId: "client-1",
        clientSecret: CLIENT_SECRET,
        wixSiteId: "wix-meta-direct",
        cloudProvider: "wix",
        config: { publicKey: "pub-1", contactFormId: "form-1", pageSwitch: true },
      }),
    );
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).not.toContain(CLIENT_SECRET);
    const result = JSON.parse(text) as { siteId: string };
    expect(result.siteId).toBeTruthy();

    const site = sqlite.prepare("SELECT external_ref, provider FROM sites WHERE id = ?").get(result.siteId) as { external_ref: string; provider: string };
    expect(site).toEqual({ external_ref: "wix-meta-direct", provider: "wix" });
    const connection = sqlite
      .prepare("SELECT secret_sealed, config_json FROM site_connections WHERE site_id = ?")
      .get(result.siteId) as { secret_sealed: string; config_json: string };
    expect(JSON.parse(await openSecretValue(connection.secret_sealed))).toEqual({
      clientId: "client-1",
      clientSecret: CLIENT_SECRET,
    });
    expect(JSON.parse(connection.config_json)).toEqual({
      cloudProvider: "wix",
      publicKey: "pub-1",
      contactFormId: "form-1",
      pageSwitch: true,
    });
  });

  it("uses the readiness site id when no Wix site id was supplied and refuses secret config keys", async () => {
    state.wixReadiness.mockResolvedValue({
      siteName: "Fixture Wix",
      siteId: "wix-meta-api",
      liveStatus: 200,
      pages: 1,
      collections: [],
      posts: 0,
      liveTitle: "",
    });
    const response = await connectSite(
      jsonRequest("/api/ops/site-connect", {
        customerId: "cust-1",
        url: "https://www.site.fixture",
        clientId: "client-2",
        clientSecret: CLIENT_SECRET,
      }),
    );
    expect(response.status).toBe(200);
    const site = sqlite.prepare("SELECT external_ref FROM sites WHERE provider = 'wix'").get() as { external_ref: string };
    expect(site.external_ref).toBe("wix-meta-api");

    const before = (sqlite.prepare("SELECT COUNT(*) AS n FROM sites").get() as { n: number }).n;
    const refused = await connectSite(
      jsonRequest("/api/ops/site-connect", {
        customerId: "cust-1",
        url: "https://www.other.fixture",
        clientId: "client-3",
        clientSecret: CLIENT_SECRET,
        config: { clientSecret: "smuggled" },
      }),
    );
    expect(refused.status).toBe(400);
    expect(await refused.json()).toEqual({ error: "config" });
    expect((sqlite.prepare("SELECT COUNT(*) AS n FROM sites").get() as { n: number }).n).toBe(before);
  });
});

describe("connect with the owner's Wix CLI API key", () => {
  const ACCOUNT_ID = "11111111-2222-4333-8444-555555555555";
  const ACCOUNT_OWNER = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  const CLI_KEY = "wix-cli-api-key-fixture-0123456789";

  it("verifies the key on connect, stores the sealed credential and mirrors accountId into the connection config", async () => {
    state.wixReadiness.mockResolvedValue({
      siteName: "Fixture Wix",
      liveStatus: 200,
      pages: 1,
      collections: [],
      posts: 0,
      liveTitle: "Fixture",
    });
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        calls.push(`${init?.method ?? "GET"} ${String(input)}`);
        const headers = new Headers(init?.headers);
        expect(headers.get("authorization")).toBe(CLI_KEY);
        return new Response(
          JSON.stringify({ account: { slug: "owner@example.test", accountId: ACCOUNT_ID, accountOwner: ACCOUNT_OWNER } }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }),
    );
    try {
      const response = await connectSite(
        jsonRequest("/api/ops/site-connect", {
          customerId: "cust-1",
          url: "https://www.site.fixture",
          clientId: "client-cli-1",
          clientSecret: CLIENT_SECRET,
          wixSiteId: "wix-meta-cli",
          wixCliApiKey: CLI_KEY,
          wixCliAccountId: ACCOUNT_ID,
        }),
      );
      expect(response.status).toBe(200);
      const text = await response.text();
      expect(text).not.toContain(CLI_KEY);
      const { siteId } = JSON.parse(text) as { siteId: string };
      expect(calls).toEqual(["GET https://manage.wix.com/_api/account-server/v1/accounts/my_account"]);
      const connection = sqlite
        .prepare("SELECT config_json FROM site_connections WHERE site_id = ?")
        .get(siteId) as { config_json: string };
      expect(JSON.parse(connection.config_json)).toEqual({ accountId: ACCOUNT_ID });
      const credential = sqlite
        .prepare("SELECT provider, kind, status, verified_at, last_error FROM tenant_credentials WHERE customer_id = 'cust-1'")
        .get() as { provider: string; kind: string; status: string; verified_at: string | null; last_error: string | null };
      expect(credential).toEqual({
        provider: "wix",
        kind: "cli_api_key",
        status: "active",
        verified_at: expect.any(String),
        last_error: null,
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("refuses a rejected CLI key before creating the site", async () => {
    state.wixReadiness.mockResolvedValue({
      siteName: "Fixture Wix",
      liveStatus: 200,
      pages: 1,
      collections: [],
      posts: 0,
      liveTitle: "Fixture",
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(JSON.stringify({ details: { applicationError: { code: "48876" } } }), {
          status: 428,
          headers: { "content-type": "application/json" },
        }),
      ),
    );
    try {
      const response = await connectSite(
        jsonRequest("/api/ops/site-connect", {
          customerId: "cust-1",
          url: "https://www.site.fixture",
          clientId: "client-cli-2",
          clientSecret: CLIENT_SECRET,
          wixCliApiKey: CLI_KEY,
          wixCliAccountId: ACCOUNT_ID,
        }),
      );
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "cli_credentials" });
      expect((sqlite.prepare("SELECT COUNT(*) AS n FROM sites").get() as { n: number }).n).toBe(0);
      expect((sqlite.prepare("SELECT COUNT(*) AS n FROM tenant_credentials").get() as { n: number }).n).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
