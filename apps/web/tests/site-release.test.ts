import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CodeProposal } from "@/lib/code-proposals";
import type { SiteRow } from "@/lib/sites";
import { latestRelease, refreshRelease, releaseOfProposal, startRelease } from "@/lib/site-release";
import { seedTenant, testDatabase } from "./fixtures/fake-d1";

/**
 * The release: merge the change, ask the site's own repository to build it, read the answer.
 *
 * The platform runs no build (AGENTS.md), so the only thing that can be wrong here is the
 * conversation with GitHub: which ref the run builds, whether a failure becomes a sentence, and
 * whether a GitHub that cannot be reached quietly stops a card from saying "live". These tests
 * answer those, with fetch stubbed the way GitHub answers.
 */

const site = {
  id: "site-a",
  customer_id: "tenant-a",
  url: "https://fixture.invalid",
  status: "ready",
  provider: "wix",
  code_repo: "weareheadless/fixture-site",
} as unknown as SiteRow;

const proposal = {
  id: "proposal-1",
  site_id: "site-a",
  customer_id: "tenant-a",
  message: "Set the line under the name wider",
  branch: "webmaster/set-the-line-wider-abc",
  url: "https://github.com/weareheadless/fixture-site/pull/7",
  pull_request: true,
  files: [{ path: "src/components/Header.astro", find: "letter-spacing: 0.3em", replace: "letter-spacing: 0.4em" }],
  preview: null,
  status: "proposed",
  author: null,
  created_at: new Date().toISOString(),
} as CodeProposal;

type Answer = { status: number; body?: unknown };
let answers: Answer[] = [];
const calls: { url: string; method: string; body: unknown }[] = [];

function answer(status: number, body?: unknown): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function world() {
  const { database, sqlite } = testDatabase();
  seedTenant(sqlite, "tenant-a");
  sqlite
    .prepare("INSERT INTO sites (id, customer_id, url, status, provider, code_repo) VALUES ('site-a', 'tenant-a', 'https://fixture.invalid', 'ready', 'wix', 'weareheadless/fixture-site')")
    .run();
  sqlite
    .prepare(
      "INSERT INTO code_proposals (id, site_id, customer_id, message, branch, url, pull_request, files_json, status, created_at) VALUES ('proposal-1', 'site-a', 'tenant-a', ?, ?, ?, 1, ?, 'proposed', ?)",
    )
    .run(proposal.message, proposal.branch, proposal.url, JSON.stringify(proposal.files), proposal.created_at);
  return { database };
}

beforeEach(() => {
  answers = [];
  calls.length = 0;
  process.env.GITHUB_CODE_TOKEN = "test-token";
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : null });
      const next = answers.shift();
      if (!next) throw new Error(`unexpected request: ${url}`);
      return answer(next.status, next.body);
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.GITHUB_CODE_TOKEN;
});

