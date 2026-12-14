import { createPublicKey, verify } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { dispatchFrontRelease } from "@/lib/front-dispatch";

/**
 * The dashboard half of the protected release: mint the approval, dispatch `build.yml` once.
 *
 * The workflow is one file in the platform repository, so the request is one POST to that
 * repository's dispatch endpoint. What is asserted here is what the workflow depends on: the exact
 * URL, method, credential and body, and that every failure is a sentence rather than an exception.
 * No network: `fetch` is stubbed the way GitHub answers, and the approval inside the body is
 * verified against the public half of the same key.
 */

const PLATFORM = "weareheadless/headless-platform";
const CHANGE = {
  site: "proof-front-engine-20261213",
  repo: "weareheadless/fixture-site",
  sha: "3f786850e387550fdab836ed7e6dc881de23001b",
  tree: "9b2b1a3f4c5d6e7f8091a2b3c4d5e6f708192a3b",
};

type Call = { url: string; method: string; headers: Headers; body: Record<string, unknown> | null };

let calls: Call[] = [];
let reply: () => Response;
let publicJwk: JsonWebKey;
let privateJwk: JsonWebKey & { kid?: string };

function answer(response: Response): void {
  reply = () => response;
}

beforeEach(async () => {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const { d, ...rest } = (await crypto.subtle.exportKey("jwk", pair.privateKey)) as JsonWebKey & { kid?: string };
  privateJwk = { ...rest, d, kid: "front-approval-test" };
  publicJwk = rest;
  process.env.SITE_SIGNING_JWK = JSON.stringify(privateJwk);
  process.env.GITHUB_CODE_TOKEN = "code-token-for-tests";
  process.env.GITHUB_PLATFORM_REPO = PLATFORM;
  delete process.env.GITHUB_PLATFORM_REF;

  calls = [];
  answer(new Response(null, { status: 204 }));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({
        url: String(input),
        method: init?.method ?? "GET",
        headers: new Headers(init?.headers),
        body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null,
      });
      return reply();
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete process.env.SITE_SIGNING_JWK;
  delete process.env.GITHUB_CODE_TOKEN;
  delete process.env.GITHUB_PLATFORM_REPO;
  delete process.env.GITHUB_PLATFORM_REF;
});

/** The approval in the body, checked the way the workflow's `(b)` step checks it. */
function approvalOf(body: Record<string, unknown>): { claims: Record<string, unknown>; verified: boolean; signature: number } {
  const inputs = body.inputs as Record<string, string>;
  const [headerPart, payloadPart, signaturePart] = (inputs.approval ?? "").split(".") as [string, string, string];
  const key = createPublicKey({ key: { kty: "EC", crv: "P-256", x: publicJwk.x, y: publicJwk.y }, format: "jwk" });
  const signature = Buffer.from(signaturePart, "base64url");
  return {
    claims: JSON.parse(Buffer.from(payloadPart, "base64url").toString("utf8")) as Record<string, unknown>,
    verified: verify("sha256", Buffer.from(`${headerPart}.${payloadPart}`), { key, dsaEncoding: "ieee-p1363" }, signature),
    signature: signature.length,
  };
}

