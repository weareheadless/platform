import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  database: {} as unknown as import("@/lib/d1").D1Database,
  auth: null as null | { ok: true; claims: { sub: string } } | { ok: false; status: number; message: string },
  site: null as null | { id: string; customer_id: string },
  run: null as unknown as (name: string, args: Record<string, unknown>) => Promise<{ text: string; images?: { label: string; dataUrl: string }[] }>,
  photoToolsCalls: [] as { database: unknown; siteId: unknown }[],
}));

vi.mock("@/lib/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db")>()),
  db: async () => state.database,
}));
vi.mock("@/lib/tenant-gateway-auth", () => ({
  verifyGatewayRequest: async (_request: Request, scope?: string) =>
    scope === "read" ? state.auth : { ok: false, status: 403, message: "Forbidden" },
}));
vi.mock("@/lib/sites", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sites")>()),
  readSiteById: async (_database: unknown, siteId: string) => (state.site?.id === siteId ? state.site : null),
}));
vi.mock("@/lib/photos", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/photos")>();
  return {
    ...actual,
    photoTools: async (database?: unknown, siteId?: unknown) => {
      state.photoToolsCalls.push({ database, siteId });
      return state.run;
    },
  };
});

import { POST as photosPost } from "@/app/api/internal/photos/route";

function request(body: unknown): Request {
  return rawRequest(JSON.stringify(body));
}

function rawRequest(body: string): Request {
  return new Request("https://platform.internal/api/internal/photos", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
  });
}

const TOOL_RESULT = { text: "[]", images: [{ label: "photo_id p1", dataUrl: "data:image/jpeg;base64,AA==" }] };

beforeEach(() => {
  state.database = {} as unknown as import("@/lib/d1").D1Database;
  state.auth = { ok: true, claims: { sub: "cust-1" } };
  state.site = { id: "site-1", customer_id: "cust-1" };
  state.photoToolsCalls = [];
  state.run = async () => TOOL_RESULT;
});

describe("POST /api/internal/photos", () => {
  it("passes an auth failure status through and sets no-store", async () => {
    for (const status of [401, 403]) {
      state.auth = { ok: false, status, message: status === 401 ? "Unauthorized" : "Forbidden" };
      const response = await photosPost(request({ siteId: "site-1", tool: "photo_search", args: { query: "bread" } }));
      expect(response.status).toBe(status);
      expect(await response.text()).toBe(status === 401 ? "Unauthorized" : "Forbidden");
      expect(response.headers.get("cache-control")).toBe("no-store, max-age=0");
    }
    expect(state.photoToolsCalls).toEqual([]);
  });

  it("answers invalid_json for a body that is not JSON", async () => {
    const response = await photosPost(rawRequest("{not json"));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "invalid_json" });
    expect(response.headers.get("cache-control")).toBe("no-store, max-age=0");
  });

  it("answers invalid_request for a non-object body, missing or long siteId, or non-object args", async () => {
    const bodies: unknown[] = [
      [],
      "text",
      { tool: "photo_search", args: { query: "bread" } },
      { siteId: "", tool: "photo_search", args: { query: "bread" } },
      { siteId: "s".repeat(129), tool: "photo_search", args: { query: "bread" } },
      { siteId: "site-1", tool: "photo_search", args: null },
      { siteId: "site-1", tool: "photo_search", args: [] },
      { siteId: "site-1", tool: "photo_search", args: "query" },
      { siteId: "site-1", tool: "photo_search" },
    ];
    for (const body of bodies) {
      const response = await photosPost(request(body));
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "invalid_request" });
    }
    expect(state.photoToolsCalls).toEqual([]);
  });

  it("answers unknown_tool for a tool outside PHOTO_TOOL_NAMES", async () => {
    const response = await photosPost(request({ siteId: "site-1", tool: "photo_delete", args: { photo_id: "p1" } }));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "unknown_tool" });
    expect(state.photoToolsCalls).toEqual([]);
  });

  it("answers site_not_found for another tenant's site and for a missing site alike", async () => {
    state.site = { id: "site-1", customer_id: "cust-2" };
    const other = await photosPost(request({ siteId: "site-1", tool: "photo_search", args: { query: "bread" } }));
    expect(other.status).toBe(404);
    expect(await other.json()).toEqual({ error: "site_not_found" });

    state.site = null;
    const missing = await photosPost(request({ siteId: "site-none", tool: "photo_search", args: { query: "bread" } }));
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: "site_not_found" });
    expect(missing.headers.get("cache-control")).toBe("no-store, max-age=0");
    expect(state.photoToolsCalls).toEqual([]);
  });

  it("returns text and images for a photo_search that succeeds", async () => {
    const response = await photosPost(request({ siteId: "site-1", tool: "photo_search", args: { query: "bread" } }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ text: TOOL_RESULT.text, images: TOOL_RESULT.images });
    expect(response.headers.get("cache-control")).toBe("no-store, max-age=0");
    expect(state.photoToolsCalls).toEqual([{ database: state.database, siteId: "site-1" }]);
  });

  it("returns images: [] for a photo_use that succeeds without previews", async () => {
    state.run = async () => ({ text: '{"value":"https://images.unsplash.com/p1"}' });
    const response = await photosPost(request({ siteId: "site-1", tool: "photo_use", args: { photo_id: "p1", alt: "A loaf" } }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ text: '{"value":"https://images.unsplash.com/p1"}', images: [] });
  });

  it("answers photos_failed when the tool run throws", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    state.run = async () => {
      throw new Error("catalogue exploded");
    };
    const response = await photosPost(request({ siteId: "site-1", tool: "photo_search", args: { query: "bread" } }));
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: "photos_failed" });
    expect(response.headers.get("cache-control")).toBe("no-store, max-age=0");
    expect(spy).toHaveBeenCalledWith("[photos]", "catalogue exploded");
    spy.mockRestore();
  });
});