describe("releasing a proposed change", () => {
  it("merges the pull request, then asks the repository to build that commit", async () => {
    const { database } = world();
    answers = [
      { status: 200, body: { id: 1 } }, // the release workflow exists
      { status: 200, body: { sha: "merged-sha" } }, // the merge
      { status: 204 }, // the dispatch
    ];

    const { release, error } = await startRelease(database, site, proposal, "operator");
    expect(error).toBeNull();
    expect(release?.state).toBe("dispatched");
    expect(release?.sha).toBe("merged-sha");
    expect(calls.map((call) => `${call.method} ${call.url.replace("https://api.github.com", "")}`)).toEqual([
      "GET /repos/weareheadless/fixture-site/actions/workflows/build.yml",
      "PUT /repos/weareheadless/fixture-site/pulls/7/merge",
      "POST /repos/weareheadless/fixture-site/actions/workflows/build.yml/dispatches",
    ]);
    // The run builds exactly the commit the owner's click produced, on main's workflow.
    expect(calls[2]!.body).toMatchObject({ ref: "main", inputs: { branch: "merged-sha" } });
    expect((await releaseOfProposal(database, "proposal-1"))?.state).toBe("dispatched");
  });

  it("says so in one sentence when the repository has no release workflow", async () => {
    const { database } = world();
    answers = [{ status: 404, body: { message: "Not Found" } }];
    const { release, error } = await startRelease(database, site, proposal, "operator");
    expect(release).toBeNull();
    expect(error).toContain("no release workflow");
    expect(calls).toHaveLength(1);
  });

  it("refuses a change that no longer applies instead of releasing something else", async () => {
    const { database } = world();
    answers = [
      { status: 200, body: { id: 1 } },
      { status: 405, body: { message: "Pull Request is not mergeable" } },
      { status: 200, body: { merged: false } },
    ];
    const { release, error } = await startRelease(database, site, proposal, "operator");
    expect(release).toBeNull();
    expect(error).toContain("no longer applies cleanly");
    expect(calls.some((call) => call.url.endsWith("/dispatches"))).toBe(false);
  });

  it("does not release a site with no repository mapping", async () => {
    const { database } = world();
    const { error } = await startRelease(database, { ...site, code_repo: null } as unknown as SiteRow, proposal, "operator");
    expect(error).toContain("no repository");
    expect(calls).toHaveLength(0);
  });

  it("builds a released proposal again when its previous release failed", async () => {
    const { database } = world();
    await database
      .prepare(
        "INSERT INTO site_releases (id, site_id, proposal_id, repo, branch, sha, state, requested_by, created_at, finished_at) VALUES ('rel-failed', 'site-a', 'proposal-1', 'weareheadless/fixture-site', 'main', 'old-sha', 'failed', 'operator', '2026-12-14T00:00:00Z', '2026-12-14T00:01:00Z')",
      )
      .run();
    await database.prepare("UPDATE code_proposals SET status = 'released' WHERE id = 'proposal-1'").run();
    answers = [
      { status: 200, body: { id: 1 } },
      { status: 200, body: { sha: "merged-sha" } },
      { status: 204 },
    ];

    const { release, error } = await startRelease(database, site, { ...proposal, status: "released" }, "operator");

    expect(error).toBeNull();
    expect(release?.id).not.toBe("rel-failed");
    expect(release).toMatchObject({ state: "dispatched", sha: "merged-sha" });
    expect(calls.map((call) => `${call.method} ${call.url.replace("https://api.github.com", "")}`)).toEqual([
      "GET /repos/weareheadless/fixture-site/actions/workflows/build.yml",
      "PUT /repos/weareheadless/fixture-site/pulls/7/merge",
      "POST /repos/weareheadless/fixture-site/actions/workflows/build.yml/dispatches",
    ]);
    expect((await releaseOfProposal(database, "proposal-1"))?.id).toBe(release!.id);
  });
});

