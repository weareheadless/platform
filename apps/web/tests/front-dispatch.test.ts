import { createPublicKey, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  dispatchFrontRelease,
  dispatchReviewedFrontRelease,
  frontRunName,
  reconcileFrontRelease,
  reviewedFrontChange,
  type ReviewedFrontInput,
} from "@/lib/front-dispatch";

/**
 * The dashboard half of the protected hosted release: validate the reviewed staged change, mint the
 * approval, dispatch `build.yml` once, and return a definitive platform run identity.
 *
 * The workflow is one file in the platform repository, so the request is one POST to that
 * repository's dispatch endpoint with `return_run_details=true`. What is asserted here is what the
 * workflow depends on: the exact URL, method, credential and body; the approval; that a 204/missing
 * detail response is resolved only by a unique exact run-name correlation and never by platform
 * HEAD; that transport/5xx are uncertain and never resent; and that every failure is a sentence
 * rather than an exception. No network: `fetch` is stubbed the way GitHub answers.
 */

const PLATFORM = "weareheadless/headless-platform";
const CHANGE = {
  site: "proof-front-engine-20261213",
  repo: "weareheadless/fixture-site",
  sha: "3f786850e387550fdab836ed7e6dc881de23001b",
  tree: "9b2b1a3f4c5d6e7f8091a2b3c4d5e6f708192a3b",
};
const REVISION = "rev-0123456789abcdef";
const DISPATCH_AT = Date.UTC(2026, 11, 14, 10, 0, 0);
const DEFAULT_RUN_ID = 4242;

type Call = { url: string; method: string; headers: Headers; body: Record<string, unknown> | null };

let calls: Call[] = [];
let replies: Array<() => Response> = [];
let publicJwk: JsonWebKey;
let privateJwk: JsonWebKey & { kid?: string };

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function noContent(): Response {
  return new Response(null, { status: 204 });
}

function dispatchDetails(runId = DEFAULT_RUN_ID, url = `https://api.github.com/repos/${PLATFORM}/actions/runs/${runId}`): Response {
  return json(200, { workflow_run_id: runId, run_url: url });
}

function replyWith(response: Response): void {
  replies = [() => response];
}

function replyInOrder(...responses: Array<Response | (() => Response)>): void {
  replies = responses.map((response) => (typeof response === "function" ? response : () => response));
}

function reviewed(
  mutate?: (input: {
    site: { id: string; code_repo: string | null };
    proposal: {
      site_id: string;
      status: string;
      revision: { identity?: string | null } | null;
      staged: { revision?: string | null; sha?: string | null; tree?: string | null } | null;
    };
    review: { site_id: string; status: string; source?: { identity?: string | null; tree?: string | null } | null } | null;
  }) => void,
): ReviewedFrontInput {
  const input = {
    site: { id: CHANGE.site, code_repo: CHANGE.repo },
    proposal: {
      site_id: CHANGE.site,
      status: "proposed",
      revision: { identity: REVISION },
      staged: { revision: REVISION, sha: CHANGE.sha, tree: CHANGE.tree },
    },
    review: {
      site_id: CHANGE.site,
      status: "publishing",
      source: { identity: REVISION, tree: CHANGE.tree },
    },
  };
  mutate?.(input);
  return input as unknown as ReviewedFrontInput;
}

function candidate(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 9001,
    event: "workflow_dispatch",
    path: ".github/workflows/build.yml",
    head_branch: "main",
    head_sha: "platform-head-sha",
    display_title: frontRunName(CHANGE),
    created_at: new Date(DISPATCH_AT).toISOString(),
    html_url: `https://github.com/${PLATFORM}/actions/runs/9001`,
    ...overrides,
  };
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
  replies = [() => dispatchDetails()];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({
        url: String(input),
        method: init?.method ?? "GET",
        headers: new Headers(init?.headers),
        body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null,
      });
      const next = replies.shift();
      if (!next) throw new Error(`unexpected request: ${String(input)}`);
      return next();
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

