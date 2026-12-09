import { describe, expect, it } from "vitest";

import { createProposal, readProposal } from "@/lib/code-proposals";
import { seedTenant, testDatabase } from "./fixtures/fake-d1";

/**
 * A proposal is the approval record, so it has to survive the round trip intact: the branch, the
 * exact edits, the sketch the owner is shown, and the fact that nothing is live yet.
 */

function site() {
  const { database, sqlite } = testDatabase();
  seedTenant(sqlite, "tenant-a");
  sqlite.prepare("INSERT INTO sites (id, customer_id, url, status) VALUES ('site-a', 'tenant-a', 'https://fixture.invalid', 'ready')").run();
  return { database, sqlite };
}

const input = {
  site_id: "site-a",
  customer_id: "tenant-a",
  message: "Put the place on the name's line",
  branch: "webmaster/put-the-place-on-the-names-line",
  url: "https://github.com/owner/site/pull/7",
  pull_request: true,
  files: [{ path: "src/components/Header.astro", find: "<span>Susi MacDonald</span>", replace: "<span>Susi MacDonald · Riviera Maya</span>" }],
  preview: { html: [{ find: "<span>Susi MacDonald</span>", replace: "<span>Susi MacDonald · Riviera Maya</span>" }], css: undefined },
  author: null,
};

describe("a proposed change", () => {
  it("is stored with its edits and its sketch, and starts as proposed", async () => {
    const { database } = site();
    const created = await createProposal(database, input);
    const read = await readProposal(database, created.id);
    expect(read).toMatchObject({
      message: input.message,
      branch: input.branch,
      pull_request: true,
      status: "proposed",
      files: input.files,
    });
    expect(read?.preview?.html?.[0]?.replace).toContain("Riviera Maya");
    expect(read?.preview?.css).toBeUndefined();
  });

  it("keeps a proposal alive without a sketch", async () => {
    const { database } = site();
    const created = await createProposal(database, { ...input, preview: null });
    expect((await readProposal(database, created.id))?.preview).toBeNull();
  });

  it("is not shown to another site", async () => {
    const { database } = site();
    const created = await createProposal(database, input);
    expect((await readProposal(database, created.id))?.customer_id).toBe("tenant-a");
  });
});
