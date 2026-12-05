import { auth } from "@clerk/nextjs/server";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import { customerForOrganization } from "./accounts";
import { requireSetting } from "./env";
import { SESSION_COOKIE, canSee as canSeeCustomer, verifySessionValue, type Session } from "./session";

export async function sessionSecret(): Promise<string> {
  return requireSetting("SESSION_SECRET");
}

/**
 * Who is asking: the operator (password cookie) or a customer signed in with Clerk. A Clerk
 * user works inside their active organisation, which is one customer; without one they have
 * no customer yet (they name their business at /start).
 */
export async function readSession(): Promise<Session | null> {
  const jar = await cookies();
  const value = jar.get(SESSION_COOKIE)?.value;
  if (value) {
    try {
      const operator = await verifySessionValue(value, await sessionSecret());
      if (operator) return operator;
    } catch {
      // fall through to Clerk
    }
  }
  const { userId, orgId } = await auth();
  if (!userId) return null;
  return {
    sub: userId,
    role: "customer",
    customerId: orgId ? await customerForOrganization(orgId) : undefined,
    exp: Math.floor(Date.now() / 1000) + 60,
  };
}

/** A page calls this, not a wrapper around every query. */
export async function requireSession(): Promise<Session> {
  const session = await readSession();
  if (!session) redirect("/sign-in");
  return session;
}

export async function requireAccess(customerId: string): Promise<Session> {
  const session = await requireSession();
  if (!canSeeCustomer(session, customerId)) redirect(session.role === "customer" ? "/start" : "/");
  return session;
}