describe("validating a reviewed hosted change", () => {
  it("returns the exact reviewed site/repo/tree with the staged commit", () => {
    expect(reviewedFrontChange(reviewed())).toEqual({
      site: CHANGE.site,
      repo: CHANGE.repo,
      sha: CHANGE.sha,
      tree: CHANGE.tree,
    });
  });

  const cases: { why: string; mutate: Parameters<typeof reviewed>[0]; message: string }[] = [
    { why: "a site with no repository", mutate: (input) => { input.site.code_repo = null; }, message: "no source repository" },
    { why: "another site's change", mutate: (input) => { input.proposal.site_id = "other-site"; }, message: "does not belong to this site" },
    { why: "a released change", mutate: (input) => { input.proposal.status = "released"; }, message: "nothing was dispatched" },
    { why: "no stored review", mutate: (input) => { input.review = null; }, message: "no stored review" },
    { why: "another site's review", mutate: (input) => { if (input.review) input.review.site_id = "other-site"; }, message: "another site" },
    { why: "a superseded review", mutate: (input) => { if (input.review) input.review.status = "superseded"; }, message: "cannot be dispatched" },
    { why: "a failed review", mutate: (input) => { if (input.review) input.review.status = "failed"; }, message: "cannot be dispatched" },
    { why: "no prepared revision", mutate: (input) => { input.proposal.revision = null; }, message: "no prepared revision" },
    { why: "no staged commit", mutate: (input) => { input.proposal.staged = null; }, message: "has not been staged" },
    {
      why: "a stale stage for another revision",
      mutate: (input) => { if (input.proposal.staged) input.proposal.staged.revision = "rev-stale"; },
      message: "different revision",
    },
    {
      why: "a review frozen from another revision",
      mutate: (input) => { if (input.review?.source) input.review.source.identity = "rev-other"; },
      message: "exact revision the stored review froze",
    },
    {
      why: "a review with no source revision",
      mutate: (input) => { if (input.review) input.review.source = { tree: CHANGE.tree }; },
      message: "names no source revision",
    },
    {
      why: "an invalid staged commit",
      mutate: (input) => { if (input.proposal.staged) input.proposal.staged.sha = "not-a-sha"; },
      message: "not a commit id",
    },
    {
      why: "an invalid staged tree",
      mutate: (input) => { if (input.proposal.staged) input.proposal.staged.tree = "not-a-tree"; },
      message: "not a tree id",
    },
    {
      why: "a review with no source tree",
      mutate: (input) => { if (input.review) input.review.source = { identity: REVISION }; },
      message: "names no source tree",
    },
    {
      why: "a staged tree different from the reviewed tree",
      mutate: (input) => { if (input.review?.source) input.review.source.tree = "a".repeat(40); },
      message: "exact source tree",
    },
  ];

  for (const { why, mutate, message } of cases) {
    it(`refuses ${why}, before any approval or request`, async () => {
      expect(() => reviewedFrontChange(reviewed(mutate))).toThrow(message);

      const result = await dispatchReviewedFrontRelease(reviewed(mutate));
      expect(result).toMatchObject({ dispatched: false, status: "refused", httpStatus: null, mayHaveRun: false });
      expect(result.dispatched === false && result.error).toContain(message);
      expect(calls).toHaveLength(0);
    });
  }
});

