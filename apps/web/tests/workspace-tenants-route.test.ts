import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => new Map<string, string>());
const state = vi.hoisted(() => ({ database: null as unknown }));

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

import { GET } from "@/app/api/internal/workspace-tenants/route";
import { sealSecretValue } from "@/lib/sealed-secrets";
import { seedCustomer, testDatabase } from "./fixtures/fake-d1";

const PLATFORM = "platform-token-fixture";
const KEY = Buffer.from("fedcba9876543210fedcba9876543210").toString("base64");
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

function request(token: string | null = PLATFORM): Request {
  return new Request("https://platform.test/api/internal/workspace-tenants", {
    headers: token === null ? {} : { authorization: `Bearer ${token}` },
  });
}

function seedSite(
  sqlite: ReturnType<typeof testDatabase>["sqlite"],
  input: {
    id: string;
    customerId: string;
    repo?: string | null;
    url?: string;
    provider?: "emdash" | "wix" | "worker";
    hosting?: "platform" | "wix" | "worker";
    externalRef?: string | null;
    createdAt?: string;
  },
): void {
  sqlite
    .prepare(
      "INSERT INTO sites (id, customer_id, name, url, status, provider, hosting, external_ref, code_repo, created_at, updated_at) VALUES (?, ?, ?, ?, 'ready', ?, ?, ?, ?, ?, ?)",
    )
    .run(
      input.id,
      input.customerId,
      `Site ${input.id}`,
      input.url ?? `https://${input.id}.example.test`,
      input.provider ?? "emdash",
      input.hosting ?? (input.provider === "wix" ? "wix" : "platform"),
      input.externalRef ?? null,
      input.repo === undefined ? "owner/repo" : input.repo,
      input.createdAt ?? "2026-12-01T00:00:00Z",
      input.createdAt ?? "2026-12-01T00:00:00Z",
    );
}

function seedAgent(
  sqlite: ReturnType<typeof testDatabase>["sqlite"],
  siteId: string,
  plaintext: string | null,
  sealed: string | null,
  workspaceId: string | null = null,
): void {
  sqlite
    .prepare(
      "INSERT INTO site_agents (site_id, workspace_id, base_url, token, token_sealed, conversation_id, created_at, updated_at) VALUES (?, ?, 'https://workspace.test/v1/workspace', ?, ?, NULL, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')",
    )
    .run(siteId, workspaceId, plaintext, sealed);
}

beforeEach(() => {
  const made = testDatabase();
  state.database = made.database;
  env.clear();
  env.set("PLATFORM_INTERNAL_TOKEN", PLATFORM);
  env.set("SITE_TOKEN_KEY_STORE", KEY);
});

afterEach(() => {
  env.clear();
});

