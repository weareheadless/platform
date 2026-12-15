import { renderToStaticMarkup } from "react-dom/server";
import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Wix approvals only work from a verified native Wix preview saved with the stored review.
 * An HTML sketch or unverified preview is refused in both the read model/UI and every server
 * press, including retry; held CMS/menu changes are refused because Wix's native preview cannot
 * represent them. Non-Wix sites keep their existing approval path.
 */

const state = vi.hoisted(() => ({
  database: null as unknown as import("@/lib/d1").D1Database,
  sqlite: null as unknown as Database.Database,
  calls: [] as string[],
}));

vi.mock("@/lib/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db")>()),
  db: async () => state.database,
}));
vi.mock("@/lib/auth", () => ({ requireAccess: async () => ({ sub: "owner", role: "customer", customerId: "tenant-a" }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/navigation", () => ({
  redirect: (target: string) => {
    throw new Error(`NEXT_REDIRECT:${target}`);
  },
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));

const { seedTenant, testDatabase } = await import("./fixtures/fake-d1");

const LIVE = `<!doctype html><html><body><span class="brand">Old words</span></body></html>`;
const NATIVE_PREVIEW = "https://preview.wix.com/site/preview-123";

const contentBody = {
  contract: "content-v1" as const,
  digest: "",
  body: { settings: {}, menus: {}, entries: {} },
};

function revision(identity = "rev-1111222233334444") {
  return {
    identity,
    state: "prepared" as const,
    baseCommit: "db6e951",
    manifest: [],
    manifestTotal: 0,
    error: null,
    preparedAt: null,
  };
}

beforeEach(() => {
  process.env.SESSION_SECRET = "test-secret";
  state.calls = [];
  const made = testDatabase();
  state.database = made.database;
  state.sqlite = made.sqlite;
  seedTenant(made.sqlite, "tenant-a");
  made.sqlite
    .prepare("INSERT INTO sites (id, customer_id, url, status, provider, code_repo) VALUES ('site-w', 'tenant-a', 'https://wix.example.com', 'ready', 'wix', 'owner/wix-site')")
    .run();
  made.sqlite
    .prepare("INSERT INTO sites (id, customer_id, url, status, provider) VALUES ('site-e', 'tenant-a', 'https://hosted.example.com', 'ready', 'emdash')")
    .run();
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    state.calls.push(String(input));
    const url = new URL(String(input));
    if (url.hostname === "wix.example.com" || url.hostname === "hosted.example.com") {
      return new Response(LIVE, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });
    }
    return new Response(JSON.stringify({ error: "unexpected request" }), { status: 500 });
  });
});

afterEach(() => vi.unstubAllGlobals());

async function heldChange(siteId: string, tool = "content_update") {
  const { createPending } = await import("@/lib/site-pending");
  const { readSiteById } = await import("@/lib/sites");
  const site = (await readSiteById(state.database, siteId))!;
  const call =
    tool === "menu_update"
      ? {
          tool: "menu_update" as const,
          args: { name: "primary", label: "Everything" },
          swaps: [],
          expect: { label: "Primary" },
        }
      : {
          tool: "content_update" as const,
          args: { collection: "SiteText", id: "row-1", data: { en: "New words" } },
          swaps: [{ find: "Old words", replace: "New words", all: true }],
          expect: { en: "Old words" },
        };
  const change = await createPending(state.database, site, "Change the words", [call], "webmaster");
  return { site, change };
}

async function codeProposal(siteId: string, options: { withRevision?: boolean; sketch?: boolean } = {}) {
  const { createProposal } = await import("@/lib/code-proposals");
  return createProposal(state.database, {
    site_id: siteId,
    customer_id: "tenant-a",
    message: "Change the header spacing",
    branch: "",
    url: "",
    pull_request: false,
    files: [{ path: "src/Header.astro", find: "gap: 14px", replace: "gap: 12px" }],
    preview: options.sketch === false ? null : { html: [{ find: "Old words", replace: "New words" }] },
    revision: options.withRevision === false ? null : revision(),
    author: "owner",
  });
}

async function freezeForProposal(proposalId: string, identity: string, previewUrl: string | null) {
  const { freezeReview } = await import("@/lib/site-reviews");
  const { readProposal } = await import("@/lib/code-proposals");
  const { readSiteById } = await import("@/lib/sites");
  const proposal = (await readProposal(state.database, proposalId))!;
  const site = (await readSiteById(state.database, proposal.site_id))!;
  return freezeReview(state.database, site, {
    message: proposal.message,
    proposalId,
    identity,
    previewUrl,
    author: "owner",
    calls: [],
    content: contentBody,
  });
}