describe("dispatching a reviewed front release", () => {
  it("POSTs one dispatch to the platform workflow with return_run_details, the change and an approval for exactly it", async () => {
    const result = await dispatchReviewedFrontRelease(reviewed());

    expect(result).toEqual({
      dispatched: true,
      status: "dispatched",
      platformRepo: PLATFORM,
      ref: "main",
      workflow: "build.yml",
      runId: String(DEFAULT_RUN_ID),
      runUrl: `https://github.com/${PLATFORM}/actions/runs/${DEFAULT_RUN_ID}`,
      reconciled: false,
    });
    expect(calls).toHaveLength(1);
    const [call] = calls as [Call];
    expect(call.method).toBe("POST");
    expect(call.url).toBe(`https://api.github.com/repos/${PLATFORM}/actions/workflows/build.yml/dispatches?return_run_details=true`);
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
    const result = await dispatchFrontRelease(CHANGE);
    expect((calls[0] as Call).body?.ref).toBe("release-please");
    expect(result).toMatchObject({ dispatched: true, ref: "release-please" });
  });

  it("returns GitHub's definitive run identity from return_run_details without listing runs", async () => {
    replyWith(dispatchDetails(777, `https://github.com/${PLATFORM}/actions/runs/777`));
    const result = await dispatchFrontRelease(CHANGE);
    expect(result).toEqual({
      dispatched: true,
      status: "dispatched",
      platformRepo: PLATFORM,
      ref: "main",
      workflow: "build.yml",
      runId: "777",
      runUrl: `https://github.com/${PLATFORM}/actions/runs/777`,
      reconciled: false,
    });
    expect(calls).toHaveLength(1);
  });

  it("surfaces GitHub's own words when it refuses the dispatch (4xx) and marks it definitely not started", async () => {
    replyWith(
      json(422, { message: "Workflow does not have 'workflow_dispatch' trigger", documentation_url: "https://docs.github.com" }),
    );
    const result = await dispatchFrontRelease(CHANGE);
    expect(result.dispatched).toBe(false);
    expect(result).toMatchObject({ status: "refused", httpStatus: 422, mayHaveRun: false });
    expect(result.dispatched === false && result.error).toContain("422");
    expect(result.dispatched === false && result.error).toContain("Workflow does not have 'workflow_dispatch' trigger");
    expect(calls).toHaveLength(1);
  });

  it("keeps a long 5xx refusal to a line short enough to show and marks the outcome uncertain", async () => {
    replyWith(json(500, { message: `refused: ${"x".repeat(500)}` }));
    const result = await dispatchFrontRelease(CHANGE);
    expect(result).toMatchObject({ dispatched: false, status: "uncertain", httpStatus: 500, mayHaveRun: true });
    expect((result as { error: string }).error.length).toBeLessThan(260);
    expect(result.dispatched === false && result.error).toContain("500");
    expect(calls).toHaveLength(1);
    expect(calls.some((call) => call.method === "POST")).toBe(true);
  });

  it("dispatches nothing when the approval cannot be minted", async () => {
    delete process.env.SITE_SIGNING_JWK;
    const result = await dispatchFrontRelease(CHANGE);
    expect(result).toEqual({
      dispatched: false,
      status: "refused",
      error: "The platform has no signing key (SITE_SIGNING_JWK), so no approval can be minted.",
      platformRepo: null,
      ref: null,
      httpStatus: null,
      mayHaveRun: false,
    });
    expect(calls).toHaveLength(0);
  });

  it("dispatches nothing for a change no approval can name", async () => {
    const result = await dispatchFrontRelease({ ...CHANGE, sha: "not-a-sha" });
    expect(result).toMatchObject({ dispatched: false, status: "refused", mayHaveRun: false });
    expect(calls).toHaveLength(0);
  });

  it("refuses before the request when no platform repository is configured", async () => {
    delete process.env.GITHUB_PLATFORM_REPO;
    const result = await dispatchFrontRelease(CHANGE);
    expect(result).toMatchObject({ dispatched: false, status: "refused", mayHaveRun: false });
    expect(result.dispatched === false && result.error).toContain("GITHUB_PLATFORM_REPO");
    expect(calls).toHaveLength(0);
  });

  it("refuses before the request when GitHub's credential is missing", async () => {
    delete process.env.GITHUB_CODE_TOKEN;
    const result = await dispatchFrontRelease(CHANGE);
    expect(result).toMatchObject({ dispatched: false, status: "refused", httpStatus: null, mayHaveRun: false });
    expect(result.dispatched === false && result.error).toContain("GITHUB_CODE_TOKEN");
    expect(calls).toHaveLength(0);
  });

  it("turns a transport failure into an uncertain outcome instead of claiming nothing started", async () => {
    replies = [
      () => {
        throw new Error("connect ECONNREFUSED 140.82.112.6:443");
      },
    ];
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await dispatchFrontRelease(CHANGE, { now: () => DISPATCH_AT });
    expect(result).toMatchObject({
      dispatched: false,
      status: "uncertain",
      platformRepo: PLATFORM,
      ref: "main",
      httpStatus: null,
      attemptedAt: DISPATCH_AT,
      mayHaveRun: true,
    });
    expect(result.dispatched === false && result.error).toContain("may have started");
    expect(result.dispatched === false && result.error).toContain("not sent again");
    expect(calls).toHaveLength(1);
    expect(errorLog.mock.calls.flat().map(String).join("\n")).not.toContain("code-token-for-tests");
  });

  it("never puts the approval in the answer or in a logged line", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await dispatchFrontRelease(CHANGE);
    const approval = ((calls[0] as Call).body?.inputs as Record<string, string>).approval ?? "";

    expect(approval.split(".")).toHaveLength(3);
    expect(JSON.stringify(result)).not.toContain(approval);
    expect(logged.mock.calls.flat().map(String).join("\n")).not.toContain(approval);

    // The refusal path logs GitHub's reason, which must still not be the token.
    replyWith(json(404, { message: "Not Found" }));
    const refused = await dispatchFrontRelease(CHANGE);
    expect(JSON.stringify(refused)).not.toContain(approval);
    expect(logged.mock.calls.flat().map(String).join("\n")).not.toContain(approval);
  });
});

