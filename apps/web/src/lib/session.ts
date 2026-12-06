/**
 * Sessions and the one access question the whole app asks.
 *
 * Phase 1 has a single operator password. Clerk replaces `readSession` and the login route;
 * every page and query already goes through `canSee`, so nothing else changes.
 */

export type Role = "operator" | "customer";

export type Session = {
  sub: string;
  role: Role;
  /** Present for a customer session; the operator may see every customer. */
  customerId?: string;
  /**
   * A platform administrator's own verified email and name, from Clerk, so the editor shows them
   * as themselves. Absent for the legacy password operator, who has no Clerk identity.
   */
  email?: string;
  name?: string;
  exp: number;
};

const encoder = new TextEncoder();

function b64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromB64url(value: string): Uint8Array {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(padded + "=".repeat((4 - (padded.length % 4)) % 4));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function hmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
}

export const SESSION_COOKIE = "hp_session";
export const SESSION_TTL_SECONDS = 12 * 60 * 60;

export async function createSessionValue(session: Omit<Session, "exp">, secret: string): Promise<string> {
  const payload: Session = { ...session, exp: Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS };
  const body = b64url(encoder.encode(JSON.stringify(payload)));
  const key = await hmacKey(secret);
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(body)));
  return `${body}.${b64url(signature)}`;
}

export async function verifySessionValue(value: string | undefined, secret: string): Promise<Session | null> {
  if (!value) return null;
  const [body, signature] = value.split(".");
  if (!body || !signature) return null;
  const key = await hmacKey(secret);
  const expected = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(body)));
  const actual = fromB64url(signature);
  if (expected.length !== actual.length) return null;
  let difference = 0;
  for (let i = 0; i < expected.length; i += 1) difference |= expected[i]! ^ actual[i]!;
  if (difference !== 0) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(fromB64url(body)));
  } catch {
    return null;
  }
  const session = parsed as Session;
  if (typeof session.exp !== "number" || session.exp * 1000 < Date.now()) return null;
  if (session.role !== "operator" && session.role !== "customer") return null;
  return session;
}

/** The only access decision in the app. */
export function canSee(session: Session, customerId: string): boolean {
  if (session.role === "operator") return true;
  return customerId !== "all" && session.customerId === customerId;
}