async function freezeForChange(changeId: string, previewUrl: string | null = null) {
  const { freezeReview } = await import("@/lib/site-reviews");
  const { readPending } = await import("@/lib/site-pending");
  const { readSiteById } = await import("@/lib/sites");
  const change = (await readPending(state.database, changeId))!;
  const site = (await readSiteById(state.database, change.site_id))!;
  return freezeReview(state.database, site, {
    message: change.message,
    changeId,
    identity: "rev-held1234567890",
    previewUrl,
    author: "webmaster",
    calls: change.calls,
    content: contentBody,
  });
}

async function renderPreview(changeId: string, reviewId?: string) {
  const { default: PreviewPage } = await import("@/app/c/[customerId]/preview/[proposalId]/page");
  const element = await PreviewPage({
    params: Promise.resolve({ customerId: "tenant-a", proposalId: changeId }),
    searchParams: Promise.resolve(reviewId ? { r: reviewId } : {}),
  });
  return renderToStaticMarkup(element);
}

async function settled(action: Promise<unknown>): Promise<void> {
  await action.catch((error: unknown) => {
    if (error instanceof Error && error.message.startsWith("NEXT_REDIRECT")) return;
    throw error;
  });
}

const lastNote = (siteId = "site-w") =>
  (state.sqlite.prepare("SELECT body FROM chat_messages WHERE site_id = ? ORDER BY rowid DESC LIMIT 1").get(siteId) as { body: string } | undefined)?.body ?? "";

describe("the Wix native preview condition", () => {
  it("refuses missing or non-https preview URLs and allows a stored native preview URL for code", async () => {
    const { wixPreviewRefusal } = await import("@/lib/change-view");
    const site = { provider: "wix" as const };

    expect(wixPreviewRefusal({ site, kind: "pending" })).toContain("preview");
    expect(wixPreviewRefusal({ site, kind: "code", review: null })).toContain("The Wix preview is unavailable");
    expect(
      wixPreviewRefusal({
        site,
        kind: "code",
        review: { preview_url: null, change_id: null } as never,
      }),
    ).toContain("preview");
    expect(
      wixPreviewRefusal({
        site,
        kind: "code",
        review: { preview_url: "not-a-url", change_id: null } as never,
      }),
    ).toContain("preview");
    expect(
      wixPreviewRefusal({
        site,
        kind: "code",
        review: { preview_url: NATIVE_PREVIEW, change_id: null } as never,
      }),
    ).toBeNull();
    expect(
      wixPreviewRefusal({
        site,
        kind: "code",
        review: { preview_url: NATIVE_PREVIEW, change_id: "change-1" } as never,
      }),
    ).toContain("content or menu changes");
    expect(wixPreviewRefusal({ site: { provider: "emdash" }, kind: "pending" })).toBeNull();
  });
});

describe("UI refusal for Wix sketch-only and held changes", () => {
  it("readChange and the preview page refuse a held Wix change even with a native preview URL, and hide approval/frame", async () => {
    const { change } = await heldChange("site-w");
    const review = await freezeForChange(change.id, NATIVE_PREVIEW);
    const { readChange } = await import("@/lib/change-view");

    const shown = await readChange(state.database, change.id, review);
    expect(shown?.approvalProblem).toContain("preview");
    expect(shown?.approvalProblem).toContain("content or menu changes");
    expect(shown?.previewProblem).toBe(shown?.approvalProblem);

    const html = await renderPreview(change.id, review.id);
    expect(html).toContain("preview");
    expect(html).not.toContain("Approve and put it live");
    expect(html).not.toContain("Discard");
    expect(html).not.toContain(`/preview/${change.id}/frame`);
    expect(html).not.toContain("The change, drawn on the live page");
    expect(state.calls).toEqual([]);
  });

  it("readChange and the preview page refuse a Wix code sketch with no native preview review", async () => {
    const { change } = await heldChange("site-w");
    const proposal = await codeProposal("site-w", { withRevision: false });
    const { readChange } = await import("@/lib/change-view");

    const shown = await readChange(state.database, proposal.id);
    expect(shown?.approvalProblem).toContain("The Wix preview is unavailable");
    expect(shown?.approvalProblem).toContain("preview");
    expect(shown?.previewProblem).toBe(shown?.approvalProblem);

    const html = await renderPreview(proposal.id);
    expect(html).toContain("preview");
    expect(html).not.toContain("Publish this revision");
    expect(html).not.toContain("Stage this revision");
    expect(html).not.toContain(`/preview/${proposal.id}/frame`);
    expect(state.calls).toEqual([]);
    expect(change.id).toBeTruthy();
  });

  it("readChange allows a Wix code proposal whose stored review carries a native preview URL", async () => {
    const proposal = await codeProposal("site-w");
    const review = await freezeForProposal(proposal.id, "rev-1111222233334444", NATIVE_PREVIEW);
    const { readChange } = await import("@/lib/change-view");

    const shown = await readChange(state.database, proposal.id, review);
    expect(shown?.approvalProblem).toBeNull();
    expect(shown?.previewProblem).toBeNull();
  });

  it("leaves a non-Wix held change's sketch approval path unchanged", async () => {
    const { change } = await heldChange("site-e");
    const { readChange } = await import("@/lib/change-view");

    const shown = await readChange(state.database, change.id);
    expect(shown?.approvalProblem).toBeNull();
    expect(shown?.previewProblem).toBeNull();
  });
});