describe("exact run correlation when GitHub returns no run details", () => {
  it("resolves a 204 dispatch by one unique exact run-name match, never by platform HEAD and without resending", async () => {
    replyInOrder(noContent(), json(200, { workflow_runs: [candidate({ head_sha: "an-unrelated-platform-head" })] }));
    const result = await dispatchFrontRelease(CHANGE, { now: () => DISPATCH_AT });

    expect(result).toEqual({
      dispatched: true,
      status: "dispatched",
      platformRepo: PLATFORM,
      ref: "main",
      workflow: "build.yml",
      runId: "9001",
      runUrl: `https://github.com/${PLATFORM}/actions/runs/9001`,
      reconciled: true,
    });
    expect(calls.map((call) => `${call.method} ${call.url.replace("https://api.github.com", "")}`)).toEqual([
      `POST /repos/${PLATFORM}/actions/workflows/build.yml/dispatches?return_run_details=true`,
      `GET /repos/${PLATFORM}/actions/workflows/build.yml/runs?event=workflow_dispatch&branch=main&per_page=100`,
    ]);
    expect(calls.some((call) => /\/git\/(ref|commits)/.test(call.url))).toBe(false);
    expect(calls.filter((call) => call.method === "POST")).toHaveLength(1);
  });

  it("waits for GitHub's run list to catch up after a 204 and still dispatches only once", async () => {
    replyInOrder(
      noContent(),
      json(200, { workflow_runs: [] }),
      json(200, { workflow_runs: [candidate()] }),
    );
    const waits: number[] = [];
    const result = await dispatchFrontRelease(CHANGE, {
      now: () => DISPATCH_AT,
      sleep: async (ms) => { waits.push(ms); },
    });
    expect(result).toMatchObject({ dispatched: true, status: "dispatched", runId: "9001", reconciled: true });
    expect(waits).toEqual([1000]);
    expect(calls.map((call) => call.method)).toEqual(["POST", "GET", "GET"]);
  });

  const rejected: { why: string; runs: () => Record<string, unknown>[]; message: string }[] = [
    { why: "no listed run", runs: () => [], message: "no run matching" },
    {
      why: "a candidate only sharing the platform HEAD but naming another site",
      runs: () => [candidate({ display_title: "front another-site " + CHANGE.sha + " " + CHANGE.tree, head_sha: "platform-head-sha" })],
      message: "no run matching",
    },
    { why: "a push event", runs: () => [candidate({ event: "push" })], message: "no run matching" },
    { why: "another workflow path", runs: () => [candidate({ path: ".github/workflows/other.yml" })], message: "no run matching" },
    { why: "another dispatched branch", runs: () => [candidate({ head_branch: "other-branch" })], message: "no run matching" },
    { why: "a run created before the dispatch window", runs: () => [candidate({ created_at: new Date(DISPATCH_AT - 10 * 60_000).toISOString() })], message: "no run matching" },
    { why: "a run with no run-name marker", runs: () => [candidate({ display_title: "Build front artifact" })], message: "no run matching" },
    {
      why: "two matching runs",
      runs: () => [candidate(), candidate({ id: 9002 })],
      message: "2 runs matching",
    },
  ];

  for (const { why, runs, message } of rejected) {
    it(`fails closed on ${why}: uncertain, one POST, never resent`, async () => {
      replyInOrder(noContent(), json(200, { workflow_runs: runs() }));
      const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
      const result = await dispatchFrontRelease(CHANGE, { now: () => DISPATCH_AT, correlationAttempts: 1 });

      expect(result).toMatchObject({
        dispatched: false,
        status: "uncertain",
        platformRepo: PLATFORM,
        ref: "main",
        httpStatus: 204,
        attemptedAt: DISPATCH_AT,
        mayHaveRun: true,
      });
      expect(result.dispatched === false && result.error).toContain(message);
      expect(result.dispatched === false && result.error).toContain("not sent again");
      expect(calls.map((call) => call.method)).toEqual(["POST", "GET"]);
      expect(errorLog.mock.calls.flat().map(String).join("\n")).not.toContain("code-token-for-tests");
    });
  }

  it("fails closed when the run lookup after a 204 fails", async () => {
    replyInOrder(noContent(), json(503, { message: "run lookup unavailable" }));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await dispatchFrontRelease(CHANGE, { now: () => DISPATCH_AT });
    expect(result).toMatchObject({ dispatched: false, status: "uncertain", mayHaveRun: true });
    expect(result.dispatched === false && result.error).toContain("run lookup failed");
    expect(calls.map((call) => call.method)).toEqual(["POST", "GET"]);
  });

  it("reconciles an earlier uncertain dispatch with GET only, never a second POST", async () => {
    replyInOrder(json(503, { message: "dispatch unavailable" }));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const first = await dispatchFrontRelease(CHANGE, { now: () => DISPATCH_AT });
    expect(first).toMatchObject({ dispatched: false, status: "uncertain", mayHaveRun: true, httpStatus: 503 });
    expect(calls.map((call) => call.method)).toEqual(["POST"]);

    calls = [];
    replyWith(json(200, { workflow_runs: [candidate()] }));
    const reconciled = await reconcileFrontRelease(
      CHANGE,
      { platformRepo: PLATFORM, ref: "main", since: first.status === "uncertain" ? first.attemptedAt : 0 },
      { now: () => DISPATCH_AT },
    );
    expect(reconciled).toEqual({
      dispatched: true,
      status: "dispatched",
      platformRepo: PLATFORM,
      ref: "main",
      workflow: "build.yml",
      runId: "9001",
      runUrl: `https://github.com/${PLATFORM}/actions/runs/9001`,
      reconciled: true,
    });
    expect(calls.map((call) => `${call.method} ${call.url.replace("https://api.github.com", "")}`)).toEqual([
      `GET /repos/${PLATFORM}/actions/workflows/build.yml/runs?event=workflow_dispatch&branch=main&per_page=100`,
    ]);

    calls = [];
    replyWith(json(200, { workflow_runs: [] }));
    const missing = await reconcileFrontRelease(
      CHANGE,
      { platformRepo: PLATFORM, ref: "main", since: DISPATCH_AT },
      { now: () => DISPATCH_AT },
    );
    expect(missing).toMatchObject({ dispatched: false, status: "uncertain", mayHaveRun: true });
    expect(missing.dispatched === false && missing.error).toContain("not sent again");
    expect(calls.map((call) => call.method)).toEqual(["GET"]);
  });
});

describe("the workflow correlation marker", () => {
  it("uses the exact frontRunName marker in build.yml", () => {
    const workflow = readFileSync(new URL("../../../.github/workflows/build.yml", import.meta.url), "utf8");
    expect(workflow).toContain('run-name: "front ${{ inputs.site }} ${{ inputs.sha }} ${{ inputs.tree }}"');
    expect(frontRunName(CHANGE)).toBe(`front ${CHANGE.site} ${CHANGE.sha} ${CHANGE.tree}`);
  });
});
