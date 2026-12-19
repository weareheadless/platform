import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Refreshing a worker-hosted site's preview D1 snapshot is an explicit owner/operator act from the
 * preview page. It calls the workspace's `/d1/refresh`, never a publish or wake, and reports a
 * failed refresh as a refusal without recording a successful one.
 */

const state = vi.hoisted(() => ({
  database: null as unknown as import("@/lib/d1").D1Database,
  redirected: [] as string[],
}));

vi.mock("@/lib/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db")>()),
  db: async () => state.database,
}));
vi.mock("@/lib/auth", () => ({ requireAccess: async () => ({ sub: "owner", role: "customer", customerId: "tenant-a" }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/navigation", () => ({
  redirect: (target: string) => {
    state.redirected.push(target);
    throw new Error(`NEXT_REDIRECT:${target}`);
  },
}));

type Call = { url: string; method: string; headers: Headers; body: string | null };

async function setWorld(options: { provider?: string; hosting?: string; agent?: boolean } = {}) {
  const { seedCustomer, testDatabase } = await import("./fixtures/fake-d1");
  const { database, sqlite } = testDatabase();
  seedCustomer(sqlite, "tenant-a");
  sqlite
    .prepare(
      "INSERT INTO sites (id, customer_id, url, status, provider, hosting) VALUES ('site-w', 'tenant-a', 'https://alaguillotine.com', 'ready', ?, ?)",
    )
    .run(options.provider ?? "worker", options.hosting ?? "worker");
  if (options.agent !== false) {
    sqlite
      .prepare(
        "INSERT INTO site_agents (site_id, base_url, token, conversation_id, created_at, updated_at) VALUES ('site-w', 'https://workspace.test/v1/workspace', 'ws-token', NULL, '2026-12-10T00:00:00Z', '2026-12-10T00:00:00Z')",
      )
      .run();
  }
  state.database = database;
  state.redirected.length = 0;
}

async function run() {
  const { refreshPreviewDataAction } = await import("@/app/c/[customerId]/preview/actions");
  try {
    await refreshPreviewDataAction("tenant-a", "site-w", "prop-1", "review-1");
  } catch (error) {
    if (!(error instanceof Error && error.message.startsWith("NEXT_REDIRECT"))) throw error;
  }
  return state.redirected[state.redirected.length - 1] ?? "";
}

beforeEach(() => {
  process.env.SESSION_SECRET = "test-secret";
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("refreshPreviewDataAction", () => {
  it("posts to the workspace's d1 refresh route with its bearer and returns to the review", async () => {
    await setWorld();
    const calls: Call[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({
        url: String(input),
        method: init?.method ?? "GET",
        headers: new Headers(init?.headers),
        body: typeof init?.body === "string" ? init.body : null,
      });
      return new Response(JSON.stringify({ refreshed: true, bytes: 42 }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });

    const target = await run();
    expect(target).toBe("/c/tenant-a/preview/prop-1?r=review-1&refreshed=1");
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://workspace.test/v1/workspace/d1/refresh");
    expect(calls[0]!.method).toBe("POST");
    expect(calls[0]!.headers.get("authorization")).toBe("Bearer ws-token");
    expect(calls[0]!.headers.get("content-type")).toBe("application/json");
    expect(calls[0]!.body).toBe("{}");
  });

  it("returns the workspace's refusal sentence and does not mark the preview refreshed", async () => {
    await setWorld();
    vi.stubGlobal(
      "fetch",
      async () =>
        new Response(JSON.stringify({ error: "the D1 export failed: boom", refreshed: false }), {
          status: 502,
          headers: { "content-type": "application/json" },
        }),
    );
    const target = await run();
    expect(target).toContain("/c/tenant-a/preview/prop-1?r=review-1&refused=");
    const refused = new URL(target, "https://app.test").searchParams.get("refused") ?? "";
    expect(refused).toContain("the D1 export failed: boom");
    expect(target).not.toContain("refreshed=1");
  });

  it("refuses a non-worker site and a site without a workspace before any network call", async () => {
    await setWorld({ provider: "emdash", hosting: "platform" });
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const platform = await run();
    expect(new URL(platform, "https://app.test").searchParams.get("refused")).toContain("only available for worker-hosted sites");
    expect(fetchSpy).not.toHaveBeenCalled();

    await setWorld({ agent: false });
    const noAgent = await run();
    expect(new URL(noAgent, "https://app.test").searchParams.get("refused")).toContain("workspace is not connected");
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
