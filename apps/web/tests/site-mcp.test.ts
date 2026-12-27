import { afterEach, describe, expect, it, vi } from "vitest";

import { mcp } from "@/lib/site-mcp";

const TOKEN = "ec_pat_AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8";

/** A site answering with one status and one body. */
function respond(status: number, body: string) {
  return async (_url: unknown, init?: RequestInit) => ({
    ok: status >= 200 && status < 300,
    status,
    init,
    text: async () => body,
  });
}

describe("site MCP call", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  it("follows redirects manually so the token stays with the site that was called", async () => {
    const fetchMock = vi.fn(respond(200, JSON.stringify({ result: { tools: [] } })));
    vi.stubGlobal("fetch", fetchMock);
    await expect(mcp("https://site.example", TOKEN, "tools/list", {})).resolves.toEqual({ tools: [] });
    expect(fetchMock.mock.calls[0]![1]).toMatchObject({ method: "POST", redirect: "manual" });
  });
  it("rejects a non-2xx answer with its status, never its body", async () => {
    vi.stubGlobal("fetch", vi.fn(respond(403, JSON.stringify({ result: { tools: [] } }))));
    const error = await mcp("https://site.example", TOKEN, "tools/list", {}).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe("MCP tools/list → 403");
    expect((error as Error).message).not.toContain(TOKEN);
  });
  it("still reports a JSON-RPC error message", async () => {
    vi.stubGlobal("fetch", vi.fn(respond(200, JSON.stringify({ error: { message: "tool failed" } }))));
    await expect(mcp("https://site.example", TOKEN, "tools/call", {})).rejects.toThrow("MCP tools/call: tool failed");
  });
});
