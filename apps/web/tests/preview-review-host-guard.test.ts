import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Guard: a preview is only the staged code build reading the site's live content.
 *
 * The review host has one input — the staged build — and its content route is the live tenant
 * gateway route over the site's own EmDash database. Content is never frozen, held, restored or
 * selected by review id for a preview. These checks fail if any of those paths return.
 */
function source(relative: string): string {
  return readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");
}

describe("preview content is live only", () => {
  it("the held-review frame never restores or selects frozen content", () => {
    const frame = source("../src/app/c/[customerId]/preview/[proposalId]/frame/route.ts");
    expect(frame).toContain("/review-stage");
    expect(frame).not.toContain("/prepare");
    expect(frame).not.toMatch(/review-content|restoreReviewContent|content_digest|x-preview-content|live-front/);

    const actions = source("../src/lib/sandbox-actions.ts");
    expect(actions).not.toMatch(/review-content|restoreReviewContent|readReviewContent/);

    const view = source("../src/lib/change-view.ts");
    expect(view).not.toMatch(/content_text|content_digest/);

    const page = source("../src/app/c/[customerId]/preview/[proposalId]/page.tsx");
    expect(page).not.toMatch(/contentDigest|content_digest|&c=/);

    const frameRoute = source("../src/components/site-frame.tsx");
    expect(frameRoute).not.toMatch(/content_digest|preview-content/);
  });

  it("the content route answers from the live EmDash reads for both contracts", () => {
    const route = source("../src/app/api/internal/site-content/route.ts");
    expect(route).toContain("answerSiteContent");
    expect(route).toContain("body.contract");
    expect(route).not.toMatch(/content_text|content_digest|review-content/);

    const lib = source("../src/lib/site-content.ts");
    expect(lib).toContain("content-v1");
    expect(lib).toContain("content-v2");
    expect(lib).toContain("siteApi");
    expect(lib).not.toMatch(/content_text|content_digest|restoreReviewContent|writeReview|x-preview-content/);
  });

  it("the preview docs and dev transport describe one staged-build input over live content", () => {
    const note = source("../../../docs/dev/preview-review-host.md");
    expect(note.toLowerCase()).toMatch(/gateway content\s+route/);
    expect(note.toLowerCase()).toContain("live");
    expect(note.toLowerCase()).toContain("staged build");
    expect(note).not.toContain("Frozen review content.");
    expect(note).not.toMatch(/restores frozen content|frozen content digest and bytes are restored|content-only held-review live-front preview \(2026/);

    const workspace = source("../../../docs/dev/api/workspace.md");
    expect(workspace).toContain("gateway content route");
    expect(workspace).not.toMatch(/Read or write the frozen review beside/);

    const transport = source("../../../front/src/kit/dev-content.ts");
    expect(transport).toContain("WH_PLATFORM_CONTENT_URL");
    expect(transport).toContain("contract");
    expect(transport).toMatch(/Nothing is frozen or restored for a preview/);
  });
});
