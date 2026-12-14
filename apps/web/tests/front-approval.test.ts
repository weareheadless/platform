import { createPublicKey, createVerify, verify } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  APPROVAL_AUDIENCE,
  APPROVAL_ISSUER,
  APPROVAL_TTL_SECONDS,
  frontApproval,
  frontChange,
  FrontApprovalRefusal,
} from "@/lib/front-approval";

/**
 * The approval token the protected workflow verifies.
 *
 * The contract is not in this file: it is `.github/workflows/build.yml`'s `(b)` step, which checks
 * the signature with `dsaEncoding: "ieee-p1363"` and then compares `aud`, `exp` and the four
 * dispatch inputs. These tests check the token the way that step does — against the public half of
 * the same key, with the same encoding, in the same order — so a token that passes here passes
 * there. A signature that verifies in WebCrypto but is DER-encoded would fail the workflow, which
 * is why the encoding is asserted directly rather than assumed.
 */

const SITE = "proof-front-engine-20261213";
const REPO = "weareheadless/platform";
const SHA = "3f786850e387550fdab836ed7e6dc881de23001b";
const TREE = "9b2b1a3f4c5d6e7f8091a2b3c4d5e6f708192a3b";
const CHANGE = { site: SITE, repo: REPO, sha: SHA, tree: TREE };

type Jwk = JsonWebKey & { kid?: string };

let privateJwk: Jwk;
let publicJwk: Jwk;

beforeEach(async () => {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const { d, ...rest } = (await crypto.subtle.exportKey("jwk", pair.privateKey)) as Jwk;
  privateJwk = { ...rest, d, kid: "front-approval-test" };
  publicJwk = { ...rest, kid: "front-approval-test" };
  process.env.SITE_SIGNING_JWK = JSON.stringify(privateJwk);
});

afterEach(() => {
  delete process.env.SITE_SIGNING_JWK;
  vi.restoreAllMocks();
});

function parts(token: string): { header: Record<string, unknown>; claims: Record<string, unknown>; signed: Buffer; signature: Buffer } {
  const [headerPart, payloadPart, signaturePart] = token.split(".") as [string, string, string];
  return {
    header: JSON.parse(Buffer.from(headerPart, "base64url").toString("utf8")) as Record<string, unknown>,
    claims: JSON.parse(Buffer.from(payloadPart, "base64url").toString("utf8")) as Record<string, unknown>,
    signed: Buffer.from(`${headerPart}.${payloadPart}`),
    signature: Buffer.from(signaturePart, "base64url"),
  };
}

/**
 * The workflow's `(b)` step, offline: signature first, then audience, expiry and the four inputs.
 * Returns the refusal it would have printed, or null when the token would pass.
 */
function refuse(token: string, want: typeof CHANGE = CHANGE, now = Date.now()): string | null {
  const head = token.split(".");
  if (head.length !== 3) return "not a JWT";
  const { header, signed, signature } = parts(token);
  if (header.alg !== "ES256") return `signed with ${String(header.alg)}, not ES256`;
  const key = createPublicKey({ key: { kty: "EC", crv: "P-256", x: publicJwk.x, y: publicJwk.y }, format: "jwk" });
  if (!verify("sha256", signed, { key, dsaEncoding: "ieee-p1363" }, signature)) return "the signature does not verify";
  const claims = parts(token).claims;
  if (claims.aud !== APPROVAL_AUDIENCE) return `audience ${JSON.stringify(claims.aud)}, not ${APPROVAL_AUDIENCE}`;
  if (typeof claims.exp === "number" && claims.exp * 1000 <= now) return "the token has expired";
  const differs = (["site", "repo", "sha", "tree"] as const).filter((field) => claims[field] !== want[field]);
  if (differs.length > 0) return `different change: ${differs.join(", ")}`;
  return null;
}