describe("server refusal for Wix approvals and retries", () => {
  it("approvePendingAction refuses a held Wix change before claiming or applying anything", async () => {
    const { change } = await heldChange("site-w", "menu_update");
    const review = await freezeForChange(change.id, NATIVE_PREVIEW);
    const { approvePendingAction } = await import("@/app/c/[customerId]/preview/actions");
    const { readReview } = await import("@/lib/site-reviews");

    await settled(approvePendingAction("tenant-a", "site-w", change.id, review.id));

    expect(lastNote()).toContain("preview");
    expect(lastNote()).toContain("content or menu changes");
    expect(state.sqlite.prepare("SELECT status FROM pending_changes WHERE id = ?").get(change.id)).toMatchObject({ status: "pending" });
    expect((await readReview(state.database, review.id))!.status).toBe("ready");
    expect(state.sqlite.prepare("SELECT COUNT(*) AS n FROM publish_operations").get()).toMatchObject({ n: 0 });
    expect(state.calls).toEqual([]);
  });

  it("publish and release refuse a Wix code change whose review has no verified native preview URL, before claiming", async () => {
    const proposal = await codeProposal("site-w");
    const review = await freezeForProposal(proposal.id, "rev-1111222233334444", null);
    const { publishRevisionAction, releaseProposalAction } = await import("@/app/c/[customerId]/preview/actions");
    const { readReview } = await import("@/lib/site-reviews");

    await settled(publishRevisionAction("tenant-a", "site-w", proposal.id, review.id));
    expect(lastNote()).toContain("Publish refused:");
    expect(lastNote()).toContain("The Wix preview is unavailable");
    expect((await readReview(state.database, review.id))!.status).toBe("ready");
    expect(state.sqlite.prepare("SELECT status FROM code_proposals WHERE id = ?").get(proposal.id)).toMatchObject({ status: "proposed" });
    expect(state.sqlite.prepare("SELECT COUNT(*) AS n FROM publish_operations").get()).toMatchObject({ n: 0 });

    await settled(releaseProposalAction("tenant-a", "site-w", proposal.id, review.id));
    expect(lastNote()).toContain("Release refused:");
    expect(lastNote()).toContain("preview");
    expect((await readReview(state.database, review.id))!.status).toBe("ready");
    expect(state.sqlite.prepare("SELECT COUNT(*) AS n FROM publish_operations").get()).toMatchObject({ n: 0 });
    expect(state.calls).toEqual([]);
  });

  it("stageRevisionAction refuses a Wix code change with no verified native preview and commits nothing", async () => {
    const proposal = await codeProposal("site-w");
    const { stageRevisionAction } = await import("@/app/c/[customerId]/preview/actions");

    await settled(stageRevisionAction("tenant-a", "site-w", proposal.id));

    expect(lastNote()).toContain("Staging refused:");
    expect(lastNote()).toContain("preview");
    expect(state.sqlite.prepare("SELECT staged_revision FROM code_proposals WHERE id = ?").get(proposal.id)).toMatchObject({ staged_revision: null });
    expect(state.calls).toEqual([]);
  });

  it("retryPublishAction refuses a held Wix change and a sketch-only Wix code review without retrying or queueing", async () => {
    const { change } = await heldChange("site-w");
    const changeReview = await freezeForChange(change.id, NATIVE_PREVIEW);
    const proposal = await codeProposal("site-w");
    const codeReview = await freezeForProposal(proposal.id, "rev-1111222233334444", null);
    state.sqlite
      .prepare(
        `INSERT INTO publish_operations (id, site_id, customer_id, review_id, change_id, proposal_id, status, error, created_at, finished_at)
         VALUES ('op-change', 'site-w', 'tenant-a', ?, ?, NULL, 'failed', 'partial', '2026-12-14T00:00:00Z', '2026-12-14T00:01:00Z')`,
      )
      .run(changeReview.id, change.id);
    state.sqlite.prepare("UPDATE site_reviews SET status = 'failed', error = 'partial' WHERE id = ?").run(changeReview.id);
    state.sqlite
      .prepare(
        `INSERT INTO publish_operations (id, site_id, customer_id, review_id, change_id, proposal_id, status, error, created_at, finished_at)
         VALUES ('op-code', 'site-w', 'tenant-a', ?, NULL, ?, 'failed', 'partial', '2026-12-14T00:00:00Z', '2026-12-14T00:01:00Z')`,
      )
      .run(codeReview.id, proposal.id);
    state.sqlite.prepare("UPDATE site_reviews SET status = 'failed', error = 'partial' WHERE id = ?").run(codeReview.id);
    const { retryPublishAction } = await import("@/app/c/[customerId]/preview/actions");

    await settled(retryPublishAction("tenant-a", "site-w", change.id, changeReview.id));
    expect(lastNote()).toContain("Retry refused:");
    expect(lastNote()).toContain("preview");
    expect(state.sqlite.prepare("SELECT status FROM publish_operations WHERE id = 'op-change'").get()).toMatchObject({ status: "failed" });

    await settled(retryPublishAction("tenant-a", "site-w", proposal.id, codeReview.id));
    expect(lastNote()).toContain("Retry refused:");
    expect(lastNote()).toContain("The Wix preview is unavailable");
    expect(state.sqlite.prepare("SELECT status FROM publish_operations WHERE id = 'op-code'").get()).toMatchObject({ status: "failed" });
    expect(state.sqlite.prepare("SELECT COUNT(*) AS n FROM publish_operations WHERE status IN ('queued','running')").get()).toMatchObject({ n: 0 });
    expect(state.calls).toEqual([]);
  });

  it("does not require a preview after a Wix code publish succeeds, with or without ?r=, even when the review is gone", async () => {
    const proposal = await codeProposal("site-w");
    const review = await freezeForProposal(proposal.id, "rev-1111222233334444", NATIVE_PREVIEW);
    await state.sqlite.prepare("UPDATE code_proposals SET status = 'released' WHERE id = ?").run(proposal.id);
    await state.sqlite.prepare("UPDATE site_reviews SET status = 'published', preview_url = NULL WHERE id = ?").run(review.id);
    await state.sqlite
      .prepare(
        "INSERT INTO site_releases (id, site_id, proposal_id, repo, branch, sha, state, run_url, created_at, finished_at, kind) VALUES ('rel-wix', 'site-w', ?, 'owner/wix-site', 'main', ?, 'succeeded', 'https://github.com/run/wix', '2026-12-15T10:00:00Z', '2026-12-15T10:02:00Z', 'release')",
      )
      .bind(proposal.id, "a".repeat(40))
      .run();

    const withReview = await renderPreview(proposal.id, review.id);
    expect(withReview).toContain("Live now");
    expect(withReview).toContain("See it live");
    expect(withReview).not.toContain("The Wix preview is unavailable");
    expect(withReview).not.toContain("Ask in chat for a new preview");

    await state.sqlite.prepare("DELETE FROM site_reviews WHERE id = ?").run(review.id);
    const withoutReview = await renderPreview(proposal.id);
    expect(withoutReview).toContain("Live now");
    expect(withoutReview).toContain("See it live");
    expect(withoutReview).not.toContain("The Wix preview is unavailable");
    expect(withoutReview).not.toContain("Ask in chat for a new preview");
  });

  it("does not require a preview after a Wix held change is applied", async () => {
    const { change } = await heldChange("site-w");
    const review = await freezeForChange(change.id, NATIVE_PREVIEW);
    await state.sqlite.prepare("UPDATE pending_changes SET status = 'applied', applied_at = '2026-12-15T10:02:00Z' WHERE id = ?").run(change.id);
    await state.sqlite.prepare("UPDATE site_reviews SET status = 'published' WHERE id = ?").run(review.id);
    const { readChange } = await import("@/lib/change-view");

    const shown = await readChange(state.database, change.id, review);
    expect(shown?.approvalProblem).toBeNull();
    expect(shown?.previewProblem).toBeNull();
    const html = await renderPreview(change.id, review.id);
    expect(html).toContain("Live now");
    expect(html).not.toContain("Wix can’t show these content or menu changes");
    expect(html).not.toContain("The Wix preview is unavailable");
  });

});
