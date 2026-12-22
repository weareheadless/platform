/**
 * The design window's own key.
 *
 * The frame is sandboxed so the site's scripts cannot reach the app, and a sandboxed document
 * sends no cookies — so every request from inside it looked like a stranger and the frame answered
 * "Not found" while the change was perfectly readable on the page beside it. The owner saw an
 * empty window with an error in it.
 *
 * So the frame carries its own capability instead of a session: a short-lived signature over the
 * tenant, change and exact stored review it is allowed to draw, minted when the editor renders and
 * checked by the frame route. It authorises reading one review, expires in fifteen minutes, and
 * grants nothing else.
 */
import { requireSetting } from "./env";

const encoder = new TextEncoder();
/** A frame is loaded immediately; a token that outlives the tab is not a short-lived capability. */
const TTL_MS = 15 * 60_000;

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

/** A token for one change's frame (and its exact stored review, when one is named). */
export async function frameToken(customerId: string, proposalId: string, reviewId?: string | null): Promise<string> {
  const exp = Date.now() + TTL_MS;
  return `${exp}.${await sign(`${customerId}\n${proposalId}\n${reviewId ?? ""}\n${exp}`)}`;
}

/** A token for one site's live working-copy frame and the assets that frame asks for. */
export async function liveToken(customerId: string, siteId: string): Promise<string> {
  const exp = Date.now() + TTL_MS;
  return `${exp}.${await sign(`live\n${customerId}\n${siteId}\n${exp}`)}`;
}

/** Whether this token may draw this change and this exact review. Constant-time on the signature. */
export async function frameAllowed(
  customerId: string,
  proposalId: string,
  token: string | null,
  reviewId?: string | null,
): Promise<boolean> {
  if (!token) return false;
  const [exp, signature] = token.split(".");
  if (!exp || !signature) return false;
  const expires = Number(exp);
  if (!Number.isFinite(expires) || expires < Date.now()) return false;
  const expected = await sign(`${customerId}\n${proposalId}\n${reviewId ?? ""}\n${expires}`);
  if (expected.length !== signature.length) return false;
  let difference = 0;
  for (let i = 0; i < expected.length; i += 1) difference |= expected.charCodeAt(i) ^ signature.charCodeAt(i);
  return difference === 0;
}

/** Whether this token may read this site's live working-copy preview. */
export async function liveAllowed(customerId: string, siteId: string, token: string | null): Promise<boolean> {
  if (!token) return false;
  const [exp, signature] = token.split(".");
  if (!exp || !signature) return false;
  const expires = Number(exp);
  if (!Number.isFinite(expires) || expires < Date.now()) return false;
  const expected = await sign(`live\n${customerId}\n${siteId}\n${expires}`);
  if (expected.length !== signature.length) return false;
  let difference = 0;
  for (let i = 0; i < expected.length; i += 1) difference |= expected.charCodeAt(i) ^ signature.charCodeAt(i);
  return difference === 0;
}
