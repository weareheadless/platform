/**
 * The design window's own key.
 *
 * The frame is sandboxed so the site's scripts cannot reach the app, and a sandboxed document
 * sends no cookies — so every request from inside it looked like a stranger and the frame answered
 * "Not found" while the change was perfectly readable on the page beside it. The owner saw an
 * empty window with an error in it.
 *
 * So the frame carries its own capability instead of a session: a signature over the change it is
 * allowed to draw, minted when the editor renders and checked by the frame route. It authorises
 * reading one sketch, it expires, and it grants nothing else.
 */
import { requireSetting } from "./env";

const encoder = new TextEncoder();
const TTL_MS = 12 * 60 * 60_000;

function b64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function sign(body: string): Promise<string> {
  const secret = await requireSetting("SESSION_SECRET");
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64url(new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(body))));
}

/** A token for one change's frame, good for a working day. */
export async function frameToken(customerId: string, proposalId: string): Promise<string> {
  const exp = Date.now() + TTL_MS;
  return `${exp}.${await sign(`${customerId}\n${proposalId}\n${exp}`)}`;
}

/** Whether this token may draw this change. Constant-time on the signature. */
export async function frameAllowed(customerId: string, proposalId: string, token: string | null): Promise<boolean> {
  if (!token) return false;
  const [exp, signature] = token.split(".");
  if (!exp || !signature) return false;
  const expires = Number(exp);
  if (!Number.isFinite(expires) || expires < Date.now()) return false;
  const expected = await sign(`${customerId}\n${proposalId}\n${expires}`);
  if (expected.length !== signature.length) return false;
  let difference = 0;
  for (let i = 0; i < expected.length; i += 1) difference |= expected.charCodeAt(i) ^ signature.charCodeAt(i);
  return difference === 0;
}
