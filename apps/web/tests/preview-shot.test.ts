import { describe, expect, it } from "vitest";

import { shootPreview } from "@/lib/preview-shot";

/**
 * The picture of the change.
 *
 * The assistant could not see what it changed, so a preview that lost the hero and the site's own
 * faces still "looked fine" to it. The shot is taken by a browser on the same account (Cloudflare
 * Browser Rendering) with the document answered from the patched HTML and everything else left to
 * the site.
 *
 * There is no browser in a unit test: the rule that matters here is that a picture which cannot be
 * taken is empty, never a failed turn.
 */
describe("a rendered preview", () => {
  it("returns nothing rather than throwing when there is no browser to take it", async () => {
    await expect(shootPreview("https://www.example.com/", "<!doctype html><p>x</p>")).resolves.toEqual([]);
  }, 20_000);
});
