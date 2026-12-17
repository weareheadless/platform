import { beforeEach, describe, expect, it, vi } from "vitest";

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

import { GET, POST } from "@/app/api/ops/site-agent/route";
import { openSecretValue } from "@/lib/sealed-secrets";
import { readSiteAgent } from "@/lib/site-agent-api";
import { seedCustomer, testDatabase } from "./fixtures/fake-d1";

const OPS = "ops-token-fixture";
const KEY = Buffer.from("00112233445566778899aabbccddeeff").toString("base64");

let sqlite: ReturnType<typeof testDatabase>["sqlite"];

function request(method: "GET" | "POST", body?: unknown, token: string | null = OPS): Request {
  const headers: Record<string, string> = {};
  if (token !== null) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  return new Request(`https://platform.test/api/ops/site-agent${method === "GET" ? "?siteId=site-1" : ""}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

beforeEach(() => {
  const made = testDatabase();
  sqlite = made.sqlite;
  state.database = made.database;
  env.clear();
  env.set("OPS_TOKEN", OPS);
  env.set("SITE_TOKEN_KEY_STORE", KEY);
  seedCustomer(sqlite, "cust-1");
  sqlite
    .prepare("INSERT INTO sites (id, customer_id, name, url, status, provider) VALUES ('site-1', 'cust-1', 'Fixture', 'https://fixture.test', 'ready', 'wix')")
    .run();
});

describe("POST /api/ops/site-agent workspaceId", () => {
  it("refuses missing or wrong OPS_TOKEN", async () => {
    expect((await POST(request("POST", {}, null))).status).toBe(403);
    expect((await POST(request("POST", {}, "wrong"))).status).toBe(403);
  });

  it("defaults a new row's workspace_id to the site id", async () => {
    const response = await POST(
      request("POST", { siteId: "site-1", baseUrl: "https://workspace.test/v1/workspace", token: "bearer-new" }),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ siteId: "site-1", agent: { baseUrl: "https://workspace.test/v1/workspace", workspaceId: "site-1" } });
    const row = sqlite.prepare("SELECT workspace_id, token_sealed FROM site_agents WHERE site_id = 'site-1'").get() as {
      workspace_id: string;
      token_sealed: string;
    };
    expect(row.workspace_id).toBe("site-1");
    expect(await openSecretValue(row.token_sealed)).toBe("bearer-new");
  });

  it("accepts workspaceId on create and alone to preserve an existing sandbox handle", async () => {
    await POST(
      request("POST", {
        siteId: "site-1",
        baseUrl: "https://workspace.test/v1/workspace",
        token: "bearer-new",
        workspaceId: "custom-ws",
      }),
    );
    expect((sqlite.prepare("SELECT workspace_id FROM site_agents WHERE site_id = 'site-1'").get() as { workspace_id: string }).workspace_id).toBe(
      "custom-ws",
    );
    const database = state.database as Parameters<typeof readSiteAgent>[0];
    expect((await readSiteAgent(database, "site-1"))?.workspaceId).toBe("custom-ws");

    const renamed = await POST(request("POST", { siteId: "site-1", workspaceId: "susimacdonald" }));
    expect(renamed.status).toBe(200);
    expect(await renamed.json()).toEqual({
      siteId: "site-1",
      agent: { baseUrl: "https://workspace.test/v1/workspace", workspaceId: "susimacdonald" },
    });
    const agent = await readSiteAgent(database, "site-1");
    expect(agent?.workspaceId).toBe("susimacdonald");
    expect(agent?.token).toBe("bearer-new");
    const row = sqlite.prepare("SELECT token, token_sealed FROM site_agents WHERE site_id = 'site-1'").get() as {
      token: string | null;
      token_sealed: string;
    };
    expect(row.token).toBeNull();
    expect(await openSecretValue(row.token_sealed)).toBe("bearer-new");

    const read = await GET(request("GET"));
    const body = (await read.json()) as { agent: { workspaceId: string; token: string } };
    expect(body.agent.workspaceId).toBe("susimacdonald");
    expect(body.agent.token).not.toContain("bearer-new");
  });

  it("refuses a malformed workspaceId and an update of no workspace", async () => {
    expect((await POST(request("POST", { siteId: "site-1", workspaceId: "" }))).status).toBe(400);
    expect((await POST(request("POST", { siteId: "site-1", workspaceId: 42 }))).status).toBe(400);
    expect((await POST(request("POST", { siteId: "site-1", workspaceId: "ws-no-row" }))).status).toBe(404);
  });
});
