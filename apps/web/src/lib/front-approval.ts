/**
 * The approval a front dispatch carries: a ten-minute ES256 JWT for exactly one change.
 *
 * The workflow that builds and publishes a hosted site's front lives in the platform repository
 * (`.github/workflows/build.yml`) and runs on a dispatch from this dashboard. Its publish job can
 * verify an approval against a public key (`vars.FRONT_APPROVAL_JWK`) and can never create one, so
 * the private half stays here — the same ES256 key the platform already signs site tokens with
 * (`SITE_SIGNING_JWK`), not a second key to distribute and rotate.
 *
 * The token names one site, one repository, one commit and one tree, and expires in ten minutes.
 * Copied into another dispatch it is useless, because the workflow compares every claim with the
 * dispatch it was started for. Nothing else about the tenant travels in it.
 *
 * The signature is the raw 64-byte `r||s` pair. `crypto.subtle.sign` already returns that form, and
 * the workflow verifies it with `dsaEncoding: "ieee-p1363"`; a DER signature would be refused.
 */
import type { SigningJwk } from "@platform/sites";

import { setting } from "./env";

export const APPROVAL_AUDIENCE = "front-release";
export const APPROVAL_ISSUER = "weareheadless-dashboard";
/** Long enough to outlast a dispatch and a queue wait, short enough that a copy goes stale. */
export const APPROVAL_TTL_SECONDS = 600;

/** The one change an approval names. The same four fields the workflow dispatches on. */
export type FrontChange = { site: string; repo: string; sha: string; tree: string };

/**
 * A refusal the caller shows as a sentence: what was wrong with the change, or that the platform
 * cannot sign. It never carries key material, and it never carries the token.
 */
export class FrontApprovalRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FrontApprovalRefusal";
  }
}

/**
 * A commit id as GitHub names it: SHA-1 (40) or SHA-256 (64) hexadecimal, lowercase. Hosted site
 * repositories are SHA-1 today, so refusing anything but 64 would refuse every real release.
 */
const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const REPOSITORY = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
/** A site id is a Worker name's label: lowercase, digits and hyphens. */
const SITE_ID = /^[a-z0-9][a-z0-9-]{0,62}$/;

/** Whether a string is `owner/name`, the one shape GitHub takes for a repository. */
export function repositoryName(name: string): boolean {
  return REPOSITORY.test(name);
}

function shown(value: unknown): string {
  const text = typeof value === "string" ? value : String(value ?? "");
  return text.length > 80 ? `${text.slice(0, 80)}...` : text;
}

/**
 * The change, checked. Shape only: a site id is a site id whether or not it is a proof fixture,
 * because a production site is not named `proof-`.
 */
export function frontChange(change: FrontChange): FrontChange {
  const site = change.site;
  const repo = change.repo;
  const sha = change.sha;
  const tree = change.tree;
  if (typeof site !== "string" || !SITE_ID.test(site)) {
    throw new FrontApprovalRefusal(`"${shown(site)}" is not a site id, so no approval can be minted for it.`);
  }
  if (typeof repo !== "string" || !REPOSITORY.test(repo)) {
    throw new FrontApprovalRefusal(`"${shown(repo)}" is not a repository (owner/name), so no approval can be minted for it.`);
  }
  if (typeof sha !== "string" || !COMMIT.test(sha)) {
    throw new FrontApprovalRefusal(`"${shown(sha)}" is not a commit id (40 or 64 lowercase hex), so no approval can be minted for it.`);
  }
  if (typeof tree !== "string" || tree.trim() === "") {
    throw new FrontApprovalRefusal("No tree was named, so no approval can be minted: the approval names the source a build deploys.");
  }
  return { site, repo, sha, tree };
}

type PrivateJwk = SigningJwk & { d?: string };

const encoder = new TextEncoder();
const keys = new Map<string, Promise<CryptoKey>>();

function b64url(bytes: Uint8Array | string): string {
  const data = typeof bytes === "string" ? encoder.encode(bytes) : bytes;
  let binary = "";
  for (const byte of data) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * The platform's signing key, imported once per isolate.
 *
 * The JWK members a WebCrypto import is not expecting are dropped first, exactly as
 * `packages/sites/src/token.ts` does: a secret stored as an exported JWK carries `ext`, `key_ops`
 * and `use`, and those describe the old import rather than this one.
 */
async function signingKey(): Promise<{ key: CryptoKey; jwk: PrivateJwk }> {
  const raw = await setting("SITE_SIGNING_JWK");
  if (!raw) throw new FrontApprovalRefusal("The platform has no signing key (SITE_SIGNING_JWK), so no approval can be minted.");
  let jwk: PrivateJwk;
  try {
    jwk = JSON.parse(raw) as PrivateJwk;
  } catch {
    throw new FrontApprovalRefusal("SITE_SIGNING_JWK is not a JSON JWK, so no approval can be minted.");
  }
  if (jwk.kty !== "EC" || jwk.crv !== "P-256" || !jwk.d) {
    throw new FrontApprovalRefusal("SITE_SIGNING_JWK is not an EC P-256 private key, so no approval can be minted.");
  }
  const cacheKey = `${jwk.kid ?? ""}:${jwk.x}`;
  let key = keys.get(cacheKey);
  if (!key) {
    const { kid: _kid, alg: _alg, key_ops: _ops, ext: _ext, use: _use, ...material } = jwk as PrivateJwk & {
      alg?: string;
      key_ops?: string[];
      ext?: boolean;
      use?: string;
    };
    key = crypto.subtle.importKey("jwk", material, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
    keys.set(cacheKey, key);
  }
  return { key: await key, jwk };
}

/**
 * An approval for this dispatch, signed with the platform's key.
 *
 * `now` is a millisecond clock, injectable so a test can mint an expired token; the life is always
 * ten minutes.
 */
export async function frontApproval(change: FrontChange, now = Date.now()): Promise<string> {
  const { site, repo, sha, tree } = frontChange(change);
  const { key, jwk } = await signingKey();
  const iat = Math.floor(now / 1000);
  const header = b64url(JSON.stringify({ alg: "ES256", kid: jwk.kid }));
  const payload = b64url(
    JSON.stringify({
      aud: APPROVAL_AUDIENCE,
      iss: APPROVAL_ISSUER,
      site,
      repo,
      sha,
      tree,
      iat,
      exp: iat + APPROVAL_TTL_SECONDS,
    }),
  );
  /* Raw r||s, 64 bytes: the encoding the workflow's `dsaEncoding: "ieee-p1363"` verifies. */
  const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, encoder.encode(`${header}.${payload}`));
  return `${header}.${payload}.${b64url(new Uint8Array(signature))}`;
}
