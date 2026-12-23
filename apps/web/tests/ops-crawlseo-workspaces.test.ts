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

import { POST } from "@/app/api/ops/crawlseo-workspaces/route";
import { seedCustomer, testDatabase } from "./fixtures/fake-d1";

const OPS = "ops-token-fixture";
let sqlite: ReturnType<typeof testDatabase>["sqlite"];
let calls: string[];

function request(query = "", token: string | null = OPS): Request {
  return new Request(`https://platform.test/api/ops/crawlseo-workspaces${query}`, {
    method: "POST",
    headers: token === null ? {} : { authorization: `Bearer ${token}` },
  });
}

const move = (applied: boolean) => ({
  customerId: "cust-a",
  projectId: "proj-a",
  fromWorkspaceId: "ws-shared",
  fromWorkspace: "helloada",
  workspaceId: applied ? "ws-own" : null,
  moved: true,
  applied,
});

beforeEach(() => {
  const made = testDatabase();
  sqlite = made.sqlite;
  state.database = made.database;
  env.clear();
  env.set("OPS_TOKEN", OPS);
  env.set("CRAWLSEO_URL", "https://crawlseo.test/crawlseo");
  env.set("PLATFORM_INTERNAL_TOKEN", "internal-fixture");
  calls = [];
  seedCustomer(sqlite, "cust-a");
  sqlite
    .prepare(
      "INSERT INTO project_credentials (project_id, workspace_id, token_sealed, token, scopes_json, issued_at, note, customer_id) VALUES ('proj-a', 'ws-shared', 'sealed', NULL, '[]', '2026-12-01', NULL, 'cust-a')",
    )
    .run();
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    calls.push(`${init.method} ${url}`);
    const applied = url.endsWith("?apply=1");
    return new Response(JSON.stringify({ items: [move(applied)], errors: [] }), { status: 200 });
  });
});

afterEach(() => vi.unstubAllGlobals());

const workspaceOf = () =>
  (sqlite.prepare("SELECT workspace_id FROM project_credentials WHERE project_id = 'proj-a'").get() as { workspace_id: string }).workspace_id;

describe("POST /api/ops/crawlseo-workspaces", () => {
  it("refuses without the ops token", async () => {
    expect((await POST(request("", null))).status).toBe(403);
    expect((await POST(request("", "wrong"))).status).toBe(403);
    expect(calls).toEqual([]);
  });

  it("dry-runs by default and changes nothing", async () => {
    const body = await (await POST(request())).json();
    expect(calls).toEqual(["POST https://crawlseo.test/crawlseo/api/internal/platform/workspaces"]);
    expect(body).toMatchObject({ apply: false, items: [{ customerId: "cust-a", credentialUpdated: false }] });
    expect(workspaceOf()).toBe("ws-shared");
  });

  it("applies the fleet move and stores the new workspace id with the credential, once", async () => {
    const body = await (await POST(request("?apply=1"))).json();
    expect(calls).toEqual(["POST https://crawlseo.test/crawlseo/api/internal/platform/workspaces?apply=1"]);
    expect(body.items).toMatchObject([{ projectId: "proj-a", workspaceId: "ws-own", credentialUpdated: true }]);
    expect(workspaceOf()).toBe("ws-own");
    const again = await (await POST(request("?apply=1"))).json();
    expect(again.items).toMatchObject([{ credentialUpdated: false }]);
  });
});
