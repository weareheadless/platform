import { describe, expect, it } from "vitest";

import { drawable, patchPage, readPreview } from "@/lib/code-preview";

/**
 * The sketch, without a build.
 *
 * A Wix Headless site serves static HTML, so a proposed source edit can be drawn by swapping the
 * strings it changes on the page as it is served today. The rules that matter: a swap that does
 * not match exactly once is reported instead of silently doing nothing, and neither the live page
 * nor the model's replacement can bring a script into our origin.
 */

const PAGE = `<!doctype html><html><head><link rel="stylesheet" href="/_astro/site.css"><script>window.x=1</script></head>
<body><header><span class="brand__tag-part">Susi MacDonald</span><a href="/" onclick="go()">Home</a></header></body></html>`;

describe("the sketch of a proposed change", () => {
  it("swaps the words the change touches, on the page the site serves today", () => {
    const { html, misses } = patchPage(
      PAGE,
      { html: [{ find: '<span class="brand__tag-part">Susi MacDonald</span>', replace: '<span class="brand__tag-part">Susi MacDonald · Riviera Maya</span>' }] },
      "https://www.example.com",
    );
    expect(misses).toEqual([]);
    expect(html).toContain("Susi MacDonald · Riviera Maya");
    // The live page's own words are gone: this is the change, not an addition.
    expect(html).not.toContain('<span class="brand__tag-part">Susi MacDonald</span>');
  });

  it("resolves the site's own stylesheets and images, and keeps the page out of search", () => {
    const { html } = patchPage(PAGE, {}, "https://www.example.com/");
    expect(html).toContain('<base href="https://www.example.com/">');
    expect(html).toContain('name="robots" content="noindex"');
    expect(html).toContain('href="/_astro/site.css"');
  });

  it("adds the CSS the change needs, and nothing when it needs none", () => {
    const withCss = patchPage(PAGE, { css: ".brand__tag-part{letter-spacing:.02em}" }, "https://www.example.com");
    expect(withCss.html).toContain("<style>.brand__tag-part{letter-spacing:.02em}</style></head>");
    expect(patchPage(PAGE, {}, "https://www.example.com").html).not.toContain("<style>");
  });

  it("reports a swap that does not match, instead of quietly drawing nothing", () => {
    const { html, misses } = patchPage(
      PAGE,
      { html: [{ find: "<h1>Not on this page</h1>", replace: "<h1>Anything</h1>" }] },
      "https://www.example.com",
    );
    expect(misses).toEqual(["<h1>Not on this page</h1>"]);
    expect(html).not.toContain("Anything");
  });

  it("refuses a swap that matches twice: the change is not unambiguous", () => {
    const twice = "<p>same</p><p>same</p>";
    const { misses } = patchPage(twice, { html: [{ find: "<p>same</p>", replace: "<p>changed</p>" }] }, "https://www.example.com");
    expect(misses).toHaveLength(1);
  });

  it("changes every occurrence when the swap is a content value, not a place in the HTML", () => {
    /* Her wordmark is in the header, the title, the footer and the structured data. A model names
       one place and stays strict; a value read from the CMS is everywhere, and a rebuild would
       change all of it. */
    const page = "<title>Susi MacDonald</title><span>Susi MacDonald</span>";
    const { html, misses } = patchPage(
      page,
      { html: [{ find: "Susi MacDonald", replace: "Susi MacDonald · Riviera Maya", all: true }] },
      "https://www.example.com",
    );
    expect(misses).toEqual([]);
    expect(html).toContain("<title>Susi MacDonald · Riviera Maya</title>");
    expect(html).toContain("<span>Susi MacDonald · Riviera Maya</span>");
  });

  it("reports a content value that is not on the page at all", () => {
    const { html, misses } = patchPage(
      "<p>nothing here</p>",
      { html: [{ find: "Susi MacDonald", replace: "x", all: true }] },
      "https://www.example.com",
    );
    expect(misses).toEqual(["Susi MacDonald"]);
    expect(html).toContain("nothing here");
  });

  it("keeps scripts out of our origin, from the page and from the replacement alike", () => {
    const { html } = patchPage(
      PAGE,
      { html: [{ find: "<header>", replace: '<header><script>alert(1)</script><img src="/x" onerror="alert(2)">' }] },
      "https://www.example.com",
    );
    expect(html).not.toContain("<script>alert(1)");
    expect(html).not.toContain("onerror=");
    expect(html).not.toContain("onclick=");
    expect(html).not.toContain("window.x");
  });
});

describe("a look change, drawn by its CSS", () => {
  /* The owner's header request, as the model actually sent it: the line's words are unchanged, so
     the swap names the same string twice and only the rule differs. That swap was counted as a
     required substitution, missed (the page holds the two halves in separate spans), and the frame
     said the change could not be drawn — the "preview is broken" she reported. */
  const look = { html: [{ find: "Susi MacDonald Riviera Maya Real Estate", replace: "Susi MacDonald Riviera Maya Real Estate" }], css: ".brand__tag{letter-spacing:.4em}" };

  it("treats a swap that changes nothing as an anchor, not a change", () => {
    expect(readPreview(look)).toEqual({ html: [], css: ".brand__tag{letter-spacing:.4em}" });
  });

  it("draws it even though its anchor is not on the page in that form", () => {
    const patch = readPreview(look)!;
    const drawn = patchPage(PAGE, patch, "https://www.example.com");
    expect(drawn.misses).toEqual([]);
    expect(drawn.applied).toBe(0);
    expect(drawn.html).toContain(".brand__tag{letter-spacing:.4em}");
    expect(drawable(patch, drawn.applied)).toBe(true);
  });

  it("says a change lands nowhere when there is no CSS and no swap", () => {
    const patch = readPreview({ html: [{ find: "Attractions and activities", replace: "Attractions and activities" }] })!;
    expect(patch).toBeNull();
    expect(drawable({ html: [{ find: "<h1>Not here</h1>", replace: "x" }] }, 0)).toBe(false);
    expect(drawable({ html: [{ find: "<h1>Not here</h1>", replace: "x" }] }, 1)).toBe(true);
  });
});

describe("what the model may send as a sketch", () => {
  it("takes swaps and CSS, and nothing else", () => {
    expect(readPreview({ html: [{ find: "a", replace: "b" }], css: "p{color:red}" })).toEqual({ html: [{ find: "a", replace: "b" }], css: "p{color:red}" });
    expect(readPreview({ html: [], css: "  " })).toBeNull();
    expect(readPreview(undefined)).toBeNull();
    expect(readPreview("nope")).toBeNull();
  });

  it("drops a swap with nothing to find, and caps what it keeps", () => {
    const many = Array.from({ length: 30 }, (_, index) => ({ find: `f${index}`, replace: `r${index}` }));
    const read = readPreview({ html: [{ find: "", replace: "x" }, ...many] });
    expect(read?.html).toHaveLength(12);
    expect(read?.html?.[0]?.find).toBe("f0");
  });
});
