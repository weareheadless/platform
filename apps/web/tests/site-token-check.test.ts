import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  first: vi.fn(),
  list: vi.fn(),
  mcp: vi.fn(),
  identity: vi.fn(),
  TokenIdentityError: class extends Error {
    constructor(readonly code: string) {
      super(`site token identity: ${code}`);
    }
  },
}));
vi.mock("@/lib/db", () => ({ db: async () => ({ prepare: () => ({ bind: () => ({}) }) }), first: mocks.first }));
vi.mock("@/lib/autopilot-lane", () => ({ same: (a: string, b: string) => a === b }));
vi.mock("@/lib/env", () => ({ requireSetting: async (name: string) => name === "OPS_TOKEN" ? "operator" : "{}" }));
vi.mock("@/lib/sealed-secrets", () => ({ openSecretValue: async () => "ec_pat_abcd_example" }));
vi.mock("@/lib/site-mcp", () => ({ mcp: mocks.mcp }));
vi.mock("@/lib/site-token-identity", () => ({
  assertManagedTokenIdentity: mocks.identity,
  TokenIdentityError: mocks.TokenIdentityError,
}));
vi.mock("@platform/sites", () => ({ siteApi: mocks.list, siteNames: () => ({ url: "https://site.example" }) }));
import { POST } from "@/app/api/ops/site-token-check/route";

const info = { id: "token-managed", name: "weareheadless webmaster", prefix: "ec_pat_abcd", createdAt: "2026-12-23T03:32:00Z" };
function check(authorization = "Bearer operator", extra = {}) {
  return POST(new Request("https://app.example", { method: "POST", headers: { authorization }, body: JSON.stringify({ siteId: "fixture", ...extra }) }));
}
describe("operator site credential inventory", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.first.mockResolvedValue({ mcp_token: "sealed-value" });
    mocks.list.mockResolvedValue({ items: [info] });
    mocks.identity.mockResolvedValue(undefined);
    mocks.mcp.mockResolvedValue({ tools: [] });
  });
  it("requires operator access and refuses extra instructions", async () => {
    expect((await check("operator")).status).toBe(403);
    expect((await check("Bearer operator", { apply: true })).status).toBe(400);
    expect(mocks.first).not.toHaveBeenCalled();
  });
  it("never mints on an empty site", async () => {
    mocks.first.mockResolvedValue({ mcp_token: null });
    expect((await check()).status).toBe(409);
    expect(mocks.list).not.toHaveBeenCalled();
  });
  it("reports only issue dates and verified authentication", async () => {
    const response = await check();
    expect(response.headers.get("cache-control")).toBe("no-store");
    const date = new Date(info.createdAt).toISOString();
    expect(await response.json()).toEqual({ authenticated: true, matchedIssuedAt: date, issued: [date] });
    expect(mocks.identity).toHaveBeenCalledWith("fixture", "ec_pat_abcd_example", "token-managed");
    expect(mocks.mcp).toHaveBeenCalledWith("https://site.example", "ec_pat_abcd_example", "tools/list", {});
  });
  it("refuses prefix collisions even with another token name", async () => {
    mocks.list.mockResolvedValue({ items: [info, { ...info, name: "other" }] });
    expect((await check()).status).toBe(409);
    expect(mocks.identity).not.toHaveBeenCalled();
    expect(mocks.mcp).not.toHaveBeenCalled();
  });
  it("refuses a token whose database row has a different id", async () => {
    mocks.identity.mockRejectedValue(new mocks.TokenIdentityError("mismatch"));
    const date = new Date(info.createdAt).toISOString();
    const response = await check();
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "ambiguous_or_unmanaged", issued: [date] });
    expect(mocks.mcp).not.toHaveBeenCalled();
  });
  it("does not forward identity lookup failures", async () => {
    mocks.identity.mockRejectedValue(new mocks.TokenIdentityError("lookup_failed"));
    expect(await (await check()).json()).toEqual({ error: "site_token_check_failed", step: "identity" });
    expect(mocks.mcp).not.toHaveBeenCalled();
  });
  it("never forwards connector errors", async () => {
    mocks.mcp.mockRejectedValue(new Error("ec_pat_abcd_example"));
    expect(await (await check()).json()).toEqual({ error: "site_token_check_failed", step: "mcp" });
  });
  it("uses Workers manual redirect mode and reports only inventory status", async () => {
    mocks.list.mockRejectedValue(Object.assign(new Error("private"), { status: 403 }));
    expect(await (await check()).json()).toEqual({ error: "site_token_check_failed", step: "inventory", status: 403 });
    expect(mocks.list).toHaveBeenCalledWith("fixture", {}, "/_emdash/api/admin/api-tokens", { redirect: "manual" });
  });
});
