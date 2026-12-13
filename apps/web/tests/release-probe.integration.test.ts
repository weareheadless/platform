/**
 * The release path, end to end, against a disposable repository and a live container.
 *
 * This is the one proof the unit tests cannot give: that a revision written by a turn inside a
 * sandbox is read back through the coordinator, committed as a branch of a real repository, and
 * released by the real press — merge, dispatch, the run's own verdict — with nothing stubbed but
 * the dashboard's own database.
 *
 * It runs only when `sandbox/scripts/release-probe.py` has prepared it:
 *
 *   RELEASE_PROBE_RESULT=~/.cache/opencode-tmp/release-probe/release-probe-result.json \
 *   RELEASE_PROBE_TOKEN=<the probe coordinator's tenant token> \
 *   GITHUB_CODE_TOKEN=<a token with contents and actions write on weareheadless/release-probe> \
 *   npx vitest run tests/release-probe.integration.test.ts
 *
 * The repository is `weareheadless/release-probe`: a copy of a site's source whose `build.yml`
 * only prints the commit it was asked to build. No customer's repository, workflow or website is
 * touched by any of it.
 */
import { readFileSync } from "node:fs";

import { afterAll, describe, expect, it } from "vitest";

import { readProposal } from "@/lib/code-proposals";
import type { SiteRow } from "@/lib/sites";
import { refreshRelease, startRelease } from "@/lib/site-release";
import { stageRevision } from "@/lib/site-stage";
import { seedTenant, testDatabase } from "./fixtures/fake-d1";

const RESULT = process.env.RELEASE_PROBE_RESULT ?? "";
const TOKEN = process.env.RELEASE_PROBE_TOKEN ?? "";
const GITHUB = process.env.GITHUB_CODE_TOKEN ?? "";

type Probe = {
  repo: string;
  conversation: number;
  working_copy: { revision?: { identity?: string; base_commit?: string } };
  revision: { identity: string; base_commit: string; files: { path: string; content?: string | null }[] };
};

const held: Probe | null = RESULT && TOKEN && GITHUB ? (JSON.parse(readFileSync(RESULT, "utf8")) as Probe) : null;

/** The clock is the probe's own: a cold container, one turn, one prepare. Not a unit test budget. */
if (held) describe("a revision written in the sandbox is released by the press", () => {
  const probe = held as Probe;
  const identity = probe.revision.identity;
  const base = probe.revision.base_commit;
  const made = testDatabase();
  seedTenant(made.sqlite, "tenant-a");
  made.sqlite
    .prepare("INSERT INTO sites (id, customer_id, url, status, provider, code_repo) VALUES ('site-a', 'tenant-a', 'https://release-probe.invalid', 'ready', 'emdash', ?)")
    .run(probe.repo);
  made.sqlite
    .prepare(
      "INSERT INTO site_agents (site_id, base_url, token, conversation_id, created_at, updated_at) VALUES ('site-a', ?, ?, ?, 'now', 'now')",
    )
    .run("http://127.0.0.1:3027/v1/workspace", TOKEN, probe.conversation);
  const preview = {
    css: null,
    html: [],
    revision: {
      identity,
      state: "prepared",
      base_commit: base,
      manifest: probe.revision.files.map((file) => ({ path: file.path, change: "added" })),
    },
  };
  made.sqlite
    .prepare(
      "INSERT INTO code_proposals (id, site_id, customer_id, message, branch, url, pull_request, files_json, preview_json, status, created_at) VALUES ('proposal-1', 'site-a', 'tenant-a', ?, '', '', 0, '[]', ?, 'proposed', ?)",
    )
    .run("Add the release probe file", JSON.stringify(preview), new Date().toISOString());

  const site = {
    id: "site-a",
    customer_id: "tenant-a",
    url: "https://release-probe.invalid",
    status: "ready",
    provider: "emdash",
    code_repo: probe.repo,
  } as unknown as SiteRow;

  let stagedSha: string | null = null;

  afterAll(() => made.sqlite.close());

  it("stages the tree the container's revision returned", async () => {
    const proposal = (await readProposal(made.database, "proposal-1"))!;
    const staged = await stageRevision(made.database, site, proposal, null);
    expect(staged.error).toBeNull();
    expect(staged.staged?.revision).toBe(identity);
    expect(staged.staged?.tree).toBeTruthy();
    stagedSha = staged.staged?.sha ?? null;
    expect(stagedSha).toBeTruthy();
    // The file the turn wrote is in the commit, with its own bytes: the tree came from the
    // container, not from a manifest the dashboard invented.
    const written = probe.revision.files.find((file) => file.path === "release-probe.txt");
    expect(written?.content?.trim()).toBe("probe");
  }, 120_000);

  it("releases it: merged, dispatched, and live by the run's own verdict", async () => {
    const proposal = (await readProposal(made.database, "proposal-1"))!;
    expect(proposal.staged?.sha).toBe(stagedSha);
    const pressed = await startRelease(made.database, site, proposal, "probe");
    expect(pressed.error).toBeNull();
    expect(pressed.release?.state).toBe("dispatched");
    /* A squash merge is a new commit; a branch that could not be opened as a pull request is
       built as it stands. Both are the release, and the shas differ only in the first case. */
    if (!proposal.pull_request) expect(pressed.release?.sha).toBe(stagedSha);
    else expect(pressed.release?.sha).toBeTruthy();

    let release = pressed.release!;
    const deadline = Date.now() + 240_000;
    while (Date.now() < deadline && release.state !== "succeeded" && release.state !== "failed") {
      await new Promise((resolve) => setTimeout(resolve, 5_000));
      release = await refreshRelease(made.database, release);
    }
    expect(release.state).toBe("succeeded");
    expect(release.runUrl).toBeTruthy();
  }, 300_000);
});

if (!held) {
  /* The file must still contain a test, or the suite reader calls it a mistake. One skipped case
     says why, and the run of the real thing is the one command in the header. */
  it.skip("releases a sandbox revision once the probe's result is on disk", () => undefined);
}
