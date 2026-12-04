import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import { requireSetting } from "./env";
import { SESSION_COOKIE, canSee as canSeeCustomer, verifySessionValue, type Session } from "./session";

export async function sessionSecret(): Promise<string> {
  return requireSetting("SESSION_SECRET");
}

export async function readSession(): Promise<Session | null> {
  const jar = await cookies();
  const value = jar.get(SESSION_COOKIE)?.value;
  if (!value) return null;
  try {
    return await verifySessionValue(value, await sessionSecret());
  } catch {
    return null;
  }
}

/** A page calls this, not a wrapper around every query. */
export async function requireSession(): Promise<Session> {
  const session = await readSession();
  if (!session) redirect("/login");
  return session;
}

export async function requireAccess(customerId: string): Promise<Session> {
  const session = await requireSession();
  if (!canSeeCustomer(session, customerId)) redirect("/");
  return session;
}
