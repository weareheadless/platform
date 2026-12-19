import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A navigation is a request for that page, even when Clerk's session is a moment behind.
 *
 * The reported failure: clicking Jobs or SEO while the session token was settled sent the person
 * to /start, and /start resolved the session and dropped them on the operator's home /c/all/feed
 * (then Jobs became /c/all/jobs because the account was now "all"). /start must return to the
 * page that asked, when the resolved session can see it.
 */
const state = vi.hoisted(() => ({
  viewer: null as null | {
    session: { sub: string; role: "operator" | "customer"; customerId?: string; exp: number } | null;
    userId: string | null;
    orgId: string | null;
  },
}));

const redirect = vi.fn((target: string) => {
  throw new Error(`NEXT_REDIRECT:${target}`);
});

vi.mock("@clerk/nextjs", () => ({
  OrganizationList: () => null,
  SignOutButton: () => null,
}));
vi.mock("@clerk/nextjs/server", () => ({ auth: async () => ({ userId: null, orgId: null }) }));
vi.mock("next/navigation", () => ({ redirect: (target: string) => redirect(target) }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined, has: () => false }),
  headers: async () => ({ get: () => null }),
}));
vi.mock("next/link", () => ({ default: () => null }));
vi.mock("@/components/refresh-while", () => ({ RefreshWhile: () => null }));
vi.mock("@/lib/accounts", () => ({ userProfile: vi.fn(), customerForOrganization: vi.fn() }));
vi.mock("@/lib/env", () => ({ setting: vi.fn(), requireSetting: vi.fn() }));
vi.mock("@/lib/auth", async () => {
  const actual = await vi.importActual<typeof import("../src/lib/auth")>("../src/lib/auth");
  return { ...actual, readViewer: async () => state.viewer };
});

async function startPage(searchParams: { next?: string | string[] }) {
  const { default: StartPage } = await import("../src/app/start/page");
  return StartPage({ searchParams: Promise.resolve(searchParams) });
}

const operator = { sub: "user_1", role: "operator" as const, exp: 0 };
const customer = { sub: "user_2", role: "customer" as const, customerId: "acme", exp: 0 };

describe("returning from /start", () => {
  beforeEach(() => {
    redirect.mockClear();
    state.viewer = { session: operator, userId: "user_1", orgId: null };
  });

  it("returns an operator to the section page that asked for the session", async () => {
    await expect(startPage({ next: "/c/inmersion/jobs" })).rejects.toThrow("NEXT_REDIRECT:/c/inmersion/jobs");
  });

  it("falls back to the operator home without a next page or with an external one", async () => {
    await expect(startPage({})).rejects.toThrow("NEXT_REDIRECT:/c/all/feed");
    await expect(startPage({ next: "https://example.test/c/inmersion/jobs" })).rejects.toThrow("NEXT_REDIRECT:/c/all/feed");
  });

  it("returns a customer to their own page, never another account's", async () => {
    state.viewer = { session: customer, userId: "user_2", orgId: "org_1" };
    await expect(startPage({ next: "/c/acme/jobs?view=schedules" })).rejects.toThrow("NEXT_REDIRECT:/c/acme/jobs?view=schedules");
    await expect(startPage({ next: "/c/other/jobs" })).rejects.toThrow("NEXT_REDIRECT:/c/acme/feed");
  });
});
