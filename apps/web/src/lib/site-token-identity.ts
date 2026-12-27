/**
 * The stored site token's identity, read back from that site's own EmDash database.
 *
 * The admin inventory lists each token's display prefix, which EmDash shows as the token
 * type plus four characters — about 24 bits, so two issued tokens can share one. The
 * authoritative identity is the site's own `_emdash_api_tokens` row whose `token_hash` is
 * the SHA-256 of the token we hold, under the managed name. This module compares that
 * row's id with the id the site's inventory reported, so a prefix collision cannot pass
 * as the token the platform issued.
 *
 * Read-only: one parameterised SELECT against the site's D1. The digest, the token and
 * the ids stay inside this module; a refusal is a code and nothing else.
 */
import { findDatabase, SITE_ID, siteNames, type Cloudflare } from "@platform/sites";

import { sitesCloudflare } from "./sites";

/** The one name the platform issues its token under (`mintMcpToken`). */
export const MANAGED_TOKEN_NAME = "weareheadless webmaster";

/** A prefixed API token: `ec_pat_` plus 32 bytes as base64url, no padding. */
const PREFIXED_TOKEN = /^ec_pat_[A-Za-z0-9_-]{43}$/;
/** Token ids are ULIDs, but a row imported from elsewhere may carry any visible id. */
const TOKEN_ID = /^[A-Za-z0-9_-]{1,128}$/;

const encoder = new TextEncoder();

/** Why a token's identity could not be established. Never carries the token, digest or ids. */
export type TokenIdentityCode = "malformed" | "no_database" | "absent" | "ambiguous" | "mismatch" | "lookup_failed";

export class TokenIdentityError extends Error {
  constructor(readonly code: TokenIdentityCode) {
    super(`site token identity: ${code}`);
    this.name = "TokenIdentityError";
  }
}

/** EmDash stores a prefixed token as base64url(SHA-256(UTF-8 bytes of the whole token)). */
async function tokenDigest(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(token));
  let binary = "";
  for (const byte of new Uint8Array(digest)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

type QueryOutcome = { results?: { id?: unknown }[]; success?: boolean };

/**
 * Require the token to be exactly the token record the site's inventory reported:
 * one `_emdash_api_tokens` row with this token's digest, under the managed name, whose
 * id is `expectedId`. Refuses malformed input, a missing database or row, more than one
 * row, a different id, and any failure while reading.
 */
export async function assertManagedTokenIdentity(siteId: string, token: string, expectedId: string): Promise<void> {
  if (!SITE_ID.test(siteId) || !PREFIXED_TOKEN.test(token) || !TOKEN_ID.test(expectedId)) {
    throw new TokenIdentityError("malformed");
  }

  let cf: Cloudflare;
  let database: string | null;
  try {
    cf = await sitesCloudflare();
    database = await findDatabase(cf, siteNames(siteId).database);
  } catch {
    throw new TokenIdentityError("lookup_failed");
  }
  if (!database) throw new TokenIdentityError("no_database");

  let outcome: QueryOutcome[];
  try {
    outcome = await cf.call<QueryOutcome[]>("POST", `/d1/database/${database}/query`, {
      sql: "SELECT id FROM _emdash_api_tokens WHERE token_hash=? AND name=?",
      params: [await tokenDigest(token), MANAGED_TOKEN_NAME],
    });
  } catch {
    throw new TokenIdentityError("lookup_failed");
  }

  const rows = Array.isArray(outcome) && outcome.length === 1 && outcome[0]?.success === true ? outcome[0].results : undefined;
  if (!Array.isArray(rows)) throw new TokenIdentityError("lookup_failed");
  if (rows.length === 0) throw new TokenIdentityError("absent");
  if (rows.length > 1) throw new TokenIdentityError("ambiguous");
  const id = rows[0]?.id;
  if (typeof id !== "string" || !TOKEN_ID.test(id)) throw new TokenIdentityError("malformed");
  if (id !== expectedId) throw new TokenIdentityError("mismatch");
}
