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

import { POST } from "@/app/api/internal/site-preview/route";
import { GET } from "@/app/api/internal/site-preview/[runId]/route";
import { seedCustomer, testDatabase } from "./fixtures/fake-d1";

const PLATFORM = "platform-token-fixture";
const GITHUB = "github-code-token-fixture";

type Reply = { status: number; json?: unknown; text?: string };
type Call = { url: string; method: string; headers: Headers; body: unknown };

let replies: Reply[] = [];
let calls: Call[] = [];

function request(path: string, options: { method?: string; body?: unknown; token?: string | null } = {}): Request {
  const headers: Record<string, string> = {};
  if (options.token !== null) headers.authorization = `Bearer ${options.token ?? PLATFORM}`;
  if (options.body !== undefined) headers["content-type"] = "application/json";
  return new Request(`https://platform.test${path}`, {
    method: options.method ?? "GET",
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
}

function seedSite(repo: string | null = "owner/fixture-site"): void {
  const made = testDatabase();
  state.database = made.database;
  seedCustomer(made.sqlite, "cust-1");
  made.sqlite
    .prepare(
      "INSERT INTO sites (id, customer_id, name, url, status, provider, code_repo, created_at, updated_at) VALUES ('site-1', 'cust-1', 'Fixture', 'https://fixture.test', 'ready', 'wix', ?, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')",
    )
    .run(repo);
}

beforeEach(() => {
  env.clear();
  env.set("PLATFORM_INTERNAL_TOKEN", PLATFORM);
  env.set("GITHUB_CODE_TOKEN", GITHUB);
  replies = [];
  calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      let body: unknown = null;
      if (typeof init?.body === "string") {
        try {
          body = JSON.parse(init.body);
        } catch {
          body = init.body;
        }
      }
      calls.push({ url, method: init?.method ?? "GET", headers: new Headers(init?.headers), body });
      const next = replies.shift();
      if (!next) return new Response("unexpected request", { status: 500 });
      if (next.text !== undefined) {
        return new Response(next.text, { status: next.status, headers: { "content-type": "text/plain" } });
      }
      return new Response(next.json === undefined ? null : JSON.stringify(next.json), {
        status: next.status,
        headers: { "content-type": "application/json" },
      });
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("POST /api/internal/site-preview", () => {
  it("refuses missing and wrong platform bearers", async () => {
    seedSite();
    expect((await POST(request("/api/internal/site-preview", { method: "POST", body: { customerId: "cust-1", ref: "main" }, token: null }))).status).toBe(401);
    expect((await POST(request("/api/internal/site-preview", { method: "POST", body: { customerId: "cust-1", ref: "main" }, token: "wrong" }))).status).toBe(403);
    expect(calls).toHaveLength(0);
  });

  it("validates body and returns 404 when the customer has no site repository", async () => {
    seedSite(null);
    expect((await POST(request("/api/internal/site-preview", { method: "POST", body: { customerId: "cust-1" } }))).status).toBe(400);
    expect((await POST(request("/api/internal/site-preview", { method: "POST", body: { customerId: "unknown", ref: "main" } }))).status).toBe(404);
    expect(calls).toHaveLength(0);
  });

  it("dispatches build.yml from the default branch with inputs.mode=preview and the requested branch as input", async () => {
    seedSite("owner/fixture-site");
    replies = [
      { status: 200, json: { default_branch: "main" } },
      { status: 200, json: { workflow_run_id: 987, run_url: "https://api.github.com/repos/owner/fixture-site/actions/runs/987" } },
    ];
    const response = await POST(request("/api/internal/site-preview", { method: "POST", body: { customerId: "cust-1", ref: "review/rev-abc123" } }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ runId: "987" });
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({
      url: "https://api.github.com/repos/owner/fixture-site",
      method: "GET",
    });
    expect(calls[1]).toMatchObject({
      url: "https://api.github.com/repos/owner/fixture-site/actions/workflows/build.yml/dispatches?return_run_details=true",
      method: "POST",
      body: { ref: "main", inputs: { mode: "preview", branch: "review/rev-abc123" } },
    });
    expect(calls[1]!.headers.get("authorization")).toBe(`Bearer ${GITHUB}`);
  });

  it("uses the repository's actual default branch, not a hardcoded main", async () => {
    seedSite("owner/fixture-site");
    replies = [
      { status: 200, json: { default_branch: "production" } },
      { status: 200, json: { workflow_run_id: 988 } },
    ];
    const response = await POST(request("/api/internal/site-preview", { method: "POST", body: { customerId: "cust-1", ref: "review/rev-abc123" } }));
    expect(response.status).toBe(200);
    expect(calls[1]).toMatchObject({
      method: "POST",
      body: { ref: "production", inputs: { mode: "preview", branch: "review/rev-abc123" } },
    });
  });

  it("does not dispatch when the repository default branch cannot be read", async () => {
    seedSite("owner/fixture-site");
    replies = [{ status: 500, json: { message: "repository unavailable" } }];
    const response = await POST(request("/api/internal/site-preview", { method: "POST", body: { customerId: "cust-1", ref: "review/rev-abc123" } }));
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: "dispatch_failed" });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.method).toBe("GET");
  });

  it("reports a missing GitHub credential and a refused or detail-less dispatch as errors", async () => {
    seedSite();
    env.delete("GITHUB_CODE_TOKEN");
    const missing = await POST(request("/api/internal/site-preview", { method: "POST", body: { customerId: "cust-1", ref: "main" } }));
    expect(missing.status).toBe(500);
    expect(await missing.json()).toEqual({ error: "github_not_configured" });

    env.set("GITHUB_CODE_TOKEN", GITHUB);
    replies = [
      { status: 200, json: { default_branch: "main" } },
      { status: 422, json: { message: "bad ref" } },
    ];
    const refused = await POST(request("/api/internal/site-preview", { method: "POST", body: { customerId: "cust-1", ref: "main" } }));
    expect(refused.status).toBe(502);
    expect(await refused.json()).toEqual({ error: "dispatch_failed" });

    replies = [
      { status: 200, json: { default_branch: "main" } },
      { status: 204 },
    ];
    const noRun = await POST(request("/api/internal/site-preview", { method: "POST", body: { customerId: "cust-1", ref: "main" } }));
    expect(noRun.status).toBe(502);
    expect(await noRun.json()).toEqual({ error: "run_not_returned" });
  });
});

describe("GET /api/internal/site-preview/:runId", () => {
  it("refuses missing/wrong platform bearers and invalid ids", async () => {
    seedSite();
    expect((await GET(request("/api/internal/site-preview/12?customerId=cust-1", { token: null }), { params: Promise.resolve({ runId: "12" }) })).status).toBe(401);
    expect((await GET(request("/api/internal/site-preview/12?customerId=cust-1", { token: "wrong" }), { params: Promise.resolve({ runId: "12" }) })).status).toBe(403);
    expect((await GET(request("/api/internal/site-preview/abc?customerId=cust-1"), { params: Promise.resolve({ runId: "abc" }) })).status).toBe(400);
    expect((await GET(request("/api/internal/site-preview/12"), { params: Promise.resolve({ runId: "12" }) })).status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it("maps queued and running run states", async () => {
    seedSite();
    replies = [{ status: 200, json: { status: "queued", path: ".github/workflows/build.yml" } }];
    const queued = await GET(request("/api/internal/site-preview/12?customerId=cust-1"), { params: Promise.resolve({ runId: "12" }) });
    expect(queued.status).toBe(200);
    expect(await queued.json()).toEqual({ status: "queued" });

    replies = [{ status: 200, json: { status: "in_progress", path: ".github/workflows/build.yml" } }];
    const running = await GET(request("/api/internal/site-preview/12?customerId=cust-1"), { params: Promise.resolve({ runId: "12" }) });
    expect(running.status).toBe(200);
    expect(await running.json()).toEqual({ status: "running" });
    expect(calls[0]!.url).toBe("https://api.github.com/repos/owner/fixture-site/actions/runs/12");
    expect(calls[0]!.headers.get("authorization")).toBe(`Bearer ${GITHUB}`);
  });

  it("returns done plus the preview_url logged by the preview job", async () => {
    seedSite();
    replies = [
      { status: 200, json: { status: "completed", conclusion: "success", path: ".github/workflows/build.yml" } },
      { status: 200, json: { jobs: [{ id: 55, name: "preview", status: "completed", conclusion: "success" }] } },
      { status: 200, text: "Preparing preview\npreview_url=https://preview.example.test/rev-123\nDone.\n" },
    ];
    const response = await GET(request("/api/internal/site-preview/12?customerId=cust-1"), { params: Promise.resolve({ runId: "12" }) });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "done", url: "https://preview.example.test/rev-123" });
    expect(calls.map((call) => call.url)).toEqual([
      "https://api.github.com/repos/owner/fixture-site/actions/runs/12",
      "https://api.github.com/repos/owner/fixture-site/actions/runs/12/jobs?per_page=100",
      "https://api.github.com/repos/owner/fixture-site/actions/jobs/55/logs",
    ]);
  });

  it("returns done without a url when the log has none yet, and failed for a failed conclusion", async () => {
    seedSite();
    replies = [
      { status: 200, json: { status: "completed", conclusion: "success", path: ".github/workflows/build.yml" } },
      { status: 200, json: { jobs: [{ id: 55, name: "preview" }] } },
      { status: 200, text: "no preview line here\n" },
    ];
    const done = await GET(request("/api/internal/site-preview/12?customerId=cust-1"), { params: Promise.resolve({ runId: "12" }) });
    expect(await done.json()).toEqual({ status: "done" });

    replies = [{ status: 200, json: { status: "completed", conclusion: "failure", path: ".github/workflows/build.yml" } }];
    const failed = await GET(request("/api/internal/site-preview/12?customerId=cust-1"), { params: Promise.resolve({ runId: "12" }) });
    expect(await failed.json()).toEqual({ status: "failed" });
  });

  it("answers 404 for a missing run, another workflow, or a customer without a repository", async () => {
    seedSite();
    replies = [{ status: 404, json: { message: "Not Found" } }];
    expect((await GET(request("/api/internal/site-preview/12?customerId=cust-1"), { params: Promise.resolve({ runId: "12" }) })).status).toBe(404);

    replies = [{ status: 200, json: { status: "queued", path: ".github/workflows/other.yml" } }];
    expect((await GET(request("/api/internal/site-preview/12?customerId=cust-1"), { params: Promise.resolve({ runId: "12" }) })).status).toBe(404);

    seedSite(null);
    expect((await GET(request("/api/internal/site-preview/12?customerId=cust-1"), { params: Promise.resolve({ runId: "12" }) })).status).toBe(404);
  });
});
