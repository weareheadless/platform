import { describe, expect, it } from "vitest";

import { drawable, patchPage, readPreview } from "@/lib/code-preview";
import { assetType, bounded, proxied, rewriteStylesheet, rewriteUrls } from "@/lib/preview-assets";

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

  it("keeps a script the model wrote out of the page, and leaves the page's own where they are", () => {
    /* The page is built by its own scripts: her hero is a custom element whose shadow root only
       exists after `/elements/home-property-slider.js` runs. Stripping them showed an empty band
       where the hero is. The model's text still cannot bring a script in. */
    const { html } = patchPage(
      PAGE,
      { html: [{ find: "<header>", replace: '<header><script>alert(1)</script><img src="/x" onerror="alert(2)">' }] },
      "https://www.example.com",
    );
    expect(html).not.toContain("<script>alert(1)");
    expect(html).not.toContain("onerror=");
    expect(html).toContain("window.x");
  });
});

describe("the page's own files, through our origin", () => {
  const PREFIX = "https://app.example.com/c/susi/preview/abc/asset";

  it("points fonts, stylesheets and images at the proxy", () => {
    const page =
      '<link rel="stylesheet" href="/_astro/Base.css"><link rel="preload" as="font" href="/fonts/allura.woff2"><img src="/brand/lotus.webp"><div style="background:url(/img/hero.jpg)"></div><a href="https://wa.link/x">wa</a><a href="/es">es</a><script src="/_astro/app.js"></script>';
    const { html } = patchPage(page, {}, "https://www.example.com", PREFIX);
    expect(html).toContain(`href="${PREFIX}/_astro/Base.css"`);
    // A link the reader clicks is not a file the page is built from: it keeps its own address.
    expect(html).toContain('href="/es"');
    expect(html).toContain(`href="${PREFIX}/fonts/allura.woff2"`);
    expect(html).toContain(`src="${PREFIX}/brand/lotus.webp"`);
    expect(html).toContain(`url(${PREFIX}/img/hero.jpg)`);
    expect(html).toContain(`src="${PREFIX}/_astro/app.js"`);
    // Anything absolute is already reachable, and a protocol-relative URL is another site's.
    expect(html).toContain('href="https://wa.link/x"');
    expect(rewriteUrls('src="//cdn.example.com/x.js"', PREFIX)).toContain("//cdn.example.com/x.js");
  });

  it("points a srcset's own candidates at the proxy, since a browser ignores src when there is one", () => {
    // Her header's mark is the one image on the site with a srcset, and it is root-relative.
    const page =
      '<img src="/brand/lotus-128.webp" srcset="/brand/lotus-128.webp 2x, /brand/lotus-192.webp 3x" alt=""><img src="/x.webp" srcset="https://cdn.example.com/a.webp 1x, https://cdn.example.com/b.webp 2x">';
    const { html } = patchPage(page, {}, "https://www.example.com", PREFIX);
    expect(html).toContain(`srcset="${PREFIX}/brand/lotus-128.webp 2x, ${PREFIX}/brand/lotus-192.webp 3x"`);
    // A candidate that is already absolute keeps its own address.
    expect(html).toContain('srcset="https://cdn.example.com/a.webp 1x, https://cdn.example.com/b.webp 2x"');
  });

  it("rewrites a stylesheet's own url() on the way through, since it resolves against its path", () => {
    const css = '@font-face{src:url(/fonts/allura.woff2) format("woff2")} .x{background:url("../img/a.png")} .y{background:url(https://cdn/x.png)}';
    const out = rewriteStylesheet(css, PREFIX);
    expect(out).toContain(`url(${PREFIX}/fonts/allura.woff2)`);
    // A relative path already lands on the proxy's copy of the same directory.
    expect(out).toContain('url("../img/a.png")');
    expect(out).toContain("url(https://cdn/x.png)");
  });

  it("rewrites mounted and raw CSS urls onto the proxy once, never the proxy in front of the mount", () => {
    const MOUNT = "/v1/workspace/preview/rev-3bb2f8d5";
    const REVIEW = "review-1";
    const css = [
      `@font-face{src:url(${MOUNT}/fonts/allura.woff2)}`,
      `.raw{background:url(/img/icon.png)}`,
      `.query{background:url(${MOUNT}/img/photo.webp?v=2&r=${REVIEW})}`,
      `.sibling{background:url(/v1/workspace/preview/rev-other/x.png)}`,
      `.relative{background:url(../img/a.png)}`,
      `.remote{background:url(https://cdn.example/x.png)}`,
    ].join("");
    const out = rewriteStylesheet(css, PREFIX, REVIEW, MOUNT);
    expect(out).toContain(`url(${PREFIX}/fonts/allura.woff2?r=${REVIEW})`);
    expect(out).toContain(`url(${PREFIX}/img/icon.png?r=${REVIEW})`);
    expect(out).toContain(`url(${PREFIX}/img/photo.webp?v=2&r=${REVIEW})`);
    expect(out).not.toContain(`${PREFIX}${MOUNT}`);
    expect(out).not.toContain(`${MOUNT}/fonts`);
    expect(out).not.toContain(`r=${REVIEW}&r=${REVIEW}`);
    expect(out.match(new RegExp(`r=${REVIEW}`, "g"))).toHaveLength(4);
    // A path that only shares the mount's text is not under it.
    expect(out).toContain(`url(${PREFIX}/v1/workspace/preview/rev-other/x.png?r=${REVIEW})`);
    expect(out).toContain("url(../img/a.png)");
    expect(out).toContain("url(https://cdn.example/x.png)");
  });

  it("replaces an earlier review id instead of appending a second one", () => {
    const MOUNT = "/v1/workspace/preview/rev-3bb2f8d5/";
    const css = `a{background:url(${MOUNT}img/a.png?r=older&x=1#frag)}`;
    const out = rewriteStylesheet(css, PREFIX, "review-1", MOUNT);
    expect(out).toContain(`url(${PREFIX}/img/a.png?x=1&r=review-1#frag)`);
    expect(out).not.toContain("older");
  });

  it("proxies only what a page is built from", () => {
    expect(proxied("_astro/Base.css")).toBe(true);
    expect(proxied("fonts/allura.woff2")).toBe(true);
    expect(proxied("brand/lotus.webp")).toBe(true);
    expect(proxied("api/secret.json")).toBe(true);
    expect(proxied("../etc/passwd")).toBe(false);
    expect(proxied("admin")).toBe(false);
    expect(assetType("_astro/Base.css")).toContain("text/css");
    expect(assetType("fonts/allura.woff2")).toBeNull();
  });

  it("proxies a chunk whose route folder has dots, brackets and parentheses", () => {
    /* A legacy Next build names its chunks after the route that owns them. Those dots are part of
       a page's name, not a climb: refusing the file 404'd the page's own hydration chunk. */
    expect(proxied("_front/_next/static/chunks/app/(frontend)/[...slug]/page-d206d71d1f0ed3eb.js")).toBe(true);
    expect(proxied("_next/static/chunks/app/(marketing)/[...slug]/page-abc.js")).toBe(true);
  });

  it("refuses a climb written in any layer of percent escapes", () => {
    expect(proxied("%2e%2e/etc/passwd")).toBe(false);
    expect(proxied("..%2fetc/passwd")).toBe(false);
    expect(proxied("%252e%252e%252fetc/passwd")).toBe(false);
    expect(proxied("about/%2e%2e/secret.json")).toBe(false);
  });
});

describe("the prepared revision's own paths", () => {
  it("keeps the revision's chunk paths, dots and all", () => {
    const chunk = "_front/_next/static/chunks/app/(frontend)/[...slug]/page-d206d71d1f0ed3eb.js";
    expect(bounded(chunk)).toBe(true);
    expect(bounded("_astro/Base.css")).toBe(true);
    expect(bounded("images/1..2.webp")).toBe(true);
  });

  it("still refuses every spelling of a climb out of the root", () => {
    expect(bounded("../secret")).toBe(false);
    expect(bounded("/../secret")).toBe(false);
    expect(bounded("%2e%2e/secret")).toBe(false);
    expect(bounded("%2E%2E%2Fsecret")).toBe(false);
    expect(bounded("%252e%252e%252fsecret")).toBe(false);
    expect(bounded("about/%2e%2e/%2e%2e/secret")).toBe(false);
    expect(bounded("%2e%2e%5csecret")).toBe(false);
    expect(bounded("")).toBe(false);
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
