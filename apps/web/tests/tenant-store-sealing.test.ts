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

import { POST as reseal } from "@/app/api/ops/reseal-site-secrets/route";
import { openSecretValue, sealSecretValue } from "@/lib/sealed-secrets";
import { readSiteAgent, saveSiteAgent } from "@/lib/site-agent-api";
import { testDatabase } from "./fixtures/fake-d1";

const OPS = "ops-token-fixture";
const OLD_KEY = Buffer.from("0123456789abcdef0123456789abcdef").toString("base64");
const NEW_KEY = Buffer.from("fedcba9876543210fedcba9876543210").toString("base64");

async function sealWith(rawKey: string, value: string): Promise<string> {
  const bytes = Uint8Array.from(Buffer.from(rawKey, "base64"));
  const key = await crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(value)));
  return `${Buffer.from(iv).toString("base64")}.${Buffer.from(encrypted).toString("base64")}`;
}

let sqlite: ReturnType<typeof testDatabase>["sqlite"];

function request(body?: unknown): Request {
  return new Request("https://platform.test/api/ops/reseal-site-secrets", {
    method: "POST",
    headers: { authorization: `Bearer ${OPS}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

beforeEach(() => {
  const made = testDatabase();
  sqlite = made.sqlite;
  state.database = made.database;
  env.clear();
  env.set("OPS_TOKEN", OPS);
  env.set("SITE_TOKEN_KEY", OLD_KEY);
  env.set("SITE_TOKEN_KEY_STORE", NEW_KEY);
  sqlite.prepare("INSERT INTO customers (id, name) VALUES ('cust-1', 'Fixture')").run();
  sqlite.prepare("INSERT INTO sites (id, customer_id, url, status) VALUES ('site-1', 'cust-1', 'https://fixture.test', 'ready')").run();
});

describe("site_agents bearer sealing", () => {
  it("saveSiteAgent seals the bearer into token_sealed and readSiteAgent opens it", async () => {
    await saveSiteAgent(state.database as Parameters<typeof saveSiteAgent>[0], {
      siteId: "site-1",
      baseUrl: "https://workspace.test/v1/workspace/",
      token: "bearer-plain-fixture",
      conversationId: 4,
    });
    const row = sqlite.prepare("SELECT base_url, token, token_sealed FROM site_agents WHERE site_id = 'site-1'").get() as {
      base_url: string;
      token: string | null;
      token_sealed: string;
    };
    expect(row.base_url).toBe("https://workspace.test/v1/workspace");
    expect(row.token).toBeNull();
    expect(row.token_sealed).not.toContain("bearer-plain-fixture");
    expect(await openSecretValue(row.token_sealed)).toBe("bearer-plain-fixture");
    expect(await readSiteAgent(state.database as Parameters<typeof readSiteAgent>[0], "site-1")).toEqual({
      siteId: "site-1",
      workspaceId: "site-1",
      baseUrl: "https://workspace.test/v1/workspace",
      token: "bearer-plain-fixture",
      conversationId: 4,
    });
    // The sealed value opens with only the new key (old classic key removed).
    env.delete("SITE_TOKEN_KEY");
    expect((await readSiteAgent(state.database as Parameters<typeof readSiteAgent>[0], "site-1"))?.token).toBe("bearer-plain-fixture");
  });

  it("still reads a legacy plaintext row until reseal, and the reseal route migrates it with coverage", async () => {
    sqlite
      .prepare(
        "INSERT INTO site_agents (site_id, base_url, token, conversation_id, created_at, updated_at) VALUES ('site-legacy', 'https://workspace.test', 'legacy-bearer', 2, 'now', 'now')",
      )
      .run();
    sqlite
      .prepare(
        "INSERT INTO site_agents (site_id, base_url, token_sealed, conversation_id, created_at, updated_at) VALUES ('site-old', 'https://workspace.test', ?, 3, 'now', 'now')",
      )
      .run(await sealWith(OLD_KEY, "old-key-bearer"));
    sqlite
      .prepare(
        "INSERT INTO site_agents (site_id, base_url, token_sealed, conversation_id, created_at, updated_at) VALUES ('site-new', 'https://workspace.test', ?, 4, 'now', 'now')",
      )
      .run(await sealSecretValue("new-key-bearer"));

    expect((await readSiteAgent(state.database as Parameters<typeof readSiteAgent>[0], "site-legacy"))?.token).toBe("legacy-bearer");

    const dry = await reseal(request());
    expect(dry.status).toBe(200);
    const dryText = await dry.text();
    expect(dryText).not.toContain("legacy-bearer");
    expect(dryText).not.toContain("old-key-bearer");
    const dryReport = JSON.parse(dryText) as {
      dryRun: boolean;
      siteAgents: { total: number; current: number; old: number; unreadable: number; legacy: number; resealed: number };
      oldKey: number;
    };
    expect(dryReport.dryRun).toBe(true);
    expect(dryReport.siteAgents).toMatchObject({ total: 2, current: 1, old: 1, unreadable: 0, legacy: 1, resealed: 0 });
    expect(dryReport.oldKey).toBe(1);
    expect((sqlite.prepare("SELECT token FROM site_agents WHERE site_id = 'site-legacy'").get() as { token: string | null }).token).toBe("legacy-bearer");

    const applied = await reseal(request({ apply: true }));
    expect(applied.status).toBe(200);
    const appliedText = await applied.text();
    expect(appliedText).not.toContain("legacy-bearer");
    const report = JSON.parse(appliedText) as {
      siteAgents: { current: number; old: number; legacy: number; resealed: number; conflicts: number };
      oldKey: number;
    };
    expect(report.siteAgents).toMatchObject({ current: 3, old: 0, legacy: 0, resealed: 3, conflicts: 0 });
    expect(report.oldKey).toBe(0);

    const rows = sqlite.prepare("SELECT site_id, token, token_sealed FROM site_agents ORDER BY site_id").all() as {
      site_id: string;
      token: string | null;
      token_sealed: string;
    }[];
    for (const row of rows) {
      expect(row.token).toBeNull();
      expect(row.token_sealed).not.toContain("bearer");
    }
    env.delete("SITE_TOKEN_KEY");
    const database = state.database as Parameters<typeof readSiteAgent>[0];
    expect((await readSiteAgent(database, "site-legacy"))?.token).toBe("legacy-bearer");
    expect((await readSiteAgent(database, "site-old"))?.token).toBe("old-key-bearer");
    expect((await readSiteAgent(database, "site-new"))?.token).toBe("new-key-bearer");
  });
});