describe("what the build said", () => {
  it("turns a finished run into 'live', with the time it finished", async () => {
    const { database } = world();
    answers = [
      { status: 200, body: { id: 1 } },
      { status: 200, body: { sha: "merged-sha" } },
      { status: 204 },
    ];
    const { release } = await startRelease(database, site, proposal, "operator");

    answers = [{ status: 200, body: { workflow_runs: [{ id: 99, status: "completed", conclusion: "success", html_url: "https://github.com/run/99", head_sha: "merged-sha" }] } }];
    const after = await refreshRelease(database, release!);
    expect(after.state).toBe("succeeded");
    expect(after.finishedAt).toBeTruthy();
    expect((await latestRelease(database, "site-a"))?.runId).toBe("99");
  });

  it("names the step that failed, and leaves the site unchanged", async () => {
    const { database } = world();
    answers = [
      { status: 200, body: { id: 1 } },
      { status: 200, body: { sha: "merged-sha" } },
      { status: 204 },
    ];
    const { release } = await startRelease(database, site, proposal, "operator");

    answers = [
      { status: 200, body: { workflow_runs: [{ id: 99, status: "completed", conclusion: "failure", html_url: "https://github.com/run/99", head_sha: "merged-sha" }] } },
      { status: 200, body: { jobs: [{ steps: [{ name: "npm ci", conclusion: "success" }, { name: "Publish on Wix", conclusion: "failure" }] }] } },
    ];
    const after = await refreshRelease(database, release!);
    expect(after.state).toBe("failed");
    expect(after.detail).toBe('The build failed at "Publish on Wix".');
  });

  it("settles the proposal's claimed review published when the release succeeds", async () => {
    const { database } = world();
    answers = [
      { status: 200, body: { id: 1 } },
      { status: 200, body: { sha: "merged-sha" } },
      { status: 204 },
    ];
    const { recordReview, claimReview, readReview } = await import("@/lib/site-reviews");
    const { readSiteById } = await import("@/lib/sites");
    const row = (await readSiteById(database, "site-a"))!;
    const review = await recordReview(database, row, { message: proposal.message, proposalId: "proposal-1", identity: "rev-1", author: "owner" });
    expect(await claimReview(database, "site-a", review.id)).toBe(true);
    const { release } = await startRelease(database, site, proposal, "operator", review.id);
    expect(release?.reviewId).toBe(review.id);

    answers = [{ status: 200, body: { workflow_runs: [{ id: 99, status: "completed", conclusion: "success", html_url: "https://github.com/run/99", head_sha: "merged-sha" }] } }];
    await refreshRelease(database, release!);
    const settled = (await readReview(database, review.id))!;
    expect(settled.status).toBe("published");
    expect(settled.finished_at).not.toBeNull();
    expect(settled.error).toBeNull();
  });

  it("settles the proposal's claimed review failed, with the build error, when the release fails", async () => {
    const { database } = world();
    answers = [
      { status: 200, body: { id: 1 } },
      { status: 200, body: { sha: "merged-sha" } },
      { status: 204 },
    ];
    const { recordReview, claimReview, readReview } = await import("@/lib/site-reviews");
    const { readSiteById } = await import("@/lib/sites");
    const row = (await readSiteById(database, "site-a"))!;
    const review = await recordReview(database, row, { message: proposal.message, proposalId: "proposal-1", identity: "rev-1", author: "owner" });
    expect(await claimReview(database, "site-a", review.id)).toBe(true);
    const { release } = await startRelease(database, site, proposal, "operator", review.id);

    answers = [
      { status: 200, body: { workflow_runs: [{ id: 99, status: "completed", conclusion: "failure", html_url: "https://github.com/run/99", head_sha: "merged-sha" }] } },
      { status: 200, body: { jobs: [{ steps: [{ name: "Publish on Wix", conclusion: "failure" }] }] } },
    ];
    await refreshRelease(database, release!);
    const settled = (await readReview(database, review.id))!;
    expect(settled.status).toBe("failed");
    expect(settled.error).toBe('The build failed at "Publish on Wix".');
    expect(settled.finished_at).not.toBeNull();
  });

  it("settles the exact claimed review only, never a newer review for the same proposal", async () => {
    const { database } = world();
    answers = [
      { status: 200, body: { id: 1 } },
      { status: 200, body: { sha: "merged-sha" } },
      { status: 204 },
    ];
    const { recordReview, claimReview, readReview } = await import("@/lib/site-reviews");
    const { readSiteById } = await import("@/lib/sites");
    const row = (await readSiteById(database, "site-a"))!;
    const claimed = await recordReview(database, row, {
      message: proposal.message,
      proposalId: "proposal-1",
      identity: "rev-1",
      author: "owner",
    });
    expect(await claimReview(database, "site-a", claimed.id)).toBe(true);
    const { release } = await startRelease(database, site, proposal, "operator", claimed.id);
    expect(release?.reviewId).toBe(claimed.id);
    const stored = database.prepare("SELECT review_id FROM site_releases WHERE id = ?1").bind(release!.id);
    expect(((await stored.first<{ review_id: string | null }>())?.review_id ?? null)).toBe(claimed.id);

    // A newer review for the same proposal id exists while the build runs.
    const newer = await recordReview(database, row, {
      message: proposal.message,
      proposalId: "proposal-1",
      identity: "rev-2",
      author: "owner",
    });
    expect(newer.id).not.toBe(claimed.id);
    expect((await readReview(database, newer.id))!.status).toBe("ready");

    answers = [
      { status: 200, body: { workflow_runs: [{ id: 99, status: "completed", conclusion: "success", html_url: "https://github.com/run/99", head_sha: "merged-sha" }] } },
    ];
    await refreshRelease(database, release!);
    expect((await readReview(database, claimed.id))!.status).toBe("published");
    // The newer review is untouched: the release settled only the review it claimed.
    const afterNewer = (await readReview(database, newer.id))!;
    expect(afterNewer.status).toBe("ready");
    expect(afterNewer.finished_at).toBeNull();
  });

  it("keeps the last known state when GitHub cannot be reached", async () => {
    const { database } = world();
    answers = [
      { status: 200, body: { id: 1 } },
      { status: 200, body: { sha: "merged-sha" } },
      { status: 204 },
    ];
    const { release } = await startRelease(database, site, proposal, "operator");
    vi.stubGlobal("fetch", vi.fn(async () => {
      throw new Error("network down");
    }));
    const after = await refreshRelease(database, release!);
    expect(after.state).toBe("dispatched");
  });
});
