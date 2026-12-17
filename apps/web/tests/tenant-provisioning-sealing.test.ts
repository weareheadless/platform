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

import { POST } from "@/app/api/ops/reseal-site-secrets/route";
import { readProjectCredential, recordProjectCredential } from "@/lib/project-credentials";
import { openSecretValue } from "@/lib/sealed-secrets";
import { seedCustomer, testDatabase } from "./fixtures/fake-d1";

const OPS_TOKEN = "fixture-ops-token";
const OLD_KEY = Buffer.from("0123456789abcdef0123456789abcdef").toString("base64");
const NEW_KEY = Buffer.from("fedcba9876543210fedcba9876543210").toString("base64url");

async function sealWith(rawKey: string, value: string): Promise<string> {
  const bytes = Uint8Array.from(Buffer.from(rawKey.replace(/-/g, "+").replace(/_/g, "/"), "base64"));
  const key = await crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(value)));
  return `${btoa(String.fromCharCode(...iv))}.${btoa(String.fromCharCode(...sealed))}`;
}

function request(body?: unknown): Request {
  return new Request("https://platform.test/api/ops/reseal-site-secrets", {
    method: "POST",
    headers: { authorization: `Bearer ${OPS_TOKEN}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

let sqlite: ReturnType<typeof testDatabase>["sqlite"];

beforeEach(() => {
  const made = testDatabase();
  sqlite = made.sqlite;
  state.database = made.database;
  env.clear();
  env.set("OPS_TOKEN", OPS_TOKEN);
  env.set("SITE_TOKEN_KEY", OLD_KEY);
  env.set("SITE_TOKEN_KEY_STORE", NEW_KEY);
  seedCustomer(sqlite, "cust-a");
  sqlite
    .prepare(
      "INSERT INTO project_credentials (project_id, workspace_id, token, scopes_json, issued_at) VALUES ('proj-legacy', 'ws-1', 'cseo_legacy_plaintext', '[\"document:read\"]', '2026-12-01T00:00:00Z')",
    )
    .run();
  sqlite
    .prepare(
      "INSERT INTO project_credentials (project_id, workspace_id, token, scopes_json, issued_at) VALUES ('proj-sealed', 'ws-1', NULL, '[\"document:read\"]', '2026-12-01T00:00:00Z')",
    )
    .run();
});

describe("project credential sealing", () => {
  it("writes only the sealed column and opens it with the new key", async () => {
    const database = state.database as Parameters<typeof recordProjectCredential>[0];
    await recordProjectCredential(database, {
      projectId: "proj-new",
      workspaceId: "ws-new",
      token: "cseo_fixture_token",
      scopes: ["document:read", "document:write"],
      issuedAt: "2026-12-17T00:00:00Z",
    });
    const stored = sqlite.prepare("SELECT token, token_sealed FROM project_credentials WHERE project_id = 'proj-new'").get() as {
      token: string | null;
      token_sealed: string;
    };
    expect(stored.token).toBeNull();
    expect(stored.token_sealed).not.toContain("cseo_fixture_token");
    expect(await openSecretValue(stored.token_sealed)).toBe("cseo_fixture_token");
    env.delete("SITE_TOKEN_KEY");
    expect((await readProjectCredential(database, "proj-new"))?.token).toBe("cseo_fixture_token");
  });

  it("reports legacy plaintext and old-key rows dry-run, and seals them on apply without leaking values", async () => {
    const sealedOld = await sealWith(OLD_KEY, "cseo_old_sealed_value");
    sqlite.prepare("UPDATE project_credentials SET token_sealed = ? WHERE project_id = 'proj-sealed'").run(sealedOld);

    const dry = await POST(request());
    expect(dry.status).toBe(200);
    const dryText = await dry.text();
    expect(dryText).not.toContain("cseo_legacy_plaintext");
    expect(dryText).not.toContain("cseo_old_sealed_value");
    const dryReport = JSON.parse(dryText) as {
      dryRun: boolean;
      projectCredentials: { current: number; old: number; legacy: number; resealed: number; conflicts: number };
      oldKey: number;
    };
    expect(dryReport.dryRun).toBe(true);
    expect(dryReport.projectCredentials).toMatchObject({ current: 0, old: 1, legacy: 1, resealed: 0, conflicts: 0 });
    expect(dryReport.oldKey).toBe(1);
    // Nothing changed on dry-run.
    expect(
      (sqlite.prepare("SELECT token FROM project_credentials WHERE project_id = 'proj-legacy'").get() as { token: string }).token,
    ).toBe("cseo_legacy_plaintext");

    const applied = await POST(request({ apply: true }));
    expect(applied.status).toBe(200);
    const report = (await applied.json()) as {
      dryRun: boolean;
      projectCredentials: { current: number; old: number; legacy: number; resealed: number; conflicts: number };
      oldKey: number;
      unreadable: number;
    };
    expect(report.dryRun).toBe(false);
    expect(report.projectCredentials).toMatchObject({ current: 2, old: 0, legacy: 0, resealed: 2, conflicts: 0 });
    expect(report.oldKey).toBe(0);

    const rows = sqlite.prepare("SELECT project_id, token, token_sealed FROM project_credentials ORDER BY project_id").all() as {
      project_id: string;
      token: string | null;
      token_sealed: string;
    }[];
    for (const row of rows) {
      expect(row.token).toBeNull();
      expect(row.token_sealed).not.toContain("cseo_");
    }
    const database = state.database as Parameters<typeof readProjectCredential>[0];
    expect((await readProjectCredential(database, "proj-legacy"))?.token).toBe("cseo_legacy_plaintext");
    expect((await readProjectCredential(database, "proj-sealed"))?.token).toBe("cseo_old_sealed_value");
    // Even with the old classic key gone, both re-sealed values open.
    env.delete("SITE_TOKEN_KEY");
    expect((await readProjectCredential(database, "proj-legacy"))?.token).toBe("cseo_legacy_plaintext");
    expect((await readProjectCredential(database, "proj-sealed"))?.token).toBe("cseo_old_sealed_value");
  });
});