describe("the approval for a front dispatch", () => {
  it("is an ES256 JWT that verifies against the public half of the platform key, with the workflow's claims", async () => {
    const token = await frontApproval(CHANGE);
    const { header, claims, signature } = parts(token);

    expect(refuse(token)).toBeNull();
    expect(header).toEqual({ alg: "ES256", kid: "front-approval-test" });
    expect(Object.keys(claims)).toEqual(["aud", "iss", "site", "repo", "sha", "tree", "iat", "exp"]);
    expect(claims).toMatchObject({
      aud: "front-release",
      iss: "weareheadless-dashboard",
      site: SITE,
      repo: REPO,
      sha: SHA,
      tree: TREE,
    });
    // Raw r||s: 64 bytes, not a DER sequence — what dsaEncoding "ieee-p1363" verifies.
    expect(signature).toHaveLength(64);
  });

  it("signs in the raw r||s form the workflow verifies, not DER", async () => {
    const token = await frontApproval(CHANGE);
    const { signed, signature } = parts(token);
    const key = createPublicKey({ key: { kty: "EC", crv: "P-256", x: publicJwk.x, y: publicJwk.y }, format: "jwk" });

    const p1363 = createVerify("SHA256");
    p1363.update(signed);
    expect(p1363.verify({ key, dsaEncoding: "ieee-p1363" }, signature)).toBe(true);

    const der = createVerify("SHA256");
    der.update(signed);
    expect(der.verify({ key, dsaEncoding: "der" }, signature)).toBe(false);
  });

  it("expires ten minutes after it is minted, and an expired token is refused by the workflow's own test", async () => {
    const now = Date.UTC(2026, 11, 14, 9, 30, 0);
    const token = await frontApproval(CHANGE, now);
    const { claims } = parts(token);

    expect(claims.exp).toBe((now / 1000) + APPROVAL_TTL_SECONDS);
    expect((claims.exp as number) - (claims.iat as number)).toBe(600);
    expect(refuse(token, CHANGE, now + 9 * 60_000)).toBeNull();
    expect(refuse(token, CHANGE, now + 10 * 60_000)).toBe("the token has expired");

    const stale = await frontApproval(CHANGE, now - 11 * 60_000);
    expect(refuse(stale, CHANGE, now)).toBe("the token has expired");
  });

  it("does not verify for another sha, and a tampered payload does not verify at all", async () => {
    const token = await frontApproval(CHANGE);
    const [headerPart, payloadPart, signaturePart] = token.split(".") as [string, string, string];
    const claims = JSON.parse(Buffer.from(payloadPart, "base64url").toString("utf8")) as Record<string, unknown>;

    // The same validly signed token, checked against the dispatch of a different commit.
    expect(refuse(token, { ...CHANGE, sha: "a".repeat(40) })).toBe("different change: sha");

    // One character of the payload changed: the signature no longer covers the token.
    const tampered = Buffer.from(JSON.stringify({ ...claims, sha: "b".repeat(40) }));
    const edited = `${headerPart}.${tampered.toString("base64url")}.${signaturePart}`;
    expect(refuse(edited)).toBe("the signature does not verify");
  });

  it("carries no tenant data beyond the site id", async () => {
    const { claims } = parts(await frontApproval(CHANGE));
    expect(claims).not.toHaveProperty("email");
    expect(claims).not.toHaveProperty("customer");
    expect(Object.keys(claims).filter((key) => key.startsWith("site"))).toEqual(["site"]);
  });

  it("logs neither the token nor the key", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const token = await frontApproval(CHANGE);
    const printed = [...log.mock.calls, ...error.mock.calls].flat().map(String).join("\n");
    expect(printed).not.toContain(token);
    expect(printed).not.toContain(String(privateJwk.d));
  });
});

describe("refusing a change no approval can name", () => {
  const cases: { why: string; change: typeof CHANGE; message: string }[] = [
    { why: "an empty sha", change: { ...CHANGE, sha: "" }, message: "not a commit id" },
    { why: "a short sha", change: { ...CHANGE, sha: "3f786850" }, message: "not a commit id" },
    { why: "a non-hex sha", change: { ...CHANGE, sha: "z".repeat(40) }, message: "not a commit id" },
    { why: "an empty tree", change: { ...CHANGE, tree: "" }, message: "No tree was named" },
    { why: "a repo with no owner", change: { ...CHANGE, repo: "platform" }, message: "not a repository" },
    { why: "a repo with two slashes", change: { ...CHANGE, repo: "weareheadless/platform/extra" }, message: "not a repository" },
    { why: "an empty site", change: { ...CHANGE, site: "" }, message: "not a site id" },
    { why: "a site with a space", change: { ...CHANGE, site: "proof front" }, message: "not a site id" },
  ];

  for (const { why, change, message } of cases) {
    it(`refuses ${why}`, async () => {
      await expect(frontApproval(change)).rejects.toBeInstanceOf(FrontApprovalRefusal);
      await expect(frontApproval(change)).rejects.toThrow(message);
      expect(() => frontChange(change)).toThrow(message);
    });
  }

  it("refuses to mint when the platform has no signing key, without echoing the key", async () => {
    delete process.env.SITE_SIGNING_JWK;
    await expect(frontApproval(CHANGE)).rejects.toThrow("SITE_SIGNING_JWK");
  });

  it("refuses a public-only JWK, which cannot sign", async () => {
    process.env.SITE_SIGNING_JWK = JSON.stringify(publicJwk);
    await expect(frontApproval(CHANGE)).rejects.toThrow("not an EC P-256 private key");
  });

  it("refuses a JWK that is not JSON", async () => {
    process.env.SITE_SIGNING_JWK = "not-a-jwk";
    await expect(frontApproval(CHANGE)).rejects.toThrow("not a JSON JWK");
  });
});