describe("dispatching a front release", () => {
  it("POSTs one dispatch to the platform workflow, with the change and an approval for exactly it", async () => {
    const result = await dispatchFrontRelease(CHANGE);

    expect(result).toEqual({ dispatched: true, runUrl: `https://github.com/${PLATFORM}/actions/workflows/build.yml` });
    expect(calls).toHaveLength(1);
    const [call] = calls as [Call];
    expect(call.method).toBe("POST");
    expect(call.url).toBe(`https://api.github.com/repos/${PLATFORM}/actions/workflows/build.yml/dispatches`);
    expect(call.headers.get("authorization")).toBe("Bearer code-token-for-tests");
    expect(call.headers.get("accept")).toBe("application/vnd.github+json");
    expect(call.headers.get("content-type")).toBe("application/json");

    expect(call.body?.ref).toBe("main");
    const inputs = call.body?.inputs as Record<string, string>;
    expect(Object.keys(inputs)).toEqual(["site", "repo", "sha", "tree", "approval"]);
    expect(inputs).toMatchObject({ site: CHANGE.site, repo: CHANGE.repo, sha: CHANGE.sha, tree: CHANGE.tree });

    const approval = approvalOf(call.body as Record<string, unknown>);
    expect(approval.verified).toBe(true);
    expect(approval.signature).toBe(64);
    expect(approval.claims).toMatchObject({
      aud: "front-release",
      iss: "weareheadless-dashboard",
      site: CHANGE.site,
      repo: CHANGE.repo,
      sha: CHANGE.sha,
      tree: CHANGE.tree,
    });
    expect((approval.claims.exp as number) - (approval.claims.iat as number)).toBe(600);
  });

  it("takes the ref from GITHUB_PLATFORM_REF when it is set", async () => {
    process.env.GITHUB_PLATFORM_REF = "release-please";
    await dispatchFrontRelease(CHANGE);
    expect((calls[0] as Call).body?.ref).toBe("release-please");
  });

  it("reports the run URL from the response headers when GitHub names one", async () => {
    const run = "https://github.com/weareheadless/platform/actions/runs/1844674407";
    answer(new Response(null, { status: 204, headers: { location: run } }));
    expect(await dispatchFrontRelease(CHANGE)).toEqual({ dispatched: true, runUrl: run });
  });

  it("surfaces GitHub's own words when it refuses the dispatch", async () => {
    answer(
      new Response(JSON.stringify({ message: "Workflow does not have 'workflow_dispatch' trigger", documentation_url: "https://docs.github.com" }), {
        status: 422,
        headers: { "content-type": "application/json" },
      }),
    );
    const result = await dispatchFrontRelease(CHANGE);
    expect(result.dispatched).toBe(false);
    expect(result.dispatched === false && result.error).toContain("422");
    expect(result.dispatched === false && result.error).toContain("Workflow does not have 'workflow_dispatch' trigger");
  });

  it("keeps a long refusal to a line short enough to show", async () => {
    answer(new Response(JSON.stringify({ message: `refused: ${"x".repeat(500)}` }), { status: 500 }));
    const result = await dispatchFrontRelease(CHANGE);
    expect(result.dispatched).toBe(false);
    expect((result as { error: string }).error.length).toBeLessThan(260);
  });

  it("dispatches nothing when the approval cannot be minted", async () => {
    delete process.env.SITE_SIGNING_JWK;
    const result = await dispatchFrontRelease(CHANGE);
    expect(result).toEqual({
      dispatched: false,
      error: "The platform has no signing key (SITE_SIGNING_JWK), so no approval can be minted.",
    });
    expect(calls).toHaveLength(0);
  });

  it("dispatches nothing for a change no approval can name", async () => {
    const result = await dispatchFrontRelease({ ...CHANGE, sha: "not-a-sha" });
    expect(result.dispatched).toBe(false);
    expect(calls).toHaveLength(0);
  });

  it("refuses before the request when no platform repository is configured", async () => {
    delete process.env.GITHUB_PLATFORM_REPO;
    const result = await dispatchFrontRelease(CHANGE);
    expect(result.dispatched).toBe(false);
    expect((result as { error: string }).error).toContain("GITHUB_PLATFORM_REPO");
    expect(calls).toHaveLength(0);
  });

  it("turns a network failure into a refusal instead of throwing", async () => {
    reply = () => {
      throw new Error("connect ECONNREFUSED 140.82.112.6:443");
    };
    vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(dispatchFrontRelease(CHANGE)).resolves.toEqual({
      dispatched: false,
      error: "The release could not be sent to GitHub, so nothing was started.",
    });
  });

  it("never puts the approval in the answer or in a logged line", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await dispatchFrontRelease(CHANGE);
    const approval = ((calls[0] as Call).body?.inputs as Record<string, string>).approval ?? "";

    expect(approval.split(".")).toHaveLength(3);
    expect(JSON.stringify(result)).not.toContain(approval);
    expect(logged.mock.calls.flat().map(String).join("\n")).not.toContain(approval);

    // The refusal path logs GitHub's reason, which must still not be the token.
    answer(new Response(JSON.stringify({ message: "Not Found" }), { status: 404 }));
    const refused = await dispatchFrontRelease(CHANGE);
    expect(JSON.stringify(refused)).not.toContain(approval);
    expect(logged.mock.calls.flat().map(String).join("\n")).not.toContain(approval);
  });
});