describe("GET /api/internal/workspace-tenants", () => {
  it("refuses a missing or wrong platform bearer", async () => {
    expect((await GET(request(null))).status).toBe(401);
    expect((await GET(request("wrong"))).status).toBe(403);
  });

  it("lists only sites carrying both a site_agents bearer and a code repository", async () => {
    const made = testDatabase();
    state.database = made.database;
    seedCustomer(made.sqlite, "cust-a");
    seedCustomer(made.sqlite, "cust-b");
    // cust-a/site-a: workspace, Wix connection with non-secret identifiers.
    seedSite(made.sqlite, {
      id: "site-a",
      customerId: "cust-a",
      repo: "weareheadless/site-a",
      url: "https://www.site-a.example/",
      provider: "wix",
      externalRef: "wix-site-a",
      createdAt: "2026-12-01T00:00:00Z",
    });
    seedAgent(made.sqlite, "site-a", "bearer-legacy-a", null, "susimacdonald");
    const sealedCredentialA = await sealSecretValue(JSON.stringify({ clientId: "client-a", clientSecret: "client-secret-a" }));
    made.sqlite
      .prepare(
        "INSERT INTO site_connections (site_id, provider, credential, secret_sealed, site_ref, status, connected_at, config_json) VALUES ('site-a', 'wix', 'headless-client', ?, 'client-a', 'active', '2026-12-01T00:00:00Z', ?)",
      )
      .run(
        sealedCredentialA,
        JSON.stringify({
          appId: "app-a",
          publicKey: "pub-a",
          instanceId: "inst-a",
          contactFormId: "form-a",
          cloudProvider: "wix",
          cmsSource: "wix",
          pageSwitch: true,
          branch: "develop",
          clientSecret: "smuggled-secret",
        }),
      );
    // site-b: agent row but no repository -> not a workspace.
    seedSite(made.sqlite, { id: "site-b", customerId: "cust-a", repo: null });
    seedAgent(made.sqlite, "site-b", "bearer-b", null);
    // site-c: repository but no agent row -> not a workspace.
    seedSite(made.sqlite, { id: "site-c", customerId: "cust-a", repo: "weareheadless/site-c" });
    // cust-b/site-d: workspace with sealed bearer, platform site (no wix).
    seedSite(made.sqlite, { id: "site-d", customerId: "cust-b", repo: "weareheadless/site-d", createdAt: "2026-12-02T00:00:00Z" });
    seedAgent(made.sqlite, "site-d", null, await sealSecretValue("bearer-sealed-d"));
    // site-e: workspace with a revoked Wix connection -> wix omitted.
    seedSite(made.sqlite, { id: "site-e", customerId: "cust-b", repo: "weareheadless/site-e", provider: "wix", createdAt: "2026-12-03T00:00:00Z" });
    seedAgent(made.sqlite, "site-e", "bearer-e", null);
    made.sqlite
      .prepare(
        "INSERT INTO site_connections (site_id, provider, credential, secret_sealed, site_ref, status, connected_at) VALUES ('site-e', 'wix', 'headless-client', ?, 'client-e', 'revoked', '2026-12-01T00:00:00Z')",
      )
      .run(sealedCredentialA);

    const response = await GET(request());
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).not.toContain("bearer-legacy-a");
    expect(text).not.toContain("bearer-sealed-d");
    expect(text).not.toContain("client-secret-a");
    expect(text).not.toContain("smuggled-secret");
    const body = JSON.parse(text) as { tenants: Array<Record<string, unknown>> };
    expect(body.tenants.map((tenant) => tenant.siteId)).toEqual(["site-a", "site-d", "site-e"]);

    const [a, d, e] = body.tenants;
    expect(a).toEqual({
      customerId: "cust-a",
      workspaceId: "susimacdonald",
      displayName: "Fixture cust-a",
      repository: "weareheadless/site-a",
      branch: "develop",
      siteUrl: "https://www.site-a.example",
      siteId: "site-a",
      hosting: "wix",
      bearerSha256: sha256("bearer-legacy-a"),
      wix: {
        siteId: "wix-site-a",
        clientId: "client-a",
        appId: "app-a",
        publicKey: "pub-a",
        instanceId: "inst-a",
        config: { contactFormId: "form-a", cloudProvider: "wix", cmsSource: "wix", pageSwitch: true },
      },
    });
    expect(d).toEqual({
      customerId: "cust-b",
      workspaceId: "site-d",
      displayName: "Fixture cust-b",
      repository: "weareheadless/site-d",
      branch: "main",
      siteUrl: "https://site-d.example.test",
      siteId: "site-d",
      hosting: "platform",
      bearerSha256: sha256("bearer-sealed-d"),
    });
    expect(d).not.toHaveProperty("wix");
    expect(e).not.toHaveProperty("wix");
    expect(e!.bearerSha256).toBe(sha256("bearer-e"));
  });

  it("maps a worker site's non-secret publish identity from its connection config", async () => {
    const made = testDatabase();
    state.database = made.database;
    seedCustomer(made.sqlite, "cust-w");
    seedSite(made.sqlite, {
      id: "site-w",
      customerId: "cust-w",
      repo: "weareheadless/alaguillotine",
      url: "https://alaguillotine.com/",
      provider: "worker",
      hosting: "worker",
      createdAt: "2026-12-01T00:00:00Z",
    });
    seedAgent(made.sqlite, "site-w", "bearer-w", null, "alaguillotine");
    made.sqlite
      .prepare(
        "INSERT INTO site_connections (site_id, provider, credential, secret_sealed, site_ref, status, connected_at, config_json) VALUES ('site-w', 'emdash', 'worker-config', '', 'worker-config', 'active', '2026-12-01T00:00:00Z', ?)",
      )
      .run(
        JSON.stringify({
          workerScript: "alaguillotine",
          cloudflareAccountId: "804e0000000000000000000000000000",
          d1DatabaseId: "830aa6e6-d1bb-4cfa-98cf-b7c8e5284755",
          branch: "main",
          cloudflareToken: "must-not-travel",
        }),
      );
    const response = await GET(request());
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).not.toContain("must-not-travel");
    expect(text).not.toContain("bearer-w");
    const body = JSON.parse(text) as { tenants: Array<Record<string, unknown>> };
    expect(body.tenants).toHaveLength(1);
    expect(body.tenants[0]).toMatchObject({
      customerId: "cust-w",
      workspaceId: "alaguillotine",
      repository: "weareheadless/alaguillotine",
      siteUrl: "https://alaguillotine.com",
      hosting: "worker",
      worker: {
        script: "alaguillotine",
        accountId: "804e0000000000000000000000000000",
        d1DatabaseId: "830aa6e6-d1bb-4cfa-98cf-b7c8e5284755",
      },
    });
    expect(body.tenants[0]).not.toHaveProperty("wix");
    expect(JSON.stringify(body.tenants[0])).not.toContain("cloudflareToken");
  });

  it("maps a worker provider to worker hosting even when the hosting column is missing or platform", async () => {
    const made = testDatabase();
    state.database = made.database;
    seedCustomer(made.sqlite, "cust-w");
    seedSite(made.sqlite, {
      id: "site-w2",
      customerId: "cust-w",
      repo: "weareheadless/alaguillotine",
      url: "https://fuckyouelon.net/",
      provider: "worker",
      hosting: "platform",
    });
    seedAgent(made.sqlite, "site-w2", "bearer-w2", null, "alaguillotine");
    made.sqlite
      .prepare(
        "INSERT INTO site_connections (site_id, provider, credential, secret_sealed, site_ref, status, connected_at, config_json) VALUES ('site-w2', 'worker', 'none', '', 'alaguillotine', 'active', '2026-12-01T00:00:00Z', ?)",
      )
      .run(JSON.stringify({ workerScript: "alaguillotine", cloudflareAccountId: "804e0000000000000000000000000000", d1DatabaseId: "830aa6e6-d1bb-4cfa-98cf-b7c8e5284755" }));
    const body = (await (await GET(request())).json()) as { tenants: Array<Record<string, unknown>> };
    expect(body.tenants).toHaveLength(1);
    expect(body.tenants[0]).toMatchObject({ hosting: "worker", siteUrl: "https://fuckyouelon.net" });
    expect(body.tenants[0]).not.toHaveProperty("wix");
  });

  it("uses the site name when the customer has no display name", async () => {
    const made = testDatabase();
    state.database = made.database;
    made.sqlite.prepare("INSERT INTO customers (id, name) VALUES ('cust-x', '')").run();
    seedSite(made.sqlite, { id: "site-x", customerId: "cust-x", repo: "owner/x" });
    seedAgent(made.sqlite, "site-x", "bearer-x", null);
    const body = (await (await GET(request())).json()) as { tenants: Array<{ displayName: string }> };
    expect(body.tenants[0]!.displayName).toBe("Site site-x");
  });

  it("omits a workspace whose sealed bearer cannot be opened rather than exposing plaintext", async () => {
    const made = testDatabase();
    state.database = made.database;
    seedCustomer(made.sqlite, "cust-a");
    seedSite(made.sqlite, { id: "site-a", customerId: "cust-a", repo: "owner/a" });
    seedAgent(made.sqlite, "site-a", "sometimes-present", "broken.sealed");
    const response = await GET(request());
    expect(response.status).toBe(200);
    expect(((await response.json()) as { tenants: unknown[] }).tenants).toEqual([]);
  });
});
