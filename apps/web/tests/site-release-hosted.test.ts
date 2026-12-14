import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CodeProposal } from "@/lib/code-proposals";
import type { SiteRow } from "@/lib/sites";
import { claimReview, freezeReview, readReview } from "@/lib/site-reviews";
import { refreshRelease, releaseOfProposal, startRelease } from "@/lib/site-release";
import { readSiteById } from "@/lib/sites";
import { seedTenant, testDatabase } from "./fixtures/fake-d1";

/**
 * A hosted EmDash front is dispatched through the platform's protected workflow, not the site's
 * repository workflow. The merged commit's tree must match the reviewed tree, and the platform
 * run's head is the platform commit rather than the site commit.
 */

const PLATFORM = "weareheadless/headless-platform";
const SITE = "site-h";
const REPO = "weareheadless/fixture-site";
const REVISION = "rev-0123456789abcdef";
const BASE = "db6e9511475f4061130c57ca453a1ae959652e14";
const STAGED_SHA = "3f786850e387550fdab836ed7e6dc881de23001b";
const MERGED_SHA = "4a897961f4986610ebc948fe8f7dd992ef34112c";
const TREE = "9b2b1a3f4c5d6e7f8091a2b3c4d5e6f708192a3b";

type Call = { url: string; method: string; body: Record<string, unknown> | null };
let calls: Call[] = [];
let answers: Array<{ status: number; body?: unknown }> = [];

function world() {
  const { database, sqlite } = testDatabase();
  seedTenant(sqlite, "tenant-a");
  sqlite
    .prepare("INSERT INTO sites (id, customer_id, url, status, provider, code_repo) VALUES (?, 'tenant-a', 'https://fixture.invalid', 'ready', 'emdash', ?)")
    .run(SITE, REPO);
  sqlite
    .prepare(
      "INSERT INTO code_proposals (id, site_id, customer_id, message, branch, url, pull_request, files_json, status, created_at) VALUES ('proposal-h', ?, 'tenant-a', 'Change the front', 'webmaster/front', 'https://github.com/weareheadless/fixture-site/pull/7', 1, '[]', 'proposed', ?)",
    )
    .run(SITE, new Date().toISOString());
  return { database };
}

const proposal = {
  id: "proposal-h",
  site_id: SITE,
  customer_id: "tenant-a",
  message: "Change the front",
  branch: "webmaster/front",
  url: "https://github.com/weareheadless/fixture-site/pull/7",
  pull_request: true,
  files: [],
  preview: null,
  status: "proposed",
  author: null,
  created_at: new Date().toISOString(),
  revision: { identity: REVISION, state: "prepared", baseCommit: BASE, tree: TREE },
  staged: { branch: "webmaster/front", revision: REVISION, sha: STAGED_SHA, tree: TREE, at: new Date().toISOString() },
} as unknown as CodeProposal;

const site = {
  id: SITE,
  customer_id: "tenant-a",
  url: "https://fixture.invalid",
  status: "ready",
  provider: "emdash",
  code_repo: REPO,
} as unknown as SiteRow;

beforeEach(async () => {
  calls = [];
  answers = [];
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const { d, ...rest } = (await crypto.subtle.exportKey("jwk", pair.privateKey)) as JsonWebKey;
  process.env.SITE_SIGNING_JWK = JSON.stringify({ ...rest, d, kid: "hosted-release-test" });
  process.env.GITHUB_CODE_TOKEN = "test-token";
  process.env.GITHUB_PLATFORM_REPO = PLATFORM;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : null });
      const next = answers.shift();
      if (!next) throw new Error(`unexpected request: ${url}`);
      return new Response(next.body === undefined ? null : JSON.stringify(next.body), {
        status: next.status,
        headers: { "content-type": "application/json" },
      });
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.SITE_SIGNING_JWK;
  delete process.env.GITHUB_CODE_TOKEN;
  delete process.env.GITHUB_PLATFORM_REPO;
});

describe("hosted releases through the protected platform workflow", () => {
  it("merges, verifies the tree, and dispatches the platform workflow instead of a site workflow", async () => {
    const { database } = world();
    const row = (await readSiteById(database, SITE))!;
    const review = await freezeReview(database, row, {
      message: "Change the front",
      proposalId: "proposal-h",
      identity: REVISION,
      baseCommit: BASE,
      tree: TREE,
      author: "owner",
      content: { contract: "content-v1", digest: "", body: { settings: {}, menus: {}, entries: {} } },
    });
    expect(await claimReview(database, SITE, review.id)).toBe(true);

    answers = [
      { status: 200, body: { sha: MERGED_SHA } },
      { status: 200, body: { tree: { sha: TREE } } },
      { status: 200, body: { workflow_run_id: 4242, run_url: `https://api.github.com/repos/${PLATFORM}/actions/runs/4242` } },
    ];
    const { release, error } = await startRelease(database, site, proposal, "operator", review.id);
    expect(error).toBeNull();
    expect(release?.repo).toBe(PLATFORM);
    expect(release?.sha).toBe(MERGED_SHA);
    expect(release?.runId).toBe("4242");
    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      `PUT https://api.github.com/repos/${REPO}/pulls/7/merge`,
      `GET https://api.github.com/repos/${REPO}/git/commits/${MERGED_SHA}`,
      `POST https://api.github.com/repos/${PLATFORM}/actions/workflows/build.yml/dispatches?return_run_details=true`,
    ]);
    const dispatch = calls[2]!.body!;
    expect(dispatch).toMatchObject({
      ref: "main",
      inputs: { site: SITE, repo: REPO, sha: MERGED_SHA, tree: TREE },
    });
    expect(typeof (dispatch.inputs as Record<string, unknown>).approval).toBe("string");
    expect((await releaseOfProposal(database, "proposal-h"))?.state).toBe("dispatched");

    answers = [
      {
        status: 200,
        body: {
          id: 4242,
          status: "completed",
          conclusion: "success",
          html_url: `https://github.com/${PLATFORM}/actions/runs/4242`,
          head_sha: "platform-main-head-is-not-the-site-commit",
        },
      },
    ];
    const live = await refreshRelease(database, release!);
    expect(live.state).toBe("succeeded");
    await expect(readReview(database, review.id)).resolves.toMatchObject({ status: "published" });
  });

  it("refuses before merging when the stored review does not match the staged revision", async () => {
    const { database } = world();
    const row = (await readSiteById(database, SITE))!;
    const review = await freezeReview(database, row, {
      message: "Change the front",
      proposalId: "proposal-h",
      identity: REVISION,
      baseCommit: BASE,
      tree: "0000000000000000000000000000000000000001",
      author: "owner",
      content: { contract: "content-v1", digest: "", body: { settings: {}, menus: {}, entries: {} } },
    });
    expect(await claimReview(database, SITE, review.id)).toBe(true);
    const { release, error } = await startRelease(database, site, proposal, "operator", review.id);
    expect(release).toBeNull();
    expect(error).toContain("tree");
    expect(calls).toHaveLength(0);
  });
});
