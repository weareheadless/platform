import { auth } from "@clerk/nextjs/server";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import { customerForOrganization, userProfile } from "./accounts";
import { requireSetting, setting } from "./env";
import { SESSION_COOKIE, canSee as canSeeCustomer, verifySessionValue, type Session } from "./session";

export async function sessionSecret(): Promise<string> {
  return requireSetting("SESSION_SECRET");
}

/**
 * Who is asking, and how far the request has got: three separate facts, because right after
 * sign-up they disagree for a moment. The browser holds a Clerk session the server cannot verify
 * yet (the handshake is one request behind) and a new organisation's customer row is written on
 * first arrival. A page that only asked "session or nothing" had to guess, and guessed wrong.
 */
export type Viewer = {
  /** The app's session: the operator, or a customer placed in one. */
  session: Session | null;
  /** The Clerk user behind this request, even when no customer is placed yet. */
  userId: string | null;
  /** The Clerk organisation active for this request, if any. */
  orgId: string | null;
};

/**
 * Whether this Clerk user is a platform administrator: one of their *verified* email addresses
 * is on PLATFORM_ADMIN_EMAILS (case-insensitive). An address they have not proven is never
 * trusted, so signing up with an administrator's address is not enough. The addresses come from
 * Clerk, cached per isolate (see userProfile), so this is not one API call per request.
 */
async function platformAdmin(userId: string): Promise<{ email: string; name: string } | null> {
  const allowed = new Set(
    ((await setting("PLATFORM_ADMIN_EMAILS")) ?? "")
      .split(",")
      .map((entry) => entry.trim().toLowerCase())
      .filter(Boolean),
  );
  if (!allowed.size) return null;
  let profile: Awaited<ReturnType<typeof userProfile>>;
  try {
    profile = await userProfile(userId);
  } catch (error) {
    // Clerk unreachable: an ordinary customer for this request, never an administrator by default.
    console.error("[auth] platform administrator lookup", error instanceof Error ? error.message : error);
    return null;
  }
  const match = profile.emails.find((entry) => entry.verified && allowed.has(entry.email.toLowerCase()));
  return match ? { email: match.email, name: profile.name } : null;
}

/**
 * Who is asking: a platform administrator (a Clerk user with a verified admin email, or the
 * legacy password cookie) or a customer signed in with Clerk. A Clerk user works inside their
 * active organisation, which is one customer; without one they have no customer yet (they name
 * their business at /start).
 */
export async function readViewer(): Promise<Viewer> {
  const jar = await cookies();
  const value = jar.get(SESSION_COOKIE)?.value;
  if (value) {
    try {
      const operator = await verifySessionValue(value, await sessionSecret());
      if (operator) return { session: operator, userId: operator.sub, orgId: null };
    } catch {
      // fall through to Clerk
    }
  }
  const { userId, orgId } = await auth();
  if (!userId) return { session: null, userId: null, orgId: null };
  // An administrator by verified email sees every customer, whatever organisation is active.
  const admin = await platformAdmin(userId);
  if (admin) {
    return {
      session: { sub: userId, role: "operator", email: admin.email, name: admin.name, exp: Math.floor(Date.now() / 1000) + 60 },
      userId,
      orgId: orgId ?? null,
    };
  }
  // A new organisation's customer row is written on first arrival. If that write (or the read of
  // it) fails, the request carries no customer instead of failing the whole page; /start then
  // waits and retries rather than sending the viewer back here.
  const customerId = orgId
    ? await customerForOrganization(orgId).catch((error: unknown) => {
        console.error("[auth] customer for organisation", error instanceof Error ? error.message : error);
        return undefined;
      })
    : undefined;
  return {
    session: { sub: userId, role: "customer", customerId, exp: Math.floor(Date.now() / 1000) + 60 },
    userId,
    orgId: orgId ?? null,
  };
}

export async function readSession(): Promise<Session | null> {
  return (await readViewer()).session;
}

/**
 * Whether the browser carries a Clerk session this request could not read yet: right after
 * sign-up or sign-in the cookie exchange is one request behind the server's view. Sending such a
 * request to /sign-in is what made the loop, because Clerk's own component sends a signed-in
 * browser straight back to /start. Those requests wait on /start instead.
 *
 * These are the same signals Clerk's browser client uses to decide it is signed in, so the server
 * and the client cannot disagree about it: `__client_uat` is `0` once a browser signs out. A
 * session that expired without a sign-out still reads as "possibly signed in" here, which costs a
 * wait on /start, where the Sign in / Sign out control is one click away.
 */
export async function clerkSessionArriving(): Promise<boolean> {
  const jar = await cookies();
  return jar.has("__session") || jar.has("__clerk_handshake") || (jar.get("__client_uat")?.value ?? "0") !== "0";
}

/**
 * Where a session belongs. Every redirect in the app points through here, so a page never sends a
 * viewer somewhere that sends them back: the destination accepts exactly the state that chose it.
 */
export function homeFor(session: Session): string {
  if (session.role === "operator") return "/c/all/feed";
  return session.customerId ? `/c/${session.customerId}/feed` : "/start";
}

/** A page calls this, not a wrapper around every query. */
export async function requireSession(): Promise<Session> {
  const viewer = await readViewer();
  if (viewer.session) return viewer.session;
  // /start is the only page that can absorb every state this request may still turn out to be in.
  redirect((await clerkSessionArriving()) ? "/start" : "/sign-in");
}

export async function requireAccess(customerId: string): Promise<Session> {
  const session = await requireSession();
  // A refused viewer goes home, not to a page that would send them here again: the operator's home
  // is the customer list, a customer's home is their own website. A customer's home never shows
  // another customer's data, because `homeFor` only ever names the customer in their own session.
  if (!canSeeCustomer(session, customerId)) {
    /* Said out loud because this redirect takes a signed-in person off the page they were on: if
       it happens while they are working, the log is the only record of which request did it. */
    console.warn(
      `[auth] ${customerId} not visible to ${session.role}${session.customerId ? `:${session.customerId}` : ""} — redirected to ${homeFor(session)}`,
    );
    redirect(homeFor(session));
  }
  return session;
}
