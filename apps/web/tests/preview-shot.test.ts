import { describe, expect, it } from "vitest";

import { selectorsOf, shootPreview } from "@/lib/preview-shot";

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
describe("what the picture is about", () => {
  it("names every selector the change's CSS touches, so the frame is cropped to it", () => {
    expect(selectorsOf(".brand__tag { letter-spacing: .3em } .brand__tag-part, .brand i { color: gold }")).toEqual([
      ".brand__tag",
      ".brand__tag-part",
      ".brand i",
    ]);
    expect(selectorsOf("@media (max-width: 600px) { .a { color: red } }")).toEqual([".a"]);
    expect(selectorsOf("")).toEqual([]);
  });
});

describe("a rendered preview", () => {
  it("returns nothing rather than throwing when there is no browser to take it", async () => {
    await expect(shootPreview("https://www.example.com/", "<!doctype html><p>x</p>")).resolves.toEqual([]);
  }, 20_000);
});
