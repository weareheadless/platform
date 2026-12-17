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

vi.mock("@/lib/db", () => ({
  db: async () => state.database,
}));

import { POST } from "@/app/api/ops/reseal-site-secrets/route";
import { openSecretValue, sealSecretValue } from "@/lib/sealed-secrets";
import { seedCustomer, testDatabase } from "./fixtures/fake-d1";

const OPS_TOKEN = "fixture-ops-token";
const OLD_KEY = Buffer.from("0123456789abcdef0123456789abcdef").toString("base64");
const NEW_KEY = Buffer.from("fedcba9876543210fedcba9876543210").toString("base64url");

async function sealWith(rawKey: string, value: string): Promise<string> {
  const normalized = rawKey.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(normalized + "=".repeat((4 - (normalized.length % 4)) % 4));
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  const key = await crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(value)));
  const b64 = (input: Uint8Array) => btoa(String.fromCharCode(...input));
  return `${b64(iv)}.${b64(sealed)}`;
}

function request(body?: unknown, token: string | null = OPS_TOKEN): Request {
  const headers: Record<string, string> = {};
  if (token !== null) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  return new Request("https://platform.test/api/ops/reseal-site-secrets", {
    method: "POST",
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

let sqlite: ReturnType<typeof testDatabase>["sqlite"];
let values: {
  oldSiteSealed: string;
  newSiteSealed: string;
  unreadableSiteSealed: string;
  oldConnectionSealed: string;
  newConnectionSealed: string;
  unreadableConnectionSealed: string;
};

beforeEach(async () => {
  const made = testDatabase();
  sqlite = made.sqlite;
  state.database = made.database;
  env.clear();
  env.set("OPS_TOKEN", OPS_TOKEN);
  env.set("SITE_TOKEN_KEY", OLD_KEY);
  env.set("SITE_TOKEN_KEY_STORE", NEW_KEY);

  seedCustomer(sqlite, "cust-1");
  values = {
    oldSiteSealed: await sealWith(OLD_KEY, "mcp-old-plaintext"),
    newSiteSealed: await sealSecretValue("mcp-new-plaintext"),
    unreadableSiteSealed: "not-a-sealed-value",
    oldConnectionSealed: await sealWith(OLD_KEY, JSON.stringify({ clientId: "cid-old", clientSecret: "secret-old" })),
    newConnectionSealed: await sealSecretValue(JSON.stringify({ clientId: "cid-new", clientSecret: "secret-new" })),
    unreadableConnectionSealed: "broken.",
  };
  const insertSite = sqlite.prepare(
    "INSERT INTO sites (id, customer_id, url, status, provider, mcp_token) VALUES (?, 'cust-1', 'https://fixture.invalid', 'ready', 'emdash', ?)",
  );
  insertSite.run("site-old", values.oldSiteSealed);
  insertSite.run("site-new", values.newSiteSealed);
  insertSite.run("site-null", null);
  insertSite.run("site-unreadable", values.unreadableSiteSealed);
  insertSite.run("conn-old", null);
  insertSite.run("conn-new", null);
  insertSite.run("conn-empty", null);
  insertSite.run("conn-unreadable", null);
  const insertConnection = sqlite.prepare(
    `INSERT INTO site_connections (site_id, provider, credential, secret_sealed, site_ref, status, connected_at)
     VALUES (?, 'wix', 'headless-client', ?, ?, 'active', '2026-12-01T00:00:00Z')`,
  );
  insertConnection.run("conn-old", values.oldConnectionSealed, "ref-old");
  insertConnection.run("conn-new", values.newConnectionSealed, "ref-new");
  insertConnection.run("conn-empty", "", "ref-empty");
  insertConnection.run("conn-unreadable", values.unreadableConnectionSealed, "ref-unreadable");
});

function stored(site: string, column: "mcp_token" | "secret_sealed"): string | null {
  const table = column === "mcp_token" ? "sites" : "site_connections";
  const where = column === "mcp_token" ? "id" : "site_id";
  const row = sqlite.prepare(`SELECT ${column} AS value FROM ${table} WHERE ${where} = ?`).get(site) as { value: string | null };
  return row.value;
}

describe("site token master key transition", () => {
  it("seals with the new key only and unseals new or old values", async () => {
    const sealed = await sealSecretValue("fixture-new-value");
    expect(await sealWith(NEW_KEY, "fixture-new-value")).not.toBe(sealed);
    const normalizedNew = NEW_KEY.replace(/-/g, "+").replace(/_/g, "/");
    const newKeyBytes = Uint8Array.from(
      atob(normalizedNew + "=".repeat((4 - (normalizedNew.length % 4)) % 4)),
      (char) => char.charCodeAt(0),
    );
    const newOnly = await crypto.subtle.importKey("raw", newKeyBytes, "AES-GCM", false, ["decrypt"]);
    const [ivPart, payloadPart] = sealed.split(".") as [string, string];
    const decoded = new TextDecoder().decode(
      await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: Uint8Array.from(atob(ivPart), (char) => char.charCodeAt(0)) },
        newOnly,
        Uint8Array.from(atob(payloadPart), (char) => char.charCodeAt(0)),
      ),
    );
    expect(decoded).toBe("fixture-new-value");
    expect(await openSecretValue(values.oldSiteSealed)).toBe("mcp-old-plaintext");
    expect(await openSecretValue(values.newSiteSealed)).toBe("mcp-new-plaintext");
  });

  it("counts old, new and unreadable rows on a dry-run and changes nothing", async () => {
    const before = {
      oldSite: stored("site-old", "mcp_token"),
      newSite: stored("site-new", "mcp_token"),
      emptyConnection: stored("conn-empty", "secret_sealed"),
    };
    const response = await POST(request());
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).not.toContain("mcp-old-plaintext");
    expect(text).not.toContain("mcp-new-plaintext");
    expect(text).not.toContain("secret-old");
    expect(text).not.toContain("site-old");
    const report = JSON.parse(text) as {
      dryRun: boolean;
      sites: { total: number; current: number; old: number; unreadable: number; resealed: number; conflicts: number };
      siteConnections: { total: number; current: number; old: number; unreadable: number; resealed: number; conflicts: number };
      oldKey: number;
      unreadable: number;
    };
    expect(report.dryRun).toBe(true);
    expect(report.sites).toMatchObject({ total: 3, current: 1, old: 1, unreadable: 1, resealed: 0, conflicts: 0 });
    expect(report.siteConnections).toMatchObject({ total: 3, current: 1, old: 1, unreadable: 1, resealed: 0, conflicts: 0 });
    expect(report.oldKey).toBe(2);
    expect(report.unreadable).toBe(2);
    expect(stored("site-old", "mcp_token")).toBe(before.oldSite);
    expect(stored("site-new", "mcp_token")).toBe(before.newSite);
    expect(stored("conn-empty", "secret_sealed")).toBe(before.emptyConnection);
  });

  it("refuses a wrong or missing OPS_TOKEN", async () => {
    expect((await POST(request(undefined, "wrong"))).status).toBe(403);
    expect((await POST(request(undefined, null))).status).toBe(403);
    expect(stored("site-old", "mcp_token")).toBe(values.oldSiteSealed);
  });

  it("re-seals every readable row under the new key and reports oldKey 0", async () => {
    const response = await POST(request({ apply: true }));
    expect(response.status).toBe(200);
    const report = (await response.json()) as {
      dryRun: boolean;
      sites: { current: number; old: number; unreadable: number; resealed: number; conflicts: number };
      siteConnections: { current: number; old: number; unreadable: number; resealed: number; conflicts: number };
      oldKey: number;
    };
    expect(report.dryRun).toBe(false);
    expect(report.sites).toMatchObject({ current: 2, old: 0, unreadable: 1, resealed: 2, conflicts: 0 });
    expect(report.siteConnections).toMatchObject({ current: 2, old: 0, unreadable: 1, resealed: 2, conflicts: 0 });
    expect(report.oldKey).toBe(0);
    expect(stored("site-old", "mcp_token")).not.toBe(values.oldSiteSealed);
    expect(stored("conn-old", "secret_sealed")).not.toBe(values.oldConnectionSealed);
    expect(stored("site-unreadable", "mcp_token")).toBe(values.unreadableSiteSealed);
    expect(stored("conn-unreadable", "secret_sealed")).toBe(values.unreadableConnectionSealed);
    expect(stored("conn-empty", "secret_sealed")).toBe("");

    // Once the old classic key is gone, rows that were sealed under it still open with the new key.
    env.delete("SITE_TOKEN_KEY");
    expect(await openSecretValue(stored("site-old", "mcp_token")!)).toBe("mcp-old-plaintext");
    expect(JSON.parse(await openSecretValue(stored("conn-old", "secret_sealed")!))).toEqual({
      clientId: "cid-old",
      clientSecret: "secret-old",
    });
    expect(await openSecretValue(stored("site-new", "mcp_token")!)).toBe("mcp-new-plaintext");
  });

  it("accepts ?apply=1 for the same pass", async () => {
    const response = await POST(
      new Request("https://platform.test/api/ops/reseal-site-secrets?apply=1", {
        method: "POST",
        headers: { authorization: `Bearer ${OPS_TOKEN}` },
      }),
    );
    expect(response.status).toBe(200);
    expect(((await response.json()) as { oldKey: number }).oldKey).toBe(0);
  });
});
