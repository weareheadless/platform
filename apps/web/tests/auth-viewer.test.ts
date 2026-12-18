import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A poll is not a sign-out.
 *
 * The owner reported: while a turn was running, the page they were editing was redirected to
 * the operator's feed, and the design window reloaded itself on the way. The mechanism the log
 * allows for is a request whose Clerk read missed — the session read once, or the administrator
 * lookup once — after which the page's own redirect sent the signed-in person somewhere else.
 * These tests hold the two answers that must be stable under that: one missed read changes
 * nothing, and a role that could not be looked up is never turned into a customer.
 */

const auth = vi.fn();
const redirect = vi.fn((target: string) => {
  throw new Error(`NEXT_REDIRECT:${target}`);
});
const userProfile = vi.fn();
const setting = vi.fn();
const requestHeaders = vi.hoisted(() => ({ path: null as string | null }));

vi.mock("@clerk/nextjs/server", () => ({ auth: () => auth() }));
vi.mock("next/navigation", () => ({ redirect: (target: string) => redirect(target) }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined, has: () => true }),
  headers: async () => ({
    get: (name: string) => {
      if (name === "host") return "app.weareheadless.com";
      if (name === "x-platform-request-path") return requestHeaders.path;
      return null;
    },
  }),
}));
vi.mock("@/lib/accounts", () => ({
  userProfile: (...args: unknown[]) => userProfile(...args),
  customerForOrganization: async () => undefined,
}));
vi.mock("@/lib/env", () => ({
  setting: (...args: unknown[]) => setting(...args),
  requireSetting: async () => "test-secret",
}));

async function authModule() {
  vi.resetModules();
  return import("@/lib/auth");
}

const admin = (email = "ben@jamin.io") => ({
  name: "Ben",
  emails: [{ email, verified: true, primary: true }],
});

describe("reading a viewer", () => {
  beforeEach(() => {
    auth.mockReset().mockResolvedValue({ userId: "user_1", orgId: null });
    redirect.mockClear();
    userProfile.mockReset();
    setting.mockReset().mockImplementation(async (name: string) => (name === "PLATFORM_ADMIN_EMAILS" ? "ben@jamin.io" : undefined));
    requestHeaders.path = null;
  });

  it("does not turn a signed-in administrator into a customer when Clerk misses once", async () => {
    const { readViewer } = await authModule();
    userProfile.mockRejectedValueOnce(new Error("Clerk API is momentarily unavailable")).mockResolvedValue(admin());

    const viewer = await readViewer();

    expect(viewer.session?.role).toBe("operator");
    expect(viewer.userId).toBe("user_1");
  });

  it("says the role is unknown rather than guessing customer when the lookup keeps failing", async () => {
    const { readViewer } = await authModule();
    userProfile.mockRejectedValue(new Error("Clerk API is momentarily unavailable"));

    const viewer = await readViewer();

    expect(viewer.session).toBeNull();
    expect(viewer.userId).toBe("user_1");
  });

  it("keeps the administrator decision this isolate already made when a later lookup fails", async () => {
    const { readViewer } = await authModule();
    userProfile.mockResolvedValueOnce(admin());

    expect((await readViewer()).session?.role).toBe("operator");

    // Well inside the remembered window, and Clerk now fails: the answer does not change.
    userProfile.mockRejectedValue(new Error("Clerk API is momentarily unavailable"));
    expect((await readViewer()).session?.role).toBe("operator");
  });

  it("retries a read that came back signed out instead of sending the person to /start", async () => {
    const { requireSession } = await authModule();
    auth
      .mockResolvedValueOnce({ userId: null, orgId: null })
      .mockResolvedValue({ userId: "user_1", orgId: null });
    userProfile.mockResolvedValue(admin());

    const session = await requireSession();

    expect(session.role).toBe("operator");
    expect(redirect).not.toHaveBeenCalled();
  });

  it("still waits on /start for a request that really has no session", async () => {
    const { requireSession } = await authModule();
    auth.mockResolvedValue({ userId: null, orgId: null });

    await expect(requireSession()).rejects.toThrow("NEXT_REDIRECT:/start");
  });

  it("keeps the page that asked for the session so resolving it returns there", async () => {
    const { requireSession } = await authModule();
    auth.mockResolvedValue({ userId: null, orgId: null });
    requestHeaders.path = "/c/inmersion/jobs?_rsc=UwVf5YSD_MHHjhOi&view=schedules";

    await expect(requireSession()).rejects.toThrow(
      "NEXT_REDIRECT:/start?next=%2Fc%2Finmersion%2Fjobs%3Fview%3Dschedules",
    );
  });

  it("does not send a resolved session to an off-site or foreign account page", async () => {
    const { destinationFor } = await authModule();
    const operator = { sub: "operator", role: "operator" as const, exp: 0 };
    const customer = { sub: "user_2", role: "customer" as const, customerId: "acme", exp: 0 };

    expect(destinationFor(operator, "/c/inmersion/jobs")).toBe("/c/inmersion/jobs");
    expect(destinationFor(operator, "https://example.test/c/inmersion/jobs")).toBe("/c/all/feed");
    expect(destinationFor(operator, "//example.test/c/inmersion/jobs")).toBe("/c/all/feed");
    expect(destinationFor(customer, "/c/acme/jobs?view=schedules")).toBe("/c/acme/jobs?view=schedules");
    expect(destinationFor(customer, "/c/other/jobs")).toBe("/c/acme/feed");
  });
});
