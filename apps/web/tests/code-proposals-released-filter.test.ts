import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createProposal, latestProposal, latestProposalForSite, latestWorkspaceProposal } from "@/lib/code-proposals";
import { seedTenant, testDatabase } from "./fixtures/fake-d1";

/**
 * Releasing a proposal changes its status to `released`, not the older proposed rows on the site.
 * Those rows must not come back as the change the workspace is offering, while a genuinely newer
 * edit made after the release still must. The filter belongs in SQL, scoped by site, before the
 * row limit: a release on one site says nothing about another site under the same customer.
 */

function world() {
  const { database, sqlite } = testDatabase();
  seedTenant(sqlite, "tenant-a");
  sqlite.prepare("INSERT INTO customers (id, name) VALUES ('tenant-b', 'Other tenant')").run();
  for (const [id, customer] of [
    ["site-a", "tenant-a"],
    ["site-a2", "tenant-a"],
    ["site-b", "tenant-b"],
  ] as const) {
    sqlite
      .prepare("INSERT INTO sites (id, customer_id, url, status) VALUES (?, ?, ?, 'ready')")
      .run(id, customer, `https://${id}.invalid`);
  }
  return { database, sqlite };
}

type Fixture = ReturnType<typeof world>;

async function proposal(
  { database, sqlite }: Fixture,
  options: {
    id: string;
    site?: string;
    customer?: string;
    at: string;
    status?: "proposed" | "released" | "withdrawn";
    branch?: string;
    preview?: boolean;
  },
) {
  const created = await createProposal(database, {
    id: options.id,
    site_id: options.site ?? "site-a",
    customer_id: options.customer ?? "tenant-a",
    message: `Change ${options.id}`,
    branch: options.branch ?? "",
    url: "",
    pull_request: false,
    files: [{ path: "src/Header.astro", find: "old", replace: `new-${options.id}` }],
    preview: options.preview === false ? null : { css: ".brand { color: red; }", html: [] },
    author: "owner",
  });
  sqlite
    .prepare("UPDATE code_proposals SET created_at = ?, status = ? WHERE id = ?")
    .run(options.at, options.status ?? "proposed", created.id);
  return created;
}

const at = (minute: number) => new Date(Date.UTC(2026, 11, 10, 12, minute, 0)).toISOString();

// The fixture rows sit on 2026-12-10 and the lookup ignores rows older than 14 days, so pin the
// clock to the day the fixture was written against instead of letting it drift past the window.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-10T12:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
});

describe("proposals superseded by a newer release", () => {
  it("does not offer an older proposed row once a newer row on the same site is released", async () => {
    const state = world();
    await proposal(state, { id: "old-a", at: at(1) });
    await proposal(state, { id: "old-b", at: at(2) });
    await proposal(state, { id: "released", at: at(3), status: "released", branch: "webmaster/fix" });

    expect(await latestProposalForSite(state.database, "site-a")).toBeNull();
    expect(await latestProposal(state.database, "tenant-a")).toBeNull();
  });

  it("keeps a genuine proposal made after the release on the same site", async () => {
    const state = world();
    await proposal(state, { id: "old", at: at(1) });
    await proposal(state, { id: "released", at: at(2), status: "released", branch: "webmaster/fix" });
    await proposal(state, { id: "new", at: at(3) });

    expect((await latestProposalForSite(state.database, "site-a"))?.id).toBe("new");
    expect((await latestProposal(state.database, "tenant-a"))?.id).toBe("new");
  });

  it("keeps the existing 14-day activity limit for offered proposals", async () => {
    const state = world();
    const old = new Date(Date.now() - 20 * 24 * 60 * 60 * 1000).toISOString();
    await proposal(state, { id: "stale", at: old });

    expect(await latestProposalForSite(state.database, "site-a")).toBeNull();
    expect(await latestProposal(state.database, "tenant-a")).toBeNull();
  });

  it("scopes a release to its own site in the customer-wide lookup", async () => {
    const state = world();
    await proposal(state, { id: "old-a", site: "site-a", at: at(1) });
    await proposal(state, { id: "released-a", site: "site-a", at: at(2), status: "released", branch: "webmaster/fix" });
    await proposal(state, { id: "pending-a2", site: "site-a2", at: at(1), customer: "tenant-a" });
    await proposal(state, { id: "pending-b", site: "site-b", at: at(4), customer: "tenant-b" });

    expect((await latestProposalForSite(state.database, "site-a"))).toBeNull();
    expect((await latestProposalForSite(state.database, "site-a2"))?.id).toBe("pending-a2");
    expect((await latestProposalForSite(state.database, "site-b"))?.id).toBe("pending-b");
    expect((await latestProposal(state.database, "tenant-a"))?.id).toBe("pending-a2");
    expect((await latestProposal(state.database, "tenant-b"))?.id).toBe("pending-b");
  });

  it("does not let a release on one site hide an older workspace proposal on another", async () => {
    const state = world();
    await proposal(state, { id: "workspace-a2", site: "site-a2", at: at(1), branch: "" });
    await proposal(state, { id: "released-a", site: "site-a", at: at(2), status: "released", branch: "" });

    expect((await latestWorkspaceProposal(state.database, "site-a"))).toBeNull();
    expect((await latestWorkspaceProposal(state.database, "site-a2"))?.id).toBe("workspace-a2");
  });
});

describe("workspace reuse after a release", () => {
  it("does not reuse an older workspace row behind a newer released row on the same site", async () => {
    const state = world();
    await proposal(state, { id: "workspace-old", at: at(1), branch: "" });
    await proposal(state, { id: "released", at: at(2), status: "released", branch: "webmaster/fix" });

    expect(await latestWorkspaceProposal(state.database, "site-a")).toBeNull();
  });

  it("reuses a workspace row recorded after the release, and only a workspace row", async () => {
    const state = world();
    await proposal(state, { id: "workspace-old", at: at(1), branch: "" });
    await proposal(state, { id: "released", at: at(2), status: "released", branch: "webmaster/fix" });
    await proposal(state, { id: "branch-new", at: at(3), branch: "webmaster/second" });
    await proposal(state, { id: "workspace-new", at: at(4), branch: "" });

    expect((await latestWorkspaceProposal(state.database, "site-a"))?.id).toBe("workspace-new");
  });

  it("still ignores withdrawn workspace rows and branch proposals", async () => {
    const state = world();
    await proposal(state, { id: "workspace-withdrawn", at: at(1), branch: "", status: "withdrawn" });
    await proposal(state, { id: "branch-proposed", at: at(2), branch: "webmaster/fix" });

    expect(await latestWorkspaceProposal(state.database, "site-a")).toBeNull();
  });

  it("orders same-millisecond rows by insertion, so a release after a proposed row supersedes it", async () => {
    const state = world();
    await proposal(state, { id: "earlier", at: at(1) });
    await proposal(state, { id: "later-released", at: at(1), status: "released", branch: "webmaster/fix" });

    expect(await latestProposalForSite(state.database, "site-a")).toBeNull();
  });
});
